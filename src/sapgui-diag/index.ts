/**
 * SAP GUI for Windows without SAP GUI scripting: the DIAG method
 * (SAP_GUI_METHOD=diag).
 *
 * SAP GUI connects through a SAProuter on this machine (router.ts): the user
 * puts `/H/127.0.0.1/S/3298` in front of the connection entry's router string.
 * The router passes the traffic on and keeps a copy; src/diag decodes it into
 * the screen SAP sent, with SAP's field names, every row of tables and grids,
 * tree nodes and lists. Nothing is loaded into SAP GUI and scripting may be
 * off. It cannot read a connection encrypted with SNC.
 *
 * Acting is keyboard and mouse (ps/input-lib.ps1): the command field, function
 * keys, and clicks at the cell SAP gave each element, mapped to pixels on the
 * window's screen area. A typed value reaches SAP, and so this reader, at the
 * next Enter or function key: until then the view shows it marked as typed
 * (`Typed`), and after that step a field that does not show it is reported.
 *
 * Ids in actions: a SAP field name ("VBAK-VBELN"), a function code in braces
 * ("{HEAD}", a button or tab), a table cell "FIELD[n]" (n = the table's own
 * row number, as the view prints it; a row not on show is scrolled to), or a
 * position "@row,col" (the element there, a list line, anything else). Grids
 * and trees by their container (or "shell N", "value-help"), table controls
 * by name, "list". Ids written nearly right resolve by the rule of
 * core/ids.ts when they then mean one thing (`findTarget`); a name several
 * elements share is refused with their places. What SAP greys out is
 * refused before any input (`greyedRefusal`).
 * The actions are planned in plan.ts and wait for SAP's answer in the
 * traffic (traffic.ts); pixels and windows are in geometry.ts.
 */
import type { Server } from "node:net";
import { ONE_LINE_NOTE, oneLine } from "../core/action.js";
import { distance, writtenLast } from "../core/ids.js";
import { containerOf } from "../core/reads.js";
import { commit, editingScreen, ending, namesExecute, SCREEN_CODE, withEditing } from "../core/assess-helpers.js";
import { ActionError, type Action, type Assessment, type DoctorCheck, type Driver, type LookOptions, type SessionInfo, type Surface } from "../core/types.js";
import { codeDecides, keyActs, onlyEnterNames, ownKeyDecides, SELECTION_SCREEN_ID, safeTexts, switchesMode } from "../core/safe-text.js";
import { actWord, alvTotals, asksLogoff, CLOSES_SESSIONS, commitBesides, commitCode, commitWord, screenCommitWord, debuggerCommand, debuggerCommandRefusal, discardsInput, displayScreen, documentKey, endsLogon, isDebuggerScreen, isLogonScreen, LOGON_PROGRAM, LOGON_REFUSAL, MENU_PROGRAMS, okcodeKind, optionDialog, SAFE_VKEYS, screenFunctionCode, safeCode, safeWord, SAVE_VKEYS, searchButton, selectButton, viewDialog, visible } from "../core/words.js";
import { addressSearch, ValueHelpTrail } from "../core/value-help.js";
import { type DiagControl, DiagDecoder, type SentCell, type DiagElement, type DiagElementScroll, type DiagKey, type DiagScreen, type DiagTable, type DiagWindow, diagView, elementId, menuView, statusLine, tabId } from "../diag/index.js";
import { notationNote } from "../core/notation.js";
import { codeRun, type Invoked } from "../core/code-runner.js";
import { HostError, MAX_TIMEOUT_MS, powershellExe, PsHost, READ_TIMEOUT_MS } from "../sapgui/host.js";
import type { Transport } from "../sapgui/facts.js";
import { noSuchKey, tabKey, vkeyNumber } from "../sapgui/keys.js";
import { type Cells, cellMetrics, cellPoint, cellsFromEnv, type HostWindow, pickWindow, type Rect } from "./geometry.js";
import { type ComboEntry, type ComboHow, type Geometry, lastClickRow, movedAreaRefusal, type Named, namedControl, type Plan, plainMisuse, planCombo, planGrid, planGridScroll, planGridSet, planPage, planFieldTabOn, planPlain, planScreenScroll, planTabOn, planTableRow, planToolbar, planTree, position, sameArea, scrollables, scrolledRows, screenScrolls, scrollTarget, spotOf, type Step, type TreeChange, toolbarControl, toolbarControlOf, readOnlyToolbar, toolbarKey, typeHere, untypedKey, VK } from "./plan.js";
import { CAPTURE_WARNING, type DecodeHealth, healthOf, type HubOpen, type HubSubscriber, mergeHealth, RouterHub } from "./hub.js";
import { diagPort, listenFix } from "./port.js";
import type { Hop, Tap } from "./router.js";
import { askRouter, clientName, healthLine, routerAddress, routerChecks, routerIdleMs, type RouterLink, RouterLink as Link, routerMode, type RouterStatus, SNC_FIX, type SpawnRouter } from "./shared.js";
import { lookControl } from "./rows.js";
import { MAYBE_REQUEST_MS, Traffic, type WaitOptions, waitNote, waitOptions } from "./traffic.js";
import { fileURLToPath } from "node:url";
import { masker } from "../core/mask.js";

/** With a list there is no picture: this method has no rectangles to box a listed field with. */
export const DIAG_MASK_REFUSAL =
  "No screenshot: SAP_MASK_FIELDS is set, and this SAP GUI session is read from its network traffic (DIAG), which gives no field positions to box listed fields with. Read the screen with sap_look.";

export { cellPoint } from "./geometry.js";
export { CAPTURE_WARNING, Capture } from "./hub.js";
export { diagPort } from "./port.js";

const PREFIX = "sapgui:diag:";
export const INPUT_SCRIPT = fileURLToPath(new URL("./ps/input-host.ps1", import.meta.url));

interface Connection {
  n: number;
  target: Hop;
  decoder: DiagDecoder;
  open: boolean;
  /** Requests and answers of the connection, for the waits (traffic.ts). */
  traffic: Traffic;
  /** Bumped on every screen, per mode: typed values hold while it does not change. */
  steps: Map<number, number>;
  /** Per mode: values typed in SAP GUI that SAP has not received yet (see Typed). */
  typed: Map<number, Typed[]>;
  /** Per mode: the status bar messages of the last screens, with the step that brought each (passedMessages). */
  messages?: Map<number, { step: number; line: string }[]>;
}

interface WindowFacts {
  hwnd: number;
  kind: "session" | "popup";
  title: string;
  area?: [number, number, number, number] | null;
  controls?: { cls: string; rect: [number, number, number, number] }[];
  foreground?: boolean;
}

/** One space, and read as the word tables read it (core/words.ts visible: no invisible characters, fullwidth letters folded). */
const clean = (s: string | undefined) => visible(s).replace(/\s+/g, " ").trim();
/** The input host's NOT_INPUT: no text cursor came where a set clicked, so nothing was typed. `caret`: where it was, in screen pixels. */
class NotInput extends ActionError {
  readonly caret: [number, number] | undefined;
  constructor(message: string, caret?: [number, number]) {
    super(message);
    const m = /caret at (-?\d+),(-?\d+)/.exec(message);
    this.caret = caret ?? (m ? [Number(m[1]), Number(m[2])] : undefined);
  }
}

/** The input host's POPUP: SAP GUI has a window over the session's that the traffic did not describe. */
class PopupOpen extends ActionError {}

/** An action that would land on another screen than the one the guard judged it on. */
const SCREEN_CHANGED =
  "The screen changed after this action was chosen (SAP finished a step that was still running, or SAP GUI was used meanwhile), so nothing was done. Look at the screen again (sap_look), then act on what it shows.";
/** A search button's text without a key in parentheses, and "Start" alone as no word: BP's "Start" is the start of its search. */
const searchLabel = (s: string | undefined) => clean(s).replace(/\([^()]*\)\s*$/, "").trim().replace(/^start$/i, "");

/** The window actions go to: the topmost modal one, else the main window. */
function active(s: DiagScreen): DiagWindow {
  return s.windows[s.windows.length - 1] as DiagWindow;
}

/**
 * A value help's "Restrict Value Range" (F4's search criteria): the value help's program (SAPLSDH4) or its "Maximum No. of
 * Hits" field (DDSHF4CTRL-MAXRECORDS). It lists the search help's fields ("Deletion flag"), each with a "Multiple selection"
 * button: they name what to search by, they ask nothing. The scripting surface's rule (sapgui/assess.ts valueHelpCriteria).
 */
const valueHelpCriteria = (w: DiagWindow) => w.program === "SAPLSDH4" || w.elements.some((e) => e.name === "DDSHF4CTRL-MAXRECORDS");

/** The popup's question, when it asks whether to save, post, delete... */
function commitQuestion(s: DiagScreen): string | undefined {
  const w = active(s);
  if (!w.modal || valueHelpCriteria(w)) return undefined;
  if (commitWord(w.title)) return w.title;
  const buttons = w.elements.some((e) => e.kind === "button");
  if (!buttons || w.list) return undefined;
  const text = [w.title, ...popupLines(w)].join(" ");
  return commitWord(text) ? clean(text) : undefined;
}

/** What a popup says or asks: its elements but buttons, checkboxes and radio buttons. */
const popupLines = (w: DiagWindow) => w.elements.filter((e) => e.kind !== "button" && e.kind !== "checkbox" && e.kind !== "radio").map((e) => e.text);

/**
 * What a text that logs off does besides: "Save and Log Off" saves too. Its log-off words are taken out and the rest is
 * read for a commit word, in every reading of SAP's "&" mnemonic ("Log &Off", "Sign-Off" stay log-offs).
 */
function besidesLogoff(...texts: (string | undefined)[]): string | undefined {
  return commitBesides(["log off"], ...texts);
}

/**
 * What an answer to a log-off popup does besides: one labelled Confirm, Bestätigen... only answers the question
 * ("Confirm" / "Do you want to log off?"); Save, Post... write too.
 */
function answerWrites(...texts: (string | undefined)[]): string | undefined {
  return commitBesides(["log off", "confirm"], ...texts);
}

/** SAP Easy Access (or an older start menu) as the main window: Back, Exit and Cancel there bring SAP's Log Off popup. */
function menuMain(s: DiagScreen): boolean {
  const p = s.windows[0]?.program.toUpperCase() ?? "";
  return MENU_PROGRAMS.has(p) && p !== LOGON_PROGRAM;
}

/**
 * What the driver saw bring the popup on show: `menu-leave` when it was Back, Cancel or Exit (F3, F12, Shift+F3) sent on
 * SAP Easy Access, and no screen came since. That popup is SAP's Log Off popup, whatever it says.
 */
export type DiagContext = {
  after?: "menu-leave";
  /** Tab or Shift+Tab was sent since SAP's last screen: SAP GUI's cursor may be on any Tab stop, a push button too. */
  tabbed?: boolean;
  /** The top popup was opened by a value help (F4): the driver's trail says so (core/value-help.ts ValueHelpTrail). */
  fromF4?: boolean;
};

/** A popup with nothing to fill in or choose from: text, answers and at most boxes to tick. */
function plainPopup(w: DiagWindow): boolean {
  if (!w.modal || w.list?.rows.length || w.tables.length || w.controls.length || w.tabstrips.length) return false;
  const shown = w.elements.filter((e) => !e.hidden);
  return !shown.some((e) => e.input && e.kind !== "button" && e.kind !== "checkbox" && e.kind !== "radio") && shown.some((e) => e.kind !== "button" && clean(e.text));
}

/**
 * A popup that asks a two-way question (Yes / No): two answers or more, among its buttons and its labelled keys, and
 * one of them is not known to only leave or acknowledge it (No, Cancel, Back, Exit, Help, Continue, OK; F3, F12,
 * Shift+F3). An answer in words the lists do not know counts as one that acts (fail closed). A message with Continue
 * and Cancel, or one Continue button, is no question.
 */
function twoWay(w: DiagWindow, lang: string | undefined): boolean {
  if (!plainPopup(w)) return false;
  const buttons = w.elements.filter((e) => !e.hidden && e.kind === "button").map((e) => ({ vkey: -1, text: e.text, tooltip: e.tooltip }));
  const keys = [...w.toolbar, ...w.keys].filter((k) => clean(k.text || k.tooltip));
  const answers = [...buttons, ...keys];
  const leaves = (a: { vkey: number; text?: string | undefined; tooltip?: string | undefined }) => [3, 12, 15].includes(a.vkey) || /^(no|cancel|back|exit|help|enter)$/.test(safeWord(lang, a.text, a.tooltip) ?? "");
  return answers.length >= 2 && answers.some((a) => !leaves(a));
}

/**
 * The editing a "data will be lost" popup leaves, named: an allow list. Leaving the editing or the transaction is a
 * discard; leaving the session or SAP is not, and what names neither is not taken for a discard.
 */
const EDITING_RE = /(?<![\p{L}\p{N}])(edit|editing|processing|transaction|bearbeitung|bearbeiten|erfassung|transaktion|traitement|saisie|édition|tratamiento|edición|transacción|procesamiento)(?![\p{L}\p{N}])/iu;

/**
 * A popup that says unsaved data will be lost and asks nothing that writes, and does not say that it only leaves the
 * editing: SAP's Log Off popup says the same ("Unsaved data will be lost. Do you want to log off?"). It is a pure
 * discard only when a line says it goes back or cancels (Back, Abbrechen...) or names the editing it leaves ("Exit
 * Editing", "Leave Transaction", "Bearbeitung beenden"), and its title is not one that only asks to confirm. Words
 * for ending the session ("Sitzung beenden", "finalizar la sesión", "exit SAP") are not enough (fail closed).
 */
function lossUnclear(w: DiagWindow, lang: string | undefined): boolean {
  const lines = [w.title, ...popupLines(w)];
  const joined = clean(popupLines(w).join(" "));
  if (!w.modal || w.list?.rows.length || w.tables.length || w.controls.length || !discardsInput(...lines, joined) || answerWrites(...lines)) return false;
  if (commitWord(w.title)) return true;
  const words = lines.flatMap((t) => clean(t).split(/[^\p{L}\p{N}]+/u));
  return !(lines.some((t) => EDITING_RE.test(clean(t))) || words.some((x) => /^(back|cancel)$/.test(safeWord(lang, x) ?? "")));
}

/**
 * The active popup asks whether to log off: SAP's "Log Off" popup, or a question that says so under any title, answered by
 * buttons in its body or by its keys only. By its words (also across the lines SAP wraps its text in), or, when they
 * are not known, by where it is (fail closed): any popup the driver saw come from Back, Cancel or Exit on SAP Easy
 * Access (`ctx`); a two-way question over SAP Easy Access that does not ask to write ("Delete the favorite?" is that
 * write, not a log-off); a popup that says unsaved data will be lost and no more (lossUnclear). `also` is what else its
 * Yes does ("Save the changes before you log off?"); `confirm` in the title only asks.
 */
function logoffQuestion(s: DiagScreen, ctx: DiagContext = {}): { text: string; also?: string; taken?: true } | undefined {
  const w = active(s);
  if (!w.modal) return undefined;
  const lines = [w.title, ...popupLines(w)];
  const lang = s.session.language;
  const taken = !asksLogoff(...lines, clean(popupLines(w).join(" ")));
  const also = answerWrites(w.title) ?? besidesLogoff(...popupLines(w));
  const overMenu = s.windows.length === 2 && menuMain(s);
  const followed = ctx.after === "menu-leave" && overMenu;
  if (taken && !followed && !(overMenu && !also && twoWay(w, lang)) && !lossUnclear(w, lang)) return undefined;
  return { text: clean(lines.join(" ")), ...(also ? { also } : {}), ...(taken ? { taken: true as const } : {}) };
}

/** Where an answer to a log-off question is: the popup, as the refusal names it. */
function offPopup(off: { text: string; taken?: true }): string {
  return `on the popup "${off.text.slice(0, 90)}"${off.taken ? ", taken as SAP's Log Off popup (to drop unsaved input instead: Cancel the popup, then okcode /n)" : ""}`;
}

/**
 * The active popup asks only whether to throw unsaved input away ("Exit Editing" / "Data will be lost."): no answer
 * writes. The scripting surface's rule (sapgui/assess.ts discardQuestion): answer buttons in its body, and no question
 * that saves, posts... or logs off.
 */
function discardQuestion(s: DiagScreen, ctx: DiagContext = {}): boolean {
  const w = active(s);
  if (!w.modal || w.list || commitQuestion(s) || logoffQuestion(s, ctx)) return false;
  return w.elements.some((e) => e.kind === "button") && discardsInput(w.title, ...popupLines(w));
}

/**
 * A message popup (an error, warning or information in a popup): message lines and nothing to fill in or
 * press in its body, and no commit word. Its Enter only acknowledges the message, also when SAP GUI labels
 * it "Confirm": the rule of the scripting and Web GUI surfaces (sapgui/assess.ts isMessagePopup).
 */
function messagePopup(w: DiagWindow): boolean {
  if (!w.modal || w.tables.length || w.controls.length || w.tabstrips.length || w.list?.rows.length) return false;
  const shown = w.elements.filter((e) => !e.hidden);
  if (shown.some((e) => e.input || e.fcode || (e.kind !== "field" && e.kind !== "label" && e.kind !== "group"))) return false;
  const lines = shown.map((e) => clean(e.text)).filter((t) => t && !/^@\w{2}\\Q.*@$/.test(t));
  return lines.length > 0 && !screenCommitWord(clean(w.title), ...lines);
}

/** The function key an action sends on its own: a key, a toolbar key pressed or named, an okcode /n with a key number. */
function sentKey(s: DiagScreen, action: Action): number | undefined {
  if (action.do === "key") return vkeyNumber(action.key ?? action.value);
  if (action.do === "okcode") {
    const m = /^\/(\d+)$/.exec(String(action.value ?? "").trim());
    return m ? Number(m[1]) : undefined;
  }
  if (action.do === "toolbar") return toolbarKey(active(s), String(action.button ?? ""))?.vkey;
  try {
    const t = resolveTarget(s, action);
    return t?.kind === "key" ? t.key.vkey : undefined;
  } catch {
    return undefined;
  }
}

/** A generated selection screen: its status is the standard one (RSSYSTDB) or it holds a parameter's or a select-option's label. */
function selectionScreen(w: DiagWindow): boolean {
  return w.guiStatusProgram.toUpperCase() === "RSSYSTDB" || w.elements.some((e) => SELECTION_SCREEN_ID.test(e.name ?? ""));
}

/**
 * Where Enter's own names (Copy, Adopt) are only Enter: a popup that is a list's view dialog, a value help's hit list, the
 * choice of a selection option, or the address search a value help opened (valueHelpAddressSearch).
 */
function enterNamesHold(w: DiagWindow, language: string | undefined, ctx: DiagContext = {}): boolean {
  if (!w.modal) return false;
  const hitList = (!!w.list || w.controls.some((c) => c.kind === "grid" && !c.area)) && !w.elements.some((e) => e.kind === "button");
  return viewDialog(language, w.title) || optionDialog(language, w.title) || hitList || valueHelpAddressSearch(w, language, ctx);
}

/**
 * The address search a value help opened before its hit list (core/value-help.ts, SAP-208): opened by F4 (the driver's
 * trail, `ctx.fromF4`), a title that searches, only address search fields as its input, and no button, table, list or
 * control in it. Its Enter runs the search.
 */
function valueHelpAddressSearch(w: DiagWindow, language: string | undefined, ctx: DiagContext): boolean {
  if (!ctx.fromF4 || !w.modal || w.list?.rows.length || w.tables.length || w.controls.length || w.tabstrips.length) return false;
  const shown = w.elements.filter((e) => !e.hidden);
  if (shown.some((e) => e.kind === "button" || (e.kind === "other" && !!e.fcode))) return false;
  return addressSearch(language, w.title, shown.filter((e) => e.input).map((e) => e.name ?? ""));
}

function keyOf(w: DiagWindow, n: number): DiagKey | undefined {
  return [...w.toolbar, ...w.keys].find((k) => k.vkey === n);
}

