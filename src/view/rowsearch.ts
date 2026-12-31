/**
 * The rows of a grid, table control, tree or list that hold a value, among all its rows: `sap_look` with
 * "id" and "query". SAP GUI and Web GUI hold only the rows in view, so the control is read as a read of
 * rows reads it (view/rows.ts: scroll, read, scroll on; a table control goes back to where it was), a page
 * of MAX_READ_ROWS rows at a time, and only the rows that match are answered, with their numbers.
 *
 * Before, a query with an id searched the rows in view: in OBA4 the agent read 9 of 260 rows, saw one entry
 * for company code 1000 and answered that it had only that one (bench 2026-12-15, SAP-137). Agents asked for
 * "a row filter on a column value (e.g. VKORG=1710)" in 8 runs: a term `<column>=<value>` matches the rows
 * whose cell in that column is the value (any case; `*` stands for any text; a checkbox is "x" or "yes" ticked, "" or "no" not; SAP-151); a
 * column is named by id, field name or title, as "cols" names it (view/rows.ts onlyColumns); when no cell is the value, the cells that
 * hold it as a word or with leading zeros are named (SAP-152). Any other term,
 * or one whose column the control does not have, matches a row that holds its text. "a|b": either; "A=1&B=2": both
 * (SAP-161). A grid's columns empty in every row found are named in its line, not repeated.
 */
import { hasPosition, legendColumns, MAX_READ_ROWS, pickColumns, POSITION_BUTTON, positionCall, rowControls, SEARCH_ROWS, VIEW_BUDGET } from "../core/reads.js";
import { spans } from "./compact.js";
import { listCells, listColumnOf, listHeading, onlyColumns, type Page, type Row, selectionBox } from "./rows.js";

/** The most rows one search reads. A longer control is searched in parts: the answer names the call that goes on. */
export { SEARCH_ROWS };

/** One term of a query: a text, or a value in a column. */
type Term = { text: string } | { col: string; value: string; text: string };

/** A read's answer (view/rows.ts readRows) taken apart again. */
interface Answer extends Page {
  /** A list's title lines as the read wrote them, when `titles` has each cell's column put back. */
  shownTitles?: string[];
  /** The columns of the lines written without braces, when the read says them. */
  plainCols?: string;
  /** Its notes: the lines in parentheses after the head and after the rows. */
  notes: string[];
  /** Runs of blank rows a read folds to one line, "  rows A to B: (empty)": rows read, not the end of the control. */
  blank: { from: number; to: number }[];
}

const ROW = /^ {2}row (\d+)((?: \((?:selected|total)\))*): /;

/** A text without the quotes around it: by index, not a regular expression that runs slow on many quotes. */
export function unquoted(t: string): string {
  const q = (c: string | undefined) => c === '"' || c === "'" || c === "`";
  let a = 0;
  let b = t.length;
  while (a < b && q(t[a])) a++;
  while (b > a && q(t[b - 1])) b--;
  return t.slice(a, b);
}

/** One term: "Col=value" is a value in a column, anything else a text. */
const termOf = (t: string): Term => {
  const m = /^([^=]*?[^=\s])\s*=\s*(.*)$/.exec(t);
  return m ? { col: m[1] ?? "", value: unquoted(m[2] ?? ""), text: t } : { text: t };
};

/** An "&" that joins two terms: one before another "<column>=". A value's own "&" ("R&D") is not followed by one. */
const AND = /\s*&\s*(?=[^=&|]*[^=\s&|]\s*=)/;

/**
 * The groups of a query: "a|b" is either, "A=1&B=2" both (a row matches when it matches every term of a group).
 * Agents asked for AND of several "<column>=<value>" on composite keys (V_T683V's sales org, channel and division;
 * field tests 2026-12-15 and 2026-12-16, SAP-161).
 */
export function groupsOf(query: string): Term[][] {
  return query
    .split("|")
    .map((t) => unquoted(t.trim()).trim())
    .filter(Boolean)
    .map((part) =>
      part
        .split(AND)
        .map((t) => unquoted(t.trim()).trim())
        .filter(Boolean)
        .map(termOf),
    )
    .filter((g) => g.length);
}

/** The terms of a query, all groups together. */
export function termsOf(query: string): Term[] {
  return groupsOf(query).flat();
}

/**
 * The index of a control's own line in its view, after the header and the lines under it. Not the user's notation
 * ("NUMBERS 1.234,56 ...", SAP GUI with a decimal comma): taken for the control's line, SE16N's grid had no rows,
 * and a query searched its view's lines, not its 499 rows (field test 2026-12-16, SAP-146).
 */
const ownLine = (lines: string[]): number => lines.findIndex((l, i) => i > 0 && !/^(?:WINDOW|NUMBERS|PAGE|POPUP) /.test(l) && !l.startsWith(" ") && !l.startsWith("("));

/**
 * A read's answer as a page: the lines before the control's own line, that line, its titles, rows and notes. A tree's
 * lines have no numbers: they are the rows from the first one its note names ("rows 200 to 399 of 900"), else `start`.
 */
