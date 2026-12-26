/**
 * The SAP GUI for Windows surface.
 *
 * It attaches to the SAP GUI the user already has open, through SAP GUI
 * scripting, and never logs on. Scripting is COM: a PowerShell host process
 * (host.ts, ps/host.ps1) reads raw facts, and the text view is formatted
 * here (format.ts) and shortened by core/compact.ts.
 *
 * Actions: set, press, key, select, check, combo (without a key: the
 * entries), okcode, f4, focus, dblclick, tree (double, select, expand,
 * collapse), grid (double, select), toolbar and scroll (a grid, a table
 * control, a list, a long tree, an ABAP editor). "select" with "row"
 * selects a table control's or a grid's row; "set" with "row" and "col"
 * types into a table control's or a grid's cell (table.ts); "set" with
 * "row" replaces one line of an ABAP editor (lines from 1), and without
 * "row" types at its cursor. Tab and Space, which SAP GUI has no
 * virtual key for, become a focus, a tick or a row selection. Ids are the ones the view shows; handles
 * and SAP field names work too (resolve.ts), and an id that names several
 * controls is refused with the list of them.
 */
import { compact, controlBlock } from "../core/compact.js";
import { closestIds, closestText, lastSegment, nearMiss, severalText } from "../core/ids.js";
import { scrollAim, scrollAnswer } from "../core/reads.js";
import { listTitleRows, readRows, type RowSource } from "../core/rows.js";
import { cellRowFailed, cellRowNote, NO_ROW_SELECTOR, ONE_LINE_NOTE, oneLine } from "../core/action.js";
import { type Action, ActionError, type AssessOptions, type Assessment, type DoctorCheck, type Driver, type LookOptions, NotAsRecalled, type ObservedStep, type PersonWatcher, type Recalled, type SessionInfo, type Surface } from "../core/types.js";
import { isLogonScreen, LOGON_REFUSAL, screenFunctionCode } from "../core/words.js";
import { codeOutcome } from "../core/code-outcome.js";
import { ValueHelpTrail } from "../core/value-help.js";
import { assess, buttonOfKey, kindRefusal, pressMeant, refusedToolbarPress, SAPGUI_REFUSED, screenButtonOfToolbar, stripTab, toolbarButton, toolbarEntry } from "./assess.js";
import type { Risk } from "../core/types.js";
import type { Control, DebuggerFacts, DoctorEngine, DoctorLocal, HostOp, Screen, SessionFacts, SessionsFacts, Transport } from "./facts.js";
import { esc, forAgent, fullView, listsOnly, shownTexts } from "./format.js";
import { vkeyNumber } from "./keys.js";
import { vkeyName } from "../core/vkeys.js";
import { listAction, type ListPlace, ListTitles, type OffRow, titleGuess } from "./list.js";
import { HostError, HostTimeout, MAX_TIMEOUT_MS, type PowershellPolicy, powershellPolicy, PsHost, READ_TIMEOUT_MS } from "./host.js";
import { behindPopup, modalFront, popupName } from "./popup.js";
import { allControls, controlLabels, relativeId, resolve, resolveStrict } from "./resolve.js";
import { type CellRow, cellHint, cellParts, cellRow, focusedRow, gridColumn, localKey, nextField, tableCell, tableOfColumn } from "./table.js";
import { type Blocking, blockedAfterText, blockedLine, blockedText, blockedTitle, blockingBox } from "./dropped.js";
import { assessDebugger, classicStopText, debuggerMove, type DebuggerMove, debuggerPosition, EXIT_RUNNING, isClassicDebugger, isDebugger, moveName, NOT_EXCLUSIVE, OWN_SECONDS, sourceAround } from "./debugger.js";
import { masker } from "../core/mask.js";
import { policyFromEnv, unlistedWriteSystem } from "../core/guard.js";
import { watchSapGui } from "./person.js";
import { boxSapGui, maskAsk, maskedControls, type SapGuiMask, screenKey, SHOT_MOVING_REFUSAL } from "./mask.js";

const PREFIX = "sapgui:";
/** How soon after an action returned a read that finds the classic debugger takes the stop as that action's. */
const ARM_MS = 5000;
/** How long a screen read may serve the step that follows it (assess, then act). */
const FRESH_MS = 1500;
/** A step in SAP can run long (a report, a large list): actions get more time than reads. */
const ACT_MS = 180_000;
/**
 * How long a screen read may serve a look (the judge's, a read step of a batch; never the check right before an
 * action, LookOptions.fresh): only with nothing sent since, and SAP GUI saying the same screen then (sameScreen).
 */
const SAME_MS = 300;

/** Leading zeros aside: "0100" and "100" are one screen number. */
const screenNumber = (n: string | undefined) => (n ?? "").replace(/^0+(?=\d)/, "");

/**
 * Whether the session's facts, read now (op "info": cheap, no walk of the controls), say the screen `read` shows:
 * not busy, no box that blocks it, the same transaction, program, screen number, active window and windows with
 * their titles. A popup in front, another dynpro, a busy session: not the same.
 */
export function sameScreen(facts: SessionFacts, read: Screen): boolean {
  if (facts.busy || blockingBox(facts.boxes, facts.connectionString, facts.windows)) return false;
  if ((facts.transaction ?? "") !== (read.transaction ?? "") || (facts.program ?? "") !== (read.program ?? "")) return false;
  if (screenNumber(facts.screen) !== screenNumber(read.screen) || (facts.activeWindow ?? "wnd[0]") !== (read.activeWindow ?? "wnd[0]")) return false;
  const now = facts.windows ?? [];
  return now.length === read.windows.length && now.every((w, i) => w.id === read.windows[i]?.id && w.title === read.windows[i]?.title);
}

/**
 * Whether two reads of the screen are the same, control for control and fact for fact: every window, control, text,
 * tick and row, the active window and the control that has the focus. The order of an object's keys does not count.
 */
export function sameRead(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameRead(x, b[i]));
  const of = (o: object) => o as Record<string, unknown>;
  const keys = (o: object) => Object.keys(o).filter((k) => of(o)[k] !== undefined);
  const ka = keys(a);
  return ka.length === keys(b).length && ka.every((k) => sameRead(of(a)[k], of(b)[k]));
}

/** A whole read given to the judge of an action with no new read (Driver.recall): the read stays with the driver that took it. */
class Recall implements Recalled {
  constructor(
    readonly view: string,
    readonly screen: Screen,
    readonly by: object,
  ) {}
}

/**
 * Whether the watch's own read ran out of time while SAP GUI showed its scripting notice: the watch of this step then
 * goes quiet (the step itself goes on). A new watch host would attach again, and SAP GUI would ask the person again.
 */
const sideStuck = (e: unknown): boolean => e instanceof HostTimeout && e.notice;

/** What discovery says when SAP GUI is open but gives scripting nothing. */
export const SCRIPTING_OFF = "SAP GUI is running but scripting is off (in SAP GUI options, or sapgui/user_scripting on the server)";

/** The action an internal step is (run's "do"), as the agent wrote it: for the answer that refuses it. */
const SENT_AS: Record<string, string> = { cell: "set", editor: "set", selectrow: "select", gridcol: "grid" };

/**
 * How long one action may take: 180 s, or the action's own "timeout" in
 * seconds (a report started with F8 can run for minutes), up to 600 s.
 */
export function actTimeoutMs(action: Action): number {
  const t = Number(action.timeout);
  if (!Number.isFinite(t) || t <= 0) return ACT_MS;
  return Math.min(Math.round(t * 1000), MAX_TIMEOUT_MS);
}

/** A password field, by its type or by its id ("pwd" prefix; `pwd/NS/FIELD` too). */
const isPassword = (c: Control) => c.type === "GuiPasswordField" || /(^|\/)pwd[^/]*$/.test(c.id) || /^pwd/.test(lastSegment(c.id));

/** Types "set" may write a text into. */
/** A row number of a grid or a table control: a whole number from 0. */
export const isRow = (row: unknown): row is number => Number.isInteger(row) && (row as number) >= 0;

const SET_TYPES = new Set(["GuiTextField", "GuiCTextField"]);

export interface SapguiOptions {
  /** Default: process.platform. */
  platform?: string;
  /** Default: the PowerShell host. Tests pass a fake. */
  transport?: Transport;
  /** The host that watches an action for a breakpoint. Default: a second PowerShell host. Tests pass a fake. */
  watchTransport?: Transport;
  /** When the watch first asks, then how often, in ms. Default: 2000, 3000. */
  watchMs?: { first: number; every: number };
  /** The host of a person's recording: a new one for each, closed once it stopped. Default: a PowerShell host. Tests pass a fake. */
  recordTransport?: () => Transport;
  /** false: no read from before is given to a judge (Driver.recall), so every judgement reads the screen itself. Tests. */
  recall?: boolean;
}

/** An action in a session SAP GUI records for a person: its recorder would write the step down as theirs (person.ts). */
export const RECORDING_REFUSAL =
  'Not sent: SAP GUI is recording a person in this session, and would record this step as theirs. Stop the recording first (sap_record {"op":"stop"}, or: sap-ui-automation record stop), or act in another session.';

/**
 * The hosts of person recordings, shared by the drivers of one surface. SAP GUI ends a recording when the client that
 * started it goes away, and the sessions' host is killed by any request that runs out of time and by the debugger
 * watch: each recording has a host of its own, which is sent nothing else.
 */
export interface PersonHosts {
  open(): Transport;
  close(host: Transport): Promise<void>;
  /** The sessions SAP GUI records for a person now, with how many recordings: no action of the agent goes there. */
  recorded: Map<string, number>;
}

/** The main window's place, as the last read with no popup open saw it: see mainScreen. */
export interface MainScreen {
  transaction: string;
  program: string;
  screen: string;
  title: string;
  /** The ids of the main window's screen area (usrOf): another dynpro under the same title has others. */
  usr: string;
}

/** The ids of the controls of the main window's screen area, which a popup over it leaves readable. */
/** The risks of an assessment in order: a judgement again after a scroll may not come out higher (listRowInView). */
const RISK_RANK: Record<Risk, number> = { read: 0, navigate: 1, commit: 2 };

/**
 * An action on a list's row that is not on the screen, judged as that action on a cell of the list: a cursor on it
 * reads, a tick changes input, a double-click is F2 on this screen (assess.ts judge: every cell of a classic list is
 * a label, a checkbox or a field, and none of them is judged by its text). The cell is judged again once it is on
 * the screen (listRowInView).
 */
function offRowJudged(screen: Screen, off: OffRow): Assessment {
  const cell: Control = { id: `${off.area}/${off.doing === "check" ? "chk" : "lbl"}[0,0]`, type: off.doing === "check" ? "GuiCheckBox" : "GuiLabel", name: "", text: "" };
  return assess(screen, { do: off.doing, id: cell.id }, cell);
}

/**
 * What a scroll of a classic list sends: a line of SAP's scrollbar (from 0, below the list's title rows). "to" is a row as
 * "rows" numbers it, title rows included (a title row is the top), or next, prev, first, last from where the list was.
 */
export function listLine(to: number | string, bar: { position: number; maximum: number; pageSize: number }, titles: number): number | string {
  const n = typeof to === "number" ? to : /^\s*\d+\s*$/.test(to) ? Number(to) : undefined;
  const page = Math.max(1, bar.pageSize);
  const want = n !== undefined ? n - titles : to === "next" ? bar.position + page : to === "prev" ? bar.position - page : to === "first" ? 0 : to === "last" ? bar.maximum : undefined;
  return want === undefined ? to : Math.max(0, Math.min(want, bar.maximum));
}

function usrOf(screen: Screen): string {
  const main = screen.windows.find((w) => w.id === "wnd[0]");
  return (main?.controls ?? [])
    .map((c) => c.id)
    .filter((id) => id.startsWith("wnd[0]/usr/"))
    .sort()
    .join("\n");
}

/** The main window's place when `screen` is read with no popup open (the session's Program is then the main window's). */
export function mainOf(screen: Screen): MainScreen | undefined {
  if ((screen.activeWindow ?? "wnd[0]") !== "wnd[0]" || screen.windows.length > 1 || !screen.program) return undefined;
  return { transaction: screen.transaction, program: screen.program, screen: screen.screen, title: screen.windows[0]?.title ?? "", usr: usrOf(screen) };
}

/**
 * The main window's program and screen while a popup is open. SAP GUI scripting names the program of the
 * active window only (Info.Program: the popup's, SAPLSPO4 300), where the Web GUI and DIAG views name the
 * main window's. It is the one `last` saw with no popup open, when the transaction, the main window's title
 * and the controls of its screen area are all still the same: an action may have moved the main window to
 * another dynpro under the same title before it opened the popup, with no read in between. Else unknown, and
 * the header keeps the popup's. The header's PROGRAM and SCREEN key the screen for core/views.ts (hints,
 * diffs) and cli/route.ts (the logon screen): a key of the wrong screen is worse than the popup's own.
 */
export function mainScreen(screen: Screen, last: MainScreen | undefined): { program: string; screen: string } | undefined {
  if (!last || (screen.activeWindow ?? "wnd[0]") === "wnd[0]") return undefined;
  const main = screen.windows.find((w) => w.id === "wnd[0]");
  if (!main || last.transaction !== screen.transaction || last.title !== main.title || last.usr !== usrOf(screen)) return undefined;
  return { program: last.program, screen: last.screen };
}

/** The header's system, client and user: the screen read names the system, the client and the user (the session too). */
export function sapguiIdentity(screen: Screen, info: SessionInfo, main?: { program: string; screen: string }): { system?: string; client?: string; user?: string; program?: string; screen?: string } {
  const system = screen.system || info.system;
  const client = screen.client || info.client;
  const user = screen.user || info.user;
  return { ...(system ? { system } : {}), ...(client ? { client } : {}), ...(user ? { user } : {}), ...(main ?? {}) };
}

export { DEBUGGER_PROGRAM } from "./debugger.js";

/** Where the debugged program stopped: "SAPMV45A screen 0102, line 19 (PAI)", "SAPMV45A include MV45AI0B, line 19 (MODULE (PAI) BELEG_LESEN)". */
export function stoppedAt(d: DebuggerFacts | undefined): string {
  if (!d?.program) return "";
  return `${d.program}${d.include ? ` include ${d.include}` : ""}${d.screen ? ` screen ${d.screen}` : ""}${d.line ? `, line ${d.line}` : ""}${d.event ? ` (${d.event})` : ""}`;
}

/**
 * What the agent is told about a session that waits in the ABAP Debugger; `debuggerId` without the prefix.
 * `first`: the agent's own step stopped there just now, so the agent may step it on (`own`: how, below).
 */
export function stoppedText(debuggerId: string, at: string, first: boolean, own?: OwnStopText): string {
  const where = debuggerId ? `the ABAP Debugger (session ${PREFIX}${debuggerId})${at ? `, at ${at}` : ""}` : "the ABAP Debugger, or another SAP GUI window that holds it";
  if (first && debuggerId) {
    const head = `The step stopped at a breakpoint: this session waits in ${where}; SAP GUI answers nothing about it until the debugger lets it go, so do not retry it until then. In session "${PREFIX}${debuggerId}" sap_look reads source, stack and variables.`;
    if (own?.readOnly) return `${head} ${NOT_EXCLUSIVE}`;
    // Exit is found by its text: in another logon language it is not, and F8 is the way out.
    const done = own?.exit
      ? `When done: menu Debugger > Exit (Application continues running), {"do":"select","id":"${own.exit}"}, runs the program on and closes the debugger.`
      : `When done: F8; once the program runs to its end this debugger window stays open, idle, until this session leaves its transaction (/n).`;
    return `${head} Keys F5 step, F6 step over, F7 return, F8 continue to the next breakpoint. ${done}`;
  }
  return `${first ? "The step stopped at a breakpoint: this session" : "This session"} waits in ${where}, and SAP GUI answers nothing about it until the debugger lets it go. ${debuggerId ? `Read the debugger with sap_look and session "${PREFIX}${debuggerId}". ` : ""}Tell the user what you found: they continue (F8) or exit it. Do not retry this session until then.`;
}

