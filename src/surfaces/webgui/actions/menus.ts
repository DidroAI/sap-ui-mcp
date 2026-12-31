/** Selecting: select, and the menu bar. */
import { menuSid } from "../../../core/ids.js";
import { wantsOn } from "../../../core/tick.js";
import { ActionError, type Action } from "../../../core/types.js";
import { greyedOut } from "../../../guard/words.js";
import { cssId, clickForRoundtrip, clickMenuRow, evalLs, locate, SURE_START_MS } from "../controls.js";
import { selectRow } from "../lists.js";
import { freshView, kindIn } from "../screen.js";
import { type WebGuiSession } from "../session.js";
import { markSelector } from "../page/control.js";
import { extractMenus, menuRowOpen, openOverlay, submenuOpen } from "../page/menus.js";
import { type Run, NOTHING_TO_SAP } from "./shared.js";
import { viewerClick } from "./html.js";

export const isMenuPath = (id: string) => menuSid(id) !== undefined;

/** Selects a menu entry, a row, a tab or a radio button. */
export async function select(session: WebGuiSession, a: Action, id: string, run: Run): Promise<string> {
  if (isMenuPath(id)) {
    return chooseMenu(session, id);
  }
  if (a.row !== undefined && /^(table|grid)$/.test(kindIn(await freshView(session), id))) {
    // A grid without row selectors (the lists of "Change Layout") selects a row by a click on it.
    const kind = kindIn(await freshView(session), id);
    const sel = kind === "grid" && wantsOn(a.value) ? await evalLs(session, markSelector, { sid: id, row: Number(a.row) }).catch(() => "") : "";
    if (typeof sel === "string" && / has no row selector\)$/.test(sel)) return run(session, { do: "grid", id, row: a.row, how: "select" });
    return selectRow(session, id, Number(a.row), wantsOn(a.value));
  }
  if (await clickMenuRow(session, id)) return `chose menu entry ${id}`;
  const { loc, c } = await locate(session, id);
  if (c.type === "GuiHtmlViewer") throw new ActionError(viewerClick(c.sid, a.do));
  if (c.disabled) throw new ActionError(greyedOut(`${c.sid}`));
  // A tab sends a request, and choosing it twice is choosing it once: a lost click is made again.
  // (Not `sure`: a tab strip that switches in the page sends nothing.)
  if (c.type === "GuiTab") await clickForRoundtrip(session, c.sid, false, true);
  else await session.roundtrip(() => loc.click(), 1200);
  return `selected ${c.sid}`;
}

/** How long a menu entry may take to be drawn after its menu was opened. */
const MENU_ROW_MS = 3000;

/**
 * Chooses an entry of the menu bar by its path (menu[2]/menu[1]/menu[10]):
 * opens the menu behind the Menu button and each level, as a person does.
 * What is already open stays open: the Menu button is a toggle, and a click
 * on it with the menu open would close the menu (so the entry the agent has
 * just read in the open menu could not be chosen). An entry that has a
 * submenu opens it, and the answer says so.
 */
async function chooseMenu(session: WebGuiSession, id: string): Promise<string> {
  const f = session.frame;
  const full = menuSid(id) ?? id;
  const parts = full.split("/").slice(2);
  const sids = parts.map((_, i) => `wnd[0]/mbar/${parts.slice(0, i + 1).join("/")}`);
  const isOpen = async (sid: string) => !!(await session.evaluate(menuRowOpen, sid).catch(() => ""));
  // An entry the menu bar does not have is said at once (the templates behind the Menu button list every entry).
  const known = await session.evaluate(extractMenus).catch(() => []);
  if (known.length && !known.some((m) => m.sid === full) && !(await isOpen(full)))
    throw new ActionError(`No menu entry "${id}" on this screen. {"id":"mbar"} with sap_look lists every entry of the menu bar with its path.`);
  // An entry SAP greys out (or one below a greyed-out menu) takes no click: said at once, and the menu is not opened.
  const grey = known.find((m) => m.disabled && (m.sid === full || full.startsWith(`${m.sid}/`)));
  if (grey) throw new ActionError(greyedOut(`menu entry ${grey.sid} "${grey.text}"`));
  const before = session.posts;
  if (!(await isOpen(sids[0] as string))) await f.locator("#cua2sapmenu_btn").click({ timeout: 5000 });
  for (let i = 0; i < sids.length; i++) {
    const sid = sids[i] as string;
    const last = i === sids.length - 1;
    // This level's submenu is open already: a click on its entry could close it again.
    if (!last && (await isOpen(sids[i + 1] as string))) continue;
    // A submenu is drawn a moment after its parent is clicked.
    const t0 = Date.now();
    while (!(await isOpen(sid)) && Date.now() - t0 < MENU_ROW_MS) await session.page.waitForTimeout(session.uiWait(50));
    if (!(await isOpen(sid))) {
      await session.pressKey("Escape").catch(() => {});
      throw new ActionError(`Menu entry ${sid} did not appear when its menu was opened (it may be hidden on this screen). Nothing was chosen. {"id":"mbar"} with sap_look lists the entries.`);
    }
    const row = f.locator(cssId(sid, "tr")).filter({ visible: true }).first();
    // Greyed out, and only the drawn menu says so: nothing is clicked, and the menu is closed again (left open it covers the screen).
    const dead = await session.answer(row.evaluate((tr) => tr.getAttribute("aria-disabled") === "true" || /\burMnuRowDsbl\b/.test(tr.className))).catch(() => false);
    const failed = dead ? new ActionError(greyedOut(`menu entry ${sid}`)) : await row.click({ timeout: MENU_ROW_MS }).then(() => undefined, (e: unknown) => e);
    if (failed) {
      // A request that left meanwhile may be the row's (a page that took the click late): nothing more is pressed then.
      if (session.posts === before) {
        for (let k = 0; k < 3 && (await session.evaluate(openOverlay).catch(() => "")); k++) await session.pressKey("Escape").catch(() => {});
        if (await session.evaluate(openOverlay).catch(() => "")) await f.locator("#cua2sapmenu_btn").click({ timeout: 3000 }).catch(() => {});
      }
      throw failed instanceof ActionError ? failed : new ActionError(`Menu entry ${sid} could not be clicked (${(failed instanceof Error ? failed.message : String(failed)).split("\n")[0]}). Nothing was chosen, and the menu was closed again. {"id":"mbar"} with sap_look lists the entries.`);
    }
    if (!last) await session.page.waitForTimeout(session.uiWait(100));
  }
  // An entry with a submenu sends SAP nothing, and its entries show within a moment: then there is no request
  // to wait for (on S/4HANA 2025 that wait lasted its 5 s). Any other entry sends its request at once.
  let submenu = false;
  for (let k = 0; k < 8 && session.posts === before && !submenu; k++) {
    submenu = await session.evaluate(submenuOpen, full).catch(() => false);
    if (!submenu) await session.page.waitForTimeout(session.uiWait(100));
  }
  await session.waitRoundtrip(submenu ? 300 : SURE_START_MS, before);
  // An entry with a submenu only opens it: its entries are in the view now, each with its path.
  if (session.posts === before && (await isOpen(full)) && (await session.evaluate(submenuOpen, full).catch(() => false)))
    return `menu ${full} opened: its entries are in the view, choose one by its id (the menu stays open until then or Escape; ${NOTHING_TO_SAP}`;
  return `menu ${full}`;
}
