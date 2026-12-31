/**
 * Actions on a Web GUI screen, run with Playwright: the same JSON actions as
 * the SAP GUI for Windows reader takes.
 *
 *   act(session, action)   one action
 *
 * What surrounds every action is here; its verb is run in actions/ (actions/run.ts).
 *
 * Actions, on an id from the view (full id, short id, or a field's SAP name):
 *   {"do":"set","id":"ctxtVBAK-AUART","value":"OR"}
 *   {"do":"press","id":"wnd[0]/tbar[1]/btn[8]"}
 *   {"do":"key","key":0}                 sendVKey: 0 Enter, 2 F2, 3 Back, 4 F4, 8 F8, 12 Cancel...
 *   {"do":"f4","id":"ctxtVBAK-AUART"}    value help on a field
 *   {"do":"dblclick","id":"..."}         a list line or label (with node/row: tree/grid)
 *   {"do":"check","id":"chkVBAK-AUTLF","value":true}
 *   {"do":"select","id":"tabpT\\06"}     tab, radio button, menu entry (wnd[0]/mbar/menu[1]/menu[0])
 *   {"do":"combo","id":"cmbVBAK-LIFSK","key":"01"}
 *   {"do":"okcode","value":"/nVA03"}
 *   {"do":"tree","id":"shell","node":"7","how":"double|select|expand"}
 *   {"do":"grid","id":"shell","row":0,"col":"VBELN","how":"double|select"}
 *   {"do":"toolbar","id":"shell","button":"&FIND"}
 */
import { windowCheck, windowNote } from "../browser/window.js";
import { closestText, menuSid } from "../../core/ids.js";
import { MAY_GO_ON } from "../../core/reads.js";
import { ActionError, type Action } from "../../core/types.js";
import { debuggerCommand, screenFunctionCode, visible } from "../../guard/words.js";
import { codeOutcome } from "../../guard/code-outcome.js";
import { WEBGUI_DEBUG_NOTE } from "./debugger.js";
import { meantAction } from "./assess.js";
import { closeList } from "./controls.js";
import { collectFiles, watchFiles } from "./files.js";
import { GAVE_UP, gaveUpOn, NO_CANCEL, sentBeforeEnd, stillRunning } from "./running.js";
import { appendNote } from "./trees.js";
import { inPageOutcome, LOCAL_KEY, nothingSent, vkey } from "./keys.js";
import { cellIntoView } from "./lists.js";
import { behindPopup, cancelAsked, hitListHint, popupName, showOnlyHint, terminationIn, topPopup, transactionOf } from "./popups.js";
import { checkBeforeAct, closestTo, connectionLost, connectionText, containerRefusal, freshView, look, resolveIn, tabOfStrip } from "./screen.js";
import { endedText, frozenAt, IDLE_TIMEOUT_MS, MAX_IDLE_TIMEOUT_MS, noTiming, SessionEnded, TabFrozen, timingText, unlessFrozen, type WebGuiSession } from "./session.js";
import { actionLabel, frozenText, SentAnswer, takenLateText } from "../browser/frozen.js";
import { topWindowOpen } from "./page/popups.js";
import { isMenuPath } from "./actions/menus.js";
import { asToolbarButton } from "./reader.js";
import { run } from "./actions/run.js";
import { NOTHING_TO_SAP, headerOf } from "./actions/shared.js";

/** One action. Returns a one-line note of what was done; throws ActionError when it cannot. */
export async function act(session: WebGuiSession, a: Action): Promise<string> {
  const t0 = Date.now();
  session.timing = noTiming();
  session.timingText = undefined;
  session.stayedInPage = false;
  let ok = false;
  try {
    // A click that did not go through in the server's own window, which was minimised and is shown again: once more.
    const done = await actTimed(session, a).catch((e: unknown) => {
      if (!(e instanceof WindowRestored)) throw e;
      return actTimed(session, a).catch((again: unknown) => {
        throw again instanceof WindowRestored ? new ActionError(RESTORED_LOOK) : again;
      });
    });
    ok = true;
    return done;
  } finally {
    session.valueHelp.ran(a, ok);
    session.timingText = timingText(session.timing, Date.now() - t0);
  }
}

/** What an action's answer says when Web GUI still showed its loading sign at the end of its wait (session.ts `unsettled`). */
export const UNSETTLED_NOTE = `(Web GUI still showed its loading sign when the server stopped waiting: the step may not be over. If the screen below is ${MAY_GO_ON}`;

