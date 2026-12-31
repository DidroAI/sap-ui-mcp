/**
 * Windows SAP GUI fidelity capture runner: captures BOTH SAP GUI Scripting
 * AND DIAG simultaneously on the exact same live SAP GUI window!
 *
 * Designed to be bundled with `bun build --target=node` into a standalone .mjs
 * and run on Windows where
 * SAP GUI is logged on through the shared DIAG router (/H/127.0.0.1/S/3298/...).
 *
 * For every screen in CLASSIC_CORPUS, saves:
 *   <out>/sapgui/<id>/screenshot.png, look-compact.txt, look-full.txt, raw.json, meta.json
 *   <out>/diag/<id>/screenshot.png,   look-compact.txt, look-full.txt, raw.json, meta.json
 *
 * Where:
 *   - sapgui raw.json = { hostScreen (host-lib.ps1 raw Screen facts), rawComTree (deep unfiltered COM walk) }
 *   - diag   raw.json = sanitizeDiagScreen(DiagScreen, DecodeHealth)
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Driver } from "../../../src/core/types.js";
import { DiagDecoder } from "../../../src/surfaces/diag/decoder/decoder.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import { powershellExe, PsHost } from "../../../src/surfaces/sapgui/host.js";
import { healthOf } from "../../../src/surfaces/diag/hub.js";
import { sapguiDiagSurface } from "../../../src/surfaces/diag/index.js";
import { diagPort } from "../../../src/surfaces/diag/port.js";
import { routerAddress, RouterLink } from "../../../src/surfaces/diag/shared.js";
import { assertSafeAction, CLASSIC_CORPUS, onlyFilter } from "./corpus.js";
import { guardedAct } from "./guarded.js";
import { parseRawComOutput, sanitizeDiagScreen, SAPGUI_RAW_COM_PS } from "./raw-extractors.js";
import { captureIsReusable, classicReadiness, dismissFirstUsePopups, popupValuesFromEnv } from "./screen-state.js";
import type { AuditAction, AuditMethod, CaptureReadiness, ClassicScreenSpec, ScreenRecord } from "./types.js";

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
  const out = get("--out");
  const only = get("--only");
  const limit = get("--limit") ? Number(get("--limit")) : undefined;
  const hostScript = get("--host-script");
  const system = get("--system") ?? "";
  const skipExisting = argv.includes("--skip-existing");
  if (!out) {
    throw new Error("Usage: capture-win.mjs --out <dir> [--only <word|word>] [--limit N] [--host-script <path>] [--system <label>] [--skip-existing]");
  }
  return { out: resolve(out), only: only ? onlyFilter(only) : undefined, limit, hostScript, system, skipExisting };
}

function runRawComDump(psScriptPath: string, rawSessionId: string): Promise<{ json: Record<string, unknown>; nodeCount: number }> {
  return new Promise((res, rej) => {
    const ps = powershellExe(process.env);
    execFile(
      ps,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", psScriptPath],
      {
        env: { ...process.env, AUDIT_SESSION_ID: rawSessionId },
        maxBuffer: 32 * 1024 * 1024,
        timeout: 25_000,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (err) {
          rej(new Error(`raw COM dump failed: ${err.message} ${stderr.trim().slice(0, 200)}`));
          return;
        }
        try {
          res(parseRawComOutput(stdout));
        } catch (e) {
          rej(new Error(`parseRawComOutput failed: ${(e as Error).message}`));
        }
      },
    );
  });
}

function pickDismissAction(view: string): AuditAction {
  const popupBlock = view.split(/^WINDOW wnd\[[1-9]/m).slice(1).join("\n");
  const text = popupBlock || view;
  const asksSave = /do you want to (?:save|post)|\bpost\b|save.*first|save.*changes|save data/i.test(text);
  const asksCancelOrLose = /cancel editing|data will be lost|exit without saving|unsaved data|leave.*without/i.test(text);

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
  if (/log\s*off|logoff/i.test(text)) {
    const noBtn = btns.find((b) => /"No"|\bNo\b/i.test(b.label));
    if (noBtn) return { do: "press", id: noBtn.id };
  }
  return { do: "key", key: 12 };
}

async function resetSapguiToEasyAccess(driver: Driver): Promise<void> {
  for (let i = 0; i < 6; i++) {
    const view = await withTimeout(driver.look({ compact: true }), 15_000, "reset look").catch(() => "");
    if (!view) break;
    if (/^WINDOW wnd\[[1-9]/m.test(view)) {
      const dismiss = pickDismissAction(view);
      assertSafeAction(dismiss);
      await withTimeout(guardedAct(driver, dismiss), 12_000, "dismiss popup").catch(() => "");
      await sleep(300);
      continue;
    }
    if (/^TRANSACTION\s+(?:SESSION_MANAGER|SMEN)\b/m.test(view) || /^WINDOW wnd\[0\]\s+"SAP Easy Access/m.test(view)) {
      return;
    }
    await withTimeout(guardedAct(driver, { do: "okcode", value: "/n" }), 15_000, "okcode /n").catch(() => "");
    await sleep(400);
  }
}

function summarizeWinRaw(method: AuditMethod, rawJson: Record<string, unknown>, rawNodes: number): Record<string, unknown> {
  if (method === "sapgui") {
    const com = (rawJson.rawComTree ?? {}) as Record<string, unknown>;
    const host = (rawJson.hostScreen ?? {}) as Record<string, unknown>;
    const wins = Array.isArray(host.windows) ? (host.windows as Record<string, unknown>[]) : [];
    const hostControls = wins.reduce((n, w) => n + (Array.isArray(w.controls) ? w.controls.length : 0), 0);
    const shells = wins
      .flatMap((w) => (Array.isArray(w.controls) ? (w.controls as Record<string, unknown>[]) : []))
      .filter((c) => c.type === "GuiShell")
      .map((c) => String(c.sub ?? "unknown"));
    return {
      totalNodes: rawNodes,
      hostControls,
      comWindows: Array.isArray(com.windows) ? com.windows.length : 0,
      shellSubtypes: [...new Set(shells)],
    };
  }
  const wins = Array.isArray(rawJson.windows) ? (rawJson.windows as Record<string, unknown>[]) : [];
  const health = (rawJson.health ?? {}) as Record<string, unknown>;
  return {
    totalNodes: rawNodes,
    windows: wins.length,
    damaged: rawJson.damaged === true,
    unreadCount: Array.isArray(rawJson.unread) ? rawJson.unread.length : 0,
    lostBytes: Number(health.lostBytes ?? 0),
  };
}

function writeMethodArtifacts(params: {
  outDir: string;
  method: "sapgui" | "diag";
  system: string;
  spec: ClassicScreenSpec;
  ok: boolean;
  error?: string | undefined;
  stepWarnings: string[];
  compact: string;
  full: string;
  screenshot?: Buffer | undefined;
  rawJson?: Record<string, unknown> | undefined;
  rawNodes: number;
  timings: { lookCompactMs: number; lookFullMs: number; rawDumpMs: number; screenshotMs: number };
  readiness: CaptureReadiness;
}): ScreenRecord {
  const dir = join(params.outDir, params.method, params.spec.id);
  mkdirSync(dir, { recursive: true });
  const rel = (name: string) => `${params.method}/${params.spec.id}/${name}`;

  writeFileSync(join(dir, "look-compact.txt"), params.compact);
  writeFileSync(join(dir, "look-full.txt"), params.full);
  if (params.screenshot && params.screenshot.length > 0) {
    writeFileSync(join(dir, "screenshot.png"), params.screenshot);
  }
  let rawChars = 0;
  if (params.rawJson) {
    const text = JSON.stringify(params.rawJson, null, 2);
    rawChars = text.length;
    writeFileSync(join(dir, "raw.json"), text);
  }

  const compactChars = params.compact.length;
  const fullChars = params.full.length;
  const compactLines = params.compact ? params.compact.split("\n").length : 0;
  const fullLines = params.full ? params.full.split("\n").length : 0;
  const compactTokens = Math.round(compactChars / 4);
  const fullTokens = Math.round(fullChars / 4);
  const compactSavingsPct = fullChars > 0 ? Math.round(((fullChars - compactChars) / fullChars) * 1000) / 10 : 0;

  const record: ScreenRecord = {
    id: params.spec.id,
    method: params.method,
    system: params.system,
    title: params.spec.title,
    domain: params.spec.domain,
    target: params.spec.tcode,
    ...(params.spec.notes ? { notes: params.spec.notes } : {}),
    capturedAt: new Date().toISOString(),
    ok: params.ok && compactChars > 0,
    ...(params.error ? { error: params.error } : {}),
    ...(params.stepWarnings.length ? { stepWarnings: params.stepWarnings } : {}),
    files: {
      ...(params.screenshot && params.screenshot.length > 0 ? { screenshot: rel("screenshot.png") } : {}),
      compact: rel("look-compact.txt"),
      full: rel("look-full.txt"),
      ...(params.rawJson ? { rawJson: rel("raw.json") } : {}),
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
    ...(params.rawJson ? { rawSummary: summarizeWinRaw(params.method, params.rawJson, params.rawNodes) } : {}),
  };

  writeFileSync(join(dir, "meta.json"), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

/** Subscribes to the shared DIAG router so we have direct access to raw DiagScreen + DecodeHealth. */
async function attachRawDiagWatcher(env: Record<string, string | undefined>) {
  const decoders = new Map<number, DiagDecoder>();
  let latestConn = -1;
  const addr = routerAddress(env, diagPort(env.SAP_DIAG_PORT));
  const link = new RouterLink({
    address: addr,
    env,
    client: { name: "fidelity-audit-raw-diag", pid: process.pid },
    handlers: {
      open(c) {
        decoders.set(c.id, new DiagDecoder());
        latestConn = c.id;
      },
      data(id, dir, chunk) {
        let d = decoders.get(id);
        if (!d) {
          d = new DiagDecoder();
          decoders.set(id, d);
        }
        latestConn = id;
        d.push(dir, chunk);
      },
      close(id) {
        decoders.delete(id);
      },
      ready() {},
      lost() {},
      event() {},
      stopped() {},
    },
  });
  await link.connect();
  return {
    latest(): { screen: unknown; health: unknown } | undefined {
      const ids = [...decoders.keys()];
      const cid = decoders.has(latestConn) ? latestConn : ids[ids.length - 1];
      if (cid === undefined) return undefined;
      const d = decoders.get(cid);
      if (!d) return undefined;
      return { screen: d.screen(), health: healthOf([d]) };
    },
    close() {
      link.close();
    },
  };
}

