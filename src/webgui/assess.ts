/**
 * Classifies an action before it runs: read, navigate or commit (may write
 * to the database). It works from the full view of the screen (the reader's
 * text, the same format for Web GUI and SAP GUI) and from the menu entries
 * with their shortcuts, so the rules can be tested on text fixtures.
 *
 * The rule fails closed: a button, a menu entry, a function key or a function
 * code is a commit unless it is known to be safe. "Known safe" is one of:
 * - its id: a toolbar button `btn[N]` whose N is a safe function key (Enter,
 *   Back, Exit, Cancel, F4, find, paging);
 * - its function key, from the tooltip ("Back (F3)");
 * - its function code (the standard functions of ALV grids: sort, filter...);
 * - its text, when the session's logon language is covered (core/words.ts)
 *   and the text names no function that acts (safeText: print, run, copy...,
 *   "close" with another word);
 * - its place: the Goto menu, a value help, a message popup, a report's
 *   selection screen, a screen that only displays an object (each rule below
 *   says why that place writes nothing).
 * A control the view does not show cannot be ruled safe either.
 *
 * A key is judged as what it triggers: on a popup the button the reader
 * presses for it (reader.ts, "key"), elsewhere the button or menu entry that
 * carries it. Closing the logon (/nex, Log Off) is flagged `closes`: the guard
 * treats it on its own (core/guard.ts).
 *
 * The words and codes are tables in core/words.ts, shared with the other
 * surfaces. To cover a new case, add a word or a code there.
 */
import { buttonText, normalizeKey } from "../core/action.js";
import { endsWithId, isTableCell, lastSegment, menuSid, names, parentId, resolveId, writtenLast } from "../core/ids.js";
import { buttonKey, closes, commit, editingScreen, fieldChoiceRows, listRow, savesVariant, SCREEN_CODE, UNCLASSIFIED, ending, namesExecute, notSafe, outweighed, sapName, withEditing, yesText } from "../core/assess-helpers.js";
import { actsIn, changesWhatItNames, changeVerb, codeDecides, exitWord, maintainsSelection, namesEnter, namesF2, namesF8, namesSetting, onlyTranslates, runsReport, safeTexts, SELECTION_SCREEN_ID, switchesMode, TRANSLATION_TARGET_FIELD, withoutExits } from "../core/safe-text.js";
import { ActionError, type Action, type Assessment } from "../core/types.js";
import { wantsOn } from "../core/tick.js";
import { actWord, alvTotals, asksLogoff, asksToDisplay, locksDisplayOnly, withoutReleaseSettings, bareTcode, changeTitle, CLOSES_SESSIONS, commitBesides, commitCode, commitWord, screenCommitWord, continuesOrConfirms, quitsEditing, debuggerCommand, debuggerCommandRefusal, deletesLines, discardsInput, displayPopupTitle, displayScreen, displayTitle, documentKey, dropsSave, logoffAnswerWrites, draftDocument, draftEdit, itemViewButton, endsLogon, isGotoMenu, languageCovered, layoutMenu, MENU_PROGRAMS, screenFunctionCode, monitorButton, okcodeKind, opensObject, outputListEdit, optionDialog, removesViewCriterion, SAFE_VKEYS, SAFE_WORDS, safeCode, safeMeaning, safeWord, searchButton, selectButton, SAVE_VKEYS, showsOnly, statusField, transactionButton, updateRunReason, viewDialog, visible } from "../core/words.js";
import { codeRun, type Invoked } from "../core/code-runner.js";
import { addressSearch, type Popup } from "../core/value-help.js";
import { controlOfMac, vkey, vkeyNumber } from "./keys.js";
import { shortcutText, withoutShortcuts } from "./labels.js";
import type { MenuEntry } from "./page/menus.js";

/**
 * Keys that never write, whatever the screen: the safe SAP function keys
 * (SAFE_VKEYS, by the keyboard key the reader sends for each, so the two
 * lists cannot drift apart: F8 was in one and not the other), their other
 * names (F12 for Cancel, Ctrl+G for find next), and keys that only move the focus.
 */
export const SAFE_KEYS = new Set([
  ...[...SAFE_VKEYS].flatMap((n) => {
    try {
      return [keyName(vkey(n))];
    } catch {
      return [];
    }
  }),
  "F12", "CTRL_G",
  "TAB", "SHIFT_TAB", "ARROWUP", "ARROWDOWN", "ARROWLEFT", "ARROWRIGHT", "HOME", "END",
]);

/** Keys that save on every screen. */
export const SAVE_KEYS = new Set(["CTRL_S", "F11"]);

/** Keys that press the control that has the focus. */
const PRESS_KEYS = new Set(["ENTER", "SPACE"]);

/** What each kind of action does when its target is not something that runs a function. */
const BASE_RISK: Record<string, "read" | "navigate"> = {
  f4: "read",
  focus: "read",
  set: "navigate",
  check: "navigate",
  combo: "navigate",
};

/** Kinds of line that run a function when pressed. Every kind that is not in INERT is treated the same way. */
const FUNCTION_KINDS = new Set(["button", "menu", "link"]);
/** Kinds that hold input or show something: clicking one changes unsaved input at most. */
const INERT_KINDS = new Set([
  "field", "label", "tab", "radio", "checkbox", "dropdown", "group", "table", "grid", "tree", "text-editor", "html-viewer", "command-field", "status", "menubar",
]);

/** What the page says beyond the view. */
export interface AssessContext {
  /** The session's logon language ("EN", "de"); safe words count only when it is covered. */
  language?: string | undefined;
  /** The control that has the keyboard focus, when there is one. */
  focus?: FocusFacts | undefined;
  /** The top popup was opened by a value help (F4): the session's trail says so (core/value-help.ts ValueHelpTrail). */
  fromF4?: boolean | undefined;
  /** Web GUI runs as on macOS (page/control.ts PageFacts.mac): Meta (Cmd) is SAP's Ctrl, and a Meta key is judged as that Ctrl key. */
  mac?: boolean | undefined;
}

export interface FocusFacts {
  /** Scripting id of the focused control, "" when it has none. */
  sid: string;
  /** Scripting type (GuiButton, GuiCTextField...), or "html" for an element of an HTML viewer, "browser" for one of Web GUI's own dialogs. */
  type: string;
  /** For "html" and "browser": is it a button or a link itself (not a field inside one), and what does it say. */
  pressable?: boolean;
  text?: string;
}

// ---- the view, parsed ---------------------------------------------------------

export interface ViewControl {
  id: string;
  /** Window number: 0 the main window, 1.. popups. */
  window: number;
  /** field, button, tab, label, menu, link ... */
  kind: string;
  /** The rest of the line: label, value, tooltip. */
  text: string;
  /** A grid or table with a row the view marks "(selected)". */
  rowSelected?: boolean;
  /** An HTML viewer's text, its indented lines (a popup's question: POPUP_TO_CONFIRM's "Exit editing?"). */
  lines?: string[];
}
export interface ViewWindow {
  number: number;
  title: string;
  controls: ViewControl[];
}

/** The windows and control lines of a full view. Rows of grids, trees and tables (indented lines) are left out. */
export function parseView(view: string): ViewWindow[] {
  const windows: ViewWindow[] = [];
  let current: ViewWindow | undefined;
  for (const line of view.split("\n")) {
    const w = /^WINDOW wnd\[(\d+)\]\s+"(.*)"$/.exec(line);
    if (w) {
      current = { number: Number(w[1]), title: w[2] ?? "", controls: [] };
      windows.push(current);
      continue;
    }
    // A row marked selected is kept on its grid: Enter on a value help copies it (popupButtonIn).
    const last = current?.controls.at(-1);
    if (last && /^ +row \d+ \(selected\)/.test(line)) last.rowSelected = true;
    if (last?.kind === "html-viewer" && /^ +\S/.test(line) && !/^ +\(/.test(line)) (last.lines ??= []).push(line.trim());
    // A row of an open popup menu may be named by its DOM id (u1234) when the page gives it no scripting id.
    if (!current || !(line.startsWith("wnd[") || /^\S+ {2}menu {2}/.test(line))) continue;
    const [id = "", kind = "", ...rest] = line.split("  ");
    current.controls.push({ id, window: current.number, kind, text: rest.join("  ") });
  }
  return windows;
}

/** The program of the screen, from the view's header line. */
export function programOf(view: string): string {
  return /^TRANSACTION .*?  PROGRAM (\S*)/.exec(view)?.[1] ?? "";
}

/**
 * The control an id names, resolved as the reader's actions resolve it: full id, id tail, or a field's SAP
 * name; the topmost window wins, and a field over its label. A tail or a name that fits several controls of
 * that window names none: the reader refuses it (screen.ts resolveIn), and the page might press any of them.
 */
export function findControl(windows: ViewWindow[], ident: string): ViewControl | undefined {
  const all = windows.flatMap((w) => w.controls);
  let want = ident.replace(/^ +| +$/g, "");
  // A handle of the compact view (core/ids.ts), as the reader resolves it.
  const named = resolveId(
    all.map((c) => c.id),
    want,
  );
  if ("id" in named) return all.find((c) => c.id === named.id);
  const exact = all.filter((c) => c.id === want);
  if (exact.length) return exact.sort((a, b) => b.window - a.window)[0];
  if (want.startsWith("wnd[")) want = writtenLast(want);
  let hits = all.filter((c) => endsWithId(c.id, want));
  if (!hits.length) hits = all.filter((c) => lastSegment(c.id).replace(/^[a-z]+/, "") === want);
  return sameName(hits);
}

/** Does `ident` name control `id` as the reader resolves an id (screen.ts resolveIn), not only by findControl's tail or SAP name? */
function namesExactly(windows: ViewWindow[], ident: string, id: string): boolean {
  const r = resolveId(windows.flatMap((w) => w.controls.map((c) => c.id)), ident);
  return "id" in r && r.id === id;
}

/** Of the controls a tail or a SAP name fits: the one of the topmost window, a field over its label; undefined when several are left. */
function sameName(hits: ViewControl[]): ViewControl | undefined {
  const own = hits.filter((c) => c.kind !== "label");
  const pool = own.length ? own : hits;
  const top = Math.max(...pool.map((c) => c.window));
  const left = [...new Map(pool.filter((c) => c.window === top).map((c) => [c.id, c])).values()];
  return left.length === 1 ? left[0] : undefined;
}

// ---- the rules ----------------------------------------------------------------

/** "Shift+F3", "Control+s", "SHIFT_F3", "Ctrl+S", "Cmd+S" -> "SHIFT_F3", "CTRL_S". */
export function keyName(k: string): string {
  return k
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/[+-]/g, "_")
    // "Cmd": Web GUI on macOS names SAP's Ctrl so ("Status overview (Cmd F12)").
    .replace(/CONTROL|STRG|COMMAND|CMD|⌘/g, "CTRL")
    .replace(/UMSCHALT|UMSCH|MAYÚS|MAYUS|MAJ/g, "SHIFT")
    .replace(/^ESC$/, "ESCAPE")
    .replace(/^(?:RETURN|EINGABE|ENTRÉE|INTRO)$/, "ENTER");
}

/**
 * The shortcut a button's name carries: "Save (Ctrl+S)" -> "CTRL_S"; also S/4HANA's
 * "Company Code  ((Ctrl+F2))", a tooltip naming it ("PO History  (Purchase Order
 * History (F5))"), and a line with the reader's notes after it ("(behind ">>")").
 */
function shortcutOf(text: string): string | undefined {
  const k = shortcutText(text);
  return k ? keyName(k) : undefined;
}

/**
 * The function code of a button that sits in a grid's or a tree's toolbar: `.../shell/&MB_FILTER` -> "&MB_FILTER";
 * Web GUI names a standard one `btn` (a menu button `dbtn`) and the code, also under the toolbar's `tbar`:
 * `.../shell/btn&DETAIL`, `.../shell/tbar/dbtn&MB_FILTER` -> "&DETAIL", "&MB_FILTER". An application's own button
 * keeps its whole name (`btnUPDATE`): its text is judged, as before.
 */
function toolbarCode(id: string): string | undefined {
  return /\/shell\/(?:tbar\/)?(?:d?btn(?=[&%]))?([^/[\]]+)$/.exec(id)?.[1];
}

