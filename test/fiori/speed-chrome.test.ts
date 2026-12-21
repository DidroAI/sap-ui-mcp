/**
 * Fiori speed (SAP-178) in a real page: the change token a look relies on to give a read again (pageWatch) moves with
 * every kind of change a read could see, and the wait after UI5 is idle (ui5Settle) lasts as long as a real CSS
 * transition. Then the driver end to end: a look on an unchanged page is not read again, and a change made after the
 * read (by the page itself, by a script, by a request) is read. Synthetic pages in Chromium, a minimal UI5 stand-in.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/fiori/speed-chrome.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../../src/browser/chrome.js";
import { FioriDriver } from "../../src/fiori/driver.js";
import { TARGET_ATTR } from "../../src/fiori/ui5.js";
import { pageWatch, ui5Settle } from "../../src/fiori/watch.js";
import { openTestPage } from "../helpers/shared-chrome.js";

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
  let context: BrowserContext;
  let page: Page;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    await page.route("**/*", (r) => {
      const u = new URL(r.request().url());
      if (u.pathname === "/slow") return new Promise<void>((done) => setTimeout(() => void r.fulfill({ body: "ok" }).then(done, done), 400));
      // A stylesheet and an image that come after the read (their DOM was there before).
      if (u.pathname === "/late.css") return new Promise<void>((done) => setTimeout(() => void r.fulfill({ contentType: "text/css", body: "#t1 { display: none }" }).then(done, done), 300));
      if (u.pathname === "/late.png")
        return new Promise<void>((done) => setTimeout(() => void r.fulfill({ contentType: "image/png", body: Buffer.from(PNG, "base64") }).then(done, done), 300));
      return r.fulfill({ contentType: "text/html", body: PAGE });
    });
  });
  afterAll(async () => {
    await context?.close();
  });
  beforeEach(async () => {
    // A new document each time (only another hash would keep the one before).
    await page.goto("about:blank");
    await page.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#SalesOrder-display");
  });

  const start = () => page.evaluate(pageWatch, { op: "start" as const, ignore: TARGET_ATTR });
  const check = () => page.evaluate(pageWatch, { op: "check" as const, ignore: TARGET_ATTR });

  test("pageWatch: nothing watches a new page; once started, nothing changed: the same token", async () => {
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
    ["a text changed", () => page.evaluate(() => (document.getElementById("t1") as HTMLElement).firstChild && ((document.getElementById("t1") as HTMLElement).firstChild as Text).replaceData(0, 6, "STATUS"))],
    ["an element added", () => page.evaluate(() => document.body.appendChild(document.createElement("p")))],
    ["an attribute set", () => page.evaluate(() => document.getElementById("t1")?.setAttribute("aria-busy", "true"))],
    ["a class changed", () => page.evaluate(() => document.getElementById("t1")?.classList.add("sapUiHidden"))],
    ["a value typed", () => page.fill("#in", "typed")],
    ["a value set by script (no event, no attribute)", () => page.evaluate(() => ((document.getElementById("in") as HTMLInputElement).value = "by script"))],
    ["a box checked by script", () => page.evaluate(() => {
      const c = document.createElement("input");
      c.type = "checkbox";
      document.body.appendChild(c);
    })],
    ["the address changed", () => page.evaluate(() => (location.hash = "#SalesOrder-change"))],
    ["an element scrolled", () => page.evaluate(() => ((document.getElementById("scroller") as HTMLElement).scrollTop = 100))],
    ["the window resized", () => page.setViewportSize({ width: 900, height: 700 })],
    ["the focus moved", () => page.focus("#in")],
    ["inside a shadow root", () => page.evaluate(() => ((document.getElementById("host") as HTMLElement).shadowRoot?.getElementById("inner") as HTMLElement).append("!"))],
    ["a request sent and answered", () => page.evaluate(() => fetch("/fast").then((r) => r.text()))],
  ];
  for (const [what, change] of changes)
    test(`pageWatch: ${what}: another token`, async () => {
      const t = await start();
      await change();
      await page.waitForTimeout(20);
      const now = await check();
      expect(now).not.toBe(t);
      expect(now).not.toBe("");
    });

  test("pageWatch: a shadow root attached later to an element already there (a web component upgrading): another token", async () => {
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
      await page.evaluate(put);
      const t = await start();
      const h = () => page.evaluate(() => (document.getElementById("t1") as HTMLElement).offsetHeight);
      const before = await h();
      expect(await check()).toBe(t);
      await page.waitForTimeout(500);
      const now = await check();
      expect(now).not.toBe(t);
      expect(now).not.toBe("");
      if (what.startsWith("a stylesheet")) expect([before, await h()]).toEqual([before, 0]);
    });

  test("pageWatch: the driver's own target mark is not a change", async () => {
    const t = await start();
    await page.evaluate((a) => document.getElementById("t1")?.setAttribute(a, "1"), TARGET_ATTR);
    await page.evaluate((a) => document.getElementById("t1")?.removeAttribute(a), TARGET_ATTR);
    expect(await check()).toBe(t);
  });

  test("pageWatch: a request still open, or a transition running: busy until it ends", async () => {
    await start();
    await page.evaluate(() => {
      const x = new XMLHttpRequest();
      x.open("GET", "/slow");
      x.send();
    });
    expect(await check()).toBe("busy");
    await page.waitForTimeout(700);
    expect(await check()).toMatch(/^\w+:/);
    const slow = page.evaluate(() => fetch("/slow").then(() => "done")).catch(() => "closed");
    await page.waitForTimeout(50);
    expect(await check()).toBe("busy");
    expect(await slow).toBe("done");
    await page.waitForTimeout(50);
    expect(await check()).toMatch(/^\w+:/);
    await page.evaluate(() => document.getElementById("box")?.classList.add("wide"));
    await page.waitForTimeout(30);
    expect(await check()).toBe("busy");
    await page.waitForTimeout(400);
    expect(await check()).toMatch(/^\w+:/);
  });

  test("pageWatch: an animation that runs forever (a busy indicator's dots) is no change", async () => {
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
    await start();
    await page.reload();
    expect(await check()).toBe("");
  });

  test("ui5Settle: a real transition is waited for to its end; nothing moving, back at once", async () => {
    let t0 = Date.now();
    expect(await page.evaluate(ui5Settle, { maxMs: 1000, quietMs: 40 })).toBeLessThan(120);
    expect(Date.now() - t0).toBeLessThan(400);
    await page.evaluate(() => document.getElementById("box")?.classList.add("wide"));
    t0 = Date.now();
    const ms = await page.evaluate(ui5Settle, { maxMs: 1000, quietMs: 40 });
    expect(ms).toBeGreaterThanOrEqual(220);
    expect(await page.evaluate(() => getComputedStyle(document.getElementById("box") as HTMLElement).width)).toBe("300px");
  });

  /** The driver on this tab; RecordReplay off (there is none): the busy state alone, and the fixed wait. */
  const driverOf = () => new FioriDriver({ id: "T1", title: "Order", url: page.url(), page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 3000 });
  const reads = () => page.evaluate(() => (window as unknown as { reads: number }).reads);

  test("driver: an unchanged page is not read again; a change the page makes later is read", async () => {
    const d = driverOf();
    const v1 = await d.look({ compact: true });
    expect(v1).toContain('Text #t1 "Status: open"');
    const n = await reads();
    expect(n).toBeGreaterThan(0);
    expect(await d.look({ compact: true })).toBe(v1);
    expect(await reads()).toBe(n);
    // The app changes the text a moment later (an answer that came, a timer).
    await page.evaluate(() => setTimeout(() => (document.getElementById("t1") as HTMLElement).replaceChildren("Status: released"), 50));
    await page.waitForTimeout(120);
    expect(await d.look({ compact: true })).toContain('Text #t1 "Status: released"');
  }, 20_000);

  test("driver: a value set by script, a request in flight: read again", async () => {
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
