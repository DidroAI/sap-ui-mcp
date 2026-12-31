/**
 * Reads rows N to M of a long control (grid, table control, tree, classic
 * list) by scrolling it page by page. SAP GUI and Web GUI hold only the rows
 * in view, so a range is read as a person would: scroll, read, scroll on.
 *
 * A surface gives two functions: scroll the control to a row, and read the
 * control as it is now (its lines of the full view, see `controlBlock`).
 * The answer is in the compact format, with every row under its number in
 * the whole table or list: the one number the view prints and actions take
 * ("row"; the server finds the row's cells on the screen). The cell row a
 * cell id names is not printed per row: the note at the end says how a
 * cell id counts. A table control is scrolled back to where it was, so that
 * a read changes nothing on the screen.
 *
 * Classic lists. A list keeps title rows at the top of its area (column
 * heads, the header block of FBL5N) and scrolls the lines below them: with
 * the list scrolled to line `first`, screen row `r` (r >= the number of
 * title rows) shows line `first + r - titles`. SAP GUI does not say how many
 * title rows a list has, and its page size can be one off (FBL5N: 13 rows
 * shown, page size 12), so the count is measured: one extra page one line
 * further on, and the count that makes both pages agree. Lines are then
 * numbered once, title rows written once, and the next page starts at the
 * first line not read yet. Web GUI numbers lines from 0 below the title rows,
 * as its view does; SAP GUI numbers a line as the screen does with the list
 * at its top (line 0 is row `titles`), as its view, its actions and its cell
 * ids do (SAP-143).
 */
import { compact, inHeadingColumns } from "./compact.js";
import { allColumns, type Column, legendColumns, pickColumns } from "../core/reads.js";
import { ActionError } from "../core/types.js";

export interface RowSource {
  /**
   * Scrolls the control so that `row` (from 0) is the first row shown, or as near as the list allows.
   * False when it did not scroll on purpose (a warning in the status bar): the read says why itself.
   */
  scrollTo(row: number): Promise<void | boolean>;
  /**
   * The control's lines of the full view, under the header and window lines
   * (`controlBlock`), with the full view they come from; undefined when the
   * control is gone.
   */
  block(): Promise<{ block: string; screen: string } | undefined>;
  /** True when scrollTo moved nothing (a warning in the status bar, no scrollbar object): only what is on show was read. */
  stuck?(): boolean;
  /**
   * The first row the last scrollTo left the control at, as SAP answered it (SAP GUI), undefined when not known: a
   * page read there before serves then, unread again.
   */
  landed?(): number | undefined;
  /**
   * Scrolls a table control sideways toward the columns `names` names (Web GUI draws only those in view), to
   * the first page that shows one of them. A read of columns left and right of one page reads them in more passes (SAP-155).
   */
  sideways?(names: string[]): Promise<Sideways>;
  /**
   * The title rows a read of a list measured, where its reader does not say them (SAP GUI): the driver numbers the
   * list's later views and "row" in its actions with them (surfaces/sapgui/list.ts ListTitles).
   */
  titles?(n: number): void;
}

/** One sideways scroll of a table control toward columns out of view (RowSource.sideways). */
export interface Sideways {
  /** One of the columns came into view. */
  moved: boolean;
  /** The table moved sideways at all (it may stop short of the columns). */
  shifted: boolean;
  /** The names that are columns of the table and still out of view, by side; a name that is no column is in neither. */
  left: string[];
  right: string[];
}

export interface Row {
  /** Its number in the whole control. */
  n: number;
  /** The line as written: "  row 60: ...". */
  text: string;
  /** The row its cell ids name (table control, list), when the control counts rows on the screen. */
  cell?: number;
  /** A list's line as a read wrote it in its heading's columns, when `text` is it with each cell's column put back (view/rowsearch.ts). */
  plain?: string;
  /** The columns of the read's lines written without braces ("1,3,9"), on each row of a read that has them. */
  plainCols?: string;
}

export interface Page {
  /** The control's own line, compact. */
  head: string;
  /** Header and window lines. */
  frame: string[];
  kind: "grid" | "table" | "tree" | "list" | "editor" | "other";
  /** A list's title lines, which do not scroll. */
  titles: string[];
  /** Each row line with its number in the whole list. */
  rows: Row[];
  /** Rows the control has in all, when it says. */
  total: number | undefined;
  /** Rows `cols` left out because they hold none of the columns (a list). */
  left?: number;
  /** What a read of columns says about them: names that matched no column (core/reads.ts pickColumns). */
  said?: string;
}

/** A page as pageOf reads it: also where it is scrolled to and, for a list, its rows by screen row. */
export interface ReadPage extends Page {
  /** Where the control is scrolled to (table control, list, tree), 0 when it does not say. */
  first: number;
  /** A list's rows on the screen, by screen row (the row of the cell ids): what the stitching works on. */
  screen: Map<number, string>;
  /** Rows a list shows at once, when it says. */
  visible: number | undefined;
  /** A list's title rows, as the reader says or as guessed from one page; undefined when nothing tells. */
  titleRows: number | undefined;
}

const ROW = /^ {2}(row) (\d+)((?: \((?:selected|total)\))*): /;

/** "  row 60 (selected): body" from its parts: the row's number in the whole table or list, never its cell row. */
const rowText = (n: number, flags: string, body: string): string => `  row ${n}${flags}: ${body}`;

/**
 * The title rows of a list page as one page tells them: the reader's count
 * ("below 5 title rows", Web GUI), else the rows on screen beyond the page
 * size (SAP GUI, which says neither; a guess: a page that ends on a blank
 * line, or a page size one off, makes it wrong by one).
 */
function titleGuess(head: string, screen: Map<number, string>, visible: number | undefined): number | undefined {
  const said = /\bbelow (\d+) title rows/.exec(head)?.[1];
  if (said !== undefined) return Number(said);
  if (visible === undefined || !screen.size) return undefined;
  return Math.max(0, Math.max(...screen.keys()) + 1 - visible);
}

/**
 * The rows of one control, as the compact view writes them, numbered in the whole list. `fixedRows`, for a
 * list, is its number of title rows when the caller knows it better than the control's head (readList).
 */