/**
 * The table, grid, tree or list an action with `row` or `node` goes to, or undefined. A dropdown is never one: act
 * ignores `row` on it (combo and set choose its entry, and its function code goes to SAP), so the action is judged
 * on the dropdown as without `row`.
 */
export function rowControl(s: DiagScreen, action: Action): Named | undefined {
  if (action.row === undefined && action.node === undefined) return undefined;
  const n = namedControl(s, action.id);
  return n && n.kind !== "dropdown" ? n : undefined;
}

/**
 * A main screen that only displays: its title says so (core/words.ts displayScreen) and it offers no Save. The
 * scripting surface's rule (sapgui/assess.ts isDisplayScreen): its buttons move to other views.
 */
function displayOnly(s: DiagScreen): boolean {
  const main = s.windows[0];
  if (!main || !displayScreen(s.session.language, main.title, s.session.tcode)) return false;
  const keys = [...main.toolbar, ...main.keys];
  // The keys must have been read whole and nothing lost since (F8's rule in assessKey): else a missing Save proves nothing.
  if (!main.keysRead || s.damaged || s.unread?.some((u) => u.startsWith("menu entries"))) return false;
  return keys.length > 0 && !keys.some((k) => SAVE_VKEYS.has(k.vkey) && k.enabled);
}

/**
 * The target set and combo act on: the dropdown namedControl gives (the act path: planCombo), when it gives one that
 * is not the element found for the id. Judged as that dropdown, never as what the id found in front of it.
 */
function actedOn(s: DiagScreen, action: Action, found: Target | undefined): Target | undefined {
  if (action.do !== "set" && action.do !== "combo") return found;
  const n = namedControl(s, action.id);
  if (n?.kind !== "dropdown" || n.cell) return found;
  const e = n.element;
  if (found?.kind === "element" && (found.element === e || (found.element.kind === "dropdown" && found.element.row === e.row && found.element.col === e.col))) return found;
  return { kind: "element", element: e, window: n.window, row: e.row, col: e.col, what: `dropdown ${e.name || `@${e.row},${e.col}`}` };
}

/**
 * The ABAP Debugger (the new one, RSTPDAMAIN, or the classic one, SAPMSSY3, in the debugged session's window): read,
 * never driven, with writes on or off, as in Web GUI. Enter, F8, a value typed into a variable or the Script tab change
 * what the stopped step saves, and this method has no allow list for them (sapgui/debugger.ts is scripting's).
 */
export const DIAG_IN_DEBUGGER =
  "This is the ABAP Debugger: on the DIAG method the agent only reads it (sap_look); the user steps it in SAP GUI. Tell them what you see; they continue (F8) or exit it.";

function inDebugger(s: DiagScreen): boolean {
  return isDebuggerScreen(s.windows[0]?.program, s.windows[0]?.title) || s.windows.some((w) => isDebuggerScreen(w.program));
}

export function assessDiag(s: DiagScreen, action: Action, found?: Target, ctx: DiagContext = {}): Assessment {
  if (inDebugger(s)) throw new ActionError(DIAG_IN_DEBUGGER);
  // Execute on a screen that runs the code the user names (SE38, SA38, SE37's test screen...): core/code-runner.ts.
  const inv = invokedDiag(s, action, actedOn(s, action, found));
  const run = codeRun({ tcode: s.session.tcode, program: s.windows[0]?.program }, action, inv);
  if (run) return run;
  const a = withEditing(judgeDiag(s, action, found, ctx), editingDiag(s));
  // A refusal on a popup says to close it first: SAP takes no command while it is open (core/guard.ts decide).
  const w = active(s);
  return a.risk === "commit" && (w.modal || w.index > 0) ? { ...a, popup: clean(w.title) } : a;
}

/** What an action invokes, for core/code-runner.ts: a key (a menu entry runs with its key), a toolbar key, a button. */
function invokedDiag(s: DiagScreen, action: Action, target: Target | undefined): Invoked | undefined {
  const w = active(s);
  const main = w.index === 0 && !w.modal;
  const key = (n: number | undefined): Invoked | undefined => {
    if (n === undefined) return undefined;
    const k = keyOf(w, n);
    return { vkey: n, texts: [k?.text, k?.tooltip], main };
  };
  switch (action.do) {
    case "key":
      return tabKey(action.key ?? action.value) ? undefined : key(vkeyNumber(action.key ?? action.value));
    case "okcode": {
      const k = okcodeKind(String(action.value ?? ""));
      return k.kind === "key" ? key(k.key) : k.kind === "empty" ? key(0) : { texts: [], main };
    }
    case "toolbar": {
      const k = toolbarKey(w, clean(String(action.button ?? "")));
      return k ? key(k.vkey) : { texts: [String(action.button ?? "")], main };
    }
    case "press":
    case "click":
    case "select":
      if (rowControl(s, action)) return undefined;
      if (target?.kind === "key") return key(target.key.vkey);
      if (target?.kind === "element" && target.element.kind === "button") return { texts: [target.element.text, target.element.tooltip], main };
      return undefined;
    default:
      return undefined;
  }
}

/**
 * Does the main window hold a document or input open for change (Assessment.editing)? Save is among its active keys,
 * on a screen that is no selection screen and runs no report (Execute, F8, in the application toolbar). The scripting
 * surface's rule (sapgui/assess.ts editing). Undefined when the keys were not read whole.
 */
function editingDiag(s: DiagScreen): boolean | undefined {
  const main = s.windows[0];
  if (!main) return undefined;
  const keys = [...main.toolbar, ...main.keys];
  const save = keys.some((k) => SAVE_VKEYS.has(k.vkey) && k.enabled);
  const runs = main.toolbar.some((k) => k.vkey === 8 && k.enabled && namesExecute(k.text, k.tooltip));
  return editingScreen({ toolbar: !!main.keysRead && !s.damaged && keys.length > 0, save, selection: selectionScreen(main) || runs });
}

function judgeDiag(s: DiagScreen, action: Action, found: Target | undefined, ctx: DiagContext): Assessment {
  const w = active(s);
  const target = actedOn(s, action, found);
  const lang = s.session.language;
  const shows = !w.modal && displayOnly(s);
  // SAP Easy Access (and the older start menus): Shift+F3 logs off there, whatever the logon language calls it.
  const logoffMenu = !w.modal && MENU_PROGRAMS.has(w.program.toUpperCase()) && w.program.toUpperCase() !== LOGON_PROGRAM;
  /** `cursor`: the key is pressed in SAP GUI's window, where Enter presses the push button that has the cursor (not an okcode). */
  const assessKey = (n: number, how: string, cursor = true): Assessment => {
    const k = keyOf(w, n);
    // A toolbar button may have only a tooltip ("List Width Right"): named by it, not as "".
    const named = k ? `${how} "${clean(k.text || k.tooltip)}"` : how;
    // Logging off, by the key's text (Ctrl+S "Save and Log Off" saves too), or Shift+F3 of SAP Easy Access in any language.
    if (k && endsLogon(k.text, k.tooltip)) return ending(named, SAVE_VKEYS.has(n) ? "save" : besidesLogoff(k.text, k.tooltip));
    if (n === 15 && logoffMenu) return ending(`${named}: Log off (Shift+F3 on SAP Easy Access)`, k ? commitWord(k.text, k.tooltip) : undefined);
    if (SAVE_VKEYS.has(n)) return commit(`${how}: Save (Ctrl+S)`);
    // Enter presses the push button SAP put the cursor on (a popup's default answer): judged as pressing it when
    // that writes, never as safer (the scripting surface's rule, sapgui/assess.ts assessFocus).
    const pushes = (e: DiagElement) => !e.hidden && (e.kind === "button" || (e.kind === "other" && !!e.fcode));
    const f = n === 0 && cursor ? w.elements.find((e) => pushes(e) && atFocus(w, e)) : undefined;
    const pressed = f ? assessButton(f, `${how} with SAP's cursor on the button `) : undefined;
    if (pressed?.risk === "commit") return pressed;
    // After Tab, SAP GUI's cursor may be on any push button: Enter is judged as pressing the riskiest of them.
    if (n === 0 && cursor && ctx.tabbed) {
      // A field set by a click puts the cursor in it: Enter is a plain Enter again.
      const UNTIL = "; a set of a field by a click first makes it a plain Enter";
      for (const e of w.elements.filter(pushes)) {
        const a = assessButton(e, `${how} after Tab, with the cursor maybe on the button `);
        if (a.risk === "commit") return { ...a, reason: a.reason + UNTIL };
      }
      const cellButton = w.tables.find((t) => t.rows.some((r) => r.cells.some((c) => c && !c.hidden && (c.kind === "button" || c.kind === "other"))));
      if (cellButton) return commit(`${how} after Tab, with the cursor maybe on a button in the table ${cellButton.name}, is treated as a write${UNTIL}`);
      // Tab may also reach a grid, a tree or a toolbar control (an editable ALV's Delete Row or Save): their buttons are not
      // in the read, so Enter there is never rated safer.
      const control = w.controls.find((c) => c.kind === "grid" || c.kind === "tree" || c.kind === "toolbar" || c.kind === "html" || c.kind === "other");
      if (control) return commit(`${how} after Tab, with the cursor maybe in the ${control.kind} control ${control.container ?? control.id}, is treated as a write${UNTIL}`);
    }
    const means = k ? safeWord(lang, k.text) : undefined;
    // A popup that asks to log off, whatever its title: Enter and every key but No, Cancel, Back or Exit log off (one it
    // does not show too: never rated safer), also one labelled Confirm or Accept. No to "Save the changes before you log
    // off?" logs off too, without saving.
    const off = logoffQuestion(s, ctx);
    if (off && n !== 12 && n !== 3 && n !== 15 && !/^(cancel|back|exit)$/.test(means ?? "") && (means !== "no" || off.also))
      return ending(`${named} ${offPopup(off)}`, means === "no" ? undefined : (answerWrites(k?.text, k?.tooltip) ?? off.also));
    if (n === 0 && messagePopup(w)) return { risk: "navigate", reason: `${named} acknowledges the message` };
    if (k && commitWord(k.text, k.tooltip)) return commit(named);
    const q = n === 0 || (k && !/^(no|cancel|back|exit)$/.test(means ?? "")) ? commitQuestion(s) : undefined;
    if (q && n !== 12 && n !== 3 && n !== 15) return commit(`${named} on the popup "${q.slice(0, 90)}"`);
    if (n === 4 || n === 1) return { risk: "read", reason: n === 4 ? "value help" : "help" };
    // The transaction's display/change switch on the application toolbar ("Switch Between Display and Change (F6)" in
    // BP): it saves nothing, and with unsaved input SAP asks first, a popup judged above (core/safe-text.ts switchesMode).
    const toggle = w.modal ? undefined : w.toolbar.find((x) => x.vkey === n);
    if (toggle && switchesMode(toggle.text, toggle.tooltip)) return { risk: "navigate", reason: `${named} switches between display and change mode` };
    // A key's words decide before the key: "Close Period" on F8 is no Execute (core/safe-text.ts).
    const outweighs = k ? safeTexts(lang, k.text, k.tooltip) : undefined;
    if (typeof outweighs === "string") return commit(`${named}: ${outweighs}, so it is treated as a write`);
    // Enter whose words act ("Print (Enter)") is held back, as on SAP GUI; Enter's own names ("Copy", "Adopt") only in a
    // list's view dialog or a hit list (enterNamesHold): in SE38's "Copy Program" popup Enter copies the program.
    // "Adopt" is no act word, but as Enter's name it is Copy's twin: held back where Copy is.
    const names = n === 0 && k && onlyEnterNames(k.text, k.tooltip);
    const act = n === 0 && k ? (keyActs(k.text, k.tooltip) ?? (names ? clean(k.text || k.tooltip).toLowerCase() : undefined)) : undefined;
    if (act && !(names && enterNamesHold(w, lang, ctx))) return commit(`${named}: "${act}" names a function that acts beyond the screen, so it is treated as a write`);
    if (k && safeWord(lang, k.text, k.tooltip)) return { risk: "navigate", reason: named };
    // DIAG reads every key the screen's status has active: one not among them runs nothing (SAP says the function
    // cannot be chosen). Only when the function keys were read whole and nothing was lost since: a list cut short by
    // the budget or a damaged entry, or a screen read after a loss, proves nothing by a missing key.
    if (!k && n === 8 && w.keysRead && !s.damaged && !s.unread?.some((u) => u.startsWith("menu entries"))) return { risk: "navigate", reason: `${how}: F8 is not active on this screen` };
    // F8 and F2 are the program's own keys: they decide only where the words say no more than their own names, and F8
    // with no words only on a selection screen (core/safe-text.ts ownKeyDecides); "Process (F8)" is judged by its words.
    if (SAFE_VKEYS.has(n) && ownKeyDecides(n, selectionScreen(w), k?.text, k?.tooltip)) return { risk: "navigate", reason: named };
    // ALV's own totals on a screen of ALV's own program, and a document key of a list that only displays (core/words.ts).
    // Only a key of the application toolbar (w.toolbar), as on the other surfaces (tbar[1]): not a function key alone.
    const bar = w.modal ? undefined : w.toolbar.find((x) => x.vkey === n);
    if (bar && [bar.text, bar.tooltip].some((t) => alvTotals(w.program, t))) return { risk: "navigate", reason: `${named} totals a column of ALV's list` };
    if (bar && [bar.text, bar.tooltip].some((t) => documentKey(s.session.tcode, t)) && !actWord(bar.text, bar.tooltip)) return { risk: "navigate", reason: `${named} displays the document of the chosen line` };
    if (k && shows && !actWord(k.text, k.tooltip)) return { risk: "navigate", reason: `${named} on a screen that only displays` };
    if (!clean(k?.text) && !clean(k?.tooltip)) return commit(`${named} has no words on this screen, so what it does is unknown`);
    return commit(`${named} is not known to be safe, so it is treated as a write`);
  };
  const assessButton = (e: DiagElement, how: string): Assessment => {
    const named = `${how}"${clean(e.text || e.tooltip) || e.fcode || e.name}"`;
    const means = safeWord(lang, e.text, e.tooltip);
    // What the button writes besides logging off: by its text ("Save and Log Off") or its function code.
    const byCode = commitCode(e.fcode) ? `write (function code ${e.fcode})` : undefined;
    const writes = besidesLogoff(e.text, e.tooltip) ?? byCode;
    if (endsLogon(e.text, e.tooltip)) return ending(named, writes);
    // A popup that asks to log off, whatever its title: every answer but No, Cancel, Back... logs off (Confirm only
    // answers it). No to "Save the changes before you log off?" logs off too, without saving.
    const off = logoffQuestion(s, ctx);
    if (off && !["cancel", "back", "exit", "help", "display"].includes(means ?? "") && (means !== "no" || off.also))
      return ending(`${named} ${offPopup(off)}`, answerWrites(e.text, e.tooltip) ?? byCode ?? (means === "no" ? undefined : off.also));
    if (commitWord(e.text, e.tooltip) || commitCode(e.fcode)) return commit(named);
    const q = commitQuestion(s);
    if (q && !["no", "cancel", "back", "exit", "help", "display"].includes(means ?? "")) return commit(`${named} on the popup "${q.slice(0, 90)}"`);
    // A safe word outweighed: "Close Order", "Refresh and Settle" (core/safe-text.ts, as the other surfaces read it).
    const outweighs = safeTexts(lang, e.text, e.tooltip);
    if (typeof outweighs === "string") return commit(`${named}: ${outweighs}, so it is treated as a write`);
    if (means || codeDecides(lang, e.fcode, e.text, e.tooltip)) return { risk: "navigate", reason: named };
    // A search button by its SAP name (BP's locator "Start", BUS_LOCA_SRCH01-GO), unless its text says it acts: the rule of
    // the scripting and Web GUI surfaces (sapgui/assess.ts), on the id scripting would give it.
    if (e.name && searchButton(`wnd[${w.index}]/usr/btn${e.name}`) && !actWord(...[e.text, e.tooltip].map(searchLabel))) return { risk: "navigate", reason: `${named} starts a search` };
    // A button of SAP's own that only loads or selects what is shown (SELECT_BUTTONS: MIGO's Execute, ST22's Start).
    if (e.name && !w.modal && selectButton(w.program, e.name, e.text, e.tooltip)) return { risk: "navigate", reason: `${named} loads or selects what the screen shows` };
    // Yes on "Exit Editing" / "Data will be lost.": unsaved input is dropped, nothing is written (sapgui/assess.ts).
    if (discardQuestion(s, ctx)) return { risk: "navigate", reason: `${named} on a popup that asks whether to discard unsaved input` };
    if (shows && !actWord(e.text, e.tooltip)) return { risk: "navigate", reason: `${named} on a screen that only displays` };
    return commit(`${named} is not known to be safe, so it is treated as a write`);
  };
  // The input decides, not the verb: focus, f4, set, check, click, press... all start with a mouse click at the
  // target (plan.ts planPlain), and a click on a push button, a toolbar key or a box with a function code presses it.
  const onRowOrNode = !!rowControl(s, action);
  // A double-click that reaches SAP as F2 (plan.ts) is judged as F2 first, as {"do":"key","key":2} is: SAP GUI takes
  // one on a field, a button, a table cell or a list line as F2, and a grid's row is opened with F2 (by "press" on
  // GRID[n] too: planPlain). A value help's hit list (a grid with no place of its own) takes the value help's Enter,
  // a tree node gets Enter inside its tree, a table row a click on its selector, a toolbar key and a tab are pressed.
  // Rated by what the driver does: it reads "node" on a tree only, so a grid's row that also names a node is F2.
  const sendsF2 = (): boolean => {
    if (action.do !== "grid" && action.do !== "dblclick" && !(action.do === "press" && target?.kind === "gridrow")) return false;
    const n = namedControl(s, action.id);
    const hitList = n?.kind === "grid" && !n.control.area;
    if (action.do === "grid") return String(action.how ?? "double").toLowerCase() === "double" && !hitList;
    if (onRowOrNode) return n?.kind === "grid" && !hitList;
    if (target?.kind === "gridrow") return target.row >= 0;
    return target?.kind === "element" || target?.kind === "cell" || target?.kind === "list";
  };
  if (sendsF2()) {
    const a = assessKey(2, "double-click (F2)");
    if (a.risk === "commit") return a;
  }
  // A choice in a dropdown is judged as set is: a dropdown with a function code sends it when its value changes.
  const chooses = action.do === "combo" && (action.key !== undefined || action.value !== undefined);
  if ((chooses || /^(focus|f4|set|check|press|click|dblclick|select)$/.test(action.do)) && !onRowOrNode) {
    if (target?.kind === "key") return assessKey(target.key.vkey, `${action.do} on button "${clean(target.key.text || target.key.tooltip)}"`);
    if (target?.kind === "element") {
      const e = target.element;
      if (e.kind === "button" || (e.fcode && e.kind !== "field")) return assessButton(e, `${action.do} on ${e.kind === "button" ? "button" : e.kind} `);
      // Never rated safer than a button: what it does when clicked is not known.
      if (e.kind === "other") return commit(`${action.do} on an element this reader cannot classify (${e.name || `@${e.row},${e.col}`}, type ${e.etype}) is treated as a write`);
    }
    // A push button in a table-control row (Details, Delete...) or a cell of a type not known: what it does is not in the traffic.
    if (target?.kind === "cell" && (target.cellKind === "button" || target.cellKind === "other")) {
      const text = clean(target.window.tables.find((t) => t.name === target.table)?.rows.find((r) => r.index === target.index)?.cells[target.column]?.text);
      const reason = `${action.do} on ${target.cellKind === "button" ? `the button "${text}"` : "an element this reader cannot classify"} in row ${target.index} of the table ${target.table} is treated as a write`;
      return endsLogon(text) ? ending(reason, besidesLogoff(text)) : commit(reason);
    }
  }
  switch (action.do) {
    case "focus":
    case "f4":
      return { risk: "read", reason: action.do === "f4" ? "value help" : "focus" };
    case "set":
    case "check":
      return { risk: "navigate", reason: "changes input, not saved" };
    case "okcode": {
      const v = String(action.value ?? "").trim();
      const how = `okcode ${v}`;
      const k = okcodeKind(v);
      // A code alone inside a transaction (screenFunctionCode): a function code of the screen, which the lists do not judge as a transaction (SAP-211).
      const screenCode = (a: Assessment): Assessment => (screenFunctionCode(v, w.program) ? { ...a, functionCode: true } : a);
      // An okcode is sent from the command field (ps/input-lib.ps1): its Enter presses no button SAP put the cursor on.
      switch (k.kind) {
        case "empty":
          return assessKey(0, how, false);
        case "key":
          return assessKey(k.key, how, false);
        case "transaction":
          return { risk: "navigate", reason: how };
        case "safe":
          return screenCode({ risk: "navigate", reason: how });
        case "closes":
          // Ending the logon: the guard refuses it on its own rule (SAP_ALLOW_LOGOFF).
          return { risk: "commit", reason: `${how} ${CLOSES_SESSIONS}`, closes: true };
        case "commit":
          return screenCode(commit(`${how} (a function code that saves, posts or deletes)`));
        default:
          if (!k.code.startsWith("/") && /^[A-Z0-9_]+$/.test(k.code) && MENU_PROGRAMS.has(w.program.toUpperCase())) return { risk: "navigate", reason: how };
          if (debuggerCommand(k.code)) return { ...commit(`${how} ${debuggerCommand(k.code)}`), refusal: debuggerCommandRefusal(k.code) };
          // A code alone inside a transaction: a function code of the screen (SAP-211). Named only when the screen
          // itself ties it to a tab or a push button (the traffic carries their codes; GitHub #236: UER1 is VA21's tab "Sales").
          if (screenFunctionCode(v, w.program)) {
            const code = k.code.toUpperCase();
            const tab = w.modal ? undefined : w.tabstrips.flatMap((t) => t.tabs).find((t) => t.fcode.toUpperCase() === code);
            if (tab) return { risk: "navigate", reason: `${how} is the tab "${clean(tab.text || tab.tooltip || tab.id)}" of this screen`, functionCode: true };
            const button = w.modal ? undefined : w.elements.find((e) => !e.hidden && e.kind === "button" && (e.fcode ?? "").toUpperCase() === code);
            if (button) return { ...assessButton(button, `${how} is the function code of the button `), functionCode: true };
            return { ...commit(SCREEN_CODE(how)), functionCode: true };
          }
          return commit(`${how} (a command or function code that the server cannot classify)`);
      }
    }
    case "key": {
      // Tab and Shift+Tab only move SAP GUI's cursor: nothing reaches SAP (an Enter after them is judged with that in mind).
      const tab = tabKey(action.key ?? action.value);
      if (tab) return { risk: "navigate", reason: `${tab === "backtab" ? "Shift+Tab" : "Tab"} moves the cursor` };
      const n = vkeyNumber(action.key ?? action.value);
      if (n === undefined) throw new ActionError(noSuchKey(action.key ?? action.value));
      return assessKey(n, `key ${n}`);
    }
    case "combo":
      // A dropdown asked for its entries: nothing is chosen.
      if (action.key === undefined && action.value === undefined) return { risk: "read", reason: "lists a dropdown's entries" };
      return { risk: "navigate", reason: "changes input, not saved" };
    case "scroll":
      return { risk: "read", reason: "scroll" };
    case "tree":
      return action.how === "expand" || action.how === "collapse" ? { risk: "read", reason: `${action.how} a tree node` } : { risk: "navigate", reason: "tree node" };
    case "grid":
      return { risk: "navigate", reason: "grid cell" };
    case "toolbar": {
      const b = clean(String(action.button ?? ""));
      const k = toolbarKey(w, b);
      if (k) return assessKey(k.vkey, `toolbar button "${clean(k.text || k.tooltip)}"`);
      if (safeCode(b)) return { risk: "navigate", reason: `toolbar button ${b}` };
      if (endsLogon(b)) return ending(`toolbar button "${b}"`, besidesLogoff(b));
      if (commitWord(b) || commitCode(b)) return commit(`toolbar button "${b}"`);
      const outweighs = safeTexts(lang, b);
      if (typeof outweighs === "string") return commit(`toolbar button "${b}": ${outweighs}, so it is treated as a write`);
      if (safeWord(lang, b)) return { risk: "navigate", reason: `toolbar button "${b}"` };
      return commit(`toolbar button "${b}" is not known to be safe, so it is treated as a write`);
    }
    case "press":
    case "click":
    case "dblclick":
    case "select": {
      // A row of a table control or a grid, a tree node by "node": selecting or opening it navigates.
      const n = rowControl(s, action);
      if (n) {
        if (action.do === "dblclick" && commitQuestion(s)) return commit("a double-click on a popup that asks to save");
        return { risk: "navigate", reason: `${action.do} on a ${n.kind === "tree" && action.node !== undefined ? "tree node" : "row"}` };
      }
      if (target?.kind === "key") return assessKey(target.key.vkey, `button "${clean(target.key.text)}"`);
      if (target?.kind === "tab") return { risk: "navigate", reason: `tab "${target.text}"` };
      if (target?.kind === "element" && target.element.kind === "button") return assessButton(target.element, "button ");
      if (target?.kind === "element" || target?.kind === "cell" || target?.kind === "list" || target?.kind === "gridrow" || target?.kind === "node") {
        // A click on a field or a line only moves the cursor; a double-click on a list line chooses it.
        if (action.do === "dblclick" && commitQuestion(s)) return commit("a double-click on a popup that asks to save");
        return { risk: "navigate", reason: `${action.do} on ${target.what}` };
      }
      return commit(`${action.do} on something this reader cannot see is treated as a write`);
    }
    default:
      return commit(`"${action.do}" is not an action of this method`);
  }
}

