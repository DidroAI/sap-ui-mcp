/**
 * Is an action a read, a navigation or a commit (a write to the database)?
 *
 * SAP GUI does not say what a button will do, so the rule fails closed: a
 * button, a menu entry, a function key or a function code is a commit unless
 * it is known to be safe. "Known safe" is one of:
 * - its id: a toolbar button `btn[N]` is bound to function key N, and Enter,
 *   F1 to F4, F12, Shift+F3, find and paging never write (SAFE_VKEYS); F8
 *   (Execute) only where its words say no more than Execute, and with no
 *   words only on a selection screen (ownKeyDecides);
 * - its function code (SAFE_CODES: Back, Exit, and the standard functions of
 *   ALV lists such as sort, filter, find, details);
 * - its text or tooltip, when the session's logon language is covered by the
 *   word table (SAFE_WORDS: Display, Find, Refresh, Next...) and nothing in
 *   it does more (core/safe-text.ts: "Print Overview", "Close Order").
 * A text that holds a commit word (COMMIT_WORDS: Save, Post, Delete...) is a
 * commit even when the rest of it is safe. A popup that asks whether to
 * save, post, delete... makes every answer but No and Cancel a commit; one
 * that asks to log off, under any title, makes them log off. Saving and
 * logging off in one action is refused (ending). A toolbar menu's entry is
 * judged by its own code or words, never by its button's.
 * A double-click reaches SAP as F2, so it is a commit where F2 is (sendsF2).
 * The same popup rules as Web GUI's (webgui/assess.ts): the Enter button of a
 * message popup only acknowledges it ("Confirm"); a "data will be lost"
 * question is not a commit question; logging off is flagged `closes`; on a
 * screen that only displays, the transaction's own buttons navigate, and so
 * does a popup's button that repeats one of them (isDisplayScreen).
 *
 * The tables are in core/words.ts, shared with the other surfaces.
 */
import { buttonKey, closes, commit, editingScreen, savesVariant, SCREEN_CODE, UNCLASSIFIED, ending, namesExecute, notSafe, outweighed, sapName, withEditing, yesText } from "../core/assess-helpers.js";
import { ActionError, type Action, type Assessment } from "../core/types.js";
import { codeRun, type Invoked } from "../core/code-runner.js";
import { addressSearch } from "../core/value-help.js";
import { codeDecides, keyActs, labelKey, onlyEnterNames, ownKeyDecides, SELECTION_SCREEN_ID, safeTexts, switchesMode, withoutShortcut } from "../core/safe-text.js";
import { actWord, alvTotals, asksLogoff, locksDisplayOnly, withoutReleaseSettings, bareTcode, cancelEntryTitle, changeTitle, CLOSES_SESSIONS, displayPopupTitle, displayTitle, documentKey, opensObject, visible, commitBesides, commitCode, commitWord, screenCommitWord, continuesOrConfirms, masterViewButton, quitsEditing, debuggerCommand, debuggerCommandRefusal, deletesLines, discardsInput, displayScreen, draftDocument, draftEdit, itemViewButton, endsLogon, layoutMenu, MENU_PROGRAMS, monitorButton, okcodeKind, screenFunctionCode, outputListEdit, optionDialog, removesViewCriterion, SAFE_VKEYS, safeCode, safeWord, SAVE_VKEYS, searchButton, selectButton, showsOnly, statusField, transactionButton, updateRunReason, viewDialog } from "../core/words.js";
import type { Control, Screen } from "./facts.js";
import { noSuchKey, vkeyNumber } from "./keys.js";
import { closestIds, closestText, endsWithId, isTableCell, lastSegment, parentId } from "../core/ids.js";
import { allControls, controlLabels } from "./resolve.js";
import { cellHint, cellParts, gridColumn, gridColumnList } from "./table.js";

export { commitCode, commitWord } from "../core/words.js";

/** Types that hold input or show something: acting on one changes unsaved input at most. */
const INERT_TYPES = new Set([
  "GuiTextField",
  "GuiCTextField",
  "GuiPasswordField",
  "GuiLabel",
  "GuiCheckBox",
  "GuiRadioButton",
  "GuiComboBox",
  "GuiTab",
  "GuiBox",
  "GuiTableControl",
  "GuiStatusbar",
  "GuiStatusPane",
  "GuiOkCodeField",
]);
const BUTTON_TYPES = new Set(["GuiButton"]);

/** One space, and read as the word tables read it (core/words.ts visible: no invisible characters, fullwidth letters folded). */
const clean = (s: string | undefined) => visible(s).replace(/\s+/g, " ").trim();
/** A search button's label without its key ("Start   (F8)") and without "Start" alone, which there only starts the search. */
const searchLabel = (s: string | undefined) => clean(s).replace(/\([^()]*\)\s*$/, "").trim().replace(/^start$/i, "");
const shown = (c: Control) => [c.text, c.tip].map(clean).find(Boolean) ?? c.id;
const short = (s: string) => (s.length > 90 ? `${s.slice(0, 87)}...` : s);
const INPUT_TYPES = new Set(["GuiTextField", "GuiCTextField", "GuiPasswordField", "GuiComboBox", "GuiCheckBox", "GuiRadioButton", "GuiTableControl"]);

/**
 * What a text that logs off does besides: "Save and Log Off" saves too. Its log-off words are taken out and the rest is
 * read for a commit word, in every reading of SAP's "&" mnemonic ("Log &Off", "Sign-Off" stay log-offs). In a popup's
 * question `confirm` only asks for the answer ("Confirm" / "Do you want to log off?").
 */
function besidesLogoff(question: boolean, ...texts: (string | undefined)[]): string | undefined {
  return commitBesides(question ? ["log off", "confirm"] : ["log off"], ...texts);
}

/**
 * The function key a button's tooltip or text names at its end: "Cancel   (F12)" -> 12, "Save   (Ctrl+S)" -> 11,
 * "Anzeigen Strg+S" -> 11 (core/safe-text.ts labelKey, the parser that takes the key off the words). Both are read:
 * a Save key in either wins.
 */
function tooltipKey(b: Control): number | undefined {
  const keys = [b.tip, b.text].map((t) => vkeyNumber(labelKey(t)));
  return keys.find((k) => k !== undefined && SAVE_VKEYS.has(k)) ?? keys.find((k) => k !== undefined);
}


/** A value help's hit list in a popup: list lines or a grid, and no button of its own in its body. */
function hitList(w: Screen["windows"][number]): boolean {
  const usrButton = w.controls.some((c) => c.type === "GuiButton" && c.id.includes("/usr/"));
  return !usrButton && w.controls.some((c) => /\/lbl\[\d+,\d+\]$/.test(c.id) || (c.type === "GuiShell" && c.sub === "GridView"));
}

/**
 * Where Enter's own names (Copy, Adopt) are only Enter: a popup that is a list's view dialog, a hit list, the choice of a
 * selection option, a popup whose title says it displays (SE09's "Display..." takes the request to display: core/words.ts
 * displayPopupTitle), or the address search a value help opened (valueHelpAddressSearch).
 */
function enterNamesHold(screen: Screen, win: string): boolean {
  const w = screen.windows.find((x) => x.id === win);
  return !!w && w.id !== "wnd[0]" && (viewDialog(screen.language, w.title) || optionDialog(screen.language, w.title) || hitList(w) || displayPopupTitle(screen.language, w.title) || valueHelpAddressSearch(screen, w));
}

/**
 * The address search a value help opened before its hit list (core/value-help.ts, SAP-208): the active popup, opened by
 * F4 (the driver's trail: `valueHelpPopup`), a title that searches, only address search fields as its input (a text field
 * that takes no input is a label) and no button in its body. Its Enter runs the search.
 */
function valueHelpAddressSearch(screen: Screen, w: Screen["windows"][number]): boolean {
  if (!screen.valueHelpPopup || w.id !== screen.activeWindow) return false;
  const body = w.controls.filter((c) => c.id.startsWith(`${w.id}/usr/`));
  if (body.some((c) => c.type === "GuiButton" || c.type === "GuiShell" || c.type === "GuiTableControl" || c.type === "GuiCustomControl" || c.type === "GuiContainerShell" || c.type === "GuiTextedit")) return false;
  const inputs = body.filter((c) => INPUT_TYPES.has(c.type) && !((c.type === "GuiTextField" || c.type === "GuiCTextField") && c.changeable === false));
  return addressSearch(screen.language, w.title, inputs.map((c) => c.name));
}

/**
 * A button in the body of the active popup of a screen that only displays: the popup's title says it displays
 * (displayPopupTitle), the main window's title says so too (displayTitle), and neither offers Save. XD03's and VD03's
 * initial popup ("Customer Display: Initial Screen") lists sales areas with "All sales areas..." and "Customer's sales
 * areas...". The main window's toolbar is often not read under a popup, and without it a missing Save proves nothing:
 * a transaction that displays whatever its title (DISPLAY_TCODES: ME23N, which switches to change in place) counts
 * only where the system toolbar was read (displayScreen). A Save that was read counts. Its own toolbar (Create,
 * Change) is not the body: judged by its words.
 */
function displayPopupButton(screen: Screen, b: Control): boolean {
  const win = /^(wnd\[[1-9]\d*\])\/usr\//.exec(b.id)?.[1];
  if (!win || win !== screen.activeWindow || b.id.includes("/shell") || actWord(b.text, b.tip)) return false;
  const w = screen.windows.find((x) => x.id === win);
  const main = screen.windows.find((x) => x.id === "wnd[0]");
  if (!w || !main || !displayPopupTitle(screen.language, w.title)) return false;
  const systemBar = main.controls.some((c) => c.type === "GuiButton" && /^wnd\[0\]\/tbar\[0\]\/btn\[\d+\]$/.test(c.id));
  if (!displayTitle(screen.language, main.title) && !(systemBar && displayScreen(screen.language, main.title, screen.transaction))) return false;
  return ![main, w].some((x) =>
    x.controls.some((c) => {
      if (c.type !== "GuiButton" || c.changeable === false) return false;
      const key = buttonKey(c.id) ?? tooltipKey(c);
      return key !== undefined && SAVE_VKEYS.has(key);
    }),
  );
}

/**
 * A value help's "Restrict Value Range" (F4's search criteria): the value help's program (SAPLSDH4) as the active one, its
 * "Maximum No. of Hits" field (DDSHF4CTRL-MAXRECORDS) or one of its subscreens. Its body lists the search help's fields ("Deletion flag") and tabs, each
 * with a "Multiple selection" button: they name what to search by, they ask nothing.
 */
function valueHelpCriteria(screen: Screen, w: Screen["windows"][number]): boolean {
  return screen.program === "SAPLSDH4" || w.controls.some((c) => c.name === "DDSHF4CTRL-MAXRECORDS" || c.id.includes(":SAPLSDH4:"));
}

/**
 * The IMG's "Select Activity" popup (SAPLDSYH, SIMG/SPRO, where one node has several activities): a table of activity
 * names (I_TSTCT-TTEXT, the texts of their transactions). Its cells name activities, they ask nothing; Choose (F2, a
 * double-click, Enter) starts the activity of a row, in its own transaction, where the guard judges again (release
 * check 0.8.2: "Release Strategies" was refused for the word "Release" in its rows). The cells of the active popup.
 */
