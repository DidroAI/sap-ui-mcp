/**
 * The daemon behind the agent CLI (`sap-ui-automation look`, `sap-ui-automation act` ...): one
 * long-lived process that keeps what a single MCP server keeps between
 * calls (the registry of sessions and their drivers, the Chrome connection,
 * the views an answer is diffed against, the recorder).
 *
 * It hosts the MCP server itself (`createServer`) and calls it through an
 * in-memory MCP client: the guard, the views, the recorder and every answer
 * are exactly the MCP server's. CLI calls reach it over a local socket (a
 * Unix domain socket, a named pipe on Windows) as one JSON line each way.
 *
 * One daemon per user and working directory, or per SAP_CLI_SESSION when
 * that is set. It starts on the first call, with that call's environment,
 * and exits after SAP_CLI_IDLE minutes without a call (default 30), but not
 * while a person recording runs (`record start --person`).
 *
 * Calls may come at once (two terminals, an agent's parallel calls:
 * parallel.test.ts). Calls on different browser sessions run at the same
 * time; calls on one session, and on every SAP GUI session (one keyboard, one
 * mouse for scripting and DIAG), take turns in the order they came. A call
 * that names no session waits for the calls before it: a use or a new session
 * among them moves the active session.
 *
 * SAP_CLI_AGENT names an agent (SAP-244): it has an active session and list
 * numbers of its own (Registry `target` with the agent), so its bare calls wait
 * only for its own, its calls are placed in an order of their own (one waiting
 * holds none of another agent's), and a recording it starts holds only its
 * actions.
 */
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer, type Server as NetServer, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { policyFromEnv } from "../guard/guard.js";
import { waitedLine } from "../core/queue.js";
import { messageOf, type SessionInfo, type Surface } from "../core/types.js";
import { viewModeFromEnv } from "../view/views.js";
import { recorderOptionsFromEnv } from "../record/recorder.js";
import { createServer } from "../mcp/server.js";
import { namesNoSession } from "../session/registry.js";
import { useMasker } from "../mask/mask.js";
import { extensionMode, headlessLogon, sapWindowHeadless, wantInspect } from "../surfaces/browser/chrome.js";
import type { Ledger } from "../act/ledger.js";
import { answers, type Env, isSecret, readTokenFile, sendLine, settingsDiff, settingsOf, stateDir, underLock, userTag } from "../core/local.js";
import { AGENT_META } from "../mcp/options.js";
import { SERVER_NAME, SERVER_VERSION } from "../core/version.js";

export { DaemonUnreachable, type Env, isSecret, SETTINGS, settingsDiff, settingsOf, underLock } from "../core/local.js";

/** Where a daemon listens, and the files that go with it. */
export interface DaemonAddress {
  key: string;
  /** The socket path (Unix) or pipe name (Windows) to listen on and connect to. */
  path: string;
  /** Holds the secret a call must send; readable by the user only. */
  tokenFile: string;
  /** The daemon's stdout and stderr. */
  logFile: string;
  stateDir: string;
}

/** The settings with secret values hidden, to show. */
export function shownSettings(settings: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, isSecret(k) ? "(hidden)" : v]));
}

/**
 * The daemon for this user and directory (or SAP_CLI_SESSION). The state
 * directory is SAP_CLI_STATE_DIR when set (tests), else under
 * XDG_RUNTIME_DIR or the temp directory (Unix), or LOCALAPPDATA (Windows).
 */
export function daemonAddress(env: Env, cwd: string, platform: NodeJS.Platform = process.platform): DaemonAddress {
  const user = userTag();
  const scope = env.SAP_CLI_SESSION ? `session:${env.SAP_CLI_SESSION}` : `cwd:${platform === "win32" ? resolve(cwd).toLowerCase() : resolve(cwd)}`;
  const key = createHash("sha256").update(`${user}\n${scope}`).digest("hex").slice(0, 16);
  const dir = stateDir(env, platform);
  // A Unix socket path must stay under ~104 bytes: the key keeps it short.
  const path = platform === "win32" ? `\\\\.\\pipe\\sap-gui-${user}-${key}` : join(dir, `${key}.sock`);
  return { key, path, tokenFile: join(dir, `${key}.token`), logFile: join(dir, `${key}.log`), stateDir: dir };
}

