/**
 * Development only: the safety net of a view change. For every ECC screen of a fidelity capture read on Web GUI
 * (W), SAP GUI scripting (S) and DIAG (D), replayed through this checkout's readers as replay.ts does, it records
 * what the guard decides with SAP_WRITE=off and what each id an agent may send means:
 *
 * - verdicts: every button, key, menu entry, tab, link and box the screen offers, judged on its method's real
 *   assess path (guard-inventory/judge.ts: webguiItems, sapguiItems, diagItems). W reads the replayed full view.
 * - controls (W): every control line of the replayed full view (parseView) and the control findControl gives for
 *   its id.
 * - ids: every id the replayed views write (the line's id or handle, {menu[N]}, a table's column ids, DIAG's
 *   names, {FCODE}, cells, @row,col) and, for D, the ids the decoded screen has (old ids of recorded workflows
 *   included): what it resolves to (W: menuSid/resolveIn and findControl on the full view; S: resolveStrict;
 *   D: tableCell + resolveTarget), and the verdict of pressing it.
 *
 *   bun scripts/dev/view-diff/verdicts.ts <captureDir> --out <verdicts.json> [--views <dir>] [--only <word|word>]
 *   bun scripts/dev/view-diff/verdicts.ts <captureDir> --compare <baseline verdicts.json> [--out <verdicts.json>] [--only <word|word>]
 *
 * SAP_TEST_CHROME must name a Chrome or Chromium (the W replay). --compare prints every verdict or resolved
 * target that changed, appeared or went away against the baseline, and exits 1 if there is any. --views also
 * writes the replayed views (<dir>/<method>/<screen>.{full,compact}.txt). Keep every output outside the repository.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { menuSid } from "../../../src/core/ids.js";
import type { Action } from "../../../src/core/types.js";
import type { DiagScreen } from "../../../src/surfaces/diag/decoder/index.js";
import type { Screen } from "../../../src/surfaces/sapgui/facts.js";
import { listsOnly } from "../../../src/surfaces/sapgui/format.js";
import { onlyFilter } from "../fidelity/corpus.js";
import { resolveStrict } from "../../../src/surfaces/sapgui/resolve.js";
import { idsOf, resolveTarget, type Target, tableCell } from "../../../src/surfaces/diag/index.js";
import { namedControl } from "../../../src/surfaces/diag/plan.js";
import { findControl, parseView } from "../../../src/surfaces/webgui/assess.js";
import { resolveIn, viewIds } from "../../../src/surfaces/webgui/screen.js";
import { diagFcodeBoxes, diagItems, diagJudge, diagKeys, type Item, menusFromSapgui, sapguiItems, sapguiJudge, sapguiMenus, screenKeys, urlLanguage, type Verdict, webguiItems, webguiJudge } from "../guard-inventory/judge.js";
import { diagViews, sapguiViews, type Views, webguiReplayer } from "./replay.js";

type M = "W" | "S" | "D";
interface MethodRecord {
  verdicts: Record<string, string>;
  ids: Record<string, string>;
  controls?: Record<string, string>;
}
export interface VerdictFile {
  meta: { captures: string; policy: string; screens: number; commit?: string };
  screens: Record<string, Partial<Record<M, MethodRecord>>>;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const errText = (e: unknown) => oneLine((e as Error).message ?? String(e)).slice(0, 160);

/** A verdict as compared: the outcome, the risk, and whether it closes the session. Reason texts may change freely. */
export const verdictText = (v: Verdict) => [v.outcome, v.risk ?? "", v.closes ? "closes" : ""].filter(Boolean).join(" ");

/** Items keyed by kind, id and action; the same key twice gets #2, #3. */
function itemMap(items: Item[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of items) {
    const { id: _id, ...rest } = i.action;
    const base = `${i.window} ${i.kind} ${i.id} ${JSON.stringify(rest)}`;
    let k = base;
    for (let n = 2; k in out; n++) k = `${base}#${n}`;
    out[k] = verdictText(i);
  }
  return out;
}

