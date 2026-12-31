/**
 * Windows a replay meets: which popup is in front, what is done about one the recording does not have (detour), how one
 * left open is closed (cancelPopup), and which popup a recorded step confirms.
 */
import { vkeyNumber } from "../../core/sapgui-keys.js";
import { ActionError, NotRun } from "../../core/types.js";
import { normalizeAction, type NormalizedAction } from "../../guard/action.js";
import { withoutShortcuts } from "../../surfaces/webgui/labels.js";
import type { Step } from "../../view/format.js";
import { type Control, dialogOf, isPopupId, isWindowId, type ParsedScreen } from "../../view/screen.js";

/** "a popup", "an availability control screen". */
export const a = (what: string) => `${/^[aeiou]/i.test(what) ? "an" : "a"} ${what}`;

/**
 * A window SAP showed that the recording does not have at this point, and
 * what the replay does about it:
 *   pass    an Information popup (text and a Continue button, no question, no
 *           input, no choice): confirmed, and noted;
 *   choice  a known screen that offers several ways on (availability control).
 *           Which one is taken decides what is saved, so the replay stops
 *           unless the run asked for the neutral way (`choices: "continue"`);
 *   stop    anything else: a question, input. The replay does not answer
 *           what it was not shown how to answer.
 */
interface Detour {
  kind: "pass" | "choice" | "stop";
  /** What it is, for the report: `popup "Information" (Consider the subsequent documents)`. */
  what: string;
  /** The answer, for a pass. */
  action?: NormalizedAction;
  /** How the answer is said in the report: "pressed Continue". */
  answer?: string;
  /** For a choice: every way on the screen offers, as its buttons name them. */
  ways?: string[];
}

/**
 * Screens of the main window that SAP shows for some data only, with their
 * neutral way on. Availability control (VA01, VA02: the quantity is not
 * available on the date asked) has no Back: its ways on are its own buttons
 * (complete delivery, delivery proposal, continue). "Continue" takes the
 * order on with what the check confirmed, which can be nothing: the order
 * is then saved unconfirmed, a result the recording did not have. So this
 * is a choice, not a detail (see Detour).
 */
export const OPTIONAL_SCREENS: { what: string; is: (s: ParsedScreen) => boolean; button: RegExp }[] = [
  {
    what: "availability control",
    is: (s) => s.program === "SAPLATP4" || /availability control|verf(ü|ue)gbarkeitskontrolle/i.test(s.title ?? ""),
    button: /^(continue|weiter)\b/i,
  },
];

const topWindowOf = (s: ParsedScreen) => s.windows.filter((w) => isWindowId(w.id)).at(-1);
export const popupOf = (s: ParsedScreen) => {
  const w = topWindowOf(s);
  return w && isPopupId(w.id) ? w : undefined;
};
/** The action that presses a button: by its id, or on the DIAG method a function key or toolbar button by its key. */
const pressOf = (c: Control): NormalizedAction => (c.vkey !== undefined && !c.id.startsWith("wnd[") ? normalizeAction({ do: "key", key: c.vkey }) : normalizeAction({ do: "press", id: c.id }));
/** A popup's Continue: SAP GUI's green tick (wnd[1]/tbar[0]/btn[0]), on the DIAG method the popup's Enter key. */
const continueOf = (mine: Control[], window: string) => mine.find((c) => c.id === `${window}/tbar[0]/btn[0]`) ?? mine.find((c) => c.zone === "bar" && c.vkey === 0);
const editable = (c: Control) => (c.type === "field" || c.type === "dropdown" || c.type === "textedit") && !/\(read-only\)|\(display\)/.test(c.rest);

