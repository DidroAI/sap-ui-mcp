/**
 * The Web Dynpro surface (SAP-61 stage 1) in a real Chrome, against made-up Web Dynpro pages
 * (test/helpers/webdynpro-fixtures.ts): discovery, the session's facts, the view, and the judge; radio buttons. Without
 * Chrome: a tab's system and client from its page, address and cookies (#183), and `open` with an application's name
 * written with one slash (SAP-160).
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webdynpro/surface.test.ts
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { disconnectChrome } from "../../../src/surfaces/browser/chrome.js";
import { readSigns } from "../../../src/surfaces/browser/classify.js";
import { readOf } from "../../../src/cli/route.js";
import { normalizeAction, oneSlashName, transactionOf, writtenWdaNameOf } from "../../../src/guard/action.js";
import { decide, policyFromEnv, tcodeOf } from "../../../src/guard/guard.js";
import { Registry } from "../../../src/session/registry.js";
import type { Action, Assessment, Surface, SurfaceName } from "../../../src/core/types.js";
import { LOGON_REFUSAL } from "../../../src/guard/words.js";
import { createServer } from "../../../src/mcp/server.js";
import { identityOf, webdynproActInFrame, webdynproAssessInFrame, webdynproLookInFrame } from "../../../src/surfaces/webdynpro/driver.js";
import { extractWdaFacts } from "../../../src/surfaces/webdynpro/facts.js";
import { webdynproSurface } from "../../../src/surfaces/webdynpro/index.js";
import { webguiSurface } from "../../../src/surfaces/webgui/index.js";
import { cookieIdentity } from "../../../src/surfaces/webgui/screen.js";
import { devToolsActivePort } from "../../helpers/devtools-port.js";
import { type FakeSession, FakeSurface } from "../../helpers/fakes.js";
import { rejected } from "../../helpers/shared-chrome.js";
import { FAKE_LS, WDA_CONFIRM, WDA_ECC_MIN, WDA_LOGON, WDA_LOGON_QUERY, WDA_MIN, WDA_OVP_VIEW, WDA_POPUP, wdaOvp } from "../../helpers/webdynpro-fixtures.js";
import { sessionLine } from "../../../src/mcp/texts.js";

const exe = process.env.SAP_TEST_CHROME;
// Chrome starts in a hook: bun's limit for each test and hook of this file.
setDefaultTimeout(30_000);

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
        // SAP's session cookie names the system and client (surfaces/webgui/screen.ts cookieIdentity); a logon page sets none.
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

// A cell of the coverage matrix (docs/reference/coverage.md) that had no test on Web Dynpro: radio buttons. A made-up
// page in the shape Web Dynpro ABAP draws (role="radio", a stable id) with the fake Lightspeed of
// test/helpers/webdynpro-fixtures.ts, in a real Chrome.
describe.skipIf(!exe)("Web Dynpro radio buttons in a real Chrome", () => {
  const off = policyFromEnv({ SAP_WRITE: "off" });

  const V = "ztest_order.main:v_settings";
  const sid = (s: string) => `data-cust-sid${`${V}.${s}`.replace(/\//g, "&#x2f;").replace(/:/g, "&#x3a;")}=""`;

  /** A settings form: a group of two radio buttons (Gross chosen), and Save. */
  const PAGE = `<!doctype html><html lang="en"><head><title>Display Test Order 4711</title></head><body>
<input id="fesrAppName" ct="I" type="hidden" value="ZTEST_ORDER~ZTEST_ORDER">
<div id="WD01" ct="PHM" lsdata='{"1":"Display Test Order 4711"}'>Display Test Order 4711</div>
<div id="WD10" ct="RBG" role="radiogroup">
  <span ${sid("rb_gross")} id="WD11" ct="RB" lsdata='{}' role="radio" aria-checked="true" tabindex="0">Gross</span>
  <span ${sid("rb_net")} id="WD12" ct="RB" lsdata='{}' role="radio" aria-checked="false" tabindex="-1">Net</span>
</div>
<div ${sid("btn_save")} id="WD20" ct="B" lsdata='{"0":"Save","2":"EMPHASIZED"}' role="button">Save</div>
<div id="ur-loading" ct="LA" style="display:none"></div>
${FAKE_LS}
</body></html>`;

  let browser: Browser;
  let server: ReturnType<typeof Bun.serve>;
  let page: Page;
  let base = "";

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        if (new URL(req.url).pathname === "/wd-post") {
          await Bun.sleep(50);
          return new Response("ok");
        }
        return new Response(PAGE, { headers: { "content-type": "text/html" } });
      },
    });
    base = `http://127.0.0.1:${server.port}`;
    browser = await chromium.launch({ executablePath: exe!, headless: true, args: ["--no-sandbox"] });
  });
  afterAll(async () => {
    await browser?.close();
    server?.stop(true);
  });
  beforeEach(async () => {
    await page?.close();
    page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.goto(`${base}/sap/bc/webdynpro/ztest/order?sap-client=100`);
  });

  const events = (): Promise<{ type: string; dom: string; sid: string }[]> => page.evaluate(() => (window as unknown as { __events: { type: string; dom: string; sid: string }[] }).__events);

  test("the view says which radio button is chosen", async () => {
    const view = (await webdynproLookInFrame(page.mainFrame(), { compact: true })) ?? "";
    expect(view).toContain("rb_gross  radio  [x] Gross");
    expect(view).toContain("rb_net  radio  [ ] Net");
  });

  test("select on a radio button clicks that button, by its stable id", async () => {
    expect(await webdynproActInFrame(page.mainFrame(), normalizeAction({ do: "select", id: "rb_net" }))).toBe('select "Net"; idle');
    expect((await events()).filter((e) => e.type === "click")).toEqual([expect.objectContaining({ dom: "WD12", sid: `${V}.rb_net` })]);
  });

  test("the guard both ways: choosing a radio button runs with writes off, Save does not", async () => {
    const judge = async (raw: Record<string, unknown>) => {
      const action = normalizeAction(raw);
      const a = await webdynproAssessInFrame(page.mainFrame(), action);
      return [a.risk, decide(off, action, a).run];
    };
    expect(await judge({ do: "select", id: "rb_net" })).toEqual(["navigate", true]);
    expect(await judge({ do: "press", id: "btn_save" })).toEqual(["commit", false]);
  });
});