/** What a CLI call sends: one line of JSON. */
export type Request =
  /** `agent`: SAP_CLI_AGENT, the agent whose active session a call that names none works in. */
  | { token: string; op: "call"; settings: Record<string, string>; tool: string; args: Record<string, unknown>; agent?: string }
  | { token: string; op: "status" }
  | { token: string; op: "stop" }
  /** `pick`: the full view, masked, and the id of the control with the cursor (Driver `focused`). A read. */
  | { token: string; op: "pick"; settings: Record<string, string>; session?: string; agent?: string };

/** An agent's name (SAP_CLI_AGENT). */
export const AGENT_NAME = /^[A-Za-z0-9._-]{1,40}$/;

/** DaemonStatus `features`: the daemon takes a request's `agent`. One from before drops it, and the call runs in the shared active session. */
export const AGENT_FEATURE = "agent";

/** What the daemon answers: one line of JSON. */
export type Response =
  | { ok: true; result: CallToolResult }
  | { ok: true; status: DaemonStatus }
  | { ok: true; stopped: true; running?: number }
  | { ok: true; pick: { view: string; focus?: string } }
  | { ok: false; code: "token" | "settings" | "bad-request" | "failed"; error: string };

export interface DaemonStatus {
  pid: number;
  version: string;
  /** What this daemon knows that an older one, still running after an upgrade, does not: "agent" (SAP_CLI_AGENT). */
  features?: string[];
  cwd: string;
  startedAt: string;
  lastCallAt: string;
  idleExitMinutes: number;
  calls: number;
  settings: Record<string, string>;
}

/** The tools whose "session" is the session they work in. */
const IN_SESSION = new Set(["sap_look", "sap_act", "sap_screenshot", "sap_use", "sap_replay", "sap_history", "sap_workflow_run"]);
/** sap_record's ops that work in a session ("assert" with "accept" works on a file). */
const RECORD_IN_SESSION = new Set(["start", "watch", "assert", "capture", "history"]);
/** sap_record's ops that start or change the recording that is on. */
const RECORDING_OPS = new Set(["start", "watch", "stop", "note", "undo", "variable", "assert", "capture"]);
/** The tools that act in their session: while another caller's recording is on there, refused. */
const ACTS = new Set(["sap_act", "sap_replay", "sap_workflow_run"]);
/** The lane every SAP GUI session shares. */
const DESKTOP = "sapgui";

export interface DaemonOptions {
  /** The local ledger of actions (src/act/ledger.ts); the CLI passes ledgerFromEnv. Default: none. */
  ledger?: Ledger | undefined;
  /** The state folder for replay receipts (record/receipts.ts); the CLI passes stateHome. Default: none. */
  state?: string | undefined;
  address: DaemonAddress;
  /** The environment of the call that started it: its SAP_* settings are the daemon's for its whole life. */
  env: Env;
  cwd: string;
  /** The SAP surfaces; default: from env (tests pass fakes). */
  surfaces: Surface[];
  /** Exit after this long without a call. */
  idleMs: number;
  /** Called once the daemon has closed (after stop, idle or a signal). */
  onClosed?: () => void | Promise<void>;
}

export interface Daemon {
  close(): Promise<void>;
  readonly closed: Promise<void>;
  status(): DaemonStatus;
}

export const DEFAULT_IDLE_MINUTES = 30;

/** How the daemon's MCP client names itself: the extension's side panel shows the title as the agent. */
export const CLI_CLIENT = { name: "sap-ui-automation-cli", title: "sap-ui-automation CLI", version: SERVER_VERSION };

export function idleMsFromEnv(env: Env): number {
  const raw = env.SAP_CLI_IDLE;
  if (raw === undefined || raw === "") return DEFAULT_IDLE_MINUTES * 60_000;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`SAP_CLI_IDLE is minutes, a number above 0 (got "${raw}")`);
  return n * 60_000;
}

/** A call may run for a while (a replay, an action SAP takes minutes on): the MCP client's own 60 s limit does not apply. */
const CALL_TIMEOUT_MS = 60 * 60_000;
/** The most a request line may hold. */
const MAX_REQUEST = 1 << 20;

