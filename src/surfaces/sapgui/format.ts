/**
 * The full text view of an SAP GUI screen, from the host's facts.
 *
 * The format: a header line (transaction, program, screen), a WINDOW line
 * per window, then one line per control:
 *
 *   <scripting id>  <type>  <label and value>  <state>
 *
 * with two spaces between the parts. Containers give no line. An ALV grid
 * gives its columns, then one indented line per row; a tree, one indented
 * line per node that is on show, with its key as {node <key>}; a text editor
 * its text; an ABAP editor its source, numbered from 1 as `line N:`; a
 * toolbar, or an ALV grid's own toolbar, its buttons, each with its function
 * code as {<code>}. A password field never shows its content. The Web GUI
 * reader writes the same format, and view/compact.ts shortens both.
 */
import { NO_SELECTOR_MARK } from "../../view/compact.js";
import { alike } from "../../guard/words.js";
import type { Control, Screen } from "./facts.js";
import { lastSegment, parentId } from "../../core/ids.js";

/** Containers and frames: they hold controls and show nothing themselves. */
const SKIP = new Set([
  "GuiUserArea",
  "GuiSimpleContainer",
  "GuiScrollContainer",
  "GuiCustomControl",
  "GuiContainerShell",
  "GuiSplitterContainer",
  "GuiDockShell",
  "GuiTitlebar",
  "GuiMenubar",
  "GuiTabStrip",
  "GuiMenu",
]);

/** A button SAP shows greyed out: the Web GUI reader's words (surfaces/webgui/page), so that both views say it alike. */
export const GREYED_BUTTON = "(greyed out: SAP does not offer it now)";
/** A toolbar button SAP GUI put behind "More": the note says why it is not on screen. */
export const MORE_BUTTON = '(behind "More")';

/** What marks a field with a value help (F4): {"do":"f4"} opens it. The DIAG, Web GUI and Fiori views write the same. */
export const F4 = "(f4)";

/** An HTML viewer's line: what it shows is not in the view. */
export const HTML_UNREAD = "(its content cannot be read through SAP GUI scripting)";

const BLANK = "[\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+";
const EDGES = new RegExp(`^${BLANK}|${BLANK}$`, "g");

/** One line, no outer blanks. */
export function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/\n/g, " ")
    .replace(EDGES, "");
}

/** One toolbar's buttons, as the view prints them: text or tip, then the id to press; one SAP greys out says so, as on Web GUI. */
function toolbarText(buttons: NonNullable<Control["buttons"]>): string {
  return buttons
    .map((b) => `${esc(b.text) || esc(b.tip)} {${b.id}}${b.type === "Menu" ? " (menu)" : b.type === "ButtonAndMenu" ? " (also a menu)" : ""}${b.disabled ? " (greyed out)" : ""}`)
    .join(", ");
}

/**
 * The buttons the view names by their tooltip because it starts with the text they show ("Hold Document
 * (F5)" for "Hold"): that text, by id, for the compact view (view/compact.ts `shown`).
 */
export function shownTexts(s: Screen): Record<string, string> {
  const out: Record<string, string> = {};
  for (const w of s.windows)
    for (const c of w.controls) {
      if (c.type !== "GuiButton") continue;
      const text = esc(c.text);
      const tip = esc(c.tip);
      if (text && tip !== text && tip.startsWith(text)) out[c.id] = text;
    }
  return out;
}

/**
 * A node of a column tree as one value per column, in the columns' order; blanks at the end are left out. The
 * first column holds the node's text (SAP GUI gives it as both); a node whose text is not in its columns has
 * it in front.
 */
function columnCells(text: string, items: string[]): string {
  const cells = [...items];
  if (!cells[0] && text) cells[0] = text;
  else if (text && !cells.includes(text)) cells.unshift(text);
  while (cells.length > 1 && !cells[cells.length - 1]) cells.pop();
  return cells.join(" | ");
}

/** A field's label, else its tooltip; " = " in it (SM59's "1: not secure = ...") is written ": ", so that the line's own ` = "value"` stays the only one. */
const named = (label: string | undefined, tip: string): string => (esc(label) || tip).replace(/ = /g, ": ");

