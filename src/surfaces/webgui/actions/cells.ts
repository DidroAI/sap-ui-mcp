/** Cells of tables, lists and grids named by a row and a column. */
import { cellRowFailed, cellRowNote, CELL_ROW_VERBS } from "../../../guard/action.js";
import { isTableCell, lastSegment } from "../../../core/ids.js";
import { notationNote } from "../../../core/notation.js";
import { ActionError, type Action } from "../../../core/types.js";
import { evalLs, FIELD_TYPES, typeInto } from "../controls.js";
import { appendNote } from "../trees.js";
import { cellIntoView, cellRowIn, gridColumnId, listCellId, listScreenRow, markScrolled, notOnScreen, scrollTo, tableCellScrolled, tableScreenRow } from "../lists.js";
import { freshView, kindIn, look } from "../screen.js";
import { type WebGuiSession } from "../session.js";
import { type MarkedControl } from "../page/control.js";
import { markedColumn, markRow, scrollControl } from "../page/grid.js";
import { type Run, unlessSent } from "./shared.js";

/** "col" given: a string or a number that is not "". */
const hasCol = (a: Action): boolean => a.col !== undefined && a.col !== null && String(a.col) !== "";

/**
 * A table cell that takes no input: read-only, or a text that is no field (MM02's Select View(s) draws its views as
 * labels, whose readonly says nothing: bench M5, 6 failed calls). A dropdown, a button and a box take a choice, a
 * click or a tick: a click on MIRO's final-invoice box is refused with "check", not taken as its row.
 */
const TAKES_INPUT = new Set(["GuiComboBox", "GuiButton", "GuiCheckBox", "GuiRadioButton", "ABAPLISTCHECKBOX"]);
export const takesNoInput = (c: MarkedControl): boolean => c.readonly || !(FIELD_TYPES.has(c.type) || TAKES_INPUT.has(c.type));

/**
 * A table control's cell named by its own id with a "row" (lists.ts cellRowIn, #236): the cell itself when "row" is
 * its own row; else the table is scrolled to that row and the same column's cell there is acted on, which must be
 * of the field and the kind the id named (the guard judged that kind). Undefined for any other action.
 */
export async function cellRowAction(session: WebGuiSession, a: Action, run: Run): Promise<string | undefined> {
  const id = String(a.id ?? "");
  if (a.row === undefined || a.row === null || !isTableCell(id) || a.node !== undefined || !CELL_ROW_VERBS.test(a.do)) return undefined;
  const placed = cellRowIn(await freshView(session), id, a);
  if (!placed) return undefined;
  const { row: _r, col: _c, ...rest } = a;
  // The cell cut off at the table's edge is moved into view, as for a cell id without a row (SAP-202).
  if ("same" in placed) {
    const moved = await cellIntoView(session, id);
    return appendNote(await run(session, { ...rest, id }), moved);
  }
  const at = await tableScreenRow(session, placed.table, placed.row);
  const { cell, view, sideways } = await tableCellScrolled(session, at.view, placed.table, at.vrow, placed.col, placed.row);
  if (kindIn(view, cell) !== placed.kind || !lastSegment(cell).startsWith(`${placed.field}[`))
    throw new ActionError(`row ${placed.row} of ${placed.table} has ${cell} (${kindIn(view, cell) || "unknown"}) in column ${placed.col}, another kind of cell than the id named${at.scrolled}. Nothing was done to it: look at the table and use the cell id the view shows.`);
  let done: string;
  let whole: string;
  try {
    whole = await cellIntoView(session, cell);
    done = await run(session, { ...rest, id: cell });
  } catch (e) {
    // A refusal after the scroll says so: the agent's cell ids now name other rows.
    throw cellRowFailed(e, placed.row, placed.table, placed.at, at.scrolled);
  }
  return `${done}${cellRowNote(placed.row, placed.table, placed.at, at.scrolled)}${sideways || whole}`;
}

/**
 * An action on a cell of a table control or a line of a classic list,
 * named by the control, "row" (as the view numbers it: in the whole table
 * or list) and "col": the row is scrolled into view when it is not on the
 * screen, and the action goes to the cell's own id. Undefined when the
 * action is not one of these (a row selection is selectRow's).
 */
