/**
 * A Web Dynpro tab whose page stops answering after a Save or a field's change (SAP-235): the page sends its round trip
 * and holds its script until SAP answers, so the renderer takes no read and no input. Here the round trip is a
 * synchronous request the test answers late, or never. Every read and input of a Web Dynpro action has a time limit:
 * the call answers, says what was sent, and sends nothing more to the tab. In a tab of its own and in the launchpad.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webdynpro/frozen-tab.test.ts
 */
import { describe, expect, test } from "bun:test";
import type { BrowserContext, Frame, Page } from "playwright-core";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { wdaAnswerLeft, wdaWait } from "../../../src/surfaces/webdynpro/idle.js";
import { WebDynproDriver, webdynproActInFrame } from "../../../src/surfaces/webdynpro/driver.js";
import { frozenAt } from "../../../src/surfaces/webgui/session.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { openTestPage } from "../../helpers/shared-chrome.js";
import { WDA_MIN } from "../../helpers/webdynpro-fixtures.js";

const exe = process.env.SAP_TEST_CHROME;
const WDA_PATH = "/sap/bc/webdynpro/ztest/order";

/**
 * WDA_MIN with a Save that sends its round trip in its own handler (the click does not come back), and a field whose
 * change sends one (the Tab does not come back). Each round trip is a synchronous POST: the page takes nothing until it
 * is answered. `window.sent` counts the round trips the page made.
 */
const PAGE = WDA_MIN.replace(
  ">Edit</div>",
  `>Edit</div>
<div id="WD03" ct="B" lsdata='{"0":"Save","2":"EMPHASIZED"}' role="button" tabindex="0">Save</div>
<label id="WD19" ct="L" lsdata='{"1":"WD1A","3":"Note"}' for="WD1A">Note</label><input data-cust-sidztest_order.note="" id="WD1A" ct="I" lsdata='{"0":""}' type="text" value="" role="textbox">
<div id="WD04" ct="B" lsdata='{"0":"Post"}' role="button" tabindex="0">Post</div>
<div id="WD05" ct="B" lsdata='{"0":"More","13":true,"14":"WD40"}' role="button" tabindex="0">More</div>
<div id="WD40" ct="POMN" role="menu" style="display:none;position:absolute;top:300px;left:20px;background:#fff"><div ct="POMNI" id="WD41" lsdata='{"0":"Release"}' role="menuitem">Release</div></div>
<label id="WD1B" ct="L" lsdata='{"1":"WD1C","3":"Quantity"}' for="WD1C">Quantity</label><input data-cust-sidztest_order.qty="" id="WD1C" ct="I" lsdata='{"0":"1"}' type="text" value="1" role="textbox">
<div id="MSG" ct="TV">Order 4711</div>`,
).replace(
  "</body>",
  `<script>
  window.sent = 0;
  function send(w) {
    window.sent++;
    const x = new XMLHttpRequest();
    x.open("POST", "${WDA_PATH}?event=" + w, false);
    try { x.send(w); } catch (e) {}
    document.getElementById("MSG").textContent = "Order 4711: " + w + " done";
  }
  document.getElementById("WD03").addEventListener("mousedown", () => send("save"));
  document.getElementById("WD1A").addEventListener("change", () => send("note"));
  // Post sends its round trip from a timer: the click comes back, then the page holds.
  document.getElementById("WD04").addEventListener("click", () => setTimeout(() => send("post"), 0));
  // More opens its menu; the menu's Release holds the page in its own handler.
  document.getElementById("WD05").addEventListener("click", () => { document.getElementById("WD40").style.display = "block"; });
  document.getElementById("WD41").addEventListener("mousedown", () => send("release"));
  // Quantity: its Tab keeps the page busy 3 s, with no round trip.
  window.tabs = 0;
  document.getElementById("WD1C").addEventListener("keydown", (e) => { if (e.key === "Tab") { window.tabs++; const t = Date.now(); while (Date.now() - t < 3000) {} } });
</script></body>`,
);

/** The launchpad around the app: UI5 in the top frame, the Web Dynpro app in a frame of the same site. */
const SHELL = `<!doctype html><html><head><title>Home</title></head><body><div id="shell">Launchpad</div>
<iframe src="${WDA_PATH}?sap-client=100" style="width:1000px;height:700px"></iframe>
<script>
  const Element = { registry: { all: () => ({}) }, getElementById: () => undefined };
  window.sap = { ui: { getCore: () => ({ byId: () => undefined }), require: (n) => (n === "sap/ui/core/Element" ? Element : undefined), version: "1.120.0" }, ushell: { Container: { getDirtyFlag: () => false } } };
</script></body></html>`;

interface Tab {
  context: BrowserContext;
  page: Page;
  frame: Frame;
  posts: () => number;
  answer: () => void;
}

/**
 * A tab on PAGE, or on the launchpad around it, whose round trips are answered after `answerMs`, or never. The page's
 * waits are short (wdaWait.pages): its round trip 3 s, a click 8 s, a read or input 2 s (`waits` changes them).
 */
