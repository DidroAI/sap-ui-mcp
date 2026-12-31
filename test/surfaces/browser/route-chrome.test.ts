/**
 * The browser routes through the real surfaces (src/surfaces/webgui, src/surfaces/fiori) and doctor: where no
 * browser is needed (a Chrome that does not answer, an extension that does not connect, a Chrome
 * that is not there), always; the rest in a real Chrome, against made-up Web GUI pages (the
 * extension's through its relay and a fake extension on a real tab, test/helpers/extension-fake.ts):
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/browser/route-chrome.test.ts
 *
 * Without SAP_TEST_CHROME those are skipped.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { disconnectChrome, openSapWindow } from "../../../src/surfaces/browser/chrome.js";
import { extensionDoctor, extensionRelay, stopExtensionRelay } from "../../../src/surfaces/browser/extension/index.js";
import { runningSapWindow } from "../../../src/surfaces/browser/launch.js";
import { doctorReport } from "../../../src/cli/doctor.js";
import { probeRoute, setupRoutes } from "../../../src/cli/route.js";
import type { Surface } from "../../../src/core/types.js";
import { fioriSurface } from "../../../src/surfaces/fiori/index.js";
import { webguiSurface } from "../../../src/surfaces/webgui/index.js";
import { devToolsActivePort } from "../../helpers/devtools-port.js";
import { CODE, FakeExtension, realTab } from "../../helpers/extension-fake.js";

type Env = Record<string, string | undefined>;
const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const browserSurfaces = (env: Env): Surface[] => [webguiSurface(env), fioriSurface(env)];
const doctor = async (env: Env) => (await doctorReport(browserSurfaces(env), "0.0.0", "linux", { env })).routes[0];

/** A port nothing listens on. */
async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

describe("installed, without a browser", () => {
  test("your Chrome at SAP_CHROME_CDP does not answer: doctor's fix is the step", async () => {
    const env = { SAP_CHROME_CDP: `http://127.0.0.1:${await freePort()}` };
    cleanups.push(() => disconnectChrome());
    const r = await doctor(env);
    expect(r).toMatchObject({ route: "attach", stage: 1, next: "Check that the Chrome at SAP_CHROME_CDP runs with --remote-debugging-port and --user-data-dir, or unset SAP_CHROME_CDP to use your everyday Chrome." });
    expect(r?.found).toStartWith(`No Chrome answers at SAP_CHROME_CDP=${env.SAP_CHROME_CDP}`);
  }, 30_000); // Windows takes about 2 s to refuse a connection to a closed port, and doctor asks twice
  test("the SAP window: the Chrome named is not there", async () => {
    const env = { SAP_CHROME_PATH: "/nowhere/chrome", SAP_CHROME_PROFILE: join(tmpdir(), "sap-route-no-profile") };
    expect(await doctor(env)).toMatchObject({ route: "launch", stage: 1, next: "Set SAP_CHROME_PATH to the program file of your browser, or unset it to let the server find Chrome or Edge." });
  });
  test("the extension does not connect: install and pair it", async () => {
    const env = { SAP_BROWSER: "extension", SAP_EXTENSION_PORT: String(await freePort()), SAP_EXTENSION_CODE: CODE, SAP_EXTENSION_WAIT: "0" };
    cleanups.push(() => stopExtensionRelay());
    // Doctor gives the extension 35 s to wake; its own checks, with the shortest wait, are what it gets.
    const r = await probeRoute("extension", browserSurfaces(env), { env, checks: await extensionDoctor(env, 0) });
    expect(r).toMatchObject({ route: "extension", stage: 1 });
    expect(r?.found).toStartWith(`no SAP UI MCP extension connected to port ${env.SAP_EXTENSION_PORT}`);
    expect(r?.next).toStartWith("Add the SAP UI MCP extension from the Chrome Web Store (https://chromewebstore.google.com/");
    expect(r?.next).toContain("restart your browser, then click the extension's icon and Pair.");
    expect(r?.next).toEndWith("In Edge: turn on Allow extensions from other stores at edge://extensions, then install from the Chrome Web Store.");
  }, 15_000);
});