export function answerPage(text: string, start = 0): Answer {
  const lines = text.split("\n");
  const at = ownLine(lines);
  const head = lines[at] ?? "";
  const kind = (/ {2}(grid|table|tree|list) {2}/.exec(head)?.[1] ?? "other") as Page["kind"];
  const titles: string[] = [];
  const rows: Row[] = [];
  const notes: string[] = [];
  const blank: { from: number; to: number }[] = [];
  const nodes: string[] = [];
  for (const l of lines.slice(at + 1)) {
    const run = /^ {2}rows (\d+) to (\d+): \(empty\)$/.exec(l);
    if (l.startsWith("  (")) notes.push(l.trim());
    else if (run) blank.push({ from: Number(run[1]), to: Number(run[2]) });
    else if (l.startsWith("  columns: ") || /^ {2}title \d+: /.test(l)) titles.push(l);
    else if (ROW.test(l)) rows.push({ n: Number(ROW.exec(l)?.[1]), text: l });
    else if (kind === "tree" && l.startsWith("  ")) nodes.push(l);
  }
  // A list in its heading's columns (view/rows.ts): each cell's column put back, as the search reads cells by it.
  const cols = kind === "list" ? /Rows without braces have their cells in columns ([\d,]+)/.exec(notes.join(" "))?.[1]?.split(",").map(Number) : undefined;
  let shownTitles: string[] | undefined;
  if (cols) {
    shownTitles = [...titles];
    titles.splice(0, titles.length, ...titles.map((t) => withColumns(t, cols)));
    for (const r of rows) {
      r.plainCols = cols.join(",");
      const back = withColumns(r.text, cols);
      if (back !== r.text) {
        r.plain = r.text;
        r.text = back;
      }
    }
  }
  // Numbered by the read, not from 0 on each page: else a search from row 200 matched none of them.
  const first = Number(/^\(rows (\d+) to \d+/.exec(notes.at(-1) ?? "")?.[1] ?? start);
  nodes.forEach((text, i) => rows.push({ n: first + i, text }));
  const total = Number(/\bof (\d+)\b/.exec(notes.at(-1) ?? "")?.[1] ?? Number.NaN);
  return { head, frame: lines.slice(0, Math.max(0, at)), kind, titles, rows, total: Number.isNaN(total) ? undefined : total, notes, blank, ...(shownTitles && cols ? { shownTitles, plainCols: cols.join(",") } : {}) };
}

/** A list line written in its heading's columns ("a |  | c"), each cell with its column again ("a {3} | c {15}"); any other line as it is. */
function withColumns(line: string, cols: number[]): string {
  const m = /^( {2}(?:row|title) \d+: )(.*)$/.exec(line);
  if (!m) return line;
  const parts = (m[2] ?? "").split(" | ");
  if (parts.length > cols.length || parts.some((p) => / \{\d+\}$/.test(p))) return line;
  const cells = parts.flatMap((p, i) => (p ? [`${p} {${cols[i]}}`] : []));
  return cells.length ? `${m[1]}${cells.join(" | ")}` : line;
}

/** The text of a row after its number, without a list cell's column in braces. */
const bodyOf = (row: string): string => row.replace(/^ {2}row \d+(?: \((?:selected|total)\))*: /, "").replace(/ \{\d+\}(?= \||$)/g, "");

/** A cell value as a term compares it: without quotes around it, any case; a checkbox "[x]" is "x", "[ ]" is "". */
const plain = (v: string): string => {
  const t = v.trim().replace(/^"(.*)"$/, "$1").trim();
  const box = /^\[([xX ]?)\]$/.exec(t);
  return (box ? (box[1] ?? "").trim() : t).toLowerCase();
};

/** Does `want` (plain, `*` for any text) equal the text `cell`? */
function like(cell: string, want: string): boolean {
  if (!want.includes("*")) return plain(cell) === want;
  const re = new RegExp(`^${want.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "s");
  return re.test(plain(cell));
}

/**
 * A cell of a row as a term reads it: its text, and what a table control's legend says it is (a checkbox or radio
 * button, a dropdown). A grid's, list's or Web Dynpro table's cell is its text alone.
 */
interface Cell {
  v: string;
  /**
   * "unknown": a column the view names with no cell in the row, whose content it does not show. "across": a list's
   * cell that lies across this column and the one it was given to. "cut": a list's cell under a heading cut at the
   * screen's right edge, which may be cut too. `why` says the doubt of the last two.
   */
  kind?: "box" | "dropdown" | "unknown" | "across" | "cut";
  why?: string;
}

/** The words a term on a checkbox takes for ticked, and for not ticked ("Required=" too). */
const TICKED = ["x", "yes", "ticked", "checked", "selected", "true", "on"];
const UNTICKED = ["", "no", "unticked", "not ticked", "unchecked", "not checked", "false", "off"];

/** Why a dropdown's cell says nothing of a value: it shows the entry's text, and its key only when two entries share it. */
const DROPDOWN = "it is a dropdown, which shows its entries' texts and not their keys: search by the text shown";
/** Why a dropdown's cell that may be "key text" says nothing of a value that is one part of it. */
const KEYED = ', which may be a key and its text ("A Same")';
/** Why a cell the view does not show says nothing: an icon without a tooltip, or buttons that all say the same. */
const UNSHOWN = "the view does not show what its cells hold (an icon without a tooltip, or buttons that all say the same)";

/**
 * Does the cell hold `value`: true, false, or why its form says nothing of it. Before, a table control's ticked box
 * ("Required [x]") was compared whole, and "Required=X" answered "no row matches … (all rows read)" next to two
 * ticked rows (V/08, release check 2026-12-16, SAP-151). What the search cannot read is said, never "no match".
 */
function compare(cell: Cell, value: string): boolean | string {
  if (cell.kind === "unknown") return UNSHOWN;
  const want = plain(value);
  const t = cell.v.trim().replace(/^"(.*)"$/, "$1").trim();
  // A list cell the column may own or not: the value in it is a doubt, never a match nor "no match" (SAP-198).
  if (cell.kind === "across") return like(t, want) ? (cell.why ?? true) : false;
  // A cell that may be cut ("16.12.20" for 16.12.2026): a match only when every text it may start matches too
  // ("16.*"), a doubt when one may ("16.12.2026", "*20", even "16.12.20"), else no match ("17.*"). Before, a cut cell
  // equal to the value, or to a pattern ("*20"), matched: "N rows match (all rows read)" with no date ending in 20.
  if (cell.kind === "cut") {
    if (want.endsWith("*") && like(t, want)) return true;
    const head = plain(t);
    const first = want.split("*")[0] ?? "";
    const may = !!head && (want.includes("*") ? head.startsWith(first) || first.startsWith(head) : want.startsWith(head));
    return may ? (cell.why ?? false) : false;
  }
  // A box, bare or with its label ("[x] Select line": a classic list's, a Web Dynpro cell's checkbox and text).
  const box = /^\[([xX ]?)\](?: (.*))?$/.exec(t);
  if (box || cell.kind === "box") {
    // A box column's cell the view left out is a box not ticked.
    const on = box ? !!box[1]?.trim() : /^x$/i.test(t);
    if (box?.[2] && (like(t, want) || like(box[2], want))) return true;
    if (want.includes("*")) return like(on ? "x" : "", want);
    if (TICKED.includes(want)) return on;
    if (UNTICKED.includes(want)) return !on;
    return `it is a checkbox, and "${value}" is neither ticked ("X", "yes") nor not ticked ("", "no")`;
  }
  if (like(t, want)) return true;
  // A dropdown's cell: its entry's text, or its key and text ("A Same") when another entry has the same text. A blank
  // one holds no entry. Its key is not always shown: a value that is no text may be a key (searchRows drops this doubt
  // when the value is the text of a row). Not a word of a text ("Standard" of "Standard Order"): a part of "A Same" is
  // a doubt, not a match.
  if (cell.kind === "dropdown") {
    if (!t) return false;
    const key = /^([^\sa-z]{1,4}) (.+)$/.exec(t);
    if (key && (like(key[1] ?? "", want) || like(key[2] ?? "", want))) return `the value is a part of its cell${KEYED}`;
    return DROPDOWN;
  }
  // An icon: its tooltip (Web GUI, a table control's label), or SAP's code with or without its quick info ("@08\QReleased@").
  const tip = /^icon "(.*)"$/.exec(t)?.[1];
  if (tip !== undefined) return like(tip, want) || (/^@[0-9a-z]{2}@?$/.test(want) ? "it shows an icon by its tooltip, not by its code" : false);
  const code = /^(@[0-9A-Z]{2})(?:\\Q([^@]*))?@$/i.exec(t);
  if (code) {
    if (/^@[0-9a-z]{2}@?$/.test(want) || want === "@*") return like(`${code[1]}@`, want.endsWith("@") || want.includes("*") ? want : `${want}@`);
    return code[2] ? like(code[2], want) : "it shows an icon by its code, not by its text";
  }
  // A flag of a grid or list ("X" or blank): what a checkbox's words say of it. A blank is told from an empty text by nothing.
  if (/^x$/i.test(t) && TICKED.includes(want)) return true;
  if (!t && want && UNTICKED.includes(want)) return `the cell is blank, a checkbox not ticked or an empty text: "<column>=" finds blank cells`;
  return false;
}

/** Is `cell` (plain) the number `want` with leading zeros ("0000000100" for "100")? */
const padded = (cell: string, want: string): boolean => /^\d+$/.test(want) && /^0+\d+$/.test(cell) && cell.replace(/^0+(?=\d)/, "") === want.replace(/^0+(?=\d)/, "");

/**
 * The cells of `cells` that hold `value` but are not it: a text cell, a value of two characters at least, no `*`.
 * A term matches the whole cell, and "View=Accounting" answered "no row matches" next to "Accounting 1" and
 * "Accounting 2": the agent took it for no Accounting view (open-ended set 2026-12-16, SAP-152). Only as a word of
 * the cell, or as the same number with leading zeros: "100" inside "1000" is another key, not a near miss.
 */
function holding(cells: Cell[], value: string): string[] {
  const want = plain(value);
  if (want.length < 2 || want.includes("*")) return [];
  const word = new RegExp(`(^|[^\\p{L}\\p{N}])${want.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}\\p{N}]|$)`, "u");
  return cells
    .filter((c) => !c.kind && !/^\[[xX ]?\]/.test(c.v.trim()) && (word.test(plain(c.v)) || padded(plain(c.v), want)))
    .map((c) => c.v.trim().replace(/^"(.*)"$/, "$1").trim());
}

/** The most runs of rows, and of cell texts, a near miss names. */
const NEAR_RUNS = 8;
const NEAR_TEXTS = 3;

/**
 * The line that names the cells holding a term's value that matched none: "rows 20-21 hold "Accounting" in column
 * View, not as the whole cell ("Accounting 1", "Accounting 2"): "View=Accounting*" finds them".
 */
function nearLine(t: { col: string; value: string }, near: Map<number, string>): string {
  const ns = [...near.keys()].sort((x, y) => x - y);
  const runs = spans(ns).split(",");
  const texts = [...new Set(ns.map((n) => near.get(n) ?? ""))];
  const want = plain(t.value);
  const low = texts.map((x) => x.toLowerCase());
  // The same number with leading zeros: that cell, not "*100" (which finds 1100 too).
  const pattern =
    texts.length === 1 && padded(low[0] ?? "", want)
      ? (texts[0] ?? "")
      : low.every((x) => x.startsWith(want))
        ? `${t.value}*`
        : low.every((x) => x.endsWith(want))
          ? `*${t.value}`
          : `*${t.value}*`;
  const where = runs.length > NEAR_RUNS ? `${ns.length} rows (${runs.slice(0, NEAR_RUNS).join(",")},...) hold` : ns.length === 1 ? `row ${ns[0]} holds` : `rows ${runs.join(",")} hold`;
  const shown = `${texts.slice(0, NEAR_TEXTS).map((x) => JSON.stringify(x)).join(", ")}${texts.length > NEAR_TEXTS ? ", ..." : ""}`;
  return `${where} ${JSON.stringify(t.value)} in column ${t.col}, not as the whole cell (${shown}): ${JSON.stringify(`${t.col}=${pattern}`)} finds ${ns.length === 1 ? "it" : "them"}`;
}

/** The verdict of the cells of a row in a term's column: a match in any, else why one says nothing, else none. */
function judge(cells: Cell[], value: string): boolean | string {
  const all = cells.map((c) => compare(c, value));
  return all.includes(true) || (all.find((v) => typeof v === "string") ?? false);
}

/**
 * The cells of a table control's row, "Title=value" or "Title [x]", split at "; ": a part that does not start with
 * the title of a column of `titles` (lower case; a value that holds "; ") belongs to the cell before it.
 */
function tableCells(body: string, titles: string[]): string[] {
  const out: string[] = [];
  for (const part of body.split("; ")) {
    const cell = tableCell(part);
    const own = (part.includes("=") || / \[[xX ]\]$/.test(part)) && (!titles.length || titles.includes(cell.title));
    if (!own && out.length) out[out.length - 1] += `; ${part}`;
    else out.push(part);
  }
  return out;
}

/** A table control's cell taken apart: its column's title (lower case), its number when titles repeat, its value. */
function tableCell(c: string): { title: string; index?: number; v: string } {
  const box = /^([^=]*?) \[([xX ])\]$/.exec(c);
  const at = c.indexOf("=");
  const head = box ? (box[1] ?? "") : at < 0 ? c : c.slice(0, at);
  const n = / \[col (\d+)\]$/.exec(head);
  return { title: (n ? head.slice(0, n.index) : head).trim().toLowerCase(), ...(n ? { index: Number(n[1]) } : {}), v: box ? `[${box[2]}]` : at < 0 ? "" : c.slice(at + 1) };
}

/**
 * The cells of row `row` in column `col`, or undefined when the page has no such column. A list's columns are
 * named by its heading: its title rows, else `heading`, a row of the list that names the column.
 */
function cellsIn(page: Answer, row: Row, col: string, heading: Row | undefined): Cell[] | undefined {
  // Columns named in the head ("; columns: A | B"), cells " | " apart: a Web Dynpro table, a tree with columns.
  // Before, a Web Dynpro table's column was not found and the row's whole text was compared to the value.
  if (page.kind === "tree" || (page.kind === "table" && !page.titles.some((t) => t.startsWith("  columns: ")))) {
    const tail = /; columns: (.*)$/.exec(page.head)?.[1];
    if (!tail) return undefined;
    const names = tail.replace(/; empty: .*$/, "").split(" | ");
    const { picked } = pickColumns(
      names.map((title, index) => ({ id: "", title, index })),
      [col.toLowerCase()],
    );
    if (!picked.length) return undefined;
    const cells = bodyOf(row.text)
      .replace(/ {2}\(selected\)$/, "")
      .replace(/ {2}\{node [^}]*\}$/, "")
      .split(" | ");
    return picked.map((c) => ({ v: (cells[c.index] ?? "").replace(/^\s*(?:\[[-+]\] )?/, "") }));
  }
  if (page.kind === "table") {
    // The legend names each column "N Title=cell id": a checkbox's cells are "chk…", a radio button's "rad…", a
    // dropdown's "cmb…". A column of the legend with no cell in the row is blank (a box not ticked).
    const legend = legendColumns(page.titles.find((t) => t.startsWith("  columns: ")) ?? "").map((c) => ({ ...c, title: c.title.toLowerCase() }));
    const want = col.trim().toLowerCase();
    const { picked } = pickColumns(legend, [want]);
    if (legend.length && !picked.length) return undefined;
    const body = bodyOf(row.text).replace(/ {2}\(selected\)$/, "");
    const blank = body === "(empty)";
    const cells = blank ? [] : tableCells(body, legend.map((c) => c.title)).map(tableCell);
    const kindOf = (id: string): Cell["kind"] => (/^(?:chk|rad)/.test(id) ? "box" : /^cmb/.test(id) ? "dropdown" : undefined);
    if (!picked.length) return cells.filter((c) => c.title === want).map((c) => ({ v: c.v }));
    return picked.flatMap((p) => {
      const kind = kindOf(p.id);
      const own = cells.filter((c) => (c.index !== undefined ? c.index === p.index : c.title === p.title));
      if (own.length) return own.map((c) => ({ v: c.v, ...(kind ? { kind } : {}) }));
      // No cell in the row: blank (a box not ticked), unless the view does not show what the column holds: a column
      // named with no cell id (Web GUI draws no cell for an icon without a tooltip), or one of buttons that all say
      // the same (the view leaves them out). A row blank in every column is blank.
      if (!blank && (!p.id || /^btn/.test(p.id))) return [{ v: "", kind: "unknown" as const }];
      return [{ v: "", ...(kind ? { kind } : {}) }];
    });
  }
  const titles = page.kind === "list" && !page.titles.length && heading ? [heading.text.replace(/^ {2}row (\d+): /, "  title $1: ")] : page.titles;
  const one = onlyColumns({ ...page, titles, rows: [row] }, [col]);
  if (one.said?.startsWith("no column ")) return page.kind === "list" ? cutCells(titles, row, col) : undefined;
  const got = one.rows[0];
  if (!got) {
    // A list line with no cell in the column: blank there when it is a line of values (as many cells as half the
    // heading at least), not a line of the list's header ("Table: T001B").
    const heads = Math.max(0, ...titles.map((t) => t.split(" | ").length));
    if (page.kind !== "list") return [{ v: "" }];
    return [...(bodyOf(row.text).split(" | ").length * 2 < heads ? [] : [{ v: "" }]), ...acrossCells(titles, row, col, "")];
  }
  const body = got.text.replace(/^ {2}row \d+(?: \((?:selected|total)\))*: /, "");
  if (body === "(empty)") return [{ v: "" }];
  if (page.kind === "list") return [...body.split(" | ").map((c) => ({ v: c.replace(/ \{\d+\}$/, "") })), ...acrossCells(titles, row, col, body)];
  return body.split(" | ").map((v) => ({ v }));
}

/** A list row's cells with their columns ("Chef,H. {15}"); none when its cells have no columns. */
const rowCells = (row: Row) => listCells(row.text.replace(/^ {2}row \d+(?: \((?:selected|total)\))*: /, ""));

/**
 * The cells of a list row given to another column that also lie under column `col` (by title): each a doubt, said
 * when it holds the value. A heading's columns are cut where the next title starts, and a cell longer than its
 * title's span (a name under "EKNAM", an amount aligned right) can belong to either. Before, such a cell was the
 * other column's alone, and the term answered "no row matches (all rows read)" with the value under its title
 * (SAP-198). `kept`: the row's cells in the column, as onlyColumns kept them.
 */
function acrossCells(titles: string[], row: Row, col: string, kept: string): Cell[] {
  const name = col.trim().toLowerCase();
  const { spans: all } = listHeading(titles, [name]);
  const mine = all.filter((s) => s.title.trim().toLowerCase() === name);
  if (!mine.length) return [];
  const own = new Set(kept.split(" | "));
  return rowCells(row).flatMap((cell) => {
    if (own.has(`${cell.text} {${cell.c}}`) || selectionBox(cell, all)) return [];
    const end = cell.c + Math.max(1, cell.text.length);
    const under = mine.find((s) => Math.min(end, s.to) - Math.max(cell.c, s.from) > 0);
    if (!under) return [];
    const other = listColumnOf(cell, all);
    const why = `its cell ${JSON.stringify(cell.text)} {${cell.c}} lies across columns ${under.title}${other && other !== under ? ` and ${other.title}` : ""}, and the heading does not tell which holds it`;
    return [{ v: cell.text, kind: "across" as const, why }];
  });
}

/**
 * The cells of a list row under a heading's last title when `col` starts with it: a heading cut at the screen's
 * right edge ("Start da" for "Start date", SM37 on SAP GUI), whose cells may be cut too ("17.12.20"). Undefined
 * when `col` is no such column. Before, the column was not found, the value was searched as text, and the cut cells
 * answered "no row matches (all rows read)" (SAP-198). Not a whole title that `col` only starts ("Status" for
 * "Status code"): its cells go further than it.
 */
function cutCells(titles: string[], row: Row, col: string): Cell[] | undefined {
  const name = col.trim().toLowerCase();
  const { spans: all } = listHeading(titles, [name]);
  const last = all.at(-1);
  const t = last?.title.trim().toLowerCase() ?? "";
  if (!last || t.length < 2 || name.length <= t.length || !name.startsWith(t)) return undefined;
  // Cut at the edge: no cell under it goes further than its title. A cell that ends with it may be cut; one that
  // ends before it is whole. A cell that goes further: the title is whole, and another column than `col`.
  const edge = last.from + last.title.length;
  const under = rowCells(row).filter((cell) => listColumnOf(cell, all) === last);
  if (under.some((cell) => cell.c + cell.text.length > edge)) return undefined;
  const why = `its heading ${JSON.stringify(last.title)} is cut at the screen's right edge, and its cells may be cut too`;
  return under.map((cell) => (cell.c + cell.text.length === edge ? { v: cell.text, kind: "cut" as const, why } : { v: cell.text }));
}

