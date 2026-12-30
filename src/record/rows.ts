/**
 * Grid rows by content in a recording (SAP-47 b). A step on a row of a grid or table keeps the cells that name that
 * row (`"row": {"table": "...", "key": {"VBELN": "4711"}}`), and a replay acts on the row those cells name then:
 * after sorting or new lines it is still that row. No row or several rows with those cells: the step fails and
 * nothing is sent. A cell whose value a recording never keeps is not one of them. The guard judges the action with the row found, as any other.
 */
import { CELL_ROW_VERBS, normalizeAction, type NormalizedAction } from "../core/action.js";
import { compact } from "../core/compact.js";
import { isTableCell, parentId } from "../core/ids.js";
import type { LookOptions } from "../core/types.js";
import { fill, type Step } from "../screen/format.js";
import type { Control, ParsedScreen } from "../screen/screen.js";
import { columnOf, type GridState, oneRow, parseGrid, type RowKey, rowsWhere, keyText } from "../screen/grid.js";

/** The most cells the recorder looks for a key of, and the cells it keeps when the row has them. */
const MAX_KEY = 3;

/** What a key holds instead of a cell whose value a recording never keeps (a secret, a masked field): no row is found by it. */
export const HIDDEN_CELL = "[masked]";

/** The first row a table control shows, from its line in a view ("rows 30 (visible 10, first 20)"): 0 when the line says none. */
function firstShown(text: string): number {
  const line = text.split("\n").find((l) => l.includes("  table  ")) ?? "";
  const at = line.indexOf("(visible ");
  const shown = at < 0 ? "" : line.slice(at, line.indexOf(")", at) + 1);
  return Number(/\bfirst (\d+)\)$/.exec(shown)?.[1] ?? 0);
}

/** The first row table `table` shows in the full view; undefined when there is no such table. */
function firstRow(view: string, table: string): number | undefined {
  const line = view.split("\n").find((l) => l.startsWith(`${table}  table  `));
  return line === undefined ? undefined : firstShown(line);
}

/**
 * The grid or table an action acts on a row of, and that row (from 0, in the whole control): a grid, table or list
 * named with "row", or a table control's cell (its row counted on the screen: the view says the first row shown).
 * Only the verbs that act on a row's cell (core/action.ts CELL_ROW_VERBS). `id`: the control's full id, when known.
 */
export function rowTarget(action: { do?: unknown; id?: unknown; row?: unknown }, id = typeof action.id === "string" ? action.id : "", view?: string): { table: string; row?: number } | undefined {
  if (!id || !CELL_ROW_VERBS.test(String(action.do))) return undefined;
  const row = typeof action.row === "number" ? action.row : undefined;
  if (isTableCell(id)) {
    const table = parentId(id);
    if (row !== undefined) return { table, row };
    const first = view === undefined ? undefined : firstRow(view, table);
    return { table, ...(first !== undefined ? { row: first + Number(/\[\d+,(\d+)\]$/.exec(id)?.[1]) } : {}) };
  }
  return row !== undefined ? { table: id, row } : undefined;
}

/**
 * The rows of a grid or table as the full view shows them (rows on the screen): a grid's "row n:" lines, or a table
 * control's cells, read as the compact view writes them. Undefined when the view has no such control.
 */
export function gridIn(view: string, id: string): GridState | undefined {
  const lines = view.split("\n");
  const at = lines.findIndex((l) => l.startsWith(`${id}  `) && /^\S+ {2}(grid|table|list|tree)\b/.test(l));
  if (at < 0) return undefined;
  const block = [lines[at] as string];
  for (const l of lines.slice(at + 1)) {
    if (!l.startsWith("  ") && !l.startsWith(`${id}/`)) break;
    block.push(l);
  }
  const cells = block.some((l) => l.startsWith(`${id}/`));
  const g = parseGrid(cells ? compact(block.join("\n")) : block.join("\n"), id);
  return g.found ? g : undefined;
}

/**
 * The rows of a Fiori table as the full view shows them (`row: 4711 | C1` under its line, the columns on it), read as
 * the table's own read is (parseGrid): a person's step on a row is named by its cells, as an agent's is. Undefined
 * when the table names no columns.
 */
