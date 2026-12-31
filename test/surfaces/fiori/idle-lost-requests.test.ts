/**
 * RecordReplay's autowaiter counts a request open until it sees its readyState 4 event. The launchpad's XHR logon
 * wrapper swallows that event for some $batch requests: the autowaiter then waits on them for the page's life, and
 * every waitForUI5 after a row press or an open that had worked ran 15 s out (field test 2026-12-12, F14). The wait
 * ends once every request sent has ended by its readyState and nothing else is pending or busy; a request still
 * open, a 401 (a logon that expired: the driver asks SAP), or other work pending is waited for as before.
 * Synthetic UI5 (fiori-fixtures) with a fake autowaiter that tracks requests by their events, as UI5's does. On the
 * fake clock: the waits that run out (600 ms) and the requests' own times take no real time, and a time measured is
 * the one the wait took by its own timers, so its upper bound holds on a loaded machine too.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { trimNote } from "../../../src/act/batch.js";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import type { SessionInfo } from "../../../src/core/types.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { useFakeClock } from "../../helpers/advancing-fake-clock.js";
import { installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { FIORI_LOGGED_OFF } from "../../../src/surfaces/fiori/session.js";
import { ui5Idle } from "../../../src/surfaces/fiori/page/idle.js";

type G = Record<string, unknown>;
const g = globalThis as unknown as G;

afterEach(() => {
  removePage();
  delete g.XMLHttpRequest;
  delete g.__sapMcpXhr;
});
useFakeClock();
// A press another test file made on this global less than 1.5 s ago would hold the idle waits here (page/idle.ts inActHold).
beforeEach(() => {
  delete g.__sapMcpInput;
});

/** An XMLHttpRequest that ends `ms` after send with `status`; `swallow`: its readyState 4 event never reaches listeners. */
class FakeXhr {
  static ms = 50;
  static status = 202;
  static swallow = true;
  static headers: Record<string, string> = {};
  readyState = 0;
  status = 0;
  private headers: Record<string, string> = {};
  private on: (() => void)[] = [];
  open() {
    this.readyState = 1;
  }
  getResponseHeader(name: string) {
    return this.headers[name.toLowerCase()] ?? null;
  }
  addEventListener(type: string, f: () => void) {
    if (type === "readystatechange") this.on.push(f);
  }
  send() {
    const swallow = FakeXhr.swallow;
    const status = FakeXhr.status;
    const headers = FakeXhr.headers;
    if (FakeXhr.ms >= 0)
      setTimeout(() => {
        this.readyState = 4;
        this.status = status;
        this.headers = headers;
        if (!swallow) for (const f of this.on) f.call(this);
      }, FakeXhr.ms);
  }
}

/**
 * The page: the fake XHR, and RecordReplay with an autowaiter whose request waiter hooks send when it loads (as
 * UI5's does) and drops a request on its readyState 4 event. `others`: what the other waiters report pending.
 * `loaded`: RecordReplay was in the page before.
 */
