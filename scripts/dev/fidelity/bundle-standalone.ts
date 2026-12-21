/**
 * Bundles a fidelity audit capture directory into a single 100% self-contained
 * HTML file (no external JS/CSS/image files), suitable for opening standalone
 * or sharing as a single-file HTML artifact.
 *
 * - Deduplicates identical screenshots (e.g. sapgui + diag share the same PNG)
 *   and re-encodes them as crisp WebP (falling back to PNG if ffmpeg is absent).
 * - Gzip-compresses the manifest + all 4 methods' views & raw dumps into a
 *   base64 payload unpacked in-browser via native DecompressionStream('gzip').
 *
 * Usage:
 *   bun scripts/dev/fidelity/bundle-standalone.ts <captureDir> <outHtmlPath>
 */
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { finalizeRun } from "./analyze.js";
import { buildHtmlReport } from "./report.js";
import type { AuditMethod, RunManifest } from "./types.js";

const execFileAsync = promisify(execFile);

async function compressScreenshotToDataUrl(pngPath: string): Promise<string> {
  const raw = readFileSync(pngPath);
  const tmpOut = join(tmpdir(), `sap-shot-${process.pid}-${randomBytes(6).toString("hex")}.webp`);
  try {
    // Write to a real seekable file so ffmpeg finalizes the RIFF/VP8 size header (pipe:1 leaves RIFF size=0).
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-v",
        "error",
        "-i",
        pngPath,
        "-vf",
        "scale='min(1280,iw)':-2",
        "-c:v",
        "libwebp",
        "-quality",
        "78",
        tmpOut,
      ],
      { maxBuffer: 2 * 1024 * 1024 },
    );
    const webp = readFileSync(tmpOut);
    if (webp.length > 16 && webp.readUInt32LE(4) > 0 && webp.length < raw.length) {
      return `data:image/webp;base64,${webp.toString("base64")}`;
    }
  } catch {
    // Fallback to raw PNG if ffmpeg/libwebp is unavailable
  } finally {
    rmSync(tmpOut, { force: true });
  }
  return `data:image/png;base64,${raw.toString("base64")}`;
}

/** Runs `fn` across `items` with bounded concurrency. */
async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) {
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return out;
}

