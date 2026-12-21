/**
 * The Web Dynpro surface (SAP-61 stage 1) in a real Chrome, against made-up Web Dynpro pages
 * (test/helpers/webdynpro-fixtures.ts): discovery, the session's facts, the view, and the judge.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/webdynpro/surface.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrowserContext, chromium, type Page } from "playwright-core";
import { disconnectChrome } from "../../src/browser/chrome.js";
import { readSigns } from "../../src/browser/classify.js";
import { readOf } from "../../src/cli/route.js";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { Registry } from "../../src/core/registry.js";
import type { Surface } from "../../src/core/types.js";
import { LOGON_REFUSAL } from "../../src/core/words.js";
import { sessionLine } from "../../src/server.js";
import { webdynproSurface } from "../../src/webdynpro/index.js";
import { webguiSurface } from "../../src/webgui/index.js";
import { devToolsActivePort } from "../helpers/devtools-port.js";
import { rejected } from "../helpers/shared-chrome.js";
import { WDA_CONFIRM, WDA_ECC_MIN, WDA_LOGON, WDA_LOGON_QUERY, WDA_MIN, WDA_OVP_VIEW, WDA_POPUP, wdaOvp } from "../helpers/webdynpro-fixtures.js";

const exe = process.env.SAP_TEST_CHROME;

describe.skipIf(!exe)("Web Dynpro tabs in a real Chrome", () => {
  let dir = "";
  let context: BrowserContext;
  let server: ReturnType<typeof Bun.serve>;
  let surface: Surface;
  let base = "";
  let cdp = "";
  /** Every address the pages asked the server for. */
  const requested: string[] = [];
  const pages: Record<string, string> = {
    "/sap/bc/webdynpro/ztest/order": WDA_MIN,
    "/sap/bc/webdynpro/ztest/popup": WDA_POPUP,
    "/sap/bc/webdynpro/ztest/logon": WDA_LOGON,
    "/sap/bc/webdynpro/ztest/query": WDA_LOGON_QUERY,
    "/portal/alias/order": WDA_ECC_MIN,
    "/sap/bc/webdynpro/ztest/ovp": wdaOvp("s4"),
    "/sap/bc/webdynpro/ztest/confirm": WDA_CONFIRM,
    // GitHub #183: the page names its system in its form's action (made-up host and session part).
    "/sap/bc/webdynpro/zdev/book": WDA_MIN.replace(
      "<body>",
      `<body><form id="sap.client.SsrClient.form" method="post" action="/sap/bc/webdynpro/zdev/book?sap-contextid=${encodeURIComponent("SID:ANON:vhcala4hci_DEV_00:MADEUPSESSION0123")}"></form>`,
    ),
  };

  /** Why Chrome or the page server did not start: said by the first test, by its name (a failed hook is "(unnamed)"). */
  let setupError: unknown;
  beforeAll(async () => {
    try {
      await start();
    } catch (e) {
      setupError = e;
    }
  }, 60_000);
  async function start() {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) => {
        requested.push(req.url);
        const path = new URL(req.url).pathname;
        const html = pages[path] ?? "<!doctype html><title>Not SAP</title>";
        // SAP's session cookie names the system and client (webgui/screen.ts cookieIdentity); a logon page sets none.
        const headers: Record<string, string> = { "content-type": "text/html" };
        const out = new Headers(headers);
        if (html !== WDA_LOGON) out.append("set-cookie", "SAP_SESSIONID_ZTS_100=abc; Path=/");
        // Two clients of one system logged on at one host (#183), and another system's 110 there too: the cookies cannot
        // tell this tab's system. The path keeps them from the other tests' tabs.
        if (path.startsWith("/sap/bc/webdynpro/zdev/")) for (const c of ["DEV_100", "DEV_110", "QAS_110"]) out.append("set-cookie", `SAP_SESSIONID_${c}=abc; Path=/sap/bc/webdynpro/zdev`);
        return new Response(html, { headers: out });
      },
    });
    base = `http://127.0.0.1:${server.port}`;
    dir = await mkdtemp(join(tmpdir(), "sap-wda-"));
    context = await chromium.launchPersistentContext(dir, { executablePath: exe!, headless: true, args: ["--remote-debugging-port=0", "--no-sandbox"] });
    // Chrome writes its port a moment after the launch returns: waited for, not read at once.
    const { port } = await devToolsActivePort(dir);
    cdp = `http://127.0.0.1:${port}`;
    surface = webdynproSurface({ SAP_CHROME_CDP: cdp });
  }
  afterAll(async () => {
    await disconnectChrome();
    await context?.close();
    server?.stop(true);
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  /** The sessions listed for this path; a new tab can take a moment to reach the server's Chrome connection. */
  async function listed(path: string) {
    for (let i = 0; ; i++) {
      const found = (await surface.discover()).filter((s) => s.url?.endsWith(path));
      if (found.length || i >= 50) return found;
      await Bun.sleep(100);
    }
  }

  async function tab(path: string): Promise<Page> {
    const p = await context.newPage();
    await p.goto(`${base}${path}?sap-client=100&sap-language=EN`);
    return p;
  }

  test("Chrome starts with its DevTools port, and the page server answers", () => {
    if (setupError) throw setupError;
    expect(cdp).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  test("a Web Dynpro tab is listed as webdynpro, with its app, title, system and client", async () => {
    const p = await tab("/sap/bc/webdynpro/ztest/order");
    try {
      expect(await p.evaluate(readSigns)).toEqual({ webgui: false, webdynpro: true, ui5: false, ushell: false });
      const found = await listed("/ztest/order");
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ surface: "webdynpro", system: "ZTS", client: "100", transaction: "/ZTEST/ORDER", title: "Display Test Order 4711", where: "browser tab 'Display Test Order 4711'" });
      const d = await surface.open(found[0]!);
      expect(await d.valid?.()).toBe(true);
      expect(await d.refresh()).toMatchObject({ transaction: "/ZTEST/ORDER", title: "Display Test Order 4711" });
      const view = await d.look({ compact: true });
      expect(view.split("\n").slice(0, 2)).toEqual(['WEBDYNPRO /ZTEST/ORDER  CONFIG /ZTEST/ORDER_CFG  SYSTEM ZTS (100)', 'WINDOW main  "Display Test Order 4711"']);
      // The screen is read: its button, by its DOM id's stand-in (it has no stable id).
      expect(view).toContain("main/btn[0]  button  Edit");
      // Doctor reads it as a screen with its app and title.
      expect(readOf(view, found[0]!)).toEqual({ kind: "read", transaction: "/ZTEST/ORDER", title: "Display Test Order 4711" });
      // Web GUI does not list it.
      expect((await webguiSurface({ SAP_CHROME_CDP: cdp }).discover()).some((s) => s.id === found[0]!.id)).toBe(false);
    } finally {
      await p.close();
    }
  });

  test("by its signs where the address says nothing; older releases' lsdata and no FESR field: the app from nowhere, the title read", async () => {
    const p = await tab("/portal/alias/order");
    try {
      const found = (await listed("/portal/alias/order"))[0];
      expect(found).toMatchObject({ surface: "webdynpro", title: "Display Test Order 4711" });
      expect(found?.transaction).toBeUndefined();
    } finally {
      await p.close();
    }
  });

  test("a popup on top is a WINDOW of its own", async () => {
    const p = await tab("/sap/bc/webdynpro/ztest/popup");
    try {
      const found = (await listed("/ztest/popup"))[0]!;
      const view = await (await surface.open(found)).look({ compact: true });
      expect(view).toContain('WINDOW main  "Display Test Order 4711"\n  (1 more lines behind the popup: buttons, links, empty fields, tables; sap_look full=true shows them)\nWINDOW popup1  "Search: Carrier"');
    } finally {
      await p.close();
    }
  });

  test("with writes off, Edit and what is unknown are refused; ids that name no control are refused; with writes on, the action runs", async () => {
    const p = await tab("/sap/bc/webdynpro/ztest/order");
    try {
      const found = (await listed("/ztest/order"))[0]!;
      const d = await surface.open(found);
      const off = policyFromEnv({ SAP_WRITE: "off" });
      const rated: [Record<string, unknown>, string, boolean, string][] = [
        [{ do: "press", id: "main/btn[0]" }, "commit", false, 'button "Edit": opens the object for editing'],
        // The focus is on no control: what Enter lands on is not known.
        [{ do: "key", key: "Enter" }, "commit", false, "so what it does is unknown"],
        [{ do: "select", id: "main/btn[0]" }, "commit", false, "so what it does is unknown"],
        [{ do: "key", key: "Escape" }, "navigate", true, "closes the popup or list on top"],
        [{ do: "okcode", value: "/nVA03" }, "read", true, "does not work in a Web Dynpro app"],
      ];
      for (const [raw, risk, runs, why] of rated) {
        const action = normalizeAction(raw);
        const a = await d.assess(action);
        expect([raw, a.risk as string, decide(off, action, a).run]).toEqual([raw, risk, runs]);
        expect(a.reason).toContain(why);
      }
      expect(await rejected(d.act(normalizeAction({ do: "okcode", value: "/nVA03" })))).toThrow('"okcode" does not work in a Web Dynpro app');
      // The focus on Edit: Enter presses it.
      await p.focus("#WD02");
      expect(await d.assess(normalizeAction({ do: "key", key: "Enter" }))).toMatchObject({ risk: "commit", reason: 'key Enter presses button "Edit": opens the object for editing' });
      expect(await rejected(d.assess(normalizeAction({ do: "set", id: "x", value: "1" })))).toThrow('No control "x" on this screen');
      expect(await rejected(d.assess(normalizeAction({ do: "press", id: "WD02" })))).toThrow("Web Dynpro's id of one rendering");
      const tabKey = normalizeAction({ do: "key", key: "Tab" });
      expect((await d.assess(tabKey)).risk).toBe("read");
      expect(await d.act(tabKey)).toStartWith("key Tab");
      expect(await rejected(d.act(normalizeAction({ do: "press", id: "WD02" })))).toThrow("Web Dynpro's id of one rendering");
      expect(await d.act(normalizeAction({ do: "press", id: "main/btn[0]" }))).toBe('press "Edit"; idle');
    } finally {
      await p.close();
    }
  });

  test("the driver's look reads the screen; the judge rates what it shows by the rules, and with writes on Edit runs", async () => {
    const p = await tab("/sap/bc/webdynpro/ztest/ovp");
    try {
      const found = (await listed("/ztest/ovp"))[0]!;
      const d = await surface.open(found);
      expect((await d.look({ compact: true })).split("\n").slice(1)).toEqual(WDA_OVP_VIEW.slice(1));
      expect(await d.look({ compact: true, id: "ddlb_priority" })).toBe('ddlb_priority  dropdown  Priority = "Normal"  (edit)  3 options: High, Normal, Low');
      expect(await rejected(d.look({ compact: true, id: "fpm_ca_toolbar_element_id_9" }))).toThrow('No control "fpm_ca_toolbar_element_id_9" on this screen');
      const off = policyFromEnv({ SAP_WRITE: "off" });
      const rated: [Record<string, unknown>, string, boolean][] = [
        [{ do: "press", id: "fpm_ca_toolbar_element_id_2" }, "commit", false],
        [{ do: "press", id: "fpm_ca_toolbar_element_id_36" }, "commit", false],
        [{ do: "key", key: "Ctrl+C" }, "commit", false],
        [{ do: "press", id: "fpm_ca_toolbar_element_id_23" }, "navigate", true],
        [{ do: "press", id: "fpm_ca_header_toolbar_standard_function_help" }, "read", true],
        [{ do: "press", id: "fpm_ca_footer_toolbar_main_element_id_35" }, "navigate", true],
        [{ do: "set", id: "fgl2_20ac4711.1", value: "ZT01" }, "navigate", true],
        [{ do: "select", id: "panel_stack_1_col_1_row_1", value: "Items" }, "navigate", true],
      ];
      for (const [raw, risk, runs] of rated) {
        const action = normalizeAction(raw);
        const a = await d.assess(action);
        expect([raw, a.risk as string, decide(off, action, a).run]).toEqual([raw, risk, runs]);
      }
      // Save is greyed out: refused before it is judged, nothing is sent.
      expect(await rejected(d.assess(normalizeAction({ do: "press", id: "fpm_ca_footer_toolbar_main_element_id_1" })))).toThrow("is greyed out");
      expect(await d.act(normalizeAction({ do: "press", id: "fpm_ca_toolbar_element_id_2" }))).toBe('press "Edit"; idle');
    } finally {
      await p.close();
    }
  });

  test("a popup's buttons without stable ids are named by their place, and pressing one is refused with writes off", async () => {
    const p = await tab("/sap/bc/webdynpro/ztest/confirm");
    try {
      const found = (await listed("/ztest/confirm"))[0]!;
      const d = await surface.open(found);
      const view = await d.look({ compact: true });
      expect(view).toContain('WINDOW popup1  "Save Changes"\ntext_view  text  Do you want to save your changes?\npopup1/btn[0]  button  Yes  (accept)');
      const action = normalizeAction({ do: "press", id: "popup1/btn[0]" });
      const a = await d.assess(action);
      expect([a.risk, decide(policyFromEnv({ SAP_WRITE: "off" }), action, a).run]).toEqual(["commit", false]);
    } finally {
      await p.close();
    }
  });

  test("SAP's logon page at a Web Dynpro address: listed without a system, read as the logon, nothing acted on", async () => {
    await context.clearCookies();
    const p = await tab("/sap/bc/webdynpro/ztest/logon");
    try {
      const found = (await listed("/ztest/logon"))[0]!;
      expect(found).toMatchObject({ surface: "webdynpro", transaction: "/ZTEST/LOGON" });
      expect(found.system).toBeUndefined();
      const d = await surface.open(found);
      const view = await d.look({ compact: true });
      expect(view).toContain("NOTE this is the SAP logon page.");
      expect(readOf(view, found)).toEqual({ kind: "logon" });
      expect(await rejected(d.assess(normalizeAction({ do: "key", key: "Tab" })))).toThrow(LOGON_REFUSAL);
    } finally {
      await p.close();
    }
  });

  test("the question about the user's other logons is the logon's: nothing is acted on there", async () => {
    const p = await tab("/sap/bc/webdynpro/ztest/query");
    try {
      const found = (await listed("/ztest/query"))[0]!;
      const d = await surface.open(found);
      expect(await d.look({ compact: true })).toContain("NOTE this is the SAP logon page.");
      expect(await rejected(d.act(normalizeAction({ do: "key", key: "Enter" })))).toThrow(LOGON_REFUSAL);
    } finally {
      await p.close();
    }
  });

  test("open: an application at its first screen, on the tab's host, with its client and language; it runs with writes off", async () => {
    const p = await tab("/sap/bc/webdynpro/ztest/order");
    try {
      const found = (await listed("/ztest/order"))[0]!;
      const d = await surface.open(found);
      const a = normalizeAction({ do: "open", app: "/ztest/ovp", config: "/ZTEST/OVP_CFG" });
      const r = await d.assess(a);
      expect(r.risk).toBe("navigate");
      expect(decide(policyFromEnv({ SAP_WRITE: "off" }), a, r).run).toBe(true);
      requested.length = 0;
      expect(await d.act(a)).toBe('opened /ZTEST/ORDER "Display Test Order 4711"');
      expect(requested[0]).toBe(`${base}/sap/bc/webdynpro/ztest/ovp?sap-client=100&sap-language=EN&sap-wd-configid=%2FZTEST%2FOVP_CFG`);
      expect(new URL(p.url()).pathname).toBe("/sap/bc/webdynpro/ztest/ovp");
      expect((await d.refresh()).url).toBe(`${base}/sap/bc/webdynpro/ztest/ovp`);
      // Never an address: refused before anything is sent.
      requested.length = 0;
      expect(await rejected(d.assess(normalizeAction({ do: "open", app: "http://evil.example/x" })))).toThrow("open takes a Web Dynpro application by its name");
      expect(await rejected(d.act(normalizeAction({ do: "open", app: "/ZTEST/OVP?x=1" })))).toThrow("open takes a Web Dynpro application by its name");
      expect(requested).toEqual([]);
    } finally {
      await p.close();
    }
  });

  test("two clients of one system at one host: the tab is listed with the system its page names and the address's client (#183)", async () => {
    const p = await context.newPage();
    await p.goto(`${base}/sap/bc/webdynpro/zdev/book?sap-client=110&sap-language=EN`);
    try {
      const names = (await context.cookies(p.url())).map((c) => c.name);
      expect(names).toEqual(expect.arrayContaining(["SAP_SESSIONID_DEV_100", "SAP_SESSIONID_DEV_110", "SAP_SESSIONID_QAS_110"]));
      expect(await listed("/zdev/book")).toHaveLength(1);
      const { sessions } = await new Registry([surface], policyFromEnv({ SAP_ALLOW_SYSTEMS: "DEV/100,DEV/110" })).discover();
      const i = sessions.findIndex((s) => s.url?.endsWith("/zdev/book"));
      expect(i).toBeGreaterThanOrEqual(0);
      expect(sessionLine(sessions[i]!, i, false)).toMatch(/webdynpro DEV \(110\) /);
      expect(sessionLine(sessions[i]!, i, false)).not.toContain("MADEUPSESSION");
      // The other tests' system is not on the list: hidden, not taken for DEV.
      expect(sessions.every((s) => s.system === "DEV")).toBe(true);
      expect((await webdynproSurface({ SAP_CHROME_CDP: cdp }).discover()).find((s) => s.url?.endsWith("/zdev/book"))?.system).toBe("DEV");
    } finally {
      await p.close();
    }
  });
});