/** A debugger left idle once its program ended: it answers nothing until the session it debugged leaves the transaction. */
export function idleText(debugged: string | undefined): string {
  return `This ABAP Debugger is idle: its program ran to the end${debugged ? ` and session "${PREFIX}${debugged}" answers again` : ""}. SAP GUI answers nothing about this window until ${debugged ? "that session" : "the debugged session"} leaves its transaction (/n), which closes it; closing the window would close the whole connection. Work in ${debugged ? `"${PREFIX}${debugged}"` : "the debugged session"}.`;
}

/** How the agent's own stop is said: `exit` the id of Debugger > Exit (Application continues running), found by its text; `readOnly` a non-exclusive debugger with writes off. */
export interface OwnStopText {
  exit?: string;
  readOnly?: boolean;
}

/**
 * A stop of the ABAP Debugger that a step this server sent caused: `held` the session it holds, `at` when the server
 * last saw the debugger stand there, `place` where. Only a stop whose place the server read is the agent's.
 */
export interface OwnStop {
  held: string;
  at: number;
  place: DebuggerFacts;
}

/**
 * How long a stop stays the agent's without the server seeing it: the user may move it on in their window and stop
 * at the same place again (their own Save), and nothing tells the server. A stop the server has not seen for this
 * long is the user's.
 */
export const OWN_MS = OWN_SECONDS * 1000;

/** Stops of the ABAP Debugger this server knows of, by the debugger's session id; shared by the drivers of one surface. */
export interface DebugStops {
  /** Debugger → its stop, when a step this server sent stopped there: moving that step on is the agent's. */
  own: Map<string, OwnStop>;
  /** Debugger → the session it debugged, once that program ran to its end and the debugger stayed open, idle. */
  idle: Map<string, string>;
  /** Session id → its number (SessionNumber, what a debugger's title names), as discovery or the session last said. */
  numbers?: Map<string, number>;
  /** Debuggers whose stop was the agent's until the server lost sight of it for OWN_MS: said so when refused. */
  expired?: Set<string>;
  /**
   * Debugger → what to say, once the agent's Exit closed its window: until the id answers again (SAP GUI reuses ids
   * for later windows), its reads fail as for a stopped session while the program runs on.
   */
  exited?: Map<string, string>;
}

/** The same stop: program, include, screen and event, and the line when both say it (the classic debugger's arrow may be scrolled out of view). */
export function samePlace(a: DebuggerFacts, b: DebuggerFacts): boolean {
  return a.program === b.program && a.include === b.include && a.screen === b.screen && a.event === b.event && (a.line === undefined || b.line === undefined || a.line === b.line);
}

function sessionInfo(s: SessionFacts, where: string, blocked = blockingBox(s.boxes, s.connectionString, s.windows)): SessionInfo {
  const info: SessionInfo = { id: PREFIX + s.id, surface: "sapgui", where };
  if (s.system) info.system = s.system;
  if (s.client) info.client = s.client;
  if (s.user) info.user = s.user;
  if (s.transaction) info.transaction = s.transaction;
  const at = stoppedAt(s.debugger);
  const title = s.debugger
    ? `${s.debugger.classic ? "Classic ABAP Debugger" : `ABAP Debugger${s.debugger.session ? ` of session ${s.debugger.session}` : ""}`}${at ? `, stopped at ${at}` : ""}`
    : s.busy
      ? "(busy)"
      : s.windows?.[0]?.title;
  if (blocked) info.title = blockedTitle(blocked, title);
  else if (title) info.title = title;
  return info;
}

/**
 * The debuggers that may hold a connection's stopped sessions: those whose debugged session answers no call (an
 * answering session with its number is not stopped).
 */
export function holdingDebuggers(con: SessionsFacts["connections"][number]): SessionFacts[] {
  if (!con.stopped?.length) return [];
  // The classic debugger holds no other session: it runs in the debugged session's own window, which answers.
  return con.sessions.filter((s) => s.debugger && !s.debugger.classic && !con.sessions.some((o) => !o.debugger && s.debugger?.session !== undefined && o.sessionNumber === s.debugger.session));
}

/**
 * The debugger that holds a stopped session: the one whose title names the session's number; with the number not
 * known, the connection's only such debugger. Undefined when it cannot be told which.
 */
export function holdingDebugger(con: SessionsFacts["connections"][number], number?: number): SessionFacts | undefined {
  const all = holdingDebuggers(con);
  if (number !== undefined) return all.find((s) => s.debugger?.session === number);
  return all.length === 1 ? all[0] : undefined;
}

/** What the host's failure means for the model. */
function explain(e: unknown): Error {
  if (!(e instanceof HostError)) return e as Error;
  switch (e.code) {
    case "NO_SESSION":
      return new ActionError("This SAP GUI session is closed (by the user, or SAP ended it: a timeout, a dropped connection). Call sap_sessions to see what is open.");
    case "SCRIPTING_OFF":
      return new ActionError(`${SCRIPTING_OFF}. Run "npx -y sap-ui-automation doctor" for what to change.`);
    case "NO_SAPGUI":
    case "NO_ENGINE":
      return new ActionError(`${e.message}. Run "npx -y sap-ui-automation doctor" for what to change.`);
    case "LOGON":
      return new ActionError(LOGON_REFUSAL);
    case "PASSWORD":
      return new ActionError(`${e.message}: this server never types a password. Type it yourself.`);
    case "STOPPED": {
      const [id = "", , at = ""] = e.message.split("|");
      return new ActionError(stoppedText(id.trim(), at.trim(), false));
    }
    case "BUSY":
      return new ActionError('SAP GUI is still busy with the last step. Look again in a moment (sap_look); a long step can be given more time with "timeout" (seconds).');
    case "NOT_FOUND":
      // A row the grid does not have, a line the editor does not have, or a control that went away between the read and the action.
      return new ActionError(/^(row|line) \d+:/.test(e.message) ? `${e.message}.` : `${e.message}. Use an id from the screen you are on (it may have changed since your last look).`);
    case "NOT_SELECTABLE":
      return new ActionError(`${e.message}. ${NO_ROW_SELECTOR}`);
    case "RECORDING":
    case "READONLY":
      return new ActionError(e.message);
    case "NO_NODE":
      return new ActionError(/\.$/.test(e.message) ? e.message : `${e.message}.`);
    case "NO_SCROLL":
      return new ActionError(`${e.message}: "scroll" works on a grid, a table control, a tree, a list or an ABAP editor.`);
    default:
      // COM's "The object invoked has disconnected from its clients": the control went with the screen it was on
      // (field test WE02, after a tab select). Not a refusal, but the step itself may have changed the screen (a press
      // that posts, the second COM call of a grid or a cell): looked at before it is sent again (host.ts timeoutText).
      if (/disconnected from its clients/i.test(e.message)) return new ActionError("SAP GUI lost the control when the screen changed, and the step may have reached SAP: look (sap_look) before you send it again.");
      return new ActionError(`${SAPGUI_REFUSED} ${e.message}`);
  }
}

/**
 * SAP GUI refuses a key its window has off ("The virtual key is not enabled": the ALV Details popup has no F12, so
 * Escape fails there, SAP-47). Said with the popup and its buttons, the way out; any other error as it is.
 */
function keyOff(e: unknown, screen: Screen, key: number): unknown {
  if (!(e instanceof ActionError) || !/virtual key is not enabled/i.test(e.message)) return e;
  const name = vkeyName(key);
  const front = modalFront(screen);
  const where = front ? `in ${popupName(screen, front)}` : "on this screen";
  return new ActionError(`SAP GUI refused key ${key}${name ? ` (${name})` : ""}: it is off ${where}, so nothing was sent. Press one of its buttons instead.`);
}

/**
 * Why "check" cannot tick this control, with the call that does what the agent meant (0.8.3 release check: 11 failed
 * calls ticked a table's text cell or the table itself): a cell's own checkbox by its id, or its row by the row selector.
 */
export function notCheckable(screen: Screen, target: Control, action: Action): string {
  const all = screen.windows.flatMap((w) => w.controls);
  const own = cellParts(target.id);
  const table = target.type === "GuiTableControl" ? target : own ? all.find((c) => c.id === own.table && c.type === "GuiTableControl") : undefined;
  const base = `${target.id} is a ${target.type}, not a checkbox`;
  if (!table) return `${base}.`;
  const first = table.firstRow ?? 0;
  let vrow = own?.vrow;
  if (vrow === undefined && isRow(action.row)) vrow = action.row - first;
  if (vrow === undefined) return `${base}: tick a cell of it by the cell's own id from sap_look (chk<FIELD>[col,row]), or select a row: {"do":"select","id":"${lastSegment(table.id)}","row":0}.`;
  if (target === table && action.col !== undefined) {
    try {
      const found = tableCell(screen, table, first + vrow, action.col);
      if ("cell" in found && found.cell.type === "GuiCheckBox") return `${base}: tick the cell by its own id, {"do":"check","id":"${lastSegment(found.cell.id)}"}.`;
    } catch {
      // A column the table does not have: the row's checkboxes below say what there is.
    }
  }
  const boxes = all.filter((c) => c.type === "GuiCheckBox" && cellParts(c.id)?.table === table.id && cellParts(c.id)?.vrow === vrow).map((c) => `{"do":"check","id":"${lastSegment(c.id)}"}${c.label || c.tip ? ` (${(c.label || c.tip || "").replace(/\s+/g, " ").trim()})` : ""}`);
  const select = table.rowSelect ? `select the row, {"do":"select","id":"${lastSegment(table.id)}","row":${first + vrow}}` : "";
  const ways = [...boxes.slice(0, 3), ...(select ? [select] : [])];
  return ways.length ? `${base}: ${ways.join(", or ")}.` : `${base}, and its row has no checkbox${table.rowSelect ? "" : " or row selector"}.`;
}

/**
 * Why a field takes no input. After an error or a warning SAP opens only the
 * fields its message is about (live: FB50 after "Enter valid date" refused
 * the header text, and the agent read "invalid argument" as a wrong value).
 */
export function readOnlyText(id: string, screen: Screen): string {
  const bar = screen.windows.flatMap((w) => w.controls).find((c) => c.type === "GuiStatusbar" && c.text);
  const type = bar?.messageType ?? "";
  if (type === "E" || type === "W")
    return `${id} is read-only now: after the ${type === "E" ? "error" : "warning"} "${esc(bar?.text)}" SAP keeps the other fields closed. ${type === "E" ? "Correct the field the message names, then Enter" : "Enter accepts the warning"}; the fields open again, then set this one.`;
  return `${id} is read-only on this screen: it takes no input here (a display, or a field SAP fills in). Change mode or another screen may have it.`;
}

/**
 * The answer to a column selected in ALV grid `id` ("grid" with "col" and no "row"). SAP GUI's SelectColumn adds the
 * column to those already selected (a header click on Web GUI selects that column alone), and the grid's Total, Sort
 * and Filter take all of them. `selected`: the ids SAP GUI lists as selected after the call (the host reads
 * SelectedColumns back; not an array when SAP GUI does not say). Listed once there is more than the column named,
 * with the call that clears the selection: a Sort after a Total would else take the totalled column too.
 */
function columnSelected(id: string, named: string, col: string, selected: unknown): string {
  const done = `selected column ${named} of ${id}`;
  if (!Array.isArray(selected)) return done;
  const now = selected.map(String);
  // The call ran and the column is not among them: said as that, not as selected.
  if (!now.includes(col)) return `column ${named} of ${id} is not selected: SAP GUI took the call, and lists ${now.length ? `only ${now.join(", ")}` : "no column"} as selected`;
  if (now.length === 1) return done;
  // A space after the id, not a ";": the server cuts an id to its handle up to the next space (batch.ts shortNote).
  return `${done} (selected now: ${now.join(", ")}; {"do":"select","id":"${id}","row":0,"value":false} clears the selection)`;
}

/**
 * The screen after an action that SAP GUI keeps to itself, worked out from
 * the screen before it: "set" into a text field or a text editor (its text),
 * "focus" (the cursor). undefined for every other action, and for a field
 * the screen does not have: then the screen is read again.
 *
 * Each read walks every control of the screen through COM; FB50's table of
 * 74 columns took seconds, and a batch read it twice per field typed (live,
 * 2026-11-25: 23 s for 7 cells and Enter).
 */
export function typed(screen: Screen, action: Record<string, unknown>): Screen | undefined {
  if (action.do !== "set" && action.do !== "focus") return undefined;
  const id = String(action.id ?? "");
  const at = screen.windows.flatMap((w) => w.controls).find((c) => c.id === id);
  if (!at) return undefined;
  if (action.do === "focus") return { ...screen, focus: id };
  const text = at.type === "GuiTextField" || at.type === "GuiCTextField" || (at.type === "GuiShell" && at.sub === "TextEdit");
  if (!text || typeof action.value !== "string") return undefined;
  return { ...screen, windows: screen.windows.map((w) => ({ ...w, controls: w.controls.map((c) => (c.id === id ? { ...c, text: action.value as string } : c)) })) };
}

class SapguiDriver implements Driver {
  info: SessionInfo;
  private sid: string;
  /**
   * The last screen read; `typed`: it is that read with what "set" or "focus" changed since (no read in between);
   * `sent`: the count of steps sent to SAP GUI before it was read; `told`: when the session's facts (refresh) last
   * said this very screen, with no step sent since it was read.
   */
  private last: { at: number; screen: Screen; typed?: boolean; sent: number; told?: number } | undefined;
  /** Every step sent to SAP GUI (send: an action, a scroll, a debugger step), answered or not: a read before one is old. */
  private sent = 0;
  /** Trees longer than the host reads at once: the node each is read from, until the screen changes. */
  private treeFrom: Record<string, number> = {};
  /** The main window as the last read with no popup open saw it: the compact view's header under a popup (mainScreen). */
  private main: MainScreen | undefined;
  /**
   * When an action this server sent from outside the debugger returned: if a read right after it (ARM_MS) finds the
   * classic debugger, that step stopped there (the classic debugger answers at once, in the same window), so moving
   * it on is the agent's. Cleared by any read and by an act that failed.
   */
  private armed: number | undefined;
  /** The read right after the agent's own step in the debugger answered: its place becomes the stop's. */
  private adopt = false;
  /** Said once with the next look: this session's own step stopped in the classic debugger (classicStopText). */
  private stopNote: string | undefined;
  /** A Windows box that keeps this session from taking input (dropped.ts), as the last read saw it: no action is sent. */
  private blocked: Blocking | undefined;
  /** Where the last scroll left its control, as SAP GUI answered it: a read of rows reuses a page it took there. */
  private scrolled: { id: string; first?: number } | undefined;
  /**
   * The title rows of the classic lists this session measured (core/rows.ts: a read of "rows", a scroll, an action on
   * a row off the screen): a scrolled list's view and "row" in its actions number its rows with them (SAP-253).
   */
  private readonly listTitles = new ListTitles();
  /**
   * The title rows a scroll this driver sent measured, for the screen it lands on: kept with the first read of it
   * (placeOf), whose title area can read otherwise than before the scroll (FBL5N near its end).
   */
  private landing: { id: string; first: number; titles: number; sent: number; program: string | undefined; screen: string | undefined } | undefined;

