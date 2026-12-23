/**
 * When a Web Dynpro screen is done after an action.
 *
 * Web Dynpro answers an event (a click, a value that changed) with a POST
 * from its frame and shows its busy indicator (`#ur-loading`) while it
 * waits; some events wait in its queue a moment before they leave. An
 * action is over when, after the request had time to start, no request of
 * the frame (or of a frame inside it) is in flight, the busy indicator is
 * hidden, and nothing has moved for a quiet period. Other frames of the tab
 * are left out: a Fiori launchpad around a Web Dynpro app keeps its own
 * connections open and is never quiet.
 */
import type { Frame, Page, Request } from "playwright-core";
import { answerWithin, MIN_ANSWER_MS, notFrozen, unlessFrozen } from "../browser/frozen.js";

/** How long a request may take to leave after a click or a key: Web Dynpro's queue holds some events a moment. */
export const LEAD_MS = 400;
/** How long nothing must move before the screen counts as done. */
export const QUIET_MS = 150;
/** How long an action waits for its round trip before it says the app is still working. */
export const IDLE_TIMEOUT_MS = 60_000;
/**
 * Waits a test shortens for its own page (none in production), so that tests on other pages can run at the same time
 * with their waits unchanged: the round trip's timeout, a click's (act.ts CLICK_MS), and the lead after wheel turns
 * (act.ts WHEEL_LEAD_MS).
 */
export interface WdaPageWaits {
  idleMs?: number;
  clickMs?: number;
  wheelLeadMs?: number;
  /** How long a read of the page or an input to it may take before the tab counts as not answering (wdaAnswerMs). */
  answerMs?: number;
}
/** The wait an action takes by default (tests shorten it), and in `pages` the waits a test set for one page. */
export const wdaWait = { idleMs: IDLE_TIMEOUT_MS, pages: new WeakMap<Page, WdaPageWaits>() };
/** The waits a test set for the frame's page (wdaWait.pages): none in production. */
export function wdaPageWaits(frame: Frame): WdaPageWaits {
  try {
    return wdaWait.pages.get(frame.page()) ?? {};
  } catch {
    return {};
  }
}
/**
 * How long a read of the frame's page or an input to it may take before the tab counts as not answering (SAP-235): the
 * action's wait, MIN_ANSWER_MS at least.
 */
export function wdaAnswerMs(frame: Frame): number {
  const w = wdaPageWaits(frame);
  return w.answerMs ?? Math.max(w.idleMs ?? wdaWait.idleMs, MIN_ANSWER_MS);
}

/**
 * A read of the frame (or an input to it) within wdaAnswerMs, or `ms`: TabFrozen when it does not answer; never sent
 * to a tab known not to answer.
 */
export function wdaAnswer<T>(frame: Frame, run: () => Promise<T>, ms = wdaAnswerMs(frame)): Promise<T> {
  const page = frame.page();
  try {
    notFrozen(page);
  } catch (e) {
    return Promise.reject(e);
  }
  return answerWithin(page, Promise.resolve().then(run), frame, ms);
}

/**
 * What is left of an action's wait for a read after an input began at `since`: wdaAnswerMs less the time gone,
 * MIN_ANSWER_MS at least (a test's own read limit as it is).
 */
export function wdaAnswerLeft(frame: Frame, since: number): number {
  const own = wdaPageWaits(frame).answerMs;
  return own ?? Math.max(MIN_ANSWER_MS, wdaAnswerMs(frame) - (Date.now() - since));
}

const POLL_MS = 25;
/** While a round trip is under way, how often the page is asked whether it answers (wdaIdle). */
const ASK_EVERY_MS = 2000;
/** Request types that stay open while the app is idle. */
const STREAMS = new Set(["eventsource", "websocket"]);

interface Traffic {
  /** Requests in flight, with the frame that made them. */
  inflight: Map<Request, Frame | null>;
  /** When each frame last started or ended a request (also for the frames around it). */
  last: WeakMap<Frame, number>;
  /** How many requests each frame (with the frames inside it) started. */
  started: WeakMap<Frame, number>;
  /** How many of those were no read (not GET, HEAD or OPTIONS) to the frame's own site: Web Dynpro's round trips, which SAP acts on. */
  sent: WeakMap<Frame, number>;
}
const trafficOf = new WeakMap<Page, Traffic>();

const frameOf = (r: Request): Frame | null => {
  try {
    return r.frame();
  } catch {
    // A request without a frame (a service worker).
    return null;
  }
};

/** Is `url` on the site of the frame's page (not an analytics or telemetry site)? */
function sameSite(url: string, f: Frame | null): boolean {
  try {
    return !!f && new URL(url).origin === new URL(f.url()).origin;
  } catch {
    return false;
  }
}

/** The frame and the frames around it. */
function* upFrom(f: Frame | null): Generator<Frame> {
  for (let x = f; x; x = x.parentFrame()) yield x;
}