const IMG_ACTIVITY_CELL = /\/usr\/tblSAPLDSYHTCODES\/txtI_TSTCT-TTEXT\[\d+,\d+\]$/;
const imgActivityCells = (screen: Screen): Control[] => screen.windows.find((x) => x.id === screen.activeWindow && x.id !== "wnd[0]")?.controls.filter((c) => IMG_ACTIVITY_CELL.test(c.id)) ?? [];

/**
 * Choosing an IMG activity (imgActivityCells): judged by the names of the rows it may start, the row double-clicked, or
 * every row where the row is not known (Choose, Enter). A name that writes ("Release Purchase Orders", "Delete
 * Transaction Data") is refused, as the popup's question was before; a release procedure's setting ("Release
 * Strategies": withoutReleaseSettings) is no release. Act words ("Assign...", "Copy Control", "Workflow", "Output") do
 * not refuse: the activity starts in its own transaction, where each action is judged again. Undefined where the
 * active popup is no such list.
 */
function imgActivityChoice(screen: Screen, how: string, chosen?: Control): Assessment | undefined {
  const cells = imgActivityCells(screen);
  if (!cells.length || (chosen && !cells.includes(chosen))) return undefined;
  for (const c of chosen ? [chosen] : cells) {
    const name = clean(c.text);
    if (!name || !commitWord(withoutReleaseSettings(name))) continue;
    // With no row known (Choose, Enter), the cursor may be on any row: say so, do not name this one as the choice.
    return commit(chosen ? `${how} chooses the IMG activity "${short(name)}"` : `${how} may choose the IMG activity "${short(name)}": the cursor's row is not known`);
  }
  return { risk: "navigate", reason: `${how} starts ${chosen ? `the IMG activity "${short(clean(chosen.text))}"` : "an IMG activity"}, in its own transaction, where each action is judged again` };
}

/** The question of the active popup, when it asks whether to save, post, delete... */
export function commitQuestion(screen: Screen): string | undefined {
  const w = screen.windows.find((x) => x.id === screen.activeWindow);
  if (!w || w.id === "wnd[0]") return undefined;
  // A value-help hit list (list lines or a grid, no button of its own) is not a question, whatever its entries say.
  if (hitList(w)) return undefined;
  // Nor are a value help's search criteria, whatever its fields are called.
  if (valueHelpCriteria(screen, w)) return undefined;
  const usrButton = w.controls.some((c) => c.type === "GuiButton" && c.id.includes("/usr/"));
  // The title alone can ask ("Save Data"). Otherwise a question is text with answer buttons in the popup body
  // (Yes / No of POPUP_TO_CONFIRM): a popup whose only buttons sit in its toolbar is a dialog, and a checkbox
  // such as MM03's "Create views selected" asks nothing.
  // A dialog that only changes how a list looks (Change Layout, Filter, Sort: viewDialog) lists the list's columns in
  // its tables ("Reverse Clearing", "Payment block" in FBL5N's field list): those cells name columns, they ask nothing.
  const view = viewDialog(screen.language, w.title);
  // The IMG's Select Activity popup lists activity names (imgActivityCells): judged when one is chosen (imgActivityChoice).
  const texts = w.controls.filter((c) => c.type !== "GuiButton" && c.type !== "GuiCheckBox" && c.type !== "GuiRadioButton" && c.id !== w.id && !(view && isTableCell(c.id)) && !IMG_ACTIVITY_CELL.test(c.id)).map((c) => clean(c.text));
  // A popup titled like the main window carries the transaction's name, not a question.
  const own = clean(w.title) !== clean(screen.windows.find((x) => x.id === "wnd[0]")?.title);
  const question = [own ? w.title : "", ...texts].filter(Boolean).join(" ").replace(/\s+/g, " ");
  const asked = own && commitWord(clean(w.title)) ? clean(w.title) : usrButton && commitWord(question) ? question : undefined;
  if (!asked) return undefined;
  // "Cancel Customer / Data will be lost": "cancel" there means "stop editing", and Yes discards input.
  if (commitWord(asked) === "cancel a document" && commitWord(question) === "cancel a document" && (discardsInput(question) || quitsEditing(question))) return undefined;
  return asked;
}

/**
 * SAP GUI's "Cancel Entry" popup (POPUP_TO_CONFIRM over SM30's work area, OVA2) whose question sits in an HTML viewer
 * that SAP GUI scripting does not read (SAP-191): on Web GUI it reads "Exit editing?", and Yes leaves the entry without
 * saving (quitsEditing). Here what Yes answers is not known, so it stays refused, but the refusal says the way out
 * that does the same without Yes. Only with the viewer empty and nothing else in the popup that names a document, a
 * write or an act.
 */
function unreadCancelEntry(screen: Screen): boolean {
  const w = screen.windows.find((x) => x.id === screen.activeWindow);
  if (!w || w.id === "wnd[0]" || !cancelEntryTitle(w.title)) return false;
  const viewers = w.controls.filter((c) => c.type === "GuiShell" && c.sub === "HTMLViewer");
  if (!viewers.length || viewers.some((c) => clean(c.text))) return false;
  const rest = w.controls.filter((c) => c.type !== "GuiButton" && c.type !== "GuiShell" && c.id !== w.id).map((c) => clean(c.text)).join(" ");
  return !/\p{N}{3,}/u.test(rest) && !commitWord(rest) && !actWord(rest);
}

/**
 * Yes in the body of the active popup that says another session locked the data, so it can be displayed only, and asks
 * only whether to display it (core/words.ts locksDisplayOnly: view maintenance's "Locked Data"), as Web GUI's rule. Only
 * where the question was read: SAP GUI scripting does not read the HTML viewer POPUP_TO_CONFIRM may write it in, and an
 * unread question stays refused. The popup's title names nothing that writes or acts, and it offers no Save.
 */
function lockedDataYes(screen: Screen, b: Control): boolean {
  const w = screen.windows.find((x) => x.id === screen.activeWindow);
  if (!w || w.id === "wnd[0]" || !b.id.startsWith(`${w.id}/usr/`) || commitWord(w.title) || actWord(w.title)) return false;
  if (!yesText().test(withoutShortcut(b.text).trim() || withoutShortcut(b.tip).trim())) return false;
  const says = w.controls.filter((c) => c.id !== w.id && c.type !== "GuiButton").map((c) => clean(c.text)).join(" ");
  if (!locksDisplayOnly(screen.language, says)) return false;
  return !w.controls.some((c) => {
    if (c.type !== "GuiButton" || c.changeable === false) return false;
    const key = buttonKey(c.id) ?? tooltipKey(c);
    return key !== undefined && SAVE_VKEYS.has(key);
  });
}

/** The refusal of Yes (or Enter) on an unread "Cancel Entry" popup: what it is known to ask, and the way out without it. */
function cancelEntryRefusal(screen: Screen, what: string): string {
  const leave = `/n${screen.transaction ?? ""}`;
  return `${what} was not sent: the popup's question is in an HTML viewer that SAP GUI scripting cannot read, so what it answers is not known. In view maintenance (SM30) this popup asks "Exit editing?", and Yes leaves the entry without saving. To leave without saving: press No (or F12) to close the popup, then {"do":"okcode","value":"${leave}"}. To keep editing: press No.`;
}

/**
 * The active popup asks whether to log off: SAP's "Log Off" popup, or a question that says so under any title
 * ("Confirm"), answered by buttons in its body or by its keys only. `also` is what else its Yes does ("Save the
 * changes before you log off?").
 */
function logoffQuestion(screen: Screen): { text: string; also?: string } | undefined {
  const w = screen.windows.find((x) => x.id === screen.activeWindow);
  if (!w || w.id === "wnd[0]") return undefined;
  const lines = [w.title, ...w.controls.filter((c) => c.type !== "GuiButton" && c.type !== "GuiCheckBox" && c.type !== "GuiRadioButton" && c.id !== w.id).map((c) => c.text)];
  if (!asksLogoff(...lines, lines.join(" "))) return undefined;
  const also = besidesLogoff(true, ...lines);
  return { text: clean(lines.join(" ")), ...(also ? { also } : {}) };
}

/** The active popup asks only whether to throw unsaved input away ("Data will be lost"): no answer writes. */
function discardQuestion(screen: Screen): boolean {
  const w = screen.windows.find((x) => x.id === screen.activeWindow);
  if (!w || w.id === "wnd[0]" || commitQuestion(screen) || logoffQuestion(screen)) return false;
  if (!w.controls.some((c) => c.type === "GuiButton" && c.id.includes("/usr/"))) return false;
  const lines = [w.title, ...w.controls.filter((c) => c.type === "GuiLabel" || c.type === "GuiTextField").map((c) => clean(c.text))];
  return discardsInput(...lines) || quitsEditing(...lines);
}

/**
 * A message popup (error, warning, information): message lines, no input
 * field, no button in its body, no commit word. Its Enter button (btn[0])
 * only acknowledges the message, also when it says "Confirm".
 */
function isMessagePopup(screen: Screen, windowId: string): boolean {
  const w = screen.windows.find((x) => x.id === windowId);
  if (!w || w.id === "wnd[0]") return false;
  // Message lines are read-only text fields or labels; an input field, a grid or a tree, or an answer button in the body is a dialog.
  const input = (c: Control) => c.type === "GuiShell" || (INPUT_TYPES.has(c.type) && c.changeable !== false) || (c.type === "GuiButton" && c.id.includes("/usr/"));
  if (w.controls.some(input)) return false;
  const lines = w.controls.filter((c) => c.type === "GuiLabel" || c.type === "GuiTextField").map((c) => clean(c.text)).filter(Boolean);
  return lines.length > 0 && !screenCommitWord(clean(w.title), ...lines);
}

/** Does this button of a popup decline what the popup asks? Cancel by its key, or No, Cancel, Back... by its text. */
function declines(screen: Screen, b: Control): boolean {
  // Cancel, Back or Exit, by the button's id or by the key its tooltip names ("Cancel   (F12)").
  const key = buttonKey(b.id) ?? tooltipKey(b);
  if (key === 12 || key === 3 || key === 15) return true;
  const means = safeWord(screen.language, withoutShortcut(b.text), withoutShortcut(b.tip));
  // "Close Period" or "Print Details" on a popup do more than decline (safeTexts).
  return (means === "no" || means === "cancel" || means === "back" || means === "exit" || means === "help" || means === "display") && safeTexts(screen.language, b.text, b.tip) === true;
}

/**
 * A screen that only displays an object, as Web GUI's rule (webgui/assess.ts
 * isDisplayScreen): the main window's title says so ("Display Material
 * (Initial Screen)", "Material anzeigen") in a covered language, or the
 * transaction is one that displays (DISPLAY_TCODES: ME23N titles its screen
 * after the order), and Save is not on offer. SAP GUI keeps the Save icon in the system toolbar of every
 * screen and greys it out where nothing can be saved: greyed out is
 * `changeable: false`. A button of the transaction then moves to another
 * view of the object or to another transaction, where the guard judges again.
 */
