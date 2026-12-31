/**
 * A Fiori tab whose page stops answering after a press, a draft change or a Save (SAP-235, the Fiori side of #316). The
 * page sends the step's request and holds its script until SAP answers: the renderer takes no read and no input
 * meanwhile, as the launchpad's tab did live (bench M5, 2026-12-22). Here the request is synchronous and the test
 * answers it late, or never. Every read and input of the Fiori driver has a time limit: the call answers, says what
 * was sent and that a step that may have saved is not to be sent again, and sends nothing more to the tab.
 *
 * A synthetic UI5 app (a minimal stand-in of its controls), on its own (stand-alone) and in a launchpad's frame:
 * - Save sends its step from a timer, as UI5 does after a press: the click comes back, then the page holds;
 * - Release holds the page in the click's own handler: the click does not come back (Playwright's 8 s);
 * - the note field is a draft's: Tab ends it, and its change holds the page (a draft's PATCH), so the Tab does not come back.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/fiori/frozen-tab-chrome.test.ts
 */
import { describe, expect } from "bun:test";
import { test as bunTest } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Frame, Page } from "playwright-core";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import { normalizeAction } from "../../../src/guard/action.js";
import type { Driver, SessionInfo, Surface } from "../../../src/core/types.js";
import { actionLabel, inputNotPerformed, inputReached } from "../../../src/surfaces/browser/frozen.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { connect } from "../../../src/sdk/index.js";
import { ledgerWithTestSurfaces } from "../../../src/sdk/session.js";
import { frozenAt } from "../../../src/surfaces/webgui/session.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { openTestPage } from "../../helpers/shared-chrome.js";
import { tempDirs } from "../../helpers/tmp.js";
import { sapRequest } from "../../../src/surfaces/fiori/requests.js";

const tmp = tempDirs();
const exe = process.env.SAP_TEST_CHROME;

const APP_PATH = "/sap/bc/ui5_ui5/sap/zorder/index.html";
/** The app's page: a draft (IsActiveEntity=false), so that a change of its note field changes the draft on the server. */
const APP_HASH = "#/Order(ID='4711',IsActiveEntity=false)";

/**
 * The app. Each step's request is a synchronous POST of the OData batch, as a draft's PATCH or a Save sends it: the
 * page takes nothing until it is answered. `window.sent` counts the steps the page took.
 */