async function openTab(answerMs: number | "never", tabs: Tab[], launchpad = false, waits: { idleMs?: number; clickMs?: number; answerMs?: number } = {}): Promise<Tab> {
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
      return r.fulfill({ contentType: "text/plain", body: "ok" }).catch(() => {});
    }
    const wda = new URL(r.request().url()).pathname === WDA_PATH;
    return r.fulfill({ contentType: "text/html", body: wda || !launchpad ? PAGE : SHELL });
  });
  wdaWait.pages.set(page, { idleMs: 3000, clickMs: 8000, answerMs: 2000, ...waits });
  await page.goto(launchpad ? "https://flp.test/sap/bc/ui2/flp?sap-client=100#Order-change" : `https://flp.test${WDA_PATH}?sap-client=100`);
  if (launchpad) await page.waitForFunction(() => !!document.querySelector("iframe")?.contentDocument?.getElementById("WD03"), undefined, { timeout: 10_000 });
  const frame = launchpad ? (page.frames().find((f) => f.url().includes(WDA_PATH)) as Frame) : page.mainFrame();
  await frame.waitForSelector("#WD03");
  const answer = () => {
    for (const go of held.splice(0)) go();
  };
  const tab = { context, page, frame, posts: () => posts, answer };
  tabs.push(tab);
  return tab;
}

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

