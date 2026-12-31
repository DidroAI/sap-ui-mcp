/**
 * The compact view of an SAP screen, from the full view.
 *
 * The SAP GUI reader and the Web GUI reader produce the same full format: a
 * header line, a `WINDOW` line per window, then one control per line,
 * `<scripting id>  <type>  <label and value>  <state>`. This one function
 * shortens both. Nothing the screen shows is dropped without a way to get
 * it; what each rule leaves out, and how to get it, is said below.
 *
 * - **Handles.** An id is cut to its last segment when that is unique on
 *   the screen, else to the shortest handle that is (core/ids.ts). Actions
 *   resolve handles.
 * - **Table controls.** The cells become one line per row, with only the
 *   cells that hold a value; a checkbox appears when checked. A button in a
 *   cell appears with its text when the buttons of its column do not all
 *   say the same (the operator of a selection criterion, a status icon);
 *   a column of equal buttons is named in the column legend only.
 * - **Row numbers.** A row of a table control or a list has one number,
 *   the one actions ("row") and `"rows"` take: in the whole table, in the
 *   whole list below its title rows ("title N" lines). Its cell ids count
 *   rows on the screen: the control's line says how (`<id>[col,0] is row
 *   60`); the rows do not repeat it (an agent took "row 15 (cell row 20)"
 *   for row 20, live 2026-11-23). A list whose reader does not say its title
 *   rows (SAP GUI) keeps the rows the screen gives it with the list at its
 *   top, title rows included, and `"rows"` numbers them so too (view/rows.ts
 *   measures the title rows; SAP-143).
 * - **Lists.** The cells of a classic list (`lbl[col,row]`) become one line
 *   per row of the list, each cell with its column in braces. A list with a
 *   heading line (SE16) is written in the heading's columns, without braces,
 *   an empty cell where a row has no value, up to the last column any row
 *   shown has a value in; its column of checkboxes is "[sel]" in the
 *   heading (SAP-204). Else rows that share their columns (a table drawn
 *   as a list) are written without them.
 * - **Numbers.** A `NUMBERS 1.234,56` line under the header says the user's
 *   decimal notation, from the user's setting when the surface knows it,
 *   else from the amounts on the screen ("1.000" is a thousand with a
 *   decimal comma); no line when neither tells.
 * - **Repeated buttons.** Buttons that differ only by the field they belong
 *   to ("Multiple selection" on a selection screen) share one line, with the
 *   names in braces. Toolbar buttons keep a line each, with their whole name
 *   and key: putting a toolbar on one line saved nothing once the ids were
 *   short (measured), and leaving the key out lost what an icon button shows.
 *   Not the ones SAP shows greyed out: a window's are one line, `greyed out
 *   (SAP does not offer these now): Text {id}, ...`, without keys; nor the
 *   ones behind the toolbar's "More" or ">>": one line, `behind "More": Text
 *   {id} (key), ...` (field test 2026-12-15: 31 of 64 runs called the lists
 *   noise). The full view, which the guard reads, keeps a line each.
 * - **Dropdowns.** The current entry, and its entries when it has
 *   DROPDOWN_OPTIONS or fewer (a mandatory Type of 12 entries is picked
 *   without a second call); a longer list is counted, and its entries come
 *   from `{"do":"combo","id":...}` without a key, or sap_look with the
 *   dropdown's id.
 * - **Grids.** Columns that are empty in every row shown are named once,
 *   with their titles, instead of repeated as empty cells; more than
 *   EMPTY_NAMED are counted, with how to read or name them.
 * - **Behind a popup,** the main window keeps only what it shows (fields
 *   with a value, checked boxes, the selected tab, the status bar): buttons,
 *   menus, empty fields and list rows there cannot be used until the popup
 *   is closed. The full view still has them.
 * - **Long controls and very large screens.** A control shows every row it
 *   has when it has ROW_CAP rows or fewer; a longer one shows its first
 *   STUB_ROWS. When the view is still longer than `maxChars` (VIEW_BUDGET),
 *   the row lines of its longest controls are cut. Each cut ends with a line
 *   that says how many rows are left out and the exact sap_look call that
 *   reads them: an agent pays some 20k tokens for each call, and a few
 *   thousand characters of rows cost less than the call that would read
 *   them (bench 2026-12-04).
 *
 * The same screen read on Web GUI, SAP GUI scripting and DIAG gives the same
 * layout (view-diff, 2026-12-06):
 * - **Header.** `TRANSACTION t  PROGRAM p  SCREEN n  SYSTEM SID (client)  USER u`,
 *   from the full view's header and what the surface knows of the session.
 * - **System toolbar.** The main window's standard toolbar is one line with
 *   the buttons SAP offers, each `Text {id} (key)`; greyed-out ones are left out.
 * - **Tab strips.** One line per strip, each tab `Text {id}`, the open one `(selected)`.
 * - **Buttons.** The text the button shows, then its tooltip when that adds
 *   words, then its key: `Hold: Hold Document (F5)` (buttonName).
 * - **Control toolbars** (an ALV grid's, a tree's, Services for Object): one
 *   line each, `Text {id}`, as SAP GUI writes them; a dropdown button `(menu)`.
 * - **Empty read-only text fields** (`txt...`) that only describe another
 *   field (no label of their own, or the label of a field that holds a value
 *   or takes input) are left out: they show nothing. A blank field of its own
 *   stays, and so do two blank fields that share a label.
 * - **Table controls.** The column legend names the columns that hold a value
 *   in the rows shown, take input (a checkbox not read-only, ticked or not) or
 *   hold buttons, with their ids; the others by title only.
 */
import { lastSegment, lastSeparator, parentId, shortIds } from "../core/ids.js";
import { decimalOf, numbersLine } from "../core/notation.js";
import { hasPosition, lookCall, MAX_READ_ROWS, positionCall, ROW_CAP, SEARCH_ROWS, STUB_ROWS, VIEW_BUDGET } from "../core/reads.js";

/** The start of the line a view ends with when bytes were lost: the recorder and the replay look for it. */
export const DAMAGED_NOTE = "note  bytes were lost on the connection";

export { ROW_CAP, STUB_ROWS, VIEW_BUDGET };

export interface CompactOptions {
  /** Shortest unique handles (default). False: the last segment when unique, else the path below the user area. */
  handles?: boolean;
  /** Buttons that differ only by their field on one line (default true). */
  repeatedButtons?: boolean;
  /** Dropdown entries as a count (default true). */
  dropdowns?: boolean;
  /** List cells as one line per list line (default true). */
  lists?: boolean;
  /** List lines that share their columns written without the column of each cell (default true). */
  listColumns?: boolean;
  /** A list cell that takes input named by its id in braces (txt[col,row]) in place of its column (default true). A read of rows keeps the column: the id counts screen rows. */
  listInputIds?: boolean;
  /** Empty grid columns named once (default true). */
  emptyColumns?: boolean;
  /** Table rows without the table's id on every line (default true). */
  shortRows?: boolean;
  /** Empty table rows in a run on one line (default true). */
  emptyRuns?: boolean;
  /** Cut row lines when the view is longer than this many characters; 0 never cuts (default 20000). */
  maxChars?: number;
  /**
   * Rows of table controls and lists under their screen row, the row of
   * their cell ids, alone (view/rows.ts numbers them itself). Default false:
   * a row is numbered in the whole table or list, as actions, "rows" and
   * scroll count it.
   */
  screenRows?: boolean;
  /**
   * A NUMBERS line under the header: how the user's numbers are written
   * ("NUMBERS 1.234,56"), so that "1.000" is read right. Default true; the
   * notation comes from `decimal` when the surface knows the user's setting,
   * else from the amounts the screen shows (core/notation.ts).
   */
  numbers?: boolean;
  /** The user's decimal sign, when the surface knows it from the user's settings. */
  decimal?: "," | ".";
  /**
   * For a view of one control (`controlBlock`): the full view of the screen
   * it is on, so that its handle is the one the screen's view shows.
   */
  screen?: string;
  /**
   * The header in the shape of every surface, the main window's standard toolbar, each tab strip and each
   * control toolbar on one line, empty read-only text fields left out (default true).
   */
  chrome?: boolean;
  /**
   * Who and where the session is, for the header when the full view does not say it (SAP GUI: no system line).
   * `program` and `screen`: the main window's, when the full view's header names a popup's (SAP GUI).
   */
  identity?: { system?: string; client?: string; user?: string; program?: string; screen?: string };
  /**
   * The text a button shows, by full id, where the full view names it by its tooltip only because the tooltip
   * starts with it ("Hold Document (F5)" for a button that shows "Hold"): the compact view writes both.
   */
  shown?: Readonly<Record<string, string>>;
}

export const DEFAULT_MAX_CHARS = VIEW_BUDGET;

/** A dropdown with this many entries or fewer shows them in the compact view; a longer one shows their number. */
export const DROPDOWN_OPTIONS = 12;

/**
 * The line that ends a control's rows cut short: how many are left out and the exact call that reads them.
 * `rows` are the numbers of the rows left out, when the lines say them.
 */
export function leftOutLine(id: string, count: number, rows: number[], why = "to keep the view short"): string {
  if (!rows.length) return `  ... ${count} more lines of ${id} are left out ${why}: sap_look with id "${id}" shows it whole`;
  const from = Math.min(...rows);
  const to = Math.max(...rows);
  return `  ... ${count} more rows of ${id} are left out ${why}: ${lookCall(id, from, to)} reads them${to - from >= 200 ? " (200 at a time)" : ""}`;
}

/**
 * A reader's own line for rows it did not read ("... 280 more rows (shown: 0 to 119; scroll for the others)"),
 * with the exact call that reads them in place of "scroll".
 */
