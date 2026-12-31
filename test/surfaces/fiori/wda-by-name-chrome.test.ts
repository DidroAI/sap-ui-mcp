/**
 * Field test 2026-12-15 (SAP-139, 4 of 4 Web Dynpro runs): {"do":"open","app":"/SCMTMS/FRE_ORDER"} went to
 * #Shell-startGUI as a transaction, SAP answered "Invalid transaction code ... (rc=1)", and each run took a second
 * call to open the app with #Shell-startWDA. A name that may be either opens the transaction, and when SAP says it is
 * none, the Web Dynpro application of that name, judged with the open; a name no transaction can have, or one with its
 * configuration, opens the application at once. A synthetic launchpad in Chromium: Shell-startGUI starts a Web GUI
 * frame that raises SAP's alert for a code that is no transaction, Shell-startWDA a made-up Web Dynpro page.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/fiori/wda-by-name-chrome.test.ts
 */
import { describe, expect } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { asJudged, decide, policyFromEnv } from "../../../src/guard/guard.js";
import { ActionError } from "../../../src/core/types.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { openTestPage } from "../../helpers/shared-chrome.js";
import { FAKE_LS, WDA_MIN, WDA_POPUP } from "../../helpers/webdynpro-fixtures.js";

// The app's first screen with a field to type into; with a popup on top when asked.
const FIELD = `<label id="WD19" ct="L" lsdata='{"1":"WD1A","3":"Note"}' for="WD1A">Note</label><input data-cust-sidztest_order.note="" id="WD1A" ct="I" lsdata='{"0":""}' type="text" value="" role="textbox">${FAKE_LS}</body>`;
const WDA = WDA_MIN.replace("</body>", FIELD);

// The launchpad: the user's catalogs have no tile for the names; it can start any address, also the one it is loaded
// at. After SAP's alert for a code that is no transaction it opens no app (window.stuck) until the tab is reloaded,
// as the S/4HANA launchpad did (0.8.2 release check, live 2026-12-19).
const SHELL = `<!doctype html><title>Home</title><body><div id="home">Home</div><script>
  window.sap = { ushell: { Container: {
    getServiceAsync: async (n) => ({
      getApps: async () => [],
      isNavigationSupported: async (l) => l.map(() => ({ supported: true })),
      resolveHashFragment: async (h) => ({ url: "/start" + h.replace(/^#/, "?") }),
    }),
    getService: (n) => ({ getCurrentApplication: () => ({ homePage: !document.querySelector("iframe") }) }),
    getDirtyFlag: () => false,
  } } };
  const start = () => {
    document.querySelectorAll("iframe").forEach((f) => f.remove());
    if (window.stuck) return;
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
  };
  addEventListener("hashchange", start);
  start();
</script></body>`;
// SAP GUI for HTML: Z_TCODE is a transaction; any other code raises SAP's alert, then the launchpad goes home.
const GUI = (tcode: string) =>
  `<!doctype html><body>${tcode === "Z_TCODE" ? "Z transaction" : `<script>alert("\\nInvalid transaction code ${tcode}\\nStart of transaction failed (rc=1)."); parent.stuck = true; parent.location.hash = "#Shell-home";</script>`}</body>`;

/** One test's launchpad: its tab, the driver on it, the addresses it served, and whether its app opens with a popup. */
interface Launchpad {
  context: BrowserContext;
  page: Page;
  driver: FioriDriver;
  served: string[];
  wdaPopup: boolean;
}