/** What an action's id means on the screen. */
export type Target =
  | { kind: "element"; element: DiagElement; window: DiagWindow; row: number; col: number; what: string }
  | { kind: "cell"; window: DiagWindow; row: number; col: number; width: number; input: boolean; cellKind: DiagElement["kind"]; table: string; index: number; column: number; what: string }
  | { kind: "list"; window: DiagWindow; row: number; col: number; what: string }
  | { kind: "tab"; window: DiagWindow; row: number; col: number; text: string; what: string }
  | { kind: "key"; key: DiagKey; what: string }
  | { kind: "gridrow"; window: DiagWindow; row: number; col: number; index: number; what: string }
  | { kind: "node"; window: DiagWindow; row: number; col: number; line: number; depth: number; header: boolean; disabled: boolean; what: string };

/** What an id means: one target, several (refused, with the list), or nothing. */
export type Found = { target: Target } | { several: string[] } | { none: true };

/** The tree nodes on show (those whose parents are all open), in the order they are drawn. */
function shownNodes(tree: NonNullable<DiagWindow["controls"][number]["tree"]>) {
  const byKey = new Map(tree.nodes.map((x) => [x.key, x]));
  return tree.nodes.filter((x) => {
    if (x.hidden) return false;
    for (let p = byKey.get(x.parent); p; p = byKey.get(p.parent)) if (!p.expanded) return false;
    return true;
  });
}

const same = (a: string, b: string, ci: boolean) => (ci ? a.toUpperCase() === b.toUpperCase() : a === b);

/**
 * The target of an id written as the view writes it; `ci` compares names and
 * function codes in any case. A name that several elements share is refused
 * with their positions, never guessed among.
 */
function lookup(w: DiagWindow, raw: string, action: Action, ci: boolean): Found {
  const pos = /^@(\d+),(\d+)$/.exec(raw);
  if (pos) {
    const row = Number(pos[1]);
    const col = Number(pos[2]);
    // A field, a button or a box at that place is the element itself; anything else is a point of the screen (a list line).
    const e = w.elements.find((x) => !x.hidden && x.row === row && x.col <= col && col < x.col + Math.max(1, x.width) && x.kind !== "label" && x.kind !== "group");
    if (e) return { target: { kind: "element", element: e, window: w, row: e.row, col: e.col, what: `${e.kind} ${e.name || `@${e.row},${e.col}`}` } };
    const cell = w.list?.rows.find((r) => r.row === row)?.cells.find((c) => c.col <= col && col < c.col + Math.max(1, c.width));
    return { target: { kind: "list", window: w, row, col, what: cell ? `"${clean(cell.text)}"` : `@${row},${col}` } };
  }
  const fc = /^\{(.+)\}$/.exec(raw)?.[1];
  if (fc) {
    for (const ts of w.tabstrips) {
      const t = ts.tabs.find((x) => same(x.fcode, fc, ci));
      if (t) return { target: { kind: "tab", window: w, row: t.row, col: t.col, text: clean(t.text), what: `tab "${clean(t.text)}"` } };
    }
    const b = w.elements.find((e) => !!e.fcode && same(e.fcode, fc, ci) && !e.hidden);
    if (b) return { target: { kind: "element", element: b, window: w, row: b.row, col: b.col, what: `button "${clean(b.text || b.tooltip)}"` } };
    // Toolbar buttons and function keys are not found here: SAP's traffic gives them no function code (noTargetText says so).
    // a tree node by its key: its line among the nodes on show
    for (const c of w.controls) {
      if (!c.tree || !c.area) continue;
      const shown = shownNodes(c.tree);
      const line = shown.findIndex((x) => same(x.key, fc, ci));
      if (line >= 0) {
        const node = shown[line] as (typeof shown)[number];
        return { target: { kind: "node", window: w, row: c.area.row, col: c.area.col, line, depth: node.depth, header: c.tree.headers.length > 1, disabled: node.disabled, what: `tree node "${clean(node.text)}"` } };
      }
    }
    return { none: true };
  }
  // btn[N], as scripting names the toolbar's buttons: function key N (the tool's description says so).
  const btn = /^btn\[(\d+)\]$/i.exec(raw);
  if (btn) {
    const k = [...w.toolbar, ...w.keys].find((x) => x.vkey === Number(btn[1]));
    return k ? { target: { kind: "key", key: k, what: `button "${clean(k.text || k.tooltip) || k.key}"` } } : { none: true };
  }
  const cell = /^(.+)\[(\d+)\]$/.exec(raw);
  if (cell) {
    const [, given = "", n = ""] = cell;
    // A grid's row by its scripting id, as the compact view writes the grid: cntlRESULT_LIST/shell[3].
    const name = containerOf(given);
    const index = Number(n);
    // a grid row: the grid's container name and the row number of the view
    const grid = w.controls.find((c) => c.grid && ((c.container !== undefined && same(c.container, name, ci)) || String(c.id) === name || (!c.area && same(name, "value-help", ci))));
    if (grid?.grid && !grid.area) {
      // a value help's hit list: a control without a place on the dynpro; it opens with its first row selected
      if (index >= grid.grid.totalRows) return { none: true };
      const r = grid.grid.rows.find((x) => x.index === index);
      return { target: { kind: "gridrow", window: w, row: -1, col: -1, index, what: `row ${index} of the hit list${r ? ` (${r.cells.slice(0, 3).join(" | ")})` : ""}` } };
    }
    if (grid?.area && grid.grid) {
      if (index >= grid.grid.totalRows) return { none: true };
      const r = grid.grid.rows.find((x) => x.index === index);
      return { target: { kind: "gridrow", window: w, row: grid.area.row, col: grid.area.col, index, what: `row ${index} of ${grid.container ?? name}${r ? ` (${r.cells.slice(0, 4).join(" | ")})` : ""}` } };
    }
    for (const t of w.tables) {
      const c = t.columns.find((x) => same(x.name, name, ci));
      // n is the table's own row number, as the view prints it ("row n"), not the n-th row on show.
      const r = t.rows.find((x) => x.index === index);
      if (c && r) return { target: { kind: "cell", window: w, row: r.row, col: c.col, width: c.width, input: !!r.cells[c.index]?.input, cellKind: r.cells[c.index]?.kind ?? "field", table: t.name, index, column: c.index, what: `${c.name} in row ${index}` } };
    }
    return { none: true };
  }
  const named = w.elements.filter((e) => !e.hidden && !!e.name && same(e.name, raw, ci));
  // The field a label is named after is meant; for set, the one that takes input.
  const inputs = action.do === "set" ? named.filter((x) => x.input) : [];
  const fields = named.filter((x) => x.kind !== "label");
  const best = inputs.length ? inputs : fields.length ? fields : named;
  if (best.length > 1) return { several: best.map((e) => `@${e.row},${e.col} (${e.kind} ${e.name}${e.text ? ` "${clean(e.text).slice(0, 30)}"` : ""})`) };
  const e = best[0];
  if (e) return { target: { kind: "element", element: e, window: w, row: e.row, col: e.col, what: `${e.kind} ${e.name}` } };
  // a toolbar button by its text ("Back", "Display document flow") or tooltip, also with the key the view prints after it ("Display Document (F2)")
  // Folded as the key's text is (clean: fullwidth "（Ｆ５）", "…"), so the text as the agent copies it matches.
  const text = clean(raw);
  const said = [text, text.replace(/\s*\((?:(?:Shift|Ctrl|Alt)\+)*(?:F\d{1,2}|Enter|Esc|PageUp|PageDown|[A-Z])\)\s*$/i, "")].map((x) => x.trim().toLowerCase());
  const k = [...w.toolbar, ...w.keys].find((x) => said.includes(clean(x.text).toLowerCase())) ?? [...w.toolbar, ...w.keys].find((x) => !clean(x.text) && said.includes(clean(x.tooltip).toLowerCase()));
  // Any action that clicks finds it too: so that the guard judges a focus or a check on it as pressing it.
  if (k && /^(press|click|dblclick|select|focus|f4|set|check)$/.test(action.do)) return { target: { kind: "key", key: k, what: `button "${clean(k.text || k.tooltip)}"` } };
  // a tab by its text ("Administration"), for the actions that open a tab
  if (/^(press|click|select)$/.test(action.do)) {
    const tabs = w.tabstrips.flatMap((ts) => ts.tabs).filter((x) => clean(x.text).toLowerCase() === said[0]);
    const tab = tabs.length === 1 ? tabs[0] : undefined;
    if (tab) return { target: { kind: "tab", window: w, row: tab.row, col: tab.col, text: clean(tab.text), what: `tab "${clean(tab.text)}"` } };
  }
  return { none: true };
}

/**
 * The SAP name with slashes (`/SCWM/FIELD`) of a scripting id that has one (`ctxt/SCWM/FIELD`, also in a whole path
 * `wnd[0]/usr/ctxt/SCWM/FIELD`), and its type: a tab's (`tabp/SCWM/TAB`) is its function code.
 */
export function slashedName(id: string): { type: string; name: string } | undefined {
  const m = /(?:^|\/)(ctxt|txt|lbl|chk|rad|cmb|btn|pwd|box|tabp)(\/[^/]+\/.+)$/.exec(id.trim());
  return m ? { type: m[1] as string, name: m[2] as string } : undefined;
}

/** A scripting path (`wnd[0]/usr/txtX`) of a window other than `w`. */
export const otherWindow = (w: { index: number }, id: string): boolean => {
  const m = /^\s*wnd\[(\d+)\]/i.exec(id);
  return !!m && Number(m[1]) !== w.index;
};

/**
 * What an action's id means on the screen, by the rule every surface uses
 * (core/ids.ts `resolveId`): the id as the view writes it, then an id
 * written nearly right when it then means one thing only:
 * - in another case (`vbak-vbeln`, `{head}`): SAP names are upper case;
 * - as a scripting id or handle (`wnd[0]/usr/ctxtVBAK-VBELN`, `ctxtVBAK-VBELN`);
 * - a table cell with a column and a row (`RV45A-MABNR[3,0]`), as SAP GUI
 *   scripting names it: the field's name and the row say which cell it is,
 *   the column index does not. Scripting counts the row from the first row
 *   on show (src/sapgui: "cell ids still count from the first row on
 *   screen"), so the table's first row on show is added to it;
 * - a table's own name with a cell's place (`TC_ITEMS[1,0]`): the cell at
 *   that column (as the table shows them) and row on show; a grid's with
 *   [col,row]: that row;
 * - `NAME[0]` for a field that is not in a table: the field.
 */
