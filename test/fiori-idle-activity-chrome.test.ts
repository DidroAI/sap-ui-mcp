/**
 * Fiori speed (SAP-205): most waits for UI5 lasted 1,000 ms though the app had nothing left to do. Two things held
 * UI5's autowaiter for that second, and neither is the app's work:
 *
 * - the launchpad's user-activity timer: each mousedown, mousemove, keyup and touchstart starts it (sap.ushell
 *   SessionHandler.userActivityHandler, 1,000 ms), and its callback only writes the time of the last activity to the
 *   browser's storage, for the session timeout. The autowaiter waits on every timer of 1,000 ms or less.
 * - the driver's own reads: ui5Info raced the launchpad's services against a 2 s timeout, and the timeout's promise
 *   stayed pending after the race. The autowaiter waits on every pending promise for up to 1,000 ms.
 *
 * The wait now ends when only that timer is left (its callback is that one and nothing else, and the last activity
 * is recent: the timer then turns nothing back on), the page has shown a reaction since the wait began and been quiet
 * for 350 ms after it, and the driver leaves no promise pending. A page that showed nothing since the action may not
 * have reacted yet (FIN-08: the dialog Reverse opens came after a 305 ms wait): the activity timer is waited for, as
 * before. Every other wait stays:
 * a timer of the app that changes the page after 1 s, a timer like the activity timer that does more, a busy
 * indicator, an app promise, an activity timer after a long pause.
 *
 * The page: a stand-in for UI5's autowaiter that keeps its rules (timers of 1,000 ms or less block, a pending
 * promise blocks for 1,000 ms, TIMEOUT_WAITER_IGNORE, the debug log's format), and the launchpad's SessionHandler
 * code as UI5 1.96 to 1.120 ship it, or as a minifier writes it.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/fiori-idle-activity-chrome.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../src/browser/chrome.js";
import { FioriDriver } from "../src/fiori/driver.js";
import { ui5Idle, ui5Info } from "../src/fiori/ui5.js";
import { openTestPage } from "./shared-chrome.js";

/** UI5's autowaiter, its rules kept: timeoutWaiter, promiseWaiter and xhrWaiter, RecordReplay, sap/base/Log. */
const AUTOWAITER = `
(() => {
  const Level = { NONE: 0, FATAL: 1, ERROR: 1, WARNING: 2, INFO: 3, DEBUG: 4, TRACE: 5 };
  const listeners = [];
  const Log = {
    Level,
    addLogListener: (l) => listeners.push(l),
    removeLogListener: (l) => { const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); },
    debug: () => {},
  };
  const logger = () => {
    let level = Level.ERROR;
    return {
      getLevel: () => level, setLevel: (v) => { level = v; }, isLoggable: (v) => v <= level,
      debug: (m) => { if (level >= Level.DEBUG) for (const l of listeners.slice()) l.onLogEntry({ message: m, details: "" }); },
    };
  };
  const resolveStackTrace = () => new Error().stack || "No stack trace available";
  const fnToString = (fn) => "'" + fn.toString().replace(/"/g, "'") + "'";
  // timeoutWaiter
  const timeouts = {};
  const origSet = window.setTimeout, origClear = window.clearTimeout;
  // As _timeoutWaiter: a timer set by a timer of the same delay (over minDelay) is a poll, not waited for (maxDepth 1);
  // finished timers stay known, so a poll is always found.
  let running;
  const flow = (id) => { const t = timeouts[id], from = t.initiator && timeouts[t.initiator]; return !(from && from.delay == t.delay); };
  const blocking = (id) => { const t = timeouts[id]; return t.status === "TRACKED" && t.delay <= 1000 && (t.delay <= 10 || flow(id)); };
  const tw = { _oHasPendingLogger: logger(), _mConfig: { maxDelay: 1000, minDelay: 10, maxDepth: 1 }, isEnabled: () => true,
    _getInitiatorId: () => running,
    hasPending() {
      const ids = Object.keys(timeouts).filter(blocking);
      if (this._oHasPendingLogger.isLoggable(Level.DEBUG)) {
        let m = "Found " + ids.length + " blocking out of " + Object.keys(timeouts).length + " tracked timeouts";
        for (const id of ids) { const t = timeouts[id]; m += "\\nTimeout: ID: " + id + " Type: BLOCKING Status: " + t.status + " Delay: " + t.delay + " Initiator: " + t.initiator + "\\nFunction: " + t.func + "\\nStack: " + t.stack; }
        this._oHasPendingLogger.debug(m);
      }
      return ids.length > 0;
    } };
  window.setTimeout = function wrappedSetTimeout(fn, delay, tracking, ...rest) {
    delay = delay || 0;
    if (tracking === "TIMEOUT_WAITER_IGNORE") return origSet(fn, delay, ...rest);
    const t = { delay, initiator: running, func: fnToString(fn), stack: resolveStackTrace(), status: "TRACKED" };
    const id = origSet(function wrappedCallback() { running = id; t.status = "STARTED"; try { fn.apply(window, [tracking, ...rest]); } finally { running = undefined; t.status = "FINISHED"; } }, delay);
    timeouts[id] = t;
    return id;
  };
  window.clearTimeout = function wrappedClearTimeout(id) { if (timeouts[id]) timeouts[id].status = "CLEARED"; origClear(id); };
  // promiseWaiter
  const Orig = window.Promise;
  const promises = [];
  const pw = { _oHasPendingLogger: logger(), isEnabled: () => true,
    hasPending() {
      const p = promises.filter((x) => x.pending);
      if (p.length) {
        let m = "There are " + p.length + " pending promises\\n";
        for (const x of p) m += "\\nPromise: Args: " + x.args + "\\n Stack: " + x.stack;
        this._oHasPendingLogger.debug(m);
      }
      return p.length > 0;
    } };
  const Wrapped = function WrappedPromise(exec, tracking) {
    return new Orig(function fnWrappedExecutor(res, rej) {
      const args = fnToString(exec);
      if (args === "'function () { [native code] }'" || tracking === "PROMISE_WAITER_IGNORE") return exec(res, rej);
      const rec = { args, stack: resolveStackTrace(), pending: true };
      rec.timer = window.setTimeout(() => { rec.pending = false; }, 1000, "TIMEOUT_WAITER_IGNORE");
      promises.push(rec);
      const done = () => { if (rec.pending) { rec.pending = false; window.clearTimeout(rec.timer); } };
      return exec((v) => { done(); res(v); }, (e) => { done(); rej(e); });
    });
  };
  Wrapped.prototype = Orig.prototype;
  for (const k of ["resolve", "reject", "all", "any", "race", "allSettled"]) Wrapped[k] = Orig[k];
  window.Promise = Wrapped;
  // xhrWaiter
  const open = new Set();
  const X = window.XMLHttpRequest, send = X.prototype.send;
  X.prototype.send = function (...a) { open.add(this); this.addEventListener("loadend", () => open.delete(this)); return send.apply(this, a); };
  const xw = { isEnabled: () => true, hasPending: () => open.size > 0 };
  const waiters = [{ name: "xhrWaiter", waiter: xw }, { name: "timeoutWaiter", waiter: tw }, { name: "promiseWaiter", waiter: pw }];
  const AW = { getWaiters: () => waiters.slice(), hasToWait: () => waiters.some((w) => w.waiter.isEnabled() && w.waiter.hasPending()) };
  const RR = { waitForUI5: () => Orig.reject(new Error("not used")) };
  const modules = { "sap/ui/test/RecordReplay": RR, "sap/ui/test/autowaiter/_autoWaiter": AW, "sap/base/Log": Log };
  window.sap = { ui: { version: "1.120.0", getCore: () => ({ byId: () => undefined, getUIDirty: () => false }),
    require: (n, ok) => { if (Array.isArray(n)) { ok && ok(...n.map((x) => modules[x])); return undefined; } return modules[n]; } } };
  window.__Log = Log;
})();
`;