/** "0,2-4" (SAP GUI's SelectedRows) as the row numbers it names. */
function rowSet(s: string | undefined): Set<number> {
  const out = new Set<number>();
  for (const part of (s ?? "").split(",")) {
    const m = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    if (!m) continue;
    const a = Number(m[1]);
    const b = Math.min(Number(m[2] ?? m[1]), a + 10_000);
    for (let n = a; n <= b; n++) out.add(n);
  }
  return out;
}

/**
 * What an ALV grid says of its columns besides their titles, in the Web GUI reader's words (surfaces/webgui/page): the
 * columns selected, then each column sorted, totalled or filtered, in the grid's order. Only the words SAP GUI's
 * answers are known by (Ascending, Descending, Total, Subtotal): anything else it says is left out.
 */
function gridState(g: NonNullable<Control["grid"]>): string {
  const picked = (g.selCols ?? []).map(esc).filter(Boolean);
  const marks = g.cols.flatMap((col) => {
    const m = g.marks?.[col];
    if (!m) return [];
    const sort = /^asc/i.test(m.sort ?? "") ? "sorted ascending" : /^desc/i.test(m.sort ?? "") ? "sorted descending" : "";
    const total = /^total/i.test(m.total ?? "") ? "totalled" : /^subtotal/i.test(m.total ?? "") ? "subtotalled" : "";
    const what = [sort, total, m.filtered === true ? "filtered" : ""].filter(Boolean);
    return what.length ? [`${col} ${what.join(" and ")}`] : [];
  });
  return `${picked.length ? `; selected columns: ${picked.join(", ")}` : ""}${marks.length ? `; ${marks.join(", ")}` : ""}`;
}

/**
 * The rows read that are totals: SAP GUI gives every row a total level (GetRowTotalLevel). Where a column is
 * totalled, a row whose level is not the one most rows share (more than half of them) is a total or subtotal row;
 * with no such level, or no column totalled, none is said. The host reads the levels where a column is totalled.
 */
function totalRows(g: NonNullable<Control["grid"]>): Set<number> {
  const levels = g.levels ?? [];
  const totalled = Object.values(g.marks ?? {}).some((m) => /^(sub)?total/i.test(m.total ?? ""));
  if (!totalled || !levels.length) return new Set();
  const count = new Map<number, number>();
  for (const l of levels) count.set(l, (count.get(l) ?? 0) + 1);
  const own = [...count].find(([, n]) => n * 2 > levels.length)?.[0];
  return own === undefined ? new Set() : new Set(levels.flatMap((l, i) => (l === own ? [] : [i])));
}

