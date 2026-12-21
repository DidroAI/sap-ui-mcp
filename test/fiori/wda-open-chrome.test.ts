/**
 * Field test 2026-12-12, F15: a Web Dynpro app could not be opened from a launchpad tab (its address was refused as
 * a URL). Its address now opens it the launchpad's way, #Shell-startWDA, and the app is read in its frame by the Web
 * Dynpro reader. A synthetic launchpad in Chromium: the shell starts a Web Dynpro frame for Shell-startWDA, as SAP's
 * does, and the frame is one of the made-up Web Dynpro pages (test/helpers/webdynpro-fixtures.ts).
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/fiori/wda-open-chrome.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../../src/browser/chrome.js";
import { normalizeAction } from "../../src/core/action.js";
import { asJudged, decide, policyFromEnv } from "../../src/core/guard.js";
import { FioriDriver } from "../../src/fiori/driver.js";
import { openTestPage } from "../helpers/shared-chrome.js";
import { WDA_MIN } from "../helpers/webdynpro-fixtures.js";

// The launchpad: Shell-startWDA starts the application sap-ui2-wd-app-id names in a frame, at its own address.
const SHELL = `<!doctype html><title>Home</title><body><div id="home">Home</div><script>
  window.sap = { ushell: { Container: {} } };
  addEventListener("hashchange", () => {
    document.querySelectorAll("iframe").forEach((f) => f.remove());
    const m = /^#Shell-startWDA\\?sap-ui2-wd-app-id=([^&]*)/.exec(location.hash);
    if (!m) return;
    const id = decodeURIComponent(m[1]).toLowerCase();
    const f = document.createElement("iframe");
    f.src = "/sap/bc/webdynpro/" + (id.startsWith("/") ? id.slice(1) : "sap/" + id) + "?sap-client=100";
    document.body.appendChild(f);
  });
</script></body>`;

describe.skipIf(!process.env.SAP_TEST_CHROME)("Fiori: a Web Dynpro app opened by its address from a launchpad tab", () => {
  let context: BrowserContext;
  let page: Page;
  let driver: FioriDriver;
  const served: string[] = [];
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    await page.route("**/*", (r) => {
      const u = new URL(r.request().url());
      if (u.pathname.startsWith("/sap/bc/webdynpro/")) served.push(u.pathname);
      return r.fulfill({ contentType: "text/html", body: u.pathname === "/sap/bc/webdynpro/ztest/order" ? WDA_MIN : SHELL });
    });
    await page.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Shell-home");
    const tab = { id: "T1", title: "Home", url: page.url(), page } as unknown as ChromeTab;
    driver = new FioriDriver(tab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 3000 });
  });
  afterAll(async () => {
    await context?.close();
  });

  test("judged as Shell-startWDA, opened in the launchpad, read by the Web Dynpro reader; the lists see the app", async () => {
    const sent = normalizeAction({ do: "open", app: "https://flp.test/sap/bc/webdynpro/ztest/order?sap-client=100" });
    const a = await driver.assess(sent);
    expect(a).toMatchObject({ risk: "navigate", app: "#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER" });
    // Blocked, it is refused before anything opens; writes off does not stop an open.
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "/ZTEST/ORDER" }), sent, a).run).toBe(false);
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), sent, a).run).toBe(true);
    expect(served).toEqual([]);
    const said = await driver.act(asJudged(sent, a));
    expect(said).toStartWith("open #Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER");
    expect(served).toEqual(["/sap/bc/webdynpro/ztest/order"]);
    await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument?.getElementById("WD02"), undefined, { timeout: 5000 });
    expect((await driver.refresh()).wda).toBe("/ZTEST/ORDER");
    const view = await driver.look({ compact: true });
    expect(view).toContain("Display Test Order 4711");
    expect(view).toContain("Edit");
  }, 30_000);
});