const APP = `<!doctype html><html lang="en"><head><title>Order 4711</title></head><body>
<button id="save" style="width:80px;height:30px">Save</button>
<button id="release" style="width:80px;height:30px">Release</button>
<div style="position:relative;width:80px;height:30px"><button id="post" style="width:80px;height:30px">Post</button><div style="position:absolute;inset:0;z-index:5"></div></div>
<div id="note"><input id="note-inner" value=""></div>
<div id="qty"><input id="qty-inner" value="1"></div>
<button id="savelate" style="width:80px;height:30px">Save later</button>
<div id="status" data-sap-ui="status">Order 4711</div>
<script>
  const ctl = (id, type, p) => ({ getId: () => id, isA: (t) => t === type, getDomRef: () => document.getElementById(id), getFocusDomRef: () => document.getElementById(id === "note" || id === "qty" ? id + "-inner" : id),
    getVisible: () => true, getEnabled: () => true, getEditable: () => true, getParent: () => null, getTooltip_AsString: () => "", getText: () => p.text, getValue: () => document.getElementById("note-inner").value,
    getMetadata: () => ({ getName: () => type, getAllProperties: () => Object.fromEntries(Object.keys(p).map((k) => [k, {}])), getAllAggregations: () => ({}) }), getProperty: (k) => (k === "text" && id === "status" ? document.getElementById("status").textContent : p[k]) });
  const all = { save: ctl("save", "sap.m.Button", { text: "Save" }), release: ctl("release", "sap.m.Button", { text: "Release" }), post: ctl("post", "sap.m.Button", { text: "Post" }), note: ctl("note", "sap.m.Input", { value: "", editable: true, enabled: true }), qty: ctl("qty", "sap.m.Input", { value: "1", editable: true, enabled: true }), savelate: ctl("savelate", "sap.m.Button", { text: "Save later" }), status: ctl("status", "sap.m.Text", { text: "" }) };
  const Element = { registry: { all: () => all }, getElementById: (id) => all[id] };
  window.sap = { ui: { getCore: () => ({ byId: (id) => all[id] }), require: (n) => (n === "sap/ui/core/Element" ? Element : undefined), version: "1.120.0" } };
  window.sent = 0;
  function send(what) {
    window.sent++;
    const x = new XMLHttpRequest();
    x.open("POST", "/sap/opu/odata/sap/ZORDER_SRV/$batch", false);
    try { x.send(what); } catch (e) {}
    document.getElementById("status").textContent = "Order 4711: " + what + " done";
  }
  document.getElementById("save").addEventListener("click", () => setTimeout(() => send("save"), 0));
  document.getElementById("release").addEventListener("mousedown", () => send("release"));
  document.getElementById("note-inner").addEventListener("change", () => send("note"));
  window.enters = 0;
  document.getElementById("qty-inner").addEventListener("keydown", (e) => { if (e.key === "Enter") { window.enters++; send("enter"); } });
  document.getElementById("savelate").addEventListener("click", () => setTimeout(() => send("save"), 400));
  // The page's own request, not the step's: a synchronous one after ms.
  window.freezeSoon = (ms) => setTimeout(() => { const x = new XMLHttpRequest(); x.open("POST", "/sap/opu/odata/sap/ZORDER_SRV/$batch", false); try { x.send("own"); } catch (e) {} }, ms);
  // The app's own reads: a batch every 300 ms, as a list that refreshes its count does (OData's reads are POSTs too).
  window.poll = () => setInterval(() => fetch("/sap/opu/odata/sap/ZORDER_SRV/$batch", { method: "POST", body: "read" }), 300);
</script></body></html>`;

/** The launchpad around the app: UI5 and its shell in the top frame, the app in a frame of the same site. */
const SHELL = `<!doctype html><html><head><title>Home</title></head><body><div id="shell">Launchpad</div>
<iframe src="${APP_PATH}?sap-client=100${APP_HASH}" style="width:1000px;height:700px"></iframe>
<script>
  const Element = { registry: { all: () => ({}) }, getElementById: () => undefined };
  window.sap = { ui: { getCore: () => ({ byId: () => undefined }), require: (n) => (n === "sap/ui/core/Element" ? Element : undefined), version: "1.120.0" }, ushell: { Container: { getDirtyFlag: () => false } } };
</script></body></html>`;

/** The launchpad with the app on another site: its frame runs in a process of its own, apart from the launchpad's. */
const SHELL_OTHER = SHELL.replace(`<iframe src="${APP_PATH}`, `<iframe src="https://app.example${APP_PATH}`);

type Where = "stand-alone" | "launchpad" | "other site";

/** One tab of its own: the app stand-alone or in the launchpad, its step requests answered after `answerMs`, or never. */
interface Tab {
  context: BrowserContext;
  page: Page;
  /** The app's frame. */
  app: Frame;
  driver: FioriDriver;
  /** The step requests that reached the server. */
  posts: () => number;
  /** Answers the requests held now. */
  answer: () => void;
}

