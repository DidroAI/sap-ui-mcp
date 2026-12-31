/**
 * The side panel's look. Its identity, "Ledger": colours only from the tokens (warm ink, one deep blue
 * accent, a warm paper canvas with lighter paper surfaces), rounded surfaces held by a ring and a
 * soft shadow instead of grey outlines, DM Sans and Geist Mono bundled as local files (nothing fetched),
 * sentence case on buttons and headings, no "·" or "•" separators, and no SAP artwork. Text a person can
 * read, and the system rows as Chromium lays them out (when SAP_TEST_CHROME names a Chromium binary).
 * What the panel does is in panel.test.ts.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { extname, join, resolve } from "node:path";
import { type Browser, chromium } from "playwright-core";

const dir = resolve(import.meta.dir, "../../../../extension");
const css = readFileSync(resolve(dir, "panel.css"), "utf8");
const html = readFileSync(resolve(dir, "panel.html"), "utf8");
const js = readFileSync(resolve(dir, "panel.js"), "utf8");
const icons = readFileSync(resolve(dir, "icons.js"), "utf8");
const manifest = JSON.parse(readFileSync(resolve(dir, "manifest.json"), "utf8"));
/** The two token blocks: light (:root) and dark (the media query's :root). */
const light = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")) + 1);
/** The body of the rule that starts a line with this selector. */
const rule = (sel: string) => css.slice(css.indexOf(`\n${sel}`), css.indexOf("}", css.indexOf(`\n${sel}`)));
const darkAt = css.indexOf("@media (prefers-color-scheme: dark)");
const dark = css.slice(darkAt, css.indexOf("}\n}", darkAt) + 3);
const rules = css.replace(light, "").replace(dark, "");

/** Sentence case: the first word capitalized, the others lower case, but names and codes. */
const NAMES = /^(SAP|Chrome|GitHub|Codex|Claude|Cursor|ECC|Web|GUI|Fiori|I|SSO|URL|macOS)$/;
function sentenceCase(label: string): boolean {
  return label
    .split(/\s+/)
    .filter((w) => /^[A-Za-z]/.test(w))
    .every((w, i) => (i === 0 ? /^[A-Z]/.test(w) : NAMES.test(w) || w === w.toLowerCase()));
}

