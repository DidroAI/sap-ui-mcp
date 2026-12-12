/**
 * The MCP server: seven tools over the registry of open SAP sessions, and two
 * that turn a session into a repeatable test (record/tools.ts).
 *
 *   sap_sessions    list the SAP sessions open on this machine
 *   sap_use         make one the active session
 *   sap_look        the active screen as compact text (or full)
 *   sap_act         one action (guardrails first), then the new screen
 *   sap_screenshot  a PNG of the session's window or tab
 *   sap_systems     the SAP systems registered in the Chrome extension (SAP_BROWSER=extension)
 *   sap_logon       opens one and logs on: the extension fills SAP's logon page, the server never sees the password
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createHash } from "node:crypto";
import { actionText, normalizeAction, type NormalizedAction, setAsOkcode, STEP_VERBS, WDA_NAME } from "./core/action.js";
import { type BatchStep, idOn, isEnter, isLook, lostAnswer, MAX_BATCH, MAX_WARNINGS, parseBatch, popupPart, readChanged, samePlace, shortNote, sinceJudged, trimNote, staleWrite, stopAfter, unseenWrite } from "./batch.js";
import { dateFormatOf, type Notation, notationIn, notationLine, withNumbers } from "./core/notation.js";
import { asJudged, commandFieldRefusal, CONFIRM_REMOVED, currentTcode, decide, listRefusal, mayDestroy, type Policy, sessionRefusal, stayRefusal, tcodeOf, tcodeRefusal } from "./core/guard.js";
import { type Turn, SessionQueue, waitedLine } from "./core/queue.js";
import { LOGON_REFUSAL } from "./core/words.js";
import { queryView, searchView } from "./core/query.js";
import { cellReadBack, cutFull, MAX_READ_ROWS, type ReadArgs, readArgsOf, readCols, readRange, rowControls, scrollAddition } from "./core/reads.js";
import { hiddenLines, Registry } from "./core/registry.js";
import { endsWithId, idSegments, names } from "./core/ids.js";
import { lockDesktopOpen } from "./sapgui/open-lock.js";
import type { ExtensionSystem, LogonOptions, LogonResult } from "./browser/extension/relay.js";
import { ActionError, type Assessment, type Driver, type LookOptions, messageOf, type SessionInfo, type Surface } from "./core/types.js";
import { type ViewMode, Views, WHOLE_SCREEN } from "./core/views.js";
import { Recorder, type RecorderOptions, recorderOptionsFromEnv } from "./record/recorder.js";
import { type ParsedScreen, parseScreen, stillWorking } from "./record/screen.js";
import { type Ledger, mask, refusedOn } from "./ledger.js";
import type { HistoryEntry } from "./record/history.js";
import { RECORD_TOOLS, recordToolsOn, registerRecordTools } from "./record/tools.js";
import { panelRecorder } from "./record/panel.js";
import { codeToolsOn, registerCodeTools } from "./record/code-tools.js";
import { codeOf } from "./sdk/code.js";
import { intentOf } from "./fiori/risk.js";
import { namesSid } from "./webdynpro/ids.js";
import { type ActOutput, actOutput, screenOf, sessionsData, sessionsOutput, structuredFromEnv, withData } from "./structured.js";

export const SERVER_NAME = "sap-ui-automation";
export const SERVER_VERSION = "0.7.0";
/** Claude Code defers MCP tools until searched for, except those marked so. */
const ALWAYS_LOAD = { "anthropic/alwaysLoad": true };

/**
 * What the agent is told about actions that may write, for the write setting
 * the server runs with: one sentence, true for this server.
 */
export function writeRule(policy: Policy): string {
  if (policy.write === "off")
    return "An action that may write (save, post, delete...) is refused: the user has set writing off. Follow the refusal: on a screen the user sees, stay there and tell them what you entered and which button to press; otherwise tell them what you would have saved and leave without saving (okcode /n) so its lock is released. Do not look for another way.";
  return "An action that may write (save, post, delete...) runs: writing is on. Say what you saved, with the document number from the status bar.";
}

/**
 * The server instructions. Some clients read only the first 512 characters
 * (Codex), so the first paragraph stands on its own: what this is, in the
 * user's words, and where to start. Routing between the tools follows.
 */
function instructions(policy: Policy, systems = false, logon?: string, recordTools = false): string {
  return `Works in the SAP screens the user already has open, as that user: SAP GUI for Windows, SAP Web GUI, Fiori and Web Dynpro in Chrome (transactions such as VA01 or ME23N, ALV grids, popups). ${systems ? "It logs on only to the systems the user registered in the Chrome extension (sap_systems, sap_logon)." : "It never logs on."}
When the task names the transaction, start with sap_act okcode /n<transaction> on a session you opened or one that shows no unsaved input (/n drops it), or open <app intent> in a Fiori launchpad; otherwise, or with no transaction, start with sap_look. Each sap_act answer is the new screen, whole or what changed: act again from it; sap_look only for what it lacks. Read the status bar after each call: SAP reports errors there.
${writeRule(policy)}
Type, press, Enter, open a transaction, answer a popup: sap_act ("actions": a whole screen in one call). Several sessions or systems: sap_sessions${systems ? "; a system that is not open: sap_systems, sap_logon" : ""}.${recordTools ? " Review recent actions: sap_history. Record and repeat a regression test: sap_record, then sap_replay." : ""}${codeToolsOn() ? " To reuse a workflow, search sap_library and call sap_workflow_run. To keep a task you just completed, review sap_history and use sap_workflow_save." : ""}${logon ? `\n${logon}` : ""}`;
}

/** How to leave a Web Dynpro app the transaction lists refuse: it has no command field. */
const WDA_WAY_OUT = 'Open an app the lists allow with {"do":"open","app":"/NS/APP"}, or ask the user to close the tab.';

/**
 * The first line of sap_look's answer when the screen is the one the last
 * sap_act answer ended on; the whole view follows it (one call, not two).
 */
export const UNCHANGED = "Unchanged since your last sap_act (same screen); the whole view:";

function text(t: string): CallToolResult {
  return { content: [{ type: "text", text: t }] };
}
function fail(t: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: t }] };
}
async function answer(f: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await f();
  } catch (e) {
    return fail(messageOf(e));
  }
}

