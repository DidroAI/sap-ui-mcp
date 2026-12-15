/**
 * The rows of a grid, table control, tree or list that hold a value, among all its rows: `sap_look` with
 * "id" and "query". SAP GUI and Web GUI hold only the rows in view, so the control is read as a read of
 * rows reads it (core/rows.ts: scroll, read, scroll on; a table control goes back to where it was), a page
 * of MAX_READ_ROWS rows at a time, and only the rows that match are answered, with their numbers.
 *
 * Before, a query with an id searched the rows in view: in OBA4 the agent read 9 of 260 rows, saw one entry
 * for company code 1000 and answered that it had only that one (bench 2026-12-15, SAP-137). Agents asked for
 * "a row filter on a column value (e.g. VKORG=1710)" in 8 runs: a term `<column>=<value>` matches the rows
 * whose cell in that column is the value (any case; `*` stands for any text; a checkbox is "x" or ""); a
 * column is named by id, field name or title, as "cols" names it (core/rows.ts onlyColumns). Any other term,
 * or one whose column the control does not have, matches a row that holds its text. "a|b": either.
 */
import { MAX_READ_ROWS, rowControls } from "./reads.js";
import { onlyColumns, type Page, type Row } from "./rows.js";

/** The most rows one search reads. A longer control is searched in parts: the answer names the call that goes on. */
export const SEARCH_ROWS = 1000;

/** One term of a query: a text, or a value in a column. */
type Term = { text: string } | { col: string; value: string; text: string };

/** A read's answer (core/rows.ts readRows) taken apart again. */
interface Answer extends Page {
  /** Its notes: the lines in parentheses after the head and after the rows. */
  notes: string[];
}

const ROW = /^ {2}row (\d+)((?: \((?:selected|total)\))*): /;