describe.skipIf(!process.env.SAP_TEST_CHROME)("Fiori: a Web Dynpro application opened by its name (SAP-139)", () => {
  // Each test has a launchpad of its own (a context, a page, a driver), so the tests run at once. Each at an address
  // of its own: the names SAP said are no transaction are kept for the process, by launchpad address (open.ts NO_TCODE).
  let launchpads = 0;
  const { test, current: S } = concurrentTests(
    async (): Promise<Launchpad> => {
      const { context, page } = await openTestPage();
      context.on("dialog", () => {});
      const lp = { context, page, served: [] as string[], wdaPopup: false } as Launchpad;
      await page.route("**/*", (r) => {
        const u = new URL(r.request().url());
        if (u.pathname.startsWith("/sap/bc/webdynpro/") || u.pathname.includes("/its/webgui")) lp.served.push(`${u.pathname}${u.pathname.includes("/its/") ? `?${u.searchParams.get("~transaction")}` : ""}`);
        if (u.pathname.includes("/its/webgui")) return r.fulfill({ contentType: "text/html", body: GUI(u.searchParams.get("~transaction") ?? "") });
        return r.fulfill({ contentType: "text/html", body: u.pathname.startsWith("/sap/bc/webdynpro/ztest/") ? (lp.wdaPopup ? WDA_POPUP : WDA) : SHELL });
      });
      await page.goto(`https://flp${++launchpads}.test/sap/bc/ui2/flp?sap-client=100#Shell-home`);
      const tab = { id: "T1", title: "Home", url: page.url(), page } as unknown as ChromeTab;
      lp.driver = new FioriDriver(tab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 3000 });
      // This launchpad never says which app it shows, so an open with a key waits for the app to start, then for a
      // filter bar, until it gives up (20 s, then 10 s): here a moment each.
      lp.driver.keyWaitMs = { start: 500, filter: 500 };
      return lp;
    },
    (lp) => lp.context.close(),
  );
  const home = async () => {
    const { page, served } = S();
    await page.evaluate(() => {
      location.hash = "#Shell-home";
    });
    await page.waitForFunction(() => !document.querySelector("iframe"), undefined, { timeout: 5000 });
    served.length = 0;
  };
  /** The name opened once, as the first test opens it: SAP said it is no transaction, and its application is on screen. */
  const openedOnce = async () => {
    const { page, driver } = S();
    const sent = normalizeAction({ do: "open", app: "/ZTEST/ORDER" });
    await driver.act(asJudged(sent, await driver.assess(sent)));
    await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument?.getElementById("WD02"), undefined, { timeout: 5000 });
  };

  test("a name that may be a transaction: Shell-startGUI, then the application SAP's answer leaves; judged both ways", async () => {
    const { page, driver, served } = S();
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
    // The launchpad opens no app after the failed start: the tab is reloaded at the application's address.
    expect(said).toStartWith('/ZTEST/ORDER is no transaction of this system (SAP: "Invalid transaction code /ZTEST/ORDER Start of transaction failed (rc=1)."), so it was opened as the Web Dynpro application, in the tab reloaded at its address (after a failed transaction start the launchpad opens no app until then): open #Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER; ');
    expect(served).toEqual(["/sap/bc/gui/sap/its/webgui?/ZTEST/ORDER", "/sap/bc/webdynpro/ztest/order"]);
    await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument?.getElementById("WD02"), undefined, { timeout: 5000 });
    expect((await driver.refresh()).wda).toBe("/ZTEST/ORDER");
    expect(await driver.look({ compact: true })).toContain("Display Test Order 4711");
  }, 40_000);

  // 0.8.2 release check (Fable OE-wda-tm-fo-compare): the name opened a second time went to Shell-startGUI again, from
  // the app, and the launchpad opened no app after that; the app's own address answered "already on screen".
  test("a second open of the name: the application at once, started again at its first screen; judged both ways", async () => {
    const { page, driver, served } = S();
    // The name opened once: its application is on screen.
    await openedOnce();
    expect((await driver.refresh()).wda).toBe("/ZTEST/ORDER");
    served.length = 0;
    const sent = normalizeAction({ do: "open", app: "/ZTEST/ORDER" });
    const a = await driver.assess(sent);
    expect(a).toMatchObject({ risk: "navigate", app: "#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER" });
    expect(a.orApp).toBeUndefined();
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "/ZTEST/ORDER" }), sent, a).run).toBe(false);
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_TCODES: "VA03" }), sent, a).run).toBe(false);
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), sent, a).run).toBe(true);
    const said = await driver.act(asJudged(sent, a));
    expect(said).toStartWith("open #Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER: the app was already on screen, so it was started again at its first screen");
    expect(served).toEqual(["/sap/bc/webdynpro/ztest/order"]);
    await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument?.getElementById("WD02"), undefined, { timeout: 5000 });
    // From the home page: the application, no transaction start.
    await home();
    const b = await driver.assess(sent);
    expect(b.app).toBe("#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER");
    expect(await driver.act(asJudged(sent, b))).toStartWith("open #Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER; ");
    expect(served).toEqual(["/sap/bc/webdynpro/ztest/order"]);
    // With a key: the application, at its first screen; the answer says the key was not used (SAP-176).
    await home();
    const keyed = normalizeAction({ do: "open", app: "/ZTEST/ORDER", key: "4711" });
    const k = await driver.assess(keyed);
    expect(k).toMatchObject({ risk: "navigate", app: "#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER" });
    expect(await driver.act(asJudged(keyed, k))).toStartWith("open #Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER (key 4711 not used: a Web Dynpro app opens at its first screen; enter the key in its field); ");
    expect(served).toEqual(["/sap/bc/webdynpro/ztest/order"]);
    // Its address with a key is still refused: it names a Web Dynpro app, so the key can only be wrong.
    expect(await driver.assess(normalizeAction({ do: "open", app: "/sap/bc/webdynpro/ztest/order", key: "4711" })).then(() => "", (e: Error) => e.message)).toContain("a Web Dynpro app opens at its first screen");
  }, 40_000);

  // Review of #256: started again, the app loses what it holds. Only when nothing can be lost: else it stays, and the
  // answer says how to start it again.
  test("an app on screen that may hold input, or shows a popup, is not started again", async () => {
    const lp = S();
    const { page, driver, served } = lp;
    await openedOnce();
    const sent = normalizeAction({ do: "open", app: "/ZTEST/ORDER" });
    const wd = () => page.frames().find((f) => f.url().includes("/webdynpro/"))!;
    const kept = (why: string) => `open #Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER: this app is already on screen, and was not started again: ${why}; `;
    const input = "it may hold unsaved input, which starting it again would lose. Work on in it, or ask the user to save or discard that input first";
    // Input the session put in it.
    expect((await driver.refresh()).wda).toBe("/ZTEST/ORDER");
    const set = normalizeAction({ do: "set", id: "note", value: "for the user" });
    await driver.act(asJudged(set, await driver.assess(set)));
    expect(await wd().locator("#WD1A").inputValue()).toBe("for the user");
    served.length = 0;
    expect(await driver.act(asJudged(sent, await driver.assess(sent)))).toStartWith(kept(`${input} (it was set in it since it was opened)`));
    expect(served).toEqual([]);
    expect(await wd().locator("#WD1A").inputValue()).toBe("for the user");
    // Left by the session (home, then open): started again, as nothing it put in is on screen.
    await home();
    expect(await driver.act(asJudged(sent, await driver.assess(sent)))).toStartWith("open #Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER; ");
    await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument?.getElementById("WD1A"), undefined, { timeout: 5000 });
    served.length = 0;
    expect(await driver.act(asJudged(sent, await driver.assess(sent)))).toStartWith("open #Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER: the app was already on screen, so it was started again at its first screen");
    expect(served).toEqual(["/sap/bc/webdynpro/ztest/order"]);
    await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument?.getElementById("WD1A"), undefined, { timeout: 5000 });
    // Input the launchpad knows of (its dirty flag).
    await page.evaluate(() => ((window as unknown as { sap: { ushell: { Container: { getDirtyFlag: () => boolean } } } }).sap.ushell.Container.getDirtyFlag = () => true));
    served.length = 0;
    expect(await driver.act(asJudged(sent, await driver.assess(sent)))).toStartWith(kept(`${input} (the launchpad says so)`));
    expect(served).toEqual([]);
    await page.evaluate(() => ((window as unknown as { sap: { ushell: { Container: { getDirtyFlag: () => boolean } } } }).sap.ushell.Container.getDirtyFlag = () => false));
    // A popup in it.
    lp.wdaPopup = true;
    await home();
    await driver.act(asJudged(sent, await driver.assess(sent)));
    await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument?.getElementById("WD10"), undefined, { timeout: 5000 });
    served.length = 0;
    expect(await driver.act(asJudged(sent, await driver.assess(sent)))).toStartWith(kept("a popup is open in it. Close the popup first, then open the app again"));
    expect(served).toEqual([]);
    lp.wdaPopup = false;
    await home();
  }, 60_000);

  test("a transaction of that shape opens as the transaction; the application is not started", async () => {
    const { driver, served } = S();
    await home();
    const sent = normalizeAction({ do: "open", app: "Z_TCODE" });
    const a = await driver.assess(sent);
    expect(a.orApp).toBe("#Shell-startWDA?sap-ui2-wd-app-id=Z_TCODE");
    expect(await driver.act(asJudged(sent, a))).toStartWith("open #Shell-startGUI?sap-ui2-tcode=Z_TCODE; ");
    expect(served).toEqual(["/sap/bc/gui/sap/its/webgui?Z_TCODE"]);
  }, 30_000);

  test("a fallback the agent writes itself is not judged, and never opened", async () => {
    const { driver, served } = S();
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
    const { driver } = S();
    const long = await driver.assess(normalizeAction({ do: "open", app: "/ZTEST/ORDER_OVERVIEW_WITH_ITEMS" }));
    expect(long).toMatchObject({ risk: "navigate", app: "#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER_OVERVIEW_WITH_ITEMS" });
    expect(long.orApp).toBeUndefined();
    const configured = await driver.assess(normalizeAction({ do: "open", app: "/ZTEST/ORDER", config: "/ZTEST/ORDER_CFG" }));
    expect(configured).toMatchObject({ app: "#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER&sap-ui2-wd-conf-id=/ZTEST/ORDER_CFG" });
    expect(configured.orApp).toBeUndefined();
    // A word or a transaction code without "_" or a namespace is no application's name: no fallback.
    expect((await driver.assess(normalizeAction({ do: "open", app: "MMBE" }))).orApp).toBeUndefined();
  }, 30_000);

  // 0.8.2 release check (Fable OE-wda-tm-fo-compare, 12 calls lost): after a failed start every open answered "has
  // not opened", and nothing said how to get out.
  test("a launchpad that opens no app after a failed start: the tab is reloaded at the address, and the app opens", async () => {
    const { page, driver, served } = S();
    await page.reload();
    await home();
    // An address the agent writes: SAP's alert, and the launchpad opens no app from then on.
    const gui = normalizeAction({ do: "open", app: "#Shell-startGUI?sap-ui2-tcode=NO_SUCH" });
    expect(await driver.act(asJudged(gui, await driver.assess(gui))).then(() => "", (e: Error) => e.message)).toContain("NO_SUCH is no transaction of this system");
    expect(await page.evaluate(() => (window as unknown as { stuck?: boolean }).stuck)).toBe(true);
    served.length = 0;
    const sent = normalizeAction({ do: "open", app: "#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER" });
    const a = await driver.assess(sent);
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), sent, a).run).toBe(true);
    const said = await driver.act(asJudged(sent, a));
    expect(said).toStartWith("open #Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER: the launchpad did not open it and stayed where it was (it opens no app after a failed start), so the tab was reloaded at its address; ");
    expect(served).toEqual(["/sap/bc/webdynpro/ztest/order"]);
    expect(await page.evaluate(() => (window as unknown as { stuck?: boolean }).stuck)).toBeUndefined();
    await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument?.getElementById("WD02"), undefined, { timeout: 5000 });
    expect(await driver.look({ compact: true })).toContain("Display Test Order 4711");
  }, 60_000);

  // 0.8.2 release check, round 2 (Opus, OE-wda-tm-fo-compare): {"open":"/SCMTMS/FRE_ORDER","key":"6100000050"} answered
  // that the transaction start failed, and pointed to Shell-startWDA: with a key there was no fallback, a call more.
  test("a name with a key, never opened before: Shell-startGUI, then the application; the key is said as not used", async () => {
    const { page, driver, served } = S();
    await page.reload();
    await home();
    const sent = normalizeAction({ do: "open", app: "/ZTEST/FRE_ORDER", key: "6100000050" });
    const a = await driver.assess(sent);
    expect(a).toMatchObject({ risk: "navigate", app: "#Shell-startGUI?sap-ui2-tcode=%2FZTEST%2FFRE_ORDER", orApp: "#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/FRE_ORDER" });
    // Judged both ways, as without a key.
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "/ZTEST/FRE_ORDER" }), sent, a).run).toBe(false);
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), sent, a).run).toBe(true);
    const said = await driver.act(asJudged(sent, a));
    expect(said).toStartWith('/ZTEST/FRE_ORDER is no transaction of this system (SAP: "Invalid transaction code /ZTEST/FRE_ORDER Start of transaction failed (rc=1)."), so it was opened as the Web Dynpro application, in the tab reloaded at its address (after a failed transaction start the launchpad opens no app until then): open #Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/FRE_ORDER (key 6100000050 not used: a Web Dynpro app opens at its first screen; enter the key in its field); ');
    expect(served).toEqual(["/sap/bc/gui/sap/its/webgui?/ZTEST/FRE_ORDER", "/sap/bc/webdynpro/ztest/fre_order"]);
    await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument?.getElementById("WD02"), undefined, { timeout: 5000 });
    // A transaction with a key opens the transaction; the key is not used there either (openObject: this launchpad
    // never says which app it shows, and the transaction has no list to filter).
    await home();
    const tx = normalizeAction({ do: "open", app: "Z_TCODE", key: "1" });
    const t = await driver.assess(tx);
    expect(t.app).toBe("#Shell-startGUI?sap-ui2-tcode=Z_TCODE");
    expect(await driver.act(asJudged(tx, t))).toContain("key 1 not used");
    expect(served).toEqual(["/sap/bc/gui/sap/its/webgui?Z_TCODE"]);
  }, 60_000);

  test("one that holds unsaved input is not reloaded: the answer names the way out", async () => {
    const { page, driver } = S();
    await home();
    await page.evaluate(() => {
      const w = window as unknown as { stuck?: boolean; sap: { ushell: { Container: { getService: unknown; getDirtyFlag: () => boolean } } } };
      w.stuck = true;
      // The app shown before, with input the launchpad knows is not saved.
      w.sap.ushell.Container.getService = () => ({ getCurrentApplication: () => ({ homePage: false, componentInstance: { getId: () => "application-Order-create-component" } }) });
      w.sap.ushell.Container.getDirtyFlag = () => true;
      history.replaceState(null, "", "#Order-create");
    });
    const sent = normalizeAction({ do: "open", app: "#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER" });
    const said = await driver.act(asJudged(sent, await driver.assess(sent))).then(() => "", (e: Error) => e.message);
    expect(said).toContain("the launchpad did not open it; it still shows the app before it, which may hold unsaved input, so the tab was not reloaded.");
    expect(said).toContain("ask the user to reload the tab");
    expect(await page.evaluate(() => (window as unknown as { stuck?: boolean }).stuck)).toBe(true);
    await page.reload();
  }, 60_000);
});
