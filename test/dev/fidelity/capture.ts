/**
 * Browser fidelity capture runner for Web GUI and Fiori (SAP-1 / SAP-2).
 *
 * Walks CLASSIC_CORPUS (Web GUI) or FIORI_CORPUS (Fiori) deterministically
 * without an agent, saving per screen into a private (gitignored) directory:
 *   - screenshot.png
 *   - look-compact.txt (what the agent sees by default)
 *   - look-full.txt    (pre-compaction full view)
 *   - raw.json         (raw DOM / Lightspeed / UI5 registry dump)
 *   - raw.html         (stripped & password-masked HTML snapshot)
 *   - meta.json        (timing, metrics, step warnings, raw summary)
 *
 * Usage:
 *   SAP_CHROME_CDP=http://127.0.0.1:9431 bun test/dev/fidelity/capture.ts --method webgui --out ~/sap-audit/run1
 *   SAP_CHROME_CDP=http://127.0.0.1:9432 bun test/dev/fidelity/capture.ts --method fiori  --out ~/sap-audit/run1
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { normalizeAction } from "../../../src/core/action.js";
import type { Driver, SessionInfo } from "../../../src/core/types.js";
import { fioriSurface } from "../../../src/fiori/index.js";
import { webguiSurface } from "../../../src/webgui/index.js";
import { assertSafeAction, CLASSIC_CORPUS, FIORI_CORPUS, S4_WEBGUI_CORPUS } from "./corpus.js";
import { extractFioriRaw, extractWebguiRaw, findWebguiFrame } from "./raw-extractors.js";
import { captureIsReusable, classicReadiness, dismissFirstUsePopups, popupValuesFromEnv } from "./screen-state.js";
import type { AuditAction, AuditMethod, CaptureReadiness, ClassicScreenSpec, FioriScreenSpec, ScreenRecord } from "./types.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((res, rej) => {
    const t = setTimeout(() => rej(new Error(`Timeout after ${ms} ms (${label})`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        res(v);
      },
      (e) => {
        clearTimeout(t);
        rej(e);
      },
    );
  });
}

function parseArgs(argv: string[]) {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const method = get("--method") as "webgui" | "fiori" | undefined;
  const out = get("--out");
  const only = get("--only");
  const limit = get("--limit") ? Number(get("--limit")) : undefined;
  const system = get("--system");
  const corpus = get("--corpus");
  const skipExisting = argv.includes("--skip-existing");
  if ((method !== "webgui" && method !== "fiori") || !out) {
    throw new Error("Usage: capture.ts --method webgui|fiori --out <dir> [--corpus classic|s4-webgui] [--only <regex>] [--limit N] [--system ecc|s4] [--skip-existing]");
  }
  return { method, out: resolve(out), corpus, only: only ? new RegExp(only, "i") : undefined, limit, system, skipExisting };
}

function findMatchingPage(browser: Browser, method: "webgui" | "fiori"): Page {
  const pages = browser.contexts().flatMap((c) => c.pages());
  const match =
    method === "webgui"
      ? pages.find((p) => /webgui/i.test(p.url())) ?? pages.find((p) => !p.url().startsWith("about:"))
      : pages.find((p) => /\/flp|FioriLaunchpad/i.test(p.url())) ?? pages.find((p) => !p.url().startsWith("about:"));
  if (!match) throw new Error(`No ${method} page found on CDP browser (${pages.map((p) => p.url()).join(", ")})`);
  return match;
}

/** Find a safe dismiss button on an unexpected confirmation popup without ever clicking Save/Post. */
function pickDismissAction(view: string): AuditAction {
  const popupBlock = view.split(/^WINDOW wnd\[[1-9]/m).slice(1).join("\n");
  const text = popupBlock || view;
  const asksSave = /do you want to save|save.*first|save.*changes|save data/i.test(text);
  const asksCancelOrLose = /cancel editing|data will be lost|exit without saving|unsaved data|leave.*without/i.test(text);

  // Extract popup buttons like: SPOP-OPTION2  button  "No"
  const btns: { id: string; label: string }[] = [];
  for (const line of text.split("\n")) {
    const m = /^(\S+)\s+button\s+(.+)$/i.exec(line.trim());
    if (m?.[1] && m[2]) btns.push({ id: m[1], label: m[2] });
  }
  if (asksSave) {
    const noBtn = btns.find((b) => /"No"|\bNo\b/i.test(b.label) && !/yes|save/i.test(b.label));
    if (noBtn) return { do: "press", id: noBtn.id };
  }
  if (asksCancelOrLose) {
    const yesBtn = btns.find((b) => /"Yes"|\bYes\b/i.test(b.label) && !/save/i.test(b.label));
    if (yesBtn) return { do: "press", id: yesBtn.id };
  }
  // Never press Yes on a Log Off popup!
  if (/log\s*off|logoff/i.test(text)) {
    const noBtn = btns.find((b) => /"No"|\bNo\b/i.test(b.label));
    if (noBtn) return { do: "press", id: noBtn.id };
  }
  return { do: "key", key: 12 };
}

async function resetWebguiToEasyAccess(driver: Driver): Promise<void> {
  for (let i = 0; i < 6; i++) {
    const view = await withTimeout(driver.look({ compact: true }), 15_000, "reset look").catch(() => "");
    if (!view) break;
    if (/^WINDOW wnd\[[1-9]/m.test(view)) {
      const dismiss = pickDismissAction(view);
      assertSafeAction(dismiss);
      await withTimeout(driver.act(normalizeAction(dismiss)), 12_000, "dismiss popup").catch(() => "");
      await sleep(300);
      continue;
    }
    if (/^TRANSACTION\s+(?:SESSION_MANAGER|SMEN)\b/m.test(view) || /^WINDOW wnd\[0\]\s+"SAP Easy Access/m.test(view)) {
      return;
    }
    await withTimeout(driver.act(normalizeAction({ do: "okcode", value: "/n" })), 15_000, "okcode /n").catch(() => "");
    await sleep(400);
  }
}

/** Lines every launchpad page has, app or not: the view header and the shell bar. */
const FIORI_CHROME_LINE = /^(FIORI |PAGE |ShellBarButton |Avatar #userActionsMenuHeaderButton|Button #sideMenuExpandCollapseBtn|Button #backBtn\b|ShellAppTitle )/;

/** Counts view lines that come from the app, not from the shell chrome. */
export function fioriAppLines(view: string): number {
  return view.split("\n").filter((l) => l.trim() && !FIORI_CHROME_LINE.test(l)).length;
}

export type FioriReadiness = { view: string; ready: boolean; reason?: string; appLines: number };

const APP_NOT_OPENED = /couldn't be opened|could not be opened|Could not open app/i;

/**
 * Waits until the app itself has rendered: some lines beyond the shell chrome,
 * stable over two looks. A shell-only page once passed as ready because the
 * chrome alone is over 200 characters, which captured 12 blank apps as ok.
 * Stops early when the launchpad shows "couldn't be opened" or falls back to
 * the home page.
 */
async function waitFioriReady(
  page: Page,
  driver: Driver,
  opts: { embeddedWebgui?: boolean; targetHash?: string; timeoutMs?: number } = {},
): Promise<FioriReadiness> {
  const deadline = Date.now() + (opts.timeoutMs ?? 60_000);
  const wantsHome = !!opts.targetHash?.startsWith("#Shell-home");
  let lastLen = -1;
  let lastFrameLen = -1;
  let stableCount = 0;
  let latestView = "";
  const result = (ready: boolean, reason?: string): FioriReadiness => ({
    view: latestView,
    ready,
    ...(reason ? { reason } : {}),
    appLines: fioriAppLines(latestView),
  });
  while (Date.now() < deadline) {
    await sleep(1100);
    const shellOk = await page
      .evaluate(() => !!(window as unknown as { sap?: { ushell?: { Container?: unknown } } }).sap?.ushell?.Container)
      .catch(() => false);
    if (!shellOk) continue;
    let frameLen = -1;
    if (opts.embeddedWebgui) {
      const f = await findWebguiFrame(page).catch(() => null);
      const isChild = !!f && f !== page.mainFrame();
      frameLen = isChild
        ? await f!
            .evaluate(() =>
              document.querySelector("#ToolbarOkCode, [data-ls], [lsdata]") ? (document.body?.innerText ?? "").length : -1,
            )
            .catch(() => -1)
        : -1;
      if (frameLen < 0) {
        // The error dialog sits in the launchpad, not in a frame: read the view too, so the reason says what is on show.
        latestView = await withTimeout(driver.look({ compact: true }), 15_000, "fiori settle look").catch(() => latestView);
        const failed =
          APP_NOT_OPENED.test(latestView) ||
          (await page.evaluate(() => /couldn't be opened|could not be opened/i.test(document.body?.innerText ?? "")).catch(() => false));
        if (failed) return result(false, "launchpad error: the app couldn't be opened");
        continue;
      }
    }
    latestView = await withTimeout(driver.look({ compact: true }), 15_000, "fiori settle look").catch(() => latestView);
    if (APP_NOT_OPENED.test(latestView)) return result(false, "launchpad error: the app couldn't be opened");
    if (!wantsHome && /^FIORI\s+Shell-home\b/m.test(latestView) && /^POPUP /m.test(latestView)) {
      return result(false, "launchpad fell back to the home page with a popup");
    }
    const appLines = fioriAppLines(latestView);
    const viewStable = appLines >= 3 && Math.abs(latestView.length - lastLen) < 20;
    // An embedded Web GUI or Web Dynpro frame can render content the view does not read
    // (MDG inbox): a stable frame counts as loaded, and the analysis then measures the gap.
    const frameStable = frameLen >= 200 && Math.abs(frameLen - lastFrameLen) < 20;
    if (viewStable || frameStable) {
      stableCount++;
      if (stableCount >= 2) {
        return result(true, viewStable ? undefined : `frame rendered; the view has ${appLines} app lines`);
      }
    } else {
      stableCount = 0;
    }
    lastLen = latestView.length;
    lastFrameLen = frameLen;
  }
  return result(false, `app content did not render within ${Math.round((opts.timeoutMs ?? 60_000) / 1000)} s (${fioriAppLines(latestView)} app lines)`);
}

function summarizeRaw(method: AuditMethod, rawJson: Record<string, unknown>, rawNodes: number): Record<string, unknown> {
  if (method === "webgui") {
    const els = Array.isArray(rawJson.elements) ? (rawJson.elements as Record<string, unknown>[]) : [];
    const visibleCount = els.filter((e) => e.visible === true).length;
    const iframes = Array.isArray(rawJson.iframes) ? rawJson.iframes.length : 0;
    const orphans = Array.isArray(rawJson.orphanTexts) ? rawJson.orphanTexts.length : 0;
    const visibleListboxes = els.filter(
      (e) =>
        e.visible === true &&
        (e.role === "listbox" || e.ct === "LIB" || String(e.cls ?? "").includes("lsListbox")),
    ).length;
    return { totalNodes: rawNodes, visibleNodes: visibleCount, iframes, orphanTexts: orphans, visibleListboxes };
  }
  if (method === "fiori") {
    const ctrls = Array.isArray(rawJson.controls) ? (rawJson.controls as Record<string, unknown>[]) : [];
    const nonUi5 = Array.isArray(rawJson.nonUi5Elements) ? rawJson.nonUi5Elements.length : 0;
    const hasEmbedded = !!rawJson.embeddedWebgui;
    return {
      totalNodes: rawNodes,
      ui5Controls: ctrls.length,
      nonUi5Elements: nonUi5,
      hasEmbeddedWebgui: hasEmbedded,
      ui5Version: rawJson.ui5Version ?? "",
    };
  }
  return { totalNodes: rawNodes };
}

function writeScreenArtifacts(params: {
  outDir: string;
  method: AuditMethod;
  system: string;
  id: string;
  title: string;
  domain: ScreenRecord["domain"];
  target: string;
  notes?: string | undefined;
  ok: boolean;
  error?: string | undefined;
  stepWarnings: string[];
  compact: string;
  full: string;
  screenshot?: Buffer | undefined;
  rawJson?: Record<string, unknown> | undefined;
  rawHtml?: string | undefined;
  rawNodes: number;
  timings: { lookCompactMs: number; lookFullMs: number; rawDumpMs: number; screenshotMs: number };
  readiness: CaptureReadiness;
}): ScreenRecord {
  const dir = join(params.outDir, params.method, params.id);
  mkdirSync(dir, { recursive: true });
  const rel = (name: string) => `${params.method}/${params.id}/${name}`;

  writeFileSync(join(dir, "look-compact.txt"), params.compact);
  writeFileSync(join(dir, "look-full.txt"), params.full);
  if (params.screenshot && params.screenshot.length > 0) {
    writeFileSync(join(dir, "screenshot.png"), params.screenshot);
  }
  let rawChars = 0;
  if (params.rawJson) {
    const text = JSON.stringify(params.rawJson, null, 2);
    rawChars += text.length;
    writeFileSync(join(dir, "raw.json"), text);
  }
  if (params.rawHtml) {
    rawChars += params.rawHtml.length;
    writeFileSync(join(dir, "raw.html"), params.rawHtml);
  }

  const compactChars = params.compact.length;
  const fullChars = params.full.length;
  const compactLines = params.compact ? params.compact.split("\n").length : 0;
  const fullLines = params.full ? params.full.split("\n").length : 0;
  const compactTokens = Math.round(compactChars / 4);
  const fullTokens = Math.round(fullChars / 4);
  const compactSavingsPct = fullChars > 0 ? Math.round(((fullChars - compactChars) / fullChars) * 1000) / 10 : 0;

  const record: ScreenRecord = {
    id: params.id,
    method: params.method,
    system: params.system,
    title: params.title,
    domain: params.domain,
    target: params.target,
    ...(params.notes ? { notes: params.notes } : {}),
    capturedAt: new Date().toISOString(),
    ok: params.ok,
    ...(params.error ? { error: params.error } : {}),
    ...(params.stepWarnings.length ? { stepWarnings: params.stepWarnings } : {}),
    files: {
      ...(params.screenshot && params.screenshot.length > 0 ? { screenshot: rel("screenshot.png") } : {}),
      compact: rel("look-compact.txt"),
      full: rel("look-full.txt"),
      ...(params.rawJson ? { rawJson: rel("raw.json") } : {}),
      ...(params.rawHtml ? { rawHtml: rel("raw.html") } : {}),
      meta: rel("meta.json"),
    },
    metrics: {
      compactChars,
      compactLines,
      compactTokens,
      fullChars,
      fullLines,
      fullTokens,
      rawChars,
      rawNodes: params.rawNodes,
      compactSavingsPct,
      viewElements: 0,
      tokensPerElement: 0,
      ...params.timings,
    },
    anomalies: [],
    readiness: params.readiness,
    ...(params.rawJson ? { rawSummary: summarizeRaw(params.method, params.rawJson, params.rawNodes) } : {}),
  };

  writeFileSync(join(dir, "meta.json"), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

function alreadyCaptured(outDir: string, method: AuditMethod, id: string): boolean {
  const metaPath = join(outDir, method, id, "meta.json");
  if (!existsSync(metaPath)) return false;
  try {
    return captureIsReusable(JSON.parse(readFileSync(metaPath, "utf8")) as Partial<ScreenRecord>, method);
  } catch {
    return false;
  }
}

/** True if `specs[i]` and every screen in its contiguous `fromPrev` chain are already captured. */
function chainCaptured<T extends { id: string; fromPrev?: boolean }>(
  specs: T[],
  idx: number,
  done: (id: string) => boolean,
): boolean {
  let start = idx;
  while (start > 0 && specs[start]?.fromPrev) start--;
  let end = idx;
  while (end + 1 < specs.length && specs[end + 1]?.fromPrev) end++;
  for (let k = start; k <= end; k++) {
    if (!done(specs[k]!.id)) return false;
  }
  return true;
}

async function runWebgui(outDir: string, specs: ClassicScreenSpec[], systemLabel: string, skipExisting: boolean) {
  const cdp = process.env.SAP_CHROME_CDP || "http://127.0.0.1:9431";
  const env = { ...process.env, SAP_CHROME_CDP: cdp, SAP_SURFACES: "webgui", SAP_WRITE: "off" };
  const surface = webguiSurface(env);
  const sessions = await surface.discover();
  const session: SessionInfo | undefined = sessions[0];
  if (!session) throw new Error(`No Web GUI session found on ${cdp}`);
  const driver = await surface.open(session);
  const browser = await chromium.connectOverCDP(cdp, { noDefaults: true });
  const page = findMatchingPage(browser, "webgui");
  const sys = systemLabel || `${session.system ?? "?"} (${session.client ?? "?"})`;
  const popupValues = popupValuesFromEnv(env);

  console.log(`Web GUI capture: ${specs.length} screens on ${sys} (${cdp}) -> ${outDir}`);
  let okCount = 0;
  let skipped = 0;
  try {
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i]!;
      if (skipExisting && chainCaptured(specs, i, (id) => alreadyCaptured(outDir, "webgui", id))) {
        okCount++;
        skipped++;
        continue;
      }
      const tStart = Date.now();
      const stepWarnings: string[] = [];
      let ok = true;
      let error: string | undefined;
      let dismissed: string[] = [];

      try {
        if (!spec.fromPrev && i > 0) {
          await resetWebguiToEasyAccess(driver);
        }
        for (const step of spec.steps) {
          assertSafeAction(step, { cancelsAfter: spec.cancelsAfter === true });
          try {
            await withTimeout(driver.act(normalizeAction(step)), 25_000, `${spec.id} ${JSON.stringify(step)}`);
          } catch (e) {
            stepWarnings.push(`${JSON.stringify(step)} -> ${(e as Error).message.split("\n")[0]}`);
          }
        }
        if (spec.settleMs) await sleep(spec.settleMs);
        if (!spec.popupExpected) {
          const cleared = await dismissFirstUsePopups(driver, popupValues, {
            look: () => withTimeout(driver.look({ compact: true }), 15_000, `${spec.id} popup look`),
            act: (a) => withTimeout(driver.act(normalizeAction(a)), 15_000, `${spec.id} popup ${JSON.stringify(a)}`),
          });
          dismissed = cleared.dismissed;
          stepWarnings.push(...cleared.warnings);
        }
      } catch (e) {
        ok = false;
        error = (e as Error).message;
      }

      let compact = "";
      let full = "";
      let screenshot: Buffer | undefined;
      let rawJson: Record<string, unknown> | undefined;
      let rawHtml: string | undefined;
      let rawNodes = 0;
      const timings = { lookCompactMs: 0, lookFullMs: 0, rawDumpMs: 0, screenshotMs: 0 };

      try {
        const t0 = Date.now();
        compact = await withTimeout(driver.look({ compact: true }), 20_000, `${spec.id} compact`);
        timings.lookCompactMs = Date.now() - t0;
      } catch (e) {
        ok = false;
        error = error ?? `compact look failed: ${(e as Error).message}`;
      }
      try {
        const t0 = Date.now();
        full = await withTimeout(driver.look({ compact: false }), 20_000, `${spec.id} full`);
        timings.lookFullMs = Date.now() - t0;
      } catch (e) {
        stepWarnings.push(`full look failed: ${(e as Error).message.split("\n")[0]}`);
      }
      try {
        const t0 = Date.now();
        screenshot = await withTimeout(page.screenshot({ type: "png" }), 15_000, `${spec.id} screenshot`);
        timings.screenshotMs = Date.now() - t0;
      } catch (e) {
        stepWarnings.push(`screenshot failed: ${(e as Error).message.split("\n")[0]}`);
      }
      try {
        const t0 = Date.now();
        const raw = await withTimeout(extractWebguiRaw(page), 20_000, `${spec.id} raw`);
        rawJson = raw.json;
        rawHtml = raw.html;
        rawNodes = raw.nodeCount;
        timings.rawDumpMs = Date.now() - t0;
      } catch (e) {
        stepWarnings.push(`raw dump failed: ${(e as Error).message.split("\n")[0]}`);
      }

      if (spec.cleanup?.length) {
        for (const step of spec.cleanup) {
          assertSafeAction(step, { cancelsAfter: true });
          await withTimeout(driver.act(normalizeAction(step)), 12_000, `${spec.id} cleanup`).catch(() => "");
          await sleep(250);
        }
      }

      const readiness: CaptureReadiness = {
        ...classicReadiness(compact, spec),
        ...(dismissed.length ? { dismissed } : {}),
      };
      const rec = writeScreenArtifacts({
        readiness,
        outDir,
        method: "webgui",
        system: sys,
        id: spec.id,
        title: spec.title,
        domain: spec.domain,
        target: spec.tcode,
        notes: spec.notes,
        ok: ok && compact.length > 0,
        error,
        stepWarnings,
        compact,
        full,
        screenshot,
        rawJson,
        rawHtml,
        rawNodes,
        timings,
      });
      if (rec.ok) okCount++;
      const dt = ((Date.now() - tStart) / 1000).toFixed(1);
      const warn = stepWarnings.length ? ` [${stepWarnings.length} warn]` : "";
      console.log(
        `[${String(i + 1).padStart(2)}/${specs.length}] webgui/${spec.id.padEnd(26)} ${!rec.ok ? "FAIL" : readiness.ready ? "OK  " : "OFF "} ${String(rec.metrics.compactLines).padStart(4)}L ${String(rec.metrics.compactChars).padStart(6)}ch raw=${String(rawNodes).padStart(4)} ${dt}s${warn}`,
      );
    }
  } finally {
    await resetWebguiToEasyAccess(driver).catch(() => {});
    await driver.close?.();
    await browser.close().catch(() => {});
  }
  console.log(`Web GUI done: ${okCount}/${specs.length} OK (${skipped} kept from an earlier run; OFF = not on the target, see meta.json readiness)`);
}

async function runFiori(outDir: string, specs: FioriScreenSpec[], systemLabel: string, skipExisting: boolean) {
  const cdp = process.env.SAP_CHROME_CDP || "http://127.0.0.1:9432";
  const env = { ...process.env, SAP_CHROME_CDP: cdp, SAP_SURFACES: "fiori", SAP_WRITE: "off" };
  const surface = fioriSurface(env);
  const sessions = await surface.discover();
  const session: SessionInfo | undefined = sessions[0];
  if (!session) throw new Error(`No Fiori session found on ${cdp}`);
  const driver = await surface.open(session);
  const browser = await chromium.connectOverCDP(cdp, { noDefaults: true });
  const page = findMatchingPage(browser, "fiori");
  const baseUrl = page.url().split("#")[0] || "https://localhost:44300/sap/bc/ui2/flp?sap-client=300&sap-language=EN";
  const sys = systemLabel || `${session.system ?? "?"} (${session.client ?? "?"})`;

  console.log(`Fiori capture: ${specs.length} screens on ${sys} (${cdp}) -> ${outDir}`);
  let okCount = 0;
  let skipped = 0;
  try {
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i]!;
      if (skipExisting && chainCaptured(specs, i, (id) => alreadyCaptured(outDir, "fiori", id))) {
        okCount++;
        skipped++;
        continue;
      }
      const tStart = Date.now();
      const stepWarnings: string[] = [];
      let ok = true;
      let error: string | undefined;
      let loaded: FioriReadiness | undefined;

      try {
        if (!spec.fromPrev && spec.app) {
          const targetUrl = `${baseUrl}${spec.app}`;
          const waitOpts = { targetHash: spec.app, ...(spec.embeddedWebgui ? { embeddedWebgui: true } : {}) };
          const open = async () => {
            await page.goto("about:blank", { waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => {});
            await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 45_000 });
            return waitFioriReady(page, driver, waitOpts);
          };
          let r = await open();
          if (!r.ready) {
            stepWarnings.push(`first load not ready (${r.reason}); retrying once`);
            r = await open();
          }
          if (!r.ready) {
            ok = false;
            error = `app not loaded: ${r.reason}`;
          }
          loaded = r;
        }
        if (spec.steps?.length) {
          for (const step of spec.steps) {
            assertSafeAction(step, { cancelsAfter: !!spec.cleanup?.length });
            try {
              await withTimeout(driver.act(normalizeAction(step)), 25_000, `${spec.id} ${JSON.stringify(step)}`);
            } catch (e) {
              stepWarnings.push(`${JSON.stringify(step)} -> ${(e as Error).message.split("\n")[0]}`);
            }
          }
          await sleep(spec.settleMs ?? 1200);
        } else if (spec.settleMs) {
          await sleep(spec.settleMs);
        }
      } catch (e) {
        ok = false;
        error = (e as Error).message;
      }

      let compact = "";
      let full = "";
      let screenshot: Buffer | undefined;
      let rawJson: Record<string, unknown> | undefined;
      let rawHtml: string | undefined;
      let rawNodes = 0;
      const timings = { lookCompactMs: 0, lookFullMs: 0, rawDumpMs: 0, screenshotMs: 0 };

      try {
        const t0 = Date.now();
        compact = await withTimeout(driver.look({ compact: true }), 25_000, `${spec.id} compact`);
        timings.lookCompactMs = Date.now() - t0;
      } catch (e) {
        ok = false;
        error = error ?? `compact look failed: ${(e as Error).message}`;
      }
      try {
        const t0 = Date.now();
        full = await withTimeout(driver.look({ compact: false }), 25_000, `${spec.id} full`);
        timings.lookFullMs = Date.now() - t0;
      } catch (e) {
        stepWarnings.push(`full look failed: ${(e as Error).message.split("\n")[0]}`);
      }
      try {
        const t0 = Date.now();
        screenshot = await withTimeout(page.screenshot({ type: "png" }), 15_000, `${spec.id} screenshot`);
        timings.screenshotMs = Date.now() - t0;
      } catch (e) {
        stepWarnings.push(`screenshot failed: ${(e as Error).message.split("\n")[0]}`);
      }
      try {
        const t0 = Date.now();
        const raw = await withTimeout(extractFioriRaw(page), 25_000, `${spec.id} raw`);
        rawJson = raw.json;
        rawHtml = raw.html;
        rawNodes = raw.nodeCount;
        timings.rawDumpMs = Date.now() - t0;
      } catch (e) {
        stepWarnings.push(`raw dump failed: ${(e as Error).message.split("\n")[0]}`);
      }

      if (spec.cleanup?.length) {
        for (const step of spec.cleanup) {
          assertSafeAction(step, { cancelsAfter: true });
          await withTimeout(driver.act(normalizeAction(step)), 12_000, `${spec.id} cleanup`).catch(() => "");
          await sleep(400);
        }
      }

      const appLines = fioriAppLines(compact);
      const readiness: CaptureReadiness =
        loaded && !loaded.ready
          ? { ready: false, reason: loaded.reason ?? "app not loaded", appLines }
          : loaded?.reason && /frame rendered/.test(loaded.reason)
            ? { ready: true, reason: loaded.reason, appLines }
            : appLines >= 3
              ? { ready: true, appLines }
              : { ready: false, reason: `${appLines} app lines at capture time`, appLines };
      const rec = writeScreenArtifacts({
        readiness,
        outDir,
        method: "fiori",
        system: sys,
        id: spec.id,
        title: spec.title,
        domain: spec.domain,
        target: spec.app ?? "(same app)",
        notes: spec.notes,
        ok: ok && compact.length > 0,
        error,
        stepWarnings,
        compact,
        full,
        screenshot,
        rawJson,
        rawHtml,
        rawNodes,
        timings,
      });
      if (rec.ok) okCount++;
      const dt = ((Date.now() - tStart) / 1000).toFixed(1);
      const warn = stepWarnings.length ? ` [${stepWarnings.length} warn]` : "";
      console.log(
        `[${String(i + 1).padStart(2)}/${specs.length}] fiori/${spec.id.padEnd(28)} ${!rec.ok ? "FAIL" : readiness.ready ? "OK  " : "OFF "} ${String(rec.metrics.compactLines).padStart(4)}L ${String(rec.metrics.compactChars).padStart(6)}ch raw=${String(rawNodes).padStart(4)} ${dt}s${warn}`,
      );
    }
  } finally {
    await page.goto(`${baseUrl}#Shell-home`, { waitUntil: "domcontentloaded", timeout: 20_000 }).catch(() => {});
    await driver.close?.();
    await browser.close().catch(() => {});
  }
  console.log(`Fiori done: ${okCount}/${specs.length} OK (${skipped} kept from an earlier run)`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  mkdirSync(opts.out, { recursive: true });
  if (opts.method === "webgui") {
    let specs = opts.corpus === "s4-webgui" ? S4_WEBGUI_CORPUS : CLASSIC_CORPUS;
    if (opts.only) specs = specs.filter((s) => opts.only!.test(s.id) || opts.only!.test(s.tcode) || opts.only!.test(s.domain));
    if (opts.limit) specs = specs.slice(0, opts.limit);
    await runWebgui(opts.out, specs, opts.system ?? "", opts.skipExisting);
  } else {
    let specs = FIORI_CORPUS;
    if (opts.only) specs = specs.filter((s) => opts.only!.test(s.id) || opts.only!.test(s.app ?? "") || opts.only!.test(s.domain));
    if (opts.limit) specs = specs.slice(0, opts.limit);
    await runFiori(opts.out, specs, opts.system ?? "", opts.skipExisting);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
