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
 * Several runs (terminals, agents) may call it at once, each named by its
 * SAP_CLI_RUN (runs.test.ts). Each run has its own active session. Calls on
 * different browser sessions run at the same time; calls on one session, and
 * on every SAP GUI session (one keyboard, one mouse for scripting and DIAG),
 * take turns. A session a run used is refused to the other runs until that
 * run has made no call for the hold time, or while it records it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer, type Server as NetServer, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { policyFromEnv } from "../core/guard.js";
import { waitedLine } from "../core/queue.js";
import { messageOf, type SessionInfo, type Surface } from "../core/types.js";
import { viewModeFromEnv } from "../core/views.js";
import { recorderOptionsFromEnv } from "../record/recorder.js";
import { createServer, SERVER_NAME, SERVER_VERSION } from "../server.js";
import { useMasker } from "../core/mask.js";
import { extensionMode, headlessLogon, sapWindowHeadless, wantInspect } from "../browser/chrome.js";
import type { Ledger } from "../ledger.js";
import { answers, DaemonUnreachable, type Env, readTokenFile, sendLine, stateDir, underLock, userTag } from "./local.js";

export { DaemonUnreachable, type Env, underLock };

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

/**
 * The SAP_* variables the server reads. Others are not the daemon's settings:
 * the CLI's own (SAP_CLI_*) only say where files go and which daemon to use,
 * and SAP_USER, SAP_PASSWORD or SAP_VAR_* are for exported scripts.
 * test/cli/agent.test.ts checks this list against the sources.
 */
export const SETTINGS = [
  "SAP_ALLOW_LOGOFF",
  "SAP_ALLOW_ORIGINS",
  "SAP_ALLOW_SYSTEMS",
  "SAP_ALLOW_TCODES",
  "SAP_BLOCK_TCODES",
  "SAP_BROWSER",
  "SAP_CHROME_ARGS",
  "SAP_CHROME_CDP",
  "SAP_CHROME_HEADLESS",
  "SAP_CHROME_INSPECT",
  "SAP_CHROME_PATH",
  "SAP_CHROME_PROFILE",
  "SAP_CODE",
  "SAP_CODE_TOOLS",
  "SAP_DIAG_CAPTURE",
  "SAP_DIAG_CELL",
  "SAP_DIAG_COMBO",
  "SAP_DIAG_IDLE",
  "SAP_DIAG_MAXIMIZE",
  "SAP_DIAG_PORT",
  "SAP_DIAG_QUIET_MS",
  "SAP_DIAG_REQUEST_MS",
  "SAP_DIAG_ROUTER",
  "SAP_DOWNLOAD_DIR",
  "SAP_EXTENSION_CODE",
  "SAP_EXTENSION_PORT",
  "SAP_EXTENSION_START_CHROME",
  "SAP_EXTENSION_WAIT",
  "SAP_FIORI_URL",
  "SAP_FIORI_WAIT",
  "SAP_GUI_METHOD",
  "SAP_LEDGER",
  "SAP_LEDGER_DIR",
  "SAP_MASK_FIELDS",
  "SAP_RECORD",
  "SAP_RECORD_DIR",
  "SAP_RECORD_TOOLS",
  "SAP_START_URL",
  "SAP_STRUCTURED",
  "SAP_SURFACES",
  "SAP_TIMINGS",
  "SAP_VIEW",
  "SAP_WEBGUI_URL",
  "SAP_WRITE",
  "SAP_WRITE_SYSTEMS",
] as const;
const SETTING_NAMES = new Set<string>(SETTINGS);

/** A setting whose value is never printed. */
export const isSecret = (name: string) => /PASSWORD|CODE$|TOKEN|SECRET|KEY/.test(name) && name !== "SAP_CODE";

/**
 * The settings a daemon runs under: the SAP_* variables the server reads.
 * Names are upper-cased: Windows does not tell SAP_WRITE from sap_write.
 */