function page(o: { others?: Record<string, () => boolean>; loaded?: boolean } = {}) {
  installPage([]);
  FakeXhr.ms = 50;
  FakeXhr.status = 202;
  FakeXhr.swallow = true;
  FakeXhr.headers = {};
  const X = class extends FakeXhr {};
  g.XMLHttpRequest = X;
  const open: object[] = [];
  const hook = () => {
    const send = X.prototype.send;
    X.prototype.send = function (this: FakeXhr) {
      const e = {};
      open.push(e);
      this.addEventListener("readystatechange", function (this: FakeXhr) {
        if (this.readyState === 4) open.splice(open.indexOf(e), 1);
      });
      return send.call(this);
    };
  };
  const waiters = [
    { name: "xhrWaiter", waiter: { isEnabled: () => true, hasPending: () => open.length > 0 } },
    ...Object.entries(o.others ?? {}).map(([name, hasPending]) => ({ name, waiter: { isEnabled: () => true, hasPending } })),
  ];
  const autoWaiter = { getWaiters: () => waiters, hasToWait: () => waiters.some((w) => w.waiter.hasPending()) };
  // As UI5's: one wait at a time; another while one runs fails at once.
  let running = false;
  const RR = {
    waitForUI5: ({ timeout }: { timeout: number }) =>
      new Promise<void>((ok, no) => {
        if (running) return no(new Error("waitAsync is already running and cannot be called again at this moment"));
        running = true;
        const t0 = Date.now();
        const end = (e?: Error) => {
          running = false;
          e ? no(e) : ok();
        };
        const poll = () => (!autoWaiter.hasToWait() ? end() : Date.now() - t0 > timeout ? end(new Error("timeout")) : setTimeout(poll, 100));
        poll();
      }),
  };
  let rr = !!o.loaded;
  if (rr) hook();
  const sap = g.sap as { ui: { require: (n: unknown, ok?: (x: unknown) => void) => unknown } };
  const base = sap.ui.require;
  sap.ui.require = (n: unknown, ok?: (x: unknown) => void) => {
    if (Array.isArray(n) && n[0] === "sap/ui/test/RecordReplay") {
      if (!rr) hook();
      rr = true;
      ok?.(RR);
      return undefined;
    }
    if (n === "sap/ui/test/RecordReplay") return rr ? RR : undefined;
    if (n === "sap/ui/test/autowaiter/_autoWaiter") return rr ? autoWaiter : undefined;
    if (n === "sap/ui/core/Component") return { registry: { all: () => ({}) } };
    return base(n);
  };
  (g.document as { querySelectorAll: (s: string) => unknown[] }).querySelectorAll = () => [];
  /** Sends a request as the app does. */
  const request = () => {
    const x = new (g.XMLHttpRequest as typeof FakeXhr)();
    x.open();
    x.send();
    return x;
  };
  return { open, request };
}

test("a request whose end the autowaiter missed is not waited for", async () => {
  const p = page();
  await ui5Idle({ timeoutMs: 100, recordReplay: true }); // RecordReplay comes into the page
  p.request();
  await new Promise((r) => setTimeout(r, 100));
  expect(p.open).toHaveLength(1); // the autowaiter still counts it
  const t0 = Date.now();
  const r = await ui5Idle({ timeoutMs: 5000, recordReplay: true });
  expect(r).toStartWith("idle (requests and busy state, ");
  expect(Date.now() - t0).toBeLessThan(1500);
  // and quiet: the answer leaves a short wait out
  expect(trimNote(`press; ${r}`, undefined, true)).toBe("press");
});

// Review of #343: for how long the hold after an action alone kept the wait going (ui5Idle's sayHeld; a press's address
// is watched that much less). On a page with a lost request the autowaiter never says idle: the wait would have ended
// at the second question that found only such requests, and the hold counts from there.
test("a press on a page with a lost request: the hold alone kept the wait going from the second question that found only that request", async () => {
  const held = (note: string) => Number(/ \[held (\d+) ms\]$/.exec(note)?.[1] ?? 0);
  const p = page();
  await ui5Idle({ timeoutMs: 100, recordReplay: true });
  p.request();
  await new Promise((r) => setTimeout(r, 100));
  g.__sapMcpInput = { at: Date.now(), on: true };
  const t0 = Date.now();
  const r = await ui5Idle({ timeoutMs: 5000, recordReplay: true, sayHeld: true });
  expect(r).toMatch(/^idle \(requests and busy state, \d+ ms\) \[held \d+ ms\]$/);
  expect(Date.now() - t0).toBeGreaterThanOrEqual(1500);
  expect(held(r)).toBeGreaterThanOrEqual(1100);
  expect(held(r)).toBeLessThanOrEqual(Date.now() - t0 - 200);
  // A request really open until 1,250 ms after the next press: held only from the second question after it ended.
  FakeXhr.ms = 1250;
  g.__sapMcpInput = { at: Date.now(), on: true };
  p.request();
  const late = await ui5Idle({ timeoutMs: 5000, recordReplay: true, sayHeld: true });
  expect(late).toStartWith("idle (requests and busy state, ");
  expect(held(late)).toBeLessThan(250);
  // No press: the wait ends at that second question, and nothing was held.
  await new Promise((r) => setTimeout(r, 1500));
  expect(await ui5Idle({ timeoutMs: 5000, recordReplay: true, sayHeld: true })).toMatch(/^idle \(requests and busy state, \d+ ms\)$/);
});