/** A toolbar button's name as the agent may write it: no "btn", no "&", no shortcut, no "...", in capitals. */
const buttonWords = (s: string) =>
  withoutShortcuts(s)
    .replace(/\.{3}|…/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
const bareCode = (s: string) => s.trim().toUpperCase().replace(/^D?BTN(?=[&%])/, "").replace(/^[&%]+/, "");

/** A toolbar button's own name, as its function code: `.../shell/btnPOST` -> "POST", `.../tbar/dbtn&MB_FILTER` -> "&MB_FILTER". */
const buttonName = (id: string) => lastSegment(id).replace(/^d?btn/, "");

/**
 * The buttons of a toolbar that a "toolbar" action may name, as the reader presses them (reader.ts): `button` as an id
 * under the toolbar `id`; else, of that toolbar's own buttons, those whose function code it is, with or without "btn"
 * and "&" (DETAIL, &DETAIL, btn&DETAIL), or those whose text it is (Find); else `button` as an id anywhere. One hit
 * names a button; several name none (toolbarButton). The toolbar `id` may be the handle the compact view writes for it,
 * which can leave out the middle of its id (core/ids.ts names: SM59's "cntlSM59CNTL_AREA/shellcont[1]/shell" for
 * ".../cntlSM59CNTL_AREA/shellcont/shell/shellcont[1]/shell", field test of the 0.9.0 check, SAP-219).
 */
function toolbarHits(windows: ViewWindow[], id: string, button: string): ViewControl[] {
  const direct = findControl(windows, `${id}/${button}`);
  if (direct) return [direct];
  const want = button.trim();
  const owner = id.trim();
  if (want && owner) {
    const full = findControl(windows, owner)?.id;
    // The toolbar's own buttons: under the control the id names (a grid's shell, its tbar), or under the container
    // (tbar[0]) the id ends with.
    const under = (c: ViewControl) => {
      if (c.kind !== "button") return false;
      for (let p = c.id; p.includes("/"); ) {
        p = p.slice(0, p.lastIndexOf("/"));
        if (p === full || p === owner || endsWithId(p, owner) || names(p, owner)) return true;
      }
      return false;
    };
    const own = windows.flatMap((w) => w.controls).filter(under);
    const top = Math.max(...own.map((c) => c.window));
    const pool = [...new Map(own.filter((c) => c.window === top).map((c) => [c.id, c])).values()];
    const code = bareCode(want);
    const byCode = code ? pool.filter((c) => !/^\[/.test(buttonName(c.id)) && bareCode(buttonName(c.id)) === code) : [];
    if (byCode.length) return byCode;
    const words = buttonWords(want);
    const byText = words ? pool.filter((c) => buttonWords(c.text.split("  ")[0] ?? "") === words) : [];
    if (byText.length) return byText;
  }
  const any = findControl(windows, button);
  return any ? [any] : [];
}

/**
 * The button of a toolbar that a "toolbar" action names (toolbarHits). The guard judges this control and the reader
 * presses this one (acted = judged). Undefined when none, or several, fit.
 */
export function toolbarButton(windows: ViewWindow[], id: string, button: string): ViewControl | undefined {
  const hits = toolbarHits(windows, id, button);
  return hits.length === 1 ? hits[0] : undefined;
}

/** The full id of the button `toolbarButton` finds on the screen `view` shows; undefined when it finds none. */
export function toolbarButtonIn(view: string, id: string, button: string): string | undefined {
  return toolbarButton(parseView(visible(view)), id, button)?.id;
}

// ---- what a call means ----------------------------------------------------------

/** "row" given; "col" given as a string or a number that is not "". */
const hasRow = (a: Action): boolean => a.row !== undefined && a.row !== null;
const hasColumn = (a: Action): boolean => a.col !== undefined && a.col !== null && String(a.col).trim() !== "";
/** The id of a line of the view: everything before its first two spaces. */
const lineId = (l: string): string => l.split("  ", 1)[0] ?? "";
/** A cell's field without its type prefix and place: `ctxtRV45A-MABNR[1,0]` -> RV45A-MABNR. */
const cellField = (segment: string): string => segment.replace(/\[\d+,\d+\]$/, "").replace(/^(ctxt|txt|cmb|chk|rad|btn|lbl|pwd)(?=[A-Z0-9_%/])/, "");

/**
 * The table control of the view whose column `ident` names by its field (`ctxtRV45A-MABNR`, `txtRV45A-KWMENG`): the
 * table's id and the field, when exactly one table of the view has such a column (sapgui/table.ts tableOfColumn).
 */
export function tableOfColumn(view: string, ident: string): { table: string; field: string } | undefined {
  const field = cellField(writtenLast(ident.trim()));
  if (!field || /\[\d+,\d+\]$/.test(ident.trim())) return undefined;
  const lines = view.split("\n");
  const tables = lines.filter((l) => /^\S+ {2}table {2}/.test(l)).map(lineId);
  const found = tables.filter((t) => lines.some((l) => parentId(lineId(l)) === t && /\[\d+,\d+\]$/.test(lineId(l)) && cellField(lastSegment(lineId(l))) === field));
  return found.length === 1 ? { table: found[0] as string, field } : undefined;
}

/** The node of tree `sid` that `value` names: its key (`6`, `node 6`, `{node 6}`) or its whole text, when exactly one node has it. */
function treeNodeNamed(view: string, sid: string, value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  // One space between words, then "node 6" or "{node 6}" as the key it names (read without a pattern that backtracks).
  let want = String(value).replace(/\s+/g, " ").trim().toLowerCase();
  if (want.startsWith("{") && want.endsWith("}")) want = want.slice(1, -1).trim();
  if (want.startsWith("node ")) want = want.slice(5).trim();
  if (!want) return undefined;
  const lines = view.split("\n");
  const at = lines.findIndex((l) => l.startsWith(`${sid}  tree  `));
  if (at < 0) return undefined;
  const nodes: { key: string; text: string }[] = [];
  for (const raw of lines.slice(at + 1)) {
    if (!raw.startsWith("  ")) break;
    // `  [-] Sales Documents [items 1=..., 2=...]  {node 5}`: the key in braces at the end, the text before it.
    const l = raw.trimEnd();
    const k = l.lastIndexOf("{node ");
    if (k < 0 || !l.endsWith("}")) continue;
    let text = l.slice(0, k).trim();
    const items = text.lastIndexOf(" [items ");
    if (items >= 0 && text.endsWith("]")) text = text.slice(0, items);
    if (text.startsWith("[+] ") || text.startsWith("[-] ")) text = text.slice(4);
    nodes.push({ key: l.slice(k + 6, -1).trim(), text: text.replace(/\s+/g, " ").trim().toLowerCase() });
  }
  const byKey = nodes.filter((n) => n.key.toLowerCase() === want);
  const hits = byKey.length ? byKey : nodes.filter((n) => n.text === want);
  return hits.length === 1 ? hits[0]?.key : undefined;
}

/** The first row the view says table `sid` is scrolled to (`rows 10 (visible 2, first 4)`); 0 when it says none. */
function tableFirst(view: string, sid: string): number | undefined {
  const line = view.split("\n").find((l) => l.startsWith(`${sid}  table  `));
  if (!line) return undefined;
  // `rows 10 (visible 2, first 4)`: the number after ", first " inside the parentheses after "visible".
  const v = line.indexOf("(visible ");
  const close = v < 0 ? -1 : line.indexOf(")", v);
  const inner = v < 0 || close < 0 ? "" : line.slice(v, close);
  const f = inner.indexOf(" first ");
  return f < 0 ? 0 : Number.parseInt(inner.slice(f + 7), 10) || 0;
}

/** Does the view say table `sid` has a row selector ("rows can be selected")? */
function tableSelectable(view: string, sid: string): boolean {
  return view.split("\n").some((l) => l.startsWith(`${sid}  table  `) && l.includes("; rows can be selected"));
}

/** The window in front: the highest number. */
const frontOf = (windows: ViewWindow[]): ViewWindow | undefined => windows.reduce<ViewWindow | undefined>((a, w) => (!a || w.number > a.number ? w : a), undefined);

/** The one button of the window in front whose text (without its key, "..." or the reader's notes) is `text`. */
function buttonNamed(windows: ViewWindow[], text: string): ViewControl | undefined {
  const want = buttonWords(text);
  if (!want) return undefined;
  const hits = (frontOf(windows)?.controls ?? []).filter((c) => c.kind === "button" && buttonWords(c.text.split("  ")[0] ?? "") === want);
  return hits.length === 1 ? hits[0] : undefined;
}

/**
 * SAP GUI's Cancel of a popup, `wnd[N]/tbar[0]/btn[12]`, on a Web GUI value help in front, which has no such button: the
 * value help's own Cancel (btnCLOSE), which is what F12 means there (field test MM60, SE38, SM59).
 */
function valueHelpCancel(windows: ViewWindow[], ident: string): ViewControl | undefined {
  const n = /^wnd\[(\d+)\]\/tbar\[0\]\/btn\[12\]$/.exec(ident.trim())?.[1];
  const front = frontOf(windows);
  if (n === undefined || !front || front.number !== Number(n) || !isValueHelp(front)) return undefined;
  const close = front.controls.filter((c) => c.kind === "button" && /\/btnCLOSE$/.test(c.id));
  return close.length === 1 ? close[0] : undefined;
}

/** A cell of a classic list (`wnd[1]/usr/lbl[4,5]`): a text of the user area the view lists as a list. */
function listCell(windows: ViewWindow[], c: ViewControl): boolean {
  const at = c.id.lastIndexOf("/usr/");
  if (at < 0 || c.kind !== "label" || !/^[a-z]+\[\d+,\d+\]$/.test(c.id.slice(at + 5))) return false;
  const area = c.id.slice(0, at + 4);
  return windows.some((w) => w.controls.some((x) => x.id === area && x.kind === "list"));
}

/**
 * The cells of a classic list's line, written as `id` writes its cell (`usr/lbl[0,4]`), when `id` names a cell the
 * view does not list (SAP-247, field test 090f: after an f4 left SE38's personal value list open, the agent chose a line
 * by `usr/lbl[0,4]` and `usr/lbl[1,8]`, where the lines have cells in columns 2 and 35; both runs looked again, then
 * chose `usr/lbl[2,…]`). The cells of the topmost window's list, at most four; [] when the id names no list cell.
 * A cell's text goes whole or not at all (its id alone): SAP_MASK_FIELDS hides a learned value only where it stands
 * whole, so a cut one would let its start out (core/mask.ts).
 */
export function lineCells(windows: ViewWindow[], id: string): string[] {
  const m = /^(.*?)(lbl|chk)\[(\d+),(\d+)\]$/.exec(id.trim());
  if (!m) return [];
  const [, prefix = "", , , line = ""] = m;
  const own = new RegExp(`\\[\\d+,${line}\\]$`);
  const cells = windows.flatMap((w) => w.controls).filter((c) => own.test(c.id) && listCell(windows, c) && c.id.replace(/[a-z]+\[\d+,\d+\]$/, "").endsWith(prefix.replace(/^\/+/, "")));
  const top = Math.max(-1, ...cells.map((c) => c.window));
  return cells
    .filter((c) => c.window === top)
    .slice(0, 4)
    .map((c) => {
      const cell = /[a-z]+\[\d+,\d+\]$/.exec(c.id)?.[0] ?? "";
      const text = c.text.trim();
      return `${prefix}${cell}${text && text.length <= 30 ? ` "${text}"` : ""}`;
    });
}
const lineCellsText = (windows: ViewWindow[], id: string): string => {
  const cells = lineCells(windows, id);
  return cells.length ? ` (row ${/,(\d+)\]$/.exec(id.trim())?.[1]} has ${cells.join(", ")})` : "";
};

/** The answer for a key written as a text that is no key and that no one button of the window in front has. */
export const noKeyOrButton = (text: string): string =>
  `"${text}" is no key, and no one button of the window in front has that text, so nothing was sent. Press a button by its id ({"do":"press","id":"<id>"}), or send a key by its name (Enter, F8, Shift+F3).`;

/** What the reader acts on instead (meantAction), and a note for the answer that says so. */
export interface Meant {
  action: Action;
  note: string;
}

/**
 * The action a call means where it names a control in another form than the one the reader takes, on the screen `view`
 * shows (bench M5: about 40 failed calls). assessAction judges this action and the reader runs it (reader.ts actTimed),
 * so the action judged is the action run, and its risk is that of the action run:
 * - a table control's column by its field, with "row" (`ctxtRV45A-MABNR`, row 0): that table's cell ({id: table, col});
 * - press or click on a table control with "row": the row selected; with "col" the cursor on that cell (as SAP GUI);
 * - on an ALV grid with "row": the grid action ("how" as given; else "cell" with a column, "select" without);
 * - on a tree with "node", or with a "value" that names one node: a tree select of that node;
 * - click on a cell of a classic list: the press the reader gives it there;
 * - press or click on a field that takes input: the cursor in it (focus);
 * - check or click on a table control's cell that takes no input (a label, a read-only text): that row selected; a
 *   press too, where the table's rows can be selected;
 * - `wnd[N]/tbar[0]/btn[12]` on a value help without it: the value help's Cancel (btnCLOSE);
 * - a press, or a key, named by the text of the one button of the window in front that has it: that button pressed.
 * Any other action comes back as it is.
 */
export function meantAction(view: string, action: Action): Meant {
  const windows = parseView(view);
  const as = (a: Action, note = ""): Meant => ({ action: a, note });
  let a = action;
  if (a.do === "key") {
    const raw = a.key ?? a.value;
    const b = normalizeKey(raw) === undefined && buttonText(raw) ? buttonNamed(windows, String(raw)) : undefined;
    return b ? as({ do: "press", id: b.id, ...(a.timeout !== undefined ? { timeout: a.timeout } : {}) }, ` (the button "${buttonText(raw)}")`) : as(a);
  }
  const id = typeof a.id === "string" ? a.id.trim() : "";
  if (!id || menuSid(id)) return as(a);
  const clicks = a.do === "press" || a.do === "click";
  // Before the id's tail is read in another window (findControl would take wnd[0]'s btn[12], which the popup covers).
  const cancel = clicks ? valueHelpCancel(windows, id) : undefined;
  if (cancel && !windows.some((w) => w.controls.some((x) => x.id === id))) return as({ ...a, id: cancel.id }, ` (the value help's Cancel: it has no ${lastSegment(id)})`);
  let c = findControl(windows, id);
  if (!c && hasRow(a) && /^(set|combo|check|dblclick|press|click|focus)$/.test(a.do)) {
    const column = tableOfColumn(view, id);
    if (column) {
      a = { ...a, id: column.table, col: column.field };
      c = findControl(windows, column.table);
    }
  }
  if (!c) {
    const b = clicks ? buttonNamed(windows, id) : undefined;
    return as(b ? { ...a, id: b.id } : a);
  }
  // An element of an HTML viewer: its page's own events decide (viewerElement), so it is acted on as written.
  if (/(^|\/)html\[\d+\]$/i.test(c.id) || /(^|\/)html\[\d+\]$/i.test(id)) return as(a);
  const { how: _how, ...rest } = a;
  if (clicks && c.kind === "table" && hasRow(a)) {
    const how = a.how ?? (hasColumn(a) ? "cell" : "select");
    if (how === "select") {
      const { col: _col, ...row } = rest;
      return as({ ...row, do: "select", id: c.id });
    }
    return as({ ...a, do: "grid", id: c.id, how });
  }
  if (clicks && c.kind === "grid" && hasRow(a)) return as({ ...a, do: "grid", id: c.id, how: a.how ?? (hasColumn(a) ? "cell" : "select") });
  if (clicks && c.kind === "tree") {
    const node = a.node !== undefined && a.node !== null && String(a.node).trim() !== "" ? String(a.node) : hasRow(a) ? undefined : treeNodeNamed(view, c.id, a.value);
    if (node !== undefined) {
      const { value: _v, ...tree } = rest;
      return as({ ...tree, do: "tree", id: c.id, node, how: "select" });
    }
  }
  if (a.do === "click" && !hasRow(a) && listCell(windows, c)) return as({ ...a, do: "press", id: c.id });
  // A cell of a table control that takes no input: its row, as a person ticks or clicks a line (MM02's Select View(s)).
  const noInput = c.kind === "label" || (c.kind === "field" && /\(read-only\)/.test(c.text));
  const first = isTableCell(c.id) ? tableFirst(view, parentId(c.id)) : undefined;
  const vrow = /\[\d+,(\d+)\]$/.exec(c.id)?.[1];
  // A press too where the table's rows can be selected, as SAP GUI's pressMeant (it needs a row selector); elsewhere a
  // press on a text of a table clicks it, as it always did.
  const press = a.do === "press" && first !== undefined && tableSelectable(view, parentId(c.id));
  if ((a.do === "click" || a.do === "check" || press) && !hasRow(a) && noInput && first !== undefined && vrow !== undefined) {
    const off = a.do === "check" && !wantsOn(a.value);
    const note = a.do === "check" ? ` (the row of ${lastSegment(c.id)}, which is no checkbox)` : ` (the ${a.do} on its cell ${c.id})`;
    return as({ do: "select", id: parentId(c.id), row: first + Number(vrow), ...(off ? { value: false } : {}), ...(a.timeout !== undefined ? { timeout: a.timeout } : {}) }, note);
  }
  if (clicks && !hasRow(a) && c.kind === "field" && /\(edit\)/.test(c.text)) return as({ ...rest, do: "focus", id: c.id });
  return as(a);
}

const quote = (s: string) => `"${s.replace(/\s+/g, " ").slice(0, 80)}"`;
const NAVIGATE: Assessment = { risk: "navigate", reason: "" };
const READ: Assessment = { risk: "read", reason: "" };
const navigate = (reason: string): Assessment => ({ risk: "navigate", reason });
/** The name page/look.ts gives a table-cell icon button that has none of its own: `(icon only; column "Status")`. */
const ICON_CELL = /^\(icon only; column "/;

/** The words of these rows of core/words.ts SAFE_WORDS, as regular expressions. */
const wordsOf = (...means: string[]) =>
  SAFE_WORDS.filter((r) => means.includes(r.means))
    .flatMap((r) => Object.values(r.words).flatMap((ws) => ws ?? []))
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+"));
/**
 * Does the text name a function that acts (core/safe-text.ts actsIn)? Web GUI weighs every act word, also one that
 * only names the record a display verb shows ("Display Job Log"), which the other surfaces let pass.
 */
const webActsIn = (text: string): string | undefined => actsIn(text, false);
/**
 * The safe words that may stand beside "Close" and still only close the screen, longest first ("print
 * preview" before "preview"): leaving, showing and hiding, help. Not "next", "continue", "check", "status",
 * "selection", "total"...: "Close and Next" may complete an item, "Close Status" may set one.
 */
const SAFE_PHRASE_RE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${wordsOf("back", "exit", "cancel", "display", "help", "value help", "expand or collapse", "print preview", "preview").sort((a, b) => b.length - a.length).join("|") || "(?!)"})(?![\\p{L}\\p{N}])`,
  "giu",
);
/**
 * Words that name a part of the screen, or join words: what "Close" may stand beside and still only close
 * the screen. Only words that cannot name an object in SAP: not "message" (a support message, a QM/PM
 * notification is a "Meldung"), "box" (a handling unit), "log", "journal", "list", "area" or "zone".
 */
const SCREEN_PART_RE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[
    ..."window|screen|dialog|dialogue|popup|pop-up|tab|view|panel|pane|editor|viewer|tree|subtree|node|nodes|toolbar|sidebar|fullscreen|the|and".split("|"),
    ..."fenster|bild|dialogfenster|registerkarte|reiter|ansicht|baum|teilbaum|knoten|symbolleiste|navigationsbereich|vollbild|das|den|die|und".split("|"),
    ..."fenêtre|écran|dialogue|onglet|vue|arborescence|nœud|nœuds|la|le|les|l|et".split("|"),
    ..."ventana|pantalla|diálogo|pestaña|vista|árbol|nodo|nodos|el|los|las|y".split("|"),
  ].join("|")})(?![\\p{L}\\p{N}])`,
  "giu",
);
/**
 * Does every word of this text name a part of the screen or a safe function ("window", "details", "and display")?
 * Web GUI's rule for "Close", stricter than core/safe-text.ts viewCloser: no log, list, program or transaction beside it.
 */
const onlyScreen = (text: string): boolean => !/[\p{L}\p{N}]/u.test(bareText(text).replace(SAFE_PHRASE_RE, " ").replace(SCREEN_PART_RE, " "));

/**
 * Does a safe word make this text safe (core/words.ts safeWord)? `true` when
 * it does; the reason when the text holds a safe word and still does more;
 * undefined when it holds none.
 * - A word for a function that acts outweighs it (actWord): "Close Period",
 *   "Print Overview", "Copy Details", "Execute Check". A preview shows what
 *   would be printed or issued and issues nothing ("Print preview", "Header
 *   output preview", "Ausgabevorschau"); an act beside it still counts
 *   ("Preview and print").
 * - "Close" leaves the screen alone; with another word it may close something
 *   in SAP, a period or an order ("Close Posting Period", "Periode
 *   schließen", "Cerrar período"), so every other word must name a part of
 *   the screen or be safe itself ("Close window", "Close and display"): one
 *   safe word among them is not enough ("Close Previous Period").
 */
function safeText(language: string | undefined, named: string): true | string | undefined {
  // Its words, not its shortcut: "Copy (Enter)" holds no safe word.
  const text = withoutShortcuts(named);
  // A label and its tooltip, as SAP GUI judges them (core safeTexts): "Own jobs  (A list of all your jobs (Shift+F2))",
  // whose label is a safe word only as the whole label.
  const tipped = /^(.+?) {2}\((.+)\)\s*$/.exec(text);
  if (tipped && safeTexts(language, tipped[1], tipped[2]) === true && !safeMeaning(language, text)) return true;
  const means = safeMeaning(language, text);
  if (!means) return undefined;
  const act = webActsIn(text);
  if (act) return `"${act}" names a function that acts beyond the screen`;
  const exit = exitWord(text);
  if (exit && !onlyScreen(withoutExits(text))) return `"${exit.toLowerCase()}" with another word may close something in SAP (a period, an order), not the screen`;
  if (exit) return true;
  // Without an exit word, the rule of every surface (core safeTexts): each part joined to the safe word is safe too ("Refresh and Settle").
  const core = safeTexts(language, text);
  return core === true ? true : (core ?? undefined);
}

/** A button's label and its tooltip, each without its shortcut: "Details  (Show details (Ctrl+F3))" -> "Details", "Show details". */
function labelAndTip(named: string): string[] {
  const text = withoutShortcuts(named);
  const tipped = /^(.+?) {2}\((.+)\)\s*$/.exec(text);
  return tipped ? [tipped[1]!, tipped[2]!] : [text];
}

/** What one action is judged on: the windows of the full view, the screen's header, the menu entries. */
interface Scene {
  windows: ViewWindow[];
  menus: MenuEntry[];
  program: string;
  /** The transaction from the header ("XD03"). */
  transaction: string;
  /** The screen number from the header ("1000"). */
  dynpro: string;
}

const topOf = (windows: ViewWindow[]) => windows.reduce<ViewWindow | undefined>((a, w) => (!a || w.number > a.number ? w : a), undefined);

/** The top popup of a view, for the session's value-help trail (core/value-help.ts); undefined with no popup open. */
export function topPopupIn(view: string): Popup | undefined {
  const top = topOf(parseView(visible(view)));
  return top && top.number > 0 ? { window: top.number, title: top.title } : undefined;
}
const windowOf = (scene: Scene, c: ViewControl) => scene.windows.find((w) => w.number === c.window);
/**
 * A button's text without its shortcut and without the "..." that announces a dialog: "Data (F7)" -> "data".
 * Its tooltip stays, without the parentheses: "Close  (Period close)" -> "close period close".
 */
function bareText(t: string): string {
  return withoutShortcuts(t)
    .replace(/[()]/g, " ")
    .replace(/\.\.\.|…/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
const INPUT_KINDS = new Set(["field", "dropdown", "checkbox", "radio", "table", "grid", "tree", "text-editor"]);

/** The question of the topmost popup, when it asks whether to save, post, delete...: its question, shortened. */

/** A value help's hit list in a popup: list lines or a grid, and no button of its own in its body. */
function hitList(w: ViewWindow): boolean {
  const usrButton = w.controls.some((c) => c.kind === "button" && c.id.includes("/usr/"));
  return !usrButton && w.controls.some((c) => /\/lbl\[\d+,\d+\]$/.test(c.id) || c.kind === "grid");
}

function commitQuestion(windows: ViewWindow[], language?: string): string | undefined {
  const top = topOf(windows);
  if (!top || top.number === 0) return undefined;
  // A value-help hit list (list lines or a grid, no button of its own) is not a question, whatever its entries say.
  if (hitList(top)) return undefined;
  const usrButton = top.controls.some((c) => c.kind === "button" && c.id.includes("/usr/"));
  const choices = new Set(top.controls.filter((c) => c.kind === "checkbox" || c.kind === "radio").map((c) => c.text));
  // A popup titled like the main window ("Customer Create: Initial Screen" over XD01) carries the transaction's
  // name, not a question: its title then asks nothing.
  const own = top.title.trim() !== (windows.find((w) => w.number === 0)?.title ?? "").trim();
  // A question the reader merged into the name of a field below it (field-labels.ts keeps such labels; any other reader may not).
  const asking = top.controls.filter((c) => c.kind === "field").map((c) => c.text.split(' = "')[0]?.trim() ?? "").filter((t) => t.endsWith("?"));
  // A dialog that only changes how a list looks (Change Layout, Filter, Sort: viewDialog) lists the list's columns in
  // its tables ("Reverse Clearing", "Payment block" in FBL5N's field list): those cells name columns, they ask nothing.
  const view = viewDialog(language, top.title);
  const asks = (c: ViewControl) => c.kind === "label" && !choices.has(c.text) && !(view && isTableCell(c.id));
  const whole = [own ? top.title : "", ...top.controls.filter(asks).map((c) => c.text), ...asking, ...viewerText(top)].join(" ");
  // The title alone can ask ("Save Data"). Otherwise a question is text with answer buttons in the popup body
  // (Yes / No of POPUP_TO_CONFIRM): a popup whose only buttons sit in its toolbar is a dialog, and a checkbox
  // label such as MM03's "Create views selected" asks nothing.
  const asked = own && commitWord(top.title) ? top.title : usrButton && commitWord(whole) ? whole : undefined;
  if (!asked) return undefined;
  // "Cancel Customer / Data will be lost. Do you want to cancel processing?": "cancel" followed by a word
  // reads as "cancel a document" (a reversal), but a popup that says the input will be lost asks whether to
  // stop editing, and Yes discards. A real commit word in it (save, post) still makes it a commit question.
  // So does "Cancel Entry / Restrictions are obligatory. Exit editing?" (SM30's work area, OVA2; field test 2026-12-16):
  // Yes leaves the entry without saving (quitsEditing).
  if (commitWord(asked) === "cancel a document" && commitWord(whole) === "cancel a document" && (discardsInput(whole) || quitsEditing(whole))) return undefined;
  return asked;
}

/** The html[n] element of a viewer that the action names by its text ("button": "Input Help"), as a hint: `, such as {"do":"press","id":"html[3]"} ("Input Help")`. */
function viewerElementNamed(view: string, action: Action): string {
  const wanted = [action.button, action.value].filter((v): v is string => typeof v === "string" && !!v.trim()).map((v) => v.trim().toLowerCase());
  if (!wanted.length) return "";
  for (const line of view.split("\n")) {
    const m = /^\s*(html\[\d+\])\s{2}(?:button|link)\s{2}(.+?)\s*$/.exec(line);
    if (m && wanted.includes(m[2]!.toLowerCase())) return `, such as {"do":"press","id":"${m[1]}"} (${quote(m[2]!)})`;
  }
  return "";
}

/**
 * Yes in the body of the top popup in ST05 (DISPLAY_QUESTION_TRANSACTIONS), when the popup's only question asks to
 * display something (asksToDisplay), the screen behind it only displays (isDisplayScreen) and the popup offers no Save.
 * Only there: a popup's other sentences may say that Yes writes in words the lists do not hold ("The documents are then
 * posted."), so elsewhere Yes stays refused.
 */
const DISPLAY_QUESTION_TRANSACTIONS: ReadonlySet<string> = new Set(["ST05"]);
/** Programs whose popup lists table fields to choose (SE16's "Select Fields for Selection", SAPLSETB): see popupSays. */
const FIELD_CHOICE_PROGRAMS: ReadonlySet<string> = new Set(["SAPLSETB"]);
/**
 * SE16's own popups, by the scene's program: SAPLSETB, or on S/4HANA the table's generated selection program
 * (/1BCDWB/DB<table>, "Settings > Fields for Selection" opened from the selection screen; release check 0.8.2), in SE16.
 */
const fieldChoiceProgram = (scene: Scene): boolean => {
  const program = scene.program.trim().toUpperCase();
  return FIELD_CHOICE_PROGRAMS.has(program) || (scene.transaction.trim().toUpperCase() === "SE16" && /^\/1BCDWB\/DB[A-Z0-9_/]+$/.test(program));
};

/**
 * Yes in the body of the top popup that says another session locked the data, so it can be displayed only, and asks
 * only whether to display it (core/words.ts locksDisplayOnly: view maintenance's "Locked Data"). Yes opens the data in
 * display mode, whatever the screen behind. The popup's title names nothing that writes or acts, and it offers no Save.
 */
function lockedDataYes(control: ViewControl, text: string, scene: Scene, ctx: AssessContext): boolean {
  const top = topOf(scene.windows);
  if (!top || top.number === 0 || control.window !== top.number || control.kind !== "button" || !control.id.includes("/usr/")) return false;
  if (!yesText().test(bareText(text).trim()) || commitWord(top.title) || actWord(top.title)) return false;
  const says = [...top.controls.filter((c) => c.kind === "label").map((c) => c.text), ...viewerText(top)].join(" ");
  if (!locksDisplayOnly(ctx.language, says)) return false;
  return !top.controls.some((c) => {
    if (c.kind !== "button" || /\(greyed out\b/.test(c.text)) return false;
    const key = buttonKey(c.id);
    const sc = shortcutOf(c.text);
    return (key !== undefined && SAVE_VKEYS.has(key)) || (sc !== undefined && SAVE_KEYS.has(sc));
  });
}
function displayQuestionYes(control: ViewControl, text: string, scene: Scene, ctx: AssessContext): boolean {
  if (!DISPLAY_QUESTION_TRANSACTIONS.has(scene.transaction.trim().toUpperCase())) return false;
  const top = topOf(scene.windows);
  if (!top || top.number === 0 || control.window !== top.number || control.kind !== "button" || !control.id.includes("/usr/")) return false;
  if (!yesText().test(bareText(text).trim())) return false;
  const says = [top.title, ...top.controls.filter((c) => c.kind === "label").map((c) => c.text), ...viewerText(top)].join(" ");
  if (!asksToDisplay(ctx.language, says) || !isDisplayScreen(scene, ctx)) return false;
  return !top.controls.some((c) => {
    if (c.kind !== "button" || /\(greyed out\b/.test(c.text)) return false;
    const key = buttonKey(c.id);
    const sc = shortcutOf(c.text);
    return (key !== undefined && SAVE_VKEYS.has(key)) || (sc !== undefined && SAVE_KEYS.has(sc));
  });
}

/** The text an HTML viewer of a popup shows (POPUP_TO_CONFIRM writes its question there), as one text. */
const viewerText = (w: ViewWindow): string[] => w.controls.filter((c) => c.kind === "html-viewer").flatMap((c) => c.lines ?? []);

/**
 * The topmost popup, when it asks whether to throw unsaved input away ("Data
 * will be lost. Do you want to cancel processing?") and nothing else: no
 * commit question (commitQuestion), answers in its body. Each answer either
 * discards the input or goes back to it; none writes.
 */
function discardQuestion(windows: ViewWindow[], language?: string): string | undefined {
  const top = topOf(windows);
  if (!top || top.number === 0 || commitQuestion(windows, language)) return undefined;
  if (!top.controls.some((c) => c.kind === "button" && c.id.includes("/usr/"))) return undefined;
  const whole = [top.title, ...top.controls.filter((c) => c.kind === "label").map((c) => c.text), ...viewerText(top)].join(" ");
  return discardsInput(whole) || quitsEditing(whole) ? whole : undefined;
}

/**
 * The question of the popup in front when it asks whether to log off, under any title ("Log Off", "Confirmer" /
 * "Voulez-vous vous déconnecter ?"): core/words.ts asksLogoff, the rule of every surface. The text of an HTML viewer
 * asks too where the popup has answers in its body, as in commitQuestion: help shown in a popup without them asks nothing.
 */
function logoffAsked(windows: ViewWindow[]): string | undefined {
  const top = topOf(windows);
  if (!top || top.number === 0) return undefined;
  const lines = [top.title, ...top.controls.filter((c) => c.kind === "label" || c.kind === "field").map((c) => c.text.split(' = "')[0] ?? "")];
  if (top.controls.some((c) => c.kind === "button" && c.id.includes("/usr/"))) lines.push(...viewerText(top));
  const whole = lines.join(" ").replace(/\s+/g, " ").trim();
  return asksLogoff(...lines, whole) ? whole : undefined;
}

/** The keys that leave a log-off popup without an answer, or only ask for help. */
const NOT_ANSWERS = new Set(["F12", "ESCAPE", "F3", "SHIFT_F3", "F1", "F4"]);

/** Does this button of a popup decline what the popup asks? Cancel by its id, or No, Cancel, Back... by its text. */
function declines(control: ViewControl, text: string, ctx: AssessContext): boolean {
  const key = buttonKey(control.id);
  if (key === 12 || key === 3 || key === 15) return true;
  const sc = shortcutOf(text);
  if (sc === "F12" || sc === "ESCAPE" || sc === "F3" || sc === "SHIFT_F3") return true;
  const means = safeWord(ctx.language, withoutShortcuts(text));
  return means === "no" || means === "cancel" || means === "back" || means === "exit" || means === "help" || means === "display";
}

/**
 * A message popup: the window SAP shows an error, warning or information
 * message in ("Error", "Information": message lines, a Continue or Confirm
 * button on Enter, Help). It has no input field and no button in its body,
 * and its text holds no commit word. Its Enter button only acknowledges the
 * message, whatever it is called: "Confirm (Enter)" there confirms having
 * read it, not a document.
 */
function isMessagePopup(w: ViewWindow | undefined): boolean {
  if (!w || w.number === 0) return false;
  if (w.controls.some((c) => INPUT_KINDS.has(c.kind) || (c.kind === "button" && c.id.includes("/usr/")))) return false;
  const lines = w.controls.filter((c) => c.kind === "label").map((c) => c.text);
  return lines.length > 0 && !screenCommitWord(w.title, ...lines);
}

/**
 * A value help (F4): Web GUI's search help page, with its restriction tab and
 * hit list. It only puts a value into a field of the screen behind it, so its
 * buttons (Copy the chosen entry, Find, Print the hit list) write nothing.
 */
function isValueHelp(w: ViewWindow | undefined): boolean {
  return !!w && w.number > 0 && w.controls.some((c) => /\/shell\/(gridRESULT|critcol)(\/|$)/.test(c.id));
}

/**
 * A report's selection screen: select-options (their buttons carry SAP's
 * generated ids `%_<name>_%_APP_%-...`), or screen 1000 with Execute (F8).
 * Its pushbuttons (multiple selection, select options, the report's own
 * SELECTION-SCREEN PUSHBUTTON) change the selection; they do at most what
 * Execute does, which is counted safe on purpose (core/words.ts SAFE_VKEYS)
 * unless the screen shows that the report updates (updateRun).
 */
function isSelectionScreen(scene: Scene): boolean {
  const main = scene.windows.find((w) => w.number === 0);
  if (!main) return false;
  if (main.controls.some((c) => /%_APP_%-/.test(c.id))) return true;
  return scene.dynpro === "1000" && main.controls.some((c) => c.id === "wnd[0]/tbar[1]/btn[8]");
}

/**
 * A generated selection screen, by its ids: the window holds a parameter's or a select-option's label or button
 * (SELECTION_SCREEN_ID), or it is the main window of screen 1000 with Execute's btn[8]. The view merges a
 * select-option's label into its field's line (field-labels.ts mergeLabels), so the label's id is often gone.
 */
function selectionMarked(scene: Scene | undefined, w: ViewWindow | undefined): boolean {
  if (!w) return false;
  if (w.controls.some((c) => SELECTION_SCREEN_ID.test(c.id))) return true;
  return w.number === 0 && scene?.dynpro === "1000" && w.controls.some((c) => c.id === "wnd[0]/tbar[1]/btn[8]");
}

/**
 * Why Execute (F8) on this selection screen may write, or undefined: core/words.ts updateRunReason, on the main
 * window's selection screen or a popup's (the Repository Info System's "Find" popups, by their own ids).
 */
function updateRun(scene: Scene, ctx: AssessContext, popup?: ViewWindow): string | undefined {
  if (popup ? !selectionMarked(scene, popup) : !isSelectionScreen(scene)) return undefined;
  const main = popup ?? scene.windows.find((w) => w.number === 0);
  if (!main) return undefined;
  const switches = main.controls
    .filter((c) => c.kind === "checkbox" || c.kind === "radio")
    .map((c) => ({ name: lastSegment(c.id).replace(/^(chk|rad)/, ""), label: c.text.replace(/^\[[x ]\] ?/, "").replace(/ {2}\(read-only\)$/, ""), on: c.text.startsWith("[x]") }));
  const inputs = main.controls
    .filter((c) => ["field", "checkbox", "radio", "dropdown"].includes(c.kind) && c.id.includes("/usr/"))
    .map((c) => ({ name: lastSegment(c.id).replace(/^(ctxt|txt|chk|rad|cmb)/, "").replace(/-(LOW|HIGH)$/, ""), label: c.text.replace(/^\[[x ]\] ?/, "").replace(/ = ".*$/, "") }));
  // A dialog program's screen (SAPM..., SAPL...) is titled after its object; a popup's selection screen for its own report.
  return updateRunReason({ switches, inputs, title: main.title, titleNamesReport: !!popup || !/^SAP[ML]/i.test(scene.program), language: ctx.language });
}

/**
 * A screen that only displays an object: the title of the main window says
 * so ("Display Standard Order 19121: Overview", "Material anzeigen"), and
 * its system toolbar, which the view shows, has no Save. SAP opens such a
 * screen without locking the object and offers no way to save, so a button
 * or menu entry of the transaction moves to another view of the object
 * (item conditions, schedule lines, a list of orders) or to another
 * transaction, where the guard judges again. Fields that take input there
 * are keys to search by (the initial screen). "Display <-> Change" leads to
 * a screen titled "Change", where this no longer holds. A transaction that
 * displays (DISPLAY_TCODES) says it too, whatever its title (ME23N titles the
 * order); the missing Save still decides.
 */
function isDisplayScreen(scene: Scene, ctx: AssessContext, variantSave = false): boolean {
  const main = scene.windows.find((w) => w.number === 0);
  if (!main || !displayScreen(ctx.language, main.title, scene.transaction)) return false;
  const buttons = main.controls.filter((c) => c.kind === "button");
  // The system toolbar must have been read: without it, a missing Save proves nothing.
  if (!buttons.some((c) => /^wnd\[0\]\/tbar\[0\]\/btn\[\d+\]$/.test(c.id))) return false;
  return !buttons.some((c) => {
    const key = buttonKey(c.id);
    const sc = shortcutOf(c.text);
    // `variantSave`: a selection screen's "Save as Variant..." saves a variant only when pressed (displayPopupEnter).
    if (variantSave && savesVariant(c.text)) return false;
    return (key !== undefined && SAVE_VKEYS.has(key)) || (sc !== undefined && SAVE_KEYS.has(sc));
  });
}

/**
 * A button of the transaction on a display screen: its own toolbar or its body, not a grid's or a tree's, and not named
 * as a function that acts. Also the system toolbar's Enter (btn[0]), which SAP GUI runs wherever its words do not act:
 * SE16's "Table Contents (Enter)" opens the table's selection screen (field test 2026-12-15).
 */
function displayButton(control: ViewControl, text: string, scene: Scene, ctx: AssessContext): boolean {
  const own = /^wnd\[0\]\/(tbar\[1\]|usr)\//.test(control.id) || control.id === "wnd[0]/tbar[0]/btn[0]";
  return control.window === 0 && control.kind === "button" && own && !control.id.includes("/shell") && !actWord(text) && isDisplayScreen(scene, ctx);
}

/**
 * The texts of a popup's body (labels but a field's own, field values, an HTML viewer's lines): what it says or asks.
 * On SE16's field choice (fieldChoiceProgram) the rows that offer a table field are left out (fieldChoiceRows). Any other popup's rows count, codes or not ("[x] | DEL | Delete blocked items").
 * A status line of SAP's own (core/words.ts STATUS_FIELDS) is left out too: it names the object, and asks nothing.
 */
function popupSays(w: ViewWindow, scene: Scene): string[] {
  const fields = new Set(w.controls.filter((c) => c.kind === "field").map((c) => sapName(c.id)));
  // The rows of SE16's list of table fields to choose name fields, not what the popup does (fieldChoiceRows).
  const choice = fieldChoiceProgram(scene)
    ? fieldChoiceRows(w.controls.map((c) => ({ id: c.id, text: c.text, checkbox: c.kind === "checkbox" })))
    : new Set<string>();
  const chosen = (c: ViewControl) => choice.has(listRow(c.id) ?? "");
  // FB03's status line names the document shown ("Posting Not in Leading Ledger": core/words.ts STATUS_FIELDS), drawn as a label or as a field.
  const status = (c: ViewControl) => statusField(scene.program, sapName(c.id));
  return [
    ...w.controls.filter((c) => c.kind === "label" && !chosen(c) && !status(c) && !(/^lbl/.test(lastSegment(c.id)) && fields.has(sapName(c.id)))).map((c) => c.text),
    ...w.controls.filter((c) => c.kind === "field" && !status(c)).map((c) => /= "(.*?)"/.exec(c.text)?.[1] ?? ""),
    ...viewerText(w),
  ].filter((t) => t.trim());
}

/**
 * The Enter button of the top popup over a screen that only displays (isDisplayScreen): SE16's "Select Fields for
 * Selection" (a table of more than 40 fields), whose "Execute (Enter)" takes the ticked fields to the table's selection
 * screen (field test 2026-12-15). Named Enter, Continue, OK or Execute and nothing else, in a covered language; the
 * popup's title names nothing that writes, acts or changes, its question (commitQuestion) was judged before, and neither
 * window offers Save. SAP GUI runs a popup's Enter button wherever its words do not act.
 */
function displayPopupEnter(control: ViewControl, text: string, scene: Scene, ctx: AssessContext): boolean {
  const top = topOf(scene.windows);
  if (!top || top.number === 0 || control.window !== top.number || control.kind !== "button") return false;
  if (!new RegExp(`^wnd\\[${top.number}\\]/tbar\\[[01]\\]/btn\\[0\\]$`).test(control.id)) return false;
  if (!languageCovered(ctx.language) || commitWord(top.title) || actWord(top.title) || changeTitle(ctx.language, top.title)) return false;
  const words = bareText(text);
  if (/[\p{L}\p{N}]/u.test(words) && !namesExecute(words) && !continuesOrConfirms(words) && safeMeaning(ctx.language, words) !== "enter") return false;
  // SE16's field choice over the table's selection screen (S/4HANA: fieldChoiceProgram): its Execute takes the ticked
  // fields there, and SAP keeps the choice for the user, a personal setting as on ECC's SAPLSETB popup; the selection
  // screen's "Save as Variant..." is no Save of data (release check 0.8.2, checked live).
  const choice = fieldChoiceProgram(scene) && fieldChoiceRows(top.controls.map((c) => ({ id: c.id, text: c.text, checkbox: c.kind === "checkbox" }))).size > 0;
  if (!isDisplayScreen(scene, ctx, choice)) return false;
  // What the popup says: a question in its body ("Do you want to post the document?", "Reverse document 185?") is no
  // header to read on, whatever its Enter is called. A field's label names the field; its value and the rest count.
  if (commitQuestion(scene.windows, ctx.language) || popupSays(top, scene).some((t) => commitWord(t) || actWord(t))) return false;
  return !top.controls.some((c) => {
    if (c.kind !== "button" || /\(greyed out\b/.test(c.text)) return false;
    const key = buttonKey(c.id);
    const sc = shortcutOf(c.text);
    return (key !== undefined && SAVE_VKEYS.has(key)) || (sc !== undefined && SAVE_KEYS.has(sc));
  });
}

/**
 * A new document that was never saved (core/words.ts draftDocument): ME21N,
 * ME51N, VA01, VA11, VA21 titled "Create ...", with no document number in the
 * fields that would show one. Until Save (or Hold, Park), the document lives
 * in the session's memory only.
 */
function draftScreen(scene: Scene, ctx: AssessContext): boolean {
  const main = scene.windows.find((w) => w.number === 0);
  if (!main) return false;
  const numbers = new Map(main.controls.filter((c) => c.kind === "field").map((c) => [sapName(c.id), /= "(.*?)"/.exec(c.text)?.[1] ?? ""]));
  return draftDocument(ctx.language, main.title, scene.transaction, numbers);
}

/** A popup's title and text lines, as one text. */
const popupText = (w: ViewWindow | undefined) => (w ? [w.title, ...w.controls.filter((c) => c.kind === "label").map((c) => c.text)].join(" ") : "");

/** A button in the body of the main window (not a toolbar, not a grid's or a tree's toolbar). */
const bodyButton = (control: ViewControl) => control.window === 0 && control.kind === "button" && /^wnd\[0\]\/usr\//.test(control.id) && !control.id.includes("/shell");

/** Is this menu entry in one of the transaction's own menus? The last two of the menu bar are SAP's System and Help, the same on every screen. */
function inOwnMenu(entry: MenuEntry, menus: MenuEntry[]): boolean {
  const n = Number(/^wnd\[0\]\/mbar\/menu\[(\d+)\]/.exec(entry.sid)?.[1] ?? Number.NaN);
  const tops = menus.map((m) => /^wnd\[0\]\/mbar\/menu\[(\d+)\]$/.exec(m.sid)?.[1]).filter((x): x is string => x !== undefined);
  if (Number.isNaN(n) || tops.length < 3) return false;
  return n < Math.max(...tops.map(Number)) - 1;
}

/** The top menu ("Goto") an entry sits in. */
function topMenuOf(entry: MenuEntry, menus: MenuEntry[]): MenuEntry | undefined {
  const top = /^wnd\[0\]\/mbar\/menu\[\d+\]/.exec(entry.sid)?.[0];
  return top ? menus.find((m) => m.sid === top) : undefined;
}

/**
 * Is this button the same function as an entry of the Goto menu? Matched by
 * its shortcut ("Org. Levels (F6)" and "Organizational Levels... (F6)") or by
 * its text ("Company Code Data (Ctrl+F2)" and "Company Code Data"). A popup's
 * button that repeats a button of the main window (see `mainTwin`) is that
 * button again (MM03's Select View(s) popup repeats "Data (F7)").
 */
function inGotoMenu(control: ViewControl, text: string, scene: Scene, ctx: AssessContext): boolean {
  if (control.window > 0) {
    const twin = mainTwin(text, scene);
    return !!twin && inGotoMenu(twin, twin.text, scene, ctx);
  }
  const sc = shortcutOf(text);
  const want = bareText(text);
  const twins = scene.menus.filter((m) => /\/mbar\/menu\[\d+\]\/menu\[/.test(m.sid) && ((sc && m.key && keyName(m.key) === sc) || (want && bareText(m.text) === want)));
  return twins.length > 0 && twins.every((m) => isGotoMenu(ctx.language, topMenuOf(m, scene.menus)?.text));
}

/**
 * The main window's button that a popup's button repeats: the same text as Web GUI shows it, which carries
 * the shortcut when the button has one ("Data (F7)"); the key is not compared apart from it. A button with no
 * text (an icon only) repeats nothing: two blank texts are not the same function.
 */
function mainTwin(text: string, scene: Scene): ViewControl | undefined {
  if (!text.trim()) return undefined;
  return scene.windows.find((w) => w.number === 0)?.controls.find((c) => c.kind === "button" && c.text === text);
}

/**
 * Where Enter's own names ("Copy (Enter)", "Adopt (Enter)": core/safe-text.ts namesEnter) are only Enter: a popup that
 * is a list's view dialog (Change Layout, Filter, Sort: viewDialog), a value help's hit list or the choice of a
 * selection option (optionDialog), or the address search a value help opened (valueHelpAddressSearch). Anywhere else Enter
 * does what its words say: in SE38's "Copy Program" popup, "Copy (Enter)" copies the program.
 */
function enterNamesHold(win: ViewWindow | undefined, scene: Scene, ctx: AssessContext): boolean {
  if (!win || win.number === 0) return false;
  return viewDialog(ctx.language, win.title) || optionDialog(ctx.language, win.title) || isValueHelp(win) || hitList(win) || displayPopupTitle(ctx.language, win.title) || valueHelpAddressSearch(win, scene, ctx);
}

/**
 * The address search a value help opens before its hit list (core/value-help.ts, SAP-208): the top popup, a title that
 * searches and only address search fields as its input, no button in its body; opened by F4 (the session's trail,
 * `ctx.fromF4`) or over Web GUI's value help (the window under it is one). Its Enter runs the search.
 */
function valueHelpAddressSearch(win: ViewWindow, scene: Scene, ctx: AssessContext): boolean {
  if (win.number !== topOf(scene.windows)?.number) return false;
  const below = scene.windows.find((w) => w.number === win.number - 1);
  if (!ctx.fromF4 && !isValueHelp(below)) return false;
  const body = win.controls.filter((c) => c.id.includes("/usr/"));
  if (body.some((c) => c.kind === "button" || c.kind === "link" || c.kind === "menu" || c.id.includes("/shell"))) return false;
  // Every input of the body: a field that takes input, and any other kind that may (a dropdown, a checkbox, a table).
  const inputs = body.filter((c) => INPUT_KINDS.has(c.kind) && !(c.kind === "field" && /\(read-only\)/.test(c.text)));
  return addressSearch(ctx.language, win.title, inputs.map((c) => sapName(c.id)));
}

/**
 * A button in the body of the top popup of a screen that only displays, as SAP GUI's rule (sapgui/assess.ts
 * displayPopupButton): the popup's title says it displays, the main window's too (a transaction that displays
 * whatever its title, ME23N, only where the system toolbar was read), and neither offers Save. XD03's and VD03's
 * "Customer's sales areas...". Its toolbar is judged by its words.
 */
function displayPopupButton(control: ViewControl, text: string, scene: Scene, ctx: AssessContext): boolean {
  const top = topOf(scene.windows);
  if (control.kind !== "button" || control.window === 0 || control.window !== top?.number || !/^wnd\[[1-9]\d*\]\/usr\//.test(control.id) || control.id.includes("/shell") || actWord(text)) return false;
  const main = scene.windows.find((w) => w.number === 0);
  if (!main || !displayPopupTitle(ctx.language, top.title)) return false;
  const systemBar = main.controls.some((c) => c.kind === "button" && /^wnd\[0\]\/tbar\[0\]\/btn\[\d+\]$/.test(c.id));
  if (!displayTitle(ctx.language, main.title) && !(systemBar && displayScreen(ctx.language, main.title, scene.transaction))) return false;
  return ![main, top].some((w) =>
    w.controls.some((c) => {
      if (c.kind !== "button" || /\(greyed out\b/.test(c.text)) return false;
      const key = buttonKey(c.id);
      const sc = shortcutOf(c.text);
      return (key !== undefined && SAVE_VKEYS.has(key)) || (sc !== undefined && SAVE_KEYS.has(sc));
    }),
  );
}
/** The words of an Enter button that only goes on: none, Enter's own names ("Copy", "Adopt"), or F8's ("Execute"). */
function enterNamed(text: string): boolean {
  const words = bareText(text);
  return !/[\p{L}\p{N}]/u.test(words) || namesEnter(words) || namesF8(words) || words === "continue" || words === "ok";
}

/**
 * A popup that is ALV's filter-values selection: a generated selection screen (selectionMarked) whose own title,
 * or the title of the window under it, is a filter, sort or layout dialog's (viewDialog). Only in a covered language.
 */
function filterValues(scene: Scene, win: ViewWindow | undefined, ctx: AssessContext): boolean {
  if (!win || win.number === 0 || !selectionMarked(scene, win)) return false;
  const below = scene.windows.find((w) => w.number === win.number - 1);
  return viewDialog(ctx.language, win.title) || (!!below && below.number > 0 && viewDialog(ctx.language, below.title));
}

/** The keys SAP keeps for the system toolbar's Back, Exit and Cancel, in every program's status. */
const LEAVE_KEYS = new Set(["F3", "F12", "SHIFT_F3"]);

/**
 * Does the safe key a button or a menu entry is bound to (`key`, "F8") decide for it? Only when its words
 * do not: it has none, or only the key's own name ("Execute (F8)", "Execute Report (F8)"). Otherwise its
 * words decide, and "Close Period (F8)" or "Print Overview" on btn[8] is judged by them. Words of a language
 * the tables do not cover cannot be read: there only Back, Exit and Cancel of the system toolbar or a menu
 * (`standard`: btn[3], btn[12], btn[15] of tbar[0], or a menu entry's key) are decided by their key. F8 with no
 * words decides only on a selection screen (`selection`: selectionMarked).
 */
function keyDecides(key: string, text: string, safe: string | undefined, ctx: AssessContext, standard: boolean, selection: boolean, enterNames = false): boolean {
  if (!SAFE_KEYS.has(key) || safe) return false;
  const words = bareText(text);
  // F8 with no words (an icon alone) is Execute only on a selection screen (core/safe-text.ts ownKeyDecides).
  if (!/[\p{L}\p{N}]/u.test(words)) return key !== "F8" || selection;
  if (key === "ENTER" && enterNames && namesEnter(words)) return true;
  if (key === "F8" && namesF8(words)) return true;
  if (key === "F2" && namesF2(words)) return true;
  return !languageCovered(ctx.language) && standard && LEAVE_KEYS.has(key) && !webActsIn(text);
}
const keyNameOf = (n: number): string | undefined => {
  try {
    return keyName(vkey(n));
  } catch {
    return undefined;
  }
};

/**
 * What a text that logs off does besides: "Save and Log Off" saves too. Its log-off words are taken out and the rest is
 * read for a commit word (sapgui/assess.ts). In a popup's question `confirm` only asks for the answer.
 */
function besidesLogoff(question: boolean, ...texts: (string | undefined)[]): string | undefined {
  return commitBesides(question ? ["log off", "confirm"] : ["log off"], ...texts);
}

/** A button, an open menu row, or a link or button of an HTML viewer: what pressing it may do. */
function assessFunction(what: string, text: string, control: ViewControl | undefined, scene: Scene, ctx: AssessContext): Assessment {
  const named = `${what} ${quote(text)}`;
  // An icon button of a table cell with no name of its own (page/look.ts): its column's title does not say what it does.
  if (ICON_CELL.test(text)) return notSafe(named);
  const key = control ? buttonKey(control.id) : undefined;
  const sc = shortcutOf(text);
  const code = control ? toolbarCode(control.id) : undefined;
  const saveKey = (key !== undefined && SAVE_VKEYS.has(key)) || (!!sc && SAVE_KEYS.has(sc));
  // A popup that asks to log off, whatever its title: every answer but No, Cancel, Back... logs off (sapgui/assess.ts).
  // No to "Save the changes before you log off?" logs off too, without saving; an answer that also saves is refused.
  const off = control && control.window > 0 && control.window === topOf(scene.windows)?.number ? logoffAsked(scene.windows) : undefined;
  if (off && control) {
    const where = `${named} on the popup ${quote(off)}`;
    // No, "Don't Save" or "Discard" to "Save the changes before you log off?" logs off without saving.
    const drops = dropsSave(text) || (declines(control, text, ctx) && safeWord(ctx.language, withoutShortcuts(text)) === "no");
    if (drops && (!declines(control, text, ctx) || commitBesides(["log off", "confirm"], off))) return closes(where);
    if (!declines(control, text, ctx)) return ending(where, logoffAnswerWrites(text, off) ?? (saveKey ? "save" : undefined));
  }
  // Ending the logon, before Save keys and function codes: a button that both saves and logs off ("Save and Log Off",
  // or btn[11] / Ctrl+S labelled Log Off) is refused under both SAP_WRITE=off and SAP_ALLOW_LOGOFF=off (ending).
  if (endsLogon(text)) {
    const own = control && code && !safeCode(code) ? [code, buttonName(control.id)].find((c) => commitCode(c)) : undefined;
    return ending(named, besidesLogoff(false, text) ?? (saveKey ? "save" : undefined) ?? (own ? `write (function code ${own})` : undefined));
  }
  // The Save button of the system toolbar, whatever the language.
  if (key !== undefined && SAVE_VKEYS.has(key)) return commit(`${named} is Save`);
  if (sc && SAVE_KEYS.has(sc)) return commit(named);
  // A grid's or a tree's toolbar button by its code, unless its words write or act (core/safe-text.ts codeDecides).
  if (code && codeDecides(ctx.language, code, ...labelAndTip(text))) return NAVIGATE;
  if (code && commitCode(code)) return commit(`${named} {${code}}`);
  const win = control ? windowOf(scene, control) : undefined;
  // The Enter button of a message popup acknowledges the message (isMessagePopup), also when it says "Confirm".
  if (control && key === 0 && isMessagePopup(win)) return navigate(`${named} acknowledges the message`);
  // "Display deletion log" on a screen that only displays: the commit word names what is shown (showsOnly).
  if (control && commitWord(text) && showsOnly(ctx.language, text) && displayButton(control, text, scene, ctx)) return navigate(`${named} shows something on a screen that only displays`);
  // A link of an HTML viewer whose words only show something ("Display Release Strategy" in ME23N's help viewer, release
  // check 0.8.2), on a screen that only displays with no popup over it: it opens what it names, as such a button does.
  // A link's text is free HTML, not a fixed function name: no commit word may be left once a release procedure's
  // settings are taken out (withoutReleaseSettings), so "Display Strategy. Release." or "Display Document → Reverse"
  // stay refused.
  if (control && control.kind === "link" && VIEWER_ELEMENT.test(control.id) && control.window === 0 && topOf(scene.windows)?.number === 0 && showsOnly(ctx.language, text) && !commitWord(withoutReleaseSettings(text)) && isDisplayScreen(scene, ctx))
    return navigate(`${named} of an HTML viewer shows something on a screen that only displays`);
  // Yes to "The data is locked by user X and can be displayed only. Do you want to display locked data?" (lockedDataYes).
  if (control && lockedDataYes(control, text, scene, ctx)) return navigate(`${named} opens data another session locked, for display only`);
  // "Remove filter criterion (F6)" in ALV's Filter dialog: the criterion leaves the list's view, nothing is deleted in SAP.
  if (control && control.window > 0 && viewDialog(ctx.language, win?.title) && removesViewCriterion(ctx.language, text)) return navigate(`${named} takes a criterion out of the list's view`);
  // An item function of a new document that was never saved (draftScreen): delete, add, copy or block a line
  // (ME21N's Delete and Copy Item), pressed in the body of the screen with no popup over it. It changes the
  // document in memory only. A function the text does not name as such a line edit is judged as elsewhere. Save, Hold and Park sit in the toolbars and are judged above and
  // below as everywhere; a body button whose words mean anything else that writes (post, release, send...)
  // or acts beyond the screen (print, output) is not covered (draftEdit).
  if (control && bodyButton(control) && topOf(scene.windows)?.number === 0 && draftEdit(text) && draftScreen(scene, ctx)) return navigate(`${named} changes only the new document, which is not saved yet`);
  // FB03's "Document Header" popup: its Enter, "Continue/Confirm (Enter)", goes on from a popup over a screen that only
  // displays (field test 2026-12-16): "Confirm" there is the name of Enter, as on a message popup.
  if (control && continuesOrConfirms(bareText(text)) && displayPopupEnter(control, text, scene, ctx)) return navigate(`${named} goes on from a popup over a screen that only displays`);
  // Yes on a popup whose only question asks to display something, over a screen that only displays (asksToDisplay:
  // ST05's "Do you want to display the available trace records?").
  if (control && displayQuestionYes(control, text, scene, ctx)) return navigate(`${named} answers a question that only asks to display, over a screen that only displays`);
  if (commitWord(text)) return commit(named);
  if (control && control.window > 0 && control.kind === "button") {
    const asked = commitQuestion(scene.windows, ctx.language);
    // "Delete the item?" on the first popup over a new, unsaved document: the answer deletes a line of that
    // document in memory (deletesLines names a line; a template or a variant is saved on its own and stays a write).
    if (asked && !declines(control, text, ctx) && control.window === 1 && topOf(scene.windows)?.number === 1 && deletesLines(ctx.language, popupText(win)) && draftScreen(scene, ctx))
      return navigate(`${named} on the popup ${quote(asked)} deletes a line of the new document, which is not saved yet`);
    if (asked && !declines(control, text, ctx)) {
      const where = `${named} on the popup ${quote(asked)}`;
      return endsLogon(asked) ? ending(where, besidesLogoff(true, asked)) : commit(where);
    }
  }
  // Enter on the selection screen ALV's Filter dialog opens for the values of its criteria ("Determine Values for
  // Filter Criteria": a generated selection screen, in a popup titled for the filter or over the Filter dialog). Its
  // Execute hands the values to the list's filter, which only changes the rows the list shows (bench REP-03, REP-07).
  if (control && control.window > 0 && (key === 0 || sc === "ENTER") && filterValues(scene, win, ctx) && enterNamed(text)) return navigate(`${named} sets the values of the list's filter`);
  // "Translate (Enter)" on the Workbench's "Target language for translation" popup opens the translation editor (core/safe-text.ts TRANSLATION_TARGET_FIELD).
  if (control && control.window > 0 && control.window === topOf(scene.windows)?.number && key === 0 && (!sc || sc === "ENTER") && win?.controls.some((c) => TRANSLATION_TARGET_FIELD.test(c.id)) && onlyTranslates(text))
    return navigate(`${named} opens the translation editor`);
  // ALV's own totals on a screen of ALV's own program (alvTotals), and a document key of a list that only displays (documentKey).
  if (control && control.window === 0 && /^wnd\[0\]\/tbar\[1\]\//.test(control.id) && alvTotals(scene.program, text)) return navigate(`${named} totals a column of ALV's list`);
  if (control && control.window === 0 && /^wnd\[0\]\/tbar\[1\]\//.test(control.id) && documentKey(scene.transaction, text)) return navigate(`${named} displays the document of the chosen line`);
  // Execute on the selection screen of a report that updates (updateRun), on the main window or a popup (F8, or Enter on a popup's).
  if (control && ((key === 8 || sc === "F8") || (control.window > 0 && (key === 0 || sc === "ENTER")))) {
    const writes = updateRun(scene, ctx, control.window > 0 ? win : undefined);
    if (writes) return commit(`${named}: ${writes}`);
  }
  // "Execute (Enter)" on a selection screen in a popup (the Repository Info System's "Find" popups, SE11, SE24, SE80
  // F4): Enter there runs the popup's selection, as F8 runs a report's. Named Execute and nothing else, in a covered
  // language; refused where the popup's switches or title say it updates (updateRun).
  if (control && control.window > 0 && (key === 0 || sc === "ENTER") && win && languageCovered(ctx.language) && selectionMarked(scene, win) && namesExecute(bareText(text))) {
    const writes = updateRun(scene, ctx, win);
    return writes ? commit(`${named}: ${writes}`) : navigate(`${named} runs the popup's selection`);
  }
  // Enter, Continue or Execute of a popup over a screen that only displays (displayPopupEnter: SE16's field choice).
  if (control && displayPopupEnter(control, text, scene, ctx)) return navigate(`${named} goes on from a popup over a screen that only displays`);
  // The transaction's display/change switch ("Switch Between Display and Change (F6)" in BP): it saves nothing, and
  // with unsaved input SAP asks first, a popup judged above (core/safe-text.ts switchesMode).
  if (control && control.window === 0 && topOf(scene.windows)?.number === 0 && /^wnd\[0\]\/(tbar\[1\]|usr)\//.test(control.id) && switchesMode(text))
    return navigate(`${named} switches between display and change mode`);
  const safe = safeText(ctx.language, text);
  if (safe === true) return NAVIGATE;
  // The key the button is bound to, by its id (btn[8]) or its shortcut: it decides only where the words do not (keyDecides).
  const byId = key !== undefined && SAFE_VKEYS.has(key) ? keyNameOf(key) : undefined;
  const systemBar = !!control && /^wnd\[\d+\]\/tbar\[0\]\//.test(control.id);
  const selection = !!control && selectionMarked(scene, win);
  const names = enterNamesHold(win, scene, ctx);
  if ((byId && keyDecides(byId, text, safe, ctx, systemBar, selection, names)) || (sc && keyDecides(sc, text, safe, ctx, false, selection, names))) return NAVIGATE;
  // An item button of a sales or purchasing document that moves to another view of it (ITEM_VIEW_BUTTONS:
  // VA0x's schedule lines and item conditions, ME2xN's item selection), in any mode.
  if (control && bodyButton(control) && itemViewButton(scene.program, sapName(control.id), text)) return navigate(`${named} moves to another view of the document`);
  // A button of SAP's own that only loads or selects what is shown (SELECT_BUTTONS: MIGO's Execute, ST22's Start).
  if (control && bodyButton(control) && selectButton(scene.program, sapName(control.id), text)) return navigate(`${named} loads or selects what the screen shows`);
  // A monitor's button that opens its selection screen for one kind of list (MONITOR_BUTTONS: VL06O's).
  if (control && bodyButton(control) && monitorButton(scene.program, sapName(control.id), text)) return navigate(`${named} opens the monitor's selection screen for a list`);
  // A button of an initial screen that goes to another transaction (TRANSACTION_BUTTONS: SQVI's "SAP Query"), judged there again.
  const goes = control && bodyButton(control) ? transactionButton(scene.program, sapName(control.id), text) : undefined;
  if (goes) return navigate(`${named} goes to transaction ${goes}, where each action is judged again`);
  // A search button by its SAP name (BP's locator "Start", btnBUS_LOCA_SRCH01-GO), unless its text says it acts.
  if (control && control.kind === "button" && searchButton(control.id) && !actWord(withoutShortcuts(text).trim().replace(/^start$/i, ""))) return navigate(`${named} starts a search`);
  // An answer to "Data will be lost..." (discardQuestion) discards the input or keeps it.
  if (control && control.window > 0 && control.kind === "button" && control.window === topOf(scene.windows)?.number && discardQuestion(scene.windows, ctx.language))
    return navigate(`${named} on a popup that asks whether to discard unsaved input`);
  // Where the button sits can say it writes nothing (each rule above its function). These rules lean on the
  // commit words to keep "Delete from personal list" or a "Post" pushbutton a commit, so they hold only where
  // the words are read (a covered logon language).
  const placed = languageCovered(ctx.language);
  if (placed && control && isValueHelp(win)) return navigate(`${named} of a value help`);
  // A value help's choice of search help ("Selection of Input Help", one button per search help: G_SELONE_STATE-BUTTON_TEXT,
  // field test 2026-12-16 CR03): it opens that search help's criteria, as SAP GUI's rule (sapgui/assess.ts).
  if (control && control.kind === "button" && control.window > 0 && control.window === topOf(scene.windows)?.number && sapName(control.id) === "G_SELONE_STATE-BUTTON_TEXT" && !webActsIn(text))
    return navigate(`${named} chooses the value help's search help`);
  // A selection screen's own pushbutton. One that executes is judged as F8 is there (updateRun). Held back: a function named
  // as one that acts or changes something, "Close" with an object, and a verb that changes what the safe word names. A word
  // that is only unknown runs here, alone or joined to a safe one ("Date and Period").
  if (placed && control && control.window === 0 && control.id.includes("/usr/") && isSelectionScreen(scene)) {
    const executes = control.kind === "button" && runsReport(...labelAndTip(text));
    const writes = executes ? updateRun(scene, ctx) : undefined;
    if (writes) return commit(`${named}: ${writes}`);
    const words = withoutShortcuts(text);
    const held = maintainsSelection(words) || labelAndTip(text).every(namesSetting) ? undefined : webActsIn(text) ?? changeVerb(words) ?? (safe ? (exitWord(words) ?? changesWhatItNames(words)) : undefined);
    if (executes || !held) return navigate(`${named} of a selection screen`);
  }
  // A function named as one that acts, or whose safe word was outweighed (safeText), is held back here too.
  if (control && !safe && !webActsIn(text) && inGotoMenu(control, text, scene, ctx)) return navigate(`${named} is in the Goto menu`);
  // A button of the transaction on a screen that only displays (isDisplayScreen): its own toolbar or the
  // screen body, not the toolbar of a grid or a tree. A function named as one that acts (print, issue
  // output, start, execute...), or whose safe word was outweighed ("Close Posting Period"), is still held back.
  if (control && !safe && displayButton(control, text, scene, ctx)) return navigate(`${named} on a screen that only displays`);
  if (control && !safe && displayPopupButton(control, text, scene, ctx)) return navigate(`${named} on a popup that only displays`);
  // A button of SAP's own toolbar control that opens an object to work on (core/words.ts OPEN_BUTTONS: CJ20N's Open).
  if (control && control.kind === "button" && control.id.includes("/shell") && opensObject(scene.program, buttonName(control.id), text)) return navigate(`${named} opens an object to work on`);
  // A popup's button that repeats such a button of the main window (the same text, shortcut included) is that button again.
  if (control && control.window > 0 && control.kind === "button") {
    const twin = mainTwin(text, scene);
    if (twin && !safe && displayButton(twin, twin.text, scene, ctx)) return navigate(`${named} repeats the button of a screen that only displays`);
  }
  return safe ? outweighed(named, safe) : notSafe(named);
}

/** A submenu named for what each of its entries runs: issue output, run in the background, (re)generate, restart. */
const SUBMENU_RUNS = /(?<![\p{L}\p{N}])(?:issue|background|hintergrund|arrière-plan|fondo|(?:re-?)?generat\p{L}*|(?:re)?generier\p{L}*|restart\p{L}*|neustart\p{L}*)(?![\p{L}\p{N}])/iu;

function assessMenu(entry: MenuEntry, menus: MenuEntry[], ctx: AssessContext, scene?: Scene): Assessment {
  // A menu of the menu bar only opens.
  if (/^wnd\[\d+\]\/mbar\/menu\[\d+\]$/.test(entry.sid)) return NAVIGATE;
  const key = entry.key ? keyName(entry.key) : "";
  if (endsLogon(entry.text)) return ending(`menu entry ${quote(entry.text)}`, besidesLogoff(false, entry.text) ?? (key && SAVE_KEYS.has(key) ? "save" : undefined));
  if (key && SAVE_KEYS.has(key)) return commit(`menu entry ${quote(entry.text)}`);
  // An entry with entries below it only opens its submenu, unless it is named for what each of its entries does: a
  // write alone ("Delete", whose entries delete this or that), or SUBMENU_RUNS ("Issue Output To", "Background",
  // "Generate Version", "Restart After Error"). It is then judged as they are. A submenu named for more than that
  // ("Block/Delete", "Create (special)", "Assign contract", "Jobs") groups reads too.
  if (menus.some((m) => m.sid.startsWith(`${entry.sid}/`))) {
    const alone = /^\p{L}+$/u.test(entry.text.replace(/\.\.\.|…/g, "").trim()) && commitWord(entry.text);
    if (alone) return commit(`menu entry ${quote(entry.text)}`);
    const runs = SUBMENU_RUNS.exec(entry.text)?.[0];
    return runs ? commit(`menu entry ${quote(entry.text)} opens functions that ${runs.toLowerCase()}, so it is treated as a write`) : NAVIGATE;
  }
  if (commitWord(entry.text)) return commit(`menu entry ${quote(entry.text)}`);
  // Execute on the selection screen of a report that updates (updateRun).
  if (key === "F8" && scene) {
    const writes = updateRun(scene, ctx);
    if (writes) return commit(`menu entry ${quote(entry.text)}: ${writes}`);
  }
  const safe = safeText(ctx.language, entry.text);
  if (safe === true) return NAVIGATE;
  if (key && keyDecides(key, entry.text, safe, ctx, true, !!scene && selectionMarked(scene, scene.windows.find((w) => w.number === 0)))) return NAVIGATE;
  // "Settings > Layout > Change...": an entry of a list's layout menu changes how the list looks (layoutMenu).
  const parents = menus.filter((m) => entry.sid.startsWith(`${m.sid}/`)).map((m) => m.text);
  if (layoutMenu(ctx.language, ...parents) && !actWord(entry.text)) return navigate(`menu entry ${quote(entry.text)} is in the layout menu`);
  // Extras > Output > Header/Item > Edit opens the output list; what changes there is saved with the document (SAP-210).
  const nearest = menus.filter((m) => entry.sid.startsWith(`${m.sid}/`)).sort((a, b) => b.sid.length - a.sid.length).map((m) => m.text);
  if (!safe && outputListEdit(ctx.language, entry.text, ...nearest)) return navigate(`menu entry ${quote(entry.text)} opens the output list`);
  // SAP's Goto menu moves between the screens of an object (isGotoMenu); an entry named as a function that acts,
  // or whose safe word was outweighed (safeText), is held back.
  if (!safe && !webActsIn(entry.text) && isGotoMenu(ctx.language, topMenuOf(entry, menus)?.text)) return navigate(`menu entry ${quote(entry.text)} is in the Goto menu`);
  // An entry of the transaction's own menus on a screen that only displays (isDisplayScreen), unless it is
  // named as a function that acts (Issue Output To, Print...). System and Help are the same everywhere.
  // The menus above it count too: "Flag for deletion > Immediately" is named by its parent.
  const path = [entry.text, ...menus.filter((m) => entry.sid.startsWith(`${m.sid}/`)).map((m) => m.text)];
  if (scene && !safe && inOwnMenu(entry, menus) && isDisplayScreen(scene, ctx) && !actWord(...path) && !commitWord(...path)) return navigate(`menu entry ${quote(entry.text)} on a screen that only displays`);
  return safe ? outweighed(`menu entry ${quote(entry.text)}`, safe) : notSafe(`menu entry ${quote(entry.text)}`);
}

/** Enter and Space (`key`) press the control that has the focus: what would that do? Undefined when the focus is on nothing that can be pressed. */
function assessFocus(scene: Scene, ctx: AssessContext, what: string, key: string): Assessment | undefined {
  const { windows, menus } = scene;
  const f = ctx.focus;
  if (!f) return undefined;
  if (f.type === "html" || f.type === "browser") {
    if (!f.pressable) return undefined;
    const a = assessFunction(`${what} would press`, f.text ?? "", undefined, scene, ctx);
    return a.risk === "commit" ? a : undefined;
  }
  if (f.type === "GuiMenu") {
    const entry = menus.find((m) => m.sid === f.sid);
    if (!entry) return commit(`${what} would choose a menu entry the server could not read`);
    const a = assessMenu(entry, menus, ctx, scene);
    return a.risk === "commit" ? { ...a, reason: `${what} would choose the ${a.reason}` } : undefined;
  }
  if (!/Button$/.test(f.type) || f.type === "GuiRadioButton") return undefined;
  const control = f.sid ? findControl(windows, f.sid) : undefined;
  if (!control) return commit(`${what} would press the button that has the focus (${f.sid || "no id"}), which the view does not show`);
  const a = assessFunction(`${what} would press the button`, control.text, control, scene, ctx);
  return a.risk === "commit" ? a : undefined;
}

/**
 * The button of a popup that a key presses, as the reader presses it
 * (reader.ts `run`, "key"): for a key number N, or Enter (0), the popup's
 * toolbar button btn[N]. On a value help, Enter in a restriction field is its
 * search button, and Enter elsewhere with a row of the hit list selected is its
 * Copy button (hitListCopy), as in SAP GUI. Enter on a popup without btn[0] whose answers sit
 * in its body (Yes / No / Cancel) presses no button here: it would be the
 * popup's default answer, and the agent must press the answer it means
 * (`asksDefault`, `questionRefusal`). `undefined` when the key does not go
 * to a button of the popup.
 */
export function popupButton(view: string, key: number | string, focusSid?: string): PopupKey | undefined {
  return popupButtonIn(parseView(view), key, focusSid);
}

export interface PopupKey {
  /** The toolbar button the key presses; absent for Enter on a question popup. */
  control?: ViewControl;
  window: ViewWindow;
  /** Enter on a popup whose answers sit in its body and that has no btn[0]: a question popup. */
  asksDefault: boolean;
  /** On a question popup: the answer SAP has put the focus on, which Enter would press. */
  focused?: ViewControl;
}

function popupButtonIn(windows: ViewWindow[], key: number | string, focusSid?: string): PopupKey | undefined {
  const top = topOf(windows);
  if (!top || top.number === 0) return undefined;
  try {
    vkey(key);
  } catch {
    return undefined;
  }
  // By its number also when the key is spelled: "F8" is btn[8], "Escape" and "F12" are btn[12].
  const n = vkeyNumber(key);
  if (n === undefined) return undefined;
  const bar = top.controls.find((c) => c.kind === "button" && new RegExp(`^wnd\\[${top.number}\\]/tbar\\[[01]\\]/btn\\[${n}\\]$`).test(c.id));
  if (bar) return { control: bar, window: top, asksDefault: false };
  // A value help, as in SAP GUI: Enter in a restriction field searches; elsewhere, with a row selected, it
  // copies that row. Web GUI binds no key to Copy (field test 2026-12-12). With no row selected, nothing.
  const vh = n === 0 ? valueHelpEnter(top, focusSid) : undefined;
  if (vh) return { control: vh, window: top, asksDefault: false };
  const answers = answersOf(top);
  if (n !== 0 || !answers.length) return undefined;
  const focused = focusSid ? findControl([top], focusSid) : undefined;
  return { ...(focused && answers.includes(focused) ? { focused } : {}), window: top, asksDefault: true };
}

/** The Copy button of a value help's hit list (`shell/gridRESULT/tbar/btnCOPY`, "Copy" or "OK"), which takes the chosen row. */
export function hitListCopy(w: ViewWindow): ViewControl | undefined {
  const grid = `wnd[${w.number}]/shell/gridRESULT`;
  if (!w.controls.some((c) => c.id === grid)) return undefined;
  return w.controls.find((c) => c.kind === "button" && c.id === `${grid}/tbar/btnCOPY`);
}

/** The button Enter presses on a value help: its search button with the focus in a restriction, its Copy button with a row selected. */
function valueHelpEnter(w: ViewWindow, focusSid?: string): ViewControl | undefined {
  const shell = `wnd[${w.number}]/shell`;
  if (focusSid?.startsWith(`${shell}/critcol`)) return w.controls.find((c) => c.kind === "button" && c.id === `${shell}/btnSEARCH`);
  const grid = w.controls.find((c) => c.id === `${shell}/gridRESULT`);
  return grid?.rowSelected ? hitListCopy(w) : undefined;
}

/** The answers of a popup that sit in its body: Yes, No, Cancel. */

const answersOf = (w: ViewWindow): ViewControl[] => w.controls.filter((c) => c.kind === "button" && c.id.includes("/usr/"));

/**
 * What Enter on a question popup is answered with, in every write mode:
 * nothing is pressed, and the answers are listed by id. Enter presses the
 * popup's default answer; on "Do you want to save your data first?" that is
 * Yes, and an agent that meant "go on" has then saved. SAP putting the focus
 * on an answer does not make it the one the agent means.
 */
export function questionRefusal(hit: PopupKey): string {
  const label = (c: ViewControl) => `${c.id} "${c.text.replace(/\s+/g, " ").replace(/^ | $/g, "")}"`;
  const would = hit.focused ? `would press the answer SAP has put the focus on (${label(hit.focused)})` : "would press its default answer, and the server cannot tell which one that is";
  return `Enter on the popup "${hit.window.title}" ${would}. The popup asks a question, so nothing was pressed: press the answer you mean by its id: ${answersOf(hit.window).map(label).join(", ")}.`;
}

/**
 * A key while the focus is in an HTML viewer (`ctx.focus.type` "html"): the key goes to the viewer's page,
 * which may act on it with handlers the server cannot see (addEventListener), in the main window or in a
 * popup. Only keys the reader takes away from the viewer are judged as elsewhere: Save, a key that presses
 * a button of the popup by its id or that the reader refuses there (popupButtonIn), Cancel on the main
 * window's toolbar (the reader clicks btn[12]), and Enter or Space on a button or a link itself, judged by
 * its text (assessFocus). Any other key there is a write. Undefined when the key is judged as elsewhere.
 */
function viewerKey(asked: unknown, scene: Scene, what: string, ctx: AssessContext): Assessment | undefined {
  const f = ctx.focus;
  const raw = ctx.mac ? controlOfMac(asked) : asked;
  if (f?.type !== "html") return undefined;
  let name: string;
  try {
    name = keyName(vkey(raw));
  } catch {
    return undefined;
  }
  if (SAVE_KEYS.has(name)) return undefined;
  const n = vkeyNumber(raw);
  const top = topOf(scene.windows)?.number ?? 0;
  if (top > 0 && (typeof raw === "number" || typeof raw === "string")) {
    const hit = popupButtonIn(scene.windows, raw, f.sid);
    if (hit?.control || hit?.asksDefault) return undefined;
  }
  const own = (m: number) => scene.windows.find((w) => w.number === top)?.controls.find((c) => c.kind === "button" && new RegExp(`^wnd\\[${top}\\]/tbar\\[[01]\\]/btn\\[${m}\\]$`).test(c.id));
  if (top === 0 && n === 12 && own(12)) return undefined;
  if (PRESS_KEYS.has(name) && f.pressable) return undefined;
  const button = n !== undefined && n !== 0 ? own(n) : undefined;
  const instead = button ? `press ${button.id} ${quote(button.text)} for it, ` : "";
  return commit(`${what} goes to the element of the HTML viewer that has the focus, and its page may act on any key: ${instead}press the viewer's buttons and links by id, or focus a field of the SAP screen first`);
}

function assessKey(asked: unknown, scene: Scene, what: string, ctx: AssessContext): Assessment {
  const { windows, menus } = scene;
  // On macOS Meta (Cmd) is SAP's Ctrl: Meta+F8 is judged as the Ctrl+F8 it is there (keys.ts controlOfMac).
  const raw = ctx.mac ? controlOfMac(asked) : asked;
  let name: string;
  try {
    name = keyName(vkey(raw));
  } catch {
    return commit(`${what} is not a key the server knows`);
  }
  if (SAVE_KEYS.has(name)) return commit(`${what} is Save`);
  const top = Math.max(0, ...windows.map((w) => w.number));
  // On a popup a key is the button it presses (popupButton): judged, and named, as that button.
  if (top > 0 && (typeof raw === "number" || typeof raw === "string")) {
    const hit = popupButtonIn(windows, raw, ctx.focus?.sid);
    if (hit?.control) {
      const a = assessFunction(`${what} presses the button`, hit.control.text, hit.control, scene, ctx);
      return { ...a, reason: a.reason || `${what} presses the button ${quote(hit.control.text)}` };
    }
    if (hit?.focused) {
      // Enter on Yes / No with the focus on an answer would press that one. The reader refuses it all the
      // same (questionRefusal); the guard rates what it would do.
      const a = assessFunction(`${what} presses the button`, hit.focused.text, hit.focused, scene, ctx);
      return { ...a, reason: a.reason || `${what} presses the button ${quote(hit.focused.text)}` };
    }
    // A key that is no button of a log-off popup but Cancel, Back, Exit or help answers it (sapgui/assess.ts).
    const off = !hit?.control && !hit?.focused && /^(ENTER|(SHIFT_|CTRL_|CTRL_SHIFT_)?F\d+)$/.test(name) && !NOT_ANSWERS.has(name) ? logoffAsked(windows) : undefined;
    // Which answer the key gives is not known: one that may also save ("Save the changes before you exit?") is refused.
    if (off) return ending(`${what} on the popup ${quote(off)}`, commitBesides(["log off", "confirm"], off));
    if (hit?.asksDefault) {
      // Enter on Yes / No without the focus on an answer: SAP would press the popup's default answer, which
      // the page does not tell. The reader refuses it and lists the answers; for the guard it may be any of them.
      const asked = commitQuestion(windows, ctx.language);
      if (asked) {
        const where = `${what} (Enter) would press the default answer of the popup ${quote(asked)}, which the server cannot tell`;
        return endsLogon(asked) ? ending(where, besidesLogoff(true, asked)) : commit(where);
      }
      return navigate(`${what} (Enter) would press the default answer of the popup, which the server cannot tell`);
    }
  }
  if (PRESS_KEYS.has(name)) {
    const pressed = assessFocus(scene, ctx, what, name);
    if (pressed) return pressed;
    // Space on a field types a blank, on a checkbox ticks it; with the focus unknown it cannot be ruled safe.
    if (name === "SPACE") return ctx.focus ? NAVIGATE : commit(`${what} presses whatever has the focus, and the server could not read the focus`);
  }
  // Enter on a popup presses its default button.
  if (name === "ENTER" && top > 0) {
    const asked = commitQuestion(windows, ctx.language);
    if (asked) {
      const where = `${what} (Enter) answers the popup ${quote(asked)}`;
      return endsLogon(asked) ? ending(where, besidesLogoff(true, asked)) : commit(where);
    }
  }
  // What the key does here: the button or the menu entry that carries it, by its shortcut or, on the main
  // window, by its id (btn[N] is bound to virtual key N, whether the key is given as 8 or as "F8").
  const n = vkeyNumber(raw);
  const button = windows
    .filter((w) => w.number === top)
    .flatMap((w) => w.controls)
    .find((c) => c.kind === "button" && (shortcutOf(c.text) === name || (n !== undefined && /\/tbar\[[01]\]\//.test(c.id) && buttonKey(c.id) === n)));
  if (button) return assessFunction(`${what} is the button`, button.text, button, scene, ctx);
  const entry = top === 0 ? menus.find((m) => m.key && keyName(m.key) === name) : undefined;
  if (entry) {
    const a = assessMenu(entry, menus, ctx, scene);
    return a.risk === "commit" ? { ...a, reason: `${what} is the ${a.reason}` } : a;
  }
  // F8 without a button or menu entry the view shows is Execute only on a selection screen (selectionMarked), and a
  // write there too where the report updates (updateRun). Elsewhere the program may bind anything to it unseen.
  if (name === "F8") {
    // VF05's and ME13's first screens (field test 2026-12-16: 5 runs): said what goes on instead.
    // With a popup open, F8 goes to the popup, not to the screen behind it (MMBE's hit list over its selection screen).
    const popup = top > 0 ? windows.find((w) => w.number === top) : undefined;
    if (popup && !selectionMarked(scene, popup))
      return commit(`${what} (F8) goes to the open popup${popup.title ? ` "${popup.title}"` : ""}, which has no button for it, so what it does is unknown: answer or close the popup first (its own buttons, or Cancel F12), then F8 acts on the screen behind it`);
    if (!selectionMarked(scene, windows.find((w) => w.number === top)))
      return commit(
        `${what} has no button${menus.length ? " or menu entry" : ""} on this screen, so what it does is unknown (F8 executes only on a selection screen; from an initial screen, Enter goes on${menus.length ? "" : '; a menu entry named Execute shows with sap_look {"id":"mbar"}'})`,
      );
    const writes = updateRun(scene, ctx, popup);
    if (writes) return commit(`${what}: ${writes}`);
  }
  if (name === "ENTER" && top > 0) {
    const popup = windows.find((w) => w.number === top);
    const writes = popup && !filterValues(scene, popup, ctx) ? updateRun(scene, ctx, popup) : undefined;
    if (writes) return commit(`${what}: ${writes}`);
  }
  if (SAFE_KEYS.has(name)) return NAVIGATE;
  return commit(`${what} has no button or menu entry on this screen, so what it does is unknown`);
}

function assessOkcode(value: string, view: string, scene: Scene, ctx: AssessContext): Assessment {
  const v = value.replace(/^\s+|\s+$/g, "");
  const how = `okcode ${v}`;
  const k = okcodeKind(v);
  switch (k.kind) {
    case "empty":
      return assessKey(0, scene, how, ctx);
    case "key":
      return assessKey(k.key, scene, how, ctx);
    case "transaction":
      // /nXXXX, /oXXXX, /*XXXX: unsaved input is dropped, nothing is written.
      return NAVIGATE;
    case "closes":
      return closes(`${how} ${CLOSES_SESSIONS}`);
    case "commit":
      return screenCode(v, scene, commit(`${how} (a function code that saves, posts or deletes)`));
    case "safe":
      return screenCode(v, scene, NAVIGATE);
    default: {
      // On SAP Easy Access a plain word is a transaction code.
      if (bareTcode(k.code) && MENU_PROGRAMS.has(programOf(view).toUpperCase())) return NAVIGATE;
      if (debuggerCommand(k.code)) return { ...commit(`${how} ${debuggerCommand(k.code)}`), refusal: debuggerCommandRefusal(k.code) };
      if (!screenFunctionCode(v, scene.program)) return commit(UNCLASSIFIED(how));
      // Web GUI's page gives no function code of a button, tab or menu entry, so the code is tied to none of them: what
      // it does is unknown (GitHub #236: UER1, once taken for VA21's incompletion log, is its tab "Sales").
      return { ...commit(SCREEN_CODE(how)), functionCode: true };
    }
  }
}

/** A code alone inside a transaction (screenFunctionCode): a function code of the screen, which the lists do not judge as a transaction (SAP-211). */
function screenCode(value: string, scene: Scene, a: Assessment): Assessment {
  return screenFunctionCode(value, scene.program) ? { ...a, functionCode: true } : a;
}

/**
 * Does this action reach SAP as F2? SAP takes a double-click on a field, a label, a button, a list line or a
 * table control's cell as F2, and the reader double-clicks such a cell for "dblclick" and "grid" with "row"
 * (reader.ts rowCellAction: on a list for every "how" but "cell", on a table for all but "select" and "cell").
 * A grid's cell and a tree's node have double-click events of their own; a menu entry, a link of an HTML
 * viewer and the status bar are not SAP fields.
 */
function sendsF2(action: Action, control: ViewControl | undefined): boolean {
  const kind = control?.kind;
  if (kind === "grid" || kind === "tree" || kind === "menu" || kind === "status") return false;
  if (/(^|\/)html\[\d+\]$/.test(String(action.id ?? "").trim())) return false;
  if (action.do === "dblclick") return action.node === undefined;
  const how = action.how ?? "double";
  return action.do === "grid" && action.row !== undefined && (kind === "list" ? how !== "cell" : how !== "select" && how !== "cell");
}

/** A double-click (sendsF2), judged as F2 first: its rating when F2 is a commit on this screen, else undefined. */
function doubleClick(action: Action, control: ViewControl | undefined, scene: Scene, ctx: AssessContext): Assessment | undefined {
  if (!sendsF2(action, control)) return undefined;
  const a = assessKey(2, scene, "double-click (F2)", ctx);
  return a.risk === "commit" ? a : undefined;
}

/** An element of an HTML viewer, by its id: `html[3]`, `.../shell/html[3]`. */
const VIEWER_ELEMENT = /(^|\/)html\[\d+\]$/i;

/**
 * An action on an element of an HTML viewer. Its page may act on any event the action fires, with handlers
 * the server cannot see: a dropdown that submits on change, a checkbox whose click posts, a field whose
 * change (fired when the focus leaves it, at the next action) posts. So only the focus (navigate: it fires
 * focus listeners, and every key after it is judged by viewerKey), value help (read) and pressing a button
 * or a link (by its text, assessFunction) are let through. Any other action there is a write, as is one on
 * an element the view does not show. Undefined when it is judged as elsewhere.
 */
function viewerElement(action: Action, control: ViewControl | undefined): Assessment | undefined {
  // The focus fires the page's focus and blur listeners, which may act: it moves, it does not only read.
  if (action.do === "focus") return navigate("focus on an element of an HTML viewer fires its page's focus listeners");
  // Value help, a dropdown asked for its entries, scrolling: nothing is chosen or sent.
  if (action.do === "f4" || action.do === "scroll" || (action.do === "combo" && action.key === undefined && action.value === undefined)) return READ;
  const kind = control?.kind;
  if (["press", "click", "select", "dblclick"].includes(action.do) && (kind === "button" || kind === "link")) return undefined;
  const what = control ? `${kind} ${quote(control.text)}` : "an element the view does not show";
  return commit(`${action.do} on ${String(action.id)}, ${what} of an HTML viewer, fires its page's own events, which may send anything: with writing off, read the viewer and press its buttons and links`);
}

/**
 * The risk of one action on the screen `view` shows. `menus` are the entries
 * of the menu bar (text, shortcut, id); pass [] when they are not known.
 * `ctx` holds the logon language and the focused control; without a language
 * no text is trusted to be safe.
 */
export function assessAction(action: Action, rawView: string, rawMenus: MenuEntry[], ctx: AssessContext = {}): Assessment {
  // The action the reader runs for this call (meantAction): judged as that one.
  const a = assessOn(meantAction(visible(rawView), action).action, rawView, rawMenus, ctx);
  // On macOS a refusal names the key as the user presses it there, with Cmd (core/guard.ts stepOf).
  return ctx.mac ? { ...a, mac: true } : a;
}

function assessOn(action: Action, rawView: string, rawMenus: MenuEntry[], ctx: AssessContext): Assessment {
  // Execute on a screen that runs the code the user names (SE38, SA38, SE37's test screen...): core/code-runner.ts.
  const inv = invoked(action, visible(rawView), rawMenus, ctx.mac);
  const run = codeRun({ tcode: /^TRANSACTION (\S+)/.exec(visible(rawView))?.[1], program: programOf(visible(rawView)), popupProgram: (topOf(parseView(visible(rawView)))?.number ?? 0) > 0 }, action, inv);
  if (run) return run;
  const judged = judgeAction(action, rawView, rawMenus, ctx);
  if (judged.risk !== "commit") return judged;
  const view = visible(rawView);
  const windows = parseView(view);
  // What the refusal says depends on whether a document is open for change here (core/guard.ts decide): text only.
  const a = withEditing(judged, editing({ windows, menus: [], program: programOf(view), transaction: "", dynpro: /  SCREEN (\S+)/.exec(view.split("\n", 1)[0] ?? "")?.[1] ?? "" }));
  // A refusal on a popup says to close it first: SAP takes no command while it is open (core/guard.ts decide).
  const top = topOf(windows);
  return top && top.number > 0 ? { ...a, popup: top.title.trim() } : a;
}

/** What an action invokes, for core/code-runner.ts: a key and the button or menu entry that carries it, a button, a menu entry. */
function invoked(action: Action, view: string, menus: MenuEntry[], mac?: boolean): Invoked | undefined {
  const windows = parseView(view);
  const top = topOf(windows)?.number ?? 0;
  const id = String(action.id ?? "");
  const key = (asked: unknown): Invoked | undefined => {
    const raw = mac ? controlOfMac(asked) : asked;
    const n = vkeyNumber(raw);
    if (n === undefined) return undefined;
    let name = "";
    try {
      name = keyName(vkey(raw));
    } catch {
      // A key with no name: its number alone.
    }
    const b = windows.find((w) => w.number === top)?.controls.find((c) => c.kind === "button" && ((name && shortcutOf(c.text) === name) || (/\/tbar\[[01]\]\//.test(c.id) && buttonKey(c.id) === n)));
    const entry = !b && top === 0 && name ? menus.find((m) => m.key && keyName(m.key) === name) : undefined;
    return { vkey: n, texts: [b?.text ?? entry?.text], main: top === 0 };
  };
  switch (action.do) {
    case "key":
      return key(action.key ?? action.value);
    case "okcode": {
      const k = okcodeKind(String(action.value ?? ""));
      return k.kind === "key" ? key(k.key) : k.kind === "empty" ? key(0) : { texts: [], main: top === 0 };
    }
    case "press":
    case "click":
    case "select": {
      const full = menuSid(id);
      const entry = full ? menus.find((m) => m.sid === full) : undefined;
      if (entry) return { vkey: undefined, texts: [entry.text], main: true };
      const c = findControl(windows, id);
      if (!c || !(c.kind === "button" || c.kind === "menu")) return undefined;
      const m = c.kind === "menu" ? menus.find((x) => x.sid === c.id) : undefined;
      return { vkey: c.kind === "button" ? buttonKey(c.id) : undefined, texts: [m?.text ?? c.text], main: c.window === 0 };
    }
    case "toolbar":
      return { texts: [String(action.button ?? ""), toolbarHits(windows, id, String(action.button ?? ""))[0]?.text], main: top === 0 };
    default:
      return undefined;
  }
}

/**
 * Does the main window hold a document or input open for change (Assessment.editing)? Save on offer in its system
 * toolbar (not greyed out), on a screen that is no selection screen and runs no report (Execute, F8, in the
 * application toolbar). The scripting surface's rule (sapgui/assess.ts editing). Undefined when the view shows no
 * system toolbar.
 */
function editing(scene: Scene): boolean | undefined {
  const main = scene.windows.find((w) => w.number === 0);
  const buttons = main?.controls.filter((c) => c.kind === "button") ?? [];
  const save = buttons.some((c) => {
    const key = buttonKey(c.id);
    const sc = shortcutOf(c.text);
    return /^wnd\[0\]\/tbar\[0\]\//.test(c.id) && ((key !== undefined && SAVE_VKEYS.has(key)) || (sc !== undefined && SAVE_KEYS.has(sc))) && !/\(greyed out\b/.test(c.text) && !savesVariant(c.text);
  });
  const runs = buttons.some((c) => c.id === "wnd[0]/tbar[1]/btn[8]" && namesExecute(c.text));
  // A selection screen by its ids only: screen 1000 with a btn[8] (selectionMarked) is also PPOME's.
  const selection = !!main?.controls.some((c) => SELECTION_SCREEN_ID.test(c.id));
  return editingScreen({ toolbar: buttons.some((c) => /^wnd\[0\]\/tbar\[0\]\/btn\[\d+\]$/.test(c.id)), save, selection: selection || runs });
}

function judgeAction(action: Action, rawView: string, rawMenus: MenuEntry[], ctx: AssessContext): Assessment {
  // Read as the word tables read it: no invisible characters, fullwidth and compatibility letters folded (core/words.ts visible).
  const view = visible(rawView);
  const menus = rawMenus.map((m) => ({ ...m, text: visible(m.text) }));
  const windows = parseView(view);
  const scene: Scene = { windows, menus, program: programOf(view), transaction: /^TRANSACTION (\S+)/.exec(view)?.[1] ?? "", dynpro:/  SCREEN (\S+)/.exec(view.split("\n", 1)[0] ?? "")?.[1] ?? "" };
  const id = String(action.id ?? "");
  // A button of Web GUI's own dialog (session timeout: Reload, Cancel): it reloads the page or closes the
  // dialog; SAP gets nothing to save.
  if (/^browser\/btn\[\d+\]$/.test(id.trim()) && (action.do === "press" || action.do === "click")) return NAVIGATE;
  // Any action aimed at an element of an HTML viewer (grid, tree and toolbar too): its page's events decide (viewerElement).
  if (action.do !== "okcode" && action.do !== "key" && id) {
    const control = findControl(windows, id);
    if (VIEWER_ELEMENT.test(id.trim()) || (control && VIEWER_ELEMENT.test(control.id))) {
      const a = viewerElement(action, control);
      if (a) return a;
    }
  }
  switch (action.do) {
    case "okcode":
      return assessOkcode(String(action.value ?? ""), view, scene, ctx);
    case "key": {
      // A text that is no key and names no one button of the window in front (meantAction): nothing can be sent.
      const text = normalizeKey(action.key ?? action.value) === undefined ? buttonText(action.key ?? action.value) : undefined;
      if (text) throw new ActionError(noKeyOrButton(text));
      const what = `key ${String(action.key ?? action.value)}`;
      return viewerKey(action.key ?? action.value, scene, what, ctx) ?? assessKey(action.key ?? action.value, scene, what, ctx);
    }
    case "tree":
    case "grid": {
      const control = findControl(windows, id);
      // expand and collapse only open or close a node; on a table control's cell the reader double-clicks for them (sendsF2).
      return doubleClick(action, control, scene, ctx) ?? ((action.how === "expand" || action.how === "collapse") && !sendsF2(action, control) ? READ : NAVIGATE);
    }
    case "toolbar": {
      const button = String(action.button ?? "");
      // A button named by its full id (the reader's, asToolbarButton) is no function code itself: its control's name is.
      const code = button.includes("/") ? undefined : button;
      const hits = toolbarHits(windows, id, button);
      if (hits.length > 1)
        return commit(`toolbar button ${button} fits ${hits.length} buttons of ${id} (${hits.map((c) => lastSegment(c.id)).join(", ")}): name one by its id`);
      const control = hits[0];
      if (!control) {
        if (safeCode(code)) return NAVIGATE;
        if (commitCode(code)) return commit(`toolbar button ${button}`);
        return notSafe(`toolbar button ${button}, which the view does not show,`);
      }
      // The code of the button pressed decides (POST names an application's btnPOST: a commit, whatever its text);
      // DELETE_FILTER names btn&DELETE_FILTER, whose code is a safe one, not a delete. A write is handed over as the
      // button the user presses: its text and its own id, not the toolbar's (SM59's Delete, PR #353 review).
      // A button that ends the logon is judged as one first, whatever its code (assessFunction).
      const named = buttonName(control.id);
      const text = control.text.split("  ")[0]?.trim();
      const judged =
        !endsLogon(control.text) && (commitCode(code) || commitCode(named)) && !safeCode(toolbarCode(control.id))
          ? commit(`toolbar button ${text && text !== named ? `"${text}" {${named}}` : named}`)
          : !endsLogon(control.text) && codeDecides(ctx.language, code, ...labelAndTip(control.text)) && safeCode(named)
            ? NAVIGATE
            : assessFunction("toolbar button", control.text, control, scene, ctx);
      return judged.risk === "commit" ? { ...judged, userPresses: control.id } : judged;
    }
    case "press":
    case "select":
    case "click":
    case "dblclick":
    case "set":
    case "check":
    case "combo":
    case "f4":
    case "focus": {
      // A dropdown asked for its entries: nothing is chosen.
      if (action.do === "combo" && action.key === undefined && action.value === undefined) return READ;
      if (action.do === "dblclick" && (action.node !== undefined || action.row !== undefined)) return doubleClick(action, findControl(windows, id), scene, ctx) ?? NAVIGATE;
      const acts = ["press", "select", "click", "dblclick"].includes(action.do);
      const full = menuSid(id);
      if (full) {
        if (!acts) return { risk: BASE_RISK[action.do] ?? "navigate", reason: "" };
        const entry = menus.find((m) => m.sid === full);
        if (!entry) return commit(`menu entry ${full} is not known, so what it does is unknown`);
        return assessMenu(entry, menus, ctx, scene);
      }
      const control = findControl(windows, id);
      if (!control) {
        // Typing, ticking and value help fail on their own when the control is not a field (reader.ts checks the control itself).
        if (!acts) return { risk: BASE_RISK[action.do] ?? "navigate", reason: "" };
        return commit(`${action.do} on ${quote(id)}, which is not on the screen the server read, so what it does is unknown${lineCellsText(windows, id)}`);
      }
      // The x in the title of the popup in front, which the view lists when it has no button: the reader clicks it, as it
      // does for F12 there (reader.ts "key"). Judged as that F12, not by the words of its line ("Close (the x in …)").
      // A click on it is its press, as on any button (reader.ts). Only an id the reader resolves to that x (screen.ts
      // resolveIn): wnd[0]/close fits it here by its tail alone.
      if ((action.do === "press" || action.do === "click") && control.window > 0 && control.window === topOf(windows)?.number && control.id === `wnd[${control.window}]/close` && namesExactly(windows, id, control.id))
        return assessKey("F12", scene, `press ${control.id} (the x in the popup's title, which is F12 there)`, ctx);
      // A line of a classic list by its number: the reader ticks that line's checkbox or puts the cursor on
      // its cell (select, focus), which stays in the page until the next step. Judged as that cell, not as the list.
      if (control.kind === "list" && action.row !== undefined && action.row !== null && (action.do === "check" || action.do === "focus"))
        return { risk: BASE_RISK[action.do] ?? "navigate", reason: "" };
      // A select, click or press on a line of a classic list is one click on that line's cell (reader.ts rowCellAction).
      // A hotspot there runs as a double-click does, and the view does not say which cell is one: each is judged as F2
      // (SM37, field test 2026-12-16), so the three get the same answer.
      if (control.kind === "list" && action.row !== undefined && action.row !== null && (action.do === "select" || action.do === "click" || action.do === "press")) {
        const a = assessKey(2, scene, `${action.do} on a line of the list (F2 on a hotspot)`, ctx);
        return a.risk === "commit" ? a : NAVIGATE;
      }
      // A cell of a classic list named by its own id (lbl[4,5]) takes the same click as a line by its number above: a hotspot
      // there runs as F2, so a press, a select and a click (a press, meantAction) on it are judged as F2 too.
      if (listCell(windows, control) && (action.do === "select" || action.do === "click" || action.do === "press")) {
        const a = assessKey(2, scene, `${action.do} on a cell of the list (F2 on a hotspot)`, ctx);
        return a.risk === "commit" ? a : NAVIGATE;
      }
      // A click on an HTML viewer itself lands on whatever its page shows in the middle: a button, a link, Log off.
      // The reader refuses it (reader.ts `viewerClick`); the viewer's elements are pressed by their own ids.
      // No write is meant there and none can be handed over (field test 2026-12-17: SE80's viewer pressed with
      // "button": "Input Help"): the refusal names the element to press instead of asking the user to press the viewer.
      if (acts && control.kind === "html-viewer") {
        const reason = `${action.do} on the HTML viewer ${control.id} would click whatever its page shows in the middle: press one of its elements by its html[n] id`;
        return { ...commit(reason), refusal: `Nothing was sent: ${reason}${viewerElementNamed(view, action)}.` };
      }
      // A double-click is F2 to SAP (sendsF2): what F2 does on this screen counts first, as for {"do":"key","key":2}.
      const f2 = doubleClick(action, control, scene, ctx);
      if (f2) return f2;
      // Fields, tabs, radio buttons, labels and lists hold input or show something: they do not write.
      if (INERT_KINDS.has(control.kind)) return { risk: acts ? "navigate" : (BASE_RISK[action.do] ?? "navigate"), reason: "" };
      // Value help and focus on a button do nothing; typing into one is refused by the reader.
      if (action.do === "f4" || action.do === "focus") return READ;
      // Buttons, open menu rows, links and buttons of HTML viewers, and any kind this table does not know.
      if (control.kind === "menu") {
        const entry = menus.find((m) => m.sid === control.id);
        if (entry) return assessMenu(entry, menus, ctx, scene);
        // An entry of a grid's context menu named by ALV's own function code (&FIND, &FILTER): judged as that code
        // on the grid's toolbar, where only a code with "&" is ALV's (toolbarCode). PICK, E, ENTR... are codes an
        // application may give its own entries, and a tree's menu is the application's: those, and any entry whose
        // text writes, are judged by their text below.
        const m = /^(.*\/shell)\/mnu\/menu(&[^/]+)$/.exec(control.id);
        if (m?.[1] && m[2] && safeCode(m[2]) && findControl(windows, m[1])?.kind === "grid" && !commitWord(control.text))
          return navigate(`context menu entry ${quote(control.text)} is ALV's own ${m[2]}`);
      }
      return assessFunction(FUNCTION_KINDS.has(control.kind) ? (control.kind === "menu" ? "menu entry" : control.kind) : control.kind, control.text, control, scene, ctx);
    }
    case "scroll":
      // Moves a list; nothing is chosen or changed.
      return READ;
    default:
      return commit(`action "${action.do}" is not one the Web GUI surface knows`);
  }
}