/** The row of a list that names a column of a term: its heading, when the list has no title rows apart. */
function headingOf(rows: Row[], terms: Term[]): Row | undefined {
  const names = terms.flatMap((t) => ("col" in t ? [t.col.toLowerCase()] : []));
  if (!names.length) return undefined;
  return rows.find((r) => bodyOf(r.text).split(" | ").some((c) => names.includes(c.trim().toLowerCase())));
}

/** Is the view of one control (sap_look with "id") that of a grid, table control, tree or list? Not a container's, which holds others' lines. */
export function hasRows(view: string): boolean {
  const own = ownLine(view.split("\n"));
  return rowControls(view).some((c) => c.at === own);
}

/** What a search may ask of the screen beyond the control's rows. */
export interface SearchMore {
  /** The id of the screen's Position button (a maintenance view's VIM_POSI_PUSH), asked only when rows are left. */
  position?: () => Promise<string | undefined>;
}

/** The id of a maintenance view's Position button in a view of the screen, if it has one. */
export function positionButton(view: string): string | undefined {
  return hasPosition(view) ? POSITION_BUTTON : undefined;
}

/** Is `col` the first column of the control a read shows (a table control's legend, a grid's head)? */
function isFirstColumn(page: Answer, col: string): boolean {
  const want = col.trim().toLowerCase();
  if (page.kind === "table") {
    const legend = legendColumns(page.titles.find((t) => t.startsWith("  columns: ")) ?? "").map((c) => ({ ...c, title: c.title.toLowerCase() }));
    if (!legend.length) return false;
    const { picked } = pickColumns(legend, [want]);
    return picked.some((p) => p.index === Math.min(...legend.map((c) => c.index)));
  }
  const names = /; columns: (.*)$/.exec(page.head)?.[1]?.split(" | ");
  if (!names?.length) return false;
  return pickColumns(headColumns(names), [want]).picked.some((p) => p.index === 0);
}