function shellLines(c: Control): string[] {
  if (c.error !== undefined) return [`${c.id}  shell error ${esc(c.error)}`];
  const out: string[] = [];
  if (c.sub === "GridView" && c.grid) {
    const g = c.grid;
    const first = g.first ?? 0;
    // Its state as on Web GUI (SAP-248): the columns selected, sorted, totalled, filtered; the rows selected, the totals.
    out.push(`${c.id}  grid  ${g.rowCount} rows${gridState(g)}; columns: ${g.cols.map((col, i) => `${col}=${esc(g.titles[i])}`).join(" | ")}`);
    const picked = rowSet(g.selRows);
    const totals = totalRows(g);
    // An ALV grid fetches its rows as they are scrolled to: SAP GUI gives the ones it has not loaded as blank (SE16N's
    // 25 hits, rows 13 to 24). Blank rows at the end of a grid with data were not read, and are said as such.
    let read = g.rows.length;
    if (g.rows.some((cells) => cells.some(Boolean))) while (read > 0 && (g.rows[read - 1] ?? []).every((x) => !x)) read--;
    g.rows.slice(0, read).forEach((cells, r) => out.push(`  row ${first + r}${picked.has(first + r) ? " (selected)" : ""}${totals.has(r) ? " (total)" : ""}: ${cells.map(esc).join(" | ")}`));
    if (g.rowCount > read) out.push(`  ... ${g.rowCount - read} more rows (shown: ${first} to ${first + read - 1}; scroll for the others)`);
    // The id is the grid: {"do":"toolbar","button":"..."} presses one of these.
    if (c.buttons?.length) out.push(`${c.id}  toolbar  ${toolbarText(c.buttons)}`);
  } else if (c.sub === "Tree" && c.tree) {
    // A column with no title keeps its place: the values under it stay under their own titles.
    const heads = c.tree.headers.map(esc);
    const titled = heads.some(Boolean);
    // A tree longer than the host reads at once says which part this is.
    const part = c.tree.nodes.length < c.tree.shown ? ` (${c.tree.nodes.length} listed, first ${c.tree.first ?? 0}; scroll for the others)` : "";
    // The view lists nodes the tree is scrolled away from; the line says which are on screen. An action on any
    // node brings it into view first (host-lib.ps1 Tree-Into-View).
    const { top, visible } = c.tree;
    let onScreen = "";
    if (top !== undefined && visible !== undefined && visible < c.tree.shown) {
      const last = Math.min(top + visible, c.tree.shown) - 1;
      const keyAt = (i: number) => c.tree?.nodes[i - (c.tree.first ?? 0)]?.key;
      const a = keyAt(top);
      const b = keyAt(last);
      onScreen = `; on screen: ${a !== undefined && b !== undefined ? `{node ${esc(a.trim())}} to {node ${esc(b.trim())}}` : `nodes ${top} to ${last}`} (an action on any node scrolls to it)`;
    }
    const items = c.tree.nodes.some((n) => n.tips && Object.keys(n.tips).length) ? `; "tree" with "node" and "col":"<item>" clicks a node's item; "path":["<text>","<text>"] walks down from the top, and with "col":"<item>" clicks that node's item, in one call` : "";
    out.push(`${c.id}  tree  ${c.tree.shown} nodes shown${part}${onScreen}${items}${titled ? `; columns: ${heads.join(" | ")}` : ""}`);
    for (const n of c.tree.nodes) {
      // A column tree: one value per column, a blank one too (VA03's document flow: a delivery has no value or
      // currency, and its date went under "Ref. value"). The first column is the node's text.
      // Items that do not match the titles (SPRO: 8 items, the text in the last, under one title) are its texts.
      const text = !n.items?.length
        ? esc(n.text)
        : titled && n.items.length === heads.length
          ? columnCells(esc(n.text), n.items.map(esc))
          : [...new Set([esc(n.text), ...n.items.map(esc)].filter(Boolean))].join(" | ");
      const state = n.folder ? (n.expanded ? "[-] " : "[+] ") : "";
      // Icons that do something, by their tooltips: "[items 1=IMG activity documentation, 2=IMG - Activity]".
      const tips = Object.entries(n.tips ?? {});
      const named = tips.length ? ` [items ${tips.map(([col, tip]) => `${esc(col.trim())}=${esc(tip)}`).join(", ")}]` : "";
      out.push(`  ${"  ".repeat(n.depth)}${state}${text}${named}  {node ${esc(n.key)}}`);
    }
  } else if (c.sub === "TextEdit") {
    out.push(`${c.id}  text-editor  "${esc(c.text).slice(0, 2000)}"`);
  } else if (c.sub === "Toolbar") {
    if (c.buttons?.length) out.push(`${c.id}  toolbar  ${toolbarText(c.buttons)}`);
  } else if (c.sub === "AbapEditor" && c.editor) {
    const e = c.editor;
    const shown = e.lines.length;
    const from = shown ? e.first : 0;
    const to = shown ? e.first + shown - 1 : 0;
    const window = shown ? `lines ${from} to ${to}${e.lineCount > shown ? ` of ${e.lineCount}` : ""}` : "no lines";
    out.push(`${c.id}  abap-editor  ${e.lineCount} lines, cursor ${e.cursorLine}:${e.cursorCol}; ${window}`);
    e.lines.forEach((line, i) => out.push(`  line ${e.first + i}: ${String(line).replace(/\n/g, " ")}`));
    if (e.lineCount > to) out.push(`  ... ${e.lineCount - to} more lines (shown: ${from} to ${to}; scroll for the others)`);
  } else if (c.sub === "HTMLViewer") {
    // SAP GUI scripting gives no way into the page (ME23N's help pane): said, so that an empty line is not read as an empty page.
    out.push(`${c.id}  html-viewer  ${HTML_UNREAD}`);
  } else {
    out.push(`${c.id}  shell ${c.sub ?? ""}`);
  }
  return out;
}

