/** Clicks: press, click, dblclick, toolbar, and the x of a popup. */
import type { Locator } from "playwright-core";
import { isTableCell } from "../../../core/ids.js";
import { ActionError, type Action } from "../../../core/types.js";
import { greyedOut } from "../../../guard/words.js";
import { clickForRoundtrip, clickListLine, locate, marked, pressOverflow, stillThere, SURE_START_MS, aTypeName, verbFor, windowOf } from "../controls.js";
import { tableAt, cellIn } from "../lists.js";
import { freshView, look } from "../screen.js";
import { unlessFrozen, type WebGuiSession } from "../session.js";
import { markWindowClose } from "../page/popups.js";
import { type MarkedControl } from "../page/control.js";
import { viewerClick } from "./html.js";
import { type Run, windowBlock } from "./shared.js";
import { takesNoInput } from "./cells.js";

/** Presses a button of a control's own toolbar. */
export async function toolbarButton(session: WebGuiSession, a: Action, id: string): Promise<string> {
  // The button's full id, as assess and act found it (asToolbarButton), is pressed as it is.
  const { loc, c } = /^wnd\[\d+\]\//.test(String(a.button)) ? await locate(session, String(a.button)) : await locate(session, `${id}/${a.button}`).catch(() => locate(session, String(a.button)));
  if (c.type === "GuiHtmlViewer") throw new ActionError(viewerClick(c.sid, a.do));
  // A greyed-out button takes no click: Playwright would wait for it for its whole timeout.
  if (c.disabled) throw new ActionError(greyedOut(c.sid));
  await session.roundtrip(() => loc.click(), 1200);
  return `pressed ${c.sid}`;
}

/** Presses a button or a line of a list. */
export async function press(session: WebGuiSession, a: Action, loc: Locator, c: MarkedControl, run: Run): Promise<string> {
  if (c.type === "GuiStatusBar") return messageHelp(session, c.sid);
  if (c.overflow) return pressOverflow(session, c);
  // A grid without a row, a tree without a node: a click in its middle would land on whatever row is drawn there.
  if (c.type === "GuiGridView" || c.type === "GuiTree") throw new ActionError(`${c.sid} is ${aTypeName(c.type)}: use ${verbFor(c.type, c.sid)}.`);
  // A tab (or a strip's tab, tabOfStrip) is selected: its lost click is made again, as select does.
  if (c.type === "GuiTab") return run(session, { ...a, do: "select" });
  if (c.type === "GuiButton") await clickForRoundtrip(session, c.sid, true, true);
  // A line of a classic list sends its click late (a hotspot runs on it): waited for, so the answer says what SAP got.
  else if (c.type.startsWith("ABAPLIST") && c.type !== "ABAPLISTCHECKBOX") await clickListLine(session, () => loc.click());
  else await session.roundtrip(() => loc.click(), 1200);
  return `pressed ${c.sid}`;
}

/** Double-clicks a control. */
export async function doubleClick(session: WebGuiSession, loc: Locator, c: MarkedControl): Promise<string> {
  if (c.type === "GuiStatusBar") return messageHelp(session, c.sid);
  const inPopup = windowOf(c.sid) > 0;
  if (!inPopup || !c.type.startsWith("ABAPLIST")) {
    await session.roundtrip(() => loc.dblclick(), 1200);
    return `double-clicked ${c.sid}`;
  }
  // A line of a list in a popup. Its click reaches SAP late (clickListLine), and the first one can do
  // no more than give the line the cursor: SAP answers, and the popup stays as it was (measured on
  // "Partner selection" of VA01: the line that has the cursor when the popup opens). So the popup is
  // compared with what it showed before, and when nothing in it changed the double-click is made once more.
  const n = windowOf(c.sid);
  const before = windowBlock(await freshView(session), n);
  await clickListLine(session, () => loc.dblclick());
  if (!(await stillThere(session, c.sid)) || windowBlock(await look(session), n) !== before) return `double-clicked ${c.sid}`;
  await clickListLine(session, () => marked(session).dblclick());
  return `double-clicked ${c.sid} (twice: the first double-click only gave the list the cursor)`;
}

/** "click" on a control whose one click is clear; any other verb is refused. */
export async function click(session: WebGuiSession, a: Action, loc: Locator, c: MarkedControl, run: Run): Promise<string> {
  // "click" as SAP GUI's scripting says it, on a control whose one click is clear: a tab or a radio button is
  // selected, a button pressed (bench 2026-12-05: 8 of 37 Web GUI tasks lost a turn to this refusal). The guard
  // judged the click as it judges a press or a select of that control.
  if (a.do === "click" && (c.type === "GuiTab" || c.type === "GuiRadioButton")) return run(session, { ...a, do: "select" });
  if (a.do === "click" && c.type === "GuiButton") return run(session, { ...a, do: "press" });
  // A cell of a table control that takes no input: its row is selected, as the agent meant on a list of
  // views or entries (MM02 "Select View(s)", bench 2026-12-06). The answer says it was the row.
  const cell = isTableCell(c.sid) ? cellIn(c.sid) : null;
  if (a.do === "click" && cell?.[1] && takesNoInput(c)) {
    const at = tableAt(await freshView(session), cell[1]);
    if (at) return `${await run(session, { do: "select", id: cell[1], row: at.first + Number(cell[2]) })} (the click on its cell ${c.sid})`;
  }
  // Web GUI takes "press" for a button (docs/reference/actions.md); "click" only on an HTML viewer's element.
  throw new ActionError(a.do === "click" ? `Web GUI does not take "click" on ${String(a.id ?? "this control")}: ${verbFor(c.type, c.sid) ? `use ${verbFor(c.type, c.sid)}` : 'use "press" for a button, "select" for a tab, a radio button or a menu entry'}.` : `unknown action ${a.do}`);
}

/**
 * The long text of the status bar's message: one click on the message, as a
 * person does it (locate has marked the message's text). SAP answers with a
 * window that holds the text (the Performance Assistant).
 */
async function messageHelp(session: WebGuiSession, sid: string): Promise<string> {
  if (!/^(wnd\[0\]\/)?sbar {2}status {2}/m.test(await freshView(session))) throw new ActionError("The status bar shows no message now: there is no long text to open.");
  const before = session.posts;
  await session.roundtrip(() => marked(session).click(), 1500);
  if (session.posts === before)
    throw new ActionError(`Web GUI did not send the click on the message of ${sid}, so its long text did not open (it holds back the click for some texts). The message itself is on the status line of the view.`);
  return `clicked the message of ${sid}: SAP shows its long text when it has one (a window with the text; close it to go on)`;
}

/** Clicks the x in the title of the popup in front and waits for the round trip; false when it has none. */
export async function closeWindow(session: WebGuiSession): Promise<boolean> {
  if (!(await session.evaluate(markWindowClose).catch(unlessFrozen(false)))) return false;
  await session.roundtrip(() => session.frame.locator("[data-sap-act='close']").first().click({ timeout: 3000 }), SURE_START_MS);
  return true;
}
