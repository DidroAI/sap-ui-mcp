/** Fields: set, f4. */
import type { Locator } from "playwright-core";
import { isTableCell, lastSegment } from "../../../core/ids.js";
import { dateFormatOf, notationNote } from "../../../core/notation.js";
import { tickOf } from "../../../core/tick.js";
import { ActionError, type Action } from "../../../core/types.js";
import { isoDateAs } from "../../../guard/words.js";
import { clean, FIELD_TYPES, isListInput, openTextCell, setCalendar, setRefusal, setTokenField, typeInto, aTypeName } from "../controls.js";
import { freshView } from "../screen.js";
import { type WebGuiSession } from "../session.js";
import { topWindowOpen } from "../page/popups.js";
import { type MarkedControl } from "../page/control.js";
import { type Run, closedText } from "./shared.js";

/** How long the window of a value help is waited for once F4's round trip is over without it (ms). */
export const VALUE_HELP_MS = 1500;

/**
 * After F4's round trip: SAP answers it with a window (the value help) or a message. A window that is not drawn yet
 * is waited for, up to VALUE_HELP_MS, with the answer of a request that leaves late (field test 2026-12-12, SM30: the
 * read after F4 had no popup, the next one had it). A status bar other than `said`, read before F4, ends the wait too.
 */
async function valueHelpDrawn(session: WebGuiSession, top: number, said: string): Promise<void> {
  const t0 = Date.now();
  const sbar = () => session.evaluate(statusText).catch(() => "");
  while (Date.now() - t0 < VALUE_HELP_MS) {
    if ((await session.evaluate(topWindowOpen).catch(() => top + 1)) > top) return;
    if ((await sbar()) !== said) return;
    // sentLate looks for a request for a moment, and waits for its answer when one left.
    await session.sentLate(session.posts);
  }
}

/** The status bar's text as the page shows it now; "" when there is none. Runs in the Web GUI frame. */
function statusText(): string {
  const msg = document.getElementById("wnd[0]/sbar_msg");
  return msg ? `${msg.getAttribute("data-ls") ?? msg.getAttribute("lsdata") ?? ""} ${(msg.textContent ?? "").trim()}` : "";
}

/**
 * The user's date format when `sid` is a date field (its value is a date, or
 * its name or label says date), else undefined. The format is the one the
 * screens read so far showed (session.dateFormat), or this screen's.
 */
async function dateField(session: WebGuiSession, sid: string): Promise<string | undefined> {
  const view = await freshView(session).catch(() => "");
  const format = session.dateFormat ?? dateFormatOf(view);
  if (!format) return undefined;
  const line = view.split("\n").find((l) => l.startsWith(`${sid}  `)) ?? "";
  const value = /= "([^"]*)"/.exec(line)?.[1] ?? "";
  const dated = /\d/.test(value) && dateFormatOf(`"${value}"`) !== undefined;
  return dated || /DAT|DATE|DATUM/i.test(lastSegment(sid)) || /\bdate\b|datum|\bdt\b/i.test(line.split("  ")[2] ?? "") ? format : undefined;
}

/** Types a value into a field; a box, a radio button or a dropdown is ticked or chosen instead. */
export async function set(session: WebGuiSession, a: Action, loc: Locator, c: MarkedControl, run: Run): Promise<string> {
  if (c.type === "GuiCalendar") {
    const wanted = String(a.value ?? "");
    const holds = await setCalendar(session, loc, wanted);
    if (holds !== clean(wanted)) throw new ActionError(`${c.sid} holds "${holds}" after "${wanted}" was typed: the calendar did not take it as a date (the view gives the format).`);
    return `set ${c.sid}`;
  }
  if (c.type === "GuiCheckBox") return run(session, { ...a, do: "check" });
  // A radio button is chosen, as "check" or "select" chooses it: "set" with true, "X" or its text means that.
  if (c.type === "GuiRadioButton") return run(session, { ...a, do: "check", value: tickOf(a.value) ?? true });
  if (c.type === "GuiComboBox")
    return run(session, { ...a, do: "combo", key: a.value });
  if (c.type === "GuiSearchHelpHeaderItem" && !c.readonly) {
    await setTokenField(session, c, String(a.value ?? ""));
    return `set ${c.sid}`;
  }
  const refusal = setRefusal(c);
  if (refusal) throw new ActionError(refusal);
  if (c.readonly) throw new ActionError(await closedText(session, `${c.sid} is read-only`));
  // An ISO date into a date field: typed as the user's settings write dates, which is all SAP takes.
  const iso = c.type !== "GuiTextEdit" && /^\s*\d{4}-\d{2}-\d{2}\s*$/.test(String(a.value ?? "")) ? await dateField(session, c.sid) : undefined;
  const typed = iso ? (isoDateAs(String(a.value), iso) ?? String(a.value)) : String(a.value ?? "");
  // A text editor has lines; every other field has one.
  // A cell of a table control: Ctrl+A there selects every row of the table (ME21N's items all showed
  // "(selected)" after a set, live 2026-11-23), so its text is taken away as in a grid cell.
  // An input field of a classic list (isListInput): on a fresh screen Ctrl+A there selects nothing and Delete
  // takes one character away (SE63, live 2026-12-11: "Testntrez ..."), so it is emptied as a cell too.
  const tableCell = isTableCell(c.sid) || isListInput(c);
  const said = await typeInto(session, c.drawnAsText ? await openTextCell(session, c, loc) : loc, typed, c.type === "GuiTextEdit" || c.tag === "TEXTAREA", tableCell);
  if (typed !== String(a.value ?? "")) return `set ${c.sid}${said} (the date as "${typed}", the user's format ${iso})`;
  // A number typed in the other decimal notation than the screen's: SAP would read another number, or none.
  const notation = notationNote(String(a.value ?? ""), await freshView(session).catch(() => ""));
  return `set ${c.sid}${said}${notation ? ` (${notation})` : ""}`;
}

/** Value help (F4) on a field, its window waited for. */
export async function valueHelp(session: WebGuiSession, loc: Locator, c: MarkedControl): Promise<string> {
  if (!FIELD_TYPES.has(c.type) && c.type !== "GuiComboBox" && !isListInput(c)) throw new ActionError(`${c.sid} is ${aTypeName(c.type)}: value help works on fields.`);
  await loc.focus();
  {
    const top = await session.evaluate(topWindowOpen).catch(() => 0);
    const said = await session.evaluate(statusText).catch(() => "");
    await session.roundtrip(() => session.pressKey("F4"));
    if (session.started) await valueHelpDrawn(session, top, said);
  }
  return `value help on ${c.sid}`;
}
