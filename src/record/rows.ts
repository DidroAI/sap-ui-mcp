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
import { columnOf, type GridState, keyText, oneRow, parseGrid, type RowKey, rowsWhere } from "../sdk/locators.js";
import { fill, type Step } from "./format.js";

/** The most cells the recorder looks for a key of, and the cells it keeps when not every row could be compared. */
const MAX_KEY = 3;

/** What a key holds instead of a cell whose value a recording never keeps (a secret, a masked field): no row is found by it. */
export const HIDDEN_CELL = "[masked]";

/** The first row a table control shows, from its line in the full view ("rows 30 (visible 10, first 20)"); undefined when there is no such table. */
function firstRow(view: string, table: string): number | undefined {
  const line = view.split("\n").find((l) => l.startsWith(`${table}  table  `));
  if (!line) return undefined;
  const at = line.indexOf("(visible ");
  const shown = at < 0 ? "" : line.slice(at, line.indexOf(")", at) + 1);
  return Number(/\bfirst (\d+)\)$/.exec(shown)?.[1] ?? 0);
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

/** How keyOf chooses. */
export interface KeyOptions {
  /** A cell whose value the recording must not keep, by its column's id and title. */
  hidden?: (column: string, title: string, value: string) => boolean;
  /** The column the step writes to: named only when no other cells name the row. */
  acts?: string | undefined;
}

/**
 * The cells that name row `n` among the rows read: the fewest columns (leftmost first, at most MAX_KEY) whose cells
 * no other row read has the same; up to MAX_KEY of them when the control has rows that were not read. `alone`: false
 * when no cells the recording may keep name the row alone: the key then holds them all, a hidden one as HIDDEN_CELL,
 * and a replay acts only if one row has them. Undefined for a row not read, a blank one, or without named columns.
 */
export function keyOf(g: GridState, n: number, options: KeyOptions = {}): { key: RowKey; alone: boolean } | undefined {
  const row = g.rows.find((r) => r.n === n);
  if (!row) return undefined;
  const cell = (r: { cells: string[] }, i: number) => (r.cells[i] ?? "").trim();
  const names = g.columns.map((c, i) => c || g.titles[i] || "");
  // A column by a name that names it alone, with a text in this row: a checkbox says nothing of which row it is.
  const named = names.flatMap((name, i) => (name && !/^(|true|false)$/.test(cell(row, i)) && names.filter((x) => x.toLowerCase() === name.toLowerCase()).length === 1 ? [i] : []));
  const kept = named.filter((i) => !/^(\*{3}|\[masked\])$/.test(cell(row, i)) && !options.hidden?.(g.columns[i] ?? "", g.titles[i] ?? "", cell(row, i)));
  const hidden = named.filter((i) => !kept.includes(i));
  const acts = options.acts ? columnOf(g, options.acts) : -1;
  const usable = [...kept.filter((i) => i !== acts), ...kept.filter((i) => i === acts)];
  const others = g.rows.filter((r) => r.n !== n);
  const alone = (set: number[]) => !others.some((o) => set.every((i) => cell(o, i) === cell(row, i)));
  const key = (set: number[]): RowKey => Object.fromEntries([...set].sort((a, b) => a - b).map((i) => [names[i] as string, cell(row, i)]));
  if (!named.length) return undefined;
  if (!usable.length || !alone(usable)) return { key: { ...key(usable), ...Object.fromEntries(hidden.map((i) => [names[i] as string, HIDDEN_CELL])) }, alone: false };
  const sets = function* (from: number, size: number): Generator<number[]> {
    if (size === 0) {
      yield [];
      return;
    }
    for (let k = from; k <= usable.length - size; k++) for (const rest of sets(k + 1, size - 1)) yield [usable[k] as number, ...rest];
  };
  const find = (): number[] => {
    for (let size = 1; size <= Math.min(MAX_KEY, usable.length); size++) for (const set of sets(0, size)) if (alone(set)) return set;
    return usable;
  };
  const set = find();
  // Rows not read may have the same cells: more of this row's say which one it was.
  if (g.total === undefined || g.rows.length < g.total) for (const i of usable) if (set.length < MAX_KEY && i !== acts && !set.includes(i)) set.push(i);
  return { key: key(set), alone: true };
}

/** Reads a control's rows as sap_look does: the rows on the screen, or a range (the control is scrolled there and back). */
export type RowLook = (options: LookOptions) => Promise<string>;

/** No row, several rows, or rows that could not all be read: nothing was sent. */
export class RowNotFound extends Error {
  override name = "RowNotFound";
}

/** The number of the one row whose cells are the key's. Throws when none, several, or too few rows were read to know. */
export async function findRow(look: RowLook, table: string, key: RowKey): Promise<number> {
  const hidden = Object.entries(key).filter(([, v]) => v === HIDDEN_CELL).map(([k]) => k);
  if (hidden.length) throw new Error(`the recording does not keep ${hidden.join(", ")} (a masked or secret value), and no other cells named the row alone. Put a column that may be kept in its "row", or a variable (\${name}) as the cell's text`);
  // `keep`: a read for the server's own use, not the screen the agent last saw.
  return oneRow(await rowsWhere((rows) => look({ compact: true, id: table, keep: true, ...(rows ? { rows } : {}) }), table, key), table, key);
}

/**
 * The step's action on the row its recorded cells name now: "row" is that row's number. `moved`: the row is not the
 * one the recording acted on by number. Throws RowNotFound when no row or several rows have those cells.
 */
export async function placeRow(look: RowLook, step: Step, action: NormalizedAction, vars: Record<string, string>): Promise<{ action: NormalizedAction; moved?: string }> {
  const rec = step.row;
  if (!rec) return { action };
  const key = Object.fromEntries(Object.entries(rec.key).map(([k, v]) => [k, fill(v, vars)]));
  // A cell by its short id ("txtVBAP-KWMENG[2,0]") does not say its table: the recorded one.
  const at = rowTarget(action)?.table;
  const table = at === undefined || /\[\d+,\d+\]$/.test(at) ? rec.table : at;
  let n: number;
  try {
    n = await findRow(look, table, key);
  } catch (e) {
    throw new RowNotFound(`${(e as Error).message}: nothing was sent`);
  }
  const was = typeof step.action?.row === "number" ? step.action.row : undefined;
  return { action: normalizeAction({ ...action, row: n }), ...(was !== undefined && was !== n ? { moved: `the row with ${keyText(key)} is row ${n} now (recorded as row ${was})` } : {}) };
}