/** The lines one control gives: none for a container, several for a grid or a tree. */
export function controlLines(c: Control, offScreen: number[] = []): string[] {
  const t = c.type;
  if (t === "GuiShell") return shellLines(c);
  const id = c.id;
  const text = esc(c.text);
  const tip = esc(c.tip);
  // A classic list that scrolls: its cells (lbl[col,row]) follow as their own lines.
  if (t === "GuiUserArea" && c.scroll) {
    // Live (ME2L, S/4, 2026-11-25): agents scrolled page by page; one sap_look with rows reads the whole list.
    // Scrolled down, its title rows as the driver has them ("~" a guess): view/compact.ts numbers its rows with them.
    const titles = c.scroll.position && c.titleRows !== undefined ? `, title rows ${c.titlesGuessed ? "~" : ""}${c.titleRows}` : "";
    return [`${id}  list  ${c.scroll.maximum + c.scroll.pageSize} rows (visible ${c.scroll.pageSize}${c.scroll.position ? `, first ${c.scroll.position}` : ""}${titles}; scroll for the others, or read them in one call: sap_look with this id and "rows")`];
  }
  if (t === "GuiMenubar") return [`${id}  menubar  ${(c.menus ?? []).map((m, i) => `${esc(m)} {menu[${i}]}`).join(", ")}`];
  if (SKIP.has(t)) return [];
  // A read-only field that shows an icon (FB50's balance light): its tooltip says what it shows, as for a label.
  if ((t === "GuiTextField" || t === "GuiCTextField") && c.icon && !text && c.changeable === false && tip) return [`${id}  label  icon "${tip}"`];
  if (t === "GuiTextField" || t === "GuiCTextField" || t === "GuiPasswordField") {
    const value = t === "GuiPasswordField" ? "" : text;
    // SAP GUI draws a field with a value help as a GuiCTextField (its F4 button): "(f4)", as the DIAG and Fiori views
    // say it. A table control's cells are left unmarked: the compact view folds them into rows.
    const f4 = t === "GuiCTextField" && !CELL.test(id) ? `  ${F4}` : "";
    return [`${id}  field  ${named(c.label, tip)} = "${value}"  (${c.changeable ? "edit" : "read-only"})${c.required ? "  required" : ""}${f4}`];
  }
  // A value shown as text, named by the label before it (forAgent gives it that label).
  if (t === "GuiLabel") {
    // An icon (SM35's status column, a traffic light) has no text: its tooltip says what it shows, as in the Web GUI view.
    if (!text) return tip ? [`${id}  label  icon "${tip}"`] : [];
    return [`${id}  label  ${c.label && esc(c.label) !== text ? `${esc(c.label)}: ` : ""}${text}`];
  }
  // What SAP shows greyed out, as the Web GUI reader says it: a box or a dropdown is read-only, a button is not offered.
  const locked = c.changeable === false ? "  (read-only)" : "";
  if (t === "GuiCheckBox") return [`${id}  checkbox  [${c.selected ? "x" : " "}] ${text || tip}${locked}`];
  if (t === "GuiRadioButton") return [`${id}  radio  [${c.selected ? "x" : " "}] ${text || tip}${locked}`];
  if (t === "GuiComboBox") {
    const all = c.entries ?? [];
    const options = all.slice(0, 30).map(([k, v]) => `${esc(k)}:${esc(v)}`);
    const state = c.changeable === undefined ? "" : `  (${c.changeable ? "edit" : "read-only"})`;
    return [`${id}  dropdown  ${named(c.label, tip)} = "${esc(c.key)}" ${text}${state}${c.required ? "  required" : ""}  ${all.length} options: ${options.join(", ")}${all.length > 30 ? ", ..." : ""}`];
  }
  if (t === "GuiButton") {
    // "Back" with tooltip "Back   (F3)": one name, with its key, as the Web GUI view writes it (not "Back  (Back   (F3))").
    const name = tip && (!text || tip.startsWith(text)) ? tip : text;
    // Behind the toolbar's "More (Alt+F12)" (facts.ts `more`): not drawn, still pressed by its id.
    return [`${id}  button  ${name}${text && tip && !tip.startsWith(text) ? `  (${tip})` : ""}${c.changeable === false ? `  ${GREYED_BUTTON}` : ""}${c.more ? `  ${MORE_BUTTON}` : ""}`];
  }
  // A tab that shows an icon only is named by its tooltip; forTabs marks the open one.
  if (t === "GuiTab") return [`${id}  tab  ${text || tip}${c.selected ? " (selected)" : ""}`];
  if (t === "GuiStatusbar") {
    const type = esc(c.messageType);
    return text ? [`${id}  status  ${type ? `${type}: ` : ""}${text}`] : [];
  }
  if (t === "GuiBox") return text ? [`${id}  group  ${text}`] : [];
  if (t === "GuiTableControl")
    return [
      `${id}  table  rows ${c.rowCount ?? "None"} (visible ${c.visibleRowCount ?? "None"}${c.firstRow ? `, first ${c.firstRow}` : ""})${
        c.rowSelect ? `; rows can be selected${c.rowSelect === 1 ? " (one at a time)" : ""}${c.selectedRows?.length ? `; selected rows ${c.selectedRows.join(",")}` : ""}` : c.rowSelect === 0 ? NO_SELECTOR_MARK : ""
      }${offScreen.length ? `; off screen: columns ${ranges(offScreen)}` : ""}; columns: ${(c.columns ?? []).map(esc).join(" | ")}`,
    ];

  if (t === "GuiOkCodeField") return [`${id}  command-field`];
  return text ? [`${id}  ${t.slice(3).toLowerCase()}  ${text}`] : [];
}