  constructor(
    info: SessionInfo,
    private host: Transport,
    /** A second host, asked while an action waits: did it stop at a breakpoint? (Not given: not watched.) */
    private watch?: () => Transport,
    /** When the watch first asks, then how often (tests make it short). */
    private watchMs: { first: number; every: number } = { first: 2000, every: 3000 },
    /** The debugger stops this server knows of, shared with the surface's other drivers. */
    private debug: DebugStops = { own: new Map(), idle: new Map(), numbers: new Map(), expired: new Set(), exited: new Map() },
    /** SAP_WRITE=off: said in the texts of a stop (the guard decides). */
    private writesOff = false,
    /** The hosts of person recordings, and the sessions they record. */
    private person: PersonHosts = { open: () => host, close: async () => {}, recorded: new Map() },
    /** Whether the last read may serve the judge of an action (recall). */
    private recalls = true,
  ) {
    this.info = info;
    this.sid = info.id.slice(PREFIX.length);
  }

  /**
   * The action's request, watched: a step that stops at a breakpoint never returns from SAP GUI (the call waits
   * until the debugger lets the session go), and no other call answers about that session meanwhile. A second
   * host reads the sessions on threads with a time limit; once this session does not answer and an ABAP
   * Debugger holds it, the stuck host is stopped and the agent is told.
   */
  private async watched<T>(request: Promise<T>): Promise<T> {
    const watch = this.watch;
    if (!watch) return request;
    let timer: NodeJS.Timeout | undefined;
    let over = false;
    const pause = (ms: number) =>
      new Promise<void>((r) => {
        timer = setTimeout(r, ms);
        timer.unref?.();
      });
    const watcher = async (): Promise<never> => {
      await pause(this.watchMs.first);
      while (!over) {
        let quiet = false;
        const held = await this.heldByDebugger(watch()).catch((e: unknown) => void (quiet = sideStuck(e)));
        if (quiet) break;
        if (held !== undefined && !over) {
          // The server sent this step and the guard judged it: the agent may move it on in the debugger, the one
          // whose title names this session's number (another stopped session's debugger is the user's).
          if (held.debugger && held.place) {
            this.debug.own.set(held.debugger, { held: this.sid, at: Date.now(), place: held.place });
            this.debug.idle.delete(held.debugger);
            this.debug.expired?.delete(held.debugger);
            this.debug.exited?.delete(held.debugger);
          }
          const e = new ActionError(held.text);
          this.host.abort?.(e);
          throw e;
        }
        await pause(this.watchMs.every);
      }
      return new Promise<never>(() => {});
    };
    try {
      return await Promise.race([request, watcher()]);
    } finally {
      over = true;
      clearTimeout(timer);
    }
  }

  /**
   * What to tell the agent when this session waits in the ABAP Debugger, and the debugger when it is known to hold
   * this session (its title names this session's number); undefined while the session answers, or while no
   * debugger may hold it (a long step).
   */
  private async heldByDebugger(side: Transport): Promise<{ text: string; debugger?: string; place?: DebuggerFacts } | undefined> {
    const facts = await side.request<SessionsFacts>("sessions", {}, 20_000);
    const con = facts.connections.find((c) => this.sid.startsWith(`${c.id}/`));
    if (!con || con.sessions.some((s) => s.id === this.sid)) return undefined;
    const all = holdingDebuggers(con);
    const number = this.debug.numbers?.get(this.sid);
    const mine = number === undefined ? undefined : all.find((s) => s.debugger?.session === number);
    if (mine) {
      // Where it stopped, as the server first saw it: a later read elsewhere is someone else's step. No place read:
      // the agent's stop cannot be told from another one there, so it is not the agent's.
      const place = mine.debugger;
      if (!place?.program) return { text: stoppedText(mine.id, "", false) };
      const readOnly = this.writesOff && !place.exclusive;
      const exit = readOnly ? undefined : await exitEntry(side, mine.id);
      return { text: stoppedText(mine.id, stoppedAt(place), true, { readOnly, ...(exit ? { exit } : {}) }), debugger: mine.id, place };
    }
    // A debugger whose title names no number may be this session's: said, but not the agent's to step.
    const maybe = number === undefined ? all : all.filter((s) => s.debugger?.session === undefined);
    if (!maybe.length) return undefined;
    const one = maybe.length === 1 ? maybe[0] : undefined;
    return { text: stoppedText(one?.id ?? "", one ? stoppedAt(one.debugger) : "", false) };
  }

  /**
   * A move of the program the debugger holds (F5, F6, F7, F8, Exit with the program running on). SAP GUI answers
   * the key once the program stops again, quickly; when the program runs to the end of its dialog step instead, the
   * call never returns (live, ECC, 2026-12-07): a second host watches until the debugged session answers again,
   * then the stuck host is stopped. The answer is the new place and its source, or that the program ended.
   */
  private async debuggerStep(now: Screen, action: Action, move: DebuggerMove, target: Control | undefined, timeoutMs: number): Promise<string> {
    const before = debuggerPosition(now);
    const send = action.do === "key" ? { do: "key", key: vkeyNumber(action.key ?? action.value) } : { do: move === "exit" ? "select" : "press", id: target?.id };
    this.last = undefined;
    this.treeFrom = {};
    // The agent moves its own stop: the read once the step answered takes the new place as the stop's. A step that
    // failed leaves the place as it was: a later read elsewhere is then not the agent's.
    const mine = this.debug.own.get(this.sid);
    if (mine) mine.at = Date.now();
    if (before.classic) {
      // The classic debugger answers every step at once, in the debugged session's own window (live, ECC, 2026-12-07).
      await this.send(send, timeoutMs);
      const screen = await this.adopting();
      if (isClassicDebugger(screen)) {
        const at = debuggerPosition(screen);
        const source = sourceAround(screen, at.line);
        return `${moveName(move)}: stopped at ${stoppedAt(at) || "a place the debugger does not show"}${source.length ? `\n${source.join("\n")}` : ""}`;
      }
      return `${moveName(move)}: the program ran on and left the debugger; this session shows ${screen.transaction || "its"} screen ${screen.program} ${screen.screen} again.`;
    }
    const end = await this.stepWatched(this.send(send, timeoutMs), before);
    const debugged = end.debugged ?? this.debug.own.get(this.sid)?.held;
    if (move === "exit" || end.ended) {
      this.debug.own.delete(this.sid);
      const back = debugged ? ` Session "${PREFIX}${debugged}" answers again: read it with sap_look.` : " Call sap_sessions.";
      // The debugger's window is gone with Exit; after the last step it stays, idle, until the transaction ends.
      if (move === "exit") {
        this.debug.exited?.set(this.sid, `This ABAP Debugger closed with Exit.${debugged ? ` Work in session "${PREFIX}${debugged}" once its program is done.` : " Call sap_sessions."}`);
        return `${moveName(move)}: the debugger closed and the program runs on without it.${debugged ? ` Session "${PREFIX}${debugged}" is yours again once it is done: read it with sap_look.` : " Call sap_sessions."}`;
      }
      this.debug.idle.set(this.sid, debugged ?? "");
      return `${moveName(move)}: the program ran to the end of its step.${back} This debugger window stays open, idle, until that session leaves its transaction (/n).`;
    }
    const screen = await this.adopting();
    if (!isDebugger(screen)) return `${moveName(move)}: done`;
    const at = debuggerPosition(screen);
    const source = sourceAround(screen, at.line);
    return `${moveName(move)}: stopped at ${stoppedAt(at) || "a place the debugger does not show"}${source.length ? `\n${source.join("\n")}` : ""}`;
  }

  /**
   * The step's request, watched by a second host: `ended` once the debugged session answers again (not busy), with
   * its id; otherwise the request's own end (the debugger answers with the program stopped again).
   */
  private async stepWatched(request: Promise<unknown>, before: DebuggerFacts): Promise<{ ended: boolean; debugged?: string }> {
    let decided: { ended: boolean; debugged?: string } | undefined;
    const req = request.then(
      () => ({ ended: false }),
      (e: unknown) => {
        if (decided) return decided;
        throw e;
      },
    );
    const watch = this.watch;
    if (!watch) return req;
    let timer: NodeJS.Timeout | undefined;
    let over = false;
    const pause = (ms: number) =>
      new Promise<void>((r) => {
        timer = setTimeout(r, ms);
        timer.unref?.();
      });
    const watcher = async (): Promise<{ ended: boolean; debugged?: string }> => {
      await pause(this.watchMs.first);
      while (!over) {
        let quiet = false;
        const end = await this.stepEnded(watch(), before).catch((e: unknown) => void (quiet = sideStuck(e)));
        if (quiet) break;
        if (end && !over) {
          decided = end;
          this.host.abort?.(new ActionError("the debugger step was watched to its end"));
          return end;
        }
        await pause(this.watchMs.every);
      }
      return new Promise<never>(() => {});
    };
    try {
      return await Promise.race([req, watcher()]);
    } finally {
      over = true;
      clearTimeout(timer);
    }
  }

  /** Has the debugged program ended its step (its session answers, not busy), or stopped elsewhere (the debugger answers with another place)? */
  private async stepEnded(side: Transport, before: DebuggerFacts): Promise<{ ended: boolean; debugged?: string } | undefined> {
    const facts = await side.request<SessionsFacts>("sessions", {}, 20_000);
    const con = facts.connections.find((c) => this.sid.startsWith(`${c.id}/`));
    if (!con) return undefined;
    const known = this.debug.own.get(this.sid)?.held;
    const debugged = con.sessions.find((s) => !s.debugger && !s.busy && (s.id === known || (before.session !== undefined && s.sessionNumber === before.session)));
    if (debugged) return { ended: true, debugged: debugged.id };
    const me = con.sessions.find((s) => s.id === this.sid);
    if (me?.debugger && stoppedAt(me.debugger) !== stoppedAt(before)) return { ended: false };
    return undefined;
  }

  /** The screen right after the agent's own step answered: its place becomes the stop's (keepOwn). */
  private async adopting(): Promise<Screen> {
    this.adopt = true;
    try {
      return await this.screen();
    } finally {
      this.adopt = false;
    }
  }

  private async ask<T>(op: string, params: Record<string, unknown> = {}, timeoutMs = READ_TIMEOUT_MS): Promise<T> {
    try {
      const r = await this.host.request<T>(op, { session: this.sid, ...params }, timeoutMs);
      // The id answers: whatever window holds it now is not the debugger an Exit closed.
      this.debug.exited?.delete(this.sid);
      return r;
    } catch (e) {
      // A debugger left idle once its program ended answers nothing: say that, not that it holds a session.
      if (e instanceof HostError && e.code === "STOPPED" && this.debug.idle.has(this.sid)) throw new ActionError(idleText(this.debug.idle.get(this.sid) || undefined));
      // The debugger the agent closed with Exit, its program still running: say that, not that it holds a session.
      const gone = this.debug.exited?.get(this.sid);
      if (e instanceof HostError && e.code === "STOPPED" && gone) throw new ActionError(gone);
      // A debugger that answers nothing runs its program on (someone moved the stop on): that stop is over.
      if (e instanceof HostError && e.code === "STOPPED") this.debug.own.delete(this.sid);
      throw explain(e);
    }
  }

  /**
   * An action to SAP GUI, never while a box blocks the session. `server`: it may go to SAP (not "set" or "focus",
   * which stay in SAP GUI), so the boxes found right after it count: a connection that dropped meanwhile is said, and
   * the answer never claims the step ran.
   */
  private async send<T>(action: Record<string, unknown>, timeoutMs: number, server = true): Promise<T> {
    this.notRecorded();
    if (this.blocked) throw new ActionError(blockedText(this.blocked));
    // Counted before it goes: one that fails or times out may still have reached SAP GUI.
    this.sent++;
    // The host's answer carries the boxes it found right after the step (ps/host-lib.ps1, op "act").
    const r = await this.ask<T & Pick<Screen, "boxes" | "connectionString">>("act", { action }, timeoutMs);
    if (!server) return r;
    this.blocked = blockingBox(r?.boxes, r?.connectionString);
    if (this.blocked) throw new ActionError(blockedAfterText(this.blocked));
    return r;
  }

  private async screen(reuse = false): Promise<Screen> {
    if (reuse && this.last && Date.now() - this.last.at < FRESH_MS) return this.last.screen;
    const paged = Object.keys(this.treeFrom).length > 0;
    const sent = this.sent;
    const screen = listsOnly(await this.ask<Screen>("screen", paged ? { treeFrom: this.treeFrom } : {}));
    // A tree that is gone takes its place in the paging with it.
    if (paged && !Object.keys(this.treeFrom).every((id) => screen.windows.some((w) => w.controls.some((c) => c.id === id)))) this.treeFrom = {};
    this.last = { at: Date.now(), screen, sent };
    this.blocked = blockingBox(screen.boxes, screen.connectionString, screen.windows);
    const armed = this.armed !== undefined && Date.now() - this.armed <= ARM_MS;
    this.armed = undefined;
    const place = isClassicDebugger(screen) && armed ? debuggerPosition(screen) : undefined;
    // This session's own step stopped in the classic debugger, in its own window; only with its place read.
    if (place?.program) {
      this.debug.own.set(this.sid, { held: this.sid, at: Date.now(), place });
      this.debug.idle.delete(this.sid);
      this.debug.expired?.delete(this.sid);
      this.stopNote = classicStopText(stoppedAt(place), this.writesOff);
    } else if (isDebugger(screen)) this.keepOwn(screen);
    else if (this.debug.own.get(this.sid)?.held === this.sid) this.debug.own.delete(this.sid);
    const main = mainOf(screen);
    if (main) this.main = main;
    return screen;
  }

  /**
   * The agent's stop, read again: kept while the debugger stands where the server last saw it, and the server saw
   * it within OWN_MS; otherwise someone else moved it (the user, in their window) and it is theirs.
   */
  private keepOwn(screen: Screen): void {
    const mine = this.debug.own.get(this.sid);
    if (!mine || this.expire()) return;
    const place = debuggerPosition(screen);
    // A place that cannot be read is not known to be the agent's.
    if (!place.program) {
      this.debug.own.delete(this.sid);
      return;
    }
    if (this.adopt) {
      // The agent's own step just answered: wherever it went is the stop's place now.
      mine.at = Date.now();
      mine.place = place;
      return;
    }
    if (!samePlace(mine.place, place)) {
      this.debug.own.delete(this.sid);
      return;
    }
    mine.at = Date.now();
    mine.place = place.line === undefined && mine.place.line !== undefined ? { ...place, line: mine.place.line } : place;
  }

  /** Drops the agent's stop the server has not seen for OWN_MS, remembered so the refusal says why; true when it did. */
  private expire(): boolean {
    const mine = this.debug.own.get(this.sid);
    if (!mine || Date.now() - mine.at <= OWN_MS) return false;
    this.debug.own.delete(this.sid);
    this.debug.expired?.add(this.sid);
    return true;
  }

