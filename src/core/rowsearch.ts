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
import { MAX_READ_ROWS, pickColumns, rowControls, VIEW_BUDGET } from "./reads.js";
import { onlyColumns, type Page, type Row } from "./rows.js";

/** The most rows one search reads. A longer control is searched in parts: the answer names the call that goes on. */
export const SEARCH_ROWS = 1000;

/** One term of a query: a text, or a value in a column. */
type Term = { text: string } | { col: string; value: string; text: string };

/** A read's answer (core/rows.ts readRows) taken apart again. */
interface Answer extends Page {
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

/** The terms of a query: "a|b" is either; "Col=value" is a value in a column. */
export function termsOf(query: string): Term[] {
  return query
    .split("|")
    .map((t) => unquoted(t.trim()).trim())
    .filter(Boolean)
    .map((t) => {
      const m = /^([^=]*?[^=\s])\s*=\s*(.*)$/.exec(t);
      return m ? { col: m[1] ?? "", value: unquoted(m[2] ?? ""), text: t } : { text: t };
    });
}

/**
 * A read's answer as a page: the lines before the control's own line, that line, its titles, rows and notes. A tree's
 * lines have no numbers: they are the rows from the first one its note names ("rows 200 to 399 of 900"), else `start`.
 */
export function answerPage(text: string, start = 0): Answer {
  const lines = text.split("\n");
  const at = lines.findIndex((l, i) => i > 0 && !l.startsWith("WINDOW ") && !l.startsWith(" ") && !l.startsWith("("));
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
  // Numbered by the read, not from 0 on each page: else a search from row 200 matched none of them.
  const first = Number(/^\(rows (\d+) to \d+/.exec(notes.at(-1) ?? "")?.[1] ?? start);
  nodes.forEach((text, i) => rows.push({ n: first + i, text }));
  const total = Number(/\bof (\d+)\b/.exec(notes.at(-1) ?? "")?.[1] ?? Number.NaN);
  return { head, frame: lines.slice(0, Math.max(0, at)), kind, titles, rows, total: Number.isNaN(total) ? undefined : total, notes, blank };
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
    return picked.map((c) => (cells[c.index] ?? "").replace(/^\s*(?:\[[-+]\] )?/, ""));
  }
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

/** The most matching rows one answer shows: as many as a read of rows, and no more characters than a view. */
export const SHOWN_ROWS = MAX_READ_ROWS;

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
    const short = page.notes.filter((n) => / not read\b| not on show\b|not scrolled/.test(n));
    if (short.length) {
      caveats.push(...short.map((n) => n.replace(/^\(|\)$/g, "")));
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
  const all0 = cols?.length ? onlyColumns({ ...page, rows: matches.map((m) => m.row) }, cols) : { ...page, rows: matches.map((m) => m.row) };
  // At most SHOWN_ROWS rows and VIEW_BUDGET characters: a broad query (a common value, "X=*") matched 1,000 rows,
  // 130,000 characters.
  const head = [...page.frame, all0.head, ...all0.titles, ...(heading ? [heading.text] : [])];
  let size = head.join("\n").length + 2_000;
  const shownRows: Row[] = [];
  for (const r of all0.rows) {
    if (shownRows.length >= SHOWN_ROWS || size + r.text.length + 1 > VIEW_BUDGET) break;
    shownRows.push(r);
    size += r.text.length + 1;
  }
  const cut = shownRows.length < all0.rows.length;
  const readTo = Math.max(from - 1, ...rows.map((r) => r.row.n));
  const total = last.total;
  const all = done && from === 0;
  const span = readTo < from ? `no rows from ${from}` : `rows ${from} to ${readTo}${all ? " (all rows read)" : total !== undefined ? ` of ${total}` : ""}`;
  const call = (a: number) => `sap_look ${JSON.stringify({ id, query: query.trim(), ...(cols?.length ? { cols: cols.join(",") } : {}), rows: `${a}-${Math.min(to, a + SEARCH_ROWS - 1)}` })}`;
  const lastShown = shownRows.at(-1)?.n ?? from - 1;
  // Not all shown: the call that shows the others (and searches on). Not read to its end: the call that searches on.
  const on = cut
    ? ` ${call(lastShown + 1)} shows the others${cols?.length ? "" : '; "cols" keeps fewer columns'}.`
    : !done && !caveats.length && end < to && reached >= from
      ? ` ${call(reached + 1)} searches on.`
      : "";
  const cols0 = unknown.size ? ` No column ${[...unknown].join(", ")} in ${id}: searched as text in the whole row. Name a column by id, field name or title, as the head or heading names it.` : "";
  const found = matches.length;
  const summary = (found === 1 ? "1 row matches" : found ? `${found} rows match` : "no row matches") + (cut ? ` (the first ${shownRows.length} shown, to row ${lastShown})` : "");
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
  const extra = [...caveats, all0.said ? `${all0.said}.` : ""].filter(Boolean).join(" ");
  const note = `  (QUERY ${q}: ${summary} among ${span}${tail ? `; ${tail}` : "."}${on}${cols0}${extra ? ` ${extra}` : ""})`;
  return { found, text: [...head, ...shownRows.map((r) => r.text), note].join("\n") };
}
