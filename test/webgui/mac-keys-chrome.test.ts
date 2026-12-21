/**
 * GitHub #236: Web GUI on macOS takes SAP's Ctrl as the Cmd key. WebGuiSession.pressKey sends Control+<key> as
 * Meta+<key> when the page says macOS (`<html data-sap-ls-system-platform="Macintosh">`, as Web GUI writes it for
 * Chrome on a Mac; seen on the lab's ECC and S/4 with Chrome emulating macOS), and as it is elsewhere. Synthetic pages.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/webgui/mac-keys-chrome.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { webguiSessionOf } from "../../src/webgui/index.js";
import { extractFacts } from "../../src/webgui/page.js";
import { openTestPage } from "../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;

describe.skipIf(!exe)("Web GUI on macOS: SAP's Ctrl is sent as Cmd", () => {
  let context: BrowserContext;
  let page: Page;
  const got = () => page.evaluate(() => (window as unknown as { got: string[] }).got.splice(0));

  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    await page.route("**/*", (r) => {
      const platform = new URL(r.request().url()).pathname === "/mac" ? "Macintosh" : "Linux";
      const body = `<!doctype html><html data-sap-ls-system-platform="${platform}"><input id="i"><script>window.got = []; document.addEventListener("keydown", (e) => { if (!/^(Control|Meta|Shift)$/.test(e.key)) { window.got.push((e.ctrlKey ? "Ctrl+" : "") + (e.metaKey ? "Meta+" : "") + (e.shiftKey ? "Shift+" : "") + e.key); e.preventDefault(); } });</script></html>`;
      return r.fulfill({ contentType: "text/html", body });
    });
  });
  afterAll(async () => {
    await context?.close();
  });

  test("on a macOS page Control+F8 goes out as Meta+F8, and the facts say macOS", async () => {
    await page.goto("https://host.test/mac");
    await page.click("#i");
    const session = webguiSessionOf(page.mainFrame());
    expect(await session.pressKey("Control+F8")).toBe("Meta+F8");
    expect(await session.pressKey("Control+Shift+F2")).toBe("Meta+Shift+F2");
    expect(await session.pressKey("Shift+F3")).toBe("Shift+F3");
    expect(await got()).toEqual(["Meta+F8", "Meta+Shift+F2", "Shift+F3"]);
    expect((await page.evaluate(extractFacts)).mac).toBe(true);
  });

  test("elsewhere Control+F8 goes out as it is", async () => {
    await page.goto("https://host.test/linux");
    await page.click("#i");
    const session = webguiSessionOf(page.mainFrame());
    expect(await session.pressKey("Control+F8")).toBe("Control+F8");
    expect(await got()).toEqual(["Ctrl+F8"]);
    expect((await page.evaluate(extractFacts)).mac).toBeUndefined();
  });
});
