/**
 * A tab that does not answer: its page holds its script, so no read and no input reaches it (SAP-235). Seen live in
 * the launchpad (bench M5, 2026-12-22): after a Save or a Post the page waited for SAP's answer and held everything
 * meanwhile, and SAP never answered. Every surface of the browser (Web GUI, Fiori, Web Dynpro) reads and acts on a
 * page within a time limit (`answerWithin`): a read that runs out marks the tab frozen, nothing more is sent to it,
 * and the call answers. The next call asks the tab once (`tabAnswers`); any later answer of the frame that did not
 * answer clears the mark.
 */
import type { Frame, Page } from "playwright-core";
import { type Action, ActionError } from "../../core/types.js";
import { within } from "./tab.js";

/**
 * When each tab stopped answering, and the frame whose read ran out (a frame of another site runs apart from the page
 * around it), while none of its reads has answered since: the sessions of all its frames, and the calls that follow,
 * know it.
 */
const frozenSince = new WeakMap<Page, { since: number; frame: Frame }>();
const thawed = (page: Page) => () => void frozenSince.delete(page);

/** How long a tab known not to answer is asked again at the start of a call, before the call says so (ms). */
export const FROZEN_PROBE_MS = 3000;

/** The least time a read is given, whatever the action's own "timeout": a page drawing SAP's answer takes seconds. */
export const MIN_ANSWER_MS = 30_000;

/** When this tab stopped answering; undefined while it answers. */
export const frozenAt = (page: Page): number | undefined => frozenSince.get(page)?.since;

/** A read of `frame` ran out of time at `since`: the tab is known not to answer (also for reads outside a Web GUI session). */
export function markFrozen(page: Page, since: number, frame: Frame): void {
  if (!frozenSince.has(page)) frozenSince.set(page, { since, frame });
}

/** What to do about a tab that does not answer. */
export const FROZEN_NEXT = "Wait for SAP and look again in a minute (sap_look); if the tab stays frozen, ask the user to check it.";

/** How long a tab has not answered, in whole seconds. */
export const frozenFor = (since: number): number => Math.max(1, Math.round((Date.now() - since) / 1000));

/**
 * A tab that does not answer: its page holds its script, so no read and no input reaches it. `since`: when it stopped
 * answering.
 */
export class TabFrozen extends ActionError {
  constructor(readonly since: number) {
    super(`The tab does not answer (no answer for ${frozenFor(since)} s): its page is held (waiting for SAP, or a browser dialog is open in it), and nothing can be read or sent there until it answers. ${FROZEN_NEXT}`);
  }
}

/** A read's fallback for a page it could not read; a tab that does not answer is no such page: TabFrozen goes on. */
export const unlessFrozen =
  <T>(otherwise: T) =>
  (e: unknown): T => {
    if (e instanceof TabFrozen) throw e;
    return otherwise;
  };

/** TabFrozen at once when the tab is known not to answer: called before anything is sent to it. */
export function notFrozen(page: Page): void {
  const since = frozenAt(page);
  if (since !== undefined) throw new TabFrozen(since);
}

/**
 * At the start of a call on a tab known not to answer: one short read (FROZEN_PROBE_MS). TabFrozen when it still does
 * not answer; nothing to do on a tab that answers.
 */
export async function tabAnswers(page: Page, frame?: Frame): Promise<void> {
  const mark = frozenSince.get(page);
  if (mark === undefined) return;
  const since = mark.since;
  // The frame that did not answer is asked (when it is gone: the caller's, else the page's); an error is an answer too
  // (the page was loaded anew).
  const asking = [mark.frame, frame].find((f) => f && !f.isDetached()) ?? page.mainFrame();
  const asked = asking.evaluate(() => true).then(
    () => true,
    () => true,
  );
  void asked.then(thawed(page));
  if (!(await within(asked, FROZEN_PROBE_MS, false))) throw new TabFrozen(since);
}

/**
 * A read of the page (or an input given to it), within `ms`. A page that does not answer in that time holds its
 * script: TabFrozen, and the tab is known as frozen until a read of the frame that did not answer answers, a late one
 * too. An error is no answer: Playwright's own timeouts end in one on a page that holds its script. On a tab known
 * frozen it fails at once. `of`: the frame read.
 */