describe("the side panel's look", () => {
  test("colours come from the tokens only; warm ink, one blue accent, a paper canvas", () => {
    // In a declaration's value, not a selector such as #add.
    expect([...rules.matchAll(/\{([^{}]*)\}/g)].flatMap((m) => m[1]!.match(/#[0-9a-f]{3,8}\b/gi) ?? [])).toEqual([]);
    expect(js.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
    expect(icons.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
    for (const t of ["--ink: #1d1b17;", "--bg: #f6f3ec;", "--surface: #fdfbf6;", "--primary: #1d1b17;", "--accent: #2a5fc9;", "--accent-text: #2453b3;", "--danger: #b3402f;"]) expect(light).toContain(t);
    for (const t of ["--bg: #24211d;", "--surface: #2d2a25;", "--primary: #f5f1e8;", "--accent: #7fb0ff;"]) expect(dark).toContain(t);
    // Not SAP's blue, and none of the looks that were turned down (crimson, amber, the default blue).
    for (const no of ["#0070f2", "#a31329", "#3b63f3", "#3b82f6", "#111214", "#0c9a6c"]) expect(css.toLowerCase()).not.toContain(no);
    // The primary action is ink, not the accent; the accent is the agent's presence.
    expect(rule(".btn.primary {")).toContain("background: var(--primary)");
    expect(rule(".dot.green, .dot.accent {")).toContain("background: var(--accent)");
  });

  test("rounded: surfaces take 12 px, controls 8 px, from the radius tokens", () => {
    expect(light).toContain("--r: 12px;");
    expect(light).toContain("--r-sm: 8px;");
    for (const sel of [".card {", ".status {", ".acts {", ".menu {", ".add-card {"]) expect(rule(sel)).toMatch(/border-radius: var\(--r\)/);
    for (const sel of [".btn {", ".input, .input-group {", ".icon-btn {", ".menu-item {"]) expect(rule(sel)).toMatch(/border-radius: var\(--r-sm\)/);
  });

  test("depth, not outlines: a surface is held by a ring and a shadow; only the add box has a border", () => {
    for (const sel of [".card {", ".btn {", ".menu {"]) {
      expect(rule(sel)).toMatch(/box-shadow: 0 0 0 1px var\(--ring(-strong)?\)/);
      expect(rule(sel)).not.toMatch(/border: 1px/);
    }
    expect(rule(".add-card {")).toContain("border: 1px dashed var(--line-strong)");
  });

  test("DM Sans and Geist Mono, bundled; nothing fetched", () => {
    expect(light).toMatch(/--font: "DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI"/);
    expect(light).toMatch(/--mono: "Geist Mono", ui-monospace/);
    const faces = [...css.matchAll(/@font-face \{[^}]*url\("([^"]+)"\)/g)].map((m) => m[1]!);
    expect(faces).toEqual(["fonts/DMSans-Variable.woff2", "fonts/GeistMono-Variable.woff2"]);
    for (const f of faces) expect(existsSync(resolve(dir, f))).toBe(true);
    // The fonts' licence travels with them (SIL Open Font License).
    for (const l of ["fonts/DMSans-OFL.txt", "fonts/GeistMono-OFL.txt"]) expect(readFileSync(resolve(dir, l), "utf8")).toContain("SIL OPEN FONT LICENSE");
    for (const m of css.matchAll(/url\(([^)]+)\)/g)) expect(m[1]!).not.toMatch(/https?:|^\/\//);
    expect(html).not.toMatch(/(?:src="https?:|<link[^>]+href="https?:)/);
  });

  test("no '·' or '•' separators in anything the panel shows", () => {
    for (const src of [html, js]) expect(src.match(/[·•]/g) ?? []).toEqual([]);
  });

  test("buttons, headings and menu items in sentence case", () => {
    const labels = [
      ...[...html.matchAll(/<(?:button|h1|h2|summary)\b[^>]*>(?:<span[^>]*><\/span>)*([^<]+)</g)].map((m) => m[1]!.trim()),
      ...[...js.matchAll(/item\("([^"]+)"/g)].map((m) => m[1]!),
      ...[...js.matchAll(/label: (?:logsOn \? )?"([^"]+)"(?: : "([^"]+)")?/g)].flatMap((m) => [m[1]!, m[2]].filter(Boolean) as string[]),
      ...[...js.matchAll(/"(Share again|Reconnect|Update password|Go to tab|Log on|Unpair)"/g)].map((m) => m[1]!),
    ].filter((l) => l && !/[.…]$/.test(l));
    expect(labels.length).toBeGreaterThan(15);
    for (const l of labels) expect({ l, ok: sentenceCase(l) }).toEqual({ l, ok: true });
  });

  test("the product's own name; the panel draws no SAP logo or artwork", () => {
    for (const src of [html, js, icons]) expect(src).not.toMatch(/sap-logo|sapLogo|00b1eb/i);
    // A third party's name says "for SAP", never starts with it (SAP's trademark guidelines; the Web Store's impersonation policy).
    expect(manifest.name).toBe("SAP UI MCP");
    expect(manifest.description).toContain("Not affiliated with SAP SE");
    expect(manifest.description.length).toBeLessThanOrEqual(132);
  });

  test("the toolbar icon opens the side panel; there is no popup and no pause switch", () => {
    expect(manifest.side_panel.default_path).toBe("panel.html");
    expect(manifest.permissions).toContain("sidePanel");
    expect(manifest.action.default_popup).toBeUndefined();
    expect(existsSync(resolve(dir, "popup.html"))).toBe(false);
    expect(html + js).not.toMatch(/Pause sharing|Resume sharing/i);
  });

  test("every icon the panel names exists, and every icon is named", async () => {
    const { ICONS } = (await import(resolve(dir, "icons.js"))) as { ICONS: Record<string, string> };
    const named = new Set(
      [...html.matchAll(/data-icon="(\w+)"/g), ...js.matchAll(/icon\("(\w+)"\)/g), ...js.matchAll(/setIcon\([^,]+, "(\w+)"\)/g), ...js.matchAll(/\bicon: "(\w+)"/g), ...js.matchAll(/setIcon\([^,]+, [^;]*?"(\w+)" : "(\w+)"\)/g), ...js.matchAll(/item\("[^"]+", "(\w+)"/g)].flatMap((m) => m.slice(1)).filter(Boolean) as string[],
    );
    expect(named.size).toBeGreaterThan(10);
    for (const n of named) expect({ n, ok: n in ICONS }).toEqual({ n, ok: true });
    for (const n of Object.keys(ICONS)) expect({ n, named: named.has(n) }).toEqual({ n, named: true });
  });

  test("no dead style: every token is used, every class is in the panel, no rule repeats a more specific one", () => {
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/url\([^)]*\)/g, "");
    for (const v of new Set([...bare.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!))) expect({ v, used: bare.includes(`var(${v}`) }).toEqual({ v, used: true });
    for (const c of new Set([...bare.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]!))) expect({ c, used: new RegExp(`\\b${c}\\b`).test(html + js) }).toEqual({ c, used: true });
    const ruleList = [...bare.matchAll(/^([^{}@\n][^{}\n]*)\{([^{}]*)\}/gm)].map((m) => ({ sels: m[1]!.split(",").map((x) => x.trim()), decls: m[2]!.split(";").map((d) => d.trim()).filter(Boolean) }));
    for (const a of ruleList)
      for (const b of ruleList)
        for (const sa of a.sels)
          for (const sb of b.sels)
            if (a !== b && (sb.endsWith(` ${sa}`) || (sb === sa && ruleList.indexOf(a) < ruleList.indexOf(b)))) {
              expect({ sa, sb, repeated: a.decls.every((d) => b.decls.includes(d)) }).toEqual({ sa, sb, repeated: false });
            }
  });

  test("the extension's home page is the Chrome guide of the docs", () => {
    const u = new URL(manifest.homepage_url);
    expect(u.origin + u.pathname.replace(/\/guides\/.*/, "/")).toBe("https://docs.didro.ai/sap-ui-automation/");
    expect(existsSync(resolve(import.meta.dir, "../../../../docs", `${u.pathname.replace(/^\/sap-ui-automation\//, "")}.md`))).toBe(true);
  });

  test("the settings list every policy line the server sends, logging off included", () => {
    const settings = js.slice(js.indexOf("function renderSettings("), js.indexOf("\n}\n", js.indexOf("function renderSettings(")));
    for (const k of ["p.write", "p.systems", "p.transactions", "p.blocked", "p.logoff"]) expect({ k, shown: settings.includes(k) }).toEqual({ k, shown: true });
  });

  test("a system's row: its menu button sits on the line of its main button (no rule for .more alone reaches it)", () => {
    // .more is each row's menu button (panel.js): a bare .more rule (once the activity's "Show all" link) moved it down.
    expect(css).not.toMatch(/(^|[\s,}])\.more\b/m);
    expect(html).toContain('class="link show-more"');
    expect(rule(".card-actions {")).toContain("align-items: center");
    // A narrow panel: the kind tag gives way only to a name that needs the room (it wraps to a line never shown).
    for (const d of ["flex-wrap: wrap", "height: 20px", "overflow: hidden"]) expect(rule(".card-title {")).toContain(d);
    expect(rule(".card-name {")).toContain("max-width: 100%");
  });

  test("a system that is not reachable: the row says where, and Edit opens the form at the address", () => {
    expect(js).toContain("is not reachable at ${hostOf(x.url)}${chromeCode(x.logonIssue.message)}. Check the address, or edit or remove the system.");
    // The row's issue is announced once: its tab may be gone at once.
    expect(js).toContain("if (issue) announce(issue.text);");
    // A note for an issue the row could not show yet still reads in the user's words (unreachable's text is a function).
    expect(js).toContain('const known = ISSUE[r.reason] && issueOf({ ...x, logonIssue: { reason: r.reason, message: r.message || "" } });');
    expect(js).toMatch(/^  unreachable: \{ type: "error", .*, action: "edit" \},$/m);
    expect(js).toContain('onclick: () => startEdit(x, null, "url")');
    expect(js).toContain('focus === "url" ? $("f-url")');
  });
});

// WCAG 2 contrast of two #rrggbb colours.
function contrast(a: string, b: string): number {
  const lum = (h: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

// Grey text is readable (WCAG AA); a disabled primary button looks disabled; a command is shown whole.
describe("the panel's look, read by a person", () => {
  const token = (block: string, name: string) => block.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))![1]!;

  test("grey text reads at WCAG AA (4.5:1) on the canvas, surfaces and wells, light and dark", () => {
    for (const [mode, block] of [
      ["light", light],
      ["dark", dark],
    ] as const)
      for (const on of ["bg", "surface", "well"]) {
        const ratio = contrast(token(block, "muted"), token(block, on));
        expect({ mode, on, ok: ratio >= 4.5 }).toEqual({ mode, on, ok: true });
      }
  });

  test("text a person reads is muted at the faintest: activity times and placeholders", () => {
    expect(rule(".act-time {")).toContain("color: var(--muted)");
    expect(rule(".input::placeholder")).toContain("color: var(--muted)");
  });

  test("a disabled primary button loses its dark fill", () => {
    const r = rule(".btn.primary:disabled");
    expect(r).toContain("background: var(--well)");
    expect(r).toContain("color: var(--faint)");
  });

  test("a command to copy is shown whole: wrapped, not cut with an ellipsis", () => {
    const r = rule(".copy-line code {");
    expect(r).not.toContain("ellipsis");
    expect(r).not.toContain("nowrap");
    expect(r).toContain("overflow-wrap: anywhere");
  });
});

// The side panel's system rows as Chromium lays them out, at the widths Chrome gives a side panel
// (narrow, default, wide), with long names and a row that shows a note: each row's menu button sits on
// the line of its main button, nothing leaves the panel, and the name keeps its room. The panel is the
// real panel.html with made-up systems, fed through a stand-in for chrome.* (as
// scripts/extension-screenshots.mjs draws it). Runs when SAP_TEST_CHROME names a Chromium binary.
const exe = process.env.SAP_TEST_CHROME;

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
        const body = readFileSync(join(dir, path.replace(/^\/+/, "")));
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
