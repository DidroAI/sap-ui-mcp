/**
 * A new server process connects to a Chrome one of whose tabs does not answer (SAP-235): Playwright attaches to every
 * tab and waits for each, so the connection times out. The answer names the tab that holds, and says what to do.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/browser/frozen-connect-chrome.test.ts
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrowserContext, chromium } from "playwright-core";
import { chromeTabs, connectWait, disconnectChrome, frozenTabs } from "../../../src/surfaces/browser/chrome.js";
import { devToolsActivePort } from "../../helpers/devtools-port.js";

const exe = process.env.SAP_TEST_CHROME;
const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A Chrome with a DevTools port, a tab that answers and one whose page holds its script on a request never answered. */
async function chromeWithFrozenTab(): Promise<{ context: BrowserContext; port: string }> {
  const dir = await mkdtemp(join(tmpdir(), "sap-frozen-connect-"));
  const context = await chromium.launchPersistentContext(dir, { executablePath: exe as string, headless: true, args: ["--remote-debugging-port=0", "--no-sandbox"] });
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  cleanups.push(() => context.close().catch(() => {}));
  await context.route("**/*", async (r) => {
    if (r.request().method() === "POST") return new Promise<void>(() => {});
    const frozen = new URL(r.request().url()).pathname.startsWith("/frozen");
    return r.fulfill({ contentType: "text/html", body: frozen ? `<title>Order 4711</title><script>setTimeout(() => { const x = new XMLHttpRequest(); x.open("POST", "/sap/opu/odata/sap/ZORDER_SRV/$batch", false); x.send("save"); }, 200)</script>` : "<title>Home</title>ok" });
  });
  const fine = context.pages()[0] ?? (await context.newPage());
  await fine.goto("http://flp.test/home");
  const frozen = await context.newPage();
  await frozen.goto("http://flp.test/frozen?sap-client=100&token=secret");
  await new Promise((r) => setTimeout(r, 800));
  const { port } = await devToolsActivePort(dir);
  return { context, port };
}

describe.skipIf(!exe)("a new connection to a Chrome with a tab that does not answer (SAP-235)", () => {
  test("frozenTabs names the tab that does not answer, without its query, and not the one that answers", async () => {
    const { port } = await chromeWithFrozenTab();
    const t0 = Date.now();
    expect(await frozenTabs(`ws://127.0.0.1:${port}/devtools/browser/x`, 2000)).toEqual([{ title: "Order 4711", url: "http://flp.test/frozen" }]);
    expect(Date.now() - t0).toBeLessThan(6000);
  }, 60_000);

  test("the connection that times out says which tab holds and what to do, not \"close the browser\"", async () => {
    const { port } = await chromeWithFrozenTab();
    const was = connectWait.ms;
    connectWait.ms = 4000;
    cleanups.push(() => {
      connectWait.ms = was;
    });
    cleanups.push(() => disconnectChrome());
    const r = await chromeTabs({ SAP_CHROME_CDP: `http://127.0.0.1:${port}` }).then(
      () => "connected",
      (e: Error) => e.message,
    );
    expect(r).toContain(`Chrome's tab "Order 4711" (http://flp.test/frozen) does not answer`);
    expect(r).toContain("cannot connect while that tab holds");
    expect(r).toContain("ask the user to check it");
    expect(r).not.toContain("secret");
  }, 60_000);
});