/** What an action's answer says when its wait ended with a request of the page still open that was no step (session.ts `lingering`). */
export const lingeredNote = (ms: number): string =>
  `(A request of the page was still open when Web GUI took input again; the server stopped waiting for it after ${+(ms / 1000).toFixed(1)} s without traffic. The screen below is the page as it is now: if it is ${MAY_GO_ON}`;

/** A click did not go through in the server's own window, which was minimised and is restored now: `act` tries once more. */
class WindowRestored extends Error {}
const RESTORED_LOOK = "The browser window was minimised; it is shown again now, but the action did not go through. Look at the screen (sap_look), then act again.";

async function actTimed(session: WebGuiSession, a: Action): Promise<string> {
  const posts0 = session.allPosts;
  const w0 = Date.now();
  // The action as the answer names it, by the id it acts on once that is known.
  let label = actionLabel(a);
  // The action has started to act on the page (`run`): a tab that stops answering from here on may have taken it.
  let given = false;
  // Web GUI's step requests when it started: one more after that is the action's (a scroll before it is not).
  let steps = session.posts;
  // A long step (a report started with F8) can be given more time: "timeout" in seconds. It bounds every read of the
  // page in this action too (session.ts `answer`).
  const t = Number(a.timeout);
  session.idleTimeoutMs = Number.isFinite(t) && t > 0 ? Math.min(Math.round(t * 1000), MAX_IDLE_TIMEOUT_MS) : IDLE_TIMEOUT_MS;
  try {
    // A tab known not to answer is asked once, briefly: nothing is given to it while it does not answer (SAP-235).
    await session.answering();
    await checkBeforeAct(session);
    // A step an earlier action gave up on is still running: said at once, not after waiting for it (running.ts).
    const busy = stillRunning(session, await session.locked().catch(unlessFrozen(undefined)));
    if (busy) throw new ActionError(busy);
    await session.wake();
    session.timing.wake = Date.now() - w0;
    session.unsettled = false;
    session.lingered = undefined;
    // A type-ahead list left open by the field typed into before covers what is below it.
    // Escape closes it itself, and only it (see the "key" action).
    if (a.do !== "set" && !isEscape(a)) await session.closeSuggestions().catch(() => {});
    // A list that Tab left open (S/4's input history) would take the key itself: Enter would pick an earlier entry.
    if (a.do === "key" && !isEscape(a)) await closeList(session).catch(() => false);
    // The id as the screen holds it now: a handle becomes its full id, one that names several controls is refused.
    const named = a.id !== undefined && String(a.id).trim() && !isMenuPath(String(a.id));
    let mark = session.posts;
    let markAll = session.allPosts;
    await watchFiles(session).catch(() => {});
    const before = named ? await freshView(session) : await freshView(session).catch(() => "");
    // A tab strip: the tab the value names, as assess judged it (asJudged passes that tab's id).
    const tab = named ? tabOfStrip(before, a) : undefined;
    const box = named && !tab ? containerRefusal(before, a) : undefined;
    if (box) throw new ActionError(box);
    const written = tab ? { ...a, id: tab } : named ? asToolbarButton(before, { ...a, id: resolveIn(before, String(a.id)) }) : a;
    // The action the call means on this screen, as assess judged it (assess.ts meantAction): a column's id with a row,
    // a click on a grid, a tree, a list's cell or a field, a button by its text.
    // Read as assess reads it (visible: the word tables' folding), so both find the same control.
    const meant = before ? meantAction(visible(before), written) : { action: written, note: "" };
    const resolved = meant.action;
    // A control of a window behind a popup takes nothing: said at once, with the popup, not after a click has timed out.
    const covered = a.id === undefined ? undefined : behindPopup(before, (menuSid(String(a.id)) ?? String(resolved.id)), a.do);
    if (covered && a.do !== "scroll" && (await session.blocked())) throw new ActionError(covered);
    // The same for a command: the popup in front is named with its buttons, so the answer is enough to close it.
    const inFront = a.do === "okcode" ? topPopup(before) : undefined;
    if (inFront && (await session.blocked()))
      throw new ActionError(
        `The command field is behind a popup, so okcode ${String(a.value ?? "")} was not run: ${popupName(before, inFront)} is open, and SAP takes no command while a popup is open (not /n either). Answer or close the popup first, then send the command again.`,
      );
    const windows = session.windowsOpened;
    // A cell of a table control cut off at the edge of the table's sideways scroll takes no click: the table is moved
    // to show it first (SAP-202). The row and column form finds its cell later and does the same (rowCellAction).
    const sideways = named && CELL_ACTS.test(a.do) && (a.row === undefined || a.row === null) ? await cellIntoView(session, String(resolved.id)) : "";
    // What the scroll sent SAP is not the action's: "nothing was sent" is judged on the action alone.
    if (sideways) {
      mark = session.posts;
      markAll = session.allPosts;
    }
    label = actionLabel(resolved);
    given = true;
    steps = session.posts;
    const done = await run(session, resolved).then((d) => appendNote(d, `${meant.note}${sideways}`)).catch((e: unknown) => {
      // An id that names nothing: the closest ones of the screen, by name and label, so the next call can be right.
      if (e instanceof ActionError && before && /^No control "[^"]*" on this screen\. /.test(e.message)) {
        const close = closestTo(before, String(a.id ?? ""));
        if (close.length) throw new ActionError(e.message.replace(/ on this screen\. /, ` on this screen${closestText(close)}. `));
      }
      throw e;
    });
    // Said only when no frame of the page sent a request either: a request this session does not count as Web GUI's
    // (a Web Dynpro frame taken for Web GUI, live 2026-12-06: Enter reached SAP and the answer said nothing was sent)
    // leaves what SAP got unknown.
    let nothing = session.posts === mark && session.allPosts === markAll && !done.endsWith(NOTHING_TO_SAP) ? nothingSent(resolved) : undefined;
    // "Nothing was sent" is checked twice before it is said: once more for a request that left late, then by
    // the screen itself. Said wrongly, the agent's next action goes to a screen it has not seen.
    // A box that was already as asked: nothing is waiting in the page for SAP either.
    if (nothing?.startsWith("(Set in the page") && /nothing changed/.test(done)) nothing = undefined;
    // A dropdown can carry a function code of its own, whose request may leave a moment later.
    if (nothing?.startsWith("(Set in the page") && a.do === "combo" && (await session.sentLate(mark, false, markAll))) nothing = undefined;
    if (nothing?.startsWith("Nothing was sent")) {
      // Enter and a command always send a request: only one says they were sent, not a file the page loads meanwhile.
      const sends = resolved.do === "okcode" || (resolved.do === "key" && vkey(a.key ?? a.value) === "Enter");
      if (await session.sentLate(mark, sends, markAll)) nothing = undefined;
      else if (before) {
        const now = await look(session).catch(() => "");
        if (now && headerOf(now) !== headerOf(before)) nothing = undefined;
        else nothing = inPageOutcome(before, now) ?? nothing;
      }
    }
    // A key the popup in front has no function for: the answer names the popup, the key did not reach the window behind it.
    // (A key written as a button's text was that button's press, meantAction: no key.)
    const front = nothing?.startsWith("Nothing was sent") && resolved.do === "key" && !LOCAL_KEY.test(vkey(a.key ?? a.value)) ? topPopup(before) : undefined;
    if (front) nothing = `Nothing was sent to SAP: the popup ${popupName(before, front)} is open and this key does nothing on it.${hitListHint(front)}`;
    // A file SAP wrote with this step (an export to a "local file") is copied out of the browser and named (files.ts).
    const files = await collectFiles(session).catch(() => [] as string[]);
    // A press SAP answered with Cancel's question ("Cancel editing of properties?", GitHub #80): said instead of "pressed".
    // Read again only when a window opened above the pressed button's.
    const asked =
      resolved.do === "press" && before && session.posts !== mark && (await session.evaluate(topWindowOpen).catch(() => 0)) > (topPopup(before)?.n ?? 0)
        ? cancelAsked(before, await look(session).catch(() => ""), String(resolved.id))
        : undefined;
    // A row of a value help that takes none (its OK greyed out): said now, not after Enter or OK has failed (SAP-158).
    const hitList = resolved.do === "grid" ? topPopup(before) : undefined;
    const only = hitList && String(resolved.id) === `wnd[${hitList.n}]/shell/gridRESULT` ? showOnlyHint(hitList) : "";
    let note = [asked ?? done, ...(nothing ? [nothing] : []), ...(only ? [only] : []), ...files].join("\n");
    // Said with the note, as a fact and not as its words: a batch reads it (batch.ts stopAfter, SAP-144).
    session.stayedInPage = !!nothing && session.posts === mark && session.allPosts === markAll && session.windowsOpened === windows;
    // SAP answered in another browser window (the Fiori launchpad, a document): the agent is told, this tab is the session still.
    if (session.windowsOpened > windows) {
      const address = session.openedAddress(session.windowsOpened - 1);
      note = `${[done, ...files].join("\n")}\n(SAP opened another browser window${address ? `: ${address}` : ""}. It is not this SAP session: the screen below is this session's, and sap_sessions lists what the server can drive.)`;
    }
    // What the agent set in this transaction counts as unsaved until SAP says it saved; a command that
    // leaves the transaction drops it without a question, and the answer says so.
    if (/^(set|check|combo)$/.test(a.do) && !/(nothing changed|already chosen|entries: |has no entries)/.test(done)) session.unsaved.typed(before);
    // A function code alone inside a transaction: what it did, from the screen, since what a code means differs between
    // screens and systems (GitHub #236: UER1 opened a tab, and the answer said only "okcode UER1").
    if (a.do === "okcode" && before && !nothing && session.posts !== mark && screenFunctionCode(String(a.value ?? "").trim(), /\bPROGRAM (\S+)/.exec(before)?.[1])) {
      const outcome = codeOutcome(`okcode ${String(a.value ?? "").trim()}`, before, await look(session).catch(() => ""));
      if (outcome) note = `${note}\n${outcome}`;
    }
    // "/h": Web GUI says "Debugging switched on" whether or not it will stop (debugger.ts).
    if (a.do === "okcode" && debuggerCommand(String(a.value ?? "")) && session.posts !== mark) note = `${note}\n${WEBGUI_DEBUG_NOTE}`;
    if (a.do === "okcode" && /^\/n/i.test(String(a.value ?? "")) && session.posts !== mark) {
      const lost = session.unsaved.left();
      if (lost) note = `${note}\n${lost}`;
    }
    // A termination message that was confirmed: SAP has ended the transaction, and the answer says so
    // (the screen that follows is the start screen or the menu, with no word about it).
    const ended = terminationIn(before);
    if (ended !== undefined && !nothing) {
      const after = await look(session).catch(() => "");
      if (after && terminationIn(after) === undefined)
        note = `${note}\nSAP ended transaction ${transactionOf(before)} after the termination message "${ended}": input that was not saved there is lost. The screen below is where SAP went; start the transaction again to retry.`;
    }
    if (session.unsettled) note = `${note}\n${UNSETTLED_NOTE}`;
    else if (session.lingered !== undefined) note = `${note}\n${lingeredNote(session.lingered)}`;
    // A read after the step ran out of time (and was let go): the tab stopped answering after the step was sent.
    const since = frozenAt(session.page);
    if (since !== undefined) throw new TabFrozen(since);
    return note;
  } catch (e) {
    // A failure once the action acts on the page (an input that timed out, a menu row that "could not be clicked"):
    // the page may have taken the input and stopped answering (a handler that holds the page). Asked once, within the
    // action's time: "did not go through" or "nothing was chosen" would be untrue then.
    if (given && frozenAt(session.page) === undefined) await session.locked().catch(() => undefined);
    // The tab stopped answering (SAP-235): what was sent, and that it is not to be sent again. Whatever failed meanwhile
    // (a click that timed out) failed for that reason.
    const since = e instanceof TabFrozen ? e.since : frozenAt(session.page);
    if (since !== undefined) {
      // A step request of Web GUI's own since the action began to act; a POST of another frame (the launchpad's) is not.
      const requested = session.posts > steps;
      // The step may still be running when the tab answers again: the next action is told so (running.ts).
      if (given) gaveUpOn(session, label, w0);
      throw new SentAnswer(frozenText(label, since, given, requested));
    }
    // The session ended while the step was waited for (SAP's page of a session that is gone), after its request had
    // left: SAP may have run it. Said here, in every look and in the next actions, so that it is checked after the new
    // logon before it is sent again (review of #349).
    if (given && session.posts > steps && e instanceof SessionEnded) {
      gaveUpOn(session, label, w0);
      throw new SentAnswer(`${endedText(e.said)}${sentBeforeEnd(session)}`);
    }
    // A failure that would say nothing happened ("did not go through", "Nothing was chosen"), while a step request of
    // Web GUI's own left once the action began to act: the page took the input late (it held its script for a while),
    // and SAP has it. Said so, and the step is not to be sent again.
    if (given && session.posts > steps && (!(e instanceof ActionError) || /did not go through|Nothing was chosen/.test(e.message))) {
      gaveUpOn(session, label, w0);
      throw new SentAnswer(takenLateText(label));
    }
    // SAP outlasted the wait: the step goes on, and the next action is told so without waiting (running.ts).
    if (e instanceof ActionError && e.message.startsWith(GAVE_UP)) {
      gaveUpOn(session, actionLabel(a), w0);
      throw new ActionError(`${e.message} ${NO_CANCEL}`);
    }
    // A click that timed out because the connection dropped meanwhile: said as that, with what to do.
    const err = tidy(e);
    if (/did not go through/.test(err.message)) {
      const lost = await connectionLost(session);
      if (lost) throw new ActionError(`${err.message.split(". ")[0]}: ${connectionText(lost)}`);
      // Or the window is minimised (GitHub #137): Chrome paints nothing there. Tried once more only when nothing reached SAP.
      const win = await windowCheck(session.page);
      // Tried once more only when nothing went out: no request, and Playwright never got to perform the click.
      if (win === "restored") throw session.allPosts === posts0 && !/performing/i.test(e instanceof Error ? e.message : "") ? new WindowRestored() : new ActionError(RESTORED_LOOK);
      // Minimised: that is the reason, not what Playwright saw over the control.
      if (win === "minimised") throw new ActionError(`${err.message.split(". ")[0]}. ${windowNote(win)}`);
      const note = windowNote(win);
      if (note) throw new ActionError(`${err.message} ${note}`);
    }
    throw err;
  } finally {
    session.view = undefined;
    session.idleTimeoutMs = IDLE_TIMEOUT_MS;
  }
}

