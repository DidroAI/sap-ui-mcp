/**
 * The side panel's system rows as Chromium lays them out, at the widths Chrome gives a side panel
 * (narrow, default, wide), with long names and a row that shows a note: each row's menu button sits on
 * the line of its main button, nothing leaves the panel, and the name keeps its room. The panel is the
 * real panel.html with made-up systems, fed through a stand-in for chrome.* (as
 * scripts/extension-screenshots.mjs draws it).
 *
 * Runs when SAP_TEST_CHROME names a Chromium binary.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { extname, join, resolve } from "node:path";
import { type Browser, chromium } from "playwright-core";

const exe = process.env.SAP_TEST_CHROME;
const ext = resolve(import.meta.dir, "../../../extension");

const sys = (id: string, name: string, more: Record<string, unknown> = {}) => ({
  id,
  name,
  url: "https://ecc.sap.example.com/sap/bc/gui/sap/its/webgui",
  client: "800",
  language: "EN",
  user: "JDOE",
  passwordIn: "keychain",
  sso: false,
  kind: "webgui",
  open: false,
  loggingOn: false,
  ...more,
});
const STATE = {
  status: "ready",
  port: 1,
  code: { set: true, managed: false, managedInvalid: false },
  helper: { ok: true, keychain: "Secret Service" },
  portSetting: { value: null, managed: false },
  paused: false,
  managedOrigins: [],
  shared: [],
  agent: null,
  agentInfo: null,
  activity: [],
  currentTab: null,
  version: "0",
  systems: [
    sys("a", "ECC Sales", { open: true }),
    sys("b", "S/4HANA Sandbox for the finance team in Frankfurt and Paris", { kind: "fiori" }),
    sys("c", "QAS", { passwordIn: null }),
    sys("d", "Old ECC", { url: "https://old-ecc.sap.example.com/sap/bc/gui/sap/its/webgui", logonIssue: { reason: "unreachable", message: "net::ERR_NAME_NOT_RESOLVED" } }),
  ],
};
const STUB = `(() => {
  const state = ${JSON.stringify(STATE)};
  const ok = (v) => Promise.resolve(v);
  const ev = { addListener() {} };
  Object.defineProperty(navigator, "webdriver", { get: () => false });
  window.chrome = {
    runtime: { sendMessage: (m) => ok(m && m.cmd === "state" ? state : { ok: true }), getManifest: () => ({ version: "0" }), id: "test", onMessage: ev },
    storage: { local: { get: () => ok({ "notice-seen": true }), set: () => ok() }, onChanged: ev },
    tabs: { query: () => ok([]), create: () => ok({}), onActivated: ev, onUpdated: ev },
    permissions: { contains: () => ok(true), request: () => ok(true) },
  };
})();`;
const TYPES: Record<string, string> = { ".woff2": "font/woff2", ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

describe.skipIf(!exe)("the side panel's system rows in Chromium", () => {
  let server: Server;
  let browser: Browser;
  let base = "";

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
      try {
        const body = readFileSync(join(ext, path.replace(/^\/+/, "")));
        res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" }).end(body);
      } catch {
        res.writeHead(404).end();
      }
    }).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browser = await chromium.launch({ executablePath: exe ?? "" });
  }, 30_000);

  afterAll(async () => {
    await browser?.close().catch(() => {});
    await new Promise((r) => server?.close(r));
  });

  for (const width of [320, 380, 600]) {
    test(`${width} px wide: the menu button on the main button's line, every row inside the panel`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 700 } });
      try {
        await page.addInitScript(STUB);
        await page.goto(`${base}/panel.html`);
        await page.waitForSelector(".item .more");
        await page.evaluate(() => document.fonts.ready);
        const rows = await page.$$eval(".item", (items) =>
          items.map((li) => {
            const box = (s: string) => li.querySelector(s)!.getBoundingClientRect();
            const mid = (r: DOMRect) => r.top + r.height / 2;
            const [row, go, more, name, tag] = [li.getBoundingClientRect(), box(".go"), box(".more"), box(".card-name"), li.querySelector(".card-title .tag") as HTMLElement];
            // Whole and on the name's line, or not shown at all (wrapped to the title's hidden second line).
            const t = tag.getBoundingClientRect();
            const shown = t.width > 0 && t.bottom <= li.querySelector(".card-title")!.getBoundingClientRect().bottom;
            const whole = shown && tag.scrollWidth <= tag.clientWidth;
            const nameFull = (li.querySelector(".card-name") as HTMLElement).scrollWidth <= (li.querySelector(".card-name") as HTMLElement).clientWidth;
            return { name: li.querySelector(".card-name")!.textContent, go: mid(go), more: mid(more), moreRight: more.right, goRight: go.right, moreLeft: more.left, rowRight: row.right, nameWidth: name.width, tagWhole: whole, tagShown: shown, nameFull };
          }),
        );
        expect(rows.length).toBe(4);
        for (const r of rows) {
          // Both buttons are centred on the row: their middles on one line.
          expect(Math.abs(r.go - r.more)).toBeLessThan(0.5);
          // The menu button follows the main button closely, and stays inside the row.
          expect(r.moreLeft - r.goRight).toBeLessThanOrEqual(4);
          expect(r.moreRight).toBeLessThanOrEqual(r.rowRight);
          // The name keeps room to be read: a short one whole, a long one at least most of a word.
          expect(r.nameWidth).toBeGreaterThan(r.name === "QAS" ? 20 : 50);
        }
        // The kind tag gives way only to a name that needs the room: shown whole or not at all, and never
        // beside a name it cut short; a short name keeps its tag.
        for (const r of rows) {
          expect({ name: r.name, partial: r.tagShown && !r.tagWhole }).toEqual({ name: r.name, partial: false });
          if (r.tagShown) expect({ name: r.name, nameFull: r.nameFull }).toEqual({ name: r.name, nameFull: true });
        }
        expect(rows.find((r) => r.name === "QAS")!.tagWhole).toBe(true);
        if (width >= 380) for (const r of rows.filter((r) => r.name!.length < 20)) expect({ name: r.name, tagWhole: r.tagWhole }).toEqual({ name: r.name, tagWhole: true });
        // Nothing runs out of the panel sideways.
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        // The row of a system that is not reachable says where, and offers Edit.
        const note = page.locator(".item", { hasText: "Old ECC" }).locator(".item-note");
        expect(await note.textContent()).toBe("Old ECC is not reachable at old-ecc.sap.example.com (ERR_NAME_NOT_RESOLVED). Check the address, or edit or remove the system. Edit");
        expect(await note.locator("button").getAttribute("aria-label")).toBe("Edit Old ECC");
      } finally {
        await page.close();
      }
    }, 30_000);
  }
});
