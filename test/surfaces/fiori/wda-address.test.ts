/**
 * A Web Dynpro app's address (field test 2026-12-12, F15: it was refused in a launchpad tab, "never a URL"). In a
 * launchpad tab it opens the launchpad's way, #Shell-startWDA, with its configuration, and the transaction lists judge
 * the application it starts; another host or client, parameters and a key are refused before anything opens. In a Web
 * Dynpro tab it opens as the application's name. Fake launchpad tabs (test/helpers/fiori-tabs.ts), a fake Web Dynpro
 * tab, and a synthetic launchpad in Chromium.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/fiori/wda-address.test.ts
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import { normalizeAction, wdaOfAddress } from "../../../src/guard/action.js";
import { asJudged, decide, listRefusal, policyFromEnv, tcodeOf } from "../../../src/guard/guard.js";
import type { Action, SessionInfo } from "../../../src/core/types.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { assessWda } from "../../../src/surfaces/webdynpro/assess.js";
import { WebDynproDriver } from "../../../src/surfaces/webdynpro/driver.js";
import { removePage } from "../../helpers/fiori-fixtures.js";
import { launchpadWorld as world } from "../../helpers/fiori-tabs.js";
import { openTestPage } from "../../helpers/shared-chrome.js";
import { WDA_MIN } from "../../helpers/webdynpro-fixtures.js";

afterEach(() => removePage());

describe("F15: a Web Dynpro app's address", () => {
  test("wdaOfAddress: the application it names, its configuration and client; parameters it would pass are refused", () => {
    expect(wdaOfAddress("https://flp.test/sap/bc/webdynpro/zns/ztest_order?sap-client=100")).toEqual({ app: "/ZNS/ZTEST_ORDER", client: "100", origin: "https://flp.test" });
    expect(wdaOfAddress("/sap/bc/webdynpro/sap/ztest_list")).toEqual({ app: "ZTEST_LIST" });
    expect(wdaOfAddress("/sap/bc/webdynpro/sap/ztest_list/?sap-wd-configid=ztest_cfg&sap-language=EN")).toEqual({ app: "ZTEST_LIST", config: "ZTEST_CFG" });
    expect(wdaOfAddress("/sap/bc/webdynpro/sap/ztest_list?ORDER=4711")).toEqual({ why: 'open passes no parameters of an address (ORDER); the app opens at its first screen: open it with {"do":"open","app":"/sap/bc/webdynpro/sap/ztest_list"}' });
    // Keys in any case are read, not dropped; one key with two values is refused.
    expect(wdaOfAddress("/sap/bc/webdynpro/sap/ztest_list?SAP-WD-CONFIGID=ztest_cfg&SAP-CLIENT=200")).toEqual({ app: "ZTEST_LIST", config: "ZTEST_CFG", client: "200" });
    expect(wdaOfAddress("/sap/bc/webdynpro/sap/ztest_list?sap-client=100&SAP-Client=200")).toEqual({ why: 'sap-client is given twice, as 100 and 200: open it with {"do":"open","app":"/sap/bc/webdynpro/sap/ztest_list"}' });
    expect(wdaOfAddress("/sap/bc/webdynpro/sap/ztest_list?sap-client=100&sap-client=100")).toEqual({ app: "ZTEST_LIST", client: "100" });
    expect(wdaOfAddress("/sap/bc/webdynpro/sap/a%2Fb")).toHaveProperty("why");
    expect(wdaOfAddress("/sap/bc/webdynpro/../../ui2/flp")).toHaveProperty("why");
    for (const not of ["#SalesOrder-manage", "ZTEST_LIST", "/ZNS/ZTEST_ORDER", "https://flp.test/sap/bc/ui2/flp#Shell-home"]) expect(wdaOfAddress(not)).toBeUndefined();
  });

  test("the transaction lists judge the application an address opens, both ways", () => {
    const open = (app: string): Action => ({ do: "open", app });
    expect(tcodeOf(open("/sap/bc/webdynpro/zns/ztest_order"))).toBe("/ZNS/ZTEST_ORDER");
    const blocked = policyFromEnv({ SAP_BLOCK_TCODES: "/ZNS/ZTEST_ORDER" });
    expect(listRefusal(blocked, open("https://flp.test/sap/bc/webdynpro/zns/ztest_order?sap-client=100"))).toContain("/ZNS/ZTEST_ORDER is blocked");
    expect(listRefusal(blocked, open("/sap/bc/webdynpro/sap/ztest_list"))).toBeUndefined();
    const allowed = policyFromEnv({ SAP_ALLOW_TCODES: "ZTEST_LIST" });
    expect(listRefusal(allowed, open("/sap/bc/webdynpro/sap/ztest_list"))).toBeUndefined();
    expect(listRefusal(allowed, open("/sap/bc/webdynpro/zns/ztest_order"))).toContain("not in SAP_ALLOW_TCODES");
  });

  test("in a launchpad tab: judged and opened as the launchpad's Shell-startWDA, with its configuration", async () => {
    const w = world([]);
    const a = await w.driver.assess(normalizeAction({ do: "open", app: "https://flp.test/sap/bc/webdynpro/zns/ztest_order?sap-client=100&sap-wd-configid=ztest_cfg" }));
    expect(a).toMatchObject({ risk: "navigate", app: "#Shell-startWDA?sap-ui2-wd-app-id=/ZNS/ZTEST_ORDER&sap-ui2-wd-conf-id=ZTEST_CFG" });
    // The lists see the application the launchpad starts.
    const v = decide(policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "/ZNS/ZTEST_ORDER" }), normalizeAction({ do: "open", app: "/sap/bc/webdynpro/zns/ztest_order" }), a);
    expect(v).toEqual({ run: false, refused: expect.stringContaining("/ZNS/ZTEST_ORDER is blocked") });
    expect(await w.driver.act(normalizeAction({ do: "open", app: "/sap/bc/webdynpro/sap/ztest_list" }))).toStartWith("open #Shell-startWDA?sap-ui2-wd-app-id=ZTEST_LIST; idle");
    expect(w.opened).toEqual(["#Shell-startWDA?sap-ui2-wd-app-id=ZTEST_LIST"]);
  });

  test('in a launchpad tab: "config" opens that configuration, as in a Web Dynpro tab; named twice or without an address, refused', async () => {
    const w = world([]);
    const action = normalizeAction({ do: "open", app: "/sap/bc/webdynpro/sap/s_epm_fpm_po", config: "my_cfg" });
    const a = await w.driver.assess(action);
    expect(a).toMatchObject({ risk: "navigate", app: "#Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO&sap-ui2-wd-conf-id=MY_CFG" });
    // Acted as judged (the server acts with asJudged's action), and acted on directly: that configuration opens.
    expect(await w.driver.act(asJudged(action, a))).toStartWith("open #Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO&sap-ui2-wd-conf-id=MY_CFG");
    expect(await w.driver.act(action)).toStartWith("open #Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO&sap-ui2-wd-conf-id=MY_CFG");
    expect(w.opened).toEqual(["#Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO&sap-ui2-wd-conf-id=MY_CFG", "#Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO&sap-ui2-wd-conf-id=MY_CFG"]);
    const refused: [Record<string, unknown>, string][] = [
      [{ app: "/sap/bc/webdynpro/sap/s_epm_fpm_po?sap-wd-configid=other_cfg", config: "my_cfg" }, 'the address names configuration OTHER_CFG, and "config" MY_CFG'],
      [{ app: "#PurchaseOrder-manage", config: "my_cfg" }, 'open\'s "config" is a Web Dynpro app\'s configuration'],
      [{ app: "#Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO", config: "my_cfg" }, 'open\'s "config" is a Web Dynpro app\'s configuration'],
    ];
    for (const [x, why] of refused) {
      const v = world([]);
      expect(await v.driver.assess(normalizeAction({ do: "open", ...x })).catch((e: Error) => e.message)).toContain(why);
      expect(await v.driver.act(normalizeAction({ do: "open", ...x })).catch((e: Error) => e.message)).toContain(why);
      expect(v.opened).toEqual([]);
    }
  });

  test("in a launchpad tab: another host, another client, parameters, a key or a launchpad that cannot start it are refused, and nothing opens", async () => {
    const cases: [string, Record<string, unknown>, string, Parameters<typeof world>[1]?][] = [
      ["other host", { app: "https://other.test/sap/bc/webdynpro/sap/ztest_list" }, "that address is on https://other.test, and this tab on https://flp.test"],
      ["other client", { app: "/sap/bc/webdynpro/sap/ztest_list?sap-client=200" }, "that address is for client 200, and this tab is logged on to client 100"],
      ["other client, key in capitals", { app: "/sap/bc/webdynpro/sap/ztest_list?SAP-CLIENT=200" }, "that address is for client 200, and this tab is logged on to client 100"],
      ["parameters", { app: "/sap/bc/webdynpro/sap/ztest_list?ORDER=4711" }, "open passes no parameters of an address (ORDER)"],
      ["key", { app: "/sap/bc/webdynpro/sap/ztest_list", key: "4711" }, "a Web Dynpro app opens at its first screen"],
      ["no Shell-startWDA", { app: "/sap/bc/webdynpro/sap/ztest_list" }, "this launchpad cannot start Web Dynpro apps (#Shell-startWDA)", { apps: { ok: false, apps: [] } }],
    ];
    for (const [name, a, why, o] of cases) {
      const w = world([], o);
      const err = await w.driver.assess(normalizeAction({ do: "open", ...a })).catch((e: Error) => e.message);
      expect([name, err]).toEqual([name, expect.stringContaining(why)]);
      const err2 = await w.driver.act(normalizeAction({ do: "open", ...a })).catch((e: Error) => e.message);
      expect([name, err2]).toEqual([name, expect.stringContaining(why)]);
      expect(w.opened).toEqual([]);
    }
  });

  test("in a Web Dynpro tab: the address is opened as the application's name; parameters are refused", () => {
    const a = assessWda(normalizeAction({ do: "open", app: "/sap/bc/webdynpro/zns/ztest_order?sap-wd-configid=ztest_cfg" }), undefined);
    expect(a).toMatchObject({ risk: "navigate", reason: "open /ZNS/ZTEST_ORDER at its first screen" });
    expect(() => assessWda(normalizeAction({ do: "open", app: "/sap/bc/webdynpro/zns/ztest_order?ORDER=1" }), undefined)).toThrow("open passes no parameters of an address (ORDER)");
  });
});

describe("F15: in a Web Dynpro tab, open refuses an address of another host or client before the tab moves", () => {
  /** A Web Dynpro tab on https://flp.test, client 100: goto is recorded, then stops the open (its first screen is another test's). */
  function wdaTab(url = "https://flp.test/sap/bc/webdynpro/sap/ztest_list?sap-client=100") {
    const gone: string[] = [];
    const frame: Record<string, unknown> = {
      evaluate: async (fn: { name?: string }) => (fn.name === "extractWdaFacts" ? { wda: true, app: "ZTEST_LIST", config: "", title: "Test List", language: "EN", client: "100" } : undefined),
      parentFrame: () => null,
    };
    const page = {
      url: () => url,
      mainFrame: () => frame,
      isClosed: () => false,
      on: () => page,
      goto: async (to: string) => {
        gone.push(to);
        throw new Error("stop after goto");
      },
    };
    frame.page = () => page;
    const info: SessionInfo = { id: "chrome:wda", surface: "webdynpro", where: "Test List", client: "100", transaction: "ZTEST_LIST" };
    return { driver: new WebDynproDriver(info, page as unknown as Page, {} as never), gone };
  }

  test("another host and another client are refused, and the tab is not moved; the same host and client open", async () => {
    const refused: [string, string][] = [
      ["https://other.test/sap/bc/webdynpro/sap/ztest_order", "that address is on https://other.test, and this tab on https://flp.test; nothing was opened."],
      ["/sap/bc/webdynpro/sap/ztest_order?sap-client=200", "that address is for client 200, and this tab is logged on to client 100; nothing was opened."],
      ["https://flp.test/sap/bc/webdynpro/sap/ztest_order?SAP-CLIENT=200", "that address is for client 200, and this tab is logged on to client 100; nothing was opened."],
    ];
    for (const [app, why] of refused) {
      const t = wdaTab();
      expect([app, await t.driver.act(normalizeAction({ do: "open", app })).catch((e: Error) => e.message)]).toEqual([app, expect.stringContaining(why)]);
      expect(t.gone).toEqual([]);
    }
    const t = wdaTab();
    expect(await t.driver.act(normalizeAction({ do: "open", app: "https://flp.test/sap/bc/webdynpro/sap/ztest_order?sap-client=100" })).catch((e: Error) => e.message)).toBe("stop after goto");
    expect(t.gone).toEqual(["https://flp.test/sap/bc/webdynpro/sap/ztest_order?sap-client=100&sap-language=EN"]);
  });
});

// ---- In Chromium: a synthetic launchpad whose shell starts a Web Dynpro frame for Shell-startWDA, as SAP's does; the
// frame is one of the made-up Web Dynpro pages (test/helpers/webdynpro-fixtures.ts), read by the Web Dynpro reader.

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