/** The columns a head names ("VBELN=Order | KSCHL"): a grid's are "id=title", another control's a title. */
const headColumns = (names: string[]) =>
  names.map((n, index) => {
    const m = /^([A-Z0-9_/-]+)=(.*)$/.exec(n.trim());
    return m ? { id: m[1] ?? "", title: m[2] ?? "", index } : { id: "", title: n.trim(), index };
  });

/**
 * A grid's head and rows without the columns empty in every row, but those `named` (the terms' columns): the head
 * names them ("; empty in these rows: A | B"), as a view of the grid does (view/compact.ts). Undefined when none is
 * empty, or the rows do not have the head's cells.
 */
function foldEmpty(head: string, rows: Row[], named: string[]): { head: string; rows: Row[] } | undefined {
  const at = head.indexOf("; columns: ");
  if (at < 0 || head.includes("; empty in these rows: ")) return undefined;
  const cols = head.slice(at + 11).split(" | ");
  // A column a term names stays, also empty: "Blocked=" finds the rows blank there.
  const { picked } = pickColumns(headColumns(cols), named.map((n) => n.trim().toLowerCase()));
  const kept = new Set(picked.map((p) => p.index));
  const split = rows.map((r) => /^( {2}row \d+(?: \((?:selected|total)\))*: )(.*)$/.exec(r.text));
  if (split.some((m) => !m || (m[2] ?? "").split(" | ").length !== cols.length)) return undefined;
  const cells = split.map((m) => (m?.[2] ?? "").split(" | "));
  const empty = cols.map((_, c) => !kept.has(c) && cells.every((r) => !(r[c] ?? "").trim()));
  if (!empty.some(Boolean) || empty.every(Boolean)) return undefined;
  const keep = cols.map((_, c) => c).filter((c) => !empty[c]);
  return {
    head: `${head.slice(0, at + 11)}${keep.map((c) => cols[c]).join(" | ")}; empty in these rows: ${cols.filter((_, c) => empty[c]).join(" | ")}`,
    rows: rows.map((r, i) => ({ ...r, text: `${split[i]?.[1] ?? ""}${keep.map((c) => cells[i]?.[c] ?? "").join(" | ")}` })),
  };
}

