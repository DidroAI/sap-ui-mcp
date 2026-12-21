import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { disconnectChrome } from "../../src/browser/chrome.js";
import { webguiSurface } from "../../src/webgui/index.js";
import { devToolsActivePort } from "../helpers/devtools-port.js";

test.skipIf(!process.env.SAP_TEST_CHROME)("Web GUI opens the clean entry URL and verifies the child without a visible command field", async () => {
  const html = ["SYSTEM:ABC", "CLIENT:100", "USER:TEST"].map(entry => {
    const [key, value] = entry.split(":");
    return `<span id="sysInfoAreaMenuItemSAPITS_MBAR_${key}" lsdata="{13:'${value}'}"></span>`;
  }).join("");
  let response = html;
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(response, { headers: { "content-type": "text/html" } }) });
  const dir = await mkdtemp(join(tmpdir(), "webgui-session-"));
  try {
    const context = await chromium.launchPersistentContext(dir, {
      executablePath: process.env.SAP_TEST_CHROME!, args: ["--remote-debugging-port=0"],
    });
    try {
      const source = context.pages()[0]!;
      await source.goto(new URL("/sap(state)/bc/gui/sap/its/webgui?sap-language=DE&~transaction=VA02", site.url).href);
      const { port } = await devToolsActivePort(dir);
      const surface = webguiSurface({ SAP_CHROME_CDP: `http://127.0.0.1:${port}` });
      const [info] = await surface.discover();
      const driver = await surface.open(info!);
      const opened = await driver.openWebGuiTab!();
      expect(opened.verified).toBe(true);
      expect(opened.id).not.toBe(info!.id);
      expect(context.pages()[1]?.url()).toBe(new URL("/sap/bc/gui/sap/its/webgui?sap-client=100&sap-language=DE", site.url).href);

      response = html.replace("TEST", "OTHER");
      const otherUser = await driver.openWebGuiTab!();
      expect(otherUser.verified).toBe(false);
      expect(otherUser.id).not.toBe(opened.id);
      // Even if the cached attachment has an identity, do not open from a screen that no longer shows one.
      await source.locator("#sysInfoAreaMenuItemSAPITS_MBAR_SYSTEM").evaluate(el => el.remove());
      const err = await driver.openWebGuiTab!().then(
        () => "",
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      );
      expect(err).toContain("Verify the source system and client");
      expect(context.pages()).toHaveLength(3);
    } finally {
      await disconnectChrome();
      await context.close();
    }
  } finally {
    site.stop(true);
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
}, 20_000);