export function fioriGrid(screen: ParsedScreen, table: Control): GridState | undefined {
  const at = table.rest.indexOf("columns: ");
  if (at < 0) return undefined;
  const columns = table.rest
    .slice(at)
    .replace("; under each row: ", " | ")
    .replace(/ \{\w+:[^{}]*\}$/, "");
  const rows = screen.controls.filter((c) => c.type === "row" && c.table === table.id);
  const lines = rows.map((r, i) => {
    const m = /(?:^| )row(?: (\d+))?: (.*)$/.exec(r.rest);
    // Without the full view's notes on it: a ticked box first, the binding and a hint on what a press does last.
    // A last cell that is empty lost its space where the line was trimmed.
    const cells = (m?.[2] ?? "")
      .replace(/ \{\w+:[^{}]*\}$/, "")
      .replace(/ {2}\([^()]*\)$/, "")
      .replace(/^\[[x ]\] /, "")
      .replace(/ \|$/, " | ");
    return `  row ${m?.[1] ?? i} #${r.id}: ${cells}`;
  });
  const g = parseGrid([`Table #${table.id} ${columns}`, ...lines].join("\n"), table.id);
  return g.found && g.titles.length ? g : undefined;
}

/** How keyOf chooses. */
export interface KeyOptions {
  /** A cell whose value the recording must not keep, by its column's id and title. */
  hidden?: (column: string, title: string, value: string) => boolean;
  /** The columns the recording writes to: named only when no other cells name the row. */
  acts?: readonly string[];
}

/**
 * The cells that name row `n` among the rows read: the fewest columns whose cells no other row read has the same,
 * then more of the row's cells up to MAX_KEY: a cell that is alone today ("Blocked") may be another row's tomorrow.
 * Columns with another text in every row (a document number) come first, then from the left. When only a blank cell or
 * a checkbox tells the row apart, that is in the key too. `alone`: false when no cells the recording may keep name the
 * row alone: the key then holds them all, a hidden one as HIDDEN_CELL, and a replay acts only if one row has them.
 * Undefined for a row not read, a blank one, or without named columns.
 */
export function keyOf(g: GridState, n: number, options: KeyOptions = {}): { key: RowKey; alone: boolean } | undefined {
  const row = g.rows.find((r) => r.n === n);
  if (!row) return undefined;
  const cell = (r: { cells: string[] }, i: number) => (r.cells[i] ?? "").trim();
  const says = (i: number) => !/^(|true|false)$/.test(cell(row, i));
  const names = g.columns.map((c, i) => c || g.titles[i] || "");
  // A column by a name that names it alone.
  const named = names.flatMap((name, i) => (name && names.filter((x) => x.toLowerCase() === name.toLowerCase()).length === 1 ? [i] : []));
  if (!named.some(says)) return undefined;
  const kept = named.filter((i) => !/^(\*{3}|\[masked\])$/.test(cell(row, i)) && !options.hidden?.(g.columns[i] ?? "", g.titles[i] ?? "", cell(row, i)));
  const hidden = named.filter((i) => says(i) && !kept.includes(i));
  const acts = new Set((options.acts ?? []).map((c) => columnOf(g, c)));
  const distinct = (i: number) => new Set(g.rows.map((r) => cell(r, i))).size === g.rows.length;
  const rank = (i: number) => (acts.has(i) ? 2 : distinct(i) ? 0 : 1);
  const usable = kept.filter(says).sort((a, b) => rank(a) - rank(b) || a - b);
  const others = g.rows.filter((r) => r.n !== n);
  const alone = (set: number[]) => !others.some((o) => set.every((i) => cell(o, i) === cell(row, i)));
  const key = (set: number[]): RowKey => Object.fromEntries([...set].sort((a, b) => a - b).map((i) => [names[i] as string, cell(row, i)]));
  // Blank cells and checkboxes say little of which row it is: only when they are what tells it from another.
  const blank = usable.length && !alone(usable) ? kept.filter((i) => !says(i)) : [];
  const few = usable.filter((i) => !acts.has(i)).slice(0, MAX_KEY);
  for (const text of blank.length ? [few, usable] : []) for (const more of [...blank.map((i) => [i]), blank]) if (text.length && alone([...text, ...more])) return { key: key([...text, ...more]), alone: true };
  if (!usable.length || !alone(usable)) return { key: { ...key([...usable, ...blank]), ...Object.fromEntries(hidden.map((i) => [names[i] as string, HIDDEN_CELL])) }, alone: false };
  const sets = function* (from: number, size: number): Generator<number[]> {
    if (size === 0) {
      yield [];
      return;
    }
    for (let k = from; k <= usable.length - size; k++) for (const rest of sets(k + 1, size - 1)) yield [usable[k] as number, ...rest];
  };
  const find = (): number[] => {
    for (let size = 1; size <= Math.min(MAX_KEY, usable.length); size++) for (const set of sets(0, size)) if (alone(set)) return set;
    return [...usable];
  };
  const set = find();
  for (const i of usable) if (set.length < MAX_KEY && !acts.has(i) && !set.includes(i)) set.push(i);
  return { key: key(set), alone: true };
}

