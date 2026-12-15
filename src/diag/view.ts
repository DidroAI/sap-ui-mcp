/**
 * The text view of a DiagScreen, for an agent.
 *
 * A header line (transaction, program, screen, system, user, mode), the
 * status bar in the form every surface writes it (`sbar  status  E: text`,
 * so the server puts an error, a warning or a termination first and keeps
 * it in an answer of changes only), then per window a WINDOW line, its
 * menus, keys and toolbar, and the screen area: one line per row of the
 * screen, `r<row>` first, the elements of the row from left to right.
 *
 *   label text                      a label
 *   NAME@17="value"                 a read-only field: SAP field name, column, value ("" when empty)
 *   NAME@17=[value]                 a field the user can type in ((required) when it must be filled)
 *   NAME@17=[value] (f4)            a field with a value help (F4)
 *   [x] text NAME@1                 a checkbox, (o) a radio button; (read-only) when it cannot be changed
 *   NAME@17=dropdown [key]          a dropdown: the selected key
 *   <text>{FCODE}@70                a push button and its function code
 *   -- text --                      a group box
 *
 * The main window's command field is an `okcd  command-field` line while
 * no popup is open ({"do":"okcode"} types into it).
 *
 * What SAP shows greyed out is kept and marked "(greyed out)": a push
 * button, a tree node, a top menu; keys and toolbar buttons are listed on a
 * line of their own. A value typed in SAP GUI that SAP has not received yet
 * (the surface marks it, `typed`) shows as `NAME@17=[value] (typed, sent
 * with the next Enter)`.
 *
 * A `fields` line under the header says how fields read, when the view has one.
 *
 * Row and column are character cells from the top left of the window's
 * screen area: what an action needs to place the cursor. Tabs give their
 * function code, a table control its columns (title and SAP field name)
 * and one line per row with the cells that hold something (a column a row
 * line does not name is empty there, or unchecked), a list one line
 * per list row, a grid its columns and rows, a tree its nodes on show, a
 * text editor its text, a toolbar control its buttons, an HTML control its
 * text without the markup. Long row sets are cut with a line that says how
 * many rows are left out.
 *
 * The compact view is in the grammar of SAP GUI scripting and Web GUI
 * (src/core/compact.ts), one control per line, `<id>  <kind>  <label> =
 * "<value>"  (edit|read-only)  required  (f4)`, with scripting's ids
 * (`elementId`): `WINDOW wnd[N]`, `mbar  menubar`, the standard toolbar as
 * `tbar[0]  toolbar  Back {btn[3]} (F3), ...`, application toolbar keys as
 * `btn[N]  button` lines, the other keys on one `keys  keys` line; tables,
 * grids, trees and other controls as the full view writes them. It says of a
 * window behind a popup only its WINDOW line and that it is blocked: actions
 * go to the popup until it closes.
 *
 * Left out, and in the model: read-only fields with no content and no SAP name, hidden
 * elements, tooltips of fields, the entries below the menu bar (`menuView`
 * lists them), what a window behind a popup cannot do (its keys and
 * toolbar).
 */
import type { DiagControl, DiagElement, DiagGridColumn, DiagKey, DiagList, DiagMenuEntry, DiagScreen, DiagStatus, DiagTable, DiagTabstrip, DiagWindow } from "./screen.js";
import { keyName } from "./text.js";
import { foldWideGrids, GRID_COLUMNS, trimBehindPopups } from "../core/compact.js";
import { lookCall, ROW_CAP, STUB_ROWS, VIEW_BUDGET } from "../core/reads.js";

export interface DiagViewOptions {
  /**
   * A table, list or grid with this many rows or fewer shows them all; a longer one shows `stubRows` (a tree
   * shows 4 times as many nodes). Default: ROW_CAP, then STUB_ROWS when the view would be longer than
   * VIEW_BUDGET characters, as core/compact.ts does for the other classic views.
   */
  maxRows?: number;
  /** The rows a control longer than `maxRows` shows (default `maxRows`). */
  stubRows?: number;
  /** Menus, function keys and toolbar (default true). */
  chrome?: boolean;
  /**
   * The compact view (default false): a grid's columns by one title, its empty columns by id only; a table
   * control's open columns right of the edge by title only; no keys every screen has, none on SAP Easy
   * Access, the first 12 of the others, no greyed out keys; a window behind a popup by its title only; a
   * multiple selection button by its place, without its generated function code; a selection screen's texts
   * as plain text; an icon's quick info as text; an HTML page's first 400 characters; no picture. The full
   * view and a look by id keep all of it.
   */
  compact?: boolean;
}

const one = (s: string): string => s.replace(/\s*\n\s*/g, " ").trim();
const quote = (s: string): string => `"${one(s).replace(/"/g, '\\"')}"`;

/** An icon with a quick info, "@5D\\QRelease possible@": its text. A bare icon code stays. */
const iconText = (s: string): string => s.replace(/@[0-9A-Z]{2}\\Q([^@]*)@/g, "$1");

/** Function keys every screen has (Help, Possible Entries, Find, Find Next, Print, New GUI Window, the page keys) and the unnamed ones. */
const GENERIC_VKEYS = new Set([1, 4, 71, 74, 80, 81, 82, 83, 84, 86]);
const genericKey = (k: DiagKey): boolean => GENERIC_VKEYS.has(k.vkey) || k.vkey > 86;

/** The most function keys the compact view lists (the others: `sap_look` full). */
const KEYS_SHOWN = 12;

/** A selection screen's multiple selection button (%_SAUART_%_APP_%-VALU_PUSH, function code %000 or longer). */
const multipleSelection = (e: DiagElement): boolean => e.kind === "button" && (e.fcode ?? "").startsWith("%") && (/_%_APP_%-VALU_PUSH$/.test(e.name) || one(e.text || e.tooltip || "") === "Multiple selection");

/** A selection screen's text of a parameter or a select option (%_SAUART_%_APP_%-TEXT): a label. */
const selectionText = (e: DiagElement): boolean => e.kind === "field" && !e.input && e.name.startsWith("%_") && /_%_APP_%-/.test(e.name);

/** What marks something SAP shows greyed out: it takes no click on this screen. */
export const GREYED = "(greyed out)";
/** How a button line of the compact view says SAP greys it out: the words of the other surfaces (sapgui/format.ts). */
const GREYED_BUTTON = "  (greyed out: SAP does not offer it now)";
/** What marks a field SAP gives a value help (F4) to: {"do":"f4"} opens it. */
export const F4 = "(f4)";
/** What marks a value typed in SAP GUI that SAP has not received yet. */
export const TYPED = "(typed, sent with the next Enter)";