/** "https://myhost:44300" for a browser session; undefined for SAP GUI. */
function originOf(s: SessionInfo): string | undefined {
  try {
    return s.url ? new URL(s.url).origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where the user sees this session, so a write refused there is left on the screen for them (guard.ts handoff):
 * their SAP GUI window (by scripting or the network reader, which drives the same window), or a tab in their
 * Chrome or in a SAP window that shows. Undefined for a tab of a headless SAP window: nobody sees it.
 */
export const userSees = (s: SessionInfo, headless: boolean): "window" | "tab" | undefined => (s.surface === "sapgui" ? "window" : headless ? undefined : "tab");

/** A session that is SAP's logon page as far as the list can tell: a Web GUI or Web Dynpro tab with no system shown yet, or a Fiori tab that asks for a password. */
const onLogonPage = (s: SessionInfo): boolean => ((s.surface === "webgui" || s.surface === "webdynpro") && !s.system) || (s.surface === "fiori" && /\[no launchpad in this tab: logon or password page\]/.test(s.title ?? ""));

export function sessionLine(s: SessionInfo, i: number, active: boolean): string {
  const sys = [s.system && `${s.system}${s.client ? ` (${s.client})` : ""}`, s.user].filter(Boolean).join(" ");
  const origin = originOf(s);
  // A tab whose system SAP does not show yet (loading, a popup, not logged on) is not one to work in yet.
  // Fiori: some launchpads never name their system, so only Web GUI, whose status bar always does.
  const unverified = !s.system && (s.surface === "webgui" || s.surface === "webdynpro") ? "  (not verified: SAP shows no system yet; call sap_sessions again before using it)" : "";
  return `${i + 1}. ${active ? "* " : "  "}${s.surface.padEnd(6)} ${sys.padEnd(22)} ${(s.transaction ?? "").padEnd(8)} "${s.title ?? ""}"  [${s.where}]${origin ? `  origin=${origin}` : ""}  id=${s.id}${unverified}`;
}

/**
 * An answer that leaves out the status bar because it did not change still
 * says it when it is an error, a warning or an abort: an agent that reads
 * only the last answer must not take a second Enter on the same error for
 * a step that went through.
 */
export function withStatus(shown: string, view: string): string {
  const status = view.split("\n").find((l) => /^(wnd\[0\]\/)?sbar {2}status {2}[EWA]: /.test(l));
  if (!status || shown.includes(status)) return shown;
  return `${shown}\n= ${status}`;
}

/** What to do about a message of the status bar, by its type. */
const STATUS_HINT: Record<string, string> = {
  E: "error: correct the input it names, then Enter",
  W: "warning: Enter accepts it and goes on; another warning may follow, and each takes its own Enter. SAP may keep the fields closed until then, and fills nothing in before",
  A: "termination: SAP ended the transaction",
};

/**
 * An error, a warning or a termination in the status bar is the first thing
 * the answer says, with what to do about it: in the view the status bar is
 * the last line, after every field the message closed. This is that line,
 * to go right under the action's note; undefined when there is no such
 * message, or the answer already has the status line within its first lines.
 */
export function statusTop(shown: string, view: string): string | undefined {
  const m = /^(?:wnd\[0\]\/)?sbar {2}status {2}([EWA]): (.*)$/m.exec(view);
  if (!m || shown.split("\n").filter((l, i) => i > 0 || l !== WHOLE_SCREEN).slice(0, 2).some((l) => l.endsWith(m[0]))) return undefined;
  return `STATUS ${m[1]}: ${m[2]}  (${STATUS_HINT[m[1] as string]})`;
}

/** An action not sent: SAP moved after the guard judged it (batch.ts `sinceJudged`). `view`: the screen read then. */
/** Actions that only type into the screen: a batch goes on into them after an error SAP shows on that screen (runBatch). */
const TYPES_IN = new Set(["set", "check", "combo", "focus"]);

/** Actions that type or move on a control named by its id: judged again when the page changed under them (runBatch). */
const REJUDGED = new Set(["set", "check", "combo", "focus", "select", "scroll"]);

class NotRun extends ActionError {
  constructor(
    readonly why: string,
    message: string,
    readonly view: string,
  ) {
    super(message);
  }
}

/**
 * A failure that leaves the agent at a loss, with the step to take next. A
 * field SAP closed and a control that does not scroll are, most of the time,
 * a status message or a popup the agent has not answered: SAP keeps the
 * fields closed until then.
 */
export function withNextStep(message: string, surface?: string): string {
  if (!/\b(is read-only|greyed out|does not scroll)\b/.test(message) || /status bar|popup/i.test(message)) return message;
  // Web Dynpro's greyed-out refusal already says where to look.
  if (surface === "webdynpro" && /Look at the screen/.test(message)) return message;
  // Web Dynpro has no status bar and no wnd[1]: its messages and popups are lines of its own view.
  if (surface === "webdynpro") return `${message}\nNext: read MESSAGES and any popup WINDOW in the screen below and answer the popup first. Otherwise the app does not offer it in this state.`;
  return `${message}\nNext: read the status bar and any popup (WINDOW wnd[1]) in the screen below and answer them first: SAP keeps fields closed until a warning is accepted with Enter or a popup is answered. A field that stays closed cannot be changed on this screen.`;
}

/**
 * The fields of one action, flat: sap_act takes them at the top level, and
 * each entry of "actions" takes them too (its schema does not repeat them:
 * tools/list is in every conversation). Plain types and no union of
 * objects, so the schema converts to OpenAI's strict mode; normalizeAction
 * checks the rest (a whole "row", a known "key", "to" of a scroll). "do"
 * takes "look" too (STEP_VERBS): agents send it, and it is answered, not refused.
 */
const scalar = z.union([z.string(), z.number(), z.boolean()]);
const actionFields = {
  do: z.enum(STEP_VERBS).describe("One action; several: actions. set types a value, key submits a key, f4 opens field help."),
  id: z.string().optional().describe("Control ID from the latest screen. For a table cell use the table ID with row and col."),
  value: scalar.optional().describe("set: field text (newlines for editors; an ABAP editor's line with row). okcode: a command such as /nVA03, submitted at once. check: boolean. select: false deselects."),
  key: z.union([z.number(), z.string(), z.record(z.string(), z.string())]).optional().describe("key: Enter, Back, Execute, Save, Cancel, Exit, F1-F24, a shortcut or SAP key number. combo: entry key or text, omit to list choices. open: object id or Name=value."),
  row: z.number().optional().describe("Zero-based row for set, select or grid; an ABAP editor's line from 1."),
  col: z.string().optional().describe("Column ID for a table or grid cell."),
  how: z.string().optional().describe("grid: double, select or cell. tree: double, select, expand or collapse."),
  node: z.string().optional().describe("Tree node key."),
  button: z.string().optional().describe("Toolbar button ID; Web Dynpro: a menu entry's text."),
  to: z.union([z.number(), z.string()]).optional().describe("Scroll to a zero-based row (ABAP editor: line from 1), next, prev, first, last, left or right."),
  app: z.string().optional().describe("open: a Fiori intent (#SalesOrder-manage) or a Web Dynpro app (/SCMTMS/FRE_ORDER)."),
  timeout: z.number().optional().describe("Action timeout in seconds (default 180)."),
};
/**
 * What a step of "actions" adds to an action (batch.ts reads them). Loose, so
 * that batch.ts, not the schema, refuses a key or a "do" it does not know,
 * with the list of the ones it does ("expect" has no "screeen"), and nothing runs.
 */
const stepSchema = z
  .object({
    // The action's own fields are those of sap_act (see the top-level fields); normalizeAction checks each step.
    do: z.string().describe("and the fields of one action"),
    expect: z.object({}).passthrough().optional().describe('Continue on an expected change, e.g. {"screen":"4001"}, {"screen":"*"}, {"popup":true} or {"status":"W"}.'),
    show: z.boolean().optional().describe("Include the screen after this step."),
    unseen: z.boolean().optional().describe("Allow a write on a screen first reached in this batch. The write policy still applies."),
  })
  .passthrough();
/** The keys of sap_act's input that are not part of the action. */
const CALL_KEYS = new Set(["session", "full", "actions", "action"]);

export interface ServerOptions {
  policy: Policy;
  surfaces: Surface[];
  /** What sap_act answers with: the changes when that is shorter ("diff", the default), or always the whole screen ("full"). */
  view?: ViewMode;
  /** Where recordings go and whether every session is recorded; default: from SAP_RECORD_DIR and SAP_RECORD. */
  record?: RecorderOptions;
  /** Writes each action and refusal to the local ledger (src/ledger.ts); the entry points pass ledgerFromEnv. Default: none. */
  ledger?: Ledger | undefined;
  /**
   * Ends each answer of an action that ran with the SDK line that repeats it.
   * Default (undefined): only while a recording is on, where the agent is
   * building a script; SAP_CODE=on or off forces it either way (codeFromEnv).
   */
  code?: boolean;
  /** Adds structuredContent (structured.ts) to the answers code reads, and declares their output schemas; default: SAP_STRUCTURED=on. */
  structured?: boolean;
  /** The systems registered in the Chrome extension (SAP_BROWSER=extension): adds sap_systems and sap_logon. */
  systems?: SystemsAccess;
  /**
   * Where the user logs on when nobody can see the SAP window (SAP_CHROME_HEADLESS, chrome.ts headlessLogon):
   * said in the instructions, and under sap_sessions when a tab shows SAP's logon page.
   */
  logon?: string | undefined;
  /**
   * The SAP window this server starts has no screen (SAP_CHROME_HEADLESS=on, chrome.ts sapWindowHeadless):
   * a write refused in its tabs is not left for the user, who cannot see it. Default false.
   */
  headless?: boolean;
  /**
   * Hints said once per visit to a screen (core/views.ts hintsOnce): default on. The CLI turns them off: it
   * saves each screen to a file the agent opens only when it needs it, so nothing is known to have been read.
   */
  hints?: boolean;
  /** Poll pause for discovery and busy-screen waits, in ms (tests). Default: 500 ms / 250 ms. */
  pollMs?: number;
  /** The state folder where sap_replay saves each recording's last result (record/receipts.ts); the entry points pass stateHome. Default: none. */
  state?: string | undefined;
  /** Lists sap_record, sap_replay and sap_history (record/tools.ts recordToolsOn); default: SAP_RECORD_TOOLS=on or SAP_CODE_TOOLS=on. The CLI's daemon always does. */
  recordTools?: boolean;
}

/** The extension's systems, as the server reaches them (src/browser/extension/index.ts, extensionSystems). */
export interface SystemsAccess {
  list(): Promise<ExtensionSystem[]>;
  logon(system: string, options?: LogonOptions): Promise<LogonResult>;
  /** May the server look at a tab of this address (SAP_ALLOW_ORIGINS)? Absent: every registered system's. */
  looksAt?(url: string): boolean;
  /** The extension's side panel: who the agent is and what it may do. */
  panel?(info: Record<string, unknown>): void;
  /** One step of the agent, for the side panel's activity list. */
  activity?(event: Record<string, unknown>): void;
}

/** The agent's name as people know it, from the client's MCP name ("codex-mcp-client" is Codex). */
export function agentName(client: { name?: string | undefined; title?: string | undefined } | undefined): string {
  const n = `${client?.title ?? ""} ${client?.name ?? ""}`;
  const known: [RegExp, string][] = [
    [/claude[- ]?code/i, "Claude Code"],
    [/claude/i, "Claude"],
    [/codex/i, "Codex"],
    [/cursor/i, "Cursor"],
    [/windsurf/i, "Windsurf"],
    [/visual studio code|vscode|copilot/i, "VS Code"],
    [/gemini/i, "Gemini"],
  ];
  for (const [re, label] of known) if (re.test(n)) return label;
  return (client?.title || client?.name || "Your agent").slice(0, 40);
}

/** The label a control has on a view ("Order" for `ctxtVBAK-VBELN  field  Order = ""`), for the side panel's activity. */
export function labelOn(view: string | undefined, id: unknown): string {
  if (!view || typeof id !== "string" || !id.trim()) return "";
  const want = id.trim().replace(/\[\d+,\d+\]$/, "");
  // A SAP name without its scripting type (DIAG's VBAK-VBELN for the view's ctxtVBAK-VBELN), after the id as written.
  const typeless = (x: string) => x.replace(/^(?:ctxt|txt|lbl|chk|rad|cmb|btn|pwd)(?=[A-Z%*/<_])/, "");
  for (const loose of [false, true])
    for (const l of view.split("\n")) {
      const parts = l.trim().split("  ");
      const got = (parts[0] ?? "").replace(/\[\d+,\d+\]$/, "");
      if (got !== want && !endsWithId(got, want) && !(loose && /^[a-z]+[A-Z%*/<_]/.test(got) && typeless(got) === want)) continue;
      const label = (parts[2] ?? "").replace(/\s*=.*$/, "").replace(/^"|"$/g, "").trim();
      return label.slice(0, 80);
    }
  // A button or tab of a line that holds several (the standard toolbar, a tab strip, a control's toolbar): `Text {id}`.
  // The id in braces is a handle, the line's own id (`tbar[0]`) that of the toolbar or strip that holds it: an
  // action that names the control by its whole id names both, in the window of the line's WINDOW block.
  const wantWindow = /^wnd\[\d+\]/.exec(want)?.[0];
  const segs = idSegments(want);
  const holds = (line: string) => segs.slice(0, -1).some((_, k) => names(segs.slice(0, k + 1).join("/"), line));
  let window = "wnd[0]";
  for (const l of view.split("\n")) {
    if (l.startsWith("WINDOW ")) window = /^WINDOW (\S+)/.exec(l)?.[1] ?? window;
    const line = /^(\S+) {2}(?:toolbar|tabs|menubar) {2}(.*)$/.exec(l.trim());
    if (!line) continue;
    if (wantWindow && wantWindow !== window) continue;
    for (const m of (line[2] ?? "").matchAll(/(?:^|, )([^{]*?) \{([^{}]+)\}/g)) {
      const got = m[2] ?? "";
      if (got === want || (names(want, got) && holds(line[1] ?? ""))) return (m[1] ?? "").trim().slice(0, 80);
    }
  }
  return "";
}

/** What the side panel's settings say the agent may do: the server's policy, never a secret. */
export function panelPolicy(policy: Policy): Record<string, unknown> {
  return { write: policy.write, systems: policy.allowSystems, transactions: policy.allowTcodes, blocked: policy.blockTcodes, logoff: !!policy.allowLogoff };
}

const KIND_NAME: Record<string, string> = { webgui: "Web GUI", fiori: "Fiori launchpad", other: "SAP" };
const LOGON_NAME: Record<string, string> = {
  password: "the extension logs on with the saved password",
  sso: "single sign-on: SAP logs on by itself",
  manual: "no password saved: the user logs on in the tab",
};

/** What stands from the last logon (ExtensionSystem.issue): the agent must not retry before the user acts. */
const ISSUE_NAME: Record<string, string> = {
  wrong_password: "SAP refused its saved password: the user updates it in the extension before the next logon",
  user_locked: "SAP said the user is locked: the user has it unlocked, then logs on from the extension's side panel",
};

/** One line per registered system. */
export function systemLine(x: ExtensionSystem, i: number): string {
  const facts = [KIND_NAME[x.kind] ?? "SAP", x.url, x.client && `client ${x.client}`, x.language && `language ${x.language}`, x.user && `user ${x.user}`].filter(Boolean).join(", ");
  const issue = x.issue && ISSUE_NAME[x.issue.reason] ? ` Last logon: ${ISSUE_NAME[x.issue.reason]}.` : "";
  return `${i + 1}. ${x.name}: ${facts}. ${LOGON_NAME[x.logon] ?? ""}${x.open ? " (open in a tab now)" : ""}${issue}`;
}

/** The actions kept per session for a draft test (sap_record {"op":"code"} with no recording on). */
const MAX_HISTORY = 200;

/** The rows read when "cols" comes without "rows": from the first row on. */
const COLS_ONLY_ROWS = { from: 0, to: 49 };

/** SAP_CODE: "on" or "off" forces the code line; anything else leaves it to the recording (undefined). */
export function codeFromEnv(value: string | undefined): boolean | undefined {
  if (/^(on|true|1)$/i.test(value ?? "")) return true;
  if (/^(off|false|0)$/i.test(value ?? "")) return false;
  return undefined;
}

export function createServer({ policy, surfaces, view = "diff", record, ledger, code = codeFromEnv(process.env.SAP_CODE), structured = structuredFromEnv(process.env.SAP_STRUCTURED), systems, logon, headless = false, hints = true, pollMs, state, recordTools = recordToolsOn(process.env) }: ServerOptions) {
  const registry = new Registry(surfaces, policy, ledger && ((d) => ledger.watch(d)));
  const views = new Views(view, hints);
  const recordOpts = record ?? recorderOptionsFromEnv(process.env, `${SERVER_NAME} ${SERVER_VERSION}`);
  const recorder = new Recorder(pollMs !== undefined && recordOpts.pollMs === undefined ? { ...recordOpts, pollMs } : recordOpts);
  const server = new McpServer(
    {
      name: SERVER_NAME,
      version: SERVER_VERSION,
      title: "SAP UI MCP",
      description: "See and drive the SAP screens open on this machine (SAP GUI for Windows, Web GUI, Fiori, Web Dynpro), with guardrails on writes",
      websiteUrl: "https://github.com/DidroAI/sap-ui-mcp",
    },
    { instructions: instructions(policy, !!systems, logon, recordTools) });
  // The extension's side panel learns who the agent is once the client said its name.
  const agent = () => agentName(server.server.getClientVersion());
  if (ledger) ledger.agent = () => (server.server.getClientVersion() ? agent() : "");
  if (systems?.panel) {
    const tellPanel = () => systems.panel?.({ agent: server.server.getClientVersion() ? agent() : "", policy: panelPolicy(policy) });
    tellPanel();
    const before = server.server.oninitialized;
    server.server.oninitialized = () => {
      before?.();
      tellPanel();
    };
  }
  /** One step for the side panel: what ran or was refused. Field values are masked as the ledger masks them (its learned secrets; a refusal never rated is blind), then cut short; the panel is local. */
  const tell = (info: SessionInfo, action: NormalizedAction, state: "ran" | "refused", label = labelOn(views.lastComplete(info.id), action.id), risk?: string) => {
    if (!systems?.activity) return;
    const shown = action.do === "key" ? String(action.key ?? "") : action.do === "combo" ? String(action.key ?? action.value ?? "") : action.do === "set" || action.do === "okcode" || action.do === "open" ? String(action.value ?? action.app ?? "") : "";
    const blind = state === "refused" && !risk;
    const value = shown && (ledger ? ledger.maskValue(action, shown, blind) : String(mask({ action: { ...action, value: shown } }, process.env, [], { blind }).action.value)).slice(0, 80);
    systems.activity({ state, do: action.do, label, value, transaction: info.transaction ?? "", title: (info.title ?? "").slice(0, 120), system: info.system ?? "", client: info.client ?? "", agent: agent(), at: Date.now() });
  };
  const session = z.string().optional().describe("from sap_sessions: id, number, system, transaction or surface; default: the active session");
  const queue = new SessionQueue();
  /** The data of an answer, when structured output is on; undefined (nothing added) when it is off. */
  const data = <T extends Record<string, unknown>>(make: () => T): T | undefined => (structured ? make() : undefined);
  /** What an action that ran answers as data: one of one, and where the session is now. */
  const ranOn = (v: string): ActOutput => ({ ran: 1, total: 1, ...screenOf(v) });
  /** Does an answer end with the SDK line? Asked after the action: a recording is on or off by then. */
  const codeLine = () => code ?? recorder.recording;
  /**
   * The logon each session was last seen with. SAP GUI ids are positions ("ses[0]"): after a log off and a
   * logon to another system the same id is another session, and what the server kept for it (actions,
   * notation, the last view, a refused write) is forgotten.
   */
  const logons = new Map<string, string>();
  /** A refusal said before any session was attached (a batch's up-front check): written in the ledger of the session it was meant for, when there is one. */
  async function refusedBefore(ref: string | undefined, action: NormalizedAction, why: string): Promise<void> {
    if (!ledger) return;
    const at = await laneOf(ref).catch(() => undefined);
    if (at === undefined) return;
    // In the session's turn: attaching reads the session, which must not run during another call's action.
    const driver = await queue.run(at, actionText(action), () => registry.session(at).then((h) => h.driver, () => undefined), { reads: true });
    if (driver) refusedOn(driver, action, why);
  }
  async function attach(ref: string | undefined) {
    const hit = await registry.session(ref);
    const { id, system, client, user } = hit.info;
    const logon = [system, client, user].map((x) => (x ?? "").toUpperCase()).join("/");
    const was = logons.get(id);
    if (was !== undefined && was !== logon) {
      for (const m of [history, actShown, notations, numbersSaid]) m.delete(id);
      settingsAsked.delete(id);
      writeRefused.delete(id);
      views.forget(id);
    }
    logons.set(id, logon);
    return hit;
  }
  /** The actions that ran, per session, oldest first. */
  const history = new Map<string, HistoryEntry[]>();
  function remember(session: string, action: NormalizedAction, outcome: HistoryEntry["outcome"]): HistoryEntry {
    const entry = { action, outcome };
    const list = history.get(session) ?? [];
    list.push(entry);
    if (list.length > MAX_HISTORY) list.splice(0, list.length - MAX_HISTORY);
    history.set(session, list);
    return entry;
  }

  /** A refusal on SAP's logon page says where the user logs on, when nobody can see the SAP window (`logon`). */
  const withLogon = (message: string): string => (logon && message.includes(LOGON_REFUSAL) && !message.includes(logon) ? `${message}\n${logon}` : message);

  async function runWithHistory(session: string, action: NormalizedAction, perform: () => Promise<string>) {
    let note: string;
    try {
      note = await perform();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // What a failed action did is not known: the next diff does not say what SAP set by itself.
      views.ran(session, { do: "failed" });
      // Some drivers discover a password field only during act. Keep its attempted input out of history and saved evidence.
      if (!message.includes(LOGON_REFUSAL) && !/never types a password|is a password field/i.test(message))
        remember(session, action, { error: message.split("\n")[0]!.slice(0, 500) });
      throw error;
    }
    // The next diff tells apart what SAP set by itself from what the agent entered (core/views.ts `ran`).
    views.ran(session, action);
    return { note, entry: remember(session, action, { note: "Landing screen unavailable." }) };
  }

  /**
   * The screen each session's last sap_act answer ended on, as a fingerprint
   * of its compact view. A bare sap_look right after it, on the same screen,
   * says so first (UNCHANGED), then gives the whole view: agents called it
   * after most acts, for a screen they already had (169 of them in one
   * benchmark), and a one-line answer made them call it a second time.
   */
  const actShown = new Map<string, string>();
  const fingerprint = (view: string) => createHash("sha1").update(view).digest("hex");

  /**
   * Each session's number and date notation (core/notation.ts): from the
   * user's settings when the surface reads them (asked once), else from the
   * screens seen so far. An answer that shows a number with a point or a
   * comma and no notation of its own gets a NUMBERS line from here, or one
   * that says the notation is unknown.
   */
  const notations = new Map<string, Notation>();
  const settingsAsked = new Set<string>();
  async function learn(d: Driver, session: string, view: string): Promise<void> {
    let n: Notation = { ...notations.get(session) };
    if (d.notation && !settingsAsked.has(session)) {
      settingsAsked.add(session);
      const set = await d.notation().catch(() => undefined);
      if (set?.sign) n = { ...n, sign: set.sign, spaced: set.spaced === true, from: "settings" };
      if (set?.date) n.date = set.date;
    }
    const seen = n.from === "settings" ? undefined : notationIn(view);
    if (seen?.sign) n = { ...n, sign: seen.sign, spaced: seen.spaced === true, from: "screen" };
    // A session of the same logon (an /o session) is the same user: it writes numbers and dates the same way.
    if (!n.sign || !n.date) {
      const sib = sameLogon(session);
      if (!n.sign && sib?.sign) n = { ...n, sign: sib.sign, spaced: sib.spaced === true, ...(sib.from ? { from: sib.from } : {}) };
      if (!n.date && sib?.date) n.date = sib.date;
    }
    // Fiori writes dates by the browser's locale, not by the user's SAP setting.
    const date = view.startsWith("FIORI") ? undefined : dateFormatOf(view);
    if (date && !n.date) n.date = date;
    if (n.sign || n.date) notations.set(session, n);
  }
  /** What another session of the same surface, system, client and user knows of the notation. */
  function sameLogon(session: string): Notation | undefined {
    const me = registry.resolve(session);
    if (!me?.system || !me.client || !me.user) return undefined;
    for (const [id, n] of notations) {
      if (id === session || !(n.sign || n.date)) continue;
      const o = registry.resolve(id);
      if (o && o.id === id && o.surface === me.surface && o.system === me.system && o.client === me.client && o.user === me.user) return n;
    }
    return undefined;
  }
  /** Per session: the NUMBERS line it was given whole last; the same notation again is said in brief. */
  const numbersSaid = new Map<string, string>();
  /** `answer` (which shows `view`, or part of it) with the session's NUMBERS line where it needs one. */
  async function said(d: Driver, session: string, view: string, answer: string): Promise<string> {
    await learn(d, session, view).catch(() => {});
    const n = notations.get(session);
    const whole = notationLine(n);
    // Hints off (the CLI, whose screen files the agent opens when it needs them): every line whole.
    const brief = hints && numbersSaid.get(session) === whole;
    const out = withNumbers(answer, n, brief);
    if (!brief && out !== answer && n?.sign) numbersSaid.set(session, whole);
    return out;
  }

  /** The queue a call on `ref` waits in: the session's id, found without opening it. */
  async function laneOf(ref: string | undefined): Promise<string> {
    return (await registry.target(ref)).id;
  }

  /** The result, with a first line that says how long it waited for the call before it, when it did. */
  function withTurn(r: CallToolResult, turn: Turn): CallToolResult {
    const line = waitedLine(turn);
    const first = r.content[0];
    if (!line || first?.type !== "text") return r;
    return { ...r, content: [{ ...first, text: `${line}\n${first.text}` }, ...r.content.slice(1)] };
  }

  /**
   * Runs `f` when every call before it on the session has ended: one call at a time per session. `f` gets
   * the session the call queued for, so a sap_use, a logon or a new list while it waits does not move it.
   */
  async function serial(ref: string | undefined, label: string, f: (at: string | undefined, holdUntil?: (operation: Promise<unknown>) => void) => Promise<CallToolResult>, options: { reads?: boolean } = {}): Promise<CallToolResult> {
    const lane = await laneOf(ref);
    return queue.run(lane, label, async (turn) => withTurn(await f(lane, turn.holdUntil), turn), options);
  }
  /**
   * Only reads, sending SAP nothing: a person recording goes on recording what the person does meanwhile
   * (webgui/observe.ts). Never a call that may send SAP a request, such as a look that scrolls a table.
   */
  const READS = { reads: true };

  server.registerTool(
    "sap_sessions",
    {
      title: "List open SAP sessions",
      description: "Use to find an open SAP session or recover a lost target. Lists session IDs and marks the active session.",
      inputSchema: {},
      ...(structured ? { outputSchema: sessionsOutput } : {}),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    () =>
      answer(async () => {
        const found = await registry.discover();
        const { sessions, errors, hint } = found;
        const lines = sessions.map((s, i) => sessionLine(s, i, s.id === registry.active));
        if (!sessions.length) lines.push(systems ? `No SAP session found. ${await systemsHint()}` : hint ? `No SAP session found. ${hint}` : "No SAP session found.");
        // A tab on SAP's logon page in a window nobody sees: where the user logs on.
        else if (logon && sessions.some(onLogonPage)) lines.push(logon);
        lines.push(...hiddenLines(found));
        for (const e of errors) lines.push(`(${e})`);
        return withData(text(lines.join("\n")), data(() => sessionsData(sessions, registry.active)));
      }),
  );

  /** With no session open: the registered systems, so that the agent can log on without asking for an address. */
  async function systemsHint(): Promise<string> {
    try {
      const list = await systems!.list();
      if (!list.length) return "No system is registered in the Chrome extension either: ask the user to open SAP in Chrome and click Add this SAP page in the extension's side panel (the SAP UI MCP icon in Chrome's toolbar).";
      return `Systems registered in the Chrome extension: ${list.map((x) => x.name).join(", ")}. sap_logon opens one and logs on.`;
    } catch (e) {
      return `(The Chrome extension did not answer: ${messageOf(e)})`;
    }
  }

  if (systems) {
    server.registerTool(
      "sap_systems",
      {
        title: "List the registered SAP systems",
        description:
          "Use to find a registered SAP system to open with sap_logon. Shows the client, saved user and sign-in availability.",
        inputSchema: {},
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      },
      () =>
        answer(async () => {
          const list = await systems.list();
          if (!list.length) return text("No SAP system is registered in the Chrome extension. Ask the user to open their SAP system in Chrome and click Add this SAP page in the extension's side panel (the SAP UI MCP icon in Chrome's toolbar). Never ask the user for a password.");
          const lines = list.map((x, i) => systemLine(x, i) + (systems.looksAt && !systems.looksAt(x.url) ? " Outside SAP_ALLOW_ORIGINS: this server does not look at its tabs." : ""));
          return text([...lines, "", "sap_logon opens one and logs on. Passwords stay in the extension: this server never sees them, and never asks the user for one."].join("\n"));
        }),
    );

    server.registerTool(
      "sap_logon",
      {
        title: "Open a registered SAP system and log on",
        description:
          "Use to open a registered SAP system or start a separate logon. The extension handles credentials. If sign-in is rejected, leave it to the user.",
        inputSchema: {
          system: z.string().describe("the system's name, as sap_systems lists it"),
          otherLogons: z
            .enum(["keep"])
            .optional()
            .describe('only after the user said so: SAP asks whether to end the user\'s other logons, and "keep" continues without ending them'),
          newSession: z.boolean().optional().describe("true: another session in a new window, even when one is open"),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      ({ system, otherLogons, newSession }) =>
        answer(async () => {
          const r = await systems.logon(system, { ...(otherLogons ? { otherLogons } : {}), ...(newSession ? { newSession: true } : {}) });
          const who = `${r.user ? ` as ${r.user}` : ""}${r.client ? `, client ${r.client}` : ""}`;
          const head =
            r.state === "logged_on"
              ? `Logged on to ${r.system}${who}.`
              : r.state === "already"
                ? `${r.system} is open and logged on in a tab already${who}.`
                : r.state === "sso"
                  ? `Opened ${r.system}; SAP logged on by itself (single sign-on).`
                  : `Opened ${r.system}. ${r.message || "SAP shows its logon page and no password is saved: ask the user to log on in the tab that is now in front, then call sap_sessions."}`;
          if (r.state === "needs_user") return text(head);
          // An extension older than newSession reuses the open tab: said as a failure, never as a new session.
          if (newSession && r.state === "already")
            return fail(`${head} No new session was opened: the Chrome extension reused the open tab, so it does not know newSession yet. Ask the user to update the extension (npx -y sap-ui-automation extension install, then reload it in chrome://extensions).`);
          // SAP_ALLOW_ORIGINS narrows what the server looks at, below what the extension shares: check before waiting.
          const sys = systems.looksAt ? (await systems.list().catch(() => [])).find((x) => x.name === r.system) : undefined;
          if (sys && !systems.looksAt!(sys.url))
            return text(`${head} This server does not look at ${new URL(sys.url).origin}: SAP_ALLOW_ORIGINS leaves it out. Ask whoever set up the server to add it there, or to remove SAP_ALLOW_ORIGINS (the extension already limits the server to the registered systems).`);
          // The tab is shared again once SAP's logon page is gone: find its session, and wait until SAP shows who is logged on.
          const id = r.targetId ? `chrome:${r.targetId}` : undefined;
          let info: SessionInfo | undefined;
          for (let i = 0; i < 20; i++) {
            const { sessions } = await registry.discover();
            info = sessions.find((s) => s.id === id);
            if (info && (info.system || (info.surface !== "webgui" && info.surface !== "webdynpro"))) break;
            await new Promise((res) => setTimeout(res, pollMs ?? 500));
          }
          if (!info) {
            return text(`${head} Its tab is not listed as a SAP session yet: call sap_sessions in a moment.`);
          }
          registry.active = info.id;
          // New or reused, its id, and whether SAP shows the system, client and user the logon was for.
          const how = r.state === "already" ? "reused (it was open already)" : "new";
          const shows = [info.system && `${info.system}${info.client ? ` (${info.client})` : ""}`, info.user].filter(Boolean).join(" ");
          const differs = (r.client && info.client && info.client !== r.client) || (r.user && info.user && info.user.toUpperCase() !== r.user.toUpperCase());
          const verified = !info.system
            ? info.surface === "webgui" || info.surface === "webdynpro"
              ? "not verified yet: SAP shows no system, client or user in the tab (still loading, or a popup): call sap_sessions before using it"
              : "the launchpad names no system (some do not): sap_look shows where it is"
            : differs
              ? `SAP shows ${shows}, not the logon's client ${r.client || "?"} and user ${r.user || "?"}: look at the tab before using it`
              : `verified: SAP shows ${shows}`;
          const { sessions } = await registry.discover();
          const next = newSession ? `Pass session "${info.id}" on every call in this session.` : "The session marked * is the active one: go on with sap_look or sap_act.";
          return text([head, `Session ${info.id}: ${how}; ${verified}.`, "", ...sessions.map((s, i) => sessionLine(s, i, s.id === registry.active)), "", next].join("\n"));
        }),
    );
  }

  server.registerTool(
    "sap_use",
    {
      title: "Switch the active SAP session",
      description: 'Use to switch the default SAP session for subsequent calls. Returns the newly selected screen.',
      inputSchema: { session: z.string().describe("number, id, system, transaction or sapgui|webgui|webdynpro|fiori") },
      // Read-only for SAP: it changes only which session this server's other tools use by default, then reads that session's screen.
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ session: raw }) =>
      answer(() =>
        serial(raw, "sap_use", async (at) => {
          const { driver, info } = await attach(at);
          registry.active = info.id;
          actShown.delete(info.id);
          const v = await driver.look({ compact: true });
          return text(await said(driver, info.id, v, views.present(info.id, v, true)));
        }, READS),
      ),
  );

  server.registerTool(
    "sap_look",
    {
      title: "Look at the SAP screen",
      description: `Use to see the SAP screen when you do not know it, then only for what the last answer lacks: more rows or columns of a table (id with rows/cols), a menu (id mbar), or an id not listed (full).`,
      inputSchema: {
        session,
        full: z.boolean().optional().describe("every id and toolbar button (larger)"),
        diff: z.boolean().optional().describe("only what changed since your last view"),
        id: z.string().optional().describe("Control ID for a detailed view of a dropdown, grid, table, tree or list. Use mbar for menus."),
        rows: z.string().optional().describe(`With id, a zero-based range such as 120-180 (up to ${MAX_READ_ROWS} rows).`),
        cols: z.string().optional().describe('with id: columns by id or title, e.g. "VBELN,NETWR"'),
        query: z.string().optional().describe("only the lines with this text or id part, and their containers"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      // Claude Code loads MCP tools on demand; the two every task needs are there from the start.
      _meta: ALWAYS_LOAD,
    },
    ({ session: raw, full, diff, id, rows, cols, query }) =>
      // A look at one control may scroll it (Web GUI sends SAP a request): that is the server acting, not a read.
      answer(() => serial(raw, "sap_look", (at) => look(at, full, diff, id, rows, cols, query), id ? {} : READS)).then(removedNotice),
  );

  async function look(ref: string | undefined, full: boolean | undefined, diff: boolean | undefined, id: string | undefined, rows: string | undefined, cols: string | undefined, query?: string): Promise<CallToolResult> {
    const { driver, info } = await attach(ref);
    // A query reads the view and answers the lines that hold it: like a read of one control, not a view of the screen.
    if (id?.trim() || rows !== undefined || cols !== undefined || query !== undefined) {
      const r = await part(driver, info.id, { ...(id !== undefined ? { id } : {}), ...(rows !== undefined ? { rows } : {}), ...(cols !== undefined ? { cols } : {}), ...(full ? { full } : {}), ...(query !== undefined ? { query } : {}) });
      if (r.screen === undefined) return text(r.text);
      // No table to read here: the screen, with what to send.
      return text(await said(driver, info.id, r.screen, `${r.text}\n\n${views.present(info.id, r.screen, true)}`));
    }
    // What the last sap_act answer ended on, if nothing came between: asked once.
    const acted = actShown.get(info.id);
    actShown.delete(info.id);
    if (full) {
      // A Fiori page's full view runs to 70-97k characters: cut, with the ids that read the rest.
      const all = await driver.look({ compact: false });
      const whole = info.surface === "fiori" ? cutFull(all) : all;
      // The full view holds everything the compact one does: later changes are counted from here, and the hints
      // start over (the agent holds the full view's columns, not the compact one's).
      const c = await driver.look({ compact: true });
      views.shownFull(info.id, c);
      return text(await said(driver, info.id, c, whole));
    }
    const view = await driver.look({ compact: true });
    // Asked for the changes ("diff"): those, also right after an action (live 2026-11-23: the whole 8 KB view came back).
    if (acted !== undefined && acted === fingerprint(view)) return text(await said(driver, info.id, view, diff ? views.present(info.id, view, false) : `${UNCHANGED}\n${views.present(info.id, view, true)}`));
    return text(await said(driver, info.id, view, views.present(info.id, view, !diff)));
  }

  /**
   * A read of one control, as sap_look with "id", "rows", "cols" answers it, and a read step of sap_act too.
   * Tolerant (core/reads.ts): quotes trimmed, a long range cut with a note, "rows" or "cols" without an id read
   * the only table of the screen. With no id and not one table, `screen` is the compact view to show with
   * `text`, the hint. What the agent holds of the screen stays as it is: one control is not the screen.
   */
  async function part(driver: Driver, session: string, a: ReadArgs): Promise<{ text: string; screen?: string }> {
    const notes: string[] = [];
    let id = a.id?.trim();
    if (!id && a.query !== undefined && a.rows === undefined && a.cols === undefined) {
      // The screen searched (core/query.ts): its lines that hold the query, with their containers; on Fiori the
      // whole page, also the part scrolled away. Not in the compact view: the full one (every id), in the same call.
      const all = await driver.look({ compact: !a.full, page: true });
      let hit = searchView(all, a.query, a.full ? { full: true } : {});
      if (!hit.found && !a.full) {
        const more = searchView(await driver.look({ compact: false, page: true }), a.query, { full: true });
        // Found nowhere: said once, without {"full":true} (it was searched).
        hit = more.found ? { ...more, text: `(not in the compact view: found in the full view)\n${more.text}` } : searchView(all, a.query, { full: true, both: true });
      }
      return { text: await said(driver, session, all, driver.info.surface === "fiori" ? cutFull(hit.text) : hit.text) };
    }
    if (!id) {
      if (a.full) {
        const all = await driver.look({ compact: false });
        const whole = driver.info.surface === "fiori" ? cutFull(all) : all;
        return { text: await said(driver, session, whole, whole) };
      }
      const v = await driver.look({ compact: true });
      const all = rowControls(v);
      const what = a.rows !== undefined ? `"rows"` : `"cols"`;
      if (all.length !== 1)
        return {
          text: all.length
            ? `${what} needs "id": this screen has ${all.length} controls with rows (${all.map((c) => c.id).join(", ")}). Send it again with "id", e.g. ${JSON.stringify({ id: all[0]?.id, ...(a.rows !== undefined ? { rows: a.rows } : {}), ...(a.cols !== undefined ? { cols: a.cols } : {}) })}. The screen:`
            : `${what} reads a grid, table, tree or list, and this screen has none. The screen:`,
          screen: v,
        };
      id = all[0]?.id as string;
      notes.push(`(no "id" sent: ${id} is the only control with rows on this screen)`);
    }
    // Columns without rows: the rows from the first one on (a page of them; the answer says where it ends).
    const asked = a.rows !== undefined ? readRange(a.rows) : undefined;
    if (asked?.note) notes.push(asked.note);
    const range = asked ?? (a.cols !== undefined ? COLS_ONLY_ROWS : undefined);
    const cols = a.cols !== undefined ? readCols(a.cols) : undefined;
    const options: LookOptions = { compact: !a.full, id, ...(range ? { rows: { from: range.from, to: range.to } } : {}), ...(cols?.length ? { cols } : {}) };
    const got = await driver.look(options).catch(async (e: unknown) => {
      // A window or the status bar by its id: agents read them so (bench 2026-12-05: "wnd[1]", "wnd[0]", "sbar" failed
      // as "no control", and the agent looked again). A window is the screen; the status bar, its line.
      const window = /^wnd\[\d+\]$/.test(id);
      const status = /^(?:wnd\[0\]\/)?sbar$/.test(id);
      if (!(e instanceof ActionError) || range || (!window && !status)) throw e;
      const v = await driver.look({ compact: !a.full });
      if (window) return v;
      return v.split("\n").find((l) => /^(?:wnd\[0\]\/)?sbar {2}status {2}/.test(l)) ?? "sbar  status  (empty: no message)";
    });
    // One control searched: its line, and the rows that hold the query.
    const shown = a.query !== undefined ? queryView(got, a.query, { full: true }) : got;
    return { text: await said(driver, session, got, notes.length ? `${notes.join("\n")}\n${shown}` : shown) };
  }

  /** The screen as it is, whole, after `head`: the answer to "actions":[] and to {"do":"look"} in sap_act. */
  async function current(ref: string | undefined, head: string): Promise<CallToolResult> {
    return serial(ref, "sap_look", async (at) => {
      const { driver, info } = await attach(at);
      const v = await driver.look({ compact: true });
      actShown.delete(info.id);
      const shown = withStatus(views.present(info.id, v, true), v);
      const top = statusTop(shown, v);
      return withData(text(await said(driver, info.id, v, `${head}${top ? `\n${top}` : ""}\n\n${shown}`)), data((): ActOutput => ({ ran: 0, total: 0, ...screenOf(v) })));
    }, READS);
  }

  /**
   * SAP_WRITE=confirm, removed and read as off (core/guard.ts CONFIRM_REMOVED): said once, before anything
   * else of the first answer, so the agent knows before the work that a save will be refused (stdio.ts
   * also says it in the server's log).
   */
  let noticed = false;
  function removedNotice(r: CallToolResult): CallToolResult {
    if (noticed || !policy.confirmRemoved || r.isError) return r;
    noticed = true;
    const first = r.content[0];
    if (first?.type !== "text") return r;
    return { ...r, content: [{ ...first, text: `NOTE: ${CONFIRM_REMOVED} Actions that may write will be refused: say so to the user before working towards a save.\n${first.text}` }, ...r.content.slice(1)] };
  }

  /**
   * Where the time of an action went, when asked for (SAP_TIMINGS=on, or "timing":true in the action):
   * a line after the note. `marks` are the times the phases ended, from the start of the call.
   */
  const timingsOn = /^(on|true|1)$/i.test(process.env.SAP_TIMINGS ?? "");
  function timed(note: string, d: Driver, wanted: boolean, t0: number, phases: [string, number][]): string {
    if (!wanted) return note;
    const total = Date.now() - t0;
    const driver = d.timing?.();
    return `${note}\n(timing: ${total} ms in the server: ${phases.map(([k, v]) => `${k} ${v}`).join(", ")}${driver ? `; the action ${driver}` : ""})`;
  }

  /** Leaves a transaction the agent may not work in, and says how that went. A Web Dynpro tab has no /n: the agent opens another app. A Fiori tab has none either: the launchpad's home. */
  async function leave(d: Driver, surface?: string): Promise<string> {
    if (surface === "webdynpro") return `A Web Dynpro tab has no /n: ${WDA_WAY_OUT}`;
    if (surface === "fiori") {
      try {
        await d.act(normalizeAction({ do: "open", app: "#Shell-home" }));
      } catch (e) {
        return `The server could not open the launchpad home (${(e as Error).message.split("\n")[0]}): leave the app before doing anything else.`;
      }
      // The app may keep the tab (its data-loss or keep-draft question), where the guard lets the agent do nothing but leave.
      const after = await d.refresh().catch(() => undefined);
      if (!after || sessionRefusal(policy, after)) return "The server could not leave it: the app stayed open, maybe asking whether to lose its input. Stop and ask the user to leave it.";
      return "The server opened the launchpad home (#Shell-home).";
    }
    try {
      await d.act(normalizeAction({ do: "okcode", value: "/n" }));
      return "The server left it with /n; input that was not saved there is gone.";
    } catch (e) {
      return `The server could not leave it with /n (${messageOf(e).split("\n")[0]}): leave it before doing anything else.`;
    }
  }

  /**
   * With structured output on, an answer that is not an error must carry its
   * data (the SDK checks it against the output schema): one that has none
   * gets the counts alone.
   */
  function withAnyData(r: CallToolResult, actions?: unknown): CallToolResult {
    if (!structured || r.isError || r.structuredContent) return r;
    return withData(r, { ran: 0, total: Array.isArray(actions) ? actions.length : 1, screen: {} } satisfies ActOutput);
  }

  function desktopLogon(s: SessionInfo): string | undefined {
    return /^(sapgui:.*\/con\[\d+\])\/ses\[\d+\]$/i.exec(s.id)?.[1]
      ?? /^(sapgui:diag:\d+):\d+$/.exec(s.id)?.[1];
  }

  function sessionLimitShown(view: string): boolean {
    const message = /maximum number of (?:sap gui |gui )?sessions|maximale anzahl.*modi|nombre maximal de sessions/i;
    return message.test(popupPart(view)) || view.split("\n").some(line => /^(?:(?:wnd\[0\]\/)?sbar\s+status|STATUS [IEWA]:)/i.test(line) && message.test(line));
  }

  /** The session a "/o" opened, by the session it was sent from: newSession's actions run there (openRequestedSession). */
  const openedFrom = new Map<string, string>();

  async function openSession(d: Driver, action: NormalizedAction, risk?: string): Promise<CallToolResult> {
    const source = d.info;
    const logon = desktopLogon(source);
    if (source.surface === "sapgui" && !logon) return fail("Cannot identify this SAP GUI logon. List sessions with sap_sessions.");
    const release = logon ? await lockDesktopOpen() : undefined;
    const limitResult = (v: string, ran: number) => {
      const next = source.surface === "webgui"
        ? "Use a separate tab opened from the system’s normal Web GUI start URL, then list sap_sessions and verify its ID."
        : "Use another available session or logon.";
      const msg = `SAP reports a session limit on this logon. Source: ${source.id}. Dismiss any information popup before continuing there. Do not repeat /o while this message is shown. ${next}`;
      return withData(fail(`${msg}\n\n${views.present(source.id, v, true)}`), data(() => ({ ...ranOn(v), ran, sessionOpen: { source: source.id, outcome: "limit" } })));
    };
    try {
      const before = await registry.discover();
      if (!before.sessions.some(s => s.id === source.id)) return fail("The source session could not be verified. Call sap_sessions before opening another.");
      const existing = new Set(before.sessions.map(s => s.id));
      const transaction = tcodeOf(action)?.toUpperCase();
      const initialView = await d.look({ compact: true });
      if (sessionLimitShown(initialView)) return limitResult(initialView, 0);
      const { note, entry } = await runWithHistory(source.id, action, () => recorder.act(d, action, risk, () => d.act(action)));
      const done = shortNote(note);
      const line = codeLine() ? `\ncode: ${codeOf(action)}` : "";
      const afterCommand = await d.look({ compact: true });
      entry.outcome = screenOf(afterCommand);
      if (sessionLimitShown(afterCommand)) return limitResult(afterCommand, 1);
      const seenChildren = new Set<string>();
      for (let i = 0; i < 10; i++) {
        const candidates = (await registry.discover()).sessions.filter(s =>
          !existing.has(s.id) && s.surface === source.surface && s.method === source.method &&
          (logon ? desktopLogon(s) === logon : s.openerSession === source.id)
        );
        const previouslySeen = seenChildren.size > 0;
        for (const candidate of candidates) seenChildren.add(candidate.id);
        if (seenChildren.size > 1) break;
        const child = candidates[0];
        // A second desktop discovery catches windows that appeared in successive reads.
        if (child && (!logon || previouslySeen) && transaction && currentTcode(child) === transaction) {
          const { driver, info } = await registry.session(child.id);
          const sameIdentity = (["system", "client", "user"] as const).every(key =>
            !source[key] || source[key]?.toUpperCase() === info[key]?.toUpperCase()
          );
          if (sameIdentity && info.surface === source.surface && info.method === source.method &&
              currentTcode(info) === transaction && !sessionRefusal(policy, info)) {
            if (logon) {
              const current = await d.look({ compact: true });
              if (sessionLimitShown(current)) return limitResult(current, 1);
              const status = parseScreen(current).status;
              if (popupPart(current) || (status?.type && ["E", "A", "X"].includes(status.type))) {
                return fail(`SAP shows a popup or error on the source. Could not verify which session opened. Inspect "${source.id}" and list sap_sessions.\n${current}`);
              }
            }
            const v = await driver.look({ compact: true });
            registry.active = child.id;
            openedFrom.set(source.id, child.id);
            actShown.set(child.id, fingerprint(v));
            const msg = `${done}\nA new session opened (${child.where}); it is now the active one. To work in both, pass its id, session "${child.id}" for this one and "${source.id}" for the one before.${line}\n\n${views.present(child.id, v, true)}`;
            return withData(text(await said(driver, child.id, v, msg)), data(() => ({ ...ranOn(v), sessionOpen: { source: source.id, child: child.id, outcome: "opened" } })));
          }
        }
        await new Promise(r => setTimeout(r, pollMs ?? 500));
      }
      const v = await d.look({ compact: true });
      if (sessionLimitShown(v)) return limitResult(v, 1);
      const ambiguous = seenChildren.size > 1;
      const why = ambiguous ? "Several new sessions match this logon or opener."
        : "Could not verify a new session at the requested transaction within 5 s.";
      const msg = `${done}\n${why} This is still the previous session. Source: ${source.id}. List sap_sessions before retrying.${line}\n\n${views.present(source.id, v, true)}`;
      return withData(fail(msg), data(() => ({ ...ranOn(v), sessionOpen: { source: source.id, outcome: ambiguous ? "ambiguous" : "timeout" } })));
    } finally {
      await release?.();
    }
  }

  function sameWebGuiLogon(expected: SessionInfo, actual: SessionInfo): boolean {
    return actual.surface === "webgui" && originOf(expected) === originOf(actual) &&
      (["system", "client", "user"] as const).every(k => !expected[k] || expected[k]?.toUpperCase() === actual[k]?.toUpperCase());
  }
  const changedTab = "The new tab's Web GUI origin or SAP logon changed. Verify its identity before continuing.";

  /**
   * After a new session opened: the actions sent with newSession, run in it as a batch (judged and guarded as any).
   * The answer says which session it is, then what the batch answers.
   */
  async function thenActions(source: string, child: string, transaction: string, opened: CallToolResult, steps: unknown[], whole: boolean, call?: CallContext): Promise<CallToolResult> {
    const b = await runBatch(child, steps, whole, call);
    const head = `New session "${child}" opened at ${transaction}; the one before is "${source}". Pass the id on each call. The actions ran in the new session:`;
    const body = b.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    const sessionOpen = (opened.structuredContent as { sessionOpen?: unknown } | undefined)?.sessionOpen;
    return { ...b, content: [{ type: "text", text: `${head}\n${body}` }], ...(b.structuredContent || sessionOpen ? { structuredContent: { ...b.structuredContent, ...(sessionOpen ? { sessionOpen } : {}) } } : {}) };
  }

  async function openRequestedSession(ref: string | undefined, transaction: string, steps?: unknown[], whole = false, call?: CallContext): Promise<CallToolResult> {
    const source = await registry.target(ref);
    if (source.surface === "fiori") return fail("For another Fiori session, open a second launchpad tab or use sap_logon with newSession:true in extension mode.");
    if (source.surface === "webdynpro") return fail("A Web Dynpro tab runs one app and has no transactions: for a transaction, use a Web GUI or SAP GUI session (sap_sessions lists them).");
    if (source.surface === "webgui") {
      const tab = await queue.run(source.id, "open Web GUI tab", async () => {
        const { driver, info } = await attach(source.id);
        if (!driver.openWebGuiTab) return undefined;
        const why = sessionRefusal(policy, info) ?? tcodeRefusal(policy, transaction);
        if (why) throw new ActionError(`Refused: ${why}`);
        if (transaction === "END" || transaction === "EX") throw new ActionError("Use a transaction code such as VA03. END and EX are logoff commands.");
        const logon = { ...info };
        return { ...await driver.openWebGuiTab(), logon };
      });
      if (tab) {
        const child = tab.id;
        if (child === source.id) return fail("The browser returned the original session. No transaction was sent.");
        const ids = `Original session: "${source.id}". New session: "${child}".`;
        const recover = (why: string, details?: CallToolResult["structuredContent"]) => withData(
          fail(`${ids} ${why} Inspect this tab with sap_sessions and sap_look before opening another.`),
          data(() => ({ ...details, sessionOpen: { source: source.id, child, outcome: "needs_attention" } })),
        );
        if (!tab.verified) return recover("Check sign-in and the system/client. No transaction was sent.");
        // An explicit action on the fresh tab gets the normal assessment, policy and queue.
        let result: CallToolResult;
        try {
          result = await run(child, { do: "okcode", value: "/n" + transaction }, true, tab.logon);
        } catch (e) {
          return recover(messageOf(e));
        }
        const body = result.content.map(c => c.type === "text" ? c.text : "").join("\n");
        if (result.isError) return recover(body, result.structuredContent);
        const current = await registry.session(child).catch(() => undefined);
        if (!current || !sameWebGuiLogon(tab.logon, current.info)) return recover(changedTab);
        if (currentTcode(current.info) !== transaction)
          return recover(`Could not verify ${transaction}.\n${body}\n`);
        registry.active = child;
        const opened = withData(text(`${ids} Opened ${transaction}. Pass the intended ID on each call.\n${body}`),
          data(() => ({ ...result.structuredContent, sessionOpen: { source: source.id, child, outcome: "opened" } })));
        return steps ? thenActions(source.id, child, transaction, opened, steps, whole, call) : opened;
      }
    }
    openedFrom.delete(source.id);
    const r = withAnyData(await run(source.id, { do: "okcode", value: "/o" + transaction }, true));
    const child = openedFrom.get(source.id);
    openedFrom.delete(source.id);
    if (!steps || r.isError) return r;
    if (child) return thenActions(source.id, child, transaction, r, steps, whole, call);
    // No new session was found to run them in: said, never dropped without a word.
    return { ...r, content: [...r.content, { type: "text", text: "The actions did not run: the new session was not found. Run them with its id from sap_sessions." }] };
  }

  /**
   * A Web Dynpro handle the agent wrote for the stable id the act ran with (the judge gives the id whole): what the
   * agent wrote is right, and it is what the code line and the note keep.
   */
  const handleOfActed = (acted: unknown, wrote: unknown, named = false): boolean =>
    typeof acted === "string" && typeof wrote === "string" && acted !== wrote && (named || (!acted.startsWith("wnd[") && namesSid(acted, wrote)));
  /** The action as the agent's code repeats it: with the handle it wrote (Web Dynpro, Fiori: `named`), not the id whole. */
  const asWritten = (acted: NormalizedAction, wrote: unknown, named = false): NormalizedAction => (handleOfActed(acted.id, wrote, named) ? ({ ...acted, id: wrote as string } as NormalizedAction) : acted);
  /** The note of an act on an id written nearly right says what it was read as: "set txtX (you wrote ctxtX)". */
  const youWrote = (note: string, acted: unknown, wrote: unknown, named = false): string => {
    if (wrote === undefined || acted === wrote || handleOfActed(acted, wrote, named)) return note;
    const nl = note.indexOf("\n");
    const line = ` (you wrote ${String(wrote)})`;
    return nl < 0 ? `${note}${line}` : `${note.slice(0, nl)}${line}${note.slice(nl)}`;
  };

  /**
   * Acts, once the screen is read again without waiting and is still the view the action was judged on (`judged`, the
   * compact view; batch.ts `sinceJudged`): the recorder's read before it waits for SAP, and SAP may move on in that time.
   */
  async function actAsJudged(d: Driver, action: NormalizedAction, judged: string): Promise<string> {
    const now = await d.look({ compact: true });
    const moved = sinceJudged(judged, now);
    if (moved) throw new NotRun(moved.why, moved.text, now);
    return d.act(action);
  }

  /** Runs an action that passed the guard on the screen `judged` (the compact view), then checks where it led. */
  async function perform(d: Driver, action: NormalizedAction, judged: string, whole = false, risk?: string, clock?: { t0: number; judged: number; wanted: boolean }, expectedLogon?: SessionInfo, wrote?: unknown, named = false): Promise<CallToolResult> {
    const session = d.info.id;
    const a0 = Date.now();
    // "/oVA03" opens the transaction in a new session (SAP GUI: a window; Web GUI: a browser window): follow it there.
    const opens = action.do === "okcode" && typeof action.value === "string" && /^\/o\S/i.test(action.value) && (d.info.surface === "sapgui" || d.info.surface === "webgui");
    if (opens) return openSession(d, action, risk);
    // While a recording is on, an action that works becomes a step of it.
    const execute = async () => {
      if (expectedLogon && !sameWebGuiLogon(expectedLogon, await d.refresh())) throw new ActionError(changedTab);
      return actAsJudged(d, action, judged);
    };
    // History and recording keep the handle the agent wrote; the act runs on the whole id the guard judged.
    const asSaid = asWritten(action, wrote, named);
    const { note, entry } = await runWithHistory(session, asSaid, () => recorder.act(d, action, risk, execute, asSaid.id));
    const done = `${youWrote(trimNote(shortNote(note), wrote, d.info.surface === "fiori"), action.id, wrote, named)}${setAsOkcode(action)}`;
    const acted = Date.now();
    // The line that repeats this action in a script: last in the note block. Kept for a draft test when the action ran where it should.
    const line = codeLine() ? `\ncode: ${codeOf(asWritten(action, wrote, named))}` : "";
    // The action closed the session's own window (the ABAP Debugger's Exit): its note says what now; nothing to read,
    // not even the header (a read that still reached the closing window would forget the Exit).
    const gone = d.closed?.();
    if (gone) return withData(text(`${done}${line}`), data((): ActOutput => ({ ran: 1, total: 1, stopped: { why: "closed", text: gone }, screen: {} })));
    // A menu entry, a favourite or a tree node can open a transaction no okcode named.
    const after = await d.refresh().catch(() => undefined);
    if (expectedLogon && (!after || !sameWebGuiLogon(expectedLogon, after))) {
      entry.outcome = { error: changedTab };
      return fail(changedTab);
    }
    const landed = after && sessionRefusal(policy, after);
    if (landed) {
      const left = await leave(d, after.surface);
      entry.outcome = { error: `${landed}. ${left}` };
      const screen = await d
        .look({ compact: true })
        .then((v) => views.present(session, v, true))
        .catch((e: Error) => `(the screen could not be read: ${e.message.split("\n")[0]})`);
      return fail(`${done}\nThis led to a transaction the agent may not work in: ${landed}. ${left}\n\n${screen}`);
    }
    const v = await d.look({ compact: true });
    const n = clock ? timed(done, d, clock.wanted, clock.t0, [["judge", clock.judged], ["act", acted - a0], ["answer", Date.now() - acted]]) : done;
    const shown = withStatus(views.acted(session, v, whole), v);
    const top = statusTop(shown, v);
    entry.outcome = screenOf(v);
    actShown.set(session, fingerprint(v));
    // What the agent would look for next: the rows a scroll brought into view, the table cell a set wrote (core/reads.ts).
    const add = action.do === "scroll" ? scrollAddition(shortNote(note), v, shown) : action.do === "set" ? cellReadBack(action, v, shown) : "";
    const more = add ? (add.includes("\n") ? `\n${add}` : ` (${add})`) : "";
    return withData(text(await said(d, session, v, `${n}${more}${top ? `\n${top}` : ""}${line}\n\n${shown}`)), data(() => ranOn(v)));
  }

  /** Sessions that had a write refused: the next refusal is one line (core/guard.ts `decide`). */
  const writeRefused = new Set<string>();
  /**
   * The session as it is now, and what the guard says about this action on it. A look-ahead (`goesOnAfter`) keeps no record.
   * With `settle`, the action is judged once SAP is done with a step sent before it, on the screen it will act on (`screen`,
   * the compact view): a screen read while SAP works is the one from before that step, and judged on it a key could pass as
   * Execute and run as Post. Nothing may wait for SAP between this judgement and the act: `actAsJudged` reads the screen again right before it.
   * `unsettled`: nothing was judged, and the agent is shown that screen first: SAP was still working when the wait was over
   * ("busy"), or SAP's answer to that step was lost and the look took the last screen read as the state ("lost", DIAG).
   */
  async function judge(ref: string | undefined, action: NormalizedAction, lookAhead = false, expectedLogon?: SessionInfo, settle = false) {
    let { driver, info } = await attach(ref);
    // What refuses the action on this session, whatever its screen.
    const refusal = (facts: SessionInfo, assessed?: Assessment): string | undefined => {
      if (expectedLogon && !sameWebGuiLogon(expectedLogon, facts)) return changedTab;
      // The transaction the session is in counts too, however it was opened. An open by title is judged on its intent once assessed.
      const here = stayRefusal(policy, facts, action, assessed);
      if (here)
        return facts.surface === "webdynpro"
          ? `this tab runs an app the agent may not work in: ${here}. ${WDA_WAY_OUT}`
          : facts.surface === "fiori"
            ? `this tab is in an app the agent may not work in: ${here}. Open an allowed app by its intent ({"do":"open","app":"#Object-action"}).`
            : `this session is in a transaction the agent may not work in: ${here}. Leave it with {"do":"okcode","value":"/n"} or open an allowed transaction with {"do":"okcode","value":"/n<transaction>"}.`;
      // Opening an app by its intent is the Fiori launchpad's: said here, as the refusal of an action that cannot run.
      if (action.do === "open" && facts.surface !== "fiori" && facts.surface !== "webdynpro")
        throw new ActionError('open works in a Fiori launchpad or Web Dynpro tab only (sap_sessions lists the tabs). On an SAP GUI or Web GUI screen, open a transaction with {"do":"okcode","value":"/n<transaction>"}.');
      return undefined;
    };
    let refused = refusal(info);
    if (refused) return { driver, info, refused, screen: undefined };
    let screen: string | undefined;
    if (settle) {
      screen = await driver.look({ compact: true });
      const waited = stillWorking(screen);
      if (waited) screen = await settled(driver, screen);
      if (stillWorking(screen)) return { driver, info, unsettled: { why: "busy" as const, screen } };
      if (lostAnswer(screen)) return { driver, info, unsettled: { why: "lost" as const, screen } };
      if (waited) {
        // That step may have led to another transaction or logon: the session's facts are read and checked again.
        ({ driver, info } = await attach(ref));
        refused = refusal(info);
        if (refused) return { driver, info, refused, screen };
      }
    }
    const assessment = await driver.assess(action);
    const stays = refusal(info, assessment);
    if (stays) return { driver, info, refused: stays, screen };
    const verdict = decide(policy, action, assessment, writeRefused.has(info.id), info.surface === "fiori" || info.surface === "webdynpro" ? info.surface : false, userSees(info, headless));
    // A look-ahead refuses nothing to the agent: the first refusal it sees stays the long one.
    if (!lookAhead && !verdict.run && "refused" in verdict && verdict.refused.startsWith("this action may write")) writeRefused.add(info.id);
    return { driver, info, assessment, verdict, screen };
  }

  /**
   * An action that could not run, said with where the session is now when
   * that is not what the agent last saw: an id from an earlier screen fails
   * here, and the agent gets the screen it is really on in the same answer.
   */
  async function failedOn(ref: string | undefined, e: unknown): Promise<CallToolResult> {
    let message = withLogon(withNextStep(messageOf(e)));
    try {
      const { driver, info } = await attach(ref);
      if (info.surface === "webdynpro") message = withLogon(withNextStep(messageOf(e), info.surface));
      const now = await driver.look({ compact: true });
      const last = views.last(info.id);
      // Compared as the driver reads it: the view given last may say its menu or columns as listed before.
      const same = views.unchanged(info.id, now);
      // Where the session is, in one line: the header and the window in front.
      const lines = now.split("\n");
      const here = [lines[0], lines.filter((l) => l.startsWith("WINDOW ")).at(-1)].filter(Boolean).join("  ");
      if (same) return fail(`${message}\nThe screen is as you last saw it: ${here}`);
      return fail(await said(driver, info.id, now, `${message}\n${last === undefined ? "The screen is:" : "The screen is not as you last saw it:"}\n\n${views.present(info.id, now)}`));
    } catch {
      return fail(message);
    }
  }

  async function run(ref: string | undefined, input: unknown, whole = false, expectedLogon?: SessionInfo): Promise<CallToolResult> {
    // "timing" asks for where the time went; it is not part of the action.
    let raw = input;
    let wanted = timingsOn;
    if (raw && typeof raw === "object" && !Array.isArray(raw) && "timing" in raw) {
      const { timing, ...rest } = raw as Record<string, unknown>;
      wanted = timing === true || timingsOn;
      raw = rest;
    }
    // Fields of a batch step mean nothing on one action: said, not silently dropped.
    const stepOnly = raw && typeof raw === "object" && !Array.isArray(raw) ? ["expect", "show", "unseen"].filter((k) => k in raw) : [];
    if (stepOnly.length) return fail(`Refused: ${stepOnly.map((k) => `"${k}"`).join(", ")} belong${stepOnly.length === 1 ? "s" : ""} to a step of "actions" (a batch), not to a single action. Send {"actions":[{...action, ${stepOnly.map((k) => `"${k}": ...`).join(", ")}}]}, or leave ${stepOnly.length === 1 ? "it" : "them"} out.`);
    // One normalised action for the guard, for assess and for act.
    const action = normalizeAction(raw);
    const field = commandFieldRefusal(action);
    if (field) {
      // Written in the session's turn, but the refusal does not wait for it: it needs no screen.
      void refusedBefore(ref, action, field).catch(() => {});
      return fail(`Refused: ${field}`);
    }
    // The call keeps to the session it queued for: a sap_use or a new logon while it waits does not move it.
    const at = await laneOf(ref);
    return queue.run(at, actionText(action), async (turn): Promise<CallToolResult> => {
      const q0 = Date.now();
      let j: Awaited<ReturnType<typeof judge>>;
      try {
        // Judged once SAP is done with a step sent before it: on the screen it acts on (see judge).
        j = await judge(at, action, false, expectedLogon, true);
      } catch (e) {
        return withTurn(await failedOn(at, e), turn);
      }
      if ("refused" in j) {
        refusedOn(j.driver, action, String(j.refused));
        return withTurn(fail(`Refused: ${j.refused}`), turn);
      }
      if ("unsettled" in j && j.unsettled) return withTurn(fail(`Not run: ${unsettledText(j.unsettled.why, "this action", "send it again")}.\n\n${views.present(j.info.id, j.unsettled.screen)}`), turn);
      const { driver, info, assessment, verdict, screen } = j;
      // A write goes only to the screen the agent was last shown (staleWrite); before any first view there is nothing to compare.
      const seen = assessment.risk === "commit" && !("refused" in verdict) ? views.last(info.id) : undefined;
      if (seen !== undefined) {
        const now = screen ?? (await settled(driver));
        const stale = staleWrite(parseScreen(seen), parseScreen(now));
        if (stale) return withTurn(fail(`Not run: ${stale}.\n\n${views.present(info.id, now, true)}`), turn);
      }
      if (verdict.run) {
        // An id written nearly right: the act goes to the control the guard judged (asJudged).
        const acting = asJudged(action, assessment);
        const label = labelOn(views.lastComplete(info.id), acting.id);
        const r = await perform(driver, acting, screen ?? "", whole, assessment.risk, { t0: q0, judged: Date.now() - q0, wanted }, expectedLogon, action.id, assessment.named).catch((e: unknown) =>
          e instanceof NotRun ? fail(`Not run: ${e.message}.\n\n${views.present(info.id, e.view, true)}`) : expectedLogon ? fail(messageOf(e)) : failedOn(at, e),
        );
        if (!r.isError) tell(info, acting, "ran", label);
        return withTurn(r, turn);
      }
      tell(info, action, "refused", undefined, assessment.risk);
      refusedOn(driver, action, verdict.refused, assessment.risk);
      return withTurn(fail(`Refused: ${verdict.refused}`), turn);
    });
  }

  /**
   * After a step that led to another screen: may the batch go on with the
   * `next` step? Yes when that step names a control that is on the new screen
   * (compact view, else the full one) and does not write; an okcode and an
   * open name no control and go on when they do not write. A step without an
   * id (a key) means the screen it was sent for: the batch ends there.
   */
  async function goesOnAfter(d: Driver, session: string, next: BatchStep, view: string, inPopup = false): Promise<boolean> {
    const a = next.action;
    const id = typeof a.id === "string" ? a.id : undefined;
    // Through a popup a step opened: only an action on a control of that popup goes on.
    const part = (v: string) => (inPopup ? popupPart(v) : v);
    if (inPopup && !id) return false;
    if (!id && a.do !== "okcode" && a.do !== "open") return false;
    if (id && !idOn(part(view), id)) {
      const full = await d.look({ compact: false }).catch(() => "");
      if (!idOn(part(full), id)) return false;
    }
    try {
      const j = await judge(session, a, true);
      return !("refused" in j) && !("unsettled" in j) && j.verdict.run && j.assessment.risk !== "commit";
    } catch {
      return false;
    }
  }

  /** The screen once SAP is done with the step before it (at most 15 s), as the compact view. `first`: a view just read. */
  async function settled(d: Driver, first?: string): Promise<string> {
    const until = Date.now() + 15_000;
    let view = first ?? (await d.look({ compact: true }));
    while (stillWorking(view) && Date.now() < until) {
      await new Promise((r) => setTimeout(r, pollMs ?? 250));
      view = await d.look({ compact: true });
    }
    return view;
  }
  /** Why an action was not judged (judge's `unsettled`), and what to do. */
  const unsettledText = (why: "busy" | "lost", what: string, then: string) =>
    why === "busy"
      ? `SAP is still working on a step sent before ${what} (waited 15 s). Look at the screen again in a moment (sap_look), then ${then}; if it stays busy, the session may have lost its connection to SAP: ask the user to check it`
      : `SAP's answer to a step sent before ${what} was lost on the connection, so the session's state is not known for sure. Read the screen below (the last one read) and its NOTE, then ${then}`;

  /**
   * The warnings an Enter of a batch raised on its own screen, accepted with Enter as the agent would, one
   * turn each otherwise: each Enter is judged by the guard on the screen it acts on, as a typed one, and
   * recorded as an action of its own. It stops at anything else: a warning that was there before the
   * agent's Enter (Save may have raised it: its Enter would save), another screen or a popup, an error, the
   * same warning again, and an Enter the guard does not let run or judges a write. `view`: the screen after
   * the agent's Enter (compact). Returns the screen now and the warnings accepted; `landed`, when an accepted
   * Enter led to a transaction the agent may not work in (the server has left it, as after any action).
   */
  async function acceptWarnings(d: Driver, session: string, before: ParsedScreen, view: string): Promise<{ view: string; accepted: string[]; landed?: string }> {
    const accepted: string[] = [];
    if (before.status?.type === "W") return { view, accepted };
    // One more read than Enters: the screen can still change after its first read (Web GUI draws late), and an
    // Enter judged on one view is not sent on another (actAsJudged); it is judged again on the next.
    for (let k = 0; k <= MAX_WARNINGS + 1 && accepted.length < MAX_WARNINGS; k++) {
      if (k) view = await settled(d);
      const now = parseScreen(view);
      const st = now.status;
      if (st?.type !== "W" || !samePlace(before, now) || accepted.includes(st.text)) break;
      const enter = normalizeAction({ do: "key", key: 0 });
      const j = await judge(session, enter, true).catch(() => undefined);
      if (!j || "refused" in j || ("unsettled" in j && j.unsettled) || !j.verdict.run || j.assessment.risk === "commit") break;
      const judged = await d.look({ compact: true });
      if (judged !== view) continue;
      const r = await runWithHistory(session, enter, () => recorder.act(d, enter, j.assessment.risk, () => actAsJudged(d, enter, judged))).catch((e: unknown) => (e instanceof NotRun ? "again" : undefined));
      if (r === "again") continue;
      if (!r) break;
      tell(j.info, enter, "ran");
      accepted.push(st.text);
      const info = await d.refresh().catch(() => undefined);
      const landed = info && sessionRefusal(policy, info);
      if (landed) {
        r.entry.outcome = { error: `${landed}. ${await leave(d, info.surface)}` };
        return { view, accepted, landed: r.entry.outcome.error };
      }
      view = await settled(d);
      r.entry.outcome = screenOf(view);
    }
    return { view, accepted };
  }

  /**
   * What a batch is refused for without a screen: a step that does not parse (thrown), a command or list the
   * policy refuses, a "/o". Checked before anything runs, also before newSession opens the session.
   */
  async function batchRefusal(ref: string | undefined, input: unknown): Promise<string | undefined> {
    const steps = parseBatch(input);
    const total = Array.isArray(input) ? input.length : steps.length;
    for (const [i, s] of steps.entries()) {
      // A read step is no action: nothing to refuse, and it never reaches the guard.
      if (s.read) continue;
      const no =
        commandFieldRefusal(s.action) ??
        listRefusal(policy, s.action) ??
        (s.action.do === "okcode" && /^\/o\S/i.test(String(s.action.value)) ? `"${String(s.action.value)}" opens a new session: send it on its own, not in "actions"` : undefined);
      if (no) {
        void refusedBefore(ref, s.action, no).catch(() => {});
        return `Refused: action ${steps[i]?.n ?? i + 1} of ${total}: ${no}\nNothing ran.`;
      }
    }
    return undefined;
  }

  /**
   * Several actions in one call (batch.ts). Each is judged by the guard when
   * its turn comes, on the screen as it is then, and recorded as its own
   * step. The batch holds the session for all of them: no other call runs
   * in between. It ends before the next action when one fails or is refused,
   * or SAP moved after it was judged, and when the screen is not what the agent could
   * foresee (`stopAfter`). The answer says what ran and why it ended, then
   * the screen once.
   */
  async function runBatch(ref: string | undefined, input: unknown, whole = false, call?: CallContext): Promise<CallToolResult> {
    const token = call?._meta?.progressToken;
    const steps = parseBatch(input);
    const total = Array.isArray(input) ? input.length : steps.length;
    if (!steps.length) return current(ref, total ? "No action to run: this is the screen." : 'No actions sent ("actions" is empty): this is the screen.');
    // What can be refused without a screen is refused before anything runs.
    const no = await batchRefusal(ref, input);
    if (no) return fail(no);
    const rest = (from: number) => (from > total ? "" : from === total ? ` Action ${total} did not run.` : ` Actions ${from} to ${total} did not run.`);
    const at = await laneOf(ref);
    return queue.run(at, `${total} actions`, async (turn): Promise<CallToolResult> => {
      const lines: string[] = [];
      const codes: string[] = [];
      let ran = 0;
      /** Why the batch ended early (`why`: one word for code); `error` when an action failed or was refused; `next` is the first action after the one it names. */
      let end: { why: string; text: string; error: boolean; next: number } | undefined;
      let note: string | undefined;
      let driver: Driver | undefined;
      let id: string | undefined;
      let before: ParsedScreen | undefined;
      /** The screen the agent saw when it sent the batch. */
      let start: ParsedScreen | undefined;
      let view: string | undefined;
      /**
       * A stop after an action that read steps come between: they run (a read changes nothing), and the batch
       * ends before the next action, as it would have right after the action.
       */
      let held: typeof end;
      /** Warnings an Enter of this batch accepted (acceptWarnings): a write after them waits until the agent has read them. */
      const warned: string[] = [];
      /** Errors SAP showed that the batch went on through, into input to the same screen: a write after them waits too. */
      const erred: string[] = [];
      /** The error SAP shows that the batch went on through: until an Enter sends the input, only typing into that screen runs. */
      let inError: string | undefined;
      /** Rows a scroll brought into view, and a table cell read back after a set: added to the step's line once the answer's screen is known. */
      const extras: { line: number; add: (shown: string) => string }[] = [];
      for (const [i, s] of steps.entries()) {
        const n = s.n;
        const what = `action ${n} (${actionText(s.action)})`;
        // The client cancelled the call (the user pressed Esc): the actions after the one running end here.
        if (call?.signal.aborted) {
          end = { why: "cancelled", text: `the client cancelled the call before ${what}`, error: false, next: n };
          break;
        }
        if (s.read) {
          // A read: what sap_look with these arguments answers, on the screen after the step before it. Never judged:
          // it acts on nothing, and the verdicts of the actions around it are their own.
          const asked = `sap_look ${JSON.stringify(s.read)}`;
          try {
            const { driver: d, info } = await attach(id ?? at);
            driver ??= d;
            id ??= info.id;
            const r = await part(d, info.id, s.read);
            // No id and not one table: the hint ends "The screen:", and the screen is the answer's, at its end.
            const got = r.screen === undefined ? r.text : r.text.replace(/ The screen:$/, " The screen, or what changed on it, is at the end of this answer.");
            lines.push(`--- ${n}. ${asked}\n${got}\n---`);
            ran = n;
            // A read may scroll a table or load rows: what follows is checked against the screen it left. A read
            // that changed more (a popup, another screen, a status) ends the batch before the next action.
            if (before) {
              view = await settled(d);
              const now = parseScreen(view);
              const changed = readChanged(before, now);
              const next = steps.slice(i + 1).find((x) => !x.read);
              if (!changed) before = now;
              else if (next) held ??= { why: changed.why, text: `after step ${n} (${asked}), ${changed.text}`, error: false, next: next.n };
            }
          } catch (e) {
            const why = withLogon(messageOf(e));
            lines.push(`${n}. ${asked} could not read: ${why}`);
            // The actions after it were written for what it would have shown: they do not run, nor the reads before them.
            if (steps.slice(i + 1).some((x) => !x.read)) {
              // A stop held from the action before it stays the reason: the read most often fails because of it.
              const failed = `step ${n} (${asked}) could not read: ${why}`;
              end = held ? { ...held, text: `${held.text}; ${failed}` } : { why: "read", text: failed, error: false, next: n + 1 };
              break;
            }
          }
          continue;
        }
        if (held) {
          end = held;
          break;
        }
        if (inError !== undefined && !TYPES_IN.has(s.action.do) && !isEnter(s.action)) {
          end = { why: "status", text: `${what} did not run: SAP shows "E: ${inError}" and it does more than type into that screen. Read the screen below, then send it again`, error: false, next: n };
          break;
        }
        let j: Awaited<ReturnType<typeof judge>>;
        try {
          // The session the first action ran on is the session of all of them. Each action is judged on the screen it
          // acts on: the first once SAP is done with a step sent before the batch (`settle`), the others on the screen
          // read after the action before them (`settled` below).
          j = await judge(id ?? at, s.action, false, undefined, !before);
        } catch (e) {
          // No session, or an id that names nothing here: with nothing run yet, the answer is the one of a single action.
          if (i === 0) return withTurn(await failedOn(at, e), turn);
          end = { why: "failed", text: `${what} could not run: ${messageOf(e)}`, error: true, next: n + 1 };
          view = undefined;
          break;
        }
        driver = j.driver;
        id = j.info.id;
        if ("unsettled" in j && j.unsettled) {
          end = { why: j.unsettled.why, text: `${what} did not run: ${unsettledText(j.unsettled.why, "it", "send the actions")}`, error: false, next: n };
          view = j.unsettled.screen;
          break;
        }
        // The screen the first action is judged on: shown in the answer when it does not run.
        if (j.screen !== undefined) view = j.screen;
        if ("refused" in j) {
          refusedOn(j.driver, s.action, String(j.refused));
          end = { why: "refused", text: `${what} was refused: ${j.refused}`, error: true, next: n + 1 };
          break;
        }
        if (!j.verdict.run) {
          tell(j.info, s.action, "refused", undefined, j.assessment.risk);
          refusedOn(j.driver, s.action, j.verdict.refused, j.assessment.risk);
          end = { why: "refused", text: `${what} was refused: ${j.verdict.refused}`, error: true, next: n + 1 };
          break;
        }
        // The first action: the screen it was judged on (judge reads it with `settle`) is the one the batch begins on.
        before ??= parseScreen(j.screen ?? (await settled(driver)));
        // The screen the agent saw when it sent the batch: the one it was last shown, else the one the batch began on.
        if (!start) {
          const seen = views.last(id);
          start = seen === undefined ? before : parseScreen(seen);
        }
        const blind =
          j.assessment.risk === "commit"
            ? (unseenWrite(s, start, before) ??
              (warned.length ? `it may write, and SAP warned in this batch (${warned.map((w) => `"${w}"`).join(", ")}; Enter accepted it). Read the screen below, then send it again` : undefined) ??
              (erred.length ? `it may write, and SAP showed an error in this batch (${erred.map((w) => `"E: ${w}"`).join(", ")}). Read the screen below, then send it again` : undefined))
            : undefined;
        if (blind) {
          end = { why: "unseen", text: `${what} did not run: ${blind}`, error: false, next: n };
          break;
        }
        let recorded: Awaited<ReturnType<typeof runWithHistory>> | undefined;
        // An id written nearly right: the act goes to the control the guard judged (asJudged).
        let acting = asJudged(s.action, j.assessment);
        const label = labelOn(view ?? views.lastComplete(j.info.id), acting.id);
        const actOnce = async (d: Driver, a: NormalizedAction, risk: string, judged: string, named?: boolean) => {
          const asSaid = asWritten(a, s.action.id, named);
          return runWithHistory(d.info.id, asSaid, () => recorder.act(d, a, risk, () => actAsJudged(d, a, judged), asSaid.id));
        };
        try {
          recorded = await actOnce(driver, acting, j.assessment.risk, before.text, j.assessment.named);
        } catch (e) {
          if (!(e instanceof NotRun)) {
            end = { why: "failed", text: `${what} failed: ${withLogon(messageOf(e))}`, error: true, next: n + 1 };
            view = undefined;
            break;
          }
          // The page changed between the judgement and the act, on the same screen (Fiori redraws an object page after
          // a field is typed: 18 batches stopped so in the 0.7.0 release check). An action that types or moves on a
          // control by its id is judged again on the screen as it is now, and runs when that judgement is the same
          // and it may not write; anything else stops as before. It still acts only on the view it was judged on.
          // Same screen means no other popup and no new status bar either (readChanged), on the view the act read and on
          // the one judged again: an error or warning SAP shows late is read by the agent, not typed past. A look-ahead
          // judgement: a refusal here is not the agent's, so it does not shorten the next one (writeRefused).
          let stopped: NotRun = e;
          if (e.why === "screen" && REJUDGED.has(acting.do) && j.assessment.risk !== "commit" && !readChanged(before, parseScreen(e.view))) {
            try {
              const again = await judge(id, s.action, true, undefined, true);
              if (
                "verdict" in again &&
                again.verdict?.run &&
                again.assessment &&
                again.assessment.risk === j.assessment.risk &&
                again.screen !== undefined &&
                !readChanged(before, parseScreen(again.screen))
              ) {
                const a2 = asJudged(s.action, again.assessment);
                recorded = await actOnce(again.driver, a2, again.assessment.risk, again.screen, again.assessment.named);
                acting = a2;
                before = parseScreen(again.screen);
              }
            } catch (e2) {
              if (e2 instanceof NotRun) stopped = e2;
              else {
                end = { why: "failed", text: `${what} failed: ${withLogon(messageOf(e2))}`, error: true, next: n + 1 };
                view = undefined;
                break;
              }
            }
          }
          if (!recorded) {
            end = { why: stopped.why, text: `${what} did not run: ${stopped.message}`, error: false, next: n };
            view = stopped.view;
            break;
          }
        }
        ran = n;
        if (isEnter(acting)) inError = undefined;
        tell(j.info, acting, "ran", label);
        if (token !== undefined)
          await call?.sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: i + 1, total: steps.length, message: `${what} done` } }).catch(() => {});
        lines.push(`${n}. ${youWrote(trimNote(shortNote(recorded.note), s.action.id, j.info.surface === "fiori"), acting.id, s.action.id, j.assessment.named)}${s.note ? ` ${s.note}` : setAsOkcode(s.action)}`);
        codes.push(codeOf(asWritten(acting, s.action.id, j.assessment.named)));
        // The action closed the session's own window (the ABAP Debugger's Exit): its answer says what now; nothing to
        // read, not even the header (a read that still reached the closing window would forget the Exit).
        const gone = driver.closed?.();
        if (gone) {
          end = { why: "closed", text: `after action ${n}, ${gone.replace(/^This/, "this")}`, error: false, next: n + 1 };
          view = undefined;
          break;
        }
        // A menu entry, a favourite or a tree node can open a transaction no okcode named.
        const info = await driver.refresh().catch(() => undefined);
        const landed = info && sessionRefusal(policy, info);
        if (landed) {
          recorded.entry.outcome = { error: `${landed}. ${await leave(driver, info.surface)}` };
          end = { why: "transaction", text: `action ${n} led to a transaction the agent may not work in: ${recorded.entry.outcome.error}`, error: true, next: n + 1 };
          view = undefined;
          break;
        }
        view = await settled(driver);
        recorded.entry.outcome = screenOf(view);
        if (j.assessment.risk === "commit") {
          // A write ran (judged so, as it was acted): its line keeps SAP's message from right after it, and the batch ends
          // here, before any later step (no warning accepted, no error typed past). Live (FB50, release check 0.7.1): the
          // posting came back to the same empty screen, the batch's Enter replaced "Document … was posted" with "E: Enter
          // valid date", and the agent, seeing no posting, posted again.
          // SAP still working, or its answer lost: whether it saved is not known, and the screen is not its answer.
          const unsure = stillWorking(view) ? ("busy" as const) : lostAnswer(view) ? ("lost" as const) : undefined;
          if (unsure) {
            const how = unsure === "busy" ? "SAP is still working on it" : "SAP's answer to it was lost on the connection";
            lines[lines.length - 1] += ` (${how})`;
            if (steps[i + 1]) {
              end = { why: unsure, text: `after action ${n}: it may write, and ${how}, so whether it saved is not known. Look at the screen again (sap_look) before you send anything`, error: false, next: n + 1 };
              break;
            }
          } else {
            const after = parseScreen(view);
            const st = after.status;
            const opened = after.windows.filter((w) => /^wnd\[[1-9]\d*\]$/.test(w.id)).length > before.windows.filter((w) => /^wnd\[[1-9]\d*\]$/.test(w.id)).length;
            const msg = [st?.text && `SAP said "${st.type ? `${st.type}: ` : ""}${st.text}"`, opened && `a popup opened ("${after.title ?? ""}")`].filter(Boolean).join(", and ") || "SAP showed no message";
            lines[lines.length - 1] += ` (${msg})`;
            if (steps[i + 1]) {
              end = { why: "write", text: `after action ${n}: it may write (${msg}), and a batch stops after a write. Read SAP's message and the screen first; send the write again only if SAP says nothing was saved`, error: false, next: n + 1 };
              break;
            }
          }
        }
        // After a write, not even a warning is accepted: its Enter could carry that write further.
        if (isEnter(acting) && !s.expect?.status && j.assessment.risk !== "commit") {
          const w = await acceptWarnings(driver, id, before, view);
          if (w.landed) {
            const warnings = w.accepted.map((x) => `"W: ${x}"`).join(", then ");
            end = { why: "transaction", text: `action ${n} led to a transaction the agent may not work in, after Enter accepted SAP's warning ${warnings}: ${w.landed}`, error: true, next: n + 1 };
            view = undefined;
            break;
          }
          if (w.accepted.length) {
            view = w.view;
            warned.push(...w.accepted);
            lines[lines.length - 1] += ` (SAP warned ${w.accepted.map((x) => `"W: ${x}"`).join(", then ")}: Enter accepted ${w.accepted.length === 1 ? "it" : "each"})`;
          }
        }
        const after = parseScreen(view);
        const stop = stopAfter(acting, before, after, s.expect);
        // The next action, past any read steps: reads do not count as what follows (they act on nothing).
        const next = steps.slice(i + 1).find((x) => !x.read);
        const readsNext = !!steps[i + 1]?.read;
        const seenView = view;
        if (acting.do === "scroll") extras.push({ line: lines.length - 1, add: (shown) => scrollAddition(shortNote(recorded.note), seenView, shown) });
        else if (acting.do === "set") extras.push({ line: lines.length - 1, add: (shown) => cellReadBack(acting, seenView, shown) });
        if (stop && next) {
          // Another screen the agent expected (Enter on an initial screen, Back, a popup answered): the next action shows where it means to be.
          if ((stop.why === "screen" || stop.why === "popup") && (await goesOnAfter(driver, id, next, view, stop.why === "popup"))) {
            lines[lines.length - 1] += ` (${stop.text})`;
          } else if (stop.why === "status" && after.status?.type === "E" && (isEnter(acting) || TYPES_IN.has(acting.do)) && !s.expect && TYPES_IN.has(next.action.do) && !next.expect && samePlace(before, after)) {
            // An error after an Enter or a field typed, on the same screen, and the agent's next actions type into it: SAP asks for input ("Enter Purchasing
            // Org", "Check tax classification; maintenance is incomplete"), and the batch was written to give it. Before,
            // each such error ended the batch, and the agent sent the rest one step per turn (XD01 tax rows: 8 turns).
            // Each action is still judged on its own; a field SAP closed fails the set; a write later in the batch waits.
            erred.push(after.status.text);
            inError = after.status.text;
            lines[lines.length - 1] += ` (SAP said "E: ${after.status.text}"; the actions after it type into this screen, so the batch went on)`;
          } else if (readsNext && stop.why !== "busy" && stop.why !== "lost") {
            // The reads right after it still run, on the screen as it is now (a read of an id that is not on it fails as sap_look would).
            held = { why: stop.why, text: `after action ${n}, ${stop.text}`, error: false, next: next.n };
          } else {
            end = { why: stop.why, text: `after action ${n}, ${stop.text}`, error: false, next: n + 1 };
            break;
          }
        }
        // Nothing follows the last action: only what it said it expects is worth a line.
        if (stop?.why === "expect" && !next) note = `Action ${n}: ${stop.text}.`;
        if (s.show && next) lines.push(`--- the screen after action ${n}\n${views.present(id, view, whole)}\n---`);
        before = after;
      }
      // All ran: the actions run (a look is none), and the Enters left out after an okcode.
      const skipped = steps.filter((s) => s.note).length;
      const head = end
        ? `Ran ${ran} of ${total} actions. Stopped: ${end.text.replace(/[.\s]+$/, "")}.${rest(end.next)}`
        : `Ran ${steps.length} action${steps.length === 1 ? "" : "s"}${skipped ? `; ${skipped} Enter skipped` : ""}.`;
      const stopped = end ? { why: end.why, text: end.text } : undefined;
      let screen = "";
      let seen: string | undefined;
      if (driver && id && !driver.closed?.()) {
        try {
          const v = view ?? (await settled(driver));
          seen = v;
          actShown.set(id, fingerprint(v));
          const shown = withStatus(views.acted(id, v, whole), v);
          const top = statusTop(shown, v);
          screen = `${top ? `\n${top}` : ""}\n\n${shown}`;
          for (const x of extras) {
            const add = x.add(shown);
            if (add && lines[x.line] !== undefined) lines[x.line] += add.includes("\n") ? `\n${add}` : ` (${add})`;
          }
        } catch (e) {
          screen = `\n\n(the screen could not be read: ${messageOf(e).split("\n")[0]})`;
        }
      }
      const body = [head, ...(note ? [note] : []), ...lines, ...(codeLine() && codes.length ? [`code:\n${codes.join("\n")}`] : [])].join("\n");
      const out = data((): ActOutput => ({ ran, total, ...(stopped ? { stopped } : {}), ...(seen !== undefined ? screenOf(seen) : { screen: {} }) }));
      const all = driver && id && seen !== undefined ? await said(driver, id, seen, `${body}${screen}`) : `${body}${screen}`;
      return withTurn(withData(end?.error ? fail(all) : text(all), out), turn);
    });
  }

  server.registerTool(
    "sap_act",
    {
      title: "Act on the SAP screen",
      description: `Use to enter values, press buttons or keys, or open a transaction or app. Returns the resulting screen or what changed: act on the answer; do not call sap_look. ${policy.write === "off" ? "Actions that may write are refused." : "Actions that may write run."}`,
      // Loose: "action":{...}, the older shape of one action, still works (clients and recordings that send it), and so do "timing" and other keys an action passes on.
      inputSchema: z
        .object({
          ...actionFields,
          do: actionFields.do.optional(),
          actions: z.array(stepSchema).optional().describe(`Up to ${MAX_BATCH} ordered steps. Put each action’s fields inside its step, e.g. [{"do":"set","id":"<field>","value":"0042"},{"do":"key","key":"Enter"}]. Stops on failure, refusal, an unexpected screen, popup or SAP status, or after a write. A step {"do":"look","id":...,"rows":...} reads as sap_look.`),
          newSession: z.string().regex(/^(?:\/[a-z0-9_]+\/)?[a-z0-9_.]+$/i).optional().describe("Transaction to open in a second session of the same SAP GUI or Web GUI logon, e.g. VA03. With actions, they run in the new session."),
          session,
          full: z.boolean().optional().describe("Return the full screen. In a diff, ~ means changed, + added, - removed and = unchanged."),
        })
        .passthrough(),
      ...(structured ? { outputSchema: actOutput } : {}),
      // A closed SAP system, not the open web: openWorldHint is false on every tool.
      annotations: { readOnlyHint: false, destructiveHint: mayDestroy(policy), openWorldHint: false },
      // Claude Code loads MCP tools on demand; the two every task needs are there from the start.
      _meta: ALWAYS_LOAD,
    },
    (input, extra) =>
      answer(async () => {
        const { actions, action, session: raw, full } = input as { actions?: unknown; action?: unknown; session?: string; full?: boolean };
        if (input.newSession !== undefined) {
          const others = Object.keys(input).filter((k) => !["newSession", "session", "full", "actions"].includes(k) && (input as Record<string, unknown>)[k] !== undefined);
          if (others.length || (actions !== undefined && !Array.isArray(actions)))
            return fail(`${others.length ? others.map((k) => `"${k}"`).join(", ") : '"actions"'} beside newSession: put the actions in "actions", e.g. {"newSession":"${input.newSession}","actions":[{"do":"set","id":"<field>","value":"..."},{"do":"key","key":"Enter"}]}; they run in the new session. Nothing ran.`);
          // A plain look adds nothing: the answer shows the new session's screen.
          const steps = Array.isArray(actions) ? actions.filter((x) => !(x && typeof x === "object" && Object.keys(x).every((k) => k === "do") && (x as { do?: unknown }).do === "look")) : [];
          // The batch's refusals come before the session opens: refused, nothing ran and no session was opened.
          const no = steps.length ? await batchRefusal(raw, steps) : undefined;
          if (no) return fail(`${no.replace(/\nNothing ran\.$/, "")}\nNothing ran: no session was opened.`);
          return openRequestedSession(raw, input.newSession.toUpperCase(), steps.length ? steps : undefined, full === true, extra);
        }
        return act(raw, input, actions, action, full, extra);
      }).then(removedNotice),
  );

  /**
   * "app" sent to sap_act: "open" when open opens it in the session (a launchpad intent in a Fiori tab, a Web Dynpro
   * app in a Web Dynpro tab), "here" when it is the app on screen already, undefined when it names no app open opens
   * there (a transaction echoed in Web GUI or SAP GUI, a surface's name). Read in the session's turn, from fresh facts.
   */
  async function appIn(ref: string | undefined, app: string): Promise<"open" | "here" | undefined> {
    const name = app.trim();
    if (!name) return undefined;
    try {
      const lane = await laneOf(ref);
      const info = await queue.run(lane, "read the session", async () => (await attach(lane)).info);
      if (info.surface === "fiori") {
        const intent = intentOf(name);
        if (!intent) return undefined;
        // The session names the app by its bare intent, whatever page of it shows ("#Customer-manage&/C_Customer(1)").
        return intent.slice(1) === info.transaction ? "here" : "open";
      }
      if (info.surface === "webdynpro" && WDA_NAME.test(name)) return name.toUpperCase() === info.transaction?.toUpperCase() ? "here" : "open";
    } catch {
      /* the action that follows says what is wrong with the session */
    }
    return undefined;
  }

  /** sap_act, once the session reference is settled. */
  async function act(ref: string | undefined, input: Record<string, unknown>, actions: unknown, action: unknown, full: boolean | undefined, call?: CallContext): Promise<CallToolResult> {
    // The action's fields at the top level, as the schema lists them; anything but the call's own keys goes with them.
    let flat = Object.fromEntries(Object.entries(input).filter(([k, v]) => !CALL_KEYS.has(k) && v !== undefined));
    // "app" with no "do", with a look, or beside "actions": open it first (bench 2026-12-06: {app, actions:[look]} answered
    // the Home page, and {app} alone a list of verbs). Only where open opens it: a launchpad intent in a Fiori tab, a
    // Web Dynpro app in a Web Dynpro tab. Elsewhere "app" echoes the screen ("SMEN" in Web GUI) and the rule below drops
    // it. The app on screen is not opened again: an echo inside it would leave its object or draft page.
    const where = typeof flat.app === "string" && action === undefined && (flat.do === undefined || flat.do === "open" || isLook({ do: flat.do }) || actions === undefined) ? await appIn(ref, flat.app) : undefined;
    // A "key" with no "do" is open's: {app, key} opens that object, in the app on screen too (a second object of it).
    const opensKey = (flat.do === undefined || flat.do === "open") && flat.key !== undefined;
    if (where === "here" && flat.do !== "open" && !opensKey) {
      // Already in it: the call runs as if "app" were not sent ({app} alone: the screen). An open the agent sent still runs.
      const { app: _app, ...rest } = flat;
      flat = rest;
    } else if (where) {
      const { app, do: d, ...rest } = flat;
      // The key goes with the open, not with the steps after it.
      const open: Record<string, unknown> = { do: "open", app };
      if (opensKey) {
        open.key = rest.key;
        delete rest.key;
      }
      if (actions !== undefined) {
        // Open, then the steps: an open plus filters in one call. A first step that opens the same app is not doubled.
        const first = Array.isArray(actions) ? (actions[0] as Record<string, unknown> | undefined) : undefined;
        if (Array.isArray(actions) && !(first?.do === "open" && first.app === app)) actions = [open, ...actions];
        flat = d === "open" ? rest : { ...rest, ...(d !== undefined ? { do: d } : {}) };
      } else if (d === undefined || d === "open") flat = { ...rest, ...open };
      else {
        // A look (its read after the open) or any other action, run in the app it names.
        const read = isLook({ do: d }) ? readArgsOf({ do: d, ...rest }) : undefined;
        actions = isLook({ do: d }) ? (read ? [open, { do: "look", ...read }] : [open]) : [open, { ...rest, do: d }];
        flat = {};
      }
    }
    if (actions !== undefined && action === undefined) {
      // Beside "actions", keys that say nothing of an action of their own are taken as meant (live, Haiku, 2026-11-25,
      // a fifth of batches on both surfaces): "expect" goes to the last action, "do":"look" is the screen the answer shows
      // anyway, "app" names nothing. Any other action field is still refused.
      const { expect: e, app: _app, do: d, ...rest } = flat;
      if (d === undefined || isLook({ do: d })) {
        flat = rest;
        // {"do":"look","id":...} beside "actions": a read after them (only its read fields; anything else is still refused).
        const read = d !== undefined && Object.keys(rest).every((k) => ["id", "rows", "cols"].includes(k)) ? readArgsOf(rest) : undefined;
        if (read && Array.isArray(actions)) {
          actions = [...(actions as unknown[]), { do: "look", ...read }];
          flat = {};
        }
        const last = Array.isArray(actions) ? actions.at(-1) : undefined;
        if (e !== undefined && last && typeof last === "object" && !Array.isArray(last) && (last as Record<string, unknown>).expect === undefined)
          actions = [...(actions as unknown[]).slice(0, -1), { ...(last as Record<string, unknown>), expect: e }];
      }
    }
    const one = Object.keys(flat).length > 0;
    if (actions !== undefined && one && !("do" in flat)) return fail(`${Object.keys(flat).map((k) => `"${k}"`).join(", ")} next to "actions" belongs inside an action of "actions" (each step has its own, e.g. [{"do":"key","key":0,"expect":{"popup":true}}]). Nothing ran.`);
    if (actions !== undefined && (one || action !== undefined)) return fail('Send one action ("do" and its fields) or "actions", not both.');
    if (one && action !== undefined) return fail('Send the action\'s fields ("do", "id", ...) at the top level, not also inside "action".');
    if (actions !== undefined) return withAnyData(await runBatch(ref, actions, full === true, call), actions);
    // {"do":"look"}: not an action; the screen. With "id", "rows", "cols" or "full": what sap_look with them answers.
    if (isLook(one ? flat : action)) {
      // "full" is a key of the call, not of the action: with a look it asks for the full view.
      const read = readArgsOf(one ? { ...flat, ...(full === true ? { full } : {}) } : action);
      if (read) return withAnyData(await serial(ref, "sap_look", (at) => look(at, read.full, undefined, read.id, read.rows, read.cols, read.query)));
      return withAnyData(await current(ref, "look is not an action: this is the screen."));
    }
    // Nothing at all (sent beside another sap_act in the same turn, live 2026-11-25): the screen, as for "actions": [].
    if (!one && action === undefined) return withAnyData(await current(ref, "No action sent: this is the screen."));
    return withAnyData(await run(ref, one ? flat : action, full === true));
  }

  server.registerTool(
    "sap_screenshot",
    {
      title: "Screenshot of the SAP session",
      description: "Use when the user wants a picture or sap_look marks an area opaque, such as a chart. Returns a PNG of the SAP window or tab.",
      inputSchema: { session },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ session: raw }) =>
      answer(() =>
        // In the session's turn, as every other tool: never mid-action, never beside another call on the driver.
        serial(raw, "screenshot", async (at) => {
          const png = await (await registry.driver(at)).screenshot();
          return { content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }] };
        }, READS),
      ),
  );

  function recentActions(id: string) {
    return queue.run(id, "read session history", async () => {
      await attach(id);
      return history.get(id)?.slice() ?? [];
    }, READS);
  }
  const recordControls = registerRecordTools(server, registry, policy, recorder, serial, recentActions, structured, (id) => queue.acting(id), state, recordTools);
  registerCodeTools(server, registry, policy, recorder, serial, process.env, recentActions, structured);
  withoutSdkDefaults(server, recordTools ? [] : RECORD_TOOLS);

  // The extension's Start/Stop recording button: the same person recording as sap_record watch.
  return { server, registry, recorder, panelRecord: panelRecorder(registry, recorder, recordControls) };
}

type ListTools = (request: unknown, extra: unknown) => Promise<{ tools: { inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown>; execution?: { taskSupport?: string } }[] }>;
/** What the SDK hands a tool beside its arguments, as far as sap_act uses it: cancellation and progress. */
interface CallContext {
  signal: AbortSignal;
  _meta?: { progressToken?: string | number | undefined } | undefined;
  sendNotification: (n: { method: "notifications/progress"; params: { progressToken: string | number; progress: number; total: number; message: string } }) => Promise<void>;
}

type CallTool = (
  request: { params: { name: string; arguments?: Record<string, unknown> } },
  extra: unknown,
) => Promise<{ isError?: boolean; content?: { type: string; text?: string }[] }>;

/**
 * tools/list without what the SDK adds to every tool and no client needs (and
 * tools/call with plain words for arguments that do not fit): the
 * "$schema" keyword of its JSON Schema conversion, and
 * "execution":{"taskSupport":"forbidden"}, which is the spec's default. Some
 * 25 tokens per tool in every conversation. The SDK has no option for either,
 * so the handler it installed is wrapped (test/surface.test.ts checks it).
 */
function withoutSdkDefaults(server: McpServer, unlisted: readonly string[] = []): void {
  const handlers = (server.server as unknown as { _requestHandlers?: Map<string, ListTools> })._requestHandlers;
  const inner = handlers?.get("tools/list");
  if (!handlers || !inner) return;
  handlers.set("tools/list", async (request, extra) => {
    const out = await inner(request, extra);
    for (const t of out.tools) {
      delete t.inputSchema.$schema;
      // A tool without parameters says so, as the spec recommends.
      if (t.inputSchema.type === "object" && !Object.keys((t.inputSchema.properties as object | undefined) ?? {}).length) t.inputSchema.additionalProperties = false;
      if (t.outputSchema) delete t.outputSchema.$schema;
      if (t.execution && Object.keys(t.execution).length === 1 && t.execution.taskSupport === "forbidden") delete t.execution;
    }
    return out;
  });
  const call = (handlers as unknown as Map<string, CallTool>).get("tools/call");
  if (call)
    (handlers as unknown as Map<string, CallTool>).set("tools/call", async (request, extra) => {
      const p = request.params;
      // A record tool this server does not list: what turns it on, and how to record without it.
      if (unlisted.includes(p.name)) return { isError: true, content: [{ type: "text", text: recordToolsOff(p.name) }] };
      // Older clients can still call the original names. Advertise only the canonical tools.
      if (p.name === "sap_code_library") p.name = "sap_library";
      else if (p.name === "sap_code_save") p.name = "sap_workflow_save";
      else if (p.name === "sap_code_test") p.name = "sap_workflow_run";
      // sap_record takes "op"; agents send sap_act's "do" to it as well.
      if (p.name === "sap_record" && p.arguments && p.arguments.op === undefined && typeof p.arguments.do === "string") {
        const { do: op, ...rest } = p.arguments;
        p.arguments = { ...rest, op };
      }
      const out = await call(request, extra);
      const first = out.content?.[0];
      if (out.isError && first?.type === "text" && first.text) first.text = plainValidationError(p.name, first.text);
      return out;
    });
}

/** The answer to a call of sap_record, sap_replay or sap_history when they are not listed. */
export function recordToolsOff(tool: string): string {
  return `${tool} is off in this server. The user turns sap_record, sap_replay and sap_history on with SAP_RECORD_TOOLS=on in its settings. Without them, a person records with the Chrome extension's Start recording button or the CLI (sap-ui-automation record start, replay).`;
}

/**
 * The SDK's answer to arguments that do not fit a tool's schema ("MCP error -32602: Input validation error:
 * Invalid arguments for tool sap_look: Invalid input: expected boolean, received string at full"), said as the
 * other errors are: the field, what is wrong, and where the tool's fields are described.
 */
export function plainValidationError(tool: string, message: string): string {
  const m = /^MCP error -32602: Input validation error: Invalid arguments for tool [\w-]+: ([\s\S]*)$/.exec(message);
  if (!m) return message;
  const parts = (m[1] ?? "").split(/;\s*|\n/).map((x) => x.trim()).filter(Boolean);
  const said = parts.map((x) => {
    const at = / at ([\w.[\]"-]+)$/.exec(x);
    const what = (at ? x.slice(0, at.index) : x).replace(/^Invalid (input|option): /, "");
    return at ? `"${at[1]}": ${what}` : what;
  });
  const help = tool === "sap_record" ? ' {"op":"help"} lists every op with its fields.' : " The tool's description lists its fields.";
  return `${tool} was called with arguments that do not fit: ${said.join("; ")}.${help}`;
}
