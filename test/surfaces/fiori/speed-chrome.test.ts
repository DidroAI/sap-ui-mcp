/**
 * Fiori speed (SAP-178) in a real page: the change token a look relies on to give a read again (pageWatch) moves with
 * every kind of change a read could see, and the wait after UI5 is idle (ui5Settle) lasts as long as a real CSS
 * transition. Then the driver end to end: a look on an unchanged page is not read again, and a change made after the
 * read (by the page itself, by a script, by a request) is read. Synthetic pages in Chromium, a minimal UI5 stand-in.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/fiori/speed-chrome.test.ts
 */
import { describe, expect } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { pageWatch, ui5Settle } from "../../../src/surfaces/fiori/watch.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { openTestPage } from "../../helpers/shared-chrome.js";
import { TARGET_ATTR } from "../../../src/surfaces/fiori/page/types.js";

/** A page with one UI5 Text control whose text is the DOM's; each read of it is counted (window.reads). */
const PAGE = `<!doctype html><title>Order</title>
<style>#box { width: 100px; transition: width 250ms linear; } #box.wide { width: 300px; } #dots { animation: spin 1s linear infinite; } @keyframes spin { to { transform: rotate(360deg); } }</style>
<body><div id="t1" data-sap-ui="t1">Status: open</div><input id="in" value="a"><div id="box"></div><div id="scroller" style="height:50px;overflow:auto"><div style="height:500px">x</div></div>
<div id="host"></div>
<script>
window.reads = 0;
const text = () => document.getElementById("t1").textContent;
const ctl = { getId: () => "t1", isA: (t) => t === "sap.m.Text", getText: () => (window.reads++, text()), getDomRef: () => document.getElementById("t1"), getVisible: () => true, getParent: () => null, getTooltip_AsString: () => "",
  getMetadata: () => ({ getName: () => "sap.m.Text", getAllProperties: () => ({ text: {} }), getAllAggregations: () => ({}) }), getProperty: (k) => (k === "text" ? (window.reads++, text()) : undefined) };
const all = { t1: ctl };
const Element = { registry: { all: () => all }, getElementById: (id) => all[id] };
window.sap = { ui: { getCore: () => ({ byId: (id) => all[id] }), require: (n) => (n === "sap/ui/core/Element" ? Element : undefined), version: "1.120.0" } };
const sh = document.getElementById("host").attachShadow({ mode: "open" });
sh.innerHTML = "<span id='inner'>shadow</span>";
</script></body>`;

