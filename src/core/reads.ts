/**
 * Reads that cost no second call: the arguments of a read (`sap_look` with
 * "id", "rows", "cols"; the same inside `sap_act`), taken as agents write
 * them, and what an action's answer adds so that the agent does not look
 * again (the rows a scroll brought into view, a table cell read back).
 *
 * Bench 2026-12-04: agents sent `{"do":"look","id":..,"rows":..}` inside
 * `sap_act` 360 times, and 402 looks right after an act read rows or a
 * control. Each extra call costs some 20k tokens of re-read prefix; a few
 * hundred characters more in an answer cost far less.
 */
import { ActionError } from "./types.js";

/**
 * How an action's note ends when the screen read after it may not be where its step leads: Web GUI still showed its
 * loading sign, or a request of the page was still open, when the server stopped waiting (surfaces/webgui/reader.ts). The
 * server sends such a screen nothing on its own (act-engine.ts reportRows: no scroll for the rows of a list).
 */
export const MAY_GO_ON = "not what the step should lead to, look again in a moment.)";
/** Does this note of an action say its step may not be over (MAY_GO_ON)? */
export const mayGoOn = (note: string): boolean => note.includes(MAY_GO_ON);

/** What a read asks for: `sap_look`'s "id", "rows", "cols", "full" and "query". */
export interface ReadArgs {
  id?: string;
  rows?: string;
  cols?: string;
  full?: boolean;
  /** Only the lines that hold this text (view/query.ts). */
  query?: string;
}

/**
 * A control with this many rows or fewer shows them all in a view of the screen, while the view stays within
 * VIEW_BUDGET characters: the same cap on every classic view (view/compact.ts for SAP GUI scripting and Web GUI,
 * surfaces/diag/decoder/view.ts for DIAG). One more call costs some 20k tokens; 120 rows of a list cost far less.
 */
export const ROW_CAP = 120;
/** The rows a control longer than ROW_CAP shows; a line after them names the call that reads the others. */
export const STUB_ROWS = 50;
/** The characters a view may have before the rows of its longest controls are cut. */
export const VIEW_BUDGET = 30_000;

/** The most rows one read takes (the server scrolls page by page). */
export const MAX_READ_ROWS = 200;

/** The most rows one search reads (view/rowsearch.ts): a longer control is searched in parts. */
export const SEARCH_ROWS = 1000;

/** A maintenance view's Position button (SM30, VOV4): it goes to a key at once, where a search reads 1,000 rows a call. */
export const POSITION_BUTTON = "btnVIM_POSI_PUSH";
/** Does a view of the screen have the Position button, by its id (alone or at the end of a path)? */
export const hasPosition = (view: string): boolean => /(?:^|\/)btnVIM_POSI_PUSH\b/m.test(view);

/**
 * The call that goes to a key with Position: press it, type the key in the popup's first field ("Another entry", the
 * same ids in SAP GUI and Web GUI), Enter. M5 (2026-12-22): 14 of 16 Position presses were sent alone, to learn the
 * popup's ids; the 2 batched ones landed on the key in one call.
 */
export const positionCall = (key: string, button = POSITION_BUTTON): string =>
  `sap_act ${JSON.stringify({ actions: [{ do: "press", id: button }, { do: "set", id: "ctxtSVALD-VALUE[0,21]", value: key }, { do: "key", key: "Enter" }] })}`;

/** Quotes and blanks around a value: agents send `"'POSNR'"`, `" 0-9 "`. */
const unquote = (s: string) => s.trim().replace(/^["'`]+|["'`]+$/g, "").trim();

/**
 * The read a `{"do":"look",...}` step asks for, when it names more than the
 * screen: an id, rows, columns or the full view. Undefined for a bare look
 * (the screen after the step before it). Numbers and lists are taken as
 * text: `"rows":5`, `"cols":["POSNR","MATNR"]`.
 */
export function readArgsOf(raw: unknown): ReadArgs | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown): string | undefined => {
    if (typeof v === "number") return String(v);
    if (typeof v === "string") return unquote(v) || undefined;
    if (Array.isArray(v)) return v.map((x) => String(x)).join(",") || undefined;
    return undefined;
  };
  const out: ReadArgs = {};
  const id = str(r.id);
  const rows = str(r.rows);
  const cols = str(r.cols);
  if (id) out.id = id;
  if (rows) out.rows = rows;
  if (cols) out.cols = cols;
  if (r.full === true) out.full = true;
  const query = typeof r.query === "string" ? r.query.trim() : undefined;
  if (query) out.query = query;
  return Object.keys(out).length ? out : undefined;
}

/**
 * "120-180", "120", "120 to 180": the first and last row, counted from 0.
 * Quotes are trimmed; a range written backwards is turned round; a range
 * longer than MAX_READ_ROWS is cut to its first MAX_READ_ROWS rows. Either
 * is said in `note`, with the call that goes on.
 */
