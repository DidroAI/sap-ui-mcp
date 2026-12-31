/**
 * What a popup asks, and what the button pressed answers: whether to save, post or delete (commitQuestion), to log off
 * (logoffQuestion, logoffAnswer), to throw unsaved input away (discardQuestion), to display only (opensLockedData,
 * asksOnlyToDisplay), and whether a button declines (declines). One rule for SAP GUI, Web GUI and DIAG: each surface
 * collects the popup's facts (PopupFacts) and rates its action by the answer.
 *
 * Web Dynpro shares the log-off question and its answers. Its other popups have rules of their own (a popup that only
 * informs, FPM's ids), and its Close may name more parts of a page (guard/closes-view.ts). A Fiori dialog is read as
 * sentences with the labels of its buttons among them (surfaces/fiori/risk.ts logoffDialog, asks), which is another
 * question than a popup's lines: it shares the words only (guard/words.ts).
 */
import { yesText } from "./assess-helpers.js";
import { leavesSap, safeTexts, withoutShortcut } from "./safe-text.js";
import { actWord, asksLogoff, asksToDisplay, commitBesides, commitWord, discardsInput, dropsSave, locksDisplayOnly, quitsEditing, safeWord, spaced as clean } from "./words.js";

/**
 * A text of a popup's body, and what it is. In doubt: `other`.
 * - `text`: what the popup says, its labels and read-only lines. Only these, the title and the viewer can make a question harmless.
 * - `other`: a field, its value, a group's title. It can make the popup ask to write, never harmless.
 * - `name`, `value`: a field's name and its value, where the surface tells them from a line of text (Web GUI's
 *   `Label = "value"`). A name says what to fill in ("Billing block" in ALV's filter values): it asks to write only where
 *   it ends in "?". A value asks nothing. Neither makes a question harmless.
 * - `choice`: the label of a checkbox or radio button: it asks nothing (MM03's "Create views selected").
 */
export interface PopupLine {
  text: string;
  is: "text" | "other" | "name" | "value" | "choice";
}

/** What a surface read of the popup in front. */
export interface PopupFacts {
  title: string;
  /**
   * The main window's title, on a surface where a popup titled like it asks nothing by its title: it carries the
   * transaction's name ("Customer Create: Initial Screen" over XD01).
   */
  screenTitle?: string;
  /** The texts of its body but its buttons, in the screen's order: a phrase can run from one into the next. */
  body: readonly PopupLine[];
  /** The lines of an HTML viewer in it (POPUP_TO_CONFIRM writes its question there). Help where nothing answers. */
  viewer?: readonly string[];
  /** Buttons in its body answer it (Yes, No). A popup whose only buttons sit in its toolbar is a dialog. */
  answers: boolean;
  /** It shows a list or a grid: no question to discard. With no answers it is a value help's hit list: its entries ask nothing. */
  list?: boolean;
  /**
   * Every title may ask: a hit list's ("Billing block"), and one that is the main window's too. DIAG rates them so; the
   * other surfaces read such a popup's buttons and rows by their own names, and refused reads there.
   */
  titleAsks?: boolean;
  /** A value help's search criteria: its texts name what to search by ("Deletion flag"). */
  criteria?: boolean;
  /** It offers Save, not greyed out. */
  saves?: boolean;
  /**
   * Only "data will be lost" is a question to discard; "Exit editing?" is not, and a title that cancels ("Cancel
   * Entry") asks to cancel a document. DIAG: it does not read an HTML viewer, so what else the popup says is not known.
   */
  lossOnly?: boolean;
  /** Its `text` lines are never fields, so "Data will be" / "lost." is one sentence. SAP GUI's may be fields: each line alone. */
  wraps?: boolean;
}

/**
 * A cell of the IMG's "Select Activity" popup (SAPLDSYH, SIMG/SPRO): it names an activity and asks nothing. A surface
 * leaves these cells out of a popup's facts.
 */
export const IMG_ACTIVITY_CELL = /\/usr\/tblSAPLDSYHTCODES\/txtI_TSTCT-TTEXT\[\d+,\d+\]$/;

/** The button or key pressed. */
export interface PopupAnswer {
  language: string | undefined;
  /** Its text and its tooltip. */
  texts: readonly (string | undefined)[];
  /** The function key it is bound to, by its id or its label. */
  key?: number | undefined;
}

const join = (lines: readonly string[]) => clean(lines.filter(Boolean).join(" ")).replace(/\s+/g, " ");
const viewerOf = (p: PopupFacts) => (p.answers ? (p.viewer ?? []) : []);
const linesOf = (p: PopupFacts, ...kinds: PopupLine["is"][]) => p.body.filter((l) => kinds.includes(l.is)).map((l) => l.text);
/**
 * A popup's lines as one text, with `head` before: in the screen's order, without its fields, and with its fields last.
 * Each is read, as a field between two lines can break a phrase, or end in the "not" that takes the next line's write away.
 */
