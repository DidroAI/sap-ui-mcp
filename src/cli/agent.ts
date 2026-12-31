/**
 * The agent CLI: the MCP tools as shell commands, for coding agents that
 * have a shell (Claude Code, Codex, Cursor).
 *
 *   sap-ui-automation look            → sap_look       sap-ui-automation act '<json>'  → sap_act ('[...]': "actions")
 *   sap-ui-automation new-session <transaction>  → sap_act newSession
 *   sap-ui-automation use <ref>       → sap_use
 *   sap-ui-automation screenshot      → sap_screenshot sap-ui-automation record <op>   → sap_record
 *   sap-ui-automation pick [<name>]   the control with the cursor, or named: its locator and SDK lines (pick.ts)
 *   sap-ui-automation sessions        → sap_sessions (through a running daemon; else the one-shot listing)
 *   sap-ui-automation daemon status|stop
 *
 * `act` (and `okcode`, `open`) prints sap_act's whole answer, as an MCP
 * client gets it: the notes, then the lines that changed or the new screen.
 * `look` prints a few short lines (where the screen is, the status bar).
 * Each writes the path of a file that holds the whole answer. Screen lines
 * are cut at MAX_LINE; notes and the reason of an error never are.
 * The calls go to a daemon (daemon.ts) that keeps the SAP connection and
 * the MCP server's state between them.
 */
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readdirSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { disconnectChrome } from "../surfaces/browser/chrome.js";
import { helpTarget } from "../session/help.js";
import { listHint } from "../view/views.js";
import { pickLines } from "./pick.js";
import { surfacesFromEnv } from "../surfaces/index.js";
import { ledgerFromEnv, stateHome } from "../act/ledger.js";
import {
  AGENT_FEATURE,
  AGENT_NAME,
  type DaemonAddress,
  daemonAddress,
  DaemonUnreachable,
  type Env,
  readToken,
  type Request,
  type Response,
  send,
  settingsOf,
  shownSettings,
  startDaemon,
  idleMsFromEnv,
} from "./daemon.js";

export const AGENT_HELP = `Agent CLI (look prints a short summary and writes the whole screen to a file; act prints its whole answer, as sap_act gives it):
  sap-ui-automation look [--full] [--diff] [--id <id> [--rows 0-50] [--cols A,B]] [--query <text>] [--print]
  sap-ui-automation act '<json action>' [--full]     e.g. act '{"do":"set","id":"ctxtVBAK-VBELN","value":"4711"}'
  sap-ui-automation act '[<json action>, ...]'       one screen's actions in one call, e.g. act '[{"do":"set","id":"ctxtVBAK-VKORG","value":"1000"},{"do":"key","key":0}]'
  sap-ui-automation act set <id> <value> | press <id> | key <n> | okcode <cmd> | select <id> | check <id> [true|false]
              | combo <id> [key] | f4 <id> | dblclick <id> | scroll <id> <to> | open <intent>    shorthand for one action
  sap-ui-automation okcode <cmd>                     same as act okcode <cmd>, e.g. okcode /nVA03 (it submits: no Enter after it)
  sap-ui-automation open <intent>                    same as act open <intent>: a Fiori app, e.g. open '#SalesOrder-manage'
  sap-ui-automation new-session <transaction> [--session <source-id>]   open a second SAP session
  sap-ui-automation use <ref>                        make a session the active one (sessions lists them)
  sap-ui-automation screenshot                       a PNG of the session's window or tab
  sap-ui-automation pick [<label or id>]             the control with the cursor (or named): its locator and SDK lines
  sap-ui-automation record <op> ['<json>']           start <name>, assert '{"check":"status","contains":"saved"}', stop, list, ...
  sap-ui-automation record start --person [name]    record what you do by hand in a Web GUI or Fiori tab or the SAP GUI window, until record stop
  sap-ui-automation daemon status|stop               the background process that keeps the SAP connection
  look, act, okcode, open, new-session, screenshot, pick and record take --session <ref>. Exit code: 0 done, 1 error or refused, 2 usage.
  Writes run unless SAP_WRITE=off (with SAP_WRITE_SYSTEMS set, only on those systems); your own command approval is the only question before one.
  SAP_CLI_DIR=dir       where answers go (default .sap-gui/screens); SAP_CLI_IDLE=30  minutes before the daemon exits
  SAP_CLI_SESSION=name  one daemon for every directory that sets this name (default: one per directory)
  SAP_CLI_AGENT=name    this agent's own active session and list numbers, for several agents in one directory`;

