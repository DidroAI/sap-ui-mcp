/**
 * An app asked for that is not on screen, and the answer says so:
 * - 0.8.2 release check (FIN-04, first run in the gate and in the campaign): Manage Supplier Line Items stayed blank,
 *   and the view said only "PAGE  (#Supplier-manageLineItems)", with no hint that the app had not loaded. A page that
 *   shows nothing now says so, and what to do. blankPageNote on its own, and a synthetic launchpad in Chromium whose
 *   app draws nothing.
 * - 0.8.2 release check (Fable OE-wda-tm-fo-compare): after a failed Web GUI start the launchpad opened no app,
 *   whatever the address, and showed its home page or the app before. notOpened tells that from an app that did open.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/fiori/app-not-shown-chrome.test.ts
 */
import { describe, expect, test } from "bun:test";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { openTestPage } from "../../helpers/shared-chrome.js";
import { blankPageNote, notOpened } from "../../../src/surfaces/fiori/open.js";
import { FRAME_NOT_LOADED, framePointers } from "../../../src/surfaces/fiori/frames.js";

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

// M5 open-ended set (Opus OE-wda-tm-fo): "FRAME Web Dynpro app FRE_ORDER: see WEBDYNPRO FRAME below" with no frame
// below, three answers in a row, then sap_sessions and a second open.
describe("framePointers: a Web Dynpro app's line points below only when its frame is read there", () => {
  const SHELL = 'PAGE /SCMTMS/FRE_ORDER (#Shell-startWDA)\nSHELL #shellAppTitle "/SCMTMS/FRE_ORDER"\nButton #backBtn tooltip="Back"';
  const POINTER = "FRAME Web Dynpro app FRE_ORDER: see WEBDYNPRO FRAME below";
  const FRAME = 'WEBDYNPRO FRAME (a Web Dynpro app inside the launchpad)\nWEBDYNPRO /SCMTMS/FRE_ORDER  SYSTEM S4H (300)\nWINDOW main  "Display Road Freight Order"';
  test("the frame is read: the line as it is", () => {
    const parts = ["FIORI  Shell-startWDA", `${SHELL}\n${POINTER}`, FRAME];
    expect(framePointers(parts)).toEqual(parts);
  });
  test("no frame below: the line says the frame has not loaded, and what to do", () => {
    const said = FRAME_NOT_LOADED("FRE_ORDER");
    expect(said).toBe("FRAME Web Dynpro app FRE_ORDER: its frame has not loaded yet, so nothing of the app can be read. Look again in a few seconds; if it stays so, open the app again.");
    expect(framePointers(["FIORI  Shell-startWDA", `${SHELL}\n${POINTER}`])).toEqual(["FIORI  Shell-startWDA", `${SHELL}\n${said}`]);
    expect(framePointers(["FIORI  Shell-startWDA", `${SHELL}\n${POINTER}`]).join("\n")).not.toContain("below");
  });
  // 0.9.0 check and M5 (OE-wda-tm-fo): after a Back that did nothing, "open #Shell-home" answered the home page with
  // a line that names no app and the frame of the app below it. The frame was read, so the view is as it was read.
  test("the home page over the frame of an app the launchpad did not close: as read, the line and the frame's view", () => {
    const home = 'PAGE Home (#Shell-home)\nIconTabFilter #__header0-0 "My Home" (selected)\nFRAME Web Dynpro app: see WEBDYNPRO FRAME below\nTitle #forMeToday-title "To-Dos"';
    const parts = ["FIORI  Shell-home", home, `${FRAME}\nfgl2_1  field  Freight Order = "4711"  (edit, required, f4)`];
    expect(framePointers(parts)).toEqual(parts);
  });
  test("a line that names no app and has no frame below (seen in no answer) is left as it is", () => {
    const parts = ["FIORI  Shell-home", 'PAGE Home (#Shell-home)\nFRAME Web Dynpro app: see WEBDYNPRO FRAME below\nTitle #forMeToday-title "To-Dos"'];
    expect(framePointers(parts)).toEqual(parts);
  });
  test("a Web GUI frame below is not the Web Dynpro app's", () => {
    const parts = ["FIORI  Shell-startWDA", `${SHELL}\n${POINTER}`, "WEBGUI FRAME (SAP GUI for HTML inside the launchpad)\nTRANSACTION VA03"];
    expect(framePointers(parts)[1]).toBe(`${SHELL}\n${FRAME_NOT_LOADED("FRE_ORDER")}`);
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

const home = { hash: "#Shell-home", home: true, dirty: false, component: "homeApp-component" };
const po = { hash: "#PurchaseOrder-manage&/", home: false, dirty: false, component: "application-PurchaseOrder-manage-component" };

describe("notOpened: the launchpad kept the address and not the app", () => {
  test("the home page at an app's address", () => {
    expect(notOpened("#PurchaseOrder-manage", home, { ...home, hash: "#PurchaseOrder-manage" })).toBe(true);
    expect(notOpened("#Shell-startWDA?sap-ui2-wd-app-id=/SCMTMS/FRE_ORDER", home, { ...home, hash: "#Shell-startWDA?sap-ui2-wd-app-id=%2FSCMTMS%2FFRE_ORDER" })).toBe(true);
  });
  test("the app before, at another app's address", () => {
    expect(notOpened("#Shell-startWDA?sap-ui2-wd-app-id=/SCMTMS/FRE_ORDER", po, { ...po, hash: "#Shell-startWDA?sap-ui2-wd-app-id=/SCMTMS/FRE_ORDER" })).toBe(true);
  });
  test("not: the app opened, a route of the app shown, the home page asked for, an address the launchpad did not keep", () => {
    expect(notOpened("#SalesOrder-manage", po, { hash: "#SalesOrder-manage", home: false, dirty: false, component: "application-SalesOrder-manage-component" })).toBe(false);
    expect(notOpened("#PurchaseOrder-manage&/C_PurchaseOrderTP('1')", po, { ...po, hash: "#PurchaseOrder-manage&/C_PurchaseOrderTP('1')" })).toBe(false);
    expect(notOpened("#Shell-home", po, home)).toBe(false);
    // A spaces page or a work page: the launchpad's own, which it reports as its home page (S/4 lab 2026-12-18).
    const space = "#Launchpad-openFLPPage?pageId=SAP_PRC_PG_PO_PROCESSING&spaceId=SAP_PRC_SP_PURCHASING";
    expect(notOpened(space, home, { ...home, hash: space })).toBe(false);
    expect(notOpened(space, { ...home, hash: space }, { ...home, hash: space })).toBe(false);
    expect(notOpened("#Launchpad-openWorkPage?pageId=Z_PAGE", home, { ...home, hash: "#Launchpad-openWorkPage?pageId=Z_PAGE" })).toBe(false);
    expect(notOpened("#SalesOrder-manage", po, po)).toBe(false);
    // A Web GUI or Web Dynpro app has no component: not known, not taken as not opened.
    const gui = { hash: "#Shell-startGUI?sap-ui2-tcode=VA03", home: false, dirty: false };
    expect(notOpened("#Shell-startGUI?sap-ui2-tcode=VA03", gui, gui)).toBe(false);
  });
});