test("waits in a row: each ends on its own (none left running to fail the next)", async () => {
  const p = page();
  await ui5Idle({ timeoutMs: 100, recordReplay: true });
  for (let i = 0; i < 3; i++) {
    p.request();
    await new Promise((r) => setTimeout(r, 100));
    expect(await ui5Idle({ timeoutMs: 5000, recordReplay: true })).toStartWith("idle (requests and busy state, ");
  }
  FakeXhr.swallow = false;
  p.open.length = 0;
  p.request();
  expect(await ui5Idle({ timeoutMs: 5000, recordReplay: true })).toStartWith("idle (waitForUI5, ");
});

test("a request still open is waited for, until it ends", async () => {
  const p = page();
  await ui5Idle({ timeoutMs: 100, recordReplay: true });
  FakeXhr.ms = 900;
  p.request();
  const t0 = Date.now();
  const r = await ui5Idle({ timeoutMs: 5000, recordReplay: true });
  expect(r).toStartWith("idle (requests and busy state, ");
  expect(Date.now() - t0).toBeGreaterThanOrEqual(850);
});

test("a request that never ends: the wait runs out and says on what", async () => {
  const p = page();
  await ui5Idle({ timeoutMs: 100, recordReplay: true });
  FakeXhr.ms = -1;
  p.request();
  const r = await ui5Idle({ timeoutMs: 600, recordReplay: true });
  expect(r).toStartWith("idle (busy state; UI5 still waits on a request, ");
});

test("a request answered 401 (a logon that expired) is not taken for one lost: the wait runs out, the driver asks SAP", async () => {
  const p = page();
  await ui5Idle({ timeoutMs: 100, recordReplay: true });
  FakeXhr.status = 401;
  p.request();
  const r = await ui5Idle({ timeoutMs: 600, recordReplay: true });
  expect(r).toContain("UI5 still waits on");
});

test("other work pending (a timer) is still waited for", async () => {
  const p = page({ others: { timeoutWaiter: () => true } });
  await ui5Idle({ timeoutMs: 100, recordReplay: true });
  p.request();
  await new Promise((r) => setTimeout(r, 100));
  const r = await ui5Idle({ timeoutMs: 600, recordReplay: true });
  expect(r).toStartWith("idle (busy state; UI5 still waits on a timer, ");
});

test("a page where RecordReplay already was: requests from before are not known, not trusted until the autowaiter once waits on none", async () => {
  const p = page({ loaded: true });
  p.request();
  await new Promise((r) => setTimeout(r, 100));
  // the request the autowaiter counts may be one sent before the tracker went in: still open for all it knows
  expect(await ui5Idle({ timeoutMs: 600, recordReplay: true })).toContain("UI5 still waits on");
  expect(await ui5Idle({ timeoutMs: 600, recordReplay: true })).toContain("UI5 still waits on");
  // once the autowaiter waits on no request, the tracker has seen all there is: trusted from then on
  p.open.length = 0;
  expect(await ui5Idle({ timeoutMs: 5000, recordReplay: true })).toStartWith("idle (waitForUI5, ");
  p.request();
  await new Promise((r) => setTimeout(r, 100));
  expect(await ui5Idle({ timeoutMs: 5000, recordReplay: true })).toStartWith("idle (requests and busy state, ");
});