/** The terms of a query: "a|b" is either; "Col=value" is a value in a column. */
export function termsOf(query: string): Term[] {
  return query
    .split("|")
    .map((t) => t.trim().replace(/^["'`]+|["'`]+$/g, "").trim())
    .filter(Boolean)
    .map((t) => {
      const m = /^([^=]*?[^=\s])\s*=\s*(.*)$/.exec(t);
      return m ? { col: m[1] ?? "", value: (m[2] ?? "").replace(/^["'`]+|["'`]+$/g, ""), text: t } : { text: t };
    });
}

/** A read's answer as a page: the lines before the control's own line, that line, its titles, rows and notes. */
export function answerPage(text: string): Answer {
  const lines = text.split("\n");
  const at = lines.findIndex((l, i) => i > 0 && !l.startsWith("WINDOW ") && !l.startsWith(" ") && !l.startsWith("("));
  const head = lines[at] ?? "";
  const kind = (/ {2}(grid|table|tree|list) {2}/.exec(head)?.[1] ?? "other") as Page["kind"];
  const titles: string[] = [];
  const rows: Row[] = [];
  const notes: string[] = [];
  let tree = 0;
  for (const l of lines.slice(at + 1)) {
    if (l.startsWith("  (")) notes.push(l.trim());
    else if (l.startsWith("  columns: ") || /^ {2}title \d+: /.test(l)) titles.push(l);
    else if (ROW.test(l)) rows.push({ n: Number(ROW.exec(l)?.[1]), text: l });
    else if (kind === "tree" && l.startsWith("  ")) rows.push({ n: tree++, text: l });
  }
  const total = Number(/\bof (\d+)\b/.exec(notes.at(-1) ?? "")?.[1] ?? Number.NaN);
  return { head, frame: lines.slice(0, Math.max(0, at)), kind, titles, rows, total: Number.isNaN(total) ? undefined : total, notes };
}

/** The text of a row after its number, without a list cell's column in braces. */
const bodyOf = (row: string): string => row.replace(/^ {2}row \d+(?: \((?:selected|total)\))*: /, "").replace(/ \{\d+\}(?= \||$)/g, "");

/** A cell value as a term compares it: a checkbox "[x]" is "x", "[ ]" is "". */
const plain = (v: string): string => {
  const t = v.trim().replace(/^"(.*)"$/, "$1").trim();
  const box = /^\[([xX ]?)\]$/.exec(t);
  return (box ? (box[1] ?? "").trim() : t).toLowerCase();
};

/** Does `value` (any case, `*` for any text) equal the cell? */
function equals(cell: string, value: string): boolean {
  const want = plain(value);
  if (!want.includes("*")) return plain(cell) === want;
  const re = new RegExp(`^${want.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  return re.test(plain(cell));
}

/**
 * The values of row `row` in column `col`, or undefined when the page has no such column. A list's columns are
 * named by its heading: its title rows, else `heading`, a row of the list that names the column.
 */
function cellsIn(page: Answer, row: Row, col: string, heading: Row | undefined): string[] | undefined {
  const titles = page.kind === "list" && !page.titles.length && heading ? [heading.text.replace(/^ {2}row (\d+): /, "  title $1: ")] : page.titles;
  const one = onlyColumns({ ...page, titles, rows: [row] }, [col]);
  if (one.said?.startsWith("no column ")) return undefined;
  const got = one.rows[0];
  if (!got) {
    // A list line with no cell in the column: blank there when it is a line of values (as many cells as half the
    // heading at least), not a line of the list's header ("Table: T001B").
    const heads = Math.max(0, ...titles.map((t) => t.split(" | ").length));
    return page.kind === "list" && bodyOf(row.text).split(" | ").length * 2 < heads ? [] : [""];
  }
  const body = got.text.replace(/^ {2}row \d+(?: \((?:selected|total)\))*: /, "");
  if (body === "(empty)") return [""];
  if (page.kind === "table") return body.split("; ").map((c) => c.slice(c.indexOf("=") + 1));
  if (page.kind === "list") return body.split(" | ").map((c) => c.replace(/ \{\d+\}$/, ""));
  return body.split(" | ");
}

/** The row of a list that names a column of a term: its heading, when the list has no title rows apart. */
function headingOf(rows: Row[], terms: Term[]): Row | undefined {
  const names = terms.flatMap((t) => ("col" in t ? [t.col.toLowerCase()] : []));
  if (!names.length) return undefined;
  return rows.find((r) => bodyOf(r.text).split(" | ").some((c) => names.includes(c.trim().toLowerCase())));
}

/** Is the view of one control (sap_look with "id") that of a grid, table control, tree or list? Not a container's, which holds others' lines. */
export function hasRows(view: string): boolean {
  const own = view.split("\n").findIndex((l, i) => i > 0 && !l.startsWith("WINDOW ") && !l.startsWith(" ") && !l.startsWith("("));
  return rowControls(view).some((c) => c.at === own);
}

export interface SearchResult {
  text: string;
  /** Rows that match. */
  found: number;
}

/**
 * Searches rows `from` to `to` of control `id` (at most SEARCH_ROWS of them) for `query`. `read` reads a range of
 * rows, as sap_look with "rows" does; `cols`, when given, keeps only those columns of the rows answered.
 */
export async function searchRows(read: (from: number, to: number) => Promise<string>, id: string, query: string, from: number, to: number, cols?: string[]): Promise<SearchResult> {
  const terms = termsOf(query);
  const q = JSON.stringify(query.trim());
  if (!terms.length) return { found: 0, text: `QUERY ${q}: nothing to find. "query" with an id is a text or "<column>=<value>" to find in its rows, e.g. "BUKRS=1000"; "a|b" finds either.` };
  const end = Math.min(to, from + SEARCH_ROWS - 1);
  let first: Answer | undefined;
  let last: Answer | undefined;
  const rows: { page: Answer; row: Row }[] = [];
  const caveats: string[] = [];
  let next = from;
  let done = false;
  while (next <= end) {
    const upTo = Math.min(end, next + MAX_READ_ROWS - 1);
    const page = answerPage(await read(next, upTo));
    first ??= page;
    last = page;
    for (const row of page.rows) if (row.n >= next && row.n <= upTo) rows.push({ page, row });
    // A part SAP did not show or scroll to: said, and the search stops there.
    const short = page.notes.filter((n) => / not read\b| not on show\b|not scrolled/.test(n));
    if (short.length) {
      caveats.push(...short.map((n) => n.replace(/^\(|\)$/g, "")));
      break;
    }
    const lastRow = Math.max(-1, ...page.rows.map((r) => r.n));
    if (page.kind === "tree" || page.kind === "other" || !page.rows.length || lastRow < upTo || (page.total !== undefined && upTo >= page.total - 1)) {
      done = true;
      break;
    }
    next = upTo + 1;
  }
  if (!first || !last) return { found: 0, text: `QUERY ${q}: ${id} could not be read.` };
  const page = first;
  const heading = page.kind === "list" ? headingOf(rows.map((r) => r.row), terms) : undefined;
  const unknown = new Set<string>();
  const matches = rows.filter(({ page: p, row }) => {
    if (row === heading) return false;
    return terms.some((t) => {
      if ("col" in t) {
        const cells = cellsIn(p, row, t.col, heading);
        if (cells) return cells.some((c) => equals(c, t.value));
        unknown.add(t.col);
      }
      return bodyOf(row.text).toLowerCase().includes(t.text.toLowerCase());
    });
  });
  const shown = cols?.length ? onlyColumns({ ...page, rows: matches.map((m) => m.row) }, cols) : { ...page, rows: matches.map((m) => m.row) };
  const readTo = Math.max(from - 1, ...rows.map((r) => r.row.n));
  const total = last.total;
  const all = done && from === 0;
  const span = readTo < from ? `no rows from ${from}` : `rows ${from} to ${readTo}${all ? " (all rows read)" : total !== undefined ? ` of ${total}` : ""}`;
  // Not read to its end: the call that searches on.
  const on = !done && !caveats.length && end < to && readTo >= from ? ` sap_look ${JSON.stringify({ id, query: query.trim(), rows: `${readTo + 1}-${readTo + SEARCH_ROWS}` })} searches on.` : "";
  const cols0 = unknown.size ? ` No column ${[...unknown].join(", ")} in ${id}: searched as text in the whole row. Name a column by id, field name or title, as the head or heading names it.` : "";
  const found = matches.length;
  const summary = found === 1 ? "1 row matches" : found ? `${found} rows match` : "no row matches";
  // What the last read says about where the control is and how its rows are numbered, without its range.
  // Not the rows a read skips past (core/rows.ts skippedNote): a search reads them all.
  const tail = (last.notes.at(-1) ?? "")
    .replace(/^\(/, "")
    .replace(/\)$/, "")
    .replace(/ The screen showed rows up to \d+: .*? reads (?:it|them)\)\./, "")
    .split("; ")
    .slice(1)
    .join("; ")
    .trim();
  const extra = [...caveats, shown.said ? `${shown.said}.` : ""].filter(Boolean).join(" ");
  const note = `  (QUERY ${q}: ${summary} among ${span}${tail ? `; ${tail}` : "."}${on}${cols0}${extra ? ` ${extra}` : ""})`;
  const head = [...page.frame, shown.head, ...shown.titles, ...(heading ? [heading.text] : [])];
  return { found, text: [...head, ...shown.rows.map((r) => r.text), note].join("\n") };
}
