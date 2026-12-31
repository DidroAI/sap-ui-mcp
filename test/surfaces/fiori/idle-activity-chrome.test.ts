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
 * The driver now leaves no promise pending. The activity timer is waited for: a wait cut short on it (#237, #242) read
 * pages before they had reacted (FIN-08: the dialog Reverse opens came after a 305 ms wait). Work on IntervalTrigger's
 * running chain (a listener that opens a dialog some ticks after the press) is seen by nothing the wait can ask, and
 * any event before it (a request answered, a DOM change anywhere) looked like the page's reaction. The timer's second
 * is the only bound on that work. Every other wait stays: a timer of the app that changes the page after 1 s, a busy
 * indicator, an app promise.
 *
 * The page: a stand-in for UI5's autowaiter that keeps its rules (timers of 1,000 ms or less block, a pending
 * promise blocks for 1,000 ms, TIMEOUT_WAITER_IGNORE, the debug log's format), and the launchpad's SessionHandler
 * code as UI5 1.96 to 1.120 ship it, or as a minifier writes it.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/fiori/idle-activity-chrome.test.ts
 */
import { describe, expect } from "bun:test";
import type { BrowserContext } from "playwright-core";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { openTestPage } from "../../helpers/shared-chrome.js";
import { ui5Idle } from "../../../src/surfaces/fiori/page/idle.js";
import { ui5Info } from "../../../src/surfaces/fiori/page/shell.js";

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

/** The app: a button whose press does what window.onPress says; a launchpad Container with services. */
const APP = `
(() => {
  window.onPress = () => {};
  document.getElementById("go").addEventListener("click", () => { window.pressedAt = Date.now(); window.onPress(); });
  document.addEventListener("keydown", () => { window.pressedAt = Date.now(); });
  const svc = { getId: () => "USER1", getCurrentApplication: () => ({ homePage: false, getTechnicalParameter: () => Promise.resolve(["F0001"]), componentInstance: null }) };
  const Container = { getServiceAsync: () => Promise.resolve(svc), getUser: () => ({ getId: () => "USER1" }), getLogonSystem: () => ({ getName: () => "S4H", getClient: () => "100" }) };
  // One UI5 Text control whose text is the DOM's; each read of it is counted (window.reads).
  window.reads = 0;
  const text = () => document.getElementById("t1").textContent;
  const ctl = { getId: () => "t1", isA: (t) => t === "sap.m.Text", getText: () => (window.reads++, text()), getDomRef: () => document.getElementById("t1"), getVisible: () => true, getParent: () => null, getTooltip_AsString: () => "",
    getMetadata: () => ({ getName: () => "sap.m.Text", getAllProperties: () => ({ text: {} }), getAllAggregations: () => ({}) }), getProperty: (k) => (k === "text" ? (window.reads++, text()) : undefined) };
  // The Go button as a UI5 Button, for the driver to press (its press is the DOM's click).
  const go = { getId: () => "go", isA: (t) => t === "sap.m.Button", getDomRef: () => document.getElementById("go"), getFocusDomRef: () => document.getElementById("go"), getVisible: () => true, getEnabled: () => true, getParent: () => null, getTooltip_AsString: () => "", getText: () => "Go",
    getMetadata: () => ({ getName: () => "sap.m.Button", getAllProperties: () => ({ text: {} }), getAllAggregations: () => ({}) }), getProperty: (k) => (k === "text" ? "Go" : undefined) };
  const all = { t1: ctl, go };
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
  // Each test has a context and page of its own, so the tests run at once: each waits on the timers of its own page.
  const { test, current: S } = concurrentTests(
    async () => {
      const { context, page: p } = await openTestPage();
      const st = { context, p, html: page(SESSION_HANDLER) };
      await p.route("**/*", (r) => {
        const u = new URL(r.request().url());
        if (u.pathname === "/slow") return new Promise<void>((done) => setTimeout(() => void r.fulfill({ body: "ok" }).then(done, done), Number(u.searchParams.get("ms") ?? 1200)));
        return r.fulfill({ contentType: "text/html", body: st.html });
      });
      return st;
    },
    (st: { context: BrowserContext }) => st.context.close(),
    // These only wait, for timers of a second and more: they take little of the machine.
    { atOnce: 12 },
  );

  /** A fresh page with this SessionHandler; the mouse moved away first, so that no activity timer runs. */
  async function open(handler = SESSION_HANDLER) {
    S().html = page(handler);
    await S().p.goto("about:blank");
    await S().p.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Customer-manage");
    await S().p.waitForTimeout(1100);
    // The driver's wait before the action (each look and each act waits): what began before it is not the action's.
    await S().p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true });
    await S().p.waitForTimeout(400);
  }
  /** How long after the press (or key, or API choice) the page got: from there, as a loaded machine is late to say the click is done. */
  const sincePress = async (end: number) => end - (await S().p.evaluate(() => (window as unknown as { pressedAt: number }).pressedAt));
  /** Presses Go (a mouse click: mousemove, mousedown, click), then waits for UI5 as the driver does; the note and the ms. */
  async function pressAndWait(onPress: string, o: { diagnose?: boolean } = {}) {
    await S().p.evaluate((src) => ((window as unknown as { onPress: () => void }).onPress = new Function(src) as () => void), onPress);
    await S().p.click("#go");
    const note = await S().p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true, ...o });
    return { note, ms: await sincePress(Date.now()), text: await S().p.evaluate(() => document.getElementById("t1")?.textContent) };
  }
  const autowaiterWaits = () => S().p.evaluate(() => (window as unknown as { sap: { ui: { require: (n: string) => { hasToWait: () => boolean } } } }).sap.ui.require("sap/ui/test/autowaiter/_autoWaiter").hasToWait());

  test("the stand-in: a click starts the activity timer, and UI5's autowaiter waits on it", async () => {
    await open();
    expect(await autowaiterWaits()).toBe(false);
    await S().p.click("#go");
    expect(await autowaiterWaits()).toBe(true);
    await S().p.waitForTimeout(1100);
    expect(await autowaiterWaits()).toBe(false);
  });

  /** A press that draws a popup at once, and its opening animation ends 50 ms later: what a dialog does. */
  const OPENS = `document.getElementById("t1").textContent = "Status: dialog"; setTimeout(() => { document.getElementById("t1").textContent = "Status: dialog open"; }, 50);`;

  test("a press that draws a popup and is done: the activity timer is waited for (its second bounds work the wait cannot see)", async () => {
    await open();
    const r = await pressAndWait(OPENS);
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    expect(r.ms).toBeGreaterThanOrEqual(900);
    expect(r.text).toBe("Status: dialog open");
    expect(await autowaiterWaits()).toBe(false);
  });

  test("the same, the handler as a minifier writes it", async () => {
    await open(SESSION_HANDLER_MIN);
    const r = await pressAndWait(OPENS);
    expect(r.ms).toBeGreaterThanOrEqual(900);
  });

  test("a press that draws at once and does nothing after: the activity timer is waited for", async () => {
    await open();
    const r = await pressAndWait(`document.getElementById("t1").textContent = "Status: pressed";`);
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

  /** A press whose dialog opens on IntervalTrigger's n-th tick; `before` runs first. */
  const onTick = (n: number, before = "") =>
    `${before} let n = 0; const f = () => { if (++n === ${n}) { IntervalTrigger.removeListener(f); document.getElementById("t1").textContent = "Status: dialog open"; } }; IntervalTrigger.addListener(f);`;

  test("FIN-08: a press that sends a request, then opens its dialog on IntervalTrigger's third tick after the answer: the dialog is read", async () => {
    await open();
    const r = await pressAndWait(`const x = new XMLHttpRequest(); x.open("GET", "/slow?ms=100"); x.onload = () => { ${onTick(3)} }; x.send();`);
    expect(r.text).toBe("Status: dialog open");
  });

  test("FIN-08: a press that draws an interim change 60 ms later and opens its dialog on the fourth tick: the dialog is read", async () => {
    await open();
    const r = await pressAndWait(onTick(4, `setTimeout(() => { document.getElementById("box").title = "checking"; }, 60);`));
    expect(r.text).toBe("Status: dialog open");
  });

  test("FIN-08: a request of the page, not the press's, answered just after it; the dialog on the fourth tick: the dialog is read", async () => {
    await open();
    await S().p.evaluate(() => {
      const x = new XMLHttpRequest();
      x.open("GET", "/slow?ms=120");
      x.send();
    });
    const r = await pressAndWait(onTick(4));
    expect(r.text).toBe("Status: dialog open");
  });

  test("FIN-08: a change elsewhere on the page on the next tick; the dialog on the fourth tick: the dialog is read", async () => {
    await open();
    const r = await pressAndWait(onTick(4, `IntervalTrigger.addListener(function g() { IntervalTrigger.removeListener(g); document.getElementById("box").setAttribute("data-x", "1"); });`));
    expect(r.text).toBe("Status: dialog open");
  });

  // FIN-08 live, 2026-12-18 (UI5 1.136 launchpad): the press started no activity timer. The SessionHandler sets one only
  // when none runs, and one set by an earlier move ended about 300 ms after the press: the wait ended then. Reverse
  // re-reads the attachment count 0.7 to 1.1 s after the press, through work UI5's autowaiter does not see, and redraws
  // the page behind its dialog. The next step was judged on the page before that change and refused. On 0.8.0 the
  // driver's own pending promises held every wait for a second, so the count came in it.
  /** Moves the mouse onto the page (the activity timer starts), and presses Go `afterMs` later: the press starts none. */
  async function pressAfterMove(onPress: string, afterMs = 700) {
    await S().p.evaluate((src) => ((window as unknown as { onPress: () => void }).onPress = new Function(src) as () => void), onPress);
    await S().p.mouse.move(400, 300);
    await S().p.mouse.move(410, 310);
    await S().p.waitForTimeout(afterMs);
    await S().p.click("#go");
    const note = await S().p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true });
    return { note, ms: await sincePress(Date.now()), text: await S().p.evaluate(() => document.getElementById("t1")?.textContent) };
  }
  /** Reverse: its dialog at once; `ms` later, on a tick UI5 does not count, a request whose answer redraws the page. */
  const reverse = (ms: number) => `document.getElementById("t1").textContent = "Status: dialog";
    const h = setInterval(() => { clearInterval(h); const x = new XMLHttpRequest(); x.open("GET", "/slow?ms=100"); x.onload = () => { document.getElementById("t1").textContent = "Status: dialog; attachments 0"; }; x.send(); }, ${ms});`;
  const REVERSE = reverse(800);

  test("FIN-08 live: a press that starts no activity timer (one from an earlier move ends 300 ms later); the page re-read 800 ms after the press: the wait ends after it", async () => {
    await open();
    const r = await pressAfterMove(REVERSE);
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    expect(r.ms).toBeGreaterThanOrEqual(850);
    expect(r.text).toBe("Status: dialog; attachments 0");
  });

  // The lab's slowest re-reads (recorder, 32 runs): 1,062 to 1,097 ms after the press. A hold of 1,000 ms from the press
  // ended before them (review of #243).
  for (const ms of [1050, 1100, 1250])
    test(`FIN-08 live: the page re-read ${ms} ms after the press: the wait ends after it`, async () => {
      await open();
      const r = await pressAfterMove(reverse(ms));
      expect(r.text).toBe("Status: dialog; attachments 0");
    });

  test("FIN-08 live: the same, the handler as a minifier writes it", async () => {
    await open(SESSION_HANDLER_MIN);
    const r = await pressAfterMove(REVERSE);
    expect(r.text).toBe("Status: dialog; attachments 0");
  });

  test("FIN-08 live: no SessionHandler at all (a stand-alone app): the press is still held", async () => {
    await open("");
    const r = await pressAfterMove(REVERSE);
    expect(r.ms).toBeGreaterThanOrEqual(850);
    expect(r.text).toBe("Status: dialog; attachments 0");
  });

  test("a key: held as a press is", async () => {
    await open();
    await S().p.focus("#go");
    await S().p.keyboard.press("Shift");
    await S().p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true });
    expect(await sincePress(Date.now())).toBeGreaterThanOrEqual(850);
  });

  // A choice made through a control's API (combo, a row's navigation, a token) sends no mouse or key: ui5Control marks
  // it as the listeners mark a press (test/surfaces/fiori/act-hold.test.ts), and the wait after it holds the same.
  test("a choice made through a control's API (marked by ui5Control, no mouse, no key): held as a press; the page's request 1,100 ms later is waited for", async () => {
    await open();
    await S().p.evaluate((src) => {
      const w = window as unknown as { __sapMcpInput?: { at: number } };
      (w as unknown as { pressedAt: number }).pressedAt = (w.__sapMcpInput ??= { at: 0 }).at = Date.now();
      new Function(src)();
    }, reverse(1100));
    expect(await S().p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true })).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    expect(await sincePress(Date.now())).toBeGreaterThanOrEqual(1150);
    expect(await S().p.evaluate(() => document.getElementById("t1")?.textContent)).toBe("Status: dialog; attachments 0");
  });

  test("a look with no action before it is not held", async () => {
    await open();
    await S().p.evaluate(() => void ((document.getElementById("t1") as HTMLElement).textContent = "Status: changed"));
    const t0 = Date.now();
    // diagnose names what held a wait past 500 ms ("[waited on the hold after an action]"): nothing named, nothing held
    // it. The bound (the hold's length, ACT_HOLD_MS) only backs that up: a tighter one may fail on a loaded machine.
    expect(await S().p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true, diagnose: true })).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  test("the quick look: within a press's hold the page is not taken as unchanged, though no activity timer runs; after it, idle", async () => {
    /** The quick look, and how long after the press it had answered (the page's clock). */
    const quick = async () => {
      const said = await S().p.evaluate(ui5Idle, { timeoutMs: 0, recordReplay: true, quick: true });
      return { said, since: await S().p.evaluate(() => Date.now() - (window as unknown as { __sapMcpInput: { at: number } }).__sapMcpInput.at) };
    };
    // The case needs the press within a second of the move (it then starts no timer), and both looks within the hold
    // (ACT_HOLD_MS, 1,500). A loaded machine can be too late for either: that round says nothing, and another is made.
    let seen: { waits: boolean; first: string; second: string } | undefined;
    for (let round = 0; !seen && round < 5; round++) {
      await open();
      await S().p.mouse.move(400, 300);
      const moved = Date.now();
      await S().p.waitForTimeout(700);
      await S().p.click("#go");
      const pressedInTime = Date.now() - moved < 1000;
      await S().p.waitForTimeout(350);
      const waits = await autowaiterWaits();
      const first = await quick();
      await S().p.waitForTimeout(700);
      const second = await quick();
      if (pressedInTime && second.since < 1500) seen = { waits, first: first.said, second: second.said };
    }
    expect(seen).toEqual({ waits: false, first: "busy", second: "busy" });
    await S().p.waitForTimeout(600);
    expect((await quick()).said).toBe("idle");
  }, 60_000);

  test("diagnose: a wait held only by the hold after the press says so", async () => {
    await open("");
    const r = await pressAndWait(`document.getElementById("t1").textContent = "Status: pressed";`, { diagnose: true });
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\) \[waited on the hold after an action\]$/);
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
    await S().p.evaluate(() =>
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

  test("the quick look: the activity timer still running is a wait (the page may not have reacted yet); after it, idle", async () => {
    await open();
    await S().p.click("#go");
    expect(await S().p.evaluate(ui5Idle, { timeoutMs: 0, recordReplay: true, quick: true })).toBe("busy");
    await S().p.waitForTimeout(1600);
    expect(await S().p.evaluate(ui5Idle, { timeoutMs: 0, recordReplay: true, quick: true })).toBe("idle");
  });

  test("the driver's own read of the launchpad (ui5Info) leaves nothing for UI5 to wait on", async () => {
    await open();
    const info = await S().p.evaluate(ui5Info);
    expect(info.launchpad).toBe(true);
    expect(info.user).toBe("USER1");
    expect(info.appId).toBe("F0001");
    expect(await autowaiterWaits()).toBe(false);
    const t0 = Date.now();
    // diagnose names what held a wait past 500 ms (a pending promise holds the autowaiter for 1,000 ms): nothing named,
    // nothing of the driver's held it. The bound only backs that up: a tighter one may fail on a loaded machine.
    expect(await S().p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true, diagnose: true })).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  /** The driver on this tab, with RecordReplay's autowaiter as on a launchpad. */
  const driverOf = () => new FioriDriver({ id: "T1", title: "Customer", url: S().p.url(), page: S().p } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: true, idleTimeoutMs: 5000 });
  const reads = () => S().p.evaluate(() => (window as unknown as { reads: number }).reads);

  test("driver: the same look again on an unchanged launchpad page is given again at once, not read again", async () => {
    await open();
    const d = driverOf();
    const v1 = await d.look({ compact: true });
    expect(v1).toContain('Text #t1 "Status: open"');
    const n = await reads();
    const t0 = Date.now();
    expect(await d.look({ compact: true })).toBe(v1);
    // The page's read count below is the mechanism (not read again); a tighter bound may fail on a loaded machine.
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(await reads()).toBe(n);
  }, 20_000);

  test("driver: a look after a click and an app timer that changes the page 1 s later reads the change", async () => {
    await open();
    const d = driverOf();
    await d.look({ compact: true });
    await S().p.evaluate(() => ((window as unknown as { onPress: () => void }).onPress = () => void setTimeout(() => ((document.getElementById("t1") as HTMLElement).textContent = "Status: posted"), 1000)));
    await S().p.click("#go");
    await S().p.waitForTimeout(850);
    expect(await d.look({ compact: true })).toContain('Text #t1 "Status: posted"');
  }, 20_000);

  // 0.9.0 (the hunt's perf finding F8). A look's wait asks UI5 at once (ui5Idle's atOnce): before, after 100 ms.
  /** A look's wait as the driver asks it, and how long the page took for it (the note's ms: the page's own clock). */
  const lookWait = async () => {
    const note = await S().p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true, atOnce: true });
    return { note, ms: Number(/, (\d+) ms\)/.exec(note)?.[1] ?? Number.NaN) };
  };

  test("a look's wait on a page with nothing to do: idle at once, not after 100 ms", async () => {
    await open();
    const r = await lookWait();
    expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
    // The page's own clock, and no timer in the way: a loaded machine does not add 100 ms to it.
    expect(r.ms).toBeLessThan(90);
    // The wait after an action on the same page: its first question after 100 ms, as before.
    const after = await S().p.evaluate(ui5Idle, { timeoutMs: 5000, recordReplay: true });
    expect(Number(/, (\d+) ms\)/.exec(after)?.[1])).toBeGreaterThanOrEqual(100);
  });

  test("a look's wait while a timer of the app runs (300 ms): waited for, its change is there", async () => {
    await open();
    await S().p.evaluate(() => void setTimeout(() => ((document.getElementById("t1") as HTMLElement).textContent = "Status: loaded"), 300));
    await lookWait();
    expect(await S().p.evaluate(() => document.getElementById("t1")?.textContent)).toBe("Status: loaded");
  });

  test("a look's wait while a request of the page is open: waited for", async () => {
    await open();
    await S().p.evaluate(() => {
      const x = new XMLHttpRequest();
      x.open("GET", "/slow?ms=400");
      x.onload = () => ((document.getElementById("t1") as HTMLElement).textContent = "Status: answered");
      x.send();
    });
    await lookWait();
    expect(await S().p.evaluate(() => document.getElementById("t1")?.textContent)).toBe("Status: answered");
  });

  test("a look's wait while the launchpad's activity timer runs (a person moved the mouse): waited for, as before", async () => {
    await open();
    await S().p.mouse.move(400, 300);
    await S().p.mouse.move(410, 310);
    await lookWait();
    // The timer the move started has run (the SessionHandler drops it then): the wait did not end before it.
    expect(await S().p.evaluate(() => (window as unknown as { __sh: { oUserActivityTimer?: unknown } }).__sh.oUserActivityTimer === undefined)).toBe(true);
    expect(await autowaiterWaits()).toBe(false);
  });

  // FIN-08's page, pressed by a person (no action of the session): the look right after is held as a wait after an
  // action is, at once or not.
  for (const ms of [800, 1100, 1250])
    test(`a look's wait right after a person's press: held; the page re-read ${ms} ms after the press is waited for`, async () => {
      await open();
      await S().p.evaluate((src) => ((window as unknown as { onPress: () => void }).onPress = new Function(src) as () => void), reverse(ms));
      await S().p.click("#go");
      const r = await lookWait();
      expect(r.note).toMatch(/^idle \(waitForUI5, \d+ ms\)$/);
      expect(await sincePress(Date.now())).toBeGreaterThanOrEqual(ms + 50);
      expect(await S().p.evaluate(() => document.getElementById("t1")?.textContent)).toBe("Status: dialog; attachments 0");
    });

  test("driver: a look on a page that changed since it was read asks UI5 at once", async () => {
    await open();
    const d = driverOf();
    await d.look({ compact: true });
    // More than the 800 ms within which a look takes the wait before it for its own.
    await S().p.waitForTimeout(900);
    await S().p.evaluate(() => void ((document.getElementById("t1") as HTMLElement).textContent = "Status: changed"));
    const t0 = Date.now();
    expect(await d.look({ compact: true })).toContain('Text #t1 "Status: changed"');
    const waited = /\bidle \d+ \(waitForUI5 (\d+) ms\)/.exec(String(d.timing(t0)));
    expect(waited).not.toBeNull();
    expect(Number(waited?.[1])).toBeLessThan(90);
  }, 20_000);

  // The watch of the address after a press (300 ms, for a route that begins after UI5 said idle) is shorter by the
  // time the page's hold alone kept the wait going: a route that began in the hold is in the address when the wait
  // ends. After a wait that work ended (a request longer than the hold), the whole watch, as before.
  /** The driver presses Go; what the press's handler does is `onPress`. The timing line of the press, and the address after it. */
  const drive = async (onPress: string) => {
    await open();
    const d = driverOf();
    await d.look({ compact: true });
    await S().p.evaluate((src) => ((window as unknown as { onPress: () => void }).onPress = new Function(src) as () => void), onPress);
    const t0 = Date.now();
    const said = await d.act({ do: "press", id: "go" });
    return { d, said, timing: String(d.timing(t0)), since: await sincePress(Date.now()), url: S().p.url() };
  };

  test("driver: a press that changes no address is held its 1,500 ms, and the address is not watched on top", async () => {
    // The page says for how long its hold alone kept the wait going: here from the end of the launchpad's activity
    // timer (1,000 ms after the mouse went down) to the hold's end, 400 ms and more. On a machine so loaded that the
    // page's questions come 100 ms and more late, less than 300 ms may be left and the address is watched for the
    // rest: that round says nothing, and another is made.
    let watched = Number.NaN;
    let held = 0;
    for (let round = 0; !(watched < 140) && round < 3; round++) {
      const r = await drive(`document.getElementById("t1").textContent = "Status: pressed";`);
      expect(r.said).toContain("press ");
      // What the page said of its hold is in the timing line, not in the answer.
      expect(r.said).not.toContain("[held");
      held = Number(/\(waitForUI5 \d+ ms \[held (\d+) ms\]\)/.exec(r.timing)?.[1] ?? 0);
      expect(r.since).toBeGreaterThanOrEqual(1500);
      expect(r.timing).not.toMatch(/\bidle 2×/);
      // The watch took 300 ms and more: polls of 150 ms. Now the address is read once.
      watched = Number(/\broute (\d+)/.exec(r.timing)?.[1]);
    }
    expect(watched).toBeLessThan(140);
    expect(held).toBeGreaterThanOrEqual(300);
  }, 60_000);

  // Review of #343: the hold says nothing of a route that begins when a request has ended. After a wait such a
  // request ended, the address is watched its 300 ms as before the hold was.
  test("driver: a press whose request ends after the hold, and whose route begins 120 ms after the request on a tick UI5 does not count: the route is waited for", async () => {
    const r = await drive(
      `const x = new XMLHttpRequest(); x.open("GET", "/slow?ms=1900"); x.onload = () => { const h = setInterval(() => { clearInterval(h); location.hash = "#Customer-manage&/Customer('2')"; document.getElementById("t1").textContent = "Status: customer 2"; }, 120); }; x.send();`,
    );
    // The address when the press answered: the new one. The press's wait, then the route's.
    expect(r.url).toEndWith("#Customer-manage&/Customer('2')");
    expect(r.timing).toMatch(/\bidle 2× /);
    expect(r.since).toBeGreaterThanOrEqual(1900 + 120 + 700);
    expect(await r.d.look({ compact: true })).toContain('Text #t1 "Status: customer 2"');
  }, 20_000);

  test("driver: a press whose request ends after the hold and changes no address: watched its 300 ms, as before", async () => {
    const r = await drive(`const x = new XMLHttpRequest(); x.open("GET", "/slow?ms=1900"); x.onload = () => { document.getElementById("t1").textContent = "Status: answered"; }; x.send();`);
    expect(r.since).toBeGreaterThanOrEqual(1900 + 290);
    expect(r.timing).not.toContain("[held");
    expect(Number(/\broute (\d+)/.exec(r.timing)?.[1])).toBeGreaterThanOrEqual(290);
    expect(await r.d.look({ compact: true })).toContain('Text #t1 "Status: answered"');
  }, 20_000);

  for (const ms of [400, 1200])
    test(`driver: a press whose route begins ${ms} ms after it, on a tick UI5 does not count: read when the hold ends, the route waited for`, async () => {
      const r = await drive(`const h = setInterval(() => { clearInterval(h); location.hash = "#Customer-manage&/Customer('1')"; document.getElementById("t1").textContent = "Status: customer 1"; }, ${ms});`);
      expect(r.url).toEndWith("#Customer-manage&/Customer('1')");
      // The press's wait, then the route's (the address quiet for 700 ms, and UI5 asked again).
      expect(r.timing).toMatch(/\bidle 2× /);
      expect(r.since).toBeGreaterThanOrEqual(ms + 700);
      expect(await r.d.look({ compact: true })).toContain('Text #t1 "Status: customer 1"');
    }, 20_000);

  for (const ms of [1100, 1250, 1400])
    test(`driver, FIN-08: a press (Reverse) whose page is re-read ${ms} ms after it: the answer's read has the re-read page`, async () => {
      const r = await drive(reverse(ms));
      expect(await r.d.look({ compact: true })).toContain('Text #t1 "Status: dialog; attachments 0"');
    }, 20_000);

  test("diagnose: a wait on an app promise says where the promise was made", async () => {
    await open();
    const r = await pressAndWait(`(function appWork() { new Promise((ok) => setTimeout(ok, 3000)); })();`, { diagnose: true });
    // The activity timer runs too while the promise is waited for: named, with the promise's place.
    expect(r.note).toMatch(/\[waited on a timer, a promise; 1000 ms timer set at SessionHandler\.userActivityHandler \(flp:\d+\); promise made at appWork /);
  });
});