/** The launchpad's SessionHandler as UI5 1.96 to 1.120 ship it (sap/ushell/SessionHandler-dbg.js), on the document's events. */
const SESSION_HANDLER = `
(() => {
  const Log = window.__Log;
  function SessionHandler() {
    var that = this;
    this.putTimestampInStorage = function (tTimestamp) {
      localStorage.setItem("state.key_-lastActivityTime", JSON.stringify(tTimestamp));
    };
    this._getCurrentDate = function () { return new Date(); };
    this.userActivityHandler = function (/*oEventData*/) {
      if (this.oUserActivityTimer !== undefined) {
        return;
      }

      this.oUserActivityTimer = setTimeout(function () {
        Log.debug("SessionHandler.userActivityHandler :: Timed time stamp update", "", "SessionHandler");

        that.putTimestampInStorage(that._getCurrentDate());
        that.oUserActivityTimer = undefined;
      }, 1000);
    };
  }
  const sh = new SessionHandler();
  sh.putTimestampInStorage(sh._getCurrentDate());
  for (const e of ["mousedown", "mousemove", "keyup", "touchstart"]) document.addEventListener(e, sh.userActivityHandler.bind(sh));
  window.__sh = sh;
})();
`;

/** The same handler as a minifier writes it (an arrow function, comma expressions, void 0, 1e3). */
const SESSION_HANDLER_MIN = `
(() => {
  const n = window.__Log;
  function I() {
    const t = this;
    this.putTimestampInStorage = function (e) { localStorage.setItem("state.key_-lastActivityTime", JSON.stringify(e)); };
    this._getCurrentDate = function () { return new Date(); };
    this.userActivityHandler = function () { void 0 === this.oUserActivityTimer && (this.oUserActivityTimer = setTimeout(() => { n.debug("SessionHandler.userActivityHandler :: Timed time stamp update", "", "SessionHandler"), t.putTimestampInStorage(t._getCurrentDate()), t.oUserActivityTimer = void 0; }, 1e3)); };
  }
  const sh = new I();
  sh.putTimestampInStorage(sh._getCurrentDate());
  for (const e of ["mousedown", "mousemove", "keyup", "touchstart"]) document.addEventListener(e, sh.userActivityHandler.bind(sh));
})();
`;

