/**
 * A classic list (ABAP list) by its rows, as Web GUI takes them (webgui/reader.ts rowCellAction).
 *
 * A list is the user area itself: its cells are controls named by their place only, "usr/lbl[col,row]",
 * "usr/chk[col,row]", with the row counted on the screen. The view numbers its lines with that row ("row 27:")
 * and writes each cell's column in braces. An agent names a line by the list, "row" as the view shows it and
 * "col" (the number in braces; without it the line's first text): `listAction` turns that into the action on
 * the cell, and a click or select on a cell into the cursor on it. Both assess and act take the same
 * translation (index.ts), so the action judged is the action sent.
 *
 * Field test 2026-12-12 (ME13, ME2N, SE16N, SE38, SE91, SM13, ST22, VA43, MB51, FS10N): "grid usr row 27" and
 * "dblclick usr row 3 col 1" reached SAP GUI as a grid call on the user area (DISP_E_UNKNOWNNAME); "click" and
 * "select" on lbl[1,27] were refused with hints that failed too. Every run ended with dblclick on the cell's id.
 */
import { type Action, ActionError } from "../core/types.js";
import type { Control, Screen } from "./facts.js";
import { allControls } from "./resolve.js";

/** A list cell's id: the user area, the kind (lbl, chk, txt...), its column and its row on the screen. */
const CELL = /^(.*\/usr)\/([a-z]+)\[(\d+),(\d+)\]$/;

interface Cell {
  id: string;
  kind: string;
  c: number;
  r: number;
  text: string;
}

/** The cells of the list in the user area `area`, as the screen read has them. */
function cells(screen: Screen, area: string): Cell[] {
  return allControls(screen).flatMap((x) => {
    const m = CELL.exec(x.id);
    return m && m[1] === area ? [{ id: x.id, kind: m[2] ?? "", c: Number(m[3]), r: Number(m[4]), text: (x.text ?? "").trim() }] : [];
  });
}

/** Is this control a cell of a classic list (a label right under a user area, named by its place)? */
export function isListCell(c: Control | undefined): boolean {
  return !!c && c.type === "GuiLabel" && CELL.test(c.id);
}

/** Is this user area a classic list: does it hold cells named by their place? */
export function isList(screen: Screen, area: Control | undefined): boolean {
  return !!area && area.type === "GuiUserArea" && cells(screen, area.id).length > 0;
}

/** The cell of screen row `r` that "col" names: the one at that column (exact, else the one that covers it), a checkbox for "check", else the first text. */
function cellAt(row: Cell[], col: unknown, checkbox: boolean): Cell | undefined {
  const sorted = [...row].sort((a, b) => a.c - b.c);
  const fits = (x: Cell) => !checkbox || x.kind === "chk";
  const raw = typeof col === "number" ? String(col) : typeof col === "string" ? col.trim() : "";
  if (raw) {
    const n = Number(raw);
    return sorted.find((x) => x.c === n && fits(x)) ?? sorted.find((x) => x.c <= n && n < x.c + Math.max(1, x.text.length) && fits(x));
  }
  if (checkbox) return sorted.find((x) => x.kind === "chk");
  return sorted.find((x) => x.kind !== "chk" && x.text) ?? sorted[0];
}

const ROW_ACTIONS = /^(dblclick|grid|select|focus|check|press|click)$/;

/**
 * The action on a list's cell that `action` means, with a note for the answer; undefined when it is not an
 * action on a list's row or cell. An ActionError when it names a row of a user area that is no list, a row
 * with no cell on the screen, or a column that is not a number.
 */
export function listAction(screen: Screen, action: Action, target: Control | undefined): { action: Action; note: string } | undefined {
  if (!target) return undefined;
  const { row: _r, col: _c, how: _h, ...rest } = action;
  // A click or select on a list's cell: the cursor on it, as a person clicks a line (a value help's Copy and
  // the list's own functions then act on that line). Before, "click" said "use select" and "select" refused.
  if (isListCell(target) && /^(select|press|click)$/.test(action.do))
    return { action: { ...rest, do: "focus", id: target.id }, note: ` (a line of the list: dblclick opens it; Copy, Choose (F2) and the list's functions act on the line the cursor is on)` };
  if (target.type !== "GuiUserArea" || !ROW_ACTIONS.test(action.do)) return undefined;
  const id = target.id;
  const all = cells(screen, id);
  if (action.row === undefined || action.row === null) {
    if (action.do === "grid" && all.length)
      throw new ActionError(`${id} is a list, not an ALV grid: name its line by "row" as the view shows it, e.g. {"do":"dblclick","id":"${id}","row":N} (or {"do":"select",...} for the cursor on the line).`);
    return undefined;
  }
  if (!all.length)
    throw new ActionError(`${id} is no list on this screen: "row" and "col" take effect only on a list, table or grid. Nothing was done; look at the screen for the control that holds the rows.`);
  const row = Number(action.row);
  const rows = [...new Set(all.map((x) => x.r))].sort((a, b) => a - b);
  const span = rows.length ? `rows ${rows[0]} to ${rows[rows.length - 1]}` : "no rows";
  if (!Number.isInteger(row) || row < 0)
    throw new ActionError(`"row" is a row number of the list as the view shows it ("row N:"), ${span} now.`);
  const line = all.filter((x) => x.r === row);
  if (!line.length)
    throw new ActionError(
      `row ${row} of the list ${id} is not on the screen: "row" is the row the view shows ("row N:", the row of its cell ids lbl[col,row]), ${span} now. Scroll the list ({"do":"scroll","id":"${id}","to":"next"}) and use the row the view shows then.`,
    );
  const checkbox = action.do === "check";
  const col = action.col;
  if (col !== undefined && col !== null && String(col).trim() && !/^\d+$/.test(String(col).trim()))
    throw new ActionError(`"col" of a list is the number in braces after a value (its column), e.g. "col":"${line[0]?.c ?? 1}"; without "col" the line's first text is taken.`);
  const cell = cellAt(line, col, checkbox);
  if (!cell)
    throw new ActionError(`row ${row} of the list ${id} has ${checkbox ? "no checkbox" : `no cell at column ${String(col)}`} on the screen. Look at the list: "col" is the number in braces after a value.`);
  const how = action.how ?? "double";
  const opens = action.do === "dblclick" || (action.do === "grid" && how === "double");
  const doing = checkbox ? "check" : opens ? "dblclick" : "focus";
  // The cell's text, so an agent that took a number from a read of rows (whole-list lines) sees which line it hit.
  const shown = cell.text ? `: ${JSON.stringify(cell.text)}` : "";
  const note = doing === "focus" ? ` (row ${row} of the list${shown}; dblclick opens it; Copy, Choose (F2) and the list's functions act on this line)` : ` (row ${row} of the list${shown})`;
  return { action: { ...rest, do: doing, id: cell.id }, note };
}