/** Reads a control's rows as sap_look does: the rows on the screen, or a range (the control is scrolled there and back). */
export type RowLook = (options: LookOptions) => Promise<string>;

/** The columns of a row's key whose cell the recording does not keep (HIDDEN_CELL). */
export const hiddenCells = (key: RowKey): string[] => Object.entries(key).filter(([, v]) => v === HIDDEN_CELL).map(([k]) => k);

/** Why such a row is not looked for: what a replay says, and what an exported test throws. */
export const hiddenCellsError = (cols: string[]): string =>
  `the recording does not keep ${cols.join(", ")} (a masked or secret value), and no other cells named the row alone. Put a column that may be kept in its "row", or a variable (\${name}) as the cell's text`;

/** No row, several rows, or rows that could not all be read: nothing was sent. */
export class RowNotFound extends Error {
  override name = "RowNotFound";
}

/** The number of the one row whose cells are the key's (`at`: see RowsOptions). Throws when none, several, or too few rows were read to know. */
export async function findRow(look: RowLook, table: string, key: RowKey, at?: (text: string) => number | undefined): Promise<number> {
  const hidden = hiddenCells(key);
  if (hidden.length) throw new Error(hiddenCellsError(hidden));
  // `keep`: a read for the server's own use, not the screen the agent last saw.
  return oneRow(await rowsWhere((rows) => look({ compact: true, id: table, keep: true, ...(rows ? { rows } : {}) }), table, key, at ? { at } : {}), table, key);
}

/** What placeRow knows of the replay. */
export interface PlaceOptions {
  /** The screen before the step. */
  screen?: ParsedScreen;
  /** The step before typed a value that was not sent yet: a scroll would send it. */
  typed?: boolean;
}

/** A cell of a table control: its id up to its column, and its row on the screen. */
const CELL_ID = /^(.*)\[(\d+),(\d+)\]$/;

/**
 * The step's action on the row its recorded cells name now: "row" is that row's number. `moved`: that row is not the
 * one the recorded action names by number or place. Throws RowNotFound when no row or several rows have those cells.
 */
export async function placeRow(look: RowLook, step: Step, action: NormalizedAction, vars: Record<string, string>, options: PlaceOptions = {}): Promise<{ action: NormalizedAction; moved?: string }> {
  const rec = step.row;
  if (!rec) return { action };
  const key = Object.fromEntries(Object.entries(rec.key).map(([k, v]) => [k, fill(v, vars)]));
  // A cell by its short id ("txtVBAP-KWMENG[2,0]") does not say its table: the recorded one.
  const named = rowTarget(action)?.table;
  const table = named === undefined || /\[\d+,\d+\]$/.test(named) ? rec.table : named;
  const cell = CELL_ID.exec(String(action.id ?? ""));
  // The row the action names as it is written: its number, or the cell's place in the table as it is scrolled now.
  let was = typeof action.row === "number" ? action.row : undefined;
  const at = (text: string) => (was ??= cell ? firstShown(text) + Number(cell[3]) : undefined);
  let n: number;
  try {
    n = await findRow((o) => look(o).then((t) => (o.rows ? t : (at(t), t))), table, key, cell && options.typed ? at : undefined);
  } catch (e) {
    const why = (e as Error).message;
    throw new RowNotFound(`${why}: nothing was sent${why.startsWith("no row of ") ? `. A cell that changes from run to run does not name a row: take it out of the step's "row", or write a variable there` : ""}`);
  }
  // The recorded cell is not drawn now (a smaller window): another cell of its column carries the row's number.
  let id = action.id;
  const cells = options.screen?.controls.map((c) => c.id) ?? [];
  if (cell && !cells.some((c) => c === id || c.endsWith(`/${id}`))) {
    const col = cell[1] as string;
    const drawn = cells.find((c) => {
      const [, head = "", at] = CELL_ID.exec(c) ?? [];
      return at === cell[2] && (head === col || head.endsWith(`/${col}`)) && [table, rec.table].includes(parentId(c));
    });
    if (drawn) id = drawn;
  }
  const from = typeof step.action?.row === "number" ? "recorded as" : "the recorded cell is on";
  return { action: normalizeAction({ ...action, ...(id !== undefined ? { id } : {}), row: n }), ...(was !== undefined && was !== n ? { moved: `the row with ${keyText(key)} is row ${n} now (${from} row ${was})` } : {}) };
}