export interface AgentContext {
  env: Env;
  cwd: string;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Starts a daemon when none answers. Default: `sap-ui-automation daemon run`, detached. */
  start?: (address: DaemonAddress, ctx: AgentContext) => Promise<void> | void;
  /** How long a starting daemon has to answer. */
  startTimeoutMs?: number;
}

/** The commands this module answers. */
export const AGENT_COMMANDS = new Set(["look", "act", "okcode", "open", "new-session", "use", "screenshot", "record", "daemon", "pick"]);

class Usage extends Error {}

/** SAP_CLI_AGENT: the agent these commands are of; unset or empty: none (the shared active session). */
function agentOf(env: Env): string | undefined {
  const name = env.SAP_CLI_AGENT || undefined;
  if (name !== undefined && !AGENT_NAME.test(name)) throw new Usage(`SAP_CLI_AGENT names an agent: letters, digits, '.', '_' or '-', up to 40 (not "${name.slice(0, 40)}").`);
  return name;
}

/**
 * Asked before an agent's command is sent: a daemon an older sap-ui-automation started (still running after an
 * upgrade) drops SAP_CLI_AGENT, and would run the command in the shared active session.
 */
async function takesAgents(address: DaemonAddress, ctx: AgentContext): Promise<void> {
  const r = (await request(address, (token) => ({ token, op: "status" }), ctx, true)) as Response;
  if (!r.ok) throw new Error(r.error);
  if ("status" in r && r.status.features?.includes(AGENT_FEATURE)) return;
  const version = "status" in r ? ` ${r.status.version}` : "";
  throw new Error(`Not run: the sap-ui-automation daemon${version} for this directory is older than this CLI and does not know SAP_CLI_AGENT: the command would run in the shared active session. Run "sap-ui-automation daemon stop", then repeat the command.`);
}

interface Parsed {
  positional: string[];
  flags: Map<string, string | true>;
}

const VALUE_FLAGS = new Set(["session", "id", "rows", "cols", "query"]);
const BOOL_FLAGS = new Set(["full", "diff", "print", "person"]);

function parse(argv: string[]): Parsed {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (!a.startsWith("--") || a.length === 2) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = a.slice(2, eq < 0 ? undefined : eq);
    if (VALUE_FLAGS.has(name)) {
      const v = eq >= 0 ? a.slice(eq + 1) : argv[++i];
      if (v === undefined || (eq < 0 && v.startsWith("--"))) throw new Usage(`--${name} needs a value (--${name}=<value> for one that starts with --).`);
      flags.set(name, v);
    } else if (BOOL_FLAGS.has(name) && eq < 0) flags.set(name, true);
    else throw new Usage(`Unknown option --${name}.`);
  }
  return { positional, flags };
}

function only(p: Parsed, allowed: string[], cmd: string): void {
  for (const k of p.flags.keys()) if (!allowed.includes(k)) throw new Usage(`${cmd} does not take --${k}.`);
}

function json(raw: string, what: string): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch (e) {
    throw new Usage(`${what} is not JSON (${(e as Error).message}). Quote it for the shell: '{"do":"key","key":0}'.`);
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Usage(`${what} must be a JSON object.`);
  return v as Record<string, unknown>;
}

/** `act <verb> ...`: the positional shorthand, for the verbs whose arguments have one obvious order. */
const SHORTHAND: Record<string, string[]> = {
  set: ["id", "value"],
  press: ["id"],
  click: ["id"],
  key: ["key"],
  okcode: ["value"],
  select: ["id"],
  check: ["id", "value"],
  combo: ["id", "key"],
  f4: ["id"],
  dblclick: ["id"],
  scroll: ["id", "to"],
  open: ["app"],
};

