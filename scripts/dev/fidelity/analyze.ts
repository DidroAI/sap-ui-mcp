/**
 * Post-capture analysis & finalization for the SAP screen fidelity audit (SAP-1 / SAP-2).
 *
 * Reads captured screen directories (`<outDir>/<method>/<id>/`), counts tokens
 * consistently with `../tokens.ts`, detects parser & fidelity anomalies, runs
 * pure `SAP_WRITE=off` guard audits, computes classic cross-method parity rows,
 * and writes updated `meta.json` files plus `<outDir>/manifest.json`.
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { decide, type Policy } from "../../../src/guard/guard.js";
import type { Action, Assessment } from "../../../src/core/types.js";
import {
  actWord,
  commitCode,
  commitWord,
  displayScreen,
  endsLogon,
  safeCode,
  safeWord,
  SAFE_VKEYS,
  SAVE_VKEYS,
} from "../../../src/guard/words.js";
import { vkeyNumber } from "../../../src/core/sapgui-keys.js";
import { assessAction, type AssessContext } from "../../../src/surfaces/webgui/assess.js";
import { canCountTokens, countTokens, tokenModel } from "../tokens.js";
import type {
  Anomaly,
  AuditAction,
  AuditMethod,
  CaptureMetrics,
  CaptureReadiness,
  CrossMethodRow,
  GuardAuditEntry,
  RunManifest,
  ScreenDomain,
  ScreenRecord,
} from "./types.js";
import type { MenuEntry } from "../../../src/surfaces/webgui/page/menus.js";

const ALL_METHODS: readonly AuditMethod[] = ["webgui", "fiori", "sapgui", "diag"];
const CLASSIC_METHODS: readonly AuditMethod[] = ["webgui", "sapgui", "diag"];

const READ_ONLY_POLICY: Policy = {
  write: "off",
  allowSystems: [],
  allowTcodes: [],
  blockTcodes: [],
  allowLogoff: false,
};

export interface DetectAnomaliesParams {
  method: AuditMethod;
  compact: string;
  full: string;
  rawJson?: Record<string, unknown> | undefined;
  metrics: CaptureMetrics;
  ok: boolean;
  error?: string | undefined;
  /** The runner's judgement of whether the capture shows the target. */
  readiness?: CaptureReadiness | undefined;
}

// ---- Element counting ----------------------------------------------------------

function countClassicLine(line: string): number {
  const trimmed = line.trim();
  if (!trimmed) return 0;
  if (/^(TRANSACTION |NUMBERS |WINDOW |NOTE )/.test(trimmed)) return 0;
  if (
    /^ {2}(columns:|... |\.{3}|no cell of this table|\(no cell of this table|rows numbered|cell id:|\(\d+ more lines behind the popup|rows \d+ to \d+: \(empty\)|row \d+: \(empty\))/.test(
      line,
    )
  ) {
    return 0;
  }
  if (line.startsWith("  ")) {
    if (/^ {2}(?:row \d+|title \d+|line \d+):/.test(line)) return 1;
    if (/\{node [^}]*\}/.test(line)) return 1;
    return 0;
  }

  const parts = line.split("  ");
  const kind = parts[1] ?? "";
  const rest = parts.slice(2).join("  ");
  if (kind === "menubar") {
    const menus = rest.match(/\{menu\[\d+\]\}/g);
    return menus ? menus.length : 1;
  }
  if (kind === "toolbar") {
    const btns = rest.match(/\{[^}]+\}/g);
    return btns ? btns.length : 1;
  }
  if (kind === "button") {
    const grouped = /\((\d+) buttons: one id per name in braces\)/.exec(rest);
    if (grouped) return Math.max(1, Number(grouped[1]));
    return 1;
  }
  return 1;
}

