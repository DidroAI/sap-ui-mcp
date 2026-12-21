/**
 * 0.8.2 release check (FIN-04, first run in the gate and in the campaign): Manage Supplier Line Items stayed blank, and
 * the view said only "PAGE  (#Supplier-manageLineItems)", with no hint that the app had not loaded. A page that shows
 * nothing now says so, and what to do. blankPageNote on its own, and a synthetic launchpad in Chromium whose app draws
 * nothing.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/fiori/blank-page-chrome.test.ts
 */
import { describe, expect, test } from "bun:test";
import type { ChromeTab } from "../../src/browser/chrome.js";
import { blankPageNote, FioriDriver } from "../../src/fiori/driver.js";
import { openTestPage } from "../helpers/shared-chrome.js";

const NOTE = "NOTE the page shows nothing yet: the app may still be loading, or it did not load. Look again in a few seconds; if it stays empty, ask the user to reload the tab.";

describe("blankPageNote", () => {
  test("a bare PAGE line, with or without a title: the note", () => {
    expect(blankPageNote(["PAGE  (#Supplier-manageLineItems)\n"])).toBe(NOTE);
    expect(blankPageNote(["PAGE Manage Supplier Line Items (#Supplier-manageLineItems)"])).toBe(NOTE);
  });
  test("not: anything on the page, another frame's view, the launchpad's own pages, no address, nothing read", () => {
    expect(blankPageNote(["PAGE  (#Supplier-manageLineItems)\nBUTTON Go #btnGo"])).toBeUndefined();
    expect(blankPageNote(["PAGE  (#Shell-startGUI?sap-ui2-tcode=MMBE)", "WEBGUI FRAME (SAP GUI for HTML inside the launchpad)\nMMBE"])).toBeUndefined();
    expect(blankPageNote(["PAGE Home (#Shell-home)"])).toBeUndefined();
    expect(blankPageNote(["PAGE Home (#Shell-home, the launchpad home: #PurchaseOrder-manage was asked for and has not opened)"])).toBeUndefined();
    expect(blankPageNote(["PAGE My Home (#Launchpad-openFLPPage?pageId=X)"])).toBeUndefined();
    expect(blankPageNote(["PAGE  ()"])).toBeUndefined();
    expect(blankPageNote(["[SAPUI5 is not running in this tab: a logon page, or the app is still loading]"])).toBeUndefined();
    expect(blankPageNote([])).toBeUndefined();
  });
});

describe.skipIf(!process.env.SAP_TEST_CHROME)("Fiori: a page that shows nothing says so", () => {
  test("the view of an app that drew nothing ends with the note", async () => {
    const { context, page } = await openTestPage();
    try {
      await page.route("**/*", (r) =>
        r.fulfill({
          contentType: "text/html",
          body: `<!doctype html><body><script>window.sap = { ui: { getCore: () => ({}) }, ushell: { Container: { getService: () => ({ getCurrentApplication: () => ({ homePage: false }) }) } } };</script></body>`,
        }),
      );
      await page.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Supplier-manageLineItems");
      const driver = new FioriDriver({ id: "T1", title: "", url: page.url(), page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 1500 });
      expect(await driver.look({ compact: true })).toBe(`FIORI  Supplier-manageLineItems  client 100\nPAGE  (#Supplier-manageLineItems)\n${NOTE}`);
    } finally {
      await context.close();
    }
  }, 30_000);
});
