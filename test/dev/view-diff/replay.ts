/**
 * Re-renders the views of a fidelity capture (test/dev/fidelity) with the
 * readers of this checkout, offline: no SAP system.
 *
 *   SAP GUI scripting  raw.json `hostScreen` -> fullView / compact(fullView(forAgent))   (src/sapgui/format.ts)
 *   DIAG               raw.json (the decoded DiagScreen) -> diagView                      (src/diag/view.ts)
 *   Web GUI            raw.html (the page's body) loaded in a headless Chrome, then the
 *                      page reader (webguiLookInFrame), when SAP_TEST_CHROME is set
 *
 * The DIAG replay re-renders the view only: the screen is the one the
 * decoder of the capture's day made. The Web GUI replay has no SAP style
 * sheet, so what depends on layout (rows on screen, label next to a field)
 * can differ from the live page: diff.ts reports which views are replays.
 *
 *   bun test/dev/view-diff/replay.ts <captureDir> <outDir> [--only <regex>] [--methods sapgui,diag,webgui]
 *
 * Writes <outDir>/<method>/<screen>.{full,compact}.txt. Keep <outDir> outside the repository.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compact } from "../../../src/core/compact.js";
import { diagView } from "../../../src/diag/index.js";
import type { DiagScreen } from "../../../src/diag/screen.js";
import { forAgent, fullView, listsOnly } from "../../../src/sapgui/format.js";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const only = flag("--only");
const methods = (flag("--methods") ?? "sapgui,diag,webgui").split(",");
const [capture = "", out = ""] = args;
if (!capture || !out) {
  console.error("usage: bun test/dev/view-diff/replay.ts <captureDir> <outDir> [--only <regex>] [--methods sapgui,diag,webgui]");
  process.exit(2);
}

const screens = (method: string) =>
  existsSync(join(capture, method))
    ? readdirSync(join(capture, method))
        .filter((s) => !only || new RegExp(only).test(s))
        .sort()
    : [];

function save(method: string, screen: string, full: string, small: string) {
  mkdirSync(join(out, method), { recursive: true });
  writeFileSync(join(out, method, `${screen}.full.txt`), full);
  writeFileSync(join(out, method, `${screen}.compact.txt`), small);
}

const failed: string[] = [];

if (methods.includes("sapgui"))
  for (const s of screens("sapgui")) {
    const p = join(capture, "sapgui", s, "raw.json");
    if (!existsSync(p)) continue;
    try {
      const raw = JSON.parse(readFileSync(p, "utf8")).hostScreen;
      if (!raw) continue;
      const screen = listsOnly(structuredClone(raw));
      save("sapgui", s, fullView(screen), compact(fullView(forAgent(screen))));
    } catch (e) {
      failed.push(`sapgui/${s}: ${(e as Error).message}`);
    }
  }

if (methods.includes("diag"))
  for (const s of screens("diag")) {
    const p = join(capture, "diag", s, "raw.json");
    if (!existsSync(p)) continue;
    try {
      const screen = JSON.parse(readFileSync(p, "utf8")) as DiagScreen;
      if (!screen.windows) continue;
      save("diag", s, diagView(screen, { maxRows: 100_000 }), diagView(screen, { compact: true }));
    } catch (e) {
      failed.push(`diag/${s}: ${(e as Error).message}`);
    }
  }

if (methods.includes("webgui")) {
  const exe = process.env.SAP_TEST_CHROME;
  if (!exe) console.error("webgui: SAP_TEST_CHROME not set, skipped");
  else {
    const { chromium } = await import("playwright-core");
    const { webguiLookInFrame } = await import("../../../src/webgui/index.js");
    const browser = await chromium.launch({ executablePath: exe, headless: true, args: ["--no-sandbox"] });
    for (const s of screens("webgui")) {
      const html = join(capture, "webgui", s, "raw.html");
      const meta = join(capture, "webgui", s, "raw.json");
      if (!existsSync(html) || !existsSync(meta)) continue;
      const m = JSON.parse(readFileSync(meta, "utf8")).meta ?? {};
      const vp = m.viewport ?? { width: 1440, height: 757 };
      const context = await browser.newContext({ viewport: vp });
      try {
        const page = await context.newPage();
        // Nothing leaves the page: the capture's scripts and images point at the capture's server.
        await page.route("**/*", (r) => (r.request().url().startsWith("data:") ? r.continue() : r.abort()));
        const title = String(m.title ?? "").replace(/</g, "&lt;");
        await page.setContent(`<!doctype html><html><head><title>${title}</title></head>${readFileSync(html, "utf8")}</html>`, { waitUntil: "domcontentloaded" });
        const frame = page.mainFrame();
        const full = (await webguiLookInFrame(frame, false)) ?? "";
        const small = (await webguiLookInFrame(frame, true)) ?? "";
        if (full) save("webgui", s, full, small);
        else failed.push(`webgui/${s}: empty view`);
      } catch (e) {
        failed.push(`webgui/${s}: ${(e as Error).message.split("\n")[0]}`);
      } finally {
        await context.close();
      }
    }
    await browser.close();
  }
}

for (const f of failed) console.error(f);
console.log(`replayed into ${out}; ${failed.length} failed`);
