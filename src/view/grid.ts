/**
 * A grid or a table in a view, read as columns and rows, and a row found by its cells. Text in, facts out: the
 * recorder, the replay and the SDK's locators (sdk/locators.ts) read a grid by the same rules.
 */
import { MAX_READ_ROWS } from "../core/reads.js";
import { SEARCH_ROWS } from "./rowsearch.js";

/** What to do about data that has not come, from the view's mark: select the section it is in, or read again later. */
export function notLoadedTodo(text: string): string {
  if (/\((?:rows )?not loaded yet: select its section\)|NOTE the table's rows are not loaded yet/.test(text)) return "select its section first";
  if (/\(not loaded yet: look again\)|\(loading: its rows|NOTE the table is still loading/.test(text)) return "wait for the page, then read it again";
  return "select its section first, or wait for the page";
}

/** A grid's rows as read: column ids and titles, and each row's cells. */
export interface GridState {
  found: boolean;
  id: string;
  /** Column ids (grid) or titles (table control). */
  columns: string[];
  titles: string[];
  /** Rows in all, when the control says. */
  total?: number;
  rows: { n: number; cells: string[]; text: string }[];
  text: string;
  /** False when its rows have not come yet (a Fiori table still loading, or in a section the page has not loaded): `rows` and `total` say nothing. */
  loaded?: false;
  /**
   * SAP was still working on a step when the wait for it was over: nothing was read, and `found` says nothing.
   * @experimental
   */
  working?: true;
}

/** A Fiori table whose rows have not come (surfaces/fiori/page/look.ts tableLoad): on its head, or as a read of its rows' note. */
const ROWS_NOT_LOADED = /\((?:loading: its rows are not read yet|rows not loaded yet)\b|^NOTE the table(?: is still loading|'s rows are not loaded yet)/m;

/** A Fiori table's head: "Table #items columns: Item | Material (3 rows)"; a label and shown properties may come before "columns:". */
const isFioriHead = (l: string): boolean => /^[\w.]+ #\S/.test(l) && l.includes(" columns: ");

/**
 * A Fiori table's column titles, and its row count when the head says one: the head ends with
 * "(3 rows, 3 loaded; rows 0-2 here)", or "(2 loaded; rows 0-1 here)" when the binding gives no count; a grid
 * table's, "(30 rows and a total row, 12 drawn; rows 0-11 here)".
 */
function fioriColumns(head: string): { titles: string[]; total?: number } {
  const rest = head.slice(head.indexOf(" columns: ") + " columns: ".length);
  let cut = rest.length;
  let total: number | undefined;
  // The last " (" that starts with a count: a column title may hold parentheses, the notes after it ("(STALE: ...)") too.
  for (let p = rest.lastIndexOf(" ("); p >= 0; p = p > 0 ? rest.lastIndexOf(" (", p - 1) : -1) {
    // Rows that have not come: no count, and the note is no column.
    if (/^ \((?:loading: its rows|rows not loaded yet)\b/.test(rest.slice(p, p + 32))) {
      cut = p;
      break;
    }
    // Columns hidden for width: on no row's line of the view. After the count when there is one, so the search goes on.
    if (rest.startsWith(" (hidden for width: ", p)) {
      cut = p;
      continue;
    }
    const m = /^ \((\d+) (rows|loaded|drawn)\b/.exec(rest.slice(p, p + 32));
    if (!m) continue;
    cut = p;
    if (m[2] === "rows") total = Number(m[1]);
    break;
  }
  return { titles: rest.slice(0, cut).split(" | ").map((c) => c.trim()), ...(total === undefined ? {} : { total }) };
}

/** A column of a DIAG table control's head, "Item VBAP-POSNR": the text the head shows (title, else tooltip), then the SAP name. */
function diagColumn(token: string): { name: string; title: string; text: string } {
  const t = token.trim();
  const i = t.lastIndexOf(" ");
  return i < 0 ? { name: t, title: "", text: t } : { name: t.slice(i + 1), title: t.slice(0, i), text: t };
}

/**
 * The cells of a DIAG table row, "Item=10; Material=[M-01]; Text(ZITM-TEXT1)=one", one per column; `handles`
 * holds each column's handles. The view writes the cells in column order, so a row is cut only where "; " is
 * followed by a handle of a column further right and "=": a text holding "; ", or another column's handle, stays
 * in its cell. Where one column's handle comes twice in a row, the later is its cell (the earlier is in the text
 * of the cell before).
 */
function diagCells(body: string, handles: string[][]): string[] {
  const at = (p: number): { p: number; col: number; key: string } | undefined => {
    let hit: { p: number; col: number; key: string } | undefined;
    handles.forEach((hs, col) => {
      for (const key of hs) if (key && (!hit || key.length > hit.key.length) && body.startsWith(`${key}=`, p)) hit = { p, col, key };
    });
    return hit;
  };
  const chain: { p: number; col: number; key: string }[] = [];
  const take = (s: { p: number; col: number; key: string } | undefined) => {
    if (!s) return;
    const last = chain[chain.length - 1];
    if (!last || s.col > last.col) chain.push(s);
    else if (s.col === last.col && chain.length > 1) chain[chain.length - 1] = s;
  };
  take(at(0));
  for (let i = body.indexOf("; "); i >= 0; i = body.indexOf("; ", i + 2)) take(at(i + 2));
  const cells = handles.map(() => "");
  chain.forEach((s, j) => {
    const end = (chain[j + 1]?.p ?? body.length + 2) - 2;
    const value = body.slice(s.p + s.key.length + 1, end).replace(/ \((?:typed|ticked), sent with the next Enter\)$/, "");
    cells[s.col] = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
  });
  return cells;
}

/**
 * The cells of a table control's row, "Item=10; Description=Pump; large; Rej [x]", one per column; `handles` holds each
 * column's titles. As diagCells: a row is cut only where "; " is followed by a title of a column further right, so a
 * text holding "; ", or another column's "Title=", stays in its cell.
 */
function legendCells(body: string, handles: string[][]): string[] {
  type Start = { p: number; col: number; key: string; box?: string };
  const at = (p: number): Start | undefined => {
    let hit: Start | undefined;
    handles.forEach((hs, col) => {
      for (const key of hs) {
        if (!key || (hit && key.length <= hit.key.length)) continue;
        const box = /^ \[(x| )\](?=; |$)/.exec(body.slice(p + key.length, p + key.length + 6))?.[1];
        if (body.startsWith(`${key}=`, p) || (body.startsWith(key, p) && box !== undefined)) hit = { p, col, key, ...(box !== undefined && !body.startsWith(`${key}=`, p) ? { box } : {}) };
      }
    });
    return hit;
  };
  const chain: Start[] = [];
  const take = (s: Start | undefined) => {
    const last = chain[chain.length - 1];
    if (s && (!last || s.col > last.col)) chain.push(s);
  };
  take(at(0));
  for (let i = body.indexOf("; "); i >= 0; i = body.indexOf("; ", i + 2)) take(at(i + 2));
  const cells = handles.map(() => "");
  chain.forEach((s, j) => {
    const end = (chain[j + 1]?.p ?? body.length + 2) - 2;
    cells[s.col] = s.box !== undefined ? (s.box === "x" ? "true" : "false") : body.slice(s.p + s.key.length + 1, end);
  });
  return cells;
}

/**
 * Reads the compact text of one control (as `look({ id })` gives it) into rows and cells.
 * Three row formats: an ALV grid writes "row 0: 4700 | 01.02.2005 | 100.00" under a head
 * "columns: VBELN=Sales Doc. | ..."; a table control writes "row 0: Item=10; Material=M-01; Rej [x]"
 * under "  columns: 0 Item=txtVBAP-POSNR (read-only), 1 Material=ctxtRV45A-MABNR, ...";
 * a table control of the DIAG view writes "row 0 r10: Item=10; Material=[M-01]" (an input
 * cell in brackets) under "r8  table TC \"Items\"  3 rows (...), 2 columns: Item VBAP-POSNR | Material VBAP-MATNR".
 * A Fiori table writes "row 0 #items-row-0: 10 | M-01" under "Table #items columns: Item | Material (3 rows, ...)",
 * and its rows only when a range is asked for.
 * @experimental
 */
export function parseGrid(text: string, id: string): GridState {
  const lines = text.split("\n");
  const fioriHead = lines.find(isFioriHead);
  const head = lines.find((l) => / {2}(grid|table|tree|list)\b/.test(l) && !l.startsWith(" ")) ?? fioriHead ?? "";
  if (!head) return { found: false, id, columns: [], titles: [], rows: [], text };
  let total = Number(/(?<!\d)(\d+) (?:rows|lines)\b|\brows (\d+)/.exec(head)?.slice(1).find((x) => x !== undefined) ?? Number.NaN);
  const rows: GridState["rows"] = [];
  let columns: string[] = [];
  let titles: string[] = [];
  const legend = lines.find((l) => l.startsWith("  columns: "));
  const diagTable = !legend && /^r\d+ {2}table /.test(head);
  /** DIAG table control: per column, the handles its cells may carry, in the order they are tried. */
  const handles: string[][] = [];
  /** Table control: each column's number on screen (the legend skips hidden ones), for "Title [col N]" cells. */
  const numbers: number[] = [];
  if (legend) {
    // Table control: "0 Item=txtVBAP-POSNR (read-only)": the title, then the cell id without its type prefix.
    // The legend may end with "; 41 more to the right (scroll ...): ..." (columns scrolled out): not columns.
    // Cut where that starts: a regex running on to the end of the line is slow on a long one.
    const all = legend.slice("  columns: ".length);
    const more = all.search(/; \d+ more to the (?:left|right) \(/);
    const drawn = more < 0 ? all : all.slice(0, more);
    for (const c of drawn.split(/, (?=\d+ )/)) {
      const m = /^(\d+) (.*?)=(\S+)/.exec(c);
      numbers.push(Number(m?.[1] ?? Number.NaN));
      titles.push(m?.[2] ?? c);
      columns.push((m?.[3] ?? c).replace(/^[a-z]+/, ""));
    }
  } else if (diagTable) {
    // "Item VBAP-POSNR | Material VBAP-MATNR | right of the edge, open: ... | (3 more, ...)": the text the head shows, then the SAP name.
    const at = head.indexOf("columns: ");
    const cols = (at < 0 ? [] : head.slice(at + "columns: ".length).split(" | ")).filter((c) => !c.startsWith("right of the edge") && !/^\(\d+ more/.test(c)).map(diagColumn);
    const count = new Map<string, number>();
    for (const c of cols) count.set(c.title, (count.get(c.title) ?? 0) + 1);
    for (const c of cols) {
      columns.push(c.name);
      titles.push(c.title || c.name);
      // As the view names a column's cells (src/surfaces/diag/decoder/view.ts): by its text when no other column of the head shows it,
      // else "text(NAME)", "(NAME)" without a text. "text(NAME)" is taken too (a longer handle wins where both fit),
      // and the head's whole text (a column without a SAP name).
      handles.push([...new Set([c.title && count.get(c.title) === 1 ? c.title : `${c.title}(${c.name})`, `${c.title}(${c.name})`, c.text])]);
    }
  } else if (head === fioriHead) {
    const f = fioriColumns(head);
    titles = f.titles;
    columns = [...titles];
    total = f.total ?? Number.NaN;
  } else {
    // "; columns: ", not the "selected columns: " a grid's line can say before it (SAP GUI and Web GUI, SAP-248).
    const own = head.indexOf("; columns: ");
    const at = own < 0 ? head.search(/(?<!\bselected )columns: /) : own + 2;
    // Web Dynpro names the columns empty in every row drawn after the others ("; empty: Note, Weight"): they have no cells.
    const listed = at < 0 ? "" : head.slice(at + "columns: ".length);
    const empty = listed.indexOf("; empty: ");
    const named = empty < 0 ? listed : listed.slice(0, empty);
    const cols = named ? named.split(" | ").map((c) => c.trim()) : [];
    columns = cols.map((c) => c.split("=")[0] ?? c);
    titles = cols.map((c) => c.split("=").slice(1).join("=") || c);
  }
  for (const l of lines) {
    // A Fiori grid table's row fixed at its bottom says so before its id: "row 3 (fixed at the bottom) #id: ...". Notes,
    // r<n> and #id in one repeated choice, each starting with its own character, an id never holding ": ", and cells
    // that cannot fail to match: a line is read one way only, in linear time.
    const m = /^ {2}row (\d+)(?: \([^)]*\)| r\d+| #(?:[^\s:]|:(?=\S))+)*: ([\s\S]*)/.exec(l);
    if (!m) continue;
    const body = m[2] ?? "";
    let cells: string[];
    if (diagTable) cells = diagCells(body, handles);
    // "Title=value" or "Title [x]" per cell, in column order; an empty cell is left out of the row. Two columns with one
    // title are written "Description [col 4]=...".
    else if (legend) cells = legendCells(body, titles.map((t, i) => [`${t} [col ${numbers[i]}]`, t]));
    else {
      // Web Dynpro: a selected row ends with "  (selected)"; a tree row's first cell starts with [+] or [-].
      cells = body
        .replace(/ {2}\(selected\)$/, "")
        .split(" | ")
        .map((c) => c.trim());
      if (cells[0]) cells[0] = cells[0].replace(/^\[[+-]\] /, "");
    }
    rows.push({ n: Number(m[1]), cells, text: body });
  }
  // Rows that have not come: what was read of them, and the count the binding gives meanwhile ("0 rows"), say nothing.
  if (head === fioriHead && ROWS_NOT_LOADED.test(text)) return { found: true, id, columns, titles, rows: [], text, loaded: false };
  return { found: true, id, columns, titles, ...(Number.isNaN(total) ? {} : { total }), rows, text };
}

/** A row named by its cells: column id or title -> the cell's whole text. */
export type RowKey = Record<string, string>;

/** `VBELN=4711, POSNR=10`: a key as the answers say it. */
export const keyText = (key: RowKey): string =>
  Object.entries(key)
    .map(([k, v]) => `${k}=${v || '""'}`)
    .join(", ");

/** The column a name means: its id (a table control's with or without the cell's type prefix), else its title; -1 for none. */
export function columnOf(g: GridState, col: string): number {
  const want = col.toLowerCase();
  const bare = col.replace(/^[a-z]+(?=[A-Z0-9_])/, "").toLowerCase();
  const i = g.columns.findIndex((c) => !!c && (c.toLowerCase() === want || c.toLowerCase() === bare));
  return i >= 0 ? i : g.titles.findIndex((c) => c.toLowerCase() === want);
}

/** What rowsWhere read: the rows whose cells are the key's, and whether every row of the control was read. */
export interface RowsFound {
  /** False when the control is not on the screen. */
  found: boolean;
  /** The numbers of the rows that match, from 0 as the view numbers them (in the whole control). */
  rows: number[];
  /** How many rows were read. */
  read: number;
  /** How many rows the control has, when it says so. */
  total?: number;
  /** Every row was read: no match, or one, says so of the whole control. */
  complete: boolean;
  /** False when the control's rows have not come yet (see GridState): no answer is drawn from it. */
  loaded?: false;
}

/** How rowsWhere reads. */
export interface RowsOptions {
  /**
   * The row an action names by its place, from the first read, while a value typed before it is not sent yet. When it
   * is the only row on show that matches, it is the answer: reading on would scroll, and the scroll would send the value.
   */
  at?: (text: string) => number | undefined;
}

/** The rows a view says are blank: a table control's "rows 4 to 9: (empty)", and "Rows 4 to 29 hold nothing" under a read of rows. */
function blankRows(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/^ {2}rows? (\d+)(?: to (\d+))?: \(empty\)$|\brows (\d+) to (\d+) hold nothing/gim)) {
    const from = Number(m[1] ?? m[3]);
    for (let n = from; n <= Number(m[2] ?? m[4] ?? from) && n < SEARCH_ROWS; n++) out.push(n);
  }
  return out;
}

/**
 * The rows of control `id` whose cells are the key's (whole text, blanks around ignored). Reads the rows on the
 * screen, then on from the first row not read yet (a read scrolls the control; a table control goes back) until
 * every row is read, or SEARCH_ROWS of them, or a read gives no new row (SAP held the screen). `read(range)` reads
 * the control, as sap.look with "id" and "rows" does. Throws when the key names a column the control does not have.
 */
export async function rowsWhere(read: (range?: { from: number; to: number }) => Promise<string>, id: string, key: RowKey, options: RowsOptions = {}): Promise<RowsFound> {
  const text = await read();
  const first = parseGrid(text, id);
  if (!first.found) return { found: false, rows: [], read: 0, complete: false };
  if (first.loaded === false) return { found: true, rows: [], read: 0, complete: false, loaded: false };
  const want = Object.entries(key);
  const match = new Set<number>();
  const seen = new Set<number>();
  const had = new Set<string>();
  let total = first.total;
  // Each page by its own columns: a view leaves out a column that is empty in the rows it shows.
  const take = (g: GridState, ranged: boolean): number => {
    const idx = want.map(([col, v]) => [columnOf(g, col), v.trim()] as const);
    // A column a page before had, and this one names no cell of, is blank in its rows.
    const missing = want.find(([col], k) => (idx[k]?.[0] ?? -1) < 0 && !had.has(col))?.[0];
    want.forEach(([col], k) => (idx[k]?.[0] ?? -1) >= 0 && had.add(col));
    if (missing !== undefined && ranged && g.rows.length) throw new Error(`${id} has no column "${missing}" (columns: ${[...g.columns, ...g.titles].filter(Boolean).join(", ") || "none named"})`);
    const before = seen.size;
    // Rows shown without a column of the key are not read yet: a read of rows shows every column.
    if (missing === undefined)
      for (const r of g.rows) {
        seen.add(r.n);
        if (idx.every(([i, v]) => (r.cells[i] ?? "").trim() === v)) match.add(r.n);
      }
    const blank = blankRows(g.text);
    for (const n of blank) seen.add(n);
    return seen.size - before;
  };
  take(first, false);
  const place = options.at?.(text);
  if (place !== undefined && match.size === 1 && match.has(place)) return { found: true, rows: [place], read: seen.size, ...(total !== undefined ? { total } : {}), complete: true };
  const next = () => {
    let n = 0;
    while (seen.has(n)) n++;
    return n;
  };
  const all = () => total !== undefined && next() >= total;
  let ended = false;
  for (let from = next(); !all() && from < SEARCH_ROWS; from = next()) {
    const text = await read({ from, to: Math.min(from + MAX_READ_ROWS, SEARCH_ROWS) - 1 });
    const page = parseGrid(text, id);
    if (!page.found) break;
    if (page.loaded === false) return { found: true, rows: [], read: seen.size, ...(total !== undefined ? { total } : {}), complete: false, loaded: false };
    total ??= page.total;
    const got = take(page, true);
    if (got && seen.has(from)) continue;
    // Nothing more came, and nothing said not read: the end of the control, when it gives no count, or when its count
    // is over the rows read by the total lines it draws (a Fiori analytical table counts them).
    const totals = page.text.match(/^ {2}total\b/gm)?.length ?? 0;
    ended = !got && !/\bnot read\b/.test(text) && (total === undefined || total - next() <= totals);
    break;
  }
  return { found: true, rows: [...match].sort((x, y) => x - y), read: seen.size, ...(total !== undefined ? { total } : {}), complete: ended || all() };
}

/**
 * The one row a key names, or an error that says why there is none: no row, several, or rows that could not be read
 * (another one may have the same cells). Never a guess.
 */
export function oneRow(f: RowsFound, id: string, key: RowKey): number {
  const k = keyText(key);
  const [n] = f.rows;
  if (!f.found) throw new Error(`${id} is not on the screen, so the row with ${k} could not be looked for`);
  if (f.loaded === false) throw new Error(`${id} has not loaded its rows yet, so the row with ${k} could not be looked for: ${notLoadedTodo("")}`);
  if (f.rows.length > 1) throw new Error(`rows ${f.rows.slice(0, 10).join(", ")}${f.rows.length > 10 ? ", ..." : ""} of ${id} all have ${k}: one row is needed. Add a column to the cells that name it`);
  if (n !== undefined && f.complete) return n;
  const some = `${f.read}${f.total !== undefined ? ` of its ${f.total}` : ""} rows`;
  if (n === undefined) throw new Error(`no row of ${id} has ${k}${f.complete ? "" : ` among the ${some} that could be read. Narrow the list first (a filter, the selection)`}`);
  throw new Error(`row ${n} of ${id} has ${k}, but only ${some} could be read and another may have them too. Narrow the list first (a filter, the selection)`);
}