/** What to do about the window in front, when it is one the replay may meet without a recording of it. */
export function detour(screen: ParsedScreen): Detour | undefined {
  const pop = popupOf(screen);
  // Fiori: a dialog is never answered by the replay. A popover or a list of suggestions asks nothing, and an error
  // dialog is said as the error it is (`implicit`).
  if (screen.surface === "fiori") {
    return dialogOf(screen).popup && pop ? { kind: "stop", what: `popup "${pop.title}"` } : undefined;
  }
  if (pop) {
    const mine = screen.controls.filter((c) => c.window === pop.id);
    const words = mine
      .filter((c) => c.type === "label" || (c.type === "field" && !editable(c)))
      .map((c) => (c.type === "field" ? c.value : c.label || c.rest))
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ");
    const what = `popup "${pop.title}"${words ? ` (${words.slice(0, 200)})` : ""}`;
    const go = continueOf(mine, pop.id);
    const question =
      mine.some((c) => c.type === "button" && (c.id.includes("/usr/") || c.zone === "area")) ||
      mine.some(editable) ||
      mine.some((c) => /^(table|grid|list|tree|checkbox|radio|dropdown|textedit|html-viewer)$/.test(c.type)) ||
      /\?\s*$/.test(words) ||
      /\?/.test(pop.title);
    if (!go || question) return { kind: "stop", what };
    return { kind: "pass", what, action: pressOf(go), answer: `pressed ${go.label || "Continue"}` };
  }
  for (const o of OPTIONAL_SCREENS) {
    if (!o.is(screen)) continue;
    const go = screen.controls.find((c) => c.type === "button" && c.window === "wnd[0]" && o.button.test(c.label));
    const what = `${o.what} screen "${screen.title ?? ""}"`;
    if (!go) return { kind: "stop", what: `${what} (no Continue button the replay could press)` };
    const ways = screen.controls.filter((c) => c.type === "button" && (/^wnd\[0\]\/tbar\[1\]\//.test(c.id) || (c.window === "wnd[0]" && c.zone === "bar" && c.rest.endsWith("(toolbar)")))).map((c) => c.label);
    return { kind: "choice", what, action: pressOf(go), answer: `pressed ${go.label}`, ways };
  }
  return undefined;
}

/** Buttons that close a Fiori dialog and choose nothing, in the languages the Fiori rules know (surfaces/fiori/risk.ts DECLINE_LABEL). */
export const CLOSES = /^(?:cancel|close|abbrechen|schließen|annuler|fermer|cancelar|cerrar)$/i;
/** The same on SAP GUI and Web GUI, with Close window: the ALV "Details" popup's Enter, as F12 is off there. */
const CLOSES_WINDOW = /^(?:cancel|close(?: window)?|abbrechen|(?:fenster )?schließen|annuler|fermer(?: la fenêtre)?|cancelar|cerrar(?: (?:la )?ventana)?)$/i;
/** Of those, Cancel: preferred to Close where a popup has both. */
const CANCELS = /^(?:cancel|abbrechen|annuler|cancelar)$/i;

/**
 * A button's whole name as the view shows it, its tooltip too where that says more, without its keys and the view's notes
 * (greyed out, behind More): "Close window   (Enter)" is "Close window"; "Close  (Period close)" stays as it is.
 */
const shownName = (c: Control) =>
  withoutShortcuts(
    c.rest
      .split("  ")
      .filter((p) => !/^\((?:greyed out\b.*|behind ".*")\)$/.test(p))
      .join("  "),
  )
    .replace(/\s+/g, " ")
    .trim();

/** Does this button sit in the popup's body (SAP GUI's /usr/, DIAG's screen area), where a question's answers are? */
const inBody = (c: Control) => c.id.includes("/usr/") || c.zone === "area";

/** Does popup `window` ask something: a button in its body (Yes, No, or a "Close" that answers "Close the order?"), or a "?" in its title or text? */
function asks(screen: ParsedScreen, window: string): boolean {
  const mine = screen.controls.filter((c) => c.window === window);
  if (mine.some((c) => c.type === "button" && inBody(c))) return true;
  const title = screen.windows.find((w) => w.id === window)?.title ?? "";
  return /\?/.test(title) || mine.some((c) => (c.type === "label" || (c.type === "field" && !editable(c))) && /\?\s*$/.test(c.type === "field" ? c.value : c.label || c.rest));
}

/**
 * SAP GUI and Web GUI: the toolbar button of popup `window` that only closes it, by the whole name the view shows: Cancel
 * (first), Close, Close window. None on a popup that asks something (asks): there a Close or Cancel can be an answer
 * ("Close the order?"). Never one that does more ("Close Period", or "Close" with the tooltip "Period close"), nor one
 * greyed out.
 */
function closingButton(screen: ParsedScreen, window: string): Control | undefined {
  if (asks(screen, window)) return undefined;
  const found = screen.controls.filter(
    (c) => c.window === window && c.type === "button" && (c.id.startsWith(`${window}/tbar[`) || c.zone === "bar") && !/\(greyed out\b/.test(c.rest) && CLOSES_WINDOW.test(shownName(c)),
  );
  return found.find((c) => CANCELS.test(shownName(c))) ?? found[0];
}

/** What cancelPopup did: the screen after it, and how the popup went; `stuck` instead says why it is still open. */
interface Cancelled {
  screen: ParsedScreen;
  how?: string;
  stuck?: string;
}

/** What is in front, to tell the popup left open from the next one SAP shows (VA02's two Information popups): its window, title and controls. */
function front(s: ParsedScreen): string {
  const top = popupOf(s);
  if (!top) return "";
  return JSON.stringify([s.windows.length, top.id, top.title, s.controls.filter((c) => c.window === top.id).map((c) => [c.id, c.type, c.rest])]);
}

/**
 * SAP GUI and Web GUI, the way out of the popup in front at a reset or a replay start: key 12 (Cancel). Where SAP refuses
 * the key (SAP GUI, in a popup that has it off, as the ALV "Details" popup: "The virtual key is not enabled") or the popup
 * stays as it was, its button that only closes it (closingButton), never one that answers. Where key 12 was taken and
 * another popup is in front, or one just like it, the caller goes on with that one (`how` is then "cancelled it (key 12)").
 * Each action goes through `send`, the guard: a refusal of the guard, or an error of the button, is thrown.
 */
export async function cancelPopup(screen: ParsedScreen, send: (a: NormalizedAction) => Promise<unknown>, read: () => Promise<ParsedScreen>): Promise<Cancelled> {
  const pop = popupOf(screen);
  if (!pop) return { screen };
  const was = front(screen);
  let refused = false;
  try {
    await send(normalizeAction({ do: "key", key: 12 }));
  } catch (e) {
    // SAP did not take the key. A refusal of the guard is no such answer, nor a key not sent (the screen moved).
    if (!(e instanceof ActionError) || e instanceof NotRun) throw e;
    refused = true;
  }
  let now = await read();
  // Gone, or another popup in front (the next one SAP shows): the caller goes on with what is there.
  if (front(now) !== was) return { screen: now, how: refused ? "SAP refused key 12, and the popup changed" : "cancelled it (key 12)" };
  const why = refused ? "key 12 is off there" : "key 12 left it open";
  const button = closingButton(now, pop.id);
  if (!button) {
    // Key 12 taken, and a popup just like it in front: it may be the next one (two Information popups in a row). The
    // caller sends key 12 again, up to its limit, then names the popup.
    if (!refused) return { screen: now, how: "cancelled it (key 12)" };
    const names = now.controls.filter((c) => c.window === pop.id && c.type === "button").map((c) => shownName(c) || c.id);
    const list = names.length ? ` (its buttons: ${names.join(", ")})` : "";
    return { screen: now, stuck: asks(now, pop.id) ? `${why}, and it asks something: none of its buttons is pressed for you${list}` : `${why}, and it has no Cancel, Close or Close window button${list}` };
  }
  await send(pressOf(button));
  now = await read();
  if (front(now) === was) return { screen: now, stuck: `${why}, and its button ${shownName(button)} left it open` };
  return { screen: now, how: `${why}: pressed ${shownName(button)}` };
}

/**
 * The popup a recorded step confirms, if that is what it does: by its
 * Continue button (wnd[1]/tbar[0]/btn[0]). On the DIAG method, whose ids do
 * not name the window, only a popup the recorder saw as a plain message
 * (`step.on.message`: text and a Continue, no question) confirmed by Enter
 * or a press, in a step not rated a write. The answer to a question (Yes,
 * Save, any button of a popup that asks) is never one: a replay that skips
 * it would pass without the write.
 */
export function confirming(step: Step, diag = false): string | undefined {
  const a = step.action;
  if (a?.do === "press") {
    const m = /^(wnd\[[1-9]\])\/tbar\[0\]\/btn\[0\]$/.exec(step.target?.id ?? String(a.id ?? ""));
    if (m) return m[1];
  }
  const popup = step.on?.popup;
  if (!diag || !popup || !a || !step.on?.message || step.risk === "commit") return undefined;
  if (a.do === "press" || (a.do === "key" && vkeyNumber(a.key ?? a.value) === 0)) return popup;
  return undefined;
}

/** At most this many unrecorded windows are answered after one step (VA02 shows two Information popups in a row). */
export const MAX_DETOURS = 5;
