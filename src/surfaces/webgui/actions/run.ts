/** The dispatch: one action to the function of its verb. The checks that hold for several verbs are here, in the order they are made. */
import { wantsOn } from "../../../core/tick.js";
import { ActionError, type Action } from "../../../core/types.js";
import { greyedOut } from "../../../guard/words.js";
import { clickMenuRow, locate, noControlAct } from "../controls.js";
import { selectRow } from "../lists.js";
import { showOnlyHint, topPopup } from "../popups.js";
import { freshView, kindIn } from "../screen.js";
import { unlessFrozen, type WebGuiSession } from "../session.js";
import { clickClientButton } from "../page/popups.js";
import { cellRowAction, rowCellAction, setCell } from "./cells.js";
import { okCode, key } from "./commands.js";
import { scrollRows } from "./scroll.js";
import { treeOrGrid } from "./nodes-and-rows.js";
import { select } from "./menus.js";
import { toolbarButton, closeWindow, press, doubleClick, click } from "./buttons.js";
import { actHtml, viewerClick } from "./html.js";
import { set, valueHelp } from "./fields.js";
import { check, combo } from "./choices.js";

/** Runs an action by its verb. What holds for several verbs is checked here, before the control is touched. */
export async function run(session: WebGuiSession, a: Action): Promise<string> {
  const id = String(a.id ?? "");
  const client = /^browser\/btn\[(\d+)\]$/.exec(id.trim());
  if (client && (a.do === "press" || a.do === "click")) {
    const text = await session.evaluate(clickClientButton, Number(client[1])).catch(unlessFrozen(""));
    if (!text) throw new ActionError(`No button ${id} on this screen: Web GUI's dialog is gone or has fewer buttons. Look at the screen.`);
    await session.page.waitForLoadState("domcontentloaded").catch(() => {});
    await session.page.waitForTimeout(300);
    return `pressed ${id} "${text}" (a button of Web GUI's own dialog${/reload|neu laden|aktualis/i.test(text) ? ": the page is loaded again, and shows the logon page when the SAP session has ended" : ""})`;
  }
  // A right-click opens an ALV grid's context menu; nothing else here has one this way.
  if (a.how === "context") {
    const kind = kindIn(await freshView(session), id);
    if (a.do !== "grid" || kind !== "grid" || a.row === undefined)
      throw new ActionError(`"how":"context" opens the context menu of an ALV grid's cell: {"do":"grid","id":"<grid>","row":N,"col":"<column>","how":"context"}, then {"do":"select","id":"<menu entry>"}. ${id} is ${kind ? `a ${kind}` : "not on this screen"}${a.row === undefined ? ', and "row" is missing' : ""}. Nothing was done.`);
  }
  const placed = await cellRowAction(session, a, run);
  if (placed !== undefined) return placed;
  const onRow = await rowCellAction(session, a, run);
  if (onRow !== undefined) return onRow;
  switch (a.do) {
    case "okcode":
      return okCode(session, a);
    case "key":
      return key(session, a, run);
    case "scroll":
      return scrollRows(session, a, id);
    case "tree":
    case "grid":
      return treeOrGrid(session, a, id, run);
    case "select":
      return select(session, a, id, run);
    case "toolbar":
      return toolbarButton(session, a, id);
    case "dblclick":
      if (a.node !== undefined)
        return run(session, { ...a, do: "tree", how: "double" });
      if (a.row !== undefined)
        return run(session, { ...a, do: "grid", how: "double" });
      break;
    default:
      break;
  }
  if (id.startsWith("html[") || /\/html\[\d+\]$/.test(id))
    return actHtml(session, a);
  // The x in the title of a popup that has no button (the view lists it as wnd[N]/close), pressed or clicked as a button
  // is. closeWindow clicks the x of the popup in front: only when that popup is the window N names (wnd[0]/close is no
  // popup's x).
  if ((a.do === "press" || a.do === "click") && /^wnd\[\d+\]\/close$/.test(id)) {
    const n = Number(/\d+/.exec(id)?.[0]);
    if (n === 0 || topPopup(await freshView(session).catch(() => ""))?.n !== n || !(await closeWindow(session))) throw noControlAct(id);
    return `pressed ${id} (the x in the window's title)`;
  }
  // A row of an open popup menu is named by its DOM id.
  if ((a.do === "press" || a.do === "dblclick") && (await clickMenuRow(session, id))) return `chose menu entry ${id}`;
  if (a.do === "check" && a.row !== undefined && /^(table|grid)$/.test(kindIn(await freshView(session), id)))
    return selectRow(session, id, Number(a.row), wantsOn(a.value));
  // A cell of a grid that takes input (an editable ALV) is named by the grid, a row and a column.
  if (a.do === "set" && a.row !== undefined && a.col !== undefined && a.col !== "" && kindIn(await freshView(session), id) === "grid") return setCell(session, a);
  const { loc, c } = await locate(session, id);
  if (c.type === "GuiHtmlViewer" && /^(press|click|select|dblclick)$/.test(a.do)) throw new ActionError(viewerClick(c.sid, a.do));
  // A greyed-out button or tab takes no click: Playwright would wait for it for its whole timeout.
  if (c.disabled && /^(press|click|select|dblclick)$/.test(a.do)) {
    const p = /\/shell\/gridRESULT\/tbar\/btnCOPY$/.test(c.sid) ? topPopup(await freshView(session).catch(() => "")) : undefined;
    const only = p ? showOnlyHint(p) : "";
    throw new ActionError(only ? `${c.sid} is greyed out, so nothing was clicked. ${only}` : greyedOut(`${c.sid}`));
  }
  switch (a.do) {
    case "set":
      return set(session, a, loc, c, run);
    case "press":
      return press(session, a, loc, c, run);
    case "focus":
      await loc.focus();
      return `focus ${c.sid}`;
    case "dblclick":
      return doubleClick(session, loc, c);
    case "f4":
      return valueHelp(session, loc, c);
    case "check":
      return check(session, a, loc, c, run);
    case "combo":
      return combo(session, a, loc, c);
    default:
      return click(session, a, loc, c, run);
  }
}