/** A handler that looks like it, named the same, but whose timer also changes the page. */
const SESSION_HANDLER_MORE = `
(() => {
  function SessionHandler() {
    var that = this;
    this.putTimestampInStorage = function (t) { localStorage.setItem("state.key_-lastActivityTime", JSON.stringify(t)); };
    this._getCurrentDate = function () { return new Date(); };
    this.userActivityHandler = function () {
      if (this.oUserActivityTimer !== undefined) return;
      this.oUserActivityTimer = setTimeout(function () {
        that.putTimestampInStorage(that._getCurrentDate());
        that.oUserActivityTimer = undefined;
        document.getElementById("t1").textContent = "Status: changed by the timer";
      }, 1000);
    };
  }
  const sh = new SessionHandler();
  sh.putTimestampInStorage(sh._getCurrentDate());
  for (const e of ["mousedown", "mousemove", "keyup"]) document.addEventListener(e, sh.userActivityHandler.bind(sh));
})();
`;

/** The app: a button whose press does what window.onPress says; a launchpad Container with services. */
const APP = `
(() => {
  window.onPress = () => {};
  document.getElementById("go").addEventListener("click", () => window.onPress());
  const svc = { getId: () => "USER1", getCurrentApplication: () => ({ homePage: false, getTechnicalParameter: () => Promise.resolve(["F0001"]), componentInstance: null }) };
  const Container = { getServiceAsync: () => Promise.resolve(svc), getUser: () => ({ getId: () => "USER1" }), getLogonSystem: () => ({ getName: () => "S4H", getClient: () => "100" }) };
  // One UI5 Text control whose text is the DOM's; each read of it is counted (window.reads).
  window.reads = 0;
  const text = () => document.getElementById("t1").textContent;
  const ctl = { getId: () => "t1", isA: (t) => t === "sap.m.Text", getText: () => (window.reads++, text()), getDomRef: () => document.getElementById("t1"), getVisible: () => true, getParent: () => null, getTooltip_AsString: () => "",
    getMetadata: () => ({ getName: () => "sap.m.Text", getAllProperties: () => ({ text: {} }), getAllAggregations: () => ({}) }), getProperty: (k) => (k === "text" ? (window.reads++, text()) : undefined) };
  const all = { t1: ctl };
  const Element = { registry: { all: () => all }, getElementById: (id) => all[id] };
  const req = window.sap.ui.require;
  window.sap.ui.require = (n, ok) => (n === "sap/ushell/Container" ? Container : n === "sap/ui/core/Element" ? Element : req(n, ok));
  // sap/ui/core/IntervalTrigger as UI5 1.120 runs it for ResizeHandler: a chain of 200 ms timers from the start, each
  // set by the one before (a poll to the autowaiter); ResizeHandler calls back on the next tick after a size changed.
  const watched = [];
  window.ResizeHandler = { register: (el, fn) => watched.push({ el, fn, w: el.offsetWidth }) };
  // IntervalTrigger's own listeners (IntervalTrigger.addListener): called on each tick, as ResizeHandler is.
  const listeners = new Set();
  window.IntervalTrigger = { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn) };
  let tick = null;
  const trigger = () => {
    if (tick) { clearTimeout(tick); tick = null; }
    for (const x of watched) if (x.el.offsetWidth !== x.w) { x.w = x.el.offsetWidth; x.fn({ size: { width: x.w } }); }
    for (const fn of Array.from(listeners)) fn();
    tick = setTimeout(trigger, 200);
  };
  trigger();
})();
`;

