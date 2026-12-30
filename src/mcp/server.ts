/**
 * The MCP server: seven tools over the registry of open SAP sessions, and two
 * that turn a session into a repeatable test (mcp/record-tools.ts).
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
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { namedToolbarButton } from "../core/toolbars.js";
import { namedTree } from "../core/trees.js";
import { actionText, homeOkcode, normalizeAction, type NormalizedAction, oneSlashName, setAsOkcode, STEP_VERBS, transactionOf, WDA_NAME, wdaOfAddress, wdaPath, opensWdaInWebgui, writtenTransactionOf, writtenWdaNameOf } from "../core/action.js";
import { changedSinceSeen, isLook, JudgeAgain, lostAnswer, MAX_BATCH, NotRun, popupPart, samePlace, shortNote, sinceJudged, trimNote, placeMoved, staleWrite } from "../act/batch.js";
import { type BatchContext, batchRefusal as batchRefusalIn, type CallContext, type Judged, runBatch as runBatchIn } from "./batch-runner.js";
import { isReadTable, type ReadTable, readTableArgs, readTableCall, runReadTable, runReadTables, tablesOf } from "./read-table.js";
import { fail, labelOn, readAfter, reasonOf, statusTop, submits, text, unreadAfter, withStatus } from "./answers.js";
import { SessionState } from "./session-state.js";
import { dateFormatOf, type Notation, notationIn, notationLine, withNumbers } from "../core/notation.js";
import { asJudged, commandFieldRefusal, CONFIRM_REMOVED, currentTcode, decide, mayDestroy, type Policy, policyOn, sameTransaction, sessionRefusal, stayRefusal, tcodeOf, tcodeRefusal, userSees, writesOn } from "../core/guard.js";
import { type Turn, SessionQueue, waitedLine } from "../core/queue.js";
import { LOGON_REFUSAL } from "../core/words.js";
import { withMode } from "../core/mode.js";
import { queryView, searchView } from "../core/query.js";
import { hasRows, positionButton, searchRows, unquoted } from "../core/rowsearch.js";
import { fieldHelp, type HelpSteps, helpTarget, keptControl, screenHelp } from "../core/help.js";
import { allColumns, capRows, cellReadBack, cutFull, MAX_READ_ROWS, mayGoOn, okcodePopup, type ReadArgs, readArgsOf, readCols, readRange, rowControls, scrollAddition, startScreenNote, tabReadBack, valueHelpNote } from "../core/reads.js";
import { listOnShow, reportRead, withReportRows } from "../core/report-rows.js";
import { hiddenLines, Registry } from "../core/registry.js";
import { Stuck } from "../core/stuck.js";
import { lockDesktopOpen } from "../sapgui/open-lock.js";
import type { ExtensionSystem, LogonOptions, LogonResult } from "../browser/extension/relay.js";
import { ActionError, AppsListed, type Assessment, type Driver, type LookOptions, messageOf, NotAsRecalled, ObjectNotShown, type Recalled, type SessionInfo, type Surface } from "../core/types.js";
import { type ViewMode, Views } from "../core/views.js";
import { Recorder, type RecorderOptions, recorderOptionsFromEnv } from "../record/recorder.js";
import { parseScreen, savedMessage, stillWorking } from "../screen/screen.js";
import { type Ledger, mask, refusedOn } from "../act/ledger.js";
import { MASKED, type Masker, maskResult, setMasker, SHOT_LIMIT, useMasker } from "../core/mask.js";
import { withRowTitles } from "../core/row-titles.js";
import type { HistoryEntry } from "../record/history.js";
import { RECORD_TOOLS, recordToolsOn, registerRecordTools } from "./record-tools.js";
import { libraryWriter, panelRecorder } from "./record-panel.js";
import { codeToolsOn, registerCodeTools } from "./code-tools.js";
import { codeOf } from "../screen/code.js";
import { intentOf } from "../fiori/risk.js";
import { namesSid } from "../webdynpro/ids.js";
import { leanSchema } from "../core/lean-schema.js";
import { type ActOutput, actOutput, screenOf, sessionsData, sessionsOutput, structuredFromEnv, withData } from "./structured.js";

export { labelOn, statusTop, withStatus } from "./answers.js";

/** @experimental */
export const SERVER_NAME = "sap-ui-automation";
/** @experimental */
export const SERVER_VERSION = "0.9.2";
/** Claude Code defers MCP tools until searched for, except those marked so. */
const ALWAYS_LOAD = { "anthropic/alwaysLoad": true };

/**
 * What the agent is told about actions that may write, for the write setting
 * the server runs with: one sentence, true for this server.
 */
export function writeRule(policy: Policy): string {
  const follow = "Follow the refusal: where it says stop, ask the user to press the control it names and stay; where it says tell the user, give them your values to enter and save in their own SAP, and leave without saving (okcode /n) to release the lock; else do what it says and go on.";
  if (policy.write === "off") return `An action that may write (save, post, delete...) is refused: the user has set writing off. ${follow}`;
  const care = "If the task's words match two entries (two storage locations with the same name), ask the user which before you save; do not pick one. A value SAP proposes is not open. Say what you saved, with the document number from the status bar.";
  if (policy.writeSystems?.length) return `An action that may write (save, post, delete...) runs only on ${policy.writeSystems.join(", ")} (SAP_WRITE_SYSTEMS); on any other system it is refused. ${follow} ${care}`;
  return `An action that may write (save, post, delete...) runs: writing is on. ${care}`;
}

/** The first line of the server's first answer: the write setting it runs with (settingNotice). */
export function writesLine(policy: Policy): string {
  if (policy.confirmRemoved) return `NOTE: ${CONFIRM_REMOVED} Actions that may write will be refused: say so to the user before working towards a save.`;
  if (policy.write === "on" && policy.writeSystems?.length) return `WRITES on only on ${policy.writeSystems.join(", ")} (SAP_WRITE_SYSTEMS): actions that may save, post or delete run there; on any other system they are refused and the user saves.`;
  return policy.write === "off"
    ? "WRITES off (SAP_WRITE=off): actions that may save, post or delete are refused; the user saves."
    : "WRITES on (SAP_WRITE=on): actions that may save, post or delete run.";
}

/**
 * The second line of the first answer when SAP GUI is read by the network reader (SAP_GUI_METHOD=diag, SAP-168): two
 * guard rules do not hold there (docs/concepts/safety.md). Undefined on SAP GUI scripting, the default, and off SAP GUI.
 */