/** A cell of a classic list: a control named by its place only, "lbl[3,5]" or "chk[0,5]", right under the user area. */
const LIST_CELL = /^[a-z]+\[\d+,\d+\]$/;

/**
 * The screen with a scrollbar kept only on user areas that are classic
 * lists. SAP GUI gives a selection screen's user area a vertical scrollbar
 * too (VA05, MMBE, ME23N: "785 rows"), but its fields are all readable and
 * nothing there scrolls like a list.
 */
export function listsOnly(s: Screen): Screen {
  for (const w of s.windows)
    for (const c of w.controls) {
      if (c.type !== "GuiUserArea" || !c.scroll) continue;
      const inside = `${c.id}/`;
      if (!w.controls.some((x) => x.id.startsWith(inside) && LIST_CELL.test(x.id.slice(inside.length)))) delete c.scroll;
    }
  return s;
}

/** SAP GUI's own buttons in the system toolbar: a new window, a shortcut, its settings menu. Nothing of the transaction. */
const GUI_BUTTONS = /^wnd\[\d+\]\/tbar\[0\]\/btn\[(418|419|446)\]$/;
/** The prefix of a screen element's id that says its kind: "lbl", "ctxt", "txt", ... */
const KIND = /^(lbl|ctxt|txt|cmb|chk|rad|pwd)(.+)$/;
const last = lastSegment;
/** The container a control is in (a tab's strip): its parent's id. */
const parentOf = parentId;
/** A SAP name in its container, as a key (the name may hold a "/": `/SCWM/FIELD`). */
const nameKey = (home: string, name: string | undefined) => `${home}\t${name ?? ""}`;
const keyHome = (key: string) => key.slice(0, key.indexOf("\t"));

/** What the user types into: a field or a dropdown. */
const INPUTS = new Set(["GuiTextField", "GuiCTextField", "GuiComboBox"]);

/**
 * Names the fields the user types into that have no label and no tooltip
 * (SAP GUI gives no LeftLabel there) by the text right before them in their
 * container: a label ("From" in SM37), or a read-only text in the cell before
 * the input (a popup that asks for one value: "Controlling Area"; a text
 * field only with letters and a text-like name, never a value). Only a
 * text no other field has as its label, not a label that by its name belongs
 * to another field, and nothing else in between but icons: else the field
 * stays unnamed rather than misnamed. Not in a table control (its columns
 * name its cells) or a classic list. Gives the texts that became a label:
 * their lines go.
 */