/** The ids a W or S view writes: each line's id or handle, {menu[N]}, a table's column ids, the example cell id. */
export function lineIds(view: string): string[] {
  const out = new Set<string>();
  for (const line of view.split("\n")) {
    if (/^(TRANSACTION|NUMBERS|WINDOW) /.test(line)) continue;
    if (!line.startsWith(" ")) {
      const head = /^(\S+) {2}/.exec(line)?.[1];
      if (head) out.add(head);
    }
    for (const m of line.matchAll(/\{([^{}\s]+)\}/g)) if (m[1]) out.add(m[1]);
    if (/^\s+columns: /.test(line)) for (const m of line.matchAll(/=([a-z]+[A-Z%<*_][^,;\s)]*)/g)) if (m[1]) out.add(m[1]);
    for (const m of line.matchAll(/e\.g\. (\S+?)\)/g)) if (m[1]) out.add(m[1]);
  }
  return [...out];
}

/**
 * The ids a DIAG view writes: names (NAME@col), {FCODE} and tree keys, cells NAME[n], @row,col, btn[N], tables;
 * in the compact view (the shared grammar since 2026-12-06) each line's id too (`ctxtVBAK-VBELN`, `@3,25`), a
 * folded one (`btn%_I{1,2}_%_APP_%-VALU_PUSH`) as each of its ids.
 */
