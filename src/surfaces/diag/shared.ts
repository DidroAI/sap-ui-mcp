/**
 * The shared DIAG router: one process per user and port that owns the
 * router, so that SAP GUI's routed logons outlive the MCP servers, the CLI
 * daemon and the doctor runs that read them.
 *
 * Owner. The router process belongs to no reader. The first reader that
 * needs it (an MCP server, the CLI daemon, doctor, `sessions`) starts it,
 * detached, when none answers; `sap-ui-automation diag-router start` does
 * the same by hand. It runs with the SAP_DIAG_PORT, SAP_DIAG_CAPTURE and
 * SAP_DIAG_IDLE of the reader that started it; its status says which.
 *
 * Attaching. A reader connects to the router's local socket (a Unix domain
 * socket in the user's private state directory, a named pipe on Windows)
 * and sends one JSON line with the token from the router's token file
 * (readable by the user only), as the CLI daemon does. The router answers
 * one JSON line (its status), then frames: every connection open now, read
 * from its start (hub.ts keeps the history), then each byte as it passes.
 * Each reader decodes for itself; a reader that detaches or exits takes
 * nothing with it. A reader whose link breaks while the router runs
 * attaches again and goes on where it was (`have`); one that finds another
 * router (`instance`) drops what it read of the old one.
 *
 * Lifetime. The router never exits while a SAP GUI connection goes through
 * it. With none and no reader attached it exits after SAP_DIAG_IDLE minutes
 * (default 30; 0 keeps it). `sap-ui-automation diag-router stop` stops it
 * on purpose: the routed logons drop, the readers are told, and the next
 * reader that needs a router starts a new one.
 *
 * Frames: a 4-byte big-endian length of what follows, a kind byte, a
 * 4-byte connection id, then the payload.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer as createNetServer, type Socket } from "node:net";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { answers, DaemonUnreachable, type Env, readTokenFile, sendLine, stateDir, underLock } from "../../core/local.js";
import type { DoctorCheck } from "../../core/types.js";
import { type ConnectionStatus, type DecodeHealth, HISTORY_LIMIT, type HubOpen, type HubSubscriber, RouterHub } from "./hub.js";
import { diagPort, listenFix } from "./port.js";
import type { RouterOptions } from "./router.js";

/** Changed when the frames or the requests change: a router of another protocol is not attached to. */
export const PROTOCOL = 1;

/** What the router relays and reads. */
export const TRANSPORT = "SAP GUI's DIAG protocol over SAP NI, unencrypted, through a SAProuter on 127.0.0.1; SNC-encrypted connections are relayed but cannot be read (not supported)";

function packageVersion(): string {
  try {
    return (JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version?: string }).version ?? "unknown";
  } catch {
    return "unknown";
  }
}
export const ROUTER_VERSION = packageVersion();

/**
 * Where the router for a port is found, and its files. The token file holds
 * the token and where the router listens: on Unix a socket in the private
 * state directory (`socket`), on Windows a named pipe of a random name, so
 * that another user of the machine cannot take the name first.
 */
export interface RouterAddress {
  port: number;
  /** Unix: the socket path. Windows: none, the router picks a pipe name. */
  socket: string | undefined;
  tokenFile: string;
  logFile: string;
  lockFile: string;
  stateDir: string;
}

export function routerAddress(env: Env, port: number, platform: NodeJS.Platform = process.platform): RouterAddress {
  const dir = stateDir(env, platform);
  const name = `diag-${port}`;
  return { port, socket: platform === "win32" ? undefined : join(dir, `${name}.sock`), tokenFile: join(dir, `${name}.token`), logFile: join(dir, `${name}.log`), lockFile: join(dir, `${name}.lock`), stateDir: dir };
}

/** What the token file says: the token, and where the router listens. */
export function readRouterFile(address: RouterAddress): { token: string; path: string } | undefined {
  const raw = readTokenFile(address.tokenFile);
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as { token?: unknown; path?: unknown };
    return typeof v.token === "string" && typeof v.path === "string" ? { token: v.token, path: v.path } : undefined;
  } catch {
    return undefined;
  }
}

export interface ClientInfo {
  name: string;
  pid: number;
}

export type RouterRequest =
  | { token: string; op: "status" }
  | { token: string; op: "stop"; by?: string }
  | { token: string; op: "attach"; protocol: number; client: ClientInfo; instance?: string; have?: [number, number][] };

