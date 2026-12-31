/**
 * SAP-139: a Web Dynpro application named in a Web GUI tab ({"do":"open","app":"/ZTEST/ORDER"}) opens in a new tab,
 * on the Web GUI tab's host, client and language, and the answer names its session; Web GUI keeps its own screen.
 * A made-up Web GUI page and Web Dynpro page (test/helpers/webdynpro-fixtures.ts) served locally.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webgui/wda-tab.test.ts
 */
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { disconnectChrome } from "../../../src/surfaces/browser/chrome.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { webguiSurface } from "../../../src/surfaces/webgui/index.js";
import { devToolsActivePort } from "../../helpers/devtools-port.js";
import { rejected } from "../../helpers/shared-chrome.js";
import { WDA_MIN } from "../../helpers/webdynpro-fixtures.js";

test.skipIf(!process.env.SAP_TEST_CHROME)("Web GUI opens a Web Dynpro application by its name in a new tab", async () => {
  const gui = ["SYSTEM:ABC", "CLIENT:100", "USER:TEST"].map((entry) => {
    const [key, value] = entry.split(":");
    return `<span id="sysInfoAreaMenuItemSAPITS_MBAR_${key}" lsdata="{13:'${value}'}"></span>`;
  }).join("");
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r) => new Response(new URL(r.url).pathname === "/sap/bc/webdynpro/ztest/order" ? WDA_MIN : gui, { headers: { "content-type": "text/html" } }) });
  const dir = await mkdtemp(join(tmpdir(), "webgui-wda-"));
  try {
    const context = await chromium.launchPersistentContext(dir, { executablePath: process.env.SAP_TEST_CHROME!, args: ["--remote-debugging-port=0"] });
    try {
      const source = context.pages()[0]!;
      await source.goto(new URL("/sap/bc/gui/sap/its/webgui?sap-language=DE&~transaction=SMEN", site.url).href);
      const { port } = await devToolsActivePort(dir);
      const surface = webguiSurface({ SAP_CHROME_CDP: `http://127.0.0.1:${port}` });
      const [info] = await surface.discover();
      const driver = await surface.open(info!);
      const open = normalizeAction({ do: "open", app: "/sap/bc/webdynpro/ztest/order" });
      expect(await driver.assess(open)).toEqual({ risk: "navigate", reason: "open the Web Dynpro application /ZTEST/ORDER at its first screen, in a new tab" });
      // A name a transaction may have: which one is meant is not known, so both ways are named; with a configuration it is the application.
      expect(await rejected(driver.assess(normalizeAction({ do: "open", app: "/ZTEST/ORDER" })))).toThrow('/ZTEST/ORDER may be a transaction: open it with {"do":"okcode","value":"/n/ZTEST/ORDER"}, or the Web Dynpro application of that name with its address, {"do":"open","app":"/sap/bc/webdynpro/ztest/order"}. Nothing was opened.');
      expect((await driver.assess(normalizeAction({ do: "open", app: "/ZTEST/ORDER", config: "ZCFG" }))).risk).toBe("navigate");
      // Not an application: refused with what opens a transaction, before anything opens.
      for (const app of ["#SalesOrder-manage", "VA03"]) expect(await rejected(driver.assess(normalizeAction({ do: "open", app })))).toThrow('a transaction opens with {"do":"okcode","value":"/n<transaction>"}');
      expect(await rejected(driver.assess(normalizeAction({ do: "open", app: "http://elsewhere.test/sap/bc/webdynpro/ztest/order" })))).toThrow("that address is on http://elsewhere.test");
      expect(context.pages()).toHaveLength(1);
      const said = await driver.act(open);
      expect(said).toMatch(/^opened \/ZTEST\/ORDER in a new tab, session "chrome:[0-9A-F]+"\. The screen below is still this tab's; sap_use "chrome:[0-9A-F]+" works there\.$/);
      expect(context.pages()).toHaveLength(2);
      expect(context.pages()[1]?.url()).toBe(new URL("/sap/bc/webdynpro/ztest/order?sap-client=100&sap-language=DE", site.url).href);
      expect(source.url()).toContain("/its/webgui");
    } finally {
      await disconnectChrome();
      await context.close();
    }
  } finally {
    site.stop(true);
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
}, 30_000);