async function openTab(where: Where, answerMs: number | "never", tabs: Tab[]): Promise<Tab> {
  const { context, page } = await openTestPage();
  let posts = 0;
  const held: (() => void)[] = [];
  await page.route("**/*", async (r) => {
    if (r.request().method() === "POST") {
      posts++;
      await new Promise<void>((go) => {
        held.push(go);
        if (answerMs !== "never") setTimeout(go, answerMs);
      });
      return r.fulfill({ contentType: "application/json", body: "{}" }).catch(() => {});
    }
    const app = new URL(r.request().url()).pathname === APP_PATH;
    return r.fulfill({ contentType: "text/html", body: app || where === "stand-alone" ? APP : where === "other site" ? SHELL_OTHER : SHELL });
  });
  await page.goto(where === "stand-alone" ? `https://flp.test${APP_PATH}?sap-client=100${APP_HASH}` : "https://flp.test/sap/bc/ui2/flp?sap-client=100#Order-manage");
  if (where !== "stand-alone") {
    const until = Date.now() + 10_000;
    while (!page.frames().some((f) => f.url().includes(APP_PATH)) && Date.now() < until) await new Promise((x) => setTimeout(x, 50));
  }
  const app = where === "stand-alone" ? page.mainFrame() : (page.frames().find((f) => f.url().includes(APP_PATH)) as Frame);
  await app.waitForSelector("#save");
  const driver = new FioriDriver({ id: "T1", title: "Order", url: page.url(), page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", system: "S4D", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  // Reads and inputs are given the action's own wait (2 s here, or its "timeout"): the tests take seconds, not 30 s each.
  (driver as unknown as { minAnswerMs: number }).minAnswerMs = 0;
  const answer = () => {
    for (const go of held.splice(0)) go();
  };
  const tab = { context, page, app, driver, posts: () => posts, answer };
  tabs.push(tab);
  return tab;
}

/** How a promise ended, and when: a call that hangs ends as "hung" after `ms`, so that a test fails and does not hang. */
async function outcome(p: Promise<unknown>, ms: number): Promise<{ ok?: string; error?: string; hung?: true; s: number }> {
  const t0 = Date.now();
  const r = await Promise.race([
    p.then(
      (v) => ({ ok: String(v) }),
      (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }),
    ),
    new Promise<{ hung: true }>((done) => setTimeout(() => done({ hung: true }), ms)),
  ]);
  return { ...r, s: (Date.now() - t0) / 1000 };
}

const act = (tab: Tab, raw: Record<string, unknown>) => outcome(tab.driver.act(normalizeAction(raw)), 40_000);
/** The steps the app took (its own count): a step sent twice would be taken twice. */
const taken = (tab: Tab) => tab.app.evaluate(() => (window as unknown as { sent: number }).sent);

const SAVE = { do: "press", id: "save" };
const RELEASE = { do: "press", id: "release" };
const NOTE = { do: "set", id: "note", value: "deliver on Monday" };

describe.skipIf(!exe)("a Fiori tab that stops answering after a press, a draft change or a Save (SAP-235)", () => {
  const { test, current } = concurrentTests(
    () => ({ tabs: [] as Tab[] }),
    async (s) => {
      for (const t of s.tabs) {
        t.answer();
        await t.context.close().catch(() => {});
      }
    },
  );
  const open = (where: Where, answerMs: number | "never") => openTab(where, answerMs, current().tabs);

  for (const where of ["stand-alone", "launchpad"] as const) {
    test(`${where}: a Save whose request holds the page answers, says its request went to SAP and may have saved, and is sent once`, async () => {
      const tab = await open(where, "never");
      const r = await act(tab, SAVE);
      expect(r.hung).toBeUndefined();
      expect(r.error).toStartWith("press save was sent, and a request went to SAP after it; then the tab stopped answering");
      expect(r.error).toContain("it may have saved: do not send it again");
      expect(r.error).toContain("sap_look");
      expect(r.s).toBeLessThan(20);
      expect(tab.posts()).toBe(1);
    });

    test(`${where}: a press held in its own handler (the click does not come back): answered, sent once, not clicked again when the tab answers`, async () => {
      const tab = await open(where, "never");
      const r = await act(tab, RELEASE);
      expect(r.hung).toBeUndefined();
      expect(r.error).toStartWith("press release was sent, and a request went to SAP after it; then the tab stopped answering");
      expect(r.error).toContain("do not send it again");
      expect(r.error).not.toContain("Could not");
      expect(r.s).toBeLessThan(25);
      // The tab answers again: the press was taken once, and nothing presses it a second time.
      tab.answer();
      await new Promise((x) => setTimeout(x, 1500));
      expect(tab.posts()).toBe(1);
      expect(await taken(tab)).toBe(1);
    });

    test(`${where}: a draft change whose request holds the page (its Tab does not come back): answered, sent once`, async () => {
      const tab = await open(where, "never");
      const r = await act(tab, NOTE);
      expect(r.hung).toBeUndefined();
      expect(r.error).toStartWith("set note was sent, and a request went to SAP after it; then the tab stopped answering");
      expect(r.error).toContain("changes a draft, it may have saved: do not send it again");
      expect(r.s).toBeLessThan(20);
      tab.answer();
      await new Promise((x) => setTimeout(x, 1000));
      expect(tab.posts()).toBe(1);
      expect(await taken(tab)).toBe(1);
    });

    test(`${where}: the next calls on the frozen tab answer at once and send nothing: a look, a judgement, an action`, async () => {
      const tab = await open(where, "never");
      await act(tab, SAVE);
      const look = await outcome(tab.driver.look({ compact: true }), 30_000);
      expect(look.error).toStartWith("The tab does not answer");
      expect(look.s).toBeLessThan(8);
      const judged = await outcome(tab.driver.assess(normalizeAction(SAVE), { writes: "on" }), 30_000);
      expect(judged.error).toStartWith("The tab does not answer");
      expect(judged.s).toBeLessThan(8);
      const again = await act(tab, SAVE);
      expect(again.error).toStartWith("The tab does not answer");
      expect(again.error).toContain("so press save was not sent");
      expect(again.s).toBeLessThan(8);
      // A new driver on the same tab (a new call of the server) knows it too.
      const next = new FioriDriver({ id: "T1", title: "Order", url: tab.page.url(), page: tab.page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
      const other = await outcome(next.act(normalizeAction(NOTE)), 30_000);
      expect(other.error).toContain("so set note was not sent");
      expect(other.s).toBeLessThan(8);
      tab.answer();
      await new Promise((x) => setTimeout(x, 1000));
      expect(tab.posts()).toBe(1);
      expect(await taken(tab)).toBe(1);
    });

    test(`${where}: guard, both ways: the Save is judged a write on the tab that answers; on the frozen tab nothing is judged`, async () => {
      const tab = await open(where, "never");
      expect((await tab.driver.assess(normalizeAction(SAVE), { writes: "off" })).risk).toBe("commit");
      expect((await tab.driver.assess(normalizeAction(NOTE), { writes: "on" })).changesDraft).toBe(true);
      await act(tab, SAVE);
      const judged = await outcome(tab.driver.assess(normalizeAction(SAVE), { writes: "off" }), 30_000);
      expect(judged.ok).toBeUndefined();
      expect(judged.error).toStartWith("The tab does not answer");
      expect(tab.posts()).toBe(1);
    });

    test(`${where}: a tab that answers late, within the wait: the press, the draft change and the Save get their answers, each sent once`, async () => {
      // Within the inputs' own limits too (the Tab's is 1.5 s): past them, see the next test.
      const tab = await open(where, 700);
      for (const [raw, said] of [
        [RELEASE, "press Button #release"],
        [NOTE, "set Input #note"],
        [SAVE, "press Button #save"],
      ] as const) {
        const r = await act(tab, { ...raw, timeout: 20 });
        expect(r.error).toBeUndefined();
        expect(r.ok).toStartWith(said);
      }
      expect(tab.posts()).toBe(3);
      expect(await taken(tab)).toBe(3);
      const look = await outcome(tab.driver.look({ compact: true }), 30_000);
      expect(look.ok).toContain("save done");
    });

    test(`${where}: SAP gets the step after the input's own time limit, within the action's: "was sent", never "Could not"; sent once`, async () => {
      // The click's own limit is 8 s, the Tab's 1.5 s: the press is held 10 s, the draft change 3 s.
      for (const [ms, raw, words] of [
        [10_000, RELEASE, "press release was sent, and a request went to SAP after it, though the page took it late"],
        [3000, NOTE, "set note was sent, and a request went to SAP after it, though the page took it late"],
      ] as const) {
        const tab = await open(where, ms);
        const r = await act(tab, { ...raw, timeout: 20 });
        expect(r.hung).toBeUndefined();
        expect(r.error ?? r.ok).not.toContain("Could not");
        expect(r.error).toStartWith(words);
        expect(r.error).toContain("do not send it again");
        expect(tab.posts()).toBe(1);
        expect(await taken(tab)).toBe(1);
        expect(frozenAt(tab.page)).toBeUndefined();
      }
    });

    test(`${where}: a tab that answers after the call gave up: the next look reads it again, and nothing was sent twice`, async () => {
      const tab = await open(where, "never");
      const r = await act(tab, SAVE);
      expect(r.error).toContain("do not send it again");
      tab.answer();
      await new Promise((x) => setTimeout(x, 500));
      const look = await outcome(tab.driver.look({ compact: false }), 30_000);
      expect(look.error).toBeUndefined();
      expect(look.ok).toContain("save done");
      expect(tab.posts()).toBe(1);
      expect(await taken(tab)).toBe(1);
    });
  }

  test("a click that never reached the page (a cover over the button) while the app sends its own batches: still \"Could not\", nothing said sent", async () => {
    const tab = await open("stand-alone", 50);
    await tab.app.evaluate(() => (window as unknown as { poll: () => void }).poll());
    const r = await act(tab, { do: "press", id: "post", timeout: 20 });
    expect(r.hung).toBeUndefined();
    expect(r.error).toStartWith('Could not press "post"');
    expect(r.error).not.toContain("was sent");
    expect(tab.posts()).toBeGreaterThan(3);
    expect(await taken(tab)).toBe(0);
  });

  test("other site: a key whose answer holds the app's frame: answered; the frame stays known frozen, and a second key is not sent", async () => {
    const tab = await open("other site", "never");
    expect((await act(tab, { do: "focus", id: "qty" })).error).toBeUndefined();
    const first = await act(tab, { do: "key", key: "Enter" });
    expect(first.hung).toBeUndefined();
    expect(first.error).toStartWith("key Enter was sent, and ");
    expect(first.error).toContain("then the tab stopped answering");
    // The launchpad's own frame answers (it runs apart): the tab is still known not to answer, by the app's frame.
    const look = await outcome(tab.driver.look({ compact: true }), 30_000);
    expect(look.error).toStartWith("The tab does not answer");
    const second = await act(tab, { do: "key", key: "Enter" });
    expect(second.error).toContain("so key Enter was not sent");
    tab.answer();
    await new Promise((x) => setTimeout(x, 1500));
    expect(await taken(tab)).toBe(1);
    expect(await tab.app.evaluate(() => (window as unknown as { enters: number }).enters)).toBe(1);
  });

  test("other site: a Save the app's frame takes from a timer after the click and the unmark: no success, sent once", async () => {
    const tab = await open("other site", "never");
    const r = await act(tab, { do: "press", id: "savelate" });
    expect(r.hung).toBeUndefined();
    expect(r.ok).toBeUndefined();
    expect(r.error).toStartWith("press savelate was sent, and a request went to SAP after it; then the tab stopped answering");
    expect(tab.posts()).toBe(1);
  });

  test("a covered button while the page then holds on a request of its own: \"was not sent\", nothing said sent", async () => {
    const tab = await open("stand-alone", "never");
    // The page's own synchronous request, 3 s into the click's tries (a cover takes the click: it never lands). The
    // action's wait is longer than the click's own 8 s, as in production (30 s at least).
    await tab.app.evaluate(() => (window as unknown as { freezeSoon: (ms: number) => void }).freezeSoon(3000));
    const r = await act(tab, { do: "press", id: "post", timeout: 12 });
    expect(r.hung).toBeUndefined();
    expect(r.error).toStartWith("The tab does not answer");
    expect(r.error).toContain("so press post was not sent");
    expect(await outcome(taken(tab), 1000).then((x) => x.ok ?? "0")).not.toBe("1");
  });

  test("launchpad: a tab that froze outside the server's own calls is found by the next look, and said within the wait", async () => {
    const tab = await open("launchpad", "never");
    // Under load the Save's timer can hold the page before the click itself has come back.
    await tab.app.locator("#save").click({ timeout: 2000 }).catch(() => {});
    await new Promise((x) => setTimeout(x, 300));
    const look = await outcome(tab.driver.look({ compact: true }), 40_000);
    expect(look.hung).toBeUndefined();
    expect(look.error).toStartWith("The tab does not answer");
    const again = await outcome(tab.driver.look({ compact: true }), 30_000);
    expect(again.error).toStartWith("The tab does not answer");
    expect(again.s).toBeLessThan(8);
    expect(tab.posts()).toBe(1);
  });
});

/**
 * A field in a dialog whose Enter keeps the page busy 2 s (no request), closes the dialog and puts the focus on the
 * page's Post button, as a dialog's OK may. `window.keys` lists each key with where the focus was.
 */
const DIALOG = `<!doctype html><html lang="en"><head><title>Order 4711</title></head><body>
<button id="post" style="width:80px;height:30px">Post</button>
<div id="dlg"><div id="f"><input id="f-inner" value=""></div></div>
<script>
  const ctl = (id, type, p, focus) => ({ getId: () => id, isA: (t) => t === type, getDomRef: () => document.getElementById(id), getFocusDomRef: () => document.getElementById(focus ?? id),
    getVisible: () => true, getEnabled: () => true, getEditable: () => true, getParent: () => null, getTooltip_AsString: () => "", getText: () => p.text, getValue: () => (document.getElementById(focus ?? id) || {}).value,
    getMetadata: () => ({ getName: () => type, getAllProperties: () => Object.fromEntries(Object.keys(p).map((k) => [k, {}])), getAllAggregations: () => ({}) }), getProperty: (k) => p[k] });
  const all = { post: ctl("post", "sap.m.Button", { text: "Post" }), f: ctl("f", "sap.m.Input", { value: "", editable: true, enabled: true }, "f-inner") };
  const Element = { registry: { all: () => all }, getElementById: (id) => all[id] };
  window.sap = { ui: { getCore: () => ({ byId: (id) => all[id] }), require: (n) => (n === "sap/ui/core/Element" ? Element : undefined), version: "1.120.0" } };
  window.posted = 0; window.keys = [];
  document.getElementById("post").addEventListener("click", () => { window.posted++; });
  document.addEventListener("keydown", (e) => window.keys.push(e.key + "@" + (document.activeElement && document.activeElement.id)), true);
  document.getElementById("f-inner").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const t = Date.now(); while (Date.now() - t < 2000) {}
    document.getElementById("dlg").remove();
    delete all.f;
    document.getElementById("post").focus();
  });
</script></body></html>`;

/** A launchpad that answers an open (ui5Open's CrossApplicationNavigation), and a request of its own that holds it (`go`). */
const LAUNCHPAD = `<!doctype html><html><head><title>Home</title></head><body><div id="shell">Launchpad</div><script>
  const Element = { registry: { all: () => ({}) }, getElementById: () => undefined };
  window.sap = { ui: { getCore: () => ({ byId: () => undefined }), require: (n) => (n === "sap/ui/core/Element" ? Element : undefined), version: "1.120.0" }, ushell: { Container: { getDirtyFlag: () => false, getServiceAsync: async () => ({}) } } };
  window.go = () => { const x = new XMLHttpRequest(); x.open("POST", "/sap/opu/odata/sap/ZORDER_SRV/$batch", false); try { x.send("own"); } catch (e) {} };
</script></body></html>`;

/** A tab on one page of its own (`html`), its POSTs held for good; closed by `close`. */
async function pageTab(html: string, url: string): Promise<{ page: Page; driver: FioriDriver; answer: () => void; close: () => Promise<void> }> {
  const { context, page } = await openTestPage();
  const held: (() => void)[] = [];
  await page.route("**/*", async (r) => {
    if (r.request().method() === "POST") {
      await new Promise<void>((go) => held.push(go));
      return r.fulfill({ contentType: "application/json", body: "{}" }).catch(() => {});
    }
    return r.fulfill({ contentType: "text/html", body: html });
  });
  await page.goto(url);
  const driver = new FioriDriver({ id: "T1", title: "Order", url: page.url(), page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", system: "S4D", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  (driver as unknown as { minAnswerMs: number }).minAnswerMs = 0;
  const answer = () => {
    for (const go of held.splice(0)) go();
  };
  return { page, driver, answer, close: async () => {
    answer();
    await context.close().catch(() => {});
  } };
}

describe.skipIf(!exe)("Fiori: a key or an open the page took late is not sent again, and not said undone (SAP-235)", () => {
  bunTest("a set with Enter whose key holds the page past its own limit and moves the focus: Enter is not pressed again", async () => {
    const tab = await pageTab(DIALOG, `https://flp.test${APP_PATH}?sap-client=100#/Order`);
    try {
      const r = await outcome(tab.driver.act(normalizeAction({ do: "set", id: "f", value: "4711", enter: true })), 40_000);
      expect(r.hung).toBeUndefined();
      expect(r.error ?? r.ok).not.toContain("Could not");
      expect(r.error).toStartWith("set f reached the page, which took it late");
      const page = await tab.page.evaluate(() => ({ posted: (window as unknown as { posted: number }).posted, keys: (window as unknown as { keys: string[] }).keys }));
      expect(page.posted).toBe(0);
      expect(page.keys.filter((k) => k.startsWith("Enter"))).toEqual(["Enter@f-inner"]);
    } finally {
      await tab.close();
    }
  }, 60_000);

  bunTest("an open on a launchpad that holds before the open: not \"nothing was opened\"; the tab is known not to answer", async () => {
    const tab = await pageTab(LAUNCHPAD, "https://flp.test/sap/bc/ui2/flp?sap-client=100#Shell-home");
    try {
      void tab.page.evaluate(() => setTimeout(() => (window as unknown as { go: () => void }).go(), 50)).catch(() => {});
      await new Promise((x) => setTimeout(x, 300));
      const r = await outcome(tab.driver.act(normalizeAction({ do: "open", app: "#Order-display" })), 40_000);
      expect(r.hung).toBeUndefined();
      expect(r.error).not.toContain("nothing was opened");
      expect(r.error).toStartWith("The tab stopped answering while open #Order-display ran");
      expect(frozenAt(tab.page)).toBeNumber();
    } finally {
      await tab.close();
    }
  }, 60_000);
});

describe("what a frozen tab's answer counts as sent (SAP-235)", () => {
  const log = (lines: string[]) => new Error(`click: Timeout 8000ms exceeded.\nCall log:\n${lines.map((l) => `  - ${l}`).join("\n")}`);
  bunTest("an input reached the page when Playwright's last try performed it, not when a cover took the click", () => {
    expect(inputReached(log(["waiting for locator('#a')", "attempting click action", "performing click action"]))).toBe(true);
    expect(inputReached(log(["attempting click action", "performing click action", "<div></div> intercepts pointer events", "retrying click action"]))).toBe(false);
    expect(inputReached(log(["performing click action", "<div></div> intercepts pointer events", "retrying click action", "performing click action"]))).toBe(true);
    expect(inputReached(log(["waiting for locator('#a')"]))).toBe(false);
  });

  bunTest("a fill Playwright gave up before it typed: never got to the field, or its last check found it not editable; not one held mid-fill", () => {
    const fill = (lines: string[]) => new Error(`fill: Timeout 1500ms exceeded.\nCall log:\n${lines.map((l) => `  - ${l}`).join("\n")}`);
    expect(inputNotPerformed(fill(["waiting for locator('#f')"]), "fill")).toBe(true);
    expect(inputNotPerformed(fill(["locator resolved to <input/>", "attempting fill action", "waiting for element to be visible, enabled and editable", "element is not editable", "retrying fill action", "waiting 500ms"]), "fill")).toBe(true);
    expect(inputNotPerformed(fill(["locator resolved to <input/>", "attempting fill action", "waiting for element to be visible, enabled and editable"]), "fill")).toBe(false);
    expect(inputNotPerformed(new Error("fill: Target closed"), "fill")).toBe(false);
    expect(inputNotPerformed(log(["attempting click action", "<div></div> intercepts pointer events", "retrying click action"]), "click")).toBe(true);
    expect(inputNotPerformed(log(["attempting click action", "performing click action"]), "click")).toBe(false);
  });

  bunTest("a request to SAP that may change data: the page's or its frame's site, no read, no beacon, none of the launchpad's own", () => {
    const req = (method: string, url: string, frame = "https://flp.test/sap/bc/ui2/flp", type = "xhr") => ({ method: () => method, url: () => url, resourceType: () => type, frame: () => ({ url: () => frame }) }) as never;
    const page = "https://flp.test/sap/bc/ui2/flp?sap-client=100";
    expect(sapRequest(req("POST", "https://flp.test/sap/opu/odata/sap/ZORDER_SRV/$batch"), page)).toBe(true);
    expect(sapRequest(req("POST", "https://app.example/sap/opu/odata/sap/ZORDER_SRV/$batch", "https://app.example/app"), page)).toBe(true);
    expect(sapRequest(req("GET", "https://flp.test/sap/opu/odata/sap/ZORDER_SRV/Orders"), page)).toBe(false);
    expect(sapRequest(req("POST", "https://webanalytics.cfapps.eu10.hana.ondemand.com/tracker"), page)).toBe(false);
    expect(sapRequest(req("POST", "https://flp.test/sap/opu/odata/UI2/PAGE_BUILDER_PERS/$batch"), page)).toBe(false);
    expect(sapRequest(req("POST", "https://flp.test/sap/bc/lrep/flex/data"), page)).toBe(false);
    expect(sapRequest(req("POST", "https://flp.test/sap/opu/odata/sap/ZORDER_SRV/$batch", undefined, "ping"), page)).toBe(false);
  });

  bunTest("an entry of a menu button is named with it", () => {
    expect(actionLabel(normalizeAction({ do: "press", id: "main/btn[1]", button: "Post" }))).toBe("press main/btn[1] > Post");
    expect(actionLabel(normalizeAction({ do: "press", id: "save" }))).toBe("press save");
  });
});

describe.skipIf(!exe)("a script's Save and draft change on a Fiori tab that stops answering (SAP-235)", () => {
  /** The synthetic tab as a surface of its own: the SDK judges, guards and acts on it as on a Fiori tab. */
  const surfaceOn = (tab: Tab): Surface => {
    const info: SessionInfo = { id: "chrome:frozen", surface: "fiori", system: "S4D", client: "100", where: "synthetic tab", transaction: "Order-manage" };
    const d = tab.driver;
    const driver: Driver = {
      info,
      refresh: async () => info,
      valid: async () => true,
      look: (o) => d.look(o),
      assess: (a, o) => d.assess(a, o),
      act: (a) => d.act(a),
      screenshot: async () => Buffer.from(""),
      close: async () => {},
    };
    return { name: "fiori", discover: async () => [info], open: async () => driver, doctor: async () => [] };
  };

  for (const [what, raw, id] of [
    ["the Save", SAVE, "save"],
    ["the draft change", NOTE, "note"],
  ] as const)
    bunTest(`the runner's mayHaveWritten is set, and the ledger has ${what} as failed, with what was sent`, async () => {
      const tabs: Tab[] = [];
      const tab = await openTab("stand-alone", "never", tabs);
      const ledger = await tmp("sap-235-fiori-ledger-");
      ledgerWithTestSurfaces(true);
      try {
        const sap = await connect({ surfaces: [surfaceOn(tab)], write: "on", env: { SAP_LEDGER_DIR: ledger } });
        const r = await outcome(sap.act(raw), 40_000);
        expect(r.hung).toBeUndefined();
        expect(r.error).toContain("do not send it again");
        expect(sap.mayHaveWritten).toContain(id);
        expect(tab.posts()).toBe(1);
        await sap.close();
        const day = (await readdir(ledger)).find((f) => f.endsWith(".jsonl")) ?? "";
        const lines = (await readFile(join(ledger, day), "utf8"))
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as { outcome: string; risk?: string; draft?: boolean; action: { id?: string }; note?: string });
        const step = lines.filter((l) => l.action.id === id);
        expect(step.map((l) => l.outcome)).toEqual(["failed"]);
        expect(step[0]?.risk === "commit" || step[0]?.draft === true).toBe(true);
        expect(step[0]?.note).toContain("was sent, and a request went to SAP after it");
      } finally {
        ledgerWithTestSurfaces(false);
        for (const t of tabs) {
          t.answer();
          await t.context.close().catch(() => {});
        }
      }
    }, 60_000);
});