/**
 * `act '[...]'`: the actions of a batch (sap_act's "actions"), each a JSON
 * object; sap_act checks them. Undefined when the words are not a JSON array.
 */
export function actionsOf(words: string[]): Record<string, unknown>[] | undefined {
  const [first, ...rest] = words;
  if (first === undefined || !first.trimStart().startsWith("[")) return undefined;
  if (rest.length) throw new Usage("act takes one JSON list of actions; quote it as one argument.");
  let v: unknown;
  try {
    v = JSON.parse(first);
  } catch (e) {
    throw new Usage(`The actions are not JSON (${(e as Error).message}). Quote them for the shell: '[{"do":"set","id":"...","value":"..."},{"do":"key","key":0}]'.`);
  }
  if (!Array.isArray(v) || !v.length || v.some((x) => !x || typeof x !== "object" || Array.isArray(x))) throw new Usage("act '[...]' takes a non-empty list of JSON actions (objects).");
  return v as Record<string, unknown>[];
}

/**
 * The answer to sap_act's {"actions":[...]} sent to act (0.9.0 after-fixes check, N5): the CLI's form of that call. It
 * gives these actions ready to run only when that is the whole call, its session (in the JSON or `--session`) and "full"
 * as flags: a command that left one out would run them on another session (review of #348). Two sessions named,
 * newSession, an action's fields beside them or what the shell cannot quote: the form to fill.
 */
function listForm(action: Record<string, unknown>, flags: { session?: string | undefined; full?: boolean }): string {
  const { actions, session, full, newSession, ...other } = action;
  const form = '[{"do":"set","id":"...","value":"..."},{"do":"key","key":0}]';
  const word = (s: string) => (/^[\w:./@+-]+$/.test(s) ? s : s.includes("'") ? undefined : `'${s}'`);
  const own = typeof session === "string" || typeof session === "number" ? String(session) : undefined;
  const named = [...new Set([flags.session, own].filter((x): x is string => x !== undefined))];
  const ref = named.length === 1 ? word(named[0] as string) : undefined;
  const on = ref ? ` --session ${ref}` : "";
  if (newSession !== undefined) {
    const tx = typeof newSession === "string" ? word(newSession) : undefined;
    return `act opens no session: new-session ${tx ?? "<transaction>"}${on}, then act '${form}' --session and the id it gives.`;
  }
  if (named.length > 1) return `act takes several actions as a JSON list, on one session: act '${form}' --session and one of ${named.map((x) => `"${x}"`).join(", ")}.`;
  const list = Array.isArray(actions) ? JSON.stringify(actions) : "";
  const whole = list.startsWith("[{") && !list.includes("'") && !Object.keys(other).length && (session === undefined || own !== undefined) && (full === undefined || typeof full === "boolean") && (named.length === 0 || ref !== undefined);
  return `act takes several actions as a JSON list: act '${whole ? list : form}'${on}${whole && (full === true || flags.full) ? " --full" : ""}.`;
}

export function actionOf(words: string[], flags: { session?: string | undefined; full?: boolean } = {}): Record<string, unknown> {
  const [first, ...rest] = words;
  if (first === undefined) throw new Usage(`act needs an action: '{"do":"key","key":0}' or a shorthand such as: act set <id> <value>.`);
  if (first.trimStart().startsWith("{")) {
    if (rest.length) throw new Usage("act takes one JSON action; quote it as one argument.");
    const action = json(first, "The action");
    if ("actions" in action) throw new Usage(listForm(action, flags));
    return action;
  }
  const names = SHORTHAND[first];
  if (!names) throw new Usage(`"${first}" has no shorthand: write the action as JSON, e.g. act '{"do":"${first}",...}'. Shorthands: ${Object.keys(SHORTHAND).join(", ")}.`);
  if (rest.length > names.length) throw new Usage(`act ${first} takes ${names.map((n) => `<${n}>`).join(" ")}; for more (a grid cell, a row), write the action as JSON.`);
  const action: Record<string, unknown> = { do: first };
  rest.forEach((v, i) => {
    const name = names[i] as string;
    if ((name === "key" && first === "key") || name === "to") action[name] = /^\d+$/.test(v) ? Number(v) : v;
    else if (first === "check" && name === "value") action[name] = v === "false" ? false : v === "true" ? true : v;
    else action[name] = v;
  });
  return action;
}

