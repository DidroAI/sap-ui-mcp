/**
 * An ALV grid's titles, under its line, in the shape of its rows.
 *
 * The grid's line names each column as id=Title (the id is what an action's "col" takes), and each row gives its
 * cells bare, " | " apart. With the ids between the titles, a cell was read under the wrong title: on VA05 with
 * "Customer Reference" as the first column, a reference that looks like a document number was given as the
 * order, which is the fourth cell (benchmark REP-01 on S/4: 21 of 34 Haiku runs over seven release checks, the
 * same wrong number each time). The titles alone, one per cell, right above the rows:
 *
 *   cntlGRID1/shell  grid  13 rows; columns: BSTKD=Customer Reference | AUDAT=Doc. Date | AUART=Sales Doc. Type | VBELN=Sales Document | ...
 *     (each row: Customer Reference | Doc. Date | Sales Doc. Type | Sales Document | ...)
 *     row 0: 4500000001 | 11/06/2018 | OR | 793 | ...
 *
 * Measured on that screen, replayed to Haiku 30 times each way (no SAP): 8 right without the line, 29 with it.
 * A Fiori table, a tree and a Web Dynpro table already list their titles so; a table control names each cell.
 *
 * The line is put into an answer's text as its last step (server.ts), after the masker: the masker, the diff and
 * the row reads take a grid's rows right under its line, and never see this one. It holds titles only, as the
 * grid's line of the answer has them, so it says nothing that line does not.
 */

/** Fewer columns than this are read without it (a layout dialog's "Column Name", a list of two or three). */
export const ROW_TITLES_MIN = 4;

/** One of a grid's rows: plain, marked by a diff (`~   row 3: `), or left unmarked in one (`    row 3: `). */
const ROW = /^([~+=-] | {2})? {2}row \d+(?: \((?:selected|total)\))*: (.*)$/;
/** What a grid's line says after its columns: the empty ones, those left out of a wide grid, a hint in brackets. */
const AFTER = /; empty in these rows: |; \d+ more columns?\b|; \d+ columns empty in these rows| {2}\(/;

/** What follows "; columns: " on a grid's line (`<id>  grid  ...`, a diff's mark before it or not); undefined for any other line. */
function columnsOf(line: string): string | undefined {
  const from = /^[~+=-] /.test(line) ? 2 : 0;
  if (line.charAt(from) === " ") return undefined;
  const kind = line.indexOf("  ", from);
  if (kind < 0 || !line.startsWith("  grid  ", kind)) return undefined;
  const at = line.indexOf("; columns: ", kind + 8);
  return at < 0 ? undefined : line.slice(at + 11);
}

/**
 * The titles of a grid's columns as its line lists them (`ID=Title | ID=Title`). A column with no title is named by
 * its id; columns that share a title (ME2N: two "Quantity", the order's and the stock unit's) keep `ID=Title`.
 */
function titlesOf(columns: string): string[] | undefined {
  const cut = AFTER.exec(columns);
  const listed = cut ? columns.slice(0, cut.index) : columns;
  if (!listed || listed.startsWith("as listed before")) return undefined;
  const pairs = listed.split(" | ").map((c) => {
    const at = c.indexOf("=");
    return { whole: c.trim(), title: (at < 0 ? c : c.slice(at + 1).trim() || c.slice(0, at)).trim() };
  });
  const times = new Map<string, number>();
  for (const p of pairs) times.set(p.title, (times.get(p.title) ?? 0) + 1);
  return pairs.map((p) => ((times.get(p.title) ?? 0) > 1 ? p.whole : p.title));
}

/**
 * `text` (a tool's answer) with the titles of each ALV grid under its line. Only where the line lists its columns
 * and a row follows it whose cells count as the columns do: a grid said "as listed before", one with no rows
 * here, and a row with " | " inside a cell get nothing.
 */
export function rowTitles(text: string): string {
  if (!text.includes("  grid  ")) return text;
  const lines = text.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    out.push(line);
    const columns = columnsOf(line);
    if (!columns) continue;
    const row = ROW.exec(lines[i + 1] ?? "");
    if (!row) continue;
    const titles = titlesOf(columns);
    if (!titles || titles.length < ROW_TITLES_MIN || (row[2] ?? "").split(" | ").length !== titles.length) continue;
    // In a diff the line is no change: it stands as an unmarked row does.
    out.push(`${row[1] ? "  " : ""}  (each row: ${titles.join(" | ")})`);
  }
  return out.join("\n");
}

/** A tool's answer with `rowTitles` on each of its texts; the answer itself when none of them holds such a grid. */
export function withRowTitles<R extends { content?: unknown }>(r: R): R {
  if (!r || typeof r !== "object" || !Array.isArray(r.content)) return r;
  let changed = false;
  const content = (r.content as { type?: string; text?: unknown }[]).map((c) => {
    if (c?.type !== "text" || typeof c.text !== "string") return c;
    const text = rowTitles(c.text);
    if (text === c.text) return c;
    changed = true;
    return { ...c, text };
  });
  return changed ? { ...r, content } : r;
}