export function readRange(rows: string): { from: number; to: number; note?: string } {
  const m = /^\s*(\d+)\s*(?:(?:-|to|\.\.|:)\s*(\d+))?\s*$/.exec(unquote(rows));
  if (!m) throw new ActionError('"rows" is a range counted from 0, such as "120-180".');
  let from = Number(m[1]);
  let to = m[2] === undefined ? from : Number(m[2]);
  const notes: string[] = [];
  if (to < from) {
    [from, to] = [to, from];
    notes.push(`read as "${from}-${to}"`);
  }
  if (to - from >= MAX_READ_ROWS) {
    const asked = to;
    to = from + MAX_READ_ROWS - 1;
    notes.push(`cut to "${from}-${to}": a read takes ${MAX_READ_ROWS} rows at most; "rows":"${to + 1}-${Math.min(asked, to + MAX_READ_ROWS)}" reads on`);
  }
  return { from, to, ...(notes.length ? { note: `("rows" ${notes.join("; ")})` } : {}) };
}

/** The characters a full view of a Fiori page may have (bench 2026-12-07: 70-97k, past what the agent's tool result takes). */
export const FULL_CAP = VIEW_BUDGET;

/**
 * A full view cut to `cap` characters at a line end, with what goes on: the control the cut falls in (its
 * innermost container with an id) and the controls after it at each level around it, each read whole with sap_look "id". The
 * view as it is when it fits.
 */