/** Is the action the Escape key (also as key 12 or F12, Cancel)? */
function isEscape(a: Action): boolean {
  if (a.do !== "key") return false;
  try {
    return vkey(a.key ?? a.value) === "Escape";
  } catch {
    return false;
  }
}

/** Actions on one cell: a table control's cell cut off at the edge of its sideways scroll is moved into view first. */
const CELL_ACTS = /^(set|check|focus|f4|press|click|dblclick|select)$/;

/** Playwright's errors carry a long call log: keep the first line, and say what blocks when a popup covers the control. */
function tidy(e: unknown): Error {
  if (e instanceof ActionError) return e;
  const message = e instanceof Error ? e.message : String(e);
  const first = plainTimeout(message.split("\n")[0] ?? message);
  if (message.includes("intercepts pointer events")) return new ActionError(`${first} ${coveredBy(message)}`);
  return new ActionError(first);
}

/** Playwright's "locator.click: Timeout 10000ms exceeded." (or "click: ...") in the words of the answer: nothing of the tool's insides. */
export function plainTimeout(line: string): string {
  const m = /^(?:(?:locator|page|frame|elementHandle)\.(\w+)|(click|dblclick|fill|pressSequentially|type|press|check|uncheck|hover|selectOption|focus|tap)): Timeout (\d+)ms exceeded\.?/.exec(line);
  if (!m) return line;
  const how = m[1] ?? m[2];
  const what = how === "click" || how === "dblclick" ? "The click on the control" : how === "fill" || how === "pressSequentially" || how === "type" ? "Typing into the control" : "The action on the control";
  return `${what} did not go through within ${Math.round(Number(m[3]) / 1000)} s.`;
}

