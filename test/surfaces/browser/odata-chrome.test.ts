/**
 * The OData read inside a tab (src/surfaces/browser/odata.ts, SAP-49), in a real Chrome against a local made-up SAP: the request
 * is a GET with the tab's cookie and Accept as its only own header; no redirect is followed; a URL of another origin,
 * or a tab that moved to another origin, sends nothing; a request that takes too long is said. And the whole way, from
 * `connect` through the guard and the real Web GUI driver: a read reaches SAP as GETs, a refused request not at all.
 * Synthetic hosts only.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/browser/odata-chrome.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrowserContext, chromium, type Page } from "playwright-core";
import { disconnectChrome } from "../../../src/surfaces/browser/chrome.js";
import { odataGetInTab } from "../../../src/surfaces/browser/odata.js";
import { connect, Refused } from "../../../src/sdk/index.js";
import { webguiSurface } from "../../../src/surfaces/webgui/index.js";
import { devToolsActivePort } from "../../helpers/devtools-port.js";
import { V2_METADATA } from "../../helpers/odata-fixtures.js";
import { openTestPage } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;

/** Web GUI's header facts: system SBX, client 100. */
const WEBGUI_HEADER = ["SYSTEM:SBX", "CLIENT:100", "USER:TESTER"].map((e) => `<span id="sysInfoAreaMenuItemSAPITS_MBAR_${e.split(":")[0]}" lsdata="{13:'${e.split(":")[1]}'}"></span>`).join("");

/** What a made-up SAP saw: each request's method, path and headers. */
type Seen = { method: string; path: string; headers: Record<string, string>; body: string };