export function cutFull(view: string, cap = FULL_CAP): string {
  if (view.length <= cap) return view;
  const end = view.lastIndexOf("\n", cap);
  const head = view.slice(0, end > 0 ? end : cap);
  const before = head.split("\n");
  const rest = view.slice(head.length).split("\n").filter((l) => l.trim());
  const indent = (l: string) => /^ */.exec(l)?.[0].length ?? 0;
  // An id on a line of a view: "id=<id>" (full), "#<id>" (compact), "<id>  <kind>" (SAP GUI, Web GUI).
  const idOf = (l: string) => /(?:^|\s)(?:id=|#)(\S+)/.exec(l)?.[1] ?? /^(\S+) {2}\S/.exec(l)?.[1];
  const what = (l: string) => {
    const t = l.trim();
    const type = t.split(/\s/, 1)[0] ?? "";
    return `${type.replace(/^sap\.(m|f|ui\.core|uxap|ui\.comp|ui\.mdc|ui\.table)\./, "")} ${idOf(l)}`;
  };
  // The containers the cut falls in, innermost first: each line above it less indented than the one before. Named:
  // the innermost table, list, section, panel, form or dialog among them, else the innermost.
  const chain: string[] = [];
  for (let k = before.length - 1, at = indent(rest[0] ?? ""); k >= 0 && at > 0; k--) {
    const l = before[k] as string;
    if (!l.trim() || indent(l) >= at) continue;
    at = indent(l);
    if (idOf(l)) chain.push(l);
  }
  const container = (l: string) => {
    const [type = "", kind = ""] = l.trim().split(/\s+/, 2);
    return /(Table|List|Tree|Section|Panel|Form|Dialog|Popover)$/.test(type.split(".").pop() ?? "") || /^(grid|table|tree|list)$/.test(kind);
  };
  const inside = chain.find(container) ?? chain[0];
  // After it: the controls left out that are not inside it, at every level of its ancestors (a footer bar after the
  // table, a section after the one the table is in), in order. A control named is read whole, so what is inside it
  // is not named.
  const ids: string[] = [];
  let floor = inside ? indent(inside) : Number.POSITIVE_INFINITY;
  for (const l of rest) {
    const id = idOf(l);
    if (!id || indent(l) > floor) continue;
    floor = indent(l);
    if (!ids.includes(id)) ids.push(id);
  }
  const parts = [
    inside ? `the cut is inside ${what(inside)}: sap_look {"id":"${idOf(inside)}"} reads it whole (a table: add "rows")` : "",
    ids.length
      ? `after it ${ids.length === 1 ? "comes one more, read by its id" : `come ${ids.length} more, each read by its id`}: ${ids.slice(0, 10).join(", ")}${ids.length > 10 ? ", ..." : ""}`
      : "",
  ].filter(Boolean);
  return `${head}\nNOTE the full view has ${view.length.toLocaleString("en-US")} characters, cut after the first ${head.length.toLocaleString("en-US")}${parts.length ? `: ${parts.join("; ")}` : ""}.`;
}

/** "VBELN, 'NETWR'" or ["VBELN","NETWR"]: the column names, trimmed. */
export function readCols(cols: string): string[] {
  return cols
    .split(",")
    .map(unquote)
    .filter(Boolean);
}

/**
 * "cols":"*": every column (GitHub #303). A grid's read and SAP GUI's table control hold every column already; Web
 * GUI draws a table control's columns in view only, and the read scrolls it sideways to the others (view/rows.ts).
 */
export const ALL_COLUMNS = "*";
/** Does `cols` ask for every column: "*" alone? */
export const allColumns = (cols: readonly string[] | undefined): boolean => cols?.length === 1 && cols[0]?.trim() === ALL_COLUMNS;

/** The characters a read of every column may have: past them its last rows are cut (capRows). */
export const READ_BUDGET = VIEW_BUDGET;

/**
 * A read of rows cut to `budget` characters: whole rows from the first, then a note with the last row kept and the
 * call that reads on (with `cols`, the columns read). A row of every column of SE16N's EKPO is some 600 characters: 200 of them would not fit in what
 * an agent's tool result takes. The text as it is when it fits, or when it has no rows to cut.
 */
export function capRows(text: string, id: string, budget = READ_BUDGET, cols = ALL_COLUMNS): string {
  if (text.length <= budget) return text;
  const lines = text.split("\n");
  const isRow = (l: string) => /^ {2}row \d+\b/.test(l);
  const rows = lines.flatMap((l, i) => (isRow(l) ? [i] : []));
  if (!rows.length) return text;
  const numberOf = (i: number) => Number(/^ {2}row (\d+)/.exec(lines[i] ?? "")?.[1]);
  const lastAsked = numberOf(rows[rows.length - 1] as number);
  const note = (n: number) => `  (cut after row ${n}: an answer holds ${budget.toLocaleString("en-US")} characters at most; sap_look ${JSON.stringify({ id, rows: `${n + 1}-${lastAsked}`, cols })} reads on)`;
  const before = lines.slice(0, rows[0]);
  // The read's own note after the rows stays, its range ending at the last row kept.
  const after = lines.slice((rows[rows.length - 1] as number) + 1);
  // Rows from the first while the rest fits; the lines between two rows (a row's second line) go with the row before.
  let size = [...before, note(lastAsked), ...after].join("\n").length;
  let end = rows[0] as number;
  for (let k = 0; k < rows.length; k++) {
    const stop = k + 1 < rows.length ? (rows[k + 1] as number) : (rows[k] as number) + 1;
    const add = lines.slice(rows[k], stop).reduce((n, l) => n + l.length + 1, 0);
    if (size + add > budget) break;
    size += add;
    end = stop;
  }
  if (end > (rows[rows.length - 1] as number)) return text;
  const body = lines.slice(rows[0], end);
  const lastKept = body.length ? numberOf(rows.filter((i) => i < end).at(-1) as number) : (rows[0] === undefined ? 0 : numberOf(rows[0])) - 1;
  const said = after.map((l) => l.replace(/^( {2}\((?:rows|lines) \d+ to )\d+/, (_m, head: string) => `${head}${lastKept}`));
  return [...before, ...body, ...said, note(lastKept)].join("\n");
}

/** The exact call that reads rows `from` to `to` (at most MAX_READ_ROWS of them) of a control. */
export function lookCall(id: string, from: number, to: number): string {
  const end = Math.min(to, from + MAX_READ_ROWS - 1);
  return `sap_look ${JSON.stringify({ id, rows: from === end ? String(from) : `${from}-${end}` })}`;
}

/**
 * The container a scripting id of a custom control names (`cntlRESULT_LIST/shell`, a tree in a docking container
 * `cntlG_CUSTOM_MAIN/shellcont[1]/shell`, also in a whole path `wnd[0]/usr/cntlGRID1/shell`): `RESULT_LIST`. DIAG
 * names its grids and trees by container; any other id is given back as it is.
 */
export const containerOf = (id: string): string => /(?:^|\/)cntl([^/]+)\/(?:shellcont\[\d+\]\/)?shell$/i.exec(id.trim())?.[1] ?? id;

/** A control of a view that has rows: its id as an action takes it, its kind, and the line its head is on. */
export interface RowControl {
  id: string;
  kind: "grid" | "table" | "tree" | "list";
  at: number;
}

/**
 * The controls with rows on a compact view: the format of view/compact.ts
 * (`<handle>  grid  ...`), and the DIAG view's (`r5  table NAME ...`,
 * `grid GRID1 (shell 3)  ...`, `list  54 rows`).
 */
export function rowControls(view: string): RowControl[] {
  const out: RowControl[] = [];
  view.split("\n").forEach((l, at) => {
    let m = /^(\S+) {2}(grid|table|tree|list) {2}/.exec(l);
    if (m) {
      out.push({ id: m[1] as string, kind: m[2] as RowControl["kind"], at });
      return;
    }
    m = /^(?:r\d+ {2})?table (\S+)/.exec(l);
    if (m) {
      out.push({ id: m[1] as string, kind: "table", at });
      return;
    }
    m = /^(?:r\d+ {2})?(grid|tree) (?:(\S+) )?\(shell (\d+)\)/.exec(l);
    if (m) {
      out.push({ id: m[2] ?? `shell ${m[3]}`, kind: m[1] as RowControl["kind"], at });
      return;
    }
    if (/^list {2}\d+ rows/.test(l)) out.push({ id: "list", kind: "list", at });
  });
  return out;
}

/** The control of a view an id names: the same id, or one ends with the other after a "/" (any case). */
export function rowControl(view: string, id: string): RowControl | undefined {
  const want = id.trim().toLowerCase();
  if (!want) return undefined;
  const all = rowControls(view);
  const bare = containerOf(want).toLowerCase();
  return all.find((c) => c.id.toLowerCase() === want) ?? all.find((c) => c.id.toLowerCase().endsWith(`/${want}`) || want.endsWith(`/${c.id.toLowerCase()}`)) ?? all.find((c) => containerOf(c.id).toLowerCase() === bare);
}

/** The row lines of a control of a view (`  row N...`), with their numbers. */
export function rowLines(view: string, c: RowControl): { n: number; text: string }[] {
  const lines = view.split("\n");
  const out: { n: number; text: string }[] = [];
  for (let i = c.at + 1; i < lines.length; i++) {
    const l = lines[i] ?? "";
    if (!l.startsWith(" ")) break;
    const m = /^ {2}row (\d+)\b/.exec(l);
    if (m) out.push({ n: Number(m[1]), text: l });
  }
  return out;
}

/**
 * Where a scroll asked for would put the first row: `to` (a row from 0, "next", "prev", "first", "last") from
 * `from`, a page of `visible` rows, `total` rows; within the rows the control can start at. Undefined when
 * not known ("here", sideways, no page size).
 */
export function scrollAim(to: unknown, from: number, visible: number | undefined, total: number | undefined): number | undefined {
  if (visible === undefined || total === undefined || Number.isNaN(visible) || Number.isNaN(total) || visible < 1) return undefined;
  const max = Math.max(0, total - visible);
  const want = typeof to === "number" ? to : to === "next" ? from + visible : to === "prev" ? from - visible : to === "first" ? 0 : to === "last" ? max : undefined;
  return want === undefined ? undefined : Math.max(0, Math.min(Math.floor(want), max));
}

/**
 * A scroll's answer, the same on every surface: "moved X to rows 40 to 59 of 120", "X is already there: rows
 * ...", or "X did not move" when SAP kept it short of the row asked for (`aimed`). Rows count from 0; the
 * last row of the control is said ("the end") so that no read is aimed past it. Said wrongly, an agent was
 * told "already there: rows 6 to 11" for "to 0" on a table that SAP did not move, and looked again and again
 * (bench MD-01, Web GUI ECC, 2026-12-06).
 */
export function scrollAnswer(a: { id: string; unit?: "rows" | "lines"; from: number; first: number; last: number; total: number | undefined; aimed?: number | undefined; why?: string }): string {
  const unit = a.unit ?? "rows";
  const of = a.total === undefined || Number.isNaN(a.total) ? "" : ` of ${a.total}`;
  const end = a.total !== undefined && !Number.isNaN(a.total) && a.last >= a.total - 1 ? " (the end)" : "";
  const where = `${unit} ${a.first} to ${a.last}${of}${end}`;
  // Short of a row past the end is the end, not a scroll SAP refused (a page size one off says so too).
  const atEnd = a.total !== undefined && a.last >= a.total - 1;
  if (a.first === a.from && a.aimed !== undefined && a.aimed !== a.first && !(a.aimed > a.first && atEnd))
    return `${a.id} did not move: it still shows ${where}, not ${unit.slice(0, -1)} ${a.aimed}${a.why ? `. ${a.why}` : ""}`;
  return a.first === a.from ? `${a.id} is already there: ${where}` : `moved ${a.id} to ${where}`;
}

/** The most rows a scroll's answer lists. */
export const SCROLL_ROWS = 15;

/**
 * What a scroll's answer adds, from its note ("scrolled X: rows 40 to 55 of
 * 120", "X is already there: rows ..."), the view after it and what the
 * answer already shows (`shown`): the rows it brought into view, up to
 * SCROLL_ROWS, that the answer does not show; for a scroll that moved
 * nothing, which rows are not on screen and the call that reads them.
 * "" when there is nothing to add.
 */
export function scrollAddition(note: string, view: string, shown: string): string {
  // "moved the page to show X: rows ..." (Web GUI: the rows below the page came into view) is a scroll that moved.
  const m = /(?:^|\b)(?:scrolled (\S+?): |moved the page to show (\S+?): |moved (\S+) to |(\S+) is already there: )(?:rows|lines) (\d+) to (\d+)(?: of (\d+))?/.exec(note);
  if (!m) return "";
  const id = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").replace(/:$/, "");
  const from = Number(m[5]);
  const to = Number(m[6]);
  const total = m[7] === undefined ? undefined : Number(m[7]);
  if (m[4] !== undefined) {
    const off: string[] = [];
    if (from > 0) off.push(`rows 0 to ${from - 1} (${lookCall(id, 0, from - 1)})`);
    if (total !== undefined && to + 1 < total) off.push(`rows ${to + 1} to ${total - 1} (${lookCall(id, to + 1, total - 1)})`);
    return off.length ? `nothing moved; not on screen: ${off.join(", ")}` : "nothing moved: every row is on screen";
  }
  const c = rowControl(view, id);
  if (!c) return "";
  // A scrolled SAP GUI list: its view numbers screen rows, the answer rows from the list's top (SAP-143). Not mixed.
  if (/ {2}\(rows here are screen rows\b/.test(view.split("\n")[c.at] ?? "")) return "";
  const rows = rowLines(view, c).filter((r) => r.n >= from && r.n <= to);
  const fresh = rows.filter((r) => !shown.includes(r.text.trim()));
  if (!fresh.length) return "";
  const listed = fresh.slice(0, SCROLL_ROWS);
  const more = fresh.length > listed.length ? `\n  (${fresh.length - listed.length} more: ${lookCall(id, (listed.at(-1)?.n ?? from) + 1, to)})` : "";
  return `rows now in view:\n${listed.map((r) => r.text).join("\n")}${more}`;
}

/**
 * A one-line read-back of a table cell a set wrote, from the view after it:
 * "read back: row 3 Material=[M-01]". Only for a set with "row" and "col"
 * (or a DIAG cell id "NAME[row]") on a control the view shows that row of,
 * and only when the answer does not already show that row. "" otherwise.
 */
export function cellReadBack(action: { do: string; id?: unknown; row?: unknown; col?: unknown }, view: string, shown: string): string {
  if (action.do !== "set" || typeof action.id !== "string") return "";
  let id = action.id;
  let row = typeof action.row === "number" ? action.row : undefined;
  let col = typeof action.col === "string" ? action.col : undefined;
  const cell = /^([^[\]/]+)\[(\d+)\]$/.exec(id);
  if (row === undefined && cell) {
    col = cell[1];
    row = Number(cell[2]);
    // A DIAG cell names its column: the table is the one whose head lists it.
    const lines = view.split("\n");
    const t = rowControls(view).find((c) => c.kind === "table" && new RegExp(`(?:^|[\\s|:])${escape(col ?? "")}(?:$|[\\s|])`).test(lines[c.at] ?? ""));
    if (!t) return "";
    id = t.id;
  }
  if (row === undefined) return "";
  const c = rowControl(view, id);
  if (!c) return "";
  const line = rowLines(view, c).find((r) => r.n === row);
  if (!line || shown.includes(line.text.trim()) || showsRow(shown, c.id, line.text)) return "";
  const value = col ? cellOf(view, c, line.text, col) : undefined;
  return `read back: ${c.id} ${value ?? line.text.trim()}`;
}

/**
 * Whether the answer already shows that row of control `id`, read after a later step: a batch's set is read back from
 * the view after it ("[476000] (typed, sent with the next Enter)"), and the answer's row after its Enter differs.
 */
function showsRow(shown: string, id: string, line: string): boolean {
  const label = /^ {2}(row \d+(?: r\d+)?)\b/.exec(line)?.[1];
  if (!label) return false;
  const named = new RegExp(`(?:^|\\s)${escape(id)}(?:\\s|$)`);
  const row = new RegExp(`^\\s+${escape(label)}(?:[ :(]|$)`);
  const lines = shown.split("\n");
  const indent = (l: string) => /^\s*/.exec(l)?.[0].length ?? 0;
  // Only a row line inside that control's block: the lines indented under the line that names it.
  return lines.some((l, i) => {
    if (!named.test(l)) return false;
    for (let j = i + 1; j < lines.length && indent(lines[j] ?? "") > indent(l); j++) if (row.test(lines[j] ?? "")) return true;
    return false;
  });
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The cell of column `col` in a row line, said as "row N Title=value"; undefined when the column cannot be told. */
function cellOf(view: string, c: RowControl, line: string, col: string): string | undefined {
  const lines = view.split("\n");
  const head = lines[c.at] ?? "";
  const m = /^ {2}(row \d+)(?: r\d+)?(?: \([^)]*\))*: (.*)$/.exec(line);
  if (!m) return undefined;
  const [, label, body = ""] = m;
  const want = col.toLowerCase().replace(/^(?:ctxt|txt|chk|rad|cmb|pwd)/, "");
  if (c.kind === "grid") {
    // "; columns: ", not the "selected columns: " a grid's line says before it (Web GUI, SAP GUI: SAP-248).
    const own = head.indexOf("; columns: ");
    const colsAt = own < 0 ? head.search(/(?<!\bselected )columns: /) : own + 2;
    if (colsAt < 0) return undefined;
    const names = head
      .slice(colsAt + 9)
      .split(/; /)[0]
      ?.split(" | ")
      .map((x) => (x.split("=", 1)[0] ?? "").toLowerCase());
    const i = names?.indexOf(want) ?? -1;
    const cells = body.split(" | ");
    return i >= 0 && i < cells.length ? `${label} ${col}=${cells[i]}` : undefined;
  }
  // A table control: the legend (compact) or the head (DIAG) gives the column's title.
  const legend = lines.slice(c.at + 1, c.at + 3).find((l) => l.startsWith("  columns: ")) ?? "";
  const byLegend = legendColumns(legend).find((x) => x.id.toLowerCase().replace(/^(?:ctxt|txt|chk|rad|cmb|pwd)/, "") === want)?.title;
  const byHead = new RegExp(`(?:: |\\| )([^|:]+?) ${escape(col)}(?: |$)`, "i").exec(head)?.[1];
  const title = (byLegend ?? byHead)?.trim();
  if (!title) return undefined;
  const cellText = body.split("; ").find((x) => x.startsWith(`${title}=`) || x.startsWith(`${title}(`) || x.startsWith(`${title} [col`));
  return cellText ? `${label} ${cellText}` : `${label} ${title} is empty`;
}

/**
 * The columns a table control's legend names: "  columns: 0 Item=txtVBAP-POSNR (read-only), 11 Central Contract,
 * 14 Tax Code=cmbDRSEG-MWSKZ; 7 more to the left ...". A column with no cell read has no "=id" ("11 Central
 * Contract"): before, a pattern that wanted one ran on into the next column and swallowed its title, and a read
 * with "cols":"Tax Code" answered "no column Tax Code" for a column the legend showed (MIRO, MIGO, bench
 * 2026-12-09). The parts after the first "; " (empty columns, columns scrolled out) are no columns on screen.
 */
export function legendColumns(legend: string): { index: number; title: string; id: string }[] {
  const at = legend.indexOf("columns: ");
  if (at < 0) return [];
  const all = legend.slice(at + "columns: ".length);
  const end = all.indexOf("; ");
  return (end < 0 ? all : all.slice(0, end))
    .split(/, (?=\d+ )/)
    .flatMap((c) => {
      const index = /^\d+ /.exec(c)?.[0];
      if (!index) return [];
      const ro = c.endsWith(")") ? c.lastIndexOf(" (read-only") : -1;
      const name = c.slice(index.length, ro >= index.length ? ro : undefined);
      // The id is the last word's part after "=": no blank follows it.
      const eq = name.indexOf("=", Math.max(0, name.lastIndexOf(" ") + 1));
      const known = eq >= 0 && eq < name.length - 1;
      return [{ index: Number(index), title: known ? name.slice(0, eq) : name, id: known ? name.slice(eq + 1) : "" }];
    });
}

/** A column of a grid or a table control, as a read picks it: its id (field name), title and position. */
export interface Column {
  id: string;
  title: string;
  index: number;
}

/** A column id without the prefix of its cell ids ("txtVBAP-POSNR" is vbap-posnr), lower case. */
const bare = (s: string) => s.replace(/^(?:ctxt|txt|chk|rad|cmb|btn|lbl|pwd)(?=[A-Z0-9_%])/, "").toLowerCase();
/** The field part of a column id: "POSNR" of "txtVBAP-POSNR". */
const fieldPart = (s: string) => {
  const b = bare(s);
  return b.slice(b.lastIndexOf("-") + 1);
};

/**
 * The columns `want` names, in the control's order: by id or title (any case, a cell id's prefix such as
 * "txt" left out); a name that matches none of those, by its field part ("POSNR" is VBAP-POSNR); a number
 * that matches none, by position (from 0). `missing` are the names that matched nothing.
 */
export function pickColumns(columns: Column[], want: string[]): { picked: Column[]; missing: string[] } {
  const picked = new Set<Column>();
  const missing: string[] = [];
  for (const raw of want) {
    const w = raw.trim().toLowerCase();
    if (!w) continue;
    let hit = columns.filter((c) => (c.id && (c.id.toLowerCase() === w || bare(c.id) === bare(w))) || c.title.toLowerCase() === w);
    if (!hit.length) hit = columns.filter((c) => c.id && fieldPart(c.id) === fieldPart(w));
    if (!hit.length && /^\d+$/.test(w)) hit = columns.filter((c) => c.index === Number(w));
    if (!hit.length) missing.push(raw.trim());
    for (const c of hit) picked.add(c);
  }
  return { picked: columns.filter((c) => picked.has(c)), missing };
}

/** The tab strips of a view, as compact views write them: `tabsTS  tabs  Basic data {tabpMAIN} (selected), Payment {tabpPAYM}`. */
function tabStrips(view: string): { id: string; tabs: { title: string; id: string; selected: boolean }[] }[] {
  const out: { id: string; tabs: { title: string; id: string; selected: boolean }[] }[] = [];
  for (const l of view.split("\n")) {
    const m = /^(\S+) {2}tabs {2}(.*)$/.exec(l);
    if (!m) continue;
    const tabs = [...(m[2] ?? "").matchAll(/(?:^|, )([^{}]*?) \{([^{}]+)\}( \(selected\))?/g)].map((t) => ({ title: (t[1] ?? "").trim(), id: t[2] ?? "", selected: !!t[3] }));
    if (tabs.length) out.push({ id: m[1] ?? "", tabs });
  }
  return out;
}

/**
 * A tab a step selected that is not the open tab after it, read from the view after the step: SAP keeps the open
 * tab when a field of it is wrong (field test 2026-12-13, FB50 in SAP GUI and FB70 in Web GUI: "selected tabpPAYM"
 * answered while "E: Enter valid date" kept Basic data open). "" when the tab opened, or the view does not tell.
 */
export function tabReadBack(action: { do: string; id?: unknown; value?: unknown }, view: string): string {
  if (!["select", "click", "press"].includes(action.do) || typeof action.id !== "string") return "";
  const last = (s: string) => s.trim().split("/").pop() ?? "";
  const tail = last(action.id);
  if (!tail) return "";
  // The strip the id names, when it names one (the last "tabs" segment before the tab): two strips may share tab names
  // (TAB1, TAB2, SAP's generated T\01). Without a strip in the id, the one strip that has the tab.
  const segments = action.id.trim().split("/");
  const named = segments.slice(0, -1).findLast((x) => /^tabs/.test(x));
  const strips = tabStrips(view);
  const holding = strips.filter((s) => (!named || last(s.id) === named) && s.tabs.some((t) => t.id === tail || last(t.id) === tail));
  let strip = holding.length === 1 ? holding[0] : undefined;
  let want = strip?.tabs.find((t) => t.id === tail || last(t.id) === tail);
  if (holding.length > 1) return "";
  if (!strip) {
    // The strip with its tab in "value", by id or title.
    const value = typeof action.value === "string" ? action.value.trim() : "";
    strip = value ? strips.find((s) => s.id === tail || last(s.id) === tail) : undefined;
    want = strip?.tabs.find((t) => t.id === last(value) || last(t.id) === last(value)) ?? strip?.tabs.find((t) => t.title.toLowerCase() === value.toLowerCase());
  }
  if (!strip || !want || want.selected) return "";
  const open = strip.tabs.find((t) => t.selected);
  if (!open) return "";
  const error = /^(?:wnd\[0\]\/)?sbar {2}status {2}E: /m.test(view);
  return `the tab did not change: ${open.title} {${open.id}} is still open${error ? ", until the error below is corrected" : ""}`;
}

/**
 * What a popup an okcode raised says, from the view after it ("Cannot start transaction FOO" in SAP's "Information"):
 * one line for the okcode's answer. "" when no popup opened or it holds no message.
 */
export function okcodePopup(action: { do: string }, before: string, view: string): string {
  if (action.do !== "okcode") return "";
  const lines = view.split("\n");
  const at = lines.findLastIndex((l) => /^WINDOW wnd\[[1-9]\d*\] /.test(l));
  if (at < 0) return "";
  const title = /^WINDOW \S+ {2}"(.*)"/.exec(lines[at] ?? "")?.[1] ?? "";
  // SAP GUI splits a long message over MESSTXT1..4: all of them, as one sentence.
  const parts: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (l.startsWith("WINDOW ")) break;
    const m = /^\S*MESSTXT\d* {2}(?:label {2}(?:[A-Z]: )?(.*)|field {2}.*?= "(.*)")/.exec(l.trim());
    const part = (m?.[1] ?? m?.[2] ?? "").trim();
    if (part) parts.push(part);
  }
  const said = parts.join(" ");
  if (!said || before.includes(parts[0] ?? said)) return "";
  return `SAP answered in a popup "${title}": "${said}"; close it before the next action`;
}

/** SAP's start screen, shown after logon and after "/n" from SAP Easy Access: SAPMSYST 0040, the old start menu. */
const START_SCREEN = /^TRANSACTION .*PROGRAM SAPMSYST\s+SCREEN 0*40\b/m;

/**
 * After an okcode that led to SAP's start screen from another one ("/n" on SAP Easy Access, lab 2026-12-13): it is
 * not Easy Access, and "/n" does nothing there. "" otherwise.
 */
export function startScreenNote(action: { do: string }, before: string, view: string): string {
  if (action.do !== "okcode" || !START_SCREEN.test(view) || START_SCREEN.test(before)) return "";
  return 'this is SAP\'s start screen, not SAP Easy Access: {"do":"okcode","value":"/nSMEN"} opens Easy Access';
}

/**
 * The popup window in front of a SAP GUI or Web GUI view: the view's last window, when it is `wnd[1]` or above.
 * No other surface's popup. Web Dynpro's (`WINDOW popup1`) names a button without a stable id by its place:
 * `popup1/btn[12]` is its 13th such button, whatever it does, and no F12 (surfaces/webdynpro/view.ts wdaIds; review of #339).
 * A Fiori view's POPUP: the answer says already that the page behind it waits until it is closed (view/views.ts
 * fioriPopupFirst), and its Cancel is a line of the popup.
 */
function frontPopup(view: string): { head: string; lines: string[] } | undefined {
  const lines = view.split("\n");
  const at = lines.findLastIndex((l) => l.startsWith("WINDOW "));
  if (at < 0 || !/^WINDOW wnd\[[1-9]\d*\] /.test(lines[at] ?? "")) return undefined;
  return { head: lines[at] ?? "", lines: lines.slice(at + 1) };
}

/**
 * The control that closes a SAP GUI or Web GUI popup without taking anything, by the id the view writes for it: the
 * popup's F12 (btn[12], in any logon language: there `btn[N]` is the function key N), or the Cancel of a Web GUI
 * value help's own toolbar (btnCLOSE). undefined when the popup shows none (SAP's own message: "Information",
 * Continue), or shows it greyed out.
 */
function popupCancel(popup: string[]): string | undefined {
  // Not one SAP shows greyed out: a button line's "(greyed out: ...)", a toolbar entry's "Cancel {btn[12]} (F12) (greyed out)".
  const line = /^((?:\S*\/)?(?:btn\[12\]|btnCLOSE)) {2}button {2}(?!.*\(greyed out\b)/;
  const entry = /\{((?:wnd\[\d+\]\/)?(?:tbar\[0\]\/)?(?:btn\[12\]|btnCLOSE))\}((?: \([^()]*\))*)/;
  for (const l of popup) {
    const own = line.exec(l)?.[1];
    if (own) return own;
    const m = /^\S+ {2}toolbar {2}/.test(l) ? entry.exec(l) : null;
    if (m?.[1] && !/\(greyed out\b/.test(m[2] ?? "")) return m[1];
  }
  return undefined;
}

/**
 * A Web GUI value help's OK (btnCOPY) that SAP shows greyed out: the hit list takes no row, as SAP draws it when the
 * field it was opened for takes no input (surfaces/webgui/popups.ts showOnlyHint; WE20, FB03, SM59, SE38's attributes). The
 * compact view names it in the window's "greyed out (...)" line, the full view on its own line.
 */
const COPY_GREYED = /^greyed out \(.*[{/]btnCOPY\}|^(?:\S*\/)?btnCOPY {2}button {2}.*\(greyed out\b|[{/]btnCOPY\} \(greyed out\)/;

/**
 * After an f4 that left its popup open in front (SAP GUI and Web GUI: a hit list, a search form, a calendar): how to
 * go on, for the f4's line. 0.9.0 field test: 13 of 15 "behind a popup" failures came right after the agent's own
 * f4; it had read the values and sent its next step to the window behind. 9 of them were on SAP GUI and Web GUI,
 * where the answer said nothing of it; the 4 on Fiori had the answer's own line (frontPopup). The server closes
 * nothing itself (that changes the screen): the line names the call that does. A hit list that takes no row is not
 * said to take one (5 such answers in the field test; after two of them the agent chose a row: one call failed, one
 * did nothing). "" when the f4 opened no popup, or one that has no Cancel.
 * `before`: the screen the f4 ran on; `view`: the screen of the answer.
 */
export function valueHelpNote(action: { do: string }, before: string, view: string): string {
  if (action.do !== "f4") return "";
  const popup = frontPopup(view);
  if (!popup || popup.head === frontPopup(before)?.head) return "";
  const close = popupCancel(popup.lines);
  if (!close) return "";
  const call = `close it before any step behind it: {"do":"press","id":${JSON.stringify(close)}}`;
  const rows = popup.lines.some((l) => /^\S+ {2}(?:list|grid|table|tree) {2}/.test(l));
  if (rows && popup.lines.some((l) => COPY_GREYED.test(l))) return `its popup stays open and only shows values (its OK is greyed out, SAP takes no row): ${call}`;
  return `its popup stays open: choose ${rows ? "a row " : ""}in it, or ${call}`;
}