/** A read-only text field that reads as a caption, not a value (a document number, an amount): letters, and a text-like name. */
const caption = (x: Control, text: string) => /\p{L}/u.test(text) && /TXT|TEXT/i.test(KIND.exec(last(x.id))?.[2] ?? last(x.id));

function neighbourLabels(all: Control[], fields: Map<string, Control>, labels: Set<string>): Set<Control> {
  const taken = new Set<Control>();
  all.forEach((f, i) => {
    if (!INPUTS.has(f.type) || f.changeable !== true || esc(f.label) || esc(f.tip)) return;
    const home = parentOf(f.id);
    // A table control's columns name its cells; a classic list's cells are its own lines.
    if (/^tbl/.test(last(home)) || LIST_CELL.test(last(f.id))) return;
    for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
      const x = all[j];
      if (!x || parentOf(x.id) !== home || LIST_CELL.test(last(x.id))) return;
      const text = esc(x.text);
      // An icon (no text) is passed over.
      if (x.type === "GuiLabel" && !text) continue;
      const k = KIND.exec(last(x.id));
      const owner = x.type === "GuiLabel" && k?.[1] === "lbl" ? fields.get(nameKey(home, k[2])) : undefined;
      const isText = x.type === "GuiLabel" ? !owner || owner === f : x.type === "GuiTextField" && x.changeable === false && caption(x, text);
      if (text && isText && !labels.has(text) && !taken.has(x)) {
        f.label = text;
        taken.add(x);
      }
      return;
    }
  });
  return taken;
}

/**
 * The screen as the agent's (compact) view shows it, without what SAP GUI
 * adds around the transaction and the Web GUI view does not have:
 *
 * - the window's own line (the WINDOW line names it);
 * - the status bar's panes (pane[0] repeats the status bar's message);
 * - SAP GUI's buttons for a new window, a shortcut and its settings, the
 *   "More" button of the toolbar (the buttons it folds away are on the view
 *   anyway), and Enter in the main window's system toolbar (key Enter);
 * - a field's label when it is its own line too ("lblVBAK-AUART label Order
 *   Type" before the field that already says "Order Type"), and a selection
 *   screen's texts (the criterion's name and "to" before its fields, its
 *   operator button while it has none).
 *
 * Measured live on FB50 (2026-11-25): 18 of 64 lines. Every control stays
 * in the full view (sap_look full) and can still be acted on.
 */
export function forAgent(s: Screen): Screen {
  return {
    ...s,
    windows: s.windows.map((w) => {
      // Copies: a field may take a label's text, and the screen read stays as it was for the full view. Labels owned
      // first, while every label line is there (the lines go below, and a label of another subscreen then has no owner).
      const all = ownLabels(w.controls).map((c) => ({ ...c }));
      const fields = new Map<string, Control>();
      const labels = new Set<string>();
      for (const c of all) {
        const k = KIND.exec(last(c.id));
        if (k && k[1] !== "lbl") fields.set(nameKey(parentOf(c.id), k[2]), c);
        if (c.label) labels.add(esc(c.label));
      }
      const taken = neighbourLabels(all, fields, new Set(labels));
      const controls: Control[] = [];
      for (const c of all) {
        if (taken.has(c)) continue;
        if (c.type === "GuiMainWindow" || c.type === "GuiModalWindow" || c.type === "GuiFrameWindow" || c.type === "GuiStatusPane") continue;
        if (c.type === "GuiButton" && (GUI_BUTTONS.test(c.id) || last(c.id) === "btnvhmore" || (w.id === "wnd[0]" && c.id === "wnd[0]/tbar[0]/btn[0]"))) continue;
        // A selection screen's texts are fields of their own: "txt%_MS_MATNR_%_APP_%-TEXT" = "Material" before the field
        // labelled Material, "-TO_TEXT" = "to"; the operator button "-OPTI_PUSH" is an empty read-only field until one is chosen.
        const sel = /%_APP_%-(TEXT|TO_TEXT|OPTI_PUSH)$/.exec(c.name);
        if (sel && c.changeable === false && (sel[1] === "OPTI_PUSH" ? !esc(c.text) : labels.has(esc(c.text)))) continue;
        if (c.type === "GuiLabel") {
          const k = KIND.exec(last(c.id));
          const field = k?.[1] === "lbl" ? fields.get(nameKey(parentOf(c.id), k[2])) : undefined;
          const text = esc(c.text);
          if (field && text && esc(field.label) !== text) {
            // The field's own label (lbl<NAME>, SAP draws it for that field) names it, whatever LeftLabel gave it (SE16N:
            // "Maximum no. of hits", not "Runtime" of the row above's group); the label's line goes.
            field.label = text;
            labels.add(text);
            continue;
          }
          if (text && (labels.has(text) || (field && esc(field.label) === text))) continue;
        }
        controls.push(c);
      }
      return { ...w, controls };
    }),
  };
}