  /** Whether moving this debugger's stop on is the agent's (a stop its own step caused, seen within OWN_MS), and whether it was until it expired. */
  private ownStop(): [own: boolean, expired: boolean] {
    this.expire();
    return [this.debug.own.has(this.sid), !!this.debug.expired?.has(this.sid)];
  }

  async refresh(): Promise<SessionInfo> {
    const facts = await this.ask<SessionFacts>("info");
    this.blocked = blockingBox(facts.boxes, facts.connectionString, facts.windows);
    if (facts.sessionNumber) this.debug.numbers?.set(this.sid, facts.sessionNumber);
    this.info = sessionInfo(facts, this.info.where);
    // Whether SAP GUI says the screen last read, now (recall): known with the facts every judgement begins with.
    const last = this.last;
    if (last && last.sent === this.sent && sameScreen(facts, last.screen)) last.told = Date.now();
    else if (last) delete last.told;
    return this.info;
  }

  /**
   * The last whole read, for the judge of a call's first action: no step was sent since it, it is no read with what a
   * "set" changed, no box blocks the session, and the session's facts taken a moment ago (refresh) say that screen,
   * not busy. A model's turn passed since that read, so anything may have changed on the screen: the action runs only
   * once the check right before the act has read the screen whole and found it this very read (lookScreen). The
   * debugger's screens are read each time: the program moves under them.
   */
  recall(): Recalled | undefined {
    const last = this.last;
    if (!this.recalls || !last || last.typed || last.sent !== this.sent || this.blocked || this.stopNote || isDebugger(last.screen)) return undefined;
    if (last.told === undefined || Date.now() - last.told >= SAME_MS) return undefined;
    return new Recall(this.agentView(last.screen), last.screen, this);
  }

  /** The read a judge took from before, as this driver gave it; `last`: only while it is still the last read, with no step sent since. */
  private recalledRead(r: Recalled, last: boolean): Screen {
    if (!(r instanceof Recall) || r.by !== this) throw new NotAsRecalled();
    if (last && (this.last?.screen !== r.screen || this.last.sent !== this.sent)) throw new NotAsRecalled();
    return r.screen;
  }

  /** The compact view of a read: what SAP GUI adds around the transaction is left out (forAgent). */
  private agentView(screen: Screen): string {
    const agent = forAgent(this.numbered(screen));
    return compact(fullView(agent), { identity: sapguiIdentity(screen, this.info, mainScreen(screen, this.main)), shown: shownTexts(agent) });
  }

  closed(): string | undefined {
    return this.debug.exited?.get(this.sid);
  }

  /** The window the host sends a key to (ps/host-lib.ps1: ActiveWindow.SendVKey), from "info": no walk of the controls. */
  async activeWindow(): Promise<string> {
    return (await this.ask<SessionFacts>("info")).activeWindow ?? "wnd[0]";
  }

  /**
   * SAP GUI's amodal windows in this session's process, which scripting does not reach (ps/host-lib.ps1 Op-Outside):
   * the Performance Assistant, where F1 help goes with SAP's default setting (live, M5 checks 2026-12-25). Each by its
   * window handle. Read with Windows' calls; none when they cannot be read.
   */
  async outsideWindows(): Promise<{ id: string; title: string }[]> {
    const r = await this.ask<{ windows?: { handle?: unknown; title?: unknown }[] }>("outside").catch(() => undefined);
    return (r?.windows ?? []).filter((w) => /^\d+$/.test(String(w.handle ?? ""))).map((w) => ({ id: String(w.handle), title: typeof w.title === "string" ? w.title.trim() : "" }));
  }

  /**
   * Closes the Performance Assistant (WM_SYSCOMMAND SC_CLOSE, a person's click on its x): the host closes only a visible
   * amodal window of SAP GUI's with its title in this session's process (Op-CloseOutside). True once it is no longer
   * shown; SAP GUI hides it a moment after, and shows it again at the next F1.
   */
  async closeOutside(id: string): Promise<boolean> {
    const r = await this.ask<{ closed?: boolean }>("closeOutside", { handle: id }).catch(() => undefined);
    if (!r?.closed) return false;
    for (let i = 0; i < 5; i++) {
      if (!(await this.outsideWindows()).some((w) => w.id === id)) return true;
      await new Promise((done) => setTimeout(done, 100));
    }
    return false;
  }

  /**
   * Where the time went in the host (SAP_TIMINGS=on, or "timing":true): this session's requests since the call began,
   * by op, with how many and how long, e.g. "host: screen 3× 2,100 ms, act 1× 450, info 3× 90".
   */
  timing(since = 0): string | undefined {
    return hostTiming(this.host.ops?.(since).filter((o) => o.session === this.sid) ?? []);
  }

  /**
   * The screen for a look: the last read when it is under SAME_MS old, nothing was sent since, and SAP GUI says the
   * same screen now (one "info", no walk of the controls); else a new read. The judge's look and a batch's read steps
   * come ms after a read: each read walks every control over COM. Never for `fresh`, the check right before an action
   * (server.ts actAsJudged): info says no tick, button or field, and that check must see them.
   */
  private async lookScreen(fresh = false, recalled?: Recalled): Promise<Screen> {
    // The check of an action judged on a read from before (recall): the screen is read whole, and it must be that
    // read in everything, also in what no view says (the control that has the focus, which Enter presses).
    if (fresh && recalled) {
      const judged = this.recalledRead(recalled, false);
      const now = await this.screen();
      if (!sameRead(judged, now)) throw new NotAsRecalled();
      return now;
    }
    const last = this.last;
    // Right after "set" or "focus" the screen is the last read with that change: SAP GUI has not gone to the server.
    if (last?.typed === true) return this.screen(true);
    if (!fresh && last && last.sent === this.sent && Date.now() - last.at < SAME_MS && !this.blocked && !isDebugger(last.screen)) {
      // SAP GUI did not answer: that is the answer, not a wait of a read more. Another failure: the read says it.
      const facts = await this.ask<SessionFacts>("info").catch((e: unknown) => {
        if (e instanceof HostTimeout) throw e;
        return undefined;
      });
      if (facts && this.last === last && this.sent === last.sent && sameScreen(facts, last.screen)) {
        if (facts.sessionNumber) this.debug.numbers?.set(this.sid, facts.sessionNumber);
        return last.screen;
      }
    }
    return this.screen();
  }

  async focused(): Promise<string | undefined> {
    const screen = await this.lookScreen();
    return screen.focus || undefined;
  }

  async look(options: LookOptions): Promise<string> {
    // A debugger left idle once its program ended: what it is, as the answer (F8 to the end is no error).
    const screen = await this.lookScreen(options.fresh === true, options.recalled).catch((e: unknown) => {
      if (!options.id && e instanceof ActionError && !(e instanceof NotAsRecalled) && this.debug.idle.has(this.sid)) return e.message;
      throw e;
    });
    if (typeof screen === "string") return screen;
    const full = fullView(this.numbered(screen));
    // The compact view leaves out what SAP GUI adds around the transaction (forAgent); the full view keeps all.
    if (!options.id) {
      const note = [this.blocked ? blockedLine(this.blocked) : "", this.stopNote ?? ""].filter(Boolean).join("\n") || undefined;
      this.stopNote = undefined;
      const said = (view: string) => (note ? `${note}\n${view}` : view);
      if (!options.compact) return said(full);
      return said(this.agentView(screen));
    }
    const target = this.strict(screen, options.id);
    const missing = () => new ActionError(`No control "${options.id}" on this screen. Use an id from sap_look (the screen may have changed).`);
    if (!target) throw missing();
    const id = target.id;
    if (options.rows) {
      const before = controlBlock(full, id);
      return readRows(
        this.rowSource(target),
        options.id,
        options.rows.from,
        options.rows.to,
        options.cols,
        // The control as the screen showed it: a table control goes back there, and rows the range skips are said.
        before === undefined ? undefined : { block: before, screen: full },
        options.until,
      );
    }
    let block = controlBlock(full, id);
    if (!block) throw missing();
    // Every entry of a dropdown, also those the view cuts.
    if (target.type === "GuiComboBox" && (target.entries?.length ?? 0) > 30)
      block = `${block.replace(/ {2}\d+ options: .*$/, "")}  ${target.entries?.length} options: ${(target.entries ?? []).map(([k, v]) => `${k.trim()}:${v.trim()}`).join(", ")}`;
    return options.compact ? compact(block, { dropdowns: false, maxChars: 0, screen: full }) : block;
  }

  /** The control an id means on the screen read; an id that names several is refused. */
  private strict(screen: Screen, ident: string): Control | undefined {
    const r = resolveStrict(screen, ident);
    if ("several" in r) throw new ActionError(severalText(ident, r.several));
    return "control" in r ? r.control : undefined;
  }

  /**
   * Moves a grid, a table control, a list or a long tree; answers where it is now. A classic list's rows are numbered
   * as "rows" and the view number them, title rows included (SAP-143): "to" and the answer too, unless `lines` (a read
   * of "rows" moves the list by its lines below the title rows, as SAP's scrollbar counts them).
   */
  private async scroll(target: Control, to: number | string, timeoutMs = ACT_MS, lines = false): Promise<string> {
    const id = target.id;
    const sideways = to === "right" || to === "left" || to === "rightmost" || to === "leftmost";
    // A grid's view reads every column, on screen or not; a tree or an editor has no columns to move.
    if (sideways && target.type === "GuiShell" && target.sub === "GridView") return `nothing to scroll sideways: the view reads every column of ${id}, on screen or not; a cell is set or selected by its column name`;
    if (sideways && target.type === "GuiShell") throw new ActionError(`${id} does not scroll sideways: only a table control or a list moves its columns.`);
    if (target.type === "GuiShell" && target.sub === "Tree" && target.tree) {
      // SAP GUI gives every node on show whatever the tree is scrolled to: only a tree longer than one read is paged.
      const t = target.tree;
      const page = t.nodes.length;
      const from = t.first ?? 0;
      if (page >= t.shown && from === 0) return `all ${t.shown} nodes of ${id} are in the view: nothing to scroll`;
      const max = Math.max(0, t.shown - page);
      const want = typeof to === "number" ? to : to === "next" ? from + page : to === "prev" ? from - page : to === "first" ? 0 : to === "last" ? max : from;
      const first = Math.max(0, Math.min(want, Math.max(max, 0)));
      this.treeFrom = { ...this.treeFrom, [id]: first };
      this.last = undefined;
      return `scrolled ${id}: nodes ${first} to ${Math.min(first + page, t.shown) - 1} of ${t.shown}`;
    }
    // A list's `scroll` says only that its vertical scrollbar moves: a short, wide list still scrolls sideways (the host answers when it cannot).
    const scrolls = (target.type === "GuiShell" && (target.sub === "GridView" || target.sub === "AbapEditor")) || target.type === "GuiTableControl" || (target.type === "GuiUserArea" && (target.scroll || sideways));
    if (!scrolls) throw new ActionError(`${id} does not scroll: "scroll" works on a grid, a table control, a tree, a list or an ABAP editor.`);
    // The screen the scroll began on: a list's title rows measured below are kept with it.
    const start = this.last?.screen;
    this.last = undefined;
    // A list: its title rows, measured as a read of "rows" measures them (a page one line on), so that "to" and the answer
    // take the numbers "rows" gives. "next" and the like are then made rows of SAP's scrollbar, from where the list was.
    const bar = target.type === "GuiUserArea" && !sideways && !lines ? target.scroll : undefined;
    const measured = bar ? await listTitleRows(this.rowSource(target)).catch(() => undefined) : undefined;
    // Kept for the list's later views and actions (SAP-253), with the screen the scroll began on.
    if (measured !== undefined && start) this.listTitles.set(start, target, measured);
    const titles = measured ?? 0;
    const sent = bar && titles ? listLine(to, bar, titles) : to;
    const r = await this.send<{ from?: number; first?: number; visible?: number; total?: number }>({ do: "scroll", id, to: sent }, timeoutMs);
    // The measure's reads are from before this scroll: none of them is the screen now (a judge right after took one).
    this.last = undefined;
    this.scrolled = { id, ...(typeof r.first === "number" ? { first: r.first } : {}) };
    this.landing = measured !== undefined && typeof r.first === "number" ? { id, first: r.first, titles: measured, sent: this.sent, program: start?.program, screen: start?.screen } : undefined;
    if (bar && titles) r.from = bar.position;
    if (r.first === undefined) return `scrolled ${id}`;
    // Sideways: the horizontal scrollbar counts the columns that scroll; the view says which are on screen now.
    if (sideways) return r.first === (r.from ?? r.first) ? `${id} cannot move further ${to.replace(/most$/, "")}` : `scrolled ${id} sideways: the view lists the columns on screen now`;
    const last = Math.min((r.first ?? 0) + (r.visible ?? 1), r.total ?? Number.MAX_SAFE_INTEGER) - 1;
    const unit = target.sub === "AbapEditor" ? "lines" : "rows";
    const from = r.from ?? r.first;
    const aimed = unit === "rows" ? scrollAim(sent, from, r.visible, r.total) : undefined;
    // SAP kept the control short of the row asked for: an error or a warning in the status bar holds the screen.
    let why = "";
    if (r.first === from && aimed !== undefined && aimed !== r.first) {
      const bar = (await this.screen().catch(() => undefined))?.windows.flatMap((w) => w.controls).find((c) => c.type === "GuiStatusbar" && (c.messageType === "E" || c.messageType === "W"));
      if (bar) why = `SAP holds the screen while the status bar shows the ${bar.messageType === "E" ? "error" : "warning"} "${bar.text ?? ""}": ${bar.messageType === "E" ? "correct the field it is about, then Enter" : "Enter accepts it"}; then scroll`;
    }
    // A list's lines are said as rows from its top, title rows included: at its top from row 0, the title rows on screen too.
    const row = (n: number) => (titles && n > 0 ? n + titles : n);
    const shownLast = titles ? last + titles : last;
    const total = titles && r.total !== undefined ? r.total + titles : r.total;
    return scrollAnswer({ id, unit, from: row(from), first: row(r.first), last: shownLast, total, aimed: aimed === undefined ? undefined : row(aimed), why });
  }

  /**
   * Whether the last read, moments ago and with nothing sent since, shows `id` with `row` as its first row: a table
   * control's first row, a list's scrollbar (SAP's lines). A scroll there would move nothing.
   */
  private standsAt(id: string, row: number): boolean {
    const last = this.last;
    if (!last || last.sent !== this.sent || Date.now() - last.at >= FRESH_MS) return false;
    const c = last.screen.windows.flatMap((w) => w.controls).find((x) => x.id === id);
    if (c?.type === "GuiTableControl") return (c.firstRow ?? 0) === row;
    if (c?.type === "GuiUserArea" && c.scroll) return c.scroll.position === row;
    return false;
  }

