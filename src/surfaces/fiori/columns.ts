/** An action that shows columns of a table through the table's own settings. */
import { type Action } from "../../core/types.js";
import { type ColumnSettings } from "./page/types.js";

/**
 * {"do":"select","id":<table>,"col":"Net Due Date, Days in Arrears"} with no "row": the titles of the columns to show
 * through the table's own settings (FioriDriver.showColumns). Titles are parted by "," or "|" (as a view's column
 * list writes them). Undefined for any other action.
 */
export function columnsAsked(action: Action): string[] | undefined {
  if (action.do !== "select" || action.row !== undefined || typeof action.col !== "string" || typeof action.id !== "string" || !action.id.trim()) return undefined;
  const titles = action.col
    .split(/[,|]/)
    .map((t) => t.replace(/\s+/g, " ").trim().replace(/^"(.*)"$/, "$1").trim())
    .filter(Boolean);
  return titles.length ? titles : undefined;
}

/** How many columns one call shows: each is a tick in the dialog, held as an action (about 2 s a column on real SAPUI5). */
export const MAX_COLUMNS = 20;

/** A row of a settings dialog's list of columns (ColumnSettings.dialog.rows). */
type ColumnRow = { id: string; title: string; selected: boolean };

/**
 * The rows of a settings dialog's list of columns to tick for the titles asked: a row whose whole title is the name,
 * in any case and spacing, else the one row whose title holds it. `already`: columns whose rows are ticked already.
 * `missing`: names no one row answers to, each with the titles that come close (those that hold it; else those that
 * share a word of it): nothing is guessed among several. `wholeOnly`: the list does not show every column (a search
 * hides some), so a part of a title names no column: a hidden title may hold it too.
 */
export function pickColumns(rows: ColumnRow[], want: string[], wholeOnly = false): { tick: ColumnRow[]; already: string[]; missing: { name: string; near: string[] }[] } {
  const norm = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();
  const tick: ColumnRow[] = [];
  const already: string[] = [];
  const missing: { name: string; near: string[] }[] = [];
  for (const name of want) {
    const w = norm(name);
    if (!w) continue;
    const whole = rows.filter((r) => norm(r.title) === w);
    const hits = whole.length || wholeOnly ? whole : rows.filter((r) => norm(r.title).includes(w));
    const row = hits.length === 1 ? hits[0] : undefined;
    if (row?.selected) {
      if (!already.includes(row.title)) already.push(row.title);
    } else if (row) {
      if (!tick.includes(row)) tick.push(row);
    } else {
      const words = w.split(/[^\p{L}\p{N}]+/u).filter((x) => x.length >= 3);
      const near = hits.length ? hits : rows.filter((r) => words.some((x) => norm(r.title).includes(x)));
      missing.push({ name, near: [...new Set(near.map((r) => r.title))].slice(0, 8) });
    }
  }
  return { tick, already, missing };
}

/** Why a select of columns cannot run on this table; undefined when it can. */
export function columnsRefusal(action: Action, s: ColumnSettings): string | undefined {
  const v = action.value;
  if (v === false || v === 0 || (typeof v === "string" && /^(false|0|off|no)$/i.test(v.trim()))) return `select with "col" only shows columns of a table; nothing was done. To hide one, untick it in the table's settings${s.button ? ` ({"do":"press","id":${JSON.stringify(s.button.split(/--|::/).pop())}})` : ""}.`;
  if (!s.button && !s.dialog)
    return `${s.what} has no column settings of its own (no smart table or V4 table with a Settings button), so "col" cannot show a column of it; nothing was done. A row of it is selected by its number: {"do":"select","id":${JSON.stringify(String(action.id))},"row":0}.`;
  return undefined;
}

/** How long UI5 is given to build a table's settings dialog after its Settings button was pressed, and to close it after OK; and how often it is asked. */
export const SETTINGS_DIALOG_MS = 8000;
export const SETTINGS_POLL_MS = 150;