/** Starts a daemon listening on its address; resolves once it listens. */
export async function startDaemon(o: DaemonOptions): Promise<Daemon> {
  const settings = settingsOf(o.env);
  const token = randomBytes(24).toString("hex");
  // SAP_BROWSER=extension: the systems registered in the extension (sap_systems, sap_logon).
  const systems = extensionMode(o.env) ? (await import("../surfaces/browser/extension/index.js")).systemsAccess : undefined;
  // SAP_CHROME_INSPECT, as in the MCP server: the user can log on in a headless SAP window while the daemon runs.
  wantInspect();
  // SAP_MASK_FIELDS: the server masks its answers; the daemon's own (no session found, several fit) too.
  const masked = useMasker(o.env);
  const { server, registry, recorder, panelRecord } = createServer({
    policy: policyFromEnv(o.env),
    surfaces: o.surfaces,
    view: viewModeFromEnv(o.env),
    record: recorderOptionsFromEnv(o.env, `${SERVER_NAME} ${SERVER_VERSION} (cli)`, o.cwd),
    ...(systems ? { systems: systems(o.env) } : {}),
    logon: headlessLogon(o.env),
    headless: sapWindowHeadless(o.env),
    ledger: o.ledger,
    state: o.state,
    // Each screen goes to a file the agent opens when it needs it: whole, never "as listed before".
    hints: false,
    // sap-ui-automation record and replay call sap_record and sap_replay; no model reads this tools/list.
    recordTools: true,
    mask: masked,
    // SAP_CLI_AGENT: each agent's use, new sessions and list are its own.
    agents: true,
  });
  // The side panel's Start/Stop recording button, once this daemon's relay runs.
  if (extensionMode(o.env)) (await import("../surfaces/browser/extension/index.js")).panelRecording(panelRecord, recorder);
  const client = new Client(CLI_CLIENT);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);

  const startedAt = new Date();
  let lastCallAt = startedAt;
  let calls = 0;
  /** The calls under way, and the agent of each: close() waits for them. */
  const inFlight = new Map<Promise<unknown>, string | undefined>();
  let idle: ReturnType<typeof setTimeout> | undefined;
  let closing: Promise<void> | undefined;
  let markClosed!: () => void;
  const closed = new Promise<void>((r) => (markClosed = r));
  const sockets = new Set<Socket>();

  /** The session the recording that is on records: stop, note... take their turn there. */
  let recording: string | undefined;
  /** Who started it through this daemon: an agent, or "" for a call without SAP_CLI_AGENT; undefined: none, or the side panel. */
  let recordedBy: string | undefined;
  recorder.onChange((n) => {
    recording = n.state === "on" ? n.session : undefined;
    if (n.state !== "on") recordedBy = undefined;
  });
  const who = (by: string) => (by ? `agent "${by}"` : "a command without SAP_CLI_AGENT");
  /** Why a call may not run while another caller's recording is on: it would put its action in it, or change it. */
  function notYours(tool: string, args: Record<string, unknown>, info: SessionInfo | undefined, agent: string | undefined): string | undefined {
    if (recordedBy === undefined || recordedBy === (agent ?? "")) return undefined;
    if (tool === "sap_record" && RECORDING_OPS.has(String(args.op ?? "")) && args.accept === undefined)
      return `Not run: the recording that is on was started by ${who(recordedBy)}: only its commands add to it or stop it.`;
    if (ACTS.has(tool) && info?.id === recording)
      return `Not run: session ${recording} is being recorded by ${who(recordedBy)}, and a recording holds only the actions of whoever started it. Act in another session, or after that recording stops.`;
    return undefined;
  }

  const status = (): DaemonStatus => ({
    pid: process.pid,
    version: SERVER_VERSION,
    features: [AGENT_FEATURE],
    cwd: o.cwd,
    startedAt: startedAt.toISOString(),
    lastCallAt: lastCallAt.toISOString(),
    idleExitMinutes: o.idleMs / 60_000,
    calls,
    settings: shownSettings(settings),
  });

  const armIdle = () => {
    if (idle) clearTimeout(idle);
    // A person recording holds the daemon: the person may work for longer than the idle time without a call. So does
    // a call still under way (another call answered meanwhile).
    idle = setTimeout(() => (recorder.watching || inFlight.size ? armIdle() : void close()), o.idleMs);
    idle.unref?.();
  };

  /** One lane per browser session, one for every SAP GUI session: the calls in a lane take turns, in the order they came. */
  const lanes = new Map<string, { tail: Promise<unknown>; session: string }>();
  /** `said`: puts the line on how long the call waited for its turn into its answer (a pick's lines go without it). */
  function inLane<T>(info: SessionInfo | undefined, f: () => Promise<T>, said: (r: T, line: string) => T = (r) => r): Promise<T> {
    if (!info) return f();
    const key = info.surface === "sapgui" ? DESKTOP : `${info.surface}|${info.id}`;
    const before = lanes.get(key);
    const t0 = Date.now();
    const mine = (before?.tail ?? Promise.resolve()).then(async () => {
      const waited = Date.now() - t0;
      const r = await f();
      if (waited < 100 || !before) return r;
      const line = before.session !== info.id
        ? `(This call waited ${(waited / 1000).toFixed(1)} s for a call on another SAP GUI session: SAP GUI sessions share one keyboard and mouse, so their calls take turns.)`
        : waitedLine({ waited, after: undefined });
      return said(r, line);
    });
    const lane = { tail: mine.catch(() => {}), session: info.id };
    lanes.set(key, lane);
    void lane.tail.then(() => {
      if (lanes.get(key) === lane) lanes.delete(key);
    });
    return mine;
  }

  /** Does the call work in the session its "session" names (or the active one)? */
  const inSession = (tool: string, args: Record<string, unknown>) =>
    IN_SESSION.has(tool) || (tool === "sap_record" && RECORD_IN_SESSION.has(String(args.op ?? "")) && args.accept === undefined);

  /** The session a call works in, found before it runs; undefined for a call that works in none. `agent`: whose active session and list. */
  async function sessionOf(tool: string, args: Record<string, unknown>, agent: string | undefined): Promise<SessionInfo | undefined> {
    if (inSession(tool, args)) return registry.target(typeof args.session === "string" ? args.session : undefined, agent);
    // stop, note...: the recording's session, after the calls already there.
    if (tool === "sap_record" && recording && RECORDING_OPS.has(String(args.op ?? ""))) return registry.resolve(recording);
    return undefined;
  }

  /**
   * Does the call name its session by id or list number? Those stay put while the calls before it run. The active
   * session, a system, a transaction or a surface name may move with them (a use, a new session, a logon).
   */
  function pinned(args: Record<string, unknown>): boolean {
    const ref = typeof args.session === "string" ? args.session.trim() : "";
    if (/^\d+$/.test(ref)) return true;
    try {
      return !!ref && registry.resolve(ref)?.id.toLowerCase() === ref.toLowerCase();
    } catch {
      return false;
    }
  }

  /**
   * Each caller's last placing, by agent ("" for the calls without SAP_CLI_AGENT): a call finds its session after the
   * caller's call before it found its own. One caller's call waiting there holds none of another's.
   */
  const placings = new Map<string, Promise<unknown>>();
  function place<T>(agent: string | undefined, f: () => Promise<T>): Promise<T> {
    const key = agent ?? "";
    const placed = (placings.get(key) ?? Promise.resolve()).then(f);
    const tail = placed.catch(() => {});
    placings.set(key, tail);
    void tail.then(() => {
      if (placings.get(key) === tail) placings.delete(key);
    });
    return placed;
  }

  /**
   * The calls under way a call that does not pin its session waits for: an agent's bare call, only its own (nothing
   * else moves its active session); any other, all of them.
   */
  function before(ref: unknown, agent: string | undefined): Promise<unknown>[] {
    const own = agent !== undefined && (typeof ref !== "string" || namesNoSession(ref));
    return [...inFlight].filter(([, by]) => !own || by === agent).map(([job]) => job);
  }

  /** One call: its session found in the order the calls came, then its turn in that session's lane. `earlier`: the calls under way it waits for. */
  async function callIn(tool: string, given: Record<string, unknown>, earlier: Promise<unknown>[], agent: string | undefined): Promise<CallToolResult> {
    const args = { ...given };
    const placed = place(agent, async () => {
      // A call that does not pin its session finds it once the calls before it have ended, as one queue did.
      if (inSession(tool, args) && !pinned(args)) await Promise.allSettled(earlier);
      const info = await sessionOf(tool, args, agent);
      // The session as found now: it does not move while the call waits for its turn.
      if (info && inSession(tool, args)) args.session = info.id;
      const run = async () => {
        // Judged at its turn: a recording started by a call before it on the session is on by then.
        const no = notYours(tool, args, info, agent);
        if (no) throw new Error(no);
        const r = (await client.callTool({ name: tool, arguments: args, ...(agent !== undefined ? { _meta: { [AGENT_META]: agent } } : {}) }, undefined, { timeout: CALL_TIMEOUT_MS })) as CallToolResult;
        if (tool === "sap_record" && (args.op === "start" || args.op === "watch") && !r.isError && recording !== undefined) recordedBy = agent ?? "";
        return r;
      };
      return { result: inLane(info, run, withLine) };
    });
    try {
      const { result } = await placed;
      return await result;
    } catch (e) {
      // No session found, or several fit: masked, as the server masks its answers.
      return { isError: true, content: [{ type: "text", text: masked.text(messageOf(e)) }] };
    }
  }

  /** The line on a call's wait, before its answer's first text. */
  function withLine(r: CallToolResult, line: string): CallToolResult {
    const first = r.content[0];
    return first?.type === "text" ? { ...r, content: [{ ...first, text: `${line}\n${first.text}` }, ...r.content.slice(1)] } : r;
  }

  /**
   * `pick`: the session's full view, masked, and the id of the control with the cursor (Driver `focused`). A read, placed
   * as a look is: its session found in the order the calls came, then its turn in that session's lane.
   */
  async function pickIn(ref: string | undefined, earlier: Promise<unknown>[], agent: string | undefined): Promise<Response> {
    const placed = place(agent, async () => {
      if (!pinned(ref === undefined ? {} : { session: ref })) await Promise.allSettled(earlier);
      const info = await registry.target(ref, agent);
      const read = inLane(info, async () => {
        const { driver } = await registry.session(info.id);
        const view = await driver.look({ compact: false });
        const focus = await driver.focused?.().catch(() => undefined);
        return { view: masked.text(view), ...(focus ? { focus } : {}) };
      });
      return { read };
    });
    try {
      const { read } = await placed;
      return { ok: true, pick: await read };
    } catch (e) {
      // No session found, several fit, or the read failed: masked, as the server masks its answers.
      return { ok: false, code: "failed", error: masked.text(messageOf(e)) };
    }
  }

  async function handle(req: Request): Promise<Response> {
    if (!req || typeof req !== "object" || typeof (req as { token?: unknown }).token !== "string") return { ok: false, code: "bad-request", error: "Not a request." };
    if (req.token !== token) return { ok: false, code: "token", error: "Wrong daemon token." };
    if (req.op === "status") return { ok: true, status: status() };
    if (req.op === "stop") {
      // The calls still running finish and answer before it exits (close): said, as their answers come later.
      const running = inFlight.size;
      setImmediate(() => void close());
      return { ok: true, stopped: true, ...(running ? { running } : {}) };
    }
    if (req.op !== "call" && req.op !== "pick") return { ok: false, code: "bad-request", error: "Unknown request." };
    if (req.op === "call" && typeof req.tool !== "string") return { ok: false, code: "bad-request", error: "Unknown request." };
    const agent = req.agent;
    if (agent !== undefined && (typeof agent !== "string" || !AGENT_NAME.test(agent))) return { ok: false, code: "bad-request", error: "SAP_CLI_AGENT names an agent: letters, digits, '.', '_' or '-', up to 40." };
    // The settings a call was made under must be the daemon's, exactly.
    //
    // The daemon's guard (SAP_WRITE, the system and transaction lists, the
    // origins) was fixed when it started. A call whose environment says
    // something else must not run under it: with SAP_WRITE=off in the call
    // and "on" in the daemon, it would write where its user said no. The
    // daemon does not restart itself to take the new settings either: that
    // would silently drop the active session and an
    // open recording, and two agents in one directory with different
    // settings would keep restarting each other. It refuses, says which
    // settings differ, and the caller stops it (`sap-ui-automation daemon stop`) when
    // the new settings are meant. Stricter settings are refused as well:
    // equal is the only check that needs no judgement of what is looser.
    const differ = settingsDiff(settings, req.settings ?? {});
    if (differ.length)
      return {
        ok: false,
        code: "settings",
        error: `Not run: the sap-ui-automation daemon for this directory runs with other settings than this call (${differ.join("; ")}). Run "sap-ui-automation daemon stop", then repeat the call: a new daemon starts with this call's settings (the active session and an open recording are lost). Or call with the daemon's settings.`,
      };
    calls++;
    lastCallAt = new Date();
    if (req.op === "pick") {
      const job = pickIn(req.session, before(req.session, agent), agent);
      inFlight.set(job, agent);
      try {
        return await job;
      } finally {
        inFlight.delete(job);
        lastCallAt = new Date();
      }
    }
    const args = req.args ?? {};
    const job = callIn(req.tool, args, before(args.session, agent), agent);
    inFlight.set(job, agent);
    try {
      return { ok: true, result: await job };
    } finally {
      inFlight.delete(job);
      lastCallAt = new Date();
    }
  }

  const net: NetServer = createNetServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let buf = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buf += chunk;
      if (buf.length > MAX_REQUEST) return void socket.destroy();
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl);
      buf = "";
      socket.pause();
      if (idle) clearTimeout(idle);
      let req: Request;
      try {
        req = JSON.parse(line) as Request;
      } catch {
        socket.end(`${JSON.stringify({ ok: false, code: "bad-request", error: "Not JSON." } satisfies Response)}\n`);
        if (!closing) armIdle();
        return;
      }
      void handle(req)
        .then((r) => socket.end(`${JSON.stringify(r)}\n`))
        .catch((e: Error) => socket.end(`${JSON.stringify({ ok: false, code: "bad-request", error: e.message } satisfies Response)}\n`))
        .finally(() => {
          if (!closing) armIdle();
        });
    });
  });

  async function listen(): Promise<void> {
    await new Promise<void>((ok, ko) => {
      net.once("error", ko);
      net.listen(o.address.path, () => {
        net.off("error", ko);
        ok();
      });
    });
  }
  try {
    // Two daemons starting together take turns: one never removes the socket the other just made.
    await underLock(process.platform === "win32" ? undefined : join(o.address.stateDir, `${o.address.key}.lock`), async () => {
      try {
        await listen();
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        // A socket file left by a daemon that died: nobody answers on it, so it goes. A live one keeps its socket.
        if (code !== "EADDRINUSE" || process.platform === "win32" || (await answers(o.address.path))) throw e;
        rmSync(o.address.path, { force: true });
        await listen();
      }
    });
  } catch (e) {
    await client.close().catch(() => {});
    throw e;
  }
  if (process.platform !== "win32") chmodSync(o.address.path, 0o600);
  // The token is written once the daemon listens, so a daemon that lost the race to listen never overwrites the live one's.
  const tmp = `${o.address.tokenFile}.${process.pid}.tmp`;
  writeFileSync(tmp, token, { mode: 0o600 });
  renameSync(tmp, o.address.tokenFile);
  armIdle();

  async function close(): Promise<void> {
    closing ??= (async () => {
      if (idle) clearTimeout(idle);
      await new Promise<void>((r) => net.close(() => r()));
      for (const s of sockets) s.destroy();
      // The calls still running end first, and answer (net.close waits for their sockets): SAP is not left halfway.
      await Promise.allSettled([...inFlight.keys()]);
      // A recording still on is saved as it is, marked incomplete.
      await recorder.close().catch(() => {});
      await client.close().catch(() => {});
      await registry.closeAll().catch(() => {});
      try {
        if (readFileSync(o.address.tokenFile, "utf8") === token) rmSync(o.address.tokenFile, { force: true });
      } catch {}
      await o.onClosed?.();
      markClosed();
    })();
    return closing;
  }

  return { close, closed, status };
}

/** Sends one request and reads the one answer. Rejects with DaemonUnreachable when nothing listens. */
export function send(path: string, req: Request): Promise<Response> {
  return sendLine<Request, Response>(path, req);
}

export function readToken(address: DaemonAddress): string | undefined {
  return readTokenFile(address.tokenFile);
}