  /**
   * Where a scrolled classic list stands, for its view and for "row" in an action: its first line and its title rows,
   * as measured (listTitles), else as its screen suggests (titleGuess: the view numbers with that, and an action
   * measures them before it acts, listRowInView). Undefined at its top, where a row is the screen row.
   */
  private placeOf(screen: Screen, area: Control): (ListPlace & { measured: boolean }) | undefined {
    const first = area.scroll?.position ?? 0;
    if (area.type !== "GuiUserArea" || !first) return undefined;
    let known = this.listTitles.get(screen, area);
    // The first read after this driver's own scroll of the list: the count it measured holds there.
    const l = this.landing;
    if (known === undefined && l && l.id === area.id && l.first === first && l.sent === this.sent && l.program === screen.program && l.screen === screen.screen) {
      this.listTitles.set(screen, area, l.titles);
      known = l.titles;
    }
    const titles = known ?? titleGuess(screen, area);
    return titles === undefined ? undefined : { first, titles, measured: known !== undefined };
  }

  /** The screen with each scrolled list's title rows on its user area (facts.ts titleRows), for its view. A copy. */
  private numbered(screen: Screen): Screen {
    let changed = false;
    const windows = screen.windows.map((w) => ({
      ...w,
      controls: w.controls.map((c) => {
        const at = c.type === "GuiUserArea" && c.scroll?.position ? this.placeOf(screen, c) : undefined;
        if (!at) return c;
        changed = true;
        return { ...c, titleRows: at.titles, ...(at.measured ? {} : { titlesGuessed: true }) };
      }),
    }));
    return changed ? { ...screen, windows } : screen;
  }

  /**
   * How an action on a list's row is judged on `screen`: as the action on the cell `listAction` names, or, for a row
   * that is not on the screen, as that action on a cell of the list (a cursor on it reads, a tick changes input, a
   * double-click is F2 on this screen: none of it depends on the line). Undefined when it is no action on a list's row.
   */
  private async listJudged(screen: Screen, action: Action, target: Control | undefined): Promise<Assessment | undefined> {
    const listed = listAction(screen, action, target, target ? this.placeOf(screen, target) : undefined);
    if (!listed) return undefined;
    if ("off" in listed) return offRowJudged(screen, listed.off);
    return assess(screen, listed.action, await this.target(screen, listed.action));
  }

  /**
   * An action on a list's row that needs the list moved or its title rows measured (SAP-253): the row is off the
   * screen, or the list is scrolled and the view numbered its rows with a guess. Measures the title rows where none
   * are known for this list (a page one line on: core/rows.ts listTitleRows), scrolls to the row when it is not on
   * the screen, finds its cell there, judges that cell again and acts on it. The line acted on is the line the view
   * or a read showed under that number: where the guess the view numbered with puts the row on another line than
   * the measure, nothing is acted on and the list goes back where it stood.
   */
  private async listRowInView(screen: Screen, action: Action, target: Control): Promise<string> {
    const id = target.id;
    const row = Number(action.row);
    const bar = target.scroll;
    if (!bar) throw new ActionError(`row ${row} of the list ${id} is not on the screen, and the list does not scroll. Nothing was done.`);
    // What the guard judged: the same judgement on the same screen (server.ts actAsJudged read it right before).
    const before = await this.listJudged(screen, action, target);
    const place = this.placeOf(screen, target);
    const source = this.rowSource(target);
    const standing = () => this.last?.screen.windows.flatMap((w) => w.controls).find((c) => c.id === id)?.scroll?.position;
    const back = async () => {
      if (standing() !== bar.position) await source.scrollTo(bar.position).catch(() => undefined);
    };
    let titles = this.listTitles.get(screen, target);
    if (titles === undefined) {
      titles = await listTitleRows(source).catch(() => undefined);
      if (titles === undefined) {
        await back();
        throw new ActionError(`row ${row} of the list ${id} is not on the screen, and the list's title rows could not be told from its lines (it did not move). Nothing was done; scroll the list to the row ({"do":"scroll","id":"${id}","to":${row}}) and act on the row the view shows.`);
      }
      this.listTitles.set(screen, target, titles);
      // The view numbered with a guess that the measure does not bear out: no number from it is acted on, not even one
      // the two counts give the same line (the agent holds the view's other numbers, and the next view renumbers).
      if (place && !place.measured && place.titles !== titles) {
        await back();
        throw new ActionError(
          `The view numbered the rows of the list ${id} with ${place.titles} title rows; it has ${titles} title rows, so its row numbers were not all right. Nothing was done; look at the list again (its rows are numbered anew), then act.`,
        );
      }
    }
    // SAP's scrollbar counts the lines below the title rows (its page size can be one off: one line of slack).
    const lines = bar.maximum + bar.pageSize;
    if (row >= titles + lines + 1) {
      await back();
      throw new ActionError(`row ${row} is past the end of the list ${id}: its rows are 0 to ${titles + lines - 1}. Nothing was done.`);
    }
    // Where the list stood, if the row is on the screen there; else the row at the top of the page (or as near as the
    // list's end allows). A title row does not scroll.
    const line = row - titles;
    const visibleAt = (first: number) => row < titles || (row - first >= titles && row - first < titles + Math.max(1, bar.pageSize));
    const want = visibleAt(bar.position) ? bar.position : Math.max(0, Math.min(line, bar.maximum));
    if (standing() !== want) await source.scrollTo(want);
    const now = await this.screen();
    const area = now.windows.flatMap((w) => w.controls).find((c) => c.id === id);
    if (!area || now.program !== screen.program || now.screen !== screen.screen)
      throw new ActionError(`The list ${id} is not on the screen any more after the scroll to row ${row}. Nothing else was done; look at the screen.`);
    const first = area.scroll?.position ?? 0;
    const moved = first !== bar.position;
    // The count goes with the screen scrolled to as well: its title area can read otherwise (FBL5N near its end).
    this.listTitles.set(now, area, titles);
    const listed = listAction(now, action, area, first ? { first, titles } : undefined, moved);
    if (!listed || "off" in listed) {
      await back();
      throw new ActionError(`row ${row} of the list ${id} could not be brought onto the screen (SAP left the list at line ${first}). Nothing was done; look at the screen.`);
    }
    // The cell judged again, on the screen it is on now: nothing the first judgement did not let run is sent.
    const after = assess(now, listed.action, await this.target(now, listed.action));
    if (before && RISK_RANK[after.risk] > RISK_RANK[before.risk])
      throw new ActionError(
        `row ${row} of the list ${id} is on the screen now${moved ? " (scrolled to it)" : ""}, and ${listed.action.do} on its cell ${listed.action.id} is judged otherwise than before the scroll (${after.reason}). Nothing else was sent; look at the screen, then act again.`,
      );
    return `${await this.acting(listed.action)}${listed.note}`;
  }

  /** A list's rows for a read of "rows" or a measure of its title rows: moved by SAP's scrollbar, read from the screen. */
  private rowSource(target: Control): RowSource {
    // The last read serves the next block: the control already stood where scrollTo was asked to put it.
    let kept = false;
    let landed: number | undefined;
    // The read of the list nearest its top: its title rows are kept with a count measured (titles).
    let top: Screen | undefined;
    const area = (s: Screen) => s.windows.flatMap((w) => w.controls).find((c) => c.id === target.id);
    return {
      scrollTo: async (row) => {
        kept = false;
        landed = undefined;
        // A list with no scrollbar (all its rows on screen, MI24 live) has nothing to scroll: its rows are read as they are.
        if (target.type === "GuiUserArea" && !target.scroll) return;
        if (this.standsAt(target.id, row)) {
          kept = true;
          landed = row;
          return;
        }
        this.scrolled = undefined;
        await this.scroll(target, row, ACT_MS, true);
        const s = this.scrolled as { id: string; first?: number } | undefined;
        if (s?.id === target.id) landed = s.first;
      },
      block: async () => {
        const read = kept && this.last ? this.last.screen : await this.screen();
        kept = false;
        if (!top || (area(read)?.scroll?.position ?? 0) < (area(top)?.scroll?.position ?? 0)) top = read;
        const now = fullView(read);
        const block = controlBlock(now, target.id);
        return block === undefined ? undefined : { block, screen: now };
      },
      landed: () => landed,
      titles: (n) => {
        const at = top && area(top);
        if (top && at) this.listTitles.set(top, at, n);
      },
    };
  }

  /** The control an action's id means: on the screen read, or asked from SAP GUI (menu entries are not in the read). */
  private async target(screen: Screen, action: Action): Promise<Control | undefined> {
    if (typeof action.id !== "string" || !action.id.trim()) return undefined;
    const found = this.strict(screen, action.id);
    if (found) return found;
    const id = relativeId(action.id);
    if (!id.startsWith("wnd[")) return undefined;
    const r = await this.ask<{ found: boolean; control?: Control }>("describe", { control: id });
    if (!r.found || !r.control) return undefined;
    // A menu entry: the menus above it too, which some rules read ("Output > Header > Edit", assess.ts assessMenu).
    if (r.control.type !== "GuiMenu") return r.control;
    const above: string[] = [];
    for (let up = id.replace(/\/menu\[\d+\]$/, ""); /\/mbar\/menu\[\d+\]/.test(up); up = up.replace(/\/menu\[\d+\]$/, "")) {
      const p = await this.ask<{ found: boolean; control?: Control }>("describe", { control: up });
      if (!p.found || !p.control) break;
      above.push(p.control.text ?? "");
    }
    return above.length ? { ...r.control, above } : r.control;
  }

  /** Which popups a value help (F4) opened: judged in `assess`, told each act (core/value-help.ts). */
  private readonly valueHelp = new ValueHelpTrail();

  async assess(action: Action, options?: AssessOptions): Promise<Assessment> {
    // A read of the last moment serves (the server reads the screen after every action of a batch, then judges the next).
    // The read a judge took from before (recall) is judged as it is: the check before the act reads the screen.
    const read = options?.recalled ? this.recalledRead(options.recalled, true) : await this.screen(true);
    // The active popup a value help (F4) opened: its address search takes Enter as a search (core/value-help.ts, SAP-208).
    const active = read.activeWindow && read.activeWindow !== "wnd[0]" ? read.activeWindow : undefined;
    const top = active ? { window: Number(/\[(\d+)\]/.exec(active)?.[1] ?? 0), title: read.windows.find((w) => w.id === active)?.title ?? "" } : undefined;
    const screen: Screen = { ...read, valueHelpPopup: this.valueHelp.look(top) };
    // SAP dropped the connection, or a box waits over the session: nothing would reach SAP.
    if (this.blocked) throw new ActionError(blockedText(this.blocked));
    if (isLogonScreen(screen.program, screen.screen)) throw new ActionError(LOGON_REFUSAL);
    // The ABAP Debugger: its own allowlist (debugger.ts); a non-exclusive one is only read with writes off.
    if (isDebugger(screen)) return assessDebugger(screen, action, await this.target(screen, action), ...this.ownStop());
    // Tab and Space have no virtual key: they are judged as what they become (a focus, a tick, a row selection).
    if (action.do === "key" && localKey(action.key ?? action.value)) {
      const instead = this.keyAction(screen, action);
      return assess(screen, instead, await this.target(screen, instead));
    }
    // A key written as a button's text ("Post Goods Issue"): judged as the press of that button, which act sends.
    const button = action.do === "key" ? buttonOfKey(screen, action.key ?? action.value) : undefined;
    if (button) return assess(screen, { do: "press", id: button.id }, button);
    const target = await this.target(screen, action);
    // A toolbar call that names a button of the screen (REP-01's "Total" on a grid with no toolbar), whose press is a read
    // or a move: judged as that press, which act sends, and acted on by its id (screenButtonOfToolbar). One that may write
    // gets judge's answer with its press, with writes on too.
    const screenButton = screenButtonOfToolbar(screen, action, target);
    if (screenButton) return { ...assess(screen, { do: "press", id: screenButton.id }, screenButton), resolved: screenButton.id };
    // A list's line by "row", or a click on a list's cell: judged as the action on the cell that act sends (list.ts);
    // a row off the screen as that action on a cell of the list, and its cell again once scrolled to (listRowInView).
    const listed = await this.listJudged(screen, action, target);
    if (listed) return listed;
    // A press on a radio button, a menu entry or a field, a click on a table's text cell: judged as what act sends (pressMeant).
    const meant = pressMeant(screen, action, target);
    if (meant) return assess(screen, meant.action, await this.target(screen, meant.action));
    const judged = assess(screen, action, target);
    // A toolbar button named by its text ("Open"): judged as that button, and acted, logged and recorded by its function code.
    const pressed = action.do === "toolbar" ? toolbarButton(target, action.button)?.id : undefined;
    const rated = pressed && pressed !== action.button ? { ...judged, button: pressed } : judged;
    // An id written nearly right (ctxtX for txtX, MS_MATNR for MS_MATNR-LOW): the guard judged that control, the act goes to it.
    // Not a table column named with a row: act sends it to that row's cell, not to the cell the column was found by.
    const column = action.row !== undefined && !!cellParts(target?.id ?? "");
    // A tab strip's tab (assess.ts stripTab) is already the control acted on: kept.
    return target && !column && !rated.resolved && typeof action.id === "string" && nearMiss(target.id, relativeId(action.id)) ? { ...rated, resolved: target.id } : rated;
  }

  /**
   * What a key SAP GUI has no virtual key for does here: Tab and Shift+Tab move the
   * focus to the next (previous) field that takes input; Space ticks the focused
   * checkbox or selects the row of the focused table cell; Shift+Space selects that row.
   */
  private keyAction(screen: Screen, action: Action): Action {
    const k = localKey(action.key ?? action.value);
    if (k === "tab" || k === "backtab") {
      const to = nextField(screen, k === "backtab");
      if (!to) throw new ActionError('No field takes input in this window: there is nowhere for Tab to go. Put the cursor on a control with {"do":"focus","id":"<id>"}.');
      return { do: "focus", id: to.id };
    }
    const focused = screen.focus ? resolve(screen, screen.focus) : undefined;
    if (k === "space" && focused && (focused.type === "GuiCheckBox" || focused.type === "GuiRadioButton"))
      return { do: "check", id: focused.id, value: focused.type === "GuiRadioButton" ? true : !focused.selected };
    const inRow = focusedRow(screen);
    if (inRow) return { do: "select", id: inRow.table.id, row: inRow.row };
    throw new ActionError(
      `${k === "space" ? "Space" : "Shift+Space"} has no virtual key in SAP GUI, and the cursor is not in a table row${k === "space" ? " or on a checkbox" : ""}. Select a table row with {"do":"select","id":"<table>","row":N}, an ALV grid row with {"do":"grid","id":"<grid>","row":N,"col":"<col>","how":"select"}, tick a checkbox with {"do":"check","id":"<id>"}.`,
    );
  }

  /** No action goes to a session SAP GUI records for a person, whichever host would carry it. */
  private notRecorded(): void {
    if (this.person.recorded.has(this.sid)) throw new ActionError(RECORDING_REFUSAL);
  }

  async act(action: Action): Promise<string> {
    this.notRecorded();
    let ok = false;
    try {
      const done = await this.acting(action);
      ok = true;
      return done;
    } finally {
      this.valueHelp.ran(action, ok);
    }
  }