const together = (head: string, body: readonly PopupLine[], viewer: readonly string[]) => {
  const texts = body.filter((l) => l.is === "text");
  const rest = body.filter((l) => l.is !== "text");
  return [body, texts, [...texts, ...rest]].map((lines) => join([head, ...lines.map((l) => l.text), ...viewer]));
};
/** The popup's question as a refusal quotes it: only its `text` lines, as the others may hold the values of fields. */
const quoted = (p: PopupFacts, title = p.title) => join([title, ...linesOf(p, "text"), ...viewerOf(p)]);

/** A value help's hit list in a popup: a list or a grid, and no button in its body. */
export const hitList = (p: Pick<PopupFacts, "list" | "answers">): boolean => !!p.list && !p.answers;

/** The popup's question, when it asks whether to save, post, delete... */
export function commitQuestion(p: PopupFacts): string | undefined {
  if (p.criteria) return undefined;
  if (hitList(p) && !p.titleAsks) return undefined;
  const own = p.titleAsks || clean(p.title) !== clean(p.screenTitle);
  const title = own ? clean(p.title) : "";
  const asking = p.body.filter((l) => l.is === "text" || l.is === "other" || (l.is === "name" && /\?$/.test(clean(l.text))));
  const readings = [...together(title, asking, p.viewer ?? []), ...asking.filter((l) => l.is !== "text").map((l) => l.text)];
  // The title alone can ask ("Save Data"). Otherwise a question is text with answer buttons in the popup's body.
  const byTitle = commitWord(title);
  const means = [byTitle, ...readings.map((r) => commitWord(r))].filter((m) => m !== undefined);
  if (!byTitle && !(p.answers && means.length)) return undefined;
  // "Cancel Customer / Data will be lost. Do you want to cancel processing?", "Cancel Entry / Exit editing?": "cancel"
  // reads as "cancel a document" (a reversal), but there it means "stop editing", and Yes discards the input. Another
  // commit word in it (save, post) still makes it a commit question.
  if (!p.lossOnly && means.every((m) => m === "cancel a document") && (discardsInput(says(p)) || quits(p))) return undefined;
  return byTitle ? title : quoted(p, title) || readings[0];
}

/** What the popup says, as one text: SAP wraps a sentence over lines. */
const says = (p: PopupFacts) => join([p.title, ...linesOf(p, "text"), ...(p.viewer ?? [])]);
/** Does it ask to leave editing without saving, and nothing else, by what it says and with every other text in it? */
const quits = (p: PopupFacts) => together(p.title, p.body.filter((l) => l.is !== "choice"), p.viewer ?? []).every((t) => quitsEditing(t));

/**
 * Does the popup ask only whether to throw unsaved input away ("Data will be lost")? Each answer in its body discards
 * the input or goes back to it: none writes. The loss is said in one line, in the lines of an HTML viewer together, or
 * over the popup's lines where they are known to be text (`wraps`).
 */
export function discardQuestion(p: PopupFacts): boolean {
  if (!p.answers || p.list || commitQuestion(p) || logoffQuestion(p)) return false;
  return discardsInput(p.title, ...linesOf(p, "text"), join(p.viewer ?? []), p.wraps ? says(p) : undefined) || (!p.lossOnly && quits(p));
}

/**
 * A popup that asks to log off; `also` is what else its Yes does ("Save the changes before you log off?"), and
 * `alsoUnsaved` what is left of that once nothing is saved ("Save the changes and post document 4711 ...": post).
 */
export interface LogoffQuestion {
  text: string;
  also?: string;
  alsoUnsaved?: string;
}

/** What may ask to log off: each line but the choices and the values, and all of them together, with the title and without. */
const logoffTexts = (p: PopupFacts) => {
  const body = p.body.filter((l) => l.is !== "choice" && l.is !== "value");
  return { lines: [...body.map((l) => l.text), ...viewerOf(p)], whole: together("", body, viewerOf(p)), titled: together(p.title, body, viewerOf(p)) };
};

/** Does the popup ask whether to log off: SAP's "Log Off" popup, or a question that says so under any title ("Confirm")? */
export function logoffQuestion(p: PopupFacts): LogoffQuestion | undefined {
  // SAP wraps its text over lines: each line alone, and all of them, with the title and without.
  const { lines, whole, titled } = logoffTexts(p);
  if (!asksLogoff(p.title, ...lines, ...whole, ...titled)) return undefined;
  return { text: quoted(p), ...logoffAlso(p) };
}