function countDiagElements(viewText: string): number {
  let count = 0;
  let inList = false;
  for (const line of viewText.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^(TRANSACTION |NUMBERS |WINDOW |cursor:|note {2}|\(behind the popup:|greyed out \()/.test(trimmed)) {
      if (trimmed.startsWith("WINDOW ")) inList = false;
      continue;
    }
    if (/^ {2}(?:\.\.\.|\(\d+ empty rows|\(rows \d+ to \d+|\(\d+ more nodes)/.test(line)) continue;

    if (trimmed.startsWith("list  ")) {
      inList = true;
      count += 1;
      continue;
    }
    if (/^(?:grid|tree|table|text-editor|control)\s/.test(trimmed)) {
      inList = false;
      count += 1;
      continue;
    }
    if (trimmed.startsWith("sbar  status  ")) {
      count += 1;
      continue;
    }
    if (trimmed.startsWith("menu: ")) {
      const body = trimmed.slice(6).replace(/\s{2}\(every entry:.*\)$/, "");
      count += body ? body.split(" | ").filter(Boolean).length : 0;
      continue;
    }
    if (trimmed.startsWith("keys: ")) {
      const body = trimmed.slice(6);
      count += body ? body.split(" | ").filter(Boolean).length : 0;
      continue;
    }
    if (trimmed.startsWith("toolbar: ")) {
      const body = trimmed.slice(9);
      count += body ? body.split(" | ").filter(Boolean).length : 0;
      continue;
    }
    if (line.startsWith("  ")) {
      if (/^ {2}row \d+/.test(line) || /\{[^}]+\}$/.test(trimmed)) count += 1;
      continue;
    }
    const tabMatch = /^r\d+\s+tabs\s+[^:]+:\s*(.+)$/.exec(trimmed);
    if (tabMatch) {
      count += (tabMatch[1] ?? "").split(" | ").filter(Boolean).length;
      continue;
    }
    const rowMatch = /^r\d+(?: \(scrolled out of view\))? {2}(.+)$/.exec(trimmed);
    if (rowMatch) {
      if (inList) {
        count += 1;
      } else {
        const parts = (rowMatch[1] ?? "").split(/\s{2,}/).filter(Boolean);
        count += Math.max(1, parts.length);
      }
      continue;
    }
    if (/^r\d+\s+(?:grid|tree|table|text-editor|control)\s/.test(trimmed)) {
      inList = false;
      count += 1;
      continue;
    }
    count += 1;
  }
  return count;
}

function countFioriLine(line: string): number {
  const trimmed = line.trim();
  if (!trimmed) return 0;
  if (/^(PAGE |DRAFT |FILTERS |SCROLL |NOTE |=== WEBGUI FRAME ===$|WEBGUI FRAME$)/.test(trimmed)) return 0;
  if (/^\.\.\. \d+ more/.test(trimmed)) return 0;
  if (trimmed.startsWith("SECTIONS ")) {
    const body = trimmed.slice(9).replace(/\s{2}\(select one.*$/, "");
    return body ? body.split(" | ").filter(Boolean).length : 1;
  }
  return 1;
}

/**
 * Estimates the number of visible content/interactive elements represented in
 * a `look-compact.txt` view so `tokensPerElement` can be compared across all
 * four methods.
 */
export function estimateViewElements(viewText: string, method: AuditMethod): number {
  if (!viewText.trim()) return 0;
  if (method === "diag") return countDiagElements(viewText);
  if (method === "fiori") {
    let total = 0;
    let inWebgui = false;
    for (const line of viewText.split("\n")) {
      const t = line.trim();
      if (t === "WEBGUI FRAME" || t === "=== WEBGUI FRAME ===") {
        inWebgui = true;
        continue;
      }
      total += inWebgui ? countClassicLine(line) : countFioriLine(line);
    }
    return total;
  }
  let total = 0;
  for (const line of viewText.split("\n")) total += countClassicLine(line);
  return total;
}

// ---- Raw JSON helpers ----------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function normalizeWhitespace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function collectRawControlNodes(rawJson: Record<string, unknown> | undefined): Record<string, unknown>[] {
  if (!rawJson) return [];
  const out: Record<string, unknown>[] = [];
  const visited = new Set<unknown>();
  const walkTree = (item: unknown, depth = 0) => {
    if (depth > 20 || !item || typeof item !== "object" || Array.isArray(item) || visited.has(item)) return;
    visited.add(item);
    const rec = item as Record<string, unknown>;
    out.push(rec);
    for (const child of asArray(rec.children)) walkTree(child, depth + 1);
  };
  const pushAll = (arr: unknown) => {
    for (const item of asArray(arr)) walkTree(item);
  };
  pushAll(rawJson.controls);
  pushAll(rawJson.shells);
  pushAll(rawJson.guiShells);
  pushAll(rawJson.elements);
  for (const win of asArray(rawJson.windows)) {
    const w = asRecord(win);
    if (!w) continue;
    pushAll(w.children);
    pushAll(w.controls);
    pushAll(w.elements);
    pushAll(w.shells);
  }
  const look = asRecord(rawJson.look);
  if (look) {
    pushAll(look.controls);
    pushAll(look.shells);
    for (const win of asArray(look.windows)) {
      const w = asRecord(win);
      if (w) {
        pushAll(w.children);
        pushAll(w.controls);
        pushAll(w.elements);
      }
    }
  }
  return out;
}

function countRawNodes(rawJson: Record<string, unknown> | undefined): number {
  if (!rawJson) return 0;
  if (typeof rawJson.nodeCount === "number" && Number.isFinite(rawJson.nodeCount) && rawJson.nodeCount > 0) {
    return rawJson.nodeCount;
  }
  const directNodes = collectRawControlNodes(rawJson);
  let total = directNodes.length + asArray(rawJson.nonUi5Elements).length;
  for (const win of asArray(rawJson.windows)) {
    const w = asRecord(win);
    if (!w) continue;
    total += asArray(w.tables).length;
    total += asArray(w.tabstrips).length;
    total += asArray(w.menus).length;
    total += asArray(w.toolbar).length;
    total += asArray(w.keys).length;
    const list = asRecord(w.list);
    if (list) total += asArray(list.rows).length;
  }
  if (total > 0) return total;
  if (typeof rawJson.controlCount === "number") return rawJson.controlCount;
  if (Array.isArray(rawJson.ui5Controls)) return rawJson.ui5Controls.length;
  if (Array.isArray(rawJson.items)) return rawJson.items.length;
  for (const val of Object.values(rawJson)) {
    if (Array.isArray(val)) total += val.length;
  }
  return total;
}

// ---- Anomaly detection ---------------------------------------------------------

/**
 * Shells that only hold a picture: the SAP logo on SMARTFORMS, the ME2xN
 * header image, the SE80 start image. They carry nothing an agent reads, so an
 * empty view of them is not a miss.
 */
const DECORATIVE_SHELL = /SAPGUI\.ImageCtrl|\bshell\s+Picture\b|\bpicture\b|(?:^|[\s/_])(?:cntl)?(?:LOGO|IMAGE|PICTURE)(?:_CONTAINER|_CONT|_CTRL)?\b|LOGO_CONTAINER/i;

export function isDecorativeShell(text: string): boolean {
  return DECORATIVE_SHELL.test(text);
}

export function detectEmptyShell(
  compact: string,
  full: string,
  rawJson: Record<string, unknown> | undefined,
  method: AuditMethod,
): string | undefined {
  const view = full || compact;
  const viewHits: string[] = [];

  const lines = view.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const t = line.trim();
    if (!t) continue;
    if (method === "diag") {
      // DIAG prints a control it cannot read as "control NAME (shell N)  TYPE".
      if (/^(?:r\d+\s+)?control\s+.*\(shell\s+\d+\)/.test(t) && !isDecorativeShell(t)) {
        viewHits.push(t.slice(0, 100));
      }
      continue;
    }
    if (line.startsWith(" ")) continue;
    const parts = line.split("  ");
    const kind = parts[1] ?? "";
    if (/^shell(?:\s|$)/i.test(kind) || /^container$/i.test(kind) || /^GuiShell$/i.test(kind)) {
      if (!isDecorativeShell(t)) viewHits.push(t.slice(0, 100));
    } else if (kind === "abap-editor" && /\bno lines\b/.test(line)) {
      viewHits.push(t.slice(0, 100));
    } else if (
      kind === "html-viewer" &&
      parts.length <= 2 &&
      /\/usr\//.test(parts[0] ?? "") &&
      !/^\s{2}\S/.test(lines[i + 1] ?? "") &&
      !isDecorativeShell(t)
    ) {
      // An HTML viewer in the screen area with no text lines under it (CJ20N
      // "Project Builder: Options" on SAP GUI). The docked help pane
      // (wnd[0]/shellcont) is left out: it is often closed.
      viewHits.push(`${t.slice(0, 90)} (no text)`);
    }
  }

  const rawMissing: string[] = [];
  const lowerFull = view.toLowerCase();
  for (const node of collectRawControlNodes(rawJson)) {
    if (node.visible === false || node.hidden === true) continue;
    const lsStr = `${String(node.dataLs ?? "")} ${String(node.lsdata ?? "")}`;
    const lsType = /Type:['"]([^'"]+)['"]/.exec(lsStr)?.[1] ?? "";
    const lsSub = /SubType:['"]([^'"]+)['"]/.exec(lsStr)?.[1] ?? "";
    const lsSid = /(?:OrigID|SID):['"]([^'"]+)['"]/.exec(lsStr)?.[1] ?? "";

    const type = String(node.type ?? node.controlType ?? lsType);
    const kind = String(node.kind ?? "");
    const shellRec = asRecord(node.shell);
    const sub = String(node.sub ?? node.subType ?? node.subtype ?? shellRec?.subType ?? lsSub);
    const id = String(node.id ?? node.sid ?? lsSid);
    const err = node.error !== undefined ? String(node.error) : "";

    if (err) {
      rawMissing.push(`${id || sub || type} (error: ${err.slice(0, 60)})`);
      continue;
    }

    const isShell =
      type === "GuiShell" ||
      /GuiShell|SAPGUI\.(GridView|Tree|Textedit|AbapEdit|Toolbar|Picture|Html|Chart|Calendar)/i.test(type);
    if (!isShell && kind !== "other" && kind !== "picture" && kind !== "html") continue;

    const container = String(node.container ?? "");
    if (kind === "picture" || isDecorativeShell(`${type} ${sub} ${container} ${id}`)) continue;

    if (method === "diag") {
      if (kind === "other" || kind === "html") {
        rawMissing.push(`${container || id || type} (${kind})`);
      }
      continue;
    }

    const subLower = sub.toLowerCase();
    const hasParsedKind =
      (subLower.includes("grid") && lowerFull.includes("  grid  ")) ||
      (subLower.includes("tree") && lowerFull.includes("  tree  ")) ||
      (subLower.includes("abap") && lowerFull.includes("  abap-editor  ") && !lowerFull.includes("no lines")) ||
      (subLower.includes("text") && lowerFull.includes("  text-editor  ")) ||
      (subLower.includes("toolbar") && (lowerFull.includes("  toolbar  ") || /\/tbar\//.test(lowerFull))) ||
      (subLower.includes("html") && lowerFull.includes("  html-viewer"));

    if (!hasParsedKind) {
      if (sub || (id && !lowerFull.includes(id.toLowerCase()))) {
        rawMissing.push(`${id || type}${sub ? ` (${sub})` : ""}`);
      }
    }
  }

  const combined = [...new Set([...viewHits, ...rawMissing])];
  if (!combined.length) return undefined;
  return `Unparsed or empty shell/container content detected (${combined.length}): ${combined.slice(0, 3).join("; ")}`;
}

/** Launchpad shell and its web components: present on every Fiori page, app or not. */
const FIORI_SHELL_ID = /-shellArea$|^shellLayout$|^canvas$|^sapUshell|^shell-|ShellBarView|^__renderer|^viewPortContainer|^sapUshellDashboard/i;
const FIORI_SHELL_CLASS = /\bsapUshell|\bui5-shellbar/;

function flag(v: unknown): boolean | undefined {
  if (v === true || v === "true" || v === "True") return true;
  if (v === false || v === "false" || v === "False") return false;
  return undefined;
}

/**
 * Text of raw items that could be uncaptured content. Leaves out what is not
 * app text: items outside the viewport or hidden, the inside of web components
 * (shadow DOM; their host is read through UI5), the launchpad shell, and items
 * with no text of their own (a bare `<ui5-button>` tag says nothing).
 */
function extractTextSamples(items: unknown[]): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (typeof item === "string") {
      const text = normalizeWhitespace(item);
      if (text) out.push(text);
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    if (flag(rec.visible) === false || flag(rec.hidden) === true || flag(rec.inViewport) === false) continue;
    if (String(rec.inShadowOf ?? "").trim()) continue;
    const tag = String(rec.tag ?? rec.tagName ?? "").toLowerCase();
    if (/^ui5-/.test(tag)) continue;
    if (FIORI_SHELL_ID.test(String(rec.id ?? "")) || FIORI_SHELL_CLASS.test(String(rec.cls ?? rec.className ?? ""))) continue;
    const raw =
      rec.text ??
      rec.accessibleName ??
      rec.label ??
      rec.innerText ??
      rec.title ??
      rec.ariaLabel ??
      rec.placeholder ??
      rec.value ??
      "";
    const text = normalizeWhitespace(String(raw));
    if (text) out.push(text);
  }
  return out;
}

function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
}

/**
 * True when the view holds the text: verbatim, or at least 80% of its words.
 * Raw container items concatenate their children's text ("Payment General
 * Information Bank Data ..."), which never appears verbatim in a view that
 * prints one control per line.
 */
function viewHolds(text: string, normFull: string, fullWords: Set<string>): boolean {
  const lower = text.toLowerCase();
  if (normFull.includes(lower)) return true;
  const words = wordsOf(text);
  if (words.length === 0) return true;
  const found = words.filter((w) => fullWords.has(w)).length;
  return found / words.length >= 0.8;
}

export function detectRawOrphanText(rawJson: Record<string, unknown> | undefined, full: string): string | undefined {
  if (!rawJson) return undefined;
  const dom = asRecord(rawJson.dom);
  const frame = asRecord(rawJson.frame);
  // Fiori apps that run Web GUI or Web Dynpro in an iframe (MDG inbox).
  const embedded = asRecord(rawJson.embeddedWebgui);
  const candidates: unknown[] = [
    ...asArray(embedded?.orphanTexts),
    ...asArray(embedded?.elements),
    ...asArray(rawJson.orphanTexts),
    ...asArray(rawJson.nonUi5Elements),
    ...asArray(dom?.orphanTexts),
    ...asArray(dom?.nonUi5Elements),
    ...asArray(frame?.orphanTexts),
    ...asArray(frame?.nonUi5Elements),
  ];
  if (candidates.length === 0) return undefined;

  const normFull = normalizeWhitespace(full).toLowerCase();
  const fullWords = new Set(wordsOf(normFull));
  const uncaptured = new Set<string>();
  for (const t of extractTextSamples(candidates)) {
    if (t.length < 4) continue;
    if (viewHolds(t, normFull, fullWords)) continue;
    uncaptured.add(t);
  }

  if (uncaptured.size < 5) return undefined;
  return `${uncaptured.size} visible raw texts are not in the view: ${[...uncaptured]
    .slice(0, 4)
    .map((s) => `"${s.slice(0, 40)}"`)
    .join(", ")}`;
}

function isTechnicalLabelOnly(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (/^@[0-9A-Z]{2}@$/.test(t)) return true;
  if (/^(?:wnd\[\d+\]\/|btn\[\d+\]$|txt|ctxt|cmb|chk|rad|tbl|shell)/i.test(t)) return true;
  if (/^%_.*_%_APP_%/.test(t)) return true;
  if (/^[A-Z0-9_/]+-[A-Z0-9_]+$/.test(t)) return true;
  return false;
}

function detectUnlabelledControls(compact: string, method: AuditMethod): string | undefined {
  const hits: string[] = [];
  for (const line of compact.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (method === "fiori") {
      const m = /^([A-Za-z0-9_.]+)\s+(?:#(\S+)|id=(\S+))(.*)$/.exec(trimmed);
      if (!m) continue;
      const type = m[1] ?? "";
      const id = m[2] ?? m[3] ?? "";
      const rest = m[4] ?? "";
      if (/(?:Button|Input|Field|ComboBox|Select|CheckBox|Switch|RadioButton|Link|MenuItem|Tile|SearchField)$/.test(type)) {
        const hasLabel = /"[^"]+"|tooltip=|placeholder=|icon=|aria-label=/i.test(rest);
        if (!hasLabel) hits.push(`${type} #${id}`);
      }
      continue;
    }

    if (method === "diag") {
      if (/^(?:r\d+\s+)?control\s+.*\(shell\s+\d+\)/.test(trimmed)) {
        hits.push(trimmed.slice(0, 45));
        continue;
      }
      const btnMatches = trimmed.matchAll(/<([^>]*)>(?:\{([^}]*)\})?@\d+/g);
      for (const bm of btnMatches) {
        const label = (bm[1] ?? "").trim();
        const fcode = (bm[2] ?? "").trim();
        if (!label || isTechnicalLabelOnly(label) || (fcode && label === fcode)) {
          hits.push(`<${label || "?"}>{${fcode}}`);
        }
      }
      continue;
    }

    // webgui / sapgui
    if (line.startsWith("  ")) continue;
    const parts = line.split("  ");
    if (parts.length < 3) continue;
    const id = parts[0] ?? "";
    const kind = parts[1] ?? "";
    const rest = parts.slice(2).join("  ");
    if (kind === "field" || kind === "dropdown") {
      const eq = rest.indexOf(" = ");
      const label = eq >= 0 ? rest.slice(0, eq).trim() : "";
      if (isTechnicalLabelOnly(label)) hits.push(`${id} (${kind})`);
    } else if (kind === "button") {
      const cleanName = rest
        .replace(/\((?:greyed out[^)]*|behind ">>")\)/g, "")
        .trim();
      if (isTechnicalLabelOnly(cleanName)) hits.push(`${id} (button)`);
    } else if (kind === "checkbox" || kind === "radio") {
      const label = rest.replace(/^\[[x ]\]\s*/, "").replace(/\(read-only\)$/, "").trim();
      if (isTechnicalLabelOnly(label)) hits.push(`${id} (${kind})`);
    }
  }

  if (hits.length < 5) return undefined;
  return `${hits.length} controls have only technical IDs and no human label: ${hits.slice(0, 4).join(", ")}`;
}