export function pageOf(block: string, screen?: string, fixedRows?: number): ReadPage {
  const lines = compact(block, { maxChars: 0, emptyColumns: false, listColumns: false, listInputIds: false, emptyRuns: false, screenRows: true, numbers: false, ...(screen === undefined ? {} : { screen }) }).split("\n");
  const at = lines.findIndex((l, i) => i > 0 && !l.startsWith("WINDOW ") && !l.startsWith(" "));
  const head = lines[at] ?? "";
  const named = / {2}(grid|table|tree|list|abap-editor) {2}/.exec(head)?.[1] ?? "other";
  const kind = (named === "abap-editor" ? "editor" : named) as Page["kind"];
  // Rows of a table control, a list and a tree are counted on the screen: `first` is where the screen starts.
  // A Web GUI tree says which of its rows are on screen: "(rows 30 to 50 on screen; ...)".
  const first = Number(/\bfirst (\d+)/.exec(head)?.[1] ?? /\(rows (\d+) to \d+ on screen\b/.exec(head)?.[1] ?? 0);
  const visible = /\bvisible (\d+)/.exec(head)?.[1];
  const said = /\bbelow \d+ title rows/.test(head);
  const total = Number(/\b(\d+) (?:rows|lines)\b|\brows (\d+)|\bof (\d+) \(/.exec(head)?.slice(1).find((x) => x !== undefined) ?? Number.NaN);
  const listed = new Map<number, string>();
  if (kind === "list")
    for (const l of lines.slice(at + 1)) {
      const m = ROW.exec(l);
      if (m) listed.set(Number(m[2]), l.slice(m[0].length));
    }
  // A list that does not scroll has no title rows apart: its rows are its screen rows.
  const scrolls = kind === "list" && visible !== undefined;
  const titleRows = fixedRows ?? (scrolls ? titleGuess(head, listed, Number(visible)) : kind === "list" ? 0 : undefined);
  const fixed = titleRows ?? 0;
  const rows: Row[] = [];
  const titles: string[] = [];
  let i = 0;
  for (const l of lines.slice(at + 1)) {
    if (!l.startsWith("  ") || l.startsWith("  ...") || l.startsWith("  (")) continue;
    // An ABAP editor's lines are numbered from 1, the same numbers the gutter shows.
    if (kind === "editor") {
      const line = /^ {2}line (\d+): /.exec(l);
      if (line) rows.push({ n: Number(line[1]), text: l });
      continue;
    }
    // A table control's column legend: kept with the head.
    if (kind === "table" && l.startsWith("  columns: ")) {
      titles.push(l);
      continue;
    }
    const m = ROW.exec(l);
    const body = m ? l.slice(m[0].length) : "";
    if (kind === "grid" && m) rows.push({ n: Number(m[2]), text: l });
    else if (kind === "list" && m && Number(m[2]) < fixed) titles.push(`  title ${m[2]}: ${body}`);
    else if ((kind === "table" || kind === "list") && m) {
      const cell = Number(m[2]);
      // A list whose reader does not say its title rows (SAP GUI) numbers its rows as the screen does with the list at
      // its top, title rows included: the numbers its view prints (view/rows.ts readList).
      const n = first + cell - (kind === "list" && !said ? 0 : fixed);
      rows.push({ n, text: rowText(n, m[3] ?? "", body), cell });
    } else if (kind === "tree") rows.push({ n: first + i++, text: l });
  }
  return { head, frame: lines.slice(0, at), titles, kind, rows, total: Number.isNaN(total) ? undefined : total, first, screen: listed, visible: visible === undefined ? undefined : Number(visible), titleRows };
}

/** The most pages one read scrolls through. */
const MAX_PAGES = 60;

/**
 * The columns a missing name is close to (its words in a column's id or title), when there are some: ten
 * "Length" columns say more than all seventy (Astra's review, 2026-11-23).
 */
function nearColumns(names: string[], asked: string[]): string {
  const words = asked.flatMap((w) => w.split(/[^a-z0-9]+/)).filter((w) => w.length > 1);
  const close = names.filter((n) => words.some((w) => n.toLowerCase().includes(w)));
  return close.length && close.length < names.length ? `the columns close to it are ${close.join(" | ")} (${close.length} of ${names.length})` : `its columns are ${names.join(" | ")}`;
}

/**
 * A table control's columns in view, from its legend, as onlyColumns lists them ("title=id"); the titles of those
 * `cols` names, as the legend writes them; and the names of `cols` none of them is.
 */
function tableColumnsIn(page: Page, cols: string[]): { listed: string[]; picked: string[]; missing: string[] } {
  const parsed = legendColumns(page.titles.find((t) => t.startsWith("  columns: ")) ?? "");
  const columns = parsed.map((c) => ({ ...c, title: c.title.toLowerCase() }));
  const { picked, missing } = pickColumns(columns, cols.map((c) => c.trim().toLowerCase()).filter(Boolean));
  const lower = new Set(missing.map((m) => m.toLowerCase()));
  return {
    listed: columns.map((c) => (c.id ? `${c.title}=${c.id}` : c.title)),
    picked: picked.map((p) => parsed.find((c) => c.index === p.index)?.title ?? p.title),
    missing: cols.map((c) => c.trim()).filter((c) => c && lower.has(c.toLowerCase())),
  };
}

const ROW_PARTS = /^( {2}row \d+(?: \(cell row \d+\))?(?: \((?:selected|total)\))*: )(.*)$/;
/** The title of a cell "Title=value" or "Title [col 14]=value", lower case. */
const cellTitle = (c: string) => (/^(.*?)(?:=| \[)/.exec(c)?.[1] ?? c).toLowerCase();

/**
 * The rows of a read of a table control in passes sideways, merged: each pass gives the cells of the columns it
 * found. A column read in any pass that has no value in a row is said empty (Title=""), not left out: left out,
 * it reads as not there (FB50 Cost center, bench 2026-12-06). A row with nothing in any pass stays "(empty)".
 */
class Merged {
  private rows = new Map<number, { row: Row; prefix: string; cells: string[]; data: boolean }>();
  private titles: string[] = [];
  add(page: Page, rows: Row[], cols: string[]): void {
    const only = cols.length ? onlyColumns({ ...page, rows }, cols).rows : rows;
    for (const t of cols.length ? tableColumnsIn(page, cols).picked : []) if (!this.titles.some((x) => x.toLowerCase() === t.toLowerCase())) this.titles.push(t);
    for (const [k, r] of only.entries()) {
      const whole = ROW_PARTS.exec(rows[k]?.text ?? "");
      const m = ROW_PARTS.exec(r.text);
      if (!m) {
        if (!this.rows.has(r.n)) this.rows.set(r.n, { row: r, prefix: "", cells: [], data: false });
        continue;
      }
      const e = this.rows.get(r.n) ?? { row: r, prefix: m[1] ?? "", cells: [], data: false };
      if (whole && whole[2] !== "(empty)") e.data = true;
      if (cols.length && m[2] !== "(empty)") e.cells.push(...(m[2] ?? "").split("; ").filter((c) => !/^[^=]*=""$/.test(c)));
      this.rows.set(r.n, e);
    }
  }
  /** Whether a pass found any column. */
  get found(): boolean {
    return this.titles.length > 0;
  }
  result(cols: string[]): Row[] {
    const rows = [...this.rows.values()].sort((a, b) => a.row.n - b.row.n).map((e) => {
      if (!e.prefix) return e.row;
      if (!e.data) return { ...e.row, text: `${e.prefix}(empty)` };
      const blank = this.titles.filter((t) => !e.cells.some((c) => cellTitle(c) === t.toLowerCase())).map((t) => `${t}=""`);
      return { ...e.row, text: `${e.prefix}${[...e.cells, ...blank].join("; ")}` };
    });
    return inOrder(rows, cols);
  }
}

/** The cells of table rows ("Title=value; ...") in the order `cols` names their titles; the others after them, as they were. */
function inOrder(rows: Row[], cols: string[]): Row[] {
  const rank = new Map(cols.map((c, i) => [c.trim().toLowerCase(), i] as const).reverse());
  const of = (cell: string) => rank.get((/^(.*?)(?:=| \[)/.exec(cell)?.[1] ?? cell).toLowerCase()) ?? cols.length;
  return rows.map((r) => {
    const m = /^( {2}row [^:]*: )(.*)$/.exec(r.text);
    if (!m || m[2] === "(empty)") return r;
    const cells = (m[2] ?? "").split("; ");
    return { ...r, text: `${m[1]}${cells.map((c, i) => ({ c, i, k: of(c) })).sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.c).join("; ")}` };
  });
}

/** The most sideways passes one read of a table control makes for columns out of view (one page each). */
const MAX_SIDEWAYS = 4;
/** The same for a read of every column ("*"): a page of columns each, as many as a scroll sideways goes (surfaces/webgui/lists.ts). */
const MAX_SIDEWAYS_ALL = 12;

/** The columns a table control's line in the full view names ("...; columns: Item | Material | Qty"), by number. */
function headColumns(block: string): string[] | undefined {
  const line = block.split("\n").find((l) => / {2}table {2}/.test(l) && l.includes("; columns: "));
  const titles = line ? line.slice(line.indexOf("; columns: ") + "; columns: ".length).split(" | ") : [];
  return titles.length ? titles.map((_, i) => String(i)) : undefined;
}

/** Rows `from` to `to` of a control, page by page, as the screen shows them now (a sideways pass of readRows). */
async function rowsOf(source: RowSource, id: string, from: number, to: number): Promise<{ rows: Row[]; page: ReadPage } | undefined> {
  const got = new Map<number, Row>();
  let page: ReadPage | undefined;
  let next = from;
  for (let pages = 0; pages < MAX_PAGES && next <= to; pages++) {
    if ((await source.scrollTo(next)) === false) break;
    const now = await source.block();
    if (!now) throw new ActionError(`No control "${id}" on this screen any more. Look at the screen again.`);
    page = pageOf(now.block, now.screen);
    let progress = false;
    let last = -1;
    for (const r of page.rows) {
      last = Math.max(last, r.n);
      if (r.n < from || r.n > to || got.has(r.n)) continue;
      got.set(r.n, r);
      progress = true;
    }
    if (!progress || last < next) break;
    next = last + 1;
    if (page.total !== undefined && next >= page.total) break;
  }
  return page ? { rows: [...got.values()], page } : undefined;
}

/**
 * Keeps only some columns of a page of a grid or a table control: `cols`
 * names them by column id or title (any case), by field part ("POSNR") or by
 * position (core/reads.ts pickColumns). A grid's head names its columns
 * `ID=Title`; its rows hold one value per column. A table control's rows
 * name their cells `Title=value`. Other kinds are left as they are. Names
 * that match no column are said (`said`); when none matches, every column
 * is kept: the read still answers, with what the columns are.
 */
export function onlyColumns(page: Page, cols: string[]): Page {
  const want = cols.map((c) => c.trim().toLowerCase()).filter(Boolean);
  if (!want.length || allColumns(cols)) return page;
  const near = (names: string[], asked = want) => nearColumns(names, asked);
  const split = (row: string) => {
    const m = /^( {2}row \d+(?: \(cell row \d+\))?(?: \((?:selected|total)\))*: )(.*)$/.exec(row);
    return m ? { prefix: m[1] ?? "", body: m[2] ?? "" } : undefined;
  };
  if (page.kind === "grid") {
    const colsAt = page.head.indexOf("; columns: ");
    if (colsAt < 0) return page;
    const headPrefix = page.head.slice(0, colsAt + 11);
    const tail = page.head.slice(colsAt + 11);
    const emptyAt = tail.indexOf("; empty in these rows: ");
    const names = (emptyAt >= 0 ? tail.slice(0, emptyAt) : tail).split(" | ");
    const columns: Column[] = names.map((n, index) => {
      const at = n.indexOf("=");
      return { id: at < 0 ? n : n.slice(0, at), title: at < 0 ? "" : n.slice(at + 1), index };
    });
    const { picked, missing } = pickColumns(columns, want);
    if (!picked.length) return { ...page, said: `no column ${cols.map((c) => c.trim()).join(", ")} in this grid, so every column is here: ${near(names)}` };
    const keep = picked.map((c) => ({ n: names[c.index] ?? "", i: c.index }));
    // A name that matched no column is said, not dropped in silence.
    const lost = missing.length ? `; no column ${missing.join(", ")}: ${near(names, missing.map((m) => m.toLowerCase()))}` : "";
    return {
      ...page,
      head: `${headPrefix}${keep.map(({ n }) => n).join(" | ")}  (${keep.length} of ${names.length} columns${lost})`,
      rows: page.rows.map((r) => {
        const p = split(r.text);
        if (!p) return r;
        const cells = p.body.split(" | ");
        return { ...r, text: `${p.prefix}${keep.map(({ i }) => cells[i] ?? "").join(" | ")}` };
      }),
    };
  }
  if (page.kind === "table") {
    // The legend names each column "N Title=cell id": a column asked for by its cell id ("txtVBAP-POSNR"), or by
    // the SAP name in it ("VBAP-POSNR"), is the column of that title and index. Before, only titles matched, and
    // every row of a read by ids came back "(empty)" (live 2026-11-20, VA03 items).
    const legend = page.titles.find((t) => t.startsWith("  columns: ")) ?? "";
    const parsed = legendColumns(legend);
    const columns = parsed.map((c) => ({ ...c, title: c.title.toLowerCase() }));
    const titleCase = new Map(parsed.map((c) => [c.index, c.title]));
    const { picked: byId, missing } = pickColumns(columns, want);
    const titleOf = (c: string) => (/^(.*?)(=| \[)/.exec(c)?.[1] ?? c).toLowerCase();
    const indexOf = (c: string) => /^[^=]*? \[col (\d+)\](?:=| \[[xX ]\]$)/.exec(c)?.[1];
    const kept = (c: string) => {
      const t = titleOf(c);
      if (want.includes(t)) return true;
      const i = indexOf(c);
      return byId.some((b) => b.title === t && (i === undefined || Number(i) === b.index));
    };
    const listed = columns.map((c) => (c.id ? `${c.title}=${c.id}` : c.title));
    if (columns.length && !byId.length) return { ...page, said: `no column ${cols.map((c) => c.trim()).join(", ")} in this table, so every column is here: ${near(listed)}` };
    const lost = columns.length && missing.length ? `no column ${missing.join(", ")}: ${near(listed, missing.map((m) => m.toLowerCase()))}` : "";
    return {
      ...page,
      ...(lost ? { said: lost } : {}),
      rows: page.rows.map((r) => {
        const p = split(r.text);
        if (!p) return r;
        const cells = p.body.split("; ").filter(kept);
        // A column asked for that has a cell in view but no value in this row: said empty, not left out. Left
        // out, it read as not there, and the agent scrolled to it (FB50 Cost center, bench 2026-12-06).
        const blank = byId.filter((b) => !cells.some((c) => titleOf(c) === b.title)).map((b) => `${titleCase.get(b.index) ?? b.title}=""`);
        if (!cells.length) return { ...r, text: `${p.prefix}(empty)` };
        return { ...r, text: `${p.prefix}${[...cells, ...blank].join("; ")}` };
      }),
    };
  }
  if (page.kind === "list") return listOnly(page, cols, want);
  return page;
}

/** The cells of a list line as pageOf writes them: "AA {3} | 1.000,00 {53}". */
export const listCells = (body: string): { text: string; c: number }[] =>
  body.split(" | ").flatMap((cell) => {
    const m = /^(.*) \{(\d+)\}$/.exec(cell);
    return m ? [{ text: m[1] ?? "", c: Number(m[2]) }] : [];
  });

/** A list's column: a title of its heading, from its position to the next title's. */
export interface ListSpan {
  title: string;
  from: number;
  to: number;
}

/**
 * The heading of a list among its title lines, and its columns. The heading is a run of title lines one under the
 * other: the last run that names a column of `want`, else the last run (the one right above the rows). The lines
 * above it, apart from it by a blank line, are the list's header ("Table: T024", "Displayed Fields: 8 of 9", SM37's
 * selection), and they name no column. Before, each of their cells was a column too: "T024 {16}" cut SE16's EKNAM
 * {15} to one character, "Chef,H. {15}" went to "T024", and "EKNAM=Chef,H." answered "no row matches (all rows
 * read)" on T024's row 0 (release check 0.8.0, SAP-198).
 */
export function listHeading(titles: string[], want: string[]): { heads: { text: string; c: number }[]; spans: ListSpan[] } {
  const TITLE = /^ {2}title (\d+): (.*)$/;
  const lines = titles.map((t) => {
    const m = TITLE.exec(t);
    return { n: m ? Number(m[1]) : Number.NaN, cells: listCells(m ? (m[2] ?? "") : t.replace(/^ {2}title \d+: /, "")) };
  });
  let use = lines;
  if (lines.length > 1 && lines.every((l) => !Number.isNaN(l.n))) {
    const runs: (typeof lines)[] = [];
    for (const l of [...lines].sort((a, b) => a.n - b.n)) {
      const run = runs.at(-1);
      if (run && l.n === (run.at(-1)?.n ?? Number.NaN) + 1) run.push(l);
      else runs.push([l]);
    }
    const names = (run: typeof lines) => run.some((l) => l.cells.some((c) => want.includes(c.text.trim().toLowerCase())));
    const withCells = runs.filter((run) => run.some((l) => l.cells.length));
    use = withCells.filter(names).at(-1) ?? withCells.at(-1) ?? lines;
  }
  // "[sel]" is the reads' name of the checkbox column left of the titles (SAP-204), not a column: as a title from the
  // box's offset it took the box out of selectionBox, and "MANDT=" answered rows "not compared" (review of #246).
  const heads = use
    .flatMap((l) => l.cells)
    .filter((h) => h.text.trim() !== "[sel]")
    .sort((a, b) => a.c - b.c);
  return { heads, spans: heads.map((h, i) => ({ title: h.text, from: h.c, to: heads[i + 1]?.c ?? Number.MAX_SAFE_INTEGER })) };
}

/**
 * Is a list cell the row's selection box ("[ ] {1}") left of the heading's first title: it is in no column. Before, it
 * overlapped SE16's "MANDT {3}" and was taken for it: "MANDT=" matched every row of T024, a `cols MANDT` read showed
 * "[ ] {1}", and "MANDT=900" was "not compared … it is a checkbox" (SAP-198).
 */
export function selectionBox(cell: { text: string; c: number }, spans: { from: number }[]): boolean {
  return spans.length > 0 && /^\[[xX ]?\]$/.test(cell.text.trim()) && cell.c < Math.min(...spans.map((s) => s.from));
}

/** The column of `spans` a list cell overlaps most (amounts are aligned right); none for the row's selection box. */
export function listColumnOf<S extends { from: number; to: number }>(cell: { text: string; c: number }, spans: S[]): S | undefined {
  if (selectionBox(cell, spans)) return undefined;
  const end = cell.c + Math.max(1, cell.text.length);
  let best: S | undefined;
  let most = 0;
  for (const s of spans) {
    const overlap = Math.min(end, s.to) - Math.max(cell.c, s.from);
    if (overlap > most) {
      most = overlap;
      best = s;
    }
  }
  return best;
}

/**
 * Keeps only some columns of a list (FBL5N "Type,DocumentNo"; before, `cols`
 * was not applied to lists, live 2026-11-23). A column is named by a title
 * of the list's heading ("DocumentNo") or by its position in braces ("78").
 * A heading's column runs from its position to the next heading's; a cell
 * belongs to the column it overlaps most (amounts are aligned right). Rows
 * that hold none of the columns (totals, the item lines of ME2L) are left out.
 */
function listOnly(page: Page, cols: string[], want: string[]): Page {
  const { heads, spans } = listHeading(page.titles, want);
  const picked: { from: number; to: number }[] = [];
  for (const w of want) {
    const byTitle = spans.filter((s) => s.title.toLowerCase() === w);
    if (byTitle.length) picked.push(...byTitle);
    else if (/^\d+$/.test(w)) picked.push(spans.find((s) => s.from === Number(w)) ?? { from: Number(w), to: Number(w) + 1 });
  }
  if (!picked.length)
    return {
      ...page,
      said: `no column ${cols.map((c) => c.trim()).join(", ")} in this list, so every column is here: name a column by a title of the list's heading${heads.length ? ` (${heads.map((h) => `${h.text} {${h.c}}`).join(", ")})` : ""} or by its position, the number in braces after a value`,
    };
  const columnOf = (cell: { text: string; c: number }) => listColumnOf(cell, spans.length ? spans : picked);
  const keep = (cell: { text: string; c: number }) => picked.some((p) => (spans.includes(p as (typeof spans)[number]) ? columnOf(cell) === p : cell.c === p.from));
  let dropped = 0;
  const rows = page.rows.flatMap((r) => {
    const m = /^( {2}row \d+(?: \((?:selected|total)\))*: )(.*)$/.exec(r.text);
    if (!m) return [r];
    const cells = listCells(m[2] ?? "").filter(keep);
    if (!cells.length) {
      dropped++;
      return [];
    }
    return [{ ...r, text: `${m[1]}${cells.map((x) => `${x.text} {${x.c}}`).join(" | ")}` }];
  });
  return { ...page, rows, ...(dropped ? { left: dropped } : {}) };
}

/**
 * A page of a list with its heading line and the lines under it in the heading's columns (view/compact.ts
 * inHeadingColumns); undefined when the list has no heading line. Title lines are keyed by their screen row,
 * rows after them. `top`: the page starts at the list's first line, so a row may be its heading; else only a
 * title line is (a read from row 7 of a list with no title rows took its first line of values for one).
 */
function inPlainColumns(page: Page, fixed: number, top: boolean): { page: Page; cols: number[]; head: number } | undefined {
  const TITLE = /^( {2}title (\d+): )(.*)$/;
  const ROW_LINE = /^( {2}row \d+: )(.*)$/;
  const entries: { key: number; cells: { c: number; text: string }[] }[] = [];
  // Only lines whose every cell has its column.
  const cellsOf = (body: string) => {
    const cells = listCells(body);
    return cells.length && cells.length === body.split(" | ").length ? cells : undefined;
  };
  for (const t of page.titles) {
    const m = TITLE.exec(t);
    const cells = m ? cellsOf(m[3] ?? "") : undefined;
    if (m && cells) entries.push({ key: Number(m[2]), cells });
  }
  page.rows.forEach((r, i) => {
    const m = ROW_LINE.exec(r.text);
    const cells = m ? cellsOf(m[2] ?? "") : undefined;
    if (cells) entries.push({ key: fixed + 1 + i, cells });
  });
  const heads = new Set(entries.filter((e) => top || e.key <= fixed).map((e) => e.key));
  const got = inHeadingColumns(entries, heads);
  if (!got) return undefined;
  const titles = page.titles.map((t) => {
    const m = TITLE.exec(t);
    const body = m ? got.plain.get(Number(m[2])) : undefined;
    return m && body !== undefined ? `${m[1]}${body}` : t;
  });
  const rows = page.rows.map((r, i) => {
    const m = ROW_LINE.exec(r.text);
    const body = got.plain.get(fixed + 1 + i);
    return m && body !== undefined ? { ...r, text: `${m[1]}${body}` } : r;
  });
  return { page: { ...page, titles, rows }, cols: got.cols, head: got.head };
}

/**
 * The title rows of a list, from pages read at different scroll positions:
 * the count under which the pages agree best. Below it a row is the same on
 * every page (a title); from it on, a row shows line `first + row - count`,
 * so two pages show one line at rows that differ by their scroll distance.
 * Only pages that show some lines in common count (a page one line on is
 * read for this): the title area of pages far apart says little, and SAP
 * changes it near the end of some lists (FBL5N shows a part of the next
 * page's header there). Undefined when no two pages are at different
 * positions; a tie goes to the count nearest `hint`.
 */
export function titleRowsOf(pages: { first: number; screen: Map<number, string> }[], hint = 0): number | undefined {
  const bottom = Math.max(0, ...pages.flatMap((p) => [...p.screen.keys()]));
  // Pages near enough to share lines whatever the count: the same pairs judge every count.
  const near = Math.max(1, Math.floor((bottom + 1 - hint) / 2));
  const pairs: [(typeof pages)[number], (typeof pages)[number]][] = [];
  for (let a = 0; a < pages.length; a++)
    for (let b = a + 1; b < pages.length; b++) {
      const d = Math.abs((pages[a]?.first ?? 0) - (pages[b]?.first ?? 0));
      if (d > 0 && d <= near) pairs.push([pages[a]!, pages[b]!]);
    }
  if (!pairs.length) return undefined;
  let best: { k: number; score: number } | undefined;
  for (let k = 0; k <= bottom + 1; k++) {
    let score = 0;
    for (const [a, b] of pairs) {
      let pair = 0;
      let shared = 0;
      for (let r = 0; r < k; r++) {
        const x = a.screen.get(r);
        const y = b.screen.get(r);
        if (x === undefined && y === undefined) continue;
        pair += x === y ? 1 : -1;
      }
      const d = b.first - a.first;
      for (let r = k; r <= bottom; r++) {
        const rb = r - d;
        if (rb < k || rb > bottom) continue;
        const x = a.screen.get(r);
        const y = b.screen.get(rb);
        if (x === undefined && y === undefined) continue;
        pair += x === y ? 1 : -1;
        shared++;
      }
      // Pages that share no line: their title areas alone say little (see above).
      if (shared) score += pair;
    }
    if (!best || score > best.score || (score === best.score && Math.abs(k - hint) < Math.abs(best.k - hint))) best = { k, score };
  }
  return best?.k;
}

/**
 * Rows between the last row the screen showed before a read and the first
 * row of the range asked for: the agent took the last row it saw for
 * another number (ME2L, P2P-05: "row 15 (cell row 20)", then rows 20-47
 * were asked for and PO 4500001184 in rows 16 to 19 was never seen). Said
 * in the answer; "" when the range follows on, or nothing was shown.
 */
export function skippedNote(before: Page | undefined, from: number): string {
  const shown = before?.rows.map((r) => r.n) ?? [];
  if (!shown.length) return "";
  const last = Math.max(...shown);
  if (from <= last + 1) return "";
  const a = last + 1;
  const b = from - 1;
  return ` The screen showed rows up to ${last}: row${a === b ? ` ${a} is` : `s ${a} to ${b} are`} not in this read ("rows":"${a}-${b}" reads ${a === b ? "it" : "them"}).`;
}

/**
 * The title rows of a list whose reader does not say them (SAP GUI), measured as a read of "rows" measures them: the
 * page on show and one a line further on (or back, at the end). The list is left on that second page. Undefined when
 * the control is no scrolling list, or the two pages tell nothing (a list SAP holds where it is).
 */
export async function listTitleRows(source: RowSource): Promise<number | undefined> {
  const now = await source.block();
  if (!now) return undefined;
  const one = pageOf(now.block, now.screen);
  if (one.kind !== "list" || one.visible === undefined) return undefined;
  const pages = [one];
  const probe = async (row: number) => {
    await source.scrollTo(row);
    const b = await source.block();
    if (b) pages.push(pageOf(b.block, b.screen));
  };
  await probe(one.first + 1);
  if (pages[pages.length - 1]?.first === one.first && one.first > 0) await probe(one.first - 1);
  return titleRowsOf(pages, one.titleRows ?? 0);
}

/**
 * What a read's note says when it could not put the control back where the screen had it: the rows on the screen
 * are others than before the read (view/report-rows.ts does not take such a read into an action's answer).
 */
export const LEFT_SCROLLED = "the control is now scrolled there.";

/**
 * In the note of a read of a SAP GUI list that holds rows from below the page: "row" in an action takes them too
 * (the driver scrolls to the row, SAP-253); a cell id only those on the screen.
 */
export const PAST_THE_SCREEN = "an action on a row off the screen scrolls to it";

/** Reads lines `from` to `to` of a classic list: see the head of this file. */
async function readList(source: RowSource, id: string, from: number, to: number, start: ReadPage, cols: string[] | undefined, skipped: string, prior: ReadPage | undefined): Promise<string> {
  const pages: ReadPage[] = [start];
  // The line each page was asked for: a page that starts before it is the end of the list.
  const asked: number[] = [from];
  const read = async (row: number): Promise<ReadPage> => {
    await source.scrollTo(row);
    const now = await source.block();
    if (!now) throw new ActionError(`No control "${id}" on this screen any more. Look at the screen again.`);
    const p = pageOf(now.block, now.screen);
    pages.push(p);
    asked.push(row);
    return p;
  };
  const one = start;
  const scrolls = one.visible !== undefined;
  // Web GUI says how many title rows a list has, and how many lines it has in all.
  const webgui = /\bbelow \d+ title rows/.test(one.head);
  // One more page, one line further on (or back, at the end): it tells the title rows apart from the lines.
  if (scrolls) {
    const next = await read(one.first + 1);
    if (next.first === one.first && one.first > 0) await read(one.first - 1);
  }
  // The count a page tells, from the top of the list when one is there: Web GUI's page shrinks by one once the
  // list has moved (ECC FBL5N, 2026-11-22), so a scrolled page's "below N title rows" can be one off. A tie-break only.
  const hint = [...pages.filter((p) => p.first === 0), ...pages].map((p) => p.titleRows).find((x) => x !== undefined) ?? 0;
  const total = () => pages[pages.length - 1]?.total;
  /**
   * A count that numbers a line at or past the end of the list is too small:
   * Web GUI's total counts the lines (key 10 of the scrollbar). A blank title
   * row taken for a line put FBL5N's rows one on and said "of 57" for 56
   * (live 2026-11-23). SAP GUI's total can be one off: not checked there.
   */
  const fits = (k: number): number => {
    const all = total();
    if (!webgui || all === undefined) return k;
    const bottom = Math.max(0, ...pages.flatMap((p) => [...p.screen.keys()]));
    let n = k;
    while (n < bottom && pages.some((p) => [...p.screen.keys()].some((r) => r >= n && p.first + r - n >= all))) n++;
    return n;
  };
  // Measured: two pages told the title rows apart (titleRowsOf), not the hint alone.
  let measured = titleRowsOf(pages, hint);
  let fixed = fits(measured ?? hint);
  const linesOf = (p: ReadPage) => [...p.screen.entries()].filter(([r]) => r >= fixed).map(([r, text]) => ({ n: p.first + r - fixed, r, text }));
  /**
   * Is line `n` read? A page has read the lines from its first one to the
   * last one it shows (blank lines have no cells); the last page of the list
   * every line after its first one.
   */
  const seen = (n: number) =>
    pages.some((p, i) => {
      if (n < p.first) return false;
      const end = (asked[i] ?? 0) > p.first ? Number.MAX_SAFE_INTEGER : p.first + Math.max(fixed, ...p.screen.keys()) - fixed;
      return n <= end;
    });
  // SAP GUI numbers a row as the screen shows it with the list at its top (line 0 is row `fixed`), Web GUI by line.
  const off = () => (webgui ? 0 : fixed);
  for (let k = pages.length; scrolls && k < MAX_PAGES; k++) {
    const end = Math.min(to - off(), (total() ?? Number.MAX_SAFE_INTEGER) - 1);
    let next = Math.max(0, from - off());
    while (next <= end && seen(next)) next++;
    if (next > end) break;
    const before = pages.map((p) => p.first);
    const p = await read(next);
    // A list that does not move any more.
    if (before.includes(p.first) && !seen(next)) break;
    const again = titleRowsOf(pages, hint);
    if (again !== undefined) measured = again;
    fixed = fits(again ?? fixed);
  }
  // SAP GUI does not say the title rows: the count measured goes to the driver, for the list's later views and actions.
  if (!webgui && scrolls && measured !== undefined) source.titles?.(fixed);
  let last = pages[pages.length - 1]!;
  const lines = new Map<number, string>();
  for (const p of pages) for (const l of linesOf(p)) if (!lines.has(l.n)) lines.set(l.n, l.text);
  // The list goes back to where the screen had it, as a table control does: a read changes nothing on the
  // screen (FBL5N was left scrolled, live 2026-11-23).
  let restored = false;
  if (prior && prior.first !== last.first) {
    await source.scrollTo(prior.first);
    // SAP says the list is back where a page was read: that page is the screen again (nothing else was sent since).
    const known = source.landed?.() === prior.first ? pages.find((p) => p.first === prior.first) : undefined;
    const now = known ? undefined : await source.block();
    const back = known ?? (now ? pageOf(now.block, now.screen) : undefined);
    if (back && back.first === prior.first) {
      last = back;
      restored = true;
    }
  }
  // The screen as it is now: where a cell id finds a line.
  const onScreen = new Map(linesOf(last).map((l) => [l.n, l.r]));
  const top = pages.reduce((a, p) => (p.first < a.first ? p : a), pages[0]!);
  const allTitles = [...top.screen.entries()].filter(([r]) => r < fixed).sort((a, b) => a[0] - b[0]);
  // The list's header lines (FBL5N: 12 lines about the customer) come once, with a read from line 0; any other
  // read has the column heading only, not 900 bytes again each time: the list's heading line (SE16: its field
  // names), else the title line with the most cells. Not always that one: SE16's "Displayed Fields: 5 of 5 Fixed
  // Columns ..." has more cells than a heading of 7 fields or fewer, and a search by title matched no row past 200.
  const allRows = [...lines.entries()].sort((a, b) => a[0] - b[0]).map(([n, t]) => ({ n, text: rowText(n, "", t) }));
  const headKey = inPlainColumns({ head: "", frame: [], kind: "list", total: undefined, titles: allTitles.map(([r, t]) => `  title ${r}: ${t}`), rows: allRows }, fixed, false)?.head;
  const heading = allTitles.find(([r]) => r === headKey) ?? allTitles.reduce<[number, string] | undefined>((a, t) => (!a || t[1].split(" | ").length >= a[1].split(" | ").length ? t : a), undefined);
  const whole = from === 0 && !cols?.length;
  const shift = off();
  // SAP GUI numbers the title rows with the lines: those in the range asked for are read too.
  const titlesAsked = webgui ? [] : allTitles.filter(([r]) => r >= from && r <= to).map(([r]) => r);
  const kept = whole || !heading ? allTitles : allTitles.filter(([r]) => r === heading[0] || titlesAsked.includes(r));
  const titles = kept.map(([r, t]) => `  title ${r}: ${t}`);
  const titlesLeft = allTitles.length - kept.length;
  const max = Math.max(-1, ...lines.keys());
  const count = Math.max(total() ?? 0, max + 1);
  // SAP GUI: the list's line says its rows in the numbers the read gives them.
  const head = webgui
    ? last.head.replace(/\bbelow \d+ title rows/, `below ${fixed} title rows`)
    : last.head.replace(/\b\d+ rows \((visible \d+(?:, first \d+)?)[^)]*\)/, `${count} lines${fixed ? ` below ${fixed} title rows` : ""}: rows 0 to ${count + shift - 1} ($1)`);
  let page: Page = {
    head,
    frame: last.frame,
    kind: "list",
    titles,
    rows: [...lines.entries()]
      .map(([line, t]): [number, string] => [line + shift, t])
      .filter(([n]) => n >= from && n <= to)
      .sort((a, b) => a[0] - b[0])
      .map(([n, t]) => ({ n, text: rowText(n, "", t) })),
    total: count + shift,
  };
  const read0 = [...titlesAsked, ...page.rows.map((r) => r.n)];
  if (cols?.length) page = onlyColumns(page, cols);
  // A list with a heading line (SE16) in its columns, as the screen's view writes it: an empty cell where a line
  // has no value, not each cell with its column (SAP-147). Not with "cols": its lines hold some columns only.
  const plain = cols?.length ? undefined : inPlainColumns(page, fixed, from === 0);
  if (plain) page = plain.page;
  const firstOn = [...onScreen.entries()].sort((a, b) => a[0] - b[0])[0];
  // Web GUI's view numbers a list's lines as this read does, and so does "row" in its actions. SAP GUI's view numbers them as this read does with the list at its top, and so do "row" in its actions and cell ids:
  // one number for the view and the read (SAP-143: a read of "20-46" after a view up to row 20 skipped 4 lines).
  const titled = fixed ? `rows 0 to ${fixed - 1} are its title rows` : "it has no title rows";
  // SAP GUI acts on a line by its cell on the screen: the driver scrolls to a row this read gives from further down
  // (SAP-253; before, "row 353 of the list wnd[1]/usr is not on the screen", field test 0.9.0). A cell id counts rows
  // on the screen only: said where the read holds others.
  const lastOn = Math.max(-1, ...onScreen.values());
  const past = !webgui && page.rows.some((r) => r.n > lastOn);
  const where = !firstOn
    ? ""
    : webgui
      ? ` Rows are numbered in the whole list (line 0 is the first line below ${fixed} title row${fixed === 1 ? "" : "s"}): "rows" and "row" in actions take these numbers. A cell id counts rows on the screen: row ${firstOn[0]} is lbl[col,${firstOn[1]}] now, col in braces.`
      : last.first === 0
        ? past
          ? ` Rows are numbered as the screen shows them with the list at its top (${titled}): the view and "row" in actions take these numbers (${PAST_THE_SCREEN}); cell ids (lbl[col,row], col in braces) those of the rows on the screen, 0 to ${lastOn}.`
          : ` Rows are numbered as the screen shows them with the list at its top (${titled}): the view, "row" in actions and cell ids (lbl[col,row], col in braces) take these numbers.`
        : ` Rows are numbered as the screen shows them with the list at its top (${titled}): the view and "row" in actions take these numbers. The list is scrolled ${last.first} lines down now: a cell id counts rows on the screen, row ${firstOn[0] + shift} is screen row ${firstOn[1]} (lbl[col,${firstOn[1]}]), col in braces.`;
  const left = `${page.left ? ` ${page.left} rows that hold none of these columns are left out.` : ""}${page.said ? ` ${page.said}.` : ""}${plain ? ` Rows without braces have their cells in columns ${plain.cols.join(",")}.` : ""}`;
  // A list that did not move (no scrollbar that counts, or one that could not be read, SAP-127): no word of a scroll.
  const still = last.first === (prior?.first ?? start.first) && pages.every((p) => p.first === start.first);
  const scrolledTo = still ? "" : !restored ? ` ${LEFT_SCROLLED}` : webgui ? ` the list is scrolled back to line ${prior?.first ?? 0}, as it was.` : prior?.first ? ` the list is scrolled back to where it was, ${prior.first} lines down.` : " the list is scrolled back to its top, as it was.";
  const moreTitles = titlesLeft ? ` ${titlesLeft} more title line${titlesLeft === 1 ? "" : "s"} (the list's header) come with "rows" from 0.` : "";
  // The list read to its end, and its last lines hold nothing: said, with the number of the last line that does. Else
  // "of 54" sent the agent after row 53, twice, on a list whose last line was row 52 (ME2L, bench 2026-12-06).
  const ends = max >= 0 && max < count - 1 && to - shift >= count - 1 && seen(count - 1);
  const lineCount = `${count} lines${shift ? ` below its ${shift} title rows` : ""}`;
  const lastLine = ends ? ` Row ${max + shift} is the list's last line with anything in it (SAP counts ${lineCount}, blank ones included).` : "";
  // A read that ends short of the list's end says what is left (SAP GUI: the list's line gives its last row as a guess).
  const lastRow = count + shift - 1;
  const rest = !webgui && read0.length && !ends && to < lastRow ? ` Rows ${to + 1} to ${lastRow} are not in this read ("rows":"${to + 1}-${lastRow}" reads them).` : "";
  const note = read0.length
    ? `  (rows ${Math.min(...read0)} to ${Math.max(...read0)} of ${count + shift}${scrolledTo ? `;${scrolledTo}` : "."}${left}${where}${moreTitles}${lastLine}${rest})`
    : ends && from - shift > max
      ? `  (no rows ${from} to ${to}: row ${max + shift} is the list's last line with anything in it; SAP counts ${lineCount}, blank ones included)`
      : `  (no rows ${from} to ${to}: the list has ${count ? (shift ? `rows 0 to ${lastRow}` : `${count} lines`) : "fewer lines"})`;
  // Rows the read skips past are said first: at the end of a long answer the agent did not see it (live 2026-11-23).
  const first = skipped ? [`  (${skipped.trim()})`] : [];
  return [...page.frame, page.head, ...first, ...page.titles, ...page.rows.map((r) => r.text), note].join("\n");
}

/** Runs of rows that hold nothing on one line: "  rows 25 to 40: (empty)". */
function foldEmpty(rows: Row[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (!/^ {2}row \d+: \(empty\)$/.test(r.text)) {
      out.push(r.text);
      continue;
    }
    let j = i;
    while (j + 1 < rows.length && /^ {2}row \d+: \(empty\)$/.test(rows[j + 1]!.text) && rows[j + 1]!.n === rows[j]!.n + 1) j++;
    out.push(j > i ? `  rows ${r.n} to ${rows[j]!.n}: (empty)` : r.text);
    i = j;
  }
  return out;
}

/**
 * Reads rows `from` to `to` of a grid, table control, tree or list.
 * `before` is the control as the screen showed it before the read (its
 * block of the full view): a table control is scrolled back there after the
 * read, and rows the range skips past are said.
 */
export async function readRows(source: RowSource, id: string, from: number, to: number, asked?: string[], before?: { block: string; screen: string }, until?: (rows: string[]) => boolean): Promise<string> {
  const prior = before ? pageOf(before.block, before.screen) : undefined;
  // "*": every column (GitHub #303). A grid, a list, a tree or an editor gives every column as read, so nothing is
  // picked; a table control's columns are all of its head's, by number, so that Web GUI's are scrolled sideways to.
  const every = allColumns(asked);
  let cols = every ? undefined : asked;
  const skipped = skippedNote(prior, from);
  const got = new Map<number, Row>();
  let page: Page | undefined;
  let read: ReadPage | undefined;
  let next = from;
  // The lowest row a page of a table control started at: rows above it were never on the screen.
  let lowest = Number.MAX_SAFE_INTEGER;
  // Why the read stopped short: the source did not scroll on purpose, SAP left the table where it was, or the page limit.
  let unscrolled = false;
  let held = false;
  // The caller has what it read for (`until`): no page further.
  let enough = false;
  let pages = 0;
  for (; pages < MAX_PAGES && next <= to; pages++) {
    if ((await source.scrollTo(next)) === false) unscrolled = true;
    const now = await source.block();
    if (!now) throw new ActionError(`No control "${id}" on this screen any more. Look at the screen again.`);
    read = pageOf(now.block, now.screen);
    page = read;
    lowest = Math.min(lowest, read.first);
    if (read.kind === "other") throw new ActionError(`"${id}" has no rows to read: "rows" works on a grid, a table control, a tree, a list or an ABAP editor.`);
    if (every && read.kind === "table" && !cols) cols = headColumns(now.block);
    // A classic list has title rows above the lines that scroll: read apart, see readList.
    if (read.kind === "list") return readList(source, id, from, to, read, cols, skipped, prior?.kind === "list" ? prior : undefined);
    let progress = false;
    let last = -1;
    for (const r of page.rows) {
      last = Math.max(last, r.n);
      if (r.n < from || r.n > to || got.has(r.n)) continue;
      got.set(r.n, r);
      progress = true;
    }
    // The end of the list, or a control that does not move (it starts short of the row aimed at).
    if (!progress || last < next) {
      held = read.first < next;
      break;
    }
    next = last + 1;
    // An editor's last line is `total` (lines from 1); a grid's last row is `total - 1`.
    if (page.total !== undefined && next >= page.total + (read.kind === "editor" ? 1 : 0)) break;
    if (until?.([...got.values()].map((r) => r.text))) {
      enough = true;
      break;
    }
  }
  if (!page || !read) throw new ActionError(`"${id}" could not be read.`);
  const table = page.kind === "table";
  // Columns asked for on both sides of one page sideways (Web GUI draws only the columns in view): the read brought
  // in some, and the others are read in more passes, the table scrolled sideways to them. Before, they were "no
  // column" while the legend listed them as "more to the left" (VL03N, VA03 items, field test 2026-12-16, SAP-155).
  let sideways: { rows: Row[]; missing: string[]; out: Sideways; every: boolean } | undefined;
  if (table && cols?.length && source.sideways && !(source.stuck?.() ?? false)) {
    let { missing } = tableColumnsIn(page, cols);
    if (missing.length) {
      const merged = new Merged();
      merged.add(page, [...got.values()], cols.filter((c) => c.trim() && !missing.includes(c.trim())));
      let out: Sideways = { moved: false, shifted: false, left: [], right: [] };
      for (let k = 0; k < (every ? MAX_SIDEWAYS_ALL : MAX_SIDEWAYS) && missing.length; k++) {
        out = await source.sideways(missing);
        if (!out.moved) break;
        const more = await rowsOf(source, id, from, to);
        if (!more) break;
        const still = tableColumnsIn(more.page, missing).missing;
        const now = missing.filter((m) => !still.includes(m));
        page = more.page;
        read = more.page;
        if (!now.length) break;
        merged.add(more.page, more.rows, now);
        missing = still;
      }
      // Moved sideways short of the columns: the legend is the one of the screen as it is now.
      if (!out.moved && out.shifted) {
        const now = await source.block();
        if (now) page = { ...pageOf(now.block, now.screen), rows: page.rows };
      }
      // No pass found any column: every column, as a read whose "cols" match none (a typo, an id) answers.
      sideways = { rows: merged.found ? merged.result(cols) : [...got.values()], missing, out, every: !merged.found };
    }
  }
  // A table control goes back to where the screen had it: a read changes nothing on the screen (MM03 "Select
  // View(s)": a read left it scrolled, live 2026-11-23). Its rows keep their numbers either way.
  let at = read.first;
  // A scroll SAP refused (false) left it where the read did: the answer says so, and which row a cell id counts from.
  if (table && prior?.kind === "table" && prior.first !== read.first && (await source.scrollTo(prior.first)) !== false) at = prior.first;
  // A tree goes back too: left at the end of a long read, its nodes near the top were off screen, and a click on one
  // the read had just listed failed (SPRO, Codex 2026-12-15). Its head is then the one the screen showed.
  const tree = page.kind === "tree";
  let treeBack = false;
  if (tree && prior?.kind === "tree" && prior.first !== read.first && (await source.scrollTo(prior.first)) !== false) {
    treeBack = true;
    page = { ...page, head: prior.head };
  }
  // The head says where the table is now.
  if (table) page = { ...page, head: page.head.replace(/; row 0 here is row \d+ of the table\)$/, ")").replace(/(\(visible [^()]*?)(?:, first \d+)?\)/, (_m, v: string) => `${v}${at ? `, first ${at}` : ""})`) };
  // Nothing scrolled: what is not on show was not read, and is not said to be blank, missing or scrolled to.
  const stuck = source.stuck?.() ?? false;
  let said = "";
  if (sideways) {
    // The names no pass found: a column of the table out of view (the table did not scroll to it) is said not read,
    // with the way to it; before, it was "no column" while the legend listed it (SAP-155). The others are no column.
    const { missing, out } = sideways;
    const lower = (xs: string[]) => xs.map((m) => m.toLowerCase());
    const side = (to: "left" | "right") => missing.filter((m) => out[to].includes(m));
    const notRead = (["left", "right"] as const).flatMap((to) => {
      const xs = side(to);
      return xs.length ? [` Column${xs.length > 1 ? "s" : ""} ${xs.join(", ")} not read: out of view to the ${to}, and the table did not scroll there; scroll "to":"${to}" and read again.`] : [];
    });
    const none = missing.filter((m) => !out.left.includes(m) && !out.right.includes(m));
    const { listed } = tableColumnsIn(page, none);
    said = notRead.join("");
    if (sideways.every) said += none.length ? ` no column ${none.join(", ")} in this table, so every column is here: ${nearColumns(listed, lower(none))}.` : " Every column in view is here.";
    else if (none.length) said += ` no column ${lower(none).join(", ")}: ${nearColumns(listed, lower(none))}.`;
    got.clear();
    for (const r of sideways.rows) got.set(r.n, r);
  } else if (cols?.length) {
    const only = onlyColumns({ ...page, rows: [...got.values()] }, cols);
    const miss = stuck && only.said ? /no column (.+?)(?: in this \w+, so|:)/.exec(only.said)?.[1] : undefined;
    if (only.said) said = miss ? ` Column ${miss} is not on show: not read.` : ` ${only.said}.`;
    page = only;
    got.clear();
    for (const r of only.rows) got.set(r.n, r);
  }
  const rows = [...got.values()].sort((a, b) => a.n - b.n);
  const total = page.total === undefined ? "" : ` of ${page.total}`;
  const scrolledTo = table
    ? at === read.first
      ? " the table is now scrolled there."
      : ` the table is scrolled back to row ${at}, as it was.`
    : tree
      ? // Only a Web GUI tree scrolls with a read ("rows N to M on screen"); SAP GUI's stays where it was, the view pages.
        `${!/\(rows \d+ to \d+ on screen\b/.test(page.head) ? "" : treeBack ? ` the tree is scrolled back to row ${prior?.first ?? 0}, as it was;` : " the tree is now scrolled there;"} an action on any node scrolls to it.`
      : " the control is now scrolled there.";
  const where = table
    ? ` Rows are numbered in the whole table: "row" in select, set and check takes these numbers, and the server scrolls to the row. A cell id counts rows on the screen instead${at ? `: <id>[col,0] is row ${at} now` : ""}.`
    : "";
  // Rows past the last one that holds something, up to the end of the table, are blank lines SAP counts too.
  const end = page.total === undefined ? undefined : Math.min(to, page.total - 1);
  const filled = rows.filter((r) => !/: \(empty\)$/.test(r.text)).map((r) => r.n);
  const lastFilled = filled.length ? Math.max(...filled) : undefined;
  const allDrawn = read.visible !== undefined && page.total !== undefined && read.first + read.visible >= page.total;
  const blank =
    table && end !== undefined && lastFilled !== undefined && lastFilled < end && (allDrawn || rows.some((r) => r.n === end))
      ? ` Rows ${lastFilled + 1} to ${end} hold nothing: SAP counts ${page.total} rows in this table, blank lines included.`
      : "";
  const unit = page.kind === "editor" ? "lines" : "rows";
  if (stuck) {
    const last = Math.min(to, (page.total ?? to + 1) - 1);
    const out: string[] = [];
    for (let n = from, a = -1; n <= last + 1; n++) {
      const missing = n <= last && !got.has(n);
      if (missing && a < 0) a = n;
      if (!missing && a >= 0) {
        out.push(a === n - 1 ? `${a}` : `${a} to ${n - 1}`);
        a = -1;
      }
    }
    const notShown = out.length ? ` ${unit === "rows" ? "Rows" : "Lines"} ${out.join(", ")} are not on show: not read.` : "";
    const head = rows.length ? `${unit} ${rows[0]?.n} to ${rows[rows.length - 1]?.n}${total};` : "";
    return [...page.frame, page.head, ...page.titles, ...(table ? foldEmpty(rows) : rows.map((r) => r.text)), `  (${`${head}${notShown}${where}${skipped}${said}`.trim()})`].join("\n");
  }
  // A table control SAP did not scroll up to `from` (an error in the status bar holds the screen): its rows
  // above are not read, which is not "they hold nothing" (bench MD-01, Web GUI ECC, 2026-12-06).
  const span = (a: number, b: number) => (a === b ? `Row ${a} is` : `Rows ${a} to ${b} are`);
  // A source that did not scroll on purpose says why itself: the rows are only named.
  const above =
    table && from < lowest && lowest !== Number.MAX_SAFE_INTEGER
      ? ` ${span(from, Math.min(to, lowest - 1))} not read${unscrolled ? "." : `: SAP did not scroll the table there; it starts at row ${lowest}.`}`
      : "";
  const readTo = rows.length ? (rows[rows.length - 1]?.n ?? -1) : -1;
  const limited = pages >= MAX_PAGES && next <= to;
  const short = table && !blank && end !== undefined && rows.length && readTo < end;
  const after = !short
    ? ""
    : unscrolled || enough
      ? ` ${span(readTo + 1, end)} not read.`
      : limited
      ? ` ${span(readTo + 1, end)} not read in one call: read from row ${readTo + 1}.`
      : held
        ? ` ${span(readTo + 1, end)} not read: SAP did not scroll the table there.`
        : ` ${span(readTo + 1, end)} not read: the table did not draw them.`;
  const unreached = `${above}${after}`;
  // Rows count from 0: the last row is said, so that no read is aimed past it (REP-02, ME2N: rows "43-60" of 43).
  const lastRow = page.total === undefined ? undefined : page.total - (page.kind === "editor" ? 0 : 1);
  const theEnd = lastRow !== undefined && rows.length && rows[rows.length - 1]?.n === lastRow ? " (the end)" : "";
  const range = lastRow === undefined ? (page.total ?? "fewer") : page.total === 0 ? `no ${unit}` : page.kind === "editor" ? `lines 1 to ${lastRow}` : `rows 0 to ${lastRow}`;
  const note = rows.length
    ? `  (${unit} ${rows[0]?.n} to ${rows[rows.length - 1]?.n}${total}${theEnd};${scrolledTo}${unreached}${blank}${where}${skipped}${said})`
    : unreached
      ? `  (${unreached.trim()}${skipped})`
      : table && page.total !== undefined && from < page.total
        ? `  (rows ${from} to ${Math.min(to, page.total - 1)} hold nothing on the screen: SAP counts ${page.total} rows in this table, blank lines included. If you expect values here, look at the table with its id: it may be outside the part of the page that is drawn.${skipped})`
        : page.total !== undefined && from < page.total
          ? `  (${unit} ${from} to ${Math.min(to, lastRow ?? to)} were not read: the control did not draw them; it has ${range}${skipped ? `.${skipped}` : ""})`
          : `  (no ${unit} ${from} to ${to}: the control has ${typeof range === "string" ? range : `${range} ${unit}`}${skipped ? `.${skipped}` : ""})`;
  return [...page.frame, page.head, ...page.titles, ...(table ? foldEmpty(rows) : rows.map((r) => r.text)), note].join("\n");
}
