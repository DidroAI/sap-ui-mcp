/**
 * What the full view says about the windows in front: which popup covers a
 * control, what its buttons are, and whether it is a termination message.
 * Pure (text in, text out), so the reader and the tests share it.
 */
import { shortIds } from "../../core/ids.js";

export interface Popup {
  /** Its window number: 1 and up. */
  n: number;
  title: string;
  /** Its lines in the view, without the WINDOW line. */
  lines: string[];
}

/** The SAP window in front, when it is a popup (wnd[1] and up); undefined on the main window alone. */
export function topPopup(view: string): Popup | undefined {
  const lines = view.split("\n");
  let start = -1;
  let n = 0;
  let title = "";
  lines.forEach((l, i) => {
    const m = /^WINDOW wnd\[(\d+)\] {2}"(.*)"/.exec(l);
    if (m && Number(m[1]) >= n) {
      n = Number(m[1]);
      title = m[2] ?? "";
      start = i;
    }
  });
  if (n < 1) return undefined;
  const next = lines.findIndex((l, i) => i > start && l.startsWith("WINDOW "));
  return { n, title, lines: lines.slice(start + 1, next < 0 ? lines.length : next) };
}

/** The popup's buttons as an answer names them: `btnSPOP-OPTION1 "Yes", btn[12] "Cancel (F12)"` (F12 for Escape, as the compact view says). At most eight. */
export function popupButtons(view: string, p: Popup): string {
  const ids = view
    .split("\n")
    .filter((l) => l.startsWith("wnd["))
    .map((l) => l.split("  ", 1)[0] ?? "");
  const short = shortIds(ids);
  const buttons = p.lines
    .filter((l) => l.startsWith("wnd[") && l.split("  ")[1] === "button")
    .map((l) => {
      const [id = "", , ...rest] = l.split("  ");
      return `${short.get(id) ?? id} "${rest.join("  ").replace(/"/g, "'").replace(/\(Escape\)$/, "(F12)")}"`;
    });
  return buttons.slice(0, 8).join(", ") + (buttons.length > 8 ? ", ..." : "");
}

/** `wnd[1] "Exit Order Processing"`, with its buttons when it has some. */
export function popupName(view: string, p: Popup): string {
  const buttons = popupButtons(view, p);
  return `wnd[${p.n}] "${p.title}"${buttons ? ` (its buttons: ${buttons})` : ""}`;
}

/**
 * The window whose block of the view lists control `id`; -1 when the view
 * does not list it. Not the id's own prefix: a control of a popup can carry
 * an id of the main window (the Performance Assistant's buttons are
 * `wnd[0]/dialogshell/...` in window 1).
 */
export function windowListing(view: string, id: string): number {
  let w = -1;
  for (const l of view.split("\n")) {
    const m = /^WINDOW wnd\[(\d+)\]/.exec(l);
    if (m) w = Number(m[1]);
    else if (l.startsWith("WINDOW ")) w = -1;
    else if (l.startsWith(`${id}  `)) return w;
  }
  return -1;
}

/**
 * Why an action on control `id` cannot run while a popup is in front of its
 * window, or undefined: the control is in the popup, the view does not list
 * it, or no popup is open. The menu bar (`wnd[0]/mbar`) is the main window's.
 */
export function behindPopup(view: string, id: string, doing: string): string | undefined {
  const p = topPopup(view);
  if (!p) return undefined;
  const w = /^wnd\[0\]\/mbar(\/|$)/.test(id) ? 0 : windowListing(view, id);
  if (w < 0 || w >= p.n) return undefined;
  return `${id} is behind a popup, so "${doing}" was not done: ${popupName(view, p)} is open and SAP takes nothing in the window behind it. Answer the popup first.`;
}

/** What marks a termination message in the view (see page/look.ts, the message popup). */
export const TERMINATION_MARK = "(termination message:";

/** The text of the termination message the popup in front shows, or undefined. */
export function terminationIn(view: string): string | undefined {
  const p = topPopup(view);
  const line = p?.lines.find((l) => l.includes(TERMINATION_MARK));
  if (!line) return undefined;
  const text = line.split("  ").slice(2).join("  ");
  return text.slice(0, text.indexOf(TERMINATION_MARK)).replace(/^A: /, "").replace(/\s+$/, "");
}

/** The transaction of a view, from its header line. */
export const transactionOf = (view: string): string => /^TRANSACTION (\S*)/.exec(view)?.[1] ?? "";