/**
 * The status bar line: `sbar  status  E: text  (V1 302)`, the form the
 * scripting and Web GUI views write, which the server reads (statusTop,
 * withStatus) and record/screen.ts parses. A termination (A) or exit (X)
 * message is marked: SAP ends the transaction.
 */
export function statusLine(m: DiagStatus): string {
  const mark = m.type === "A" ? "  (termination message: SAP ends the transaction when it is confirmed, and unsaved input is lost)" : m.type === "X" ? "  (exit message: SAP ended the transaction with a runtime error, and unsaved input is lost)" : "";
  return `sbar  status  ${m.type ? `${m.type}: ` : ""}${one(m.text)}${m.id ? `  (${m.id} ${m.number ?? ""})`.replace(/ \)$/, ")") : ""}${mark}`;
}

function elementText(e: DiagElement, compact = false): string {
  const at = `@${e.col}`;
  if (compact && selectionText(e)) return one(e.text);
  switch (e.kind) {
    case "label":
      return one(e.text || e.tooltip || "");
    case "group":
      return e.text ? `-- ${one(e.text)} --` : "";
    case "button":
      // Compact: a selection screen's multiple selection button by its place (@row,col names it), without its
      // generated function code (%00212000001154945 on COOIS).
      if (compact && multipleSelection(e)) return `<${one(e.text || e.tooltip || "Multiple selection")}>${at}${e.input ? "" : ` ${GREYED}`}`;
      // A push button that takes no input is one SAP greys out.
      return `<${one(e.text || e.tooltip || e.name)}>${e.fcode ? `{${e.fcode}}` : ""}${at}${e.input ? "" : ` ${GREYED}`}`;
    case "checkbox":
    case "radio": {
      const box = e.kind === "checkbox" ? `[${e.checked ? "x" : " "}]` : `(${e.checked ? "o" : " "})`;
      return `${box} ${one(e.text || e.label || "")} ${e.name}${at}${e.input ? "" : " (read-only)"}${e.typed ? " (ticked, sent with the next Enter)" : ""}`;
    }
    case "dropdown":
      return `${e.name}${at}=dropdown ${e.input ? `[${e.key ?? ""}]` : quote(e.key ?? "")}${e.typed ? ` ${TYPED}` : ""}`;
    case "field":
      // An empty read-only field with a SAP name is kept (`NAME@17=""`): a check can say it is empty.
      if (!e.input && !e.text) return e.name ? `${e.name}${at}=""${e.valueHelp ? ` ${F4}` : ""}` : "";
      return `${e.name}${at}=${e.input ? `[${one(e.text)}]` : quote(e.text)}${e.valueHelp ? ` ${F4}` : ""}${e.typed ? ` ${TYPED}` : e.required ? " (required)" : ""}`;
    default:
      return e.text ? `${e.name}${at} ${one(e.text)}` : "";
  }
}

function keyText(k: DiagKey): string {
  const text = k.text && k.tooltip && k.tooltip !== k.text ? `${k.text}: ${k.tooltip}` : k.text || k.tooltip;
  return `${one(text)} (${k.key})`;
}

function tabLine(t: DiagTabstrip): string {
  return `r${t.row}  tabs ${t.name}: ${t.tabs.map((tab) => `${one(tab.text || tab.tooltip || tab.id)}${tab.active ? " (selected)" : ""} {${tab.fcode || tab.id}}`).join(" | ")}`;
}

/** The most titles of columns right of a table control's edge the compact view names. */
const MAX_EDGE_TITLES = 40;

/** How many of `n` rows a control shows: all up to `max`, else `stub`. */
const shownOf = (n: number, max: number, stub: number) => (n <= max ? n : Math.min(stub, max));

