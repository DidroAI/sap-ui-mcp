/**
 * Self-contained interactive HTML report generator for the SAP screen fidelity audit (SAP-1 / SAP-2).
 *
 * Writes `report-data-manifest.js`, `report-data-<method>.js`, and `report.html`
 * inside `outDir` so the report opens cleanly over both `file://` and HTTP
 * without any `fetch()` CORS issues or external CDN dependencies.
 *
 * CLI usage:
 *   bun scripts/dev/fidelity/report.ts <outDir>
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { finalizeRun } from "./analyze.js";
import type { AuditMethod, RunManifest, ScreenRecord } from "./types.js";

const RAW_PREVIEW_CAP = 120 * 1024;

interface ScreenContentPayload {
  compact: string;
  full: string;
  rawPretty: string;
  rawPrettyTruncated: boolean;
  rawTotalBytes: number;
  rawHtmlSnippet: string;
  rawHtmlTruncated: boolean;
  rawHtmlTotalBytes: number;
}

function readTextOptional(filePath: string): string | undefined {
  if (!existsSync(filePath)) return undefined;
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
}

function safeScriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029")
    .replace(/<\/script/gi, "<\\/script");
}

function buildScreenContent(absOut: string, record: ScreenRecord): ScreenContentPayload {
  const compact = readTextOptional(join(absOut, record.files.compact)) ?? "";
  const full = readTextOptional(join(absOut, record.files.full)) ?? "";

  let rawPretty = "";
  let rawPrettyTruncated = false;
  let rawTotalBytes = 0;
  if (record.files.rawJson) {
    const rawStr = readTextOptional(join(absOut, record.files.rawJson));
    if (rawStr !== undefined) {
      rawTotalBytes = Buffer.byteLength(rawStr, "utf8");
      let formatted = rawStr;
      try {
        formatted = JSON.stringify(JSON.parse(rawStr), null, 2);
      } catch {
        // Keep raw text as-is if not valid JSON.
      }
      if (formatted.length > RAW_PREVIEW_CAP) {
        rawPretty = formatted.slice(0, RAW_PREVIEW_CAP);
        rawPrettyTruncated = true;
      } else {
        rawPretty = formatted;
      }
    }
  }

  let rawHtmlSnippet = "";
  let rawHtmlTruncated = false;
  let rawHtmlTotalBytes = 0;
  if (record.files.rawHtml) {
    const htmlStr = readTextOptional(join(absOut, record.files.rawHtml));
    if (htmlStr !== undefined) {
      rawHtmlTotalBytes = Buffer.byteLength(htmlStr, "utf8");
      if (htmlStr.length > RAW_PREVIEW_CAP) {
        rawHtmlSnippet = htmlStr.slice(0, RAW_PREVIEW_CAP);
        rawHtmlTruncated = true;
      } else {
        rawHtmlSnippet = htmlStr;
      }
    }
  }

  return {
    compact,
    full,
    rawPretty,
    rawPrettyTruncated,
    rawTotalBytes,
    rawHtmlSnippet,
    rawHtmlTruncated,
    rawHtmlTotalBytes,
  };
}

function renderHtml(methods: readonly AuditMethod[]): string {
  const dataScripts = [
    `<script src="report-data-manifest.js"></script>`,
    ...methods.map((m) => `<script src="report-data-${m}.js"></script>`),
  ].join("\n  ");

  return `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SAP Screen Fidelity Audit Report</title>
  <style>
    :root, [data-theme="dark"] {
      --bg: #0b1018;
      --surface: #121926;
      --surface-2: #182234;
      --surface-3: #1f2c42;
      --border: #27344a;
      --border-strong: #374a69;
      --text: #e6edf7;
      --text-muted: #93a4bd;
      --text-dim: #6b7d99;
      --accent: #3b82f6;
      --accent-soft: rgba(59, 130, 246, 0.16);
      --ok: #22c55e;
      --ok-soft: rgba(34, 197, 94, 0.14);
      --high: #f87171;
      --high-soft: rgba(248, 113, 113, 0.16);
      --med: #fbbf24;
      --med-soft: rgba(251, 191, 36, 0.15);
      --low: #60a5fa;
      --low-soft: rgba(96, 165, 250, 0.15);
      --m-webgui: #38bdf8;
      --m-fiori: #a78bfa;
      --m-sapgui: #34d399;
      --m-diag: #fbbf24;
      --mark-bg: rgba(250, 204, 21, 0.35);
      --mark-active: #facc15;
      --mark-active-text: #0f172a;
      --shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      --mono: ui-monospace, "Cascadia Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace;
    }

    [data-theme="light"] {
      --bg: #f1f5f9;
      --surface: #ffffff;
      --surface-2: #f8fafc;
      --surface-3: #eef2f6;
      --border: #cbd5e1;
      --border-strong: #94a3b8;
      --text: #0f172a;
      --text-muted: #475569;
      --text-dim: #64748b;
      --accent: #2563eb;
      --accent-soft: rgba(37, 99, 235, 0.10);
      --ok: #15803d;
      --ok-soft: rgba(21, 128, 61, 0.11);
      --high: #dc2626;
      --high-soft: rgba(220, 38, 38, 0.11);
      --med: #b45309;
      --med-soft: rgba(217, 119, 6, 0.13);
      --low: #1d4ed8;
      --low-soft: rgba(37, 99, 235, 0.11);
      --m-webgui: #0284c7;
      --m-fiori: #7c3aed;
      --m-sapgui: #059669;
      --m-diag: #d97706;
      --mark-bg: rgba(250, 204, 21, 0.45);
      --mark-active: #eab308;
      --mark-active-text: #0f172a;
      --shadow: 0 10px 30px rgba(15, 23, 42, 0.14);
    }

    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--bg);
      color: var(--text);
      font-family: var(--sans);
      font-size: 13px;
      line-height: 1.45;
      min-height: 100vh;
    }

    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }

    button, input, select {
      font-family: inherit;
      font-size: 12px;
      color: var(--text);
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 5px 9px;
      outline: none;
    }
    button { cursor: pointer; transition: background 0.12s, border-color 0.12s; }
    button:hover:not(:disabled) { background: var(--surface-3); border-color: var(--border-strong); }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    input:focus, select:focus { border-color: var(--accent); }

    /* Top bar */
    .topbar {
      position: sticky;
      top: 0;
      z-index: 40;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 18px;
      background: var(--surface);
      border-bottom: 1px solid var(--border);
    }
    .brand { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .brand h1 { margin: 0; font-size: 15px; font-weight: 700; letter-spacing: -0.01em; }
    .meta-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--surface-2);
      border: 1px solid var(--border);
      color: var(--text-muted);
      font-size: 11px;
    }

    .nav-tabs { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .nav-tab {
      padding: 6px 12px;
      font-weight: 600;
      border-radius: 7px;
      background: transparent;
      border: 1px solid transparent;
      color: var(--text-muted);
    }
    .nav-tab:hover { color: var(--text); background: var(--surface-2); }
    .nav-tab.active {
      color: var(--text);
      background: var(--accent-soft);
      border-color: var(--accent);
    }

    .topbar-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

    /* Badges & Pills */
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 1px 7px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      white-space: nowrap;
    }
    .sev-high { background: var(--high-soft); color: var(--high); border: 1px solid rgba(248, 113, 113, 0.35); }
    .sev-medium { background: var(--med-soft); color: var(--med); border: 1px solid rgba(251, 191, 36, 0.35); }
    .sev-low { background: var(--low-soft); color: var(--low); border: 1px solid rgba(96, 165, 250, 0.35); }
    .status-ok { background: var(--ok-soft); color: var(--ok); border: 1px solid rgba(34, 197, 94, 0.35); }
    .status-fail { background: var(--high-soft); color: var(--high); border: 1px solid rgba(248, 113, 113, 0.4); }

    .m-badge {
      display: inline-flex;
      align-items: center;
      padding: 1px 7px;
      border-radius: 5px;
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      border: 1px solid transparent;
    }
    .m-webgui { color: var(--m-webgui); background: rgba(56, 189, 248, 0.13); border-color: rgba(56, 189, 248, 0.35); }
    .m-fiori { color: var(--m-fiori); background: rgba(167, 139, 250, 0.13); border-color: rgba(167, 139, 250, 0.35); }
    .m-sapgui { color: var(--m-sapgui); background: rgba(52, 211, 153, 0.13); border-color: rgba(52, 211, 153, 0.35); }
    .m-diag { color: var(--m-diag); background: rgba(251, 191, 36, 0.13); border-color: rgba(251, 191, 36, 0.35); }

    .mono { font-family: var(--mono); }
    .muted { color: var(--text-muted); }
    .dim { color: var(--text-dim); }

    /* Views */
    .view { display: none; }
    .view.active { display: block; }

    .page-pad { max-width: 1680px; margin: 0 auto; padding: 16px 18px 36px; display: flex; flex-direction: column; gap: 18px; }

    /* Overview KPI Grid */
    .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 12px; }
    .kpi-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px;
      cursor: pointer;
      transition: border-color 0.15s, transform 0.1s;
    }
    .kpi-card:hover { border-color: var(--accent); transform: translateY(-1px); }
    .kpi-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
    .kpi-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    .kpi-stat { background: var(--surface-2); border: 1px solid var(--border); border-radius: 7px; padding: 7px 8px; }
    .kpi-stat .lbl { font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-muted); }
    .kpi-stat .val { font-size: 14px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }

    /* Cards & Tables */
    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
    }
    .panel-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 11px 14px;
      background: var(--surface-2);
      border-bottom: 1px solid var(--border);
    }
    .panel-head h2 { margin: 0; font-size: 13.5px; font-weight: 700; }
    .panel-controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

    .table-scroll { overflow-x: auto; max-height: 460px; overflow-y: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th {
      position: sticky;
      top: 0;
      z-index: 2;
      background: var(--surface-2);
      color: var(--text-muted);
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    tr.clickable { cursor: pointer; }
    tr.clickable:hover td { background: var(--surface-3); }
    .num { text-align: right; font-variant-numeric: tabular-nums; font-family: var(--mono); }

    /* Inspector Layout */
    .inspector-shell {
      display: grid;
      grid-template-columns: 300px minmax(0, 1fr);
      height: calc(100vh - 54px);
      min-height: 580px;
    }
    .sidebar {
      background: var(--surface);
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      min-height: 0;
    }
    .sidebar-filters {
      padding: 10px;
      border-bottom: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 8px;
      background: var(--surface-2);
    }
    .pill-row { display: flex; flex-wrap: wrap; gap: 4px; }
    .pill-btn {
      padding: 3px 8px;
      font-size: 11px;
      border-radius: 999px;
      background: var(--surface);
      border: 1px solid var(--border);
      color: var(--text-muted);
    }
    .pill-btn.active {
      background: var(--accent-soft);
      border-color: var(--accent);
      color: var(--text);
      font-weight: 600;
    }
    .filter-row { display: flex; gap: 6px; align-items: center; }
    .filter-row select, .filter-row input { width: 100%; min-width: 0; }
    .toggle-lbl { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--text-muted); cursor: pointer; user-select: none; }
    .toggle-lbl input { width: auto; padding: 0; }

    .sidebar-nav-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 10px;
      border-bottom: 1px solid var(--border);
      font-size: 11px;
      color: var(--text-muted);
    }
    .screen-list { overflow-y: auto; flex: 1; min-height: 0; }
    .screen-item {
      padding: 8px 10px;
      border-bottom: 1px solid var(--border);
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 3px;
      transition: background 0.1s;
    }
    .screen-item:hover { background: var(--surface-2); }
    .screen-item.active { background: var(--accent-soft); border-left: 3px solid var(--accent); padding-left: 7px; }
    .screen-item-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .screen-item-id { font-family: var(--mono); font-size: 11.5px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .screen-item-title { font-size: 11.5px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .screen-item-bot { display: flex; align-items: center; justify-content: space-between; font-size: 10.5px; color: var(--text-dim); gap: 6px; }

    /* Inspector Main */
    .inspector-main {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      overflow: hidden;
    }
    .screen-header {
      padding: 10px 14px;
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .screen-header-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .screen-title-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
    .screen-title-group h2 { margin: 0; font-size: 14.5px; font-weight: 700; }
    .anomaly-strip { display: flex; flex-wrap: wrap; gap: 6px; }
    .anomaly-chip {
      display: inline-flex;
      align-items: flex-start;
      gap: 6px;
      padding: 4px 8px;
      border-radius: 6px;
      font-size: 11.5px;
    }

    /* 3-Pane Workspace */
    .panes {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(240px, 0.92fr) minmax(320px, 1.15fr) minmax(300px, 1.05fr);
      gap: 10px;
      padding: 10px;
      overflow: hidden;
    }
    .pane {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 9px;
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      overflow: hidden;
    }
    .pane-head {
      padding: 8px 10px;
      background: var(--surface-2);
      border-bottom: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .pane-head-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-wrap: wrap;
    }
    .pane-title { font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-muted); }
    .pane-tabs { display: flex; gap: 4px; flex-wrap: wrap; }
    .pane-tab {
      padding: 3px 8px;
      font-size: 11px;
      border-radius: 5px;
      background: var(--surface);
      border: 1px solid var(--border);
      color: var(--text-muted);
    }
    .pane-tab.active {
      background: var(--accent-soft);
      border-color: var(--accent);
      color: var(--text);
      font-weight: 600;
    }
    .pane-body { flex: 1; min-height: 0; overflow: auto; position: relative; }
    .pane-foot {
      padding: 6px 10px;
      border-top: 1px solid var(--border);
      background: var(--surface-2);
      font-size: 11px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }

    /* Screenshot Pane */
    .shot-wrap {
      padding: 10px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-start;
      gap: 8px;
      min-height: 100%;
    }
    .shot-img {
      max-width: 100%;
      height: auto;
      border-radius: 6px;
      border: 1px solid var(--border);
      cursor: zoom-in;
      background: #000;
    }
    .empty-box {
      padding: 24px 14px;
      text-align: center;
      color: var(--text-dim);
      font-size: 12px;
    }

    /* Code / View Pane */
    .code-grid {
      display: flex;
      width: max-content;
      min-width: 100%;
      min-height: 100%;
      font-family: var(--mono);
      font-size: 11.5px;
      line-height: 1.5;
    }
    .code-ln {
      margin: 0;
      padding: 8px 8px 8px 6px;
      text-align: right;
      user-select: none;
      color: var(--text-dim);
      background: var(--surface-2);
      border-right: 1px solid var(--border);
      min-width: 38px;
      white-space: pre;
    }
    .code-pre {
      margin: 0;
      padding: 8px 10px;
      white-space: pre;
      flex: 1;
      min-width: 0;
    }
    .code-pre.wrap { white-space: pre-wrap; word-break: break-word; }

    /* Raw Search & Collapsible JSON */
    .raw-search-bar { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
    .raw-search-bar input { flex: 1; min-width: 120px; padding: 3px 7px; font-size: 11.5px; }
    .trunc-banner {
      padding: 6px 10px;
      background: var(--med-soft);
      color: var(--med);
      border-bottom: 1px solid var(--border);
      font-size: 11px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .raw-pre {
      margin: 0;
      padding: 8px 10px;
      font-family: var(--mono);
      font-size: 11.5px;
      line-height: 1.48;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .json-sec { border-bottom: 1px solid var(--border); }
    .json-sec-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 5px 10px;
      background: var(--surface-2);
      cursor: pointer;
      font-family: var(--mono);
      font-size: 11.5px;
      font-weight: 700;
      user-select: none;
    }
    .json-sec-head:hover { background: var(--surface-3); }
    .json-sec-body { margin: 0; padding: 6px 10px; font-family: var(--mono); font-size: 11.5px; line-height: 1.45; white-space: pre-wrap; word-break: break-word; }
    .json-sec.collapsed .json-sec-body { display: none; }

    mark.hit { background: var(--mark-bg); color: inherit; border-radius: 2px; padding: 0 1px; }
    mark.hit.active { background: var(--mark-active); color: var(--mark-active-text); font-weight: 700; }

    /* Guard Table inside Pane 2 */
    .guard-summary-strip { display: flex; gap: 8px; flex-wrap: wrap; padding: 8px 10px; border-bottom: 1px solid var(--border); background: var(--surface-2); }

    /* Cross-Method Parity & 3-Way Drawer */
    .parity-cell { display: flex; flex-direction: column; gap: 3px; font-size: 11px; }
    .parity-main { font-family: var(--mono); font-weight: 700; }
    .flag-list { display: flex; flex-wrap: wrap; gap: 4px; }
    .flag-pill {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 4px;
      font-size: 10.5px;
      background: var(--med-soft);
      color: var(--med);
      border: 1px solid rgba(251, 191, 36, 0.3);
    }
    .flag-pill.critical {
      background: var(--high-soft);
      color: var(--high);
      border-color: rgba(248, 113, 113, 0.35);
    }

    .compare-drawer {
      background: var(--surface);
      border: 1px solid var(--accent);
      border-radius: 10px;
      overflow: hidden;
      box-shadow: var(--shadow);
    }
    .compare-cols {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
      padding: 10px;
    }
    .compare-col {
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 8px;
      display: flex;
      flex-direction: column;
      min-width: 0;
      overflow: hidden;
    }
    .compare-col-head {
      padding: 8px 10px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      background: var(--surface);
    }
    .compare-col-metrics {
      padding: 6px 10px;
      border-bottom: 1px solid var(--border);
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      font-size: 11px;
    }
    .compare-shot {
      padding: 8px;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: center;
      background: var(--bg);
    }
    .compare-shot img {
      max-width: 100%;
      max-height: 180px;
      object-fit: contain;
      border-radius: 4px;
      cursor: zoom-in;
    }
    .compare-view {
      margin: 0;
      padding: 8px 10px;
      font-family: var(--mono);
      font-size: 11px;
      line-height: 1.45;
      white-space: pre;
      overflow: auto;
      max-height: 360px;
    }

    /* Lightbox */
    .lightbox {
      position: fixed;
      inset: 0;
      z-index: 100;
      background: rgba(5, 8, 14, 0.92);
      display: none;
      flex-direction: column;
    }
    .lightbox.open { display: flex; }
    .lightbox-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 16px;
      color: #e2e8f0;
      border-bottom: 1px solid #1e293b;
      gap: 10px;
    }
    .lightbox-body {
      flex: 1;
      overflow: auto;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .lightbox-body img {
      max-width: 96vw;
      max-height: 86vh;
      border-radius: 6px;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.65);
    }
    .lightbox-body.actual img {
      max-width: none;
      max-height: none;
    }

    @media (max-width: 1200px) {
      .inspector-shell { grid-template-columns: 250px minmax(0, 1fr); }
      .panes { grid-template-columns: 1fr; overflow: auto; }
      .pane { min-height: 320px; }
      .compare-cols { grid-template-columns: 1fr; }
    }
    @media (max-width: 820px) {
      .inspector-shell { grid-template-columns: 1fr; height: auto; }
      .sidebar { max-height: 320px; border-right: none; border-bottom: 1px solid var(--border); }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand">
      <h1>SAP Screen Fidelity Audit</h1>
      <span class="meta-pill" id="runMetaPill">Loading…</span>
      <span class="meta-pill" id="tokenMetaPill"></span>
      <span class="meta-pill" id="summaryMetaPill"></span>
    </div>
    <nav class="nav-tabs" role="tablist">
      <button class="nav-tab active" data-view="overview" id="tabBtnOverview">Overview &amp; Findings</button>
      <button class="nav-tab" data-view="inspector" id="tabBtnInspector">Screen Inspector</button>
      <button class="nav-tab" data-view="parity" id="tabBtnParity">Cross-Method Parity</button>
    </nav>
    <div class="topbar-right">
      <button id="themeToggle" title="Toggle light/dark theme">☀ Light</button>
    </div>
  </header>

  <main>
    <!-- VIEW 1: OVERVIEW & FINDINGS -->
    <section class="view active" id="view-overview">
      <div class="page-pad">
        <div class="kpi-grid" id="methodKpiGrid"></div>

        <div class="panel">
          <div class="panel-head">
            <h2>Domain Breakdown</h2>
            <span class="muted">Click any domain to inspect its screens</span>
          </div>
          <div class="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Domain</th>
                  <th class="num">OK / Total</th>
                  <th>Methods</th>
                  <th class="num">Avg Compact Tok</th>
                  <th class="num">Avg Elements</th>
                  <th class="num">Avg Tok / Elem</th>
                  <th class="num">High</th>
                  <th class="num">Med</th>
                  <th class="num">Low</th>
                </tr>
              </thead>
              <tbody id="domainTableBody"></tbody>
            </table>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <h2>Ranked Top Anomalies</h2>
            <div class="panel-controls">
              <button class="pill-btn active" data-anom-sev="all">All</button>
              <button class="pill-btn" data-anom-sev="high">High</button>
              <button class="pill-btn" data-anom-sev="medium">Medium</button>
              <button class="pill-btn" data-anom-sev="low">Low</button>
              <select id="anomCodeFilter"><option value="all">All codes</option></select>
            </div>
          </div>
          <div class="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Severity</th>
                  <th>Code</th>
                  <th>Method</th>
                  <th>Screen</th>
                  <th>Domain</th>
                  <th>Detail</th>
                  <th class="num">Tokens</th>
                  <th class="num">Lines</th>
                  <th class="num">Tok/Elem</th>
                </tr>
              </thead>
              <tbody id="anomaliesTableBody"></tbody>
            </table>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <h2>SAP_WRITE=off Guard Audit Summary</h2>
            <div class="panel-controls" id="guardGlobalStats"></div>
          </div>
          <div class="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Method</th>
                  <th>Screen</th>
                  <th>Action</th>
                  <th>Risk</th>
                  <th>Verdict</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody id="guardGlobalTableBody"></tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <!-- VIEW 2: SCREEN INSPECTOR -->
    <section class="view" id="view-inspector">
      <div class="inspector-shell">
        <aside class="sidebar">
          <div class="sidebar-filters">
            <div class="pill-row" id="methodFilterPills"></div>
            <div class="filter-row">
              <select id="domainFilter"><option value="all">All Domains</option></select>
            </div>
            <div class="filter-row">
              <input type="search" id="searchInput" placeholder="Search id, title, tcode, anomaly…" />
            </div>
            <div class="filter-row">
              <select id="sortSelect">
                <option value="default">Sort: Default order</option>
                <option value="tokens">Sort: Tokens ↓</option>
                <option value="tpe">Sort: Tokens/element ↓</option>
                <option value="anomalies">Sort: Anomalies ↓</option>
                <option value="lines">Sort: Lines ↓</option>
              </select>
            </div>
            <div class="filter-row" style="justify-content:space-between;">
              <label class="toggle-lbl"><input type="checkbox" id="anomaliesOnlyToggle" /> Anomalies only</label>
              <select id="severityFilter" style="width:auto;">
                <option value="all">Any sev</option>
                <option value="high">High</option>
                <option value="medium">Med+</option>
              </select>
            </div>
          </div>
          <div class="sidebar-nav-meta">
            <span id="filteredCountLabel">0 screens</span>
            <div style="display:flex;gap:4px;">
              <button id="prevScreenBtn" title="Previous screen (←)">←</button>
              <button id="nextScreenBtn" title="Next screen (→)">→</button>
            </div>
          </div>
          <div class="screen-list" id="screenList"></div>
        </aside>

        <div class="inspector-main">
          <div class="screen-header" id="screenHeader">
            <div class="empty-box">Select a screen from the sidebar.</div>
          </div>

          <div class="panes">
            <!-- PANE 1: SCREENSHOT -->
            <section class="pane">
              <div class="pane-head">
                <div class="pane-head-row">
                  <span class="pane-title">1. Visual Reference (Screenshot)</span>
                  <span class="muted" style="font-size:11px;">Click image to zoom</span>
                </div>
              </div>
              <div class="pane-body" id="paneScreenshotBody"></div>
              <div class="pane-foot" id="paneScreenshotFoot"></div>
            </section>

            <!-- PANE 2: MCP PARSED VIEW -->
            <section class="pane">
              <div class="pane-head">
                <div class="pane-head-row">
                  <span class="pane-title">2. MCP Parsed View</span>
                  <div class="pane-tabs" id="parsedViewTabs">
                    <button class="pane-tab active" data-parsed-tab="compact">Compact (Agent)</button>
                    <button class="pane-tab" data-parsed-tab="full">Full (Pre-compact)</button>
                    <button class="pane-tab" data-parsed-tab="guard">Guard Audit</button>
                  </div>
                </div>
                <div class="pane-head-row">
                  <div style="display:flex;gap:4px;flex-wrap:wrap;" id="parsedMetricsPills"></div>
                  <div style="display:flex;gap:4px;">
                    <button id="wrapToggleBtn" title="Toggle line wrapping">Wrap: Off</button>
                    <button id="copyParsedBtn">Copy</button>
                  </div>
                </div>
              </div>
              <div class="pane-body" id="paneParsedBody"></div>
              <div class="pane-foot" id="paneParsedFoot"></div>
            </section>

            <!-- PANE 3: RAW UNDERLYING DUMP -->
            <section class="pane">
              <div class="pane-head">
                <div class="pane-head-row">
                  <span class="pane-title">3. Raw Underlying Dump</span>
                  <div class="pane-tabs" id="rawViewTabs">
                    <button class="pane-tab active" data-raw-tab="json">Raw JSON</button>
                    <button class="pane-tab" data-raw-tab="html">Raw HTML</button>
                    <button class="pane-tab" data-raw-tab="summary">Summary</button>
                  </div>
                </div>
                <div class="raw-search-bar">
                  <input type="search" id="rawSearchInput" placeholder="Search raw dump…" />
                  <span class="muted" id="rawMatchCount" style="font-size:11px;"></span>
                  <button id="rawMatchPrev" title="Previous match">↑</button>
                  <button id="rawMatchNext" title="Next match">↓</button>
                  <button id="rawExpandAllBtn" title="Expand all JSON sections">+</button>
                  <button id="rawCollapseAllBtn" title="Collapse all JSON sections">−</button>
                </div>
              </div>
              <div class="pane-body" id="paneRawBody"></div>
              <div class="pane-foot" id="paneRawFoot"></div>
            </section>
          </div>
        </div>
      </div>
    </section>

    <!-- VIEW 3: CROSS-METHOD PARITY MATRIX -->
    <section class="view" id="view-parity">
      <div class="page-pad">
        <div class="compare-drawer" id="compareDrawer" style="display:none;"></div>

        <div class="panel">
          <div class="panel-head">
            <div>
              <h2>Classic GUI Cross-Method Parity Matrix (Web GUI vs Scripting vs DIAG)</h2>
              <span class="muted" id="paritySummaryLabel"></span>
            </div>
            <div class="panel-controls">
              <input type="search" id="paritySearchInput" placeholder="Filter by id, title, tcode, flag…" />
              <select id="parityDomainFilter"><option value="all">All Domains</option></select>
              <label class="toggle-lbl"><input type="checkbox" id="parityIssuesOnly" /> Parity issues only</label>
            </div>
          </div>
          <div class="table-scroll" style="max-height:none;">
            <table>
              <thead>
                <tr>
                  <th>Screen / Target</th>
                  <th>Domain</th>
                  <th>Web GUI</th>
                  <th>SAP GUI Scripting</th>
                  <th>DIAG</th>
                  <th>Parity Flags</th>
                </tr>
              </thead>
              <tbody id="parityTableBody"></tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  </main>

  <!-- LIGHTBOX MODAL -->
  <div class="lightbox" id="lightbox" role="dialog" aria-modal="true">
    <div class="lightbox-bar">
      <span id="lightboxTitle" class="mono"></span>
      <div style="display:flex;gap:8px;align-items:center;">
        <button id="lightboxZoomBtn">100% Zoom</button>
        <a id="lightboxRawLink" href="#" target="_blank" style="color:#93c5fd;">Open original PNG ↗</a>
        <button id="lightboxCloseBtn">Close (Esc)</button>
      </div>
    </div>
    <div class="lightbox-body" id="lightboxBody">
      <img id="lightboxImg" src="" alt="Fullscreen screenshot" />
    </div>
  </div>

  ${dataScripts}
  <script>
  (() => {
    "use strict";

    const MANIFEST = window.__AUDIT_MANIFEST__;
    const CONTENT = window.__AUDIT_CONTENT__ || {};
    const METHOD_LABELS = {
      webgui: "Web GUI",
      fiori: "Fiori",
      sapgui: "SAP GUI Scripting",
      diag: "DIAG",
    };

    const $ = (id) => document.getElementById(id);

    function esc(v) {
      return String(v == null ? "" : v)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    function fmtNum(n) {
      return Number(n || 0).toLocaleString("en-US");
    }

    function percentile(sorted, p) {
      if (!sorted.length) return 0;
      const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
      return sorted[idx];
    }

    function median(sorted) {
      if (!sorted.length) return 0;
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
    }

    function sevScore(rec) {
      let s = 0;
      for (const a of rec.anomalies || []) {
        s += a.severity === "high" ? 100 : a.severity === "medium" ? 10 : 1;
      }
      return s;
    }

    function getContent(rec) {
      const m = CONTENT[rec.method];
      return (m && m[rec.id]) || {
        compact: "",
        full: "",
        rawPretty: "",
        rawPrettyTruncated: false,
        rawTotalBytes: 0,
        rawHtmlSnippet: "",
        rawHtmlTruncated: false,
        rawHtmlTotalBytes: 0,
      };
    }

    if (!MANIFEST || !Array.isArray(MANIFEST.records)) {
      document.body.innerHTML = '<div style="padding:32px;font-family:sans-serif;"><h2>Missing report-data-manifest.js</h2><p>Run <code>bun scripts/dev/fidelity/report.ts &lt;outDir&gt;</code> to generate the report bundle.</p></div>';
      return;
    }

    const state = {
      view: "overview",
      methodFilter: "all",
      domainFilter: "all",
      anomaliesOnly: false,
      severityFilter: "all",
      search: "",
      sort: "default",
      selectedKey: null, // "<method>::<id>"
      parsedTab: "compact",
      rawTab: "json",
      wrap: false,
      rawSearch: "",
      rawMatchIndex: 0,
      anomSevFilter: "all",
      anomCodeFilter: "all",
      paritySearch: "",
      parityDomain: "all",
      parityIssuesOnly: false,
      compareId: null,
      compareMode: "compact",
    };

    const records = MANIFEST.records;
    const recordMap = new Map(records.map((r) => [r.method + "::" + r.id, r]));
    const crossMap = new Map((MANIFEST.crossMethod || []).map((row) => [row.id, row]));

    // ---- Theme ----
    function applyTheme(theme) {
      document.documentElement.setAttribute("data-theme", theme);
      $("themeToggle").textContent = theme === "dark" ? "☀ Light" : "🌙 Dark";
      try { localStorage.setItem("sap_audit_theme", theme); } catch {}
    }
    try {
      const saved = localStorage.getItem("sap_audit_theme");
      if (saved === "light" || saved === "dark") applyTheme(saved);
    } catch {}
    $("themeToggle").addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme") || "dark";
      applyTheme(cur === "dark" ? "light" : "dark");
    });

    // ---- Navigation ----
    function switchView(viewName) {
      state.view = viewName;
      document.querySelectorAll(".nav-tab").forEach((btn) => {
        btn.classList.toggle("active", btn.getAttribute("data-view") === viewName);
      });
      document.querySelectorAll(".view").forEach((sec) => {
        sec.classList.toggle("active", sec.id === "view-" + viewName);
      });
      if (viewName === "inspector") {
        if (!state.selectedKey || !getFilteredRecords().some((r) => r.method + "::" + r.id === state.selectedKey)) {
          const first = getFilteredRecords()[0];
          if (first) state.selectedKey = first.method + "::" + first.id;
        }
        renderInspector();
      } else if (viewName === "parity") {
        renderParity();
      }
    }

    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.getAttribute("data-view")));
    });

    // ---- Top Header Meta ----
    function renderTopMeta() {
      const okCount = records.filter((r) => r.ok).length;
      let hi = 0, med = 0, low = 0;
      for (const r of records) {
        for (const a of r.anomalies || []) {
          if (a.severity === "high") hi++;
          else if (a.severity === "medium") med++;
          else low++;
        }
      }
      $("runMetaPill").textContent = "Run: " + MANIFEST.runId + " · " + new Date(MANIFEST.generatedAt).toLocaleString();
      $("tokenMetaPill").textContent = MANIFEST.tokenUnit + " (" + MANIFEST.tokenModel + ")";
      $("summaryMetaPill").innerHTML =
        '<strong style="color:var(--ok)">' + okCount + '/' + records.length + ' OK</strong> · ' +
        '<span style="color:var(--high)">' + hi + ' High</span> · ' +
        '<span style="color:var(--med)">' + med + ' Med</span> · ' +
        '<span style="color:var(--low)">' + low + ' Low</span>';
      $("tabBtnInspector").textContent = "Screen Inspector (" + records.length + ")";
      $("tabBtnParity").textContent = "Cross-Method Parity (" + (MANIFEST.crossMethod || []).length + ")";
    }

    // ---- Overview View ----
    function renderOverview() {
      // Method KPI cards
      const grid = $("methodKpiGrid");
      grid.innerHTML = MANIFEST.methods.map((m) => {
        const list = records.filter((r) => r.method === m);
        const okList = list.filter((r) => r.ok);
        const tokens = okList.map((r) => r.metrics.compactTokens).sort((a, b) => a - b);
        const medTok = median(tokens);
        const p95Tok = percentile(tokens, 95);
        const avgTpe = okList.length
          ? (okList.reduce((s, r) => s + r.metrics.tokensPerElement, 0) / okList.length).toFixed(1)
          : "0.0";
        const avgSavings = okList.length
          ? (okList.reduce((s, r) => s + r.metrics.compactSavingsPct, 0) / okList.length).toFixed(1)
          : "0.0";
        const lines = list.map((r) => r.metrics.compactLines);
        const avgLines = lines.length ? Math.round(lines.reduce((a, b) => a + b, 0) / lines.length) : 0;
        const maxLines = lines.length ? Math.max(...lines) : 0;
        let hi = 0, med = 0, low = 0;
        for (const r of list) {
          for (const a of r.anomalies || []) {
            if (a.severity === "high") hi++;
            else if (a.severity === "medium") med++;
            else low++;
          }
        }
        return (
          '<div class="kpi-card" data-jump-method="' + esc(m) + '">' +
            '<div class="kpi-head">' +
              '<span class="m-badge m-' + esc(m) + '">' + esc(METHOD_LABELS[m] || m) + '</span>' +
              '<span class="badge ' + (okList.length === list.length ? 'status-ok' : 'sev-medium') + '">' +
                okList.length + ' / ' + list.length + ' OK' +
              '</span>' +
            '</div>' +
            '<div class="kpi-stats">' +
              '<div class="kpi-stat"><div class="lbl">Med / p95 Tok</div><div class="val">' + fmtNum(medTok) + ' / ' + fmtNum(p95Tok) + '</div></div>' +
              '<div class="kpi-stat"><div class="lbl">Avg Tok / Elem</div><div class="val">' + avgTpe + '</div></div>' +
              '<div class="kpi-stat"><div class="lbl">Full → Compact</div><div class="val">' + avgSavings + '%</div></div>' +
              '<div class="kpi-stat"><div class="lbl">Anomalies</div><div class="val">' +
                '<span style="color:var(--high)">' + hi + 'H</span> ' +
                '<span style="color:var(--med)">' + med + 'M</span> ' +
                '<span style="color:var(--low)">' + low + 'L</span>' +
              '</div></div>' +
              '<div class="kpi-stat"><div class="lbl">Avg / Max Lines</div><div class="val">' + avgLines + ' / ' + maxLines + '</div></div>' +
              '<div class="kpi-stat"><div class="lbl">Avg Look ms</div><div class="val">' +
                (list.length ? Math.round(list.reduce((s, r) => s + (r.metrics.lookCompactMs || 0), 0) / list.length) : 0) +
              '</div></div>' +
            '</div>' +
          '</div>'
        );
      }).join("");

      grid.querySelectorAll("[data-jump-method]").forEach((el) => {
        el.addEventListener("click", () => {
          state.methodFilter = el.getAttribute("data-jump-method");
          state.domainFilter = "all";
          state.anomaliesOnly = false;
          state.selectedKey = null;
          syncFilterControls();
          switchView("inspector");
        });
      });

      // Domain Breakdown
      const domains = [...new Set(records.map((r) => r.domain))];
      $("domainTableBody").innerHTML = domains.map((d) => {
        const list = records.filter((r) => r.domain === d);
        const okCount = list.filter((r) => r.ok).length;
        const methods = [...new Set(list.map((r) => r.method))];
        const avgTok = list.length ? Math.round(list.reduce((s, r) => s + r.metrics.compactTokens, 0) / list.length) : 0;
        const avgEl = list.length ? Math.round(list.reduce((s, r) => s + r.metrics.viewElements, 0) / list.length) : 0;
        const avgTpe = list.length ? (list.reduce((s, r) => s + r.metrics.tokensPerElement, 0) / list.length).toFixed(1) : "0.0";
        let hi = 0, med = 0, low = 0;
        for (const r of list) {
          for (const a of r.anomalies || []) {
            if (a.severity === "high") hi++;
            else if (a.severity === "medium") med++;
            else low++;
          }
        }
        return (
          '<tr class="clickable" data-jump-domain="' + esc(d) + '">' +
            '<td><strong>' + esc(d) + '</strong></td>' +
            '<td class="num">' + okCount + ' / ' + list.length + '</td>' +
            '<td>' + methods.map((m) => '<span class="m-badge m-' + esc(m) + '" style="margin-right:3px;">' + esc(m) + '</span>').join("") + '</td>' +
            '<td class="num">' + fmtNum(avgTok) + '</td>' +
            '<td class="num">' + fmtNum(avgEl) + '</td>' +
            '<td class="num">' + avgTpe + '</td>' +
            '<td class="num" style="color:' + (hi ? 'var(--high)' : 'var(--text-dim)') + '">' + hi + '</td>' +
            '<td class="num" style="color:' + (med ? 'var(--med)' : 'var(--text-dim)') + '">' + med + '</td>' +
            '<td class="num" style="color:' + (low ? 'var(--low)' : 'var(--text-dim)') + '">' + low + '</td>' +
          '</tr>'
        );
      }).join("");

      $("domainTableBody").querySelectorAll("[data-jump-domain]").forEach((row) => {
        row.addEventListener("click", () => {
          state.methodFilter = "all";
          state.domainFilter = row.getAttribute("data-jump-domain");
          state.anomaliesOnly = false;
          state.selectedKey = null;
          syncFilterControls();
          switchView("inspector");
        });
      });

      // Anomalies Code Dropdown
      const allCodes = [...new Set(records.flatMap((r) => (r.anomalies || []).map((a) => a.code)))].sort();
      $("anomCodeFilter").innerHTML = '<option value="all">All codes (' + allCodes.length + ')</option>' +
        allCodes.map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join("");
      $("anomCodeFilter").value = state.anomCodeFilter;

      renderAnomaliesTable();
      renderGlobalGuardSummary();
    }

    function renderAnomaliesTable() {
      const rank = { high: 3, medium: 2, low: 1 };
      const rows = [];
      for (const r of records) {
        for (const a of r.anomalies || []) {
          if (state.anomSevFilter !== "all" && a.severity !== state.anomSevFilter) continue;
          if (state.anomCodeFilter !== "all" && a.code !== state.anomCodeFilter) continue;
          rows.push({ r, a });
        }
      }
      rows.sort((x, y) => {
        const s = (rank[y.a.severity] || 0) - (rank[x.a.severity] || 0);
        if (s !== 0) return s;
        return y.r.metrics.compactTokens - x.r.metrics.compactTokens;
      });

      const tbody = $("anomaliesTableBody");
      if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="9" class="empty-box">No anomalies match the current filter.</td></tr>';
        return;
      }
      tbody.innerHTML = rows.map(({ r, a }) => (
        '<tr class="clickable" data-open-screen="' + esc(r.method + "::" + r.id) + '">' +
          '<td><span class="badge sev-' + esc(a.severity) + '">' + esc(a.severity.toUpperCase()) + '</span></td>' +
          '<td class="mono">' + esc(a.code) + '</td>' +
          '<td><span class="m-badge m-' + esc(r.method) + '">' + esc(r.method) + '</span></td>' +
          '<td><span class="mono">' + esc(r.id) + '</span><br><span class="muted">' + esc(r.title) + '</span></td>' +
          '<td>' + esc(r.domain) + '</td>' +
          '<td>' + esc(a.message) + '</td>' +
          '<td class="num">' + fmtNum(r.metrics.compactTokens) + '</td>' +
          '<td class="num">' + fmtNum(r.metrics.compactLines) + '</td>' +
          '<td class="num">' + r.metrics.tokensPerElement + '</td>' +
        '</tr>'
      )).join("");

      tbody.querySelectorAll("[data-open-screen]").forEach((tr) => {
        tr.addEventListener("click", () => {
          openScreenInInspector(tr.getAttribute("data-open-screen"), "compact");
        });
      });
    }

    function renderGlobalGuardSummary() {
      let total = 0, blocked = 0, allowed = 0;
      const sampleRows = [];
      for (const r of records) {
        const ga = r.guardAudit;
        if (!ga) continue;
        total += ga.totalChecked || 0;
        blocked += ga.blockedUnderWriteOff || 0;
        allowed += ga.allowedUnderWriteOff || 0;
        for (const item of ga.sample || []) {
          if (!item.allowedUnderWriteOff || item.risk === "commit") {
            sampleRows.push({ r, item });
          }
        }
      }
      const pct = total ? ((blocked / total) * 100).toFixed(1) : "0.0";
      $("guardGlobalStats").innerHTML =
        '<span class="meta-pill">Checked: <strong>' + fmtNum(total) + '</strong></span>' +
        '<span class="badge status-ok">Allowed: ' + fmtNum(allowed) + '</span>' +
        '<span class="badge sev-high">Blocked: ' + fmtNum(blocked) + ' (' + pct + '%)</span>';

      const tbody = $("guardGlobalTableBody");
      // Interleave samples across methods so no single method dominates the preview table.
      const byMethod = new Map();
      for (const row of sampleRows) {
        const arr = byMethod.get(row.r.method) || [];
        arr.push(row);
        byMethod.set(row.r.method, arr);
      }
      const balanced = [];
      let round = 0;
      while (balanced.length < 120) {
        let pushed = false;
        for (const m of MANIFEST.methods) {
          const arr = byMethod.get(m);
          if (arr && round < arr.length) {
            balanced.push(arr[round]);
            pushed = true;
            if (balanced.length >= 120) break;
          }
        }
        if (!pushed) break;
        round++;
      }
      const top = balanced;
      if (!top.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="empty-box">No blocked actions sampled across screens.</td></tr>';
        return;
      }
      tbody.innerHTML = top.map(({ r, item }) => (
        '<tr class="clickable" data-open-guard="' + esc(r.method + "::" + r.id) + '">' +
          '<td><span class="m-badge m-' + esc(r.method) + '">' + esc(r.method) + '</span></td>' +
          '<td><span class="mono">' + esc(r.id) + '</span> <span class="muted">' + esc(r.title) + '</span></td>' +
          '<td class="mono">' + esc(item.actionLabel) + '</td>' +
          '<td><span class="badge ' + (item.risk === "commit" ? "sev-high" : "sev-low") + '">' + esc(item.risk) + '</span></td>' +
          '<td><span class="badge ' + (item.allowedUnderWriteOff ? "status-ok" : "sev-high") + '">' + (item.allowedUnderWriteOff ? "ALLOW" : "BLOCK") + '</span>' + (item.heuristic ? ' <span class="badge sev-low" title="Rated by label rules of the audit, not by the assess of the surface">heuristic, not the product guard</span>' : '') + '</td>' +
          '<td>' + esc(item.reason) + '</td>' +
        '</tr>'
      )).join("");

      tbody.querySelectorAll("[data-open-guard]").forEach((tr) => {
        tr.addEventListener("click", () => {
          openScreenInInspector(tr.getAttribute("data-open-guard"), "guard");
        });
      });
    }

    document.querySelectorAll("[data-anom-sev]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.anomSevFilter = btn.getAttribute("data-anom-sev");
        document.querySelectorAll("[data-anom-sev]").forEach((b) => b.classList.toggle("active", b === btn));
        renderAnomaliesTable();
      });
    });
    $("anomCodeFilter").addEventListener("change", (e) => {
      state.anomCodeFilter = e.target.value;
      renderAnomaliesTable();
    });

    // ---- Inspector Filters & List ----
    function initInspectorFilters() {
      const pills = [
        { key: "all", label: "All (" + records.length + ")" },
        ...MANIFEST.methods.map((m) => ({
          key: m,
          label: (METHOD_LABELS[m] || m) + " (" + records.filter((r) => r.method === m).length + ")",
        })),
      ];
      $("methodFilterPills").innerHTML = pills.map((p) => (
        '<button class="pill-btn ' + (state.methodFilter === p.key ? "active" : "") + '" data-method-pill="' + esc(p.key) + '">' + esc(p.label) + '</button>'
      )).join("");
      $("methodFilterPills").querySelectorAll("[data-method-pill]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.methodFilter = btn.getAttribute("data-method-pill");
          syncFilterControls();
          renderInspector();
        });
      });

      const domains = [...new Set(records.map((r) => r.domain))];
      const domainOpts = '<option value="all">All Domains</option>' + domains.map((d) => '<option value="' + esc(d) + '">' + esc(d) + '</option>').join("");
      $("domainFilter").innerHTML = domainOpts;
      $("parityDomainFilter").innerHTML = domainOpts;
    }

    function syncFilterControls() {
      $("methodFilterPills").querySelectorAll("[data-method-pill]").forEach((btn) => {
        btn.classList.toggle("active", btn.getAttribute("data-method-pill") === state.methodFilter);
      });
      $("domainFilter").value = state.domainFilter;
      $("anomaliesOnlyToggle").checked = state.anomaliesOnly;
      $("severityFilter").value = state.severityFilter;
      $("searchInput").value = state.search;
      $("sortSelect").value = state.sort;
    }

    function getFilteredRecords() {
      const q = state.search.trim().toLowerCase();
      let list = records.filter((r) => {
        if (state.methodFilter !== "all" && r.method !== state.methodFilter) return false;
        if (state.domainFilter !== "all" && r.domain !== state.domainFilter) return false;
        if (state.anomaliesOnly && !(r.anomalies && r.anomalies.length)) return false;
        if (state.severityFilter === "high" && !(r.anomalies || []).some((a) => a.severity === "high")) return false;
        if (state.severityFilter === "medium" && !(r.anomalies || []).some((a) => a.severity === "high" || a.severity === "medium")) return false;
        if (q) {
          const hay = (
            r.id + " " + r.title + " " + r.target + " " + r.domain + " " +
            (r.anomalies || []).map((a) => a.code + " " + a.message).join(" ")
          ).toLowerCase();
          if (!hay.includes(q)) {
            const c = getContent(r);
            if (!(c.compact || "").toLowerCase().includes(q)) return false;
          }
        }
        return true;
      });

      if (state.sort === "tokens") {
        list = [...list].sort((a, b) => b.metrics.compactTokens - a.metrics.compactTokens);
      } else if (state.sort === "tpe") {
        list = [...list].sort((a, b) => b.metrics.tokensPerElement - a.metrics.tokensPerElement);
      } else if (state.sort === "anomalies") {
        list = [...list].sort((a, b) => sevScore(b) - sevScore(a) || b.metrics.compactTokens - a.metrics.compactTokens);
      } else if (state.sort === "lines") {
        list = [...list].sort((a, b) => b.metrics.compactLines - a.metrics.compactLines);
      }
      return list;
    }

    function openScreenInInspector(key, parsedTab) {
      const rec = recordMap.get(key);
      if (!rec) return;
      state.methodFilter = "all";
      state.domainFilter = "all";
      state.anomaliesOnly = false;
      state.severityFilter = "all";
      state.search = "";
      state.selectedKey = key;
      if (parsedTab) state.parsedTab = parsedTab;
      syncFilterControls();
      switchView("inspector");
    }

    function renderInspector() {
      const list = getFilteredRecords();
      if (!list.length) {
        $("filteredCountLabel").textContent = "0 screens";
        $("screenList").innerHTML = '<div class="empty-box">No screens match filters.</div>';
        $("screenHeader").innerHTML = '<div class="empty-box">No screen selected.</div>';
        $("paneScreenshotBody").innerHTML = "";
        $("paneScreenshotFoot").innerHTML = "";
        $("paneParsedBody").innerHTML = "";
        $("paneParsedFoot").innerHTML = "";
        $("paneRawBody").innerHTML = "";
        $("paneRawFoot").innerHTML = "";
        $("prevScreenBtn").disabled = true;
        $("nextScreenBtn").disabled = true;
        return;
      }

      let idx = list.findIndex((r) => r.method + "::" + r.id === state.selectedKey);
      if (idx < 0) {
        idx = 0;
        state.selectedKey = list[0].method + "::" + list[0].id;
      }

      $("filteredCountLabel").textContent = (idx + 1) + " / " + list.length + " screens";
      $("prevScreenBtn").disabled = idx <= 0;
      $("nextScreenBtn").disabled = idx >= list.length - 1;

      $("screenList").innerHTML = list.map((r) => {
        const key = r.method + "::" + r.id;
        const hi = (r.anomalies || []).filter((a) => a.severity === "high").length;
        const med = (r.anomalies || []).filter((a) => a.severity === "medium").length;
        const low = (r.anomalies || []).filter((a) => a.severity === "low").length;
        return (
          '<div class="screen-item ' + (key === state.selectedKey ? "active" : "") + '" data-select-key="' + esc(key) + '">' +
            '<div class="screen-item-top">' +
              '<span class="screen-item-id">' + esc(r.id) + '</span>' +
              '<span class="m-badge m-' + esc(r.method) + '">' + esc(r.method) + '</span>' +
            '</div>' +
            '<div class="screen-item-title">' + esc(r.title) + '</div>' +
            '<div class="screen-item-bot">' +
              '<span class="mono">' + fmtNum(r.metrics.compactTokens) + ' tok · ' + r.metrics.compactLines + ' ln</span>' +
              '<span>' +
                (!r.ok ? '<span class="badge status-fail">FAIL</span> ' : '') +
                (hi ? '<span class="badge sev-high">' + hi + 'H</span> ' : '') +
                (med ? '<span class="badge sev-medium">' + med + 'M</span> ' : '') +
                (low ? '<span class="badge sev-low">' + low + 'L</span>' : '') +
              '</span>' +
            '</div>' +
          '</div>'
        );
      }).join("");

      $("screenList").querySelectorAll("[data-select-key]").forEach((el) => {
        el.addEventListener("click", () => {
          state.selectedKey = el.getAttribute("data-select-key");
          state.rawMatchIndex = 0;
          renderInspector();
        });
      });

      const activeItem = $("screenList").querySelector(".screen-item.active");
      if (activeItem) activeItem.scrollIntoView({ block: "nearest" });

      renderSelectedScreen(list[idx]);
    }

    function renderSelectedScreen(rec) {
      const content = getContent(rec);
      const cross = crossMap.get(rec.id);
      const canCompare = cross && Object.keys(cross.methods || {}).length >= 2;

      // Top header & anomaly strip
      const anomaliesHtml = (rec.anomalies || []).map((a) => (
        '<div class="anomaly-chip sev-' + esc(a.severity) + '">' +
          '<strong class="mono">' + esc(a.code) + '</strong>' +
          '<span>' + esc(a.message) + '</span>' +
        '</div>'
      )).join("");

      const warnHtml = (rec.stepWarnings || []).length
        ? '<div class="anomaly-chip sev-medium"><strong>STEP_WARNING</strong><span>' + esc(rec.stepWarnings.join("; ")) + '</span></div>'
        : "";

      $("screenHeader").innerHTML =
        '<div class="screen-header-row">' +
          '<div class="screen-title-group">' +
            '<span class="m-badge m-' + esc(rec.method) + '">' + esc(METHOD_LABELS[rec.method] || rec.method) + '</span>' +
            '<h2>' + esc(rec.title) + '</h2>' +
            '<span class="meta-pill mono">' + esc(rec.id) + '</span>' +
            '<span class="meta-pill">' + esc(rec.domain) + '</span>' +
            (rec.target ? '<span class="meta-pill mono">' + esc(rec.target) + '</span>' : '') +
            '<span class="badge ' + (rec.ok ? "status-ok" : "status-fail") + '">' + (rec.ok ? "OK" : "FAILED") + '</span>' +
          '</div>' +
          '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">' +
            '<span class="muted mono" style="font-size:11px;">' +
              'compact ' + (rec.metrics.lookCompactMs || 0) + 'ms · ' +
              'full ' + (rec.metrics.lookFullMs || 0) + 'ms · ' +
              'raw ' + (rec.metrics.rawDumpMs || 0) + 'ms · ' +
              'shot ' + (rec.metrics.screenshotMs || 0) + 'ms' +
            '</span>' +
            (canCompare ? '<button id="compareAcrossBtn">Compare across methods ⇄</button>' : '') +
          '</div>' +
        '</div>' +
        (rec.error ? '<div class="anomaly-chip sev-high"><strong>ERROR</strong><span>' + esc(rec.error) + '</span></div>' : '') +
        (anomaliesHtml || warnHtml ? '<div class="anomaly-strip">' + anomaliesHtml + warnHtml + '</div>' : '');

      const compareBtn = $("compareAcrossBtn");
      if (compareBtn) {
        compareBtn.addEventListener("click", () => {
          state.compareId = rec.id;
          switchView("parity");
        });
      }

      // Pane 1: Screenshot
      if (rec.files.screenshot) {
        $("paneScreenshotBody").innerHTML =
          '<div class="shot-wrap">' +
            '<img class="shot-img" id="inspectorShotImg" src="' + esc(rec.files.screenshot) + '" loading="lazy" alt="' + esc(rec.title) + '" />' +
          '</div>';
        $("paneScreenshotFoot").innerHTML =
          '<span class="muted mono">' + esc(rec.files.screenshot) + '</span>' +
          '<a href="' + esc(rec.files.screenshot) + '" target="_blank">Open raw PNG ↗</a>';
        const img = $("inspectorShotImg");
        img.addEventListener("click", () => openLightbox(rec.files.screenshot, rec.method + " · " + rec.id + " — " + rec.title));
        img.addEventListener("error", () => {
          $("paneScreenshotBody").innerHTML = '<div class="empty-box">Screenshot could not be loaded (' + esc(rec.files.screenshot) + ').</div>';
        });
      } else {
        $("paneScreenshotBody").innerHTML = '<div class="empty-box">No screenshot captured for this screen.</div>';
        $("paneScreenshotFoot").innerHTML = '<span class="dim">screenshot.png absent</span>';
      }

      // Pane 2: Parsed View
      renderParsedPane(rec, content);

      // Pane 3: Raw Dump
      renderRawPane(rec, content);
    }

    function renderParsedPane(rec, content) {
      document.querySelectorAll("[data-parsed-tab]").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-parsed-tab") === state.parsedTab);
      });

      const m = rec.metrics;
      $("parsedMetricsPills").innerHTML =
        '<span class="meta-pill mono">' + fmtNum(m.compactTokens) + ' tok</span>' +
        '<span class="badge ' + (m.compactLines > 250 ? "sev-high" : "meta-pill") + ' mono">' + fmtNum(m.compactLines) + ' ln</span>' +
        '<span class="badge ' + (m.compactChars > 24000 ? "sev-high" : "meta-pill") + ' mono">' + fmtNum(m.compactChars) + ' ch</span>' +
        '<span class="meta-pill mono">' + fmtNum(m.viewElements) + ' el (' + m.tokensPerElement + ' tok/el)</span>' +
        '<span class="meta-pill mono">' + m.compactSavingsPct + '% saved</span>';

      $("wrapToggleBtn").textContent = "Wrap: " + (state.wrap ? "On" : "Off");

      const body = $("paneParsedBody");
      if (state.parsedTab === "guard") {
        const ga = rec.guardAudit || { totalChecked: 0, blockedUnderWriteOff: 0, allowedUnderWriteOff: 0, sample: [] };
        const rowsHtml = (ga.sample || []).map((item) => (
          '<tr>' +
            '<td class="mono">' + esc(item.actionLabel) + '<br><span class="dim">' + esc(JSON.stringify(item.action)) + '</span></td>' +
            '<td><span class="badge ' + (item.risk === "commit" ? "sev-high" : "sev-low") + '">' + esc(item.risk) + '</span></td>' +
            '<td><span class="badge ' + (item.allowedUnderWriteOff ? "status-ok" : "sev-high") + '">' + (item.allowedUnderWriteOff ? "ALLOW" : "BLOCK") + '</span>' + (item.heuristic ? ' <span class="badge sev-low" title="Rated by label rules of the audit, not by the assess of the surface">heuristic, not the product guard</span>' : '') + '</td>' +
            '<td>' + esc(item.reason) + '</td>' +
          '</tr>'
        )).join("");
        body.innerHTML =
          '<div class="guard-summary-strip">' +
            '<span class="meta-pill">Checked: <strong>' + ga.totalChecked + '</strong></span>' +
            '<span class="badge status-ok">Allowed: ' + ga.allowedUnderWriteOff + '</span>' +
            '<span class="badge sev-high">Blocked (SAP_WRITE=off): ' + ga.blockedUnderWriteOff + '</span>' +
            (ga.heuristic ? '<span class="badge sev-low">Heuristic, not the product guard: ' + ga.heuristic + '</span>' : '') +
          '</div>' +
          '<table><thead><tr><th>Action</th><th>Risk</th><th>Verdict</th><th>Reason</th></tr></thead><tbody>' +
            (rowsHtml || '<tr><td colspan="4" class="empty-box">No guard actions found in view.</td></tr>') +
          '</tbody></table>';
      } else {
        const text = state.parsedTab === "full" ? (content.full || "") : (content.compact || "");
        if (!text) {
          body.innerHTML = '<div class="empty-box">No ' + esc(state.parsedTab) + ' view captured.</div>';
        } else {
          const lines = text.split("\\n");
          const lnText = lines.map((_, i) => String(i + 1)).join("\\n");
          if (state.wrap) {
            body.innerHTML = '<pre class="code-pre wrap">' + esc(text) + '</pre>';
          } else {
            body.innerHTML =
              '<div class="code-grid">' +
                '<pre class="code-ln">' + lnText + '</pre>' +
                '<pre class="code-pre">' + esc(text) + '</pre>' +
              '</div>';
          }
        }
      }

      $("paneParsedFoot").innerHTML =
        '<div style="display:flex;gap:10px;flex-wrap:wrap;">' +
          '<a href="' + esc(rec.files.compact) + '" target="_blank">look-compact.txt ↗</a>' +
          '<a href="' + esc(rec.files.full) + '" target="_blank">look-full.txt ↗</a>' +
          '<a href="' + esc(rec.files.meta) + '" target="_blank">meta.json ↗</a>' +
        '</div>' +
        '<span class="muted mono">full: ' + fmtNum(m.fullTokens) + ' tok / ' + fmtNum(m.fullLines) + ' ln</span>';
    }

    function highlightHtml(text, query) {
      if (!query) return esc(text);
      const lowerText = text.toLowerCase();
      const lowerQ = query.toLowerCase();
      let out = "";
      let pos = 0;
      while (pos < text.length) {
        const idx = lowerText.indexOf(lowerQ, pos);
        if (idx < 0) {
          out += esc(text.slice(pos));
          break;
        }
        out += esc(text.slice(pos, idx)) + '<mark class="hit">' + esc(text.slice(idx, idx + query.length)) + '</mark>';
        pos = idx + query.length;
      }
      return out;
    }

    function splitPrettyJsonSections(pretty) {
      const lines = pretty.split("\\n");
      if (lines.length < 3 || lines[0].trim() !== "{") return null;
      const sections = [];
      let current = null;
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (line === "}") continue;
        const m = /^ {2}"([^"]+)":(.*)$/.exec(line);
        if (m) {
          if (current) sections.push(current);
          current = { key: m[1], lines: [line] };
        } else if (current) {
          current.lines.push(line);
        }
      }
      if (current) sections.push(current);
      return sections.length >= 2 ? sections : null;
    }

    function renderRawPane(rec, content) {
      const hasHtml = Boolean(rec.files.rawHtml && content.rawHtmlSnippet);
      document.querySelectorAll("[data-raw-tab]").forEach((b) => {
        const tab = b.getAttribute("data-raw-tab");
        if (tab === "html") b.disabled = !rec.files.rawHtml;
        b.classList.toggle("active", tab === state.rawTab);
      });
      if (state.rawTab === "html" && !rec.files.rawHtml) state.rawTab = "json";

      const body = $("paneRawBody");
      const query = state.rawSearch.trim();

      if (state.rawTab === "summary") {
        const sum = rec.rawSummary || {};
        const rows = Object.entries(sum).map(([k, v]) => (
          '<tr><td class="mono"><strong>' + esc(k) + '</strong></td><td class="mono">' + esc(typeof v === "object" ? JSON.stringify(v) : String(v)) + '</td></tr>'
        )).join("");
        body.innerHTML =
          '<table><thead><tr><th>Metric / Field</th><th>Value</th></tr></thead><tbody>' +
            (rows || '<tr><td colspan="2" class="empty-box">No raw summary available.</td></tr>') +
          '</tbody></table>';
        $("rawMatchCount").textContent = "";
      } else if (state.rawTab === "html") {
        const banner = content.rawHtmlTruncated
          ? '<div class="trunc-banner"><span>Preview capped at 120 KB (full: ' + fmtNum(content.rawHtmlTotalBytes) + ' bytes)</span><a href="' + esc(rec.files.rawHtml) + '" target="_blank">Open full raw.html ↗</a></div>'
          : "";
        body.innerHTML = hasHtml
          ? banner + '<pre class="raw-pre">' + highlightHtml(content.rawHtmlSnippet, query) + '</pre>'
          : '<div class="empty-box">No raw.html captured for this screen.</div>';
      } else {
        const rawText = content.rawPretty || "";
        if (!rawText) {
          body.innerHTML = '<div class="empty-box">No raw.json captured for this screen.</div>';
        } else {
          const banner = content.rawPrettyTruncated
            ? '<div class="trunc-banner"><span>Preview capped at 120 KB (full: ' + fmtNum(content.rawTotalBytes) + ' bytes)</span><a href="' + esc(rec.files.rawJson) + '" target="_blank">Open full raw.json ↗</a></div>'
            : "";
          const sections = splitPrettyJsonSections(rawText);
          if (sections) {
            body.innerHTML = banner + sections.map((sec) => {
              const secText = sec.lines.join("\\n");
              const hasHit = query ? secText.toLowerCase().includes(query.toLowerCase()) : false;
              const collapsed = query ? !hasHit : sec.lines.length > 60;
              return (
                '<div class="json-sec ' + (collapsed ? "collapsed" : "") + '">' +
                  '<div class="json-sec-head">' +
                    '<span>"' + esc(sec.key) + '"</span>' +
                    '<span class="muted">' + sec.lines.length + ' lines</span>' +
                  '</div>' +
                  '<pre class="json-sec-body">' + highlightHtml(secText, query) + '</pre>' +
                '</div>'
              );
            }).join("");
            body.querySelectorAll(".json-sec-head").forEach((h) => {
              h.addEventListener("click", () => h.parentElement.classList.toggle("collapsed"));
            });
          } else {
            body.innerHTML = banner + '<pre class="raw-pre">' + highlightHtml(rawText, query) + '</pre>';
          }
        }
      }

      updateRawHighlights();

      const links = [];
      if (rec.files.rawJson) links.push('<a href="' + esc(rec.files.rawJson) + '" target="_blank">Open full raw.json ↗</a>');
      if (rec.files.rawHtml) links.push('<a href="' + esc(rec.files.rawHtml) + '" target="_blank">Open full raw.html ↗</a>');
      if (rec.files.rawExtra) links.push('<a href="' + esc(rec.files.rawExtra) + '" target="_blank">Open extra dump ↗</a>');
      $("paneRawFoot").innerHTML =
        '<div style="display:flex;gap:10px;flex-wrap:wrap;">' + (links.join("") || '<span class="dim">No raw dump files</span>') + '</div>' +
        '<span class="muted mono">' + fmtNum(rec.metrics.rawNodes) + ' nodes · ' + fmtNum(rec.metrics.rawChars) + ' chars</span>';
    }

    function updateRawHighlights() {
      const hits = Array.from($("paneRawBody").querySelectorAll("mark.hit"));
      if (!hits.length) {
        $("rawMatchCount").textContent = state.rawSearch.trim() ? "0 matches" : "";
        return;
      }
      state.rawMatchIndex = ((state.rawMatchIndex % hits.length) + hits.length) % hits.length;
      hits.forEach((h, i) => h.classList.toggle("active", i === state.rawMatchIndex));
      const active = hits[state.rawMatchIndex];
      const sec = active.closest(".json-sec");
      if (sec) sec.classList.remove("collapsed");
      active.scrollIntoView({ block: "center", behavior: "auto" });
      $("rawMatchCount").textContent = (state.rawMatchIndex + 1) + " / " + hits.length;
    }

    // Inspector event wiring
    $("domainFilter").addEventListener("change", (e) => {
      state.domainFilter = e.target.value;
      renderInspector();
    });
    $("anomaliesOnlyToggle").addEventListener("change", (e) => {
      state.anomaliesOnly = e.target.checked;
      renderInspector();
    });
    $("severityFilter").addEventListener("change", (e) => {
      state.severityFilter = e.target.value;
      renderInspector();
    });
    $("searchInput").addEventListener("input", (e) => {
      state.search = e.target.value;
      renderInspector();
    });
    $("sortSelect").addEventListener("change", (e) => {
      state.sort = e.target.value;
      renderInspector();
    });

    function stepInspector(delta) {
      const list = getFilteredRecords();
      if (!list.length) return;
      const idx = list.findIndex((r) => r.method + "::" + r.id === state.selectedKey);
      const next = Math.min(list.length - 1, Math.max(0, (idx < 0 ? 0 : idx) + delta));
      state.selectedKey = list[next].method + "::" + list[next].id;
      state.rawMatchIndex = 0;
      renderInspector();
    }
    $("prevScreenBtn").addEventListener("click", () => stepInspector(-1));
    $("nextScreenBtn").addEventListener("click", () => stepInspector(1));

    document.querySelectorAll("[data-parsed-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.parsedTab = btn.getAttribute("data-parsed-tab");
        const rec = recordMap.get(state.selectedKey);
        if (rec) renderParsedPane(rec, getContent(rec));
      });
    });

    $("wrapToggleBtn").addEventListener("click", () => {
      state.wrap = !state.wrap;
      const rec = recordMap.get(state.selectedKey);
      if (rec) renderParsedPane(rec, getContent(rec));
    });

    $("copyParsedBtn").addEventListener("click", () => {
      const rec = recordMap.get(state.selectedKey);
      if (!rec) return;
      const content = getContent(rec);
      const txt = state.parsedTab === "guard"
        ? JSON.stringify(rec.guardAudit || {}, null, 2)
        : state.parsedTab === "full"
          ? content.full
          : content.compact;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(() => {
          $("copyParsedBtn").textContent = "Copied!";
          setTimeout(() => { $("copyParsedBtn").textContent = "Copy"; }, 1200);
        }).catch(() => {});
      }
    });

    document.querySelectorAll("[data-raw-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        state.rawTab = btn.getAttribute("data-raw-tab");
        state.rawMatchIndex = 0;
        const rec = recordMap.get(state.selectedKey);
        if (rec) renderRawPane(rec, getContent(rec));
      });
    });

    $("rawSearchInput").addEventListener("input", (e) => {
      state.rawSearch = e.target.value;
      state.rawMatchIndex = 0;
      const rec = recordMap.get(state.selectedKey);
      if (rec) renderRawPane(rec, getContent(rec));
    });
    $("rawMatchPrev").addEventListener("click", () => { state.rawMatchIndex--; updateRawHighlights(); });
    $("rawMatchNext").addEventListener("click", () => { state.rawMatchIndex++; updateRawHighlights(); });
    $("rawExpandAllBtn").addEventListener("click", () => {
      $("paneRawBody").querySelectorAll(".json-sec").forEach((s) => s.classList.remove("collapsed"));
    });
    $("rawCollapseAllBtn").addEventListener("click", () => {
      $("paneRawBody").querySelectorAll(".json-sec").forEach((s) => s.classList.add("collapsed"));
    });

    // ---- Cross-Method Parity Matrix & 3-Way Comparison ----
    function renderParityCell(stats) {
      if (!stats) return '<span class="dim">— missing —</span>';
      return (
        '<div class="parity-cell">' +
          '<div class="parity-main">' +
            (stats.ok ? '' : '<span class="badge status-fail" style="margin-right:4px;">FAIL</span>') +
            fmtNum(stats.compactTokens) + ' tok · ' + stats.compactLines + ' ln' +
          '</div>' +
          '<div class="muted">' +
            stats.viewElements + ' el · ' + stats.tokensPerElement + ' tok/el · ' +
            (stats.highAnomalies ? '<span style="color:var(--high)">' + stats.highAnomalies + 'H</span>/' : '') +
            stats.anomalies + ' anom' +
          '</div>' +
        '</div>'
      );
    }

    function getFilteredParityRows() {
      const q = state.paritySearch.trim().toLowerCase();
      return (MANIFEST.crossMethod || []).filter((row) => {
        if (state.parityDomain !== "all" && row.domain !== state.parityDomain) return false;
        if (state.parityIssuesOnly && !(row.parityFlags && row.parityFlags.length)) return false;
        if (q) {
          const hay = (row.id + " " + row.title + " " + row.target + " " + (row.parityFlags || []).join(" ")).toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    }

    function renderParity() {
      const allRows = MANIFEST.crossMethod || [];
      const withIssues = allRows.filter((r) => (r.parityFlags || []).length > 0).length;
      $("paritySummaryLabel").textContent = allRows.length + " classic screens · " + withIssues + " with parity flags";

      const rows = getFilteredParityRows();
      const tbody = $("parityTableBody");
      if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="empty-box">No classic parity rows match filter.</td></tr>';
      } else {
        tbody.innerHTML = rows.map((row) => (
          '<tr class="clickable" data-compare-id="' + esc(row.id) + '" style="' + (state.compareId === row.id ? 'background:var(--accent-soft);' : '') + '">' +
            '<td><strong class="mono">' + esc(row.id) + '</strong> <span class="meta-pill mono">' + esc(row.target) + '</span><br><span class="muted">' + esc(row.title) + '</span></td>' +
            '<td>' + esc(row.domain) + '</td>' +
            '<td>' + renderParityCell(row.methods.webgui) + '</td>' +
            '<td>' + renderParityCell(row.methods.sapgui) + '</td>' +
            '<td>' + renderParityCell(row.methods.diag) + '</td>' +
            '<td><div class="flag-list">' +
              ((row.parityFlags || []).length
                ? row.parityFlags.map((f) => '<span class="flag-pill ' + (/missing|failed|misses|exceeds|high-severity/.test(f) ? 'critical' : '') + '">' + esc(f) + '</span>').join("")
                : '<span class="badge status-ok">Aligned</span>') +
            '</div></td>' +
          '</tr>'
        )).join("");

        tbody.querySelectorAll("[data-compare-id]").forEach((tr) => {
          tr.addEventListener("click", () => {
            state.compareId = tr.getAttribute("data-compare-id");
            renderParity();
            $("compareDrawer").scrollIntoView({ behavior: "smooth", block: "nearest" });
          });
        });
      }

      renderCompareDrawer(rows);
    }

    function renderCompareDrawer(filteredRows) {
      const drawer = $("compareDrawer");
      if (!state.compareId || !crossMap.has(state.compareId)) {
        drawer.style.display = "none";
        drawer.innerHTML = "";
        return;
      }

      const row = crossMap.get(state.compareId);
      const pos = filteredRows.findIndex((r) => r.id === state.compareId);
      drawer.style.display = "block";

      const colsHtml = ["webgui", "sapgui", "diag"].map((m) => {
        const rec = recordMap.get(m + "::" + row.id);
        if (!rec) {
          return (
            '<div class="compare-col">' +
              '<div class="compare-col-head"><span class="m-badge m-' + m + '">' + (METHOD_LABELS[m] || m) + '</span><span class="badge sev-high">Missing</span></div>' +
              '<div class="empty-box">Not captured on ' + esc(METHOD_LABELS[m] || m) + '.</div>' +
            '</div>'
          );
        }
        const content = getContent(rec);
        const txt = state.compareMode === "full" ? content.full : content.compact;
        return (
          '<div class="compare-col">' +
            '<div class="compare-col-head">' +
              '<span class="m-badge m-' + m + '">' + (METHOD_LABELS[m] || m) + '</span>' +
              '<div style="display:flex;gap:6px;align-items:center;">' +
                '<span class="badge ' + (rec.ok ? "status-ok" : "status-fail") + '">' + (rec.ok ? "OK" : "FAIL") + '</span>' +
                '<button data-inspect-one="' + esc(m + "::" + rec.id) + '">Inspect →</button>' +
              '</div>' +
            '</div>' +
            '<div class="compare-col-metrics">' +
              '<span class="meta-pill mono">' + fmtNum(rec.metrics.compactTokens) + ' tok</span>' +
              '<span class="meta-pill mono">' + fmtNum(rec.metrics.compactLines) + ' ln</span>' +
              '<span class="meta-pill mono">' + fmtNum(rec.metrics.viewElements) + ' el (' + rec.metrics.tokensPerElement + '/el)</span>' +
              '<span class="meta-pill mono">' + fmtNum(rec.metrics.rawNodes) + ' raw</span>' +
              (rec.anomalies.length ? '<span class="badge sev-medium">' + rec.anomalies.length + ' anom</span>' : '') +
            '</div>' +
            (rec.files.screenshot
              ? '<div class="compare-shot"><img src="' + esc(rec.files.screenshot) + '" loading="lazy" data-zoom-src="' + esc(rec.files.screenshot) + '" data-zoom-title="' + esc(m + " · " + rec.id) + '" /></div>'
              : '') +
            '<pre class="compare-view">' + esc(txt || "(empty view)") + '</pre>' +
          '</div>'
        );
      }).join("");

      drawer.innerHTML =
        '<div class="panel-head">' +
          '<div>' +
            '<h2 style="display:inline-block;margin-right:8px;">3-Way Comparison: <span class="mono">' + esc(row.id) + '</span> — ' + esc(row.title) + '</h2>' +
            '<span class="meta-pill mono">' + esc(row.target) + '</span> ' +
            ((row.parityFlags || []).map((f) => '<span class="flag-pill" style="margin-left:4px;">' + esc(f) + '</span>').join("")) +
          '</div>' +
          '<div class="panel-controls">' +
            '<button class="pane-tab ' + (state.compareMode === "compact" ? "active" : "") + '" data-cmp-mode="compact">Compact</button>' +
            '<button class="pane-tab ' + (state.compareMode === "full" ? "active" : "") + '" data-cmp-mode="full">Full</button>' +
            '<button id="cmpPrevBtn" ' + (pos <= 0 ? "disabled" : "") + '>← Prev</button>' +
            '<button id="cmpNextBtn" ' + (pos < 0 || pos >= filteredRows.length - 1 ? "disabled" : "") + '>Next →</button>' +
            '<button id="cmpCloseBtn">Close ✕</button>' +
          '</div>' +
        '</div>' +
        '<div class="compare-cols">' + colsHtml + '</div>';

      drawer.querySelectorAll("[data-cmp-mode]").forEach((b) => {
        b.addEventListener("click", () => {
          state.compareMode = b.getAttribute("data-cmp-mode");
          renderCompareDrawer(filteredRows);
        });
      });
      drawer.querySelectorAll("[data-inspect-one]").forEach((b) => {
        b.addEventListener("click", () => openScreenInInspector(b.getAttribute("data-inspect-one"), state.compareMode));
      });
      drawer.querySelectorAll("[data-zoom-src]").forEach((img) => {
        img.addEventListener("click", () => openLightbox(img.getAttribute("data-zoom-src"), img.getAttribute("data-zoom-title")));
      });
      const prev = $("cmpPrevBtn"), next = $("cmpNextBtn");
      if (prev) prev.addEventListener("click", () => { if (pos > 0) { state.compareId = filteredRows[pos - 1].id; renderParity(); } });
      if (next) next.addEventListener("click", () => { if (pos >= 0 && pos < filteredRows.length - 1) { state.compareId = filteredRows[pos + 1].id; renderParity(); } });
      $("cmpCloseBtn").addEventListener("click", () => { state.compareId = null; renderParity(); });
    }

    $("paritySearchInput").addEventListener("input", (e) => { state.paritySearch = e.target.value; renderParity(); });
    $("parityDomainFilter").addEventListener("change", (e) => { state.parityDomain = e.target.value; renderParity(); });
    $("parityIssuesOnly").addEventListener("change", (e) => { state.parityIssuesOnly = e.target.checked; renderParity(); });

    // ---- Lightbox ----
    function openLightbox(src, title) {
      $("lightboxImg").src = src;
      $("lightboxTitle").textContent = title || src;
      $("lightboxRawLink").href = src;
      $("lightboxBody").classList.remove("actual");
      $("lightboxZoomBtn").textContent = "100% Zoom";
      $("lightbox").classList.add("open");
    }
    function closeLightbox() {
      $("lightbox").classList.remove("open");
      $("lightboxImg").src = "";
    }
    $("lightboxCloseBtn").addEventListener("click", closeLightbox);
    $("lightbox").addEventListener("click", (e) => {
      if (e.target === $("lightbox") || e.target === $("lightboxBody")) closeLightbox();
    });
    $("lightboxZoomBtn").addEventListener("click", () => {
      const actual = $("lightboxBody").classList.toggle("actual");
      $("lightboxZoomBtn").textContent = actual ? "Fit Screen" : "100% Zoom";
    });

    // ---- Global Keyboard Navigation ----
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if ($("lightbox").classList.contains("open")) {
          closeLightbox();
          return;
        }
        if (state.view === "parity" && state.compareId) {
          state.compareId = null;
          renderParity();
          return;
        }
      }
      const tag = (document.activeElement && document.activeElement.tagName || "").toLowerCase();
      if (tag === "input" || tag === "select" || tag === "textarea") return;
      if (state.view === "inspector" && !$("lightbox").classList.contains("open")) {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          stepInspector(-1);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          stepInspector(1);
        }
      }
    });

    // ---- Boot ----
    renderTopMeta();
    initInspectorFilters();
    renderOverview();
  })();
  </script>
