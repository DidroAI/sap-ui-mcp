/** Boxes and dropdowns: check, combo. */
import type { Locator } from "playwright-core";
import { isTableCell, lastSegment } from "../../../core/ids.js";
import { matchNamed } from "../../../core/match.js";
import { wantsOn } from "../../../core/tick.js";
import { ActionError, type Action } from "../../../core/types.js";
import { cssId, checkedNow, clean, markExactly, entryFor, clickMenuRow, MenuGone, evalLs, marked, aTypeName, verbFor } from "../controls.js";
import { chooseEntry, entriesOf, tableAt, cellIn } from "../lists.js";
import { freshView } from "../screen.js";
import { type WebGuiSession } from "../session.js";
import { type MarkedControl } from "../page/control.js";
import { menuRowOpen, openOverlay } from "../page/menus.js";
import { searchHelps } from "../page/entries.js";
import { type Run, closedText } from "./shared.js";
import { takesNoInput } from "./cells.js";

/** Ticks or unticks a checkbox; chooses a radio button. */
export async function check(session: WebGuiSession, a: Action, loc: Locator, c: MarkedControl, run: Run): Promise<string> {
  // A read-only cell of a table control ticked as if it had a box (MM02's "Select View(s)", 0.8.3 release check: 4 failed
  // calls): its row is selected, as a click on it does (buttons.ts `click`); unticking it unselects the row.
  const tcell = c.type !== "GuiCheckBox" && c.type !== "GuiRadioButton" && c.type !== "ABAPLISTCHECKBOX" && isTableCell(c.sid) ? cellIn(c.sid) : null;
  if (tcell?.[1] && takesNoInput(c)) {
    const at = tableAt(await freshView(session), tcell[1]);
    if (at) return `${await run(session, { do: "select", id: tcell[1], row: at.first + Number(tcell[2]), ...(wantsOn(a.value) ? {} : { value: false }) })} (the row of ${lastSegment(c.sid)}, which is no checkbox)`;
  }
  if (c.type !== "GuiCheckBox" && c.type !== "GuiRadioButton" && c.type !== "ABAPLISTCHECKBOX")
    throw new ActionError(`${c.sid} is ${aTypeName(c.type)}, not a checkbox: ${verbFor(c.type, c.sid) ? `use ${verbFor(c.type, c.sid)}` : 'use "press" for a button, "select" for a tab, {"do":"select","id":<table>,"row":N} for a row'}.`);
  const on = wantsOn(a.value);
  if (c.type === "ABAPLISTCHECKBOX") {
    // A box SAP only shows that already reads as asked is no failure (SM37's status boxes).
    if (c.checked === on) return `${c.sid} was already ${on ? "checked" : "unchecked"}: nothing changed`;
    if (c.readonly)
      throw new ActionError(`${c.sid} is read-only: SAP only shows it (${c.checked ? "checked" : "unchecked"}) and sets it from the screen this list was made from. To change it, go back (F3) and change it there.`);
    return checkListBox(session, c, loc, on);
  }
  if (c.readonly) throw new ActionError(await closedText(session, `${c.sid} cannot be changed here: it is greyed out (read-only). It stays ${c.checked ? "checked" : "unchecked"}.`));
  if (c.type === "GuiRadioButton" && !on) throw new ActionError(`${c.sid} is a radio button: it is turned off by selecting another one of its group.`);
  if (c.checked === on) return `${c.sid} was already ${on ? "checked" : "unchecked"}: nothing changed`;
  await session.roundtrip(() => loc.click(), 800);
  // A click that was lost (see clickForRoundtrip) left the box as it was: made once more, by the box's own state.
  if ((await checkedNow(session, c.sid)) === !on) {
    await session.closeSuggestions();
    await session.roundtrip(() => marked(session).click(), 800);
  }
  const after = await checkedNow(session, c.sid);
  if (after === !on) throw new ActionError(`${c.sid} is still ${after ? "checked" : "unchecked"}: SAP did not take the change (it may set this box itself). Look at the screen.`);
  return `${c.sid} ${on ? "checked" : "unchecked"}`;
}