/**
 * A window's controls with each tab strip's tabs together, the open one
 * marked `selected`. SAP GUI walks a strip's tabs in order and the open tab's
 * body under it, so the tabs after the open one came after its body (SU01: 2
 * tabs, the body, 9 tabs). The open tab is the one the host names
 * (GuiTabStrip.SelectedTab), else the one that has controls under it: SAP GUI
 * holds the body of the open tab only (every strip of the 130 screens of the
 * fidelity audit, 2026-12-04). Copies: the screen read stays as it was.
 */
function forTabs(controls: Control[]): Control[] {
  const strips = new Map<string, Control[]>();
  for (const c of controls) {
    if (c.type !== "GuiTab") continue;
    const strip = parentOf(c.id);
    strips.set(strip, [...(strips.get(strip) ?? []), c]);
  }
  if (!strips.size) return controls;
  const named = new Map(controls.filter((c) => c.type === "GuiTabStrip" && c.selectedTab).map((c) => [c.id, c.selectedTab]));
  const open = new Map<string, string | undefined>();
  for (const [strip, tabs] of strips) {
    const said = named.get(strip);
    open.set(strip, said && tabs.some((t) => t.id === said) ? said : tabs.find((t) => t.selected || controls.some((x) => x.id.startsWith(`${t.id}/`)))?.id);
  }
  const out: Control[] = [];
  const done = new Set<string>();
  for (const c of controls) {
    if (c.type !== "GuiTab") {
      out.push(c);
      continue;
    }
    const strip = parentOf(c.id);
    if (done.has(strip)) continue;
    done.add(strip);
    for (const t of strips.get(strip) ?? []) out.push({ ...t, selected: t.id === open.get(strip) });
  }
  return out;
}

/** "3,5,16-102": numbers in order, runs as ranges. */
function ranges(xs: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < xs.length; i++) {
    let j = i;
    while (j + 1 < xs.length && xs[j + 1] === (xs[j] ?? 0) + 1) j++;
    out.push(j > i ? `${xs[i]}-${xs[j]}` : String(xs[i]));
    i = j;
  }
  return out.join(",");
}

const CELL = /\[(\d+),(\d+)\]$/;

/**
 * The columns of each table control that are outside its frame on the screen.
 * SAP GUI gives a cell for every column, also those scrolled out of view to
 * the right (VA03's items: 103 columns, some 15 on screen); where the host
 * gives the place of the table and of its first row's cells, a column whose
 * cell lies wholly outside the table's frame is off screen. None when it does
 * not give them.
 */
function offScreenColumns(controls: Control[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const t of controls) {
    if (t.type !== "GuiTableControl" || t.left === undefined || !t.width) continue;
    const right = t.left + t.width;
    const off: number[] = [];
    for (const x of controls) {
      const m = CELL.exec(x.id);
      if (!m || m[2] !== "0" || parentOf(x.id) !== t.id || x.left === undefined || x.width === undefined) continue;
      if (x.left >= right || x.left + x.width <= t.left) off.push(Number(m[1]));
    }
    if (off.length) out.set(t.id, [...new Set(off)].sort((a, b) => a - b));
  }
  return out;
}