export function methodLine(policy: Policy, surfaces: readonly Surface[]): string | undefined {
  if (!surfaces.some((s) => s.name === "sapgui" && s.method === "diag")) return undefined;
  // With a write list, writes are off on the systems it leaves out: the same gap.
  return `SAP GUI is read by the network reader (SAP_GUI_METHOD=diag, experimental): ${policy.write === "off" || policy.writeSystems?.length ? "Execute on a report whose selection screen says it updates is not refused there, and " : ""}a screen in change mode has no MODE line.`;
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

// Where the user sees a session (their SAP GUI window, a tab that shows): the guard's, for the server and the SDK.
export { userSees };

/** A session that is SAP's logon page as far as the list can tell: a Web GUI or Web Dynpro tab with no system shown yet, or a Fiori tab that asks for a password. */
const onLogonPage = (s: SessionInfo): boolean => ((s.surface === "webgui" || s.surface === "webdynpro") && !s.system) || (s.surface === "fiori" && /\[no launchpad in this tab: logon or password page\]/.test(s.title ?? ""));

/**
 * One line of sap_sessions. `policy`: with SAP_WRITE_SYSTEMS set, a session it does not name says so, as the agent picks
 * where to work (the guard judges each action on the session as it is then, apps inside a launchpad included).
 */
export function sessionLine(s: SessionInfo, i: number, active: boolean, policy?: Policy): string {
  const sys = [s.system && `${s.system}${s.client ? ` (${s.client})` : ""}`, s.user].filter(Boolean).join(" ");
  const writesOff = policy?.write === "on" && policy.writeSystems?.length && writesOn(policy, s) === "off" ? "  writes off (not in SAP_WRITE_SYSTEMS)" : "";
  const origin = originOf(s);
  // A tab whose system SAP does not show yet (loading, a popup, not logged on) is not one to work in yet.
  // Fiori: some launchpads never name their system, so only Web GUI, whose status bar always does.
  const unverified = !s.system && (s.surface === "webgui" || s.surface === "webdynpro") ? "  (not verified: SAP shows no system yet; call sap_sessions again before using it)" : "";
  return `${i + 1}. ${active ? "* " : "  "}${s.surface.padEnd(6)} ${sys.padEnd(22)} ${(s.transaction ?? "").padEnd(8)} "${s.title ?? ""}"  [${s.where}]${origin ? `  origin=${origin}` : ""}  id=${s.id}${unverified}${writesOff}`;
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
  do: z.enum(STEP_VERBS).describe("One action; several: actions. set types a value, key submits a key, f4 opens field help, readTable reads a table in SE16N (table, where {FIELD:value}, cols)."),
  id: z.string().optional().describe("Control ID from the latest screen; a table cell: table ID, row, col."),
  value: scalar.optional().describe("set: field text (newlines for editors; an ABAP editor's line with row). okcode: a command (/nVA03), sent at once. check: boolean. select: false deselects."),
  key: z.union([z.number(), z.string(), z.record(z.string(), z.string())]).optional().describe("key: Enter, Back, Execute, Save, Cancel, Exit, F1-F24, a shortcut or SAP key number. combo: entry key or text, omit to list choices. open: object id or Name=value."),
  row: z.number().optional().describe("Zero-based row for set, select, grid; an ABAP editor's line from 1."),
  col: z.string().optional().describe("Column ID for a table or grid cell."),
  how: z.string().optional().describe("grid: double, select, cell. tree: double, select, expand, collapse."),
  node: z.string().optional().describe("Tree node key; path: texts from the top."),
  path: z.union([z.array(z.string()), z.string()]).optional(),
  button: z.string().optional().describe("Toolbar button ID; Web Dynpro: a menu entry's text."),
  to: z.union([z.number(), z.string()]).optional().describe("Scroll to a zero-based row (ABAP editor: from 1), next, prev, first, last, left, right."),
  app: z.string().optional().describe("open: a Fiori intent (#SalesOrder-manage) or Web Dynpro app (/SCMTMS/FRE_ORDER)."),
  timeout: z.number().optional().describe("Seconds (default 180)."),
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

/**
 * Are two actions the same once normalised (normalizeAction), leaving out the fields of a batch step ("expect", "show",
 * "unseen"), with a number for its text (1800000000 is "1800000000")? A copy of the first step of "actions" at the top
 * level is that step (act). Not when either is no valid action.
 */
function sameAction(a: unknown, b: unknown): boolean {
  const key = (x: unknown): string | undefined => {
    if (!x || typeof x !== "object" || Array.isArray(x)) return undefined;
    try {
      const n = normalizeAction(Object.fromEntries(Object.entries(x).filter(([k]) => !["expect", "show", "unseen"].includes(k)))) as Record<string, unknown>;
      return JSON.stringify(Object.keys(n).sort().map((k) => [k, typeof n[k] === "number" ? String(n[k]) : n[k]]));
    } catch {
      return undefined;
    }
  };
  const x = key(a);
  return x !== undefined && x === key(b);
}

export interface ServerOptions {
  policy: Policy;
  surfaces: Surface[];
  /** What sap_act answers with: the changes when that is shorter ("diff", the default), or always the whole screen ("full"). */
  view?: ViewMode;
  /** Where recordings go and whether every session is recorded; default: from SAP_RECORD_DIR and SAP_RECORD. */
  record?: RecorderOptions;
  /** Writes each action and refusal to the local ledger (src/act/ledger.ts); the entry points pass ledgerFromEnv. Default: none. */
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
  /** Milliseconds now, for the time a call of several readTables may take (read-table.ts; tests). Default: Date.now. */
  clock?: () => number;
  /** How long a screen SAP is still working on is waited for (settled), in ms (tests; the answers still say 15 s). Default: 15 s. */
  busyWaitMs?: number;
  /** The least time a session's answers say it does not answer before one starts with the line of core/stuck.ts, in ms (tests). Default: 15 s. */
  stuckMinMs?: number;
  /** The state folder where sap_replay saves each recording's last result (record/receipts.ts); the entry points pass stateHome. Default: none. */
  state?: string | undefined;
  /** Lists sap_record, sap_replay and sap_history (mcp/record-tools.ts recordToolsOn); default: SAP_RECORD_TOOLS=on or SAP_CODE_TOOLS=on. The CLI's daemon always does. */
  recordTools?: boolean;
  /**
   * Starts the first answer with the write setting (writesLine, SAP-165). The MCP entry point (stdio.ts) turns it on;
   * default off, so a server made in code (tests, the CLI's daemon, whose help says the setting) answers as before.
   * SAP_WRITE=confirm, removed, is said either way.
   */
  sayWrites?: boolean;
  /**
   * SAP_MASK_FIELDS (core/mask.ts): the masker every answer goes through, after the guard decided. Default: the one
   * of this process's environment, which then also masks the ledger, recordings, traces and reports.
   */
  mask?: Masker;
  /**
   * The CLI's daemon: a call's `_meta` may name its agent (SAP_CLI_AGENT, AGENT_META). The daemon finds each agent
   * call's session itself (Registry `target` with the agent) and sends its id; here the agent's use, new sessions and
   * list move and mark its own active session. Off: `_meta` names no agent.
   */
  agents?: boolean;
}

/** The `_meta` key of a call's agent (ServerOptions `agents`). */
export const AGENT_META = "sap-ui-automation/agent";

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
  /** Tabs the extension gave to another copy of this server, said under sap_sessions (one line when `listed`: sessions are listed); undefined when none. */
  elsewhere?(listed: boolean): string | undefined;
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


/**
 * What the side panel's settings say the agent may do: the server's policy, never a secret. Writes on only on the systems
 * of SAP_WRITE_SYSTEMS are "listed", with `writeSystems`: an older extension, which knows only on and off, then hides
 * its settings block rather than say "run without asking".
 */
export function panelPolicy(policy: Policy): Record<string, unknown> {
  const listed = policy.write === "on" && !!policy.writeSystems?.length;
  return { write: listed ? "listed" : policy.write, ...(listed ? { writeSystems: policy.writeSystems } : {}), systems: policy.allowSystems, transactions: policy.allowTcodes, blocked: policy.blockTcodes, logoff: !!policy.allowLogoff };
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
  unreachable: "Chrome could not reach its address: the user checks the address (or VPN), or edits or removes the system in the extension",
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
/** Readers that take "cols":"*" (core/rows.ts readRows): SAP GUI scripting and Web GUI. */
const everyColumnReader = (info: SessionInfo): boolean => (info.surface === "sapgui" || info.surface === "webgui") && info.method !== "diag";

/** SAP's status for a transaction code that is none ("Transaction X does not exist", "Transaktion X existiert nicht"). */
const NO_SUCH_TRANSACTION = /does not exist|not valid|invalid|unknown|existiert nicht|ungültig|n'existe pas|non valide/i;

/** SAP_CODE: "on" or "off" forces the code line; anything else leaves it to the recording (undefined). */
export function codeFromEnv(value: string | undefined): boolean | undefined {
  if (/^(on|true|1)$/i.test(value ?? "")) return true;
  if (/^(off|false|0)$/i.test(value ?? "")) return false;
  return undefined;
}

/** @experimental */
export function createServer({ policy, surfaces, view = "diff", record, ledger, code = codeFromEnv(process.env.SAP_CODE), structured = structuredFromEnv(process.env.SAP_STRUCTURED), systems, logon, headless = false, hints = true, pollMs, clock = Date.now, busyWaitMs = 15_000, stuckMinMs, state, recordTools = recordToolsOn(process.env), sayWrites = false, mask: masked = useMasker(process.env), agents = false }: ServerOptions) {
  setMasker(masked);
  /** The agent a call names (ServerOptions `agents`); undefined: the shared active session. */
  const agentOf = (extra: { _meta?: Record<string, unknown> | undefined } | undefined): string | undefined => {
    const name = agents ? extra?._meta?.[AGENT_META] : undefined;
    return typeof name === "string" ? name : undefined;
  };
  ledger?.runsUnder(policy, SERVER_VERSION);
  const registry = new Registry(surfaces, policy, ledger && ((d) => ledger.watch(d)));
  /** Each session's facts as the last call read them (attach): the write setting the mode line says is the session's (SAP_WRITE_SYSTEMS). */
  const factsOf = new Map<string, SessionInfo>();
  // The change mode line (core/mode.ts); not on DIAG, whose view cannot tell a greyed-out Save (VA03 offers one there).
  const views = new Views(view, hints, (v, session) => {
    const info = factsOf.get(session) ?? registry.resolve(session);
    return info?.method === "diag" ? v : withMode(v, writesOn(policy, info ?? {}) === "off");
  });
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
  // Every answer goes through the masker once the tool is done: the guard decided on what SAP showed, the agent reads
  // the listed values as [masked] (SAP_MASK_FIELDS, core/mask.ts). Without a list this changes nothing.
  // Then, as the last step, each ALV grid gets its titles under its line (core/row-titles.ts): after the masker,
  // which takes a grid's rows right under its line.
  {
    const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
    (server as { registerTool: unknown }).registerTool = (name: string, config: unknown, cb: (...a: unknown[]) => unknown) =>
      register(name, config, async (...a: unknown[]) => {
        const r = (await cb(...a)) as CallToolResult;
        if (!masked.on) return withRowTitles(r);
        // What the call typed into a listed field, refused or not, before its answer repeats it.
        masked.json(a[0]);
        return withRowTitles(maskResult(masked, r));
      });
  }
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
    // SAP_MASK_FIELDS: a listed field's value, label or title text as the answers say it (core/mask.ts).
    const listed = shown && masked.on && masked.action({ ...action, value: shown }).value !== shown;
    systems.activity(masked.json({ state, do: action.do, label, value: listed ? MASKED : value, transaction: info.transaction ?? "", title: (info.title ?? "").slice(0, 120), system: info.system ?? "", client: info.client ?? "", agent: agent(), at: Date.now() }));
  };
  const session = z.string().optional().describe("from sap_sessions: id, number, system, transaction or surface; default: the active session");
  const queue = new SessionQueue();
  /** The data of an answer, when structured output is on; undefined (nothing added) when it is off. */
  const data = <T extends Record<string, unknown>>(make: () => T): T | undefined => (structured ? make() : undefined);
  /** What an action that ran answers as data: one of one, and where the session is now. */
  const ranOn = (v: string): ActOutput => ({ ran: 1, total: 1, ...screenOf(v) });
  /** Does an answer end with the SDK line? Asked after the action: a recording is on or off by then. */
  const codeLine = () => code ?? recorder.recording;
  /** What the server keeps per session (session-state.ts): forgotten together when the id is another logon (attach). */
  const sessionState = new SessionState();
  const { logons, history, actShown, notations, settingsAsked, numbersSaid, writeRefused, reportShown } = sessionState;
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
      sessionState.forget(id);
      views.forget(id);
      stuck.forget(id);
    }
    logons.set(id, logon);
    factsOf.set(id, hit.info);
    return hit;
  }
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
      // Nothing was sent, and the action is judged again (batch.ts JudgeAgain): no step of the history.
      if (error instanceof JudgeAgain) throw error;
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

  const fingerprint = (view: string) => createHash("sha1").update(view).digest("hex");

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
  /** `answer` (which shows `view`, or part of it) with the session's NUMBERS line where it needs one. */
  async function said(d: Driver, session: string, view: string, answer: string): Promise<string> {
    // The screen this answer was read from, also when it gives one control or a query's lines of it (watched).
    views.read(session, view);
    await learn(d, session, view).catch(() => {});
    const n = notations.get(session);
    const whole = notationLine(n);
    // Hints off (the CLI, whose screen files the agent opens when it needs them): every line whole.
    const brief = hints && numbersSaid.get(session) === whole;
    const out = withNumbers(answer, n, brief);
    if (!brief && out !== answer && n?.sign) numbersSaid.set(session, whole);
    return out;
  }

  /** The answers of each session that said it does not answer, in a row (core/stuck.ts). */
  const stuck = new Stuck(Date.now, stuckMinMs);
  /** The session each call runs on, as the call itself found it when it queued (`targetOf`): kept per call, since calls overlap. */
  const callOn = new AsyncLocalStorage<{ session?: SessionInfo; found: Map<string, SessionInfo> }>();
  /**
   * The answer of a call on a session, which starts with the line of core/stuck.ts once the session's answers have
   * said for long enough that it does not answer. Told from the answer's first words, and from the screen the call
   * read for it when it read one (a diff shows no NOTE). Text only: what the call judged, ran or refused is done,
   * and nothing here can fail it. Counted on the session the call ran on, not on what its reference names by now:
   * a loose one (a system, a transaction) may fit several sessions once the call has ended.
   */
  async function watched(call: () => Promise<CallToolResult>): Promise<CallToolResult> {
    const mark = views.mark;
    const on: { session?: SessionInfo; found: Map<string, SessionInfo> } = { found: new Map() };
    const r = await callOn.run(on, call);
    const first = r.content[0];
    if (!on.session || first?.type !== "text") return r;
    const text = stuck.said(on.session.id, first.text, views.readSince(on.session.id, mark), on.session.surface);
    return text === first.text ? r : { ...r, content: [{ ...first, text }, ...r.content.slice(1)] };
  }

  /**
   * The session a call on `ref` is for, found without opening it; the first one a call finds is the one it runs on (`watched`).
   * Found once per call: sap_act asks several times (what "app" means, then the action), and a sap_use of a parallel call
   * in between must not move it to another session. A session the call itself opens is named by its own id.
   */
  async function targetOf(ref: string | undefined): Promise<SessionInfo> {
    const call = callOn.getStore();
    const found = call?.found.get(ref ?? "");
    if (found) return found;
    const info = await registry.target(ref);
    if (call) {
      call.session ??= info;
      call.found.set(ref ?? "", info);
    }
    return info;
  }

  /** The queue a call on `ref` waits in: the session's id, found without opening it. */
  async function laneOf(ref: string | undefined): Promise<string> {
    return (await targetOf(ref)).id;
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
    (_args, extra) =>
      answer(async () => {
        const found = await registry.discover();
        const { sessions, errors, hint } = found;
        // A CLI agent's list: its own active session marked, and its numbers kept until its next list.
        const agent = agentOf(extra);
        registry.listed(sessions, agent);
        const active = registry.activeOf(agent);
        const lines = sessions.map((s, i) => sessionLine(s, i, s.id === active, policy));
        // Extension mode: tabs another copy of this server holds (another chat or agent panel) are not listed.
        const elsewhere = systems?.elsewhere?.(sessions.length > 0);
        if (!sessions.length) lines.push(systems ? `No SAP session found. ${elsewhere ? `${elsewhere} ` : ""}${await systemsHint()}` : hint ? `No SAP session found. ${hint}` : "No SAP session found.");
        // A tab on SAP's logon page in a window nobody sees: where the user logs on.
        else if (logon && sessions.some(onLogonPage)) lines.push(logon);
        if (sessions.length && elsewhere) lines.push(elsewhere);
        lines.push(...hiddenLines(found));
        for (const e of errors) lines.push(`(${e})`);
        return withData(text(lines.join("\n")), data(() => sessionsData(sessions, active)));
      }).then(settingNotice),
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
          return text([head, `Session ${info.id}: ${how}; ${verified}.`, "", ...sessions.map((s, i) => sessionLine(s, i, s.id === registry.active, policy)), "", next].join("\n"));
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
    ({ session: raw }, extra) =>
      watched(() =>
        answer(() =>
          serial(raw, "sap_use", async (at) => {
            const { driver, info } = await attach(at);
            registry.use(info.id, agentOf(extra));
            actShown.delete(info.id);
            const v = await driver.look({ compact: true });
            return text(await said(driver, info.id, v, views.present(info.id, v, true)));
          }, READS),
        ),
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
        id: z.string().optional().describe("a dropdown, grid, table, tree or list read whole; mbar: the menus; help:<id>: SAP's F1 help of a field; help: a report's documentation"),
        rows: z.string().optional().describe(`with id: rows from 0, e.g. 120-180 (${MAX_READ_ROWS} at most)`),
        cols: z.string().optional().describe('with id: columns by id or title, e.g. "VBELN,NETWR"; "*": all'),
        query: z.string().optional().describe('lines with this text or id part, and their containers; with id, all its rows with it ("A=1&B=2")'),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      // Claude Code loads MCP tools on demand; the two every task needs are there from the start.
      _meta: ALWAYS_LOAD,
    },
    ({ session: raw, full, diff, id, rows, cols, query }) =>
      // A look at one control may scroll it (Web GUI sends SAP a request): that is the server acting, not a read.
      watched(() => answer(() => serial(raw, "sap_look", (at) => look(at, full, diff, id, rows, cols, query), id ? {} : READS))).then(settingNotice),
  );

  async function look(ref: string | undefined, full: boolean | undefined, diff: boolean | undefined, id: string | undefined, rows: string | undefined, cols: string | undefined, query?: string): Promise<CallToolResult> {
    // SAP's own help, asked for by its look target (core/help.ts): it sends SAP steps, each judged by the guard.
    const asked = helpTarget(id);
    if (asked) return help(ref, asked.field);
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
      return text(await said(driver, info.id, c, views.decorate(whole, info.id)));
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
    if (helpTarget(a.id)) throw new ActionError(`help is read by sap_look ({"id":"${a.id?.trim()}"}), not by a step of "actions": it opens SAP's help window and closes it again.`);
    const notes: string[] = [];
    let id = a.id?.trim();
    if (!id && a.query !== undefined && a.rows === undefined && a.cols === undefined) {
      // The screen searched (core/query.ts): its lines that hold the query, with their containers; on Fiori the
      // whole page, also the part scrolled away. Not in the compact view: the full one (every id), in the same call.
      const all = await driver.look({ compact: !a.full, page: true });
      let hit = searchView(all, a.query, a.full ? { full: true } : { anyWords: false });
      if (!hit.found && !a.full) {
        const more = searchView(await driver.look({ compact: false, page: true }), a.query, { full: true, anyWords: false });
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
    // A query in a grid, table control, tree or list: every row searched, not only those in view (core/rowsearch.ts).
    if (a.query !== undefined) {
      const searched = await searchControl(driver, id, a, notes);
      if (searched !== undefined) return { text: await said(driver, session, searched.view, searched.text) };
    }
    // Columns without rows: the rows from the first one on (a page of them; the answer says where it ends).
    const asked = a.rows !== undefined ? readRange(a.rows) : undefined;
    if (asked?.note) notes.push(asked.note);
    const range = asked ?? (a.cols !== undefined ? COLS_ONLY_ROWS : undefined);
    const named = a.cols !== undefined ? readCols(a.cols) : undefined;
    // "*": every column. SAP GUI scripting and Web GUI read it (core/rows.ts); any other reader gives every column it has
    // when asked for none.
    const every = allColumns(named);
    const cols = every && !everyColumnReader(driver.info) ? undefined : named;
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
    // One control searched: its line, and the rows that hold the query. Every column of many rows is cut to what an answer holds.
    const searched = a.query !== undefined ? queryView(got, a.query, { full: true, read: !!range }) : got;
    const shown = every && range ? capRows(searched, id) : searched;
    return { text: await said(driver, session, got, notes.length ? `${notes.join("\n")}\n${shown}` : shown) };
  }

  /**
   * A query in a control with rows: its rows that hold it, among all of them (or among "rows"), read page by page
   * as a read of rows does. Undefined when the control has no rows (a dropdown, the menu bar): searched as a view.
   */
  async function searchControl(driver: Driver, id: string, a: ReadArgs, notes: string[]): Promise<{ text: string; view: string } | undefined> {
    const view = await driver.look({ compact: !a.full, id }).catch(() => undefined);
    if (view === undefined || !hasRows(view)) return undefined;
    let from = 0;
    let to = Number.MAX_SAFE_INTEGER;
    if (a.rows !== undefined) {
      const m = /^\s*(\d+)\s*(?:(?:-|to|\.\.|:)\s*(\d+))?\s*$/.exec(unquoted(a.rows.trim()));
      if (!m) throw new ActionError('"rows" is a range counted from 0, such as "120-180".');
      from = Number(m[1]);
      // "120" is row 120, as in a read of rows.
      to = m[2] === undefined ? from : Number(m[2]);
      if (to < from) [from, to] = [to, from];
    }
    const named = a.cols !== undefined ? readCols(a.cols) : undefined;
    const cols = allColumns(named) && !everyColumnReader(driver.info) ? undefined : named;
    // The screen's Position button, read only when rows are left and a term is on the key column (SAP-161).
    const position = async () => positionButton(await driver.look({ compact: false }));
    const r = await searchRows((f, t, c) => driver.look({ compact: !a.full, id, rows: { from: f, to: t }, ...(c?.length ? { cols: c } : {}) }), id, a.query ?? "", from, to, cols, { position });
    return { text: notes.length ? `${notes.join("\n")}\n${r.text}` : r.text, view };
  }

  /** Help answers kept per session, screen and control (SAP-24: SAP's documentation does not change under the agent; a session keeps its logon language). */
  const helpKept = new Map<string, string>();
  const HELP_KEPT_MAX = 200;

  /**
   * SAP's F1 help of `field`, or a report's documentation without one (core/help.ts), on SAP GUI by scripting and
   * Web GUI. Each step (the cursor, F1, Technical Information, the closing) goes through the guard as an action of
   * sap_act does: normalised, judged by the surface and decide on the screen as it is, refused as it would be. A step
   * rated a write is never sent, writes on or off: help is a read (sap_look is marked read-only). Steps are written in
   * the ledger (the driver's) and shown in the side panel; they are not the agent's actions, so neither its history nor
   * a recording keeps them. The windows' views are masked before their text is taken (SAP_MASK_FIELDS).
   */
  async function help(at: string | undefined, field: string | undefined): Promise<CallToolResult> {
    const { driver, info } = await attach(at);
    if (info.surface !== "webgui" && !(info.surface === "sapgui" && info.method !== "diag"))
      return fail(`help works on SAP GUI (scripting) and Web GUI screens; this is a ${info.surface === "sapgui" ? "SAP GUI session read by the network reader (SAP_GUI_METHOD=diag)" : info.surface === "fiori" ? "Fiori" : "Web Dynpro"} session.`);
    // Kept by the control's whole id on this screen of this session, and only where its help is its own (core/help.ts keptControl).
    const whole = await driver.look({ compact: false });
    const here = parseScreen(whole);
    const control = field === undefined ? "" : keptControl(whole, field);
    const keepable = control !== undefined;
    const key = [info.id, info.system, info.client, info.user, here.transaction, here.program, here.screen, control ?? ""].join("|");
    const kept = keepable ? helpKept.get(key) : undefined;
    if (kept !== undefined) return text(`${kept}\n(kept from an earlier ask on this system: nothing sent)`);
    const steps: HelpSteps = {
      full: async () => {
        const v = await driver.look({ compact: false });
        return masked.on ? masked.text(v) : v;
      },
      step: async (raw) => {
        const why = (e: unknown) => messageOf(e).split("\n")[0] ?? "";
        // Once the act ran, anything that fails after it failed with the step in SAP's hands.
        let acted = false;
        try {
          const action = normalizeAction(raw);
          const j = await judge(at, action, false, undefined, true);
          if ("refused" in j) {
            refusedOn(j.driver, action, String(j.refused));
            return { why: `Refused: ${j.refused}` };
          }
          if ("unsettled" in j && j.unsettled) return { why: `Not run: ${unsettledText(j.unsettled.why, "it", "ask again")}` };
          const { driver: d, info: on, assessment, verdict, screen } = j;
          // Help is a read: a step rated a write is not sent, whatever SAP_WRITE allows.
          const refused = !verdict.run ? verdict.refused : assessment.risk === "commit" ? `help sends no step that may write (${assessment.reason})` : undefined;
          if (refused) {
            tell(on, action, "refused", undefined, assessment.risk);
            refusedOn(d, action, refused, assessment.risk);
            return { why: `Refused: ${refused}` };
          }
          const acting = asJudged(j.action, assessment);
          try {
            await actAsJudged(d, acting, screen ?? "");
          } catch (e) {
            // NotRun: the screen moved before the act, nothing was sent. Any other error of the act may have reached SAP.
            return { why: why(e), sent: !(e instanceof NotRun) };
          }
          acted = true;
          tell(on, acting, "ran");
          if (stillWorking(await settled(d))) return { why: `SAP was still working on it after ${Math.round(busyWaitMs / 1000)} s`, sent: true };
          return undefined;
        } catch (e) {
          return { why: why(e), ...(acted ? { sent: true } : {}) };
        }
      },
      wait: (ms) => new Promise((r) => setTimeout(r, ms)),
      // SAP GUI sends a key to the session's active window, which need not be the one in front (an amodal window).
      ...(driver.activeWindow ? { front: driver.activeWindow.bind(driver) } : {}),
      // SAP GUI's windows outside the session (the Performance Assistant): the help names the one its step opened, and
      // closes it again with its x's Windows message (WM_SYSCOMMAND SC_CLOSE), not a step through the guard. The x
      // raises the window's close event in the ABAP program that owns it: of the Performance Assistant SAP's help, which
      // writes nothing and hides it. Only a window with its title is closed (core/help.ts, and the host checks it too);
      // any other, whose program is the application's, is named and left open.
      ...(driver.outsideWindows ? { outside: driver.outsideWindows.bind(driver) } : {}),
      ...(driver.closeOutside ? { closeOutside: driver.closeOutside.bind(driver) } : {}),
    };
    const r = field === undefined ? await screenHelp(steps) : await fieldHelp(steps, field);
    if (!r.closed) {
      // Something the help opened is still in front: the agent sees the screen as it is, and acts on it first.
      const now = await driver.look({ compact: true }).catch(() => undefined);
      return fail(now === undefined ? r.text : await said(driver, info.id, now, `${r.text}\n\n${views.present(info.id, now, true)}`));
    }
    if (r.keep && keepable) {
      if (helpKept.size >= HELP_KEPT_MAX) helpKept.delete(helpKept.keys().next().value as string);
      helpKept.set(key, r.text);
    }
    return text(r.text);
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
   * The write setting, said once, before anything else of the first answer that is not an error (SAP-165): the
   * agent knows before the work whether a save will run or be left for the user, also in a client that does not
   * show the instructions (only with `sayWrites`). SAP_WRITE=confirm, removed and read as off (core/guard.ts
   * CONFIRM_REMOVED), says so in its place, always (stdio.ts also says it in the server's log).
   */
  let noticed = false;
  function settingNotice(r: CallToolResult): CallToolResult {
    if (noticed || r.isError || (!sayWrites && !policy.confirmRemoved)) return r;
    const first = r.content[0];
    if (first?.type !== "text") return r;
    noticed = true;
    const method = sayWrites ? methodLine(policy, surfaces) : undefined;
    return { ...r, content: [{ ...first, text: `${writesLine(policy)}\n${method ? `${method}\n` : ""}${first.text}` }, ...r.content.slice(1)] };
  }

  /**
   * Where the time of an action went, when asked for (SAP_TIMINGS=on, or "timing":true in the action):
   * a line after the note. `marks` are the times the phases ended, from the start of the call.
   */
  const timingsOn = /^(on|true|1)$/i.test(process.env.SAP_TIMINGS ?? "");
  function timed(note: string, d: Driver, wanted: boolean, t0: number, phases: [string, number][]): string {
    if (!wanted) return note;
    const total = Date.now() - t0;
    const driver = d.timing?.(t0);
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

  /** A note put first in an answer's text. */
  function noteFirst(r: CallToolResult, note: string): CallToolResult {
    const first = r.content[0];
    if (first?.type !== "text") return r;
    return { ...r, content: [{ ...first, text: `${note}\n${first.text}` }, ...r.content.slice(1)] };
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

  /** `agent`: the CLI agent whose active session the new one becomes (ServerOptions `agents`); undefined: the shared one. */
  async function openSession(d: Driver, action: NormalizedAction, risk?: string, agent?: string): Promise<CallToolResult> {
    const source = d.info;
    const logon = desktopLogon(source);
    if (source.surface === "sapgui" && !logon) return fail("Cannot identify this SAP GUI logon. List sessions with sap_sessions.");
    const release = logon ? await lockDesktopOpen() : undefined;
    /** What the okcode did, once it was sent. */
    let ran: string | undefined;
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
      ran = done;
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
            registry.use(child.id, agent);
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
    } catch (e) {
      if (ran === undefined) throw e;
      // It was sent: another /o would open one more session.
      return withData(
        fail(`${ran}\nIt ran, but what it opened could not be read (${reasonOf(e)}). A new session may be open: list sap_sessions before you send it again. Source: ${source.id}.`),
        data(() => ({ ran: 1, total: 1, screen: {}, sessionOpen: { source: source.id, outcome: "needs_attention" } })),
      );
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
  async function thenActions(source: string, child: string, transaction: string, opened: CallToolResult, steps: unknown[] | { tables: ReadTable[]; since: number }, whole: boolean, call?: CallContext): Promise<CallToolResult> {
    // A readTable beside newSession (0.9.0 final check: 6 calls refused) reads in the new session, the agent's screen kept.
    const read = !Array.isArray(steps);
    const b = read ? await serial(child, "readTable", (at) => runReadTables(batch, at, steps.tables, steps.since)) : await runBatch(child, steps, whole, call);
    const head = `New session "${child}" opened at ${transaction}; the one before is "${source}". Pass the id on each call. ${read ? "readTable ran" : "The actions ran"} in the new session:`;
    const body = b.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    const sessionOpen = (opened.structuredContent as { sessionOpen?: unknown } | undefined)?.sessionOpen;
    return { ...b, content: [{ type: "text", text: `${head}\n${body}` }], ...(b.structuredContent || sessionOpen ? { structuredContent: { ...b.structuredContent, ...(sessionOpen ? { sessionOpen } : {}) } } : {}) };
  }

  async function openRequestedSession(ref: string | undefined, transaction: string, steps?: unknown[] | { tables: ReadTable[]; since: number }, whole = false, call?: CallContext): Promise<CallToolResult> {
    const source = await targetOf(ref);
    // A Fiori tab opens no second session (M5, 2026-12-22: 6 calls; after it an agent left a page with its input for
    // another app, twice). What works in this tab, said plainly.
    if (source.surface === "fiori")
      return fail(`No second session opens from a Fiori tab. {"do":"open","app":"${transaction}"} opens it in this tab, and Back returns; leaving a page with input loses that input. Nothing ran.`);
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
        if (!current) return recover(`/n${transaction} was sent, but the new tab could not be read after it, so its logon is not verified.`, result.structuredContent);
        if (!sameWebGuiLogon(tab.logon, current.info)) return recover(changedTab);
        if (currentTcode(current.info) !== transaction)
          return recover(`Could not verify ${transaction}.\n${body}\n`);
        registry.use(child, agentOf(call));
        const opened = withData(text(`${ids} Opened ${transaction}. Pass the intended ID on each call.\n${body}`),
          data(() => ({ ...result.structuredContent, sessionOpen: { source: source.id, child, outcome: "opened" } })));
        return steps ? thenActions(source.id, child, transaction, opened, steps, whole, call) : opened;
      }
    }
    openedFrom.delete(source.id);
    const r = withAnyData(await run(source.id, { do: "okcode", value: "/o" + transaction }, true, undefined, agentOf(call)));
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
   * An action's answer for the screen `v`, with every row of the report's list the action led to
   * (core/report-rows.ts): the read sap_look makes, made here, so that the agent does not spend its next turn on it.
   * `present` writes the answer's screen from a view and counts that view as given (views.acted).
   * `led`: the call's last action ran, sent the screen to SAP, led to another screen, was no write, and its step is
   * over. After a write the server sends SAP nothing on its own, after input not yet sent no scroll (a request to
   * SAP) is made, and a screen SAP may still be working on is left alone.
   * A list is read into an answer once: the same lines on show again (Back from a line's document) stay as the
   * screen has them.
   *
   * A read whose rows do not go into the answer (it failed, it holds no row, it is too long: REPORT_CHARS) may have
   * left the list scrolled: it puts the list back only at its end. So the screen is read again, and when it is not
   * `v` any more the answer is that screen (`view`), with `note` saying why: the rows an answer names are the rows
   * "row" in the next action takes (SAP GUI counts them on the screen). Review of #342: a read that timed out at
   * its third scroll left the answer naming rows of the list's top, and "row" 4 was the line 13 further down.
   */
  async function reportRows(d: Driver, v: string, led: boolean, present: (view: string) => string): Promise<{ shown: string; view: string; note?: string }> {
    const shown = present(v);
    const r = led ? reportRead(shown) : undefined;
    if (!r) return { shown, view: v };
    const session = d.info.id;
    const onShow = listOnShow(shown, r.id);
    if (reportShown.get(session) === onShow) return { shown, view: v };
    // Read once, also when its rows do not go into the answer.
    reportShown.set(session, onShow);
    // What the line above the screen says when that screen is no longer `v`: the read failed, or its rows did not go in.
    let unread = `(The server's read of all rows of the list ${r.id} is not in this answer.`;
    try {
      const merged = withReportRows(shown, r.id, await d.look({ compact: true, id: r.id, rows: { from: r.from, to: r.to } }));
      if (merged) return { shown: merged, view: v };
    } catch (e) {
      unread = `(The server's read of all rows of the list ${r.id} did not finish: ${messageOf(e).split("\n")[0]?.replace(/[.\s]+$/, "") ?? ""}.`;
    }
    let now: string;
    try {
      now = await d.look({ compact: true, fresh: true });
    } catch (e) {
      // Nothing says where the list stands now: no row is named, and the agent looks before it acts.
      views.withdraw(session);
      return { shown: `(the screen could not be read: ${messageOf(e).split("\n")[0]})`, view: v, note: `${unread} The list may be scrolled now: look at the screen (sap_look) before you act on a row.)` };
    }
    if (now === v) return { shown, view: v };
    views.withdraw(session);
    return { shown: present(now), view: now, note: `${unread} The screen below was read after it and is as it is now: act on the rows it shows.)` };
  }

  /**
   * Acts, once the screen is read again without waiting and is still the view the action was judged on (`judged`, the
   * compact view; batch.ts `sinceJudged`): the recorder's read before it waits for SAP, and SAP may move on in that time.
   */
  async function actAsJudged(d: Driver, action: NormalizedAction, judged: string, recalled?: Recalled): Promise<string> {
    // Read whole, never a read before it (LookOptions.fresh): a tick or a button changed since the judge's read refuses.
    if (!recalled) {
      const now = await d.look({ compact: true, fresh: true });
      const moved = sinceJudged(judged, now);
      if (moved) throw new NotRun(moved.why, moved.text, now);
      return d.act(action);
    }
    // Judged on a read from before this call (Driver.recall): the screen read now must be that read, control for
    // control (the driver compares the reads, also the focus, which no view says), and its view the one judged. A
    // screen that is not sends nothing, and the action is judged again on a read of its own; one that cannot be read
    // fails as the judge's own read would.
    const now = await d.look({ compact: true, fresh: true, recalled }).catch((e: unknown) => {
      throw new JudgeAgain(e instanceof NotAsRecalled ? undefined : e);
    });
    if (sinceJudged(judged, now)) throw new JudgeAgain();
    return d.act(action);
  }

  /** Runs an action that passed the guard on the screen `judged` (the compact view), then checks where it led. */
  async function perform(d: Driver, action: NormalizedAction, judged: string, whole = false, risk?: string, clock?: { t0: number; judged: number; wanted: boolean }, expectedLogon?: SessionInfo, wrote?: unknown, named = false, recalled?: Recalled, agent?: string, draft = false): Promise<CallToolResult> {
    const session = d.info.id;
    const a0 = Date.now();
    // "/oVA03" opens the transaction in a new session (SAP GUI: a window; Web GUI: a browser window): follow it there.
    const opens = action.do === "okcode" && typeof action.value === "string" && /^\/o\S/i.test(action.value) && (d.info.surface === "sapgui" || d.info.surface === "webgui");
    // It is sent with no check of the screen right before it: never on a read from before the call.
    if (opens && recalled) throw new JudgeAgain();
    if (opens) return openSession(d, action, risk, agent);
    // While a recording is on, an action that works becomes a step of it.
    const execute = async () => {
      if (expectedLogon && !sameWebGuiLogon(expectedLogon, await d.refresh())) throw new ActionError(changedTab);
      return actAsJudged(d, action, judged, recalled);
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
    let lost: unknown;
    const after = await d.refresh().catch((e: unknown) => {
      lost = e;
      return undefined;
    });
    if (expectedLogon && after && !sameWebGuiLogon(expectedLogon, after)) {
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
    // A new tab whose logon could not be read is not verified, whatever its screen says.
    const read = expectedLogon && !after ? { error: lost } : await readAfter(() => d.look({ compact: true }), lost);
    if ("error" in read) {
      // The action ran: no failure (failedOn), whose answer would have the agent send it again.
      const why = unreadAfter(read.error, risk === "commit" || draft);
      actShown.delete(session);
      const msg = `${done}\n${why[0]?.toUpperCase()}${why.slice(1)}.${line}`;
      // In a new tab the logon is checked on this screen (openRequestedSession): not opened as asked.
      return withData(expectedLogon ? fail(msg) : text(msg), data((): ActOutput => ({ ran: 1, total: 1, stopped: { why: "unread", text: why }, screen: {} })));
    }
    const first = read.view;
    const sent = submits(action, d.stayedInPage?.() === true);
    // A report's list the action led to, whole (reportRows): not after a write, nor after a step SAP says saved (its read
    // could hide that message, SAP-256), nor when the screen is the one judged, nor when the action's own note says its
    // step may not be over.
    const [was, now] = judged === "" ? [undefined, undefined] : [parseScreen(judged), parseScreen(first)];
    const led = sent && risk !== undefined && risk !== "commit" && !!was && !!now && !mayGoOn(note) && !samePlace(was, now) && !savedMessage(was.status, now.status);
    // SAP was not on the agent's last view when the action ran: the answer is whole, and says so (SAP-258).
    const away = was ? changedSinceSeen(views.lastComplete(session), was, "this action ran", views.leftBy(session)) : undefined;
    // `v`: the screen the answer is of, which is another one when a read of the list's rows failed and left it scrolled.
    const { shown, view: v, note: unread } = await reportRows(d, first, led, (view) => withStatus(views.acted(session, view, whole || away !== undefined), view, sent));
    const n = clock ? timed(done, d, clock.wanted, clock.t0, [["judge", clock.judged], ["act", acted - a0], ["answer", Date.now() - acted]]) : done;
    const top = statusTop(shown, v);
    entry.outcome = screenOf(v);
    actShown.set(session, fingerprint(v));
    // What the agent would look for next: the rows a scroll brought into view, the table cell a set wrote (core/reads.ts).
    // A tab that did not open, what a popup an okcode raised says, how to close the value help an f4 left open (core/reads.ts).
    const add = action.do === "scroll" ? scrollAddition(shortNote(note), v, shown) : action.do === "set" ? cellReadBack(action, v, shown) : tabReadBack(action, v) || okcodePopup(action, judged, v) || startScreenNote(action, judged, v) || valueHelpNote(action, judged, v);
    const more = add ? (add.includes("\n") ? `\n${add}` : ` (${add})`) : "";
    return withData(text(await said(d, session, v, `${n}${more}${away ? `\n${away}` : ""}${top ? `\n${top}` : ""}${unread ? `\n${unread}` : ""}${line}\n\n${shown}`)), data(() => ranOn(v)));
  }

  /**
   * The session as it is now, and what the guard says about this action on it. A look-ahead (`goesOnAfter`) keeps no record.
   * With `settle`, the action is judged once SAP is done with a step sent before it, on the screen it will act on (`screen`,
   * the compact view): a screen read while SAP works is the one from before that step, and judged on it a key could pass as
   * Execute and run as Post. Nothing may wait for SAP between this judgement and the act: `actAsJudged` reads the screen again right before it (on Fiori,
   * the read it was judged on when nothing on the page changed since: FioriDriver.look).
   * `unsettled`: nothing was judged, and the agent is shown that screen first: SAP was still working when the wait was over
   * ("busy"), or SAP's answer to that step was lost and the look took the last screen read as the state ("lost", DIAG).
   * `recall` (with `settle`; SAP GUI scripting, where a read walks every control over COM): the action is judged first on
   * the screen read before the call, with no new read (Driver.recall), and that judgement is the answer only when the
   * guard lets the action run: `recalled` then names the read, and `actAsJudged` sends the action only once the screen,
   * read whole right before it, is that very read. Every other outcome is judged on a new read, as without `recall`.
   */
  async function judge(ref: string | undefined, asked: NormalizedAction, lookAhead = false, expectedLogon?: SessionInfo, settle = false, recall = false): Promise<Judged> {
    let { driver, info } = await attach(ref);
    // What is sent for what the agent asked, on this session's screen ("/nSMEN" in a transaction goes as "/n"): judged, then acted on.
    let action = homeOkcode(asked, info);
    // What refuses the action on this session, whatever its screen.
    const refusal = (action: NormalizedAction, facts: SessionInfo, assessed?: Assessment): string | undefined => {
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
      // Web GUI opens a Web Dynpro application in a new tab (SAP-139).
      if (action.do === "open" && facts.surface !== "fiori" && facts.surface !== "webdynpro" && !(facts.surface === "webgui" && opensWdaInWebgui(action)))
        throw new ActionError('open works in a Fiori launchpad or Web Dynpro tab only (sap_sessions lists the tabs). On an SAP GUI or Web GUI screen, open a transaction with {"do":"okcode","value":"/n<transaction>"}.');
      return undefined;
    };
    /**
     * What the guard says about `action` on `screen` (the compact view it acts on; undefined: the driver reads). `quiet`:
     * nothing is kept of a refusal. `recalled`: `screen` is a read from before the call, and the driver judges on that read.
     */
    const rate = async (action: NormalizedAction, screen: string | undefined, quiet: boolean, recalled?: Recalled): Promise<Judged> => {
      if (screen !== undefined) action = homeOkcode(asked, info, screen);
      // A tree action without an id acts on the screen's only tree: named here, so the guard judges that tree.
      action = await namedTree(action, driver, screen);
      // A press on a control's toolbar with the button named in "button", "value" or "key": that button, judged and pressed.
      action = await namedToolbarButton(action, driver, info.surface, screen);
      // The policy on this session as just read: writes are off on a system SAP_WRITE_SYSTEMS does not name.
      const onSession = policyOn(policy, info);
      const assessment = await driver.assess(action, { writes: onSession.write, ...(recalled ? { recalled } : {}) });
      const stays = refusal(action, info, assessment);
      if (stays) return { driver, info, refused: stays, screen };
      const verdict = decide(onSession, action, assessment, writeRefused.has(info.id), info.surface === "fiori" || info.surface === "webdynpro" ? info.surface : false, userSees(info, headless));
      // A look-ahead refuses nothing to the agent: the first refusal it sees stays the long one.
      if (!quiet && !verdict.run && "refused" in verdict && verdict.refused.startsWith("this action may write")) writeRefused.add(info.id);
      return { driver, info, assessment, verdict, screen, action, ...(recalled ? { recalled } : {}) };
    };
    let refused = refusal(action, info);
    if (refused) return { driver, info, refused, screen: undefined };
    let screen: string | undefined;
    if (settle) {
      // The screen read before this call, when no step was sent since and SAP GUI says that screen still (Driver.recall):
      // judged with no new read. Only a verdict that lets the action run is taken from it, and the action is sent only
      // if the read right before it finds that very screen (actAsJudged). A refusal, a failure, a screen SAP is still
      // working on: judged below on a read of its own, as if nothing had been recalled.
      const recalled = recall ? driver.recall?.() : undefined;
      if (recalled && !stillWorking(recalled.view) && !lostAnswer(recalled.view)) {
        const first = await rate(action, recalled.view, true, recalled).catch(() => undefined);
        if (first?.verdict?.run) return first;
      }
      screen = await driver.look({ compact: true });
      const waited = stillWorking(screen);
      if (waited) screen = await settled(driver, screen);
      if (stillWorking(screen)) return { driver, info, unsettled: { why: "busy" as const, screen } };
      if (lostAnswer(screen)) return { driver, info, unsettled: { why: "lost" as const, screen } };
      if (waited) {
        // That step may have led to another transaction or logon: the session's facts are read and checked again.
        ({ driver, info } = await attach(ref));
        action = homeOkcode(asked, info);
        refused = refusal(action, info);
        if (refused) return { driver, info, refused, screen };
      }
    }
    return rate(action, screen, lookAhead);
  }

  /**
   * An action that could not run, said with where the session is now when
   * that is not what the agent last saw: an id from an earlier screen fails
   * here, and the agent gets the screen it is really on in the same answer.
   */
  async function failedOn(ref: string | undefined, e: unknown): Promise<CallToolResult> {
    let message = withLogon(withNextStep(messageOf(e)));
    // A list asked for (an open by words several apps' titles have), or SAP's message page where an open's object was
    // asked for (ObjectNotShown, nothing after it in this call): the answer, not a failure.
    const answer = e instanceof AppsListed || e instanceof ObjectNotShown ? text : fail;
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
      if (same) return answer(`${message}\nThe screen is as you last saw it: ${here}`);
      return answer(await said(driver, info.id, now, `${message}\n${last === undefined ? "The screen is:" : "The screen is not as you last saw it:"}\n\n${views.present(info.id, now)}`));
    } catch {
      return answer(message);
    }
  }

  /** `agent`: a CLI agent's, whose active session a "/o" moves (openSession). */
  async function run(ref: string | undefined, input: unknown, whole = false, expectedLogon?: SessionInfo, agent?: string): Promise<CallToolResult> {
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
      /**
       * The action, judged and run. `recall`: judged first on the screen read before this call (judge). Undefined only
       * then: that read is not the screen any more, nothing was sent, and the action is judged on a read of its own.
       */
      const once = async (recall: boolean): Promise<CallToolResult | undefined> => {
        let j: Awaited<ReturnType<typeof judge>>;
        try {
          // Judged once SAP is done with a step sent before it: on the screen it acts on (see judge).
          j = await judge(at, action, false, expectedLogon, true, recall);
        } catch (e) {
          return withTurn(await failedOn(at, e), turn);
        }
        if ("refused" in j) {
          refusedOn(j.driver, action, String(j.refused));
          return withTurn(fail(`Refused: ${j.refused}`), turn);
        }
        if ("unsettled" in j && j.unsettled) return withTurn(fail(`Not run: ${unsettledText(j.unsettled.why, "this action", "send it again")}.\n\n${views.present(j.info.id, j.unsettled.screen)}`), turn);
        const { driver, info, assessment, verdict, screen, recalled } = j;
        // A write goes only to the screen the agent was last shown (staleWrite); before any first view there is nothing to compare.
        const seen = assessment.risk === "commit" && !("refused" in verdict) ? views.last(info.id) : undefined;
        if (seen !== undefined) {
          const now = screen ?? (await settled(driver));
          const stale = staleWrite(parseScreen(seen), parseScreen(now));
          // Said of the screen as it is, never of a read from before the call.
          if (stale && recalled) return undefined;
          if (stale) return withTurn(fail(`Not run: ${stale}.\n\n${views.present(info.id, now, true)}`), turn);
        }
        const elsewhere = verdict.run ? placeMoved(views.lastComplete(info.id), screen, asJudged(j.action, assessment).id) : undefined;
        if (elsewhere && recalled) return undefined;
        if (elsewhere) return withTurn(fail(`Not run: ${elsewhere}.\n\n${views.present(info.id, screen ?? "", true)}`), turn);
        if (verdict.run) {
          // An id written nearly right: the act goes to the control the guard judged (asJudged).
          const acting = asJudged(j.action, assessment);
          const label = labelOn(views.lastComplete(info.id), acting.id);
          const r = await perform(driver, acting, screen ?? "", whole, assessment.risk, { t0: q0, judged: Date.now() - q0, wanted }, expectedLogon, action.id, assessment.named, recalled, agent, assessment.changesDraft).catch((e: unknown) =>
            // The read from before is not the screen: judged again. The screen could not be read: said as when the judge's read fails.
            e instanceof JudgeAgain ? (e.failed === undefined ? undefined : failedOn(at, e.failed)) : e instanceof NotRun ? fail(`Not run: ${e.message}.\n\n${views.present(info.id, e.view, true)}`) : expectedLogon ? fail(messageOf(e)) : failedOn(at, e),
          );
          if (!r) return undefined;
          if (!r.isError) tell(info, acting, "ran", label);
          return withTurn(r, turn);
        }
        tell(info, action, "refused", undefined, assessment.risk);
        refusedOn(driver, action, verdict.refused, assessment.risk);
        return withTurn(fail(`Refused: ${verdict.refused}`), turn);
      };
      // Without `recall` there is always an answer.
      return (await once(true)) ?? (await once(false)) ?? withTurn(fail("Not run: the screen could not be judged. Look at it (sap_look), then send the action again."), turn);
    });
  }

  /** The screen once SAP is done with the step before it (at most busyWaitMs, 15 s by default), as the compact view. `first`: a view just read. */
  async function settled(d: Driver, first?: string): Promise<string> {
    const until = Date.now() + busyWaitMs;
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

  /** What the batch runner (batch-runner.ts) reads and calls of this server. */
  const batch: BatchContext = { policy, views, recorder, queue, attach, part, judge, failedOn, current, laneOf, withTurn, withLogon, tell, runWithHistory, actAsJudged, reportRows, leave, settled, unsettledText, said, refusedBefore, codeLine, data, asWritten, youWrote, actShown, fingerprint, timings: timingsOn, now: clock };
  const batchRefusal = (ref: string | undefined, input: unknown) => batchRefusalIn(batch, ref, input);
  const runBatch = (ref: string | undefined, input: unknown, whole = false, call?: CallContext, first = 1) => runBatchIn(batch, ref, input, whole, call, first);

  server.registerTool(
    "sap_act",
    {
      title: "Act on the SAP screen",
      description: `Use to enter values, press buttons or keys, or open a transaction or app. Returns the resulting screen or what changed: act on the answer; do not call sap_look. ${policy.write === "off" ? "Actions that may write are refused." : policy.writeSystems?.length ? `Actions that may write run only on ${policy.writeSystems.join(", ")}.` : "Actions that may write run."}`,
      // Loose: "action":{...}, the older shape of one action, still works (clients and recordings that send it), and so do "timing" and other keys an action passes on.
      inputSchema: z
        .object({
          ...actionFields,
          do: actionFields.do.optional(),
          actions: z.array(stepSchema).optional().describe(`Up to ${MAX_BATCH} ordered steps. Put each action’s fields inside its step, e.g. [{"do":"set","id":"<field>","value":"0042"},{"do":"key","key":"Enter"}]. Stops on failure, refusal, an unexpected screen, popup or SAP status, or after a write. A step {"do":"look","id":...,"rows":...} reads as sap_look.`),
          newSession: z.string().regex(/^(?:\/[a-z0-9_]+\/)?[a-z0-9_.]+$/i).optional().describe("Transaction to open in a second session of the same SAP GUI or Web GUI logon, e.g. VA03. With actions, they run in the new session."),
          session,
          full: z.boolean().optional().describe("The full screen. A diff: ~ changed, + added, - removed, = unchanged."),
        })
        .passthrough(),
      ...(structured ? { outputSchema: actOutput } : {}),
      // A closed SAP system, not the open web: openWorldHint is false on every tool.
      annotations: { readOnlyHint: false, destructiveHint: mayDestroy(policy), openWorldHint: false },
      // Claude Code loads MCP tools on demand; the two every task needs are there from the start.
      _meta: ALWAYS_LOAD,
    },
    (input, extra) =>
      watched(() => answer(async () => {
        const { actions, action, session: raw, full } = input as { actions?: unknown; action?: unknown; session?: string; full?: boolean };
        // When the call came: several readTables start none that would take it past their time budget (read-table.ts).
        const since = clock();
        if (input.newSession !== undefined) {
          // A readTable beside it, at the top level or alone in "actions": read in the new session (read-table.ts).
          const top = Object.fromEntries(Object.entries(input).filter(([k, v]) => !["newSession", "session", "full", "actions"].includes(k) && v !== undefined));
          const rt = isReadTable(top) && actions === undefined ? { reads: [top] } : readTableCall(top, actions);
          if (rt && "refuse" in rt) return fail(rt.refuse);
          if (rt) {
            const list = tablesOf(rt.reads);
            if (typeof list === "string") return fail(list);
            return openRequestedSession(raw, input.newSession.toUpperCase(), { tables: list, since }, full === true, extra);
          }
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
        return act(raw, input, actions, action, full, extra, since);
      })).then(settingNotice),
  );

  /**
   * "app" sent to sap_act: "open" when open opens it in the session (a launchpad intent in a Fiori tab, a Web Dynpro
   * app in a Web Dynpro tab), "here" when it is the app on screen already, undefined when it names no app open opens
   * there (a surface's name). A transaction code in SAP GUI or Web GUI is "okcode" (okcode /n opens it), or
   * "okcode here" when it is the transaction on screen; anything else there "no transaction". In a Fiori tab a
   * transaction code in capitals is "open alone": opened only when sent alone or with "do":"open", as in SAP GUI.
   * Read in the session's turn, from fresh facts.
   */
  async function appIn(ref: string | undefined, app: string, seen: { surface?: string; transaction?: string } = {}): Promise<"open" | "open alone" | "here" | "okcode" | "okcode here" | "no transaction" | undefined> {
    const name = app.trim();
    if (!name) return undefined;
    try {
      const lane = await laneOf(ref);
      const info = await queue.run(lane, "read the session", async () => (await attach(lane)).info);
      seen.surface = info.surface;
      if (info.transaction !== undefined) seen.transaction = info.transaction;
      // A Web Dynpro app's address: opened in a launchpad tab (Shell-startWDA) or a Web Dynpro tab; one that cannot be is refused by open.
      const wda = (info.surface === "fiori" || info.surface === "webdynpro") && wdaOfAddress(name);
      if (wda) return "app" in wda && wda.app === (info.surface === "fiori" ? info.wda : info.transaction)?.toUpperCase() ? "here" : "open";
      if (info.surface === "fiori") {
        const intent = intentOf(name);
        // A transaction code (field test 2026-12-13: {"app":"MMBE"}): open finds the tile or Shell-startGUI that starts
        // it; the transaction the launchpad's Web GUI runs already is the app on screen.
        if (!intent) {
          // A Web Dynpro application's name too ("/SCMTMS/FRE_ORDER"): the one the launchpad runs already is on screen.
          const code = writtenTransactionOf(name) ?? writtenWdaNameOf(name);
          return code ? (sameTransaction(code, info.gui) || code.toUpperCase() === info.wda?.toUpperCase() ? "here" : "open alone") : undefined;
        }
        // The session names the app by its bare intent, whatever page of it shows ("#Customer-manage&/C_Customer(1)").
        return intent.slice(1) === info.transaction ? "here" : "open";
      }
      if (info.surface === "webdynpro" && WDA_NAME.test(name)) return name.toUpperCase() === info.transaction?.toUpperCase() ? "here" : "open";
      if (info.surface === "sapgui" || info.surface === "webgui") {
        const code = transactionOf(name);
        // As the guard reads the screen: "VA02 (start)" is VA02, and SMEN is the Easy Access that reports SESSION_MANAGER.
        if (code) return sameTransaction(code, info.transaction) ? "okcode here" : "okcode";
        // Web GUI: a Web Dynpro application's name or address, opened in a new tab (SAP-139).
        if (info.surface === "webgui" && opensWdaInWebgui({ do: "open", app: name })) return "open alone";
        return "no transaction";
      }
    } catch {
      /* the action that follows says what is wrong with the session */
    }
    return undefined;
  }

  /**
   * A batch step {"do":"open","app":"CS03"} in SAP GUI or Web GUI: the okcode that opens the transaction (its "expect"
   * and "show" kept), before the batch is judged, so the guard judges the okcode that runs. Any other step as sent.
   */
  async function opensAsOkcode(ref: string | undefined, actions: unknown): Promise<unknown> {
    const opens = (step: unknown): step is Record<string, unknown> =>
      !!step && typeof step === "object" && !Array.isArray(step) && (step as Record<string, unknown>).do === "open" && typeof (step as Record<string, unknown>).app === "string" &&
      Object.keys(step).every((k) => ["do", "app", "expect", "show"].includes(k)) && transactionOf(oneSlashName(String((step as Record<string, unknown>).app))) !== undefined;
    if (!Array.isArray(actions) || !actions.some(opens)) return actions;
    let surface: string | undefined;
    try {
      const lane = await laneOf(ref);
      surface = (await queue.run(lane, "read the session", async () => (await attach(lane)).info)).surface;
    } catch {
      return actions; // the batch says what is wrong with the session
    }
    if (surface !== "sapgui" && surface !== "webgui") return actions;
    return actions.map((step) => {
      if (!opens(step)) return step;
      const { app, do: _d, ...keep } = step;
      return { do: "okcode", value: `/n${transactionOf(oneSlashName(String(app)))}`, ...keep };
    });
  }

  /** sap_act, once the session reference is settled. */
  async function act(ref: string | undefined, input: Record<string, unknown>, actions: unknown, action: unknown, full: boolean | undefined, call?: CallContext, since = clock()): Promise<CallToolResult> {
    // The action's fields at the top level, as the schema lists them; anything but the call's own keys goes with them.
    let flat = Object.fromEntries(Object.entries(input).filter(([k, v]) => !CALL_KEYS.has(k) && v !== undefined));
    // A readTable in "actions" (0.9.0 final check: 34 calls refused): alone, it runs as one sent at the top level, with
    // what the top level adds; several run one after another; one among other steps says the exact calls (read-table.ts).
    const rt = action === undefined ? readTableCall(flat, actions) : undefined;
    if (rt && "refuse" in rt) return fail(rt.refuse);
    if (rt && rt.reads.length > 1) {
      const list = tablesOf(rt.reads);
      if (typeof list === "string") return fail(list);
      return withAnyData(await serial(ref, "readTable", (at) => runReadTables(batch, at, list, since)));
    }
    if (rt) {
      flat = rt.reads[0] as Record<string, unknown>;
      actions = undefined;
    }
    // "/S_EPM_FPM_PO": the application's name, as open reads it (SAP-160).
    if (typeof flat.app === "string") flat.app = oneSlashName(flat.app);
    // "app" with no "do", with a look, or beside "actions": open it first (bench 2026-12-06: {app, actions:[look]} answered
    // the Home page, and {app} alone a list of verbs). Only where open opens it: a launchpad intent in a Fiori tab, a
    // Web Dynpro app in a Web Dynpro tab. Elsewhere "app" echoes the screen ("SMEN" in Web GUI) and the rule below drops
    // it. The app on screen is not opened again: an echo inside it would leave its object or draft page.
    // The session as appIn read it: its surface, and the transaction before an okcode that opens "app" (wdaAfterOkcode).
    const seen: { surface?: string; transaction?: string } = {};
    let where = typeof flat.app === "string" && action === undefined && (flat.do === undefined || flat.do === "open" || isLook({ do: flat.do }) || actions === undefined) ? await appIn(ref, flat.app, seen) : undefined;
    // An "app" that nothing below opens is said in the answer (field test 2026-12-12, F15: {app, look} ran the look alone).
    const sentApp = typeof flat.app === "string" && flat.app.trim() ? flat.app.trim() : undefined;
    const onScreen = where === "here" || where === "okcode here";
    // On an SAP GUI screen an "app" beside other fields is an echo, dropped without a word: open there is an okcode that
    // leaves the transaction the agent is in (a parallel {"app":"SMEN","actions":[]} while in MIGO), or nothing at all.
    const gui = where === "okcode" || where === "okcode here" || where === "no transaction";
    let opensApp = false;
    /** The number of the first entry of "actions" in the answer: 0 when a top-level "okcode" was put before the agent's list. */
    let first = 1;
    // A name that may be a Web Dynpro application's too, opened as a transaction first (wdaAfterOkcode).
    let orWda: string | undefined;
    if (where === "open alone") {
      // A transaction code in a Fiori tab: opened alone or with "do":"open". Beside "actions" or a look it is an echo,
      // dropped as in SAP GUI: it must not leave the Web GUI transaction the agent moved on to and filled in.
      where = actions === undefined && (flat.do === undefined || flat.do === "open") ? "open" : undefined;
    }
    if (where === "no transaction") {
      // "app" alone that names no transaction on an SAP GUI screen (field test 2026-12-13: a task's id): said so, with
      // what opens one. Beside anything else it is an echo, dropped as before.
      const { app, show: _show, ...rest } = flat;
      if (actions === undefined && !Object.keys(rest).length) return fail(`"${String(app).slice(0, 60)}" is no transaction code: a transaction opens with {"do":"okcode","value":"/nVA03"}. Nothing ran.`);
      where = undefined;
    }
    if (where === "okcode" || where === "okcode here") {
      // A transaction code in SAP GUI or Web GUI (field test 2026-12-12: {"app":"CS03"} in 8 runs). Alone or with
      // "do":"open": the okcode that opens it, judged and run as if the agent had sent it; alone and on screen already:
      // the screen. Beside "actions", a look or any other field it stays an echo, dropped as before: a parallel
      // {"app":"SMEN","actions":[]} sent while the session was in MIGO must not leave MIGO.
      // "show" asks for the screen the answer shows anyway.
      const { app, do: d, ...all } = flat;
      const { show: _show, ...rest } = all;
      const code = transactionOf(String(app));
      const extra = Object.keys(rest);
      if (actions === undefined && (d === undefined || d === "open")) {
        if (!extra.length) {
          flat = code && (d === "open" || where === "okcode") ? { do: "okcode", value: `/n${code}` } : {};
          opensApp = true;
          if ("value" in flat) orWda = writtenWdaNameOf(String(app));
        }
        // Web GUI: a Web Dynpro application's name with its configuration is that application's, opened as sent.
        else if (seen.surface === "webgui" && extra.length === 1 && extra[0] === "config" && writtenWdaNameOf(String(app))) {
          flat = { do: "open", app, config: rest.config };
          opensApp = true;
        } else if (extra.every((k) => k === "expect" || k === "unseen"))
          return fail(`${extra.map((k) => `"${k}"`).join(" and ")} with "app" goes inside the okcode that opens ${code}: {"do":"okcode","value":"/n${code}",${extra.map((k) => `"${k}":...`).join(",")}}. Nothing ran.`);
        else return fail(`"app" opens nothing on an SAP GUI screen: open ${code} with {"do":"okcode","value":"/n${code}"} first, then send the other fields as their own action. Nothing ran.`);
      } else if (actions === undefined && isLook({ do: d })) flat = { do: d, ...all };
      where = undefined;
    }
    // A "key" with no "do" is open's: {app, key} opens that object, in the app on screen too (a second object of it).
    const opensKey = (flat.do === undefined || flat.do === "open") && flat.key !== undefined;
    if (where === "here" && flat.do !== "open" && !opensKey) {
      // Already in it: the call runs as if "app" were not sent ({app} alone: the screen). An open the agent sent still runs.
      const { app: _app, ...rest } = flat;
      flat = rest;
    } else if (where) {
      opensApp = true;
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
      // a fifth of batches on both surfaces): "expect" goes to the last action, "do":"look" and "show" (field test
      // 2026-12-12, 10 calls in 7 runs) ask for the screen the answer shows anyway, "app" names nothing. Any other
      // action field ("unseen" too: it lets a write run) is still refused.
      const { expect: e, show: _show, app: _app, do: d, ...rest } = flat;
      if (d === undefined || isLook({ do: d })) {
        // M5 (2026-12-22): "timeout" beside "actions" is the wait of every step that names none; "okcode" beside them
        // ({"okcode":"/nMM02","actions":[set, Enter]}) is the okcode run first, as step 0, judged as any step: the
        // answer numbers the agent's steps as its list does (review of #321).
        const { timeout, okcode, ...others } = rest;
        flat = others;
        if (Array.isArray(actions) && typeof timeout === "number") actions = actions.map((x) => (x && typeof x === "object" && !Array.isArray(x) && !isLook(x) && (x as Record<string, unknown>).timeout === undefined ? { ...x, timeout } : x));
        else if (timeout !== undefined) flat.timeout = timeout;
        if (Array.isArray(actions) && typeof okcode === "string" && okcode.trim()) {
          actions = [{ do: "okcode", value: okcode }, ...actions];
          first = 0;
        } else if (okcode !== undefined) flat.okcode = okcode;
        // {"do":"look","id":...} beside "actions": a read after them (only its read fields; anything else is still refused).
        const read = d !== undefined && Object.keys(flat).every((k) => ["id", "rows", "cols"].includes(k)) ? readArgsOf(flat) : undefined;
        if (read && Array.isArray(actions)) {
          actions = [...(actions as unknown[]), { do: "look", ...read }];
          flat = {};
        }
        const last = Array.isArray(actions) ? actions.at(-1) : undefined;
        if (e !== undefined && last && typeof last === "object" && !Array.isArray(last) && (last as Record<string, unknown>).expect === undefined)
          actions = [...(actions as unknown[]).slice(0, -1), { ...(last as Record<string, unknown>), expect: e }];
      } else if (Array.isArray(actions) && !actions.length) {
        // One action beside an empty "actions" (field test M5: 5 calls): that action.
        actions = undefined;
      } else if (Array.isArray(actions) && sameAction(flat, actions[0])) {
        // A copy of the first step at the top level (M5: 7 calls): the batch, which runs it once.
        flat = {};
      }
    }
    const dropped = sentApp !== undefined && !opensApp && !onScreen && !gui && (flat.do !== "open" || flat.app !== sentApp);
    const said = (r: CallToolResult): CallToolResult => (dropped ? noteFirst(r, `NOTE "app" ${JSON.stringify(sentApp.slice(0, 80))} was not opened here: to open it, send {"do":"open","app":${JSON.stringify(sentApp.slice(0, 80))}} alone.`) : r);
    const one = Object.keys(flat).length > 0;
    if (actions !== undefined && one && !("do" in flat)) return fail(`${Object.keys(flat).map((k) => `"${k}"`).join(", ")} next to "actions" belongs inside an action of "actions" (each step has its own, e.g. [{"do":"key","key":0,"expect":{"popup":true}}]). Nothing ran.`);
    if (actions !== undefined && (one || action !== undefined)) return fail('Send one action ("do" and its fields) or "actions", not both.');
    if (one && action !== undefined) return fail('Send the action\'s fields ("do", "id", ...) at the top level, not also inside "action".');
    if (actions !== undefined) {
      actions = await opensAsOkcode(ref, actions);
      return said(withAnyData(await runBatch(ref, actions, full === true, call, first), Array.isArray(actions) ? actions.slice(1 - first) : actions));
    }
    // {"do":"look"}: not an action; the screen. With "id", "rows", "cols" or "full": what sap_look with them answers.
    if (isLook(one ? flat : action)) {
      // "full" is a key of the call, not of the action: with a look it asks for the full view.
      const read = readArgsOf(one ? { ...flat, ...(full === true ? { full } : {}) } : action);
      if (read) return said(withAnyData(await serial(ref, "sap_look", (at) => look(at, read.full, undefined, read.id, read.rows, read.cols, read.query))));
      return said(withAnyData(await current(ref, "look is not an action: this is the screen.")));
    }
    // Nothing at all (sent beside another sap_act in the same turn, live 2026-11-25): the screen, as for "actions": [].
    if (!one && action === undefined) return said(withAnyData(await current(ref, "No action sent: this is the screen.")));
    let single = one ? flat : action;
    if (single && typeof single === "object" && !Array.isArray(single)) {
      // "show" on one action asks for the screen its answer shows anyway (M5: 9 calls): dropped. "expect" on one action
      // runs it as the one-step batch [{...action, expect}], the call the refusal gave, judged as that batch. "unseen"
      // stays refused (run): it lets a write run on a screen the agent has not seen.
      const { show: _show, ...rest } = single as Record<string, unknown>;
      single = rest;
      if ("expect" in rest && !("unseen" in rest)) return said(withAnyData(await runBatch(ref, [rest], full === true, call), [rest]));
    }
    // {"do":"readTable",...}: SE16N's steps, each judged by the guard, and the rows read (src/mcp/read-table.ts).
    if (isReadTable(single)) {
      let args: ReadTable;
      try {
        args = readTableArgs(single as Record<string, unknown>);
      } catch (e) {
        return said(fail(`${messageOf(e)} Nothing ran.`));
      }
      return said(withAnyData(await serial(ref, "readTable", (at) => runReadTable(batch, at, args, [], since))));
    }
    const r = await run(ref, single, full === true, undefined, agentOf(call));
    return said(withAnyData(orWda ? await wdaAfterOkcode(ref, orWda, seen.transaction, r) : r));
  }

  /**
   * After okcode /n<name> for an "app" that may be a Web Dynpro application's name too ("/SCMTMS/FRE_ORDER", SAP-139):
   * when SAP answered that no such transaction exists (an E status naming it, the Web GUI session still in the
   * transaction `before`, no popup), the application of that name, opened by its address as an open of its own
   * (judged, in a new tab). An okcode that failed, was refused or not run, or that started anything: its answer as
   * it is, with how to open the application when nothing started.
   */
  async function wdaAfterOkcode(ref: string | undefined, name: string, before: string | undefined, r: CallToolResult): Promise<CallToolResult> {
    if (r.isError) return r;
    let said: { stayed: boolean; status?: string } | undefined;
    try {
      const lane = await laneOf(ref);
      said = await queue.run(lane, "read the session", async () => {
        const { driver, info } = await attach(lane);
        if (info.surface !== "webgui" || sameTransaction(name, info.transaction)) return undefined;
        const stayed = before === undefined ? false : before.toUpperCase() === (info.transaction ?? "").toUpperCase() || sameTransaction(before, info.transaction);
        if (!stayed) return { stayed };
        const view = await driver.look({ compact: true });
        const e = /^(?:wnd\[0\]\/)?sbar {2}status {2}E: (.*)$/m.exec(view)?.[1];
        const none = !popupPart(view) && e !== undefined && e.toUpperCase().includes(name.toUpperCase()) && NO_SUCH_TRANSACTION.test(e);
        return { stayed, ...(none ? { status: e } : {}) };
      });
    } catch {
      return r;
    }
    const address = wdaPath(name);
    if (!said?.stayed) return r;
    if (said.status === undefined) return noteFirst(r, `NOTE if ${name} is a Web Dynpro application: {"do":"open","app":"${address}"} opens it in a new tab.`);
    const opened = await run(ref, { do: "open", app: address });
    const sap = `okcode /n${name}: SAP answered "${said.status.slice(0, 120)}"`;
    return noteFirst(opened, opened.isError ? `${sap}; opening ${name} as a Web Dynpro application did not work:` : `${sap}; ${name} is opened as a Web Dynpro application.`);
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
          return { content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }, ...(masked.on ? [{ type: "text" as const, text: SHOT_LIMIT }] : [])] };
        }, READS),
      ),
  );

  function recentActions(id: string) {
    return queue.run(id, "read session history", async () => {
      await attach(id);
      return history.get(id)?.slice() ?? [];
    }, READS);
  }
  const recordControls = registerRecordTools(server, registry, policy, recorder, serial, recentActions, structured, (id) => queue.acting(id), state, recordTools, agentOf);
  registerCodeTools(server, registry, policy, recorder, serial, process.env, recentActions, structured);
  withoutSdkDefaults(server, recordTools ? [] : RECORD_TOOLS);

  // The extension's Start/Stop recording button: the same person recording as sap_record watch.
  return { server, registry, recorder, panelRecord: panelRecorder(registry, recorder, recordControls, state ? libraryWriter(state) : undefined) };
}

type ListTools = (request: unknown, extra: unknown) => Promise<{ tools: { inputSchema: Record<string, unknown>; outputSchema?: Record<string, unknown>; execution?: { taskSupport?: string } }[] }>;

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
 * so the handler it installed is wrapped (test/mcp/surface.test.ts checks it).
 */
function withoutSdkDefaults(server: McpServer, unlisted: readonly string[] = []): void {
  const handlers = (server.server as unknown as { _requestHandlers?: Map<string, ListTools> })._requestHandlers;
  const inner = handlers?.get("tools/list");
  if (!handlers || !inner) return;
  handlers.set("tools/list", async (request, extra) => {
    const out = await inner(request, extra);
    for (const t of out.tools) {
      delete t.inputSchema.$schema;
      // Read on every model call: the same schema, without keywords that change nothing (SAP-34).
      t.inputSchema = leanSchema(t.inputSchema);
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
