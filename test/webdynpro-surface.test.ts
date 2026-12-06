/**
 * The Web Dynpro surface (SAP-61 stage 1) in a real Chrome, against made-up Web Dynpro pages
 * (test/webdynpro-fixtures.ts): discovery, the session's facts, the skeleton view, and the judge.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/webdynpro-surface.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrowserContext, chromium, type Page } from "playwright-core";
import { disconnectChrome } from "../src/browser/chrome.js";
import { readSigns } from "../src/browser/classify.js";
import { readOf } from "../src/cli/route.js";
import { normalizeAction } from "../src/core/action.js";
import { decide, policyFromEnv } from "../src/core/guard.js";
import type { Surface } from "../src/core/types.js";
import { LOGON_REFUSAL } from "../src/core/words.js";
import { webdynproSurface } from "../src/webdynpro/index.js";
import { webguiSurface } from "../src/webgui/index.js";
import { WDA_ECC_MIN, WDA_LOGON, WDA_LOGON_QUERY, WDA_MIN, WDA_POPUP } from "./webdynpro-fixtures.js";

const exe = process.env.SAP_TEST_CHROME;

describe.skipIf(!exe)("Web Dynpro tabs in a real Chrome", () => {
  let dir = "";
  let context: BrowserContext;
  let server: ReturnType<typeof Bun.serve>;
  let surface: Surface;
  let base = "";
  let cdp = "";
  const pages: Record<string, string> = {
    "/sap/bc/webdynpro/ztest/order": WDA_MIN,
    "/sap/bc/webdynpro/ztest/popup": WDA_POPUP,
    "/sap/bc/webdynpro/ztest/logon": WDA_LOGON,
    "/sap/bc/webdynpro/ztest/query": WDA_LOGON_QUERY,
    "/portal/alias/order": WDA_ECC_MIN,
  };

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) => {
        const path = new URL(req.url).pathname;
        const html = pages[path] ?? "<!doctype html><title>Not SAP</title>";
        // SAP's session cookie names the system and client (webgui/screen.ts cookieIdentity); a logon page sets none.
        const headers: Record<string, string> = { "content-type": "text/html" };
        if (html !== WDA_LOGON) headers["set-cookie"] = "SAP_SESSIONID_ZTS_100=abc; Path=/";
        return new Response(html, { headers });
      },
    });
    base = `http://127.0.0.1:${server.port}`;
    dir = await mkdtemp(join(tmpdir(), "sap-wda-"));
    context = await chromium.launchPersistentContext(dir, { executablePath: exe!, headless: true, args: ["--remote-debugging-port=0", "--no-sandbox"] });
    const [port] = (await readFile(join(dir, "DevToolsActivePort"), "utf8")).split("\n");
    cdp = `http://127.0.0.1:${port}`;
    surface = webdynproSurface({ SAP_CHROME_CDP: cdp });
  });
  afterAll(async () => {
    await disconnectChrome();
    await context?.close();
    server?.stop(true);
    await rm(dir, { recursive: true, force: true });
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

  test("a Web Dynpro tab is listed as webdynpro, with its app, title, system and client", async () => {
    const p = await tab("/sap/bc/webdynpro/ztest/order");
    try {
      expect(await p.evaluate(readSigns)).toEqual({ webgui: false, webdynpro: true, ui5: false, ushell: false });
      const found = await listed("/ztest/order");
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ surface: "webdynpro", system: "ZTS", client: "100", transaction: "/ZTEST/ORDER", title: "Display Test Order 4711", where: "Chrome tab 'Display Test Order 4711'" });
      const d = await surface.open(found[0]!);
      expect(await d.valid?.()).toBe(true);
      expect(await d.refresh()).toMatchObject({ transaction: "/ZTEST/ORDER", title: "Display Test Order 4711" });
      const view = await d.look({ compact: true });
      expect(view.split("\n").slice(0, 2)).toEqual(['WEBDYNPRO /ZTEST/ORDER  CONFIG /ZTEST/ORDER_CFG  SYSTEM ZTS (100)', 'WINDOW main  "Display Test Order 4711"']);
      expect(view).toContain("NOTE Web Dynpro screens are not read yet");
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
      expect(view).toContain('WINDOW main  "Display Test Order 4711"\nWINDOW popup1  "Search: Carrier"');
    } finally {
      await p.close();
    }
  });

  test("with writes off, nothing but a focus key runs; with writes on, only keys can", async () => {
    const p = await tab("/sap/bc/webdynpro/ztest/order");
    try {
      const found = (await listed("/ztest/order"))[0]!;
      const d = await surface.open(found);
      const off = policyFromEnv({ SAP_WRITE: "off" });
      for (const raw of [{ do: "press", id: "WD02" }, { do: "set", id: "x", value: "1" }, { do: "key", key: "Enter" }, { do: "key", key: "Escape" }, { do: "okcode", value: "/nVA03" }, { do: "select", id: "x" }]) {
        const action = normalizeAction(raw);
        const a = await d.assess(action);
        expect([raw, a.risk, decide(off, action, a).run]).toEqual([raw, "commit", false]);
        expect(a.reason).toContain("so what it does is unknown");
      }
      const tabKey = normalizeAction({ do: "key", key: "Tab" });
      expect((await d.assess(tabKey)).risk).toBe("read");
      expect(await d.act(tabKey)).toStartWith("key Tab");
      await expect(d.act(normalizeAction({ do: "press", id: "WD02" }))).rejects.toThrow('"press" is not available in Web Dynpro apps yet');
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
      await expect(d.assess(normalizeAction({ do: "key", key: "Tab" }))).rejects.toThrow(LOGON_REFUSAL);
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
      await expect(d.act(normalizeAction({ do: "key", key: "Enter" }))).rejects.toThrow(LOGON_REFUSAL);
    } finally {
      await p.close();
    }
  });
});