function alreadyCapturedWin(outDir: string, id: string): boolean {
  for (const method of ["sapgui", "diag"] as const) {
    const p = join(outDir, method, id, "meta.json");
    if (!existsSync(p)) return false;
    try {
      if (!captureIsReusable(JSON.parse(readFileSync(p, "utf8")) as Partial<ScreenRecord>, method)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function chainCapturedWin(specs: ClassicScreenSpec[], idx: number, outDir: string): boolean {
  let start = idx;
  while (start > 0 && specs[start]?.fromPrev) start--;
  let end = idx;
  while (end + 1 < specs.length && specs[end + 1]?.fromPrev) end++;
  for (let k = start; k <= end; k++) {
    if (!alreadyCapturedWin(outDir, specs[k]!.id)) return false;
  }
  return true;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  mkdirSync(opts.out, { recursive: true });

  // Write the raw COM walker script next to output so PowerShell can execute it cleanly
  const rawComPsPath = join(opts.out, "_raw-com-dump.ps1");
  writeFileSync(rawComPsPath, SAPGUI_RAW_COM_PS, "utf8");

  const env: Record<string, string | undefined> = { ...process.env, SAP_WRITE: "off" };
  const hostLaunch = opts.hostScript
    ? {
        command: powershellExe(env),
        args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", opts.hostScript],
      }
    : undefined;

  // 1. Open SAP GUI Scripting surface & raw PsHost
  const rawHost = new PsHost(env, hostLaunch);
  const scriptingSurface = sapguiSurface(env, { transport: rawHost });
  const scriptSessions = await scriptingSurface.discover();
  const scriptSession = scriptSessions[0];
  if (!scriptSession) throw new Error("No SAP GUI Scripting session found");
  const scriptDriver = await scriptingSurface.open(scriptSession);
  const rawSessionId = scriptSession.id.replace(/^sapgui:/, "");
  const sys = opts.system || `${scriptSession.system ?? "?"} (${scriptSession.client ?? "?"})`;
  const popupValues = popupValuesFromEnv(env);

  // 2. Open DIAG surface & raw DiagDecoder watcher
  const diagSurface = sapguiDiagSurface(env);
  const diagSessions = await diagSurface.discover();
  const diagSession = diagSessions[0];
  if (!diagSession) throw new Error("No SAP GUI DIAG session found through shared router");
  const diagDriver = await diagSurface.open(diagSession);
  const rawDiag = await attachRawDiagWatcher(env);

  let specs = CLASSIC_CORPUS;
  if (opts.only) specs = specs.filter((s) => opts.only!.test(s.id) || opts.only!.test(s.tcode) || opts.only!.test(s.domain));
  if (opts.limit) specs = specs.slice(0, opts.limit);

  console.log(`Windows SAP GUI (Scripting + DIAG) capture: ${specs.length} screens on ${sys}`);
  console.log(`  Scripting: ${scriptSession.id}`);
  console.log(`  DIAG:      ${diagSession.id}`);

  let okScript = 0;
  let okDiag = 0;

  try {
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i]!;
      if (opts.skipExisting && chainCapturedWin(specs, i, opts.out)) {
        okScript++;
        okDiag++;
        continue;
      }
      const tStart = Date.now();
      const stepWarnings: string[] = [];
      let navOk = true;
      let navError: string | undefined;
      let dismissed: string[] = [];

      try {
        if (!spec.fromPrev && i > 0) {
          await resetSapguiToEasyAccess(scriptDriver);
        }
        for (const step of spec.steps) {
          assertSafeAction(step, { cancelsAfter: spec.cancelsAfter === true });
          try {
            await withTimeout(guardedAct(scriptDriver, step), 25_000, `${spec.id} ${JSON.stringify(step)}`);
          } catch (e) {
            stepWarnings.push(`${JSON.stringify(step)} -> ${(e as Error).message.split("\n")[0]}`);
          }
        }
        // Let DIAG router finish flushing the latest dialog step frames
        await sleep(spec.settleMs ? Math.max(400, spec.settleMs) : 450);
        if (!spec.popupExpected) {
          const cleared = await dismissFirstUsePopups(scriptDriver, popupValues, {
            look: () => withTimeout(scriptDriver.look({ compact: true }), 15_000, `${spec.id} popup look`),
            act: (a) => withTimeout(guardedAct(scriptDriver, a), 15_000, `${spec.id} popup ${JSON.stringify(a)}`),
          });
          dismissed = cleared.dismissed;
          stepWarnings.push(...cleared.warnings);
          // Let the DIAG router flush the frames of the screen behind the popup.
          if (dismissed.length) await sleep(450);
        }
      } catch (e) {
        navOk = false;
        navError = (e as Error).message;
      }

      // Capture shared screenshot once from SAP GUI window
      let screenshot: Buffer | undefined;
      let screenshotMs = 0;
      try {
        const t0 = Date.now();
        screenshot = await withTimeout(scriptDriver.screenshot(), 15_000, `${spec.id} screenshot`);
        screenshotMs = Date.now() - t0;
      } catch (e) {
        stepWarnings.push(`screenshot failed: ${(e as Error).message.split("\n")[0]}`);
      }

      // ---- A. SAP GUI Scripting capture ----
      let sCompact = "";
      let sFull = "";
      let sCompactMs = 0;
      let sFullMs = 0;
      let sRawMs = 0;
      let sRawJson: Record<string, unknown> | undefined;
      let sRawNodes = 0;
      let sError = navError;
      const sWarnings = [...stepWarnings];

      try {
        const t0 = Date.now();
        sCompact = await withTimeout(scriptDriver.look({ compact: true }), 25_000, `${spec.id} sapgui compact`);
        sCompactMs = Date.now() - t0;
      } catch (e) {
        sError = sError ?? `sapgui compact failed: ${(e as Error).message}`;
      }
      try {
        const t0 = Date.now();
        sFull = await withTimeout(scriptDriver.look({ compact: false }), 25_000, `${spec.id} sapgui full`);
        sFullMs = Date.now() - t0;
      } catch (e) {
        sWarnings.push(`sapgui full failed: ${(e as Error).message.split("\n")[0]}`);
      }
      try {
        const t0 = Date.now();
        const hostScreen = await withTimeout(
          rawHost.request<Record<string, unknown>>("screen", { session: rawSessionId }),
          25_000,
          `${spec.id} host screen`,
        ).catch((e) => ({ error: (e as Error).message }));
        const comDump = await runRawComDump(rawComPsPath, rawSessionId).catch((e) => ({
          json: { error: (e as Error).message },
          nodeCount: 0,
        }));
        sRawJson = { hostScreen, rawComTree: comDump.json };
        sRawNodes = comDump.nodeCount;
        sRawMs = Date.now() - t0;
      } catch (e) {
        sWarnings.push(`sapgui raw failed: ${(e as Error).message.split("\n")[0]}`);
      }

      const sReadiness: CaptureReadiness = { ...classicReadiness(sCompact, spec), ...(dismissed.length ? { dismissed } : {}) };
      const sRec = writeMethodArtifacts({
        readiness: sReadiness,
        outDir: opts.out,
        method: "sapgui",
        system: sys,
        spec,
        ok: navOk && sCompact.length > 0,
        error: sError,
        stepWarnings: sWarnings,
        compact: sCompact,
        full: sFull,
        screenshot,
        rawJson: sRawJson,
        rawNodes: sRawNodes,
        timings: { lookCompactMs: sCompactMs, lookFullMs: sFullMs, rawDumpMs: sRawMs, screenshotMs },
      });
      if (sRec.ok) okScript++;

      // ---- B. DIAG capture on the exact same screen ----
      let dCompact = "";
      let dFull = "";
      let dCompactMs = 0;
      let dFullMs = 0;
      let dRawMs = 0;
      let dRawJson: Record<string, unknown> | undefined;
      let dRawNodes = 0;
      let dError = navError;
      const dWarnings = [...stepWarnings];

      try {
        const t0 = Date.now();
        dCompact = await withTimeout(diagDriver.look({ compact: true }), 15_000, `${spec.id} diag compact`);
        dCompactMs = Date.now() - t0;
      } catch (e) {
        dError = dError ?? `diag compact failed: ${(e as Error).message}`;
      }
      try {
        const t0 = Date.now();
        dFull = await withTimeout(diagDriver.look({ compact: false }), 15_000, `${spec.id} diag full`);
        dFullMs = Date.now() - t0;
      } catch (e) {
        dWarnings.push(`diag full failed: ${(e as Error).message.split("\n")[0]}`);
      }
      try {
        const t0 = Date.now();
        const latest = rawDiag.latest();
        const sanitized = sanitizeDiagScreen(latest?.screen, latest?.health);
        dRawJson = sanitized.json;
        dRawNodes = sanitized.nodeCount;
        dRawMs = Date.now() - t0;
      } catch (e) {
        dWarnings.push(`diag raw failed: ${(e as Error).message.split("\n")[0]}`);
      }

      const dReadiness: CaptureReadiness = { ...classicReadiness(dCompact, spec), ...(dismissed.length ? { dismissed } : {}) };
      const dRec = writeMethodArtifacts({
        readiness: dReadiness,
        outDir: opts.out,
        method: "diag",
        system: sys,
        spec,
        ok: navOk && dCompact.length > 0,
        error: dError,
        stepWarnings: dWarnings,
        compact: dCompact,
        full: dFull,
        screenshot,
        rawJson: dRawJson,
        rawNodes: dRawNodes,
        timings: { lookCompactMs: dCompactMs, lookFullMs: dFullMs, rawDumpMs: dRawMs, screenshotMs },
      });
      if (dRec.ok) okDiag++;

      if (spec.cleanup?.length) {
        for (const step of spec.cleanup) {
          assertSafeAction(step, { cancelsAfter: true });
          await withTimeout(guardedAct(scriptDriver, step), 12_000, `${spec.id} cleanup`).catch(() => "");
          await sleep(250);
        }
      }

      const dt = ((Date.now() - tStart) / 1000).toFixed(1);
      const warn = stepWarnings.length ? ` [${stepWarnings.length} warn]` : "";
      console.log(
        `[${String(i + 1).padStart(2)}/${specs.length}] ${spec.id.padEnd(26)} SG:${!sRec.ok ? "NO" : sReadiness.ready ? "OK" : "OFF"} ${String(sRec.metrics.compactLines).padStart(4)}L/${String(sRec.metrics.compactChars).padStart(5)}ch | DIAG:${!dRec.ok ? "NO" : dReadiness.ready ? "OK" : "OFF"} ${String(dRec.metrics.compactLines).padStart(4)}L/${String(dRec.metrics.compactChars).padStart(5)}ch ${dt}s${warn}`,
      );
    }
  } finally {
    await resetSapguiToEasyAccess(scriptDriver).catch(() => {});
    rawDiag.close();
    await diagDriver.close?.();
    await scriptDriver.close?.();
    await rawHost.close();
  }
  console.log(`Windows done: Scripting ${okScript}/${specs.length} OK, DIAG ${okDiag}/${specs.length} OK`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
