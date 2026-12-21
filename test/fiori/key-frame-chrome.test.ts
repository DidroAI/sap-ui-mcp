/**
 * In a launchpad that shows a Web GUI app beside another frame, the Fiori driver judges a key on the Web GUI screen
 * and lets Web GUI press it (src/fiori/driver.ts toWebgui). That is right only if the key lands in the Web GUI frame
 * even when the focus was elsewhere: WebGuiSession.pressKey focuses its frame first. Two same-origin iframes in
 * Chromium, synthetic pages.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/fiori/key-frame-chrome.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Frame, Page } from "playwright-core";
import { webguiSessionOf } from "../../src/webgui/index.js";
import { openTestPage } from "../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;

describe.skipIf(!exe)("Fiori: a key for Web GUI lands in the Web GUI frame wherever the focus was", () => {
  let context: BrowserContext;
  let page: Page;
  let webgui: Frame;
  let other: Frame;
  const got = async (f: Frame) => f.evaluate(() => (window as unknown as { got: string }).got);

  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    await page.route("**/*", (r) => {
      const top = new URL(r.request().url()).pathname === "/";
      const body = top
        ? `<!doctype html><iframe name="wg" src="/webgui"></iframe><iframe name="wda" src="/webdynpro"></iframe>`
        : `<!doctype html><input id="i"><script>window.got = ""; document.addEventListener("keydown", (e) => (window.got += e.key));</script>`;
      return r.fulfill({ contentType: "text/html", body });
    });
    await page.goto("https://host.test/");
    await page.waitForFunction(() => document.querySelectorAll("iframe").length === 2);
    webgui = page.frame({ name: "wg" }) as Frame;
    other = page.frame({ name: "wda" }) as Frame;
    await webgui.waitForFunction(() => "got" in window);
    await other.waitForFunction(() => "got" in window);
  });
  afterAll(async () => {
    await context?.close();
  });

  test("the focus clicked into the other frame: pressKey still types in Web GUI", async () => {
    await other.click("#i");
    expect(await other.evaluate(() => document.hasFocus())).toBe(true);
    await webguiSessionOf(webgui).pressKey("x");
    expect(await got(webgui)).toBe("x");
    expect(await got(other)).toBe("");
  });

  test("the focus moved there by the page itself: the same", async () => {
    await other.evaluate(() => {
      window.focus();
      (document.getElementById("i") as HTMLElement).focus();
    });
    await webguiSessionOf(webgui).pressKey("y");
    expect(await got(webgui)).toBe("xy");
    expect(await got(other)).toBe("");
  });
});
