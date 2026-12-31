/**
 * The relay between the SAP UI MCP extension and Playwright (see extension/PROTOCOL.md).
 *
 * `chrome.debugger` in an MV3 extension gives one CDP session per tab (plus
 * flat child sessions) and no browser target, while Playwright's
 * `connectOverCDP` wants a browser: `Browser.getVersion`, a root
 * `Target.setAutoAttach` answered by one `Target.attachedToTarget` per page,
 * browser sessions for `newCDPSession`. The relay is that browser. It answers
 * browser-level commands itself, forwards page commands to the tab they belong
 * to, and re-emits the tab's events under the session ids it gave out.
 *
 * Two WebSocket endpoints on 127.0.0.1 only:
 * - `/extension`: the extension, with a `chrome-extension://` Origin (a web
 *   page cannot connect) and the pairing handshake (pairing.ts). One at a time.
 * - `/cdp/<secret>`: Playwright, with no Origin header (no web page), at a
 *   path only this process knows. One at a time.
 * And `GET /status` for another copy of the server: is the extension connected here?
 *
 * An agent app may run several copies of the server, each with its own relay on
 * its own port. The extension connects to each, and gives a tab to one copy at a
 * time: a tab another copy holds is refused here with reason `other_copy`.
 */
import { randomBytes } from "node:crypto";
import { createServer, STATUS_CODES, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { FrameCipher, hmac, sameSecret, sessionKey } from "./pairing.js";
import { raiseMaxPayload, WebSocket, WebSocketServer } from "./ws.js";

/** The ports the extension scans, in order. */
export const EXTENSION_PORTS: readonly number[] = [47823, 47824, 47825, 47826, 47827, 47828, 47829, 47830];
/** The one browser context the relay shows: the user's own tabs. */
export const BROWSER_CONTEXT_ID = "sap-extension";
const BROWSER_TARGET_ID = "sap-extension-browser";
/** The extension has this long to authenticate after connecting. */
const AUTH_TIMEOUT_MS = 10_000;
/** The extension pings every 20 s; a socket silent for longer than this is dead (a worker killed without a close). */
const SILENCE_MS = 65_000;
/** Before the handshake nothing bigger than an `auth` frame is read, and only this many such sockets are open at once. */
const PRE_AUTH_MAX_BYTES = 4096;
const MAX_UNAUTHENTICATED = 4;
/** The largest frame a paired extension or the CDP client may send. */
const MAX_FRAME_BYTES = 64 * 1024 * 1024;
/** How long close() waits for sockets to answer its close frame before it cuts them. */
const CLOSE_GRACE_MS = 250;
/** A request the extension has not answered by then fails, so a stuck tab does not hold Playwright forever. */
const REQUEST_TIMEOUT_MS = 60_000;

/** A tab as the extension describes it. */
export interface ExtensionTab {
  tabId: number;
  targetId: string;
  url: string;
  title: string;
  openerTabId?: number;
}

/** A SAP system registered in the extension, as the server sees it (extension/worker/requests.js, systemsForServer). */
export interface ExtensionSystem {
  id: string;
  name: string;
  url: string;
  kind: "webgui" | "fiori" | "other";
  client: string;
  language: string;
  user: string;
  /** password: the extension logs on with a saved password; sso: SAP logs on by itself; manual: the user types it. */
  logon: "password" | "sso" | "manual";
  /** A tab shows it now. */
  open: boolean;
  /** What SAP answered to the last logon, while it stands: a refused password (until the user saves a new one), a lock. */
  issue?: { reason: string; at: string };
}

export interface LogonOptions {
  /** SAP asks whether to end the user's other logons, and the user said to keep them. */
  otherLogons?: "keep";
  /** Another session in a new window, even when a tab of the system is logged on already. */
  newSession?: boolean;
}

/** What the extension answers to "logon". */
export interface LogonResult {
  system: string;
  client: string;
  user: string;
  /** logged_on: it logged on now; already: a tab was logged on; sso: opened, SAP logged on by itself; needs_user: the logon page waits for the user. */
  state: "logged_on" | "already" | "sso" | "needs_user";
  /** needs_user: why (no_password, sso_logon_page, identity_provider). */
  reason?: string;
  tabId?: number;
  /** The tab's CDP target id: the server's session is "chrome:<targetId>". */
  targetId?: string;
  message?: string;
}

/** The side panel's Start or Stop recording, as the server handles it: Start names the tab's session. */
export type PanelRecordRequest = { action: "start"; session: string; name?: string | undefined } | { action: "stop" } | { action: "accept"; name: string; accept: number[] | "all" };

/** What Start, Stop and Add checks answer: the recording's state, and a line for the person. */
export interface PanelRecordResult {
  state: "on" | "off";
  name: string;
  steps: number;
  message: string;
  /** Stop of a person recording: the checks proposed (record/propose.ts), numbered, for the person to tick. */
  proposed?: { n: number; text: string }[];
  /** After Stop: the library page that lists the recording, as a file:// URL. */
  library?: string;
}

/** A recording started, got a step, or ended (src/record/recorder.ts, RecordingNote). */
export interface RecordingState {
  state: "on" | "off";
  name: string;
  steps: number;
  actor: "person" | "agent";
  /** The session it records: "chrome:<targetId>" for a tab. */
  session?: string;
}

/**
 * The requests from the extension this relay answers, said in `hello`: an extension asks an older relay for none.
 * "record-fiori": its "record" starts in a Fiori tab too.
 */
const PANEL_REQUESTS = ["record", "record-fiori"];

/** A logon waits for SAP's logon page, then for SAP's answer. */
const LOGON_TIMEOUT_MS = 150_000;

/** Why the last extension that tried was turned away: a wrong pairing code, or another extension already connected. */
export type Refusal = "code" | "busy";

/**
 * What another copy of the server answers on GET /status?n=<nonce>&mac=<HMAC(code, "sap-gui-status-ask", n, "")>
 * (index.ts otherCopies). Only to a copy that holds this machine's pairing code (on a shared host, another
 * user's copy holds another one) does it say whether the extension is connected, with `mac` =
 * HMAC(code, "sap-gui-status-say", n, statusSigned(...)), so that a program squatting on the port cannot
 * claim it either.
 */
export interface CopyStatus {
  server: "sap-ui-automation";
  version: string;
  /** The extension is connected to that copy. */
  extension?: boolean;
  extensionVersion?: string;
  mac?: string;
}

/** What GET /status's `mac` covers besides the nonce. */
export function statusSigned(s: { version: string; extension: boolean; extensionVersion?: string | undefined }): string {
  return `${s.version}|${s.extension}|${s.extensionVersion ?? ""}`;
}

export interface ExtensionInfo {
  connected: boolean;
  extensionVersion?: string;
  userAgent?: string;
  /** Tabs the extension reported as allowed (known to the relay). */
  tabs: number;
  /** Connections to /extension since the relay started, authenticated or not: 0 means no extension ever tried. */
  attempts: number;
  lastRefusal?: Refusal;
  /** Playwright is connected. */
  cdpClient: boolean;
  /** Tabs the extension gave to another copy of the server (refused here as other_copy), and those copies' ports. */
  elsewhere?: { tabs: number; ports: number[] };
}

export interface RelayOptions {
  /** The pairing code (normalized or not). */
  code: string;
  /** One port instead of the range (SAP_EXTENSION_PORT); 0 picks any free port (tests). */
  port?: number;
  /** The server version, sent in `hello`. */
  version?: string;
  authTimeoutMs?: number;
  requestTimeoutMs?: number;
}

type Params = Record<string, unknown>;

interface CdpMessage {
  id?: number | undefined;
  sessionId?: string | undefined;
  method?: string;
  params?: Params;
  result?: unknown;
  error?: { message: string; code: number };
}

/** A CDP error to answer with. */
export class CdpError extends Error {
  constructor(
    message: string,
    readonly code = -32000,
    /** Why the extension refused (a logon's outcome: wrong_password, user_locked, multiple_logon...; other_copy), when it says. */
    readonly reason?: string,
    /** other_copy: the port of the copy of the server that holds the tab. */
    readonly copy?: number,
  ) {
    super(message);
  }
}

/** Called in the handler of the extension's frame that answers: nothing the extension sent after it is handled first. */
type Settle = (error: CdpError | undefined, result?: unknown) => void;

interface Extension {
  ws: WebSocket;
  /** Sends one message, encrypted (every frame after `welcome` is). */
  send(msg: Params): void;
  version: string;
  userAgent: string;
  pending: Map<number, Settle>;
  nextId: number;
  lastSeen: number;
}

interface TabState {
  tab: ExtensionTab;
  attached: boolean;
  /** Child sessions (OOPIFs, workers) learned from the tab's own Target.attachedToTarget events, by id, with their target: a frame's is its frame id. */
  children: Map<string, string>;
  /** Frames that moved to a process of their own: with no child session of theirs, on a site that is not shared. */
  away: Set<string>;
}

interface Alias {
  tabId: number;
  /** The session that asked for it (a `browser-<n>` session), which is told when it goes. */
  parent: string;
}

function isObject(v: unknown): v is Params {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** "Chrome/142.0.7444.59" → "142.0.7444.59". */
function chromeVersion(userAgent: string): string {
  return /(?:Chrome|Chromium)\/([\d.]+)/.exec(userAgent)?.[1] ?? "0.0.0.0";
}

/** Ends an upgrade request with a plain HTTP status. */
function refuse(socket: Duplex, status: number): void {
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ""}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export class ExtensionRelay {
  private readonly code: string;
  private readonly wantedPort: number | undefined;
  private readonly version: string;
  private readonly authTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  /** 32 random bytes, hex: the CDP path. Never written anywhere. */
  private readonly secret = randomBytes(32).toString("hex");
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  /** The extension's socket: frames past PRE_AUTH_MAX_BYTES are refused at their header until it pairs. */
  private readonly preAuth = new WebSocketServer({ noServer: true, maxPayload: PRE_AUTH_MAX_BYTES });
  private readonly sockets = new Set<WebSocket>();
  private unauthenticated = 0;
  private server: Server | undefined;
  private listeningPort = 0;
  private liveness: ReturnType<typeof setInterval> | undefined;

  private ext: Extension | undefined;
  private attempts = 0;
  private lastRefusal: Refusal | undefined;
  /** Calls of waitForExtension that wait: told true when an extension pairs, false when the relay closes. */
  private waiters: ((paired: boolean) => void)[] = [];

  private cdp: WebSocket | undefined;
  private autoAttach = false;
  private readonly tabs = new Map<number, TabState>();
  private readonly attaching = new Map<number, Promise<void>>();
  private readonly aliases = new Map<string, Alias>();
  private readonly browserSessions = new Set<string>();
  private nextSession = 0;
  /** Tabs the extension refused to attach because another copy of the server holds them: tab id -> that copy's port. */
  private readonly elsewhere = new Map<number, number>();

  constructor(options: RelayOptions) {
    this.code = options.code;
    this.wantedPort = options.port;
    this.version = options.version ?? "0.1.0";
    this.authTimeoutMs = options.authTimeoutMs ?? AUTH_TIMEOUT_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  /** Listens on 127.0.0.1: the one port asked for, else the first free port of the range. */
  async start(): Promise<{ port: number }> {
    if (this.server) return { port: this.listeningPort };
    const ports = this.wantedPort !== undefined ? [this.wantedPort] : EXTENSION_PORTS;
    const busy: number[] = [];
    for (const port of ports) {
      const server = createServer((req, res) => this.onHttp(req, res));
      server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => this.onUpgrade(req, socket, head));
      const ok = await new Promise<boolean>((resolve, reject) => {
        server.once("error", (e: NodeJS.ErrnoException) => (e.code === "EADDRINUSE" ? resolve(false) : reject(e)));
        server.listen(port, "127.0.0.1", () => resolve(true));
      });
      if (!ok) {
        busy.push(port);
        continue;
      }
      this.server = server;
      const address = server.address();
      this.listeningPort = typeof address === "object" && address ? address.port : port;
      this.liveness = setInterval(() => {
        if (this.ext && Date.now() - this.ext.lastSeen > SILENCE_MS) this.ext.ws.terminate();
      }, 20_000);
      this.liveness.unref();
      return { port: this.listeningPort };
    }
    throw new Error(`No free port for the extension relay: ${busy.join(", ")} are in use${this.wantedPort === undefined ? " (set SAP_EXTENSION_PORT to another port, and the same port in the extension's options)" : ""}.`);
  }

  get port(): number {
    return this.listeningPort;
  }

  /** The browser endpoint for Playwright's connectOverCDP. */
  get cdpUrl(): string {
    return `ws://127.0.0.1:${this.listeningPort}/cdp/${this.secret}`;
  }

  extensionInfo(): ExtensionInfo {
    const info: ExtensionInfo = { connected: !!this.ext, tabs: this.tabs.size, attempts: this.attempts, cdpClient: !!this.cdp };
    if (this.ext) {
      info.extensionVersion = this.ext.version;
      info.userAgent = this.ext.userAgent;
    }
    if (this.lastRefusal) info.lastRefusal = this.lastRefusal;
    if (this.elsewhere.size) info.elsewhere = { tabs: this.elsewhere.size, ports: [...new Set(this.elsewhere.values())].filter((p) => p > 0).sort((a, b) => a - b) };
    return info;
  }

  /** True once an extension is authenticated, false after `ms` without one. */
  waitForExtension(ms: number): Promise<boolean> {
    if (this.ext) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (paired: boolean) => {
        clearTimeout(timer);
        resolve(paired);
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== done);
        resolve(false);
      }, ms);
      timer.unref?.();
      this.waiters.push(done);
    });
  }

  async close(): Promise<void> {
    if (this.liveness) clearInterval(this.liveness);
    for (const w of this.waiters.splice(0)) w(false);
    // A close frame first, so the extension sees 1001 and not a dropped socket; sockets that do not answer are cut.
    const open = [...this.sockets];
    const ended = open.map((ws) => new Promise<void>((resolve) => ws.once("close", () => resolve())));
    for (const ws of open) ws.close(1001, "the server is stopping");
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(ended), new Promise<void>((resolve) => (timer = setTimeout(resolve, CLOSE_GRACE_MS)))]);
    clearTimeout(timer);
    for (const ws of open) ws.terminate();
    this.wss.close();
    this.preAuth.close();
    const server = this.server;
    this.server = undefined;
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  // ─── Connections ─────────────────────────────────────────────────────

  /**
   * Plain HTTP: 404, but GET /status for another copy of the server (index.ts otherCopies), so that a copy the
   * extension is not connected to can say which one it is. Never for a web page (an Origin header) or a name
   * other than 127.0.0.1 or localhost (DNS rebinding). Whether an extension is connected is said only to a copy
   * that proves it holds the pairing code, and signed; anyone else learns what the hello says.
   */
  private onHttp(req: IncomingMessage, res: ServerResponse): void {
    let url: URL | undefined;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {}
    const host = req.headers.host ?? "";
    const local = host === `127.0.0.1:${this.listeningPort}` || host === `localhost:${this.listeningPort}`;
    if (req.method === "GET" && url?.pathname === "/status" && req.headers.origin === undefined && local) {
      const n = url.searchParams.get("n") ?? "";
      const mac = url.searchParams.get("mac") ?? "";
      let status: CopyStatus = { server: "sap-ui-automation", version: this.version };
      if (n.length >= 16 && n.length <= 64 && sameSecret(mac, hmac(this.code, "sap-gui-status-ask", n, ""))) {
        const said = { version: this.version, extension: !!this.ext, ...(this.ext ? { extensionVersion: this.ext.version } : {}) };
        status = { server: "sap-ui-automation", ...said, mac: hmac(this.code, "sap-gui-status-say", n, statusSigned(said)) };
      }
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(status));
      return;
    }
    res.statusCode = 404;
    res.end();
  }

  private onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on("error", () => {});
    let path: string;
    try {
      // "//" and other paths the URL parser refuses: a 400, never an exception that ends the server.
      path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    } catch {
      return refuse(socket, 400);
    }
    const origin = req.headers.origin;
    if (path === "/extension") {
      if (!origin?.startsWith("chrome-extension://")) return refuse(socket, 403);
      if (this.unauthenticated >= MAX_UNAUTHENTICATED) return refuse(socket, 503);
      this.preAuth.handleUpgrade(req, socket, head, (ws) => this.onExtensionSocket(ws));
      return;
    }
    if (path.startsWith("/cdp/") && sameSecret(path, `/cdp/${this.secret}`)) {
      if (origin !== undefined) return refuse(socket, 403);
      if (this.cdp) return refuse(socket, 409);
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onCdpSocket(ws));
      return;
    }
    refuse(socket, 404);
  }

  private track(ws: WebSocket): void {
    this.sockets.add(ws);
    ws.on("close", () => this.sockets.delete(ws));
    ws.on("error", () => {});
  }

  private onExtensionSocket(ws: WebSocket): void {
    this.track(ws);
    this.attempts++;
    this.unauthenticated++;
    let counted = true;
    const uncount = () => {
      if (counted) this.unauthenticated--;
      counted = false;
    };
    const nS = randomBytes(16).toString("base64");
    let authed = false;
    let inbound: FrameCipher | undefined;
    const timer = setTimeout(() => {
      if (!authed) ws.close(4000, "no auth");
    }, this.authTimeoutMs);
    ws.send(JSON.stringify({ type: "hello", v: 1, nonce: nS, server: "sap-ui-automation", version: this.version, requests: PANEL_REQUESTS }));
    ws.on("message", (bytes: Buffer, isBinary: boolean) => {
      if (authed) {
        // After `welcome` only encrypted binary frames: anything else is a process in the middle, or a bug.
        let text: string;
        try {
          if (!isBinary || !inbound) throw new Error("text frame");
          text = inbound.open(bytes);
        } catch {
          ws.close(4003, "frame does not decrypt");
          return;
        }
        let msg: unknown;
        try {
          msg = JSON.parse(text);
        } catch {
          return;
        }
        // A socket that is no longer the extension (closed by the relay, then replaced) answers nothing.
        if (isObject(msg) && this.ext?.ws === ws) this.onExtensionMessage(msg);
        return;
      }
      if (isBinary || bytes.length > PRE_AUTH_MAX_BYTES) {
        ws.close(1009, "expected auth");
        return;
      }
      let msg: unknown;
      try {
        msg = JSON.parse(bytes.toString("utf8"));
      } catch {
        ws.close(4000, "not JSON");
        return;
      }
      if (!isObject(msg)) return;
      clearTimeout(timer);
      const nE = msg.nonce;
      const mac = msg.mac;
      if (msg.type !== "auth" || typeof nE !== "string" || typeof mac !== "string" || !nE || nE.length > 64) {
        ws.close(4000, "expected auth");
        return;
      }
      if (!sameSecret(mac, hmac(this.code, "sap-gui-ext", nS, nE))) {
        this.lastRefusal = "code";
        ws.send(JSON.stringify({ type: "refused", reason: "code" }));
        ws.close(4001, "code");
        return;
      }
      // An extension that sent its close (a reconnect) is gone, though its socket has not closed yet.
      if (this.ext && this.ext.ws.readyState !== WebSocket.OPEN) this.extensionGone();
      if (this.ext) {
        this.lastRefusal = "busy";
        ws.send(JSON.stringify({ type: "refused", reason: "busy" }));
        ws.close(4002, "busy");
        return;
      }
      authed = true;
      uncount();
      raiseMaxPayload(ws, MAX_FRAME_BYTES);
      this.lastRefusal = undefined;
      inbound = new FrameCipher(sessionKey(this.code, "sap-gui-key-e2s", nS, nE));
      const outbound = new FrameCipher(sessionKey(this.code, "sap-gui-key-s2e", nS, nE));
      // The last frame in clear; everything after it is sealed with the session keys.
      ws.send(JSON.stringify({ type: "welcome", mac: hmac(this.code, "sap-gui-srv", nS, nE) }));
      this.ext = {
        ws,
        send: (m) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(outbound.seal(JSON.stringify(m)), { binary: true });
        },
        version: typeof msg.extensionVersion === "string" ? msg.extensionVersion.slice(0, 40) : "",
        userAgent: typeof msg.userAgent === "string" ? msg.userAgent.slice(0, 400) : "",
        pending: new Map(),
        nextId: 0,
        lastSeen: Date.now(),
      };
      if (this.panel) this.ext.send({ type: "panel", ...this.panel });
      if (this.lastRecording) this.ext.send(this.lastRecording);
      for (const w of this.waiters.splice(0)) w(true);
    });
    ws.on("close", () => {
      clearTimeout(timer);
      uncount();
      if (this.ext?.ws === ws) this.extensionGone();
    });
  }

  private onCdpSocket(ws: WebSocket): void {
    this.track(ws);
    if (!this.ext) {
      ws.close(1011, "the SAP UI MCP extension is not connected");
      return;
    }
    this.cdp = ws;
    ws.on("message", (data) => {
      let msg: unknown;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (isObject(msg)) this.onCdpCommand(msg as CdpMessage);
    });
    ws.on("close", () => {
      if (this.cdp === ws) this.cdpGone();
    });
  }

  /** The extension went away: Playwright must see a disconnect, not a browser that stopped answering. */
  private extensionGone(): void {
    const ext = this.ext;
    this.ext = undefined;
    if (ext) for (const settle of ext.pending.values()) settle(new CdpError("The SAP UI MCP extension disconnected"));
    this.tabs.clear();
    this.aliases.clear();
    this.elsewhere.clear();
    this.cdp?.close(1011, "the SAP UI MCP extension disconnected");
  }

  /** Playwright went away: detach every tab, so Chrome's "is debugging this browser" bar goes. */
  private cdpGone(): void {
    this.cdp = undefined;
    this.autoAttach = false;
    this.aliases.clear();
    this.browserSessions.clear();
    for (const [tabId, state] of this.tabs) {
      if (!state.attached) continue;
      state.attached = false;
      state.children.clear();
    state.away.clear();
      this.request("detach", { tabId }).catch(() => {});
    }
  }

  // ─── Extension side ──────────────────────────────────────────────────

  /** The SAP systems the user registered in the extension: name, address, client, user; never a password. */
  async systems(): Promise<ExtensionSystem[]> {
    const r = await this.request("systems");
    return isObject(r) && Array.isArray(r.systems) ? (r.systems.filter(isObject) as unknown as ExtensionSystem[]) : [];
  }

  /**
   * Asks the extension to open a registered system and log on: it fills SAP's logon page itself, in a tab
   * withdrawn from this relay until the logon is over. The answer says who is logged on, or why not.
   */
  async logon(system: string, options: LogonOptions = {}): Promise<LogonResult> {
    const params = { system, ...(options.otherLogons ? { otherLogons: options.otherLogons } : {}), ...(options.newSession ? { newSession: true } : {}) };
    return (await this.request("logon", params, Math.max(this.requestTimeoutMs, LOGON_TIMEOUT_MS))) as LogonResult;
  }

  /** What the extension's side panel shows of this server (the agent, what it may do); sent again on every connection. */
  private panel?: Params;

  /** Tells the side panel who the agent is and what it may do. */
  setPanel(info: Params): void {
    this.panel = info;
    this.ext?.send({ type: "panel", ...info });
  }

  /** One step of the agent, for the side panel's activity list. Nothing waits for an answer; without an extension it is dropped. */
  tell(event: Params): void {
    this.ext?.send({ type: "activity", ...event });
  }

  /** Handles the side panel's Start and Stop recording; without one the panel is told this server cannot. */
  private recordHandler?: (req: PanelRecordRequest) => Promise<PanelRecordResult>;
  /** The extension's managed policy turns recording off (`recordingDisabled`): no person recording in its tabs. */
  private recordingDisabled = false;

  /** Why a person recording may not run in the extension's tabs now, or undefined. */
  get recordingRefused(): string | undefined {
    return this.recordingDisabled ? "Your organization turned recording off in the SAP UI MCP extension (policy recordingDisabled). Nothing was recorded." : undefined;
  }

  /** The last recording note, sent again when the extension connects. */
  private lastRecording?: Params;
  /** The tab of the recording's session, once known: kept when the relay forgets its tabs (the extension reconnected). */
  private recordingTab?: { session: string; tabId: number };

  onRecord(handler: (req: PanelRecordRequest) => Promise<PanelRecordResult>): void {
    this.recordHandler = handler;
  }

  /** A recording started, got a step, or ended: the side panel shows it, and the toolbar icon a badge. */
  recording(state: RecordingState): void {
    const note = this.recordingNote(state);
    this.lastRecording = note;
    this.ext?.send(note);
  }

  private recordingNote(s: RecordingState): Params {
    const targetId = s.session?.startsWith("chrome:") ? s.session.slice("chrome:".length) : undefined;
    const tab = targetId ? this.tabByTarget(targetId) : undefined;
    if (tab && s.session) this.recordingTab = { session: s.session, tabId: tab.tab.tabId };
    const tabId = tab?.tab.tabId ?? (s.session && this.recordingTab?.session === s.session ? this.recordingTab.tabId : undefined);
    return { type: "recording", state: s.state, name: s.name.slice(0, 120), steps: s.steps, actor: s.actor, ...(tabId !== undefined ? { tabId } : {}) };
  }

  /** A request from the extension (`{type:"request", rid, op}`): answered with `{type:"reply", rid, result|error}`. */
  private async onPanelRequest(msg: Params): Promise<void> {
    const ext = this.ext;
    const rid = msg.rid;
    if (!ext || !((typeof rid === "number" && Number.isSafeInteger(rid)) || (typeof rid === "string" && rid.length > 0 && rid.length <= 64))) return;
    try {
      const result = await this.panelRequest(msg);
      ext.send({ type: "reply", rid, result });
    } catch (e) {
      ext.send({ type: "reply", rid, error: { message: (e instanceof Error ? e.message : String(e)).slice(0, 600) } });
    }
  }

  private async panelRequest(msg: Params): Promise<PanelRecordResult> {
    if (msg.op !== "record") throw new CdpError(`Unknown request "${String(msg.op).slice(0, 40)}".`);
    if (msg.action !== "start" && msg.action !== "stop" && msg.action !== "accept") throw new CdpError('A record request says "start", "stop" or "accept".');
    const handler = this.recordHandler;
    if (!handler) throw new CdpError("This agent cannot record from the side panel. Update sap-ui-automation, or run: sap-ui-automation record start --person.");
    if (msg.action === "stop") return handler({ action: "stop" });
    // Add checks: only the recording's file changes (record/propose.ts), so the policy that refuses Start does not refuse it.
    if (msg.action === "accept") {
      if (typeof msg.name !== "string" || !msg.name.trim() || msg.name.length > 120) throw new CdpError("An accept request names the recording.");
      const picked = msg.accept;
      const ok = picked === "all" || (Array.isArray(picked) && picked.length > 0 && picked.length <= 50 && picked.every((n) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 50));
      if (!ok) throw new CdpError('An accept request takes "all" or the numbers of the proposed checks.');
      return handler({ action: "accept", name: msg.name.trim(), accept: picked === "all" ? "all" : (picked as number[]) });
    }
    const refused = this.recordingRefused;
    if (refused) throw new CdpError(refused);
    if (typeof msg.tabId !== "number" || !Number.isInteger(msg.tabId)) throw new CdpError("A record request names its tab.");
    const tab = await this.sharedTab(msg.tabId);
    if (!tab) throw new CdpError("This tab is not shared with the agent. Add its SAP system in the side panel, then try again.");
    const name = typeof msg.name === "string" && msg.name.trim() ? msg.name.trim().slice(0, 80) : undefined;
    return handler({ action: "start", session: `chrome:${tab.targetId}`, ...(name ? { name } : {}) });
  }

  /** A tab the extension shares, by its id: the extension's own list when the relay has not heard of it yet. */
  private async sharedTab(tabId: number): Promise<ExtensionTab | undefined> {
    const known = this.tabs.get(tabId);
    if (known) return known.tab;
    const listed = await this.request("tabs");
    const tabs = isObject(listed) && Array.isArray(listed.tabs) ? (listed.tabs.filter((t) => isObject(t) && typeof t.tabId === "number" && typeof t.targetId === "string") as unknown as ExtensionTab[]) : [];
    for (const tab of tabs) this.remember(tab);
    return this.tabs.get(tabId)?.tab;
  }

  /** Sends a request to the extension; resolves with its `result`. */
  private request(type: string, fields: Params = {}, timeoutMs = this.requestTimeoutMs): Promise<unknown> {
    return new Promise((resolve, reject) => this.call(type, fields, timeoutMs, (error, result) => (error ? reject(error) : resolve(result))));
  }

  /**
   * Sends a request to the extension; `settle` gets its answer synchronously, in the handler of the frame that
   * carries it. A CDP client relies on that: a session's events the extension sent after an answer must not
   * reach the client before it (a promise hop would let the events of the same chunk go first).
   */
  private call(type: string, fields: Params, timeoutMs: number, settle: Settle): void {
    const ext = this.ext;
    if (!ext) return settle(new CdpError("The SAP UI MCP extension is not connected"));
    const id = ++ext.nextId;
    const timer = setTimeout(() => {
      if (ext.pending.delete(id)) settle(new CdpError(`The SAP UI MCP extension did not answer "${type}" within ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    timer.unref?.();
    ext.pending.set(id, (error, result) => {
      clearTimeout(timer);
      settle(error, result);
    });
    ext.send({ ...fields, id, type });
  }

  private onExtensionMessage(msg: Params): void {
    const ext = this.ext;
    if (!ext) return;
    ext.lastSeen = Date.now();
    if (typeof msg.id === "number") {
      const settle = ext.pending.get(msg.id);
      if (!settle) return;
      ext.pending.delete(msg.id);
      if (isObject(msg.error))
        settle(
          new CdpError(
            String(msg.error.message ?? "extension error"),
            typeof msg.error.code === "number" ? msg.error.code : -32000,
            typeof msg.error.reason === "string" ? msg.error.reason : undefined,
            Number.isInteger(msg.error.copy) ? (msg.error.copy as number) : undefined,
          ),
        );
      else settle(undefined, msg.result);
      return;
    }
    switch (msg.type) {
      case "ping":
        ext.send({ type: "pong" });
        return;
      case "request":
        void this.onPanelRequest(msg);
        return;
      case "settings":
        this.recordingDisabled = msg.recordingDisabled === true;
        // IT turned recording off while a person recording runs: it ends now, saved as it is.
        if (this.recordingDisabled && this.lastRecording?.state === "on" && this.lastRecording.actor === "person") this.recordHandler?.({ action: "stop" }).catch(() => {});
        return;
      case "event":
        if (typeof msg.tabId === "number" && typeof msg.method === "string") this.onTabEvent(msg.tabId, msg.method, isObject(msg.params) ? msg.params : {}, typeof msg.sessionId === "string" ? msg.sessionId : undefined);
        return;
      case "tabAdded":
        if (isObject(msg.tab) && typeof msg.tab.tabId === "number") {
          // Offered (again): no other copy holds it now, as far as the extension knows.
          this.elsewhere.delete(msg.tab.tabId);
          const state = this.remember(msg.tab as unknown as ExtensionTab);
          if (this.cdp && this.autoAttach) this.autoAttachTab(state.tab.tabId);
        }
        return;
      case "tabRemoved":
        if (typeof msg.tabId === "number") this.dropTab(msg.tabId, true);
        return;
      case "detached":
        if (typeof msg.tabId === "number") this.dropTab(msg.tabId, false);
        return;
    }
  }

  private remember(tab: ExtensionTab): TabState {
    const state = this.tabs.get(tab.tabId);
    if (state) {
      state.tab = tab;
      return state;
    }
    const fresh: TabState = { tab, attached: false, children: new Map(), away: new Set() };
    this.tabs.set(tab.tabId, fresh);
    return fresh;
  }

  private onTabEvent(tabId: number, method: string, params: Params, sessionId: string | undefined): void {
    const state = this.tabs.get(tabId);
    if (!state?.attached) return;
    const child = params.sessionId;
    if (method === "Target.attachedToTarget" && typeof child === "string") state.children.set(child, isObject(params.targetInfo) ? String(params.targetInfo.targetId ?? "") : "");
    else if (method === "Target.detachedFromTarget" && typeof child === "string") state.children.delete(child);
    if (typeof params.frameId === "string") {
      if (method === "Page.frameDetached") params.reason === "swap" ? state.away.add(params.frameId) : state.away.delete(params.frameId);
      // A frame back from a site that is not shared: Chrome tells of it as new, and Playwright, never told of a session
      // of its own there, still holds the old one. It would throw, and take the server down with it.
      if (method === "Page.frameAttached" && state.away.delete(params.frameId) && ![...state.children.values()].includes(params.frameId))
        this.toCdp({ method: "Page.frameDetached", params: { frameId: params.frameId, reason: "remove" }, sessionId: sessionId ?? `tab-${tabId}` });
    }
    if (!sessionId && method === "Page.frameNavigated" && isObject(params.frame) && !params.frame.parentId && typeof params.frame.url === "string") state.tab.url = params.frame.url;
    this.toCdp({ method, params, sessionId: sessionId ?? `tab-${tabId}` });
  }

  /** Auto-attaches a newly shared tab; retries once on a transient attach error (e.g. a tab mid-navigation). */
  private autoAttachTab(tabId: number): void {
    const cdp = this.cdp;
    this.attachTab(tabId).catch((e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e);
      // Another copy of the server holds the tab: it comes back with tabAdded once that copy lets go.
      if ((e instanceof CdpError && e.reason === "other_copy") || /logon page|not shared|not connected|disconnected/i.test(msg)) return;
      if (this.cdp !== cdp || !this.cdp || !this.autoAttach || !this.tabs.has(tabId)) return;
      const timer = setTimeout(() => {
        if (this.cdp === cdp && this.cdp && this.autoAttach && this.tabs.has(tabId) && !this.tabs.get(tabId)?.attached) {
          this.attachTab(tabId).catch(() => {});
        }
      }, 200);
      timer.unref?.();
    });
  }

  /** Attaches the debugger to a tab once; announces it to Playwright when root auto-attach is on. */
  private attachTab(tabId: number): Promise<void> {
    if (this.tabs.get(tabId)?.attached) return Promise.resolve();
    const running = this.attaching.get(tabId);
    if (running) return running;
    const cdp = this.cdp;
    // Settled in the answer's own handler, so the tab's events the extension sent after it are forwarded, not dropped.
    const p = new Promise<void>((resolve, reject) =>
      this.call("attach", { tabId }, this.requestTimeoutMs, (error, result) => {
        if (error?.reason === "other_copy") this.elsewhere.set(tabId, error.copy ?? 0);
        if (error) return reject(error);
        this.elsewhere.delete(tabId);
        const tab = isObject(result) && isObject(result.tab) ? (result.tab as unknown as ExtensionTab) : this.tabs.get(tabId)?.tab;
        if (!tab) return reject(new CdpError(`The extension did not describe tab ${tabId}`));
        if (this.cdp !== cdp || !this.cdp || !this.tabs.has(tabId)) {
          // Playwright left or the tab was removed while the debugger attached: leave the tab as it was.
          this.request("detach", { tabId }).catch(() => {});
          return resolve();
        }
        const state = this.remember(tab);
        state.attached = true;
        if (this.autoAttach) this.toCdp({ method: "Target.attachedToTarget", params: { sessionId: `tab-${tabId}`, targetInfo: this.targetInfo(state.tab), waitingForDebugger: false } });
        resolve();
      }),
    ).finally(() => this.attaching.delete(tabId));
    this.attaching.set(tabId, p);
    return p;
  }

  /** A tab left (closed, left the allowed origins, sharing paused) or Chrome detached it: its sessions end. */
  private dropTab(tabId: number, forget: boolean): void {
    if (forget) this.elsewhere.delete(tabId);
    const state = this.tabs.get(tabId);
    if (!state) return;
    if (forget) this.tabs.delete(tabId);
    const wasAttached = state.attached;
    state.attached = false;
    state.children.clear();
    state.away.clear();
    for (const [alias, a] of this.aliases) {
      if (a.tabId !== tabId) continue;
      this.aliases.delete(alias);
      this.toCdp({ method: "Target.detachedFromTarget", params: { sessionId: alias, targetId: state.tab.targetId }, sessionId: a.parent });
    }
    if (wasAttached && this.autoAttach) this.toCdp({ method: "Target.detachedFromTarget", params: { sessionId: `tab-${tabId}`, targetId: state.tab.targetId } });
  }

  // ─── CDP side ────────────────────────────────────────────────────────

  private toCdp(msg: CdpMessage): void {
    if (!this.cdp || this.cdp.readyState !== WebSocket.OPEN) return;
    const out: CdpMessage = { ...msg };
    if (!out.sessionId) delete out.sessionId;
    this.cdp.send(JSON.stringify(out));
  }

  private onCdpCommand(msg: CdpMessage): void {
    const { id, sessionId } = msg;
    const answer = (e: unknown, result?: unknown) =>
      this.toCdp(e ? { id, sessionId, error: { code: e instanceof CdpError ? e.code : -32000, message: (e as Error).message } } : { id, sessionId, result });
    try {
      if (typeof msg.method !== "string") throw new CdpError("Message has no method", -32600);
      const params = isObject(msg.params) ? msg.params : {};
      if (!sessionId || this.browserSessions.has(sessionId)) {
        this.browserCommand(msg.method, params, sessionId || undefined).then((r) => answer(undefined, r), answer);
        return;
      }
      const route = this.route(sessionId);
      if (!route) throw new CdpError(`No session with given id: ${sessionId}`);
      const fields: Params = { tabId: route.tabId, method: msg.method };
      if (route.child) fields.sessionId = route.child;
      if (Object.keys(params).length) fields.params = params;
      // Answered in the extension frame's own handler: before the session's events that came after it (SAP-88).
      this.call("cdp", fields, this.requestTimeoutMs, (e, r) => answer(e, isObject(r) && isObject(r.result) ? r.result : {}));
    } catch (e) {
      answer(e);
    }
  }

  /** The tab, and the child session on it, a client session id stands for. */
  private route(sessionId: string): { tabId: number; child?: string } | undefined {
    const alias = this.aliases.get(sessionId);
    if (alias) return { tabId: alias.tabId };
    const root = /^tab-(\d+)$/.exec(sessionId);
    if (root) {
      const tabId = Number(root[1]);
      return this.tabs.get(tabId)?.attached ? { tabId } : undefined;
    }
    for (const [tabId, state] of this.tabs) if (state.attached && state.children.has(sessionId)) return { tabId, child: sessionId };
    return undefined;
  }

  private targetInfo(tab: ExtensionTab, attached = true): Params {
    const info: Params = { targetId: tab.targetId, type: "page", title: tab.title, url: tab.url, attached, canAccessOpener: false, browserContextId: BROWSER_CONTEXT_ID };
    const opener = tab.openerTabId !== undefined ? this.tabs.get(tab.openerTabId) : undefined;
    if (opener) info.openerId = opener.tab.targetId;
    return info;
  }

  private tabByTarget(targetId: unknown): TabState | undefined {
    for (const state of this.tabs.values()) if (state.tab.targetId === targetId) return state;
    return undefined;
  }

  /** Commands on the browser session (or a `browser-<n>` session): answered here, never sent to a tab. */
  private async browserCommand(method: string, params: Params, sessionId: string | undefined): Promise<unknown> {
    switch (method) {
      case "Browser.getVersion": {
        const userAgent = this.ext?.userAgent ?? "";
        return { protocolVersion: "1.3", product: `Chrome/${chromeVersion(userAgent)}`, revision: "", userAgent, jsVersion: "" };
      }
      // Playwright with noDefaults never asks; answered for other clients. Chrome downloads to the user's own folder.
      case "Browser.setDownloadBehavior":
        return {};
      case "Browser.close":
      case "Target.createTarget":
      case "Target.closeTarget":
      case "Target.createBrowserContext":
      case "Target.disposeBrowserContext":
        throw new CdpError(`${method} is refused: through the extension the server never opens or closes your tabs or browser`);
      case "Target.setAutoAttach": {
        // Only the root session announces tabs; a browser-<n> session asking the same would get duplicate pages.
        if (sessionId) return {};
        if (!params.autoAttach) {
          this.autoAttach = false;
          return {};
        }
        this.autoAttach = true;
        const listed = await this.request("tabs");
        const tabs = isObject(listed) && Array.isArray(listed.tabs) ? (listed.tabs as ExtensionTab[]) : [];
        for (const tab of tabs) this.remember(tab);
        for (const tab of tabs) await this.attachTab(tab.tabId).catch(() => {});
        return {};
      }
      case "Target.setDiscoverTargets":
        return {};
      case "Target.getBrowserContexts":
        return { browserContextIds: [] };
      case "Target.getTargets":
        return { targetInfos: [...this.tabs.values()].map((s) => this.targetInfo(s.tab, s.attached)) };
      case "Target.getTargetInfo": {
        if (params.targetId === undefined || params.targetId === BROWSER_TARGET_ID)
          return { targetInfo: { targetId: BROWSER_TARGET_ID, type: "browser", title: "", url: "", attached: true, canAccessOpener: false } };
        const state = this.tabByTarget(params.targetId);
        if (!state) throw new CdpError("No target with given id found");
        return { targetInfo: this.targetInfo(state.tab, state.attached) };
      }
      case "Target.attachToBrowserTarget": {
        const id = `browser-${++this.nextSession}`;
        this.browserSessions.add(id);
        return { sessionId: id };
      }
      case "Target.attachToTarget": {
        const state = this.tabByTarget(params.targetId);
        if (!state) throw new CdpError("No target with given id found");
        await this.attachTab(state.tab.tabId);
        const alias = `tab-${state.tab.tabId}-${++this.nextSession}`;
        this.aliases.set(alias, { tabId: state.tab.tabId, parent: sessionId ?? "" });
        return { sessionId: alias };
      }
      case "Target.detachFromTarget": {
        const target = params.sessionId;
        if (typeof target !== "string") throw new CdpError("Target.detachFromTarget needs a sessionId");
        const alias = this.aliases.get(target);
        if (alias) {
          this.aliases.delete(target);
          this.toCdp({ method: "Target.detachedFromTarget", params: { sessionId: target, targetId: this.tabs.get(alias.tabId)?.tab.targetId ?? "" }, sessionId: alias.parent });
          return {};
        }
        const root = /^tab-(\d+)$/.exec(target);
        const tabId = root ? Number(root[1]) : NaN;
        if (this.tabs.get(tabId)?.attached) {
          await this.request("detach", { tabId }).catch(() => {});
          this.dropTab(tabId, false);
          return {};
        }
        throw new CdpError(`No session with given id: ${target}`);
      }
      case "Target.activateTarget": {
        const state = this.tabByTarget(params.targetId);
        if (!state?.attached) throw new CdpError("No target with given id found");
        await this.request("cdp", { tabId: state.tab.tabId, method: "Page.bringToFront" });
        return {};
      }
    }
    throw new CdpError(`${method} is not available through the extension`);
  }
}
