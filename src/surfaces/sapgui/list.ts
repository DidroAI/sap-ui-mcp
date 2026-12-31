/**
 * A classic list (ABAP list) by its rows, as Web GUI takes them (surfaces/webgui/actions/cells.ts rowCellAction).
 *
 * A list is the user area itself: its cells are controls named by their place only, "usr/lbl[col,row]",
 * "usr/chk[col,row]", with the row counted on the screen. A list keeps title rows at the top of its area and
 * scrolls the lines below them. A row has one number, the one the screen gives it with the list at its top (title
 * rows included; view/rows.ts): the view prints it ("row 27:"), a read of "rows" gives it, and "row" in an action
 * takes it, also with the list scrolled (SAP-253). Scrolled to line `first`, row n below the title rows is on screen
 * row n - first. The view writes each cell's column in braces. An agent names a line by the list, "row" and "col"
 * (the number in braces; without it the line's first text): `listAction` turns that into the action on the cell, and
 * a click or select on a cell into the cursor on it. Both assess and act take the same translation (driver.ts), so the
 * action judged is the action sent; a row off the screen is judged as the action on a cell of that list, and its
 * cell again once the driver has scrolled to it.
 *
 * Field test 2026-12-12 (ME13, ME2N, SE16N, SE38, SE91, SM13, ST22, VA43, MB51, FS10N): "grid usr row 27" and
 * "dblclick usr row 3 col 1" reached SAP GUI as a grid call on the user area (DISP_E_UNKNOWNNAME); "click" and
 * "select" on lbl[1,27] were refused with hints that failed too. Every run ended with dblclick on the cell's id.
 */
import { type Action, ActionError } from "../../core/types.js";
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

/** Where a scrolled list stands: SAP's scrollbar at line `first` below `titles` title rows. */
export interface ListPlace {
  first: number;
  titles: number;
}

/**
 * The screen row that shows row `n` of a list (numbered as with the list at its top), the list at `place`; undefined
 * when the list is scrolled past that row. A title row is where it is; a line below them is `first` rows up (a row
 * below the page has no cell at that screen row).
 */
export function screenRowOf(n: number, place: ListPlace | undefined): number | undefined {
  if (!place || n < place.titles) return n;
  const r = n - place.first;
  return r >= place.titles ? r : undefined;
}

/**
 * The title rows a list's screen suggests: the rows on the screen past its page size. A guess (view/rows.ts measures
 * them): blank lines at the bottom of the screen make it too few, a page size one off one too many. Undefined for a
 * user area that is no list or does not scroll.
 */
export function titleGuess(screen: Screen, area: Control): number | undefined {
  const all = cells(screen, area.id);
  if (!all.length || !area.scroll) return undefined;
  return Math.max(0, Math.max(...all.map((x) => x.r)) + 1 - Math.max(1, area.scroll.pageSize));
}

/**
 * The title rows measured for the lists of a session (view/rows.ts: a read of "rows", a scroll, an action on a row
 * off the screen), by the list: its window and user area, the transaction, program and screen, and its window's
 * title. Taken while the list's title rows read as they did when measured: another list there (another report,
 * another customer's header) is measured again. A list whose title area reads otherwise on some pages (FBL5N shows
 * a part of the next page's header near its end) has its count kept with each of them.
 */
export class ListTitles {
  /** The oldest first. */
  private readonly known: { key: string; titles: number; heads: string }[] = [];

  private static key(screen: Screen, area: Control): string {
    const w = /^(wnd\[\d+\])/.exec(area.id)?.[1] ?? "";
    const title = screen.windows.find((x) => x.id === w)?.title ?? "";
    return [area.id, screen.transaction, screen.program, screen.screen, title].join("\t");
  }

  private static heads(screen: Screen, area: Control, titles: number): string {
    return cells(screen, area.id)
      .filter((x) => x.r < titles)
      .sort((a, b) => a.r - b.r || a.c - b.c)
      .map((x) => `${x.r},${x.c},${x.kind}=${x.text}`)
      .join("\n");
  }