/** Counts the page's requests by frame, from the first use on. */
export function watchWda(page: Page): Traffic {
  const known = trafficOf.get(page);
  if (known) return known;
  const t: Traffic = { inflight: new Map(), last: new WeakMap(), started: new WeakMap(), sent: new WeakMap() };
  const touch = (f: Frame | null, start: boolean, sent = false) => {
    const now = Date.now();
    for (const x of upFrom(f)) {
      t.last.set(x, now);
      if (start) t.started.set(x, (t.started.get(x) ?? 0) + 1);
      if (sent) t.sent.set(x, (t.sent.get(x) ?? 0) + 1);
    }
  };
  page.on("request", (r) => {
    // A stream that stays open (server-sent events, a socket) is no round trip: counted, the frame would never be quiet.
    if (STREAMS.has(r.resourceType())) return;
    const f = frameOf(r);
    t.inflight.set(r, f);
    touch(f, true, !/^(GET|HEAD|OPTIONS)$/i.test(r.method()) && sameSite(r.url(), f));
  });
  const done = (r: Request) => {
    if (STREAMS.has(r.resourceType())) return;
    const f = t.inflight.get(r) ?? frameOf(r);
    t.inflight.delete(r);
    touch(f, false);
  };
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  trafficOf.set(page, t);
  return t;
}

/** Requests in flight from the frame or a frame inside it. */
function inflight(t: Traffic, frame: Frame): number {
  let n = 0;
  for (const f of t.inflight.values()) for (const x of upFrom(f)) if (x === frame) n++;
  return n;
}

/** Has the frame (or a frame inside it) a request in flight? Counted from the page's first use (watchWda). */
export function wdaInFlight(frame: Frame): boolean {
  try {
    return inflight(watchWda(frame.page()), frame) > 0;
  } catch {
    // A frame without a page that reports its requests: its busy indicator alone tells.
    return false;
  }
}

/** Runs in the page: is Web Dynpro's busy indicator (`#ur-loading`) on show? */
export function loadingShown(): boolean {
  const e = document.getElementById("ur-loading");
  if (!e) return false;
  const s = getComputedStyle(e);
  return s.display !== "none" && s.visibility !== "hidden";
}

/**
 * Is Web Dynpro's busy indicator on show? False when the frame cannot be read (it is being replaced); TabFrozen when it
 * does not answer within wdaAnswerMs (its page holds its script, SAP-235).
 */
export async function wdaBusy(frame: Frame, ms?: number): Promise<boolean> {
  return wdaAnswer(frame, () => frame.evaluate(loadingShown), ms).catch(unlessFrozen(false));
}

/** A mark to wait from: what the frame had started before the action. */
export function wdaMark(frame: Frame): number {
  return watchWda(frame.page()).started.get(frame) ?? 0;
}

/** What the frame had sent SAP (its round trips, no reads): an action's mark for wdaSentSince. */
export function wdaSentMark(frame: Frame): number {
  try {
    return watchWda(frame.page()).sent.get(frame) ?? 0;
  } catch {
    return 0;
  }
}

/** Has the frame sent SAP a round trip since `mark` (wdaSentMark)? */
export function wdaSentSince(frame: Frame, mark: number): boolean {
  return wdaSentMark(frame) > mark;
}

/**
 * Waits until the frame is done after an action that began at `mark` (wdaMark before the action): "idle", or
 * the words that say it is still working after `timeoutMs`.
 */
export async function wdaIdle(frame: Frame, mark: number, timeoutMs = wdaPageWaits(frame).idleMs ?? wdaWait.idleMs, leadMs = LEAD_MS): Promise<string> {
  const t = watchWda(frame.page());
  const t0 = Date.now();
  // The request may leave a moment after the click: wait for it, or for the busy indicator, as long as the lead.
  while (Date.now() - t0 < leadMs) {
    if ((t.started.get(frame) ?? 0) > mark || (await wdaBusy(frame))) break;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  // While a round trip is under way the page is asked, apart from the wait, whether it answers: a page that holds its
  // script on the request (it waits for SAP, SAP-235) does not, and is known as frozen after wdaAnswerMs; one that
  // waits for SAP the usual way answers at once.
  let asked: Promise<unknown> | undefined;
  let askedAt = 0;
  for (;;) {
    if (frame.isDetached()) return "idle";
    notFrozen(frame.page());
    const quiet = inflight(t, frame) === 0 && Date.now() - (t.last.get(frame) ?? 0) >= QUIET_MS;
    if (quiet && !(await wdaBusy(frame))) return "idle";
    if (!quiet && !asked && Date.now() - askedAt >= ASK_EVERY_MS) {
      askedAt = Date.now();
      asked = wdaBusy(frame).then(
        () => (asked = undefined),
        () => {},
      );
    }
    if (Date.now() - t0 >= timeoutMs) {
      // A round trip that outlasts the wait: SAP still works, or the page holds its script on it. The page's answer
      // to the question asked meanwhile says which (TabFrozen when it does not answer).
      await asked;
      notFrozen(frame.page());
      return `Web Dynpro is still working after ${Math.round(timeoutMs / 1000)} s: look again in a moment`;
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}