function exactStub(line: string, id: string): string {
  const m = /^ {2}\.\.\. (\d+) more rows \(shown: (\d+) to (\d+); scroll for the others\)$/.exec(line);
  if (!m || !id) return line;
  const [count, a, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const after = count - a;
  const calls = [...(a > 0 ? [lookCall(id, 0, a - 1)] : []), ...(after > 0 ? [lookCall(id, b + 1, b + after)] : [])];
  return calls.length ? `  ... ${count} more rows (shown: ${a} to ${b}): ${calls.join(" or ")} reads them${after > 200 ? " (200 at a time)" : ""}` : line;
}

/**
 * A list's line from its reader ("54 rows (visible 25, below 5 title rows; scroll for the others)") with the
 * exact call that reads its rows in place of "scroll": agents scrolled a page and looked, twice, where one
 * read does it (ME2L, bench 2026-12-05). The call reads them all, from row 0: given only the rest, Haiku took
 * the largest item of the rest for the largest of the list (FBL5N, bench 2026-12-06). Only where the rows are
 * numbered in the whole list.
 */
function listRest(text: string, id: string, fixed: number | undefined, first: number): string {
  const total = Number(/^(\d+) rows \(visible (\d+)/.exec(text)?.[1] ?? NaN);
  const visible = Number(/^\d+ rows \(visible (\d+)/.exec(text)?.[1] ?? NaN);
  if (fixed === undefined || Number.isNaN(total) || Number.isNaN(visible) || !text.includes("; scroll for the others)")) return text;
  if (first === 0 && visible >= total) return text;
  // A read takes at most MAX_READ_ROWS rows: a longer list is read in parts, and says so.
  const how = total <= MAX_READ_ROWS ? "all of them in one read" : `read them from row 0, ${MAX_READ_ROWS} at a time`;
  return text.replace("; scroll for the others)", `; ${how}: ${lookCall(id, 0, total - 1)})`);
}

/**
 * In the hint of a SAP GUI list at its top: what takes the row numbers of its view. True of the rows on the screen,
 * which are all a view of the screen shows; an answer that holds rows from further down says so in its place
 * (view/report-rows.ts).
 */
export const AT_TOP_NUMBERS = '"rows", "row" in actions and cell ids take these numbers';

/**
 * The line of a list that scrolls and does not say its title rows (SAP GUI): its lines, and the call that reads
 * all its rows, numbered as the screen shows them with the list at its top. The title rows are the rows on the screen
 * past the page size, a guess that blank screen rows at the bottom make too low (view/rows.ts measures them): the call
 * reads up to a page further, which no blank bottom can pass (a read past the list's end stops there). Undefined for a
 * line in another form.
 */
function screenList(text: string, id: string, lines: Map<number, unknown>): { text: string } | undefined {
  const m = /^(\d+) rows \(visible (\d+)((?:, first \d+)?)(?:, title rows ~?(\d+))?;/.exec(text);
  if (!m || !lines.size) return undefined;
  const total = Number(m[1]);
  const visible = Number(m[2]);
  const titles = m[4] !== undefined ? Number(m[4]) : Math.max(0, Math.max(...lines.keys()) + 1 - visible);
  const last = titles + total - 1 + (visible - 1);
  if (!m[3] && visible >= total) return { text: `${total} lines below its title rows (visible ${visible}: all on the screen)` };
  const how = last < MAX_READ_ROWS ? `all rows in one read: ${lookCall(id, 0, last)}` : `read them from row 0, ${MAX_READ_ROWS} at a time: ${lookCall(id, 0, last)}`;
  return { text: `${total} lines below its title rows (visible ${visible}${m[3] ?? ""}; ${how})` };
}

/** The title rows the SAP GUI view's line of a scrolled list says the driver has (surfaces/sapgui/format.ts: "title rows 5", "~5" a guess). */
const sapTitleRows = (text: string): number | undefined => {
  const n = /, title rows ~?(\d+);/.exec(text)?.[1];
  return n === undefined ? undefined : Number(n);
};

/** A SAP GUI scripting line of a layout container: `<id>  splittershell  SAPGUI.SplitterCtrl.1`, `<id>  gosshell  ...`, `<id>  shell Picture`. */
const LAYOUT_LINE = /^wnd\[\d+\]\/\S+ {2}(?:(?:splittershell|gosshell) {2}\S+|shell Picture)$/;

/** What the network reader writes after an element of a part of the screen scrolled out of view. */
const SCROLLED_OUT = "  (scrolled out of view)";

/** Is this line of the screen behind a popup worth keeping? */
function keepBehind(l: string): boolean {
  if (/\bsbar\b|  status  /.test(l)) return true;
  // Out of view on the screen too (network reader): the screenshot does not show it.
  if (l.trimEnd().endsWith(SCROLLED_OUT)) return false;
  // A table's own line: its rows behind the popup keep their column titles.
  if (/^\S+  table  rows /.test(l)) return true;
  // A value (read-only ones are counted by trimBehindPopups); a table's cells keep their rows.
  if (/= "[^"]+"/.test(l)) return true;
  if (/\[x\]|\(selected\)/.test(l)) return true;
  return false;
}

/**
 * An HTML viewer docked beside the screen (outside the user area: ME21N's
 * and ME23N's help, 7 lines of text and 12 links on every answer) in one
 * line: its first line of text, and how much more there is. sap_look with
 * its id shows it whole. A viewer in the user area is the screen's content
 * and stays as it is.
 */
function foldSideViewers(lines: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] ?? "";
    const m = /^(wnd\[\d+\]\/\S+) {2}html-viewer$/.exec(l);
    if (!m || (m[1] ?? "").includes("/usr/")) {
      out.push(l);
      continue;
    }
    const id = m[1] ?? "";
    const text: string[] = [];
    let links = 0;
    let j = i + 1;
    for (; j < lines.length; j++) {
      const x = lines[j] ?? "";
      if (x.startsWith("  ")) text.push(x.trim());
      else if (x.startsWith(`${id}/`)) links++;
      else break;
    }
    const first = text.find((t) => !t.startsWith("..."));
    const more = [text.length > 1 ? `${text.length - 1} more lines of text` : "", links ? `${links} link${links === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ");
    out.push(`${l}${first ? `  "${first.replace(/"/g, "'")}"` : ""}${more ? `  (${more}: sap_look with id "${id}" shows them)` : ""}`);
    i = j - 1;
  }
  return out;
}

/** The read-only values behind a popup that its view keeps. */
const READ_ONLY_BEHIND = 5;

/** A field's line without its value-help note at the end ("  (f4)"), so that its state ends it again. */
const withoutF4 = (s: string): string => (s.endsWith("  (f4)") ? s.slice(0, -6) : s);

/** Is this line a non-cell read-only field or dropdown line? Linear-time replacement for regex backtracking. */
function isReadOnlyFieldOrDropdown(line: string): boolean {
  const end = line.trimEnd();
  const trimmed = withoutF4(end.endsWith(SCROLLED_OUT) ? end.slice(0, -SCROLLED_OUT.length) : end);
  return trimmed.endsWith("(read-only)") && (trimmed.includes("  field  ") || trimmed.includes("  dropdown  "));
}

/**
 * A key of a window's toolbars, or its menu bar: `wnd[1]/tbar[0]/btn[0]` (SAP GUI scripting, Web GUI), `btn[0]`,
 * `tbar[0]  toolbar`, `keys  keys` (network reader). Not a control's own toolbar (`wnd[2]/shell/tbar/btnCLOSE`).
 */
const keyLine = (l: string): boolean => /^(?:wnd\[\d+\]\/)?(?:tbar\[\d+\](?:\/|  )|btn\[\d+\]  |mbar(?:\/|  )|keys  )/.test(l);

/**
 * Shortens the windows behind the popup in front (wnd[1] and up, or a browser dialog). The main window keeps its
 * values, ticked boxes, selected tab and status; a popup behind another keeps its elements, not its keys and
 * menus: actions go to the window in front until it closes. The rest is counted. DIAG's compact view uses it too.
 */
export function trimBehindPopups(lines: string[]): string[] {
  const windows = lines.filter((l) => l.startsWith("WINDOW "));
  const popup = windows.some((l) => /^WINDOW (wnd\[[1-9]\d*\]|browser)(\s|$)/.test(l));
  if (!popup) return lines;
  const front = windows[windows.length - 1];
  const out: string[] = [];
  let behind: "main" | "popup" | undefined;
  let dropped = 0;
  // An indented line (a table control's row, an HTML viewer's text) goes with the line it belongs to.
  let headDropped = false;
  const flush = () => {
    if (dropped) out.push(`  (${dropped} more ${dropped === 1 ? "line" : "lines"} behind the popup: buttons, menus, read-only and empty fields, list rows; sap_look full=true shows them)`);
    dropped = 0;
  };
  // Read-only values behind it: the first few say where the popup came from; the rest (a VA01 overview: some 25) were in the view before it.
  let readOnly = 0;
  for (const l of lines) {
    if (l.startsWith("WINDOW ")) {
      flush();
      behind = /^WINDOW wnd\[0\]/.test(l) ? "main" : l === front ? undefined : "popup";
      headDropped = false;
      out.push(l);
      continue;
    }
    const indented = l.startsWith("  ");
    let drop = false;
    if (behind === "main") {
      // Only the read-only values kept count (not an empty one, not one out of view).
      drop = (indented && headDropped) || !keepBehind(l) || (isReadOnlyFieldOrDropdown(l) && !parseCell(l) && ++readOnly > READ_ONLY_BEHIND);
    } else if (behind === "popup") drop = (indented && headDropped) || (!indented && keyLine(l));
    if (!indented) headDropped = drop;
    if (drop) {
      dropped++;
      continue;
    }
    out.push(l);
  }
  flush();
  return out;
}

interface CellMatch {
  tbl: string;
  ctl: string;
  name: string;
  c: string;
  r: string;
  rest: string;
}

/** Parses a table-control cell line `.../tbl.../<ctl><name>[<c>,<r>]  <rest>` in linear time. */
function parseCell(line: string): CellMatch | undefined {
  if (line.includes("\r")) return undefined;
  const sep = /\]\s+/.exec(line);
  if (!sep) return undefined;
  const id = line.slice(0, sep.index + 1);
  const rest = line.slice(sep.index + sep[0].length);
  const slash = lastSeparator(id);
  if (slash < 0) return undefined;
  const tbl = id.slice(0, slash);
  const tblSlash = lastSeparator(tbl);
  if (tblSlash < 0 || !tbl.startsWith("/tbl", tblSlash) || tbl.length <= tblSlash + 4 || tbl.indexOf("[", tblSlash + 4) >= 0) return undefined;
  const seg = id.slice(slash + 1);
  const lb = seg.lastIndexOf("[");
  if (lb <= 0) return undefined;
  const pos = /^\[(\d+),(\d+)\]$/.exec(seg.slice(lb));
  if (!pos) return undefined;
  const base = seg.slice(0, lb);
  if (/[[\s]/.test(base)) return undefined;
  const pfx = /^[a-z]+/.exec(base)?.[0];
  if (!pfx || base.length < 2) return undefined;
  const splitAt = pfx.length === base.length ? pfx.length - 1 : pfx.length;
  const ctl = base.slice(0, splitAt);
  const name = base.slice(splitAt);
  if (!ctl || !name) return undefined;
  return { tbl, ctl, name, c: pos[1]!, r: pos[2]!, rest };
}

/** Splits `<before>  [<count> ]options: <list>` at its first match, in linear time. */
function splitOptions(s: string): { before: string; count?: number; list: string } | undefined {
  let from = 0;
  while (from < s.length) {
    const at = s.indexOf("options: ", from);
    if (at < 0) return undefined;
    if (at >= 2 && s[at - 1] === " " && s[at - 2] === " ") {
      return { before: s.slice(0, at - 2), list: s.slice(at + 9) };
    }
    if (at >= 4 && s[at - 1] === " ") {
      let d = at - 2;
      while (d >= 0 && s[d]! >= "0" && s[d]! <= "9") d--;
      if (d < at - 2 && d >= 1 && s[d] === " " && s[d - 1] === " ") {
        return { before: s.slice(0, d - 1), count: Number(s.slice(d + 1, at - 1)), list: s.slice(at + 9) };
      }
    }
    from = at + 9;
  }
  return undefined;
}

/** Strips a trailing `"  (...)"` suffix from a button cell label in linear time. */
function stripTrailingParen(s: string): string {
  if (!s.endsWith(")")) return s;
  const at = s.indexOf("  (");
  return at >= 0 ? s.slice(0, at) : s;
}
/** A cell of a classic list: a label, checkbox or field directly in the user area, named by column and line. */
const LIST_CELL = /^(?<area>wnd\[\d+\]\/usr)\/(?<ctl>lbl|chk|txt|ctxt)\[(?<c>\d+),(?<r>\d+)\]$/;
/** The id of a control line: everything before the first two spaces. */
const idOf = (line: string): string => line.split("  ", 1)[0] ?? "";

/** The handles of the view before core/ids.ts: the last segment when unique, else the path below the user area. */
function plainHandles(ids: string[]): Map<string, string> {
  const last = new Map<string, number>();
  for (const id of ids) last.set(lastSegment(id), (last.get(lastSegment(id)) ?? 0) + 1);
  const out = new Map<string, string>();
  for (const id of new Set(ids)) {
    const seg = lastSegment(id);
    const unique = last.get(seg) === 1 && seg !== "" && !/^(btn\[|shell|menu\[)/.test(seg);
    out.set(id, unique ? seg : id.includes("/usr/") ? id.slice(id.indexOf("/usr/") + 5) : id);
  }
  return out;
}

/** One line of the result while it is built: text, or a line that is filled in at the end. */
type Out = string | { cells: Cell[]; prefix: string; table?: Table; r?: number } | { list: List; r?: number } | { table: Table };

/** One cell of a table row: its column, its text ("Material=M-17"), and whether it is a button. */
interface Cell {
  c: number;
  text: string;
  button?: boolean;
  /** An unticked checkbox: drawn on blank lines too, so it fills no row by itself. */
  unticked?: boolean;
}
/** The cells of a row that hold a value: a row with buttons and unticked checkboxes only is an empty row. */
const filled = (cells: Cell[]): boolean => cells.some((x) => !x.button && !x.unticked);
/** A row's cells in the order of the columns (a table scrolled sideways draws its fixed columns last). */
const rowText = (cells: Cell[]): string =>
  filled(cells)
    ? [...cells]
        .sort((a, b) => a.c - b.c)
        .map((x) => x.text)
        .join("; ")
    : "";

/** A table control: what its own line says, and what its cells say about its columns. */
/**
 * What a reader writes on a table control's line when its rows have no selector (SAP GUI RowSelectMode 0, Web GUI no
 * selector column). The compact view says there how a row is chosen when no cell takes input. SAP-159: select failed
 * first, then the hint came (3 runs of the field test of 2026-12-16).
 */
export const NO_SELECTOR_MARK = "; no row selector";
const NO_SELECTOR_HINT = "; no row selector: choose a row by double-clicking one of its cells";

interface Table {
  id: string;
  /** Its line in the compact view, without the columns. */
  head: string;
  /** Column titles by column number (the table line names every column, drawn or not). */
  titles: string[];
  /** Rows (in the whole table) its line says are selected. */
  selected: Set<number>;
  /** Columns that have cells on screen: their cell id (ctxtVBAK-MATNR) and in which rows they are read-only or editable. */
  columns: Map<number, { id: string; ro: Set<number>; edit: Set<number>; held?: boolean }>;
  /** Row 0 here is this row of the table. */
  first: number;
  /** Columns the reader says are off screen (SAP GUI gives their cells too): left out of the view, and named. */
  off: Set<number>;
  /** The id the view gives the table. */
  handle: string;
  /** The columns the reader says are on the screen (Web GUI: by their headers), drawn cells or not. */
  onScreen?: Set<number>;
}

/** Numbers in order as runs: "0-2,5,7-9". */
export const spans = (xs: number[]): string => {
  const out: string[] = [];
  for (let i = 0; i < xs.length; i++) {
    let j = i;
    while (j + 1 < xs.length && xs[j + 1] === (xs[j] ?? 0) + 1) j++;
    out.push(j > i ? `${xs[i]}-${xs[j]}` : `${xs[i]}`);
    i = j;
  }
  return out.join(",");
};

/** Up to `n` numbers, then "...". */
const some = (xs: number[], n = 5) => `${xs.slice(0, n).join(",")}${xs.length > n ? ",..." : ""}`;

/** The columns off screen a table's legend names; the call after them reads them all. */
const OFF_NAMED = 40;

/** The column legend of a table: the id of each column on screen, and which columns are scrolled out. */
function legend(t: Table, foldEmpty = false): string {
  // On the screen: the columns whose cells were read, and those the reader says are in view (a column of
  // blank texts or of icon buttons has no cell with a value, yet it is there).
  const drawn = [...new Set([...t.columns.keys(), ...(t.onScreen ?? [])])].filter((c) => t.columns.has(c) || c < t.titles.length).sort((a, b) => a - b);
  if (!drawn.length) return t.titles.length ? `  columns: ${t.titles.map((x, i) => `${i} ${x || "?"}`).join(", ")}` : "";
  // The columns that hold a value in the rows shown, take input or hold buttons are named; the others, whose
  // cells were all read empty and read-only, counted. A column on screen with no cell read (Web GUI draws no
  // cell for a blank text or an icon) is named: what it holds is not known.
  const holds = (c: number) => {
    const col = t.columns.get(c);
    return !col || col.held === true || col.edit.size > 0;
  };
  const named = foldEmpty && drawn.some((c) => t.columns.get(c) && holds(c)) ? drawn.filter(holds) : drawn;
  const kept = new Set(named);
  const empty = drawn.filter((c) => !kept.has(c)).map((c) => ({ x: t.titles[c] || (t.columns.get(c)?.id ?? "").replace(/^[a-z]+/, ""), i: c }));
  const parts = named.map((c) => {
    const col = t.columns.get(c);
    if (!col) return `${c} ${t.titles[c] || "?"}`;
    const ro = [...col.ro].sort((a, b) => a - b);
    const state = ro.length && !col.edit.size ? " (read-only)" : ro.length ? ` (read-only in rows ${some(ro)})` : "";
    return `${c} ${t.titles[c] || col.id.replace(/^[a-z]+/, "")}=${col.id}${state}`;
  });
  // Columns off screen (SAP GUI) are not "to scroll to": what is beyond them is. Fixed columns stay at the
  // left of a table scrolled sideways (Web GUI): a column left out is to the left of the last one shown when it comes before it.
  const shown = new Set(drawn);
  const lo = t.onScreen?.size ? Math.max(...drawn) : Math.min(drawn[0] ?? 0, ...t.off);
  const hi = Math.max(drawn[drawn.length - 1] ?? 0, ...t.off);
  const left = t.titles.map((x, i) => ({ x, i })).filter((c) => c.i < lo && !shown.has(c.i) && !t.off.has(c.i));
  const right = t.titles.map((x, i) => ({ x, i })).filter((c) => c.i > hi && !shown.has(c.i) && !t.off.has(c.i));
  const names = (cs: { x: string; i: number }[]) => `${cs.slice(0, 12).map((c) => c.x || "?").join(", ")}${cs.length > 12 ? ", ..." : ""}`;
  // The empty columns by title (an agent asked for one sees it is there and blank), without ids: the view of the table names them.
  const out = [`  columns: ${parts.join(", ")}${empty.length ? `; empty and read-only in these rows: ${names(empty)}` : ""}`];
  // Their numbers, as "cols" takes them: a search reads them by number (view/rowsearch.ts), and "cols" names one so.
  // Web GUI draws only the columns in view: "set" with "row" and "col" (a title) scrolls to its column, and so does a read with "cols",
  // either way (bench 2026-12-05: a scroll and a look cost a turn before FB50's Cost center could be set; SAP-155).
  const reach = (to: string) => (t.onScreen?.size ? `set and sap_look reach them by "col"/"cols" title; or scroll "to":"${to}"` : `scroll "to":"${to}"`);
  if (left.length) out.push(`; ${left.length} more to the left (columns ${spans(left.map((c) => c.i))}; ${reach("left")}): ${names(left)}`);
  if (right.length) out.push(`; ${right.length} more to the right (columns ${spans(right.map((c) => c.i))}; ${reach("right")}): ${names(right)}`);
  if (t.off.size) {
    // Off screen, with their cells read (SAP GUI): one call reads them, no scroll (VA03's items: 88 of 103 columns).
    const off = [...t.off].sort((a, b) => a - b);
    const named = off.slice(0, OFF_NAMED).map((i) => `${i} ${t.titles[i] || "?"}`);
    out.push(`; ${off.length} more columns off screen, not shown here: ${named.join(", ")}${off.length > OFF_NAMED ? ", ..." : ""}; sap_look ${JSON.stringify({ id: t.handle, cols: off.join(",") })} reads them all (or some, by number or title)`);
  }
  return out.join("");
}

/**
 * The entries a maintenance view (SM30, OVKK, OBA4) counts, as its position field says ("Entry 1 of 260",
 * "Eintrag 1 von 13.489"): SAP's own number. Its table control counts more rows, blank lines for new entries
 * included ("rows 268"), and two numbers for one table were a question in 16 runs of the field test (SAP-141).
 */
function entriesOf(screen: string): { count: number; text: string } | undefined {
  const m = /VIM_POSITION_INFO {2}(?:label {2}(.+)|field {2}.*?= "([^"]*)")/.exec(screen);
  const text = (m?.[1] ?? m?.[2] ?? "").trim();
  const last = text.match(/\d{1,3}(?:[.,' \u00a0]\d{3})+|\d+/g)?.at(-1);
  return last === undefined ? undefined : { count: Number(last.replace(/\D/g, "")), text };
}

/**
 * After the last row a view shows of each table control that has more: which rows are not shown and the
 * calls that read or search them. The table's line says "rows 268 (visible 9)"; the agent read the 9 rows
 * as all of them and answered wrongly (OBA4, bench 2026-12-15, SAP-137). Rows past the last one that holds
 * something are blank lines, not rows to read. With a maintenance view's count (entriesOf), SAP's number.
 * By the index in `out` of the entry to put the line after.
 */
function tableTrails(out: Out[], tables: Map<string, Table>, entries: ReturnType<typeof entriesOf>, position = false): Map<number, string> {
  const trails = new Map<number, string>();
  // SAP's count is the count of the screen's one table control.
  const count = tables.size === 1 ? entries : undefined;
  for (const t of tables.values()) {
    const m = /\brows (\d+) \(visible (\d+)/.exec(t.head);
    if (!m) continue;
    const rows = Number(m[1]);
    let last = -1;
    let lastAt = -1;
    let lastFilled = -1;
    let firstShown = Number.MAX_SAFE_INTEGER;
    out.forEach((o, i) => {
      if (typeof o === "string" || !("cells" in o) || o.table !== t || o.r === undefined) return;
      const n = t.first + o.r;
      firstShown = Math.min(firstShown, n);
      if (n >= last) {
        last = n;
        lastAt = i;
      }
      if (filled(o.cells)) lastFilled = Math.max(lastFilled, n);
    });
    if (lastAt < 0) continue;
    const end = (count ? Math.min(rows, count.count) : rows) - 1;
    const parts: string[] = [];
    if (firstShown > 0 && firstShown <= end) parts.push(`0 to ${firstShown - 1} above (${lookCall(t.handle, 0, firstShown - 1)})`);
    // Below: only when the last row shown holds something (a table control fills its rows from the top), and not
    // when every row is on the screen: Web GUI draws no cell in a blank line, and MIGO's item table of 3 rows, 1 item
    // and 2 blank lines said "1 to 2 below" (bench 2026-12-16, SAP-150).
    const allOnScreen = t.first + Number(m[2]) > end;
    // More rows than one search reads (SEARCH_ROWS): "finds rows in all" was not true, and on a maintenance view Position
    // goes to a key at once, as the call that does it (M5, 2026-12-22: 25 turns in 13 of 86 open-ended runs).
    const many = end + 1 > SEARCH_ROWS;
    const query = many ? `"query":"<column>=<value>" in place of "rows" searches ${String(SEARCH_ROWS).replace(/\B(?=(\d{3})+$)/g, ",")} rows a call` : '"query":"<column>=<value>" in place of "rows" finds rows in all';
    const jump = many && position && count ? `; Position goes to a key at once: ${positionCall("<first key>")}` : "";
    if (lastFilled === last && last < end && !allOnScreen) parts.push(`${last + 1} to ${end} below: ${lookCall(t.handle, last + 1, end)} reads them, ${query}${jump}`);
    const blank = count && rows > count.count ? `SAP counts ${count.count} entries ("${count.text}"), the other ${rows - count.count} rows are blank` : "";
    if (!parts.length && !blank) continue;
    // No entries ("Entry 0 of 0"): every row is blank, not "rows 0 to -1".
    const none = count?.count === 0 ? `SAP counts no entries ("${count.text}"): all ${rows} rows are blank` : "";
    const shown = parts.length ? `rows ${firstShown} to ${Math.min(last, end)} of ${end + 1} shown; ${parts.join("; ")}${blank ? `; ${blank}` : ""}` : none || `${blank.replace(/, the other/, ": rows 0 to " + end + "; the other")}`;
    trails.set(lastAt, `  (${shown})`);
  }
  return trails;
}

/** A classic list: its cells by line. */
interface List {
  /** Id of the user area that holds it. */
  area: string;
  /** What the reader said about it (how many lines, where it is scrolled to); "" when it said nothing. */
  text: string;
  /** `id`: the handle of a cell that takes input (txt[col,row]), written in its braces in place of its column. */
  lines: Map<number, { c: number; text: string; id?: string; box?: boolean }[]>;
}

/** The columns of a list's rows written without braces; `rows`: the lines written so (the heading and the lines under it). */
interface ListColumns {
  cols: number[];
  rows?: Set<number>;
  /** The heading line's key. */
  head?: number;
  /** The heading's name of a column it has no title for: a column of checkboxes left of the titles is "[sel]". */
  names?: Map<number, string>;
  /** The lines under the heading end at this column (its index in `cols`): the last one any of them has a value in. */
  width?: number;
}

/** The heading's name of the column of checkboxes left of its titles (SE16, SM37): an empty one was read as the first title's (SAP-204). */
const SEL = "[sel]";

/**
 * The columns of a table drawn as a list, from its heading line (SE16: one title per field, at the field's
 * offset): the line of three titles or more under which the most lines have every cell at a title's offset, or
 * left of the first (a line's checkbox). Each such line is written in those columns, an empty cell where it has
 * no value. SE16's lines differ by their blank cells, so no one set of cells is shared by most of them: the
 * field test read 14 SE16 lists cell by cell with offsets, and 7 of 64 answers asked for this (SAP-147).
 */
function headingColumns(list: List, heads?: Set<number>): ListColumns | undefined {
  const rows = [...list.lines.keys()].sort((a, b) => a - b);
  let best: { h: number; fits: number[]; lead: number[] } | undefined;
  for (const h of rows) {
    if (heads && !heads.has(h)) continue;
    const head = list.lines.get(h) ?? [];
    // A heading: three titles or more, each at its own offset, none a checkbox, a field or a number (a line of values).
    if (head.length < 3 || head.some((x) => x.box || x.id || NUMBER.test(x.text)) || new Set(head.map((x) => x.c)).size < head.length) continue;
    const at = new Set(head.map((x) => x.c));
    const first = Math.min(...at);
    const below = rows.filter((r) => r > h);
    // Every cell under a title or left of them all (a checkbox); three titles at least, and half the cells. Not two:
    // FBL5N's header block ("City {0} | * {26}") is no table.
    const fit = (lead: (c: number) => boolean) =>
      below.filter((r) => {
        const cells = list.lines.get(r) ?? [];
        const hits = cells.filter((x) => at.has(x.c)).length;
        return hits >= 3 && hits * 2 >= cells.length && cells.every((x) => at.has(x.c) || (x.c < first && lead(x.c))) && new Set(cells.map((x) => x.c)).size === cells.length;
      });
    // A column left of the titles is one when half the lines under them have a cell there (SE16's checkboxes).
    const seen = new Map<number, number>();
    const any = fit(() => true);
    for (const r of any) for (const x of list.lines.get(r) ?? []) if (x.c < first) seen.set(x.c, (seen.get(x.c) ?? 0) + 1);
    const lead = [...seen].filter(([, n]) => n * 2 >= any.length).map(([c]) => c);
    const fits = fit((c) => lead.includes(c));
    // The lines under a heading are its table: three in four of them at least (ME2L's lines of an item differ, and
    // one of them is no heading of the others).
    if (!fits.length || fits.length * 4 < below.length * 3) continue;
    if (!best || fits.length > best.fits.length) best = { h, fits, lead };
  }
  if (!best) return undefined;
  const head = list.lines.get(best.h) ?? [];
  const cols = [...new Set([...best.lead, ...head.map((x) => x.c)])].sort((a, b) => a - b);
  const under = best.fits.map((r) => list.lines.get(r) ?? []);
  // A column left of the titles whose cells are all checkboxes is named in the heading: an empty first heading cell
  // was missed, and a model read every title one column to the left (SM37: "JobName" over the checkboxes).
  const names = new Map(best.lead.filter((c) => under.every((cells) => cells.every((x) => x.c !== c || x.box))).map((c) => [c, SEL]));
  // The lines under the heading are written up to the last column any of them has a value in: trailing blank cells
  // dropped made "ERL |  | X" unclear, X under KOBLI or DRUKZ (SAP-204).
  const width = Math.max(-1, ...under.map((cells) => Math.max(-1, ...cells.filter((x) => x.text.trim()).map((x) => cols.indexOf(x.c)))));
  return { cols, rows: new Set([best.h, ...best.fits]), head: best.h, names, width };
}

/**
 * A line in the columns of a list: its cells in order, an empty one where it has none, up to its last value or
 * the plan's `width`, whichever is further; the heading line with the names of the columns it has no title for.
 */
const plainBody = (cells: { c: number; text: string; id?: string }[], columns: number[], plan?: ListColumns, r?: number): string => {
  const upTo = Math.max(plan?.width ?? -1, ...cells.map((c) => columns.indexOf(c.c)));
  const named = r !== undefined && r === plan?.head ? plan.names : undefined;
  // A cell that takes input keeps its id in braces, also in a line written without them.
  const inPlain = (c: { text: string; id?: string } | undefined, at: number) => (c?.id ? `${c.text} {${c.id}}` : (c?.text ?? named?.get(at) ?? ""));
  return columns.slice(0, upTo + 1).map((at) => inPlain(cells.find((c) => c.c === at), at)).join(" | ");
};

/**
 * The lines of a list read row by row (view/rows.ts: title lines and rows, each cell with its column) in the
 * columns of its heading line, as the screen's view writes them: the columns, and the body of each line written
 * without braces, by key, and the heading line's key. Undefined when the list has no heading line. `heads`: the
 * keys a heading may have (a read from past the top: its title lines only, else a line of values was taken for it).
 */
export function inHeadingColumns(lines: { key: number; cells: { c: number; text: string }[] }[], heads?: Set<number>): { cols: number[]; plain: Map<number, string>; head: number } | undefined {
  const list: List = { area: "", text: "", lines: new Map(lines.map((l) => [l.key, l.cells.map((x) => ({ ...x, ...(/^\[[ x]\]$/.test(x.text) ? { box: true } : {}) }))])) };
  const plan = headingColumns(list, heads);
  if (!plan?.rows || plan.head === undefined) return undefined;
  const plain = new Map<number, string>();
  for (const r of plan.rows) plain.set(r, plainBody(list.lines.get(r) ?? [], plan.cols, plan, r));
  return { cols: plan.cols, plain, head: plan.head };
}

/** A value that is a number, an amount or a date: not a title. */
const NUMBER = /^[-+]?[\d.,/:' ]*\d[\d.,/:' ]*[-%]?$/;

/**
 * The columns most lines of a list share (a table drawn as a list), when at
 * least three lines and four in ten do: those lines are then written without
 * the column of each cell.
 */
function sharedColumns(list: List): string | undefined {
  const count = new Map<string, number>();
  for (const cells of list.lines.values()) {
    const sig = cells.map((x) => x.c).join(",");
    count.set(sig, (count.get(sig) ?? 0) + 1);
  }
  const [sig, n] = [...count].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
  if (!(n >= 3 && n * 10 >= list.lines.size * 4 && sig.includes(","))) return undefined;
  // A column of the heading that no line of the signature fills (FBL5N open items: "Clearing" {42}, live
  // 2026-11-23): taken in, so those lines print an empty cell there and their values stay under their titles.
  const cols = sig.split(",").map(Number);
  const firstRow = Math.min(...[...list.lines].filter(([, c]) => c.map((x) => x.c).join(",") === sig).map(([r]) => r));
  // The heading: the line above the first such line that has the most of their columns; of two with as many, the
  // one with more columns of its own. A line of values above it that lacks a cell (SE16 T001B: "+" with no account)
  // has as many and none of its own: taken for the heading, it left the heading's empty columns out, and every value
  // after them sat one column to the left (bench 2026-12-15, SAP-136).
  let best: number[] = [];
  let most = 2;
  for (const [r, cells] of list.lines) {
    if (r >= firstRow) continue;
    const at = cells.map((x) => x.c);
    const shared = at.filter((c) => cols.includes(c)).length;
    // A title that starts left of its values (an amount, aligned right) is the title of those values, not a column
    // of its own: one whose text runs over the start of a column of the lines.
    const own = cells.filter((x) => !cols.includes(x.c) && !cols.some((c) => c > x.c && c < x.c + Math.max(1, x.text.length))).map((x) => x.c);
    if (shared < most || (shared === most && own.length <= best.length) || shared * 2 < at.length) continue;
    most = shared;
    best = own;
  }
  return best.length ? [...cols, ...best].sort((a, b) => a - b).join(",") : sig;
}

/**
 * Buttons of the screen with one text and ids that differ in one place only
 * (`btn%_SVBELN_%_APP_%-VALU_PUSH`, `btn%_SAUART_%_APP_%-VALU_PUSH`...): one
 * line, the differing part in braces.
 */
function foldRepeatedButtons(lines: string[]): string[] {
  const groups = new Map<string, number[]>();
  lines.forEach((l, i) => {
    if (l.startsWith(" ") || l.startsWith("WINDOW ")) return;
    const [id = "", kind = "", ...rest] = l.split("  ");
    if (kind !== "button" || /btn\[\d+\]$/.test(id)) return;
    const key = rest.join("  ");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)?.push(i);
  });
  const drop = new Set<number>();
  const replace = new Map<number, string>();
  for (const [text, at] of groups) {
    if (at.length < 3) continue;
    const ids = at.map((i) => idOf(lines[i] ?? ""));
    const first = ids[0] ?? "";
    let pre = 0;
    while (pre < first.length && ids.every((x) => x[pre] === first[pre])) pre++;
    let suf = 0;
    while (suf < first.length - pre && ids.every((x) => x.length - suf > pre && x[x.length - 1 - suf] === first[first.length - 1 - suf])) suf++;
    const mids = ids.map((x) => x.slice(pre, x.length - suf));
    if (pre + suf < 4 || mids.some((m) => !m || /[{},]/.test(m)) || new Set(mids).size !== mids.length) continue;
    replace.set(at[0] as number, `${first.slice(0, pre)}{${mids.join(",")}}${first.slice(first.length - suf)}  button  ${text}  (${at.length} buttons: one id per name in braces)`);
    for (const i of at.slice(1)) drop.add(i);
  }
  return lines.flatMap((l, i) => (drop.has(i) ? [] : [replace.get(i) ?? l]));
}

/** Names the columns of a grid that are empty in every row shown, instead of repeating empty cells. */
function foldEmptyColumns(lines: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i] ?? "";
    if (head.startsWith(" ")) {
      out.push(head);
      continue;
    }
    const gridAt = head.indexOf("  grid  ");
    const colsAt = gridAt >= 0 ? head.indexOf("; columns: ", gridAt + 8) : -1;
    if (colsAt < 0) {
      out.push(head);
      continue;
    }
    const headPrefix = head.slice(0, colsAt + 11);
    const cols = head.slice(colsAt + 11).split(" | ");
    const rows: { prefix: string; cells: string[] }[] = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const r = /^( {2}row \d+(?: \((?:selected|total)\))*: )(.*)$/.exec(lines[j] ?? "");
      if (!r) break;
      rows.push({ prefix: r[1] ?? "", cells: (r[2] ?? "").split(" | ") });
    }
    const regular = rows.length > 0 && rows.every((r) => r.cells.length === cols.length);
    const empty = regular ? cols.map((_, c) => rows.every((r) => !r.cells[c])) : [];
    if (empty.filter(Boolean).length < 3) {
      out.push(head);
      continue;
    }
    const keep = cols.map((_, c) => c).filter((c) => !empty[c]);
    // Named with their titles: a column that holds nothing here is still a column of the list.
    const gone = cols.filter((_, c) => empty[c]);
    out.push(`${headPrefix}${keep.map((c) => cols[c]).join(" | ")}; empty in these rows: ${gone.join(" | ")}`);
    for (const r of rows) out.push(`${r.prefix}${keep.map((c) => r.cells[c]).join(" | ")}`);
    i = j - 1;
  }
  return out;
}

/** The columns of a grid a view shows by default; the others are named by id, to be read with "cols". */
export const GRID_COLUMNS = 15;
/** The ids of the columns left out that a grid's line names; more are counted only. */
const NAMED_LEFT_OUT = 80;
/** The columns empty in every row shown that a grid's line names; more are counted, with how to read them. */
export const EMPTY_NAMED = 20;
const emptyCounted = (n: number) => `; ${n} more columns are empty in these rows (sap_look "cols" reads any of them by id or title; full=true names them)`;

/**
 * A grid with more than `max` columns (SE16N on EKPO: 385, each row some 600
 * characters) shows its first `max` columns; its line names the others by
 * id, to be read with sap_look's "cols" (by id or title). `countEmpty`
 * (default true): more than EMPTY_NAMED empty columns counted, not named; the
 * DIAG view (on hold) names them all, as before.
 */
export function foldWideGrids(lines: string[], max: number, countEmpty = true): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i] ?? "";
    if (!head || /^\s/.test(head)) {
      out.push(head);
      continue;
    }
    const gridAt = head.indexOf("  grid  ");
    const colsAt = gridAt > 0 ? head.indexOf("; columns: ", gridAt + 8) : -1;
    if (colsAt < 0) {
      out.push(head);
      continue;
    }
    const headPrefix = head.slice(0, colsAt + 11);
    const tail = head.slice(colsAt + 11);
    const emptyAt = tail.indexOf("; empty in these rows: ");
    const cols = (emptyAt >= 0 ? tail.slice(0, emptyAt) : tail).split(" | ");
    const emptySuffix = emptyAt >= 0 ? tail.slice(emptyAt) : "";
    const rows: { prefix: string; cells: string[] }[] = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const r = /^( {2}row \d+(?: \((?:selected|total)\))*: )(.*)$/.exec(lines[j] ?? "");
      if (!r) break;
      rows.push({ prefix: r[1] ?? "", cells: (r[2] ?? "").split(" | ") });
    }
    const emptyNames = emptySuffix ? emptySuffix.slice("; empty in these rows: ".length).split(" | ") : [];
    const counted = countEmpty && emptyNames.length > EMPTY_NAMED;
    if (cols.length <= max || rows.some((r) => r.cells.length !== cols.length)) {
      out.push(counted ? `${headPrefix}${cols.join(" | ")}${emptyCounted(emptyNames.length)}` : head);
      continue;
    }
    const idsOf = (xs: string[]) => xs.map((c) => c.split("=", 1)[0] ?? c);
    const named = (ids: string[]) => (ids.length > NAMED_LEFT_OUT ? `${ids.slice(0, NAMED_LEFT_OUT).join(", ")}, ... (sap_look full=true with the id names all)` : ids.join(", "));
    const ids = idsOf(cols.slice(max));
    // The columns empty in every row shown, by id; more than EMPTY_NAMED counted only (SE16N on LIKP: 199 named on
    // every answer, field test 2026-12-15).
    const empty = idsOf(emptyNames);
    const emptyPart = counted ? emptyCounted(empty.length) : empty.length ? `; ${empty.length} columns empty in these rows: ${named(empty)}` : "";
    out.push(`${headPrefix}${cols.slice(0, max).join(" | ")}; ${ids.length} more columns, read with sap_look id and "cols" (ids or titles): ${named(ids)}${emptyPart}`);
    for (const r of rows) out.push(`${r.prefix}${r.cells.slice(0, max).join(" | ")}`);
    i = j - 1;
  }
  return out;
}

/** The number a row line says ("  row 60: ..."; an editor's "  line 60: ..."), if it says one. */
const rowNumber = (l: string | undefined): number | undefined => {
  const m = /^ {2}(?:row|line) (\d+)\b/.exec(l ?? "");
  return m ? Number(m[1]) : undefined;
};

/**
 * Cuts the rows of a control longer than ROW_CAP to STUB_ROWS, then the row lines of the longest controls
 * until the view fits `maxChars`. A reader's own line for rows it did not read gets the exact call too.
 */
function fit(given: string[], maxChars: number): string[] {
  if (!maxChars) return given;
  interface Block {
    head: number;
    rows: number[];
  }
  const blocksOf = (lines: string[]) => {
    const blocks: Block[] = [];
    let current: Block | undefined;
    lines.forEach((l, i) => {
      if (l.startsWith("  ") && current && !l.startsWith("  (") && !l.startsWith("  ...")) current.rows.push(i);
      else if (!l.startsWith(" ")) {
        current = { head: i, rows: [] };
        blocks.push(current);
      }
    });
    return blocks;
  };
  let lines = given;
  {
    // The reader's stubs name the call that reads what they leave out.
    let head = "";
    lines = lines.map((l) => {
      if (!l.startsWith(" ")) head = idOf(l);
      return l.startsWith("  ... ") ? exactStub(l, head) : l;
    });
    // A control longer than ROW_CAP: its first STUB_ROWS rows.
    const drop = new Set<number>();
    const notes = new Map<number, string>();
    for (const b of blocksOf(lines)) {
      // Numbered rows only (a grid, a table control, a list): a tree keeps its own cap on nodes.
      if (b.rows.length <= ROW_CAP || rowNumber(lines[b.rows[0] as number]) === undefined) continue;
      const gone = b.rows.slice(STUB_ROWS);
      for (const i of gone) drop.add(i);
      const nums = gone.map((i) => rowNumber(lines[i])).filter((n): n is number => n !== undefined);
      notes.set(b.rows[STUB_ROWS - 1] as number, leftOutLine(idOf(lines[b.head] ?? ""), gone.length, nums.length === gone.length ? nums : [], `(more than ${ROW_CAP} rows)`));
    }
    if (drop.size) lines = lines.flatMap((l, i) => (drop.has(i) ? [] : notes.has(i) ? [l, notes.get(i) as string] : [l]));
  }
  const total = lines.reduce((n, l) => n + l.length + 1, 0);
  if (total <= maxChars) return lines;
  const blocks = blocksOf(lines);
  const MIN = 8;
  const long = blocks.filter((b) => b.rows.length > MIN);
  const rowChars = long.reduce((n, b) => n + b.rows.reduce((m, i) => m + (lines[i]?.length ?? 0) + 1, 0), 0);
  if (!rowChars) return lines;
  const ratio = Math.max(0, (maxChars - (total - rowChars)) / rowChars);
  const drop = new Set<number>();
  const notes = new Map<number, string>();
  for (const b of long) {
    const keep = Math.max(MIN, Math.floor(b.rows.length * ratio));
    if (keep >= b.rows.length) continue;
    const gone = b.rows.slice(keep);
    for (const i of gone) drop.add(i);
    const nums = gone.map((i) => rowNumber(lines[i])).filter((n): n is number => n !== undefined);
    notes.set(b.rows[keep - 1] as number, leftOutLine(idOf(lines[b.head] ?? ""), gone.length, nums.length === gone.length ? nums : []));
  }
  return lines.flatMap((l, i) => (drop.has(i) ? [] : notes.has(i) ? [l, notes.get(i) as string] : [l]));
}

/**
 * The header in the one shape of every surface: `TRANSACTION t  PROGRAM p  SCREEN n  SYSTEM SID (client)  USER u`.
 * Web GUI's system line ("ABA (800) vhcalabaci", the server last) keeps the system and client; SAP GUI's view
 * has none, and the session's identity fills it in. Any other first line is left as it is.
 */
export function headerLine(line: string, identity: CompactOptions["identity"] = {}): string {
  const h = /^TRANSACTION (.*?) {2}PROGRAM (.*?) {2}SCREEN (\S*)(?: {2}SYSTEM (.*?))?(?: {2}USER (\S*))?$/.exec(line);
  if (!h) return line;
  const said = /^(\S+?) ?\((\d{3})\)/.exec(h[4] ?? "");
  const sid = identity.system || said?.[1] || (h[4] ?? "").split(" ")[0] || "";
  const client = identity.client || said?.[2] || "";
  const user = identity.user || h[5] || "";
  const system = sid ? `  SYSTEM ${sid}${client ? ` (${client})` : ""}` : "";
  const main = identity.program && identity.screen ? identity : undefined;
  return `TRANSACTION ${h[1]}  PROGRAM ${main?.program ?? h[2]}  SCREEN ${(main?.screen ?? h[3] ?? "").replace(/^0+(?=\d)/, "")}${system}${user ? `  USER ${user}` : ""}`;
}

/** A key as the readers write it after a button's name: "F5", "Shift+F1", "Ctrl+S", "Escape". */
const KEY = String.raw`(?:(?:Ctrl|Shift|Alt)\+)*(?:F\d{1,2}|Enter|Escape|Esc)|(?:(?:Ctrl|Shift|Alt)\+)+[A-Z0-9]`;
/** SAP GUI's tooltips set the key apart with several blanks ("Hold Document   (F5)"): one, as Web GUI writes it. */
const SPACED_KEY = new RegExp(String.raw`\s+\((${KEY})\)(?=\)|$| {2})`, "g");
const KEY_END = new RegExp(String.raw`\s*\((${KEY})\)$`);
/** The reader's notes after a button's name. */
const BUTTON_NOTE = /^\((?:behind (?:">>"|"More")|greyed out\b.*)\)$/;
const wordsOf = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * A button's name as the screen shows it, then its tooltip when that adds words, then its key, as the DIAG
 * view writes it: `Hold: Hold Document (F5)`, `Tree on: Display Templates (Shift+F1)`, `Back (F3)`. `text` is
 * the full view's (`Tree on  (Display Templates (Shift+F1))`, or the tooltip alone when it starts with the
 * text the button shows: `shown`). A shape it does not know is left as it is.
 */
export function buttonName(text: string, shown?: string): string {
  const parts = text.replace(SPACED_KEY, " ($1)").split("  ");
  const notes: string[] = [];
  while (parts.length > 1 && BUTTON_NOTE.test(parts[parts.length - 1] ?? "")) notes.unshift(parts.pop() ?? "");
  const [first = "", tip] = parts;
  if (parts.length > 2 || (tip !== undefined && !/^\(.*\)$/.test(tip))) return text;
  let name = first;
  if (tip !== undefined) {
    const inner = tip.slice(1, -1);
    const base = first.replace(KEY_END, "");
    const key = KEY_END.exec(inner)?.[1] ?? KEY_END.exec(first)?.[1];
    const said = new Set(wordsOf(base));
    const adds = wordsOf(inner.replace(KEY_END, "")).some((w) => !said.has(w));
    name = `${base}${adds ? `: ${inner.replace(KEY_END, "")}` : ""}${key ? ` (${key})` : ""}`;
  } else if (shown && first !== shown && first.startsWith(shown)) {
    const said = new Set(wordsOf(shown));
    if (wordsOf(first.replace(KEY_END, "")).some((w) => !said.has(w))) name = `${shown}: ${first}`;
  }
  return [name, ...notes].join("  ");
}

const parentOf = parentId;
/** A key as SAP GUI and the network reader name it: Web GUI says Escape for F12. */
const keyText = (s: string): string => s.replace(/\(Escape\)$/, "(F12)");

/**
 * The main window's standard toolbar, tab strips and control toolbars of a whole view, one line each (see the
 * head of this file); empty read-only text fields left out. `lines` are full-view lines (ids whole); the lines
 * made here carry handles already, and are listed in `made`.
 */
function foldChrome(lines: string[], short: (id: string) => string, handleOf: (id: string) => string, made: Set<string>, shown: Readonly<Record<string, string>> = {}): string[] {
  interface Group {
    head: string;
    items: string[];
  }
  const groups = new Map<string, Group>();
  const at = new Map<number, Group>();
  const drop = new Set<number>();
  const renamed = new Map<number, string>();
  const add = (i: number, key: string, head: string, item: string) => {
    let g = groups.get(key);
    if (!g) {
      g = { head, items: [] };
      groups.set(key, g);
      at.set(i, g);
    } else drop.add(i);
    g.items.push(item);
  };
  // An empty read-only text field (not a cell): its label, else null.
  const emptyText = (l: string): string | null => {
    const id = idOf(l);
    if (!/^txt[^[]*$/.test(lastSegment(id))) return null;
    const e = /^field {2}(.*?) ?= ""\s+\(read-only\)$/.exec(l.slice(id.length + 2));
    return e ? (e[1] ?? "").trim() : null;
  };
  // The labels of the fields of each window that hold a value or take input: an empty read-only text field
  // with one of them only describes that field. Two blank fields that share a label are fields of their own.
  const labels = new Set<string>();
  let window = "";
  for (const l of lines) {
    if (l.startsWith("WINDOW ")) window = l;
    if (!l.startsWith("wnd[") || emptyText(l) !== null) continue;
    const label = /^\S+ {2}(?:field|dropdown) {2}(.*?) ?= "/.exec(l)?.[1]?.trim();
    if (label) labels.add(`${window}|${label}`);
  }
  window = "";
  lines.forEach((l, i) => {
    if (l.startsWith("WINDOW ")) window = l;
    if (!l.startsWith("wnd[")) return;
    const id = idOf(l);
    const rest = l.slice(id.length + 2);
    const kind = rest.split("  ", 1)[0];
    const text = rest.slice((kind?.length ?? 0) + 2);
    const last = lastSegment(id);
    const parent = parentOf(id);
    // A button of a table cell or a list keeps its line: the row shows its text.
    if (kind === "button" && !/\[\d+,\d+\]$/.test(id) && !/^wnd\[\d+\]\/close$/.test(id)) {
      const greyed = text.includes(GREYED);
      const named = buttonName(text, shown[id]);
      const name = named.replace(GREYED, "").replace(/\s+/g, " ").trim();
      // The standard toolbar of the main window: the buttons SAP offers (a greyed-out one takes no click).
      if (/^wnd\[0\]\/tbar\[0\]\/btn\[\d+\]$/.test(id)) {
        if (greyed) drop.add(i);
        else add(i, `${window}|${parent}`, `${handleOf(parent)}  toolbar  `, keyText(name).replace(/ (\([^()]*\))$/, ` {${short(id)}} $1`).replace(/^([^{]*)$/, `$1 {${short(id)}}`));
        return;
      }
      // A control's toolbar (Web GUI: .../shell/btnX, .../shell/tbar/btn&X): one line, as SAP GUI writes it.
      const owner = /\/tbar$/.test(parent) && /\/shell$/.test(parentOf(parent)) ? parentOf(parent) : /\/shell$/.test(parent) ? parent : "";
      if (owner && /^d?btn[^[]/.test(last)) {
        // A dropdown button (dbtn) opens a menu: `(menu)`, as SAP GUI and DIAG say.
        add(i, `${window}|${owner}`, `${handleOf(owner)}  toolbar  `, `${name.replace(/ {2}\(/, " (")} {${short(id)}}${last.startsWith("dbtn") ? " (menu)" : ""}${greyed ? " (greyed out)" : ""}`);
        return;
      }
      // Greyed out (31 of 64 field-test runs called the lists noise, 2026-12-15): the window's in one line, each by
      // its name and id, for when SAP offers it later (a row selected). Not its key: it takes none now.
      if (greyed) {
        const plain = named.replace(GREYED, "").replace(BEHIND, "").replace(/\s+/g, " ").trim().replace(KEY_END, "");
        add(i, `${window}|greyed`, GREYED_LINE, `${plain} {${short(id)}}`);
        return;
      }
      // Behind the toolbar's "More" (SAP GUI) or ">>" (Web GUI): the window's in one line, with names, ids and keys.
      const behind = BEHIND_NOTE.exec(named)?.[1];
      if (behind) {
        const plain = keyText(named.replace(BEHIND, "").replace(/\s+/g, " ").trim());
        add(i, `${window}|behind ${behind}`, `behind ${behind}: `, plain.replace(/ (\([^()]*\))$/, ` {${short(id)}} $1`).replace(/^([^{]*)$/, `$1 {${short(id)}}`));
        return;
      }
      // Any other button: its name as above, its key as SAP GUI and DIAG name it (a popup's Cancel is F12 too).
      const line = `${id}  button  ${named.replace(/\(Escape\)(?=  \(|$)/, "(F12)")}`;
      if (line !== l) renamed.set(i, line);
    }
    // A tab strip: one line, the open tab marked.
    if (kind === "tab" && /^tabs/.test(lastSegment(parent))) {
      const [name = "", ...notes] = text.split("  ");
      const selected = name.endsWith("(selected)");
      const shown = selected ? name.slice(0, -"(selected)".length).trimEnd() : name;
      add(i, `${window}|${parent}`, `${handleOf(parent)}  tabs  `, `${shown} {${short(id)}}${selected ? " (selected)" : ""}${notes.length ? ` ${notes.join(" ")}` : ""}`);
      return;
    }
    // An empty read-only text field that only describes another (the name next to a key, with no label of its
    // own or the key's) shows nothing; a field of its own (a blank reference) stays. Not a cell of a table or list.
    const label = emptyText(l);
    if (label !== null && (!label || label === "/" || labels.has(`${window}|${label}`))) drop.add(i);
  });
  if (!groups.size && !drop.size && !renamed.size) return lines;
  return lines.flatMap((l, i) => {
    const g = at.get(i);
    if (g) {
      const line = `${g.head}${g.items.join(", ")}`;
      made.add(line);
      return [line];
    }
    return drop.has(i) ? [] : [renamed.get(i) ?? l];
  });
}

/** How a button the screen shows greyed out says so (src/surfaces/sapgui/format.ts, the Web GUI reader). */
const GREYED = "  (greyed out: SAP does not offer it now)";
/** The line of a window's greyed-out buttons (views.ts chromeOf keys on its start). */
export const GREYED_LINE = "greyed out (SAP does not offer these now): ";
/** A button behind the toolbar's "More" (SAP GUI) or ">>" (Web GUI), as the readers note it. */
const BEHIND_NOTE = /  \(behind ("More"|">>")\)/;
const BEHIND = new RegExp(BEHIND_NOTE.source, "g");

export function compact(full: string, options: CompactOptions = {}): string {
  const opt: CompactOptions = { handles: true, chrome: true, repeatedButtons: true, dropdowns: true, lists: true, listColumns: true, emptyColumns: true, shortRows: true, emptyRuns: true, maxChars: DEFAULT_MAX_CHARS, ...options };
  // The view of one control (`screen` given) keeps a viewer whole.
  const all = trimBehindPopups(opt.screen === undefined ? foldSideViewers(full.split("\n")) : full.split("\n"));
  // Handles are made among every control's id, layout containers too: a handle names one control of the screen.
  const ids = (opt.screen === undefined ? all : opt.screen.split("\n")).filter((l) => l.startsWith("wnd[")).map(idOf);
  // Layout containers (a splitter, the GOS container, a picture) hold nothing to read or act on: the full view has them.
  const trimmed = all.filter((l) => !LAYOUT_LINE.test(l));
  const handles = opt.handles ? shortIds(ids) : plainHandles(ids);
  const short = (id: string) => handles.get(id) ?? id;
  if (trimmed.length && opt.chrome) trimmed[0] = headerLine(trimmed[0] ?? "", opt.identity);
  // A toolbar's or a tab strip's own id has no line in the full view: its handle among the screen's ids.
  let owners: Map<string, string> | undefined;
  const handleOf = (id: string) => {
    owners ??= (opt.handles ? shortIds : plainHandles)([...ids, ...new Set(ids.map(parentOf).flatMap((p) => [p, parentOf(p)]))]);
    return handles.get(id) ?? owners.get(id) ?? id;
  };
  const made = new Set<string>();
  // The screen's chrome folded, on a whole view only: the view of one control keeps its lines as they are.
  const lines = opt.screen === undefined && opt.chrome ? foldChrome(trimmed, short, handleOf, made, opt.shown) : trimmed;

  const tables = new Map<string, Table>();
  const tableRows = new Map<string, Cell[]>();
  const lists = new Map<string, List>();
  const out: Out[] = [];
  // Button cells by table and column: a column whose buttons all say the same holds an action, not a value.
  const buttonTexts = new Map<string, Set<string>>();
  for (const l of lines) {
    const g = parseCell(l);
    if (!g || !g.rest.startsWith("button  ")) continue;
    const key = `${g.tbl}|${g.c}`;
    if (!buttonTexts.has(key)) buttonTexts.set(key, new Set());
    buttonTexts.get(key)?.add(g.rest.slice(8));
  }
  for (const l of lines) {
    if (!l.startsWith("wnd[") || made.has(l)) {
      out.push(l);
      continue;
    }
    const id = idOf(l);
    const rest = l.slice(id.length + 2);

    const g = parseCell(l);
    if (g) {
      const tbl = g.tbl;
      const cellRest = g.rest;
      const c = Number(g.c);
      const r = Number(g.r);
      const t = tables.get(tbl);
      const title = t?.titles[c] || g.name;
      // Two columns with one title (a key and its text, both "Country"): each is told apart by its number.
      const col = t && title && t.titles.indexOf(title) !== t.titles.lastIndexOf(title) ? `${title} [col ${c}]` : title;
      let cell: string | null = null;
      let button = false;
      if (cellRest.startsWith("button  ")) {
        button = true;
        cell = (buttonTexts.get(`${tbl}|${c}`)?.size ?? 0) > 1 ? `${col}=${stripTrailingParen(cellRest.slice(8))}` : null;
      } else if (cellRest.startsWith("checkbox") || cellRest.startsWith("radio")) cell = `${col} ${cellRest.includes("[x]") ? "[x]" : "[ ]"}`;
      else if (cellRest.startsWith("label  ")) {
        // A text drawn in a cell (SAP GUI: a GuiLabel): a value like any other.
        const v = cellRest.slice(7).trim();
        cell = v ? `${col}=${v}` : null;
      } else if (cellRest.startsWith("dropdown")) {
        // A dropdown cell: the entry's text, else its key; key and text when another entry has the same text.
        const o = splitOptions(cellRest);
        let s = (o?.before ?? cellRest).trimEnd();
        if (s.endsWith("(edit)")) s = s.slice(0, -6).trimEnd();
        else if (s.endsWith("(read-only)")) s = s.slice(0, -11).trimEnd();
        const q0 = s.indexOf('= "');
        const q1 = q0 >= 0 ? s.indexOf('"', q0 + 3) : -1;
        const key = q1 >= 0 ? s.slice(q0 + 3, q1) : "";
        const text = q1 >= 0 ? s.slice(q1 + 1).trim() || key : "";
        // Without the whole list (a read-only dropdown lists none, nor one not opened yet; a long one is cut) the key is kept:
        // nothing shows that no other entry has the text. An entry is counted as ":text" before ", " or the end.
        const twins = o && !o.list.endsWith(", ...") ? `${o.list}, `.split(`:${text}, `).length - 1 : 2;
        const twice = !!key && text !== key && twins > 1;
        cell = text ? `${col}=${twice ? `${key} ` : ""}${text}` : null;
      } else {
        const q0 = cellRest.indexOf('= "');
        let val = "";
        if (q0 >= 0) {
          const end = Math.max(cellRest.lastIndexOf('"  (edit)'), cellRest.lastIndexOf('"  (read-only)'));
          if (end > q0 + 2) val = cellRest.slice(q0 + 3, end);
        }
        cell = val ? `${col}=${val}` : null;
      }
      // A column off screen: its cells are named in the legend, not drawn.
      const off = t?.off.has(c) === true;
      if (t && !off) {
        let info = t.columns.get(c);
        if (!info) {
          info = { id: `${g.ctl}${g.name}`, ro: new Set(), edit: new Set() };
          t.columns.set(c, info);
        }
        // A checkbox or radio button not marked read-only takes a click: its column takes input, ticked or not.
        if (/\(read-only\)/.test(cellRest)) info.ro.add(r);
        else if (/\(edit\)/.test(cellRest) || /^(?:checkbox|radio)\b/.test(cellRest)) info.edit.add(r);
        // Only a column whose cells all say read-only and empty is counted, not named: any other cell is held.
        if (button || !/\(read-only\)/.test(cellRest) || (cell !== null && !cell.endsWith(" [ ]"))) info.held = true;
      }
      const key = `${tbl}|${r}`;
      let cells = tableRows.get(key);
      if (!cells) {
        cells = [];
        tableRows.set(key, cells);
        out.push({ cells, prefix: opt.shortRows ? `  row ${r}` : `  ${lastSegment(tbl)} row ${r}`, ...(t ? { table: t } : {}), r });
      }
      // A cell the reader wrote twice (a display cell and the label in it: "View=Basic Data 1; View=Basic Data 1"): once.
      // With empty runs folded (the default), an unticked checkbox alone leaves a row empty.
      const unticked = opt.emptyRuns === true && cell !== null && cell.endsWith(" [ ]");
      if (cell && !off && !cells.some((x) => x.c === c && x.text === cell)) cells.push({ c, text: cell, ...(button ? { button } : {}), ...(unticked ? { unticked } : {}) });
      continue;
    }
    if (l.includes("  table  rows ")) {
      const titles = l.includes("columns: ")
        ? (l.split("columns: ")[1] ?? "").split(" | ").map((x) => x.trim())
        : [];
      const h = short(id);
      // A table control counts its rows on the screen: scrolled, its row 0 is further down the table.
      const first = Number(/\(visible [^()]*\bfirst (\d+)\)/.exec(l)?.[1] ?? 0);
      const selected = new Set((/; selected rows ([\d,]+)/.exec(l)?.[1] ?? "").split(",").filter(Boolean).map(Number));
      // The reader's columns on screen ("0-2,20-30", Web GUI): for the legend, not repeated in the line.
      const range = /; columns on screen: ([\d,-]+)/.exec(l)?.[1];
      const onScreen = range ? new Set(range.split(",").flatMap((r) => {
        const [a = 0, b = a] = r.split("-").map(Number);
        return Array.from({ length: Math.max(0, b - a + 1) }, (_, k) => a + k);
      })) : undefined;
      const own = ((l.split("  table  ")[1] ?? "").split("; columns: ", 1)[0] ?? "").replace(/; columns on screen: [\d,-]+/, "");
      // The reader's columns off screen (SAP GUI): left out of the view, named in the legend; a read of rows keeps them.
      const offAt = opt.emptyColumns ? /; off screen: columns ([\d,-]+)/.exec(own) : null;
      const t: Table = {
        id,
        head: `${h}  table  ${offAt ? own.replace(offAt[0], "") : own}`,
        off: new Set((offAt?.[1] ?? "").split(",").filter(Boolean).flatMap((r) => {
          const [a = 0, b = a] = r.split("-").map(Number);
          return Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);
        })),
        handle: h,
        titles,
        selected,
        columns: new Map(),
        first,
        ...(onScreen ? { onScreen } : {}),
      };
      tables.set(id, t);
      out.push({ table: t });
      continue;
    }

    const cell = opt.lists ? LIST_CELL.exec(id)?.groups : undefined;
    if (cell) {
      const area = cell.area ?? "";
      let list = lists.get(area);
      if (!list) {
        // SAP GUI gives a list no line of its own: this one stands for it.
        list = { area, text: "", lines: new Map() };
        lists.set(area, list);
        out.push({ list });
      }
      const r = Number(cell.r);
      let line = list.lines.get(r);
      if (!line) {
        line = [];
        list.lines.set(r, line);
        out.push({ list, r });
      }
      let text = rest.replace(/^label {2}/, "");
      let input: string | undefined;
      const box = rest.startsWith("checkbox  ");
      if (box) text = rest.slice(10).trimEnd();
      else if (rest.startsWith("field  ")) {
        // SAP GUI writes "(edit)  required" for a required field.
        const f = withoutF4(rest.replace(/ {2}required$/, "")).replace(/ {2}required$/, "");
        const q0 = f.indexOf('= "');
        const suffix = f.endsWith('"  (edit)') ? 9 : f.endsWith('"  (read-only)') ? 14 : 0;
        const end = f.length - suffix + 1;
        text = q0 >= 0 && suffix > 0 && end >= q0 + 4 ? f.slice(q0 + 2, end) : rest;
        // A cell that takes input is named by its own id (txt[col,row], not lbl[...]): the one "set" takes.
        if (suffix === 9 && opt.listInputIds !== false) input = short(id);
      }
      line.push({ c: Number(cell.c), text, ...(input ? { id: input } : {}), ...(box ? { box } : {}) });
      continue;
    }
    if (opt.lists && /^wnd\[\d+\]\/usr$/.test(id) && rest.startsWith("list")) {
      // The reader's own line for the list (Web GUI): its cells follow.
      const list: List = { area: id, text: rest.replace(/^list\s*/, ""), lines: new Map() };
      lists.set(id, list);
      out.push({ list });
      continue;
    }

    if (opt.dropdowns && rest.startsWith("dropdown  ")) {
      const m = splitOptions(rest);
      if (m) {
        const n = m.count !== undefined ? m.count : m.list.split(", ").length;
        // The reader cuts a long list with ", ...": only a whole list is written out.
        const whole = !m.list.endsWith(", ...");
        out.push(n <= DROPDOWN_OPTIONS && whole ? `${short(id)}  ${m.before.trimEnd()}  ${n} options: ${m.list}` : `${short(id)}  ${m.before.trimEnd()}  (${n} options)`);
        continue;
      }
    }
    out.push(`${short(id)}  ${rest}`);
  }

  // Columns from the list's heading line (SE16), else those most of its lines share.
  const shared = new Map<List, ListColumns | undefined>();
  for (const l of lists.values()) {
    if (!opt.listColumns) continue;
    const sig = headingColumns(l) ?? sharedColumns(l);
    shared.set(l, typeof sig === "string" ? { cols: sig.split(",").map(Number) } : sig);
  }
  // The line after a table control's rows that says which rows of it are not shown (not in a read of rows: its note says).
  const screenText = opt.screen ?? full;
  const trails = opt.screenRows ? new Map<number, string>() : tableTrails(out, tables, entriesOf(screenText), hasPosition(screenText));
  let text = out.flatMap((x, i): string[] => {
    const trail = trails.get(i);
    return trail === undefined ? line(x, i) : [...line(x, i), trail];
  });
  function line(x: Out, i: number): string[] {
    if (typeof x === "string") return [x];
    if ("table" in x && !("cells" in x)) {
      const t = x.table;
      const l = legend(t, opt.emptyColumns === true && opt.screen === undefined);
      const firstCol = [...t.columns.entries()].sort((a, b) => a[0] - b[0])[0];
      const example = firstCol ? `${firstCol[1].id}[${firstCol[0]},0]` : `${short(t.id)}/<id>[0,0]`;
      // Scrolled, its rows are numbered in the whole table, as actions and "rows" take them; its cell ids count on the screen.
      // No row selector: how a row is chosen where every cell is read-only (a list to choose from). A table that takes
      // input (a checkbox select ticks on SAP GUI, an entry table where a double-click is F2), or one with a column the
      // view holds no cell of (off screen, scrolled out to the side, or Web GUI drawing none of it), says the fact only.
      const known = t.titles.length > 0 && t.titles.every((_, i) => t.columns.has(i)) && !t.off.size && !/; off screen: columns /.test(t.head);
      const entry = !known || [...t.columns.values()].some((c) => c.edit.size > 0);
      const own = t.head.includes(NO_SELECTOR_MARK) && !entry ? t.head.replace(NO_SELECTOR_MARK, NO_SELECTOR_HINT) : t.head;
      const head =
        t.first && !opt.screenRows
          ? `${own}  (rows numbered in the whole table: "row" in actions takes these numbers; a cell id counts rows on the screen: ${example} is row ${t.first})`
          : `${own}  (cell id: <id>[col,row], e.g. ${example}${t.first ? `; row 0 here is row ${t.first} of the table` : ""})`;
      // No cell of the table holds a value or takes input: said, or the "rows N" of its line reads as N rows the view left out.
      // Not "no row is filled": Web GUI draws no cell of a table outside the part of the page in view.
      const rows = out.some((o) => typeof o !== "string" && "cells" in o && o.table === t);
      const none = rows || !/ {2}table {2}rows /.test(t.head) ? [] : [`  (no cell of this table is in the view: its rows on screen are blank lines, or the table is outside the part of the page that is drawn. sap_look with id "${short(t.id)}" reads it on its own.)`];
      return l ? [head, l, ...none] : [head, ...none];
    }
    if ("cells" in x) {
      // The reader names selected rows in the whole table.
      const picked = (o: { table?: Table; r?: number }) => !!o.table && o.r !== undefined && o.table.selected.has(o.table.first + o.r);
      const sel = picked(x) ? " (selected)" : "";
      // The row in the whole table: the number actions take.
      const at = (r: number) => (x.table && !opt.screenRows ? x.table.first + r : r);
      const r0 = x.r ?? 0;
      const label = x.prefix.replace(/row \d+$/, `row ${at(r0)}`);
      if (filled(x.cells) || sel || !opt.emptyRuns) return [`${label}${sel}: ${rowText(x.cells) || "(empty)"}`];
      // Empty rows in a run: one line for the run.
      const prev = out[i - 1];
      if (prev && typeof prev !== "string" && "cells" in prev && !filled(prev.cells) && prev.table === x.table && !picked(prev)) return [];
      let last = x.r ?? 0;
      for (let j = i + 1; j < out.length; j++) {
        const n = out[j];
        if (!n || typeof n === "string" || !("cells" in n) || filled(n.cells) || n.table !== x.table || picked(n)) break;
        last = n.r ?? last;
      }
      if (last <= r0) return [`${label}: (empty)`];
      return [`${x.prefix.replace(/row \d+$/, `rows ${at(r0)} to ${at(last)}`)}: (empty)`];
    }
    const h = short(x.list.area);
    const plan = shared.get(x.list);
    const cols = plan?.cols.join(",");
    // A list that scrolls: its lines below the title rows are numbered in the whole list when the reader says how many title rows it has (Web GUI).
    const scrolls = /\bvisible \d+/.test(x.list.text);
    const below = /\bbelow (\d+) title rows/.exec(x.list.text)?.[1];
    const fixed = scrolls && below !== undefined && !opt.screenRows ? Number(below) : undefined;
    const first = Number(/\bfirst (\d+)/.exec(x.list.text)?.[1] ?? 0);
    // SAP GUI, scrolled down: the driver's count of its title rows. A row below them keeps the number it has with the
    // list at its top, first rows more than its screen row: one numbering for the view, "rows" and "row" (SAP-253).
    const sapTitles = fixed === undefined && first && !opt.screenRows ? sapTitleRows(x.list.text) : undefined;
    if (x.r === undefined) {
      // Only a list with a cell that takes input says so: its braces hold the cell's id ("Test" {txt[0,4]}).
      const inputs = [...x.list.lines.values()].some((cs) => cs.some((c) => c.id)) ? "; a cell that takes input has its id in braces" : "";
      const how = `${cols ? `; rows without braces have their cells in columns ${cols}` : ""}${inputs}`;
      // SAP GUI does not say its title rows: its rows keep the numbers the screen gives them with the list at its top,
      // the numbers "rows" gives them too (view/rows.ts readList). Before, "rows" counted lines below the title rows,
      // and a read of "20-46" after a view that ended at row 20 skipped four lines (SAP-143, ME2L P2P-05).
      const atTop = fixed === undefined && scrolls && !opt.screenRows ? screenList(x.list.text, h, x.list.lines) : undefined;
      const ids =
        fixed !== undefined
          ? `rows numbered in the whole list below its ${fixed} title row${fixed === 1 ? "" : "s"}: "rows" and "row" in actions take these numbers, e.g. {"do":"dblclick","id":"${h}","row":N,"col":<col>}; a cell id counts rows on the screen: row N is ${h}/lbl[col,N${fixed - first >= 0 ? "+" : ""}${fixed - first}] now, col in braces${how}; a checkbox is chk[col,...]`
          : atTop && !first
            ? `rows numbered as the screen shows them with the list at its top: ${AT_TOP_NUMBERS}, e.g. {"do":"dblclick","id":"${h}","row":N}; cell ids: ${h}/lbl[col,row], col in braces${how}; a checkbox is chk[col,row]`
            : atTop && sapTitles !== undefined
              ? `rows numbered as the screen shows them with the list at its top: "rows" and "row" in actions take these numbers, e.g. {"do":"dblclick","id":"${h}","row":N}; a cell id counts rows on the screen: row N is ${h}/lbl[col,N-${first}] now, col in braces${how}; a checkbox is chk[col,...]`
            : atTop
              ? `rows here are screen rows, as cell ids count them: ${h}/lbl[col,row], col in braces${how}; a checkbox is chk[col,row]. "row" in actions takes these numbers, e.g. {"do":"dblclick","id":"${h}","row":N}. The list is scrolled ${first} lines down: "rows" numbers its rows as with the list at its top, where a row here below the title rows is ${first} more`
              : `cell ids: ${h}/lbl[col,row], col in braces${how}; a checkbox is chk[col,row]`;
      return [`${h}  list  ${atTop?.text ?? (listRest(x.list.text, h, fixed, first) || `${x.list.lines.size} rows`)}  (${ids})`];
    }
    const cells = x.list.lines.get(x.r) ?? [];
    // A line whose cells are in some of the shared columns is written without braces too, an empty cell where a
    // column holds nothing: its values stay under their columns (FBL5N open items, no clearing date: 8 values
    // under 9 columns, live 2026-11-23).
    const columns = plan?.cols ?? [];
    const exact = cols !== undefined && cells.map((c) => c.c).join(",") === cols;
    const title = fixed !== undefined && x.r < fixed;
    const most = !title && cells.length > 1 && cells.length * 2 >= columns.length && cells.every((c) => columns.includes(c.c)) && new Set(cells.map((c) => c.c)).size === cells.length;
    // From a heading line: that line and the lines under it whose cells are all in its columns.
    const plain = plan?.rows ? plan.rows.has(x.r) : exact || most;
    const body = plain ? plainBody(cells, columns, plan?.rows ? plan : undefined, x.r) : cells.map((c) => `${c.text} {${c.id ?? c.c}}`).join(" | ");
    if (fixed === undefined) return [`  row ${sapTitles !== undefined && x.r >= sapTitles ? x.r + first : x.r}: ${body}`];
    if (x.r < fixed) return [`  title ${x.r}: ${body}`];
    return [`  row ${first + x.r - fixed}: ${body}`];
  }
  if (opt.repeatedButtons) text = foldRepeatedButtons(text);
  if (opt.emptyColumns) text = foldEmptyColumns(text);
  // A grid shows GRID_COLUMNS columns and names the others; not in a read of rows (view/rows.ts: no empty columns folded there either), which picks its columns with "cols".
  if (opt.emptyColumns) text = foldWideGrids(text, GRID_COLUMNS);
  // How the user writes numbers, once, under the header: "1.000" is a thousand with a decimal comma and one with a point.
  if (opt.numbers !== false && /^TRANSACTION /.test(text[0] ?? "") && !text.some((l) => l.startsWith("NUMBERS "))) {
    const shown = opt.decimal ? undefined : decimalOf(text.join("\n"));
    const sign = opt.decimal ?? shown?.sign;
    if (sign) text.splice(1, 0, numbersLine(sign, shown?.example));
  }
  return fit(text, opt.maxChars ?? 0).join("\n");
}

/**
 * The lines of one control of a full view: its own line and the lines that
 * belong to it (rows, nodes, cells, the controls of an HTML viewer), under
 * the view's header and the control's window line. A container with no line
 * of its own (a tab strip, a toolbar) gives the lines of its controls.
 * Undefined when the view has neither.
 */
export function controlBlock(full: string, id: string): string | undefined {
  const lines = full.split("\n");
  const at = lines.findIndex((l) => l.startsWith(`${id}  `) || l === id);
  // A classic list has no line of its own in the SAP GUI view: its cells stand for it.
  const isList = /^wnd\[\d+\]\/usr$/.test(id);
  const mine = (l: string) => l.startsWith(`${id}/`) && (!isList || LIST_CELL.test(idOf(l)));
  // A container with no line of its own (a tab strip, a toolbar): the lines of its controls.
  if (at < 0 && !lines.some(mine)) return undefined;
  const out: string[] = [lines[0] ?? ""];
  const windowLine = lines
    .slice(0, at < 0 ? lines.findIndex(mine) : at)
    .reverse()
    .find((l) => l.startsWith("WINDOW "));
  if (windowLine) out.push(windowLine);
  if (at >= 0) {
    out.push(lines[at] ?? "");
    let i = at + 1;
    for (; i < lines.length && ((lines[i] ?? "").startsWith("  ") || mine(lines[i] ?? "")); i++) out.push(lines[i] ?? "");
    // A grid's toolbar is a second line on the same id, after its rows.
    if ((lines[i] ?? "").startsWith(`${id}  toolbar`)) out.push(lines[i] ?? "");
  } else out.push(...lines.filter(mine));
  return out.join("\n");
}