for (const [what, status, headers] of [
  ["a network error (a cross-origin redirect to the IdP)", 0, {}],
  ["a logon page (text/html)", 200, { "content-type": "text/html; charset=utf-8" }],
  ["a logon page (x-sap-login-page)", 200, { "x-sap-login-page": "1" }],
  ["403", 403, {}],
] as const)
  test(`a request that ended as a logon challenge, ${what}, is not taken for one lost: the driver asks SAP`, async () => {
    const p = page();
    await ui5Idle({ timeoutMs: 100, recordReplay: true });
    FakeXhr.status = status;
    FakeXhr.headers = headers;
    p.request();
    expect(await ui5Idle({ timeoutMs: 600, recordReplay: true })).toContain("UI5 still waits on");
  });

test("a logon challenge that ended before the wait (swept at its start) still puts the wait on the long way", async () => {
  const p = page();
  await ui5Idle({ timeoutMs: 100, recordReplay: true });
  FakeXhr.status = 401;
  p.request();
  await new Promise((r) => setTimeout(r, 150));
  expect(await ui5Idle({ timeoutMs: 600, recordReplay: true })).toContain("UI5 still waits on");
  // the next wait, with nothing new, is not held by it
  expect(await ui5Idle({ timeoutMs: 5000, recordReplay: true })).toStartWith("idle (requests and busy state, ");
});

test("the tracker holds only requests in flight: ended ones are dropped, on a settled page and with RecordReplay off", async () => {
  const p = page();
  await ui5Idle({ timeoutMs: 100, recordReplay: true });
  FakeXhr.swallow = false;
  FakeXhr.ms = 5;
  const sent = () => (g.__sapMcpXhr as { sent: Set<unknown> }).sent.size;
  for (let i = 0; i < 50; i++) {
    p.request();
    await new Promise((r) => setTimeout(r, 10));
  }
  expect(sent()).toBeLessThanOrEqual(1);
  expect(await ui5Idle({ timeoutMs: 5000, recordReplay: true })).toStartWith("idle (waitForUI5, ");
  expect(sent()).toBe(0);
  // RecordReplay turned off by the driver: ui5Idle does not look, the send hook still drops what ended
  for (let i = 0; i < 50; i++) {
    p.request();
    await new Promise((r) => setTimeout(r, 10));
  }
  expect(sent()).toBeLessThanOrEqual(1);
});

test("events not swallowed: waitForUI5 settles on its own", async () => {
  const p = page();
  await ui5Idle({ timeoutMs: 100, recordReplay: true });
  FakeXhr.swallow = false;
  p.request();
  expect(await ui5Idle({ timeoutMs: 5000, recordReplay: true })).toStartWith("idle (waitForUI5, ");
});

/** The driver over a page whose idle wait answers `idle`; `asked` counts the logon checks, answered with `status`. */
function driver(idle: string, status: number) {
  const seen = { asked: 0, recordReplay: [] as boolean[] };
  const frame = {
    isDetached: () => false,
    url: () => "https://host/sap/bc/ui2/flp?sap-client=100",
    evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
      if (fn.name === "ui5Idle") {
        seen.recordReplay.push((arg as { recordReplay: boolean }).recordReplay);
        return idle;
      }
      if (fn.name === "ui5Control") return { status: "DONE", note: "Row #r1" };
      if (fn.name === "ui5Logon") return false;
      return fn.name ? undefined : "ui5";
    },
    waitForLoadState: async () => {},
    locator: () => ({ first: () => ({ click: async () => {} }) }),
  };
  const request = {
    get: async () => {
      seen.asked++;
      return { status: () => status, headers: () => ({ "content-type": "application/json" }), ok: () => status < 300, text: async () => "" };
    },
  };
  const page = {
    frames: () => [frame],
    mainFrame: () => frame,
    url: () => frame.url(),
    title: async () => "Supplier",
    keyboard: { press: async () => {} },
    waitForTimeout: async () => {},
    waitForLoadState: async () => {},
    context: () => ({ request }),
  };
  const info: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "tab", transaction: "Supplier-manage" };
  const d = new FioriDriver({ id: "T1", title: "Supplier", url: page.url(), page } as unknown as ChromeTab, info, 1, { recordReplay: true, idleTimeoutMs: 1000 });
  return { d, seen };
}