function tableLines(t: DiagTable, maxRows: number, compact = false, stubRows = maxRows, w?: DiagWindow): string[] {
  const columns = [...t.columns].sort((a, b) => a.position - b.position);
  // A column is named as the head shows it: its title, else its tooltip (an icon's quick info).
  const shown = (c: DiagTable["columns"][number]) => one(c.title || c.tooltip || "");
  const count = new Map<string, number>();
  for (const c of columns) count.set(shown(c), (count.get(shown(c)) ?? 0) + 1);
  const filled = t.rows.filter((r) => !r.empty || r.cells.some((c) => c.typed));
  // With rows on show, the head lists the columns that hold something in them or take input there (VA03's item
  // table has 109 columns, most empty and read-only); the others are counted. Without, every column, to type into.
  const holds = (i: number) => filled.some((r) => {
    const c = r.cells[i];
    return !!c && !c.hidden && (!!c.text || !!c.checked || !!c.typed);
  });
  // A column open for input in a row on show is named too, empty or not: it is where a row is filled in.
  const open = (i: number) => t.rows.some((r) => {
    const c = r.cells[i];
    return !!c && !c.hidden && c.input && c.kind !== "button";
  });
  // Compact: right of what SAP GUI shows, a column open for input and empty is named by its title only (an action takes it).
  const edge = (c: DiagTable["columns"][number]) => compact && !c.visible && !holds(c.index) && open(c.index);
  const listed = (filled.length ? columns.filter((c) => holds(c.index) || open(c.index)) : columns).filter((c) => !edge(c));
  const edged = columns.filter(edge);
  const rest = columns.length - listed.length - edged.length;
  // A cell is named by its column's text in the head; by the SAP name too when another column the head lists shows
  // the same text, or none. Only listed columns have cells on show, so a reader of the head can tell which it is.
  const inHead = new Map<string, number>();
  for (const c of listed) inHead.set(shown(c), (inHead.get(shown(c)) ?? 0) + 1);
  const handle = (i: number): string => {
    const c = t.columns[i];
    if (!c) return String(i);
    const text = shown(c);
    return text && inHead.get(text) === 1 ? text : `${text}(${c.name})`;
  };
  const edgeTitle = (c: DiagTable["columns"][number]) => {
    const title = shown(c);
    return title && count.get(title) === 1 ? title : `${title} ${c.name}`.trim();
  };
  const edgeText = edged.length ? ` | right of the edge, open: ${edged.slice(0, MAX_EDGE_TITLES).map(edgeTitle).join(", ")}${edged.length > MAX_EDGE_TITLES ? `, and ${edged.length - MAX_EDGE_TITLES} more (sap_look with the table's id names every column)` : ""}` : "";
  const cols = `${columns.length} columns: ${listed.map((c) => `${shown(c)} ${c.name}`.trim()).join(" | ")}${edgeText}${rest ? ` | (${rest} more, empty and read-only in the rows on show)` : ""}`;
  // Compact: `<id>  table  ...`, the grammar of the other surfaces, by scripting's id (the table's name names it too).
  const out = [compact ? `${tableScriptId(t, w)}  table  rows ${t.totalRows ?? t.rows.length} (${filled.length} with data on show)${t.title ? ` ${quote(t.title)}` : ""}, ${cols}` : `r${t.row}  table ${t.name}${t.title ? ` ${quote(t.title)}` : ""}  ${t.totalRows ?? t.rows.length} rows (${filled.length} with data on show), ${cols}`];
  const upTo = shownOf(filled.length, maxRows, stubRows);
  for (const r of filled.slice(0, upTo)) {
    const cells: string[] = [];
    for (const c of columns) {
      const cell = r.cells[c.index];
      if (!cell || cell.hidden) continue;
      if (cell.kind === "checkbox" || cell.kind === "radio") {
        if (cell.checked || cell.typed) cells.push(`${handle(c.index)}=[${cell.checked ? "x" : " "}]${cell.typed ? " (ticked, sent with the next Enter)" : ""}`);
      } else if (cell.kind === "button" && !cell.text) continue;
      else if (cell.kind === "button" || cell.kind === "other") cells.push(`${handle(c.index)}=<${one(cell.text)}>${cell.kind === "other" ? " (element this reader cannot classify)" : ""}`);
      else if (cell.text || cell.typed) cells.push(`${handle(c.index)}=${cell.input ? `[${one(cell.text)}]` : one(cell.text)}${cell.typed ? ` ${TYPED}` : ""}`);
    }
    out.push(`  row ${r.index} r${r.row}: ${cells.join("; ")}`);
  }
  if (filled.length > upTo) out.push(`  ... ${filled.length - upTo} more rows: ${lookCall(compact ? tableScriptId(t, w) : t.name, filled[upTo]?.index ?? upTo, filled.at(-1)?.index ?? filled.length - 1)} reads them`);
  const empty = t.rows.filter((r) => !filled.includes(r));
  if (empty.length) out.push(`  (${empty.length} empty ${empty.length === 1 ? "row" : "rows"} below, from r${empty[0]?.row}${empty.some((r) => r.cells.some((c) => c.input && !c.hidden)) ? ", open for input" : ""})`);
  return out;
}

function listLines(list: DiagList, maxRows: number, stubRows = maxRows): string[] {
  const rows = [...list.rows].sort((a, b) => a.row - b.row);
  // Rows that share their columns (a table drawn as a list) are written without the column of each cell.
  const count = new Map<string, number>();
  for (const r of rows) {
    const sig = r.cells.map((c) => c.col).join(",");
    count.set(sig, (count.get(sig) ?? 0) + 1);
  }
  const [shared, n] = [...count].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
  const regular = n >= 3 && n * 10 >= rows.length * 4 && shared.includes(",") ? shared : undefined;
  const from = list.firstRow ? ` from line ${list.firstRow}` : "";
  const total = list.totalRows !== undefined && list.totalRows > rows.length ? `${list.totalRows} rows, ${rows.length} on show${from}` : `${rows.length} rows`;
  const out = [`list  ${total}${regular ? `; columns at ${regular.split(",").map((c) => `c${c}`).join(" ")}` : ""}`];
  const upTo = shownOf(rows.length, maxRows, stubRows);
  for (const r of rows.slice(0, upTo)) {
    const sig = r.cells.map((c) => c.col).join(",");
    const cell = (text: string, tip?: string) => one(text || tip || "");
    out.push(`r${r.row}  ${r.cells.map((c) => (sig === regular ? cell(c.text, c.tooltip) : `${cell(c.text, c.tooltip)}@${c.col}`)).join(" | ")}`);
  }
  if (rows.length > upTo) out.push(`  ... ${rows.length - upTo} more rows on show: sap_look {"id":"list"} shows them all`);
  return out;
}

/**
 * A node's texts. In a column tree whose items are named "C <n>" (MMBE's stock overview: "C          1" is the
 * first column after the hierarchy), each value goes with its column's heading: "Full | Unrestricted use=312,000 |
 * Reserved=100,000". Otherwise the distinct texts.
 */
function treeTexts(n: { text: string; items: Record<string, string> }, headers: string[]): string {
  const entries = Object.entries(n.items);
  const numbered = headers.length > 1 && entries.length > 1 && entries.every(([k]) => k.startsWith("&") || /^C\s*\d+$/.test(k));
  if (!numbered) return [...new Set([n.text, ...entries.map(([, v]) => v)].map(one).filter(Boolean))].join(" | ");
  const parts = [one(n.text)];
  for (const [k, v] of entries) {
    const i = /^C\s*(\d+)$/.exec(k);
    if (!i || !one(v)) continue;
    const head = headers[Number(i[1])];
    parts.push(head ? `${one(head)}=${one(v)}` : one(v));
  }
  return parts.filter(Boolean).join(" | ");
}

/** The most characters of an HTML page's text the compact view shows. */
const HTML_COMPACT = 400;

/** The most nodes of a tree shown whole, closed folders included. */
const WHOLE_TREE = 40;

/** A grid or tree of which nothing was read: no column and no row, no node. */
export const emptyControl = (c: DiagControl): boolean => (c.kind === "tree" && !c.tree?.nodes.length) || (c.kind === "grid" && !c.grid?.columns.length && !c.grid?.rows.length);

/**
 * The id the compact view writes for a custom control, as SAP GUI scripting names it: `cntl<CONTAINER>/shell`; the
 * value help's hit list `value-help`, a control without a container `shell N`. Each names it for actions and reads.
 */
export const controlScriptId = (c: DiagControl): string => (c.container ? `cntl${c.container}/shell` : c.dynpro ? "value-help" : `shell ${c.id}`);

/** The id the compact view writes for a table control, as SAP GUI scripting names it: `tbl<program><name>`. */
export const tableScriptId = (t: DiagTable, w?: DiagWindow): string => `tbl${t.program || w?.program || ""}${t.name}`;

function controlLines(c: DiagControl, maxRows: number, compact = false, stubRows = maxRows): string[] {
  const where = `${c.area ? `r${c.area.row}  ` : ""}`;
  const id = `${c.container ?? (c.dynpro ? "value-help" : "")} (shell ${c.id})`.trim();
  // The head of the control's line. Compact: `<id>  <kind>  `, the grammar of the other surfaces; full: `r<row>  <kind> <id>  `.
  const head = (kind: string) => (compact ? `${controlScriptId(c)}  ${kind}  ` : `${where}${kind} ${id}  `);
  // A grid or tree with nothing read: its content came in a way this reader does not know (VA03's document flow).
  if (emptyControl(c)) return [`${head(c.kind)}(its content is not read: sap_screenshot shows it)`];
  if (c.grid) {
    const g = c.grid;
    // The grid as an action names it: its container, else its shell number; in the compact view, as the view writes it.
    const name = compact ? controlScriptId(c) : c.container || (c.dynpro ? "value-help" : `shell ${c.id}`);
    const shown = g.rows.slice(0, shownOf(Math.max(g.rows.length, g.totalRows), maxRows, stubRows));
    // Compact: a column empty in every row on show is named by its id only, after the others, and left out of the rows.
    const empty = new Set(compact && shown.length ? g.columns.map((_, i) => i).filter((i) => shown.every((r) => !one(r.cells[i] ?? ""))) : []);
    const kept = g.columns.map((col, i) => ({ col, i })).filter(({ i }) => !empty.has(i));
    const titles = (col: DiagGridColumn) => (compact ? one(col.title || col.titles[0] || "") : [col.title, ...col.titles.filter((t) => t !== col.title)].map(one).join(" / "));
    const emptyText = empty.size ? (compact ? `; empty in these rows: ${[...empty].map((i) => g.columns[i]?.name).join(" | ")}` : `; empty in the rows on show: ${[...empty].map((i) => g.columns[i]?.name).join(", ")}`) : "";
    const columns = kept.map(({ col }) => `${col.name}=${titles(col)}`).join(" | ");
    const out = [compact ? `${head("grid")}${g.totalRows} rows; columns: ${columns}${emptyText}` : `${where}grid ${id}  ${g.totalRows} rows, ${g.columns.length} columns: ${columns}${emptyText}`];
    const text = (s: string) => (compact ? iconText(one(s)) : one(s));
    for (const r of shown) out.push(`  row ${r.index}: ${kept.map(({ i }) => text(r.cells[i] ?? "")).join(" | ")}`);
    const first = shown[0]?.index ?? 0;
    // Rows read by range (sap_look with rows): which rows they are.
    if (first > 0) out.push(`  (rows ${first} to ${shown[shown.length - 1]?.index ?? first} of ${g.totalRows})`);
    else {
      const rest = g.totalRows - shown.length;
      const next = (shown.at(-1)?.index ?? -1) + 1;
      if (rest > 0) out.push(`  ... ${rest} more rows${g.rows.length < g.totalRows ? ` (${g.rows.length} sent so far)` : ""}: ${lookCall(name, next, g.totalRows - 1)} reads them${rest > 200 ? " (200 at a time)" : ""}`);
    }
    return out;
  }
  if (c.tree) {
    const shown: typeof c.tree.nodes = [];
    const open = new Map<string, boolean>([["", true]]);
    for (const n of c.tree.nodes) {
      const visible = (open.get(n.parent) ?? false) && !n.hidden;
      open.set(n.key, visible && n.expanded);
      if (visible) shown.push(n);
    }
    const out = [`${head("tree")}${shown.length} nodes ${compact ? "shown" : "on show"}${c.tree.headers.length ? `; columns: ${c.tree.headers.map(one).join(" | ")}` : ""}`];
    // SAP often sends the nodes of closed folders too (MMBE's stock levels): a small tree is shown whole, those
    // marked. A large one (the SAP menu) only as it is on show.
    const budget = stubRows * 4;
    const whole = c.tree.nodes.length <= Math.min(budget, WHOLE_TREE);
    const on = new Set(shown);
    for (const n of (whole ? c.tree.nodes : shown).slice(0, budget)) {
      if (n.hidden) continue;
      const texts = treeTexts(n, c.tree.headers);
      // Keys are written without SAP's leading blanks ("          1" is {1}); the actions take them either way.
      out.push(`  ${"  ".repeat(n.depth)}${n.folder ? (n.expanded ? "[-] " : "[+] ") : ""}${texts || "(no text)"}${n.key === c.tree.selected ? " (selected)" : ""}${n.disabled ? ` ${GREYED}` : ""}${on.has(n) ? "" : " (in a closed folder)"}  {${n.key.trim()}}`);
    }
    if (shown.length > budget) out.push(`  ... ${shown.length - budget} more nodes on show`);
    const closed = c.tree.nodes.length - shown.length;
    if (closed > 0 && !whole) out.push(`  (${closed} more nodes in closed folders)`);
    return out;
  }
  if (c.kind === "text") return [compact ? `${head("text-editor")}${quote(c.text ?? "")}${c.readOnly ? "  (read-only)" : ""}` : `${where}text-editor ${id}${c.readOnly ? " (read-only)" : ""}  ${quote(c.text ?? "")}`];
  if (c.kind === "container" || c.kind === "splitter") return [];
  if (c.buttons) {
    // A toolbar control: its buttons by text (the quick info when it has none). Read only: no action presses them.
    const shown = c.buttons.map((b) => {
      const text = one(b.text || b.tooltip || b.fcode);
      const tip = !compact && b.text && b.tooltip && b.tooltip !== b.text ? `: ${one(b.tooltip)}` : "";
      return `${b.checked ? "[x] " : ""}${text}${tip}${b.menu ? " (menu)" : ""}${b.enabled ? "" : ` ${GREYED}`}`;
    });
    return shown.length ? [compact ? `${head("toolbar")}${shown.join(" | ")}  (read only)` : `${where}toolbar ${id}: ${shown.join(" | ")}  (read only)`] : [];
  }
  if (c.kind === "html") {
    // The text the page shows; nothing when it shows none (an empty header).
    const text = one(c.text ?? "");
    if (!text) return [];
    const shown = compact && text.length > HTML_COMPACT ? text.slice(0, HTML_COMPACT) : text;
    const more = shown.length < text.length ? `  (${text.length - shown.length} characters more: sap_look full=true shows them)` : "";
    return [`${head("html")}${quote(shown)}${more}`];
  }
  // A picture (a logo) in the compact view says nothing; another control says that its content is not read.
  if (c.kind === "picture") return compact ? [] : [`${where}control ${id}  ${c.type}`];
  return [`${head("control")}${c.type}  (its content is not read: sap_screenshot shows it)`];
}

function windowLines(w: DiagWindow, top: boolean, o: Required<DiagViewOptions>): string[] {
  const place = w.position ? `  at r${w.position.row} c${w.position.col}` : "";
  const out = [`WINDOW ${w.index}${w.modal ? " popup" : ""}  ${quote(w.title)}${w.index > 0 ? `  ${w.program} ${w.dynpro}` : ""}${place}  area ${w.size.rows}x${w.size.cols}`];
  // The main window's command field, as the other surfaces name it: {"do":"okcode"} types into it. A popup has none.
  if (o.chrome && top && w.index === 0) out.push("okcd  command-field");
  if (o.chrome) {
    if (w.menus.length) out.push(`menu: ${w.menus.map((m) => `${one(m.text)}${m.enabled ? "" : ` ${GREYED}`}`).join(" | ")}${w.index === 0 ? '  (every entry: sap_look with id "mbar")' : ""}`);
    // SAP Easy Access: the command field is what is used there, not its keys.
    if (top && o.compact && w.program === "SAPLSMTR_NAVIGATION" && w.index === 0) {
      // nothing
    } else if (top) {
      // A key that is also a toolbar button is written once, with the button's text.
      const toolbar = w.toolbar.filter((k) => k.enabled);
      const onToolbar = new Set(toolbar.map((k) => k.vkey));
      const keys = w.keys.filter((k) => k.enabled && !onToolbar.has(k.vkey) && !(o.compact && genericKey(k)));
      // Compact: the first keys only (by key number: F-keys first, Ctrl+Shift last); every key is still pressed by key or text.
      const shown = o.compact && keys.length > KEYS_SHOWN ? keys.slice(0, KEYS_SHOWN) : keys;
      if (shown.length) out.push(`keys: ${shown.map(keyText).join(" | ")}`);
      if (shown.length < keys.length) out.push(`(${keys.length - shown.length} more keys: sap_look full=true lists them)`);
      if (toolbar.length) out.push(`toolbar: ${toolbar.map(keyText).join(" | ")}`);
      // Greyed out: on the screen, and taking no click. Said, so that "not here" and "not now" differ; in the full view
      // only (pressing one is refused with that reason).
      const offered = new Set([...toolbar, ...keys].map((k) => k.vkey));
      const grey = o.compact ? [] : [...w.toolbar, ...w.keys].filter((k, i, all) => !k.enabled && !offered.has(k.vkey) && (k.text || k.tooltip) && all.findIndex((x) => x.vkey === k.vkey) === i);
      if (grey.length) out.push(`greyed out (SAP does not offer it on this screen): ${grey.map(keyText).join(" | ")}`);
    } else out.push("(behind the popup: its keys and toolbar are left out)");
  }
  // Everything of the screen area by row; within a row, the plain elements first.
  const blocks: { row: number; order: number; lines: string[] }[] = [];
  const rows = new Map<string, DiagElement[]>();
  for (const e of w.elements) {
    if (e.hidden) continue;
    const key = `${e.row}${e.scrolledOut ? " (scrolled out of view)" : ""}`;
    const row = rows.get(key) ?? [];
    rows.set(key, row);
    row.push(e);
  }
  for (const [key, elements] of rows) {
    const parts = elements
      .sort((a, b) => a.col - b.col)
      .map((e) => elementText(e, o.compact))
      .filter(Boolean);
    if (parts.length) blocks.push({ row: elements[0]?.row ?? 0, order: key.includes(" ") ? 4 : 0, lines: [`r${key}  ${parts.join("  ")}`] });
  }
  for (const t of w.tabstrips) blocks.push({ row: t.row, order: 1, lines: [tabLine(t)] });
  for (const t of w.tables) blocks.push({ row: t.row, order: 2, lines: tableLines(t, o.maxRows, o.compact, o.stubRows) });
  for (const c of w.controls) {
    const lines = controlLines(c, o.maxRows, o.compact, o.stubRows);
    if (lines.length) blocks.push({ row: c.area?.row ?? Number.MAX_SAFE_INTEGER, order: 3, lines });
  }
  blocks.sort((a, b) => a.row - b.row || a.order - b.order);
  for (const b of blocks) out.push(...b.lines);
  if (w.list?.rows.length) out.push(...listLines(w.list, o.maxRows, o.stubRows));
  if (w.focus) out.push(`cursor: r${w.focus.row} c${w.focus.col}${w.focus.name ? ` ${w.focus.name}` : ""}`);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The compact view: the line grammar of SAP GUI scripting and Web GUI (src/core/compact.ts), one control per line.

/** The scripting type prefix of an element's id, as SAP GUI scripting names its kind. */
const PREFIX: Partial<Record<DiagElement["kind"], string>> = { checkbox: "chk", radio: "rad", button: "btn", dropdown: "cmb", group: "box", label: "lbl" };

/** A text with a letter in it: a label, not "/" or "-". */
const worded = (s: string | undefined): boolean => !!s && /\p{L}/u.test(s);

/** An icon code SAP puts in a text: "@5D@", or with its quick info "@5D\\QRelease possible@". */
const ICON = /@[0-9A-Z]{2}(?:\\Q([^@]*))?@/g;
/** A text with each icon code as its quick info (a bare code is left out). */
const iconFree = (s: string): string => one(s.replace(ICON, (_, info?: string) => info ?? "").replace(/\s+/g, " "));
/** A text that is an icon code alone, with its quick info: the quick info. */
const iconOnly = (s: string): string | undefined => {
  const m = /^@[0-9A-Z]{2}(?:\\Q([^@]*))?@$/.exec(s.trim());
  return m ? (m[1] ?? "") : undefined;
};

/** A dropdown's key as SAP GUI shows it: a key that is the list's internal id (`RM08M-VORGANGSAPLMR1M=DUMMY`) is none. */
const dropdownKey = (e: DiagElement): string => {
  const key = one(e.key ?? e.text ?? "");
  return e.name && key.length > e.name.length && key.startsWith(e.name) && key.includes("=") ? "" : key;
};

/**
 * The id the compact view writes for an element, as SAP GUI scripting names it: its kind's prefix and its SAP
 * name (`ctxtVBAK-VBELN` for a field with a value help, `txtVBAK-NETWR`, `chkVBAK-AUTLF`, `btnBT_HEAD`); its
 * place `@row,col` when it has no name, or one that another element of the window has too. Every form resolves
 * to the element (src/sapgui-diag findTarget), and so do the names of the full view.
 */
export function elementId(w: DiagWindow, e: DiagElement): string {
  const at = `@${e.row},${e.col}`;
  if (!e.name) return at;
  // As findTarget's lookup counts them: every element of the name, a label only when this is a label too (a name
  // is a label's field's, and a group counts as a field).
  const others = w.elements.filter((x) => x !== e && !x.hidden && x.name === e.name && (e.kind === "label" || x.kind !== "label"));
  if (others.length) return at;
  const prefix = e.kind === "field" ? (e.valueHelp ? "ctxt" : "txt") : PREFIX[e.kind];
  return prefix ? `${prefix}${e.name}` : e.name;
}

/** The id the compact view writes for a tab: scripting's `tabp` and its function code. */
export const tabId = (t: { fcode: string; id: string }): string => `tabp${t.fcode || t.id}`;

/** A key's text as the compact view writes it: `Hold: Hold Document`, without the key (keyText adds it). */
const keyLabel = (k: DiagKey): string => {
  const text = iconFree(k.text);
  const tip = iconFree(k.tooltip);
  if (!text) return tip;
  if (!tip || tip === text) return text;
  const said = new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  return (tip.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).some((x) => !said.has(x)) ? `${text}: ${tip}` : text;
};

/**
 * The main window's standard toolbar, in SAP GUI's order: Save, Back, Exit, Cancel. Print, Find, Find next and the
 * page keys, which every screen has, are left out (Web GUI does not show them either); `sap_look` full lists them.
 */
const STANDARD = [11, 3, 15, 12];
/** Keys the compact view's `keys` line leaves out: Enter, Help, Possible Entries, New GUI window, and the unnamed ones. */
const UNLISTED = new Set([0, 1, 4, 74]);

/** Lines of the window's chrome: menu bar, standard toolbar, command field, application toolbar, other keys. */
function compactChrome(w: DiagWindow, top: boolean): string[] {
  const out: string[] = [];
  // A popup shows no menu bar, and the main window's takes no click behind one.
  if (!top) return out;
  if (w.menus.length && w.index === 0) out.push(`mbar  menubar  ${w.menus.map((m) => `${one(m.text)}${m.enabled ? "" : ` ${GREYED}`}`).join(", ")}  (every entry: sap_look with id "mbar")`);
  // SAP Easy Access: its toolbars as on any screen (SAP menu, Add to favorites, Log Off), not its other keys.
  const easy = w.program === "SAPLSMTR_NAVIGATION" && w.index === 0;
  const unique = (ks: DiagKey[]) => ks.filter((k, i) => ks.findIndex((x) => x.vkey === k.vkey) === i);
  const toolbar = unique(w.toolbar.filter((k) => k.enabled));
  const onToolbar = new Set(toolbar.map((k) => k.vkey));
  const keys = unique(w.keys.filter((k) => k.enabled && !onToolbar.has(k.vkey)));
  // A key's button as scripting names it in its window (`btn[0]` under `WINDOW wnd[1]`): actions go to the window in front.
  const btn = (k: DiagKey) => `btn[${k.vkey}]`;
  // The main window's standard toolbar, one line, the buttons SAP offers: as the other surfaces write it.
  const standard = w.index === 0 ? STANDARD.map((v) => keys.find((k) => k.vkey === v)).filter((k): k is DiagKey => !!k) : [];
  if (standard.length) out.push(`tbar[0]  toolbar  ${standard.map((k) => `${keyLabel(k)} {${btn(k)}} (${k.key})`).join(", ")}`);
  if (w.index === 0) out.push("okcd  command-field");
  // A popup's Continue (Enter) and Cancel (F12), as SAP GUI shows them on its own toolbar: first and last.
  const own = w.index ? [0, 12].map((v) => keys.find((k) => k.vkey === v && (k.text || k.tooltip))).filter((k): k is DiagKey => !!k) : [];
  const button = (k: DiagKey) => `${btn(k)}  button  ${`${keyLabel(k)} (${k.key})`.trim()}`;
  for (const k of [...own.filter((k) => k.vkey === 0), ...toolbar, ...own.filter((k) => k.vkey !== 0)]) out.push(button(k));
  if (easy) return out;
  // Function keys without a button: one line, the first KEYS_SHOWN by key number (every key is still pressed by key or text).
  const listed = new Set([...standard, ...own].map((k) => k.vkey));
  const rest = keys.filter((k) => !listed.has(k.vkey) && !UNLISTED.has(k.vkey) && !genericKey(k) && (k.text || k.tooltip));
  // The first KEYS_SHOWN keys in all, the standard toolbar's and a popup's own buttons counted.
  const shown = rest.slice(0, Math.max(0, KEYS_SHOWN - listed.size));
  if (shown.length) out.push(`keys  keys  ${shown.map((k) => `${keyLabel(k)} (${k.key})`).join(", ")}${rest.length > shown.length ? `  (${rest.length - shown.length} more: sap_look full=true lists them)` : ""}`);
  return out;
}

/**
 * The compact view of one window: `<id>  <kind>  <label> = "<value>"  (edit|read-only)  required  (f4)`, one
 * element per line in the order of the screen (by row, then column), as SAP GUI scripting and Web GUI write
 * it; tab strips one line each; table controls, grids, trees and other controls as the full view writes them.
 */
function compactWindowLines(w: DiagWindow, top: boolean, o: Required<DiagViewOptions>, behind = false): string[] {
  const out = [`WINDOW wnd[${w.index}]  ${quote(w.title)}`];
  if (o.chrome) out.push(...compactChrome(w, top));
  const shown = w.elements.filter((e) => !e.hidden).sort((a, b) => a.row - b.row || a.col - b.col);
  // The elements of each row (a part scrolled out of view is a row of its own), left to right.
  const rowOf = (e: DiagElement) => `${e.row}${e.scrolledOut ? "s" : ""}`;
  const rows = new Map<string, DiagElement[]>();
  for (const e of shown) rows.set(rowOf(e), [...(rows.get(rowOf(e)) ?? []), e]);
  // A field's label: its own (the text SAP draws left of it), else the nearest text left of it on its row (a label, a
  // read-only text field, the label of the field before it), else its tooltip, as SAP GUI's LeftLabel.
  const labels = new Map<DiagElement, string>();
  const used = new Set<DiagElement>();
  const labelOf = (e: DiagElement): string => {
    const known = labels.get(e);
    if (known !== undefined) return known;
    let label = "";
    const row = rows.get(rowOf(e)) ?? [];
    const at = row.indexOf(e);
    const left = row[at - 1];
    // A read-only text field right before the field, with no label of its own, that SAP's label names: its label.
    // A selection screen's text ("to" between a criterion's fields) is the label SAP draws there, whatever SAP named.
    const selection = !!left && selectionText(left) && worded(left.text);
    const text = left && left.kind === "field" && !left.input && !left.valueHelp && worded(left.text) && (selection || !worded(left.label)) && iconOnly(left.text) === undefined ? iconFree(left.text) : "";
    // SAP's own label of the field has the field's name: it is the label, wherever the row heuristic put another.
    const own = e.name ? shown.find((x) => x.kind === "label" && x.name === e.name && worded(x.text)) : undefined;
    if (own) label = iconFree(own.text);
    else if (worded(e.label)) label = iconFree(e.label ?? "");
    if (text && (!label || label === text || selection) && !own) {
      label = text;
      used.add(left as DiagElement);
    }
    for (let i = at - 1; i >= 0 && !label; i--) {
      const p = row[i] as DiagElement;
      if (p.kind === "label" && worded(p.text)) label = iconFree(p.text);
      // The label of the field before it, of the same kind and state (a criterion's "to" field, an amount's currency):
      // never a dropdown's or an input field's for a read-only field (ME23N's document number is no "Order Type").
      else if (p.kind === "field" || p.kind === "dropdown") {
        if (p.kind === e.kind && !!p.input === !!e.input && worded(labels.get(p))) label = labels.get(p) as string;
        // Another kind's label is that field's, and so is a label before it.
        else if (p.kind !== e.kind || !!p.input !== !!e.input) break;
      }
    }
    if (!label) label = iconFree(e.tooltip ?? "");
    labels.set(e, label);
    return label;
  };
  for (const e of shown) if (e.kind === "field" || e.kind === "dropdown") labelOf(e);
  // A label element that names a field on its row says nothing more.
  for (const e of shown) {
    if (e.kind !== "label") continue;
    const text = iconFree(e.text || e.tooltip || "");
    const names = (f: DiagElement) => (f.kind === "field" || f.kind === "dropdown") && labels.get(f) === text;
    if (!text || shown.some((f) => names(f) && !!e.name && f.name === e.name) || (rows.get(rowOf(e)) ?? []).some((f) => names(f) && f.col > e.col)) used.add(e);
  }
  // An empty read-only text field that only describes another (no label, or the label of a field that holds a value
  // or takes input) shows nothing, as on the other surfaces; a blank field of its own stays.
  const blank = (e: DiagElement) => e.kind === "field" && !e.input && !e.text && !e.valueHelp && !e.typed;
  const fieldLabels = new Set(shown.filter((e) => (e.kind === "field" || e.kind === "dropdown") && !blank(e)).map((e) => labels.get(e)));
  const blocks: { row: number; order: number; col: number; lines: string[] }[] = [];
  // Selection screens: the multiple selection buttons of several fields on one line, their names in braces.
  const multi = shown.filter((e) => multipleSelection(e) && !!e.name && elementId(w, e) !== `@${e.row},${e.col}`);
  const folded = multi.length > 1 ? foldNames(multi.map((e) => `btn${e.name}`)) : undefined;
  if (folded) blocks.push({ row: multi[0]?.row ?? 0, order: 0, col: multi[0]?.col ?? 0, lines: [`${folded}  button  Multiple selection${multi.every((e) => e.input) ? "" : GREYED_BUTTON}  (${multi.length} buttons: one id per name in braces)`] });
  for (const e of shown) {
    if (used.has(e) || (folded && multi.includes(e))) continue;
    const line = compactElement(w, e, labels.get(e) ?? "", blank(e) && (!labels.get(e) || fieldLabels.has(labels.get(e))));
    if (line) blocks.push({ row: e.row, order: e.scrolledOut ? 4 : 0, col: e.col, lines: [line] });
  }
  // Behind a popup, a strip's selected tab only (it says where the popup came from), as the other surfaces keep it.
  for (const t of w.tabstrips) blocks.push({ row: t.row, order: 1, col: t.col, lines: [`tabs${t.name}  tabs  ${t.tabs.filter((tab) => !behind || tab.active).map((tab) => `${iconFree(tab.text || tab.tooltip || "") || tab.id} {${tabId(tab)}}${tab.active ? " (selected)" : ""}`).join(", ")}`] });
  for (const t of w.tables) blocks.push({ row: t.row, order: 2, col: t.col, lines: tableLines(t, o.maxRows, true, o.stubRows, w) });
  for (const c of w.controls) {
    const lines = controlLines(c, o.maxRows, true, o.stubRows);
    if (lines.length) blocks.push({ row: c.area?.row ?? Number.MAX_SAFE_INTEGER, order: 3, col: c.area?.col ?? 0, lines });
  }
  blocks.sort((a, b) => a.row - b.row || a.order - b.order || a.col - b.col);
  for (const b of blocks) out.push(...b.lines);
  if (w.list?.rows.length) out.push(...listLines(w.list, o.maxRows, o.stubRows));
  if (w.focus) out.push(`cursor: r${w.focus.row} c${w.focus.col}${w.focus.name ? ` ${w.focus.name}` : ""}`);
  return out;
}

/** `btnA_1_X`, `btnA_2_X` as `btnA_{1,2}_X`: the common start and end, the parts that differ in braces. */
function foldNames(names: string[]): string | undefined {
  const first = names[0] ?? "";
  let pre = first.length;
  for (const n of names) {
    let i = 0;
    while (i < pre && n[i] === first[i]) i++;
    pre = i;
  }
  let suf = first.length - pre;
  for (const n of names) {
    let i = 0;
    while (i < suf && i < n.length - pre && n[n.length - 1 - i] === first[first.length - 1 - i]) i++;
    suf = i;
  }
  const mids = names.map((n) => n.slice(pre, n.length - suf));
  if (mids.some((m) => !m || /[{},]/.test(m))) return undefined;
  return `${first.slice(0, pre)}{${mids.join(",")}}${first.slice(first.length - suf)}`;
}

/** One element of the screen area as a line of the compact view; "" when it shows nothing. */
function compactElement(w: DiagWindow, e: DiagElement, label: string, drop: boolean): string {
  const id = elementId(w, e);
  const scrolled = e.scrolledOut ? "  (scrolled out of view)" : "";
  const typed = e.typed ? `  ${TYPED}` : "";
  switch (e.kind) {
    case "label": {
      const text = iconFree(e.text || e.tooltip || "");
      return text ? `${id}  label  ${text}${scrolled}` : "";
    }
    case "group":
      return e.text ? `${id}  group  ${iconFree(e.text)}${scrolled}` : "";
    case "button": {
      const text = keyLabel({ vkey: 0, key: "", text: e.text, tooltip: e.tooltip ?? "", icon: "", enabled: true }) || one(e.name);
      // Its function code only where the button has no name of its own to go by (`@row,col`): `{FCODE}` names it
      // too, and outlives a change of place. A selection screen's multiple selection button's is generated (%000...).
      const fcode = e.fcode && id.startsWith("@") && !(multipleSelection(e) && e.fcode.startsWith("%")) ? ` {${e.fcode}}` : "";
      return `${id}  button  ${text}${fcode}${e.input ? "" : GREYED_BUTTON}${scrolled}`;
    }
    case "checkbox":
    case "radio": {
      const text = iconFree(e.text || e.label || e.tooltip || "");
      return `${id}  ${e.kind}  [${e.checked ? "x" : " "}]${text ? ` ${text}` : ""}${e.input ? "" : "  (read-only)"}${e.typed ? "  (ticked, sent with the next Enter)" : ""}${scrolled}`;
    }
    case "dropdown":
      return `${id}  dropdown  ${label} = ${quote(dropdownKey(e))}  (${e.input ? "edit" : "read-only"})${e.required && !e.typed ? "  required" : ""}${typed}${scrolled}`;
    case "field": {
      // A read-only field that shows an icon (a traffic light): its quick info, as the other surfaces write it.
      const icon = e.input ? undefined : iconOnly(e.text);
      if (icon !== undefined) {
        const info = icon || iconFree(e.tooltip ?? "");
        return info ? `${id}  label  icon ${quote(info)}${scrolled}` : "";
      }
      if (drop) return "";
      const state = `  (${e.input ? "edit" : "read-only"})${e.required && !e.typed ? "  required" : ""}${e.valueHelp ? `  ${F4}` : ""}`;
      return `${id}  field  ${label} = ${quote(e.input ? e.text : iconFree(e.text))}${state}${typed}${scrolled}`;
    }
    default:
      return e.text ? `${id}  other  ${one(e.text)}${scrolled}` : "";
  }
}

/** The view of a screen: see the top of this file for the format. */
/** One short line each when bytes were lost before the screen, or when the decoder met parts it could not read. */
/** The start of the line a view ends with when bytes were lost: the recorder and the replay look for it. */
export const DAMAGED_NOTE = "note  bytes were lost on the connection";

function decoderNotes(s: DiagScreen): string[] {
  const out: string[] = [];
  if (s.damaged) out.push(`${DAMAGED_NOTE} while SAP sent this screen or earlier: parts of it may be missing or old. A control SAP sends again is read afresh.`);
  // What the decoder met and could not read: said plainly, with its technical name in parentheses (for doctor and bug reports).
  if (s.unread?.length) out.push(`note  SAP sent something with this screen that this reader cannot read yet (${s.unread.slice(0, 3).join("; ")}${s.unread.length > 3 ? `; and ${s.unread.length - 3} more` : ""}); everything else is shown`);
  return out;
}

export function diagView(s: DiagScreen, options: DiagViewOptions = {}): string {
  if (options.maxRows === undefined) {
    // The classic views' cap: every row of a control up to ROW_CAP, while the view stays within VIEW_BUDGET.
    const whole = render(s, { ...options, maxRows: ROW_CAP, stubRows: STUB_ROWS });
    return whole.length <= VIEW_BUDGET ? whole : render(s, { ...options, maxRows: STUB_ROWS, stubRows: STUB_ROWS });
  }
  return render(s, options);
}

/** A field as elementText writes it, input or read-only. */
const FIELD_SHOWN = /@\d+=(\[|")/;

function render(s: DiagScreen, options: DiagViewOptions): string {
  const maxRows = options.maxRows ?? ROW_CAP;
  const o: Required<DiagViewOptions> = { maxRows, stubRows: options.stubRows ?? maxRows, chrome: options.chrome ?? true, compact: options.compact ?? false };
  const main = s.windows[0];
  // The compact header is every surface's (src/core/compact.ts); the full one also says the mode (the session of the connection).
  const head = [`TRANSACTION ${s.session.tcode ?? ""}`, `PROGRAM ${main?.program ?? ""}`, `SCREEN ${main?.dynpro.replace(/^0+(?=\d)/, "") ?? ""}`, `SYSTEM ${s.session.system ?? ""}${s.session.client ? ` (${s.session.client})` : ""}`, ...(s.session.user ? [`USER ${s.session.user}`] : []), ...(o.compact ? [] : [`MODE ${s.mode}`])];
  const out = [head.join("  ")];
  if (s.message?.text) out.push(statusLine(s.message));
  const body: string[] = [];
  s.windows.forEach((w, i) => {
    const top = i === s.windows.length - 1;
    // Compact: every window with its chrome, then the windows behind the popup in front shortened as on the other
    // surfaces (src/core/compact.ts trimBehindPopups): the main window keeps its status, values and ticked boxes; a
    // popup behind another keeps its elements, not its keys. The rest is counted: actions go to the window in front.
    body.push(...(o.compact ? compactWindowLines(w, true, o, !top && i === 0) : windowLines(w, top, o)));
  });
  // A grid with more than GRID_COLUMNS columns shows that many, the others by id, as on the other surfaces.
  if (o.compact) body.splice(0, body.length, ...foldWideGrids(trimBehindPopups(body), GRID_COLUMNS, false));
  // How to read a field, once, when the view shows one: the notation is this reader's own.
  if (o.chrome && !o.compact && body.some((l) => FIELD_SHOWN.test(l))) out.push(`fields  =[v] takes input, ="v" read-only${body.some((l) => l.includes(` ${F4}`)) ? `, ${F4} value help` : ""}`);
  out.push(...body);
  out.push(...decoderNotes(s));
  return out.join("\n");
}

/**
 * Every entry of the main window's menu bar (`sap_look` with id "mbar"), as the
 * Web GUI lists them: indented by level, with the key that runs an entry
 * and what SAP greys out.
 */
export function menuView(s: DiagScreen): string {
  const menus = s.windows[0]?.menus ?? [];
  if (!menus.length) return "mbar  menubar  (this screen has no menu bar the server can read)";
  const out = ['mbar  menubar  every entry; an entry with a key runs with {"do":"key","key":"<key>"}'];
  const walk = (entries: DiagMenuEntry[], depth: number, grey: boolean) => {
    for (const m of entries) {
      if (m.separator || !m.text) continue;
      const off = grey || !m.enabled;
      out.push(`  ${"  ".repeat(depth)}${one(m.text)}${m.vkey !== undefined ? ` (${keyName(m.vkey)})` : ""}${off ? "  (greyed out: SAP does not offer it on this screen)" : ""}`);
      walk(m.children, depth + 1, off);
    }
  };
  walk(menus, 0, false);
  return out.join("\n");
}
