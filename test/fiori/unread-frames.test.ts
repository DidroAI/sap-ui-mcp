/**
 * SAP-10: frames in the launchpad that are not UI5 and not SAP GUI for HTML. Lightspeed ([lsdata]) is drawn by Web
 * Dynpro, BSP (HTMLB) and others, not only by Web GUI: a frame with [lsdata] alone was taken for Web GUI, and keys
 * with the focus in it were judged by the Web GUI judge, which found no SAP GUI screen there. Now such a frame is
 * one the server does not read, and every key but Tab and Shift+Tab with the focus in it is a write. In Chrome
 * (SAP_TEST_CHROME); the pages are made up.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { FioriDriver } from "../../src/fiori/driver.js";
import { sharedChrome } from "../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const off = policyFromEnv({ SAP_WRITE: "off" });

/** A BSP page drawn with Lightspeed (HTMLB): [lsdata], no Web GUI system information, no command field. */
const BSP = `<!doctype html><html><body><div lsdata="{0:'x'}"><input id="F1" lsdata="{0:'x'}"><button id="SAVE" lsdata="{0:'Save'}">Save</button></div></body></html>`;
/** A Web GUI page: [lsdata] and its command field. */
const WEBGUI = `<!doctype html><html><body><div id="cuaheader" lsdata="{1:'Synthetic'}">Synthetic</div><input id="ToolbarOkCode" lsdata="{0:'FREETEXT'}"></body></html>`;

describe.skipIf(!exe)("Fiori: a frame drawn with Lightspeed that is not SAP GUI for HTML", () => {
  let browser: Browser;
  const contexts: BrowserContext[] = [];
  beforeAll(async () => {
    browser = await sharedChrome();
  });
  afterAll(async () => {
    for (const c of contexts) await c.close().catch(() => {});
  });

  async function launchpad(path: string, body: string): Promise<Page> {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    await page.route("**/*", (r) =>
      r.fulfill({ contentType: "text/html", body: new URL(r.request().url()).pathname === path ? body : `<!doctype html><html><body><iframe src="${path}" style="width:600px;height:300px"></iframe></body></html>` }),
    );
    await page.goto("http://sap.test/sap/bc/ui2/flp");
    const inner = page.frames().find((f) => f.url().includes(path));
    await inner?.waitForSelector("#F1, #ToolbarOkCode");
    await inner?.focus("#F1, #ToolbarOkCode");
    return page;
  }
  const driver = (page: Page) => new FioriDriver({ id: "T1", title: "Launchpad", url: page.url(), page } as never, { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });

  test("a BSP frame with the focus in it: Enter, Escape and the arrows are refused under writes off; Tab runs", async () => {
    const d = driver(await launchpad("/sap/bc/bsp/sap/zsynthetic/main.htm", BSP));
    for (const key of ["Enter", "Escape", "ArrowDown", "Space"]) {
      const action = normalizeAction({ do: "key", key });
      const a = await d.assess(action);
      expect([key, a.risk, decide(off, action, a).run]).toEqual([key, "commit", false]);
      expect(a.reason).toContain("a frame this server does not read");
    }
    expect((await d.assess(normalizeAction({ do: "key", key: "Tab" }))).risk).toBe("read");
  }, 30_000);

  test("a Web GUI frame (Lightspeed with its command field) is still judged as Web GUI", async () => {
    const d = driver(await launchpad("/sap/bc/gui/sap/its/webgui", WEBGUI));
    const a = await d.assess(normalizeAction({ do: "key", key: "Enter" })).catch((e: Error) => ({ risk: "error", reason: e.message }));
    expect(a.reason).not.toContain("a frame this server does not read");
  }, 30_000);
});