const SAVE = { do: "press", id: "main/btn[1]" };
const NOTE = { do: "set", id: "note", value: "deliver on Monday" };
const taken = (tab: Tab) => tab.frame.evaluate(() => (window as unknown as { sent: number }).sent);
const wdaDriver = (tab: Tab) => new WebDynproDriver({ id: "chrome:T1", surface: "webdynpro", where: "browser tab 1" }, tab.page, {});
const fioriDriver = (tab: Tab) => {
  const d = new FioriDriver({ id: "T1", title: "Home", url: tab.page.url(), page: tab.page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  (d as unknown as { minAnswerMs: number }).minAnswerMs = 0;
  return d;
};

describe.skipIf(!exe)("a Web Dynpro tab that stops answering after a Save or a field's change (SAP-235)", () => {
  const { test, current } = concurrentTests(
    () => ({ tabs: [] as Tab[] }),
    async (s) => {
      for (const t of s.tabs) {
        t.answer();
        await t.context.close().catch(() => {});
      }
    },
  );
  const open = (answerMs: number | "never", launchpad = false, waits = {}) => openTab(answerMs, current().tabs, launchpad, waits);

  test("a Post from a timer (the click comes back, then its round trip holds the page): answered within the read limit, not after the round trip's wait", async () => {
    // The round trip's wait 20 s, a read's 2 s: the page is asked while the round trip is under way.
    const tab = await open("never", false, { idleMs: 20_000, answerMs: 2000 });
    const r = await outcome(webdynproActInFrame(tab.frame, normalizeAction({ do: "press", id: "main/btn[2]" })), 40_000);
    expect(r.hung).toBeUndefined();
    expect(r.s).toBeLessThan(10);
    expect(r.error).toStartWith("press main/btn[2] was sent, and a request went to SAP after it; then the tab stopped answering");
    expect(tab.posts()).toBe(1);
  });

  test("a menu entry whose click holds the page past the click's own limit: \"was sent\", with the entry, never \"did not take the click\"", async () => {
    // The click's own limit 1 s, a read's 5 s: the menu entry's round trip is never answered.
    const tab = await open("never", false, { clickMs: 1000, answerMs: 5000 });
    const r = await outcome(webdynproActInFrame(tab.frame, normalizeAction({ do: "press", id: "main/btn[3]", button: "Release" })), 40_000);
    expect(r.hung).toBeUndefined();
    expect(r.error).not.toContain("did not take the click");
    expect(r.error).toStartWith("press main/btn[3] > Release was sent, and a request went to SAP after it; then the tab stopped answering");
    expect(tab.posts()).toBe(1);
  });

  test("a field whose Tab holds the page past its own limit with no round trip: Tab is not pressed again, and the answer says to look", async () => {
    const tab = await open(100, false, { clickMs: 1000, answerMs: 10_000 });
    const r = await outcome(webdynproActInFrame(tab.frame, normalizeAction({ do: "set", id: "qty", value: "5" })), 40_000);
    expect(r.hung).toBeUndefined();
    expect(r.error).toContain("was not pressed again");
    expect(await tab.frame.evaluate(() => (window as unknown as { tabs: number }).tabs)).toBe(1);
  });

  test("a Save held in its own handler: answered, its request went to SAP and may have saved, sent once", async () => {
    const tab = await open("never");
    const r = await outcome(webdynproActInFrame(tab.frame, normalizeAction(SAVE)), 40_000);
    expect(r.hung).toBeUndefined();
    expect(r.error).toStartWith("press main/btn[1] was sent, and a request went to SAP after it; then the tab stopped answering");
    expect(r.error).toContain("do not send it again");
    expect(r.error).not.toContain("nothing was sent");
    expect(r.s).toBeLessThan(20);
    tab.answer();
    await new Promise((x) => setTimeout(x, 1000));
    expect(tab.posts()).toBe(1);
    expect(await taken(tab)).toBe(1);
  });

  test("a field whose change holds the page (its Tab does not come back): answered, sent once", async () => {
    const tab = await open("never");
    const r = await outcome(webdynproActInFrame(tab.frame, normalizeAction(NOTE)), 40_000);
    expect(r.hung).toBeUndefined();
    expect(r.error).toStartWith("set note was sent, and a request went to SAP after it; then the tab stopped answering");
    expect(r.s).toBeLessThan(20);
    tab.answer();
    await new Promise((x) => setTimeout(x, 1000));
    expect(tab.posts()).toBe(1);
  });

  test("the next calls on the frozen tab answer at once and send nothing", async () => {
    const tab = await open("never");
    await outcome(webdynproActInFrame(tab.frame, normalizeAction(SAVE)), 40_000);
    const d = wdaDriver(tab);
    const look = await outcome(d.look({ compact: true }), 30_000);
    expect(look.error).toStartWith("The tab does not answer");
    expect(look.s).toBeLessThan(8);
    const judged = await outcome(d.assess(normalizeAction(SAVE)), 30_000);
    expect(judged.error).toStartWith("The tab does not answer");
    const again = await outcome(d.act(normalizeAction(SAVE)), 30_000);
    expect(again.error).toContain("so press main/btn[1] was not sent");
    expect(again.s).toBeLessThan(8);
    expect(await d.valid()).toBe(true);
    tab.answer();
    await new Promise((x) => setTimeout(x, 1000));
    expect(tab.posts()).toBe(1);
    expect(await taken(tab)).toBe(1);
  });

  test("a tab that answers late, within the wait: the Save and the change get their answers, each sent once", async () => {
    const tab = await open(1000);
    expect(await webdynproActInFrame(tab.frame, normalizeAction(SAVE))).toStartWith('press "Save"; idle');
    expect(await webdynproActInFrame(tab.frame, normalizeAction(NOTE))).toStartWith('set "Note" = "deliver on Monday"; idle');
    expect(tab.posts()).toBe(2);
    expect(await taken(tab)).toBe(2);
  });

  test("SAP gets the Save after the click's own time limit, within the action's: \"was sent\", never \"nothing was sent\"", async () => {
    // The click's own limit 1 s, the read's 10 s: the Save is held 3 s.
    const tab = await open(3000, false, { clickMs: 1000, answerMs: 10_000 });
    const r = await outcome(webdynproActInFrame(tab.frame, normalizeAction(SAVE)), 40_000);
    expect(r.hung).toBeUndefined();
    expect(r.error).toStartWith("press main/btn[1] was sent, and a request went to SAP after it, though the page took it late");
    expect(r.error).not.toContain("nothing was sent");
    expect(tab.posts()).toBe(1);
    expect(await taken(tab)).toBe(1);
    expect(frozenAt(tab.page)).toBeUndefined();
  });

  test("in the launchpad: a Save in the Web Dynpro app that holds the page answers, sent once; the next look says the tab does not answer", async () => {
    const tab = await open("never", true);
    const d = fioriDriver(tab);
    const r = await outcome(d.act(normalizeAction(SAVE)), 40_000);
    expect(r.hung).toBeUndefined();
    expect(r.error).toStartWith("press main/btn[1] was sent, and a request went to SAP after it; then the tab stopped answering");
    expect(r.error).toContain("do not send it again");
    const look = await outcome(d.look({ compact: true }), 30_000);
    expect(look.error).toStartWith("The tab does not answer");
    expect(look.s).toBeLessThan(8);
    const again = await outcome(d.act(normalizeAction(SAVE)), 30_000);
    expect(again.error).toContain("so press main/btn[1] was not sent");
    tab.answer();
    await new Promise((x) => setTimeout(x, 1000));
    expect(tab.posts()).toBe(1);
    expect(await taken(tab)).toBe(1);
  });

  test("in the launchpad: a change in the Web Dynpro app that answers late, within the wait, is answered, sent once", async () => {
    const tab = await open(1000, true);
    const r = await outcome(fioriDriver(tab).act(normalizeAction(NOTE)), 40_000);
    expect(r.error).toBeUndefined();
    expect(r.ok).toStartWith('set "Note" = "deliver on Monday"; idle');
    expect(tab.posts()).toBe(1);
  });
});

describe("the read after an input that ran out of its own time (SAP-235)", () => {
  test("gets what is left of the action's wait since the input, 30 s at least; a test's own read limit as it is", () => {
    const page = {};
    const frame = { page: () => page } as unknown as Frame;
    wdaWait.pages.set(page as Page, { idleMs: 60_000 });
    const left = wdaAnswerLeft(frame, Date.now() - 8000);
    expect(left).toBeGreaterThan(51_000);
    expect(left).toBeLessThanOrEqual(52_000);
    expect(wdaAnswerLeft(frame, Date.now() - 50_000)).toBe(30_000);
    wdaWait.pages.set(page as Page, { idleMs: 60_000, answerMs: 2000 });
    expect(wdaAnswerLeft(frame, Date.now() - 8000)).toBe(2000);
  });
});