/** A 1x1 PNG. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

describe.skipIf(!process.env.SAP_TEST_CHROME)("Fiori speed in a real page", () => {
  // Each test has a context and a page of its own, on a new document, so the tests run at once.
  const { test, current: S } = concurrentTests(
    async (): Promise<{ context: BrowserContext; page: Page; letLateCome: () => void; nextHeld: () => Promise<() => void> }> => {
      const { context, page } = await openTestPage();
      // A stylesheet and an image that come after the read (their DOM was there before): held until the test lets them.
      let letLateCome = () => {};
      const late = new Promise<void>((r) => (letLateCome = r));
      // A request to /held stays open until the test lets it go: nextHeld() gives the next one's go once it came.
      const waiting: ((go: () => void) => void)[] = [];
      const came: (() => void)[] = [];
      const nextHeld = () => new Promise<() => void>((r) => {
        const go = came.shift();
        if (go) r(go);
        else waiting.push(r);
      });
      await page.route("**/*", (r) => {
        const u = new URL(r.request().url());
        if (u.pathname === "/slow") return new Promise<void>((done) => setTimeout(() => void r.fulfill({ body: "ok" }).then(done, done), 400));
        if (u.pathname === "/held")
          return new Promise<void>((answer) => {
            const go = () => answer();
            const w = waiting.shift();
            if (w) w(go);
            else came.push(go);
          }).then(() => r.fulfill({ body: "ok" })).catch(() => {});
        if (u.pathname === "/late.css") return late.then(() => r.fulfill({ contentType: "text/css", body: "#t1 { display: none }" })).catch(() => {});
        if (u.pathname === "/late.png") return late.then(() => r.fulfill({ contentType: "image/png", body: Buffer.from(PNG, "base64") })).catch(() => {});
        return r.fulfill({ contentType: "text/html", body: PAGE });
      });
      await page.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#SalesOrder-display");
      return { context, page, letLateCome, nextHeld };
    },
    (s) => s.context.close(),
  );

  const start = () => S().page.evaluate(pageWatch, { op: "start" as const, ignore: TARGET_ATTR });
  const check = () => S().page.evaluate(pageWatch, { op: "check" as const, ignore: TARGET_ATTR });
  /** The token once it is no longer `t` (an event the page fires with its next frame, a load), or `t` after `ms`. */
  const changedFrom = async (t: string, ms = 3000) => {
    const until = Date.now() + ms;
    for (;;) {
      const now = await check();
      if (now !== t || Date.now() > until) return now;
      await S().page.waitForTimeout(20);
    }
  };
  /** The token once the page is no longer busy (a request ended, a transition ran to its end), or "busy" after `ms`. */
  const notBusy = async (ms = 3000) => {
    const until = Date.now() + ms;
    for (;;) {
      const now = await check();
      if (now !== "busy" || Date.now() > until) return now;
      await S().page.waitForTimeout(20);
    }
  };

  test("pageWatch: nothing watches a new page; once started, nothing changed: the same token", async () => {
    const { page } = S();
    expect(await check()).toBe("");
    const t = await start();
    expect(t).toMatch(/^\w+:\d+:-?\d+:\d+x\d+:https:\/\/flp\.test\//);
    expect(await check()).toBe(t);
    expect(await check()).toBe(t);
    // Reading the page changes nothing.
    await page.evaluate(() => document.body.getBoundingClientRect());
    expect(await check()).toBe(t);
  });

  const changes: [string, () => Promise<unknown>][] = [
    ["a text changed", () => S().page.evaluate(() => (document.getElementById("t1") as HTMLElement).firstChild && ((document.getElementById("t1") as HTMLElement).firstChild as Text).replaceData(0, 6, "STATUS"))],
    ["an element added", () => S().page.evaluate(() => document.body.appendChild(document.createElement("p")))],
    ["an attribute set", () => S().page.evaluate(() => document.getElementById("t1")?.setAttribute("aria-busy", "true"))],
    ["a class changed", () => S().page.evaluate(() => document.getElementById("t1")?.classList.add("sapUiHidden"))],
    ["a value typed", () => S().page.fill("#in", "typed")],
    ["a value set by script (no event, no attribute)", () => S().page.evaluate(() => ((document.getElementById("in") as HTMLInputElement).value = "by script"))],
    ["a box checked by script", () => S().page.evaluate(() => {
      const c = document.createElement("input");
      c.type = "checkbox";
      document.body.appendChild(c);
    })],
    ["the address changed", () => S().page.evaluate(() => (location.hash = "#SalesOrder-change"))],
    ["an element scrolled", () => S().page.evaluate(() => ((document.getElementById("scroller") as HTMLElement).scrollTop = 100))],
    ["the window resized", () => S().page.setViewportSize({ width: 900, height: 700 })],
    ["the focus moved", () => S().page.focus("#in")],
    ["inside a shadow root", () => S().page.evaluate(() => ((document.getElementById("host") as HTMLElement).shadowRoot?.getElementById("inner") as HTMLElement).append("!"))],
    ["a request sent and answered", () => S().page.evaluate(() => fetch("/fast").then((r) => r.text()))],
  ];
  for (const [what, change] of changes)
    test(`pageWatch: ${what}: another token`, async () => {
      const t = await start();
      await change();
      const now = await changedFrom(t);
      expect(now).not.toBe(t);
      expect(now).not.toBe("");
    });

  test("pageWatch: a shadow root attached later to an element already there (a web component upgrading): another token", async () => {
    const { page } = S();
    await page.evaluate(() => document.body.appendChild(Object.assign(document.createElement("div"), { id: "late" })));
    const t = await start();
    await page.evaluate(() => {
      const r = (document.getElementById("late") as HTMLElement).attachShadow({ mode: "open" });
      r.innerHTML = "<button>Home</button>";
    });
    const now = await check();
    expect(now).not.toBe(t);
    // Watched from then on: the same again, until it changes.
    expect(await check()).toBe(now);
    await page.evaluate(() => (document.getElementById("late") as HTMLElement).shadowRoot?.append("x"));
    expect(await check()).not.toBe(now);
  });

  for (const [what, put] of [
    ["a stylesheet that hides a control", () => void document.head.appendChild(Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/late.css" }))],
    ["an image", () => void document.body.appendChild(Object.assign(document.createElement("img"), { src: "/late.png" }))],
  ] as [string, () => void][])
    test(`pageWatch: ${what}, loaded after the read with no DOM change then: another token`, async () => {
      const { page } = S();
      await page.evaluate(put);
      const t = await start();
      const h = () => page.evaluate(() => (document.getElementById("t1") as HTMLElement).offsetHeight);
      const before = await h();
      expect(await check()).toBe(t);
      S().letLateCome();
      const now = await changedFrom(t);
      expect(now).not.toBe(t);
      expect(now).not.toBe("");
      if (what.startsWith("a stylesheet")) expect([before, await h()]).toEqual([before, 0]);
    });

  test("pageWatch: the driver's own target mark is not a change", async () => {
    const { page } = S();
    const t = await start();
    await page.evaluate((a) => document.getElementById("t1")?.setAttribute(a, "1"), TARGET_ATTR);
    await page.evaluate((a) => document.getElementById("t1")?.removeAttribute(a), TARGET_ATTR);
    expect(await check()).toBe(t);
  });

  test("pageWatch: a request still open, or a transition running: busy until it ends", async () => {
    const { page, nextHeld } = S();
    await start();
    // Requests the server holds until the test lets them go: open for as long as the checks take, however loaded the machine.
    await page.evaluate(() => {
      const x = new XMLHttpRequest();
      x.open("GET", "/held");
      x.send();
    });
    const xhrGo = await nextHeld();
    expect(await check()).toBe("busy");
    xhrGo();
    expect(await notBusy()).toMatch(/^\w+:/);
    const slow = page.evaluate(() => fetch("/held").then(() => "done")).catch(() => "closed");
    const fetchGo = await nextHeld();
    expect(await check()).toBe("busy");
    fetchGo();
    expect(await slow).toBe("done");
    expect(await notBusy()).toMatch(/^\w+:/);
    // The check in the same task of the page as the change (as Playwright runs a function: its source): the transition
    // (250 ms) has just begun, whatever the machine's load.
    const op = JSON.stringify({ op: "check", ignore: TARGET_ATTR });
    expect(await page.evaluate(`(document.getElementById("box").classList.add("wide"), (${pageWatch})(${op}))`)).toBe("busy");
    expect(await notBusy()).toMatch(/^\w+:/);
    // Busy to its end: a token given while it still ran would find the box under 300 px.
    expect(await page.evaluate(() => getComputedStyle(document.getElementById("box") as HTMLElement).width)).toBe("300px");
  });

  test("pageWatch: an animation that runs forever (a busy indicator's dots) is no change", async () => {
    const { page } = S();
    await page.evaluate(() => {
      const d = document.createElement("div");
      d.id = "dots";
      document.body.appendChild(d);
    });
    await page.waitForTimeout(100);
    const t = await start();
    await page.waitForTimeout(300);
    expect(await check()).toBe(t);
  });

  test("pageWatch: after a new document, nothing watches it: no token", async () => {
    const { page } = S();
    await start();
    await page.reload();
    expect(await check()).toBe("");
  });

  test("ui5Settle: a real transition is waited for to its end; nothing moving, back at once", async () => {
    const { page } = S();
    // ui5Settle's own sleeps (16 ms each, marked with the UI5 autowaiter's word) are counted.
    await page.evaluate(() => {
      const w = window as unknown as { sleeps: number; setTimeout: (...a: unknown[]) => unknown };
      const real = w.setTimeout.bind(window);
      w.sleeps = 0;
      w.setTimeout = (...a) => {
        if (a[2] === "TIMEOUT_WAITER_IGNORE") w.sleeps++;
        return real(...a);
      };
    });
    let t0 = Date.now();
    // Back once nothing moved for 40 ms (about 50 ms by the page's clock), far from the limit of 1,000 ms; the bounds
    // leave room for a loaded machine, whose timers come late.
    expect(await page.evaluate(ui5Settle, { maxMs: 1000, quietMs: 40 })).toBeLessThan(500);
    expect(Date.now() - t0).toBeLessThan(1000);
    // What tells it from a fixed wait of 300 ms (19 sleeps), whatever the load: 40 ms take 4 sleeps at most, and
    // timers that come late only make them fewer.
    const sleeps = await page.evaluate(() => (window as unknown as { sleeps: number }).sleeps);
    expect(sleeps).toBeGreaterThan(0);
    expect(sleeps).toBeLessThanOrEqual(4);
    t0 = Date.now();
    // The transition begins in the same task of the page as the wait (as Playwright runs a function: its source), so
    // all of it is ahead of the wait: a round trip between the two took 50 ms of it on a loaded machine.
    const ms = (await page.evaluate(`(document.getElementById("box").classList.add("wide"), (${ui5Settle})({ maxMs: 1000, quietMs: 40 }))`)) as number;
    expect(ms).toBeGreaterThanOrEqual(220);
    expect(await page.evaluate(() => getComputedStyle(document.getElementById("box") as HTMLElement).width)).toBe("300px");
  });

  /** The driver on this tab; RecordReplay off (there is none): the busy state alone, and the fixed wait. */
  const driverOf = () => new FioriDriver({ id: "T1", title: "Order", url: S().page.url(), page: S().page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 3000 });
  const reads = () => S().page.evaluate(() => (window as unknown as { reads: number }).reads);

  test("driver: an unchanged page is not read again; a change the page makes later is read", async () => {
    const { page } = S();
    const d = driverOf();
    const v1 = await d.look({ compact: true });
    expect(v1).toContain('Text #t1 "Status: open"');
    const n = await reads();
    expect(n).toBeGreaterThan(0);
    expect(await d.look({ compact: true })).toBe(v1);
    expect(await reads()).toBe(n);
    // The app changes the text a moment later (an answer that came, a timer).
    await page.evaluate(() => setTimeout(() => (document.getElementById("t1") as HTMLElement).replaceChildren("Status: released"), 50));
    await page.waitForFunction(() => document.getElementById("t1")?.textContent === "Status: released");
    expect(await d.look({ compact: true })).toContain('Text #t1 "Status: released"');
  }, 20_000);

  test("driver: a value set by script, a request in flight: read again", async () => {
    const { page } = S();
    const d = driverOf();
    await d.look({ compact: true });
    let n = await reads();
    await page.evaluate(() => ((document.getElementById("in") as HTMLInputElement).value = "z"));
    await d.look({ compact: true });
    expect(await reads()).toBeGreaterThan(n);
    n = await reads();
    const slow = page.evaluate(() => fetch("/slow").then(() => "done")).catch(() => "closed");
    await page.waitForTimeout(30);
    await d.look({ compact: true });
    expect(await reads()).toBeGreaterThan(n);
    expect(await slow).toBe("done");
  }, 20_000);
});