/** The status bar's message when it is an error or a warning: its type and text. */
export function statusMessage(view: string): { type: "E" | "W"; text: string } | undefined {
  const m = /^(?:wnd\[0\]\/)?sbar {2}status {2}([EW]): (.*)$/m.exec(view);
  return m ? { type: m[1] as "E" | "W", text: m[2] ?? "" } : undefined;
}

/**
 * Why a field that takes no input may be closed, while the status bar shows
 * a warning or an error: SAP closes the fields of the screen (all but the
 * ones the message is about) until the message is answered. The view cannot
 * tell a field the message closed from one that is read-only by itself, so
 * this says what is on screen and what opens the fields if it is the cause.
 */
export function closedByMessage(view: string): string | undefined {
  const s = statusMessage(view);
  if (!s) return undefined;
  return s.type === "W"
    ? `the status bar shows the warning "${s.text}", and SAP keeps fields closed until a warning is answered: Enter ({"do":"key","key":0}) accepts it, then set the field.`
    : `the status bar shows the error "${s.text}", and SAP keeps fields closed until an error is corrected: correct the field it is about (marked "cursor here"), then Enter.`;
}

/** A button whose press may well end in a question about cancelling or leaving. */
const LEAVING = /cancel|exit|back|close|quit|leave|abbrech|beend|zurück|verlass|schließ/i;
/** A question SAP asks before it throws input away (Cancel's own question). */
const CANCEL_QUESTION = /\b(cancel|exit|quit|leave|abbrechen|beenden|verlassen)\b/i;

/**
 * After a press of `id` (not Cancel, Exit or Back), a new popup in front that
 * asks about cancelling or leaving: SAP took the press as Cancel. Says so,
 * for the answer to give instead of "pressed"; undefined otherwise.
 */
export function cancelAsked(before: string, after: string, id: string): string | undefined {
  const line = before.split("\n").find((l) => l.startsWith(`${id}  `));
  const label = line?.split("  ").slice(2).join("  ").trim() ?? "";
  if (!label || LEAVING.test(label)) return undefined;
  const now = topPopup(after);
  if (!now || (topPopup(before)?.n ?? 0) >= now.n) return undefined;
  // A text line of the popup: indented (an HTML viewer's text), or a label's text after its id and type.
  const text = (l: string) => (/^\s/.test(l) ? l.trim() : l.split("  ").slice(2).join("  ").trim());
  const question = now.lines.map(text).find((l) => /\?$/.test(l) && CANCEL_QUESTION.test(l));
  // Only a question that asks to cancel or leave makes No the way back; under a title alone (an "Exit Editor" that asks
  // "Save first?") No may throw the input away.
  if (question) return `${id} "${label}" was clicked, and SAP answered with a question about cancelling: "${question}" in ${popupName(after, now)}. Answer No to return to the input, look, then press ${id} again.`;
  if (!CANCEL_QUESTION.test(now.title)) return undefined;
  return `${id} "${label}" was clicked, and SAP answered with ${popupName(after, now)}, which may be about leaving: read its question before answering.`;
}

/**
 * A value help whose hit list takes no row: its OK (btnCOPY) greyed out, as SAP draws it when the field it was opened
 * for takes no input (WE20's partner type on S/4, SAP-158: Enter and OK each waited 10 s). What to do instead, with
 * the popup's Cancel; "" for any other popup.
 */
export function showOnlyHint(p: Popup): string {
  const copy = p.lines.find((l) => l.startsWith(`wnd[${p.n}]/shell/gridRESULT/tbar/btnCOPY  button`));
  if (!copy || !/\(greyed out\b/.test(copy)) return "";
  const cancel = p.lines.map((l) => /^(\S+) {2}button {2}(.*)$/.exec(l)).find((m) => m && (/\/btnCLOSE$/.test(m[1] ?? "") || /^Cancel\b/.test(m[2] ?? "")))?.[1];
  return `This value help only shows values: its OK (btnCOPY) is greyed out, so SAP takes no row from it (the field it was opened for takes no input here). Read the values from its list, then close it${cancel ? ` with ${cancel}` : ""}.`;
}

/** For a value help's hit list: how a row is taken, said after a key that did nothing there. Empty elsewhere. */
export function hitListHint(p: Popup): string {
  const grid = `wnd[${p.n}]/shell/gridRESULT`;
  if (!p.lines.some((l) => l.startsWith(`${grid}  grid`))) return "";
  const only = showOnlyHint(p);
  if (only) return ` ${only}`;
  const copy = p.lines.some((l) => l.startsWith(`${grid}/tbar/btnCOPY  button`));
  return ` To take a row of its hit list, ${copy ? "select it and press btnCOPY, or " : ""}double-click it ({"do":"grid","id":"${grid}","row":N,"how":"double"}).`;
}
