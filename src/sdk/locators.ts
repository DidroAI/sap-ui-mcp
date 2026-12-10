/**
 * Locators: a control named by its id, read fresh from the screen each time
 * it is used. A locator holds no state of the screen, so it stays valid
 * across actions, and `expect` can poll it until a condition holds.
 */
import type { Action } from "../core/types.js";
import { type Control, isWindowId, locate, type ParsedScreen } from "../record/screen.js";
import type { Sap } from "./session.js";

/** What a control looks like now; `found` false when it is not on the screen. */
export interface ControlState {
  found: boolean;
  id: string;
  type?: string;
  label?: string;
  value?: string;
  editable?: boolean;
  /** The whole line of the full view, after the id and type. */
  rest?: string;
}

function stateOf(c: Control | undefined, id: string): ControlState {
  if (!c) return { found: false, id };
  // The full view ends a field's line with "(edit)" or "(read-only)"; other states follow in the same parentheses.
  const ro = /\(read-only\b|\(disabled\b|\bread-only\)/.test(c.rest);
  const ed = /\(edit\b/.test(c.rest);
  return { found: true, id: c.id, type: c.type, label: c.label, value: c.value, ...(ro || ed ? { editable: ed && !ro } : {}), rest: c.rest };
}

export class ControlLocator {
  readonly kind = "control";
  constructor(
    readonly sap: Sap,
    readonly id: string,
  ) {}

  toString(): string {
    return `control ${this.id}`;
  }

  /** The control on a parsed screen; the same lookup a replay uses (exact id, else the same field elsewhere). */
  on(screen: ParsedScreen): ControlState {
    return stateOf(locate(screen, this.id)?.control, this.id);
  }

  async state(): Promise<ControlState> {
    return this.on(await this.sap.screen());
  }

  /** The value: a field's text, "true"/"false" for a checkbox, a button's text. Throws when the control is not on the screen. */
  async value(): Promise<string> {
    const s = await this.state();
    if (!s.found) throw new Error(`${this} is not on the screen.`);
    return s.value ?? "";
  }

  async exists(): Promise<boolean> {
    return this.sap.asks(async () => (await this.state()).found);
  }

  async editable(): Promise<boolean> {
    return (await this.state()).editable === true;
  }

  set(value: string | number | boolean): Promise<string> {
    return this.sap.set(this.id, value);
  }
  press(): Promise<string> {
    return this.sap.press(this.id);
  }
  select(): Promise<string> {
    return this.sap.select(this.id);
  }
  check(value = true): Promise<string> {
    return this.sap.check(this.id, value);
  }
  f4(): Promise<string> {
    return this.sap.f4(this.id);
  }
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
}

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
 * Reads the compact text of one control (as `look({ id })` gives it) into rows and cells.
 * Three row formats: an ALV grid writes "row 0: 4700 | 01.02.2005 | 100.00" under a head
 * "columns: VBELN=Sales Doc. | ..."; a table control writes "row 0: Item=10; Material=M-01; Rej [x]"
 * under "  columns: 0 Item=txtVBAP-POSNR (read-only), 1 Material=ctxtRV45A-MABNR, ...";
 * a table control of the DIAG view writes "row 0 r10: Item=10; Material=[M-01]" (an input
 * cell in brackets) under "r8  table TC \"Items\"  3 rows (...), 2 columns: Item VBAP-POSNR | Material VBAP-MATNR".
 * A Fiori table writes "row 0 #items-row-0: 10 | M-01" under "Table #items columns: Item | Material (3 rows, ...)",
 * and its rows only when a range is asked for.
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
      // As the view names a column's cells (src/diag/view.ts): by its text when no other column of the head shows it,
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
    const at = head.indexOf("columns: ");
    // Web Dynpro names the columns empty in every row drawn after the others ("; empty: Note, Weight"): they have no cells.
    const listed = at < 0 ? "" : head.slice(at + "columns: ".length);
    const empty = listed.indexOf("; empty: ");
    const named = empty < 0 ? listed : listed.slice(0, empty);
    const cols = named ? named.split(" | ").map((c) => c.trim()) : [];
    columns = cols.map((c) => c.split("=")[0] ?? c);
    titles = cols.map((c) => c.split("=").slice(1).join("=") || c);
  }
  for (const l of lines) {
    const m = /^ {2}row (\d+)(?: r\d+| #\S+)?(?: \([^)]*\))*: (.*)$/.exec(l);
    if (!m) continue;
    const body = m[2] ?? "";
    let cells: string[];
    if (diagTable) cells = diagCells(body, handles);
    else if (legend) {
      // "Title=value" or "Title [x]" per cell, in column order; an empty cell is left out of the row.
      const named = new Map<string, string>();
      for (const part of body.split("; ")) {
        const eq = part.indexOf("=");
        const box = /^(.*) \[(x| )\]$/.exec(part);
        if (box) named.set(box[1] ?? "", box[2] === "x" ? "true" : "false");
        else if (eq >= 0) named.set(part.slice(0, eq), part.slice(eq + 1));
      }
      // Two columns with one title are written "Description [col 4]=...": matched by number.
      cells = titles.map((t, i) => named.get(`${t} [col ${numbers[i]}]`) ?? named.get(t) ?? "");
    } else {
      // Web Dynpro: a selected row ends with "  (selected)"; a tree row's first cell starts with [+] or [-].
      cells = body
        .replace(/ {2}\(selected\)$/, "")
        .split(" | ")
        .map((c) => c.trim());
      if (cells[0]) cells[0] = cells[0].replace(/^\[[+-]\] /, "");
    }
    rows.push({ n: Number(m[1]), cells, text: body });
  }
  return { found: true, id, columns, titles, ...(Number.isNaN(total) ? {} : { total }), rows, text };
}

export class GridLocator {
  readonly kind = "grid";
  constructor(
    readonly sap: Sap,
    readonly id: string,
  ) {}

  toString(): string {
    return `grid ${this.id}`;
  }

  /**
   * The rows on screen, or rows `from`..`to` (counted from 0; the control is scrolled there). A grid not on the
   * screen is `found: false`; any other failure (Drift, a closed session) throws: it says nothing about the grid.
   */
  async state(range?: { from: number; to: number }): Promise<GridState> {
    const text = await this.sap.look({ id: this.id, ...(range ? { rows: range } : {}) }).catch((e: unknown) => {
      // By name: an isolated workflow gets host errors back as plain Errors that keep only name and message.
      if ((e as Error)?.name === "ActionError" && /^No control /.test((e as Error).message)) return (e as Error).message;
      throw e;
    });
    return parseGrid(text, this.id);
  }

  async rowCount(): Promise<number | undefined> {
    return (await this.state()).total;
  }

  /** One cell's text, by row (from 0) and column id or title. */
  async cell(row: number, col: string): Promise<string> {
    // A row already on screen is read as it is: asking for a range scrolls, a round trip of seconds on Web GUI.
    let g = await this.state();
    let r = g.rows.find((x) => x.n === row);
    if (!r) {
      g = await this.state({ from: row, to: row });
      r = g.rows.find((x) => x.n === row);
    }
    if (!r) throw new Error(`${this} has no row ${row}.`);
    const want = col.toLowerCase();
    let i = g.columns.findIndex((c) => c.toLowerCase() === want || c.toLowerCase() === want.replace(/^[a-z]+/, ""));
    if (i < 0) i = g.titles.findIndex((c) => c.toLowerCase() === want);
    if (i >= 0) return r.cells[i] ?? "";
    throw new Error(`${this} has no column "${col}" (columns: ${[...g.columns, ...g.titles].join(", ") || "none named"}).`);
  }

  private grid(how: string, row: number, col?: string, more: Partial<Action> = {}): Promise<string> {
    return this.sap.act({ ...more, do: "grid", id: this.id, row, ...(col ? { col } : {}), how });
  }
  /** Selects a row. */
  selectRow(row: number): Promise<string> {
    return this.sap.select(this.id, { row });
  }
  /** Double-clicks a cell (opens the document behind it on most reports). */
  double(row: number, col: string): Promise<string> {
    return this.grid("double", row, col);
  }
  /** Types into a cell of a grid that takes input. */
  setCell(row: number, col: string, value: string): Promise<string> {
    return this.sap.set(this.id, value, { row, col });
  }
  scroll(to: number | string): Promise<string> {
    return this.sap.scroll(this.id, to);
  }
}

export interface StatusState {
  /** S success, I information, W warning, E error, A abort; undefined when the view does not say. */
  type?: string;
  text: string;
}

export class StatusLocator {
  readonly kind = "status";
  constructor(readonly sap: Sap) {}

  toString(): string {
    return "status bar";
  }

  on(screen: ParsedScreen): StatusState {
    return { ...(screen.status?.type ? { type: screen.status.type } : {}), text: screen.status?.text ?? "" };
  }

  async state(): Promise<StatusState> {
    return this.on(await this.sap.screen());
  }

  async text(): Promise<string> {
    return (await this.state()).text;
  }

  async type(): Promise<string | undefined> {
    return (await this.state()).type;
  }
}

/** "Continue (Enter)" -> "Continue": a button's label without the key SAP shows after it. */
export const bareLabel = (label: string): string => label.trimEnd().replace(/\([^()]*\)$/, "").trim();

/**
 * The button a label names on a screen: in the window in front first (a
 * popup covers what is behind it), then anywhere. Within a window, the exact
 * label, then the label without its key ("Continue" for "Continue (Enter)"),
 * then either one in any case. Several buttons at the first rule that finds
 * any: `several`, never a guess.
 */
export function findButton(screen: ParsedScreen, label: string): { control?: Control; several?: Control[] } {
  const want = label.trim();
  const low = want.toLowerCase();
  const buttons = screen.controls.filter((c) => c.type === "button");
  const top = screen.windows.filter((w) => isWindowId(w.id)).at(-1)?.id;
  const rules: ((c: Control) => boolean)[] = [
    (c) => c.label.trim() === want,
    (c) => bareLabel(c.label) === want,
    (c) => c.label.trim().toLowerCase() === low || bareLabel(c.label).toLowerCase() === low,
  ];
  for (const pool of [buttons.filter((c) => c.window === top), buttons])
    for (const rule of rules) {
      const hits = pool.filter(rule);
      if (hits.length === 1) return { control: hits[0] as Control };
      if (hits.length > 1) return { several: hits };
    }
  return {};
}

/**
 * A button named by its label: what code presses when the id is only a
 * number in a toolbar (`wnd[0]/tbar[1]/btn[0]`), which another screen or a
 * popup gives to another button. Found fresh each time it is used.
 */
export class ButtonLocator {
  readonly kind = "button";
  constructor(
    readonly sap: Sap,
    readonly label: string,
  ) {}

  toString(): string {
    return `button "${this.label}"`;
  }

  /** The button on this screen; throws when no button or several have this label. */
  find(screen: ParsedScreen): Control {
    const r = findButton(screen, this.label);
    if (r.several) throw new Error(`${this} names ${r.several.length} buttons on this screen (${r.several.map((c) => `${c.id} "${c.label}"`).join(", ")}): use sap.press with one of these ids.`);
    if (!r.control) {
      const labels = screen.controls.filter((c) => c.type === "button" && c.label).map((c) => `"${c.label}"`);
      throw new Error(`${this} is not on the screen${labels.length ? ` (buttons: ${labels.slice(0, 15).join(", ")})` : ""}.`);
    }
    return r.control;
  }

  async exists(): Promise<boolean> {
    return this.sap.asks(async () => !!findButton(await this.sap.screen(), this.label).control);
  }

  /** Presses it, through the guard like any action. */
  async press(): Promise<string> {
    const c = this.find(await this.sap.screen());
    // On the DIAG method a toolbar button is its key (record/replay.ts pressOf).
    return this.sap.act(c.vkey !== undefined && !c.id.startsWith("wnd[") ? { do: "key", key: c.vkey } : { do: "press", id: c.id });
  }
}