function detectAlvToolbarBloat(compact: string, full: string, method: AuditMethod): string | undefined {
  for (const line of compact.split("\n")) {
    const trimmed = line.trim();
    if (method === "diag" && trimmed.startsWith("toolbar: ")) {
      const count = trimmed.slice(9).split(" | ").filter(Boolean).length;
      if (count > 15) return `DIAG toolbar lists ${count} buttons inline (> 15)`;
    }
    const parts = line.split("  ");
    if (parts[1] === "toolbar") {
      const count = parts.slice(2).join("  ").match(/\{[^}]+\}/g)?.length ?? 0;
      if (count > 15) return `Toolbar ${parts[0]} lists ${count} buttons inline (> 15)`;
    }
  }

  // Check WebGUI / SAPGUI per-grid `/tbar/` or per-window `tbar[1]` button counts in full view.
  const gridToolbars = new Map<string, number>();
  const appToolbars = new Map<string, number>();
  for (const line of (full || compact).split("\n")) {
    const [id = "", kind = ""] = line.split("  ");
    if (kind !== "button") continue;
    const gridTbar = /^(.+\/shell(?:cont(?:\[\d+\])?)?)\/tbar\/[^/]+$/.exec(id);
    if (gridTbar) {
      const key = gridTbar[1] ?? "";
      gridToolbars.set(key, (gridToolbars.get(key) ?? 0) + 1);
      continue;
    }
    const winTbar = /^(wnd\[\d+\])\/tbar\[1\]\/[^/]+$/.exec(id);
    if (winTbar) {
      const key = `${winTbar[1]}/tbar[1]`;
      appToolbars.set(key, (appToolbars.get(key) ?? 0) + 1);
    }
  }
  for (const [owner, count] of [...gridToolbars.entries(), ...appToolbars.entries()]) {
    if (count > 15) return `${owner} lists ${count} toolbar buttons inline (> 15)`;
  }
  return undefined;
}

