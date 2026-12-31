/**
 * SAP-177 (f): the Chrome Web Store build shows the Start recording button in its side panel, in Chromium and in
 * Microsoft Edge (which installs the same zip from the Edge Add-ons store), headless.
 *
 * The zip is the one scripts/pack-extension.mjs writes, unpacked as it is. One change stands for the user's
 * "Allow" on the test site (headless Chrome cannot answer that prompt): the site in host_permissions. The extension
 * pairs with a code, as `extension pair` prints it, with a relay of this test; a made-up Web GUI tab is shared.
 *
 * Runs in each browser that SAP_TEST_CHROME (Chromium or Chrome for Testing) and SAP_TEST_EDGE (Microsoft Edge) name.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import { type BrowserContext, chromium, type Page } from "playwright-core";
import { ExtensionRelay, type PanelRecordRequest } from "../../../../src/surfaces/browser/extension/relay.js";
import { CODE } from "../../../helpers/extension-fake.js";
import { workerFiles } from "../../../helpers/extension-worker.js";

const root = resolve(import.meta.dir, "../../../..");
const WEBGUI = "/sap/bc/gui/sap/its/webgui";
const APP = `<!doctype html><html><head><title>SAP Easy Access</title></head><body><input id="ToolbarOkCode"></body></html>`;

/** The extension pages' chrome.* API, as the test calls it from the panel page. */
declare const chrome: { runtime: { sendMessage(m: unknown): Promise<any> }; storage: { local: { set(v: Record<string, unknown>): Promise<void> } } };

/** The store zip, packed by the real script into `dir`. */
function packStoreZip(dir: string): string {
  const out = join(dir, "store.zip");
  const r = spawnSync(process.execPath, [join(root, "scripts", "pack-extension.mjs"), "--out", out], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`pack-extension failed: ${r.stderr}`);
  return out;
}

/** Every file of a zip (stored or deflated, as pack-extension writes them), written under `to`. */
function unzip(file: string, to: string): string[] {
  const zip = readFileSync(file);
  const end = zip.length - 22;
  if (zip.readUInt32LE(end) !== 0x06054b50) throw new Error("not a zip without a comment");
  let at = zip.readUInt32LE(end + 16);
  const names: string[] = [];
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    mkdirSync(dirname(join(to, name)), { recursive: true });
    writeFileSync(join(to, name), method === 8 ? inflateRawSync(data) : data);
    names.push(name);
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return names;
}

