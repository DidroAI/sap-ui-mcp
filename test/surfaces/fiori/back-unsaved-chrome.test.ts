/**
 * Live S/4 2026-12-19 (SAP-176): a value set in a Web Dynpro app in the launchpad, then {"do":"key","key":"Back"}. The
 * launchpad asked its browser question "This page contains unsaved data", which the server leaves for the user
 * (chrome.ts keepDialogs), the tab stopped answering, Back hung more than 90 s and every later call said the tab does
 * not answer. Whether the input is lost is the user's to decide: with the launchpad's dirty flag on nothing is
 * pressed, and a question that comes anyway is answered Cancel (nothing is lost); the answer says so. A synthetic
 * launchpad in Chromium whose back button asks with confirm(), as the S/4 launchpad does.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/fiori/back-unsaved-chrome.test.ts
 */
import { describe, expect } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { asJudged, decide, policyFromEnv } from "../../../src/guard/guard.js";
import { FioriDriver, leaveText } from "../../../src/surfaces/fiori/driver.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { openTestPage } from "../../helpers/shared-chrome.js";
import { FAKE_LS, WDA_MIN } from "../../helpers/webdynpro-fixtures.js";

// The launchpad: its back and home buttons ask before they leave an app with unsaved data (window.unsaved), and its
// dirty flag says so only when window.flag is on, as a Web Dynpro app may not tell it. window.notice: an alert the back
// button raises on its way out ("Your session will expire ...").
const SHELL = `<!doctype html><title>App</title><body><button id="backBtn" style="width:80px;height:30px">Back</button><button id="homeBtn" style="width:80px;height:30px">Home</button><div id="app">App</div><script>
  // The launchpad's back and home buttons as UI5 controls, as sap_look shows them (#backBtn, #homeBtn).
  const head = (id, text) => ({ getId: () => id, isA: (t) => t === "sap.ushell.ui.shell.ShellHeadItem", getDomRef: () => document.getElementById(id), getVisible: () => true, getParent: () => null,
    getTooltip_AsString: () => text, getMetadata: () => ({ getName: () => "sap.ushell.ui.shell.ShellHeadItem", getAllProperties: () => ({}), getAllAggregations: () => ({}) }), getProperty: () => undefined });
  const all = { backBtn: head("backBtn", "Back"), homeBtn: head("homeBtn", "Home") };
  const Element = { registry: { all: () => all }, getElementById: (id) => all[id] };
  window.sap = { ui: { getCore: () => ({ byId: (id) => all[id] }), require: (n) => (n === "sap/ui/core/Element" ? Element : undefined) }, ushell: { Container: {
    getDirtyFlag: () => !!(window.unsaved && window.flag),
    getService: () => ({ getCurrentApplication: () => ({ homePage: location.hash === "#Shell-home" }) }),
  } } };
  window.asked = 0;
  const leave = (go) => () => {
    if (window.notice) alert(window.notice);
    if (window.unsaved) {
      window.asked++;
      if (!confirm("This page contains unsaved data. Do you really want to exit?")) return;
    }
    document.querySelectorAll("iframe").forEach((f) => f.remove());
    go();
  };
  document.getElementById("backBtn").addEventListener("click", leave(() => history.back()));
  document.getElementById("homeBtn").addEventListener("click", leave(() => { location.hash = "#Shell-home"; }));
</script></body>`;
// A Web Dynpro app in the launchpad whose field tells the launchpad of input in it (parent.unsaved).
const FIELD = `<label id="WD19" ct="L" lsdata='{"1":"WD1A","3":"Note"}' for="WD1A">Note</label><input data-cust-sidztest_order.note="" id="WD1A" ct="I" lsdata='{"0":""}' type="text" value="" role="textbox">${FAKE_LS}<script>document.getElementById("WD1A").addEventListener("input", () => { parent.unsaved = true; });</script></body>`;
const WDA = WDA_MIN.replace("</body>", FIELD);

const QUESTION = "This page contains unsaved data. Do you really want to exit?";