function isDisplayScreen(screen: Screen): boolean {
  const main = screen.windows.find((w) => w.id === "wnd[0]");
  if (!main || !displayScreen(screen.language, main.title, screen.transaction)) return false;
  const buttons = main.controls.filter((c) => c.type === "GuiButton");
  // The system toolbar must have been read: without it, a missing Save proves nothing.
  if (!buttons.some((c) => /^wnd\[0\]\/tbar\[0\]\/btn\[\d+\]$/.test(c.id))) return false;
  return !buttons.some((c) => {
    const key = buttonKey(c.id) ?? tooltipKey(c);
    return key !== undefined && SAVE_VKEYS.has(key) && c.changeable !== false;
  });
}

/**
 * The Enter button (btn[0]) of the active popup named "Continue/Confirm" (core/words.ts continuesOrConfirms) over a screen
 * that only displays (isDisplayScreen), as Web GUI's displayPopupEnter: FB03's "Document Header" (field test 2026-12-16).
 * The popup's title names nothing that writes, acts or changes, and it offers no Save.
 */
function displayPopupEnter(screen: Screen, b: Control): boolean {
  const win = /^(wnd\[[1-9]\d*\])\/tbar\[[01]\]\/btn\[0\]$/.exec(b.id)?.[1];
  if (!win || win !== screen.activeWindow) return false;
  const words = [b.text, b.tip].map((t) => withoutShortcut(t).toLowerCase()).filter(Boolean);
  if (!words.length || !words.every(continuesOrConfirms)) return false;
  const w = screen.windows.find((x) => x.id === win);
  if (!w || commitWord(w.title) || actWord(w.title) || changeTitle(screen.language, w.title) || !isDisplayScreen(screen)) return false;
  // What the popup says: a question in its body ("Do you want to post the document?", "Reverse document 185?") is no
  // header to read on. Only a field's own label ("lblBKPF-UPDDT" "Last update" beside "txtBKPF-UPDDT") names a field.
  if (commitQuestion(screen) || popupSays(w, screen.program).some((t) => commitWord(t) || actWord(t))) return false;
  return !w.controls.some((c) => {
    if (c.type !== "GuiButton" || c.changeable === false) return false;
    const key = buttonKey(c.id) ?? tooltipKey(c);
    return key !== undefined && SAVE_VKEYS.has(key);
  });
}

/**
 * The texts of a popup's body but the labels of its own fields, and its buttons: what it says or asks. A status line of
 * SAP's own (core/words.ts STATUS_FIELDS: FB03's "Posting Not in Leading Ledger") names the object and is left out.
 */
function popupSays(w: Screen["windows"][number], program: string | undefined): string[] {
  const fields = new Set(w.controls.filter((c) => c.type !== "GuiLabel").map((c) => sapName(c.id)));
  return w.controls
    .filter((c) => c.id !== w.id && c.type !== "GuiButton" && !statusField(program, sapName(c.id)) && !(c.type === "GuiLabel" && /^lbl/.test(lastSegment(c.id)) && fields.has(sapName(c.id))))
    .map((c) => clean(c.text))
    .filter(Boolean);
}

/** A button of the transaction on a display screen: its application toolbar or its body, not a shell's, and not named as a function that acts (print, output, execute...). */
function displayButton(screen: Screen, b: Control): boolean {
  return /^wnd\[0\]\/(tbar\[1\]|usr)\//.test(b.id) && !b.id.includes("/shell") && !actWord(b.text, b.tip) && isDisplayScreen(screen);
}

/**
 * The main window's button that a popup's button repeats, by text and
 * tooltip (MM03's Select View(s) popup repeats "Org. Levels (F6)" and
 * "Data (F7)" of the initial screen): pressing it does what that one does.
 */
function mainTwin(screen: Screen, b: Control): Control | undefined {
  if (b.id.startsWith("wnd[0]/")) return undefined;
  const same = (c: Control) => clean(c.text) === clean(b.text) && clean(c.tip) === clean(b.tip);
  return screen.windows.find((w) => w.id === "wnd[0]")?.controls.find((c) => c.type === "GuiButton" && !!(clean(c.text) || clean(c.tip)) && same(c));
}

/** A generated selection screen: the window holds a parameter's or a select-option's label (SELECTION_SCREEN_ID). */
function selectionScreen(screen: Screen, windowId: string): boolean {
  return !!screen.windows.find((w) => w.id === windowId)?.controls.some((c) => SELECTION_SCREEN_ID.test(c.id));
}

/**
 * Why Execute on this window's selection screen may write, as Web GUI's rule (core/words.ts updateRunReason): F8 on
 * the main window's, Enter or F8 on a popup's ("Settlement Run Parameters"). Its switches are its checkboxes and radio
 * buttons, ticked when selected. Undefined where the window is no selection screen.
 */
function updateRun(screen: Screen, windowId: string): string | undefined {
  const w = screen.windows.find((x) => x.id === windowId);
  if (!w) return undefined;
  const main = windowId === "wnd[0]";
  if (!selectionScreen(screen, windowId) && !(main && screen.screen === "1000" && !!button(screen, windowId, 8))) return undefined;
  const body = w.controls.filter((c) => c.id.startsWith(`${windowId}/usr/`));
  const name = (c: Control) => (c.name || lastSegment(c.id)).replace(/^(chk|rad|ctxt|txt|cmb)/, "").replace(/-(LOW|HIGH)$/, "");
  const switches = body.filter((c) => c.type === "GuiCheckBox" || c.type === "GuiRadioButton").map((c) => ({ name: name(c), label: clean(c.text) || clean(c.label) || clean(c.tip), on: c.selected === true }));
  const inputs = body
    .filter((c) => ["GuiTextField", "GuiCTextField", "GuiComboBox", "GuiCheckBox", "GuiRadioButton"].includes(c.type))
    .map((c) => ({ name: name(c), label: c.type === "GuiCheckBox" || c.type === "GuiRadioButton" ? clean(c.text) : clean(c.label) }));
  // A dialog program's screen (SAPM..., SAPL...) is titled after its object; a popup's selection screen for its own report.
  return updateRunReason({ switches, inputs, title: w.title, titleNamesReport: !main || !/^SAP[ML]/i.test(screen.program), language: screen.language });
}

function button(screen: Screen, windowId: string, n: number): Control | undefined {
  const w = screen.windows.find((x) => x.id === windowId);
  const ids = [`${windowId}/tbar[0]/btn[${n}]`, `${windowId}/tbar[1]/btn[${n}]`];
  return w?.controls.find((c) => c.type === "GuiButton" && ids.includes(c.id));
}

/** A new document that was never saved, as Web GUI's rule (webgui/assess.ts draftScreen, core/words.ts draftDocument). */
function draftScreen(screen: Screen): boolean {
  const main = screen.windows.find((w) => w.id === "wnd[0]");
  if (!main) return false;
  const numbers = new Map(main.controls.filter((c) => c.type === "GuiTextField" || c.type === "GuiCTextField").map((c) => [sapName(c.id), clean(c.text)]));
  return draftDocument(screen.language, main.title, screen.transaction, numbers);
}

/** A popup's title and text lines, as one text. */
function popupText(screen: Screen, id: string): string {
  const w = screen.windows.find((x) => x.id === id);
  return w ? [w.title, ...w.controls.filter((c) => c.type === "GuiLabel" || c.type === "GuiTextField").map((c) => clean(c.text))].join(" ") : "";
}

/** A button in the body of the main window, with no popup over it. */
const bodyButton = (screen: Screen, b: Control) => screen.activeWindow === "wnd[0]" && /^wnd\[0\]\/usr\//.test(b.id) && !b.id.includes("/shell");

