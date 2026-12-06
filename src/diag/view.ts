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
 * The compact view says of a window behind a popup only its WINDOW line and
 * that it is blocked: actions go to the popup until it closes.
 *
 * Left out, and in the model: read-only fields with no content and no SAP name, hidden
 * elements, tooltips of fields, the entries below the menu bar (`menuView`
 * lists them), what a window behind a popup cannot do (its keys and
 * toolbar).
 */
import type { DiagControl, DiagElement, DiagGridColumn, DiagKey, DiagList, DiagMenuEntry, DiagScreen, DiagStatus, DiagTable, DiagTabstrip, DiagWindow } from "./screen.js";
import { keyName } from "./text.js";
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

function tableLines(t: DiagTable, maxRows: number, compact = false, stubRows = maxRows): string[] {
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
  const out = [`r${t.row}  table ${t.name}${t.title ? ` ${quote(t.title)}` : ""}  ${t.totalRows ?? t.rows.length} rows (${filled.length} with data on show), ${columns.length} columns: ${listed.map((c) => `${shown(c)} ${c.name}`.trim()).join(" | ")}${edgeText}${rest ? ` | (${rest} more, empty and read-only in the rows on show)` : ""}`];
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
  if (filled.length > upTo) out.push(`  ... ${filled.length - upTo} more rows: ${lookCall(t.name, filled[upTo]?.index ?? upTo, filled.at(-1)?.index ?? filled.length - 1)} reads them`);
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

function controlLines(c: DiagControl, maxRows: number, compact = false, stubRows = maxRows): string[] {
  const where = `${c.area ? `r${c.area.row}  ` : ""}`;
  const id = `${c.container ?? (c.dynpro ? "value-help" : "")} (shell ${c.id})`.trim();
  // A grid or tree with nothing read: its content came in a way this reader does not know (VA03's document flow).
  if (emptyControl(c)) return [`${where}${c.kind} ${id}  (its content is not read: sap_screenshot shows it)`];
  if (c.grid) {
    const g = c.grid;
    // The grid as an action names it: its container, else its shell number.
    const name = c.container || (c.dynpro ? "value-help" : `shell ${c.id}`);
    const shown = g.rows.slice(0, shownOf(Math.max(g.rows.length, g.totalRows), maxRows, stubRows));
    // Compact: a column empty in every row on show is named by its id only, after the others, and left out of the rows.
    const empty = new Set(compact && shown.length ? g.columns.map((_, i) => i).filter((i) => shown.every((r) => !one(r.cells[i] ?? ""))) : []);
    const kept = g.columns.map((col, i) => ({ col, i })).filter(({ i }) => !empty.has(i));
    const titles = (col: DiagGridColumn) => (compact ? one(col.title || col.titles[0] || "") : [col.title, ...col.titles.filter((t) => t !== col.title)].map(one).join(" / "));
    const emptyText = empty.size ? `; empty in the rows on show: ${[...empty].map((i) => g.columns[i]?.name).join(", ")}` : "";
    const out = [`${where}grid ${id}  ${g.totalRows} rows, ${g.columns.length} columns: ${kept.map(({ col }) => `${col.name}=${titles(col)}`).join(" | ")}${emptyText}`];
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
    const out = [`${where}tree ${id}  ${shown.length} nodes on show${c.tree.headers.length ? `; columns: ${c.tree.headers.map(one).join(" | ")}` : ""}`];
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
  if (c.kind === "text") return [`${where}text-editor ${id}${c.readOnly ? " (read-only)" : ""}  ${quote(c.text ?? "")}`];
  if (c.kind === "container" || c.kind === "splitter") return [];
  if (c.buttons) {
    // A toolbar control: its buttons by text (the quick info when it has none). Read only: no action presses them.
    const shown = c.buttons.map((b) => {
      const text = one(b.text || b.tooltip || b.fcode);
      const tip = !compact && b.text && b.tooltip && b.tooltip !== b.text ? `: ${one(b.tooltip)}` : "";
      return `${b.checked ? "[x] " : ""}${text}${tip}${b.menu ? " (menu)" : ""}${b.enabled ? "" : ` ${GREYED}`}`;
    });
    return shown.length ? [`${where}toolbar ${id}: ${shown.join(" | ")}  (read only)`] : [];
  }
  if (c.kind === "html") {
    // The text the page shows; nothing when it shows none (an empty header).
    const text = one(c.text ?? "");
    if (!text) return [];
    const shown = compact && text.length > HTML_COMPACT ? text.slice(0, HTML_COMPACT) : text;
    const more = shown.length < text.length ? `  (${text.length - shown.length} characters more: sap_look full=true shows them)` : "";
    return [`${where}html ${id}  ${quote(shown)}${more}`];
  }
  // A picture (a logo) in the compact view says nothing; another control says that its content is not read.
  if (c.kind === "picture") return compact ? [] : [`${where}control ${id}  ${c.type}`];
  return [`${where}control ${id}  ${c.type}  (its content is not read: sap_screenshot shows it)`];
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
  const head = [`TRANSACTION ${s.session.tcode ?? ""}`, `PROGRAM ${main?.program ?? ""}`, `SCREEN ${main?.dynpro.replace(/^0+(?=\d)/, "") ?? ""}`, `SYSTEM ${s.session.system ?? ""}${s.session.client ? ` (${s.session.client})` : ""}`, ...(s.session.user ? [`USER ${s.session.user}`] : []), `MODE ${s.mode}`];
  const out = [head.join("  ")];
  if (s.message?.text) out.push(statusLine(s.message));
  const body: string[] = [];
  s.windows.forEach((w, i) => {
    const top = i === s.windows.length - 1;
    const lines = windowLines(w, top, o);
    // Compact: a window behind a popup takes no input until the popup closes (actions go to the popup), so only
    // its title is said; the full view keeps it whole.
    if (!top && o.compact && lines.length > 2) body.push(lines[0] as string, `(blocked by the popup: ${lines.length - 1} lines not shown; sap_look full=true shows them)`);
    else body.push(...lines);
  });
  // How to read a field, once, when the view shows one: the notation is this reader's own.
  if (o.chrome && body.some((l) => FIELD_SHOWN.test(l))) out.push(`fields  =[v] takes input, ="v" read-only${body.some((l) => l.includes(` ${F4}`)) ? `, ${F4} value help` : ""}`);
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