export function answerWithin<T>(page: Page, p: Promise<T>, of: Frame, ms: number): Promise<T> {
  // The answer of the frame that did not answer (or of any, when that one is gone) thaws the tab: a frame of another
  // site runs apart from it.
  void p.then(
    () => {
      const mark = frozenSince.get(page);
      if (mark && (mark.frame === of || mark.frame.isDetached())) frozenSince.delete(page);
    },
    () => {},
  );
  const since = frozenAt(page);
  if (since !== undefined) return Promise.reject(new TabFrozen(since));
  const t0 = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      markFrozen(page, t0, of);
      reject(new TabFrozen(frozenAt(page) ?? t0));
    }, ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** An action in a few words, for a message about it: `key 8`, `press wnd[0]/tbar[1]/btn[8]`, `okcode /nVA05`. */
export function actionLabel(a: Action): string {
  const arg = a.do === "key" ? (a.key ?? a.value) : a.do === "okcode" ? a.value : a.do === "open" ? a.app : a.id;
  // An entry of a menu button: named with it.
  const entry = typeof a.button === "string" && a.button.trim() && a.id !== undefined ? ` > ${a.button.trim()}` : "";
  return `${a.do}${arg === undefined ? "" : ` ${String(arg)}`}${entry}`.slice(0, 80);
}

/**
 * An answer about a step on a tab that stopped answering, or that took the step late: it says what was sent already,
 * and is passed on as it is (a surface around the frame does not say it again).
 */
export class SentAnswer extends ActionError {}

const MAY_HAVE_SAVED = "If it saves, posts or changes a draft, it may have saved: do not send it again.";

/** How a request that left after the input is said: the step's own (Web GUI counts its step requests), or one after it. */
const leftFor = (own: boolean) => (own ? "its request went to SAP" : "a request went to SAP after it");

/**
 * The answer of an action on a tab that stopped answering: what was sent, and what to do. `given`: the action had
 * started to act on the page; `requested`: a request of the page left for SAP since it started (`own`: the step's own).
 */
export function frozenText(label: string, since: number, given: boolean, requested: boolean, own = true): string {
  const n = frozenFor(since);
  if (!given) return `The tab does not answer (no answer for ${n} s), so ${label} was not sent. ${FROZEN_NEXT}`;
  const what = requested ? `${label} was sent, and ${leftFor(own)}; then the tab stopped answering (no answer for ${n} s)` : `The tab stopped answering while ${label} ran (no answer for ${n} s): whether SAP got it is not known`;
  return `${what}. ${MAY_HAVE_SAVED} ${FROZEN_NEXT}`;
}

/**
 * Did Playwright give the page the input before its own time limit ran out? Its call log says so ("performing click
 * action", a key pressed on the element); a control that was covered, or a page that held its script before, never
 * gets there.
 */
export function inputReached(e: unknown): boolean {
  const log = e instanceof Error ? e.message : String(e);
  // Playwright logs "performing click action" before its check that the point is the control's: another element that
  // takes the click ("intercepts pointer events") stops it, and the click is tried again. Only the last try counts.
  const last = log.slice(log.lastIndexOf("intercepts pointer events") + 1);
  return /performing \w+ action|\w+ action done|elementHandle\.(?:press|type)\(/.test(last);
}

/**
 * Did Playwright's own time limit run out before it performed the input? A click: its last try did not perform it
 * (inputReached). A fill: it never got to the element, or its last check found it not editable, visible or enabled;
 * one that held the page in the middle of the fill ends at the check, with nothing found.
 */
export function inputNotPerformed(e: unknown, kind: "click" | "fill"): boolean {
  const log = e instanceof Error ? e.message : String(e);
  if (!/Timeout \d+ms exceeded/.test(log)) return false;
  if (kind === "click") return !inputReached(e);
  if (!/attempting fill action/.test(log)) return true;
  return /element is not (?:editable|visible|enabled|attached)/.test(log.slice(log.lastIndexOf("waiting for element to be visible, enabled and editable")));
}

/** The answer of an input Playwright gave the page, which took it after its own time limit with no request after it. */
export const reachedLateText = (label: string): string => `${label} reached the page, which took it late. Look at the screen (sap_look) to see what it did before you send it again.`;

/** The answer of an input the page took after its own time limit, once a request went to SAP after it: sent, not failed. */
export const takenLateText = (label: string, own = true): string => `${label} was sent, and ${leftFor(own)}, though the page took it late. ${MAY_HAVE_SAVED} Look at the screen (sap_look) to see what SAP did.`;
