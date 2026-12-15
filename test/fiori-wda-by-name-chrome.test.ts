/**
 * Field test 2026-12-15 (SAP-139, 4 of 4 Web Dynpro runs): {"do":"open","app":"/SCMTMS/FRE_ORDER"} went to
 * #Shell-startGUI as a transaction, SAP answered "Invalid transaction code ... (rc=1)", and each run took a second
 * call to open the app with #Shell-startWDA. A name that may be either opens the transaction, and when SAP says it is
 * none, the Web Dynpro application of that name, judged with the open; a name no transaction can have, or one with its
 * configuration, opens the application at once. A synthetic launchpad in Chromium: Shell-startGUI starts a Web GUI
 * frame that raises SAP's alert for a code that is no transaction, Shell-startWDA a made-up Web Dynpro page.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/fiori-wda-by-name-chrome.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../src/browser/chrome.js";
import { normalizeAction } from "../src/core/action.js";
import { asJudged, decide, policyFromEnv } from "../src/core/guard.js";
import { ActionError } from "../src/core/types.js";
import { FioriDriver } from "../src/fiori/driver.js";
import { openTestPage } from "./shared-chrome.js";
import { WDA_MIN } from "./webdynpro-fixtures.js";

// The launchpad: the user's catalogs have no tile for the names; it can start any address.
const SHELL = `<!doctype html><title>Home</title><body><div id="home">Home</div><script>
  window.sap = { ushell: { Container: { getServiceAsync: async (n) => ({
    getApps: async () => [],
    isNavigationSupported: async (l) => l.map(() => ({ supported: true })),
    resolveHashFragment: async (h) => ({ url: "/start" + h.replace(/^#/, "?") }),
  }) } } };
  addEventListener("hashchange", () => {
    document.querySelectorAll("iframe").forEach((f) => f.remove());
    const gui = /sap-ui2-tcode=([^&]*)/.exec(location.hash);
    const wda = /^#Shell-startWDA\\?sap-ui2-wd-app-id=([^&]*)/.exec(location.hash);
    if (!gui && !wda) return;
    const f = document.createElement("iframe");
    if (gui) f.src = "/sap/bc/gui/sap/its/webgui?~transaction=" + gui[1];
    else {
      const id = decodeURIComponent(wda[1]).toLowerCase();
      f.src = "/sap/bc/webdynpro/" + (id.startsWith("/") ? id.slice(1) : "sap/" + id) + "?sap-client=100";
    }
    document.body.appendChild(f);
  });
</script></body>`;
// SAP GUI for HTML: Z_TCODE is a transaction; any other code raises SAP's alert, then the launchpad goes home.
const GUI = (tcode: string) =>
  `<!doctype html><body>${tcode === "Z_TCODE" ? "Z transaction" : `<script>alert("\\nInvalid transaction code ${tcode}\\nStart of transaction failed (rc=1)."); parent.location.hash = "#Shell-home";</script>`}</body>`;

describe.skipIf(!process.env.SAP_TEST_CHROME)("Fiori: a Web Dynpro application opened by its name (SAP-139)", () => {
  let context: BrowserContext;
  let page: Page;
  let driver: FioriDriver;
  const served: string[] = [];
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    context.on("dialog", () => {});
    await page.route("**/*", (r) => {
      const u = new URL(r.request().url());
      if (u.pathname.startsWith("/sap/bc/webdynpro/") || u.pathname.includes("/its/webgui")) served.push(`${u.pathname}${u.pathname.includes("/its/") ? `?${u.searchParams.get("~transaction")}` : ""}`);
      if (u.pathname.includes("/its/webgui")) return r.fulfill({ contentType: "text/html", body: GUI(u.searchParams.get("~transaction") ?? "") });
      return r.fulfill({ contentType: "text/html", body: u.pathname === "/sap/bc/webdynpro/ztest/order" ? WDA_MIN : SHELL });
    });
    await page.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Shell-home");
    const tab = { id: "T1", title: "Home", url: page.url(), page } as unknown as ChromeTab;
    driver = new FioriDriver(tab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 3000 });
  });
  afterAll(async () => {
    await context?.close();
  });
  const home = async () => {
    await page.evaluate(() => {
      location.hash = "#Shell-home";
    });
    await page.waitForFunction(() => !document.querySelector("iframe"), undefined, { timeout: 5000 });
    served.length = 0;
  };

  test("a name that may be a transaction: Shell-startGUI, then the application SAP's answer leaves; judged both ways", async () => {
    await home();
    const sent = normalizeAction({ do: "open", app: "/ZTEST/ORDER" });
    const a = await driver.assess(sent);
    expect(a).toMatchObject({ risk: "navigate", app: "#Shell-startGUI?sap-ui2-tcode=%2FZTEST%2FORDER", orApp: "#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER" });
    // The lists judge the application too; writes off does not stop an open.
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "/ZTEST/ORDER" }), sent, a).run).toBe(false);
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_TCODES: "VA03" }), sent, a).run).toBe(false);
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), sent, a).run).toBe(true);
    expect(served).toEqual([]);
    const said = await driver.act(asJudged(sent, a));
    expect(said).toStartWith('/ZTEST/ORDER is no transaction of this system (SAP: "Invalid transaction code /ZTEST/ORDER Start of transaction failed (rc=1)."), so it was opened as the Web Dynpro application: open #Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER');
    expect(served).toEqual(["/sap/bc/gui/sap/its/webgui?/ZTEST/ORDER", "/sap/bc/webdynpro/ztest/order"]);
    await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument?.getElementById("WD02"), undefined, { timeout: 5000 });
    expect((await driver.refresh()).wda).toBe("/ZTEST/ORDER");
    expect(await driver.look({ compact: true })).toContain("Display Test Order 4711");
  }, 40_000);

  test("a transaction of that shape opens as the transaction; the application is not started", async () => {
    await home();
    const sent = normalizeAction({ do: "open", app: "Z_TCODE" });
    const a = await driver.assess(sent);
    expect(a.orApp).toBe("#Shell-startWDA?sap-ui2-wd-app-id=Z_TCODE");
    expect(await driver.act(asJudged(sent, a))).toStartWith("open #Shell-startGUI?sap-ui2-tcode=Z_TCODE; ");
    expect(served).toEqual(["/sap/bc/gui/sap/its/webgui?Z_TCODE"]);
  }, 30_000);

  test("a fallback the agent writes itself is not judged, and never opened", async () => {
    await home();
    const sent = normalizeAction({ do: "open", app: "#Shell-startGUI?sap-ui2-tcode=NO_SUCH", orApp: "#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER" });
    const a = await driver.assess(sent);
    expect(a.orApp).toBeUndefined();
    const r = await driver.act(asJudged(sent, a)).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(r instanceof ActionError && r.message).toContain("NO_SUCH is no transaction of this system");
    expect(served).toEqual(["/sap/bc/gui/sap/its/webgui?NO_SUCH"]);
  }, 30_000);

  test("a name no transaction can have, or one with its configuration: the application at once", async () => {
    const long = await driver.assess(normalizeAction({ do: "open", app: "/ZTEST/ORDER_OVERVIEW_WITH_ITEMS" }));
    expect(long).toMatchObject({ risk: "navigate", app: "#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER_OVERVIEW_WITH_ITEMS" });
    expect(long.orApp).toBeUndefined();
    const configured = await driver.assess(normalizeAction({ do: "open", app: "/ZTEST/ORDER", config: "/ZTEST/ORDER_CFG" }));
    expect(configured).toMatchObject({ app: "#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER&sap-ui2-wd-conf-id=/ZTEST/ORDER_CFG" });
    expect(configured.orApp).toBeUndefined();
    // A word or a transaction code without "_" or a namespace is no application's name: no fallback.
    expect((await driver.assess(normalizeAction({ do: "open", app: "MMBE" }))).orApp).toBeUndefined();
  }, 30_000);
});