// ---------------------------------------------------------------- made-up Web GUI pages

const WEBGUI = "/sap/bc/gui/sap/its/webgui";
const LOGON_PAGE = `<!doctype html><html><head><title>Logon</title></head><body><form name="loginForm" method="POST" action="${WEBGUI}">
<input id="sap-user" name="sap-user"><input id="sap-password" name="sap-password" type="password"><div id="LOGON_BUTTON">Log On</div></form></body></html>`;
const item = (k: string, v: string) => `<div id="sysInfoAreaMenuItemSAPITS_MBAR_${k}" lsdata="{0:'abc',1:'${k}',13:'${v}'}"></div>`;
const screenPage = (transaction: string) => `<!doctype html><html lang="en"><head><title>Display Sales Order</title></head><body>
<div id="cuaheader" lsdata="{1:'Display\\x20Sales\\x20Order:\\x20Initial\\x20Screen'}">Display Sales Order: Initial Screen</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:{ModalNo:0,SID:'wnd[0]/tbar[0]/okcd',Type:'GuiOKCodeField'}}">
${item("SYSTEM", "ABA\\x20(800)")}${item("CLIENT", "800")}${item("USER", "TESTER")}${item("DYNPRO", "SAPMV45A/0102")}${transaction ? item("TRANSACTION", transaction) : ""}
</body></html>`;

/** A site that serves `page.html` at the Web GUI address; change it to change what the tab shows. */
function site(): { url: string; page: { html: string } } {
  const page = { html: LOGON_PAGE };
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(page.html, { headers: { "content-type": "text/html" } }) });
  cleanups.push(() => server.stop(true));
  return { url: `http://127.0.0.1:${server.port}${WEBGUI}?sap-client=800`, page };
}

const exe = process.env.SAP_TEST_CHROME;