describe.skipIf(!process.env.SAP_TEST_CHROME)("Fiori: Back from an app with unsaved input leaves the decision to the user (SAP-176)", () => {
  // Each test has a launchpad tab of its own (a context, a page, a driver), so the tests run at once.
  const { test, current: S } = concurrentTests(
    async (): Promise<{ context: BrowserContext; page: Page; driver: FioriDriver }> => {
      const { context, page } = await openTestPage();
      // The user's browser: dialogs stay for the user to answer (chrome.ts keepDialogs).
      context.on("dialog", () => {});
      await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: new URL(r.request().url()).pathname.startsWith("/sap/bc/webdynpro/") ? WDA : SHELL }));
      await page.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Shell-home");
      const tab = { id: "T1", title: "App", url: page.url(), page } as unknown as ChromeTab;
      const driver = new FioriDriver(tab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
      return { context, page, driver };
    },
    (s) => s.context.close(),
  );
  const inApp = async (state: { unsaved: boolean; flag: boolean; notice?: string; wda?: boolean }) => {
    const { page, driver } = S();
    await page.evaluate((s) => {
      location.hash = s.wda ? "#Shell-startWDA?sap-ui2-wd-app-id=ZTEST_ORDER" : "#Order-display";
      Object.assign(window, { notice: "" }, s, { asked: 0 });
      if (s.wda) {
        const f = document.createElement("iframe");
        f.src = "/sap/bc/webdynpro/ztest/order?sap-client=100";
        document.body.appendChild(f);
      }
    }, state);
    if (state.wda) {
      await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument?.getElementById("WD1A"), undefined, { timeout: 5000 });
      // The session's open: what it knows of the app's input starts there.
      (driver as unknown as { wdaInput: boolean; wdaOwnOnly: boolean }).wdaInput = false;
      (driver as unknown as { wdaInput: boolean; wdaOwnOnly: boolean }).wdaOwnOnly = false;
    } else await page.waitForFunction(() => location.hash === "#Order-display");
  };
  /**
   * The action's own dialog listeners on the page. Once the action has answered there must be none: one left behind
   * would answer the next leave question, OK for input that may be the user's (SAP-176). Each test has a page of its
   * own, so each checks it after every action that may raise a dialog.
   */
  const dialogListeners = () => (S().page as unknown as { listenerCount: (e: string) => number }).listenerCount("dialog");
  const run = async (raw: Record<string, unknown>) => {
    const { driver } = S();
    const action = normalizeAction(raw);
    const a = await driver.assess(action);
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), action, a).run).toBe(true);
    const said = await driver.act(asJudged(action, a)).then(
      (s) => s,
      (e: Error) => e.message,
    );
    expect(dialogListeners()).toBe(0);
    return said;
  };
  const asked = () => S().page.evaluate(() => (window as unknown as { asked: number }).asked);
  const hash = () => S().page.evaluate(() => location.hash);
  const back = normalizeAction({ do: "key", key: "Back" });
  const tabAnswers = () => Promise.race([S().page.evaluate(() => 1 + 1), new Promise((r) => setTimeout(() => r("no answer"), 3000))]);

  test("the launchpad's dirty flag on: nothing is pressed, and the answer says the user decides", async () => {
    const { page, driver } = S();
    await inApp({ unsaved: true, flag: true });
    const a = await driver.assess(back);
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), back, a).run).toBe(true);
    const said = await driver.act(asJudged(back, a)).then(
      (s) => s,
      (e: Error) => e.message,
    );
    expect(dialogListeners()).toBe(0);
    expect(said).toBe(leaveText("key Back"));
    expect(said).toContain("the user's decision");
    expect(await page.evaluate(() => (window as unknown as { asked: number }).asked)).toBe(0);
    expect(await page.evaluate(() => location.hash)).toBe("#Order-display");
    expect(await tabAnswers()).toBe(2);
  }, 30_000);

  test("the question comes with no dirty flag: answered Cancel, the app stays, the tab answers, the user decides", async () => {
    const { page, driver } = S();
    await inApp({ unsaved: true, flag: false });
    const started = Date.now();
    const said = await driver.act(asJudged(back, await driver.assess(back))).then(
      (s) => s,
      (e: Error) => e.message,
    );
    // The field's Back hung more than 90 s. It answers in under a second here; 20 s leaves room for a loaded machine,
    // and the answer below says the question was answered Cancel, which ended the wait.
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(dialogListeners()).toBe(0);
    expect(said).toBe(leaveText("key Back", [QUESTION]));
    expect(said).toContain("the server answered Cancel, so the app stays as it was and nothing was lost");
    expect(await page.evaluate(() => (window as unknown as { asked: number }).asked)).toBe(1);
    expect(await tabAnswers()).toBe(2);
    expect(await page.evaluate(() => location.hash)).toBe("#Order-display");
    // The next call works: the view is read.
    expect(await driver.look({ compact: true })).toContain("FIORI");
  }, 30_000);

  test("no unsaved input: Back goes back, as before", async () => {
    const { page, driver } = S();
    await inApp({ unsaved: false, flag: false });
    const said = await driver.act(asJudged(back, await driver.assess(back)));
    expect(dialogListeners()).toBe(0);
    expect(said).toStartWith("key Back: the launchpad's back button; ");
    await page.waitForFunction(() => location.hash === "#Shell-home");
  }, 30_000);

  // Review of #260: the compact view prints ids with "#", and agents press them so (0.8.2 round 2, OE-wda-tm-fo-compare).
  for (const id of ["#backBtn", "#homeBtn", "backBtn"])
    test(`press ${id} with the dirty flag on: nothing is pressed, the user decides`, async () => {
      await inApp({ unsaved: true, flag: true });
      expect(await run({ do: "press", id })).toBe(leaveText(`press ${id.replace(/^#/, "")}`));
      expect(await asked()).toBe(0);
      expect(await hash()).toBe("#Order-display");
      expect(await tabAnswers()).toBe(2);
    }, 30_000);

  test("press #homeBtn on no unsaved input goes home, as before", async () => {
    const { page } = S();
    await inApp({ unsaved: false, flag: false });
    expect(await run({ do: "press", id: "#homeBtn" })).not.toContain("not done");
    await page.waitForFunction(() => location.hash === "#Shell-home");
  }, 30_000);

  test("an alert on the way out is no leave question: Back went through, and the answer says so", async () => {
    const { page } = S();
    await inApp({ unsaved: false, flag: false, notice: "Your session will expire in 5 minutes" });
    const said = await run({ do: "key", key: "Back" });
    expect(said).toStartWith("key Back: the launchpad's back button; ");
    expect(said).toContain('the browser showed "Your session will expire in 5 minutes" (closed by the server)');
    expect(said).not.toContain("not done");
    await page.waitForFunction(() => location.hash === "#Shell-home");
  }, 30_000);

  test("an alert, then the leave question with no dirty flag: Cancel, the app stays, both said", async () => {
    await inApp({ unsaved: true, flag: false, notice: "Your session will expire in 5 minutes" });
    expect(await run({ do: "key", key: "Back" })).toBe(leaveText("key Back", [QUESTION]));
    expect(await hash()).toBe("#Order-display");
    expect(await tabAnswers()).toBe(2);
  }, 30_000);

  test("input the session set alone in a Web Dynpro app: Back answers the question OK, leaves, and says the input was discarded", async () => {
    const { page } = S();
    await inApp({ unsaved: false, flag: true, wda: true });
    await run({ do: "set", id: "note", value: "FO 1" });
    expect(await page.evaluate(() => (window as unknown as { unsaved: boolean }).unsaved)).toBe(true);
    const said = await run({ do: "key", key: "Back" });
    expect(said).toContain(`the launchpad asked "${QUESTION}"; the input in the app was the session's own (set since it was opened), so the server answered OK and that input was discarded`);
    expect(said).not.toContain("not done");
    expect(await asked()).toBe(1);
    // Left for the page before it in the tab's history.
    expect(await hash()).not.toStartWith("#Shell-startWDA");
    expect(await tabAnswers()).toBe(2);
  }, 30_000);

  test("input in the Web Dynpro app before the session's (the dirty flag on at its first set): Back is not done, the user decides", async () => {
    await inApp({ unsaved: true, flag: true, wda: true });
    await run({ do: "set", id: "note", value: "FO 2" });
    expect(await run({ do: "press", id: "#backBtn" })).toBe(leaveText("press backBtn"));
    expect(await asked()).toBe(0);
    expect(await hash()).toBe("#Shell-startWDA?sap-ui2-wd-app-id=ZTEST_ORDER");
  }, 30_000);
});
