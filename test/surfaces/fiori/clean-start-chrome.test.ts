/**
 * SAP-230 in Chromium, on a synthetic launchpad: the clean start of a replay reloads the tab at the app's address (B5),
 * keeps input the launchpad knows of, sends a first open once, and says when SAP Companion's tour covers the page (B9).
 * The structured screen on real OpenUI5 controls: scripts/dev/fiori-structured-screen-ui5.test.ts.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/fiori/clean-start-chrome.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { asFresh, policyFromEnv } from "../../../src/guard/guard.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import type { SapTest } from "../../../src/view/format.js";
import { replay } from "../../../src/record/replay.js";
import { parseScreen } from "../../../src/view/screen.js";
import { openTestPage } from "../../helpers/shared-chrome.js";

// window.typed: what an app would hold in its filters, gone only with the page. window.unsaved: the launchpad's dirty
// flag. window.ask: the page asks before it goes and the launchpad's flag does not say so.
const SHELL = `<!doctype html><title>App</title><body><button id="btnGo" style="width:80px;height:30px">Go</button><script>
  const go = { getId: () => "btnGo", isA: (t) => t === "sap.m.Button", getDomRef: () => document.getElementById("btnGo"), getVisible: () => true, getParent: () => null, getTooltip_AsString: () => "", getText: () => "Go",
    getMetadata: () => ({ getName: () => "sap.m.Button", getAllProperties: () => ({ text: {} }), getAllAggregations: () => ({}), getAllEvents: () => ({ press: {} }) }), getProperty: (p) => (p === "text" ? "Go" : undefined) };
  const all = { btnGo: go };
  const Element = { registry: { all: () => all }, getElementById: (id) => all[id] };
  window.sap = { ui: { getCore: () => ({ byId: (id) => all[id] }), require: (n) => (n === "sap/ui/core/Element" ? Element : undefined) }, ushell: { Container: {
    getDirtyFlag: () => !!window.unsaved,
    getService: () => ({ getCurrentApplication: () => ({ homePage: location.hash === "#Shell-home" }) }),
  } } };
  // As Fiori elements V4: an app started to create posts a draft and writes its key in the address.
  const start = () => { if (/preferredMode=create/.test(location.hash)) { fetch("/draft", { method: "POST" }); history.replaceState(null, "", "#Order-manage&/Order(ID='1',IsActiveEntity=false)"); } };
  start(); addEventListener("hashchange", start);
  addEventListener("beforeunload", (e) => { if (window.ask) e.preventDefault(); });
</script></body>`;

describe.skipIf(!process.env.SAP_TEST_CHROME)("Fiori: the clean start of a replay", () => {
  let context: BrowserContext;
  let page: Page;
  let driver: FioriDriver;
  let loads = 0;
  let posts = 0;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    // The user's browser: dialogs stay for the user to answer (chrome.ts keepDialogs).
    context.on("dialog", () => {});
    await page.route("**/*", (r) => {
      if (r.request().resourceType() === "document") loads++;
      if (r.request().method() === "POST") posts++;
      return r.fulfill({ contentType: "text/html", body: SHELL });
    });
    await page.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Order-manage");
    driver = new FioriDriver({ id: "T1", title: "App", url: page.url(), page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  });
  afterAll(async () => {
    await context?.close();
  });
  const set = (s: Record<string, unknown>) => page.evaluate((x) => void Object.assign(window, x), s);
  const typed = () => page.evaluate(() => (window as unknown as { typed?: string }).typed ?? "");
  const hash = () => page.evaluate(() => location.hash);
  const open = normalizeAction({ do: "open", app: "#Order-manage" });

  test("an open of the app on screen keeps its state; the clean start's open does not", async () => {
    await set({ typed: "=7000" });
    const n = loads;
    expect(await driver.act(open)).toContain("already on screen");
    expect([await typed(), loads]).toEqual(["=7000", n]);
    expect(await driver.act(asFresh(open))).toContain("in the tab reloaded at its address");
    expect([await typed(), await hash(), loads]).toEqual(["", "#Order-manage", n + 1]);
  }, 30_000);

  test("input the launchpad knows of: nothing is reloaded, the input stays, the user decides", async () => {
    await set({ typed: "input", unsaved: true });
    const other = normalizeAction({ do: "open", app: "#Other-manage" });
    await expect(driver.act(asFresh(other))).rejects.toThrow("the page holds unsaved input");
    expect([await typed(), await hash()]).toEqual(["input", "#Order-manage"]);
    await set({ unsaved: false });
  }, 30_000);

  test("the page asks before it goes: it stays, with its address, and the tab answers", async () => {
    await set({ typed: "input", ask: true });
    // Chrome asks only after the user did something on the page.
    await page.click("#btnGo");
    await expect(driver.act(asFresh(normalizeAction({ do: "open", app: "#Other-manage" })))).rejects.toThrow("the page holds unsaved input");
    expect([await typed(), await hash()]).toEqual(["input", "#Order-manage"]);
    await set({ ask: false });
  }, 30_000);

  test("a replay sends a first open that creates a draft once with writes on, never with writes off", async () => {
    const t = { format: "sap-gui-test/1", name: "t", recorded: { at: "2026-12-21T00:00:00Z", surface: "fiori", actor: "agent" }, start: { transaction: "Shell-home" }, variables: {}, steps: [{ action: { do: "open", app: "#Order-manage?preferredMode=create" }, risk: "commit" }] } as unknown as SapTest;
    for (const [write, sent] of [["off", 0], ["on", 1]] as const) {
      posts = 0;
      const r = await replay(driver, policyFromEnv({ SAP_WRITE: write }), t, { leaveOnFailure: false });
      expect([write, posts, r.passed]).toEqual([write, sent, write === "on"]);
    }
  }, 60_000);

  test("a key given with the open is used after the reload", async () => {
    driver.keyWaitMs = { start: 500, filter: 500 };
    expect(await driver.act(asFresh(normalizeAction({ do: "open", app: "#Order-manage", key: "7000" })))).toContain("7000");
  }, 60_000);

  test("SAP Companion's tour over the page: the look says so, and a press says what to do", async () => {
    await page.evaluate(() => {
      const d = document.createElement("div");
      d.className = "help4-control-lightbox";
      d.style.cssText = "position:fixed;inset:0;z-index:99";
      document.body.appendChild(d);
    });
    for (const compact of [true, false]) {
      const view = await driver.look({ compact });
      expect(view).toContain("NOTE SAP Companion's Quick Tour covers the page");
      expect(parseScreen(view).covered).toBe(true);
    }
    await expect(driver.act({ do: "press", id: "btnGo" })).rejects.toThrow("SAP Companion's Quick Tour covers the page. Ask the user to close it");
    await page.evaluate(() => document.querySelector(".help4-control-lightbox")?.remove());
    expect(await driver.look({ compact: true })).not.toContain("SAP Companion");
  }, 30_000);
});