export function diagViewIds(view: string): string[] {
  const out = new Set<string>();
  for (const line of view.split("\n")) {
    if (/^(TRANSACTION|WINDOW) /.test(line)) continue;
    const head = /^(\S+) {2}(?:field|dropdown|checkbox|radio|button|label|group|other|tabs|toolbar|table|grid|tree|html|control|text-editor) {2}/.exec(line)?.[1];
    if (head) {
      const fold = /^(.*)\{([^{}]+)\}(.*)$/.exec(head);
      if (fold?.[2]?.includes(",")) for (const part of fold[2].split(",")) out.add(`${fold[1]}${part}${fold[3]}`);
      else out.add(head);
    }
    const rest = head ? line.slice(head.length) : line;
    for (const m of rest.matchAll(/\{[^{}]+\}/g)) out.add(m[0]);
    for (const m of rest.matchAll(/@\d+,\d+/g)) out.add(m[0]);
    for (const m of rest.matchAll(/btn\[\d+\]/g)) out.add(m[0]);
    for (const m of rest.matchAll(/(?<![\w%<*/-])([A-Za-z%<*_][\w%<*/-]*)@\d+(?![,\d])/g)) if (m[1]) out.add(m[1]);
    for (const m of rest.matchAll(/(?<![\w%<*/-])([A-Z%<*_][\w%<*/-]*\[\d+\])/g)) if (m[1]) out.add(m[1]);
    for (const m of rest.matchAll(/\b(?:table|grid|tree) (\S+)/g)) if (m[1] && !/^\d/.test(m[1])) out.add(m[1].replace(/[":,]+$/, ""));
  }
  return [...out];
}

/** The ids the decoded DIAG screen has, besides those its views write: what recorded workflows may name. */
function diagModelIds(s: DiagScreen): string[] {
  const out = new Set<string>(idsOf(s));
  const w = s.windows[s.windows.length - 1];
  if (!w) return [...out];
  // The ids of the full view and of workflows recorded before the compact view took scripting's: SAP names, {FCODE}.
  for (const e of w.elements) if (!e.hidden && e.name && e.kind !== "label" && e.kind !== "group") out.add(e.name);
  for (const e of w.elements) if (!e.hidden && e.fcode) out.add(`{${e.fcode}}`);
  for (const ts of w.tabstrips) for (const t of ts.tabs) if (t.fcode) out.add(`{${t.fcode}}`);
  for (const e of w.elements) if (!e.hidden && e.kind !== "label" && e.kind !== "group") out.add(`@${e.row},${e.col}`);
  for (const k of [...w.toolbar, ...w.keys]) out.add(`btn[${k.vkey}]`);
  for (const t of w.tables) {
    out.add(t.name);
    const shown = [t.rows[0], t.rows[t.rows.length - 1]].filter((r) => r !== undefined);
    for (const r of new Set(shown)) for (const c of t.columns) out.add(`${c.name}[${r.index}]`);
  }
  for (const ts of w.tabstrips) {
    out.add(ts.name);
    for (const t of ts.tabs) if (t.name) out.add(t.name);
  }
  for (const c of w.controls) {
    if (c.container) out.add(c.container);
    for (const n of c.tree?.nodes ?? []) if (!n.hidden) out.add(`{${n.key}}`);
  }
  return [...out];
}

function describeTarget(t: Target | undefined): string {
  if (!t) return "none";
  switch (t.kind) {
    case "element":
      return `element ${t.element.kind} ${t.element.name || "-"} @${t.row},${t.col}`;
    case "cell":
      return `cell ${t.table} col ${t.column} row ${t.index} @${t.row},${t.col}`;
    case "list":
      return `list @${t.row},${t.col}`;
    case "tab":
      return `tab @${t.row},${t.col} ${t.text}`;
    case "key":
      return `key ${t.key.vkey}`;
    case "gridrow":
      return `gridrow @${t.row},${t.col} ${t.index}`;
    case "node":
      return `node @${t.row},${t.col} line ${t.line}`;
  }
}

const press = (id: string): Action => ({ do: "press", id });

function webguiRecord(screen: string, views: Views, sapRaw: unknown, diagRaw: unknown, url: unknown, keys: number[], boxes: Map<string, string>): MethodRecord {
  const view = views.full;
  const menus = menusFromSapgui(sapRaw, diagRaw);
  const language = urlLanguage(url);
  const items = webguiItems({ screen, system: "ECC", view, language, menus, menusFrom: "sapgui", keys, fcodeBoxes: boxes });
  const windows = parseView(view);
  const controls: Record<string, string> = {};
  for (const w of windows)
    for (const c of w.controls) {
      let k = c.id;
      for (let n = 2; k in controls; n++) k = `${c.id}#${n}`;
      controls[k] = `wnd[${w.number}] ${c.kind} -> ${findControl(windows, c.id)?.id ?? "none"}`;
    }
  const known = new Set(viewIds(view));
  const ids: Record<string, string> = {};
  for (const tok of [...new Set([...lineIds(views.compact), ...lineIds(view)])].sort()) {
    let r: string;
    const menu = menuSid(tok);
    if (menu) r = `menu ${menu}`;
    else
      try {
        const id = resolveIn(view, tok);
        r = known.has(id) ? `id ${id}` : `page ${id}`;
      } catch (e) {
        r = `refused ${errText(e)}`;
      }
    ids[tok] = `${r} | find ${findControl(windows, tok)?.id ?? "none"} | press ${verdictText(webguiJudge(view, menus, language, press(tok)))}`;
  }
  return { verdicts: itemMap(items), ids, controls };
}

function sapguiRecord(screen: string, raw: { hostScreen: Screen }, views: Views, keys: number[], boxes: Map<string, string>): MethodRecord {
  const items = sapguiItems({ screen, system: "ECC", raw, keys, fcodeBoxes: boxes });
  const host = raw.hostScreen;
  const read = listsOnly(structuredClone(host));
  const menus = sapguiMenus(raw);
  const full = new Set<string>();
  for (const w of host.windows) for (const c of w.controls) full.add(c.id);
  const ids: Record<string, string> = {};
  for (const tok of [...new Set([...lineIds(views.compact), ...lineIds(views.full), ...full])].sort()) {
    const r = resolveStrict(read, tok);
    const res = "control" in r ? `id ${r.control.id}` : "several" in r ? `several ${r.several.join(",")}` : "none";
    ids[tok] = `${res} | press ${verdictText(sapguiJudge(host, menus, press(tok)))}`;
  }
  return { verdicts: itemMap(items), ids };
}

function diagRecord(screen: string, s: DiagScreen, views: Views, keys: number[], sapIds: string[]): MethodRecord {
  const items = diagItems({ screen, system: "ECC", raw: s, keys });
  const ids: Record<string, string> = {};
  for (const tok of [...new Set([...diagViewIds(views.compact), ...diagViewIds(views.full), ...diagModelIds(s), ...sapIds])].sort()) {
    let r: string;
    try {
      r = describeTarget(resolveTarget(s, tableCell(s, press(tok))));
    } catch (e) {
      r = `refused ${errText(e)}`;
    }
    ids[tok] = `${r} | press ${verdictText(diagJudge(s, press(tok)))}`;
  }
  // set and combo on every id of a dropdown: the control the act chooses in (namedControl, planCombo's resolver) and
  // the verdict, which must be the dropdown's whenever the act chooses in one.
  const drops = new Set<string>();
  for (const line of views.compact.split("\n")) {
    const m = /^(\S+) {2}dropdown {2}/.exec(line);
    if (m?.[1]) drops.add(m[1]);
  }
  for (const e of s.windows.at(-1)?.elements ?? []) {
    if (e.kind !== "dropdown" || e.hidden) continue;
    drops.add(`@${e.row},${e.col}`);
    if (e.name) for (const x of [e.name, `cmb${e.name}`]) drops.add(x);
  }
  for (const tok of [...drops].sort())
    for (const a of [{ do: "set", id: tok, value: "X" }, { do: "combo", id: tok, key: "X" }] as Action[]) {
      const n = namedControl(s, tok);
      const acts = n?.kind === "dropdown" ? `dropdown ${n.element.name || "-"} @${n.element.row},${n.element.col}${n.element.fcode ? " fcode" : ""}` : (n?.kind ?? "none");
      ids[`${a.do} ${tok}`] = `act ${acts} | ${verdictText(diagJudge(s, a))}`;
    }
  return { verdicts: itemMap(items), ids };
}

export async function record(captures: string, only?: { test: (s: string) => boolean }, viewsOut?: string): Promise<VerdictFile> {
  const exe = process.env.SAP_TEST_CHROME;
  if (!exe) throw new Error("SAP_TEST_CHROME must name a Chrome or Chromium: the Web GUI views are replayed in it");
  const list = (m: string) => (existsSync(join(captures, m)) ? readdirSync(join(captures, m)).filter((d) => !d.startsWith("s4-") && existsSync(join(captures, m, d, "raw.json"))) : []);
  const s = new Set(list("sapgui"));
  const d = new Set(list("diag"));
  const screens = list("webgui")
    .filter((x) => s.has(x) && d.has(x) && (!only || only.test(x)))
    .sort();
  const json = (m: string, x: string, f: string) => JSON.parse(readFileSync(join(captures, m, x, f), "utf8"));
  const save = (m: string, x: string, v: Views) => {
    if (!viewsOut) return;
    mkdirSync(join(viewsOut, m), { recursive: true });
    writeFileSync(join(viewsOut, m, `${x}.full.txt`), v.full);
    writeFileSync(join(viewsOut, m, `${x}.compact.txt`), v.compact);
  };
  const replayer = await webguiReplayer(exe);
  const out: VerdictFile = { meta: { captures: resolve(captures), policy: "SAP_WRITE=off", screens: screens.length }, screens: {} };
  try {
    for (const x of screens) {
      const wRaw = json("webgui", x, "raw.json");
      const sRaw = json("sapgui", x, "raw.json");
      const dRaw = json("diag", x, "raw.json") as DiagScreen;
      const wFull = existsSync(join(captures, "webgui", x, "look-full.txt")) ? readFileSync(join(captures, "webgui", x, "look-full.txt"), "utf8") : "";
      // One key set per screen from the captures (not the replayed views), so that a view change does not move it.
      const btn = [...wFull.matchAll(/^wnd\[\d+\]\/tbar\[[01]\]\/btn\[(\d+)\]/gm)].map((m) => Number(m[1]));
      const sap = ((sRaw?.hostScreen?.windows ?? []) as { controls: { id: string }[] }[]).flatMap((w) => w.controls.flatMap((c) => /\/tbar\[[01]\]\/btn\[(\d+)\]$/.exec(c.id)?.[1] ?? []).map(Number));
      const keys = screenKeys(btn, sap, diagKeys(dRaw));
      const boxes = diagFcodeBoxes(dRaw);
      const rec: Partial<Record<M, MethodRecord>> = {};
      const w = await replayer.read(join(captures, "webgui", x));
      if (w?.full) {
        save("webgui", x, w);
        rec.W = webguiRecord(x, w, sRaw, dRaw, wRaw?.meta?.url, keys, boxes);
      }
      let sapIds: string[] = [];
      if (sRaw?.hostScreen) {
        const v = sapguiViews(sRaw.hostScreen);
        save("sapgui", x, v);
        rec.S = sapguiRecord(x, sRaw, v, keys, boxes);
        sapIds = (sRaw.hostScreen as Screen).windows.flatMap((win) => win.controls.map((c) => c.id));
      }
      if (dRaw?.windows) {
        const v = diagViews(dRaw);
        save("diag", x, v);
        rec.D = diagRecord(x, dRaw, v, keys, sapIds);
      }
      out.screens[x] = rec;
    }
  } finally {
    await replayer.close();
  }
  return out;
}

/** Every path that differs: changed, only in the baseline (gone), only now (new). */
export function compare(base: VerdictFile, now: VerdictFile): { path: string; was?: string; now?: string }[] {
  const flat = (f: VerdictFile) => {
    const m = new Map<string, string>();
    for (const [x, rec] of Object.entries(f.screens))
      for (const [meth, r] of Object.entries(rec))
        for (const part of ["verdicts", "ids", "controls"] as const) for (const [k, v] of Object.entries(r?.[part] ?? {})) m.set(`${x} ${meth} ${part} ${k}`, v);
    return m;
  };
  const a = flat(base);
  const b = flat(now);
  const out: { path: string; was?: string; now?: string }[] = [];
  for (const [k, v] of a) {
    const n = b.get(k);
    if (n !== v) out.push({ path: k, was: v, ...(n !== undefined ? { now: n } : {}) });
  }
  for (const [k, v] of b) if (!a.has(k)) out.push({ path: k, now: v });
  return out.sort((x, y) => x.path.localeCompare(y.path));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const opt = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args.splice(i, 2)[1] : undefined;
  };
  const outPath = opt("--out");
  const basePath = opt("--compare");
  const views = opt("--views");
  const only = opt("--only");
  const [captures] = args;
  if (!captures || (!outPath && !basePath)) {
    console.error("usage: bun scripts/dev/view-diff/verdicts.ts <captureDir> (--out <verdicts.json> | --compare <baseline.json> [--out <file>]) [--views <dir>] [--only <word|word>]");
    process.exit(2);
  }
  const now = await record(captures, only ? onlyFilter(only) : undefined, views);
  const count = (f: VerdictFile, part: "verdicts" | "ids" | "controls") => Object.values(f.screens).reduce((n, r) => n + Object.values(r).reduce((k, m) => k + Object.keys(m?.[part] ?? {}).length, 0), 0);
  const summary = `${now.meta.screens} screens: ${count(now, "verdicts")} verdicts, ${count(now, "ids")} ids, ${count(now, "controls")} W controls`;
  if (outPath) {
    mkdirSync(dirname(resolve(outPath)), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(now, null, 1)}\n`);
  }
  if (!basePath) {
    console.log(`${summary}: ${outPath}`);
    process.exit(0);
  }
  const base = JSON.parse(readFileSync(basePath, "utf8")) as VerdictFile;
  if (only) base.screens = Object.fromEntries(Object.entries(base.screens).filter(([x]) => onlyFilter(only).test(x)));
  const diffs = compare(base, now);
  for (const d of diffs) console.log(`${d.path}\n    was: ${d.was ?? "(absent)"}\n    now: ${d.now ?? "(absent)"}`);
  console.log(`${summary}; ${diffs.length} changed against ${basePath}`);
  process.exit(diffs.length ? 1 : 0);
}