  private async acting(action: Action): Promise<string> {
    const doing = action.do === "click" ? "press" : action.do;
    const timeoutMs = actTimeoutMs(action);
    // Never on the logon screen: not a key, not a field, not a button.
    const now = await this.screen(true);
    if (this.blocked) throw new ActionError(blockedText(this.blocked));
    if (isLogonScreen(now.program, now.screen)) throw new ActionError(LOGON_REFUSAL);
    if (isDebugger(now)) {
      // Judged again here: nothing outside the allowlist reaches SAP GUI, whatever called act.
      const target = await this.target(now, action);
      assessDebugger(now, action, target, ...this.ownStop());
      const move = debuggerMove(action, target);
      if (move) return this.debuggerStep(now, action, move, target, timeoutMs);
    }
    if (doing === "okcode") {
      if (typeof action.value !== "string") throw new ActionError('okcode needs "value", e.g. {"do":"okcode","value":"/nVA03"}');
      // The host writes the command into wnd[0]'s command field: behind a modal popup SAP ignores it, and it stays there.
      const front = modalFront(now);
      if (front)
        throw new ActionError(
          `The command field is behind a popup, so okcode ${action.value} was not run: ${popupName(now, front)} is open, and SAP takes no command while a popup is open (not /n either). Answer or close the popup first, then send the command again.`,
        );
      const sent = await this.run({ do: "okcode", value: action.value }, `okcode ${action.value}`, timeoutMs);
      // A function code alone inside a transaction: what it did, from the screen, since what a code means differs between
      // screens and systems (GitHub #236).
      const code = action.value.trim();
      if (!screenFunctionCode(code, now.program)) return sent;
      const after = await this.screen(true).catch(() => undefined);
      const outcome = after ? codeOutcome(`okcode ${code}`, fullView(now), fullView(after)) : "";
      return outcome ? `${sent}\n${outcome}` : sent;
    }
    if (doing === "key") {
      if (localKey(action.key ?? action.value)) {
        const instead = this.keyAction(now, action);
        return `key ${String(action.key ?? action.value).trim()}: ${await this.acting({ ...instead, timeout: action.timeout })}`;
      }
      const key = vkeyNumber(action.key ?? action.value);
      // A key written as a button's text: that button is pressed, as assess judged it (buttonOfKey).
      const button = key === undefined ? buttonOfKey(now, action.key ?? action.value) : undefined;
      if (button) return `${await this.acting({ do: "press", id: button.id, timeout: action.timeout })} (the button "${String(action.key ?? action.value).trim()}")`;
      if (key === undefined)
        throw new ActionError(
          'key needs "key": a virtual key number (0 Enter, 3 Back, 4 F4, 8 F8, 12 Cancel) or a function key by name (Enter, F8, Shift+F3, Control+s). Tab moves to the next field (or use {"do":"focus","id":"<id>"}); Space ticks the focused checkbox or selects the focused table row (or use "check", or "select" with "row").',
        );
      return this.run({ do: "key", key }, `key ${key}`, timeoutMs).catch((e: unknown) => {
        throw keyOff(e, now, key);
      });
    }
    const screen = now;
    if (doing === "scroll" && (typeof action.id !== "string" || !action.id.trim())) {
      // Without an id: the one control of the screen that scrolls.
      const all = screen.windows.flatMap((w) => w.controls).filter((c) => (c.type === "GuiShell" && (c.sub === "GridView" || c.sub === "Tree" || c.sub === "AbapEditor")) || c.type === "GuiTableControl" || (c.type === "GuiUserArea" && c.scroll));
      if (all.length !== 1) throw new ActionError(all.length ? `scroll needs "id": one of ${all.map((c) => c.id).join(", ")}.` : "Nothing on this screen scrolls: no grid, table, tree, list or ABAP editor.");
      return this.scroll(all[0] as Control, (action.to ?? "next") as number | string, timeoutMs);
    }
    if (typeof action.id !== "string" || !action.id.trim()) throw new ActionError(`${doing} needs "id": a control id from sap_look`);
    const target = await this.target(screen, action);
    // A column named by one of its cells' ids without the place, with a row: that row's cell, not the first one found.
    if (target && action.row !== undefined && cellParts(target.id) && !/\[\d+,\d+\]$/.test(String(action.id).trim())) {
      const p = cellParts(target.id) as { table: string; field: string };
      return this.acting({ ...action, id: p.table, col: p.field });
    }
    if (!target && action.row !== undefined) {
      // A table's column named as the id, with a row: that table's cell.
      const column = tableOfColumn(screen, action.id);
      if (column) return this.acting({ ...action, id: column.table.id, col: column.col });
    }
    if (!target) throw new ActionError(`No control "${action.id}" on this screen${closestText(closestIds(allControls(screen).map((c) => c.id), String(action.id), 3, false, controlLabels(allControls(screen))))}.${cellHint(screen, String(action.id ?? ""), action.do)} Use an id from sap_look (the screen may have changed).`);
    // A table cell named by its own id with a "row": that row's cell of the same column (#236), or the cell itself.
    const placed = /\[\d+,\d+\]$/.test(String(action.id).trim()) ? cellRow(screen, target, action) : undefined;
    if (placed) {
      const { row: _row, col: _col, ...rest } = action;
      return "same" in placed ? this.acting({ ...rest, id: target.id }) : this.cellInRow(placed, rest, timeoutMs);
    }
    // A list's line by "row" (as the view shows it), or a click on a list's cell: the action on the cell (list.ts), as assess judged it.
    // A row off the screen, or one of a scrolled list the view numbered with a guess: scrolled to, measured (SAP-253).
    const place = this.placeOf(screen, target);
    const listed = listAction(screen, action, target, place);
    if (listed && ("off" in listed || (place && !place.measured))) return this.listRowInView(screen, action, target);
    if (listed) return `${await this.acting(listed.action)}${listed.note}`;
    // A press on a radio button, a menu entry or a field, a click on a table's text cell: what the control takes, as assess judged it.
    const meant = pressMeant(screen, action, target);
    if (meant) return `${await this.acting(meant.action)}${meant.note}`;
    // A toolbar call that names a button of the screen: that button is pressed, as assess judged it (screenButtonOfToolbar).
    const screenButton = screenButtonOfToolbar(screen, action, target);
    if (screenButton) return `${await this.acting({ do: "press", id: screenButton.id, timeout: action.timeout })} (the screen's button "${String(action.button).trim()}")`;
    const id = target.id;
    switch (doing) {
      case "set":
        if (isPassword(target)) throw new ActionError(`${id} is a password field: this server never types a password. Type it yourself.`);
        if (target.type === "GuiOkCodeField") throw new ActionError('The command field takes {"do":"okcode","value":"..."}, not "set".');
        if (target.type === "GuiCheckBox" || target.type === "GuiRadioButton") return this.acting({ ...action, do: "check" });
        if (target.type === "GuiComboBox") return this.acting({ ...action, do: "combo", key: action.value });
        // A text editor has lines (SAP GUI separates them with CR LF); every other field has one.
        // A cell of a table control or of an ALV grid, by row and column.
        if (target.type === "GuiTableControl") return this.tableAct(target, action, (cell) => {
            const { row: _row, col: _col, ...rest } = action;
            return this.acting({ ...rest, id: cell.id });
          }, timeoutMs);
        if (target.type === "GuiShell" && target.sub === "GridView") {
          if (!isRow(action.row) || action.col === undefined) throw new ActionError(`${id} is an ALV grid: "set" into one of its cells needs "row" (a number from 0, from "row N:") and "col" (column id).`);
          const col = gridColumn(target, action.col);
          const single = oneLine(String(action.value ?? ""));
          return this.run({ do: "cell", id, row: action.row, col, value: single.text }, `set row ${action.row}, column ${col} of ${id} = "${single.text}"${single.had ? ` (${ONE_LINE_NOTE})` : ""}`, timeoutMs);
        }
        if (target.type === "GuiShell" && target.sub === "TextEdit") return this.run({ do: "set", id, value: String(action.value ?? "").replace(/\r\n?|\n/g, "\r\n") }, `set ${id}`, timeoutMs);
        if (target.type === "GuiShell" && target.sub === "AbapEditor") {
          // Lines are the editor's own numbers, from 1. A value with line breaks replaces the line with several.
          const value = String(action.value ?? "").replace(/\r\n?|\n/g, "\r\n");
          if (action.row !== undefined) {
            if (!Number.isInteger(action.row) || action.row < 1) throw new ActionError(`${id} is an ABAP editor: "row" is the line number from 1, as "line N:" shows it.`);
            const count = target.editor?.lineCount;
            if (typeof count === "number" && count > 0 && action.row > count) throw new ActionError(`line ${action.row}: ${id} has ${count} lines (1 to ${count}).`);
            return this.run({ do: "editor", id, row: action.row, value }, `set line ${action.row} of ${id}`, timeoutMs);
          }
          return this.run({ do: "editor", id, value }, `typed into ${id}`, timeoutMs);
        }
        if (!SET_TYPES.has(target.type))
          throw new ActionError(`${id} is a ${target.type}, not a field: "set" types into fields only, or into a table's or grid's cell given "row" and "col". Use "press" for a button, "select" for a tab or a menu entry.`);
        // SAP GUI answers a read-only field with "The method got an invalid argument": say why instead.
        if (target.changeable === false) throw new ActionError(readOnlyText(id, screen));
        const single = oneLine(String(action.value ?? ""));
        return this.run({ do: "set", id, value: single.text }, `set ${id} = "${single.text}"${single.had ? ` (${ONE_LINE_NOTE})` : ""}`, timeoutMs);
      case "press":
        // A click on a grid's cell (live: "click" with row and col on FB02's line items) puts the cursor there and selects the row.
        if (target.type === "GuiShell" && target.sub === "GridView" && action.row !== undefined) return this.acting({ ...action, do: action.col === undefined ? "select" : "grid", how: "select" });
        if (target.type === "GuiTableControl" && action.row !== undefined) return this.acting({ ...action, do: "grid", how: action.col === undefined ? "select" : "cell" });
        // A click on a tree's node selects it (assess judged it as that tree select).
        if (target.type === "GuiShell" && target.sub === "Tree" && action.node !== undefined) return this.acting({ ...action, do: "tree", how: "select" });
        // A tab is clicked to open it: that is "select" (live, MM02's tabs, 2026-11-25).
        if (target.type === "GuiTab" || target.type === "GuiTabStrip") return this.acting({ ...action, do: "select" });
        {
          const kind = kindRefusal(action, target);
          if (kind) throw new ActionError(kind);
        }
        return this.run({ do: doing, id }, `${doing} ${id}`, timeoutMs);
      case "select": {
        // A tab strip with the tab in "value": that tab, found as assess found it (the guard judged that tab).
        if (target.type === "GuiTabStrip") return this.acting({ ...action, do: "select", id: stripTab(screen, target, action.value).id });
        // A row of a table control or of an ALV grid, as a click on its row selector does.
        if (action.row !== undefined) {
          const on = action.value === undefined || !(action.value === false || action.value === "false" || action.value === "" || action.value === 0);
          if (target.type === "GuiTableControl") return this.selectRow(target, action.row, on, timeoutMs);
          if (target.type === "GuiShell" && target.sub === "GridView") {
            if (!isRow(action.row)) throw new ActionError('"row" is a row number from 0, as the grid shows it ("row N:")');
            // Unselecting clears the grid's whole selection (ClearSelection: its rows, columns and cells): the answer says so.
            return this.run({ do: "grid", id, row: action.row, col: "", how: on ? "select" : "unselect" }, on ? `selected row ${action.row} of ${id}` : `cleared the selection of ${id} (all rows and columns)`, timeoutMs);
          }
        }
        if (target.type === "GuiButton") return this.acting({ ...action, do: "press" });
        if (target.type === "GuiCheckBox") return this.acting({ ...action, do: "check" });
        const kind = kindRefusal(action, target);
        if (kind) throw new ActionError(kind);
        return this.run({ do: doing, id }, `${doing} ${id}`, timeoutMs);
      }
      case "focus":
      case "f4":
        return this.run({ do: doing, id }, `${doing} ${id}`, timeoutMs);
      case "check": {
        const value = action.value === undefined ? true : action.value === true || action.value === "true" || action.value === "x" || action.value === "X" || action.value === 1;
        // A table's cell by row and column (P2P-04: the table, row 0, col 70): that cell is ticked, as set and combo find theirs.
        if (target.type === "GuiTableControl" && isRow(action.row) && action.col !== undefined && action.col !== null && String(action.col).trim() !== "")
          return this.tableAct(target, action, (cell) => {
            const { row: _row, col: _col, ...rest } = action;
            return this.acting({ ...rest, id: cell.id });
          }, timeoutMs);
        if (target.type !== "GuiCheckBox" && target.type !== "GuiRadioButton") {
          // A text cell of a table with a row selector (MM02's "Select View(s)"): its row is selected, as a person ticks it.
          // Ticking and selecting a row both only change input (assess judges "check" so); the answer says it was the row.
          const cell = cellParts(target.id);
          const table = cell && screen.windows.flatMap((w) => w.controls).find((c) => c.id === cell.table && c.type === "GuiTableControl");
          if (cell && table?.rowSelect) return `${await this.selectRow(table, (table.firstRow ?? 0) + cell.vrow, value, timeoutMs)} (the row of ${lastSegment(target.id)}, which is no checkbox)`;
          throw new ActionError(notCheckable(screen, target, action));
        }
        return this.run({ do: "check", id, value }, `${value ? "checked" : "unchecked"} ${id}`, timeoutMs);
      }
      case "combo": {
        // A dropdown in a table control's cell, by row and column (live, FB50's D/C column, 2026-11-25).
        if (target.type === "GuiTableControl")
          return this.tableAct(target, action, (cell) => {
            const { row: _row, col: _col, ...rest } = action;
            return this.acting({ ...rest, id: cell.id });
          }, timeoutMs);
        if (target.type !== "GuiComboBox") throw new ActionError(`${id} is a ${target.type}, not a dropdown.`);
        const entries = target.entries ?? [];
        // No key: the entries, and nothing is chosen.
        if (action.key === undefined && action.value === undefined)
          return entries.length ? `${id} has ${entries.length} entries: ${entries.map(([k, v]) => `${k.trim()}:${v.trim()}`).join(", ")}` : `${id} has no entries`;
        // By key, or by the text the dropdown shows.
        const wanted = String(action.key ?? action.value ?? "");
        const byText = entries.filter(([, v]) => v.trim().toLowerCase() === wanted.trim().toLowerCase());
        const key = entries.find(([k]) => k === wanted) ?? entries.find(([k]) => k.trim() === wanted.trim()) ?? (byText.length === 1 ? byText[0] : undefined);
        // Entries may share a text (VF01 on S/4HANA: G2 and JGL are both "Credit Memo"): the text names none of them.
        if (!key && byText.length > 1) throw new ActionError(`"${wanted.trim()}" is ambiguous in ${id}: ${byText.map(([k]) => k.trim()).join(", ")} (each "${byText[0]?.[1].trim()}"). Give the key of the entry you mean.`);
        if (entries.length && !key) throw new ActionError(`No entry "${wanted}" in ${id}. Entries: ${entries.map(([k, v]) => `${k.trim()}:${v.trim()}`).join(", ")}`);
        return this.run({ do: "combo", id, key: key?.[0] ?? wanted }, `combo ${id} = "${(key?.[0] ?? wanted).trim()}"`, timeoutMs);
      }
      case "dblclick":
        if (action.node !== undefined) return this.acting({ ...action, do: "tree", how: "double" });
        if (action.row !== undefined) return this.acting({ ...action, do: "grid", how: "double" });
        return this.run({ do: "dblclick", id }, `double-click ${id}`, timeoutMs);
      case "tree": {
        // "item", "click" or "cell" with "col": the node's item, which "col" without "how" clicks (Opus, SPRO: 2 failed calls).
        const item = action.col !== undefined && action.col !== null && String(action.col).trim() !== "";
        const how = action.how === undefined || (item && /^(item|click|cell)$/i.test(String(action.how).trim())) ? "double" : action.how;
        if (!["double", "select", "expand", "collapse"].includes(how))
          throw new ActionError(`tree "how" is double, select, expand or collapse. An item of a node (an IMG activity) is clicked with "col" and no "how": {"do":"tree","id":"${id}","node":"${action.node === undefined ? "<key>" : String(action.node).trim()}","col":"2"}.`);
        // A node named by the texts from the top down to it: the host walks down, expanding each (SAP-138).
        if (typeof action.path === "string" && action.path) {
          const what = action.col && how !== "expand" ? `tree item ${String(action.col).trim()} of the node at ${action.path}` : `tree ${how} along ${action.path}`;
          return this.run({ do: "tree", id, path: action.path, how, ...(action.col ? { col: action.col } : {}) }, `${what} in ${id}`, timeoutMs);
        }
        if (action.node === undefined) throw new ActionError('tree needs "node": the key shown as {node <key>}, or "path": the texts of the nodes from the top down to it');
        // An item (SPRO's documentation or activity icon) is named as such: the host clicks a link once (ClickLink).
        const what = action.col && how !== "expand" && how !== "collapse" ? `tree item ${String(action.col).trim()} of node ${String(action.node).trim()}` : `tree ${how} node ${String(action.node).trim()}`;
        return this.run({ do: "tree", id, node: String(action.node), how, ...(action.col ? { col: action.col } : {}) }, `${what} in ${id}`, timeoutMs);
      }
      case "grid": {
        if (target.type === "GuiTableControl") {
          // A table control is no ALV grid: its rows are selected by their row selector, its cells are controls.
          const how = action.how ?? "double";
          if (how === "select") return this.selectRow(target, action.row, true, timeoutMs);
          if (!["double", "cell"].includes(how)) throw new ActionError('grid "how" is double, select or cell');
          return this.tableAct(target, action, (cell) => this.run({ do: how === "cell" ? "focus" : "dblclick", id: cell.id }, `${how === "cell" ? "cursor on" : "double-click"} ${cell.id}`, timeoutMs), timeoutMs);
        }
        // A row with no column: the row's first column, as a person double-clicks or selects a line anywhere on it
        // (bench 2026-12-09: 8 refusals "grid needs row and col", each a turn).
        // Only an ALV grid has "grid" calls: anything else answered DISP_E_UNKNOWNNAME from COM (field test 2026-12-12).
        if (target.type !== "GuiShell" || target.sub !== "GridView")
          throw new ActionError(`${id} is a ${target.type}${target.sub ? ` (${target.sub})` : ""}, not an ALV grid or a table control: "grid" works only on those. Use "dblclick" to open it, "focus" to put the cursor on it.`);
        const first = !action.col && isRow(action.row) ? target.grid?.cols[0] : undefined;
        if (first) return this.acting({ ...action, col: first });
        // A column with no row: the column is selected, as "grid" with "col" alone clicks its header on Web GUI. The
        // grid's Total, Sort and Filter work on the selected columns (0.9.0 check: 5 failed calls on the report
        // tasks; REP-07 then added its totals up by hand). Judged as any grid action is (assess: a selection).
        if (action.row === undefined && typeof action.col === "string" && action.col.trim() && (action.how === undefined || action.how === "select")) {
          const named = action.col.trim();
          const col = gridColumn(target, named);
          return this.run<{ selected?: unknown }>({ do: "gridcol", id, col }, (answered) => columnSelected(id, named, col, answered?.selected), timeoutMs);
        }
        if (!isRow(action.row) || typeof action.col !== "string") throw new ActionError('grid needs "row" (a number from 0, from "row N:") and "col" (column id, e.g. "VBELN"); "col" alone with "how":"select" selects the column');
        const how = action.how ?? "double";
        // "cell": the cursor on the cell, nothing opened or selected (as on a table control).
        if (!["double", "select", "cell"].includes(how)) throw new ActionError('grid "how" is double, select or cell');
        const col = target.type === "GuiShell" && target.sub === "GridView" ? gridColumn(target, action.col) : action.col;
        return this.run({ do: "grid", id, row: action.row, col, how }, `grid ${how} row ${action.row}, column ${action.col} in ${id}`, timeoutMs);
      }
      case "scroll":
        return this.scroll(target, (action.to ?? "next") as number | string, timeoutMs);
      case "toolbar":
      {
        if (typeof action.button !== "string") throw new ActionError('toolbar needs "button": the id shown as {<id>}');
        // A menu button: "value" is the entry to choose; without it the answer is the menu's entries.
        // Trimmed as the guard judged it (assess.ts toolbarEntry).
        const entry = toolbarEntry(action.value);
        this.coveredCheck(screen, id, "toolbar");
        this.last = undefined;
        this.treeFrom = {};
        // The button the guard judged: by its id, or by its text when the agent wrote that (assess.ts toolbarButton).
        const button = toolbarButton(target, action.button)?.id ?? action.button;
        // A button the control was not read with, which SAP GUI refuses with no word: said with the buttons there are.
        const r = await this.send<{ menu?: [string, string][] }>({ do: "toolbar", id, button, ...(entry ? { menu: entry } : {}) }, timeoutMs).catch((e: unknown) => {
          throw refusedToolbarPress(e, screen, target, String(button).trim(), id) ?? e;
        });
        if (r?.menu)
          return r.menu.length
            ? `${button} in ${id} is a menu: ${r.menu.map(([, t]) => t).join(", ")}. Choose one with "value", e.g. {"do":"toolbar","id":"${id}","button":"${button}","value":"${r.menu[0]?.[1]}"}.`
            : `${button} in ${id} is a menu, and SAP GUI gave none of its entries.`;
        return entry ? `toolbar button ${button} in ${id}, menu entry "${entry}"` : `toolbar button ${button} in ${id}`;
      }
      default:
        throw new ActionError(`Unknown action "${doing}". SAP GUI takes: set, press, key, select, check, combo, okcode, f4, focus, dblclick, tree, grid, toolbar, scroll.`);
    }
  }