describe.skipIf(!exe)("in a real Chrome", () => {
  test("the SAP window: installed, waiting for sign-in, attached, first screen read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sap-route-launch-"));
    const { url, page } = site();
    const env = { SAP_CHROME_PATH: exe, SAP_CHROME_PROFILE: join(dir, "chrome"), SAP_CHROME_ARGS: "--headless=new --no-sandbox", SAP_START_URL: url };
    cleanups.push(async () => {
      await disconnectChrome();
      const w = await runningSapWindow(env.SAP_CHROME_PROFILE);
      if (w) {
        const b = await chromium.connectOverCDP(w.url, { noDefaults: true, isLocal: true });
        await (await b.newBrowserCDPSession()).send("Browser.close").catch(() => {});
        await b.close().catch(() => {});
        for (let i = 0; i < 50 && (await runningSapWindow(env.SAP_CHROME_PROFILE)); i++) await Bun.sleep(100);
      }
      await rm(dir, { recursive: true, force: true });
    });

    // 1. Chrome is there, the SAP window is not open: doctor opens nothing.
    expect(await doctor(env)).toMatchObject({ stage: 1, next: "Run npx -y sap-ui-automation browser: it opens the SAP window." });
    expect(await runningSapWindow(env.SAP_CHROME_PROFILE)).toBeUndefined();
    // Setup neither.
    expect((await setupRoutes(env, false, "linux"))[0]).toMatchObject({ stage: 1 });

    // 2. The window is open on SAP's logon page.
    await openSapWindow(env);
    const tab = async () => {
      const w = await runningSapWindow(env.SAP_CHROME_PROFILE);
      const b = await chromium.connectOverCDP(w!.url, { noDefaults: true, isLocal: true });
      cleanups.push(() => b.close().catch(() => {}));
      for (let i = 0; i < 50 && !b.contexts()[0]?.pages().some((p) => p.url().includes(WEBGUI)); i++) await Bun.sleep(100);
      return b.contexts()[0]!.pages().find((p) => p.url().includes(WEBGUI))!;
    };
    const p = await tab();
    await p.waitForLoadState();
    expect(await doctor(env)).toMatchObject({ stage: 2, found: expect.stringContaining("shows SAP's logon screen"), next: expect.stringMatching(/^Log on to SAP in browser tab '.*'\.$/) });

    // 3. Logged on, but the screen does not name its transaction.
    page.html = screenPage("");
    await p.reload();
    expect(await doctor(env)).toMatchObject({ stage: 3, found: expect.stringContaining("the screen shows no transaction") });

    // 4. A screen with its transaction and title; setup reads it too, the window being open.
    page.html = screenPage("VA03");
    await p.reload();
    const read = await doctor(env);
    expect(read).toMatchObject({ stage: 4, found: 'VA03 "Display Sales Order: Initial Screen" on ABA/800', next: "Ask your agent to look at your SAP screen." });
    expect(read?.ms).toBeGreaterThan(0);
    expect((await setupRoutes(env, false, "linux"))[0]).toMatchObject({ stage: 4 });
  }, 60_000);

  test("the extension: its relay, a paired extension on a real tab: waiting for sign-in, then first screen read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sap-route-ext-"));
    const context = await chromium.launchPersistentContext(dir, { executablePath: exe!, headless: true, args: ["--remote-debugging-port=0"] });
    cleanups.push(async () => {
      await disconnectChrome();
      await stopExtensionRelay();
      await context.close();
      await rm(dir, { recursive: true, force: true });
    });
    const { url, page } = site();
    const p = context.pages()[0] ?? (await context.newPage());
    await p.goto(url);
    const env = { SAP_BROWSER: "extension", SAP_EXTENSION_PORT: String(await freePort()), SAP_EXTENSION_CODE: CODE, SAP_EXTENSION_WAIT: "5" };
    // The server's relay, and the fake extension paired with it, sharing the one tab.
    const real = await realTab(dir, url, "Logon", cleanups);
    const ext = await FakeExtension.connect(await extensionRelay(env), [real.tab]);
    real.serve(ext);

    expect(await probeRoute("extension", browserSurfaces(env), { env })).toMatchObject({ route: "extension", stage: 2, found: expect.stringContaining("shows SAP's logon screen"), next: expect.stringMatching(/^Log on to SAP in browser tab '.*'\.$/) });
    page.html = screenPage("VA03");
    await p.reload();
    expect(await probeRoute("extension", browserSurfaces(env), { env })).toMatchObject({ stage: 4, found: 'VA03 "Display Sales Order: Initial Screen" on ABA/800' });
  }, 60_000);

  test("your Chrome over CDP: waiting for sign-in, then first screen read; setup reads it too", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sap-route-cdp-"));
    const context = await chromium.launchPersistentContext(dir, { executablePath: exe!, headless: true, args: ["--remote-debugging-port=0"] });
    cleanups.push(async () => {
      await disconnectChrome();
      await context.close();
      await rm(dir, { recursive: true, force: true });
    });
    const { port } = await devToolsActivePort(dir);
    const env = { SAP_CHROME_CDP: `http://127.0.0.1:${port}` };
    const p = context.pages()[0] ?? (await context.newPage());
    await p.goto("data:text/html,<title>Not SAP</title>");
    expect(await doctor(env)).toMatchObject({ route: "attach", stage: 2, found: "no SAP tab", next: "Open your SAP address (Web GUI or Fiori launchpad) in the Chrome at SAP_CHROME_CDP and log on." });

    const { url, page } = site();
    page.html = screenPage("VA03");
    await p.goto(url);
    expect(await doctor(env)).toMatchObject({ stage: 4, found: 'VA03 "Display Sales Order: Initial Screen" on ABA/800' });
    // SAP_ALLOW_ORIGINS that leaves the tab out: not "no SAP tab", the setting and the tab's origin.
    const origin = new URL(url).origin;
    expect(await doctor({ ...env, SAP_ALLOW_ORIGINS: "https://sap.example.com" })).toMatchObject({
      stage: 2,
      found: `SAP tabs at ${origin}, outside SAP_ALLOW_ORIGINS`,
      next: `Add ${origin} to SAP_ALLOW_ORIGINS, or log on to SAP at https://sap.example.com.`,
    });
    await disconnectChrome();
    expect((await setupRoutes(env, false, "linux"))[0]).toMatchObject({ route: "attach", stage: 4 });
  }, 60_000);
});