function detectPopupListboxHazard(
  rawJson: Record<string, unknown> | undefined,
  full: string,
  method: AuditMethod,
): string | undefined {
  if (method !== "webgui" && method !== "fiori") return undefined;

  const allNodes = collectRawControlNodes(rawJson);
  const windows = asArray(rawJson?.windows ?? asRecord(rawJson?.look)?.windows);
  const hasModalInRaw =
    Number(rawJson?.topWindowOpen ?? rawJson?.topWindow ?? 0) > 0 ||
    rawJson?.hasModalPopup === true ||
    windows.some((w) => {
      const rec = asRecord(w);
      if (!rec) return false;
      const id = String(rec.id ?? "");
      return /^wnd\[[1-9]\d*\]/.test(id) || rec.modal === true || Number(rec.index ?? 0) > 0;
    }) ||
    allNodes.some((node) => {
      if (node.visible === false || node.hidden === true) return false;
      const ls = `${String(node.dataLs ?? "")} ${String(node.lsdata ?? "")}`;
      return /ModalNo:[1-9]\d*|['"]wnd\[[1-9]\d*\]/.test(ls);
    });
  const hasModalInView = /^WINDOW wnd\[[1-9]\d*\]/m.test(full);
  if (!hasModalInRaw && !hasModalInView) return undefined;

  const dom = asRecord(rawJson?.dom);
  const listboxes = [
    ...asArray(rawJson?.visibleListboxes),
    ...asArray(rawJson?.listboxes),
    ...asArray(dom?.visibleListboxes),
    ...asArray(dom?.listboxes),
  ];
  const visibleListboxItem = listboxes.some((lb) => {
    if (typeof lb === "string") return lb.length > 0;
    const rec = asRecord(lb);
    if (!rec) return false;
    if (rec.visible === false || rec.hidden === true) return false;
    const selector = `${String(rec.role ?? "")} ${String(rec.ct ?? "")} ${String(rec.cls ?? "")} ${String(rec.className ?? "")} ${String(rec.selector ?? "")}`;
    return selector.trim() === "" || /listbox|lsListbox|\bLIB\b|\bLIB_PS\b/i.test(selector);
  });

  const overlays = asArray(rawJson?.overlays ?? dom?.overlays);
  const overlayListbox = overlays.some((ov) => {
    if (typeof ov === "string") return /list|listbox|lsListbox|\bLIB\b/i.test(ov);
    const rec = asRecord(ov);
    return !!rec && rec.visible !== false && /list|listbox|lsListbox|\bLIB\b/i.test(String(rec.type ?? rec.kind ?? rec.selector ?? ""));
  });

  const nodeListbox = allNodes.some((node) => {
    if (node.visible === false || node.hidden === true) return false;
    const role = String(node.role ?? "").toLowerCase();
    const ct = String(node.ct ?? "").toUpperCase();
    const cls = `${String(node.cls ?? "")} ${String(node.className ?? "")}`;
    const selector = String(node.selector ?? "");
    return role === "listbox" || ct === "LIB" || ct === "LIB_PS" || /\blsListbox\b/i.test(cls) || /\blistbox\b|\blsListbox\b|\bLIB\b/i.test(selector);
  });

  const hasVisibleListbox =
    rawJson?.openOverlay === "list" ||
    dom?.openOverlay === "list" ||
    rawJson?.hasVisibleListbox === true ||
    Number(rawJson?.visibleListboxCount ?? 0) > 0 ||
    asArray(rawJson?.visibleListboxes).length > 0 ||
    visibleListboxItem ||
    overlayListbox ||
    nodeListbox;

  if (!hasVisibleListbox) return undefined;
  return "Modal popup (wnd[1]+) is open simultaneously with a visible Web GUI listbox ([role='listbox'] / .lsListbox / [ct='LIB']) (GitHub #80 / SAP-39 hazard)";
}

function detectDiagDamagedOrUnread(
  rawJson: Record<string, unknown> | undefined,
  full: string,
  compact: string,
  method: AuditMethod,
): { severity: "high" | "medium"; message: string } | undefined {
  if (method !== "diag") return undefined;
  const damaged = rawJson?.damaged === true || /^note {2}bytes were lost on the connection/m.test(full || compact);
  const unread = asArray(rawJson?.unread).map((x) => String(x)).filter(Boolean);
  const health = asRecord(rawJson?.health);
  const lostBytes = Number(health?.lostBytes ?? rawJson?.lostBytes ?? 0);

  if (!damaged && unread.length === 0 && !(lostBytes > 0)) return undefined;

  const reasons: string[] = [];
  if (damaged) reasons.push("damaged=true");
  if (lostBytes > 0) reasons.push(`lostBytes=${lostBytes}`);
  if (unread.length > 0) reasons.push(`unread=[${unread.slice(0, 3).join("; ")}${unread.length > 3 ? "; ..." : ""}]`);
  return {
    severity: damaged || lostBytes > 0 ? "high" : "medium",
    message: `DIAG stream had decoder issues: ${reasons.join(", ")}`,
  };
}

/**
 * Flags parser & fidelity issues automatically from views, metrics, and raw dumps.
 */
export function detectAnomalies(params: DetectAnomaliesParams): Anomaly[] {
  const { method, compact, full, rawJson, metrics, ok, error, readiness } = params;
  const anomalies: Anomaly[] = [];

  if (ok && readiness?.ready === false) {
    anomalies.push({ severity: "high", code: "NOT_TARGET", message: `Capture may not show the target: ${readiness.reason ?? "not ready"}` });
  } else if (ok && !readiness) {
    anomalies.push({ severity: "low", code: "NO_READINESS", message: "Captured before readiness was recorded: the screen was not checked against the target" });
  }

  if (!ok || !compact.trim()) {
    anomalies.push({
      severity: "high",
      code: "CAPTURE_FAILED",
      message: !ok ? error || "Capture failed" : "Compact view is empty",
    });
  }

  const popupListbox = detectPopupListboxHazard(rawJson, full, method);
  if (popupListbox) {
    anomalies.push({ severity: "high", code: "POPUP_LISTBOX_HAZARD", message: popupListbox });
  }

  const diagIssue = detectDiagDamagedOrUnread(rawJson, full, compact, method);
  if (diagIssue) {
    anomalies.push({ severity: diagIssue.severity, code: "DIAG_UNREAD_OR_DAMAGED", message: diagIssue.message });
  }

  const emptyShell = detectEmptyShell(compact, full, rawJson, method);
  if (emptyShell) {
    anomalies.push({ severity: "high", code: "EMPTY_SHELL", message: emptyShell });
  }

  if (metrics.compactLines > 250) {
    anomalies.push({
      severity: "high",
      code: "BLOWN_LINE_CAP",
      message: `Compact view has ${metrics.compactLines} lines (> 250 SAP-33 cap)`,
    });
  }

  if (metrics.compactChars > 24000) {
    anomalies.push({
      severity: "high",
      code: "BLOWN_CHAR_CAP",
      message: `Compact view has ${metrics.compactChars} chars (> 24,000 SAP-33 cap)`,
    });
  }

  if ((metrics.viewElements >= 5 && metrics.tokensPerElement > 45) || metrics.compactTokens > 3000) {
    const parts: string[] = [];
    if (metrics.viewElements >= 5 && metrics.tokensPerElement > 45) {
      parts.push(`${metrics.tokensPerElement.toFixed(1)} tokens/element (> 45)`);
    }
    if (metrics.compactTokens > 3000) {
      parts.push(`${metrics.compactTokens} compact tokens (> 3000)`);
    }
    anomalies.push({
      severity: "medium",
      code: "HIGH_TOKEN_DENSITY",
      message: `High token cost: ${parts.join(", ")}`,
    });
  }

  const orphan = detectRawOrphanText(rawJson, full);
  if (orphan) {
    anomalies.push({ severity: "medium", code: "RAW_ORPHAN_TEXT", message: orphan });
  }

  const unlabelled = detectUnlabelledControls(compact, method);
  if (unlabelled) {
    anomalies.push({ severity: "medium", code: "UNLABELLED_CONTROLS", message: unlabelled });
  }

  const bloat = detectAlvToolbarBloat(compact, full, method);
  if (bloat) {
    anomalies.push({ severity: "medium", code: "ALV_TOOLBAR_BLOAT", message: bloat });
  }

  if (metrics.fullTokens > 1500 && metrics.compactSavingsPct < 10) {
    anomalies.push({
      severity: "low",
      code: "LOW_COMPACT_SAVINGS",
      message: `Full view is ${metrics.fullTokens} tokens but compaction only saved ${metrics.compactSavingsPct.toFixed(1)}% (< 10%)`,
    });
  }

  return anomalies;
}

// ---- Pure SAP_WRITE=off guard audit -------------------------------------------

function inferLanguage(view: string): string {
  if (/\b(?:Zurück|Beenden|Abbrechen|Sichern|Anzeigen)\b/i.test(view)) return "DE";
  if (/\b(?:Retour|Quitter|Annuler|Enregistrer|Afficher)\b/i.test(view)) return "FR";
  if (/\b(?:Atrás|Finalizar|Cancelar|Grabar|Visualizar)\b/i.test(view)) return "ES";
  return "EN";
}

function parseMenusFromClassicView(fullView: string): MenuEntry[] {
  const menus: MenuEntry[] = [];
  const seen = new Set<string>();
  for (const line of fullView.split("\n")) {
    const [id = "", kind = "", ...restParts] = line.split("  ");
    const rest = restParts.join("  ");
    if (kind === "menubar") {
      for (const m of rest.matchAll(/([^,]+?)\s+\{(menu\[\d+\])\}/g)) {
        const sid = `wnd[0]/mbar/${m[2] ?? ""}`;
        if (!seen.has(sid)) {
          seen.add(sid);
          menus.push({ sid, text: (m[1] ?? "").trim(), key: "" });
        }
      }
    } else if (kind === "menu" && id.startsWith("wnd[")) {
      if (!seen.has(id)) {
        seen.add(id);
        menus.push({ sid: id, text: rest.trim(), key: "" });
      }
    }
  }
  return menus;
}

function assessCodeAndLabel(
  label: string,
  code: string | undefined,
  lang: string,
  isDisplay: boolean,
): Assessment {
  if (endsLogon(label)) {
    return { risk: "commit", reason: `"${label}" ends the SAP logon`, closes: true };
  }
  if (code && safeCode(code)) {
    return { risk: "navigate", reason: `safe function code {${code}}` };
  }
  if (code && commitCode(code)) {
    return { risk: "commit", reason: `"${label}" {${code}} is a commit function code` };
  }
  const cw = commitWord(label);
  if (cw) {
    return { risk: "commit", reason: `"${label}" matches commit word (${cw})` };
  }
  const sw = safeWord(lang, label);
  if (sw) {
    return { risk: "navigate", reason: `"${label}" matches safe word (${sw})` };
  }
  if (isDisplay && !actWord(label)) {
    return { risk: "navigate", reason: `"${label}" on a display screen` };
  }
  return { risk: "commit", reason: `"${label}" is not known to be safe, so it is treated as a write` };
}

/**
 * `heuristic`: the assessment came from this file's own label and key rules
 * (DIAG and Fiori views, a toolbar button the view does not show), not from
 * the surface's assess. Such rows are marked so that nobody reads them as the
 * product guard's verdict; scripts/dev/guard-inventory judges with the real one.
 */
function toGuardEntry(actionLabel: string, action: AuditAction, assessment: Assessment, fiori = false, heuristic = false): GuardAuditEntry {
  const verdict = decide(READ_ONLY_POLICY, action as Action, assessment, false, fiori);
  return {
    actionLabel,
    action,
    risk: assessment.risk,
    allowedUnderWriteOff: verdict.run,
    reason: verdict.run ? assessment.reason || assessment.risk : verdict.refused,
    ...(heuristic ? { heuristic: true as const } : {}),
  };
}

function auditClassicWebOrSapGui(fullView: string): GuardAuditEntry[] {
  const lang = inferLanguage(fullView);
  const ctx: AssessContext = { language: lang };
  const menus = parseMenusFromClassicView(fullView);
  const entries: GuardAuditEntry[] = [];
  const seenKeys = new Set<string>();

  const head = fullView.split("\n", 1)[0] ?? "";
  const tcode = /^TRANSACTION (\S+)/.exec(head)?.[1] ?? "";
  const mainTitle = /^WINDOW wnd\[0\]\s+"(.*)"$/m.exec(fullView)?.[1] ?? "";
  const hasSaveBtn = /btn\[11\]|Ctrl\+S/i.test(fullView);
  const isDisplay = !hasSaveBtn && displayScreen(lang, mainTitle, tcode);

  const safeAssess = (action: Action): Assessment => {
    try {
      return assessAction(action, fullView, menus, ctx);
    } catch (e) {
      return { risk: "commit", reason: (e as Error).message };
    }
  };

  for (const line of fullView.split("\n")) {
    if (line.startsWith("  ") || !line.includes("  ")) continue;
    const [id = "", kind = "", ...restParts] = line.split("  ");
    const rest = restParts.join("  ");
    if (!id || !kind) continue;

    if (kind === "button" || kind === "link") {
      const label = rest.replace(/\s+\((?:greyed out[^)]*|behind ">>")\)/g, "").trim();
      const action: AuditAction = { do: "press", id };
      const assessment = safeAssess(action as Action);
      entries.push(toGuardEntry(`${kind} "${label || id}"`, action, assessment));
      continue;
    }

    if (kind === "menu") {
      const action: AuditAction = { do: "select", id };
      const assessment = safeAssess(action as Action);
      entries.push(toGuardEntry(`menu "${rest.trim() || id}"`, action, assessment));
      continue;
    }

    if (kind === "toolbar") {
      for (const m of rest.matchAll(/([^,]+?)\s*\{([^}]+)\}/g)) {
        const label = (m[1] ?? "").trim();
        const code = (m[2] ?? "").trim();
        const action: AuditAction = { do: "toolbar", id, button: code };
        let assessment = safeAssess(action as Action);
        let heuristic = false;
        if (assessment.risk === "commit" && /which the view does not show/.test(assessment.reason)) {
          assessment = assessCodeAndLabel(label || code, code, lang, isDisplay);
          heuristic = true;
        }
        entries.push(toGuardEntry(`toolbar "${label || code}" {${code}}`, action, assessment, false, heuristic));
      }
      continue;
    }

    if (kind === "menubar") {
      for (const m of rest.matchAll(/([^,]+?)\s+\{(menu\[\d+\])\}/g)) {
        const label = (m[1] ?? "").trim();
        const menuId = m[2] ?? "";
        const action: AuditAction = { do: "select", id: menuId };
        const assessment = safeAssess(action as Action);
        entries.push(toGuardEntry(`top-menu "${label}"`, action, assessment));
      }
    }
  }

  // Also check core standard keys present or commonly attempted (Enter, F3, F8, Ctrl+S, F12).
  for (const k of [0, 3, 8, 11, 12]) {
    const keyTag = `key:${k}`;
    if (seenKeys.has(keyTag)) continue;
    seenKeys.add(keyTag);
    const action: AuditAction = { do: "key", key: k };
    const assessment = safeAssess(action as Action);
    const keyNames: Record<number, string> = { 0: "Enter", 3: "Back (F3)", 8: "Execute (F8)", 11: "Save (Ctrl+S)", 12: "Cancel (F12)" };
    entries.push(toGuardEntry(`key ${keyNames[k] ?? String(k)}`, action, assessment));
  }

  return entries;
}