</body>
</html>
`;
}

/**
 * Generates `report-data-manifest.js`, per-method `report-data-<method>.js`,
 * and `report.html` inside `outDir`, returning the absolute path to `report.html`.
 */
export async function buildHtmlReport(outDir: string, manifest?: RunManifest): Promise<string> {
  const absOut = resolve(outDir);
  let resolvedManifest = manifest;
  if (!resolvedManifest) {
    const manifestPath = join(absOut, "manifest.json");
    if (existsSync(manifestPath)) {
      resolvedManifest = JSON.parse(readFileSync(manifestPath, "utf8")) as RunManifest;
    } else {
      resolvedManifest = await finalizeRun(absOut);
    }
  }

  writeFileSync(
    join(absOut, "report-data-manifest.js"),
    `window.__AUDIT_MANIFEST__ = ${safeScriptJson(resolvedManifest)};\n`,
    "utf8",
  );

  for (const method of resolvedManifest.methods) {
    const byId: Record<string, ScreenContentPayload> = {};
    for (const record of resolvedManifest.records) {
      if (record.method !== method) continue;
      byId[record.id] = buildScreenContent(absOut, record);
    }
    writeFileSync(
      join(absOut, `report-data-${method}.js`),
      `window.__AUDIT_CONTENT__ = window.__AUDIT_CONTENT__ || {};\nwindow.__AUDIT_CONTENT__[${JSON.stringify(method)}] = ${safeScriptJson(byId)};\n`,
      "utf8",
    );
  }

  const reportPath = join(absOut, "report.html");
  writeFileSync(reportPath, renderHtml(resolvedManifest.methods), "utf8");
  return reportPath;
}

if (import.meta.main) {
  const outDir = process.argv[2];
  if (!outDir) {
    console.error("Usage: bun scripts/dev/fidelity/report.ts <outDir>");
    process.exit(1);
  }
  const manifest = await finalizeRun(outDir);
  const reportPath = await buildHtmlReport(outDir, manifest);
  const anomalies = manifest.records.reduce((n, r) => n + r.anomalies.length, 0);
  console.log(
    `Built fidelity audit report for ${manifest.records.length} screens (${anomalies} anomalies, ${manifest.crossMethod.length} parity rows): ${reportPath}`,
  );
}
