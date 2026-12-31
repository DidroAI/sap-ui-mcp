/**
 * A look's wait asks UI5 at once (0.9.0, the hunt's perf finding F8). ui5Idle slept 100 ms before it first asked UI5's
 * autowaiter: after an action the hold (ACT_HOLD_MS) is longer anyway, but a look on a page nobody touched paid it
 * every time (the first wait of a call, the look's, found the page idle after 100 to 119 ms 5.6 to 5.8 times a Fiori
 * run; timing samples 2026-12-17/18). With `atOnce` the first question comes with no sleep before it. The wait is the
 * same wait: work UI5 has (a timer, a request, a busy model) is waited for, an input the page got less than
 * ACT_HOLD_MS ago holds it to the hold's end (a person's press, FIN-08), and a page where RecordReplay only came in
 * with this call is asked after 100 ms as before (its autowaiter knows nothing of what began before it). Only the
 * driver's wait before a look says `atOnce`: after an action, and after a scroll the look itself made, the first
 * question comes after 100 ms as before.
 *
 * And what the page says of its hold after an action (`sayHeld`, review of #343): for how long the hold alone kept a
 * wait going. The driver watches a press's address that much less (speed.test.ts).
 * Synthetic UI5 (fiori-fixtures) with a stand-in for the autowaiter. On the fake clock: a time measured is the one the
 * wait took by its own timers, so the bounds hold on a loaded machine too.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { useFakeClock } from "../../helpers/advancing-fake-clock.js";
import { installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { ui5Idle } from "../../../src/surfaces/fiori/page/idle.js";

type G = Record<string, unknown>;
const g = globalThis as unknown as G;
/** The hold after an action, as ui5Idle keeps it in the page. */
const ACT_HOLD_MS = 1500;

afterEach(() => {
  removePage();
  delete g.__sapMcpXhr;
});
useFakeClock();
// A press another test file made on this global less than 1.5 s ago would hold the idle waits here (page/idle.ts inActHold).
beforeEach(() => {
  delete g.__sapMcpInput;
});

/**
 * The page: RecordReplay with an autowaiter whose one waiter has work until `busyFor` says (a timer of the app), and a
 * model whose request is open until `requestFor` says. `loaded`: RecordReplay was in the page before this wait.
 * `asked`: when the autowaiter was asked, in ms since the page was made.
 */
function page(o: { loaded?: boolean } = {}) {
  installPage([]);
  const t0 = Date.now();
  let work = 0;
  let request = 0;
  const asked: number[] = [];
  const waiters = [{ name: "timeoutWaiter", waiter: { isEnabled: () => true, hasPending: () => Date.now() < work } }];
  const autoWaiter = {
    getWaiters: () => waiters,
    hasToWait: () => {
      asked.push(Date.now() - t0);
      return waiters.some((w) => w.waiter.hasPending());
    },
  };
  const RR = { waitForUI5: () => Promise.reject(new Error("not used")) };
  let rr = o.loaded !== false;
  const model = { hasPendingRequests: () => Date.now() < request, getMetadata: () => ({ getName: () => "sap.ui.model.odata.v4.ODataModel" }) };
  const sap = g.sap as { ui: { require: (n: unknown, ok?: (x: unknown) => void) => unknown } };
  const base = sap.ui.require;
  sap.ui.require = (n: unknown, ok?: (x: unknown) => void) => {
    if (Array.isArray(n) && n[0] === "sap/ui/test/RecordReplay") {
      rr = true;
      ok?.(RR);
      return undefined;
    }
    if (n === "sap/ui/test/RecordReplay") return rr ? RR : undefined;
    if (n === "sap/ui/test/autowaiter/_autoWaiter") return rr ? autoWaiter : undefined;
    if (n === "sap/ui/core/Component") return { registry: { all: () => ({ app: { oModels: { undefined: model } } }) } };
    return base(n);
  };
  (g.document as { querySelectorAll: (s: string) => unknown[] }).querySelectorAll = () => [];
  return {
    asked,
    /** UI5 has work for `ms` from now (a timer of the app the autowaiter counts). */
    busyFor: (ms: number) => void (work = Date.now() + ms),
    /** A request of the app's model is open for `ms` from now. */
    requestFor: (ms: number) => void (request = Date.now() + ms),
  };
}

/** The wait, and how long it took by its own timers. */
async function wait(o: { atOnce?: boolean } = {}) {
  const t0 = Date.now();
  const note = await ui5Idle({ timeoutMs: 5000, recordReplay: true, ...o });
  return { note, ms: Date.now() - t0 };
}