/** What Yes to a log-off popup does besides. "Confirm" as the title only asks; in the body it may confirm a document. */
export function logoffAlso(p: PopupFacts): Pick<LogoffQuestion, "also" | "alsoUnsaved"> {
  const { lines, whole, titled } = logoffTexts(p);
  const besides = (...skip: string[]) => commitBesides(["log off", "confirm", ...skip], p.title) ?? commitBesides(["log off", ...skip], ...lines, ...whole) ?? commitBesides(["log off", "confirm", ...skip], ...titled);
  const also = besides();
  if (!also) return {};
  // `also` is the first write the texts name: a save may stand before another one, or after it.
  const alsoUnsaved = besides("save") ?? (also === "save" ? undefined : also);
  return { also, ...(alsoUnsaved ? { alsoUnsaved } : {}) };
}

/**
 * What an answer does to a log-off question: undefined when it only leaves the popup (No, Cancel, Back), else it ends
 * the logon, and `writes` is what it does besides (refused under every policy: assess-helpers.ts ending). No, "Don't
 * Save" or "Discard" to "Save the changes before you log off?" logs off too, without saving. "Confirm" only answers.
 * An answer whose words do more than a safe word ("Close Period") may write too; one that names SAP or the session as
 * what it leaves ("Exit SAP", "Close Session") only logs off. `saves`: what its key or function code writes, whatever
 * its words.
 */
export function logoffAnswer(off: LogoffQuestion, { language, texts }: Omit<PopupAnswer, "key">, declined: Declined | undefined, saves?: string): { writes?: string } | undefined {
  const own = commitBesides(["log off", "confirm"], ...texts) ?? saves;
  const drops = texts.some(dropsSave);
  const ends = texts.some(leavesSap);
  if (declined && !ends && !((drops || declined === "no") && off.also)) return undefined;
  const more = typeof safeTexts(language, ...texts.filter((t) => !leavesSap(t))) === "string" ? "do more than answer" : undefined;
  // No declines all of it. "Don't Save" drops the save, not a document the popup also asks to cancel or post.
  const asked = declined === "no" ? undefined : drops ? off.alsoUnsaved : off.also;
  const writes = own ?? more ?? asked;
  return writes ? { writes } : {};
}

/** How a button declines: it says No; it leaves the popup (Cancel, Back, Exit); it only shows more (Help, Display). */
export type Declined = "no" | "leaves" | "shows";

/** The keys of Back, Cancel and Exit: they leave a popup without an answer. */
export const leavesPopup = (key: number | undefined): boolean => key === 3 || key === 12 || key === 15;

/**
 * Does a button of a popup decline what the popup asks? By its key (Cancel, Back, Exit), or by its text where nothing
 * in it does more ("Close Period", "Print Details": guard/safe-text.ts safeTexts).
 */
export function declines(a: PopupAnswer): Declined | undefined {
  const means = safeWord(a.language, ...a.texts.map(withoutShortcut));
  const byKey = leavesPopup(a.key);
  if (!byKey && safeTexts(a.language, ...a.texts) !== true) return undefined;
  if (means === "no") return "no";
  if (byKey || means === "cancel" || means === "back" || means === "exit") return "leaves";
  return means === "help" || means === "display" ? "shows" : undefined;
}

/** Does the button say Yes, and nothing else, by its text and its tooltip? */
function saysYes(a: PopupAnswer): boolean {
  const said = a.texts.map((t) => withoutShortcut(t).trim()).filter(Boolean);
  return said.length > 0 && said.every((t) => yesText().test(t));
}

/** Is the popup's question harmless: by what the popup says, and still with every other text in it? */
const harmless = (p: PopupFacts, asks: (text: string) => boolean) => {
  const lines = [...linesOf(p, "text"), ...(p.viewer ?? [])];
  return asks(join(lines)) && asks(join([...lines, ...linesOf(p, "choice", "other", "name", "value")]));
};

/**
 * Yes to a popup that says another session locked the data, so it can be displayed only, and asks only whether to
 * display it (guard/words.ts locksDisplayOnly: view maintenance's "Locked Data"). Yes opens the data in display mode,
 * whatever the screen behind. The popup's title names nothing that writes or acts, and it offers no Save.
 */
export function opensLockedData(p: PopupFacts, a: PopupAnswer): boolean {
  return saysYes(a) && !p.saves && !commitWord(p.title) && !actWord(p.title) && harmless(p, (t) => locksDisplayOnly(a.language, t));
}

/** Yes to a popup whose only question asks to display something (guard/words.ts asksToDisplay) and that offers no Save. */
export function asksOnlyToDisplay(p: PopupFacts, a: PopupAnswer): boolean {
  return saysYes(a) && !p.saves && harmless(p, (t) => asksToDisplay(a.language, `${p.title} ${t}`));
}