test("driver: a wait that ran out with nothing busy asks SAP whether the logon expired", async () => {
  const { d } = driver("idle (busy state; UI5 still waits on a request, 15000 ms)", 401);
  await expect(d.act({ do: "press", id: "r1" })).rejects.toThrow(FIORI_LOGGED_OFF);
});

test("driver: lost requests not waited for: no logon check, RecordReplay kept", async () => {
  const { d, seen } = driver("idle (requests and busy state, 900 ms)", 401);
  for (let i = 0; i < 3; i++) await d.act({ do: "press", id: "r1" });
  expect(seen.asked).toBe(0);
  expect(seen.recordReplay.every(Boolean)).toBe(true);
});

test("driver: two waits that ran out turn RecordReplay off", async () => {
  const { d, seen } = driver("idle (busy state; UI5 still waits on a timer, 15000 ms)", 200);
  for (let i = 0; i < 3; i++) await d.act({ do: "press", id: "r1" });
  expect(seen.recordReplay.at(-1)).toBe(false);
});

// The quick look (no wait) that lets a look give its last read again (SAP-178): a lost request is no wait there either,
// else no read was reused on that page again. Anything the full wait still waits for keeps it busy.
test("quick look: a request whose end the autowaiter missed is not busy; one still open, a 401 or other work is", async () => {
  const p = page();
  await ui5Idle({ timeoutMs: 100, recordReplay: true });
  p.request();
  await new Promise((r) => setTimeout(r, 100));
  expect(p.open).toHaveLength(1);
  // Ended since the last wait: not known yet to be no logon challenge.
  expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).toBe("busy");
  expect(await ui5Idle({ timeoutMs: 5000, recordReplay: true })).toStartWith("idle (requests and busy state, ");
  expect(p.open).toHaveLength(1); // the autowaiter counts it open for good
  expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).toBe("idle");
  expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).toBe("idle");
  // still open
  FakeXhr.ms = 900;
  p.request();
  expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).toBe("busy");
});

test("quick look: a lost request answered 401 is busy (the full wait asks SAP)", async () => {
  const p = page();
  await ui5Idle({ timeoutMs: 100, recordReplay: true });
  FakeXhr.status = 401;
  p.request();
  await new Promise((r) => setTimeout(r, 100));
  expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).toBe("busy");
  expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).toBe("busy");
  // The quick looks left the challenge for the wait to see: it is not taken for a lost request.
  expect(await ui5Idle({ timeoutMs: 600, recordReplay: true })).toContain("UI5 still waits on");
});

test("quick look: a lost request with a timer pending is busy", async () => {
  let timer = false;
  const p = page({ others: { timeoutWaiter: () => timer } });
  await ui5Idle({ timeoutMs: 100, recordReplay: true });
  p.request();
  await new Promise((r) => setTimeout(r, 100));
  expect(await ui5Idle({ timeoutMs: 5000, recordReplay: true })).toStartWith("idle (requests and busy state, ");
  expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).toBe("idle");
  timer = true;
  expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).toBe("busy");
});

test("quick look: on a page where RecordReplay already was, a lost request is busy until the autowaiter once waits on none", async () => {
  const p = page({ loaded: true });
  p.request();
  await new Promise((r) => setTimeout(r, 100));
  expect(await ui5Idle({ timeoutMs: 0, recordReplay: true, quick: true })).toBe("busy");
});