/** A selection screen's criterion a control belongs to: "SO_V01" for SO_V01-LOW, %_SO_V01_%_APP_%-TO_TEXT; else "". */
const criterion = (name: string) => /^%_(.+)_%_APP_%-[A-Z_]+$/.exec(name)?.[1] ?? /^(.+)-(LOW|HIGH)$/.exec(name)?.[1] ?? "";

/**
 * The window's controls with each field's LeftLabel kept only where it names that field, as the Web GUI reader
 * names it (surfaces/webgui/page rowName). SAP GUI gives a field with no label of its own the nearest label left of it
 * on its row, whatever it belongs to:
 *
 * - a selection screen's text of another criterion: KSB1's second column (the unit right of "Value TranCurr
 *   [__] to [__]") is not "to". It goes: the field keeps its tooltip, if any.
 * - the label of another field on its row, for a field that takes input: FB70's tax code right of "Tax Amount
 *   [____]" takes its tooltip, the words of what it takes, when it has one. A read-only field keeps it when its
 *   tooltip says something alike: the description of the field before it (MM03: Material [M-08] [Flatscreen ...],
 *   "Material Description"); else its tooltip (VA03: the currency right of "Net value [9.018,00]" is "SD Document
 *   Currency").
 *
 * Copies: the screen read stays as it was.
 */
function ownLabels(controls: Control[]): Control[] {
  // A text's criteria by the text: "to" (TO_TEXT) names no field but its own criterion's; a criterion's name names
  // no field of another criterion (a field of none, a description such as KSB1's layout name, keeps it).
  const texts = new Map<string, { to: boolean; of: string }[]>();
  const fields = new Set<string>();
  const labels = new Map<string, string>();
  for (const c of controls) {
    const sel = /^%_.+_%_APP_%-(TO_)?TEXT$/.exec(c.name);
    if (sel && esc(c.text)) texts.set(esc(c.text), [...(texts.get(esc(c.text)) ?? []), { to: !!sel[1], of: criterion(c.name) }]);
    const k = KIND.exec(last(c.id));
    if (!k) continue;
    if (k[1] === "lbl") labels.set(nameKey(parentOf(c.id), k[2]), esc(c.text));
    else fields.add(nameKey(parentOf(c.id), k[2]));
  }
  return controls.map((c) => {
    const label = esc(c.label);
    if (!label || !(INPUTS.has(c.type) || c.type === "GuiPasswordField")) return c;
    const of = texts.get(label);
    const own = criterion(c.name);
    if (of && !of.some((x) => x.of === own) && of.some((x) => x.to || own)) return { ...c, label: "" };
    const k = KIND.exec(last(c.id));
    const home = parentOf(c.id);
    // The label of a field in another subscreen, with no label of that text in the field's own or in a screen around
    // it: it goes, tooltip or not (MIGO: "Plant" of the order's plant, in a subscreen, came on the movement type and
    // special stock left of it). A label of the parent screen still names a field of its subscreen (an item's plant).
    const owners = k && labels.get(nameKey(home, k[2])) !== label ? [...labels].filter(([, t]) => t === label).map(([f]) => f) : [];
    const around = (f: string) => {
      const p = keyHome(f);
      return p === home || home.startsWith(`${p}/`);
    };
    if (owners.some((f) => fields.has(f)) && !owners.some(around) && !(c.changeable !== true && alike(esc(c.tip), label)))
      return { ...c, label: "" };
    if (!esc(c.tip) || !k || labels.get(nameKey(home, k[2])) === label) return c;
    if (c.changeable !== true && alike(esc(c.tip), label)) return c;
    for (const [field, text] of labels) if (text === label && fields.has(field) && field !== nameKey(home, k[2]) && keyHome(field) === home) return { ...c, label: "" };
    return c;
  });
}

export function fullView(s: Screen): string {
  const out = [`TRANSACTION ${s.transaction}  PROGRAM ${s.program}  SCREEN ${s.screen}`];
  for (const w of s.windows) {
    out.push(`WINDOW ${w.id}  "${esc(w.title)}"`);
    const off = offScreenColumns(w.controls);
    for (const c of forTabs(ownLabels(w.controls))) out.push(...controlLines(c, off.get(c.id)));
  }
  return out.join("\n");
}
