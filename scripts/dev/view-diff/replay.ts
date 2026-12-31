/**
 * Re-renders the views of a fidelity capture (scripts/dev/fidelity) with the
 * readers of this checkout, offline: no SAP system.
 *
 *   SAP GUI scripting  raw.json `hostScreen` -> fullView / compact(fullView(forAgent))   (src/surfaces/sapgui/format.ts)
 *   DIAG               raw.json (the decoded DiagScreen) -> diagView                      (src/surfaces/diag/decoder/view.ts)
 *   Web GUI            raw.html (the page's body) loaded in a headless Chrome, then the
 *                      page reader (webguiLookInFrame), when SAP_TEST_CHROME is set
 *
 * The DIAG replay re-renders the view only: the screen is the one the
 * decoder of the capture's day made. The Web GUI replay has no SAP style
 * sheet, so what depends on layout (rows on screen, label next to a field)
 * can differ from the live page: diff.ts reports which views are replays.
 *
 *   bun scripts/dev/view-diff/replay.ts <captureDir> <outDir> [--only <word|word>] [--methods sapgui,diag,webgui]
 *
 * Writes <outDir>/<method>/<screen>.{full,compact}.txt. Keep <outDir> outside the repository.
 * verdicts.ts reuses the readers below (sapguiViews, diagViews, webguiReplayer).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compact } from "../../../src/view/compact.js";
import { diagView } from "../../../src/surfaces/diag/decoder/index.js";
import type { DiagScreen } from "../../../src/surfaces/diag/decoder/screen.js";
import { forAgent, fullView, listsOnly, shownTexts } from "../../../src/surfaces/sapgui/format.js";
import { sapguiIdentity } from "../../../src/surfaces/sapgui/index.js";
import type { Screen } from "../../../src/surfaces/sapgui/facts.js";
import { onlyFilter } from "../fidelity/corpus.js";

export interface Views {
  full: string;
  compact: string;
}

/** The SAP GUI views of a capture's raw.json `hostScreen`, as the driver renders them. */
export function sapguiViews(hostScreen: Screen): Views {
  const screen = listsOnly(structuredClone(hostScreen));
  // As the driver gives it, from one read: the user only where the capture's screen read names it (captures of
  // 2026-12-04 do not), and the popup's program in the header (the driver knows the main window's from an earlier read).
  const agent = forAgent(screen);
  return { full: fullView(screen), compact: compact(fullView(agent), { identity: sapguiIdentity(screen, { id: "", surface: "sapgui", where: "" }), shown: shownTexts(agent) }) };
}

/** The DIAG views of a capture's decoded screen. */
export function diagViews(screen: DiagScreen): Views {
  return { full: diagView(screen, { maxRows: 100_000 }), compact: diagView(screen, { compact: true }) };
}

/** A headless Chrome that loads a Web GUI capture's raw.html and reads it with the page reader; close() when done. */
export async function webguiReplayer(exe: string): Promise<{ read: (captureScreenDir: string) => Promise<Views | undefined>; close: () => Promise<void> }> {
  const { chromium } = await import("playwright-core");
  const { webguiLookInFrame } = await import("../../../src/surfaces/webgui/index.js");
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ["--no-sandbox"] });
  const read = async (dir: string): Promise<Views | undefined> => {
    const html = join(dir, "raw.html");
    const meta = join(dir, "raw.json");
    if (!existsSync(html) || !existsSync(meta)) return undefined;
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
      return { full, compact: small };
    } finally {
      await context.close();
    }
  };
  return { read, close: () => browser.close() };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args.splice(i, 2)[1] : undefined;
  };
  const only = flag("--only");
  const methods = (flag("--methods") ?? "sapgui,diag,webgui").split(",");
  const [capture = "", out = ""] = args;
  if (!capture || !out) {
    console.error("usage: bun scripts/dev/view-diff/replay.ts <captureDir> <outDir> [--only <word|word>] [--methods sapgui,diag,webgui]");
    process.exit(2);
  }

  const screens = (method: string) =>
    existsSync(join(capture, method))
      ? readdirSync(join(capture, method))
          .filter((s) => !only || onlyFilter(only).test(s))
          .sort()
      : [];

  const save = (method: string, screen: string, v: Views) => {
    mkdirSync(join(out, method), { recursive: true });
    writeFileSync(join(out, method, `${screen}.full.txt`), v.full);
    writeFileSync(join(out, method, `${screen}.compact.txt`), v.compact);
  };

  const failed: string[] = [];

  if (methods.includes("sapgui"))
    for (const s of screens("sapgui")) {
      const p = join(capture, "sapgui", s, "raw.json");
      if (!existsSync(p)) continue;
      try {
        const raw = JSON.parse(readFileSync(p, "utf8")).hostScreen;
        if (!raw) continue;
        save("sapgui", s, sapguiViews(raw));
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
        save("diag", s, diagViews(screen));
      } catch (e) {
        failed.push(`diag/${s}: ${(e as Error).message}`);
      }
    }

  if (methods.includes("webgui")) {
    const exe = process.env.SAP_TEST_CHROME;
    if (!exe) console.error("webgui: SAP_TEST_CHROME not set, skipped");
    else {
      const replayer = await webguiReplayer(exe);
      for (const s of screens("webgui")) {
        try {
          const v = await replayer.read(join(capture, "webgui", s));
          if (!v) continue;
          if (v.full) save("webgui", s, v);
          else failed.push(`webgui/${s}: empty view`);
        } catch (e) {
          failed.push(`webgui/${s}: ${(e as Error).message.split("\n")[0]}`);
        }
      }
      await replayer.close();
    }
  }

  for (const f of failed) console.error(f);
  console.log(`replayed into ${out}; ${failed.length} failed`);
}