  /** The entries `screen` reads as, the newest last. */
  private matching(screen: Screen, area: Control): number[] {
    const key = ListTitles.key(screen, area);
    return this.known.flatMap((k, i) => (k.key === key && ListTitles.heads(screen, area, k.titles) === k.heads ? [i] : []));
  }

  get(screen: Screen, area: Control): number | undefined {
    const at = this.matching(screen, area).at(-1);
    return at === undefined ? undefined : this.known[at]?.titles;
  }

  set(screen: Screen, area: Control, titles: number): void {
    // What was kept for a screen that reads as this one gives way to the count measured now.
    for (const i of this.matching(screen, area).reverse()) this.known.splice(i, 1);
    this.known.push({ key: ListTitles.key(screen, area), titles, heads: ListTitles.heads(screen, area, titles) });
    // A few lists a session: the oldest go.
    while (this.known.length > 16) this.known.shift();
  }
}

/** A row of a list that is not on the screen: judged as the action on a cell of that list, acted on once scrolled to. */
export interface OffRow {
  area: string;
  row: number;
  /** What reaches the cell: a tick, a double-click (F2), the cursor on it. */
  doing: "check" | "dblclick" | "focus";
}

/**
 * The action on a list's cell that `action` means, with a note for the answer; `{ off }` when it names a row that is
 * not on the screen and the list scrolls (driver.ts scrolls to it); undefined when it is not an action on a list's row
 * or cell. An ActionError when it names a row of a user area that is no list, a row the list does not have, a blank
 * line, or a column that is not a number. `place`: where the list stands when it is scrolled (its rows are numbered
 * as with the list at its top); `scrolled`: the driver scrolled to the row for this action.
 */
export function listAction(screen: Screen, action: Action, target: Control | undefined, place?: ListPlace, scrolled = false): { action: Action; note: string } | { off: OffRow } | undefined {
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
  if (!Number.isInteger(row) || row < 0) throw new ActionError(`"row" is a row number of the list as the view shows it ("row N:"), ${span} now.`);
  const col = action.col;
  if (col !== undefined && col !== null && String(col).trim() && !/^\d+$/.test(String(col).trim()))
    throw new ActionError(`"col" of a list is the number in braces after a value (its column), e.g. "col":"${all[0]?.c ?? 1}"; without "col" the line's first text is taken.`);
  const checkbox = action.do === "check";
  const how = action.how ?? "double";
  const opens = action.do === "dblclick" || (action.do === "grid" && how === "double");
  const doing = checkbox ? "check" : opens ? "dblclick" : "focus";
  const bar = target.scroll;
  const moves = !!bar && bar.maximum > 0;
  const r = screenRowOf(row, place);
  const line = r === undefined ? [] : all.filter((x) => x.r === r);
  if (!line.length) {
    // Not on the screen: above the page, or below what the screen shows. A list that scrolls is scrolled to it.
    const off = r === undefined || r > (rows[rows.length - 1] ?? -1);
    if (off && moves) return { off: { area: id, row, doing } };
    if (off)
      throw new ActionError(`row ${row} of the list ${id} is not on the screen, and the list does not scroll: its rows are ${span.replace(/^rows /, "")}. Nothing was done.`);
    throw new ActionError(`row ${row} of the list ${id} has no cell on the screen (a blank line?). Nothing was done; look at the list for the row to act on.`);
  }
  const cell = cellAt(line, col, checkbox);
  if (!cell)
    throw new ActionError(`row ${row} of the list ${id} has ${checkbox ? "no checkbox" : `no cell at column ${String(col)}`} on the screen. Look at the list: "col" is the number in braces after a value.`);
  // The cell's text, so an agent that took a number from a read of rows (whole-list lines) sees which line it hit.
  const shown = cell.text ? `: ${JSON.stringify(cell.text)}` : "";
  const there = scrolled ? ", scrolled to it" : "";
  const note = doing === "focus" ? ` (row ${row} of the list${shown}${there}; dblclick opens it; Copy, Choose (F2) and the list's functions act on this line)` : ` (row ${row} of the list${shown}${there})`;
  return { action: { ...rest, do: doing, id: cell.id }, note };
}