interface Call {
  tool: string;
  args: Record<string, unknown>;
  /** How the answer is printed. */
  kind: "screen" | "list" | "text" | "image";
  print: boolean;
  /** The file name's tag: look, act, ... */
  tag: string;
}

function callOf(cmd: string, p: Parsed): Call {
  const session = p.flags.get("session") as string | undefined;
  const withSession = (args: Record<string, unknown>) => (session !== undefined ? { ...args, session } : args);
  const print = p.flags.get("print") === true;
  switch (cmd) {
    case "sessions":
      only(p, [], cmd);
      if (p.positional.length) throw new Usage(`sessions takes no arguments, not "${p.positional[0]}"; to pick one: sap-ui-automation use <number>.`);
      return { tool: "sap_sessions", args: {}, kind: "list", print, tag: cmd };
    case "new-session":
      only(p, ["session", "print"], cmd);
      if (p.positional.length !== 1) throw new Usage("new-session takes a transaction, e.g. new-session VA03 --session <source-id>.");
      return { tool: "sap_act", args: withSession({ newSession: p.positional[0] }), kind: "screen", print, tag: cmd };
    case "use": {
      only(p, ["print"], cmd);
      const ref = p.positional[0];
      if (!ref || p.positional.length > 1) throw new Usage("use takes one session: a number, id, system, transaction, or sapgui, webgui, webdynpro, fiori (sap-ui-automation sessions lists them).");
      return { tool: "sap_use", args: { session: ref }, kind: "screen", print, tag: cmd };
    }
    case "look": {
      only(p, ["session", "full", "diff", "id", "rows", "cols", "query", "print"], cmd);
      if (p.positional.length) throw new Usage(`look takes options only (--id, --rows, --cols, --query, --full, --diff), not "${p.positional[0]}".`);
      const args: Record<string, unknown> = {};
      for (const k of ["id", "rows", "cols", "query"]) if (p.flags.has(k)) args[k] = p.flags.get(k);
      if (p.flags.get("full")) args.full = true;
      if (p.flags.get("diff")) args.diff = true;
      // A query's answer is the few lines it found: printed, as grep prints them. So is SAP's help (--id help:<id>): it is no screen.
      return { tool: "sap_look", args: withSession(args), kind: "screen", print: print || p.flags.has("query") || !!helpTarget(String(p.flags.get("id") ?? "")), tag: cmd };
    }
    case "act": {
      only(p, ["session", "full", "print"], cmd);
      const actions = actionsOf(p.positional);
      const args: Record<string, unknown> = actions ? { actions } : { action: actionOf(p.positional, { session, full: p.flags.get("full") === true }) };
      if (p.flags.get("full")) args.full = true;
      return { tool: "sap_act", args: withSession(args), kind: "screen", print, tag: cmd };
    }
    // `okcode /nVA03` and `open #SalesOrder-manage`: agents write them as commands of their own.
    case "okcode":
    case "open":
      if (p.positional.length !== 1) throw new Usage(cmd === "okcode" ? "okcode takes one command, e.g. okcode /nVA03." : "open takes one app: a Fiori intent, e.g. open '#SalesOrder-manage', or a Web Dynpro app's name, e.g. open /SCMTMS/FRE_ORDER.");
      return callOf("act", { ...p, positional: [cmd, ...p.positional] });
    case "screenshot":
      only(p, ["session"], cmd);
      if (p.positional.length) throw new Usage(`screenshot takes --session only, not "${p.positional[0]}".`);
      return { tool: "sap_screenshot", args: withSession({}), kind: "image", print, tag: cmd };
    case "record": {
      only(p, ["session", "print", "person"], cmd);
      const [op, more, ...extra] = p.positional;
      if (!op) throw new Usage("record needs an operation: start, assert, capture, variable, note, undo, status, stop, list, export.");
      if (extra.length) throw new Usage(`record ${op} takes one more argument at most: JSON, or a name.`);
      const person = p.flags.get("person") === true;
      if (person && op !== "start") throw new Usage("--person goes with record start: record start --person [name].");
      // A person recording: what the user does by hand in a Web GUI or Fiori tab or the SAP GUI window (sap_record watch).
      let args: Record<string, unknown> = { op: person ? "watch" : op };
      if (more !== undefined) {
        if (more.trimStart().startsWith("{")) args = { ...json(more, `record ${op}'s argument`), op: args.op };
        else if (op === "note") args.text = more;
        else if (op === "start" || op === "export") args.name = more;
        else throw new Usage(`record ${op} takes JSON, e.g. record assert '{"check":"status","contains":"saved"}'.`);
      }
      return { tool: "sap_record", args: withSession(args), kind: "text", print, tag: "record" };
    }
  }
  throw new Usage(`Unknown command "${cmd}".`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Starts `sap-ui-automation daemon run` in the background, detached from this call, with this call's environment. */
function spawnDaemon(address: DaemonAddress, ctx: AgentContext): void {
  const entry = process.argv[1];
  if (!entry) throw new Error("Cannot tell how this CLI was started: start the daemon with sap-ui-automation daemon run.");
  const log = openSync(address.logFile, "a", 0o600);
  try {
    const child = spawn(process.execPath, [...process.execArgv, entry, "daemon", "run"], {
      cwd: ctx.cwd,
      env: ctx.env as NodeJS.ProcessEnv,
      detached: true,
      stdio: ["ignore", log, log],
      windowsHide: true,
    });
    child.unref();
  } finally {
    closeSync(log);
  }
}

/**
 * One request to the daemon for this directory. With `autostart`, a daemon
 * is started when none answers; without, undefined then.
 */
async function request(address: DaemonAddress, make: (token: string) => Request, ctx: AgentContext, autostart: boolean): Promise<Response | undefined> {
  const wait = ctx.startTimeoutMs ?? 15_000;
  let deadline = Date.now() + wait;
  let started = false;
  for (;;) {
    const token = readToken(address);
    if (token) {
      try {
        const r = await send(address.path, make(token));
        // A token file from a daemon that died, read before the new one wrote its own: read it again.
        if (!r.ok && r.code === "token" && Date.now() < deadline) {
          await sleep(100);
          continue;
        }
        return r;
      } catch (e) {
        if (!(e instanceof DaemonUnreachable)) throw e;
      }
    }
    if (!autostart) return undefined;
    if (!started) {
      started = true;
      deadline = Date.now() + wait;
      await (ctx.start ?? spawnDaemon)(address, ctx);
      if (ctx.start) continue;
    } else if (Date.now() > deadline) {
      throw new Error(`The sap-ui-automation daemon did not start within ${Math.round(wait / 1000)} s. Its log: ${address.logFile}`);
    }
    await sleep(50);
  }
}

/**
 * The directory answers go to. The default is in the project folder: its
 * `.sap-gui/.gitignore` (`*`) keeps the screens out of git. A folder the
 * user chose with SAP_CLI_DIR gets none.
 */
function screensDir(ctx: AgentContext): string {
  if (ctx.env.SAP_CLI_DIR) return resolve(ctx.cwd, ctx.env.SAP_CLI_DIR);
  const base = resolve(ctx.cwd, ".sap-gui");
  mkdirSync(base, { recursive: true });
  try {
    writeFileSync(join(base, ".gitignore"), "*\n", { flag: "wx" });
  } catch (e) {
    // One there already (perhaps the user's own) stays as it is.
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return join(base, "screens");
}

/** Answers kept in the directory; older ones go. */
const KEEP = 200;

/** Writes `data` to `<dir>/<n>-<tag>.<ext>`, n one above the highest there; concurrent calls never share a file. */
export function writeAnswer(dir: string, tag: string, ext: string, data: string | Buffer): string {
  mkdirSync(dir, { recursive: true });
  const numbered = readdirSync(dir)
    .map((f) => ({ f, n: Number(/^(\d+)-/.exec(f)?.[1]) }))
    .filter((x) => Number.isInteger(x.n))
    .sort((a, b) => a.n - b.n);
  if (numbered.length > KEEP) for (const { f } of numbered.slice(0, numbered.length - KEEP)) rmSync(join(dir, f), { force: true });
  let n = (numbered.at(-1)?.n ?? 0) + 1;
  for (;;) {
    const path = join(dir, `${n}-${tag}.${ext}`);
    let fd: number;
    try {
      fd = openSync(path, "wx", 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") {
        n++;
        continue;
      }
      throw e;
    }
    try {
      // One writeSync may write less than asked (a large PNG): write the rest until none is left.
      const bytes = typeof data === "string" ? Buffer.from(data) : data;
      for (let at = 0; at < bytes.length; ) at += writeSync(fd, bytes, at, bytes.length - at);
    } finally {
      closeSync(fd);
    }
    return path;
  }
}

/** A path inside cwd as a relative path with forward slashes (the same on Windows, and fine in its shells); else the path as is. */
function shown(path: string, cwd: string): string {
  const rel = relative(cwd, path);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel.split("\\").join("/") : path;
}

const MAX_LINE = 240;
const cut = (l: string) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE - 1)}…` : l);

const STATUS_BAR = /^(?:[~+=-] )?(?:wnd\[\d+\]\/)?sbar {2}status {2}\S/;

/**
 * The lines worth printing of a screen answer (sap_act, sap_look, sap_use):
 * the lines before the screen (the action's note, the STATUS
 * line, the code line, a note about a new session), the screen's first
 * line (where it is, or how much changed), and the status bar when it says
 * something the STATUS line did not.
 */
export function screenSummary(text: string): string[] {
  const lines = text.split("\n");
  const blank = lines.indexOf("");
  // An action's answer: notes, a blank line, the screen. A look: the screen (after a "waited" note or the server's NOTE).
  let head = blank > 0 ? lines.slice(0, blank) : [];
  let body = blank > 0 ? lines.slice(blank + 1) : lines;
  if (blank <= 0)
    while (body[0]?.startsWith("(This call waited") || body[0]?.startsWith("NOTE: ")) {
      head = [...head, body[0]];
      body = body.slice(1);
    }
  // The notes are said whole; only lines of the screen are cut.
  const out = head.slice(0, 6);
  const top = body.find((l) => l.trim() !== "");
  if (top !== undefined) out.push(cut(top));
  const code = lines.find((l) => /^\s*code:/.test(l));
  if (code && !out.includes(code)) out.push(code);
  const bar = body.find((l) => STATUS_BAR.test(l));
  const hasStatus = out.some((l) => l.startsWith("STATUS "));
  if (bar && bar !== top && !(hasStatus && /status {2}[EWA]: /.test(bar))) out.push(cut(bar));
  return out;
}

/**
 * What `act` prints: sap_act's answer as the MCP client gets it (the notes,
 * then the screen or the lines that changed), each screen line cut at
 * MAX_LINE. Agents that got only "CHANGED n of m lines" ran a look or read
 * the file after nearly every act.
 */
export function actLines(text: string): string[] {
  const lines = text.split("\n");
  const blank = lines.indexOf("");
  if (blank <= 0) return lines;
  return [...lines.slice(0, blank + 1), ...lines.slice(blank + 1).map(listShort).map(cut)];
}

/**
 * A list's line too long to print, in short: its explanation of the row numbers puts what a scroll changes ("row
 * N is usr/lbl[col,N-4]", the columns of rows without braces) past MAX_LINE. The screen file has it whole.
 */
function listShort(line: string): string {
  if (line.length <= MAX_LINE) return line;
  const mark = /^[~+=-] /.exec(line)?.[0] ?? "";
  const list = listHint(line.slice(mark.length));
  return list ? `${mark}${list.head}  (${[...list.parts, "whole in the screen file"].join("; ")})` : line;
}

/** The first line of sap_look's answer when the screen is the one the last act answered with (look-tools.ts UNCHANGED). */
const UNCHANGED_HEAD = "Unchanged since your last sap_act";

/** Runs one agent CLI command; answers the exit code. */
export async function agentCommand(argv: string[], ctx: AgentContext): Promise<number> {
  const [cmd = "", ...rest] = argv;
  try {
    if (cmd === "daemon") return await daemonCommand(rest, ctx);
    if (cmd === "pick") return await pickCommand(parse(rest), ctx);
    const call = callOf(cmd, parse(rest));
    const agent = agentOf(ctx.env);
    const address = daemonAddress(ctx.env, ctx.cwd);
    const settings = settingsOf(ctx.env);
    if (agent) await takesAgents(address, ctx);
    const r = (await request(address, (token) => ({ token, op: "call", settings, tool: call.tool, args: call.args, ...(agent ? { agent } : {}) }), ctx, true)) as Response;
    if (!r.ok) {
      ctx.err(r.error);
      return 1;
    }
    if (!("result" in r)) throw new Error("The sap-ui-automation daemon answered something else than a result.");
    return present(call, r.result, ctx);
  } catch (e) {
    if (e instanceof Usage) {
      ctx.err(`${e.message}\n\n${AGENT_HELP}`);
      return 2;
    }
    ctx.err((e as Error).message);
    return 1;
  }
}

/** `pick [<label or id>]`: the daemon reads the full view and the focused control (a read); the lines are made here. */
async function pickCommand(p: Parsed, ctx: AgentContext): Promise<number> {
  only(p, ["session"], "pick");
  if (p.positional.length > 1) throw new Usage("pick takes one label or id; quote one with spaces: pick 'Sold-to party'.");
  const session = p.flags.get("session") as string | undefined;
  const agent = agentOf(ctx.env);
  const address = daemonAddress(ctx.env, ctx.cwd);
  if (agent) await takesAgents(address, ctx);
  const r = (await request(address, (token) => ({ token, op: "pick", settings: settingsOf(ctx.env), ...(session !== undefined ? { session } : {}), ...(agent ? { agent } : {}) }), ctx, true)) as Response;
  if (!r.ok) return ctx.err(r.error), 1;
  if (!("pick" in r)) throw new Error("The sap-ui-automation daemon answered something else than a screen.");
  const name = p.positional[0];
  if (name === undefined && !r.pick.focus) return ctx.err("No control has the cursor in this SAP session. Click into one in SAP and run pick again, or name it: sap-ui-automation pick <label or id>."), 1;
  try {
    for (const l of pickLines(r.pick.view, name ?? { focus: r.pick.focus as string })) ctx.out(l);
    return 0;
  } catch (e) {
    return ctx.err((e as Error).message), 1;
  }
}

/** `sessions` goes through the daemon only when one is running: without one, the one-shot listing is the same list. */
export async function daemonRunning(ctx: Pick<AgentContext, "env" | "cwd">): Promise<boolean> {
  const address = daemonAddress(ctx.env, ctx.cwd);
  const token = readToken(address);
  if (!token) return false;
  try {
    return (await send(address.path, { token, op: "status" })).ok;
  } catch {
    return false;
  }
}

function present(call: Call, result: CallToolResult, ctx: AgentContext): number {
  const error = result.isError === true;
  const image = result.content.find((c) => c.type === "image");
  if (image && image.type === "image") {
    const path = writeAnswer(screensDir(ctx), call.tag, "png", Buffer.from(image.data, "base64"));
    ctx.out(`screenshot: ${shown(path, ctx.cwd)}`);
    // SAP_MASK_FIELDS: what the boxes may miss.
    for (const c of result.content) if (c.type === "text") ctx.out(c.text);
    return 0;
  }
  const text = result.content
    .filter((c) => c.type === "text")
    .map((c) => (c.type === "text" ? c.text : ""))
    .join("\n");
  if (call.print || call.kind === "list") {
    ctx.out(text);
    return error ? 1 : 0;
  }
  // The current look contains the complete view, even if a previous act only printed a diff.
  if (!error && call.tool === "sap_look" && text.startsWith(UNCHANGED_HEAD)) {
    ctx.out(text.split("\n", 1)[0] ?? "");
    const path = writeAnswer(screensDir(ctx), call.tag, "txt", text.slice(text.indexOf("\n") + 1));
    ctx.out(`screen: ${shown(path, ctx.cwd)}`);
    return 0;
  }
  const lines = text.split("\n");
  let printed: string[];
  if (call.tool === "sap_act") printed = actLines(text);
  else if (error) {
    // The message, whole (a reason is never cut), up to the screen that may follow it.
    const blank = lines.indexOf("");
    printed = blank > 0 ? lines.slice(0, blank) : lines;
  } else if (call.kind === "screen") printed = screenSummary(text);
  else printed = lines.length <= 4 ? lines.map(cut) : lines.slice(0, 3).map(cut);
  const whole = printed.join("\n") === text;
  const out = error ? ctx.err : ctx.out;
  for (const l of printed) out(l);
  // A screen always has its file: the agent can count on the path.
  if (!whole || call.kind === "screen") out(`${call.kind === "screen" ? "screen" : "full answer"}: ${shown(writeAnswer(screensDir(ctx), call.tag, "txt", text), ctx.cwd)}`);
  return error ? 1 : 0;
}

async function daemonCommand(argv: string[], ctx: AgentContext): Promise<number> {
  const [sub] = argv;
  const address = daemonAddress(ctx.env, ctx.cwd);
  if (sub === "status") {
    const r = await request(address, (token) => ({ token, op: "status" }), ctx, false);
    if (!r) return ctx.out("No sap-ui-automation daemon runs for this directory."), 0;
    if (!r.ok || !("status" in r)) return ctx.err(r.ok ? "Unexpected answer." : r.error), 1;
    const s = r.status;
    const settings = Object.entries(shownSettings(s.settings)).map(([k, v]) => `${k}=${v}`).join(" ") || "(no SAP_* setting: SAP_WRITE is on, the default)";
    ctx.out(`sap-ui-automation daemon ${s.version}, pid ${s.pid}, for ${s.cwd}; since ${s.startedAt}, ${s.calls} call(s), last ${s.lastCallAt}; exits after ${s.idleExitMinutes} min without a call.`);
    ctx.out(`settings: ${settings}`);
    return 0;
  }
  if (sub === "stop") {
    const r = await request(address, (token) => ({ token, op: "stop" }), ctx, false);
    if (!r) return ctx.out("No sap-ui-automation daemon runs for this directory."), 0;
    if (!r.ok) return ctx.err(r.error), 1;
    const running = "running" in r ? (r.running ?? 0) : 0;
    ctx.out(running ? `sap-ui-automation daemon stopping: ${running === 1 ? "1 call still runs; it finishes" : `${running} calls still run; they finish`} and answer first.` : "sap-ui-automation daemon stopped.");
    return 0;
  }
  if (sub === "run") return runDaemon(address, ctx);
  throw new Usage(`daemon takes status or stop${sub ? `, not "${sub}"` : ""}.`);
}

/** `sap-ui-automation daemon run`: the daemon in this process, until it is stopped, idles out or gets a signal. */
async function runDaemon(address: DaemonAddress, ctx: AgentContext): Promise<number> {
  let daemon;
  try {
    daemon = await startDaemon({ address, env: ctx.env, cwd: ctx.cwd, surfaces: surfacesFromEnv(ctx.env), idleMs: idleMsFromEnv(ctx.env), ledger: ledgerFromEnv("mcp", ctx.env), state: stateHome(ctx.env) });
  } catch (e) {
    // Another call started one first: that one serves.
    if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") return ctx.err("A sap-ui-automation daemon already runs for this directory."), 0;
    throw e;
  }
  ctx.err(`sap-ui-automation daemon pid ${process.pid} listening on ${address.path} (${new Date().toISOString()})`);
  const stop = () => void daemon.close();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await daemon.closed;
  await disconnectChrome().catch(() => {});
  ctx.err(`sap-ui-automation daemon pid ${process.pid} exited (${new Date().toISOString()})`);
  return 0;
}