export function settingsOf(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    const name = k.toUpperCase();
    if (v === undefined || !SETTING_NAMES.has(name)) continue;
    out[name] = v;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** The settings with secret values hidden, to show. */
export function shownSettings(settings: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, isSecret(k) ? "(hidden)" : v]));
}

/** The settings that differ, said for a person: empty when there is none. A secret's value is not said. */
export function settingsDiff(daemon: Record<string, string>, call: Record<string, string>): string[] {
  const names = [...new Set([...Object.keys(daemon), ...Object.keys(call)])].sort();
  const said = (n: string, v: string | undefined) => (v === undefined ? "unset" : isSecret(n) ? "set (hidden)" : `"${v}"`);
  return names.filter((n) => daemon[n] !== call[n]).map((n) => `${n}: daemon ${said(n, daemon[n])}, this call ${said(n, call[n])}`);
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
  | { token: string; op: "call"; settings: Record<string, string>; tool: string; args: Record<string, unknown>; run?: string }
  | { token: string; op: "status" }
  | { token: string; op: "stop" };

/** What the daemon answers: one line of JSON. */
export type Response =
  | { ok: true; result: CallToolResult }
  | { ok: true; status: DaemonStatus }
  | { ok: true; stopped: true }
  | { ok: false; code: "token" | "settings" | "bad-request"; error: string };

export interface DaemonStatus {
  pid: number;
  version: string;
  cwd: string;
  startedAt: string;
  lastCallAt: string;
  idleExitMinutes: number;
  calls: number;
  settings: Record<string, string>;
  /** The runs with a call under way or a session held. */
  runs?: RunStatus[];
}

export interface RunStatus {
  /** Its SAP_CLI_RUN; "" for the run without it. */
  name: string;
  /** The sessions it holds. */
  sessions: string[];
  lastCallAt: string;
}

/** A run's name (SAP_CLI_RUN): short, and safe to print in an answer. */
export const RUN_NAME = /^[A-Za-z0-9_.-]{1,40}$/;

/** How long a session stays a run's after its last call. */
export const HOLD_MINUTES = 10;

/** A run in this daemon: its calls under way, and when its last call ended. */
interface Run {
  name: string;
  calls: number;
  lastCallAt: number;
  /** Its last call's placing (callIn): the next is placed after it. */
  placing?: Promise<unknown>;
}

/** "run "a"", or the run that sets no name. */
const who = (name: string) => (name ? `run "${name}"` : "the run without SAP_CLI_RUN");
const span = (ms: number) => (ms >= 60_000 ? `${+(ms / 60_000).toFixed(1)} min` : `${+(ms / 1000).toFixed(1)} s`);

/** The tools whose "session" is the session they work in. */
const IN_SESSION = new Set(["sap_look", "sap_act", "sap_screenshot", "sap_use", "sap_replay", "sap_history", "sap_workflow_run"]);
/** sap_record's ops that work in a session ("assert" with "accept" works on a file). */
const RECORD_IN_SESSION = new Set(["start", "watch", "assert", "capture", "history"]);
/** sap_record's ops that start or change the recording that is on. */
const RECORDING_OPS = new Set(["start", "watch", "stop", "note", "undo", "variable", "assert", "capture"]);
/** The lane every SAP GUI session shares. */
const DESKTOP = "sapgui";

export interface DaemonOptions {
  /** The local ledger of actions (src/ledger.ts); the CLI passes ledgerFromEnv. Default: none. */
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
  /** How long a session stays a run's after its last call; default HOLD_MINUTES. */
  holdMs?: number;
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
  const systems = extensionMode(o.env) ? (await import("../browser/extension/index.js")).systemsAccess : undefined;
  // SAP_CHROME_INSPECT, as in the MCP server: the user can log on in a headless SAP window while the daemon runs.
  wantInspect();
  // SAP_MASK_FIELDS: the server masks its answers; the daemon's own (a refusal before the call reaches it) too.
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
  });
  // The side panel's Start/Stop recording button, once this daemon's relay runs.
  if (extensionMode(o.env)) (await import("../browser/extension/index.js")).panelRecording(panelRecord, recorder);
  const client = new Client(CLI_CLIENT);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);

  const startedAt = new Date();
  let lastCallAt = startedAt;
  let calls = 0;
  /** The calls under way: close() waits for them. */
  const inFlight = new Set<Promise<unknown>>();
  let idle: ReturnType<typeof setTimeout> | undefined;
  let closing: Promise<void> | undefined;
  let markClosed!: () => void;
  const closed = new Promise<void>((r) => (markClosed = r));
  const sockets = new Set<Socket>();

  // The runs: each has its own active session (Registry.callers) and holds the sessions it uses.
  const holdMs = o.holdMs ?? HOLD_MINUTES * 60_000;
  const runs = new Map<string, Run>();
  const inRun = new AsyncLocalStorage<Run>();
  /** Session id to the name of the run that used it last. */
  const holds = new Map<string, string>();
  /** The session the recording that is on records. */
  let recording: string | undefined;
  recorder.onChange((n) => (recording = n.state === "on" ? n.session : undefined));
  const me = () => inRun.getStore()?.name ?? "";
  /** Does `name` still hold session `id`: a call of it under way, its last call within the hold time, or a recording there. */
  const holding = (name: string, id: string) => {
    if (recording === id) return true;
    const r = runs.get(name);
    return !!r && (r.calls > 0 || Date.now() - r.lastCallAt < holdMs);
  };
  const heldText = (id: string, holder: string) => {
    const r = runs.get(holder);
    const doing = recording === id ? ", which is recording it" : r?.calls ? ", which has a call under way" : r ? ` (its last call ${span(Date.now() - r.lastCallAt)} ago)` : "";
    const until = recording === id ? "it stops the recording" : `it has made no call for ${span(holdMs)}`;
    return `Session ${id} is in use by ${who(holder)}${doing}: not run. Name another session (sessions lists them), or wait until ${until}.`;
  };
  registry.callers = {
    current: () => inRun.getStore()?.name || undefined,
    claim: (info) => {
      const holder = holds.get(info.id);
      if (holder !== undefined && holder !== me() && holding(holder, info.id)) throw new Error(heldText(info.id, holder));
      holds.set(info.id, me());
    },
    free: (info) => {
      const holder = holds.get(info.id);
      return holder === undefined || holder === me() || !holding(holder, info.id);
    },
  };
  /** The sessions other runs than the caller's hold now, as "chrome:1 (run "a")". */
  const heldByOthers = () => [...holds].filter(([id, h]) => h !== me() && holding(h, id) && registry.resolve(id)?.id === id).map(([id, h]) => `${id} (${who(h)})`);

  const status = (): DaemonStatus => ({
    pid: process.pid,
    version: SERVER_VERSION,
    cwd: o.cwd,
    startedAt: startedAt.toISOString(),
    lastCallAt: lastCallAt.toISOString(),
    idleExitMinutes: o.idleMs / 60_000,
    calls,
    settings: shownSettings(settings),
    runs: [...runs.values()]
      .map((r) => ({ name: r.name, sessions: [...holds].filter(([id, h]) => h === r.name && holding(h, id)).map(([id]) => id), lastCallAt: new Date(r.lastCallAt).toISOString(), calls: r.calls }))
      .filter((r) => r.sessions.length || r.calls)
      .map(({ calls: _c, ...r }) => r),
  });

  const armIdle = () => {
    if (idle) clearTimeout(idle);
    // A person recording holds the daemon: the person may work for longer than the idle time without a call. So does
    // a call still under way (another run's call answered meanwhile).
    idle = setTimeout(() => (recorder.watching || inFlight.size ? armIdle() : void close()), o.idleMs);
    idle.unref?.();
  };

  /** One lane per browser session, one for every SAP GUI session: the calls in a lane take turns, in the order they came. */
  const lanes = new Map<string, { tail: Promise<unknown>; session: string }>();
  function inLane(info: SessionInfo | undefined, f: () => Promise<CallToolResult>): Promise<CallToolResult> {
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
      const first = r.content[0];
      return first?.type === "text" ? { ...r, content: [{ ...first, text: `${line}\n${first.text}` }, ...r.content.slice(1)] } : r;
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

  /** The session a call works in, resolved and claimed before it runs; undefined for a call that names none. */
  async function sessionOf(tool: string, args: Record<string, unknown>): Promise<SessionInfo | undefined> {
    if (inSession(tool, args)) return registry.target(typeof args.session === "string" ? args.session : undefined);
    // stop, note...: the recording's session (the caller's: recordingRefusal).
    if (tool === "sap_record" && recording && RECORDING_OPS.has(String(args.op ?? ""))) return registry.resolve(recording);
    return undefined;
  }

  /** Why a call may not start or change the recording that is on: another run's. */
  function recordingRefusal(tool: string, args: Record<string, unknown>): string | undefined {
    if (tool !== "sap_record" || !recording || !RECORDING_OPS.has(String(args.op ?? "")) || args.accept !== undefined) return undefined;
    const holder = holds.get(recording);
    if (holder === undefined || holder === me()) return undefined;
    return `Not run: the recording on session ${recording} belongs to ${who(holder)}: only that run can stop or change it, and one recording runs at a time.`;
  }

  /** One call, in its run: its session resolved and claimed in the order the run sent its calls, then its turn in the lane. */
  async function callIn(run: Run, tool: string, given: Record<string, unknown>): Promise<CallToolResult> {
    const failed = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text: masked.text(text) }] });
    const refused = recordingRefusal(tool, given);
    if (refused) return failed(refused);
    const args = { ...given };
    const placed = (run.placing ?? Promise.resolve()).then(async () => {
      const info = await sessionOf(tool, args);
      // The session as resolved now: a list number or the active session cannot move before the call runs.
      if (info && inSession(tool, args)) args.session = info.id;
      return { result: inLane(info, () => client.callTool({ name: tool, arguments: args }, undefined, { timeout: CALL_TIMEOUT_MS }) as Promise<CallToolResult>) };
    });
    run.placing = placed.catch(() => {});
    try {
      const { result } = await placed;
      const r = await result;
      // sessions: which ones the other runs hold.
      const others = tool === "sap_sessions" && !r.isError ? heldByOthers() : [];
      const first = r.content[0];
      if (others.length && first?.type === "text") return { ...r, content: [{ ...first, text: `${first.text}\n${masked.text(`In use by other runs: ${others.join(", ")}.`)}` }, ...r.content.slice(1)] };
      return r;
    } catch (e) {
      // The session could not be resolved (none, several fit) or another run holds it.
      return failed(messageOf(e));
    }
  }

  async function handle(req: Request): Promise<Response> {
    if (!req || typeof req !== "object" || typeof (req as { token?: unknown }).token !== "string") return { ok: false, code: "bad-request", error: "Not a request." };
    if (req.token !== token) return { ok: false, code: "token", error: "Wrong daemon token." };
    if (req.op === "status") return { ok: true, status: status() };
    if (req.op === "stop") {
      setImmediate(() => void close());
      return { ok: true, stopped: true };
    }
    if (req.op !== "call" || typeof req.tool !== "string") return { ok: false, code: "bad-request", error: "Unknown request." };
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
    const name = req.run ?? "";
    if (typeof name !== "string" || (name !== "" && !RUN_NAME.test(name))) return { ok: false, code: "bad-request", error: "SAP_CLI_RUN names a run: letters, digits, '.', '_' or '-', up to 40." };
    calls++;
    lastCallAt = new Date();
    let run = runs.get(name);
    if (!run) runs.set(name, (run = { name, calls: 0, lastCallAt: Date.now() }));
    const mine = run;
    mine.calls++;
    const job = inRun.run(mine, () => callIn(mine, req.tool, req.args ?? {}));
    inFlight.add(job);
    try {
      return { ok: true, result: await job };
    } finally {
      inFlight.delete(job);
      mine.calls--;
      mine.lastCallAt = Date.now();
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
      // The calls still running end first: their answers are lost, but SAP is not left halfway.
      await Promise.allSettled([...inFlight]);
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