/** A page whose autowaiter always waits on a request, and that asks `paths` in turns, each answered after 200 ms. */
describe.skipIf(!process.env.SAP_TEST_CHROME)("a look's wait on a page that asks its server for news all the time (GitHub #368)", () => {
  const { test, current } = concurrentTests(async () => openTestPage(), (s) => s.context.close());

  async function wait(paths: string[], o: { atOnce?: boolean; page?: string; timeoutMs?: number } = {}): Promise<{ note: string; ms: number }> {
    const { page } = current();
    await page.route("**/*", async (r) => {
      if (new URL(r.request().url()).pathname !== "/story") {
        await new Promise((ok) => setTimeout(ok, 200));
        return r.fulfill({ body: "{}" }).catch(() => {});
      }
      return r.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body><p id="t">Stock</p><script>
          const waiter = { name: "fetchWaiter", waiter: { isEnabled: () => true, hasPending: () => true } };
          const mods = { "sap/ui/test/RecordReplay": {}, "sap/ui/test/autowaiter/_autoWaiter": { hasToWait: () => true, getWaiters: () => [waiter] } };
          sap = { ui: { getCore: () => ({ getUIDirty: () => false, byId: () => undefined }), require: (m, ok) => (typeof m === "string" ? mods[m] : ok(mods[m[0]])) } };
          (async () => { for (let i = 0; ; i++) await fetch(${JSON.stringify(paths)}[i % ${paths.length}] + "?n=" + i); })();
          ${o.page ?? ""}
        </script></body>`,
      });
    });
    await page.goto("http://sac.test/story");
    const t0 = Date.now();
    const note = await page.evaluate(ui5Idle, { timeoutMs: o.timeoutMs ?? 6000, recordReplay: true, atOnce: o.atOnce ?? true });
    return { note, ms: Date.now() - t0 };
  }

  test("ends after 3 s with nothing drawn and nothing busy, and says what UI5 waits on", async () => {
    const r = await wait(["/news"], { timeoutMs: 15_000 });
    expect(r.note).toStartWith("idle (busy state; UI5 still waits on work, ");
    expect(r.ms).toBeGreaterThanOrEqual(3000);
    expect(r.ms).toBeLessThan(12_000);
  });

  // Each is waited for to the end of its time: the page may still be loading.
  for (const [name, paths, o] of [
    ["the wait after an action", ["/news"], { atOnce: false }],
    ["OData requests, one address for all", ["/sap/opu/odata4/x/$batch"], {}],
    ["requests to a new address each time (an app loading its parts)", Array.from({ length: 60 }, (_, i) => `/part${i}`), {}],
    ["a page that still draws", ["/news"], { page: `setInterval(() => { document.getElementById("t").textContent = "Stock " + Date.now(); }, 1000);` }],
    ["a busy indicator that comes and goes", ["/news"], { page: `const b = document.createElement("div"); b.className = "sapUiLocalBusyIndicator"; b.style.cssText = "width:20px;height:20px;visibility:hidden"; document.body.append(b); setInterval(() => { b.style.visibility = b.style.visibility === "hidden" ? "visible" : "hidden"; }, 800);` }],
  ] as [string, string[], { atOnce?: boolean; page?: string }][])
    test(`is not cut short: ${name}`, async () => {
      expect((await wait(paths, o)).ms).toBeGreaterThanOrEqual(5900);
    });
});