function sap() {
  const seen: Seen[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const u = new URL(req.url);
      // Chrome's own request for the tab's icon is no request of the read.
      if (u.pathname === "/favicon.ico") return new Response(null, { status: 404 });
      seen.push({ method: req.method, path: `${u.pathname}${u.search}`, headers: Object.fromEntries(req.headers), body: await req.text() });
      if (u.pathname === "/sap/bc/gui/sap/its/webgui") return new Response(`<html><body>${WEBGUI_HEADER}</body></html>`, { headers: { "content-type": "text/html", "set-cookie": "SAP_SESSIONID_SBX_100=tab-logon; Path=/" } });
      if (u.pathname === "/sap/opu/odata/sap/ZSALES_SRV/$metadata") return new Response(V2_METADATA, { headers: { "content-type": "application/xml" } });
      if (u.pathname === "/sap/opu/odata/sap/ZSALES_SRV/SalesOrders") return Response.json({ d: { results: [{ OrderId: "5000" }] } });
      if (u.pathname === "/sap/opu/odata/sap/ZSALES_SRV/Logon") return new Response(null, { status: 302, headers: { location: "/sap/bc/logon" } });
      // As SAP answers an expired logon: 401 with a Basic challenge, for which Chrome would hold the request for a password prompt.
      if (u.pathname === "/sap/opu/odata/sap/ZSALES_SRV/Expired") return new Response("<html>Logon</html>", { status: 401, headers: { "www-authenticate": 'Basic realm="SAP NetWeaver Application Server [SBX/100]"', "content-type": "text/html" } });
      if (u.pathname === "/sap/opu/odata/sap/ZSALES_SRV/Slow") return new Promise((r) => setTimeout(() => r(Response.json({ d: {} })), 2000));
      return new Response("not here", { status: 404 });
    },
  });
  return { seen, origin: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

describe.skipIf(!exe)("an OData read inside a real tab (SAP-49)", () => {
  let a: ReturnType<typeof sap>;
  let b: ReturnType<typeof sap>;
  let context: BrowserContext;
  let page: Page;
  beforeAll(async () => {
    a = sap();
    b = sap();
    ({ context, page } = await openTestPage());
  });
  afterAll(async () => {
    await context?.close();
    a?.stop();
    b?.stop();
  });
  const fresh = async (s: ReturnType<typeof sap>) => {
    await page.goto(`${s.origin}/sap/bc/gui/sap/its/webgui`);
    a.seen.length = 0;
    b.seen.length = 0;
  };

  test("a GET with the tab's logon cookie, Accept its only header of its own, no body", async () => {
    await fresh(a);
    const r = await odataGetInTab(page, `${a.origin}/sap/opu/odata/sap/ZSALES_SRV/SalesOrders?sap-client=100`, "json", 5000);
    expect(r).toMatchObject({ status: 200, type: expect.stringContaining("application/json"), body: '{"d":{"results":[{"OrderId":"5000"}]}}', cut: false });
    expect(a.seen.map((s) => [s.method, s.path, s.headers.cookie, s.headers.accept, s.body])).toEqual([["GET", "/sap/opu/odata/sap/ZSALES_SRV/SalesOrders?sap-client=100", "SAP_SESSIONID_SBX_100=tab-logon", "application/json", ""]]);
    const own = Object.keys(a.seen[0]?.headers ?? {}).filter((h) => h.startsWith("x-") || /method|override|csrf/i.test(h));
    expect(own).toEqual([]);
  });

  test("a redirect is not followed (SAP's logon page)", async () => {
    await fresh(a);
    expect(await odataGetInTab(page, `${a.origin}/sap/opu/odata/sap/ZSALES_SRV/Logon`, "json", 5000)).toEqual({ redirect: true });
    expect(a.seen.map((s) => s.path)).toEqual(["/sap/opu/odata/sap/ZSALES_SRV/Logon"]);
  });

  test("SAP's 401 with a Basic challenge (an expired logon) comes back at once, with no password prompt", async () => {
    await fresh(a);
    const t0 = Date.now();
    expect(await odataGetInTab(page, `${a.origin}/sap/opu/odata/sap/ZSALES_SRV/Expired?sap-client=100`, "json", 5000)).toMatchObject({ status: 401, body: "<html>Logon</html>" });
    expect(Date.now() - t0).toBeLessThan(1800);
    expect(a.seen.map((s) => [s.method, s.path, s.headers.authorization])).toEqual([["GET", "/sap/opu/odata/sap/ZSALES_SRV/Expired?sap-client=100", undefined]]);
    // The next read of the tab still goes out with its logon.
    expect(await odataGetInTab(page, `${a.origin}/sap/opu/odata/sap/ZSALES_SRV/SalesOrders`, "json", 5000)).toMatchObject({ status: 200 });
    expect(a.seen.at(-1)?.headers.cookie).toBe("SAP_SESSIONID_SBX_100=tab-logon");
  });

  test("a URL of another origin than the tab's sends nothing", async () => {
    await fresh(a);
    expect(await odataGetInTab(page, `${b.origin}/sap/opu/odata/sap/ZSALES_SRV/SalesOrders`, "json", 5000)).toEqual({ moved: a.origin });
    expect([a.seen, b.seen]).toEqual([[], []]);
  });

  test("a tab that moved to another origin since it was judged sends nothing", async () => {
    await fresh(b);
    expect(await odataGetInTab(page, `${a.origin}/sap/opu/odata/sap/ZSALES_SRV/SalesOrders`, "json", 5000)).toEqual({ moved: b.origin });
    expect([a.seen, b.seen]).toEqual([[], []]);
  });

  test("no answer in time is said, not waited for", async () => {
    await fresh(a);
    const t0 = Date.now();
    expect(await odataGetInTab(page, `${a.origin}/sap/opu/odata/sap/ZSALES_SRV/Slow`, "json", 300)).toEqual({ error: "no answer within 300 ms" });
    expect(Date.now() - t0).toBeLessThan(1800);
  });
});

test.skipIf(!exe)("sap.odata through the guard and the real Web GUI driver: GETs reach SAP, a refused request does not (SAP-49)", async () => {
  const site = sap();
  const dir = await mkdtemp(join(tmpdir(), "odata-webgui-"));
  try {
    const context = await chromium.launchPersistentContext(dir, { executablePath: exe as string, args: ["--remote-debugging-port=0"] });
    try {
      await context.pages()[0]?.goto(`${site.origin}/sap/bc/gui/sap/its/webgui?sap-client=100`);
      const { port } = await devToolsActivePort(dir);
      site.seen.length = 0;
      for (const write of ["off", "on"] as const) {
        const sap = await connect({ surfaces: [webguiSurface({ SAP_CHROME_CDP: `http://127.0.0.1:${port}` })], write });
        expect([sap.info.surface, sap.info.system, sap.info.client]).toEqual(["webgui", "SBX", "100"]);
        const so = sap.odata("/sap/opu/odata/sap/ZSALES_SRV");
        expect(await so.get("SalesOrders")).toEqual([{ OrderId: "5000" }]);
        const refused = await (so.get as (...a: unknown[]) => Promise<unknown>)("SalesOrders('5000')", undefined, { method: "DELETE" }).catch((e: unknown) => e);
        expect(refused).toBeInstanceOf(Refused);
        await expect(so.get("ReleaseOrder")).rejects.toBeInstanceOf(Refused);
        await sap.close();
      }
      expect(site.seen.map((s) => `${s.method} ${s.path} ${s.headers.cookie ?? ""}`)).toEqual(
        [1, 2].flatMap(() => ["GET /sap/opu/odata/sap/ZSALES_SRV/$metadata?sap-client=100 SAP_SESSIONID_SBX_100=tab-logon", "GET /sap/opu/odata/sap/ZSALES_SRV/SalesOrders?sap-client=100 SAP_SESSIONID_SBX_100=tab-logon"]),
      );
    } finally {
      await disconnectChrome();
      await context.close();
    }
  } finally {
    site.stop();
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
}, 30_000);