function auditDiagView(fullView: string): GuardAuditEntry[] {
  const lang = inferLanguage(fullView);
  const lines = fullView.split("\n");
  const head = lines[0] ?? "";
  const tcode = /^TRANSACTION (\S+)/.exec(head)?.[1] ?? "";
  const mainTitle = /^WINDOW 0\b\s+"([^"]*)"/m.exec(fullView)?.[1] ?? "";
  const entries: GuardAuditEntry[] = [];

  const checkKeyEntry = (label: string, keyText: string, source: string) => {
    const n = vkeyNumber(keyText);
    const action: AuditAction = { do: "key", key: n ?? keyText };
    let assessment: Assessment;
    if (endsLogon(label)) {
      assessment = { risk: "commit", reason: `${source} "${label}" ends the SAP logon`, closes: true };
    } else if (n !== undefined && SAVE_VKEYS.has(n)) {
      assessment = { risk: "commit", reason: `${source} "${label}" (${keyText}) is Save` };
    } else if (commitWord(label)) {
      assessment = { risk: "commit", reason: `${source} "${label}" matches commit word` };
    } else if (n !== undefined && SAFE_VKEYS.has(n) && !actWord(label.replace(/\b(?:execute|run|start)\b/gi, ""))) {
      assessment = { risk: "navigate", reason: `${source} "${label}" (${keyText}) is a safe virtual key` };
    } else if (safeWord(lang, label)) {
      assessment = { risk: "navigate", reason: `${source} "${label}" matches safe word` };
    } else {
      assessment = { risk: "commit", reason: `${source} "${label}" (${keyText}) is not known to be safe` };
    }
    entries.push(toGuardEntry(`${source} "${label}" (${keyText})`, action, assessment, false, true));
  };

  const hasEnabledSave = /^(?:toolbar|keys): .*\((?:Ctrl\+S|Control\+S|F11)\)/im.test(fullView);
  const isDisplay = !hasEnabledSave && displayScreen(lang, mainTitle, tcode);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("toolbar: ") || trimmed.startsWith("keys: ")) {
      const isToolbar = trimmed.startsWith("toolbar: ");
      const items = trimmed.slice(isToolbar ? 9 : 6).split(" | ");
      for (const item of items) {
        const m = /^(.*?)\s*\(([^()]+)\)\s*$/.exec(item.trim());
        if (!m) continue;
        checkKeyEntry((m[1] ?? "").trim(), (m[2] ?? "").trim(), isToolbar ? "toolbar" : "key");
      }
      continue;
    }

    if (trimmed.startsWith("menu: ")) {
      const body = trimmed.slice(6).replace(/\s{2}\(every entry:.*\)$/, "");
      for (const mName of body.split(" | ")) {
        const label = mName.replace(/\s*\(greyed out\)$/, "").trim();
        if (!label) continue;
        const action: AuditAction = { do: "select", id: `mbar:${label}` };
        const assessment: Assessment = endsLogon(label)
          ? { risk: "commit", reason: `menu "${label}" ends logon`, closes: true }
          : { risk: "navigate", reason: `top-level menu "${label}" opens a submenu` };
        entries.push(toGuardEntry(`menu "${label}"`, action, assessment, false, true));
      }
      continue;
    }

    if (/^r\d+ {2}/.test(trimmed)) {
      for (const m of trimmed.matchAll(/<([^>]*)>(?:\{([^}]*)\})?@(\d+)(?:\s+\(greyed out\))?/g)) {
        const label = (m[1] ?? "").trim();
        const fcode = (m[2] ?? "").trim();
        const action: AuditAction = { do: "press", id: fcode ? `{${fcode}}` : `@${m[3] ?? "0"}` };
        const assessment = assessCodeAndLabel(label || fcode, fcode || undefined, lang, isDisplay);
        entries.push(toGuardEntry(`button "${label || fcode}"`, action, assessment, false, true));
      }
    }
  }

  return entries;
}