// GitHub #183: the system of a Web Dynpro tab from its own page (sap-contextid in its form's action), the client from
// its address, and SAP's session cookies only where the page does not tell. Made-up values only.
describe("a Web Dynpro tab's system and client, without Chrome (GitHub #183)", () => {
  const ORIGIN = "https://vhcala4hci.example.test:44300";
  const HREF = `${ORIGIN}/sap/bc/webdynpro/sap/z_test?sap-client=110&sap-language=EN`;
  const OPAQUE = "MADEUP0123456789opaque";
  const ctx = (instance: string, kind = "SID") => encodeURIComponent(`${kind}:ANON:${instance}:${OPAQUE}`);
  const action = (id: string, base = "") => `${base}/sap/bc/webdynpro/sap/z_test?sap-contextid=${id}&sap-client=110`;

  type Form = { id?: string; action: string };
  const g = globalThis as unknown as Record<string, unknown>;
  const saved = { document: g.document, location: g.location, getComputedStyle: g.getComputedStyle };
  afterEach(() => {
    g.document = saved.document;
    g.location = saved.location;
    g.getComputedStyle = saved.getComputedStyle;
  });

  /** extractWdaFacts on a page with these forms (and a logon form when `logon`). */
  function factsOf(forms: Form[], logon = false) {
    const password = { getBoundingClientRect: () => ({ width: 10, height: 10 }) };
    g.location = { href: HREF, origin: ORIGIN };
    g.document = {
      forms: forms.map((f) => ({ id: f.id ?? "", getAttribute: (n: string) => (n === "action" ? f.action : null) })),
      querySelector: (sel: string) => (logon && sel.includes("#sap-user") ? {} : null),
      querySelectorAll: (sel: string) => (logon && sel.includes("password") ? [password] : []),
      getElementById: () => null,
      documentElement: { lang: "en" },
      title: "Test",
    };
    g.getComputedStyle = () => ({ visibility: "visible", display: "block" });
    return extractWdaFacts();
  }

  describe("the system a Web Dynpro page names in sap-contextid", () => {
    test("the SID at the end of the instance name, whatever the host holds", () => {
      expect(factsOf([{ id: "sap.client.SsrClient.form", action: action(ctx("vhcala4hci_DEV_00")) }]).system).toBe("DEV");
      expect(factsOf([{ action: action(ctx("my_app_host_01_DEV_12")) }]).system).toBe("DEV");
      expect(factsOf([{ action: action(encodeURIComponent(ctx("vhcala4hci_DEV_00"))) }]).system).toBe("DEV");
      expect(factsOf([{ action: action(ctx("vhcala4hci_DEV_00"), ORIGIN) }]).system).toBe("DEV");
    });

    test("never the session part", () => {
      expect(JSON.stringify(factsOf([{ action: action(ctx("vhcala4hci_DEV_00")) }]))).not.toContain(OPAQUE);
    });

    test("SAP's form first; nothing when the forms disagree", () => {
      const ssr = { id: "sap.client.SsrClient.form", action: action(ctx("vhcala4hci_DEV_00")) };
      expect(factsOf([{ action: action(ctx("vhcala4hci_QAS_00")) }, ssr]).system).toBe("DEV");
      expect(factsOf([{ action: action(ctx("vhcala4hci_QAS_00")) }, { action: action(ctx("vhcala4hci_DEV_00")) }]).system).toBe("");
      expect(factsOf([{ action: action(ctx("vhcala4hci_DEV_00")) }, { action: action("%E0%A4%A") }]).system).toBe("");
    });

    test("nothing when the page does not tell", () => {
      expect(factsOf([]).system).toBe("");
      expect(factsOf([{ action: "/sap/bc/webdynpro/sap/z_test?sap-client=110" }]).system).toBe("");
      expect(factsOf([{ action: action(ctx("vhcala4hci")) }]).system).toBe("");
      expect(factsOf([{ action: action(ctx("vhcala4hci_DEV_0")) }]).system).toBe("");
      expect(factsOf([{ action: action(ctx("vhcala4hci_DEV_00", "XYZ")) }]).system).toBe("");
      expect(factsOf([{ action: action(ctx("vhcala4hci_DEV_00"), "https://other.example.test") }]).system).toBe("");
      // A logon page belongs to no session yet.
      expect(factsOf([{ action: action(ctx("vhcala4hci_DEV_00")) }], true)).toMatchObject({ logon: true, system: "" });
    });
  });

  describe("a Web Dynpro tab's system and client: page, address, cookies", () => {
    const c = (...ids: string[]) => ids.map((id) => ({ system: id.slice(0, 3), client: id.slice(4) }));
    test("the page's system and the address's client, with two logons of one host (#183)", () => {
      expect(identityOf({ system: "DEV", client: "110" }, c("DEV/100", "DEV/110"))).toEqual({ system: "DEV", client: "110" });
      // ECC and S/4 on one host, one client: only the page tells.
      expect(identityOf({ system: "DEV", client: "100" }, c("DEV/100", "QAS/100"))).toEqual({ system: "DEV", client: "100" });
      expect(identityOf({ system: "DEV", client: "110" }, [])).toEqual({ system: "DEV", client: "110" });
    });
    test("page, address and cookies disagree: the system is unknown", () => {
      expect(identityOf({ system: "DEV", client: "100" }, c("QAS/100"))).toEqual({ client: "100" });
      expect(identityOf({ system: "DEV", client: "" }, c("QAS/100", "QAS/110"))).toEqual({});
      // The address names 110, the host's only logon is DEV/100: the tab may well run in 100 (review of #183).
      expect(identityOf({ system: "DEV", client: "110" }, c("DEV/100"))).toEqual({ client: "110" });
      expect(identityOf({ system: "DEV", client: "110" }, c("DEV/100", "QAS/110"))).toEqual({ client: "110" });
    });
    test("no client in the address: a client only from the host's one logon, of the page's system", () => {
      expect(identityOf({ system: "DEV", client: "" }, c("DEV/110"))).toEqual({ system: "DEV", client: "110" });
      // A logon that sets no cookie (another service) must not borrow another logon's client.
      expect(identityOf({ system: "DEV", client: "" }, c("DEV/110", "QAS/100"))).toEqual({ system: "DEV" });
      expect(identityOf({ system: "DEV", client: "" }, c("DEV/100", "DEV/110"))).toEqual({ system: "DEV" });
    });
    test("the page names none: the one cookie of the address's client", () => {
      expect(identityOf({ system: "", client: "110" }, c("DEV/100", "DEV/110"))).toEqual({ system: "DEV", client: "110" });
      expect(identityOf({ system: "", client: "110" }, c("DEV/100"))).toEqual({ client: "110" });
      expect(identityOf({ system: "", client: "" }, c("DEV/100", "DEV/110"))).toEqual({});
      expect(identityOf({ system: "", client: "" }, c("DEV/100"))).toEqual({ system: "DEV", client: "100" });
      expect(identityOf({ system: "", client: "100" }, c("DEV/100", "QAS/100"))).toEqual({ client: "100" });
    });
  });

  test("SAP's session cookie: the address's sap-client picks among a host's logons (#183)", async () => {
    const page = (names: string[]) => ({ context: () => ({ cookies: async () => names.map((name) => ({ name, value: "x" })) }) }) as never;
    const both = page(["SAP_SESSIONID_DEV_100", "SAP_SESSIONID_DEV_110", "sap-usercontext"]);
    expect(await cookieIdentity(both, `${ORIGIN}/sap/bc/gui/sap/its/webgui?SAP-CLIENT=110`)).toEqual({ system: "DEV", client: "110" });
    expect(await cookieIdentity(both, `${ORIGIN}/sap/bc/gui/sap/its/webgui`)).toEqual({});
    expect(await cookieIdentity(page(["SAP_SESSIONID_DEV_100", "SAP_SESSIONID_QAS_100"]), `${ORIGIN}/x?sap-client=100`)).toEqual({});
  });
});

