/**
 * The real extension in a real Chromium: the side panel's Start and Stop recording reach the server as a
 * request and come back as a reply, the server's "recording" note puts REC on the toolbar icon, and the
 * managed policy recordingDisabled is refused in the extension and told to the server.
 *
 * Chrome reads managed storage from the OS's policy, which a test cannot write: the copy of the
 * extension returns a stand-in policy from getManaged(), which the test can change in the worker.
 *
 * Runs when SAP_TEST_CHROME names a Chromium binary.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type BrowserContext, chromium, type Worker } from "playwright-core";
import { ExtensionRelay, type PanelRecordRequest } from "../../../src/browser/extension/relay.js";

const exe = process.env.SAP_TEST_CHROME;
const CODE = "ABCDE-FGHJK-MNPQR-STVWX-YZ012-3";
const APP = `<!doctype html><html><head><title>SAP Easy Access</title></head><body><input id="ToolbarOkCode"></body></html>`;

declare const chrome: { action: { getBadgeText(d: Record<string, unknown>): Promise<string> } };
declare const bridge: { command(m: Record<string, unknown>): Promise<Record<string, any>>; reconnect(): Promise<boolean> };

describe.skipIf(!exe)("Start and Stop recording in Chromium", () => {
  let dir: string;
  let site: Server;
  let origin: string;
  let relay: ExtensionRelay;
  let context: BrowserContext;
  let worker: Worker;
  const fromExtension: Record<string, any>[] = [];
  const asked: PanelRecordRequest[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "sap-ext-record-"));
    site = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(APP)).listen(0, "127.0.0.1");
    await new Promise((r) => site.once("listening", r));
    origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`;

    relay = new ExtensionRelay({ code: CODE, port: 0 });
    await relay.start();
    relay.onRecord(async (req) => {
      asked.push(req);
      return req.action === "start"
        ? { state: "on", name: req.name ?? "by hand", steps: 0, message: "Recording." }
        : { state: "off", name: "by hand", steps: 2, message: "Saved 2 steps to /tmp/by-hand.saptest.json.", library: pathToFileURL(join(dir, "library.html")).href };
    });
    const r = relay as unknown as { onExtensionMessage(m: Record<string, any>): void };
    const onExt = r.onExtensionMessage.bind(relay);
    r.onExtensionMessage = (m) => {
      fromExtension.push(m);
      onExt(m);
    };

    const ext = join(dir, "ext");
    cpSync(resolve(import.meta.dir, "../../../extension"), ext, { recursive: true });
    const bg = readFileSync(join(ext, "background.js"), "utf8");
    const read = "return (await chrome.storage.managed.get(null)) || {};";
    if (!bg.includes(read)) throw new Error("getManaged() changed: update this test's stand-in policy");
    const policy = { pairingCode: CODE, port: relay.port, allowedOrigins: ["http://127.0.0.1/*"] };
    writeFileSync(join(ext, "background.js"), bg.replace(read, `return { ...${JSON.stringify(policy)}, ...(globalThis.testPolicy || {}) };`));

    context = await chromium.launchPersistentContext(join(dir, "profile"), {
      executablePath: exe ?? "",
      headless: true,
      args: ["--headless=new", `--load-extension=${ext}`, `--disable-extensions-except=${ext}`],
      ignoreDefaultArgs: ["--disable-extensions"],
    });
    worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    expect(await relay.waitForExtension(20_000)).toBe(true);
  }, 60_000);

  afterAll(async () => {
    await context?.close().catch(() => {});
    await relay?.close().catch(() => {});
    if (site) await new Promise((r) => site.close(r));
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  /** The id of the shared tab at the app, from the extension's own tabs. */
  async function appTab(): Promise<number> {
    const page = await context.newPage();
    await page.goto(`${origin}/sap/bc/gui/sap/its/webgui/app`);
    const request = (relay as unknown as { request(t: string): Promise<{ tabs: { tabId: number; url: string }[] }> }).request.bind(relay);
    for (let i = 0; i < 100; i++) {
      const tab = (await request("tabs")).tabs.find((t) => t.url.startsWith(`${origin}/sap/bc/gui`));
      if (tab) return tab.tabId;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`the tab was never shared: ${JSON.stringify(fromExtension.slice(-5))}`);
  }

  const badge = () => worker.evaluate(() => chrome.action.getBadgeText({}));
  async function waitBadge(text: string): Promise<string> {
    for (let i = 0; i < 50 && (await badge()) !== text; i++) await new Promise((r) => setTimeout(r, 100));
    return badge();
  }

  test("Start sends the tab to the server, which records on its session; the note puts REC on the icon; Stop takes it off", async () => {
    const tabId = await appTab();
    const started = await worker.evaluate((id) => bridge.command({ cmd: "record", action: "start", tabId: id }), tabId);
    expect(started).toEqual({ ok: true, state: "on", message: "Recording." });
    expect(asked[0]).toMatchObject({ action: "start" });
    expect((asked[0] as { session: string }).session).toMatch(/^chrome:[0-9A-F]+$/);

    relay.recording({ state: "on", name: "by hand", steps: 1, actor: "person", session: (asked[0] as { session: string }).session });
    expect(await waitBadge("REC")).toBe("REC");

    const stopped = await worker.evaluate(() => bridge.command({ cmd: "record", action: "stop" }));
    expect(stopped).toMatchObject({ ok: true, state: "off", message: "Saved 2 steps to /tmp/by-hand.saptest.json.", library: true });
    relay.recording({ state: "off", name: "by hand", steps: 2, actor: "person" });
    expect(await waitBadge("")).toBe("");
  }, 40_000);

  test("the name typed in the panel goes to the server; after Stop, the library page opens in a tab", async () => {
    const tabId = await appTab();
    await worker.evaluate((id) => bridge.command({ cmd: "record", action: "start", tabId: id, name: "  VA03 by hand  " }), tabId);
    expect(asked.at(-1)).toMatchObject({ action: "start", name: "VA03 by hand" });
    writeFileSync(join(dir, "library.html"), "<!doctype html><title>Library</title>");
    await worker.evaluate(() => bridge.command({ cmd: "record", action: "stop" }));
    const opened = context.waitForEvent("page", { timeout: 10_000 });
    expect(await worker.evaluate(() => bridge.command({ cmd: "openLibrary" }))).toEqual({ ok: true });
    const page = await opened;
    expect(page.url()).toBe(pathToFileURL(join(dir, "library.html")).href);
    await page.close();
  }, 40_000);

  test("a tab that is not shared is refused before the server is asked", async () => {
    const before = asked.length;
    await expect(worker.evaluate(() => bridge.command({ cmd: "record", action: "start", tabId: 999999 }))).rejects.toThrow("not shared with the agent");
    expect(asked.length).toBe(before);
  });

  test("recordingDisabled: the extension refuses Start, not Stop, and tells the server", async () => {
    const tabId = await appTab();
    // The reconnect is awaited: connected again, the extension has sent its settings to the relay.
    const connected = await worker.evaluate(async () => {
      (globalThis as unknown as { testPolicy: unknown }).testPolicy = { recordingDisabled: true };
      return bridge.reconnect();
    });
    expect(connected).toBe(true);
    for (let i = 0; i < 100 && !relay.recordingRefused; i++) await new Promise((r) => setTimeout(r, 100));
    expect(relay.recordingRefused).toContain("recordingDisabled");
    const before = asked.length;
    await expect(worker.evaluate((id) => bridge.command({ cmd: "record", action: "start", tabId: id }), tabId)).rejects.toThrow("Your organization turned recording off.");
    expect(asked.length).toBe(before);
    const state = await worker.evaluate((id) => bridge.command({ cmd: "state", tabId: id }), tabId);
    expect(state.recordingDisabled).toBe(true);
    // Stop is never refused: a recording still on can always be ended.
    const stopped = await worker.evaluate(() => bridge.command({ cmd: "record", action: "stop" }));
    expect(stopped).toMatchObject({ ok: true, state: "off" });
    expect(asked.at(-1)).toEqual({ action: "stop" });
  }, 40_000);
});