export type RouterResponse =
  | { ok: true; status: RouterStatus }
  | { ok: true; stopped: true }
  | { ok: false; code: "token" | "bad-request" | "protocol"; error: string };

export interface RouterStatus {
  protocol: number;
  instance: string;
  pid: number;
  version: string;
  startedAt: string;
  /** The reader that started it. */
  startedBy?: string;
  port: number;
  listening: boolean;
  listenError?: { message: string; code?: string };
  transport: string;
  /** Minutes without a connection and a reader before it exits; 0: never. */
  idle: { minutes: number; idleSince?: string; exitsAt?: string };
  capture: boolean;
  historyLimit: number;
  clients: { name: string; pid: number; since: string }[];
  connections: ConnectionStatus[];
  events: string[];
}

/** SAP_DIAG_IDLE in milliseconds: minutes, default 30; 0 never exits. */
export function routerIdleMs(env: Env): number {
  const raw = (env.SAP_DIAG_IDLE ?? "").trim();
  if (!raw) return 30 * 60_000;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`SAP_DIAG_IDLE is minutes, 0 or more (got "${env.SAP_DIAG_IDLE}")`);
  return n * 60_000;
}

/** SAP_DIAG_ROUTER: the shared router (default), or one inside this process ("process"). */
export function routerMode(env: Env): "shared" | "process" {
  const v = (env.SAP_DIAG_ROUTER ?? "").trim().toLowerCase();
  if (!v || v === "shared") return "shared";
  if (v === "process") return "process";
  throw new Error(`SAP_DIAG_ROUTER must be shared or process (got "${env.SAP_DIAG_ROUTER}")`);
}

/** Who this process is, for the router's list of readers. */
export function clientName(argv: string[] = process.argv): string {
  const entry = basename(argv[1] ?? "");
  if (!/^(cli\.[jt]s|sap-ui-automation|sap-gui)(\.cmd)?$/i.test(entry)) return entry || "a process";
  const cmd = argv[2];
  if (!cmd) return "MCP server";
  if (cmd === "daemon") return "CLI daemon";
  return `sap-ui-automation ${cmd}`;
}

// ---- frames ----

const FRAME = { open: 1, gui: 2, sap: 3, close: 4, ready: 5, event: 6, stopped: 7, lost: 8 } as const;
const EMPTY = Buffer.alloc(0);
/** The most a request line may hold. */
const MAX_REQUEST = 1 << 16;

function writeFrame(s: Socket, kind: number, id: number, payload: Buffer = EMPTY): void {
  const head = Buffer.allocUnsafe(9);
  head.writeUInt32BE(5 + payload.length, 0);
  head[4] = kind;
  head.writeUInt32BE(id, 5);
  s.write(head);
  if (payload.length) s.write(payload);
}

const json = (v: unknown) => Buffer.from(JSON.stringify(v), "utf8");

/** Splits a byte stream into frames. */
class FrameReader {
  private buf: Buffer = EMPTY;
  constructor(private readonly on: (kind: number, id: number, payload: Buffer) => void) {}
  push(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let off = 0;
    while (this.buf.length - off >= 4) {
      const len = this.buf.readUInt32BE(off);
      if (len < 5) throw new Error("bad frame from the DIAG router");
      if (this.buf.length - off < 4 + len) break;
      const kind = this.buf[off + 4] as number;
      const id = this.buf.readUInt32BE(off + 5);
      // A copy: the payload outlives this buffer (the decoder keeps pieces).
      const payload = Buffer.from(this.buf.subarray(off + 9, off + 4 + len));
      off += 4 + len;
      this.on(kind, id, payload);
    }
    this.buf = off ? this.buf.subarray(off) : this.buf;
    if (!this.buf.length) this.buf = EMPTY;
  }
}

// ---- the router process ----

export interface RouterHostOptions {
  address: RouterAddress;
  /** SAP_DIAG_CAPTURE is read from it. */
  env: Env;
  /** Exit after this long with no connection and no reader; 0: never. */
  idleMs: number;
  startedBy?: string;
  /** Where its messages go (the log file, through stderr). */
  log?: (m: string) => void;
  /** The port the SAProuter listens on, when not the address's (tests: 0). */
  port?: number;
  historyLimit?: number;
  dial?: RouterOptions["dial"];
}

export interface RouterHost {
  readonly hub: RouterHub;
  status(): RouterStatus;
  close(reason?: string): Promise<void>;
  readonly closed: Promise<void>;
}

