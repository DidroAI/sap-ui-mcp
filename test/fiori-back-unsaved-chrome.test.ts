/**
 * Live S/4 2026-12-19 (SAP-176): a value set in a Web Dynpro app in the launchpad, then {"do":"key","key":"Back"}. The
 * launchpad asked its browser question "This page contains unsaved data", which the server leaves for the user
 * (chrome.ts keepDialogs), the tab stopped answering, Back hung more than 90 s and every later call said the tab does
 * not answer. Whether the input is lost is the user's to decide: with the launchpad's dirty flag on nothing is
 * pressed, and a question that comes anyway is answered Cancel (nothing is lost); the answer says so. A synthetic
 * launchpad in Chromium whose back button asks with confirm(), as the S/4 launchpad does.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/fiori-back-unsaved-chrome.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../src/browser/chrome.js";
import { normalizeAction } from "../src/core/action.js";
import { asJudged, decide, policyFromEnv } from "../src/core/guard.js";
import { FioriDriver, leaveText } from "../src/fiori/driver.js";
import { openTestPage } from "./shared-chrome.js";

// The launchpad: its back button asks before it leaves an app with unsaved data (window.unsaved), and its dirty flag
// says so only when window.flag is on, as a Web Dynpro app may not tell it.
const SHELL = `<!doctype html><title>App</title><body><button id="backBtn" style="width:80px;height:30px">Back</button><div id="app">App</div><script>
  window.sap = { ui: { getCore: () => ({}) }, ushell: { Container: {
    getDirtyFlag: () => !!(window.unsaved && window.flag),
    getService: () => ({ getCurrentApplication: () => ({ homePage: location.hash === "#Shell-home" }) }),
  } } };
  window.asked = 0;
  document.getElementById("backBtn").addEventListener("click", () => {
    if (window.unsaved) {
      window.asked++;
      if (!confirm("This page contains unsaved data. Do you really want to exit?")) return;
    }
    history.back();
  });
</script></body>`;

const QUESTION = "This page contains unsaved data. Do you really want to exit?";

describe.skipIf(!process.env.SAP_TEST_CHROME)("Fiori: Back from an app with unsaved input leaves the decision to the user (SAP-176)", () => {
  let context: BrowserContext;
  let page: Page;
  let driver: FioriDriver;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    // The user's browser: dialogs stay for the user to answer (chrome.ts keepDialogs).
    context.on("dialog", () => {});
    await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: SHELL }));
    await page.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Shell-home");
    const tab = { id: "T1", title: "App", url: page.url(), page } as unknown as ChromeTab;
    driver = new FioriDriver(tab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  });
  afterAll(async () => {
    await context?.close();
  });
  const inApp = async (state: { unsaved: boolean; flag: boolean }) => {
    await page.evaluate((s) => {
      location.hash = "#Order-display";
      Object.assign(window, s, { asked: 0 });
    }, state);
    await page.waitForFunction(() => location.hash === "#Order-display");
  };
  const back = normalizeAction({ do: "key", key: "Back" });
  const tabAnswers = () => Promise.race([page.evaluate(() => 1 + 1), new Promise((r) => setTimeout(() => r("no answer"), 3000))]);

  test("the launchpad's dirty flag on: nothing is pressed, and the answer says the user decides", async () => {
    await inApp({ unsaved: true, flag: true });
    const a = await driver.assess(back);
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), back, a).run).toBe(true);
    const said = await driver.act(asJudged(back, a)).then(
      (s) => s,
      (e: Error) => e.message,
    );
    expect(said).toBe(leaveText("key Back"));
    expect(said).toContain("the user's decision");
    expect(await page.evaluate(() => (window as unknown as { asked: number }).asked)).toBe(0);
    expect(await page.evaluate(() => location.hash)).toBe("#Order-display");
    expect(await tabAnswers()).toBe(2);
  }, 30_000);

  test("the question comes with no dirty flag: answered Cancel, the app stays, the tab answers, the user decides", async () => {
    await inApp({ unsaved: true, flag: false });
    const started = Date.now();
    const said = await driver.act(asJudged(back, await driver.assess(back))).then(
      (s) => s,
      (e: Error) => e.message,
    );
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(said).toBe(leaveText("key Back", [QUESTION]));
    expect(said).toContain("the server answered Cancel, so the app stays as it was and nothing was lost");
    expect(await page.evaluate(() => (window as unknown as { asked: number }).asked)).toBe(1);
    expect(await tabAnswers()).toBe(2);
    expect(await page.evaluate(() => location.hash)).toBe("#Order-display");
    // The next call works: the view is read.
    expect(await driver.look({ compact: true })).toContain("FIORI");
  }, 30_000);

  test("no unsaved input: Back goes back, as before", async () => {
    await inApp({ unsaved: false, flag: false });
    const said = await driver.act(asJudged(back, await driver.assess(back)));
    expect(said).toStartWith("key Back: the launchpad's back button; ");
    await page.waitForFunction(() => location.hash === "#Shell-home");
  }, 30_000);
});