/**
 * What Playwright saw over the control it could not click, from its call log
 * (`<div id="urPopupWindowBlockLayer" ...> intercepts pointer events`): a
 * popup's layer, an open menu or list, or another control of the screen.
 */
export function coveredBy(log: string): string {
  const tag = /<([^\n]*?)>(?:[^\n]*?<\/[a-z]+>)? (?:from <[^\n]*?> subtree )?intercepts pointer events/.exec(log)?.[1] ?? "";
  if (/urPopupWindowBlockLayer|sesTimeoutPopupWindow/.test(tag)) return "A popup window covers this control: look at the screen and answer the popup first.";
  if (/ct="POMN|lsMnu|urMnu|role="menu/.test(tag)) return 'An open menu covers this control: {"do":"key","key":"Escape"} closes the menu, then act again.';
  if (/role="listbox"|lsListbox|ct="LIB/.test(tag)) return 'The open list of a dropdown or of a field\'s earlier entries covers this control. Escape closes it only from its own field (from elsewhere it is SAP\'s Cancel): set that field again, then {"do":"key","key":"Escape"}, then act again.';
  const sid = /SID:'((?:[^'\\]|\\.)*)'/.exec(tag)?.[1]?.replace(/\\\\/g, "\\");
  if (sid) return `Another control of the screen is drawn over it (${sid}) and takes the click. Look at the screen: the control may be scrolled out of its table or area.`;
  return "Something is drawn over this control and takes the click (a popup, an open menu or list, or another part of the screen): look at the screen first.";
}