  /** Selects (or unselects) a table control's row, by its number from the table's first row. */
  private async selectRow(table: Control, row: unknown, on: boolean, timeoutMs: number): Promise<string> {
    if (!isRow(row)) throw new ActionError(`"row" is a row number from 0, counted from the table's first row, e.g. {"do":"select","id":"${table.id}","row":0}`);
    const total = table.rowCount;
    if (typeof total === "number" && (row as number) >= total) throw new ActionError(`row ${row}: ${table.id} has ${total} rows (0 to ${total - 1}).`);
    return this.run({ do: "selectrow", id: table.id, row, value: on }, `${on ? "selected" : "unselected"} row ${row} of ${table.id}`, timeoutMs);
  }

  /** Finds a table control's cell by row and column, scrolling the row into view first when needed, and acts on it. */
  private async tableAct(table: Control, action: Action, then: (cell: Control) => Promise<string>, timeoutMs: number): Promise<string> {
    if (action.row === undefined || action.col === undefined)
      throw new ActionError(`${table.id} is a table: give "row" (from 0) and "col" (field name or column title), or the cell's own id from sap_look (e.g. ${table.id}/txt<FIELD>[col,row]).`);
    const row = Number(action.row);
    let screen = await this.screen(true);
    // Before the row is scrolled into view: behind a popup the scroll would be ignored, or sent for nothing.
    this.coveredCheck(screen, table.id, String(action.do));
    let current = this.strict(screen, table.id) ?? table;
    let found = tableCell(screen, current, row, action.col);
    if ("scroll" in found) {
      await this.scroll(current, row, timeoutMs);
      screen = await this.screen();
      current = this.strict(screen, table.id) ?? current;
      found = tableCell(screen, current, row, action.col);
      if ("scroll" in found) throw new ActionError(`row ${row} of ${table.id} could not be scrolled into view.`);
    }
    return then(found.cell);
  }

  /**
   * The action on the cell of row `m.row` in column `m.col` (cellRow): the row is scrolled into view first when
   * needed. The cell found must be of the field and the kind the id named: the guard judged that kind.
   */
  private async cellInRow(m: Exclude<CellRow, { same: true }>, rest: Action, timeoutMs: number): Promise<string> {
    let screen = await this.screen(true);
    this.coveredCheck(screen, m.table.id, String(rest.do));
    let table = this.strict(screen, m.table.id) ?? m.table;
    let found = tableCell(screen, table, m.row, m.col);
    let scrolled = "";
    if ("scroll" in found) {
      await this.scroll(table, m.row, timeoutMs);
      screen = await this.screen();
      table = this.strict(screen, m.table.id) ?? table;
      found = tableCell(screen, table, m.row, m.col);
      if ("scroll" in found) throw new ActionError(`row ${m.row} of ${table.id} could not be scrolled into view. Nothing was done to the cell.`);
      scrolled = " (scrolled to it)";
    }
    if (found.cell.type !== m.type || cellParts(found.cell.id)?.field !== m.field)
      throw new ActionError(`row ${m.row} of ${table.id} has ${found.cell.id} in column ${m.col}, another kind of cell than the id named${scrolled}. Nothing was done to it: look at the table and use the cell id the view shows.`);
    let done: string;
    try {
      done = await this.acting({ ...rest, id: found.cell.id });
    } catch (e) {
      // A refusal after the scroll says so: the agent's cell ids now name other rows.
      throw cellRowFailed(e, m.row, table.id, m.at, scrolled);
    }
    return `${done}${cellRowNote(m.row, table.id, m.at, scrolled)}`;
  }

  /**
   * A control of a window behind a modal popup: SAP GUI scripting takes the call and SAP ignores it (field test
   * 2026-12-12: "select tabpTAB2" answered while the popup stayed open). Refused at once, naming the popup, as Web GUI
   * does. Checked where a step is sent, after the action itself was judged sound; a scroll only reads (not checked).
   */
  private coveredCheck(screen: Screen, id: string, doing: string): void {
    const covered = behindPopup(screen, id, doing);
    if (covered) throw new ActionError(covered);
  }

  private async run<T = unknown>(action: Record<string, unknown>, note: string | ((answered: T) => string), timeoutMs = ACT_MS): Promise<string> {
    if (typeof action.id === "string") this.coveredCheck(await this.screen(true), action.id, SENT_AS[String(action.do)] ?? String(action.do));
    const prior = this.last;
    this.last = undefined;
    const local = prior && Date.now() - prior.at < FRESH_MS ? typed(prior.screen, action) : undefined;
    // Another screen may follow: a tree's paging belongs to the screen it was asked on.
    if (!local) this.treeFrom = {};
    // Sent from outside the debugger: a stop in the classic debugger that a read right after finds is this step's.
    const arm = !local && !!prior && !isDebugger(prior.screen);
    this.armed = undefined;
    // The number a debugger's title names: which debugger holds this session if the step stops (asked once).
    if (!local && this.watch && !this.debug.numbers?.has(this.sid)) {
      const n = await this.ask<SessionFacts>("info").then((f) => f.sessionNumber, () => undefined);
      if (n) this.debug.numbers?.set(this.sid, n);
    }
    const answered = await this.watched(this.send<T>(action, timeoutMs, !local));
    if (arm) this.armed = Date.now();
    // Typing into a field or moving the cursor stays in SAP GUI: the screen is the one read, with that change.
    if (local) this.last = { at: Date.now(), screen: local, typed: true, sent: this.sent };
    return typeof note === "function" ? note(answered) : note;
  }

  async screenshot(): Promise<Buffer> {
    // Password fields boxed always, listed fields with SAP_MASK_FIELDS (sapgui/mask.ts).
    const m = masker();
    const shot = () => this.ask<{ png: string; mask?: SapGuiMask }>("screenshot", { mask: maskAsk(m) });
    if (!m.on) {
      const r = await shot();
      return boxSapGui(Buffer.from(r.png, "base64"), r.mask, m);
    }
    // The screen, for the values it holds and what its grids and trees show: read on the side, so that the next look
    // and action find it as it was. Read before and after the picture, as the browser's is (browser/mask.ts
    // maskedShot): a person who scrolls a grid between the read and the picture shows rows the read does not have,
    // and a grid judged safe from the rows before would stay unboxed. A screen that changed is taken once more.
    const read = async () => {
      const screen = listsOnly(await this.ask<Screen>("screen", Object.keys(this.treeFrom).length ? { treeFrom: this.treeFrom } : {}));
      m.learnView(fullView(screen));
      return { screen, as: screenKey(screen) };
    };
    let before = await read();
    for (let i = 0; i < 2; i++) {
      // The host says where the fields are right before it takes the picture (host-lib.ps1 Op-Screenshot). A person who
      // scrolls the screen, drags a splitter or resizes the window in between moves a field away from its box, and no
      // read says so. A second picture's places, said right after the first picture, must be the first's: the boxes
      // then hold for it. Without a box to draw, a field that moves shows nothing listed (a scroll adds no field).
      const r = await shot();
      const next = r.mask && maskedControls(r.mask, m, before.screen).length ? await shot() : r;
      const after = await read();
      if (after.as === before.as && screenKey(r.mask) === screenKey(next.mask)) return boxSapGui(Buffer.from(r.png, "base64"), r.mask, m, after.screen);
      before = after;
    }
    throw new ActionError(SHOT_MOVING_REFUSAL);
  }

  /**
   * What a person does in this window, as SAP GUI's own recorder writes it down, read at stop (person.ts). The
   * recording has a host of its own (PersonHosts), closed once SAP GUI's recorder is off.
   */
  async watchPerson(_busy: () => boolean, on: (step: ObservedStep) => void | Promise<void>): Promise<PersonWatcher> {
    const rec = this.person.open();
    const recorded = this.person.recorded;
    recorded.set(this.sid, (recorded.get(this.sid) ?? 0) + 1);
    let held = true;
    const over = async () => {
      if (held) {
        held = false;
        const n = (recorded.get(this.sid) ?? 1) - 1;
        if (n > 0) recorded.set(this.sid, n);
        else recorded.delete(this.sid);
      }
      await this.person.close(rec);
    };
    try {
      return await watchSapGui((op, params) => rec.request(op, { session: this.sid, ...params }), explain, () => this.look({ compact: false }), on, over);
    } catch (e) {
      await over();
      throw e;
    }
  }

  async close(): Promise<void> {
    // The host is shared by every session of the surface and stops with the server.
  }
}

/** A session's host requests as one line, the longest op first; undefined when there are none. */
export function hostTiming(ops: HostOp[]): string | undefined {
  if (!ops.length) return undefined;
  const by = new Map<string, { n: number; ms: number }>();
  for (const o of ops) {
    const s = by.get(o.op) ?? { n: 0, ms: 0 };
    s.n++;
    s.ms += o.ms;
    by.set(o.op, s);
  }
  const ms = (n: number) => n.toLocaleString("en-US");
  const parts = [...by.entries()].sort((a, b) => b[1].ms - a[1].ms).map(([op, s], i) => `${op} ${s.n}× ${ms(s.ms)}${i === 0 ? " ms" : ""}`);
  return `host: ${parts.join(", ")}`;
}

const OPTIONS = 'SAP Logon > Options > Accessibility & Scripting > Scripting';

function setting(local: DoctorLocal, name: string): { value: number | undefined; where: string } {
  const s = local.settings[name];
  return { value: s?.value, where: s ? (s.where === "HKLM" ? " (set machine-wide by an administrator)" : "") : " (SAP GUI's default)" };
}