describe("a look's wait (atOnce): UI5 is asked at once, and waited for as before", () => {
  test("nothing pending: the page is idle at once, not after 100 ms", async () => {
    const p = page();
    const r = await wait({ atOnce: true });
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    expect(r.ms).toBeLessThan(50);
    expect(p.asked[0]).toBeLessThan(50);
  });

  test("a wait after an action (no atOnce): the first question after 100 ms, as before", async () => {
    const p = page();
    const r = await wait();
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    expect(r.ms).toBeGreaterThanOrEqual(100);
    expect(p.asked[0]).toBeGreaterThanOrEqual(100);
  });

  test("UI5 still has work (a timer of the app, 250 ms): waited for", async () => {
    const p = page();
    p.busyFor(250);
    const r = await wait({ atOnce: true });
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    expect(r.ms).toBeGreaterThanOrEqual(250);
    // Asked at once (work: not idle), then every 100 ms as before.
    expect(p.asked[0]).toBeLessThan(50);
    expect(p.asked.length).toBeGreaterThanOrEqual(3);
  });

  test("a request of the app's model is open (the autowaiter has nothing): waited for by the busy state", async () => {
    const p = page();
    p.requestFor(300);
    const r = await wait({ atOnce: true });
    expect(r.note).toStartWith("idle (");
    expect(r.ms).toBeGreaterThanOrEqual(300);
  });

  test("the page got an input 200 ms ago (a person's press): held to the end of its hold, as a wait after an action", async () => {
    const p = page();
    g.__sapMcpInput = { at: Date.now() - 200, on: true };
    const r = await wait({ atOnce: true });
    expect(r.ms).toBeGreaterThanOrEqual(ACT_HOLD_MS - 200);
    // Not asked at once: the first question after 100 ms.
    expect(p.asked[0]).toBeGreaterThanOrEqual(100);
  });

  test("work that begins within the hold (1,100 ms after the input, FIN-08's re-read) is waited for", async () => {
    const p = page();
    g.__sapMcpInput = { at: Date.now(), on: true };
    setTimeout(() => p.busyFor(400), 1100);
    const r = await wait({ atOnce: true });
    expect(r.ms).toBeGreaterThanOrEqual(1500);
  });

  test("RecordReplay comes into the page with this wait: its autowaiter is asked after 100 ms, as before", async () => {
    const p = page({ loaded: false });
    const r = await wait({ atOnce: true });
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    expect(r.ms).toBeGreaterThanOrEqual(100);
    expect(p.asked[0]).toBeGreaterThanOrEqual(100);
    // The next look on that page: at once.
    expect((await wait({ atOnce: true })).ms).toBeLessThan(50);
  });

  test("RecordReplay off (the busy state alone): as before, three looks of the busy state", async () => {
    page();
    const t0 = Date.now();
    const note = await ui5Idle({ timeoutMs: 5000, recordReplay: false, atOnce: true });
    expect(note).toMatch(/^idle \(busy state, \d+ ms\)$/);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(300);
  });
});

// Review of #343. A press's address is watched 300 ms for a route that begins after UI5 said idle. The hold after an
// action is that time already, as far as the hold alone kept the wait going: ui5Idle says for how long it did
// (sayHeld), and the driver watches that much less. After a wait that work ended, nothing is said: the whole watch.
describe("the hold after an action: the page says for how long it alone kept the wait going (sayHeld)", () => {
  /** The wait after an action as the driver asks it; `held`: what the note says of the hold (0: nothing). */
  const waitHeld = async (o: { sayHeld?: boolean; diagnose?: boolean } = { sayHeld: true }) => {
    const t0 = Date.now();
    const note = await ui5Idle({ timeoutMs: 5000, recordReplay: true, ...o });
    return { note, ms: Date.now() - t0, held: Number(/ \[held (\d+) ms\]/.exec(note)?.[1] ?? 0) };
  };
  /** The page got a press now. */
  const pressed = () => void (g.__sapMcpInput = { at: Date.now(), on: true });

  test("UI5 idle at every question: held from the first one to the hold's end", async () => {
    page();
    pressed();
    const r = await waitHeld();
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\) \[held \d+ ms\]$/);
    expect(r.ms).toBeGreaterThanOrEqual(ACT_HOLD_MS);
    // The first question comes after 100 ms: UI5 is known to be idle from then on.
    expect(r.held).toBeGreaterThanOrEqual(ACT_HOLD_MS - 200);
    expect(r.held).toBeLessThanOrEqual(r.ms - 100);
  });

  test("UI5 had work until 1,250 ms after the press (a popup's timer): held only for what was left of the hold", async () => {
    const p = page();
    pressed();
    p.busyFor(1250);
    const r = await waitHeld();
    expect(r.ms).toBeGreaterThanOrEqual(ACT_HOLD_MS);
    // Idle at the question after 1,250 ms, the hold over 1,500 ms after the press: about 200 ms.
    expect(r.held).toBeGreaterThanOrEqual(100);
    expect(r.held).toBeLessThan(300);
  });

  test("work ended the wait, after the hold (2 s) or as the hold ended: nothing held", async () => {
    for (const ms of [2000, 1560]) {
      const p = page();
      pressed();
      p.busyFor(ms);
      const r = await waitHeld();
      expect([ms, r.note]).toEqual([ms, expect.stringMatching(/^idle \(waitForUI5, \d+ ms\)$/)]);
      expect(r.ms).toBeGreaterThanOrEqual(ms);
      removePage();
    }
  });

  test("work that begins within the hold (FIN-08's re-read, 1,100 ms after the press): the time UI5 was idle before it does not count", async () => {
    const p = page();
    pressed();
    setTimeout(() => p.busyFor(250), 1100);
    const r = await waitHeld();
    expect(r.ms).toBeGreaterThanOrEqual(ACT_HOLD_MS);
    // Idle from the question after 1,350 ms on: 100 ms or so, not the 1,000 ms before the re-read.
    expect(r.held).toBeLessThan(250);
  });

  test("a request of the app's model still open when the hold ends (the busy state waits for it): nothing held", async () => {
    const p = page();
    pressed();
    p.requestFor(1800);
    const r = await waitHeld();
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    expect(r.ms).toBeGreaterThanOrEqual(1800);
  });

  test("no hold (nobody pressed): nothing held", async () => {
    page();
    expect((await waitHeld()).note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
  });

  test("not asked: the note as before; asked with diagnose: before what the wait was on", async () => {
    page();
    pressed();
    expect((await waitHeld({})).note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    removePage();
    page();
    pressed();
    expect((await waitHeld({ sayHeld: true, diagnose: true })).note).toMatch(/^idle \(waitForUI5, \d+ ms\) \[held \d+ ms\] \[waited on the hold after an action\]$/);
  });
});