const page = (handler: string) => `<!doctype html><title>Customer</title>
<body><div id="t1" data-sap-ui="t1">Status: open</div><button id="go" style="width:120px;height:40px">Go</button>
<div id="box" style="width:100px;height:10px"></div><div id="busy" class="sapUiLocalBusyIndicator" data-sap-ui="busy" style="display:none;width:20px;height:20px"></div>
<script>${AUTOWAITER}</script><script>${handler}</script><script>${APP}</script></body>`;

describe.skipIf(!process.env.SAP_TEST_CHROME)("Fiori idle: the launchpad's activity timer and the driver's own promises (SAP-205)", () => {
  let context: BrowserContext;
  let p: Page;
  let html = page(SESSION_HANDLER);
  beforeAll(async () => {
    ({ context, page: p } = await openTestPage());
    await p.route("**/*", (r) => {
      const u = new URL(r.request().url());
      if (u.pathname === "/slow") return new Promise<void>((done) => setTimeout(() => void r.fulfill({ body: "ok" }).then(done, done), Number(u.searchParams.get("ms") ?? 1200)));
      return r.fulfill({ contentType: "text/html", body: html });
    });
  });
  afterAll(async () => {
    await context?.close();
  });

  /** A fresh page with this SessionHandler; the mouse moved away first, so that no activity timer runs. */
  async function open(handler = SESSION_HANDLER) {
    html = page(handler);
    await p.goto("about:blank");
    await p.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Customer-manage");
    await p.waitForTimeout(1100);
    // The driver's wait before the action (each look and each act waits): what began before it is not the action's.
    await p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true });
    await p.waitForTimeout(400);
  }
  /** Presses Go (a mouse click: mousemove, mousedown, click), then waits for UI5 as the driver does; the note and the ms. */
  async function pressAndWait(onPress: string, o: { diagnose?: boolean } = {}) {
    await p.evaluate((src) => ((window as unknown as { onPress: () => void }).onPress = new Function(src) as () => void), onPress);
    await p.click("#go");
    const t0 = Date.now();
    const note = await p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true, ...o });
    return { note, ms: Date.now() - t0, text: await p.evaluate(() => document.getElementById("t1")?.textContent) };
  }
  const autowaiterWaits = () => p.evaluate(() => (window as unknown as { sap: { ui: { require: (n: string) => { hasToWait: () => boolean } } } }).sap.ui.require("sap/ui/test/autowaiter/_autoWaiter").hasToWait());

  test("the stand-in: a click starts the activity timer, and UI5's autowaiter waits on it", async () => {
    await open();
    expect(await autowaiterWaits()).toBe(false);
    await p.click("#go");
    expect(await autowaiterWaits()).toBe(true);
    await p.waitForTimeout(1100);
    expect(await autowaiterWaits()).toBe(false);
  });

  /** A press that draws a popup at once, and its opening animation ends 50 ms later: what a dialog does. */
  const OPENS = `document.getElementById("t1").textContent = "Status: dialog"; setTimeout(() => { document.getElementById("t1").textContent = "Status: dialog open"; }, 50);`;

  test("a press that draws a popup and is done: idle well before the activity timer's 1,000 ms", async () => {
    await open();
    const r = await pressAndWait(OPENS);
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    expect(r.ms).toBeLessThan(800);
    expect(r.text).toBe("Status: dialog open");
  });

  test("the same, the handler as a minifier writes it", async () => {
    await open(SESSION_HANDLER_MIN);
    const r = await pressAndWait(OPENS);
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    expect(r.ms).toBeLessThan(800);
  });

  test("a press after which the page shows nothing: the activity timer is waited for (the page may not have reacted yet)", async () => {
    await open();
    const r = await pressAndWait("");
    expect(r.ms).toBeGreaterThanOrEqual(900);
    expect(await autowaiterWaits()).toBe(false);
  });

  // FIN-08 (Manage Journal Entries, Reverse; 0.8.1 check after SAP-205): the wait after "click btnReverse" ended at
  // 305 ms and the one after "combo selectReason" at 102 ms, and the next step was refused because the screen changed
  // after it was judged. The page reacted after the wait was over, through something the wait did not see in time.
  test("FIN-08: a press whose dialog opens on IntervalTrigger's third tick, nothing the wait sees before: the dialog is read", async () => {
    await open();
    const r = await pressAndWait(`let n = 0; const f = () => { if (++n === 3) { IntervalTrigger.removeListener(f); document.getElementById("t1").textContent = "Status: dialog open"; } }; IntervalTrigger.addListener(f);`);
    expect(r.text).toBe("Status: dialog open");
  });

  test("FIN-08: a press whose dialog opens after a request the autowaiter does not see (fetch; UI5 before 1.120 has no fetch waiter): the dialog is read", async () => {
    await open();
    const r = await pressAndWait(`fetch("/slow?ms=500").then(() => { document.getElementById("t1").textContent = "Status: dialog open"; });`);
    expect(r.text).toBe("Status: dialog open");
  });

  /**
   * FIN-08's steps: the press opens a dialog (its wait ends early, the activity timer still runs), then a combo through
   * the control's API (no mouse, no key: as the driver chooses an entry) whose change handler does `onCombo`; waited for.
   */
  async function pressThenCombo(onCombo: string) {
    const first = await pressAndWait(OPENS);
    expect(first.ms).toBeLessThan(800);
    expect(await autowaiterWaits()).toBe(true);
    await p.evaluate((src) => new Function(src)(), onCombo);
    const t0 = Date.now();
    const note = await p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true });
    return { note, ms: Date.now() - t0, text: await p.evaluate(() => document.getElementById("t1")?.textContent) };
  }

  test("FIN-08: a combo after the press that changes nothing on the page: its wait does not end on the activity timer alone", async () => {
    await open();
    const r = await pressThenCombo("");
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    expect(await autowaiterWaits()).toBe(false);
  });

  test("FIN-08: a combo after the press whose handler enables OK after a request the autowaiter does not see (fetch): OK is read enabled", async () => {
    await open();
    const r = await pressThenCombo(`fetch("/slow?ms=300").then(() => { document.getElementById("t1").textContent = "Status: OK enabled"; });`);
    expect(r.text).toBe("Status: OK enabled");
  });

  test("FIN-08: a combo after the press whose handler enables OK on IntervalTrigger's second tick (a timer UI5 counts as a poll): OK is read enabled", async () => {
    await open();
    const r = await pressThenCombo(`let n = 0; const f = () => { if (++n === 2) { IntervalTrigger.removeListener(f); document.getElementById("t1").textContent = "Status: OK enabled"; } }; IntervalTrigger.addListener(f);`);
    expect(r.text).toBe("Status: OK enabled");
  });

  test("a press that begins a timer of 1,200 ms (longer than UI5 waits for): the wait does not end before the activity timer's second", async () => {
    await open();
    const r = await pressAndWait(`document.getElementById("t1").textContent = "Status: dialog"; setTimeout(() => { document.getElementById("t1").textContent = "Status: late"; }, 1200);`);
    expect(r.ms).toBeGreaterThanOrEqual(900);
  });

  test("a press whose app timer changes the page after 1 s: waited for, the change is there when the wait ends", async () => {
    await open();
    const r = await pressAndWait(`setTimeout(() => { document.getElementById("t1").textContent = "Status: released"; }, 1000);`);
    expect(r.ms).toBeGreaterThanOrEqual(900);
    expect(r.text).toBe("Status: released");
  });

  test("an app timer set a moment later, after the activity timer: waited for", async () => {
    await open();
    const r = await pressAndWait(`setTimeout(() => setTimeout(() => { document.getElementById("t1").textContent = "Status: late"; }, 900), 200);`);
    expect(r.ms).toBeGreaterThanOrEqual(900);
    expect(r.text).toBe("Status: late");
  });

  test("an app timer of 300 ms chained to another: each waited for", async () => {
    await open();
    const r = await pressAndWait(`setTimeout(() => setTimeout(() => { document.getElementById("t1").textContent = "Status: two"; }, 300), 300);`);
    expect(r.ms).toBeGreaterThanOrEqual(500);
    expect(r.text).toBe("Status: two");
  });

  test("a poll until ready (a timer of 100 ms set again by itself, 5 times): waited for, though UI5 counts it as a poll", async () => {
    await open();
    const r = await pressAndWait(`let n = 0; (function check() { if (++n < 6) setTimeout(check, 100); else document.getElementById("t1").textContent = "Status: polled"; })();`);
    expect(r.text).toBe("Status: polled");
  });

  test("a size change that ResizeHandler calls back on, on IntervalTrigger's next tick: waited for", async () => {
    await open();
    await p.evaluate(() =>
      (window as unknown as { ResizeHandler: { register: (e: Element, f: (e: { size: { width: number } }) => void) => void } }).ResizeHandler.register(document.getElementById("box") as Element, (e) => {
        if (e.size.width > 150) (document.getElementById("t1") as HTMLElement).textContent = "Status: wide";
      }),
    );
    const r = await pressAndWait(`document.getElementById("box").style.width = "300px";`);
    expect(r.text).toBe("Status: wide");
  });

  test("an interval (UI5 does not count intervals) whose third tick changes the page: waited for", async () => {
    await open();
    const r = await pressAndWait(`let k = 0; const h = setInterval(() => { if (++k === 3) { clearInterval(h); document.getElementById("t1").textContent = "Status: ticked"; } }, 150);`);
    expect(r.text).toBe("Status: ticked");
  });

  test("no wait on this page before the press (what runs there is not known): the activity timer is waited for", async () => {
    html = page(SESSION_HANDLER);
    await p.goto("about:blank");
    await p.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Customer-manage");
    await p.waitForTimeout(1100);
    const r = await pressAndWait("");
    expect(r.ms).toBeGreaterThanOrEqual(900);
  });

  test("a timer named like the activity timer that also changes the page: waited for", async () => {
    await open(SESSION_HANDLER_MORE);
    const r = await pressAndWait("");
    expect(r.ms).toBeGreaterThanOrEqual(900);
    expect(r.text).toBe("Status: changed by the timer");
  });

  test("the last activity long ago (the launchpad may have stopped its requests; the timer turns them on): waited for", async () => {
    await open();
    await p.evaluate(() => localStorage.setItem("state.key_-lastActivityTime", JSON.stringify(new Date(Date.now() - 5 * 60_000))));
    const r = await pressAndWait("");
    expect(r.ms).toBeGreaterThanOrEqual(900);
  });

  test("no last activity stored: waited for", async () => {
    await open();
    await p.evaluate(() => localStorage.removeItem("state.key_-lastActivityTime"));
    const r = await pressAndWait("");
    expect(r.ms).toBeGreaterThanOrEqual(900);
  });

  test("a busy indicator shown after the press (by a timer the autowaiter does not count): waited for", async () => {
    await open();
    const r = await pressAndWait(`const b = document.getElementById("busy"); b.style.display = "block"; setTimeout(() => { b.style.display = "none"; document.getElementById("t1").textContent = "Status: loaded"; }, 1500);`);
    expect(r.ms).toBeGreaterThanOrEqual(1300);
    expect(r.text).toBe("Status: loaded");
  });

  test("a request the press sent: waited for", async () => {
    await open();
    const r = await pressAndWait(`const x = new XMLHttpRequest(); x.open("GET", "/slow"); x.onload = () => { document.getElementById("t1").textContent = "Status: answered"; }; x.send();`);
    expect(r.ms).toBeGreaterThanOrEqual(1000);
    expect(r.text).toBe("Status: answered");
  });

  test("an app promise still pending: waited for as UI5 waits for it", async () => {
    await open();
    const r = await pressAndWait(`new Promise((ok) => setTimeout(ok, 3000)).then(() => {});`);
    expect(r.ms).toBeGreaterThanOrEqual(900);
  });

  test("the quick look: the activity timer alone is no change to come; an app timer is", async () => {
    await open();
    await p.click("#go");
    expect(await p.evaluate(ui5Idle, { timeoutMs: 0, recordReplay: true, quick: true })).toBe("idle");
    await p.waitForTimeout(1100);
    await p.evaluate(() => setTimeout(() => {}, 800));
    await p.click("#go");
    expect(await p.evaluate(ui5Idle, { timeoutMs: 0, recordReplay: true, quick: true })).toBe("busy");
    // A page that changed a moment ago: a change may still come (a ResizeHandler call back), so no read is given again.
    await p.waitForTimeout(1100);
    await p.evaluate(() => ((window as unknown as { onPress: () => void }).onPress = () => void ((document.getElementById("t1") as HTMLElement).textContent = "Status: pressed")));
    await p.click("#go");
    expect(await p.evaluate(ui5Idle, { timeoutMs: 0, recordReplay: true, quick: true })).toBe("busy");
    await p.waitForTimeout(400);
    expect(await p.evaluate(ui5Idle, { timeoutMs: 0, recordReplay: true, quick: true })).toBe("idle");
  });

  test("the driver's own read of the launchpad (ui5Info) leaves nothing for UI5 to wait on", async () => {
    await open();
    const info = await p.evaluate(ui5Info);
    expect(info.launchpad).toBe(true);
    expect(info.user).toBe("USER1");
    expect(info.appId).toBe("F0001");
    expect(await autowaiterWaits()).toBe(false);
    const t0 = Date.now();
    expect(await p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true })).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    expect(Date.now() - t0).toBeLessThan(600);
  });

  /** The driver on this tab, with RecordReplay's autowaiter as on a launchpad. */
  const driverOf = () => new FioriDriver({ id: "T1", title: "Customer", url: p.url(), page: p } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: true, idleTimeoutMs: 5000 });
  const reads = () => p.evaluate(() => (window as unknown as { reads: number }).reads);

  test("driver: the same look again on an unchanged launchpad page is given again at once, not read again", async () => {
    await open();
    const d = driverOf();
    const v1 = await d.look({ compact: true });
    expect(v1).toContain('Text #t1 "Status: open"');
    const n = await reads();
    const t0 = Date.now();
    expect(await d.look({ compact: true })).toBe(v1);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(await reads()).toBe(n);
  }, 20_000);

  test("driver: a look after a click and an app timer that changes the page 1 s later reads the change", async () => {
    await open();
    const d = driverOf();
    await d.look({ compact: true });
    await p.evaluate(() => ((window as unknown as { onPress: () => void }).onPress = () => void setTimeout(() => ((document.getElementById("t1") as HTMLElement).textContent = "Status: posted"), 1000)));
    await p.click("#go");
    await p.waitForTimeout(850);
    expect(await d.look({ compact: true })).toContain('Text #t1 "Status: posted"');
  }, 20_000);

  test("diagnose: a wait on an app promise says where the promise was made", async () => {
    await open();
    const r = await pressAndWait(`(function appWork() { new Promise((ok) => setTimeout(ok, 3000)); })();`, { diagnose: true });
    // The activity timer runs too while the promise is waited for: named, with the promise's place.
    expect(r.note).toMatch(/\[waited on a timer, a promise; 1000 ms timer set at SessionHandler\.userActivityHandler \(flp:\d+\); promise made at appWork /);
  });
});