function assessButton(screen: Screen, b: Control, how: string): Assessment {
  const named = `${how}"${shown(b)}"`;
  const key = buttonKey(b.id) ?? tooltipKey(b);
  // What the button writes besides logging off: by its text ("Save and Log Off") or its key (Save).
  const writes = besidesLogoff(false, b.text, b.tip) ?? (key !== undefined && SAVE_VKEYS.has(key) ? "save" : undefined);
  if (endsLogon(b.text, b.tip)) return ending(named, writes);
  // A popup that asks to log off, whatever its title ("Confirm"): every answer but No, Cancel, Back... logs off.
  // No to "Save the changes before you log off?" logs off too, without saving.
  const off = b.id.startsWith(`${screen.activeWindow}/`) ? logoffQuestion(screen) : undefined;
  if (off) {
    const no = declines(screen, b) && safeWord(screen.language, withoutShortcut(b.text), withoutShortcut(b.tip)) === "no";
    if (!declines(screen, b) || (no && off.also)) return ending(`"${shown(b)}" on the popup "${short(off.text)}"`, writes ?? (no ? undefined : off.also));
  }
  if (key !== undefined && SAVE_VKEYS.has(key)) return commit(`${named} (Save)`);
  const win = /^(wnd\[\d+\])\//.exec(b.id)?.[1] ?? "";
  if (buttonKey(b.id) === 0 && isMessagePopup(screen, win)) return { risk: "navigate", reason: `${named} acknowledges the message` };
  // "Display deletion log" on a screen that only displays: the commit word names what is shown (showsOnly).
  const worded = [b.text, b.tip].filter((t) => commitWord(t));
  if (worded.length && worded.every((t) => showsOnly(screen.language, t)) && displayButton(screen, b)) return { risk: "navigate", reason: `${named} shows something on a screen that only displays` };
  // "Remove filter criterion (F6)" in ALV's Filter dialog: the criterion leaves the list's view, nothing is deleted in SAP.
  if (win !== "wnd[0]" && viewDialog(screen.language, screen.windows.find((w) => w.id === win)?.title) && [b.text, b.tip].some((t) => removesViewCriterion(screen.language, t)))
    return { risk: "navigate", reason: `${named} takes a criterion out of the list's view` };
  // A line edit of a new document that was never saved (delete, add, copy or block an item): in memory only (draftScreen).
  if (bodyButton(screen, b) && draftEdit(clean(b.text) || clean(b.tip)) && (!clean(b.tip) || draftEdit(clean(b.tip))) && draftScreen(screen))
    return { risk: "navigate", reason: `${named} changes only the new document, which is not saved yet` };
  // FB03's "Document Header" popup: its Enter, "Continue/Confirm", goes on from a popup over a screen that only displays.
  if (displayPopupEnter(screen, b)) return { risk: "navigate", reason: `${named} goes on from a popup over a screen that only displays` };
  if (commitWord(b.text, b.tip)) return commit(named);
  // Choose (F2) or Enter on the IMG's Select Activity popup: every row counts, the cursor's is not known (imgActivityChoice).
  const activity = b.id.startsWith(`${screen.activeWindow}/`) && (key === 2 || key === 0) ? imgActivityChoice(screen, named) : undefined;
  if (activity?.risk === "commit") return activity;
  // Yes to "The data is locked by user X and can be displayed only. Do you want to display locked data?" (lockedDataYes).
  if (lockedDataYes(screen, b)) return { risk: "navigate", reason: `${named} opens data another session locked, for display only` };
  const question = commitQuestion(screen);
  // "Delete the item?" on the first popup over a new, unsaved document (deletesLines).
  if (question && screen.activeWindow === "wnd[1]" && b.id.startsWith("wnd[1]/") && !declines(screen, b) && deletesLines(screen.language, popupText(screen, "wnd[1]")) && draftScreen(screen))
    return { risk: "navigate", reason: `"${shown(b)}" on the popup "${short(question)}" deletes a line of the new document, which is not saved yet` };
  if (question && b.id.startsWith(`${screen.activeWindow}/`) && !declines(screen, b)) {
    if (endsLogon(question)) return closes(`"${shown(b)}" on the popup "${short(question)}"`);
    const a = commit(`"${shown(b)}" on the popup "${short(question)}"`);
    return unreadCancelEntry(screen) ? { ...a, refusal: cancelEntryRefusal(screen, `"${shown(b)}" on the popup "${short(question)}"`) } : a;
  }
  // The transaction's display/change switch ("Switch Between Display and Change (F6)" in BP): it saves nothing, and
  // with unsaved input SAP asks first, a popup judged above (core/safe-text.ts switchesMode).
  if (screen.activeWindow === "wnd[0]" && /^wnd\[0\]\/(tbar\[1\]|usr)\//.test(b.id) && !b.id.includes("/shell") && switchesMode(b.text, b.tip))
    return { risk: "navigate", reason: `${named} switches between display and change mode` };
  // A safe word, unless the label says it does more ("Close Period", "Print Overview": core/safe-text.ts).
  // Said once, that holds on every path below: a key, a display screen or a twin does not excuse it.
  const safe = safeTexts(screen.language, b.text, b.tip);
  if (typeof safe === "string") return outweighed(named, safe);
  // Execute on a selection screen of a report that updates: F8, or Enter on a popup's (updateRun).
  if (key === 8 || (key === 0 && win !== "wnd[0]")) {
    const writes = updateRun(screen, win);
    if (writes) return commit(`${named}: ${writes}`);
  }
  if (key !== undefined && SAFE_VKEYS.has(key)) {
    // F8 is Execute, which runs the selection; any other word that acts beside a safe key ("Print" on F8, "Copy" on F2) is held back.
    // Enter's own names ("Copy (Enter)", "Adopt (Enter)": core/safe-text.ts namesEnter) are no act in a list's view
    // dialog or a hit list (enterNamesHold); in SE38's "Copy Program" popup Enter copies. "Adopt" is no act word, but
    // as Enter's name it is Copy's twin: held back where Copy is.
    const names = key === 0 && onlyEnterNames(b.text, b.tip);
    const act = keyActs(b.text, b.tip) ?? (names ? withoutShortcut(b.text || b.tip).toLowerCase() : undefined);
    if (act && !(names && enterNamesHold(screen, win))) return outweighed(named, `"${act}" names a function that acts beyond the screen`);
    // F8 is the program's own key: it decides only where the words say no more than Execute, and with no words only
    // on a selection screen (core/safe-text.ts ownKeyDecides). "Settle (F8)" is judged by its words below, as any button.
    if (ownKeyDecides(key, selectionScreen(screen, win), b.text, b.tip)) return { risk: "navigate", reason: named };
  }
  if (safe === true) return { risk: "navigate", reason: named };
  // ALV's own totals on a screen of ALV's own program, and a document key of a list that only displays (core/words.ts).
  const appBar = /^wnd\[0\]\/tbar\[1\]\//.test(b.id);
  if (appBar && [b.text, b.tip].some((t) => alvTotals(screen.program, t))) return { risk: "navigate", reason: `${named} totals a column of ALV's list` };
  if (appBar && [b.text, b.tip].some((t) => documentKey(screen.transaction, t)) && !actWord(b.text, b.tip)) return { risk: "navigate", reason: `${named} displays the document of the chosen line` };
  // An item button of a sales or purchasing document that moves to another view of it (ITEM_VIEW_BUTTONS).
  if (bodyButton(screen, b) && itemViewButton(screen.program, sapName(b.id), `${clean(b.text)} ${clean(b.tip)}`)) return { risk: "navigate", reason: `${named} moves to another view of the document` };
  // A button of SAP's own that only loads or selects what is shown (SELECT_BUTTONS: MIGO's Execute, ST22's Start).
  if (bodyButton(screen, b) && selectButton(screen.program, sapName(b.id), b.text, b.tip)) return { risk: "navigate", reason: `${named} loads or selects what the screen shows` };
  // A monitor's button that opens its selection screen for one kind of list (MONITOR_BUTTONS: VL06O's).
  if (bodyButton(screen, b) && monitorButton(screen.program, sapName(b.id), b.text, b.tip)) return { risk: "navigate", reason: `${named} opens the monitor's selection screen for a list` };
  // A button of an initial screen that goes to another transaction (TRANSACTION_BUTTONS: SQVI's "SAP Query"), judged there again.
  const goes = bodyButton(screen, b) ? transactionButton(screen.program, sapName(b.id), b.text, b.tip) : undefined;
  if (goes) return { risk: "navigate", reason: `${named} goes to transaction ${goes}, where each action is judged again` };
  // A search button by its SAP name (BP's locator "Start", btnBUS_LOCA_SRCH01-GO), unless its text says it acts.
  if (searchButton(b.id) && !actWord(...[b.text, b.tip].map(searchLabel))) return { risk: "navigate", reason: `${named} starts a search` };
  if (b.id.startsWith(`${screen.activeWindow}/`) && discardQuestion(screen)) return { risk: "navigate", reason: `${named} on a popup that asks whether to discard unsaved input` };
  if (displayButton(screen, b)) return { risk: "navigate", reason: `${named} on a screen that only displays` };
  const twin = mainTwin(screen, b);
  if (twin && displayButton(screen, twin)) return { risk: "navigate", reason: `${named} repeats the button of a screen that only displays` };
  if (displayPopupButton(screen, b)) return { risk: "navigate", reason: `${named} on a popup that only displays` };
  // The data views of the customer and vendor master ("Company Code Data" in XD02): another view of the same record.
  if (screen.activeWindow === "wnd[0]" && /^wnd\[0\]\/tbar\[1\]\//.test(b.id) && masterViewButton(screen.program, withoutShortcut(b.text), withoutShortcut(b.tip)))
    return { risk: "navigate", reason: `${named} moves to another view of the master record` };
  // A value help's choice of search help ("Selection of Input Help": its buttons G_SELONE_STATE-BUTTON_TEXT[n,0], one per
  // search help, field test 2026-12-16 CR03): it opens that search help's criteria. Its words name a search help.
  if (b.id.startsWith(`${screen.activeWindow}/usr/`) && screen.activeWindow !== "wnd[0]" && sapName(b.id) === "G_SELONE_STATE-BUTTON_TEXT" && !actWord(b.text, b.tip))
    return { risk: "navigate", reason: `${named} chooses the value help's search help` };
  // A view button of a screen in change mode that has the display/change switch (BP's "Company Code"): in display mode
  // the transaction's buttons read (displayButton). The refusal says so, in place of the general way round it (UNSURE).
  // Only where the screen is in change mode and the switch makes it a display screen: Save on offer and a title that
  // names change ("Change Organization"). On ME22N in display mode ("Standard PO ...", Save greyed) switching would
  // take the lock and the button would still be refused.
  const toggle = /^wnd\[0\]\/(tbar\[1\]|usr)\//.test(b.id) && !actWord(b.text, b.tip) ? modeSwitch(screen) : undefined;
  if (toggle && toggle.id !== b.id)
    return {
      ...notSafe(`${named} on a screen in change mode`),
      instead: `To read, switch to display mode first (button "${shown(toggle)}", ${toggle.id.replace(/^wnd\[0\]\/tbar\[1\]\//, "")}) and press it there; nothing is saved. If SAP asks whether to save, Cancel and tell the user: do not answer No to input you did not type.`,
    };
  return notSafe(named);
}

/**
 * The display/change switch of the main window's application toolbar (core/safe-text.ts switchesMode), with no popup
 * open, on a screen in change mode: Save on offer and a title that names change (core/words.ts changeTitle).
 */
function modeSwitch(screen: Screen): Control | undefined {
  if (screen.activeWindow !== "wnd[0]") return undefined;
  const main = screen.windows.find((w) => w.id === "wnd[0]");
  if (!main || !changeTitle(screen.language, main.title)) return undefined;
  const saves = main.controls.some((c) => {
    if (c.type !== "GuiButton" || c.changeable === false) return false;
    const key = buttonKey(c.id) ?? tooltipKey(c);
    return key !== undefined && SAVE_VKEYS.has(key);
  });
  if (!saves) return undefined;
  return main.controls.find((c) => c.type === "GuiButton" && /^wnd\[0\]\/tbar\[1\]\/btn\[\d+\]$/.test(c.id) && switchesMode(c.text, c.tip));
}

function assessMenu(screen: Screen, m: Control | undefined): Assessment {
  if (!m) return commit("a menu entry the server could not read");
  const named = `menu entry "${shown(m)}"`;
  // A top-level menu ("wnd[0]/mbar/menu[1]") only opens.
  if (/\/mbar\/menu\[\d+\]$/.test(m.id)) return { risk: "navigate", reason: named };
  if (endsLogon(m.text, m.tip)) return ending(named, besidesLogoff(false, m.text, m.tip));
  if (commitWord(m.text, m.tip)) return commit(named);
  const safe = safeTexts(screen.language, m.text, m.tip);
  if (safe === true) return { risk: "navigate", reason: named };
  // "Settings > Layout > Change...": an entry of a list's layout menu changes how the list looks (layoutMenu).
  const menus = allControls(screen).filter((c) => c.type === "GuiMenu" && m.id.startsWith(`${c.id}/`));
  const parents = menus.map((c) => c.text);
  if (!safe && layoutMenu(screen.language, ...parents) && !actWord(m.text, m.tip)) return { risk: "navigate", reason: `${named} is in the layout menu` };
  // Extras > Output > Header/Item > Edit opens the output list; what changes there is saved with the document (SAP-210).
  const nearest = m.above ?? [...menus].sort((a, b) => b.id.length - a.id.length).map((c) => c.text);
  if (!safe && outputListEdit(screen.language, m.text, ...nearest)) return { risk: "navigate", reason: `${named} opens the output list` };
  return safe ? outweighed(named, safe) : notSafe(named);
}

/**
 * The button of a toolbar control an action's "button" names: by its id (the host presses that), else by its text or
 * tooltip, key and "..." aside, when exactly one button has it ("Open" for OPEN in CJ20N). Undefined otherwise.
 */
export function toolbarButton(target: Control | undefined, button: unknown): NonNullable<Control["buttons"]>[number] | undefined {
  const want = typeof button === "string" ? button.trim() : "";
  const all = target?.buttons ?? [];
  const byId = all.find((x) => x.id === want);
  if (byId || !want) return byId;
  const bare = (s: string | undefined) => withoutShortcut(s).replace(/\.\.\.|…/g, "").trim().toLowerCase();
  const hits = all.filter((x) => [x.text, x.tip].some((t) => bare(t) && bare(t) === bare(want)));
  return hits.length === 1 ? hits[0] : undefined;
}

/** Toolbar button types on which the host presses the button and chooses no entry (ps/host-lib.ps1 Toolbar-Act). */
const PLAIN_BUTTONS: ReadonlySet<string> = new Set(["Button", "CheckBox"]);

/** A toolbar menu value as the host reads it: trimmed; empty is none. */
export const toolbarEntry = (value: unknown): string | undefined => {
  const v = value === undefined || value === null ? "" : String(value).trim();
  return v ? v : undefined;
};

/** A value the host takes as a function code, not as an entry's text (ps/host-lib.ps1 Toolbar-Act): no lower case, no space. */
export const entryCode = (v: string) => /^[A-Z0-9&%_+\-=./*]+$/.test(v);

/**
 * POWL's "Selection variant" menu (ME23N's document overview): a menu button SELECT of a toolbar control (not
 * a grid's) named "Selection variant". Its entries are the stored queries, and choosing one shows its list.
 * Anywhere else an unknown entry is a write.
 */
const QUERY_TIP_RE = /^(?:selection variant|query|queries|auswahlvariante|abfrage|abfragen|variante de sélection|requête|variante de selección|consulta)$/iu;
/** An entry that names an edit, not a query: held back even on the query menu. */
const EDITS_RE = /(?<![\p{L}\p{N}])(?:overwrite|assign|forward|substitut\p{L}*|change|edit|create|define|set|manage|maintain|personali[sz]e|rename|replace|adapt|überschreib\p{L}*|zuordn\p{L}*|ändern|anlegen|definieren|pflegen|umbenennen|ersetzen|écras\p{L}*|affect\p{L}*|modifier|créer|définir|gérer|sobrescrib\p{L}*|asignar|modificar|crear|definir|gestionar)(?![\p{L}\p{N}])/iu;
/** Words that name a query, a variant or a list: an entry naming one with a word that acts handles queries ("Copy Query", "Print List"). */
const QUERY_NOUN_RE = /(?<![\p{L}\p{N}])(?:quer(?:y|ies)|variants?|selections?|lists?|abfragen?|varianten?|auswahl|listen?|requêtes?|sélections?|listes?|consultas?|variantes?|selecci(?:ón|ones)|listas?)(?![\p{L}\p{N}])/iu;
/**
 * Words that act in a function's label but only name data in a query's ("Orders to Clean Up", "Debugging Cases"). An
 * allow-list: a word that runs something (execute, run, start, schedule, job, background, print, output, issue,
 * workflow, archive, assign, distribute, mass...) is never taken for data (SAP-192).
 */
const DATA_ACT_RE = /(?<![\p{L}\p{N}])(?:clean(?:ing)?[\s-]*up|cleanup|debug(?:ging)?)(?![\p{L}\p{N}])/giu;
/**
 * An entry of the query menu that names a stored query: no word that edits (EDITS_RE), and a word that acts only when
 * every such word is on DATA_ACT_RE, in a name of more than one word that names no query or list ("Orders to Clean Up",
 * "Debugging Cases": SAP-192). The name is data: choosing it shows its list. A bare verb ("Copy", "Print"), one on a
 * query or list ("Copy Query", "Print List") or any other word that acts ("Execute in Background", "Schedule Job")
 * stays held back, as do commit words (judged before).
 */
const storedQuery = (entry: string): boolean => {
  const t = clean(entry);
  if (EDITS_RE.test(t)) return false;
  if (!actWord(t)) return true;
  if (actWord(t.replace(DATA_ACT_RE, " "))) return false;
  return t.split(/\s+/).length > 1 && !QUERY_NOUN_RE.test(t);
};
function queryMenu(target: Control | undefined, b: { id: string; text: string; tip: string; type?: string } | undefined): boolean {
  return !!b && b.id === "SELECT" && b.type === "Menu" && target?.type === "GuiShell" && target.sub === "Toolbar" && [b.text, b.tip].some((t) => QUERY_TIP_RE.test(clean(t)));
}

/**
 * An entry of a toolbar button's menu, by what the host chooses with it: a function code by the code (SAFE_CODES),
 * a text by its words (core/safe-text.ts). An entry known as neither is a write, whatever its button is.
 */
function assessEntry(screen: Screen, entry: string, id: string, label: string, query: boolean): Assessment {
  const named = `menu entry "${entry}" of toolbar button "${label}"`;
  if (endsLogon(entry)) return ending(named, besidesLogoff(false, entry));
  if (entryCode(entry)) {
    if (safeCode(entry) || ALV_VIEW_CODES.has(entry)) return { risk: "navigate", reason: named };
    return commitCode(entry) ? commit(`${named} (a function code that saves, posts or deletes)`) : notSafe(`${named} {${id}}`);
  }
  // "Delete Filter" by its text on ALV's own filter menu, as &DELETE_FILTER by its code: the criterion leaves
  // the list's view. Not on any other menu, where "Delete Condition" may delete a pricing condition.
  if (id === "&MB_FILTER" && ALV_FILTER_OFF.test(entry)) return { risk: "navigate", reason: `${named} takes a criterion out of the list's view` };
  if (commitWord(entry)) return commit(named);
  const safe = safeTexts(screen.language, entry);
  if (safe === true) return { risk: "navigate", reason: named };
  if (safe) return outweighed(named, safe);
  if (ALV_VIEW_ENTRIES[id]?.test(entry)) return { risk: "navigate", reason: `${named} changes only what the list shows` };
  if (query && storedQuery(entry)) return { risk: "navigate", reason: `${named} chooses a stored query to show` };
  const act = actWord(entry);
  return notSafe(`${named} {${id}}${act ? ` ("${act}" names a function that acts)` : ""}`);
}

/** ALV's filter menu (&MB_FILTER): its entry that takes the filter off, and only that one. */
const ALV_FILTER_OFF = /^(?:delete filter|remove filter|filter löschen|supprimer (?:le )?filtre|borrar filtro|eliminar filtro)$/iu;
/** ALV's totals menu (&MB_SUM): mean value, maximum, minimum change only what the list shows. */
const ALV_VIEW_CODES: ReadonlySet<string> = new Set(["&AVERAGE", "&MAXIMUM", "&MINIMUM"]);
/**
 * Entries of ALV's view menus known by their text, on their own button only: totals (&MB_SUM), the grid or
 * list view (&MB_VIEW), and the layout menu's Change... and Choose... (&OL0, &OAD). Export (&MB_EXPORT)
 * writes a file, so its entries stay writes.
 */
const ALV_VIEW_ENTRIES: Record<string, RegExp> = {
  "&MB_SUM": /^(?:total|mean value|average|maximum|minimum|summe|mittelwert|durchschnitt|minimum|maximum|somme|moyenne|suma|promedio|valor medio|máximo|mínimo)$/iu,
  "&MB_VIEW": /^(?:grid|list output|grid view|list view|gitter|listausgabe|grille|liste|cuadrícula|salida de lista)$/iu,
  "&MB_VARIANT": /^(?:change|choose|select|ändern|auswählen|modifier|choisir|sélectionner|modificar|seleccionar)\s*(?:\.\.\.|…)?$/iu,
};

/** Pressing the control that has the focus (Enter does, on a button): what would that do? */
function assessFocus(screen: Screen, how: string): Assessment | undefined {
  if (!screen.focus) return undefined;
  const f = allControls(screen).find((c) => c.id === screen.focus);
  if (!f) return /\/mbar\//.test(screen.focus) ? commit(`${how} with the focus on a menu entry the server could not read`) : undefined;
  if (BUTTON_TYPES.has(f.type)) {
    const a = assessButton(screen, f, `${how} with the focus on the button `);
    return a.risk === "commit" ? a : undefined;
  }
  if (f.type === "GuiMenu") {
    const a = assessMenu(screen, f);
    return a.risk === "commit" ? commit(`${how} with the focus on the ${a.reason}`) : undefined;
  }
  return undefined;
}

function assessKey(screen: Screen, windowId: string, n: number, how: string): Assessment {
  const b = button(screen, windowId, n);
  // Ctrl+S labelled "Save and Log Off" saves and logs off (assessButton refuses it).
  if (b && endsLogon(b.text, b.tip)) return assessButton(screen, b, `${how}: button `);
  if (SAVE_VKEYS.has(n)) return commit(`${how}: Save (Ctrl+S)`);
  if (n === 0) {
    const pressed = assessFocus(screen, how);
    if (pressed) return pressed;
  }
  if (b) {
    const a = assessButton(screen, b, `${how}: button `);
    if (a.risk === "commit") return a;
  }
  // A popup that asks to log off, under any title: a key with no button of its own but Cancel, Back or Exit answers it.
  const off = windowId === screen.activeWindow && !b ? logoffQuestion(screen) : undefined;
  if (off && n !== 12 && n !== 3 && n !== 15 && n !== 1 && n !== 4) return ending(`${how} on the popup "${short(off.text)}"`, off.also);
  const question = n === 0 && windowId === screen.activeWindow ? commitQuestion(screen) : undefined;
  if (question && !endsLogon(question) && unreadCancelEntry(screen)) return { ...commit(`Enter on the popup "${short(question)}"`), refusal: cancelEntryRefusal(screen, `Enter on the popup "${short(question)}"`) };
  if (question) return (endsLogon(question) ? closes : commit)(`Enter on the popup "${short(question)}"`);
  // Enter or F2 on the IMG's Select Activity popup chooses the row of the cursor, which is not known: every row counts.
  const activity = (n === 0 || n === 2) && windowId === screen.activeWindow ? imgActivityChoice(screen, how) : undefined;
  if (activity?.risk === "commit") return activity;
  if (n === 4 || n === 1) return { risk: "read", reason: n === 4 ? "value help" : "help" };
  // F8 with no button is Execute only on a selection screen: elsewhere the program may bind anything to it unseen.
  // There, and Enter on a popup's selection screen, it writes where the report updates (updateRun).
  const writes = !b && (n === 8 || (n === 0 && windowId !== "wnd[0]")) ? updateRun(screen, windowId) : undefined;
  if (writes) return commit(`${how}: ${writes}`);
  if (b || (SAFE_VKEYS.has(n) && ownKeyDecides(n, selectionScreen(screen, windowId)))) return { risk: "navigate", reason: how };
  // F8 where no button names it (ME13's initial screen, field test 2026-12-16: 5 runs): said what goes on instead.
  // With a popup open, F8 goes to the popup, not to the screen behind it (MMBE's hit list over its selection screen).
  if (n === 8 && windowId !== "wnd[0]") {
    const title = clean(screen.windows.find((x) => x.id === windowId)?.title);
    return commit(`${how} (F8) goes to the open popup${title ? ` "${title}"` : ""}, which has no button for it, so what it does is unknown: answer or close the popup first (its own buttons, or Cancel F12), then F8 acts on the screen behind it`);
  }
  if (n === 8) return commit(`${how} (F8) has no button on this screen, so what it does is unknown (F8 executes only on a selection screen; from an initial screen, Enter goes on)`);
  return commit(`${how} has no button on this screen, so what it does is unknown`);
}

/**
 * Does this action reach SAP as F2? The host double-clicks a control as SetFocus and F2 (ps/host-lib.ps1),
 * a table control's cell too ("dblclick" with "row", "grid" with how "double": index.ts tableAct). A grid's
 * cell and a tree's node have double-click events of their own (DoubleClickCurrentCell, DoubleClickNode).
 */
function sendsF2(action: Action, target: Control | undefined): boolean {
  const shell = target?.type === "GuiShell";
  if (action.do === "dblclick") return action.node === undefined && (action.row === undefined || !shell);
  return action.do === "grid" && (action.how ?? "double") === "double" && !shell;
}

/**
 * A key sent with the command field. The host sends it to the main window, but over a modal popup SAP GUI may
 * deliver it to the popup: both are judged, and a commit in either counts.
 */
function okcodeKey(screen: Screen, n: number, how: string): Assessment {
  const main = assessKey(screen, "wnd[0]", n, how);
  const active = screen.activeWindow;
  if (!active || active === "wnd[0]" || main.risk === "commit") return main;
  const popup = assessKey(screen, active, n, `${how} with the popup ${active} open`);
  return popup.risk === "commit" ? popup : main;
}

function assessOkcode(screen: Screen, value: unknown): Assessment {
  const v = String(value ?? "").trim();
  const how = `okcode ${v}`;
  const k = okcodeKind(v);
  const own = okcodeOwn(screen, k, how);
  // The host sends an okcode with Enter (host-lib.ps1 Op-Act). With a popup open that Enter may answer the
  // popup ("Save the changes?" Yes, "Log off?" Yes): what Enter does there counts too.
  const active = screen.activeWindow;
  if (k.kind === "empty" || k.kind === "key" || !active || active === "wnd[0]" || own.risk === "commit") return own;
  const enter = assessKey(screen, active, 0, `${how} (sent with Enter) with the popup ${active} open`);
  return enter.risk === "commit" ? (own.functionCode ? { ...enter, functionCode: true } : enter) : own;
}

function okcodeOwn(screen: Screen, k: ReturnType<typeof okcodeKind>, how: string): Assessment {
  switch (k.kind) {
    case "empty":
      return okcodeKey(screen, 0, how);
    case "key":
      return okcodeKey(screen, k.key, how);
    case "transaction":
      // /nXXXX, /oXXXX, /*XXXX start a transaction: unsaved input is dropped, nothing is written.
      return { risk: "navigate", reason: how };
    case "closes":
      return closes(`${how} ${CLOSES_SESSIONS}`);
    case "commit":
      return screenCode(screen, how, commit(`${how} (a function code that saves, posts or deletes)`));
    case "safe":
      return screenCode(screen, how, { risk: "navigate", reason: how });
    default: {
      // On SAP Easy Access a plain word is a transaction code.
      if (bareTcode(k.code) && MENU_PROGRAMS.has(screen.program.toUpperCase())) return { risk: "navigate", reason: how };
      if (debuggerCommand(k.code)) return { ...commit(`${how} ${debuggerCommand(k.code)}`), refusal: debuggerCommandRefusal(k.code) };
      const code = how.slice("okcode ".length);
      if (!screenFunctionCode(code, screen.program)) return commit(UNCLASSIFIED(how));
      // SAP GUI scripting gives no function code of a button, tab or menu entry, so the code is tied to none of them: what
      // it does is unknown (GitHub #236: UER1, once taken for VA21's incompletion log, is its tab "Sales").
      return { ...commit(SCREEN_CODE(how)), functionCode: true };
    }
  }
}

/** A code alone inside a transaction (screenFunctionCode): a function code of the screen, which the lists do not judge as a transaction (SAP-211). */
function screenCode(screen: Screen, how: string, a: Assessment): Assessment {
  return screenFunctionCode(how.slice("okcode ".length), screen.program) ? { ...a, functionCode: true } : a;
}

/**
 * A grid's column as the grid call takes it: its id, found by id or title (table.ts gridColumn), or the one id that
 * ends in "_" and the name (the field of a table's column: VA05's NETWR is VBAP_NETWR, PR #363 review). Undefined
 * when it is no column; as written on a grid read without its columns.
 */
function columnId(grid: Control, col: string): string | undefined {
  try {
    return gridColumn(grid, col);
  } catch {
    const field = `_${col.toUpperCase()}`;
    const hits = (grid.grid?.cols ?? []).filter((c) => c.toUpperCase().endsWith(field));
    return hits.length === 1 ? hits[0] : undefined;
  }
}

/** What "select" acts on (index.ts act): a tab, a radio button, a menu entry, a context menu's entry, a table control's row. */
export const SELECT_TYPES: ReadonlySet<string> = new Set(["GuiTab", "GuiRadioButton", "GuiMenu", "GuiContextMenu", "GuiTableRow"]);

/**
 * Why press, click or select cannot act on a control of this kind, as the driver says it (index.ts act), or undefined.
 * A table's or grid's row ("row"), a tab strip, a button and a checkbox are acted on (as the tab, a press, a tick).
 */
export function kindRefusal(action: Action, target: Control): string | undefined {
  const id = target.id;
  const listed = target.type === "GuiTableControl" || (target.type === "GuiShell" && target.sub === "GridView");
  if (target.type === "GuiTabStrip" || (listed && action.row !== undefined)) return undefined;
  if (action.do === "press" || action.do === "click")
    return target.type === "GuiButton" || target.type === "GuiTab"
      ? undefined
      : // Controls with verbs of their own: the answer gives the call (0.8.3 release check: "is a GuiShell, not a button:
        // use select for a tab" was sent for a grid and a tree, and the next call guessed again).
        target.type === "GuiShell" && target.sub === "GridView"
        ? `${id} is a grid: {"do":"grid","id":"${id}","how":"cell","row":0,"col":"<column id>"} puts the cursor on a cell ("how":"select" selects the row, or the column with no "row"; "double" opens it); a button of its toolbar: {"do":"toolbar","id":"${id}","button":"<button id>"}.`
        : target.type === "GuiShell" && target.sub === "Tree"
          ? `${id} is a tree: {"do":"tree","id":"${id}","how":"select","node":"<key or text>"} selects a node ("expand", "collapse", "double" opens it).`
          : // A label or a read-only text (a line of a report, a hotspot): "select" fails on it too (field test 2026-12-12, F4).
            // A radio button, a menu entry and a field that takes input are acted on as what they take (pressMeant).
            target.type === "GuiLabel" || (/^Gui(TextField|CTextField)$/.test(target.type) && target.changeable !== true)
            ? `${id} is a ${target.type}, not a button: "dblclick" opens what it shows (F2), "focus" puts the cursor on it.`
            : `${id} is a ${target.type}, not a button: use "select" for a tab or a menu entry, "set" for a field.`;
  if (action.do !== "select" || target.type === "GuiButton" || target.type === "GuiCheckBox" || SELECT_TYPES.has(target.type)) return undefined;
  // A grid's column named with no row (0.9.1 check F6: "col":"KWMENG, NETWR"): the grid call that selects a column,
  // one for each column named, by its id (columnId). A name that is no column gets no call: said with the columns.
  const cols = target.type === "GuiShell" && target.sub === "GridView" && typeof action.col === "string" ? action.col.split(/[,;]/).map((c) => c.trim()).filter(Boolean) : [];
  if (cols.length) {
    const ids = cols.map((c) => columnId(target, c));
    const calls = ids.flatMap((c) => (c === undefined ? [] : [`{"do":"grid","id":"${id}","col":"${c}","how":"select"}`]));
    const none = cols.filter((_, i) => ids[i] === undefined);
    const say = none.length ? ` It has no column ${none.map((c) => `"${c}"`).join(", ")}: ${gridColumnList(target)}.` : "";
    return `${id} is a grid: a column is selected with ${calls.length ? calls.join(", ") : `{"do":"grid","id":"${id}","col":"<column id>","how":"select"}`} (each call adds one column); "select" takes a row, with "row".${say}`;
  }
  if (listed) return `${id} is a ${target.type === "GuiTableControl" ? "table" : "grid"}: "select" needs "row", e.g. {"do":"select","id":"${id}","row":0}.`;
  return `${id} is a ${target.type}, which cannot be selected: "select" takes a tab, a radio button, a menu entry, or a table or grid row with "row". Use "set" for a field, "check" for a checkbox, "dblclick" for a list entry, "focus" to put the cursor on it.`;
}

/**
 * What a press, click or select means on a control whose own verb is another one (bench M5: 15 failed calls). index.ts
 * takes it in act and in assess, so the action judged is the action run. A radio button or a menu entry is selected;
 * a field that takes input gets the cursor (focus); a text or a label of a table with a row selector selects that row,
 * as "check" does there (MM02's Select View(s)), and so does a select on any text cell of it. Undefined when the action
 * stays as it is: a label or a read-only text elsewhere keeps its refusal (kindRefusal), a click there fires a hotspot.
 */
export function pressMeant(screen: Screen, action: Action, target: Control | undefined): { action: Action; note: string } | undefined {
  if (!target || !/^(press|click|select)$/.test(action.do) || (action.row !== undefined && action.row !== null)) return undefined;
  const cell = cellParts(target.id);
  const table = cell ? allControls(screen).find((c) => c.id === cell.table && c.type === "GuiTableControl") : undefined;
  const text = target.type === "GuiLabel" || /^Gui(TextField|CTextField)$/.test(target.type);
  if (cell && table?.rowSelect && text && (action.do === "select" || target.changeable !== true))
    return { action: { ...action, do: "select", id: table.id, row: (table.firstRow ?? 0) + cell.vrow }, note: ` (the row of ${tail(target.id)})` };
  if (action.do === "select") return undefined;
  if (target.type === "GuiRadioButton" || target.type === "GuiMenu") return { action: { ...action, do: "select", id: target.id }, note: "" };
  if (/^Gui(TextField|CTextField)$/.test(target.type) && target.changeable === true) return { action: { ...action, do: "focus", id: target.id }, note: "" };
  return undefined;
}

/** A button's text or tooltip as a key names it: without its key ("   (Shift+F8)") and "...", in lower case. */
const bareLabel = (s: string | undefined) => withoutShortcut(s).replace(/\.\.\.|…/g, "").trim().toLowerCase();

/**
 * The button of the active window a key written as its text means (FIN-09 "Process Open Items", O2C-01 "Post Goods
 * Issue"): the one button whose text or tooltip, without its key, is that text. Undefined for a key's name, and when no
 * button or several have the text. index.ts presses it, and assess judges that press.
 */
export function buttonOfKey(screen: Screen, key: unknown): Control | undefined {
  if (typeof key !== "string" || vkeyNumber(key) !== undefined) return undefined;
  const want = bareLabel(key);
  if (!want) return undefined;
  const active = screen.windows.find((w) => w.id === (screen.activeWindow ?? "wnd[0]"));
  const hits = (active?.controls ?? []).filter((c) => c.type === "GuiButton" && [c.text, c.tip].some((t) => bareLabel(t) === want));
  return hits.length === 1 ? hits[0] : undefined;
}

/**
 * The screen's own button a "toolbar" action names on a grid, a tree or a toolbar control that has no button of that
 * id or text (campaign REP-01 in the 0.8.4, M5 and 0.9.0 checks: {"do":"toolbar","id":"cntlGRID1/shell","button":
 * "Total"} on a full-screen list, whose functions are the screen's buttons): the one button of the control's window
 * with that id, or whose text or tooltip, without its key, is that text. A name written as a function code (entryCode:
 * no lower case, no space) is no text: a toolbar's own code is never taken for a screen button. Undefined when the
 * control has such a button (toolbarButton decides, also between several), and when no button of the window or
 * several fit.
 */
export function buttonBesideToolbar(screen: Screen, target: Control | undefined, button: unknown): Control | undefined {
  if (target?.type !== "GuiShell" || typeof button !== "string") return undefined;
  const id = button.trim();
  const want = bareLabel(button);
  if (!want || (target.buttons ?? []).some((x) => x.id === id || [x.text, x.tip].some((t) => bareLabel(t) === want))) return undefined;
  const text = (c: Control) => !entryCode(id) && [c.text, c.tip].some((t) => bareLabel(t) === want);
  const window = screen.windows.find((w) => target.id.startsWith(`${w.id}/`));
  const hits = (window?.controls ?? []).filter((c) => c.type === "GuiButton" && (c.id === id || tail(c.id) === id || text(c)));
  return hits.length === 1 ? hits[0] : undefined;
}

/**
 * Why a "toolbar" action can press nothing (0.9.1 check F4: "Delete" on VA05's grid, which has no toolbar, and no
 * button of the screen has that name; with writes on SAP GUI refused it with no text, with writes off it was handed to
 * the user as a write to press): a name written as a text that no button of the control and none of the screen's
 * windows has, by id or by text. Not a function code (entryCode): a grid may take one its toolbar does not list (a
 * recording's "&FIND"), and SAP GUI's refusal of it is said in act (refusedToolbarPress). A button of another toolbar
 * control (a tree named in place of the toolbar beside it, CJ20N, SE80: PR #363 review) is said with that control's
 * call, with the entry of a menu ("value") written. Undefined when a button of the control or of a window has the name.
 */
export function noToolbarButton(screen: Screen, target: Control | undefined, button: unknown, written: string, value?: string): string | undefined {
  if (target?.type !== "GuiShell" || typeof button !== "string") return undefined;
  const id = button.trim();
  const want = bareLabel(button);
  if (!want || entryCode(id)) return undefined;
  const named = (x: { id: string; text?: string; tip?: string }) => x.id === id || tail(x.id) === id || [x.text, x.tip].some((t) => bareLabel(t) === want);
  // Any window's button of that name: not "no button" (a popup's is not pressed in the grid's place either: judged as before).
  if ((target.buttons ?? []).some(named) || allControls(screen).some((c) => c.type === "GuiButton" && named(c))) return undefined;
  const entry = value === undefined ? "" : `,"value":${JSON.stringify(value)}`;
  const calls = allControls(screen)
    .filter((c) => c.type === "GuiShell" && c.id !== target.id)
    .flatMap((c) => (c.buttons ?? []).filter(named).map((b) => `{"do":"toolbar","id":"${c.id}","button":"${b.id}"${entry}}`));
  if (calls.length) return `No button "${id}" on ${written}: nothing was sent. ${calls.length > 1 ? "Other toolbars have it" : "Another toolbar has it"}: ${calls.join(", ")}.`;
  return `No button "${id}" on ${written} or on the screen: nothing was sent. ${buttonsThere(screen, target, written)}`;
}

/**
 * SAP GUI's refusal of a toolbar press whose button the control was not read with (a function code, sent as written):
 * COM says no word, and the answer was "SAP GUI refused: " (0.9.1 check F4). Said with the buttons there are.
 * Undefined for a button the control has, and for any other failure: those keep their own words.
 */
export function refusedToolbarPress(e: unknown, screen: Screen, target: Control, button: string, written: string): ActionError | undefined {
  if (!(e instanceof ActionError) || !e.message.startsWith(SAPGUI_REFUSED) || (target.buttons ?? []).some((x) => x.id === button)) return undefined;
  const why = e.message.slice(SAPGUI_REFUSED.length).trim();
  return new ActionError(`No button "${button}" on ${written}: SAP GUI refused the press${why ? ` (${why})` : ""}, so nothing was pressed. ${buttonsThere(screen, target, written)}`);
}

/** How index.ts says a failure of SAP GUI it has no words of its own for (explain). */
export const SAPGUI_REFUSED = "SAP GUI refused:";

/** SAP GUI's own buttons in the system toolbar (a new window, a shortcut, its settings): nothing of the transaction (format.ts). */
const GUI_BUTTONS = /^wnd\[\d+\]\/tbar\[0\]\/btn\[(418|419|446)\]$/;
/** The most buttons of a screen an answer names; the view has them all. */
const NAMED_MAX = 20;

/**
 * The buttons a toolbar call could have meant: the control's own toolbar, and the buttons SAP offers on its window
 * (the transaction's first, then the standard toolbar's), each with the call; the window's other toolbar controls by id.
 */
function buttonsThere(screen: Screen, target: Control, written: string): string {
  const name = (text: string | undefined, tip: string | undefined) => clean(withoutShortcut(text) || withoutShortcut(tip));
  const own = (target.buttons ?? []).map((b) => `${name(b.text, b.tip) || b.id} {${b.id}}`);
  const window = screen.windows.find((w) => target.id.startsWith(`${w.id}/`));
  const standard = (c: Control) => /\/tbar\[0\]\//.test(c.id);
  const buttons = (window?.controls ?? []).filter((c) => c.type === "GuiButton" && c.changeable !== false && !GUI_BUTTONS.test(c.id) && name(c.text, c.tip));
  const offered = [...buttons.filter((c) => !standard(c)), ...buttons.filter(standard)].map((c) => `${name(c.text, c.tip)} {${tail(c.id)}}`);
  const more = offered.length > NAMED_MAX ? `, and ${offered.length - NAMED_MAX} more (sap_look shows them)` : "";
  const toolbar = own.length ? `${own.join(", ")} ({"do":"toolbar","id":"${written}","button":"<id>"})` : "none";
  const others = (window?.controls ?? []).filter((c) => c.type === "GuiShell" && c.id !== target.id && c.buttons?.length).map((c) => c.id);
  const elsewhere = others.length ? ` Other toolbars: ${others.join(", ")} (sap_look shows their buttons).` : "";
  return `Its toolbar: ${toolbar}. The screen's: ${offered.length ? `${offered.slice(0, NAMED_MAX).join(", ")}${more} ({"do":"press","id":"<id>"})` : "none"}.${elsewhere}`;
}

/**
 * The screen's button a "toolbar" action stands for, judged and pressed as the press of that button (SAP-219): a screen
 * button named in "button" on a grid, a tree or a toolbar control that has none of that name (buttonBesideToolbar:
 * REP-01's "Total" on a full-screen list, refused in the 0.8.4 and M5 checks, a failed call in 0.9.0), or the call as
 * the server acts on it after that judgement, the button's own id with "button" naming it. Never with an entry of a
 * menu ("value"): a screen button has none. Only a press judged a read or a move: a screen button that may write is
 * never sent in the place of the control the agent named, with writes on too (an editable grid's row delete is tipped
 * "Delete Row"; "Delete" on it is the screen's Delete, the whole document: PR #353 review). judge's answer gives its
 * press (#337). Undefined otherwise.
 */
export function screenButtonOfToolbar(screen: Screen, action: Action, target: Control | undefined): Control | undefined {
  if (action.do !== "toolbar" || toolbarEntry(action.value) !== undefined || typeof action.button !== "string") return undefined;
  let b: Control | undefined;
  if (target?.type === "GuiButton") {
    const id = action.button.trim();
    const named = target.id === id || lastSegment(target.id) === id || (!entryCode(id) && [target.text, target.tip].some((t) => bareLabel(t) === bareLabel(id)));
    b = named && bareLabel(id) ? target : undefined;
  } else b = toolbarButton(target, action.button) ? undefined : buttonBesideToolbar(screen, target, action.button);
  if (!b) return undefined;
  try {
    return assess(screen, { do: "press", id: b.id }, b).risk === "commit" ? undefined : b;
  } catch {
    return undefined;
  }
}

/** The last part of a control's id: `wnd[0]/usr/tabsTS/tabpT\01` -> `tabpT\01`. */
const tail = lastSegment;

/**
 * The tab of a tab strip that an action's value names ({"do":"select","id":"tabsITEM_DETAIL","value":"tabpTABIDT16"}),
 * as Web GUI's tabOfStrip finds it: by its id (whole, or its last part), its name, its title, or the start of one title.
 * Selecting the strip with it is a click on that tab. An ActionError with the strip's tabs when the value names none.
 */
export function stripTab(screen: Screen, strip: Control, value: unknown): Control {
  const tabs = allControls(screen).filter((c) => c.type === "GuiTab" && parentId(c.id) === strip.id);
  const want = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  const low = want.toLowerCase();
  const title = (c: Control) => clean(c.text || c.tip).toLowerCase();
  const own = want.replace(/^\/app\/con\[\d+\]\/ses\[\d+\]\//, "");
  const starts = low ? tabs.filter((t) => title(t).startsWith(low)) : [];
  const hit = want
    ? (tabs.find((t) => t.id === own || endsWithId(t.id, own) || t.name === want || tail(t.id).toLowerCase() === low) ?? tabs.find((t) => title(t) === low) ?? (starts.length === 1 ? starts[0] : undefined))
    : undefined;
  if (hit) return hit;
  const first = tabs.find((t) => !t.selected && t.id !== strip.selectedTab) ?? tabs[0];
  if (!first) throw new ActionError(`${tail(strip.id)} is a tab strip, and its tabs were not read: look at the screen again (sap_look) and select a tab by its id.`);
  const sel = (t: Control) => t.selected || t.id === strip.selectedTab;
  throw new ActionError(
    `${tail(strip.id)} is a tab strip${want ? ` with no tab "${want}"` : ""}: select one of its tabs by its id, e.g. {"do":"select","id":"${tail(first.id)}"}. Tabs: ${tabs.map((t) => `${tail(t.id)} ${clean(t.text || t.tip)}${sel(t) ? " (selected)" : ""}`).join(", ")}.`,
  );
}

/**
 * @param target the control the action's id means (resolve.ts), when it has one and it was found.
 */
export function assess(screen: Screen, action: Action, target?: Control): Assessment {
  // Execute on a screen that runs the code the user names (SE38, SA38, SE37's test screen...): core/code-runner.ts.
  const inv = invoked(screen, action, target);
  const run = codeRun({ tcode: screen.transaction, program: screen.program, popupProgram: (screen.activeWindow ?? "wnd[0]") !== "wnd[0]" }, action, inv);
  if (run) return run;
  const a = judge(screen, action, target);
  if (a.risk !== "commit") return a;
  // What the refusal says depends on whether a document is open for change here (core/guard.ts decide): text only.
  const e = withEditing(a, editing(screen));
  // A refusal on a popup says to close it first: SAP takes no command while it is open (core/guard.ts decide).
  const active = screen.activeWindow;
  if (!active || active === "wnd[0]") return e;
  return { ...e, popup: clean(screen.windows.find((w) => w.id === active)?.title) };
}

/** What an action invokes, for core/code-runner.ts: a key and its button, a button, a menu entry, a toolbar button and its entry. */
function invoked(screen: Screen, action: Action, target?: Control): Invoked | undefined {
  const active = screen.activeWindow ?? "wnd[0]";
  const key = (n: number | undefined): Invoked | undefined => {
    if (n === undefined) return undefined;
    const b = button(screen, active, n);
    return { vkey: n, texts: [b?.text, b?.tip], main: active === "wnd[0]" };
  };
  switch (action.do) {
    case "key":
      return key(vkeyNumber(action.key ?? action.value));
    case "okcode": {
      const k = okcodeKind(String(action.value ?? ""));
      return k.kind === "key" ? key(k.key) : k.kind === "empty" ? key(0) : { texts: [], main: active === "wnd[0]" };
    }
    case "press":
    case "click":
    case "select":
      if (!target || !(BUTTON_TYPES.has(target.type) || target.type === "GuiMenu" || target.type === "GuiContextMenu")) return undefined;
      return { vkey: BUTTON_TYPES.has(target.type) ? (buttonKey(target.id) ?? tooltipKey(target)) : undefined, texts: [target.text, target.tip], main: target.id.startsWith("wnd[0]/") };
    case "toolbar": {
      const b = toolbarButton(target, action.button);
      return { texts: [b?.text, b?.tip, toolbarEntry(action.value)], main: (target?.id ?? "wnd[0]/").startsWith("wnd[0]/") };
    }
    default:
      return undefined;
  }
}

/**
 * Does the main window hold a document or input open for change (Assessment.editing)? Save on offer in its system
 * toolbar (SAP GUI greys it out where nothing can be saved), on a screen that is no selection screen and runs no
 * report (Execute, F8, in the application toolbar). Undefined when the system toolbar was not read.
 */
function editing(screen: Screen): boolean | undefined {
  const main = screen.windows.find((w) => w.id === "wnd[0]");
  const buttons = main?.controls.filter((c) => c.type === "GuiButton") ?? [];
  const save = buttons.some((c) => {
    const key = buttonKey(c.id) ?? tooltipKey(c);
    return /^wnd\[0\]\/tbar\[0\]\//.test(c.id) && key !== undefined && SAVE_VKEYS.has(key) && c.changeable !== false && !savesVariant(c.text, c.tip);
  });
  const runs = buttons.some((c) => c.id === "wnd[0]/tbar[1]/btn[8]" && namesExecute(c.text, c.tip));
  return editingScreen({ toolbar: buttons.some((c) => /^wnd\[0\]\/tbar\[0\]\/btn\[\d+\]$/.test(c.id)), save, selection: selectionScreen(screen, "wnd[0]") || runs });
}

function judge(screen: Screen, action: Action, target?: Control): Assessment {
  const active = screen.activeWindow ?? "wnd[0]";
  const menu = target?.type === "GuiMenu" || /\/mbar\/menu\[/.test(target?.id ?? action.id ?? "");
  switch (action.do) {
    case "focus":
      return { risk: "read", reason: "focus" };
    case "f4":
      return { risk: "read", reason: "value help" };
    case "combo":
      // A dropdown asked for its entries: nothing is chosen.
      if (action.key === undefined && action.value === undefined) return { risk: "read", reason: "lists a dropdown's entries" };
      return { risk: "navigate", reason: "changes input, not saved" };
    case "set":
    case "check":
      return { risk: "navigate", reason: "changes input, not saved" };
    case "okcode":
      return assessOkcode(screen, action.value);
    case "key": {
      const n = vkeyNumber(action.key ?? action.value);
      if (n === undefined) throw new ActionError(noSuchKey(action.key ?? action.value));
      return assessKey(screen, active, n, `key ${n}`);
    }
    case "press":
    case "click":
    case "select":
    case "dblclick": {
      // A double-click on a row of the IMG's Select Activity popup chooses that row's activity (imgActivityChoice), unless
      // the popup also asks a question.
      const activity = action.do === "dblclick" && target && !commitQuestion(screen) ? imgActivityChoice(screen, "double-click (F2)", target) : undefined;
      if (activity) return activity;
      // A double-click reaches SAP as F2 (sendsF2): what F2 does on this screen counts first, as for {"do":"key","key":2}.
      const f2 = sendsF2(action, target) ? assessKey(screen, active, 2, "double-click (F2)") : undefined;
      const or = (a: Assessment): Assessment => (f2?.risk === "commit" ? f2 : a);
      // A tree node or a grid cell: opening it navigates.
      if (action.do === "dblclick" && (action.node !== undefined || action.row !== undefined)) return or({ risk: "navigate", reason: "open a row" });
      if (menu) return or(assessMenu(screen, target));
      // Nothing to press: the driver could not find it either. Say so instead of "may write".
      if (!target) throw new ActionError(`No control "${action.id ?? ""}" on this screen${closestText(closestIds(allControls(screen).map((c) => c.id), String(action.id ?? ""), 3, false, controlLabels(allControls(screen))))}.${cellHint(screen, String(action.id ?? ""), action.do)} Use an id from sap_look (the screen may have changed).`);
      if (f2?.risk === "commit") return f2;
      // A tab strip with the tab in "value" (bench P2P-06: select tabsITEM_DETAIL, tabpTABIDT16): a click on that tab,
      // judged as the tab, and the act goes to it (resolved). A value that names no tab is said with the strip's tabs.
      if (target.type === "GuiTabStrip" && action.do !== "dblclick") {
        const tab = stripTab(screen, target, action.value);
        return { risk: "navigate", reason: `${action.do} tab "${shown(tab)}"`, resolved: tab.id };
      }
      if (BUTTON_TYPES.has(target.type)) return assessButton(screen, target, "button ");
      if (INERT_TYPES.has(target.type)) return { risk: "navigate", reason: action.do };
      // A click or press on a tree's node: the driver selects that node, as {"do":"tree","how":"select"} (judged as that).
      if ((action.do === "press" || action.do === "click") && action.node !== undefined && target.type === "GuiShell" && target.sub === "Tree") return judge(screen, { ...action, do: "tree", how: "select" }, target);
      // A click on a grid's or a table's row: the driver selects the row (and puts the cursor on the cell), as "select" with "row".
      if ((action.do === "press" || action.do === "click") && action.row !== undefined && ((target.type === "GuiShell" && target.sub === "GridView") || target.type === "GuiTableControl"))
        return { risk: "navigate", reason: "select a row" };
      // A shell (grid, tree, HTML viewer): selecting it moves the focus. Anything else is not known.
      if (target.type === "GuiShell" && action.do !== "press" && action.do !== "click") return { risk: "navigate", reason: action.do };
      // A kind of control the action does not work on (press on a user area, select on a container): the driver
      // would refuse it too, so nothing can be sent. Said with what to use instead, not as a write to give up on.
      const kind = kindRefusal(action, target);
      if (kind) throw new ActionError(kind);
      return notSafe(`${action.do} on ${target.type} "${shown(target)}"`);
    }
    case "toolbar": {
      // A button of the screen's own toolbar named as a grid's toolbar button, with another name, an entry of a menu
      // ("value") or a press that may write: there is no grid toolbar to act on. Named by itself, a read or a move is
      // judged as its press (the driver, screenButtonOfToolbar).
      if (target?.type === "GuiButton") throw new ActionError(`"${action.id ?? ""}" is a button of the screen, not a grid's or a tree's toolbar. Press it: {"do":"press","id":"${action.id ?? ""}"}.`);
      // The button by its id, or by its text where the agent wrote that (CJ20N's "Open" for OPEN): judged, and pressed, as that button.
      const b = toolbarButton(target, action.button);
      // The same with the screen's button named in "button", on a grid or a tree that has no button of that name
      // (buttonBesideToolbar), with an entry of a menu (a screen button has none) or a press that may write: the answer
      // gives the press, which the agent sends on purpose. A read or a move without an entry: the driver judges and sends
      // that press (screenButtonOfToolbar).
      const beside = b ? undefined : buttonBesideToolbar(screen, target, action.button);
      if (beside) throw new ActionError(`"${String(action.button).trim()}" is a button of the screen, not of the toolbar of "${String(action.id ?? "").trim()}". Press it: {"do":"press","id":"${beside.id}"}.`);
      // A text no button of the control and none of the screen has: nothing to press, with writes off or on. Said with
      // the buttons there are, not handed to the user as a write to press (noToolbarButton).
      const none = b ? undefined : noToolbarButton(screen, target, action.button, String(action.id ?? "").trim(), toolbarEntry(action.value));
      if (none) throw new ActionError(none);
      const id = b?.id ?? String(action.button ?? "");
      const label = b ? [b.text, b.tip].map((s) => s.trim()).find(Boolean) ?? id : id;
      // Trimmed as the host reads it (ps/host-lib.ps1 Toolbar-Act), so the value judged is the value chosen.
      const entry = toolbarEntry(action.value);
      // The host chooses an entry only on a menu button (ps/host-lib.ps1 Toolbar-Act); on a plain button it presses the button.
      if (entry !== undefined) {
        // An entry of the button's menu ("value") is judged by its own code or words, never by the button's.
        const e = assessEntry(screen, entry, id, label, queryMenu(target, b));
        if (b?.type === "Menu" || b?.type === "ButtonAndMenu") return e;
        // On a plain button the entry is not chosen and the button is pressed: the button counts, and an entry that names a write still refuses it.
        // A button whose type was not read ("" when SAP GUI did not say) may be either: both must be safe.
        if (e.risk === "commit" && (!b || !PLAIN_BUTTONS.has(b.type ?? "") || commitWord(entry) || commitCode(entry) || actWord(entry) || e.closes)) return e;
      }
      const what = entry === undefined ? `toolbar button "${label}"` : `toolbar button "${label}" with the entry "${entry}"`;
      // Ending the logon, before its code and its words, as any button (assessButton): "Save and Log Off" is refused always.
      const said = b ? [b.text, b.tip] : [id];
      if (endsLogon(...said)) return ending(what, besidesLogoff(false, ...said) ?? (commitCode(id) ? `write (function code ${id})` : undefined));
      // Its code, unless its words say it writes or acts, or the code may be the application's own (core/safe-text.ts codeDecides).
      if (codeDecides(screen.language, id, b?.text, b?.tip)) return { risk: "navigate", reason: what };
      if (commitWord(b?.text, b?.tip) || commitCode(id)) return commit(`toolbar button "${label}" {${id}}`);
      // A button of SAP's own toolbar that opens an object to work on (core/words.ts OPEN_BUTTONS: CJ20N's Open).
      if (b && entry === undefined && opensObject(screen.program, id, b.text, b.tip)) return { risk: "navigate", reason: `${what} opens an object to work on` };
      const safe = b ? safeTexts(screen.language, b.text, b.tip) : undefined;
      if (safe === true) return { risk: "navigate", reason: what };
      return safe ? outweighed(`${what} {${id}}`, safe) : notSafe(`${what} {${id}}`);
    }
    case "tree":
      return action.how === "expand" || action.how === "collapse" ? { risk: "read", reason: `${action.how} a tree node` } : { risk: "navigate", reason: "tree node" };
    case "grid": {
      // A table control's cell is double-clicked with F2 (sendsF2).
      const f2 = sendsF2(action, target) ? assessKey(screen, active, 2, "double-click (F2)") : undefined;
      return f2?.risk === "commit" ? f2 : { risk: "navigate", reason: "grid cell" };
    }
    case "scroll":
      // Moves a list; nothing is chosen or changed.
      return { risk: "read", reason: "scroll" };
    default:
      return commit(`action "${action.do}" is not one the SAP GUI surface knows`);
  }
}