/** Lists a dropdown's entries, or chooses one. */
export async function combo(session: WebGuiSession, a: Action, loc: Locator, c: MarkedControl): Promise<string> {
  if (c.type === "GuiSearchHelpPage") return chooseSearchHelp(session, c.sid, a.key ?? a.value);
  if (c.type !== "GuiComboBox") throw new ActionError(`${c.sid} is ${aTypeName(c.type)}, not a dropdown.`);
  if (a.key === undefined && a.value === undefined) {
    // No key: the entries, and nothing is chosen.
    const entries = await entriesOf(session, c.sid);
    return entries.length ? `${c.sid} has ${entries.length} entries: ${entries.map((e) => `${e.key}:${e.text}`).join(", ")}` : `${c.sid} has no entries`;
  }
  if (c.readonly) throw new ActionError(await closedText(session, `${c.sid} is read-only: its entry cannot be changed here.`));
  // The entry meant, exactly: a key that is not one is refused, never matched to a part of a text.
  const entries = await entriesOf(session, c.sid).catch(() => []);
  // Entries that could not be read: chooseEntry opens the list itself and says so when it does not open.
  if (!entries.length) return chooseEntry(session, c, loc, a.key ?? a.value);
  const entry = entryFor(c.sid, entries, a.key ?? a.value);
  if (typeof entry === "string") throw new ActionError(entry);
  const done = await chooseEntry(session, c, loc, entry.blank ? "" : clean(entry.key) || entry.text);
  if (entry.blank)
    // The view names the entry SAP drew last until SAP gets the blank one: said, so that the old key is not read as a failure.
    return `${done.replace(/ = *$/, " = (blank entry)")} (the field is cleared in the page; SAP gets it with the next Enter. Until then the view may still name the entry it had: press Enter, then look.)`;
  const shows = done.toLowerCase();
  if (!shows.includes(clean(entry.key).toLowerCase()) && !shows.includes(clean(entry.text).toLowerCase())) throw new ActionError(`${c.sid}: "${clean(entry.key)}:${clean(entry.text)}" was asked for, but ${done}. Look at the screen.`);
  return done;
}

/**
 * Ticks or unticks a checkbox of a classic list. A click can be lost in a
 * tab Chrome draws slowly (see clickForRoundtrip): a second one is made,
 * but only while the box looks as it did. A box that changed took the
 * click, and one more would undo it ("changed": the box's images, aria or
 * input state, not the item's cursor or focus classes). A box whose image
 * changed to a look this server does not read is said as such. On S/4HANA
 * 2025 a click ticks the box in the page through its span's class only
 * (aria-checked stays as SAP drew it): read as ticked since SAP-186, where
 * the second click had taken the tick back (SE16's field selection, lab
 * 2026-12-18). SAP gets the tick with the next roundtrip: after a scroll
 * away and back, it drew the box with aria-checked "true" (lab, same day).
 */
async function checkListBox(session: WebGuiSession, c: MarkedControl, loc: Locator, on: boolean): Promise<string> {
  const tries: (() => Promise<unknown>)[] = [
    () => session.roundtrip(() => loc.click(), 800),
    async () => {
      await session.closeSuggestions();
      await session.roundtrip(() => marked(session).click(), 800);
    },
  ];
  const state = on ? "checked" : "unchecked";
  for (const click of tries) {
    await click();
    const now = await markExactly(session, c.sid);
    if (!now) return `${c.sid} clicked; the list was drawn again and the box is gone. Look at the screen.`;
    if (now.checked === on) return `${c.sid} ${state}`;
    if (now.face !== c.face)
      return `${c.sid} clicked once: its box image changed, but this server does not read the new look as ${state}. Look at the screen before going on.${await listLineWay(session, c.sid, "If the line is not taken")}`;
  }
  throw new ActionError(`${c.sid} cannot be ${on ? "ticked" : "unticked"} here: Web GUI took neither of 2 clicks on it.${(await listLineWay(session, c.sid)) || " Look at the screen."}`);
}

/**
 * The way to a line of a classic list without its checkbox: a double-click
 * on the line's first text right of the box, which SAP takes as Choose (F2).
 * Seen to work on a list in the main window (SE16's result list) only: ""
 * for a list in a popup (SE16's field selection: unverified), and when the
 * line shows no text.
 */