/** Starts the router process's two listeners: the local socket for readers, then the SAProuter port. */
export async function startRouterHost(o: RouterHostOptions): Promise<RouterHost> {
  const token = randomBytes(24).toString("hex");
  const log = (m: string) => {
    try {
      o.log?.(m);
    } catch {}
  };
  const hub = new RouterHub({ port: o.port ?? o.address.port, env: o.env, log, decode: true, ...(o.historyLimit ? { historyLimit: o.historyLimit } : {}), ...(o.dial ? { dial: o.dial } : {}) });
  const limit = o.historyLimit ?? HISTORY_LIMIT;
  // A reader that does not read is dropped (it attaches again) before its backlog of live bytes grows without end.
  const maxBacklog = 64 << 20;
  const startedAt = new Date().toISOString();
  const clients = new Map<Socket, ClientInfo & { since: string }>();
  const sockets = new Set<Socket>();
  let idle: ReturnType<typeof setTimeout> | undefined;
  let idleSince: number | undefined;
  let closing: Promise<void> | undefined;
  let markClosed!: () => void;
  const closed = new Promise<void>((r) => (markClosed = r));

  const armIdle = () => {
    if (closing) return;
    if (hub.openConnections > 0 || clients.size > 0) {
      if (idle) clearTimeout(idle);
      idle = undefined;
      idleSince = undefined;
      return;
    }
    idleSince ??= Date.now();
    if (!o.idleMs || idle) return;
    idle = setTimeout(() => void close(`no SAP GUI connection and no reader for ${o.idleMs / 60_000} min (SAP_DIAG_IDLE)`), o.idleMs);
  };
  hub.onChange = armIdle;

  const status = (): RouterStatus => {
    const s: RouterStatus = {
      protocol: PROTOCOL,
      instance: hub.instance,
      pid: process.pid,
      version: ROUTER_VERSION,
      startedAt,
      port: hub.port,
      listening: hub.isListening,
      transport: TRANSPORT,
      idle: { minutes: o.idleMs / 60_000 },
      capture: !!o.env.SAP_DIAG_CAPTURE,
      historyLimit: limit,
      clients: [...clients.values()].map((c) => ({ name: c.name, pid: c.pid, since: c.since })),
      connections: hub.status(),
      events: [...hub.events],
    };
    if (o.startedBy) s.startedBy = o.startedBy;
    if (hub.listenError) s.listenError = { message: hub.listenError.message, ...(hub.listenError.code ? { code: hub.listenError.code } : {}) };
    if (idleSince !== undefined) {
      s.idle.idleSince = new Date(idleSince).toISOString();
      if (o.idleMs) s.idle.exitsAt = new Date(idleSince + o.idleMs).toISOString();
    }
    return s;
  };

  const answer = (socket: Socket, r: RouterResponse): void => void socket.end(`${JSON.stringify(r)}\n`);

  function attach(socket: Socket, req: Extract<RouterRequest, { op: "attach" }>): void {
    if (req.protocol !== PROTOCOL) return answer(socket, { ok: false, code: "protocol", error: `This DIAG router (pid ${process.pid}, sap-ui-automation ${ROUTER_VERSION}) speaks protocol ${PROTOCOL}, the reader ${req.protocol}.` });
    const name = typeof req.client?.name === "string" ? req.client.name.slice(0, 80) : "a reader";
    const pid = typeof req.client?.pid === "number" ? req.client.pid : 0;
    clients.set(socket, { name, pid, since: new Date().toISOString() });
    socket.write(`${JSON.stringify({ ok: true, status: status() } satisfies RouterResponse)}\n`);
    // What the replay queued is not a backlog: it only counts beyond that.
    let replayed = Number.POSITIVE_INFINITY;
    const send = (kind: number, id: number, payload?: Buffer) => {
      if (socket.destroyed) return;
      writeFrame(socket, kind, id, payload);
      if (socket.writableLength > replayed + maxBacklog) {
        log(`the reader ${name} (pid ${pid}) fell behind by ${socket.writableLength} bytes: dropped, it attaches again`);
        socket.destroy();
      }
    };
    const sub: HubSubscriber = {
      open: (c: HubOpen) => send(FRAME.open, c.id, json(c)),
      data: (id, dir, chunk) => send(dir === 0 ? FRAME.gui : FRAME.sap, id, chunk),
      close: (id) => send(FRAME.close, id),
      ready: (open) => send(FRAME.ready, 0, json(open)),
      lost: (id) => send(FRAME.lost, id),
      event: (m) => send(FRAME.event, 0, Buffer.from(m, "utf8")),
      stopped: (reason) => {
        send(FRAME.stopped, 0, Buffer.from(reason, "utf8"));
        socket.end();
      },
    };
    const have = req.instance === hub.instance && Array.isArray(req.have) ? new Map(req.have.filter((p) => Array.isArray(p) && p.length === 2).map(([a, b]) => [Number(a), Number(b)])) : undefined;
    socket.cork();
    const unsubscribe = hub.subscribe(sub, have);
    socket.uncork();
    replayed = socket.writableLength;
    socket.once("close", () => {
      clients.delete(socket);
      unsubscribe();
      armIdle();
    });
    // A reader sends nothing more; whatever it sends is let go.
    socket.on("data", () => {});
  }

  async function handle(socket: Socket, req: RouterRequest): Promise<void> {
    if (!req || typeof req !== "object" || typeof req.token !== "string") return answer(socket, { ok: false, code: "bad-request", error: "Not a request." });
    if (req.token !== token) return answer(socket, { ok: false, code: "token", error: "Wrong DIAG router token." });
    if (req.op === "status") {
      // A port taken at the start may be free now.
      if (!hub.isListening && !closing) await hub.listen().catch(() => {});
      return answer(socket, { ok: true, status: status() });
    }
    if (req.op === "stop") {
      answer(socket, { ok: true, stopped: true });
      setImmediate(() => void close(`stopped by ${typeof req.by === "string" ? req.by.slice(0, 80) : "a request"}`));
      return;
    }
    if (req.op === "attach") {
      if (closing) return answer(socket, { ok: false, code: "bad-request", error: "The DIAG router is stopping." });
      if (!hub.isListening) await hub.listen().catch(() => {});
      return attach(socket, req);
    }
    return answer(socket, { ok: false, code: "bad-request", error: "Unknown request." });
  }

  const net = createNetServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let buf = "";
    const onData = (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      if (buf.length > MAX_REQUEST) return void socket.destroy();
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      socket.off("data", onData);
      let req: RouterRequest;
      try {
        req = JSON.parse(buf.slice(0, nl)) as RouterRequest;
      } catch {
        return answer(socket, { ok: false, code: "bad-request", error: "Not JSON." });
      }
      handle(socket, req).catch((e: Error) => answer(socket, { ok: false, code: "bad-request", error: e.message }));
    };
    socket.on("data", onData);
  });

  const path = o.address.socket ?? `\\\\.\\pipe\\sap-ui-automation-diag-${randomBytes(16).toString("hex")}`;
  async function listen(): Promise<void> {
    await new Promise<void>((ok, ko) => {
      net.once("error", ko);
      net.listen(path, () => {
        net.off("error", ko);
        ok();
      });
    });
  }
  const already = () => Object.assign(new Error(`A DIAG router already runs for port ${o.address.port}.`), { code: "EADDRINUSE" });
  // Two routers starting together take turns: the second sees the first one's file and leaves.
  await underLock(o.address.lockFile, async () => {
    const published = readRouterFile(o.address);
    if (published && (await answers(published.path))) throw already();
    try {
      await listen();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // A socket file left by a router that died: nobody answers on it, so it goes. A live one keeps its socket.
      if (code !== "EADDRINUSE" || !o.address.socket || (await answers(path))) throw code === "EADDRINUSE" ? already() : e;
      rmSync(path, { force: true });
      await listen();
    }
    if (o.address.socket) chmodSync(path, 0o600);
    // The SAProuter port; a failure is kept for the status, and tried again when a reader asks.
    await hub.listen().catch(() => {});
    // Written once both listen: readers find it, and a router that starts next sees this one answer.
    const tmp = `${o.address.tokenFile}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ token, path }), { mode: 0o600 });
    renameSync(tmp, o.address.tokenFile);
  });
  if (hub.isListening) log(`listening on 127.0.0.1:${hub.port} (pid ${process.pid})`);
  else log(`cannot listen on 127.0.0.1:${hub.port}: ${hub.listenError?.message}`);
  armIdle();

  function close(reason = "stopped"): Promise<void> {
    closing ??= (async () => {
      if (idle) clearTimeout(idle);
      log(`stopping: ${reason}`);
      // The file goes first, while this router still holds its socket: no other router can have written one yet.
      if (readRouterFile(o.address)?.token === token) rmSync(o.address.tokenFile, { force: true });
      // No new reader; the callback comes once the attached ones are gone, below.
      const unlistened = new Promise<void>((r) => net.close(() => r()));
      // The routed connections end: SAP GUI's logons through this router drop.
      await hub.close({ end: true, reason });
      // The readers were sent the stop: they get it before their sockets end (a reader that misses it would start a router again).
      for (const end = Date.now() + 2000; sockets.size && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
      for (const s of sockets) s.destroy();
      await unlistened;
      markClosed();
    })();
    return closing;
  }

  return { hub, status, close, closed };
}

/** Runs the router in this process until it is stopped, idles out or gets a signal. 0: it ran, or another one runs already. */
export async function runRouter(env: Env, startedBy: string | undefined, err: (line: string) => void = (l) => void process.stderr.write(`${l}\n`)): Promise<number> {
  const port = diagPort(env.SAP_DIAG_PORT);
  const address = routerAddress(env, port);
  const stamp = () => new Date().toISOString();
  let host: RouterHost;
  try {
    host = await startRouterHost({ address, env, idleMs: routerIdleMs(env), ...(startedBy ? { startedBy } : {}), log: (m) => err(`${stamp()} sap-ui-automation DIAG router: ${m}`) });
  } catch (e) {
    // Another reader started one first: that one serves.
    if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") return err(`${stamp()} A DIAG router already runs for port ${port}.`), 0;
    throw e;
  }
  // The relay outlives a bug in a reading: every logon through it would drop with this process.
  const keep = (e: unknown) => err(`${stamp()} sap-ui-automation DIAG router: unexpected error, going on: ${(e as Error)?.stack ?? String(e)}`);
  process.on("uncaughtException", keep);
  process.on("unhandledRejection", keep);
  const stop = () => void host.close("stopped by a signal");
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await host.closed;
  err(`${stamp()} sap-ui-automation DIAG router pid ${process.pid} exited`);
  return 0;
}

// ---- readers ----

/** Starts the router process, detached, for this address. */
export type SpawnRouter = (address: RouterAddress, env: Env, startedBy: string) => void;

/** The router process's entry (built: dist/surfaces/diag/router-main.js). */
export const ROUTER_MAIN = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./router-main.ts" : "./router-main.js", import.meta.url));

/**
 * Starts `router-main` in the background, detached from this process, in the state directory (it holds no project
 * folder open). Through a process that exits at once (--detach): the router has no parent, so ending this process's
 * tree (`taskkill /T`) does not end it.
 */
export const spawnRouter: SpawnRouter = (address, env, startedBy) => {
  const log = openSync(address.logFile, "a", 0o600);
  try {
    const child = spawn(process.execPath, [ROUTER_MAIN, "--detach", "--started-by", startedBy], {
      cwd: address.stateDir,
      // The router runs in the state directory: a capture folder given relative to here stays here.
      env: { ...process.env, ...env, SAP_DIAG_PORT: String(address.port), ...(env.SAP_DIAG_CAPTURE ? { SAP_DIAG_CAPTURE: resolve(env.SAP_DIAG_CAPTURE) } : {}) } as NodeJS.ProcessEnv,
      detached: true,
      stdio: ["ignore", log, log],
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
  } finally {
    closeSync(log);
  }
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One request to the router, or undefined when none runs. */
export async function askRouter(address: RouterAddress, req: { op: "status" } | { op: "stop"; by?: string }): Promise<RouterResponse | undefined> {
  const found = readRouterFile(address);
  if (!found) return undefined;
  try {
    return await sendLine<RouterRequest, RouterResponse>(found.path, { token: found.token, ...req }, "The DIAG router");
  } catch (e) {
    if (e instanceof DaemonUnreachable) return undefined;
    throw e;
  }
}

export interface EnsureOptions {
  address: RouterAddress;
  env: Env;
  startedBy: string;
  spawn?: SpawnRouter;
  timeoutMs?: number;
}

/** The running router, started when none answers. */
export async function ensureRouter(o: EnsureOptions): Promise<{ token: string; path: string; status: RouterStatus; started: boolean }> {
  const wait = o.timeoutMs ?? 15_000;
  let deadline = Date.now() + wait;
  let started = false;
  for (;;) {
    const found = readRouterFile(o.address);
    if (found) {
      try {
        const r = await sendLine<RouterRequest, RouterResponse>(found.path, { token: found.token, op: "status" }, "The DIAG router");
        if (r.ok && "status" in r) return { ...found, status: r.status, started };
        // A token file from a router that died, read before the new one wrote its own: read it again.
        if (!r.ok && r.code !== "token") throw new Error(r.error);
      } catch (e) {
        if (!(e instanceof DaemonUnreachable)) throw e;
      }
    }
    if (!started) {
      started = true;
      deadline = Date.now() + wait;
      (o.spawn ?? spawnRouter)(o.address, o.env, o.startedBy);
    } else if (Date.now() > deadline) {
      throw new Error(`The DIAG router did not start within ${Math.round(wait / 1000)} s. Its log: ${o.address.logFile}`);
    }
    await sleep(50);
  }
}

export interface LinkOptions {
  address: RouterAddress;
  env: Env;
  client: ClientInfo;
  /** What the router sends; `gone` when the link broke without a stop (it attaches again by itself). */
  handlers: HubSubscriber & { gone?(): void; attached?(status: RouterStatus): void };
  spawn?: SpawnRouter;
  startTimeoutMs?: number;
}

/** How long a link waits before it starts a router again after one could not start. */
const FAILED_RETRY_MS = 60_000;

/** No router could be started or attached to: tried again after FAILED_RETRY_MS, not at once. */
class CannotStart extends Error {}

/**
 * A reader's link to the shared router. `connect` starts the router when
 * none runs and resolves once the connections open now were read whole.
 * The link attaches again by itself when it breaks while the router runs;
 * after a deliberate stop it waits for the next `connect`.
 */
export class RouterLink {
  state: "idle" | "starting" | "attached" | "stopped" | "failed" | "closed" = "idle";
  /** Why the last attach failed, or why the router stopped. */
  error: string | undefined;
  /** The router's status when the link attached. */
  status: RouterStatus | undefined;
  private socket: Socket | undefined;
  private instance: string | undefined;
  /** Connection id to the number of chunks read of it. */
  private have = new Map<number, number>();
  private pending: Promise<void> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private backoff = 250;
  private failedAt = 0;

  constructor(private readonly o: LinkOptions) {}

  connect(): Promise<void> {
    if (this.state === "closed") return Promise.resolve();
    if ((this.state === "attached" || this.state === "starting") && this.pending) return this.pending;
    // A router that could not start is not started again at every look: once a minute at most.
    if (this.state === "failed" && Date.now() - this.failedAt < FAILED_RETRY_MS) return Promise.resolve();
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    this.state = "starting";
    this.pending = this.attach().then(
      () => {
        this.backoff = 250;
      },
      (e: Error) => {
        if (this.state === "closed") return;
        this.error = e.message;
        if (e instanceof CannotStart) {
          this.state = "failed";
          this.failedAt = Date.now();
        } else this.again();
      },
    );
    return this.pending;
  }

  /** Attaches again after a while (a router stopping as the link came, a link dropped during the replay...). */
  private again(): void {
    this.state = "idle";
    this.retry = setTimeout(() => void this.connect(), this.backoff);
    this.retry.unref?.();
    this.backoff = Math.min(this.backoff * 2, 10_000);
  }

  private async attach(): Promise<void> {
    let found: { token: string; path: string };
    try {
      found = await ensureRouter({ address: this.o.address, env: this.o.env, startedBy: `${this.o.client.name} (pid ${this.o.client.pid})`, ...(this.o.spawn ? { spawn: this.o.spawn } : {}), ...(this.o.startTimeoutMs ? { timeoutMs: this.o.startTimeoutMs } : {}) });
    } catch (e) {
      throw new CannotStart((e as Error).message);
    }
    const { token, path } = found;
    if (this.state === "closed") return;
    const h = this.o.handlers;
    await new Promise<void>((resolve, reject) => {
      const s = connect(path);
      this.socket = s;
      let head = "";
      let answered = false;
      let ready = false;
      let stopped = false;
      const frames = new FrameReader((kind, id, payload) => {
        switch (kind) {
          case FRAME.open: {
            const c = JSON.parse(payload.toString("utf8")) as HubOpen;
            if (c.replayable) this.have.set(id, 0);
            h.open(c);
            break;
          }
          case FRAME.gui:
          case FRAME.sap:
            if (!this.have.has(id)) break;
            this.have.set(id, (this.have.get(id) ?? 0) + 1);
            h.data(id, kind === FRAME.gui ? 0 : 1, payload);
            break;
          case FRAME.close:
            this.have.delete(id);
            h.close(id);
            break;
          case FRAME.lost:
            this.have.delete(id);
            h.lost(id);
            break;
          case FRAME.ready: {
            const open = JSON.parse(payload.toString("utf8")) as number[];
            // What was followed before and is not open now ended while the link was down.
            for (const old of [...this.have.keys()])
              if (!open.includes(old)) {
                this.have.delete(old);
                h.close(old);
              }
            h.ready(open);
            if (!ready) {
              ready = true;
              // Attached: the link no longer keeps this process alive (a server's own work does).
              s.unref();
              resolve();
            }
            break;
          }
          case FRAME.event:
            h.event(payload.toString("utf8"));
            break;
          case FRAME.stopped:
            stopped = true;
            this.state = "stopped";
            this.error = `the DIAG router was ${payload.toString("utf8")}`;
            this.have.clear();
            h.stopped(payload.toString("utf8"));
            break;
        }
      });
      const fail = (e: Error) => {
        if (!ready) reject(e);
      };
      s.once("connect", () => {
        const req: RouterRequest = { token, op: "attach", protocol: PROTOCOL, client: this.o.client, ...(this.instance ? { instance: this.instance, have: [...this.have] } : {}) };
        s.write(`${JSON.stringify(req)}\n`);
      });
      s.on("data", (chunk: Buffer) => {
        try {
          if (!answered) {
            // The answer line first, then frames.
            const nl = chunk.indexOf(0x0a);
            if (nl < 0) {
              head += chunk.toString("utf8");
              return;
            }
            head += chunk.toString("utf8", 0, nl);
            answered = true;
            const r = JSON.parse(head) as RouterResponse;
            if (!r.ok || !("status" in r)) {
              s.destroy();
              // A router of another protocol is not attached to again and again; one stopping, or a token just replaced, is.
              const why = r.ok ? "The DIAG router answered something unexpected." : r.error;
              return fail(!r.ok && r.code === "protocol" ? new CannotStart(why) : new Error(why));
            }
            if (this.instance && this.instance !== r.status.instance) {
              // Another router: what was read of the old one's connections is gone with it.
              for (const old of [...this.have.keys()]) h.close(old);
              this.have.clear();
            }
            this.instance = r.status.instance;
            this.status = r.status;
            this.state = "attached";
            this.error = undefined;
            h.attached?.(r.status);
            chunk = chunk.subarray(nl + 1);
          }
          if (chunk.length) frames.push(chunk);
        } catch (e) {
          s.destroy();
          fail(e as Error);
        }
      });
      s.on("error", (e) => fail(e));
      s.once("close", () => {
        if (this.socket === s) this.socket = undefined;
        this.status = undefined;
        // Stopped on purpose (also while the link came): no new router until the next look.
        if (stopped || this.state === "closed") return ready ? undefined : resolve();
        if (!ready) return fail(new Error(this.error ?? "The DIAG router closed the link before it was ready."));
        // Broken without a stop: attach again, going on where it was.
        h.gone?.();
        this.again();
      });
    });
  }

  /** Detaches: the router and its connections go on. */
  close(): void {
    this.state = "closed";
    if (this.retry) clearTimeout(this.retry);
    this.socket?.destroy();
    this.socket = undefined;
  }
}

// ---- what the status says ----

const time = (iso: string) => iso.replace("T", " ").replace(/\.\d+Z$/, " UTC");
const mb = (n: number) => (n < 1 << 20 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / (1 << 20)).toFixed(1)} MB`);

/** How a connection was read, in a few words. */
export function healthLine(h: DecodeHealth): string {
  const parts = [h.losses ? `${h.lostBytes} bytes lost or garbled in transit, ${h.losses} time(s): the decoder found its place again` : "no traffic lost"];
  const total = h.notes.reduce((a, [, n]) => a + n, 0);
  parts.push(h.noteKinds ? `${total} note(s) on what was not read: ${h.notes.map(([k, n]) => `${k} (${n})`).join("; ")}${h.noteKinds > h.notes.length ? "; …" : ""}` : "everything read");
  return parts.join("; ");
}

export const SNC_FIX = "The connection is encrypted with SNC, which the DIAG method cannot read (not supported). Use a connection entry without SNC, or another method.";

/** The idle policy, said. */
export function idleLine(s: RouterStatus): string {
  const policy = s.idle.minutes ? `exits ${s.idle.minutes} min after the last SAP GUI connection and the last reader are gone (SAP_DIAG_IDLE)` : "never exits by itself (SAP_DIAG_IDLE=0)";
  const now = s.idle.exitsAt ? `idle since ${time(s.idle.idleSince ?? s.idle.exitsAt)}: exits at ${time(s.idle.exitsAt)}` : `now ${s.connections.length} connection(s) and ${s.clients.length} reader(s)`;
  return `never exits while a SAP GUI connection goes through it; ${policy}; ${now}`;
}

function connectionLine(c: ConnectionStatus): string {
  const who = [c.system && `${c.system}${c.client ? `/${c.client}` : ""}`, c.user].filter(Boolean).join(" ");
  const read = c.replayable ? "a reader attaching now reads it from its start" : `more than ${mb(c.kept)} passed since its logon: a reader attaching now cannot read it (log on again for that)`;
  const sessions = c.unread ? "not read for the status (more connections than the hub reads at once)" : `${c.sessions} session(s)`;
  return `connection ${c.id} to ${c.target} since ${time(c.openedAt)}, ${sessions}${who ? ` (${who})` : ""}, ${mb(c.bytes.gui + c.bytes.sap)}; ${read}`;
}

/** The status as lines for a person (`diag-router status`). */
export function statusLines(s: RouterStatus): string[] {
  const lines = [
    `DIAG router pid ${s.pid} (sap-ui-automation ${s.version}), ${s.listening ? `listening on 127.0.0.1:${s.port}` : `NOT listening on 127.0.0.1:${s.port}: ${s.listenError?.message ?? "not started"}`}, since ${time(s.startedAt)}${s.startedBy ? `; started by ${s.startedBy}` : ""}.`,
    `transport: ${s.transport}.`,
    `lifetime: ${idleLine(s)}.`,
    `readers: ${s.clients.length ? s.clients.map((c) => `${c.name} (pid ${c.pid}) since ${time(c.since)}`).join("; ") : "none attached"}.`,
  ];
  if (s.capture) lines.push("capture: SAP_DIAG_CAPTURE is on: its files hold the logon.");
  if (!s.connections.length) lines.push("connections: none through the router.");
  for (const c of s.connections) {
    lines.push(`${connectionLine(c)}.`);
    if (c.decoding) lines.push(`  decoding: ${c.decoding.snc ? `${SNC_FIX} ` : ""}${healthLine(c.decoding)}.`);
  }
  if (s.events.length) lines.push(`messages: ${s.events.join("; ")}`);
  return lines;
}

/** doctor's checks from the shared router's status. */
export function routerChecks(s: RouterStatus, here: { env: Env; address: RouterAddress }): DoctorCheck[] {
  const checks: DoctorCheck[] = [];
  const stop = "sap-ui-automation diag-router stop";
  const owner = `the shared router, pid ${s.pid} (sap-ui-automation ${s.version}), since ${time(s.startedAt)}${s.startedBy ? `, started by ${s.startedBy}` : ""}`;
  if (s.listening) checks.push({ ok: true, check: "DIAG router", detail: `listening on 127.0.0.1:${s.port}: ${owner}; readers: ${s.clients.map((c) => `${c.name} (pid ${c.pid})`).join(", ") || "none"}` });
  else {
    checks.push({ ok: false, check: "DIAG router", detail: `${owner}, cannot listen on 127.0.0.1:${s.port}: ${s.listenError?.message ?? "unknown"}`, fix: listenFix(s.listenError, s.port) });
  }
  checks.push({ ok: true, check: "DIAG router lifetime", detail: `it runs on its own, so readers (MCP servers, the CLI daemon, doctor) attach and detach without ending a logon; it ${idleLine(s)}. "${stop}" stops it and ends the routed logons` });
  checks.push({ ok: true, check: "DIAG transport", detail: TRANSPORT });
  // The router runs with the settings of the reader that started it. A capture asked for here and not done there matters; another idle time does not.
  const restart = `run "${stop}" (it ends the routed logons), then start the server again`;
  if (!!here.env.SAP_DIAG_CAPTURE !== s.capture)
    checks.push({ ok: false, check: "DIAG router settings", detail: `the router runs with the settings of the reader that started it: SAP_DIAG_CAPTURE is ${s.capture ? "on" : "off"} there, ${here.env.SAP_DIAG_CAPTURE ? "on" : "off"} here`, fix: `To capture as set here, ${restart}.` });
  let mine: number | undefined;
  try {
    mine = routerIdleMs(here.env) / 60_000;
  } catch {}
  if (mine !== undefined && mine !== s.idle.minutes) checks.push({ ok: true, check: "DIAG router settings", detail: `SAP_DIAG_IDLE is ${s.idle.minutes} in the router (set by the reader that started it), ${mine} here: to take ${mine}, ${restart}` });
  return checks;
}
