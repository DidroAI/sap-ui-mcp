/**
 * An action in a Fiori tab that opens a new tab (window.open, a link with target=_blank, also from a frame of the
 * launchpad) says so, with the new tab's session and address (GitHub #137: it answered "NO CHANGE"). The driver in
 * the contract's fake tab, and the tabs Chromium opens for synthetic pages.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/fiori/new-tab.test.ts
 */
import { describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { openFiori } from "../../contract/methods/fiori.js";
import { ORDER_EN } from "../../contract/scenario.js";
import { openTestPage } from "../../helpers/shared-chrome.js";
import { newTabsNote, tabsOpenedBy } from "../../../src/surfaces/fiori/tabs.js";

describe("the answer of an action that opened a tab", () => {
  test("names the new tab and its address without the query; an action that opened none says nothing of it", async () => {
    const o = await openFiori(ORDER_EN, "object");
    const page = (o.driver as unknown as { page: Record<string, unknown> }).page;
    let emit: ((p: unknown) => void) | undefined;
    page.on = (event: string, f: (p: unknown) => void) => {
      if (event === "popup") emit = f;
    };
    const popup = { url: () => "https://fiori.test/sap/bc/gui/sap/its/webgui?sap-client=100&~transaction=VA03#x", waitForLoadState: async () => {}, context: () => ({ newCDPSession: async () => Promise.reject(new Error("fake")) }) };
    const plain = await o.driver.act({ do: "press", id: "edit" });
    expect(plain).not.toContain("new tab");
    // The app's button opens a tab of its own.
    const world = o.world as unknown as { go: (what: unknown) => void };
    const go = world.go.bind(world);
    world.go = (what) => {
      emit?.(popup);
      go(what);
    };
    const said = await o.driver.act({ do: "press", id: "discard" });
    expect(said).toContain("(A new tab opened: https://fiori.test/sap/bc/gui/sap/its/webgui. The screen below is still this tab's; if the new one is an SAP session, sap_sessions lists it and sap_use works there.)");
    expect(said).not.toContain("sap-client");
  });
});

describe.skipIf(!process.env.SAP_TEST_CHROME)("Chromium: the tabs a launchpad page opens, also from its frames", () => {
  test("window.open, target=_blank, a same-origin frame and a frame of another origin", async () => {
    const { context, page } = await openTestPage();
    try {
      await context.route("**/*", (r) => {
        const u = new URL(r.request().url());
        const body =
          u.hostname === "flp.test" && u.pathname === "/"
            ? `<!doctype html><a id="blank" href="https://flp.test/app?x=1#y" target="_blank">open</a><iframe name="same" src="https://flp.test/frame"></iframe><iframe name="other" src="https://gui.test/frame"></iframe>`
            : "<!doctype html><p>page</p>";
        return r.fulfill({ contentType: "text/html", body });
      });
      await page.goto("https://flp.test/");
      await page.waitForFunction(() => document.querySelectorAll("iframe").length === 2);
      const tabs = tabsOpenedBy(page);
      const opened = async (n: number, f: () => Promise<unknown>) => {
        const before = tabs.length;
        await f();
        const until = Date.now() + 5000;
        while (tabs.length < before + n && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
        return tabs.slice(before);
      };
      const one = await opened(1, () => page.evaluate(() => void window.open("https://flp.test/sap/bc/gui/sap/its/webgui?sap-client=100", "_blank")));
      const note = await newTabsNote(one);
      expect(note).toMatch(/^\(A new tab opened: chrome:[0-9A-F]+, https:\/\/flp\.test\/sap\/bc\/gui\/sap\/its\/webgui\. The screen below is still this tab's; if the new one is an SAP session, sap_use "chrome:[0-9A-F]+" works there\.\)$/);
      expect((await opened(1, () => page.click("#blank"))).length).toBe(1);
      const same = page.frame({ name: "same" }) as NonNullable<ReturnType<Page["frame"]>>;
      expect((await opened(1, () => same.evaluate(() => void window.open("https://flp.test/a", "_blank")))).length).toBe(1);
      const other = page.frame({ name: "other" }) as NonNullable<ReturnType<Page["frame"]>>;
      const fromOther = await opened(1, () => other.evaluate(() => void window.open("https://gui.test/b?q=1", "_blank")));
      expect(fromOther.length).toBe(1);
      expect(await newTabsNote(fromOther)).toContain(", https://gui.test/b. ");
      // A tab that closes itself at once (a sign-on, a download) is not offered to sap_use.
      const gone = await opened(1, () => page.evaluate(() => void window.open("https://flp.test/sso", "_blank")));
      await gone[0]?.close();
      expect(await newTabsNote(gone)).toBe("(A new tab opened and closed again.)");
    } finally {
      await context.close();
    }
  }, 30_000);
});