const POLICY_HELP =
  "The host script calls SAP GUI's COM objects, which needs PowerShell's Full Language mode. Ask your IT team to allow this server's script (an AppLocker or App Control rule for its folder, or for its publisher once it is signed), or use Web GUI or Fiori in Chrome, which need no PowerShell";

/** What a Windows policy does to the PowerShell host, as a doctor line; undefined when PowerShell could not be asked and the host itself must tell. */
export function policyCheck(p: PowershellPolicy): DoctorCheck | undefined {
  const check = "PowerShell may run the host";
  const locker = p.appLocker ? "; AppLocker is active on this machine (its service AppIDSvc is running)" : "";
  if (p.languageMode === "FullLanguage") return { ok: true, check, detail: `yes, in Full Language mode${p.appLocker ? "; AppLocker is active and allows it" : ""}` };
  if (p.languageMode) return { ok: false, check, detail: `no, PowerShell runs in ${p.languageMode.replace(/Language$/, " Language")} mode: a Windows policy (AppLocker or App Control) restricts scripts${locker}`, fix: `${POLICY_HELP}.` };
  if (/blocked by group policy|AppLocker|Software Restriction|EPERM|EACCES|Access is denied/i.test(p.error ?? ""))
    return { ok: false, check, detail: `no, Windows blocked powershell.exe (${p.error?.replace(/\.$/, "")}): AppLocker or a software restriction policy stops it`, fix: `${POLICY_HELP}.` };
  return undefined;
}

/**
 * SAP GUI's checks, one line each: `detail` says what was found, `fix` what to do about a failed one
 * (doctor prints it after a →). The check names are what docs/faq.md lists them by; a name that is a
 * statement ("SAP GUI is running") gets an answer ("yes", "no, …") so the line reads as one sentence.
 */
export async function doctor(host: Transport, policy: () => Promise<PowershellPolicy | undefined> = async () => undefined): Promise<DoctorCheck[]> {
  const out: DoctorCheck[] = [];
  // First what Windows lets PowerShell do: under a restricting policy the host script cannot even start.
  const allowed = await policy()
    .then((p) => (p ? policyCheck(p) : undefined))
    .catch(() => undefined);
  if (allowed) out.push(allowed);
  if (allowed && !allowed.ok) return out;
  let local: DoctorLocal;
  try {
    local = await host.request<DoctorLocal>("doctor-local", {}, 30_000);
  } catch (e) {
    return [...out, { ok: false, check: "PowerShell host", detail: (e as Error).message.replace(/\.$/, ""), fix: "Allow Windows PowerShell 5.1 (powershell.exe) to run: the server talks to SAP GUI through it." }];
  }
  if (!allowed && local.languageMode && local.languageMode !== "FullLanguage")
    out.push({ ok: false, check: "PowerShell may run the host", detail: `no, PowerShell runs in ${local.languageMode} mode`, fix: `${POLICY_HELP}.` });
  // Constrained mode is said above; otherwise a box reader that does not compile hides a connection SAP dropped.
  if (local.boxReader !== undefined && (!local.languageMode || local.languageMode === "FullLanguage"))
    out.push({ ok: false, check: "SAP GUI's message boxes can be read", detail: `no (${local.boxReader.replace(/\.$/, "") || "no reason given"}), so a connection SAP dropped is not seen`, fix: "Let Windows PowerShell compile C# (Add-Type); until then, check SAP GUI for a message when an action seems to do nothing." });
  const running = local.processes.length > 0;
  out.push(running ? { ok: true, check: "SAP GUI is running", detail: `yes (${local.processes.join(", ")})` } : { ok: false, check: "SAP GUI is running", detail: "no", fix: "Start SAP Logon and log on to a system." });

  const scripting = setting(local, "UserScripting");
  const attach = setting(local, "WarnOnAttach");
  const connection = setting(local, "WarnOnConnection");

  let engine: DoctorEngine | undefined;
  let engineError = "";
  if (running) {
    try {
      engine = await host.request<DoctorEngine>("doctor-engine", {}, 30_000);
    } catch (e) {
      engineError = (e as Error).message;
    }
  }
  const check = "Scripting is on in SAP GUI";
  const enable = `Tick "Enable scripting" in ${OPTIONS}, then restart SAP Logon`;
  out.push(
    scripting.value === 0
      ? { ok: false, check, detail: `no, it is off${scripting.where}`, fix: `${enable}.` }
      : !running
        ? { ok: true, check, detail: `yes in its settings${scripting.where} (SAP GUI does not run, so it is not checked there)` }
        : engine?.engine
          ? { ok: true, check, detail: `yes${scripting.where}` }
          : { ok: false, check, detail: `no, SAP GUI offers no scripting object (${(engineError || engine?.error || "no reason given").replace(/\.$/, "")})`, fix: `${enable}; run this server as the same Windows user, in the same desktop session, not as administrator.` },
  );

  // As discovery goes (sapguiSurface): one system whose sessions scripting sees is enough to read; the others are named.
  const cons = engine?.connections ?? [];
  const name = (c: { description: string }) => c.description || "a connection";
  const open = cons.filter((c) => !c.disabledByServer && c.sessions > 0);
  const blocked = cons.filter((c) => !open.includes(c));
  const visible = open.reduce((n, c) => n + c.sessions, 0);
  const system = "Scripting is allowed on the SAP system";
  const param = (names: string) => `Set profile parameter sapgui/user_scripting = TRUE on ${names} (transaction RZ11, and the default profile to keep it), then log on again.`;
  out.push(
    !engine?.engine
      ? { ok: false, check: system, detail: "not checked (SAP GUI scripting is not reachable)" }
      : !cons.length
        ? { ok: false, check: system, detail: "no SAP system is logged on", fix: "Log on to a system in SAP Logon." }
        : open.length
          ? { ok: true, check: system, detail: `yes, ${visible} session(s) on ${open.map(name).join(", ")}${blocked.length ? `; none visible on ${blocked.map(name).join(", ")}` : ""}` }
          : { ok: false, check: system, detail: `no, scripting sees no session on ${blocked.map(name).join(", ")}`, fix: param(blocked.map(name).join(", ")) },
  );

  // The host asks SAP GUI for its engine once; its reads on threads share it, or each asks again (host-lib.ps1 Share-Engine).
  const share = engine?.share;
  if (share && share.via !== "none") {
    const check = "Reads on threads share SAP GUI's engine";
    out.push(
      share.via === "git"
        ? { ok: true, check, detail: "yes (COM's Global Interface Table): the host asks SAP GUI for it once" }
        : {
            ok: false,
            check,
            detail: `no (${(share.why || "no reason given").replace(/\.$/, "")}): each asks SAP GUI again, and a SAP system that forces the scripting notice makes SAP GUI ask you each time`,
            ...(/compile|Add-Type/i.test(share.why ?? "") ? { fix: "Let Windows PowerShell compile C# (Add-Type)." } : {}),
          },
    );
  }

  const notice = (s: { value: number | undefined; where: string }, check: string, box: string, more = "") =>
    out.push(s.value === 0 ? { ok: true, check, detail: `yes${s.where}` } : { ok: false, check, detail: `no, it is on${s.where}, so SAP GUI asks for a click each time`, fix: `Untick "${box}" in ${OPTIONS}.${more}` });
  notice(attach, 'Notice "a script is attaching" is off', "Notify when a script attaches to SAP GUI", " If SAP GUI still asks each time, the SAP system forces it (sapgui/user_scripting_force_notification): ask your SAP basis team.");
  notice(connection, 'Notice "a script opens a connection" is off', "Notify when a script opens a connection");
  return out;
}

/**
 * The ids of a connection's sessions that answer nothing: those the host read before they stopped, then, for the
 * ones it never read (it was started again since), the ids discovery saw there earlier that are gone now.
 */
export function stoppedIds(con: SessionsFacts["connections"][number], seen: Set<string>): string[] {
  const stopped = con.stopped ?? [];
  const known = stopped.flatMap((s) => (s.id ? [s.id] : []));
  const answering = new Set(con.sessions.map((s) => s.id));
  const unread = stopped.length - known.length;
  const before = [...seen].filter((id) => id.startsWith(`${con.id}/`) && !answering.has(id) && !known.includes(id));
  // Seen ids of sessions closed since are no longer listed once nothing is stopped.
  if (!stopped.length) for (const id of before) seen.delete(id);
  return [...known, ...before.slice(0, unread)];
}

/**
 * The id of Debugger > Exit (Application continues running) in a debugger, found by its text (menu entries are
 * not in a read: asked one by one, menu[12] first, where ECC has it); undefined in another logon language.
 */
export async function exitEntry(side: Transport, debuggerId: string): Promise<string | undefined> {
  for (const i of [12, ...Array.from({ length: 20 }, (_, k) => k).filter((k) => k !== 12)]) {
    const id = `wnd[0]/mbar/menu[0]/menu[${i}]`;
    const r = await side.request<{ found?: boolean; control?: Control }>("describe", { session: debuggerId, control: id }, 5000).catch(() => undefined);
    if (r?.found && EXIT_RUNNING.test((r.control?.text ?? "").trim())) return id;
    if (!r?.found && i !== 12) return undefined;
  }
  return undefined;
}

/**
 * Drops the debugger stops discovery shows are over: a stop the debugger no longer holds (the debugged session
 * answers: the user moved it on), an idle debugger that closed. Only the server's own stop may be stepped on as its own.
 */
export function forget(debug: DebugStops, con: SessionsFacts["connections"][number], stopped: string[]): void {
  const answering = (id: string) => con.sessions.some((s) => s.id === id && !s.busy && !s.debugger);
  const inCon = (id: string) => id.startsWith(`${con.id}/`);
  for (const [dbg, { held }] of debug.own) {
    if (inCon(dbg) && (answering(held) || (!stopped.includes(dbg) && !con.sessions.some((s) => s.id === dbg && s.debugger)))) debug.own.delete(dbg);
  }
  for (const dbg of [...debug.idle.keys()]) if (inCon(dbg) && !stopped.includes(dbg)) debug.idle.delete(dbg);
  // A window answers at the id an Exit closed (SAP GUI reuses ids): the Exit is over.
  for (const dbg of [...(debug.exited?.keys() ?? [])]) if (con.sessions.some((s) => s.id === dbg)) debug.exited?.delete(dbg);
}

export function sapguiSurface(env: Record<string, string | undefined>, options: SapguiOptions = {}): Surface {
  const windows = (options.platform ?? process.platform) === "win32";
  let host = options.transport;
  const transport = (): Transport => (host ??= new PsHost(env));
  // The second host that watches an action for a breakpoint: started on the first action that takes a while.
  let side = options.watchTransport;
  const watch = (): Transport => (side ??= new PsHost(env));
  // The hosts of person recordings still open: closed with the surface too.
  const recording = new Set<Transport>();
  const person: PersonHosts = {
    open: () => {
      const h = options.recordTransport?.() ?? new PsHost(env);
      recording.add(h);
      return h;
    },
    close: async (h) => {
      recording.delete(h);
      await h.close();
    },
    recorded: new Map(),
  };
  // Every session id discovery has seen: a host started after a session stopped cannot read that session's id.
  const seen = new Set<string>();
  const debug: DebugStops = { own: new Map(), idle: new Map(), numbers: new Map(), expired: new Set(), exited: new Map() };
  // For the texts of a stop only: the guard decides (core/guard.ts). Off on a system SAP_WRITE_SYSTEMS does not name.
  const off = (env.SAP_WRITE?.trim() || "on").toLowerCase() !== "on";
  let writeSystems: string[] = [];
  try {
    writeSystems = policyFromEnv(env).writeSystems ?? [];
  } catch {
    // A setting the server does not start with.
  }
  const writesOff = (session: SessionInfo) => off || unlistedWriteSystem({ writeSystems }, session) !== undefined;
  return {
    name: "sapgui",
    async discover() {
      if (!windows) return [];
      let facts: SessionsFacts;
      try {
        facts = await transport().request<SessionsFacts>("sessions", {}, READ_TIMEOUT_MS);
      } catch (e) {
        // No SAP GUI open is not an error: the user may only work in a browser.
        if (e instanceof HostError && e.code === "NO_SAPGUI") return [];
        // SAP GUI is open and gives no scripting object: the user must know, or the answer reads "no SAP session".
        if (e instanceof HostError && (e.code === "SCRIPTING_OFF" || e.code === "NO_ENGINE")) throw new Error(SCRIPTING_OFF);
        throw e;
      }
      // Connections are open, yet scripting sees no session: the SAP system does not allow it.
      const visible = facts.connections.reduce((n, c) => n + c.sessions.length + (c.stopped?.length ?? 0), 0);
      if (!visible && facts.connections.length) throw new Error(SCRIPTING_OFF);
      const out: SessionInfo[] = [];
      for (const con of facts.connections) {
        // A dropped connection is the link of all its sessions, whichever of them shows the box.
        const dropped = con.sessions.map((s) => blockingBox(s.boxes, s.connectionString, s.windows)).find((b) => b?.dropped);
        con.sessions.forEach((s, i) => {
          if (s.sessionNumber) debug.numbers?.set(s.id, s.sessionNumber);
          const n = s.sessionNumber || i + 1;
          // A connection opened by connection string has no description: name it by its system.
          const name = con.description || (s.system ? `${s.system}${s.client ? ` (${s.client})` : ""}` : con.id);
          out.push(sessionInfo(s, `SAP GUI ${name}, session ${n}`, dropped ?? blockingBox(s.boxes, s.connectionString, s.windows)));
        });
        // A session stopped in the ABAP Debugger answers nothing: listed by the id it had, so the agent knows why.
        const stopped = stoppedIds(con, seen);
        for (const id of stopped) {
          const name = con.description || con.id;
          const dbg = holdingDebugger(con, debug.numbers?.get(id));
          const idle = debug.idle.get(id);
          const title = debug.exited?.has(id) ? "(ABAP Debugger closed with Exit; its program runs on)" : idle !== undefined ? `(ABAP Debugger, idle: its program ended; it closes when ${idle ? `${PREFIX}${idle}` : "the debugged session"} leaves its transaction with /n)` : dbg ? `(stopped in the ABAP Debugger, session ${PREFIX}${dbg.id})` : "(does not answer)";
          out.push({ id: PREFIX + id, surface: "sapgui", where: `SAP GUI ${name}`, title });
        }
        forget(debug, con, stopped);
      }
      for (const s of out) seen.add(s.id.slice(PREFIX.length));
      // The session the user is in comes first: the registry makes the first one active.
      const active = PREFIX + facts.active;
      return [...out.filter((s) => s.id === active), ...out.filter((s) => s.id !== active)];
    },
    async open(session) {
      if (!windows) throw new Error("SAP GUI for Windows needs Windows.");
      return new SapguiDriver(session, transport(), watch, options.watchMs, debug, writesOff(session), person, options.recall !== false);
    },
    async doctor() {
      if (!windows)
        return [{ ok: false, check: "SAP GUI for Windows", detail: "needs Windows", fix: "Run the server on the Windows machine where SAP GUI is open (Web GUI and Fiori work everywhere)." }];
      return doctor(transport(), () => powershellPolicy(env));
    },
    async close() {
      await Promise.all([host?.close(), side?.close(), ...[...recording].map((h) => person.close(h))]);
    },
  };
}