describe("the store zip holds the record button", () => {
  test("record.js, the panel's recording box, no key; nothing for maintainers", () => {
    const dir = mkdtempSync(join(tmpdir(), "sap-store-zip-"));
    try {
      const names = unzip(packStoreZip(dir), join(dir, "store"));
      for (const f of ["manifest.json", "background.js", "panel.html", "panel.js", "record.js", ...workerFiles()]) expect(names).toContain(f);
      for (const f of ["STORE.md", "REVIEW.md", "PROTOCOL.md", "README.md"]) expect(names).not.toContain(f);
      const manifest = JSON.parse(readFileSync(join(dir, "store", "manifest.json"), "utf8"));
      expect(manifest.key).toBeUndefined();
      expect(manifest.side_panel.default_path).toBe("panel.html");
      expect(readFileSync(join(dir, "store", "panel.html"), "utf8")).toContain('<button id="record-btn"');
      expect(readFileSync(join(dir, "store", "panel.js"), "utf8")).toContain('from "./record.js"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const browsers = [
  ["Chromium", process.env.SAP_TEST_CHROME],
  ["Microsoft Edge", process.env.SAP_TEST_EDGE],
] as const;

for (const [label, exe] of browsers) {
  describe.skipIf(!exe)(`the store build in ${label}`, () => {
    let dir: string;
    let site: Server;
    let origin: string;
    let relay: ExtensionRelay;
    let context: BrowserContext;
    let panel: Page;
    const asked: PanelRecordRequest[] = [];

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), "sap-store-build-"));
      site = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(APP)).listen(0, "127.0.0.1");
      await new Promise((r) => site.once("listening", r));
      origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
      relay = new ExtensionRelay({ code: CODE, port: 0 });
      await relay.start();
      relay.onRecord(async (req) => {
        asked.push(req);
        return { state: "on", name: req.action === "start" && req.name ? req.name : "by hand", steps: 0, message: "Recording." };
      });

      const ext = join(dir, "ext");
      unzip(packStoreZip(dir), ext);
      const manifest = JSON.parse(readFileSync(join(ext, "manifest.json"), "utf8"));
      // The user's "Allow" on the test site: the one change to the store build.
      manifest.host_permissions = ["http://127.0.0.1/*"];
      writeFileSync(join(ext, "manifest.json"), JSON.stringify(manifest));

      context = await chromium.launchPersistentContext(join(dir, "profile"), {
        executablePath: exe ?? "",
        headless: true,
        // Branded builds may turn --load-extension off (Chrome 137 did); the feature switch keeps it where it still works.
        args: ["--headless=new", `--load-extension=${ext}`, `--disable-extensions-except=${ext}`, "--disable-features=DisableLoadExtensionCommandLineSwitch"],
        ignoreDefaultArgs: ["--disable-extensions"],
      });
      // This extension's worker, not one of the browser's own (Edge has component extensions).
      const ours = (w: { url(): string }) => w.url().endsWith("/background.js");
      const worker =
        context.serviceWorkers().find(ours) ??
        (await context.waitForEvent("serviceworker", { predicate: ours, timeout: 20_000 }).catch(() => {
          throw new Error(`${label} did not load the unpacked store build (--load-extension): no background.js worker in 20 s. Workers: ${context.serviceWorkers().map((w) => w.url()).join(", ") || "none"}`);
        }));
      // Unpacked without the store's key: the id comes from the folder.
      const id = new URL(worker.url()).host;
      panel = await context.newPage();
      await panel.goto(`chrome-extension://${id}/panel.html`);
      await panel.evaluate(async ({ code, port }) => {
        await chrome.runtime.sendMessage({ cmd: "setCode", code });
        await chrome.storage.local.set({ port });
        await chrome.runtime.sendMessage({ cmd: "wake" });
      }, { code: CODE, port: relay.port });
      expect(await relay.waitForExtension(20_000)).toBe(true);
      const saved = await panel.evaluate((url) => chrome.runtime.sendMessage({ cmd: "saveSystem", system: { name: "Fake ECC", url, client: "800", sso: true } }), `${origin}${WEBGUI}`);
      expect(saved).toMatchObject({ ok: true });
    }, 60_000);

    afterAll(async () => {
      await context?.close().catch(() => {});
      await relay?.close().catch(() => {});
      if (site) await new Promise((r) => site.close(r));
      if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
    });

    test("on a shared Web GUI tab, the side panel shows Start recording, and a click asks the server to record that tab", async () => {
      const app = await context.newPage();
      await app.goto(`${origin}${WEBGUI}/app`);
      await app.bringToFront();
      const button = panel.locator("#record-btn");
      await button.waitFor({ state: "visible", timeout: 20_000 });
      await expect(panel.locator("#record-title").textContent()).resolves.toBe("Record what you do");
      // Enabled once the extension sees the tab shared and the server's hello says it records.
      await panel.waitForFunction(() => {
        const b = document.querySelector<HTMLButtonElement>("#record-btn");
        return !!b && !b.disabled && b.textContent === "Start recording";
      }, undefined, { timeout: 20_000 });
      await button.click();
      for (let i = 0; i < 100 && !asked.length; i++) await new Promise((r) => setTimeout(r, 100));
      expect(asked[0]).toMatchObject({ action: "start" });
      expect((asked[0] as { session: string }).session).toMatch(/^chrome:[0-9A-F]+$/);
    }, 60_000);
  });
}