export async function rowCellAction(session: WebGuiSession, a: Action, run: Run): Promise<string | undefined> {
  const id = String(a.id ?? "");
  if (a.row === undefined || a.row === null || !id || a.node !== undefined || !/^(set|combo|check|focus|f4|dblclick|grid|select|press|click)$/.test(a.do)) return undefined;
  const kind = kindIn(await freshView(session), id);
  // "row" on a control that has no rows was dropped without a word (live: focus id usr row 6 on a document
  // screen answered "focus wnd[0]/usr"): the agent took the cursor for being on that line.
  if (kind !== "table" && kind !== "list" && kind !== "grid" && kind !== "tree" && (a.do === "focus" || /(^|\/)usr$/.test(id)))
    throw new ActionError(`${id} is ${kind ? `a ${kind}` : "no list"} on this screen: "row" and "col" take effect only on a list, table or grid. Nothing was done; look at the screen for the control that holds the rows.`);
  if (kind !== "table" && kind !== "list") return undefined;
  const row = Number(a.row);
  const how = a.how ?? "double";
  const { row: _r, col: _c, how: _h, ...rest } = a;
  if (kind === "table") {
    // A row selection: by the row selector (selectRow translates the row).
    // A dropdown is a cell's: without a column the answer asks for one (a table has no choice of its own).
    const cellWork = a.do === "set" || a.do === "combo" || a.do === "f4" || a.do === "focus" || ((a.do === "check" || a.do === "dblclick") && hasCol(a)) || (a.do === "grid" && how !== "select");
    if (!cellWork) return undefined;
    if (!hasCol(a)) throw new ActionError(`${id} is a table control: "${a.do}" on one of its cells needs "row" (as the view numbers it) and "col" (column number, title or field name), or the cell's own id from the view, e.g. ${id}/ctxt<FIELD>[col,<row on screen>].`);
    const at = await tableScreenRow(session, id, row);
    const { cell, sideways } = await tableCellScrolled(session, at.view, id, at.vrow, a.col, row);
    // A cell still cut off at the table's edge (the scroll moves by pages of pixels): moved to show it whole (SAP-202).
    const whole = await cellIntoView(session, cell);
    const doing = a.do === "grid" ? (how === "cell" ? "focus" : "dblclick") : a.do;
    const done = await run(session, { ...rest, do: doing, id: cell });
    return `${done} (row ${row}, column ${String(a.col)} of ${id})${at.scrolled}${sideways || whole}`;
  }
  // A classic list: its lines by number; "col" is a position in braces, else the line's first text. A click or a press
  // on a line is a click on its cell, as "select" (SM37, field test 2026-12-16: "click" on usr with row and col).
  if (!/^(dblclick|focus|check|select|grid|press|click)$/.test(a.do)) return undefined;
  let view = await freshView(session);
  let r = listScreenRow(view, id, row);
  let scrolled = "";
  if (r === undefined) {
    const sc = await scrollTo(session, id, row);
    view = await look(session);
    r = listScreenRow(view, id, row);
    if (typeof sc !== "string") scrolled = ` (scrolled to it)`;
    if (r === undefined) throw new ActionError(`row ${row} of the list ${id} could not be scrolled onto the screen. sap_look with "id":"${id}" and "rows" reads lines anywhere in the list.`);
  }
  const checkbox = a.do === "check";
  const cell = listCellId(view, id, r, a.col, checkbox);
  if (!cell) throw new ActionError(`row ${row} of the list ${id} has ${checkbox ? "no checkbox" : hasCol(a) ? `no cell at column ${String(a.col)}` : "no cell"} on the screen (a blank line?). Look at the list: "col" is the number in braces after a value.`);
  // "select" clicks the line's cell, as a person puts the cursor on a line: SAP takes the cursor from the
  // click, not from the page's focus (S/4 ME2L: select by focus, then F2, stayed on the list, live 2026-11-23).
  const clicks = a.do === "select" || a.do === "press" || a.do === "click";
  const doing = a.do === "check" ? "check" : clicks ? "press" : a.do === "focus" || (a.do === "grid" && how === "cell") ? "focus" : "dblclick";
  const done = await run(session, { ...rest, do: doing, id: cell });
  if (clicks) return `${done.replace(/^pressed /, "cursor on ")} (row ${row} of the list: Choose (F2) and the list's functions act on this line)${scrolled}`;
  return `${done} (row ${row} of the list)${scrolled}`;
}