async function listLineWay(session: WebGuiSession, sid: string, lead = "To choose the line"): Promise<string> {
  const m = /^(wnd\[0\]\/usr)\/chk\[(\d+),(\d+)\]$/.exec(sid);
  if (!m) return "";
  const [, usr, col, row] = m;
  const cells: [number, string][] = [];
  for (const line of (await freshView(session).catch(() => "")).split("\n")) {
    const at = line.indexOf("/lbl[");
    if (at < 0 || line.slice(0, at) !== usr || !line.includes("  label  ")) continue;
    const cell = /^\/lbl\[(\d+),(\d+)\]  label  \S/.exec(line.slice(at));
    if (cell && cell[2] === row) cells.push([Number(cell[1]), `${usr}/lbl[${cell[1]},${row}]`]);
  }
  cells.sort((x, y) => x[0] - y[0]);
  const text = cells.find(([x]) => x > Number(col)) ?? cells[0];
  return text ? ` ${lead}, double-click its text: {"do":"dblclick","id":"${text[1]}"} (SAP takes it as Choose, F2).` : "";
}

/**
 * The search helps of a field's value help: without a key they are listed;
 * with one (its letter, or its name or a part only one has) that search help is
 * chosen from the menu behind the button at the right of the tab's title.
 */
async function chooseSearchHelp(session: WebGuiSession, sid: string, wanted: unknown): Promise<string> {
  const helps = await evalLs(session, searchHelps, sid);
  if (typeof helps === "string") throw new ActionError(helps);
  const listed = helps.entries.map((e) => `${e.key}:${e.text.replace(/^\S{1,3}: /, "")}`).join(", ");
  if (wanted === undefined) return `${sid} has ${helps.entries.length} search helps: ${listed}`;
  // By its name with its letter ("M: Material by description") or without.
  const { hits, several } = matchNamed(helps.entries.map((e) => ({ key: e.key, texts: [e.text.replace(/^\S{1,3}: /, ""), e.text] })), String(wanted));
  if (several) throw new ActionError(`"${clean(String(wanted))}" fits several search helps of ${sid}: ${several}. Give the letter of the one meant.`);
  const hit = helps.entries[hits[0] ?? -1];
  if (!hit) throw new ActionError(`no search help "${clean(String(wanted))}" in ${sid}: ${listed}`);
  if (hit.selected) return `${sid} already shows "${hit.text}": nothing changed`;
  // The menu opens a moment after the click (300 ms was not always enough, measured on ECC): its row is waited
  // for (0.6 s, then 1.5 s), and the button is clicked once more when the first click opened nothing. A first
  // click that was only late makes the second one close the menu again (the button is a toggle): the row was
  // seen open and is gone when it is clicked (measured: 1 choice of 14). Then the menu is opened again.
  const row = `${hit.dom}-menuItem`;
  const rowOpen = async () => !!(await session.evaluate(menuRowOpen, row).catch(() => ""));
  let chosen = false;
  for (let round = 0; round < 3 && !chosen; round++) {
    let open = await rowOpen();
    for (let attempt = 0; attempt < 2 && !open; attempt++) {
      await session.frame.locator(cssId(helps.opener)).first().click({ timeout: 3000 });
      // The first click is often lost right after the popup was drawn again (measured: about every second time).
      for (let i = 0; i < (attempt === 0 ? 6 : 15) && !open; i++) {
        await session.page.waitForTimeout(100);
        open = await rowOpen();
      }
    }
    if (!open) break;
    // Still open a moment later: a menu that a late click is closing is not clicked into.
    await session.page.waitForTimeout(150);
    if (!(await rowOpen())) continue;
    chosen = await clickMenuRow(session, row).catch((e: unknown) => {
      if (e instanceof MenuGone) return false;
      throw e;
    });
  }
  if (!chosen) {
    if (await session.evaluate(openOverlay).catch(() => "")) await session.pressKey("Escape");
    throw new ActionError(`the menu of search helps of ${sid} did not open, so nothing was chosen. Look at the screen.`);
  }
  return `chose search help "${hit.text}"`;
}