export function findTarget(s: DiagScreen, action: Action): Found {
  const w = active(s);
  const raw = String(action.id ?? action.name ?? "").trim();
  if (!raw) return { none: true };
  // A whole scripting path names its window: another window's (one behind the popup) is not this one's element of
  // the same name. Nothing here; noTargetText says where it is.
  if (otherWindow(w, raw)) return { none: true };
  const exact = lookup(w, raw, action, false);
  if (!("none" in exact)) return exact;
  // A scripting id of a name with slashes in it (`ctxt/SCWM/FIELD`, as the compact view writes it, also in a whole
  // path): that name and nothing else. Its last part (`FIELD`) may be another element of the screen.
  const slashed = slashedName(raw);
  if (slashed) return lookup(w, slashed.type === "tabp" ? `{${slashed.name}}` : slashed.name, action, true);
  const last = writtenLast(raw);
  // A scripting type prefix (ctxt, txt, chk, btn...): lower case before SAP's upper-case name, or one of the known ones.
  const bare = /^[a-z]+[A-Z%<*]/.test(last) ? last.replace(/^[a-z]+/, "") : last.replace(/^(?:ctxt|txt|lbl|chk|rad|cmb|btn|tbl|pwd)(?=.)/i, "");
  // A classic list's label as scripting names it, lbl[col,row]: that place of the screen, as @row,col.
  const label = /^lbl\[(\d+),(\d+)\]$/i.exec(last);
  if (label) return lookup(w, `@${label[2]},${label[1]}`, action, true);
  const forms = [...new Set([raw, last, bare])];
  const unique = (f: Found): { target: Target } | undefined => ("target" in f ? f : undefined);
  // A tab strip by its name with the tab in "value" ({"do":"select","id":"TAXI_TABSTRIP_HEAD","value":"Administration"}):
  // that tab, by its function code, name or text, when one tab fits.
  const strip = action.value != null && /^(press|click|select)$/.test(action.do) ? w.tabstrips.find((ts) => forms.some((f) => same(ts.name, f, true))) : undefined;
  if (strip) {
    const v = clean(String(action.value)).replace(/^\{(.*)\}$/, "$1");
    const tabs = strip.tabs.filter((t) => same(t.fcode, v, true) || same(t.name, v, true) || clean(t.text).toLowerCase() === v.toLowerCase());
    const tab = tabs.length === 1 ? tabs[0] : undefined;
    if (tab) return { target: { kind: "tab", window: w, row: tab.row, col: tab.col, text: clean(tab.text), what: `tab "${clean(tab.text)}"` } };
  }
  // A field's type in front of a button's name (ctxtBT_POST) is written nearly right, and such an id never means a button.
  const fieldTyped = bare !== last && /^(?:ctxt|txt|chk|rad|cmb|pwd)/i.test(last);
  const button = (t: Target) => t.kind === "key" || (t.kind === "element" && t.element.kind === "button");
  for (const f of forms) {
    const hit = unique(lookup(w, f, action, true));
    if (hit && !(fieldTyped && f === bare && button(hit.target))) return hit;
  }
  for (const f of forms) {
    const two = /^(.+)\[(\d+),(\d+)\]$/.exec(f);
    if (two) {
      const [, name = "", col = "", row = ""] = two;
      // Scripting's row is counted from the table's first row on show; the view's FIELD[n] is the table's own row.
      const first = (t: { rows: { index: number }[] }) => t.rows[0]?.index ?? 0;
      const table = w.tables.find((t) => same(t.name, name, true));
      if (table) {
        const c = [...table.columns].sort((a, b) => a.position - b.position)[Number(col)];
        const hit = c && unique(lookup(w, `${c.name}[${first(table) + Number(row)}]`, action, false));
        if (hit) return hit;
        continue;
      }
      const owner = w.tables.find((t) => t.columns.some((c) => same(c.name, name, true)));
      const hit = unique(lookup(w, `${name}[${owner ? first(owner) + Number(row) : row}]`, action, true));
      if (hit) return hit;
    }
    const zero = /^(.+)\[0\]$/.exec(f);
    if (zero?.[1] && !w.tables.some((t) => t.columns.some((c) => same(c.name, zero[1] as string, true)))) {
      const hit = unique(lookup(w, zero[1], action, true));
      if (hit?.target.kind === "element") return hit;
    }
  }
  // A button's or a tab's function code without its braces ("MEV4000BUTTON", "T\06"): agents drop them. A tree
  // node key is not taken this way.
  for (const f of forms) {
    if (/^\{.*\}$/.test(f) || f.includes("[") || f.startsWith("@")) continue;
    const hit = unique(lookup(w, `{${f}}`, action, true));
    if (hit && hit.target.kind !== "node" && !(fieldTyped && f === bare && button(hit.target))) return hit;
  }
  // A selection criterion by its name ("MS_MATNR", "ctxtMS_MATNR"): its "from" field, MS_MATNR-LOW, never -HIGH.
  // A field only (never a button or a label); several are refused with their places.
  for (const f of new Set([bare, last])) {
    if (/[[{@/]/.test(f) || /-(LOW|HIGH)$/i.test(f)) continue;
    const from = lookup(w, `${f}-LOW`, action, true);
    if ("several" in from) return from;
    if ("target" in from && from.target.kind === "element" && from.target.element.kind !== "button" && from.target.element.kind !== "label") return from;
  }
  // An id of a line that holds several (`Sales {tabpT\01}`, `Back {btn[3]}`) copied with its braces: the id in them.
  const inner = /^\{([a-z]+[A-Z%*\[/].*)\}$/.exec(raw)?.[1];
  if (inner) return findTarget(s, { ...action, id: inner });
  return { none: true };
}

/**
 * The id the view writes for a target found from an id written nearly right
 * (core/ids.ts `nearMiss`): a field's name, a tab's {FCODE}. The driver says
 * it in the answer ("set MS_MATNR-LOW (you wrote MS_MATNR)") and is sent it
 * to act on. Undefined when the id was written as the view writes it, or the
 * target has no such id that names it alone.
 */
export function nearId(s: DiagScreen, action: Action, target: Target | undefined): string | undefined {
  if (!target || typeof action.id !== "string") return undefined;
  const w = active(s);
  const raw = action.id.trim();
  if (!("none" in lookup(w, raw, action, false))) return undefined;
  // The id the compact view writes for it (`ctxtVBAK-VBELN`, `tabpT\01`): written right, acted on as written.
  if (target.kind === "element" && same(elementId(w, target.element), raw, false)) return undefined;
  if (target.kind === "tab" && w.tabstrips.some((ts) => ts.tabs.some((t) => t.row === target.row && t.col === target.col && same(tabId(t), raw, false)))) return undefined;
  let id: string | undefined;
  if (target.kind === "element" && target.element.name) id = target.element.name;
  else if (target.kind === "tab") {
    const tab = w.tabstrips.flatMap((ts) => ts.tabs).find((t) => t.row === target.row && t.col === target.col);
    if (tab?.fcode) id = `{${tab.fcode}}`;
  }
  if (!id || id === raw) return undefined;
  // The id must name that target again, and it alone.
  const back = lookup(w, id, action, false);
  if (!("target" in back)) return undefined;
  const b = back.target;
  const sameTarget = b.kind === "element" && target.kind === "element" ? b.element === target.element : b.kind === "tab" && target.kind === "tab" && b.row === target.row && b.col === target.col;
  return sameTarget ? id : undefined;
}

/**
 * A table cell named as sap_act's description gives it on every surface, the table's id with "row" and
 * "col" ({"do":"set","id":"TABLE","row":0,"col":"G/L acct"}), in the form the view and this method use:
 * FIELD[n], n the table's own row number. The column by SAP name (or its part after "-"), title, or place
 * among the columns. Any other action is returned as it is.
 */
export function tableCell(s: DiagScreen, action: Action): Action {
  // A grid's row as GRID[n] with a column: the grid's own shape, id, row and col.
  const gridRow = /^(.+)\[(\d+)\]$/.exec(String(action.id ?? "").trim());
  if (gridRow && action.row === undefined && action.col !== undefined && action.do === "set" && namedControl(s, gridRow[1])?.kind === "grid") return { ...action, id: gridRow[1] ?? "", row: Number(gridRow[2]) };
  if (typeof action.row !== "number" || !/^(set|check|combo|focus|f4|click|dblclick|press)$/.test(action.do)) return action;
  const raw = String(action.id ?? "").trim();
  const last = writtenLast(raw);
  const w = active(s);
  if (action.col === undefined || action.col === null || String(action.col).trim() === "") {
    // A column's field name with the row ({"id":"VBAP-MATNR","row":2}): that cell, when no element has the name.
    const bare = /^[a-z]+[A-Z%<*]/.test(last) ? last.replace(/^[a-z]+/, "") : last;
    const column = w.tables.flatMap((t) => t.columns).find((c) => same(c.name, bare, true));
    if (!column || w.elements.some((e) => same(e.name, bare, true))) return action;
    const { row, ...rest } = action;
    return { ...rest, id: `${column.name}[${row}]` };
  }
  const want = clean(String(action.col));
  const tail = (n: string) => n.slice(n.lastIndexOf("-") + 1);
  const columnOf = (t: DiagTable) => {
    const cols = [...t.columns].sort((a, b) => a.position - b.position);
    const byTitle = cols.filter((c) => clean(c.title || c.tooltip).toLowerCase() === want.toLowerCase());
    return /^\d+$/.test(want) ? cols[Number(want)] : (cols.find((x) => same(x.name, want, true)) ?? cols.find((x) => same(tail(x.name), want, true)) ?? (byTitle.length === 1 ? byTitle[0] : undefined));
  };
  const named = (t: DiagTable) => same(t.name, raw, true) || same(t.name, last, true) || same(`tbl${t.program}${t.name}`, last, true);
  const { row, col: _col, ...rest } = action;
  const table = w.tables.find(named);
  if (table) {
    const c = columnOf(table);
    if (!c) throw new ActionError(`The table ${table.name} has no column "${want}": ${[...table.columns].sort((a, b) => a.position - b.position).map((x) => `${clean(x.title || x.tooltip)} ${x.name}`.trim()).join(", ")}.`);
    return { ...rest, id: `${c.name}[${row}]` };
  }
  // Agents also name the table by its columns' field names (live 2026-11-26, FB50, FIN-01 and FIN-07: each a batch
  // stopped, then two looks for the id): the common part of them ("ACGL_ITEM" with "col":"HKONT"), or one column's
  // own name with "col" naming that column again ("ACGL_ITEM-HKONT" with "col":"G/L acct"). The column is one of
  // that structure's ("ACGL_ITEM-HKONT"), unless "col" gives a whole name.
  const structure = `${last.toUpperCase()}-`;
  const owners = w.tables.filter((t) => t.columns.some((c) => c.name.toUpperCase().startsWith(structure)));
  if (owners.length === 1) {
    const t = owners[0] as DiagTable;
    // The structure's own columns, in the order shown: "col" by its last part, title or place among them.
    const mine = [...t.columns].sort((a, b) => a.position - b.position).filter((x) => x.name.toUpperCase().startsWith(structure));
    const tails = mine.filter((x) => same(tail(x.name), want, true));
    const byTitle = mine.filter((x) => clean(x.title || x.tooltip).toLowerCase() === want.toLowerCase());
    // A whole column name in "col" is that column, whatever its structure: it says which.
    const c = t.columns.find((x) => same(x.name, want, true)) ?? (tails.length === 1 ? tails[0] : undefined) ?? (byTitle.length === 1 ? byTitle[0] : undefined) ?? (/^\d+$/.test(want) ? mine[Number(want)] : undefined);
    if (!c && tails.length > 1) throw new ActionError(`"${want}" is the last part of ${tails.length} columns of the table ${t.name}: ${tails.map((x) => x.name).join(", ")}. Name the one you mean in "col" ({"id":"${t.name}","row":${row},"col":"${tails[0]?.name}"}).`);
    if (!c)
      throw new ActionError(`The table ${t.name} has no column "${want}" of ${last}: ${mine.map((x) => `${clean(x.title || x.tooltip)} ${x.name}`.trim()).join(", ")}. For a column of another structure, give its whole name in "col" ({"id":"${t.name}","row":${row},"col":"<name>"}).`);
    return { ...rest, id: `${c.name}[${row}]` };
  }
  if (owners.length > 1) return action;
  const own = w.tables.flatMap((x) => x.columns.filter((c) => same(c.name, last, true)).map((c) => ({ table: x, column: c })));
  const only = own.length === 1 ? own[0] : undefined;
  if (!only || w.elements.some((e) => same(e.name, last, true))) return action;
  // "col" names this same column: by its name, its last part, its title or its place.
  const c = only.column;
  const place = [...only.table.columns].sort((a, b) => a.position - b.position).indexOf(c);
  const itself = same(c.name, want, true) || same(tail(c.name), want, true) || clean(c.title || c.tooltip).toLowerCase() === want.toLowerCase() || (/^\d+$/.test(want) && Number(want) === place);
  if (!itself)
    throw new ActionError(`"${last}" is a column of the table ${only.table.name}, and "col" names another one ("${want}"). Send the table's id with row and col ({"id":"${only.table.name}","row":${row},"col":"${want}"}), or the column's own name with row alone ({"id":"${c.name}","row":${row}}).`);
  return { ...rest, id: `${c.name}[${row}]` };
}

/**
 * A column that stays on show when SAP GUI scrolls the table sideways: one of its first `fixedColumns` in the
 * order shown (FB50 keeps G/L account, D/C and amount). Its cells stay where they were.
 */
function fixedColumn(t: DiagTable | undefined, column: number | undefined): boolean {
  if (!t?.fixedColumns || column === undefined) return false;
  const order = [...t.columns].sort((a, b) => a.position - b.position);
  const at = order.findIndex((c) => c.index === column);
  return at >= 0 && at < t.fixedColumns;
}

/** Does the action click or type into this table control (a cell, a row, a scroll) where its sideways scroll moves things? */
function touchesTable(s: DiagScreen, action: Action, table: string): boolean {
  const n = namedControl(s, action.id);
  if (n?.kind === "table" && n.table.name === table) return true;
  if (n?.kind === "dropdown" && n.cell?.table.name === table) return !fixedColumn(n.cell.table, n.cell.table.columns.find((c) => c.name === n.element.name)?.index);
  try {
    const t = resolveTarget(s, action);
    return t?.kind === "cell" && t.table === table && !fixedColumn(active(s).tables.find((x) => x.name === table), t.column);
  } catch {
    return false;
  }
}

/** findTarget for one target: undefined when the id means nothing; a name that means several is refused. */
export function resolveTarget(s: DiagScreen, action: Action): Target | undefined {
  const f = findTarget(s, action);
  if ("several" in f) {
    const ident = String(action.id ?? action.name ?? "");
    throw new ActionError(`"${ident}" names ${f.several.length} elements on this screen: ${f.several.slice(0, 8).join(", ")}${f.several.length > 8 ? ", ..." : ""}. Use one of these ids (@row,col).`);
  }
  return "target" in f ? f.target : undefined;
}

/** The ids the active window offers, as the compact view writes them (`ctxtVBAK-VBELN`, `tabpT\01`, `btn[3]`): what a refused id is compared with. */
export function idsOf(s: DiagScreen): string[] {
  const w = active(s);
  const out: string[] = [];
  for (const e of w.elements) if (!e.hidden && e.kind !== "label" && (e.kind !== "group" || e.name)) out.push(elementId(w, e));
  for (const t of w.tabstrips) for (const tab of t.tabs) if (tab.fcode || tab.id) out.push(tabId(tab));
  for (const k of w.toolbar) if (k.enabled) out.push(`btn[${k.vkey}]`);
  for (const t of w.tables) for (const c of t.columns) out.push(`${c.name}[0]`);
  for (const c of w.controls) if (c.grid) out.push(`${c.container ?? (c.area ? String(c.id) : "value-help")}[0]`);
  for (const k of [...w.toolbar, ...w.keys]) if (k.enabled && k.text) out.push(clean(k.text));
  return [...new Set(out)];
}

/**
 * The refusal for an id of a window behind the popup in front (the compact view shows the main window's values, and
 * the elements of a popup behind another): the window it is in, and the popup with its buttons. Undefined when no
 * window behind has it.
 */
function behindPopupText(s: DiagScreen, ident: string, doing: string): string | undefined {
  if (s.windows.length < 2 || !ident.trim()) return undefined;
  const front = active(s);
  for (let i = s.windows.length - 2; i >= 0; i--) {
    const w = s.windows[i] as DiagWindow;
    let found: Found;
    try {
      found = findTarget({ ...s, windows: s.windows.slice(0, i + 1) }, { do: doing, id: ident } as Action);
    } catch {
      continue;
    }
    if ("none" in found) continue;
    // Its keys first (Continue, Cancel: what answers it), not Help, Possible Entries or New GUI window; then its own buttons, one per text.
    const keys = [...front.toolbar, ...front.keys].filter((k) => k.enabled && (k.text || k.tooltip) && ![1, 4, 74].includes(k.vkey));
    const said = new Map<string, string>();
    for (const k of keys) if (!said.has(`btn[${k.vkey}]`)) said.set(`btn[${k.vkey}]`, clean(k.text || k.tooltip));
    const texts = new Set(said.values());
    for (const e of front.elements.filter((x) => x.kind === "button" && x.input && !x.hidden)) {
      const text = clean(e.text || e.tooltip);
      if (!texts.has(text)) said.set(elementId(front, e), text);
      texts.add(text);
    }
    const buttons = [...said].map(([id, text]) => `${id} "${text}"`);
    const its = buttons.length ? ` (its buttons: ${buttons.slice(0, 8).join(", ")}${buttons.length > 8 ? ", ..." : ""})` : "";
    return `"${ident.trim()}" is in wnd[${w.index}] "${clean(w.title)}", behind the popup wnd[${front.index}] "${clean(front.title)}"${its}: actions go to the popup until it closes, so nothing was done. Answer or close the popup first.`;
  }
  return undefined;
}

/** The refusal for an id that means nothing on the screen, with the closest ids the screen has. */
export function noTargetText(s: DiagScreen, ident: string, doing = "press"): string {
  // An id of a window behind the popup: said so, with the popup, not the popup's ids closest to it.
  const behind = behindPopupText(s, ident, doing);
  if (behind) return behind;
  // A scripting path's last part; a name with slashes (`ctxt/SCWM/FIELD`) whole.
  const want = ident.trim().replace(slashedName(ident) ? /^.*\/(?=(?:ctxt|txt|lbl|chk|rad|cmb|btn|pwd|box|tabp)\/[^/]+\/[^/]+$)/ : /^.*\//, "");
  // btn[N] is function key N: a key the screen does not have is said with the keys it has.
  if (/^btn\[\d+\]$/i.test(want)) {
    const has = [...active(s).toolbar, ...active(s).keys].filter((k) => k.enabled && k.vkey !== undefined);
    const list = [...new Map(has.map((k) => [k.vkey, `btn[${k.vkey}] "${clean(k.text || k.tooltip) || k.key}"`])).values()];
    return `No key "${want}" on this screen (btn[N] is function key N)${list.length ? `. It has: ${list.slice(0, 15).join(", ")}${list.length > 15 ? ", ..." : ""}` : ""}. Press one of these, or a button by its text.`;
  }
  // A toolbar control's button by its text or code: read only, never a target.
  const bar = toolbarControlOf(s, want);
  if (bar) return readOnlyToolbar(bar, want);
  // A cell of a table row not on show (the table scrolled by a read): said, with the scroll.
  const cell = /^(.+)\[(\d+)\]$/.exec(want);
  const owner = cell ? active(s).tables.find((t) => t.columns.some((c) => same(c.name, cell[1] ?? "", true))) : undefined;
  if (cell && owner && !owner.rows.some((r) => r.index === Number(cell[2]))) {
    const on = owner.rows.map((r) => r.index);
    const shown = on.length ? ` (rows ${Math.min(...on)} to ${Math.max(...on)} are)` : "";
    const n = Number(cell[2]);
    if (!owner.totalRows || n < owner.totalRows)
      return `Row ${n} of table ${owner.name} is not on show${shown}. Scroll the table to it first ({"do":"scroll","id":"${owner.name}","to":${n}}), then act on it.`;
  }
  const close = idsOf(s)
    .map((id) => ({ id, d: distance(id, want) / Math.max(id.length, want.length, 1) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 3)
    .map((x) => x.id);
  const w = active(s);
  const keys = [...w.toolbar, ...w.keys].filter((k) => k.enabled && (k.text || k.tooltip));
  // {CODE} for a toolbar button or a function key: the traffic carries no function code for them.
  const code = /^\{.+\}$/.test(ident.trim()) && keys.length
    ? ` Toolbar buttons and function keys cannot be named by a function code: SAP's traffic does not carry one for them. Press them by key ({"do":"key","key":3}) or by text ({"do":"press","id":"Back"}); this screen has ${keys.slice(0, 12).map((k) => `${k.key} "${clean(k.text || k.tooltip)}"`).join(", ")}${keys.length > 12 ? ", ..." : ""}. A function code can also go through the command field: {"do":"okcode","value":"<code>"}.`
    : "";
  return `No control "${ident}" on this screen${close.length ? ` (closest: ${close.join(", ")})` : ""}. Use an id from sap_look (ctxtNAME, btnNAME, tabpCODE, FIELD[n], @row,col; the screen may have changed).${code}`;
}

/** The refusal for a button, a key, a tree node or a menu entry SAP shows greyed out: SAP would do nothing with it. */
export const greyedOut = (what: string): string =>
  `${what} is greyed out: SAP does not offer it on this screen now (in this mode, or for this data), so nothing was clicked. Look at the screen for the function that is offered, or for what has to be chosen first.`;

/**
 * Why an action goes to something SAP greys out on this screen, or
 * undefined: said at once, before any input reaches SAP GUI.
 */
export function greyedRefusal(s: DiagScreen, action: Action, target: Target | undefined): string | undefined {
  const w = active(s);
  const clicks = /^(press|click|dblclick|select|f4)$/.test(action.do);
  if (target?.kind === "key" && !target.key.enabled && clicks) return greyedOut(target.what);
  if (target?.kind === "node" && target.disabled && clicks) return greyedOut(target.what);
  if (target?.kind === "element") {
    const e = target.element;
    if (e.kind === "button" && !e.input && clicks) return greyedOut(target.what);
    if ((e.kind === "checkbox" || e.kind === "radio") && !e.input && (action.do === "check" || clicks))
      return `${target.what} cannot be changed here: it is greyed out (read-only). It stays ${e.checked ? "checked" : "unchecked"}.`;
  }
  const all = [...w.toolbar, ...w.keys];
  if (action.do === "key") {
    const n = vkeyNumber(action.key ?? action.value);
    const ks = all.filter((k) => k.vkey === n);
    if (n !== undefined && n !== 0 && ks.length && ks.every((k) => !k.enabled)) return greyedOut(`key ${ks[0]?.key ?? n} "${clean(ks[0]?.text || ks[0]?.tooltip)}"`);
  }
  // An okcode is not checked against the toolbar: its buttons carry no function code in the traffic.
  return undefined;
}

/**
 * A sideways scroll: nothing to do, since the view has every column SAP sent. A table control with columns right of
 * its edge says how a cell there is reached (set reaches it with Tab where that was checked).
 */
export function sidewaysNote(n: Named): string {
  const hidden = n.kind === "table" ? n.table.columns.filter((c) => !c.visible) : [];
  if (!hidden.length) return `nothing to scroll sideways: the view already shows every column of ${n.id}`;
  return `nothing scrolled: the view already shows every column of ${n.id}, those right of its edge included (${hidden.slice(0, 4).map((c) => c.name).join(", ")}${hidden.length > 4 ? ", ..." : ""}); to type into one, set it by its id: it is reached with Tab where that is safe, else refused`;
}

/** A value typed in SAP GUI that SAP has not received yet: kept until the next screen comes. */
export interface Typed {
  /** The step of the mode it was typed on: it holds while no new screen came. */
  step: number;
  window: number;
  program: string;
  dynpro: string;
  name: string;
  row: number;
  col: number;
  /** A cell of a table control: the table, the table's own row number (as the view prints it) and the column index. */
  table?: { name: string; index: number; column: number };
  value: string;
  /** A checkbox or radio button ticked or cleared by `check`: its new state (SAP gets it with the next Enter, like a typed value). */
  checked?: boolean;
  /** Typed where SAP put the cursor, with no click. */
  atCursor?: boolean;
}

/** A copy of the screen with the typed values in their fields, marked as typed. */
export function withTyped(s: DiagScreen, typed: Typed[]): DiagScreen {
  if (!typed.length) return s;
  const copy = structuredClone(s);
  for (const t of typed) {
    const w = copy.windows[t.window];
    if (!w || w.program !== t.program || w.dynpro !== t.dynpro) continue;
    if (t.table) {
      const cell = w.tables.find((x) => x.name === t.table?.name)?.rows.find((r) => r.index === t.table?.index)?.cells[t.table.column];
      if (cell) Object.assign(cell, t.checked !== undefined ? { checked: t.checked, typed: true } : { text: t.value, typed: true, ...(cell.kind === "dropdown" ? { key: t.value } : {}) });
      continue;
    }
    const e = w.elements.find((x) => x.name === t.name && x.row === t.row && x.col === t.col);
    if (e) Object.assign(e, t.checked !== undefined ? { checked: t.checked, typed: true } : { text: t.value, typed: true, required: false, ...(e.kind === "dropdown" ? { key: t.value } : {}) });
  }
  return copy;
}

/**
 * Status messages of screens a step went through before the last one: SAP can answer with a screen and at
 * once go on to another (FB50 after posting: "S: Document 100000006 was posted", then the empty entry
 * screen with "E: Enter valid date"), and the first message would be lost. Said once each, without the
 * last screen's own.
 */
export function passedMessages(kept: readonly { step: number; line: string }[], before: number, last: string | undefined): string[] {
  const seen = new Set<string>(last ? [last] : []);
  const out: string[] = [];
  for (const m of kept) {
    if (m.step <= before || seen.has(m.line)) continue;
    seen.add(m.line);
    out.push(`SAP also showed, on a screen this step went through: ${m.line.replace(/^sbar {2}status {2}/, "")}`);
  }
  return out;
}

/**
 * A success or information message of the screen an action ended on, said in the action's own line: in a batch the
 * answer shows only the last screen, and FB50's "Document 100000012 was posted", the answer to an Enter at a
 * warning, was lost under the next action's "Enter valid date" (live 2026-11-26: the agent took the posting for
 * failed and posted twice more).
 */
export function successNote(moved: boolean, after: DiagScreen | undefined): string | undefined {
  const m = after?.message;
  if (!moved || !m?.text || (m.type !== "S" && m.type !== "I")) return undefined;
  return `SAP: ${statusLine(m).replace(/^sbar {2}status {2}/, "")}`;
}

/** Is this element where SAP put the cursor? */
function atFocus(w: DiagWindow, e: DiagElement): boolean {
  return !!w.focus && w.focus.row === e.row && w.focus.col === e.col && (!w.focus.name || w.focus.name === e.name);
}

/**
 * After an error SAP keeps every field closed but the one to correct, and puts the cursor there: when the target is
 * the only field or table cell of the window that takes input, the cursor is in it. XD01's tax classification
 * (MD-01, 2026-12-06): SAP put the cursor in its table, a subscreen that scrolls on its own; the mouse wheel that
 * brings a cell on show then scrolled the table instead, which sent the screen to SAP, and the value was lost each
 * time. Typed there with no click and no wheel.
 */
export function onlyOpen(s: DiagScreen, t: Extract<Target, { kind: "element" | "cell" }>): boolean {
  if (s.message?.type !== "E") return false;
  const w = active(s);
  if (t.window.index !== w.index) return false;
  // A grid or a text editor may hold the caret: where it is, the decoder does not know.
  if (w.controls.some((c) => c.kind === "grid" || (c.kind === "text" && !c.readOnly))) return false;
  // The cursor SAP set, where known: on the target, never on another element (a cell's focus is not read).
  if (w.focus && (t.kind === "cell" || !atFocus(w, t.element))) return false;
  const open = (e: DiagElement) => e.input && !e.hidden && e.kind !== "label" && e.kind !== "group";
  const elements = w.elements.filter(open);
  const cells = w.tables.flatMap((tb) => tb.rows.flatMap((r) => r.cells.filter((c) => c.input && !c.hidden).map((c) => ({ table: tb.name, index: r.index, column: c.column }))));
  if (t.kind === "element") return cells.length === 0 && elements.length === 1 && elements[0] === t.element;
  const only = cells[0];
  return elements.length === 0 && cells.length === 1 && !!only && only.table === t.table && only.index === t.index && only.column === t.column;
}

/**
 * The screen y of the row of a target typed at the cursor, when sure: not in a subscreen that scrolls on its own
 * (SAP GUI scrolls it to the cursor by itself), not scrolled out, on show in the window.
 */
function caretRow(t: Extract<Target, { kind: "element" | "cell" }>, g: Geometry): number | undefined {
  const sc = t.kind === "element" ? t.element.scroll : t.window.tables.find((tb) => tb.name === t.table)?.scroll;
  if ((sc && sc.rows > sc.bottom - sc.top) || (t.kind === "element" && t.element.scrolledOut)) return undefined;
  const shown = t.row - scrolledRows(t.window);
  if (shown < 0 || shown > lastClickRow(t.window)) return undefined;
  return g.at(t.window, t.row, t.col, 1)[1];
}

/** Typing into the field the cursor is in: its text selected and replaced, no click (the caret checked on its row `y` when known, below `below`). */
function cursorPlan(what: string, value: string, below?: number, y?: number): Plan {
  return {
    steps: typeHere(value, y, below),
    note: `typed into ${what}, where SAP put the cursor`,
    answer: "no",
  };
}

/** "0010" and "10", "or" and "OR" are the same value as SAP shows it. */
const sameValue = (a: string, b: string) => {
  const n = (v: string) => clean(v).toUpperCase().replace(/^0+(?=\d)/, "");
  return n(a) === n(b);
};

/**
 * After the step that sent them: the typed values the screen does not show,
 * when it is still the screen they were typed on (a field SAP changed or
 * did not take). One line each.
 */
export function typedMisses(typed: Typed[], after: DiagScreen, sentCells: readonly SentCell[] = [], sentRead = false): string[] {
  const out: string[] = [];
  for (const t of typed) {
    // A table cell SAP GUI's request did not carry as typed: the input never reached the cell (FB50's D/C after a
    // dropdown whose list did not open went out blank). Said as such, not as something SAP refused.
    if (t.table && t.checked === undefined && sentCells.some((c) => c.table === t.table?.name)) {
      const went = sentCells.find((c) => c.table === t.table?.name && c.index === t.table?.index && c.column === t.table?.column);
      if (!went || !sameValue(went.text, t.value)) {
        // Where it went instead: another cell of the row that SAP GUI sent with the value (or its start, cut to the cell).
        const other = sentCells.find((c) => c.table === t.table?.name && c.index === t.table?.index && c.column !== t.table?.column && c.text.length >= 2 && clean(t.value).toUpperCase().startsWith(c.text.toUpperCase()));
        const columns = after.windows[t.window]?.tables.find((x) => x.name === t.table?.name)?.columns;
        const into = other ? columns?.find((c) => c.index === other.column) : undefined;
        out.push(`${t.name}[${t.table.index}]: SAP GUI did not send the "${t.value}" typed there (it sent ${went ? `"${went.text}"` : "nothing"} for that cell), so the input did not reach it${into ? `: it went into ${into.name}${clean(into.title) ? ` ("${clean(into.title)}")` : ""} of the same row instead, where it has to be cleared` : ""}. Type it again.`);
        continue;
      }
    }
    const w = after.windows[t.window];
    if (!w || w.program !== t.program || w.dynpro !== t.dynpro) continue;
    const target = t.table ? w.tables.find((x) => x.name === t.table?.name)?.rows.find((r) => r.index === t.table?.index)?.cells[t.table.column] : w.elements.find((x) => x.name === t.name && x.row === t.row && x.col === t.col);
    if (t.checked !== undefined) {
      if (target && !!target.checked !== t.checked) out.push(`${t.name}${t.table ? `[${t.table.index}]` : ""} is ${target.checked ? "ticked" : "not ticked"} after this step, not as it was set: SAP changed it or did not take it.`);
      continue;
    }
    const now = target?.text;
    // SAP may put a text after the key typed (ME21N's supplier "1000" shows "1000 EXAMPLE SUPPLIES"): taken.
    if (now === undefined || sameValue(now, t.value) || sameValue(clean(now).split(" ")[0] ?? "", t.value)) continue;
    // A cell of a table SAP GUI's request carried nothing of (XD01's tax classification, MD-01 2026-12-06: lost each
    // time, then called "SAP did not take it"): the typing never reached the table. Not said when the request had
    // cells of a table not known, nor when nothing of the request was read (a test, an older decoder).
    if (t.table && sentRead && !sentCells.some((c) => c.table === t.table?.name || c.table === "")) {
      out.push(`${t.name}[${t.table.index}]: SAP GUI sent nothing of table ${t.table.name} with this step, so the "${t.value}" typed there never reached SAP${t.atCursor ? "" : " (the click may have landed beside the cell)"}. Type it again; if it is lost again, ask the user to fill it in SAP GUI.`);
      continue;
    }
    out.push(`${t.name}${t.table ? `[${t.table.index}]` : ""} shows "${clean(now)}" after this step, not the typed "${t.value}": SAP changed it or did not take it.`);
  }
  return out;
}

/** What a surface shares between its drivers: window bindings, the cell calibration, and the environment. */
export interface DriverShared {
  /** Session window handle to the "connection:mode" it was matched to (geometry.ts `pickWindow`). */
  bound: Map<number, string>;
  /** Is a "connection:mode" still open? */
  live(key: string): boolean;
  /** The titles of every open routed mode's screen: how many windows of a title may be routed. */
  routedTitles?(): string[];
  env: Record<string, string | undefined>;
  /** Session windows maximized once already (or left as they are): never again, so a window the user restores stays so. */
  maximized?: Set<number>;
}

/** Milliseconds waited after the session window was maximized, before the okcode goes. */
const MAXIMIZE_SETTLE_MS = 400;

/** SAP_DIAG_MAXIMIZE=off (or 0, false, no): SAP GUI's session window keeps the size the user gave it. */
export const maximizeOff = (env: Record<string, string | undefined>): boolean => /^(off|0|false|no)$/i.test((env.SAP_DIAG_MAXIMIZE ?? "").trim());

/** Where the time of the last action went. */
interface ActTiming {
  total: number;
  input: number;
  start: number;
  sap: number;
  settle: number;
  decode: number;
  requests: number;
}

/** The longest a driver waits, before an action, for SAP's answer to a step still running. */
const BUSY_MS = 2000;

export class DiagDriver implements Driver {
  info: SessionInfo;
  /** Tree folders opened or closed by the keyboard without SAP knowing: shell id to node key to open. */
  private local = new Map<number, { count: number; nodes: Map<string, boolean> }>();
  /** Checks for the next screen: changes SAP gets only with the next step (a dropdown without a function code). */
  private later: ((s: DiagScreen) => string | undefined)[] = [];
  private last: ActTiming | undefined;
  private shared: DriverShared;

  constructor(
    info: SessionInfo,
    private conn: Connection,
    private mode: number,
    private host: Transport,
    shared?: DriverShared,
  ) {
    this.info = info;
    this.shared = shared ?? { bound: new Map(), live: () => true, env: {} };
  }

  private get key(): string {
    return `${this.conn.n}:${this.mode}`;
  }

  /** The keyboard's tree changes of one tree, while SAP's nodes of it stay the same. */
  private localOf(c: DiagControl): Map<string, boolean> | undefined {
    const l = this.local.get(c.id);
    if (!l) return undefined;
    if (!c.tree || c.tree.nodes.length !== l.count) {
      this.local.delete(c.id);
      return undefined;
    }
    return l.nodes;
  }

  /** The screen of this mode, with the keyboard's tree changes. */
  private screen(): DiagScreen {
    const s = this.conn.decoder.screen(this.mode);
    if (!this.conn.open) throw new ActionError("This SAP GUI connection is closed. Call sap_sessions to see what is open.");
    if (!s) throw new ActionError("No screen has come through the router for this session yet: press Enter in SAP GUI once.");
    if (!this.local.size) return s;
    return {
      ...s,
      windows: s.windows.map((w) => ({
        ...w,
        controls: w.controls.map((c) => {
          const nodes = this.localOf(c);
          if (!nodes || !c.tree) return c;
          return { ...c, tree: { ...c.tree, nodes: c.tree.nodes.map((x) => (nodes.has(x.key) ? { ...x, expanded: nodes.get(x.key) as boolean } : x)) } };
        }),
      })),
    };
  }

  async refresh(): Promise<SessionInfo> {
    this.info = describe(this.conn, this.mode, this.screen());
    return this.info;
  }

  async valid(): Promise<boolean> {
    return this.conn.open && !!this.conn.decoder.screen(this.mode);
  }

  async look(options: LookOptions): Promise<string> {
    // SAP's answer to the last step was lost or unreadable: any look (whole, by id, the menus) takes the last screen read as the state.
    // Not a look kept for the server's bookkeeping (the recorder's): the agent's next look or action must still see it.
    const lost = options.keep ? this.conn.traffic.troubled(this.mode) : this.conn.traffic.recover(this.mode);
    const recovered = lost
      ? "\nNOTE SAP's answer to the last step was lost or could not be read on the connection: this is the last screen read whole, and actions now go on from it. The session state is not known for sure: if SAP GUI shows another screen, press Enter in SAP GUI once and look again."
      : "";
    if (options.id?.trim().toLowerCase() === "mbar") return menuView(this.screen()) + recovered;
    if (options.id)
      return (
        (await lookControl(
          {
            // With the values typed on this screen in their cells; a read that would scroll answers the page on show while they are pending.
            screen: () => withTyped(this.screen(), this.typed()),
            scrollTo: (id, row) => this.scrollTo(id, row).then(() => undefined),
            entries: (id) => this.entriesOf(this.screen(), id),
            pending: () => {
              const n = this.typed().length;
              return n ? `${n} change${n === 1 ? "" : "s"} typed on this screen ${n === 1 ? "has" : "have"}` : undefined;
            },
          },
          options,
        )) + recovered
      );
    const view = diagView(withTyped(this.screen(), this.typed()), options.compact ? { compact: true } : { maxRows: 100_000 });
    if (recovered) return view + recovered;
    return this.conn.traffic.pending(this.mode) ? `${view}\nNOTE SAP is still working on a step: this screen is from before it and will change. Look again in a moment, and act when the step has ended.` : view;
  }

  /** The values typed on the screen on show that SAP has not received yet; those of an earlier screen are dropped. */
  private typed(): Typed[] {
    const step = this.conn.steps.get(this.mode) ?? 0;
    const kept = (this.conn.typed.get(this.mode) ?? []).filter((t) => t.step === step);
    this.conn.typed.set(this.mode, kept);
    return kept;
  }

  /**
   * The screen the guard judges: SAP's, without the cursor SAP set when the agent has clicked or typed into a field
   * since (set, focus, check, combo). SAP GUI's keyboard focus is in that field, so Enter presses no push button there.
   */
  private judging(s: DiagScreen): DiagScreen {
    const moved = this.cursorMoved;
    if (!moved || moved.mode !== this.mode || moved.step !== (this.conn.steps.get(this.mode) ?? 0)) return s;
    return {
      ...s,
      windows: s.windows.map((w, i) => {
        if (i !== s.windows.length - 1) return w;
        const { focus: _, ...rest } = w;
        return rest;
      }),
    };
  }

  /** The step at which an input of the agent put SAP GUI's keyboard focus into a field (`judging`). */
  private cursorMoved: { step: number; mode: number } | undefined;

  /** Which popups a value help (F4) opened: judged in `assess`, told each act (core/value-help.ts). */
  private readonly valueHelp = new ValueHelpTrail();
  /** The top popup at the last judgement was opened by a value help (DiagContext fromF4). */
  private fromF4 = false;

  async assess(given: Action): Promise<Assessment> {
    const s = this.judging(this.screen());
    if (inDebugger(s)) throw new ActionError(DIAG_IN_DEBUGGER);
    // The top popup a value help (F4) opened: its address search takes Enter as a search (core/value-help.ts, SAP-208).
    const w = active(s);
    this.fromF4 = this.valueHelp.look(w.modal || w.index > 0 ? { window: w.index, title: w.title } : undefined);
    this.judged = { action: JSON.stringify(given), step: this.conn.steps.get(this.mode) ?? 0 };
    const action = tableCell(s, given);
    const target = resolveTarget(s, action);
    // An id that names nothing here is said as such, with the closest ids, not refused as a write the guard cannot see.
    if (!target && /^(set|focus|check|click|dblclick|press|select|f4)$/.test(action.do) && !rowControl(s, action))
      throw new ActionError(noTargetText(s, String(action.id ?? action.name ?? ""), action.do));
    // A toolbar control's buttons are read only: said as such, not refused as a write.
    const bar = action.do === "toolbar" && !namedControl(s, action.id) ? toolbarControl(s, action.id) : undefined;
    if (bar) throw new ActionError(readOnlyToolbar(bar));
    // Something SAP greys out is refused here, in assess: before the guard rates it.
    const grey = greyedRefusal(s, action, target);
    if (grey) throw new ActionError(grey);
    // focus, f4, set or check where their first click would press, tick or open something: refused.
    const misuse = target && !rowControl(s, action) ? plainMisuse(action, target) : undefined;
    if (misuse) throw new ActionError(misuse);
    // A key the input host cannot type: refused here, before the guard rates it.
    const vkey = action.do === "key" ? vkeyNumber(action.key ?? action.value) : target?.kind === "key" ? target.key.vkey : undefined;
    const untyped = vkey === undefined ? undefined : untypedKey(vkey);
    if (untyped) throw new ActionError(untyped);
    const rated = assessDiag(s, action, target, this.context());
    // An id written nearly right (MS_MATNR for MS_MATNR-LOW, a tab strip with its tab): the server acts with the id of
    // the target judged, and act takes that action as the one judged.
    const resolved = action === given ? nearId(s, action, target) : undefined;
    if (!resolved) return rated;
    this.judged.resolved = JSON.stringify({ ...given, id: resolved });
    return { ...rated, resolved };
  }

  /** Back, Cancel or Exit the driver sent on SAP Easy Access, at the step of the screen it brought (DiagContext). */
  private left: { step: number; mode: number } | undefined;
  private context(): DiagContext {
    const l = this.left;
    const step = this.conn.steps.get(this.mode) ?? 0;
    const t = this.tabbed;
    return { ...(l && l.mode === this.mode && l.step === step ? { after: "menu-leave" as const } : {}), ...(t && t.mode === this.mode && t.step === step ? { tabbed: true } : {}), ...(this.fromF4 ? { fromF4: true } : {}) };
  }

  /** The step at which Tab or Shift+Tab was sent: SAP GUI's cursor may be on any Tab stop until SAP's next screen (DiagContext). */
  private tabbed: { step: number; mode: number } | undefined;

  timing(): string | undefined {
    const t = this.last;
    if (!t) return undefined;
    const other = Math.max(0, t.total - t.input - t.start - t.sap - t.settle);
    return `${t.total} ms: input ${t.input}, start ${t.start}, sap ${t.sap}, settle ${t.settle}, other ${other}; decoding ${t.decode} (${t.requests} request${t.requests === 1 ? "" : "s"})`;
  }

  /** The SAP GUI windows of this session (the session window, then its popups), with their screen areas. */
  private async windows(s: DiagScreen, maximize = false): Promise<WindowFacts[]> {
    const all = await this.host.request<{ windows: HostWindow[] }>("windows", {}, READ_TIMEOUT_MS);
    const title = s.windows[0]?.title ?? "";
    const routed = this.shared.routedTitles?.().filter((t) => t.replace(/\s+/g, " ").trim() === title.replace(/\s+/g, " ").trim()).length ?? 1;
    const facts = { key: this.key, title, routed, ...(s.message?.text ? { status: s.message.text } : {}), ...(s.session.system ? { system: s.session.system } : {}), ...(s.session.client ? { client: s.session.client } : {}) };
    let mine = pickWindow(all.windows, facts, this.shared.bound, this.shared.live);
    // A value help drawn by a control over the main dynpro gives the window its caption ("Parameters Defining Scope of
    // Purchasing Lists (1)", S/4 ME2N, round 1), while SAP GUI's window keeps the dynpro's title: look for that one too.
    const own = s.windows[0]?.dynproTitle;
    if (typeof mine === "string" && own && clean(own) !== clean(title)) {
      const again = pickWindow(all.windows, { ...facts, title: own, routed: this.shared.routedTitles?.().filter((t) => clean(t) === clean(own)).length || 1 }, this.shared.bound, this.shared.live);
      if (typeof again !== "string") mine = again;
    }
    if (typeof mine === "string") throw new ActionError(mine);
    if (maximize) await this.maximizeOnce(s, mine.hwnd);
    const res = await this.host.request<{ windows: WindowFacts[] }>("area", { session: mine.hwnd }, READ_TIMEOUT_MS);
    return res.windows;
  }

  /**
   * Maximizes the session window, once per window (SAP GUI opens it 17 to 20 rows high, and fields under its
   * edge cost a scroll and a retry). Only before an okcode that starts a transaction, whose screen SAP lays out for
   * the new size and which is held to no screen (act), and only while nothing can move under it: no popup, the
   * screen not scrolled, no input since SAP's screen, and the cell size known apart from the window's (from the
   * traffic or SAP_DIAG_CELL). Off with SAP_DIAG_MAXIMIZE=off.
   */
  private async maximizeOnce(s: DiagScreen, hwnd: number): Promise<void> {
    const done = (this.shared.maximized ??= new Set());
    if (done.has(hwnd) || maximizeOff(this.shared.env)) return;
    const main = s.windows[0];
    if (!main || s.windows.length !== 1 || main.modal || scrolledRows(main) > 0 || (main.scroll?.firstCol ?? 0) > 0) return;
    if (this.inputSince(this.conn.steps.get(this.mode) ?? 0)) return;
    if (!this.conn.traffic.font && !cellsFromEnv(this.shared.env.SAP_DIAG_CELL)) return;
    done.add(hwnd);
    const r = await this.host.request<{ maximized?: boolean }>("maximize", { session: hwnd }, READ_TIMEOUT_MS).catch(() => undefined);
    // SAP GUI may tell SAP the new size on its own: a moment for that answer, so that the okcode's is not taken for it.
    if (r?.maximized) await new Promise((res) => setTimeout(res, MAXIMIZE_SETTLE_MS));
  }

  /** The pixels of the windows: cells from the traffic (or a calibration, or the area's size), the Windows controls of the window acted on. */
  private geometry(s: DiagScreen, wins: WindowFacts[]): Geometry {
    const main = !active(s).modal;
    const top = wins[wins.length - 1] as WindowFacts;
    const env = cellsFromEnv(this.shared.env.SAP_DIAG_CELL);
    // A popup is the host window of its title: a dialog SAP GUI left with no owner (a dropped connection's error,
    // live 2026-11-20) is listed among the session's windows too, so the n-th one is not always the n-th popup.
    // By the title on show, else by the dynpro's own (a value help's caption replaces the first).
    const titled = (w: DiagWindow) => {
      if (w.index === 0) return [];
      const by = (t: string | undefined) => (t ? wins.filter((x, i) => i > 0 && clean(x.title) === clean(t)) : []);
      const hit = by(w.title);
      return hit.length ? hit : by(w.dynproTitle);
    };
    const hostOf = (w: DiagWindow): WindowFacts => (main ? wins[0] : (titled(w).length === 1 ? titled(w)[0] : wins[w.index])) ?? top;
    const cellsOf = (w: DiagWindow): Cells => {
      const area = hostOf(w).area;
      if (!area) throw new ActionError("The screen area of this SAP GUI window was not found.");
      return cellMetrics(area as Rect, w.size, this.conn.traffic.font, env);
    };
    const acting = (main ? wins[0] : top) ?? top;
    return {
      at: (w, row, col, width = 1) => {
        const c = cellsOf(w);
        // A screen taller than the window, scrolled: the rows SAP GUI scrolled by are above the area.
        return cellPoint(hostOf(w).area as Rect, w.size, row - scrolledRows(w), col, width, c);
      },
      get cells() {
        return cellsOf(active(s));
      },
      controls: (acting.controls ?? []) as { cls: string; rect: Rect }[],
    };
  }

  /** Sends one input to the host. */
  private async send(session: number | undefined, main: boolean, step: Step): Promise<{ caret?: boolean } | undefined> {
    return await this.host.request<{ caret?: boolean } | undefined>("act", { session, main, action: step }, READ_TIMEOUT_MS).catch((e) => {
      throw e instanceof HostError ? (e.code === "NOT_INPUT" ? new NotInput(e.message) : e.code === "POPUP" ? new PopupOpen(e.message) : new ActionError(e.message)) : e;
    });
  }

  /** Runs a plan: the inputs, then the wait for SAP's answer in the traffic, then the checks on the screen it brought. */
  private async run(s: DiagScreen, plan: Plan, wins: WindowFacts[], o: WaitOptions, t0: number): Promise<string> {
    const traffic = this.conn.traffic;
    const session = wins[0]?.hwnd;
    const main = !active(s).modal;
    const decode0 = traffic.decodeMs;
    const mark = traffic.mark();
    // A mark before the last input too: the request it makes is the one whose answer ends the wait.
    let last = mark;
    const tIn = Date.now();
    // More SAP GUI windows for this session than the traffic has: a window SAP GUI draws itself is on top, and a click goes to it.
    this.onTop = main && wins.length > 1 ? (wins[wins.length - 1]?.title ?? "") : undefined;
    // A dropdown chosen with the arrows (or cleared) is left with Tab too (ps/input-lib.ps1), maybe onto a push button.
    const isTab = (x: Step) => (x.do === "vk" && x.vk === VK.TAB) || (x.do === "combo" && (x.how === "arrows" || x.how === "clear"));
    // A field reached with Tab under such a window: the Tabs would go to it, and the typing after them too.
    if (this.onTop !== undefined && plan.steps.some(isTab) && plan.steps.some((x) => x.do === "type"))
      throw new ActionError(`Another window is on top of the SAP GUI window${this.onTop ? ` ("${clean(this.onTop)}")` : ""}: this field is reached with Tab, which would go to that window. Nothing was done. Next: see it with sap_screenshot and close it in SAP GUI, then set the field again.`);
    // Input goes out from here (a click that brought no text cursor too): SAP's cursor may have moved since.
    const at = { step: this.conn.steps.get(this.mode) ?? 0, mode: this.mode };
    if (plan.steps.length) this.lastInput = at;
    // A dropdown with a function code sends its choice to SAP before its Tab: the Tab may land on SAP's next screen.
    let fcodeTab = false;
    for (const [i, step] of plan.steps.entries()) {
      if (i === 0) this.stillJudged();
      const before = this.tabSent;
      if (isTab(step)) this.tabSent = at;
      if (i === plan.steps.length - 1) last = traffic.mark();
      const r = await this.send(session, main, step).catch(async (e: unknown) => {
        // SAP GUI shows a popup the traffic did not describe (a message SAP GUI draws itself, such as a termination): say what to do.
        if (main && e instanceof PopupOpen)
          throw new ActionError(`${e.message}. SAP GUI shows a popup this reader did not get from the traffic (a message SAP GUI draws itself): see it with sap_screenshot, and close it with Enter ({"do":"key","key":0}) or Cancel (key 12).`);
        // The text cursor came to another row of the same table: aimed again once by that many rows (nothing was typed yet).
        const first = e instanceof NotInput ? e : undefined;
        const again = first?.caret && step.do === "set" ? plan.reaim?.(first.caret) : undefined;
        if (!first || !again) throw e;
        await this.send(session, main, again.step).catch((e2: unknown) => {
          if (e2 instanceof NotInput) throw new NotInput(`${first.message}; aimed again once, ${Math.abs(again.rows)} row${Math.abs(again.rows) === 1 ? "" : "s"} ${again.rows > 0 ? "up" : "down"}, it missed again`, e2.caret);
          throw e2;
        });
        return undefined;
      });
      if (step.do === "combo" && isTab(step)) {
        // The host Tabs on until a field has the caret: there, Enter is a plain Enter again. Its report is not trusted
        // where the choice went to SAP first (its next screen may have come after the check).
        if (step.fcode) fcodeTab = true;
        else if (r?.caret === true) this.tabSent = before;
      }
    }
    // Every input of the plan was sent: what it typed is kept as typed (keepTyped staged it).
    this.commitTyped();
    const inputEnd = Date.now();
    if (plan.tree) this.remember(plan.tree);
    let note = plan.note;
    let answered = false;
    const timing: ActTiming = { total: 0, input: inputEnd - tIn, start: 0, sap: 0, settle: 0, decode: 0, requests: 0 };
    if (plan.answer !== "no" && plan.steps.length) {
      const reqMs = plan.answer === "yes" ? o.requestMs : Math.min(MAYBE_REQUEST_MS, o.requestMs);
      const r = await traffic.wait(this.mode, mark, inputEnd, { ...o, requestMs: reqMs }, plan.answer === "yes" ? last : mark);
      Object.assign(timing, { start: r.start, sap: r.sap, settle: r.settle, requests: r.requests });
      answered = r.answered;
      const miss = waitNote(r, { ...o, requestMs: reqMs }, plan.answer === "yes");
      if (miss) note += `; ${miss}`;
    }
    // Judged against the screen the plan left on show (the step count moved with SAP's answer).
    if (fcodeTab) this.tabSent = { step: this.conn.steps.get(this.mode) ?? 0, mode: this.mode };
    const after = this.conn.decoder.screen(this.mode);
    if (answered && after) {
      for (const check of this.later.splice(0)) {
        const said = check(after);
        if (said) note += `; ${said}`;
      }
    }
    const confirm = plan.confirm?.(after ? this.screen() : undefined, answered);
    if (confirm) note += `; ${confirm}`;
    if (plan.later && !answered) this.later.push(plan.later);
    timing.decode = Math.round(traffic.decodeMs - decode0);
    timing.total = Date.now() - t0;
    this.last = timing;
    return note;
  }

  private remember(t: TreeChange): void {
    const c = this.conn.decoder
      .screen(this.mode)
      ?.windows.flatMap((w) => w.controls)
      .find((x) => x.id === t.shell);
    if (!c?.tree) return;
    const l = this.local.get(t.shell);
    const nodes = l && l.count === c.tree.nodes.length ? l.nodes : new Map<string, boolean>();
    nodes.set(t.node, t.expanded);
    this.local.set(t.shell, { count: c.tree.nodes.length, nodes });
  }

  /** The action judged last (assess) and the screen it was judged on: act runs it on that screen only. */
  private judged: { action: string; step: number; resolved?: string } | undefined;

  /** Before an action: SAP must be done with the last step. */
  private async idle(): Promise<void> {
    const traffic = this.conn.traffic;
    if (!traffic.pending(this.mode)) return;
    if (!traffic.troubled(this.mode)) await traffic.wait(this.mode, -1, Date.now(), { requestMs: 0, answerMs: BUSY_MS, quietMs: 0, maxSettleMs: 0 });
    if (traffic.troubled(this.mode))
      throw new ActionError("SAP's answer to the last step was lost or could not be read on the connection, so the session state is unknown and nothing was sent. Look first (any sap_look, with or without an id): the look takes the last screen read as the state, and actions go on from there.");
    if (traffic.pending(this.mode)) throw new ActionError('SAP is still working on the last step. Look again in a moment (sap_look); a long step can be given more time with "timeout" (seconds).');
  }

  /**
   * Scrolls a control so that `row` (from 0) is on show, or by a word
   * (next, prev, first, last). Table controls and lists page with SAP's page
   * keys until the row is on show, each page confirmed by the next screen.
   */
  private async scrollTo(id: string, to: number | string, o: WaitOptions = waitOptions({}, this.shared.env, MAX_TIMEOUT_MS)): Promise<string> {
    const t0 = Date.now();
    let s = this.screen();
    let n = namedControl(s, id);
    if (!n) throw new ActionError(`No control "${id}" on this screen. It has: ${scrollables(s).map((x) => x.id).join(", ") || "nothing that scrolls"}.`);
    // Sideways: the view already has every column SAP sent, so there is nothing to scroll to (no input, no error).
    if (typeof to === "string" && ["right", "left", "rightmost", "leftmost"].includes(to) && n.kind !== "dropdown") return sidewaysNote(n);
    // A page key, or a grid's row fetch, sends what was typed: a scroll or a read must not.
    const typed = n.kind === "tree" ? [] : this.typed();
    if (typed.length)
      throw new ActionError(
        `${typed.length} change${typed.length === 1 ? "" : "s"} on this screen (${typed.map((t) => `${t.table ? `${t.name}[${t.table.index}]` : t.name}${t.checked !== undefined ? (t.checked ? " ticked" : " cleared") : " typed"}`).join(", ")}) ${typed.length === 1 ? "has" : "have"} not reached SAP yet, and scrolling ${n.id} would send ${typed.length === 1 ? "it" : "them"}: nothing was scrolled. Send ${typed.length === 1 ? "it" : "them"} first with Enter ({"do":"key","key":0}), then scroll or read again.`,
      );
    if (n.kind === "dropdown") throw new ActionError(`${n.id} is a dropdown: it does not scroll.`);
    if (n.kind === "tree") return `every node SAP sent of ${n.id} is in the view (sap_look with "id":"${n.id}" and "rows" reads any of them): nothing to scroll`;
    const wins = await this.windows(s);
    if (n.kind === "grid") return this.run(s, planGridScroll(n, to, this.geometry(s, wins)), wins, o, t0);
    const start = position(n);
    if (!start) throw new ActionError(`${n.id} does not scroll.`);
    const target = scrollTarget(to, start);
    let notes = "";
    for (let page = 0; page < 60; page++) {
      const plan = planPage(n, target, this.geometry(s, wins));
      if (!plan) break;
      // Its first page key starts with a click into the table: not into a scroll area the wheel moved in this step.
      const step0 = this.conn.steps.get(this.mode) ?? 0;
      const moved = this.wheeled && this.wheeled.step === step0 && this.wheeled.mode === this.mode ? this.wheeled.areas : [];
      const refusal = n.kind === "table" ? movedAreaRefusal(moved, spotOf(undefined, n), plan, n.id) : undefined;
      if (refusal) throw new ActionError(refusal);
      const before = position(n)?.first;
      const said = await this.run(s, plan, wins, o, t0);
      s = this.screen();
      n = namedControl(s, id) as Named | undefined;
      if (!n) return `${said}; ${id} is gone from the screen`;
      if (position(n)?.first === before) {
        notes = `; ${n.id} did not move with SAP's page key (${said})`;
        break;
      }
    }
    const p = position(n);
    if (!p) return `scrolled ${id}`;
    const last = p.first + p.visible - 1;
    const where = `rows ${p.first} to ${p.total !== undefined ? Math.min(last, p.total - 1) : last}${p.total !== undefined ? ` of ${p.total}` : ""}`;
    return p.first === start.first ? `${n.id} is already there: ${where}${notes}` : `scrolled ${n.id}: ${where}${notes}`;
  }

  async act(given: Action): Promise<string> {
    // The screen the action was judged on, else the one on show now (an action no assess saw). An okcode that starts a
    // transaction (/n, /nVA03) means the same on any screen and is held to none: act-engine.ts leave() sends /n unjudged.
    const judged = this.judged && [this.judged.action, this.judged.resolved].includes(JSON.stringify(given)) ? this.judged.step : (this.conn.steps.get(this.mode) ?? 0);
    this.judged = undefined;
    const anyScreen = given.do === "okcode" && okcodeKind(String(given.value ?? "")).kind === "transaction";
    this.tabSent = undefined;
    let ok = false;
    try {
      const done = await this.acting(given, anyScreen ? undefined : judged);
      ok = true;
      return done;
    } catch (e) {
      // Not every input went: nothing of this action is kept as typed, and where the cursor is is not known.
      this.tabCell = undefined;
      this.tabField = undefined;
      if (e instanceof NotInput && (given.do === "set" || given.do === "combo")) throw new ActionError(this.notInputText(given, e));
      throw e;
    } finally {
      this.valueHelp.ran(given, ok);
      this.fromF4 = false;
      this.staged = undefined;
      this.expected = undefined;
      // A Tab went (a set reached with Tab, whether it typed or failed): SAP GUI's cursor may be on any Tab stop, a push
      // button too, as after the agent's own Tab. The next Enter is judged so (DiagContext tabbed).
      if (this.tabSent) this.tabbed = this.tabSent;
      this.tabSent = undefined;
    }
  }

  /** The step at which this action's plan sent Tab or Shift+Tab (run), if it did. */
  private tabSent: { step: number; mode: number } | undefined;

  /** A set whose text cursor never came to the field: what happened, that nothing is pending of it, and the next call. */
  private notInputText(action: Action, e: NotInput): string {
    const id = String(action.id ?? action.name ?? "");
    const s = this.screen();
    let t: Target | undefined;
    try {
      t = resolveTarget(s, tableCell(s, action));
    } catch {
      t = undefined;
    }
    const what = t && "what" in t ? t.what : id;
    const left = this.typed();
    const earlier = left.length ? ` The ${left.length} value${left.length === 1 ? "" : "s"} typed before ${left.length === 1 ? "is" : "are"} still pending (${left.map((x) => (x.table ? `${x.name}[${x.table.index}]` : x.name)).join(", ")}).` : "";
    const tabbed = /after Tab/.test(e.message);
    const why = tabbed
      ? "the Tab keys did not bring the text cursor to it"
      : /no text cursor appeared/.test(e.message)
        ? "no text cursor appeared where it was clicked"
        : `the text cursor did not come to it${/aimed again/.test(e.message) ? ` (${e.message.replace(/^.*?(aimed again)/, "$1")})` : ""}`;
    if (this.onTop !== undefined)
      return `${what} took no text: another window is on top of the SAP GUI window${this.onTop ? ` ("${clean(this.onTop)}")` : ""}, and the click went to it. Nothing was typed, and nothing of this set is pending.${earlier} Next: see it with sap_screenshot and close it in SAP GUI, then set ${id} again.`;
    const next = t?.kind === "cell" ? `sap_look {"id":"${t.table}"} reads the row as SAP has it; then set the cell again` : `sap_screenshot shows what SAP GUI has there (the field may be elsewhere, or closed); then set it again`;
    const moved = this.tabSent ? " The Tabs moved SAP GUI's cursor, maybe onto a button: Enter is judged as pressing it until a field is set by a click." : "";
    return `${what} took no text: ${why}. Nothing was typed, and nothing of this set is pending (Enter would not send it).${earlier}${moved} Next: ${next}.`;
  }

  /** For the action act runs: the step it was judged on and the typed values before it, checked again before its first input (run). */
  private expected: { step: number; mode: number; typed: Typed[] } | undefined;

  /**
   * Right before the first input of an action: SAP may have sent a screen, or SAP GUI started a step, while the input
   * host looked for the windows or read the toolbar. Refused then, and what the action kept as typed is dropped again.
   */
  private stillJudged(): void {
    const e = this.expected;
    if (!e) return;
    this.expected = undefined;
    if ((this.conn.steps.get(e.mode) ?? 0) === e.step && !this.conn.traffic.pending(e.mode)) return;
    this.conn.typed.set(e.mode, e.typed);
    this.tabCell = undefined;
    throw new ActionError(SCREEN_CHANGED);
  }

  private async acting(given: Action, judged: number | undefined): Promise<string> {
    const t0 = Date.now();
    let s = this.screen();
    const action = tableCell(s, given);
    if (isLogonScreen(s.windows[0]?.program, s.windows[0]?.dynpro)) throw new ActionError(LOGON_REFUSAL);
    if (inDebugger(s)) throw new ActionError(DIAG_IN_DEBUGGER);
    await this.idle();
    // SAP ended a step (or SAP GUI was used) after the action was chosen: it would land on a screen it was not judged on.
    if (judged !== undefined) {
      if ((this.conn.steps.get(this.mode) ?? 0) !== judged) throw new ActionError(SCREEN_CHANGED);
      this.expected = { step: judged, mode: this.mode, typed: [...(this.conn.typed.get(this.mode) ?? [])] };
    }
    s = this.screen();
    // Something SAP greys out is refused before any input.
    if (/^(press|click|dblclick|select|f4|check|key)$/.test(action.do)) {
      const grey = greyedRefusal(s, action, resolveTarget(s, action));
      if (grey) throw new ActionError(grey);
    }
    const o = waitOptions(action, this.shared.env, MAX_TIMEOUT_MS);
    // Without a choice, a dropdown only says what it can: no window is needed.
    const absent = (v: unknown) => v === undefined || v === null;
    if (action.do === "combo" && absent(action.key) && absent(action.value)) return planCombo(s, action, NO_GEOMETRY, await this.entriesOf(s, action.id)).note;
    // A table SAP GUI scrolled sideways (a cell reached with Tab): where its cells are is known again with SAP's next screen.
    const step0 = this.conn.steps.get(this.mode) ?? 0;
    const sideways = this.sideways && this.sideways.step === step0 && this.sideways.mode === this.mode ? this.sideways.table : undefined;
    // The cell the last set reached with Tab still has the cursor: a set further right in its row goes on with Tab.
    const chain = this.tabCell && this.tabCell.step === step0 && this.tabCell.mode === this.mode && this.tabCell.acts === this.acts ? this.tabCell : undefined;
    // The field the last set reached with Tab under the window's edge still has the cursor: a set in a field after it goes on with Tab.
    const onFrom = this.tabField && this.tabField.step === step0 && this.tabField.mode === this.mode && this.tabField.acts === this.acts ? this.tabField : undefined;
    this.acts++;
    this.tabCell = undefined;
    this.tabField = undefined;
    if (onFrom && action.do === "set") {
      let t: Target | undefined;
      try {
        t = resolveTarget(s, action);
      } catch {
        t = undefined;
      }
      const w = active(s);
      const from = w.elements.find((e) => e.name === onFrom.name && e.row === onFrom.row && e.col === onFrom.col);
      const plan = t?.kind === "element" && from ? planFieldTabOn(w, from, t.element, t.what, String(action.value ?? "")) : undefined;
      if (plan && t?.kind === "element") {
        const wins = await this.windows(s);
        plan.note = this.keepTyped(t, String(action.value ?? ""), s).replace("(typed,", "(typed on with Tab,");
        this.tabField = { ...(plan.scrolls as { name: string; row: number; col: number }), step: step0, mode: this.mode, acts: this.acts };
        this.tabbed = undefined;
        return this.run(s, plan, wins, waitOptions(action, this.shared.env, MAX_TIMEOUT_MS), t0);
      }
    }
    if (chain && action.do === "set") {
      let t: Target | undefined;
      try {
        t = resolveTarget(s, action);
      } catch {
        t = undefined;
      }
      const table = t?.kind === "cell" && t.table === chain.table && t.index === chain.index ? active(s).tables.find((x) => x.name === chain.table) : undefined;
      const plan = t?.kind === "cell" && table ? planTabOn(table, t.index, chain.column, t.column, t.what, String(action.value ?? "")) : undefined;
      if (plan && t?.kind === "cell") {
        const wins = await this.windows(s);
        // The caret must end on the cell's row: the step before it typed there (planTabOn's last steps are typeHere's).
        const caret = plan.steps.find((x) => x.do === "caret");
        if (caret?.do === "caret") caret.y = this.geometry(s, wins).at(t.window, t.row, t.col, t.width)[1];
        plan.note = this.keepTyped(t, String(action.value ?? ""), s).replace("(typed,", "(typed on with Tab,");
        this.tabCell = { ...chain, column: t.column, acts: this.acts };
        return this.run(s, plan, wins, waitOptions(action, this.shared.env, MAX_TIMEOUT_MS), t0);
      }
    }
    if (sideways && touchesTable(s, action, sideways))
      throw new ActionError(`SAP GUI scrolled the table ${sideways} sideways to reach a cell, so where its cells are on the screen is not known until SAP's next screen: nothing was done. Send what was typed with Enter ({"do":"key","key":0}) first, then go on in the table.`);
    const scrolledScreen = this.screenMoved && this.screenMoved.step === step0 && this.screenMoved.mode === this.mode && !active(s).modal;
    if (scrolledScreen && action.do !== "key" && action.do !== "okcode" && !(action.do === "scroll" && /^(screen|usr|wnd\[0\](\/usr)?)$/i.test(String(action.id ?? ""))))
      throw new ActionError(`SAP GUI scrolled the screen (${this.screenMoved?.why === "tab" ? "to a field under the window's edge reached with Tab" : "with the mouse wheel"}), so where its fields are is not known until SAP's next screen: nothing was done. Send Enter ({"do":"key","key":0}) first.`);
    if (action.do === "scroll" && (/^(screen|usr|wnd\[0\](\/usr)?)$/i.test(String(action.id ?? "")) || ((action.id === undefined || action.id === "") && !scrollables(s).length && (screenScrolls(active(s)) || active(s).elements.some((e) => e.scrolledOut && !e.hidden))))) {
      const wins = await this.windows(s);
      const plan = planScreenScroll(active(s), action.to, this.geometry(s, wins));
      // The cursor in a table of a subscreen that scrolls on its own: the wheel may go to that table (the focus window),
      // whose scrolling sends the screen to SAP. Refused, wherever the wheel turns.
      const inTable = this.focusTable && this.focusTable.step === step0 && this.focusTable.mode === this.mode ? this.focusTable : undefined;
      if (inTable && plan.steps.some((x) => x.do === "wheel"))
        throw new ActionError(`The cursor is in table ${inTable.table} now (in a part of the screen that scrolls on its own), so the mouse wheel may scroll that table and send the screen to SAP: nothing was done. Send Enter ({"do":"key","key":0}) first, then scroll.`);
      if (plan.steps.length) this.screenMoved = { step: step0, mode: this.mode, why: "wheel" };
      return this.run(s, plan, wins, waitOptions(action, this.shared.env, MAX_TIMEOUT_MS), t0);
    }
    if (action.do === "scroll") {
      let id = action.id;
      if (typeof id !== "string" || !id.trim()) {
        const all = scrollables(s);
        if (all.length !== 1) throw new ActionError(all.length ? `scroll needs "id": one of ${all.map((x) => x.id).join(", ")}.` : "Nothing on this screen scrolls: no grid, table, tree or list.");
        id = (all[0] as Named).id;
      }
      return this.scrollTo(id, (action.to ?? "next") as number | string, o);
    }
    // A table cell by the table's own row number: a row that is not on show is scrolled to first.
    const cell = /^(.+)\[(\d+)\]$/.exec(String(action.id ?? ""));
    if (cell && !resolveTarget(s, action)) {
      const table = active(s).tables.find((t) => t.columns.some((c) => c.name.toUpperCase() === cell[1]?.toUpperCase()));
      if (table && !table.rows.some((r) => r.index === Number(cell[2])) && (table.totalRows === undefined || Number(cell[2]) < table.totalRows)) {
        const said = await this.scrollTo(table.name, Number(cell[2]), o);
        s = this.screen();
        // Never the n-th row on show instead: when the page keys did not bring row n, nothing is done.
        const again = active(s).tables.find((t) => t.name === table.name);
        if (!again?.rows.some((r) => r.index === Number(cell[2]))) throw new ActionError(`Row ${cell[2]} of the table ${table.name} is not on show after scrolling (${said}), so nothing was done in it. Look at the screen (sap_look) and scroll the table there first.`);
      }
    }
    // An okcode that starts a transaction: the screen it brings is laid out for the window, maximized first (once).
    const wins = await this.windows(s, action.do === "okcode" && okcodeKind(String(action.value ?? "")).kind === "transaction");
    const g = this.geometry(s, wins);
    const named = namedControl(s, action.id);
    const local = (n: Named | undefined) => (n?.kind === "tree" ? this.localOf(n.control) : undefined);
    let plan: Plan;
    switch (action.do) {
      case "combo":
        plan = planCombo(withTyped(s, this.typed()), action, g, await this.entriesOf(s, action.id), this.comboHow());
        this.keepChosen(s, action, plan);
        break;
      case "tree":
        plan = planTree(s, action, g, local(named));
        break;
      case "grid":
        plan = planGrid(s, action, g);
        break;
      case "toolbar": {
        let p = planToolbar(s, action, g);
        if (p === "need-buttons") {
          const r = await this.host.request<{ buttons: { name: string; tip: string; enabled: boolean; x: number; y: number }[] }>("buttons", { session: wins[0]?.hwnd }, READ_TIMEOUT_MS);
          p = planToolbar(s, action, g, r.buttons ?? []) as Plan;
        }
        // The guard judged the agent's word; the button found is judged too, and a write it was not rated as is refused.
        if (p.pressed) {
          const rated = assessDiag(this.judging(s), action, undefined, this.context());
          const logsOff = endsLogon(...p.pressed);
          const pressed = clean(p.pressed[0] || p.pressed[1]);
          // One that also writes ("Save and log off") is refused whatever the word was rated (ending throws).
          if (logsOff) ending(`the button "${clean(p.pressed.find((t) => endsLogon(t)))}" found for "${String(action.button ?? "")}"`, besidesLogoff(...p.pressed));
          // Its words as a button's words are read: a commit word, a safe word outweighed ("Refresh and Close Period"), or
          // a word that acts ("Details and Print") not outweighed by a safe one ("Print Preview").
          const own = safeTexts(s.session.language, ...p.pressed);
          const writes = !!commitWord(...p.pressed) || typeof own === "string" || (own !== true && !!actWord(...p.pressed));
          if ((writes && rated.risk !== "commit") || (logsOff && !rated.closes))
            throw new ActionError(`The button found for "${String(action.button ?? "")}" is "${pressed}", which ${logsOff ? "ends the logon" : "may write to SAP"}: nothing was pressed. Name it by its own text so that it is judged as what it is.`);
        }
        plan = p;
        break;
      }
      default: {
        // A row of a table control or a grid, a tree node by "node" (the other surfaces' shape).
        if (named && (action.do === "select" || action.do === "dblclick" || action.do === "click") && (action.row !== undefined || action.node !== undefined)) {
          if (named.kind === "tree" && action.node !== undefined) plan = planTree(s, { ...action, do: "tree", how: action.do === "dblclick" ? "double" : "select" }, g, local(named));
          else if (named.kind === "grid") plan = planGrid(s, { ...action, do: "grid", how: action.do === "dblclick" ? "double" : action.do === "select" ? "select" : "cell" }, g);
          else if (named.kind === "table" && typeof action.row === "number") {
            if (!named.table.rows.some((r) => r.index === action.row)) {
              await this.scrollTo(named.table.name, action.row, o);
              s = this.screen();
            }
            const again = namedControl(s, named.id);
            if (again?.kind !== "table") throw new ActionError(`The table ${named.id} is gone from the screen.`);
            plan = planTableRow(again, action.row, g);
          } else throw new ActionError(`${named.id} is a ${named.kind}: "row" and "node" go with a table, a grid or a tree.`);
          break;
        }
        if (named?.kind === "grid" && action.do === "set") {
          plan = planGridSet(s, action, g);
          break;
        }
        if (named?.kind === "dropdown" && action.do === "set") {
          plan = planCombo(withTyped(s, this.typed()), { ...action, do: "combo", key: action.value }, g, await this.entriesOf(s, action.id), this.comboHow());
          this.keepChosen(s, action, plan);
          break;
        }
        // check: the box's state as on show, a tick of this step included, decides whether it is clicked.
        const target = resolveTarget(action.do === "check" ? withTyped(s, this.typed()) : s, action);
        if (!target && /^(set|focus|check|click|dblclick|press|select|f4)$/.test(action.do)) throw new ActionError(noTargetText(s, String(action.id ?? action.name ?? ""), action.do));
        // The field SAP put the cursor on, scrolled out of view by SAP's count (SAP GUI scrolls to the cursor, MD-01's country
        // after "Fill out all required entry fields"): typed where the cursor is, with no click, while nothing was input since.
        const atCursor =
          action.do === "set" &&
          !this.inputSince(step0) &&
          ((target?.kind === "element" && target.element.scrolledOut && target.element.input && atFocus(active(s), target.element)) || ((target?.kind === "element" || target?.kind === "cell") && onlyOpen(s, target)));
        // The caret must be in the screen area, below SAP GUI's toolbar: never in the command field, where Enter would run the text.
        // The area's top as SAP GUI shows it: a screen SAP GUI scrolled has its first row there, not row 0.
        plan = atCursor ? cursorPlan(target.what, String(action.value ?? ""), g.at(active(s), scrolledRows(active(s)), 0, 1)[1] - g.cells.y0, caretRow(target, g)) : planPlain(s, action, target, g, local(named));
        if (action.do === "set" && (target?.kind === "element" || target?.kind === "cell")) plan = { ...plan, note: this.keepTyped(target, String(action.value ?? ""), s, atCursor) };
        // A box ticked without a function code stays in SAP GUI until the next Enter: kept like a typed value.
        if (action.do === "check" && plan.answer === "no" && plan.steps.length && (target?.kind === "element" || target?.kind === "cell")) this.keepTicked(target, s);
      }
    }
    // A scroll area the wheel moved earlier in this step: a click there not after the wheel to its top lands rows off.
    // A plan that turns the wheel there moves it: recorded before it runs (a step after the wheel may fail).
    {
      let t: Target | undefined;
      try {
        t = resolveTarget(s, action);
      } catch {
        t = undefined;
      }
      const spot = spotOf(t?.kind === "element" || t?.kind === "cell" || t?.kind === "tab" || t?.kind === "list" || t?.kind === "node" || t?.kind === "gridrow" ? t : undefined, named);
      const moved = this.wheeled && this.wheeled.step === step0 && this.wheeled.mode === this.mode ? this.wheeled.areas : [];
      const refusal = movedAreaRefusal(moved, spot, plan, t?.what ?? String(action.id ?? "it"));
      if (refusal) throw new ActionError(refusal);
      // The keyboard focus in a table of a subscreen that scrolls on its own (a cell clicked or typed into in this step):
      // SAP GUI turns the wheel to that table, not to the subscreen, and scrolling it sends the screen to SAP (MD-01,
      // 2026-12-06: the next tax row "took no text" each run, and SAP got the screen with the error). Refused.
      const inTable = this.focusTable && this.focusTable.step === step0 && this.focusTable.mode === this.mode ? this.focusTable : undefined;
      if (inTable && plan.steps.some((x) => x.do === "wheel") && spot?.scroll && sameArea(spot.scroll, inTable.area))
        throw new ActionError(`The cursor is in table ${inTable.table} now (in a part of the screen that scrolls on its own), so the mouse wheel that brings ${t?.what ?? "it"} on show would scroll that table and send the screen to SAP: nothing was done. Send Enter ({"do":"key","key":0}) first, then set it.`);
      if (spot?.scroll && plan.steps.some((x) => x.do === "wheel")) this.wheeled = { step: step0, mode: this.mode, areas: [...moved, spot.scroll] };
      // A cell of such a table clicked or typed into: the focus is in the table until SAP's next screen.
      if (t?.kind === "cell" && spot?.scroll && /^(set|focus|click|check|combo|f4)$/.test(action.do) && plan.steps.length) this.focusTable = { step: step0, mode: this.mode, table: t.table, area: spot.scroll };
    }
    const before = this.conn.steps.get(this.mode) ?? 0;
    if (plan.sideways || plan.tabbed) {
      if (plan.sideways) this.sideways = { table: plan.sideways, step: before, mode: this.mode };
      const t = resolveTarget(s, action);
      if (t?.kind === "cell") this.tabCell = { table: t.table, index: t.index, column: t.column, step: before, mode: this.mode, acts: this.acts };
    }
    // The typed values this step sends to SAP: checked on the screen it brings.
    const sent = plan.answer !== "no" && plan.steps.length ? (this.staged?.typed ?? this.conn.typed.get(this.mode) ?? []).filter((x) => x.step === before) : [];
    // Back, Cancel or Exit on SAP Easy Access: the popup it brings is SAP's Log Off popup (DiagContext).
    const leaves = !active(s).modal && menuMain(s) && [3, 12, 15].includes(sentKey(s, action) ?? -1);
    const note = await this.run(s, plan, wins, o, t0);
    if (leaves && (this.conn.steps.get(this.mode) ?? 0) !== before) this.left = { step: this.conn.steps.get(this.mode) ?? 0, mode: this.mode };
    // A click or typing in a field, a box or a dropdown: SAP GUI's keyboard focus is there now, not where SAP set the cursor.
    if (/^(set|focus|check|combo)$/.test(action.do) && plan.steps.length) {
      this.cursorMoved = { step: before, mode: this.mode };
      this.tabbed = undefined;
    }
    // Tab or Shift+Tab: the cursor may be on any Tab stop now, a push button too (an Enter is judged so: DiagContext).
    if (action.do === "key" && tabKey(action.key ?? action.value)) this.tabbed = { step: before, mode: this.mode };
    // A field under the window's edge reached with Tab: SAP GUI scrolled the screen to it.
    if (plan.scrolls) {
      this.screenMoved = { step: before, mode: this.mode, why: "tab" };
      this.tabField = { ...plan.scrolls, step: before, mode: this.mode, acts: this.acts };
    }
    const after = this.conn.decoder.screen(this.mode);
    const moved = (this.conn.steps.get(this.mode) ?? 0) !== before;
    // The status bar is the view's (sbar line): the server puts an error, a warning or a termination first.
    const lines = [note];
    if (after && moved && sent.length) lines.push(...typedMisses(sent, after, this.conn.decoder.sentCells?.(this.mode) ?? [], this.conn.decoder.sentRead?.(this.mode) ?? false));
    if (after && moved) lines.push(...passedMessages(this.conn.messages?.get(this.mode) ?? [], before, after.message ? statusLine(after.message) : undefined));
    const said = successNote(moved, after);
    if (said) lines[0] += `; ${said}`;
    // A termination message that was confirmed: SAP has ended the transaction, and the answer says so.
    if (after && moved && s.message?.type === "A" && after.message?.type !== "A")
      lines.push(`SAP ended transaction ${s.session.tcode ?? ""} after the termination message "${clean(s.message.text)}": input that was not saved there is lost. The screen below is where SAP went; start the transaction again to retry.`);
    return lines.join("\n");
  }

  /** The step of the mode at the last input sent to SAP GUI: the cursor SAP set may have moved since. */
  private lastInput: { step: number; mode: number } | undefined;
  private inputSince(step: number): boolean {
    return !!this.lastInput && this.lastInput.mode === this.mode && this.lastInput.step === step;
  }

  /** A table of a subscreen that scrolls on its own whose cell has the keyboard focus since an action of this step. */
  private focusTable: { step: number; mode: number; table: string; area: DiagElementScroll } | undefined;

  /** The scroll areas the wheel moved in this step (set, combo, click in a subscreen that scrolls on its own): known again with SAP's next screen. */
  private wheeled: { step: number; mode: number; areas: DiagElementScroll[] } | undefined;

  /** The step at which SAP GUI's screen was scrolled with the wheel: its fields' places are known again with the next screen. */
  private screenMoved: { step: number; mode: number; why: "wheel" | "tab" } | undefined;

  /** The field the last set reached with Tab under the window's edge (the cursor is there): a set in a field after it goes on with Tab. */
  private tabField: { name: string; row: number; col: number; step: number; mode: number; acts: number } | undefined;

  /** Actions run so far, and the cell the last one reached with Tab (the cursor is there): a set further right in its row goes on with Tab. */
  private acts = 0;
  private tabCell: { table: string; index: number; column: number; step: number; mode: number; acts: number } | undefined;

  /** The table SAP GUI scrolled sideways in this step, if any. */
  private sideways: { table: string; step: number; mode: number } | undefined;

  /** A dropdown's entry chosen without a function code stays in SAP GUI until the next Enter: kept like a typed value, by its key. */
  private keepChosen(s: DiagScreen, action: Action, plan: Plan): void {
    if (plan.answer === "yes" || !plan.steps.length) return;
    const key = plan.chosen;
    let t: Target | undefined;
    try {
      t = resolveTarget(s, { do: "focus", id: String(action.id ?? "") });
    } catch {
      return;
    }
    if (key !== undefined && (t?.kind === "element" || t?.kind === "cell")) this.keepTyped(t, key, s);
  }

  /**
   * How a dropdown's entry is picked: by its place in the cached list (Home, Down n: checked live on VA01 and FB50,
   * 2026-11-26, where typing the text missed when entries shared a first letter, BP's "Name" and "Number"), else
   * by its text. SAP_DIAG_COMBO=type types the text always; "arrows+1" counts one line above the cached entries.
   */
  private comboHow(): ComboHow {
    const v = (this.shared.env.SAP_DIAG_COMBO ?? "").trim();
    if (v === "type") return { how: "type", offset: 0 };
    const m = /^arrows\+(\d)$/.exec(v);
    return { how: "arrows", offset: Number(m?.[1] ?? 0) };
  }

  /** Value lists read from SAP GUI's cache, by id: a list's id names its content, so it never changes. */
  private readonly lists = new Map<string, ComboEntry[]>();

  /** The entries of the dropdown an id names, from SAP GUI's cache on this PC (the input host reads it); none when not found. */
  private async entriesOf(s: DiagScreen, id: unknown): Promise<ComboEntry[] | undefined> {
    const n = typeof id === "string" ? namedControl(s, id) : undefined;
    const list = n?.kind === "dropdown" ? n.element.valueList : undefined;
    if (!list) return undefined;
    const kept = this.lists.get(list);
    if (kept) return kept;
    const r = await this.host.request<{ entries?: ComboEntry[] }>("valueset", { list }, READ_TIMEOUT_MS).catch(() => undefined);
    const entries = (r?.entries ?? []).filter((e) => typeof e?.key === "string" && typeof e?.value === "string");
    if (entries.length) this.lists.set(list, entries);
    return entries.length ? entries : undefined;
  }

  /** Keeps the new state of a checkbox or radio button until SAP gets it with the next step. */
  private keepTicked(t: Extract<Target, { kind: "element" | "cell" }>, s: DiagScreen): void {
    const shown = withTyped(s, this.typed());
    const w = shown.windows[t.window.index];
    const now = t.kind === "element" ? w?.elements.find((x) => x.name === t.element.name && x.row === t.row && x.col === t.col) : w?.tables.find((x) => x.name === t.table)?.rows.find((r) => r.index === t.index)?.cells[t.column];
    const radio = now?.kind === "radio";
    const checked = radio ? true : !now?.checked;
    const step = this.conn.steps.get(this.mode) ?? 0;
    const name = t.kind === "element" ? t.element.name : (t.what.split(" ")[0] ?? "");
    const kept = this.typed().filter((x) => !(x.window === t.window.index && x.row === t.row && x.col === t.col && x.name === name));
    kept.push({ step, window: t.window.index, program: t.window.program, dynpro: t.window.dynpro, name, row: t.row, col: t.col, ...(t.kind === "cell" ? { table: { name: t.table, index: t.index, column: t.column } } : {}), value: "", checked });
    this.staged = { mode: this.mode, typed: kept };
  }

  /**
   * What the action on its way types or ticks, kept as typed only once every input of its plan was sent (run):
   * a set whose text cursor never came shows no value it did not type.
   */
  private staged: { mode: number; typed: Typed[] } | undefined;
  private commitTyped(): void {
    const st = this.staged;
    this.staged = undefined;
    if (st) this.conn.typed.set(st.mode, st.typed);
  }

  /** The title of a SAP GUI window over the session's that the traffic does not describe, at the last input; undefined when none. */
  private onTop: string | undefined;

  /** Keeps a value typed into a field or a table cell until SAP gets it with the next step (once sent: commitTyped); the note of the set. */
  private keepTyped(t: Extract<Target, { kind: "element" | "cell" }>, value: string, s: DiagScreen, atCursor = false): string {
    // SAP, and so this reader, sees the value with the next Enter: until then the view shows it as typed.
    const single = oneLine(value);
    const step = this.conn.steps.get(this.mode) ?? 0;
    const name = t.kind === "element" ? t.element.name : (t.what.split(" ")[0] ?? "");
    const typed = this.typed().filter((x) => !(x.window === t.window.index && x.row === t.row && x.col === t.col && x.name === name));
    typed.push({ step, window: t.window.index, program: t.window.program, dynpro: t.window.dynpro, name, row: t.row, col: t.col, ...(t.kind === "cell" ? { table: { name: t.table, index: t.index, column: t.column } } : {}), value: single.text, ...(atCursor ? { atCursor } : {}) });
    this.staged = { mode: this.mode, typed };
    const notation = notationNote(single.text, diagView(s));
    return `set ${t.kind === "cell" ? `${name}[${t.index}]` : name || t.what} = "${single.text}" (typed, sent with the next Enter)${single.had ? ` (${ONE_LINE_NOTE})` : ""}${notation ? ` (${notation})` : ""}`;
  }

  async screenshot(): Promise<Buffer> {
    // Read from the traffic, the screen has no control rectangles to box listed fields with. SAP GUI draws a
    // password as asterisks.
    if (masker().on) throw new ActionError(DIAG_MASK_REFUSAL);
    const wins = await this.windows(this.screen());
    const r = await this.host.request<{ png: string }>("screenshot", { session: wins[0]?.hwnd }, READ_TIMEOUT_MS);
    return Buffer.from(r.png, "base64");
  }

  async close(): Promise<void> {}
}

/** Planning without a window: for a plan that sends nothing. */
const NO_GEOMETRY: Geometry = {
  at: () => {
    throw new ActionError("This action needs SAP GUI's window.");
  },
  get cells(): Cells {
    throw new ActionError("This action needs SAP GUI's window.");
  },
  controls: [],
};

function describe(c: Connection, mode: number, s: DiagScreen): SessionInfo {
  const info: SessionInfo = { id: `${PREFIX}${c.n}:${mode}`, surface: "sapgui", method: "diag", where: `SAP GUI connection to ${c.target.host}:${c.target.service} through the DIAG router${mode ? " (a further session of that logon)" : ""}` };
  if (s.session.system) info.system = s.session.system;
  if (s.session.client) info.client = s.session.client;
  if (s.session.user) info.user = s.session.user;
  if (s.session.tcode) info.transaction = s.session.tcode;
  if (s.windows[0]?.title) info.title = s.windows[0].title;
  return info;
}

/** What the decoders of the open connections could not read: lost traffic, encrypted messages, unknown items. Undefined when there is no connection. */
export function decodingCheck(conns: { decoder: DiagDecoder }[]): DoctorCheck | undefined {
  if (!conns.length) return undefined;
  return healthCheck(healthOf(conns.map((c) => c.decoder)));
}

function healthCheck(h: DecodeHealth): DoctorCheck {
  const detail = healthLine(h);
  return h.snc ? { ok: false, check: "DIAG decoding", detail, fix: SNC_FIX } : { ok: true, check: "DIAG decoding", detail };
}

export interface DiagSurfaceOptions {
  port?: number;
  transport?: Transport;
  /** Where the router's messages go (a route refused, reading the traffic failed); stderr when not given. */
  log?: (m: string) => void;
  /** The shared router (default; SAP_DIAG_ROUTER), or one in this process ("process"), whose logons end with it. */
  router?: "shared" | "process";
  /** The shared router: this reader's name in its status (default: from the command line). */
  client?: string;
  /** The shared router: how to start it when none runs (default: detached, router-main). */
  spawn?: SpawnRouter;
  /** The shared router: how long it may take to start. */
  startTimeoutMs?: number;
}

/** The DIAG surface: `router` is the router of this process ("process"), `link` the link to the shared one. */
export type DiagSurface = Surface & { router?: Promise<Server>; link?: RouterLink };

/** The server's log: stderr, since stdout carries the MCP protocol. */
const stderrLog = (m: string): void => {
  process.stderr.write(`sap-ui-automation DIAG router: ${m}\n`);
};

/** The longest a look waits for the shared router's connections to be read whole (a long logon is a lot of traffic). */
const SYNC_MS = 20_000;

/** Resolves with p, or after ms. */
export function within(p: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise((r) => (timer = setTimeout(r, ms)))])
    .then(() => undefined)
    .finally(() => clearTimeout(timer));
}

const MB = (n: number) => `${Math.round(n / (1 << 20))} MB`;

export function sapguiDiagSurface(env: Record<string, string | undefined>, options: DiagSurfaceOptions = {}): DiagSurface {
  let port = 3298;
  let badPort: Error | undefined;
  try {
    port = options.port ?? diagPort(env.SAP_DIAG_PORT);
  } catch (e) {
    badPort = e as Error;
  }
  const mode = options.router ?? routerMode(env);
  const conns: Connection[] = [];
  let n = 0;
  const say = options.log ?? stderrLog;
  const tell = (m: string) => {
    try {
      say(m);
    } catch {
      // a log that fails never stops the traffic
    }
  };

  /** A reader of one connection: its decoder and the waits' traffic. */
  const reader = (target: Hop): Tap => {
    const c: Connection = { n: n++, target, decoder: new DiagDecoder(), open: true, traffic: new Traffic(), steps: new Map(), typed: new Map(), messages: new Map() };
    c.decoder.onScreen = (screen, mode) => {
      c.steps.set(mode, (c.steps.get(mode) ?? 0) + 1);
      if (screen.message?.text) {
        const kept = (c.messages?.get(mode) ?? []).slice(-9);
        kept.push({ step: c.steps.get(mode) ?? 0, line: statusLine(screen.message) });
        c.messages?.set(mode, kept);
      }
      c.traffic.screen(mode);
    };
    c.decoder.onTrouble = (mode) => c.traffic.trouble(mode);
    c.decoder.onServerMessage = (mode) => c.traffic.serverMessage(mode);
    conns.push(c);
    return {
      data: (dir, chunk) => {
        // The tracker sees SAP GUI's requests before the decoder, and SAP's bytes before the screen they make.
        if (dir === 0) c.traffic.client(chunk);
        else c.traffic.server();
        const t = performance.now();
        c.decoder.push(dir, chunk);
        c.traffic.decodeMs += performance.now() - t;
      },
      close: () => {
        c.open = false;
        c.traffic.closed();
        // A closed connection is never listed again: let its screens go, so that memory does not grow with every logon.
        const at = conns.indexOf(c);
        if (at >= 0) conns.splice(at, 1);
      },
    };
  };

  /** The readers, by the router's connection id; and what the shared router cannot give whole. */
  const readers = new Map<number, Tap>();
  const unreadable = new Map<number, HubOpen>();
  /** Connections whose reading failed once: said once, as the router's relay does. */
  const failed = new Set<number>();
  const sub: HubSubscriber = {
    open: (o) => {
      if (o.replayable) readers.set(o.id, reader({ host: o.target.host, service: o.target.service, password: "" }));
      else unreadable.set(o.id, o);
    },
    data: (id, dir, chunk) => {
      try {
        readers.get(id)?.data(dir, chunk);
      } catch (e) {
        // A reader that fails loses that chunk, never the others' nor the link.
        if (!failed.has(id)) tell(`reading the traffic failed (the connection goes on): ${(e as Error).message}`);
        failed.add(id);
      }
    },
    close: (id) => {
      unreadable.delete(id);
      failed.delete(id);
      const r = readers.get(id);
      if (!r) return;
      readers.delete(id);
      r.close();
    },
    ready: () => {},
    lost: (id) => sub.close(id),
    // In this process the hub logs itself; the shared router's messages are said here.
    event: (m) => mode === "shared" && tell(m),
    stopped: () => {
      for (const id of [...readers.keys(), ...unreadable.keys()]) sub.close(id);
    },
  };

  let hub: RouterHub | undefined;
  let router: Promise<Server> | undefined;
  let link: Link | undefined;
  let address: ReturnType<typeof routerAddress> | undefined;
  let noRouter: Error | undefined;
  if (mode === "process") {
    // Its one reader follows from the start: no history to keep.
    hub = new RouterHub({ port, env, log: tell, historyLimit: 0 });
    router = badPort ? Promise.reject(badPort) : hub.listen();
    router.catch(() => {});
    hub.subscribe(sub);
  } else if (!badPort) {
    try {
      // A bad SAP_DIAG_IDLE is said here, not as a router that never starts.
      routerIdleMs(env);
      address = routerAddress(env, port);
    } catch (e) {
      noRouter = e as Error;
    }
    if (address) {
      let warned = false;
      link = new Link({
        address,
        env,
        client: { name: options.client ?? clientName(), pid: process.pid },
        handlers: {
          ...sub,
          attached: (s: RouterStatus) => {
            // The router says again which connections it cannot give whole.
            unreadable.clear();
            if (s.capture && !warned) {
              warned = true;
              tell(CAPTURE_WARNING);
            }
          },
        },
        ...(options.spawn ? { spawn: options.spawn } : {}),
        ...(options.startTimeoutMs ? { startTimeoutMs: options.startTimeoutMs } : {}),
      });
      // Started now, as a router in the server was: SAP GUI can log on before the first call.
      void link.connect();
    }
  }

  let host: Transport | undefined = options.transport;
  const shared: DriverShared = {
    bound: new Map(),
    live: (key) => {
      const [cn, mode] = key.split(":").map(Number);
      const c = conns.find((x) => x.n === cn);
      return !!c?.open && c.decoder.screens().has(mode as number);
    },
    routedTitles: () => conns.filter((c) => c.open).flatMap((c) => [...c.decoder.screens().values()].map((x) => x.windows[0]?.title ?? "")),
    env,
  };
  const input = () => (host ??= new PsHost(env, { command: powershellExe(env), args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", INPUT_SCRIPT] }));

  const connectionsFix = `In SAP Logon, edit the connection entry: put /H/127.0.0.1/S/${port} at the start of its SAProuter string, then log on again. Connections encrypted with SNC cannot be read.`;
  const messagesFix = "A refused route is a connection entry whose SAProuter string does not lead on from this router; a failed capture is a folder that cannot be written (SAP_DIAG_CAPTURE).";

  /** doctor with the router in this process. */
  async function processChecks(): Promise<DoctorCheck[]> {
    const checks: DoctorCheck[] = [];
    try {
      await router;
      checks.push({ ok: true, check: "DIAG router", detail: `listening on 127.0.0.1:${port}, in this process (SAP_DIAG_ROUTER=process): its logons end with it` });
    } catch (e) {
      checks.push({ ok: false, check: "DIAG router", detail: (e as Error).message, fix: listenFix(e, port) });
    }
    const live = conns.filter((c) => c.open).length;
    checks.push(live ? { ok: true, check: "SAP GUI connections", detail: `${live} through the router` } : { ok: false, check: "SAP GUI connections", detail: "none through the router yet", fix: connectionsFix });
    const reading = decodingCheck(conns.filter((c) => c.open));
    if (reading) checks.push(reading);
    if (hub?.events.length) checks.push({ ok: false, check: "DIAG router messages", detail: hub.events.join("; "), fix: messagesFix });
    return checks;
  }

  /** doctor with the shared router: its own status, so what other processes hold is seen too. */
  async function sharedChecks(): Promise<DoctorCheck[]> {
    if (badPort) return [{ ok: false, check: "DIAG router", detail: badPort.message, fix: listenFix(badPort, port) }];
    if (!link || !address) return [{ ok: false, check: "DIAG router", detail: noRouter?.message ?? "no state directory", fix: /SAP_DIAG_IDLE/.test(noRouter?.message ?? "") ? "Set SAP_DIAG_IDLE to minutes (0: the router never exits by itself), or unset it (30)." : "Set SAP_CLI_STATE_DIR to a folder of your own, or SAP_DIAG_ROUTER=process to run the router inside the server (its logons then end with the server)." }];
    await link.connect();
    let status: RouterStatus | undefined;
    let why = link.error;
    try {
      const r = await askRouter(address, { op: "status" });
      if (r?.ok && "status" in r) status = r.status;
      else if (r && !r.ok) why = r.error;
    } catch (e) {
      why = (e as Error).message;
    }
    if (!status)
      return [
        {
          ok: false,
          check: "DIAG router",
          detail: `the shared router is not running: ${why ?? "it did not answer"}`,
          fix: `Run "sap-ui-automation diag-router run" to see why it does not start (its log: ${address.logFile}). Or set SAP_DIAG_ROUTER=process to run the router inside the server; its logons then end with the server.`,
        },
      ];
    const checks = routerChecks(status, { env, address });
    const live = status.connections;
    checks.push(
      live.length
        ? { ok: true, check: "SAP GUI connections", detail: `${live.length} through the router: ${live.map((c) => `${c.target}${c.system ? ` (${c.system}${c.client ? `/${c.client}` : ""})` : ""}`).join(", ")}` }
        : { ok: false, check: "SAP GUI connections", detail: "none through the router yet", fix: connectionsFix },
    );
    const old = live.filter((c) => !c.replayable);
    if (old.length)
      checks.push({
        ok: false,
        check: "SAP GUI connections to read",
        detail: `${old.map((c) => `connection ${c.id} to ${c.target}`).join(", ")}: more than ${MB(status.historyLimit)} of traffic since its logon, so a server that attaches now cannot read it (one attached before goes on)`,
        fix: "Log on again in SAP GUI to read that logon from a new server.",
      });
    const health = live.flatMap((c) => (c.decoding ? [c.decoding] : []));
    if (health.length) checks.push(healthCheck(mergeHealth(health)));
    if (status.events.length) checks.push({ ok: false, check: "DIAG router messages", detail: status.events.join("; "), fix: messagesFix });
    return checks;
  }

  return {
    name: "sapgui",
    method: "diag",
    ...(router ? { router } : {}),
    ...(link ? { link } : {}),
    async discover() {
      if (link) await within(link.connect(), SYNC_MS);
      else await router?.catch(() => undefined);
      const out: SessionInfo[] = [];
      for (const c of conns) {
        if (!c.open) continue;
        for (const [mode, s] of c.decoder.screens()) out.push(describe(c, mode, s));
      }
      return out;
    },
    async open(info) {
      const m = /^sapgui:diag:(\d+):(\d+)$/.exec(info.id);
      const c = conns.find((x) => x.n === Number(m?.[1]));
      if (!m || !c) throw new ActionError("This SAP GUI session is gone. Call sap_sessions to see what is open.");
      return new DiagDriver(info, c, Number(m[2]), input(), shared);
    },
    whenEmpty() {
      if (link?.state === "failed") return `The DIAG router could not start (${link.error}). Run sap-ui-automation doctor.`;
      if (unreadable.size) return `${unreadable.size} SAP GUI connection(s) go through the DIAG router but began too long ago for this server to read: log on again in SAP GUI.`;
      return undefined;
    },
    doctor: () => (mode === "process" ? processChecks() : sharedChecks()),
    async close() {
      // The shared router and its logons go on; the router in this process stops listening, and its connections end with the process.
      link?.close();
      await hub?.close();
      await host?.close();
    },
  };
}