export async function buildStandaloneHtml(captureDir: string, outHtmlPath: string): Promise<{
  outPath: string;
  sizeBytes: number;
  uniqueShots: number;
  gzipPayloadBytes: number;
}> {
  const absCapture = resolve(captureDir);
  const absOut = resolve(outHtmlPath);

  // Ensure manifest + report-data-*.js + report.html exist
  const manifestPath = join(absCapture, "manifest.json");
  let manifest: RunManifest;
  if (existsSync(manifestPath)) {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as RunManifest;
  } else {
    manifest = await finalizeRun(absCapture);
  }
  const reportHtmlPath = join(absCapture, "report.html");
  if (!existsSync(reportHtmlPath)) {
    await buildHtmlReport(absCapture, manifest);
  }

  // 1. Deduplicate and compress screenshots across all records
  const hashToPath = new Map<string, string>();
  const shotPathToHash = new Map<string, string>();
  for (const rec of manifest.records) {
    if (!rec.files.screenshot) continue;
    const fullPath = join(absCapture, rec.files.screenshot);
    if (!existsSync(fullPath)) continue;
    const hash = createHash("sha256").update(readFileSync(fullPath)).digest("hex").slice(0, 16);
    shotPathToHash.set(rec.files.screenshot, hash);
    if (!hashToPath.has(hash)) hashToPath.set(hash, fullPath);
  }

  const entries = [...hashToPath.entries()];
  const compressed = await mapPool(entries, 8, async ([hash, fullPath]) => {
    const dataUrl = await compressScreenshotToDataUrl(fullPath);
    return [hash, dataUrl] as const;
  });
  const shotsByHash: Record<string, string> = Object.fromEntries(compressed);

  // Build manifest copy with screenshot hash mapping preserved
  const shotMap: Record<string, string> = Object.fromEntries(shotPathToHash.entries());

  // 2. Collect content from report-data-<method>.js (already cleanly capped at 120 KB raw preview per screen)
  //    Using a smaller raw preview cap (48 KB) in standalone mode keeps the single HTML file snappy.
  const STANDALONE_RAW_CAP = 48 * 1024;
  const contentByMethod: Record<string, Record<string, Record<string, unknown>>> = {};
  for (const method of manifest.methods as AuditMethod[]) {
    const byId: Record<string, Record<string, unknown>> = {};
    for (const rec of manifest.records) {
      if (rec.method !== method) continue;
      const compact = existsSync(join(absCapture, rec.files.compact))
        ? readFileSync(join(absCapture, rec.files.compact), "utf8")
        : "";
      const full = existsSync(join(absCapture, rec.files.full))
        ? readFileSync(join(absCapture, rec.files.full), "utf8")
        : "";
      let rawPretty = "";
      let rawTruncated = false;
      let rawTotalBytes = 0;
      if (rec.files.rawJson && existsSync(join(absCapture, rec.files.rawJson))) {
        const rawText = readFileSync(join(absCapture, rec.files.rawJson), "utf8");
        rawTotalBytes = Buffer.byteLength(rawText, "utf8");
        if (rawText.length > STANDALONE_RAW_CAP) {
          rawPretty = rawText.slice(0, STANDALONE_RAW_CAP);
          rawTruncated = true;
        } else {
          rawPretty = rawText;
        }
      }
      let rawHtmlSnippet = "";
      let rawHtmlTruncated = false;
      let rawHtmlTotalBytes = 0;
      if (rec.files.rawHtml && existsSync(join(absCapture, rec.files.rawHtml))) {
        const htmlText = readFileSync(join(absCapture, rec.files.rawHtml), "utf8");
        rawHtmlTotalBytes = Buffer.byteLength(htmlText, "utf8");
        if (htmlText.length > STANDALONE_RAW_CAP) {
          rawHtmlSnippet = htmlText.slice(0, STANDALONE_RAW_CAP);
          rawHtmlTruncated = true;
        } else {
          rawHtmlSnippet = htmlText;
        }
      }
      byId[rec.id] = {
        compact,
        full,
        rawPretty,
        rawTruncated,
        rawTotalBytes,
        rawHtmlSnippet,
        rawHtmlTruncated,
        rawHtmlTotalBytes,
      };
    }
    contentByMethod[method] = byId;
  }

  // 3. Gzip the text payload (manifest + content + shotMap)
  const payloadObj = {
    manifest,
    content: contentByMethod,
    shotMap,
  };
  const payloadGzip = gzipSync(Buffer.from(JSON.stringify(payloadObj), "utf8"), { level: 9 });
  const payloadB64 = payloadGzip.toString("base64");

  // 4. Patch report.html into a single self-contained HTML with in-browser gzip unpack + embedded WebP screenshots
  let html = readFileSync(reportHtmlPath, "utf8");

  // Remove external report-data-*.js <script src="..."> tags
  html = html.replace(/\s*<script src="report-data-[^"]+"><\/script>/g, "");

  // Patch screenshot references in report.html to look up embedded data URLs first
  html = html
    .replace(
      `'<img class="shot-img" id="inspectorShotImg" src="' + esc(rec.files.screenshot) + '"`,
      `'<img class="shot-img" id="inspectorShotImg" src="' + esc(shotUrl(rec.files.screenshot)) + '"`,
    )
    .replace(
      `img.addEventListener("click", () => openLightbox(rec.files.screenshot,`,
      `img.addEventListener("click", () => openLightbox(shotUrl(rec.files.screenshot),`,
    )
    .replace(
      `'<a href="' + esc(rec.files.screenshot) + '" target="_blank">Open raw PNG ↗</a>'`,
      `'<a href="' + esc(shotUrl(rec.files.screenshot)) + '" target="_blank">Open embedded image ↗</a>'`,
    )
    .replace(
      `'<div class="compare-shot"><img src="' + esc(rec.files.screenshot) + '" loading="lazy" data-zoom-src="' + esc(rec.files.screenshot) + '"`,
      `'<div class="compare-shot"><img src="' + esc(shotUrl(rec.files.screenshot)) + '" loading="lazy" data-zoom-src="' + esc(shotUrl(rec.files.screenshot)) + '"`,
    );

  // Inject `shotUrl` helper inside the main IIFE and wrap the IIFE in an async loader that unpacks gzip payload first
  const mainScriptMarker = `  <script>\n  (() => {\n    "use strict";`;
  if (!html.includes(mainScriptMarker)) {
    throw new Error("Could not find main script marker in report.html");
  }

  const shotsJson = JSON.stringify(shotsByHash).replace(/<\//g, "<\\/");
  const bootstrap = `  <!-- STANDALONE_ARTIFACT_STAMP -->
  <script id="audit-shots" type="application/json">${shotsJson}</script>
  <script id="audit-payload-gz" type="text/plain">${payloadB64}</script>
  <script>
  (async () => {
    "use strict";
    async function unpackGzipBase64(b64) {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const ds = new DecompressionStream("gzip");
      const stream = new Blob([bytes]).stream().pipeThrough(ds);
      return JSON.parse(await new Response(stream).text());
    }
    const shotsEl = document.getElementById("audit-shots");
    const payloadEl = document.getElementById("audit-payload-gz");
    const SHOTS = JSON.parse(shotsEl ? shotsEl.textContent || "{}" : "{}");
    const unpacked = await unpackGzipBase64((payloadEl ? payloadEl.textContent || "" : "").trim());
    window.__AUDIT_MANIFEST__ = unpacked.manifest;
    window.__AUDIT_CONTENT__ = unpacked.content;
    const SHOT_MAP = unpacked.shotMap || {};
    function shotUrl(relPath) {
      const h = SHOT_MAP[relPath];
      return (h && SHOTS[h]) ? SHOTS[h] : relPath;
    }
    if (shotsEl) shotsEl.remove();
    if (payloadEl) payloadEl.remove();`;

  html = html.replace(mainScriptMarker, bootstrap);

  // Also ensure the bottom of the script handles any errors cleanly
  const closeMarker = `  })();\n  </script>`;
  if (!html.includes(closeMarker)) {
    throw new Error("Could not find script close marker in report.html");
  }
  html = html.replace(
    closeMarker,
    `  })().catch((err) => {
    document.body.innerHTML = '<pre style="color:#ff6b6b;padding:24px;font-family:monospace">Failed to load standalone audit bundle: ' + String(err) + '</pre>';
  });\n  </script>`,
  );

  mkdirSync(dirname(absOut), { recursive: true });
  writeFileSync(absOut, html, "utf8");
  return {
    outPath: absOut,
    sizeBytes: Buffer.byteLength(html, "utf8"),
    uniqueShots: entries.length,
    gzipPayloadBytes: payloadGzip.length,
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const [captureDir, outHtmlPath] = process.argv.slice(2);
  if (!captureDir || !outHtmlPath) {
    console.error("Usage: bun scripts/dev/fidelity/bundle-standalone.ts <captureDir> <outHtmlPath>");
    process.exit(1);
  }
  const res = await buildStandaloneHtml(captureDir, outHtmlPath);
  console.log(
    `Built standalone HTML: ${res.outPath} (${(res.sizeBytes / 1048576).toFixed(2)} MB, ${res.uniqueShots} unique WebP shots, ${(res.gzipPayloadBytes / 1024).toFixed(0)} KB gzipped text payload)`,
  );
}