export interface SearchResult {
  text: string;
  /** Rows that match. */
  found: number;
}

/** The most matching rows one answer shows: as many as a read of rows, and no more characters than a view. */
export const SHOWN_ROWS = MAX_READ_ROWS;

/** Reads a range of rows, as sap_look with "rows" does; with `cols`, those columns (a table control scrolls sideways to them). */
export type RowReader = (from: number, to: number, cols?: string[]) => Promise<string>;

/** The most reads of the columns out of view one search makes: a screen of columns each (MIGO's items: 62 columns, 5 screens). */
const MAX_PASSES = 8;
/** The most time those reads take in all: on Web GUI a screen of columns costs 1 to 5 s. */
const PASS_MS = 15_000;
/** The most rows those reads read in all: on a long table each is a read of every row again, slow on Web GUI. */
const PASS_ROWS = 600;

/** A note of a read that says a part was not read: SAP did not show it or scroll to it. */
const SHORT = / not read\b| not on show\b|not scrolled/;

/**
 * The columns of a table control a read of rows leaves out, by number: Web GUI draws only the columns in view, and
 * the legend says "62 more to the right (columns 13-74; ...)". SAP GUI's reads hold every column.
 */
export function hiddenColumns(page: Page): number[] {
  if (page.kind !== "table") return [];
  const legend = page.titles.find((t) => t.startsWith("  columns: ")) ?? "";
  return [...legend.matchAll(/; \d+ more to the (?:left|right) \(columns ([\d,-]+);/g)].flatMap((m) =>
    (m[1] ?? "").split(",").flatMap((r) => {
      const [a, b = a] = r.split("-").map(Number);
      return a === undefined || b === undefined || Number.isNaN(a) || Number.isNaN(b) ? [] : Array.from({ length: b - a + 1 }, (_, i) => a + i);
    }),
  );
}

/** Columns out of view a legend counts without their numbers ("63 more to the right (set and ..."): not searched. */
const uncounted = (page: Page): number => {
  if (page.kind !== "table") return 0;
  const legend = page.titles.find((t) => t.startsWith("  columns: ")) ?? "";
  return [...legend.matchAll(/; (\d+) more to the (?:left|right) \((?!columns [\d,-]+;)/g)].reduce((n, m) => n + Number(m[1]), 0);
};

/** The titles a legend names among the columns out of view ("; 62 more to the right (...): Material, Plant, ..."), lower case. */
const offViewNames = (page: Page): string[] => {
  if (page.kind !== "table") return [];
  const legend = page.titles.find((t) => t.startsWith("  columns: ")) ?? "";
  return [...legend.matchAll(/; \d+ more to the (?:left|right) \([^)]*\): ([^;]*)/g)].flatMap((m) =>
    (m[1] ?? "")
      .split(", ")
      .map((n) => n.trim().toLowerCase())
      .filter((n) => n && n !== "..."),
  );
};

/** The titles of the columns a read has in view, lower case. */
const inViewNames = (page: Page): string[] => legendColumns(page.titles.find((t) => t.startsWith("  columns: ")) ?? "").map((c) => c.title.toLowerCase());

/**
 * The parts of a read's note that say a part was not read, without the rest of the note (its range, how rows are
 * numbered): the answer says those once. Before, the whole note went in, and the answer said it twice.
 */
const shortOf = (note: string): string[] =>
  note
    .replace(/^\(|\)$/g, "")
    .split(/(?<=\.)\s+|; /)
    .filter((s) => SHORT.test(s))
    .map((s) => s.replace(/\.$/, ""));

/** Rows `from` to `to` read page by page with `cols`: the pages, up to the control's end or a part not read. */
async function readSpan(read: RowReader, from: number, to: number, cols: string[]): Promise<{ pages: Answer[]; short: boolean }> {
  const pages: Answer[] = [];
  for (let next = from; next <= to; ) {
    const upTo = Math.min(to, next + MAX_READ_ROWS - 1);
    const page = answerPage(await read(next, upTo, cols), next);
    pages.push(page);
    if (page.notes.some((n) => SHORT.test(n))) return { pages, short: true };
    if (page.kind === "other" || (page.total !== undefined && upTo >= page.total - 1)) break;
    next = upTo + 1;
  }
  return { pages, short: false };
}

/** The cells of a table control's row ("Title=value; Title=value"); a grid's or list's row as one cell. */
const cellsOfRow = (page: Answer, row: Row): string[] => {
  const body = bodyOf(row.text).replace(/ {2}\(selected\)$/, "");
  if (body === "(empty)") return [];
  return page.kind === "table" ? body.split("; ") : [body];
};

/**
 * Searches rows `from` to `to` of control `id` (at most SEARCH_ROWS of them) for `query`. `read` reads a range of
 * rows, as sap_look with "rows" does; `cols`, when given, keeps only those columns of the rows answered.
 *
 * Every column is searched: a table control's columns out of view (Web GUI) are read too, by number, and a
 * column a term names by title is read so. Before, only the columns in view were searched, and MIGO's item with
 * Material 100-100 in column 47 answered "no row matches … (all rows read)" (bench 2026-12-16, SAP-150). What a
 * search could not check (rows past SEARCH_ROWS, rows SAP did not show, columns not reached) is said with the
 * answer, never "no row matches" alone: on VOV4's 13,498 rows, "no row matches among rows 0 to 999" read as none
 * in 5 runs (field test 2026-12-16, SAP-145).
 */
export async function searchRows(read: RowReader, id: string, query: string, from: number, to: number, cols?: string[], more: SearchMore = {}): Promise<SearchResult> {
  const groups = groupsOf(query);
  const terms = groups.flat();
  const q = JSON.stringify(query.trim());
  if (!terms.length) return { found: 0, text: `QUERY ${q}: nothing to find. "query" with an id is a text or "<column>=<value>" to find in its rows, e.g. "BUKRS=1000"; "a|b" finds either, "A=1&B=2" both.` };
  const end = Math.min(to, from + SEARCH_ROWS - 1);
  let first: Answer | undefined;
  let last: Answer | undefined;
  const rows: { page: Answer; row: Row }[] = [];
  const caveats: string[] = [];
  let next = from;
  // The last row read, blank ones included.
  let reached = from - 1;
  let done = false;
  while (next <= end) {
    const upTo = Math.min(end, next + MAX_READ_ROWS - 1);
    const page = answerPage(await read(next, upTo), next);
    first ??= page;
    last = page;
    const got = page.rows.filter((r) => r.n >= next && r.n <= upTo);
    for (const row of got) rows.push({ page, row });
    const runs = page.blank.filter((b) => b.to >= next && b.from <= upTo);
    reached = Math.max(reached, ...got.map((r) => r.n), ...runs.map((b) => Math.min(b.to, upTo)));
    // A part SAP did not show or scroll to: said, and the search stops there.
    const short = page.notes.filter((n) => SHORT.test(n));
    if (short.length) {
      caveats.push(...short.flatMap(shortOf));
      break;
    }
    // The end of the control: by its count when it says one, else a part with no rows. Not a part that ends short:
    // blank lines end one too (a run of blank rows folded to one line, a list's empty line), and the search stopped
    // there and said all rows were read.
    if (page.kind === "other" || (page.total !== undefined ? upTo >= page.total - 1 : !got.length && !runs.length)) {
      done = true;
      break;
    }
    next = upTo + 1;
  }
  if (!first || !last) return { found: 0, text: `QUERY ${q}: ${id} could not be read.` };
  const page = first;
  let heading = page.kind === "list" ? headingOf(rows.map((r) => r.row), terms) : undefined;
  // A list whose heading is one of its lines (SE16 on Web GUI), searched from past it: its heading is read apart.
  if (page.kind === "list" && !heading && from > 0 && !page.titles.length && terms.some((t) => "col" in t)) heading = headingOf(answerPage(await read(0, MAX_READ_ROWS - 1), 0).rows, terms);
  const readTo = Math.max(from - 1, ...rows.map((r) => r.row.n));

  // The columns terms name that the rows read do not have.
  const unknown = new Set<string>();
  for (const t of terms) if ("col" in t && rows.length && rows.every(({ page: p, row }) => row === heading || cellsIn(p, row, t.col, heading) === undefined)) unknown.add(t.col);
  // Columns out of view (Web GUI table control): read as the search goes on, their matches by row. Also when a part
  // of the rows was not read: the rows that were are searched in every column. Before, a read that stopped short
  // skipped them, and the answer named only the rows not read, as if the others were searched whole.
  const hidden = readTo < from ? [] : hiddenColumns(page);
  // The rows the reads of columns out of view read: those the search read. Not the blank lines after them, which a
  // table that shows all its rows does not scroll to ("not read").
  const passTo = readTo;
  // Rows a term's column could not be compared in, by term and why: said with the answer, never "no match" (SAP-151).
  // Only rows a group could match but for those cells: with "A=1&B=2", a row whose A is 2 says nothing of its B.
  const doubts = new Map<Term, Map<string, Set<number>>>();
  // The terms that matched a row in their column.
  const hits = new Set<Term>();
  const doubt = (t: Term, why: string, n: number) => {
    const by = doubts.get(t) ?? new Map<string, Set<number>>();
    doubts.set(t, by);
    by.set(why, (by.get(why) ?? new Set<number>()).add(n));
  };
  // The cells that hold a term's value but are not it, by term and row (SAP-152).
  const nears = new Map<Term, Map<number, string>>();
  const nearOf = (t: Term, cells: Cell[], n: number) => {
    if (!("col" in t)) return;
    const got = holding(cells, t.value);
    if (!got.length) return;
    const by = nears.get(t) ?? new Map<number, string>();
    nears.set(t, by);
    if (!by.has(n)) by.set(n, got[0] ?? "");
  };
  // A term's column read by its title out of view: its verdict in each row read, and the cell shown with a match.
  const byColumn = new Map<Term, Map<number, { v: boolean | string; cells: Cell[]; shown?: string }>>();
  // The cells out of view that hold a text term, by row and term.
  const byText = new Map<number, Map<Term, string[]>>();
  let unsearched: number[] = [];
  const passCaveats: string[] = [];
  // The last read that moved the table sideways; columns no read could bring into view; the table left sideways.
  let moved: Answer | undefined;
  // The reads of columns out of view: what their legends name tells a column out of view from one the table lacks.
  const passPages: Answer[] = [];
  const unreached = new Set<number>();
  let sideways = false;
  if (hidden.length) {
    // A column named by title (or field name) that is out of view: read by that name.
    const named = [...unknown];
    if (named.length) {
      const got = await readSpan(read, from, passTo, named);
      moved = got.pages[0];
      passPages.push(...got.pages);
      for (const p of got.pages)
        for (const row of p.rows) {
          if (row.n < from || row.n > passTo) continue;
          for (const t of terms) {
            if (!("col" in t) || !named.includes(t.col)) continue;
            const cells = cellsIn(p, row, t.col, undefined);
            if (cells === undefined) continue;
            unknown.delete(t.col);
            const inCol = byColumn.get(t) ?? new Map<number, { v: boolean | string; cells: Cell[]; shown?: string }>();
            byColumn.set(t, inCol);
            const v = judge(cells, t.value);
            inCol.set(row.n, { v, cells, ...(v === true ? { shown: bodyOf(onlyColumns({ ...p, rows: [row] }, [t.col]).rows[0]?.text ?? "") } : {}) });
          }
        }
      // Read, the column holds no match in those rows: known all the same.
      for (const t of terms) if ("col" in t && named.includes(t.col) && !unknown.has(t.col) && !byColumn.has(t)) byColumn.set(t, new Map());
      if (got.short) passCaveats.push(...got.pages.flatMap((p) => p.notes.flatMap(shortOf)));
    }
    // A text (or a column no read has): the columns out of view are read, a screen of them at a time, as far as
    // MAX_PASSES and PASS_ROWS allow; those not reached are said. Each read asks for all those left: the table
    // scrolls to bring the last of them in (surfaces/webgui/lists.ts columnsIntoView), and the rows hold those it then shows.
    // Columns it could not bring into view (past the end it scrolls to) are said too, and the next read goes on
    // with the others, from right to left.
    const texts = terms.filter((t) => !("col" in t) || unknown.has(t.col));
    let remaining = texts.length ? hidden.filter((c) => !unreached.has(c)) : [];
    const span = passTo - from + 1;
    let used = 0;
    const t0 = Date.now();
    for (let pass = 0; remaining.length && pass < MAX_PASSES && used + span <= PASS_ROWS && Date.now() - t0 < PASS_MS; pass++) {
      used += span;
      const ask = remaining;
      const got = await readSpan(read, from, passTo, ask.map(String));
      const now = got.pages[0];
      passPages.push(...got.pages);
      if (!now || got.short) break;
      moved = now;
      // Only the columns asked for are in the rows read ("cols"): others drawn with them are read by a later pass.
      const still = new Set(hiddenColumns(now));
      const reached = ask.filter((c) => !still.has(c));
      if (!reached.length) {
        // The table did not scroll to the last one asked for: those past the columns it shows now, on that side, are
        // said not reached; the others are asked for again.
        const drawn = legendColumns(now.titles.find((t) => t.startsWith("  columns: ")) ?? "").map((c) => c.index);
        const target = Math.max(...ask);
        const past = !drawn.length ? [] : target > Math.max(...drawn) ? ask.filter((c) => c > Math.max(...drawn)) : ask.filter((c) => c < Math.min(...drawn.filter((d) => d > 0)));
        for (const c of past.length ? past : [target]) unreached.add(c);
        remaining = remaining.filter((c) => !unreached.has(c));
        continue;
      }
      for (const p of got.pages)
        for (const row of p.rows) {
          if (row.n < from || row.n > passTo) continue;
          for (const t of texts) {
            const hit = cellsOfRow(p, row).filter((c) => c.toLowerCase().includes(t.text.toLowerCase()));
            if (!hit.length) continue;
            const by = byText.get(row.n) ?? new Map<Term, string[]>();
            byText.set(row.n, by);
            by.set(t, [...new Set([...(by.get(t) ?? []), ...hit])]);
          }
        }
      remaining = remaining.filter((c) => !reached.includes(c));
    }
    unsearched = texts.length ? hidden.filter((c) => remaining.includes(c) || unreached.has(c)) : [];
    // The table back to the columns it showed: a search changes nothing on the screen, and the next one starts there.
    const drawnBefore = legendColumns(page.titles.find((t) => t.startsWith("  columns: ")) ?? "").map((c) => c.index);
    const out = moved ? new Set(hiddenColumns(moved)) : undefined;
    const back = out ? drawnBefore.filter((c) => out.has(c)) : [];
    if (back.length) {
      const again = answerPage(await read(from, from, [String(Math.min(...back))]), from);
      sideways = hiddenColumns(again).some((c) => drawnBefore.includes(c));
    }
  }

  // A column a term names that no read found: out of view and not read (the legend names it among those out of view,
  // or not every column was read), else one the table does not have. Only the last is "No column": before, a column
  // the table did not scroll to was said not to exist, and the hint said to search it by its title, as just done.
  const offNames = new Set([page, ...passPages].flatMap(offViewNames));
  const allColumns = !unsearched.length && !uncounted(page);
  const unread = [...unknown].filter((c) => offNames.has(c.toLowerCase()) || !allColumns);
  for (const c of unread) unknown.delete(c);

  // Each row that matched: its row as read, and the cells out of view that matched, shown after it. A row matches
  // when every term of one group does; a term is judged in its column (in view, or read by title), else as text.
  // Rows blank in view, judged on the cells read out of view only: their "(empty)" is no text of theirs.
  const blank = new Set<number>();
  const verdict = (t: Term, p: Answer, row: Row): { v: boolean | string; cells?: Cell[]; add: string[] } => {
    if ("col" in t) {
      const pass = byColumn.get(t);
      if (pass) {
        const got = pass.get(row.n);
        return got ? { v: got.v, cells: got.cells, add: got.shown ? [got.shown] : [] } : { v: false, add: [] };
      }
      const cells = cellsIn(p, row, t.col, heading);
      if (cells) return { v: judge(cells, t.value), cells, add: [] };
    }
    const off = byText.get(row.n)?.get(t) ?? [];
    return { v: off.length > 0 || (!blank.has(row.n) && bodyOf(row.text).toLowerCase().includes(t.text.toLowerCase())), add: off };
  };
  const matches: { row: Row; add: string[] }[] = [];
  // The terms of a group that matched a row: a term true only in rows whose group failed still has its near misses said.
  const grouped = new Set<Term>();
  const judgeRow = (p: Answer, row: Row) => {
    const vs = new Map(terms.map((t) => [t, verdict(t, p, row)] as const));
    const of = (t: Term) => vs.get(t) ?? { v: false, add: [] };
    for (const t of terms) if (of(t).v === true) hits.add(t);
    const ok = groups.filter((g) => g.every((t) => of(t).v === true));
    for (const t of ok.flat()) grouped.add(t);
    if (ok.length) {
      matches.push({ row, add: [...new Set(ok.flat().flatMap((t) => of(t).add))].filter((c) => c && !row.text.includes(c)) });
      return;
    }
    for (const g of groups) {
      const no = g.filter((t) => of(t).v === false);
      // One term of the group false, the others true or not compared: its cells may hold the value (a near miss,
      // SAP-152).
      if (no.length === 1 && no[0] && "col" in no[0]) {
        const cells = of(no[0]).cells;
        if (cells) nearOf(no[0], cells, row.n);
      }
      // No term false: the terms not compared are why the row is not said to match.
      if (!no.length) for (const t of g) {
        const v = of(t).v;
        if (typeof v === "string") doubt(t, v, row.n);
      }
    }
  };
  for (const { page: p, row } of rows) if (row !== heading) judgeRow(p, row);
  // A row blank in the columns in view (Web GUI writes no line for it) that matched in a column out of view: judged
  // as a blank row of the first read.
  const listed = new Set(rows.map((r) => r.row.n));
  // Every row the column pass read, matched or not: its doubts and near misses are said too.
  const offRows = new Set<number>([...byText.keys(), ...[...byColumn.values()].flatMap((m) => [...m.keys()])]);
  for (const n of [...offRows].filter((x) => !listed.has(x))) {
    blank.add(n);
    judgeRow(page, { n, text: `  row ${n}: (empty)` });
  }
  matches.sort((x, y) => x.row.n - y.row.n);
  // The rows that did not match and that a term could not be compared in. A dropdown's: only when its value is the
  // text of no row, else it is a text, and those rows hold another.
  const matched = new Set(matches.map((m) => m.row.n));
  const unsure: string[] = [];
  for (const [t, by] of doubts) {
    if (!("col" in t)) continue;
    for (const [why, ns] of by) {
      if (hits.has(t) && (why === DROPDOWN || why.endsWith(KEYED))) continue;
      const left = [...ns].filter((n) => !matched.has(n)).sort((x, y) => x - y);
      if (left.length) unsure.push(`${left.length === 1 ? "row" : "rows"} ${spans(left)} not compared to ${JSON.stringify(t.text)}: in column ${t.col}, ${why}`);
    }
  }

  // A term that matched no row, whose value some cells hold: those cells, and the term that finds them.
  const near = [...nears].filter(([t]) => "col" in t && !grouped.has(t)).map(([t, by]) => nearLine(t as { col: string; value: string }, by));
  const nearText = near.length ? `${near.join("; ")}.` : "";
  const cap = (x: string) => `${x.charAt(0).toUpperCase()}${x.slice(1)}`;

  // "cols": the columns in view kept as a read keeps them (view/rows.ts onlyColumns), the cells out of view by title.
  // Before, a column out of view in "cols" was looked for in the first read's legend, which has only those in view:
  // "no column Material", with its cell in the row.
  const want = (cols ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean);
  const titleOf = (cell: string) => cell.slice(0, Math.max(0, cell.indexOf("="))).trim().toLowerCase();
  const added = new Set(matches.flatMap((m) => m.add.map(titleOf)));
  const inView = new Set(inViewNames(page));
  const colsOff = (cols ?? []).filter((c) => {
    const l = c.trim().toLowerCase();
    return !inView.has(l) && (added.has(l) || offNames.has(l));
  });
  const colsIn = (cols ?? []).filter((c) => !colsOff.includes(c));
  const blanked = (r: Row): Row => ({ ...r, text: r.text.replace(/^( {2}row \d+(?: \((?:selected|total)\))*: ).*$/, "$1(empty)") });
  const base = colsIn.length ? onlyColumns({ ...page, rows: matches.map((m) => m.row) }, colsIn) : { ...page, rows: matches.map((m) => (want.length ? blanked(m.row) : m.row)) };
  const baseOf = new Map(base.rows.map((r) => [r.n, r]));
  const sep = page.kind === "table" ? "; " : " | ";
  // A list in its heading's columns: its lines written so, as a read writes them, only when the rows shown and the
  // heading all come from reads in the same columns, and those are said. Else each cell keeps its column: rows of
  // reads with another heading, or none, were written each their own way, under a note for the last read only.
  const plainKeys = new Set([...matches.filter((m) => baseOf.get(m.row.n)?.text !== `  row ${m.row.n}: (empty)`).map((m) => m.row), ...(heading ? [heading] : [])].map((r) => r.plainCols));
  const plainCols = !colsIn.length && !want.length && plainKeys.size === 1 ? [...plainKeys][0] : undefined;
  const shownOff = new Set<string>();
  const all0 = {
    ...base,
    rows: matches.flatMap(({ row, add }): Row[] => {
      const got = baseOf.get(row.n);
      if (!got) return [];
      // Written as the read wrote it (a list in its heading's columns) when its cells are all kept.
      const b = plainCols !== undefined && got.plain ? { ...got, text: got.plain } : got;
      const extra = want.length ? add.filter((c) => want.includes(titleOf(c))) : add;
      for (const c of extra) shownOff.add(titleOf(c));
      if (!extra.length) return [b];
      return [{ ...b, text: /: \(empty\)$/.test(b.text) ? b.text.replace(/\(empty\)$/, extra.join(sep)) : `${b.text}${sep}${extra.join(sep)}` }];
    }),
  };
  // A grid's columns empty in every row found: named in its line, not repeated as empty cells (SAP-161). The rows a
  // search answers are few of the rows read, and most of an SE16N row's cells were empty. Not with "cols": the
  // columns asked for stay.
  if (page.kind === "grid" && !cols?.length && all0.rows.length) {
    const folded = foldEmpty(all0.head, all0.rows, terms.flatMap((t) => ("col" in t ? [t.col] : [])));
    if (folded) Object.assign(all0, folded);
  }
  // At most SHOWN_ROWS rows and VIEW_BUDGET characters: a broad query (a common value, "X=*") matched 1,000 rows,
  // 130,000 characters.
  const head = [...page.frame, all0.head, ...(plainCols !== undefined && page.plainCols === plainCols && page.shownTitles ? page.shownTitles : all0.titles), ...(heading ? [plainCols !== undefined && heading.plain ? heading.plain : heading.text] : [])];
  let size = head.join("\n").length + 2_000;
  const shownRows: Row[] = [];
  for (const r of all0.rows) {
    if (shownRows.length >= SHOWN_ROWS || size + r.text.length + 1 > VIEW_BUDGET) break;
    shownRows.push(r);
    size += r.text.length + 1;
  }
  const cut = shownRows.length < all0.rows.length;
  const total = last.total;
  const all = done && from === 0;
  const call = (a: number) => `sap_look ${JSON.stringify({ id, query: query.trim(), ...(cols?.length ? { cols: cols.join(",") } : {}), rows: `${a}-${Math.min(to, a + SEARCH_ROWS - 1)}` })}`;
  const lastShown = shownRows.at(-1)?.n ?? from - 1;
  // Rows past the part searched, up to the end asked for: not searched yet, and the call that searches on.
  const rowsLeft = !done && !caveats.length && end < to && reached >= from;
  // Not all rows read: rows past the part searched, or a caveat ended the read (SAP GUI with a window of 2 rows reads
  // 120 rows a call: VTLA, M5 2026-12-22, "Rows 120 to 199 are not read in one call" after 21 s, and no Position).
  const unfinished = rowsLeft || (!done && caveats.length > 0);
  const lastRow = total !== undefined ? Math.min(to, total - 1) : to < Number.MAX_SAFE_INTEGER ? to : undefined;
  // A term searched as text needs the columns out of view: only then are those not read said.
  const needHidden = terms.some((t) => !("col" in t)) || unknown.size > 0 || unread.some((c) => !offNames.has(c.toLowerCase()));
  const byTitle = unread.length ? "" : `, "<column>=<value>" searches one by its title`;
  // A maintenance view's Position goes to a key at once, where a search reads 1,000 rows in some 30 s (field test
  // 2026-12-16: V_T184's OR rows start at row 4046 of 13,498). Said when a term is on the first column, the key.
  // One group only: with "a|b", a row before the key could match the other group, and Position would skip it.
  const key = unfinished && more.position && groups.length === 1 ? terms.find((t): t is Extract<Term, { col: string }> => "col" in t && isFirstColumn(page, t.col) && !t.value.includes("*") && t.value !== "") : undefined;
  const button = key ? await more.position?.().catch(() => undefined) : undefined;
  // The call that goes there, not prose (M5: 14 of 16 Position presses were sent alone, to learn the popup's ids).
  const positionHint = key && button ? `${key.col} is the first column: Position goes to a key at once, ${positionCall(key.value, button)}; then this query with "rows" from the row it lands on` : "";
  const gaps = [
    rowsLeft ? `rows ${reached + 1} to ${lastRow ?? "the end"} are not searched yet, ${call(reached + 1)} searches on${positionHint ? `; ${positionHint}` : ""}` : "",
    !hidden.length && uncounted(page) && needHidden ? `${uncounted(page)} columns are out of view and not searched, sap_look ${JSON.stringify({ id, cols: "<title>" })} reads one by its title` : "",
    unsearched.length ? `columns ${spans(unsearched)} are out of view and not searched${unsearched.some((c) => unreached.has(c)) ? " (the table did not scroll to all of them)" : ""}${byTitle}` : "",
    ...unsure,
    ...unread.map((c) => (offNames.has(c.toLowerCase()) ? `column ${c} is out of view and could not be read: not searched` : `no column ${c} among the columns read: not searched`)),
    // Not "Column X is not on show" of a read by title: the column's own gap says it.
    ...new Set([...caveats, ...passCaveats.filter((c) => !unread.some((u) => c.toLowerCase() === `column ${u.toLowerCase()} is not on show: not read`))]),
    !rowsLeft ? positionHint : "",
  ].filter(Boolean);
  const found = matches.length;
  const span = readTo < from ? `no rows from ${from}` : `rows ${from} to ${readTo}${all && !gaps.length ? " (all rows read)" : total !== undefined ? ` of ${total}` : ""}`;
  // Not all shown: the call that shows the others (and searches on).
  const on = cut ? ` ${call(lastShown + 1)} shows the others${cols?.length ? "" : '; "cols" keeps fewer columns'}.` : "";
  const cols0 = unknown.size ? ` No column ${[...unknown].join(", ")} in ${id}: searched as text in the whole row. Name a column by id, field name or title, as the head or heading names it.` : "";
  const searchedToo = sideways ? ` The table is left scrolled sideways: sap_act {"do":"scroll","id":${JSON.stringify(id)},"to":"leftmost"} brings its first columns back.` : "";
  const counted = found === 1 ? "1 row matches" : found ? `${found} rows match` : gaps.length ? "no match" : "no row matches";
  const summary = counted + (cut ? ` (the first ${shownRows.length} shown, to row ${lastShown})` : "");
  // What the last read says about where the control is and how its rows are numbered, without its range and without
  // the parts not read, which the gaps say. Not the rows a read skips past (view/rows.ts skippedNote): a search reads them all.
  const tail = (last.notes.at(-1) ?? "")
    .replace(/^\(/, "")
    .replace(/\)$/, "")
    .replace(/ The screen showed rows up to \d+: .*? reads (?:it|them)\)\./, "")
    .split("; ")
    .slice(1)
    .join("; ")
    .split(/(?<=\.)\s+/)
    .filter((t) => !SHORT.test(t) && !t.startsWith("Rows without braces "))
    .join(" ")
    .trim();
  // Not everything searched: said with the count, with what was not and how to go on.
  // A near miss (SAP-152) right after the count it explains, before where the control is.
  const where = gaps.length
    ? ` in ${span}, not all searched: ${gaps.join("; ")}.${nearText ? ` ${cap(nearText)}` : ""}${tail ? ` ${cap(tail)}` : ""}`
    : nearText
      ? ` among ${span}; ${nearText}${tail ? ` ${cap(tail)}` : ""}`
      : ` among ${span}${tail ? `; ${tail}` : "."}`;
  // A column in "cols" out of view that no match showed: the read that gives it.
  const notShown = colsOff.filter((c) => !shownOff.has(c.trim().toLowerCase()));
  const offCols = notShown.length && found ? `${notShown.join(", ")} out of view: sap_look ${JSON.stringify({ id, rows: `${from}-${Math.max(from, readTo)}`, cols: notShown.join(",") })} reads ${notShown.length === 1 ? "it" : "them"}` : "";
  const plainShown = plainCols !== undefined && (shownRows.some((r) => r.plain) || !!heading?.plain);
  const extra = [colsIn.length && base.said ? `${base.said}.` : "", offCols ? `${offCols}.` : "", plainShown ? `Rows without braces have their cells in columns ${plainCols}.` : ""].filter(Boolean).join(" ");
  const note = `  (QUERY ${q}: ${summary}${where}${on}${cols0}${searchedToo}${extra ? ` ${extra}` : ""})`;
  return { found, text: [...head, ...shownRows.map((r) => r.text), note].join("\n") };
}