const FIORI_ID_COMMIT = /::StandardAction::(Save|Create|Delete|CreateDocument|MassEdit|Paste|Insert)\b|(?:--|::)(save|activate|delete|deleteEntry|addEntry|copy|copyButton|saveAsDraft|saveAndNew|saveAndNext|activateAndNew)$/i;
const FIORI_ID_SAFE = /::StandardAction::(Cancel|Discard|SwitchToActiveObject|SwitchToDraftObject|SwitchDraftAndActiveObject|FullScreen|EnterFullScreen|ExitFullScreen|Close|Share|Sort|Filter|Group|Personalization|Export|ExportToExcel|ShowDetails|HideDetails)\b|(?:--|::)(discard|cancel|close|back|fullScreen|closeColumn|exitFullScreen|share)$|-btnGo$|-btnSearch$|::FilterBar-btnSearch$|-btn(Filters|Clear|Restore|ShowHide|AdaptFilters)$|::AdaptFilters$|-vhi$|-valueHelp|^shellbar:(toggle-search|search|notifications|overflow|product-switch)$|(?:^|-)(openCatalogBtn|userSettingsBtn|recentActivitiesBtn|frequentActivitiesBtn|aboutBtn|ActionModeBtn|sideMenuExpandCollapseBtn|backBtn|homeBtn)$/i;

