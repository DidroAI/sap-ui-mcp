/**
 * The real extension in a real Chromium, on a site IT shares by policy
 * (managed allowedOrigins) and Chrome never granted: there chrome.tabs leaves
 * a tab's address out, and only the debugger's targets show it. A tab that
 * shows a password field must still be taken from the server and the page
 * opened again in a tab the server never had.
 *
 * Chrome reads managed storage from the OS's policy, which a test cannot
 * write: the copy of the extension returns the policy from getManaged().
 *
 * Runs when SAP_TEST_CHROME names a Chromium binary.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { EXTENSION_IDS } from "../../../../src/surfaces/browser/extension/native.js";
import { ExtensionRelay } from "../../../../src/surfaces/browser/extension/relay.js";

const exe = process.env.SAP_TEST_CHROME;
declare const chrome: { tabs: { query(q: Record<string, unknown>): Promise<{ id: number; url?: string }[]> } };
const CODE = "ABCDE-FGHJK-MNPQR-STVWX-YZ012-3";

const LOGON = `<!doctype html><html><head><title>Logon</title></head><body><form method="POST"><input name="sap-user"><input type="password" name="sap-password"></form></body></html>`;
const APP = `<!doctype html><html><head><title>SAP Easy Access</title></head><body><input id="ToolbarOkCode"></body></html>`;

describe.skipIf(!exe)("a site shared by IT's policy, without Chrome's grant", () => {
  let dir: string;
  let site: Server;
  let origin: string;
  let relay: ExtensionRelay;
  let context: BrowserContext;
  let pw: Browser;
  const fromExtension: Record<string, any>[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "sap-ext-managed-"));
    site = createServer((req, res) => {
      const body = req.url?.startsWith("/logon") ? LOGON : req.url?.startsWith("/app") ? APP : undefined;
      res.writeHead(body ? 200 : 404, { "content-type": "text/html", "cache-control": "no-store" }).end(body ?? "");
    }).listen(0, "127.0.0.1");
    await new Promise((r) => site.once("listening", r));
    origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`;

    relay = new ExtensionRelay({ code: CODE, port: 0 });
    await relay.start();
    const r = relay as unknown as { onExtensionMessage(m: Record<string, any>): void };
    const onExt = r.onExtensionMessage.bind(relay);
    r.onExtensionMessage = (m) => {
      fromExtension.push(m);
      onExt(m);
    };

    // No host permission at all: the site is shared by the policy alone.
    const ext = join(dir, "ext");
    cpSync(resolve(import.meta.dir, "../../../../extension"), ext, { recursive: true });
    const bg = readFileSync(join(ext, "background.js"), "utf8");
    const read = "return (await chrome.storage.managed.get(null)) || {};";
    if (!bg.includes(read)) throw new Error("getManaged() changed: update this test's stand-in policy");
    const policy = { pairingCode: CODE, port: relay.port, allowedOrigins: ["http://127.0.0.1/*"] };
    writeFileSync(join(ext, "background.js"), bg.replace(read, `return ${JSON.stringify(policy)};`));

    context = await chromium.launchPersistentContext(join(dir, "profile"), {
      executablePath: exe ?? "",
      headless: true,
      args: ["--headless=new", `--load-extension=${ext}`, `--disable-extensions-except=${ext}`],
      ignoreDefaultArgs: ["--disable-extensions"],
    });
    expect(await relay.waitForExtension(20_000)).toBe(true);
    pw = await chromium.connectOverCDP(relay.cdpUrl, { noDefaults: true, isLocal: true, timeout: 20_000 });
  }, 60_000);

  afterAll(async () => {
    await pw?.close().catch(() => {});
    await context?.close().catch(() => {});
    await relay?.close().catch(() => {});
    if (site) await new Promise((r) => site.close(r));
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  test("the tab is shared, and chrome.tabs does not show the extension its address", async () => {
    const tab = await context.newPage();
    await tab.goto(`${origin}/app`);
    expect(await (await waitForPage(pw, (p) => p.url() === `${origin}/app`, () => JSON.stringify({ info: relay.extensionInfo(), ext: fromExtension.slice(-10) }))).title()).toBe("SAP Easy Access");
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${EXTENSION_IDS[0]}/panel.html`);
    const urls = await panel.evaluate(async () => (await chrome.tabs.query({})).map((t) => t.url));
    expect(urls.filter((u) => u?.startsWith("http"))).toEqual([]);
    await panel.close();
  }, 30_000);

  test("a shared tab that comes to a logon page (a timeout): the server loses it, the user logs on in a new tab", async () => {
    let tab = context.pages().find((p) => p.url() === `${origin}/app`);
    if (!tab) {
      tab = await context.newPage();
      await tab.goto(`${origin}/app`);
    }
    const agent = await waitForPage(pw, (p) => p.url() === `${origin}/app`, () => JSON.stringify({ info: relay.extensionInfo(), ext: fromExtension.slice(-10) }));
    await agent.goto(`${origin}/logon?timeout`).catch(() => {});
    const fresh = await waitFor(() => context.pages().filter((p) => p !== tab && p.url() === `${origin}/logon?timeout`), 15_000);
    expect(fresh.length).toBe(1);
    expect(await waitFor(() => tab.isClosed(), 5_000)).toBe(true);
    expect(pw.contexts().flatMap((c) => c.pages()).filter((p) => !p.isClosed() && p.url().startsWith(`${origin}/logon`))).toEqual([]);
  }, 40_000);

  test("a tab at a logon page when the server takes it: the server's commands are refused there", async () => {
    const mark = fromExtension.length;
    const tab = await context.newPage();
    await tab.goto(`${origin}/logon?direct`);
    const added = await waitFor(() => fromExtension.slice(mark).find((m) => m.type === "tabAdded" && m.tab?.url === `${origin}/logon?direct`), 10_000);
    if (!added) throw new Error("the extension never shared the tab");
    await waitFor(() => tab.isClosed(), 15_000);
    const request = (relay as unknown as { request(type: string, fields: Record<string, unknown>): Promise<unknown> }).request.bind(relay);
    await expect(request("cdp", { tabId: added.tab.tabId, method: "Runtime.evaluate", params: { expression: "document.title", returnByValue: true } })).rejects.toThrow(/not shared|not attached/);
    expect(tab.isClosed()).toBe(true);
    const replacement = await waitFor(() => context.pages().filter((p) => p.url() === `${origin}/logon?direct`), 10_000);
    expect(replacement.length).toBe(1);
  }, 40_000);
});

/** Polls until `f` gives something truthy (a non-empty array counts), or the time is up: then its last answer. */
async function waitFor<T>(f: () => T, ms: number): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if ((Array.isArray(v) ? v.length : v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function waitForPage(b: Browser, match: (p: Page) => boolean, detail?: () => string, ms = 20_000): Promise<Page> {
  const [p] = await waitFor(() => b.contexts().flatMap((c) => c.pages()).filter(match), ms);
  if (!p) throw new Error(`no such page: ${b.contexts().flatMap((c) => c.pages()).map((x) => x.url())}${detail ? ` (${detail()})` : ""}`);
  return p;
}