// The Web Dynpro residue of SAP-139 (SAP-160), from the field tests of 2026-12-15 and 2026-12-16:
// - {"do":"open","app":"/S_EPM_FPM_PO"}: a name with one slash and no namespace, taken as an address and refused;
// - Web GUI's E status for a code that is no transaction, in the live wording ("E: Transaction XX does not exist",
//   Web GUI on ECC and S/4, bench transcripts 2026-12-04..12-14).
describe('an application\'s name with one slash: "/S_EPM_FPM_PO" (SAP-160)', () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
  });

  const navigate = (a: Action): Assessment => ({ risk: "navigate", reason: a.do });

  async function setup(surfaceName: SurfaceName, transaction: string, session: Partial<FakeSession> = {}, env: Record<string, string> = {}) {
    const surface = new FakeSurface(surfaceName);
    surface.add({ id: "s1", system: "S4H", client: "300", transaction }, { assess: navigate, ...session });
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", ...env }), surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    closers.push(() => client.close());
    const call = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    const assessed = () => surface.log.filter((l) => l.op === "assess").map((l) => l.action);
    return { surface, call, assessed };
  }

  test("is the name, for open and for the lists", () => {
    expect(oneSlashName(" /S_EPM_FPM_PO ")).toBe("S_EPM_FPM_PO");
    expect(normalizeAction({ do: "open", app: "/S_EPM_FPM_PO" })).toMatchObject({ do: "open", app: "S_EPM_FPM_PO" });
    expect(writtenWdaNameOf(oneSlashName("/S_EPM_FPM_PO"))).toBe("S_EPM_FPM_PO");
    expect(tcodeOf(normalizeAction({ do: "open", app: "/S_EPM_FPM_PO" }))).toBe("S_EPM_FPM_PO");
    // A report transaction written so is its transaction code.
    expect(transactionOf(oneSlashName("/S_ALR_87012326"))).toBe("S_ALR_87012326");
  });
  test("anything else as written: commands, namespaces, addresses, intents, words without _", () => {
    for (const app of ["/nVA03", "/NS_EPM_FPM_PO", "/oS_ALR_87012326", "/i", "/n", "/SCMTMS/FRE_ORDER", "/sap/bc/webdynpro/sap/s_epm_fpm_po", "#Shell-startWDA?sap-ui2-wd-app-id=S_EPM_FPM_PO", "/MMBE", "/S EPM", "S_EPM_FPM_PO"])
      expect([app, oneSlashName(app)]).toEqual([app, app.trim()]);
  });
  test("the lists judge the name both ways: blocked when listed, allowed when allowed", () => {
    const open = normalizeAction({ do: "open", app: "/S_EPM_FPM_PO" });
    const ok: Assessment = { risk: "navigate", reason: "open" };
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "S_EPM_FPM_PO" }), open, ok, false, "fiori").run).toBe(false);
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_TCODES: "VA03" }), open, ok, false, "fiori").run).toBe(false);
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_TCODES: "S_EPM_FPM_PO" }), open, ok, false, "fiori").run).toBe(true);
  });
  test("a Fiori tab: the open is judged and run with the name, never the slash", async () => {
    for (const args of [{ do: "open", app: "/S_EPM_FPM_PO" }, { actions: [{ do: "open", app: "/S_EPM_FPM_PO" }] }]) {
      const { surface, assessed } = await setup("fiori", "Shell-home").then(async (s) => ({ ...s, r: await s.call(args) }));
      expect(surface.acts()).toEqual([{ do: "open", app: "S_EPM_FPM_PO" }] as Action[]);
      expect(assessed()).toEqual(surface.acts());
    }
  });
  test("a blocked name is refused with the slash too, and nothing runs", async () => {
    const { surface, call } = await setup("fiori", "Shell-home", {}, { SAP_BLOCK_TCODES: "S_EPM_FPM_PO" });
    const r = await call({ do: "open", app: "/S_EPM_FPM_PO" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("S_EPM_FPM_PO");
    expect(surface.acts()).toEqual([]);
  });
  test("Web GUI: the okcode of the name, then the application when SAP says (live wording) it is no transaction", async () => {
    const { surface, call } = await setup("webgui", "SMEN", { onAct: (a, s) => void (a.do === "okcode" && (s.view = "SCREEN SMEN\nsbar  status  E: Transaction S_EPM_FPM_PO does not exist")) });
    const r = await call({ app: "/S_EPM_FPM_PO" });
    expect(r.error).toBe(false);
    expect(r.text).toStartWith('okcode /nS_EPM_FPM_PO: SAP answered "Transaction S_EPM_FPM_PO does not exist"; S_EPM_FPM_PO is opened as a Web Dynpro application.');
    expect(surface.acts()).toEqual([{ do: "okcode", value: "/nS_EPM_FPM_PO" }, { do: "open", app: "/sap/bc/webdynpro/sap/s_epm_fpm_po" }] as Action[]);
  });
});