/** " (<id>)" for a column just marked by its number, so that the answer says which one it was; "" for any other name. */
export async function numberedColumn(session: WebGuiSession, col: Action["col"]): Promise<string> {
  if (!/^\s*\d+\s*$/.test(String(col ?? ""))) return "";
  const id = await evalLs(session, markedColumn, undefined).catch(() => "");
  return id && id !== String(col) ? ` (${id})` : "";
}

/**
 * Types a value into a cell of a grid: the cell is found as the "grid"
 * action finds it (scrolled to when it is not drawn) and must hold an input
 * that takes one. A grid sends what was typed with the next Enter or button.
 */
export async function setCell(session: WebGuiSession, a: Action): Promise<string> {
  const f = session.frame;
  const id = String(a.id);
  const row = Number(a.row);
  const target = { sid: id, row, node: undefined, col: gridColumnId(await freshView(session), id, a.col) as Action["col"] };
  let r = await evalLs(session, markRow, target);
  let scrolled = "";
  if (notOnScreen(r)) {
    const here = await session.evaluate(scrollControl, { sid: id, to: "here" }).catch(() => "");
    if (typeof here !== "string" && row >= here.total) throw new ActionError(`row ${row}: the list has ${here.total} rows (0 to ${here.total - 1}).`);
    ({ r, scrolled } = await markScrolled(session, id, row, markRow, target, r));
  }
  if (r !== "ok") throw new ActionError(r);
  const cell = f.locator("[data-sap-act='cell']").first();
  const input = cell.locator("input:not([type=hidden]),textarea").first();
  const where = `row ${row} column ${a.col}${await numberedColumn(session, a.col)} of ${id}`;
  const probe = () =>
    session
      .answer(
        input.evaluate((e) => {
          const i = e as HTMLInputElement;
          const frame = e.closest(".lsField")?.className ?? "";
          return { type: i.type, locked: i.readOnly || i.disabled || /lsField--(readonly|disabled)\b/.test(typeof frame === "string" ? frame : "") };
        }, undefined, { timeout: 1000 }),
      )
      .catch(() => undefined);
  let state = await probe();
  // A cell SAP marks for input ({2:'EDIT'...}) that draws no input yet: S/4 Web GUI opens a cell's editor on a click
  // only (ME51N items, bench 2026-12-09: 37 sets refused "shows a value only", each a turn; a click on the cell first
  // took every one). Clicked once, as a person would, then typed into.
  // A checkbox or radio cell is never clicked here: a click would toggle it (page/look.ts open() has the same rule).
  const opens = (td: Element) =>
    /^\{2:'EDIT'/.test(td.getAttribute("data-ls") ?? "") &&
    !td.querySelector("[ct^='C_'],[ct^='R_'],[class*='lsCheckBox'],[class*='lsRadioButton'],input[type=checkbox],input[type=radio]");
  if (!state && (await session.answer(cell.evaluate(opens)).catch(() => false))) {
    await cell.scrollIntoViewIfNeeded().catch(() => {});
    const sent0 = session.allPosts;
    await session.roundtrip(() => cell.click({ timeout: 5000 }).catch(unlessSent(session, sent0, () => cell.dispatchEvent("click"))), 1200);
    if ((await evalLs(session, markRow, target)) === "ok") state = await probe();
  }
  if (!state) throw new ActionError(`${where} does not take input: it shows a value only. The grid's line names the columns whose cells take input, if it has any.`);
  if (state.type === "password") throw new ActionError(`${where} is a password field: this server never types a password. Type it yourself.`);
  if (state.type === "checkbox" || state.type === "radio") throw new ActionError(`${where} is a checkbox: {"do":"grid","id":"${id}","row":${row},"col":"${a.col}","how":"select"} clicks it.`);
  if (state.locked) throw new ActionError(`${where} is read-only`);
  await cell.scrollIntoViewIfNeeded().catch(() => {});
  const said = await typeInto(session, input, String(a.value ?? ""), false, true);
  const notation = notationNote(String(a.value ?? ""), await freshView(session).catch(() => ""));
  return `set ${where}${said}${scrolled}${notation ? ` (${notation})` : ""}`;
}