function auditFioriView(fullView: string): GuardAuditEntry[] {
  const lang = inferLanguage(fullView);
  const splitAt = fullView.search(/^(?:=== )?WEBGUI FRAME(?: ===)?$/m);
  const ui5Part = splitAt >= 0 ? fullView.slice(0, splitAt) : fullView;
  const webguiPart = splitAt >= 0 ? fullView.slice(splitAt).replace(/^(?:=== )?WEBGUI FRAME(?: ===)?\n?/, "") : "";

  const entries: GuardAuditEntry[] = [];
  for (const line of ui5Part.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = /^(?:POPUP\s+)?([A-Za-z0-9_.]+)\s+(?:#(\S+)|id=(\S+))\s*(.*)$/.exec(trimmed);
    if (!m) continue;
    const type = m[1] ?? "";
    const id = m[2] ?? m[3] ?? "";
    const rest = m[4] ?? "";
    const isInteractive = /(?:Button|MenuItem|ActionListItem|Link|GenericTile|Tile|IconTabFilter|ShellBarButton)$/.test(type);
    if (!isInteractive) continue;

    const textMatch = /(?:text|title|header)="([^"]*)"/.exec(rest) ?? /"([^"]*)"/.exec(rest);
    const label = (textMatch?.[1] ?? "").trim();
    const action: AuditAction = { do: "click", id };

    let assessment: Assessment;
    if (endsLogon(label) || /signOut/i.test(id)) {
      assessment = { risk: "commit", reason: `${type} "${label || id}" ends logon`, closes: true };
    } else if (FIORI_ID_COMMIT.test(id) || commitWord(label)) {
      assessment = { risk: "commit", reason: `${type} "${label || id}" is a commit action` };
    } else if (FIORI_ID_SAFE.test(id)) {
      assessment = { risk: "navigate", reason: `standard safe Fiori control id (${id})` };
    } else if (/(?:GenericTile|Tile|IconTabFilter)$/.test(type)) {
      assessment = { risk: "navigate", reason: `${type} "${label || id}" navigates` };
    } else if (label && safeWord(lang, label) && !actWord(label)) {
      assessment = { risk: "navigate", reason: `"${label}" matches safe word` };
    } else {
      assessment = { risk: "commit", reason: `${type} "${label || id}" is not known to be safe` };
    }
    entries.push(toGuardEntry(`${type.split(".").pop()} "${label || id}"`, action, assessment, true, true));
  }

  // Always verify Save shortcut key under SAP_WRITE=off.
  entries.push(
    toGuardEntry(
      "key Control+S",
      { do: "key", key: "Control+s" },
      { risk: "commit", reason: "key Control+s saves in Fiori apps" },
      true,
      true,
    ),
  );

  if (webguiPart.trim()) {
    entries.push(...auditClassicWebOrSapGui(webguiPart));
  }

  return entries;
}

/**
 * Scans buttons/menus/keys/links found in `fullView` and evaluates them under
 * `SAP_WRITE=off` without making any live SAP calls.
 */
export function auditViewGuard(method: AuditMethod, fullView: string): NonNullable<ScreenRecord["guardAudit"]> {
  if (!fullView.trim()) {
    return { totalChecked: 0, blockedUnderWriteOff: 0, allowedUnderWriteOff: 0, sample: [] };
  }

  const all =
    method === "diag"
      ? auditDiagView(fullView)
      : method === "fiori"
        ? auditFioriView(fullView)
        : auditClassicWebOrSapGui(fullView);

  const blocked = all.filter((e) => !e.allowedUnderWriteOff);
  const allowed = all.filter((e) => e.allowedUnderWriteOff);

  const blockedCap = Math.min(blocked.length, 20);
  const allowedCap = Math.min(allowed.length, 30 - blockedCap);
  const sample = [...blocked.slice(0, blockedCap), ...allowed.slice(0, allowedCap)];
  if (sample.length < 30 && blocked.length > blockedCap) {
    sample.push(...blocked.slice(blockedCap, 30 - sample.length + blockedCap));
  }

  return {
    totalChecked: all.length,
    blockedUnderWriteOff: blocked.length,
    allowedUnderWriteOff: allowed.length,
    heuristic: all.filter((e) => e.heuristic).length,
    sample: sample.slice(0, 30),
  };
}

// ---- Finalization & cross-method parity ----------------------------------------

function readTextSafe(filePath: string): string {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

function readJsonSafe<T = Record<string, unknown>>(filePath: string): T | undefined {
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function countLines(text: string): number {
  if (!text) return 0;
  return text.replace(/\n$/, "").split("\n").length;
}

function summarizeRaw(method: AuditMethod, rawJson: Record<string, unknown> | undefined, rawChars: number): Record<string, unknown> {
  if (!rawJson) return { rawChars };
  const windows = asArray(rawJson.windows ?? asRecord(rawJson.look)?.windows);
  const controls = collectRawControlNodes(rawJson);
  const summary: Record<string, unknown> = {
    rawChars,
    rawNodes: countRawNodes(rawJson),
    windowCount: windows.length || undefined,
    controlCount: controls.length || undefined,
  };
  if (method === "diag") {
    const health = asRecord(rawJson.health);
    if (rawJson.damaged !== undefined) summary.damaged = rawJson.damaged;
    if (Array.isArray(rawJson.unread)) summary.unreadCount = rawJson.unread.length;
    if (health?.lostBytes !== undefined) summary.lostBytes = health.lostBytes;
  }
  if (method === "webgui") {
    const dom = asRecord(rawJson.dom);
    const orphan = asArray(rawJson.orphanTexts ?? dom?.orphanTexts);
    if (orphan.length || rawJson.totalOrphanTexts !== undefined) {
      summary.orphanTextCount = rawJson.totalOrphanTexts ?? orphan.length;
    }
    if (rawJson.iframes && Array.isArray(rawJson.iframes)) summary.iframeCount = rawJson.iframes.length;
    if (rawJson.openOverlay !== undefined) summary.openOverlay = rawJson.openOverlay;
  }
  if (method === "fiori") {
    const dom = asRecord(rawJson.dom);
    const nonUi5 = asArray(rawJson.nonUi5Elements ?? dom?.nonUi5Elements);
    if (nonUi5.length || rawJson.totalNonUi5Matched !== undefined) {
      summary.nonUi5Count = rawJson.totalNonUi5Matched ?? nonUi5.length;
    }
    if (rawJson.renderedControls !== undefined) summary.renderedControls = rawJson.renderedControls;
  }
  return Object.fromEntries(Object.entries(summary).filter(([, v]) => v !== undefined));
}

async function countTokensBatched(texts: string[]): Promise<{ counts: number[]; usedApi: boolean }> {
  const estimates = texts.map((t) => (t ? Math.ceil(t.length / 4) : 0));
  if (!canCountTokens() || texts.length === 0) {
    return { counts: estimates, usedApi: false };
  }

  const counts = [...estimates];
  const nonEmptyIndices = texts.map((t, i) => (t.length > 0 ? i : -1)).filter((i) => i >= 0);
  const BATCH_SIZE = 40;
  let usedApi = false;

  for (let start = 0; start < nonEmptyIndices.length; start += BATCH_SIZE) {
    const batchIdx = nonEmptyIndices.slice(start, start + BATCH_SIZE);
    const batchTexts = batchIdx.map((i) => texts[i] ?? "");
    try {
      const res = await countTokens(batchTexts);
      if (res && res.length === batchTexts.length) {
        usedApi = true;
        for (let k = 0; k < batchIdx.length; k++) {
          const targetIdx = batchIdx[k];
          const val = res[k];
          if (targetIdx !== undefined && val !== undefined) counts[targetIdx] = val;
        }
      }
    } catch {
      // Fallback already populated in `counts` with chars/4 estimate.
    }
  }

  return { counts, usedApi };
}

interface AnalyzedScreen {
  dir: string;
  record: ScreenRecord;
  compact: string;
  full: string;
}

function hasParsedShellContent(compact: string): boolean {
  return /(?: {2}(?:grid|tree|abap-editor|text-editor) {2}|^(?:r\d+\s+)?(?:grid|tree|text-editor)\s)/m.test(compact);
}

function buildCrossMethodRows(items: AnalyzedScreen[], presentMethods: AuditMethod[]): CrossMethodRow[] {
  const classicPresent = CLASSIC_METHODS.filter((m) => presentMethods.includes(m));
  const byId = new Map<string, AnalyzedScreen[]>();

  for (const item of items) {
    if (!CLASSIC_METHODS.includes(item.record.method)) continue;
    const list = byId.get(item.record.id) ?? [];
    list.push(item);
    byId.set(item.record.id, list);
  }

  const rows: CrossMethodRow[] = [];
  for (const [id, group] of byId) {
    const primary = group[0];
    if (!primary) continue;

    const methods: CrossMethodRow["methods"] = {};
    const recordByMethod = new Map<AuditMethod, AnalyzedScreen>();
    for (const item of group) {
      recordByMethod.set(item.record.method, item);
      methods[item.record.method] = {
        ok: item.record.ok,
        compactTokens: item.record.metrics.compactTokens,
        fullTokens: item.record.metrics.fullTokens,
        compactLines: item.record.metrics.compactLines,
        rawNodes: item.record.metrics.rawNodes,
        viewElements: item.record.metrics.viewElements,
        tokensPerElement: item.record.metrics.tokensPerElement,
        anomalies: item.record.anomalies.length,
        highAnomalies: item.record.anomalies.filter((a) => a.severity === "high").length,
      };
    }

    const parityFlags: string[] = [];

    for (const m of classicPresent) {
      const entry = methods[m];
      if (!entry) {
        parityFlags.push(`missing on ${m}`);
      } else if (!entry.ok) {
        parityFlags.push(`failed on ${m}`);
      }
    }

    const okEntries = classicPresent
      .map((m) => ({ m, stats: methods[m], item: recordByMethod.get(m) }))
      .filter((x): x is { m: AuditMethod; stats: NonNullable<CrossMethodRow["methods"][AuditMethod]>; item: AnalyzedScreen } => !!x.stats?.ok && !!x.item);

    // Token ratio flags between classic methods.
    if (okEntries.length >= 2) {
      const sortedByTokens = [...okEntries].sort((a, b) => b.stats.compactTokens - a.stats.compactTokens);
      const hi = sortedByTokens[0];
      const lo = sortedByTokens[sortedByTokens.length - 1];
      if (hi && lo && lo.stats.compactTokens >= 40) {
        const ratio = hi.stats.compactTokens / lo.stats.compactTokens;
        if (ratio >= 1.8 && hi.stats.compactTokens - lo.stats.compactTokens >= 150) {
          parityFlags.push(`${hi.m} has ${ratio.toFixed(1)}x more tokens than ${lo.m}`);
        }
      }

      // Element coverage disparity.
      const sortedByEls = [...okEntries].sort((a, b) => b.stats.viewElements - a.stats.viewElements);
      const rich = sortedByEls[0];
      const sparse = sortedByEls[sortedByEls.length - 1];
      if (rich && sparse && rich.stats.viewElements >= 10) {
        if (sparse.stats.viewElements === 0) {
          parityFlags.push(`${sparse.m} shows 0 elements while ${rich.m} shows ${rich.stats.viewElements}`);
        } else if (rich.stats.viewElements / sparse.stats.viewElements >= 2.2) {
          const elRatio = (rich.stats.viewElements / sparse.stats.viewElements).toFixed(1);
          parityFlags.push(`${rich.m} shows ${elRatio}x more elements than ${sparse.m}`);
        }
      }

      // Shell content mismatch (e.g. sapgui shows ALV/ABAP editor while webgui/diag misses it).
      const shellRich = okEntries.filter(
        (x) => hasParsedShellContent(x.item.compact) && !x.item.record.anomalies.some((a) => a.code === "EMPTY_SHELL"),
      );
      const shellEmpty = okEntries.filter(
        (x) => x.item.record.anomalies.some((a) => a.code === "EMPTY_SHELL") || (!hasParsedShellContent(x.item.compact) && shellRich.length > 0),
      );
      for (const r of shellRich) {
        for (const e of shellEmpty) {
          if (r.m !== e.m && e.item.record.anomalies.some((a) => a.code === "EMPTY_SHELL")) {
            parityFlags.push(`${r.m} shows shell content that ${e.m} misses`);
          }
        }
      }
    }

    for (const x of okEntries) {
      if (x.stats.compactLines > 250) {
        parityFlags.push(`${x.m} exceeds 250-line cap (${x.stats.compactLines} lines)`);
      }
      if (x.stats.highAnomalies > 0) {
        parityFlags.push(`${x.m} has ${x.stats.highAnomalies} high-severity anomal${x.stats.highAnomalies === 1 ? "y" : "ies"}`);
      }
    }

    rows.push({
      id,
      title: primary.record.title,
      domain: primary.record.domain,
      target: primary.record.target,
      methods,
      parityFlags: [...new Set(parityFlags)],
    });
  }

  return rows;
}

interface RawDiscoveredScreen {
  method: AuditMethod;
  id: string;
  dirName: string;
  dir: string;
  meta: Partial<ScreenRecord>;
  compact: string;
  full: string;
  rawText: string;
  rawJson: Record<string, unknown> | undefined;
  hasScreenshot: boolean;
  hasRawJson: boolean;
  hasRawHtml: boolean;
  hasRawExtra: string | undefined;
}

function discoverScreens(outDir: string): RawDiscoveredScreen[] {
  const discovered: RawDiscoveredScreen[] = [];
  for (const method of ALL_METHODS) {
    const methodDir = join(outDir, method);
    if (!existsSync(methodDir) || !statSync(methodDir).isDirectory()) continue;
    const screenIds = readdirSync(methodDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();

    for (const id of screenIds) {
      const dir = join(methodDir, id);
      const metaPath = join(dir, "meta.json");
      const compactPath = join(dir, "look-compact.txt");
      const fullPath = join(dir, "look-full.txt");
      const rawJsonPath = join(dir, "raw.json");
      const rawHtmlPath = join(dir, "raw.html");
      const screenshotPath = join(dir, "screenshot.png");

      if (!existsSync(metaPath) && !existsSync(compactPath) && !existsSync(fullPath)) continue;

      const meta = readJsonSafe<Partial<ScreenRecord>>(metaPath) ?? {};
      const compact = readTextSafe(compactPath);
      const full = readTextSafe(fullPath);
      const hasRawJson = existsSync(rawJsonPath);
      const rawText = hasRawJson ? readTextSafe(rawJsonPath) : "";
      const rawJson = rawText ? (readJsonSafe<Record<string, unknown>>(rawJsonPath) ?? undefined) : undefined;
      const existingExtra = meta.files?.rawExtra;
      const hasRawExtra = existingExtra && existsSync(join(outDir, existingExtra)) ? existingExtra : undefined;

      discovered.push({
        method,
        id: meta.id ?? id,
        dirName: id,
        dir,
        meta,
        compact,
        full,
        rawText,
        rawJson,
        hasScreenshot: existsSync(screenshotPath),
        hasRawJson,
        hasRawHtml: existsSync(rawHtmlPath),
        hasRawExtra,
      });
    }
  }
  return discovered;
}

/**
 * Recomputes token counts, metrics, anomalies, guard audits, and cross-method
 * parity across every captured screen in `outDir`, writing updated `meta.json`
 * files and `<outDir>/manifest.json`.
 */
export async function finalizeRun(outDir: string): Promise<RunManifest> {
  const absOut = resolve(outDir);
  const existingManifest = readJsonSafe<Partial<RunManifest>>(join(absOut, "manifest.json"));
  const discovered = discoverScreens(absOut);

  const textsToCount: string[] = [];
  for (const item of discovered) {
    textsToCount.push(item.compact, item.full);
  }
  const { counts, usedApi } = await countTokensBatched(textsToCount);

  const analyzed: AnalyzedScreen[] = [];
  for (let i = 0; i < discovered.length; i++) {
    const item = discovered[i];
    if (!item) continue;

    const compactTokens = counts[i * 2] ?? (item.compact ? Math.ceil(item.compact.length / 4) : 0);
    const fullTokens = counts[i * 2 + 1] ?? (item.full ? Math.ceil(item.full.length / 4) : 0);
    const compactChars = item.compact.length;
    const compactLines = countLines(item.compact);
    const fullChars = item.full.length;
    const fullLines = countLines(item.full);
    const prevMetrics = item.meta.metrics;
    const rawChars = item.rawText ? item.rawText.length : (prevMetrics?.rawChars ?? 0);
    const rawNodes = item.rawJson ? countRawNodes(item.rawJson) : (prevMetrics?.rawNodes ?? 0);
    const compactSavingsPct = fullTokens > 0 ? Math.round(((fullTokens - compactTokens) / fullTokens) * 1000) / 10 : 0;
    const viewElements = estimateViewElements(item.compact, item.method);
    const tokensPerElement = viewElements > 0 ? Math.round((compactTokens / viewElements) * 10) / 10 : 0;

    const metrics: CaptureMetrics = {
      compactChars,
      compactLines,
      compactTokens,
      fullChars,
      fullLines,
      fullTokens,
      rawChars,
      rawNodes,
      compactSavingsPct,
      viewElements,
      tokensPerElement,
      lookCompactMs: prevMetrics?.lookCompactMs ?? 0,
      lookFullMs: prevMetrics?.lookFullMs ?? 0,
      rawDumpMs: prevMetrics?.rawDumpMs ?? 0,
      screenshotMs: prevMetrics?.screenshotMs ?? 0,
    };

    const ok = item.meta.ok ?? Boolean(item.compact.trim());
    const anomalies = detectAnomalies({
      method: item.method,
      compact: item.compact,
      full: item.full,
      rawJson: item.rawJson,
      metrics,
      ok,
      error: item.meta.error,
      readiness: item.meta.readiness,
    });

    const guardAudit = auditViewGuard(item.method, item.full || item.compact);
    const rawSummary = item.rawJson
      ? summarizeRaw(item.method, item.rawJson, rawChars)
      : item.meta.rawSummary;

    const relDir = `${item.method}/${item.dirName}`;
    const files: ScreenRecord["files"] = {
      compact: `${relDir}/look-compact.txt`,
      full: `${relDir}/look-full.txt`,
      meta: `${relDir}/meta.json`,
      ...(item.hasScreenshot ? { screenshot: `${relDir}/screenshot.png` } : {}),
      ...(item.hasRawJson ? { rawJson: `${relDir}/raw.json` } : {}),
      ...(item.hasRawHtml ? { rawHtml: `${relDir}/raw.html` } : {}),
      ...(item.hasRawExtra ? { rawExtra: item.hasRawExtra } : {}),
    };

    const domain: ScreenDomain = item.meta.domain ?? (item.method === "fiori" ? "Fiori Launchpad" : "Navigation");
    const record: ScreenRecord = {
      id: item.id,
      method: item.method,
      system: item.meta.system ?? "",
      title: item.meta.title ?? item.id,
      domain,
      target: item.meta.target ?? "",
      ...(item.meta.notes !== undefined ? { notes: item.meta.notes } : {}),
      capturedAt: item.meta.capturedAt ?? new Date().toISOString(),
      ok,
      ...(item.meta.error !== undefined ? { error: item.meta.error } : {}),
      ...(item.meta.stepWarnings !== undefined ? { stepWarnings: item.meta.stepWarnings } : {}),
      files,
      metrics,
      anomalies,
      guardAudit,
      ...(item.meta.readiness !== undefined ? { readiness: item.meta.readiness } : {}),
      ...(rawSummary !== undefined ? { rawSummary } : {}),
    };

    writeFileSync(join(item.dir, "meta.json"), `${JSON.stringify(record, null, 2)}\n`, "utf8");
    analyzed.push({ dir: item.dir, record, compact: item.compact, full: item.full });
  }

  const methods = ALL_METHODS.filter((m) => analyzed.some((a) => a.record.method === m));
  const crossMethod = buildCrossMethodRows(analyzed, methods);

  const manifest: RunManifest = {
    runId: existingManifest?.runId || basename(absOut),
    generatedAt: new Date().toISOString(),
    tokenUnit: usedApi ? "tokens" : "estimated_tokens (chars/4)",
    tokenModel: usedApi ? tokenModel : "chars/4",
    methods,
    records: analyzed.map((a) => a.record),
    crossMethod,
  };

  writeFileSync(join(absOut, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifest;
}

if (import.meta.main) {
  const outDir = process.argv[2];
  if (!outDir) {
    console.error("Usage: bun scripts/dev/fidelity/analyze.ts <outDir>");
    process.exit(1);
  }
  const manifest = await finalizeRun(outDir);
  const anomalies = manifest.records.reduce((n, r) => n + r.anomalies.length, 0);
  console.log(
    `Finalized ${manifest.records.length} screens across [${manifest.methods.join(", ")}] (${manifest.tokenUnit}, ${anomalies} anomalies, ${manifest.crossMethod.length} classic parity rows) -> ${join(resolve(outDir), "manifest.json")}`,
  );
}
