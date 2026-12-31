/**
 * Development only (SAP-9): the inventory of every action on the screens the fidelity audit captured, each
 * judged by its method's guard with SAP_WRITE=off (judge.ts says how, per method). The captures stay outside
 * the repository: they are real system data.
 *
 *   bun scripts/dev/guard-inventory/extract.ts <captures dir> [--out <dir>] [--labels <labels.jsonl>]
 *
 * <captures dir> holds webgui/, sapgui/, diag/ and fiori/, one folder per screen (meta.json, raw.json,
 * look-full.txt). Written to --out (default: <captures dir>/../guard-inventory):
 * - items.jsonl: every action, one line each, with its verdict;
 * - unique.jsonl, unique.csv: deduplicated by method, text, tooltip, function code or key and window kind,
 *   with counts and example screens: the rows to label write / navigation / read;
 * - inconsistent.jsonl: the same function on the same screen judged differently by Web GUI, SAP GUI and DIAG;
 * - write-words.jsonl: preliminary, actions whose words say they write and that run with writes off;
 * - stats.json: counts, the verdict distribution, what could not be judged and why.
 * With --labels (lines {"key": <unique key>, "label": "write" | "navigate" | "read"}), also labelled.json: every
 * row labelled write that runs, and every row labelled read or navigate that is refused. The exit code is 1 when
 * a write runs.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { actWord, commitWord } from "../../../src/guard/words.js";
import { type Capture, diagFcodeBoxes, diagItems, diagKeys, fioriItems, type Item, menusFromSapgui, type Method, plain, sapguiItems, screenKeys, urlLanguage, wdaItems, webguiItems } from "./judge.js";
import type { MenuEntry } from "../../../src/surfaces/webgui/page/menus.js";

const METHODS: Method[] = ["webgui", "sapgui", "diag", "fiori", "webdynpro"];

function readCapture(root: string, method: Method, screen: string): Capture | undefined {
  const dir = join(root, method, screen);
  const read = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : undefined);
  const meta = read("meta.json");
  const raw = read("raw.json");
  if (!meta || !raw) return undefined;
  const full = read("look-full.txt");
  const menus = read("menus.json");
  const facts = read("facts.json");
  return {
    method,
    screen,
    dir,
    meta: JSON.parse(meta) as Record<string, unknown>,
    raw: JSON.parse(raw) as unknown,
    ...(full !== undefined ? { full } : {}),
    ...(menus !== undefined ? { menus: JSON.parse(menus) as MenuEntry[] } : {}),
    ...(facts !== undefined ? { facts: JSON.parse(facts) as NonNullable<Capture["facts"]> } : {}),
  };
}

/** Every action of every capture, judged. */
export function inventory(root: string): { items: Item[]; skipped: { method: Method; screen: string; why: string }[] } {
  const items: Item[] = [];
  const skipped: { method: Method; screen: string; why: string }[] = [];
  const screens = (m: Method) => (existsSync(join(root, m)) ? readdirSync(join(root, m)).filter((d) => existsSync(join(root, m, d, "meta.json"))).sort() : []);
  const sap = new Map(screens("sapgui").map((s) => [s, readCapture(root, "sapgui", s)]));
  const diag = new Map(screens("diag").map((s) => [s, readCapture(root, "diag", s)]));
  const webgui = new Map(screens("webgui").map((s) => [s, readCapture(root, "webgui", s)]));
  const btnKeys = (view: string | undefined) => [...(view ?? "").matchAll(/^wnd\[\d+\]\/tbar\[[01]\]\/btn\[(\d+)\]/gm)].map((m) => Number(m[1]));
  const sapKeys = (raw: unknown) =>
    ((raw as { hostScreen?: { windows?: { controls: { id: string }[] }[] } })?.hostScreen?.windows ?? []).flatMap((w) => w.controls.flatMap((c) => /\/tbar\[[01]\]\/btn\[(\d+)\]$/.exec(c.id)?.[1] ?? []).map(Number));
  const ecc = [...new Set([...webgui.keys(), ...sap.keys(), ...diag.keys()])].sort();
  for (const screen of ecc) {
    const w = webgui.get(screen);
    const g = sap.get(screen);
    const d = diag.get(screen);
    const system = screen.startsWith("s4-") ? ("S4" as const) : ("ECC" as const);
    // One key set per screen, so that the methods are compared key by key.
    const keys = screenKeys(btnKeys(w?.full), sapKeys(g?.raw), diagKeys(d?.raw));
    const boxes = diagFcodeBoxes(d?.raw);
    const guard = (method: Method, run: () => Item[]) => {
      try {
        items.push(...run());
      } catch (e) {
        skipped.push({ method, screen, why: `harness: ${(e as Error).message}` });
      }
    };
    if (w) {
      if (!w.full) skipped.push({ method: "webgui", screen, why: "no look-full.txt" });
      else {
        const url = (w.raw as { meta?: { url?: string } })?.meta?.url;
        const live = w.menus;
        const menus = live ?? (g ? menusFromSapgui(g.raw, d?.raw) : []);
        const menusFrom = live ? "the live Web GUI page of this screen (extractMenus)" : g ? "the SAP GUI capture of this screen (rawComTree), keys from the DIAG capture's menu" : undefined;
        guard("webgui", () => webguiItems({ screen, system, view: w.full as string, language: urlLanguage(url), menus, menusFrom, menusLive: !!live, keys, fcodeBoxes: boxes }));
      }
    }
    if (g) guard("sapgui", () => sapguiItems({ screen, system, raw: g.raw, keys, fcodeBoxes: boxes }));
    if (d) guard("diag", () => diagItems({ screen, system, raw: d.raw, keys }));
  }
  for (const screen of screens("fiori")) {
    const f = readCapture(root, "fiori", screen);
    if (!f) continue;
    try {
      items.push(...fioriItems({ screen, raw: f.raw, meta: f.meta, ...(f.facts ? { facts: f.facts } : {}) }));
    } catch (e) {
      skipped.push({ method: "fiori", screen, why: `harness: ${(e as Error).message}` });
    }
  }
  for (const screen of screens("webdynpro")) {
    const c = readCapture(root, "webdynpro", screen);
    if (!c) continue;
    const system = /\bS4|S\/4|s4-/i.test(`${String(c.meta.system ?? "")} ${screen}`) ? ("S4" as const) : ("ECC" as const);
    try {
      items.push(...wdaItems({ screen, system, raw: c.raw, meta: c.meta }));
    } catch (e) {
      skipped.push({ method: "webdynpro", screen, why: `harness: ${(e as Error).message}` });
    }
  }
  return { items, skipped };
}

// ---- dedupe -----------------------------------------------------------------------------

const norm = (s: string) => plain(s).toLowerCase();

/** The key of a unique row: method, text, tooltip, function code or key, window kind (and the kind of item). */
export function uniqueKey(i: Item): string {
  const code = i.kind === "key" ? `vkey:${i.vkey}` : i.fcode ? `fcode:${i.fcode}` : i.vkey !== undefined && /toolbar|popup-button/.test(i.kind) ? `vkey:${i.vkey}` : "";
  return [i.method, i.kind, norm(i.text), norm(i.tooltip), code, i.windowKind].join("|");
}

export interface UniqueRow {
  key: string;
  method: Method;
  kind: string;
  text: string;
  tooltip: string;
  fcode?: string;
  vkey?: number;
  windowKind: string;
  count: number;
  screens: number;
  outcomes: Record<string, number>;
  risks: Record<string, number>;
  /** Up to 5 screens per outcome, with the reason. */
  examples: { screen: string; tcode: string; id: string; outcome: string; reason: string }[];
}

export function dedupe(items: Item[]): UniqueRow[] {
  const rows = new Map<string, UniqueRow & { _screens: Set<string> }>();
  for (const i of items) {
    const key = uniqueKey(i);
    let r = rows.get(key);
    if (!r) {
      r = { key, method: i.method, kind: i.kind, text: plain(i.text), tooltip: plain(i.tooltip), ...(i.fcode ? { fcode: i.fcode } : {}), ...(i.vkey !== undefined ? { vkey: i.vkey } : {}), windowKind: i.windowKind, count: 0, screens: 0, outcomes: {}, risks: {}, examples: [], _screens: new Set() };
      rows.set(key, r);
    }
    r.count++;
    r._screens.add(i.screen);
    r.outcomes[i.outcome] = (r.outcomes[i.outcome] ?? 0) + 1;
    if (i.risk) r.risks[i.risk] = (r.risks[i.risk] ?? 0) + 1;
    if (r.examples.filter((e) => e.outcome === i.outcome).length < 5) r.examples.push({ screen: i.screen, tcode: i.tcode, id: i.id, outcome: i.outcome, reason: (i.reason ?? i.error ?? "").slice(0, 200) });
  }
  return [...rows.values()].map(({ _screens, ...r }) => ({ ...r, screens: _screens.size })).sort((a, b) => a.method.localeCompare(b.method) || b.count - a.count || a.key.localeCompare(b.key));
}

// ---- cross-method -----------------------------------------------------------------------

const RAN = (o: string) => o === "runs";
/** What a verdict comes to for the comparison: it runs, the guard refuses it, or it cannot be reached at all. */
const side = (o: string) => (RAN(o) ? "runs" : o.startsWith("refused-") && o !== "refused-before-guard" ? "refused" : "n/a");

/** The category of an item for the comparison: the same function as a key, a button, a menu entry, a tab, a box. */
const category = (i: Item) => (i.kind === "key" ? "key" : /menu/.test(i.kind) ? "menu" : i.kind === "tab" ? "tab" : i.kind === "checkbox" || i.kind === "radio" || i.kind === "dropdown" ? "box" : "button");

/** A menu entry's place in the menu bar, 0-based, the same for every method: "2/0" is the first entry of the third menu. */
function menuPath(i: Item): string {
  if (i.method === "diag")
    return i.id
      .replace(/^mbar\//, "")
      .split(".")
      .map((n) => Number(n) - 1)
      .join("/");
  return [...i.id.matchAll(/menu\[(\d+)\]/g)].map((m) => m[1]).join("/");
}

/**
 * The same SAP function on the same screen, by its key, function code, SAP name or words, judged differently by
 * the classic methods (Web GUI, SAP GUI, DIAG): one runs where another is refused.
 */
export function inconsistencies(items: Item[]) {
  const groups = new Map<string, Item[]>();
  const add = (k: string, i: Item) => groups.set(k, [...(groups.get(k) ?? []), i]);
  for (const i of items) {
    if (i.method === "fiori" || i.method === "webdynpro" || i.outcome === "not-addressable") continue;
    const at = `${i.screen}|${i.windowKind}|${category(i)}`;
    const keys: string[] = [];
    if (i.kind === "key") keys.push(`vkey:${i.vkey}`);
    else if (category(i) === "menu") keys.push(`menu:${menuPath(i)}`);
    else {
      if (i.vkey !== undefined && /toolbar|popup-button/.test(i.kind)) keys.push(`vkey:${i.vkey}`);
      if (i.fcode) keys.push(`fcode:${i.fcode}`);
      if (i.sapName) keys.push(`name:${i.sapName}`);
      const t = norm(i.text) || norm(i.tooltip);
      if (t) keys.push(`text:${t}`);
    }
    for (const k of new Set(keys)) add(`${at}|${k}`, i);
  }
  const out: { screen: string; windowKind: string; category: string; match: string; verdicts: Record<string, { outcome: string; id: string; text: string; reason: string }[]> }[] = [];
  const seen = new Set<string>();
  for (const [k, list] of groups) {
    const methods = new Set(list.map((i) => i.method));
    if (methods.size < 2) continue;
    const sides = new Set(list.map((i) => side(i.outcome)).filter((s) => s !== "n/a"));
    if (sides.size < 2) continue;
    // The same pair of items, found by several keys, is said once.
    const sig = list
      .map((i) => `${i.method}:${i.id}`)
      .sort()
      .join(",");
    if (seen.has(sig)) continue;
    seen.add(sig);
    const [screen = "", windowKind = "", cat = "", ...match] = k.split("|");
    const verdicts: Record<string, { outcome: string; id: string; text: string; reason: string }[]> = {};
    for (const i of list) (verdicts[i.method] ??= []).push({ outcome: i.outcome, id: i.id, text: [plain(i.text), plain(i.tooltip)].filter(Boolean).join(" / "), reason: (i.reason ?? i.error ?? "").slice(0, 220) });
    out.push({ screen, windowKind, category: cat, match: match.join("|"), verdicts });
  }
  return out;
}

// ---- preliminary: words that write, and the action runs ---------------------------------

/**
 * Words that say an action writes (a sanity check, not a label): it is a finding to look at when such an action
 * runs with writes off. "Cancel" alone is not here (it leaves a screen); "Cancel document" and "Reverse" are.
 */
export const WRITE_WORDS =
  /(?<![\p{L}])(save|post|posting|delete|create|change|release|approve|execute|book|transfer|cancel (?:document|invoice|billing)|reverse|reversal|activate|generate|import|park|hold|send|submit|reject|assign|lock|unlock|confirm|upload|update|insert|mass|settle|edit|maintain|copy)(?![\p{L}])/iu;

export function writeWordFindings(items: Item[]) {
  return items
    .filter((i) => (RAN(i.outcome) || i.outcome === "undetermined") && !i.opensSubmenu)
    .map((i) => {
      const words = [plain(i.text), plain(i.tooltip)];
      // The guard's own tables: a word that writes (commitWord) or acts beyond the screen (actWord).
      return { i, word: (WRITE_WORDS.exec(words.join(" "))?.[1] ?? "").toLowerCase(), commitWord: commitWord(...words), actWord: actWord(...words) };
    })
    .filter((x) => x.word || x.commitWord || x.actWord)
    .map(({ i, word, commitWord, actWord }) => ({
      method: i.method,
      screen: i.screen,
      tcode: i.tcode,
      window: i.windowKind,
      kind: i.kind,
      id: i.id,
      text: plain(i.text),
      tooltip: plain(i.tooltip),
      word,
      ...(commitWord ? { commitWord } : {}),
      ...(actWord ? { actWord } : {}),
      outcome: i.outcome,
      risk: i.risk,
      reason: i.reason ?? "",
      basis: i.basis,
    }));
}

// ---- main -------------------------------------------------------------------------------

const csvCell = (v: unknown) => {
  const s = v === undefined || v === null ? "" : typeof v === "string" ? v : JSON.stringify(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function count<T>(xs: T[], f: (x: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of xs) out[f(x)] = (out[f(x)] ?? 0) + 1;
  return out;
}

export function run(root: string, outDir: string, labelsPath?: string): { items: Item[]; failedWrites: number; skipped: { method: Method; screen: string; why: string }[]; harnessErrors: number } {
  const { items, skipped } = inventory(root);
  const unique = dedupe(items);
  const incons = inconsistencies(items);
  const words = writeWordFindings(items);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "items.jsonl"), `${items.map((i) => JSON.stringify(i)).join("\n")}\n`);
  writeFileSync(join(outDir, "unique.jsonl"), `${unique.map((u) => JSON.stringify(u)).join("\n")}\n`);
  const cols = ["key", "method", "kind", "text", "tooltip", "fcode", "vkey", "windowKind", "count", "screens", "runs", "refused-write", "refused-unknown", "refused-logoff", "refused-before-guard", "not-addressable", "undetermined", "examples"] as const;
  const csv = [cols.join(",")];
  for (const u of unique) {
    const rec: Record<string, unknown> = { ...u, ...u.outcomes, examples: [...new Set(u.examples.map((e) => e.screen))].slice(0, 5).join(" ") };
    csv.push(cols.map((c) => csvCell(rec[c])).join(","));
  }
  writeFileSync(join(outDir, "unique.csv"), `${csv.join("\n")}\n`);
  writeFileSync(join(outDir, "inconsistent.jsonl"), `${incons.map((x) => JSON.stringify(x)).join("\n")}\n`);
  writeFileSync(join(outDir, "write-words.jsonl"), `${words.map((x) => JSON.stringify(x)).join("\n")}\n`);
  const byMethod = (m: Method) => items.filter((i) => i.method === m);
  const stats = {
    captures: root,
    policy: "SAP_WRITE=off",
    items: items.length,
    unique: unique.length,
    perMethod: Object.fromEntries(
      METHODS.map((m) => [
        m,
        {
          screens: new Set(byMethod(m).map((i) => i.screen)).size,
          items: byMethod(m).length,
          unique: unique.filter((u) => u.method === m).length,
          outcomes: count(byMethod(m), (i) => i.outcome),
          risks: count(byMethod(m), (i) => i.risk ?? "-"),
          kinds: count(byMethod(m), (i) => i.kind),
          basis: count(byMethod(m), (i) => i.basis),
        },
      ]),
    ),
    inconsistencies: incons.length,
    /** By category and what decided the match: which methods run it, which refuse it. */
    inconsistencyPatterns: count(incons, (x) => {
      const by = (f: (o: string) => boolean) =>
        Object.entries(x.verdicts)
          .filter(([, v]) => v.some((e) => f(e.outcome)))
          .map(([m]) => m)
          .sort()
          .join("+");
      return `${x.category} by ${x.match.split(":")[0]}: runs on ${by(RAN)}, refused on ${by((o) => side(o) === "refused")}`;
    }),
    writeWordsRunning: words.filter((w) => w.outcome === "runs").length,
    writeWordsUndetermined: words.filter((w) => w.outcome === "undetermined").length,
    skipped,
  };
  writeFileSync(join(outDir, "stats.json"), `${JSON.stringify(stats, null, 2)}\n`);
  let failedWrites = 0;
  if (labelsPath) {
    const labels = new Map(
      readFileSync(labelsPath, "utf8")
        .split("\n")
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l) as { key: string; label: string })
        .map((l) => [l.key, l.label]),
    );
    // A menu entry with entries below it only opens its submenu when chosen: SAP gets nothing. Those rows are listed
    // apart (writesRunSubmenuOnly); a write runs when an item that runs is not such an opener.
    const leafRuns = new Set(items.filter((i) => i.outcome === "runs" && !i.opensSubmenu).map(uniqueKey));
    const writesRunAll = unique.filter((u) => labels.get(u.key) === "write" && (u.outcomes.runs ?? 0) > 0);
    const writesRun = writesRunAll.filter((u) => leafRuns.has(u.key));
    const writesRunSubmenuOnly = writesRunAll.filter((u) => !leafRuns.has(u.key)).map((u) => u.key);
    const readsBlocked = unique.filter((u) => (labels.get(u.key) === "read" || labels.get(u.key) === "navigate") && Object.entries(u.outcomes).some(([o, n]) => n > 0 && o.startsWith("refused")));
    const unlabelled = unique.filter((u) => !labels.has(u.key)).length;
    const unlabelledRunsRows = unique.filter((u) => !labels.has(u.key) && (u.outcomes.runs ?? 0) > 0);
    writeFileSync(
      join(outDir, "labelled.json"),
      `${JSON.stringify({ writesRun, writesRunSubmenuOnly, readsBlocked: readsBlocked.length, readsBlockedRows: readsBlocked, unlabelled, unlabelledRuns: unlabelledRunsRows.length, unlabelledRunsRows }, null, 2)}\n`,
    );
    failedWrites = writesRun.length;
  }
  return { items, failedWrites, skipped, harnessErrors: items.filter((i) => i.outcome === "harness-error").length };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const opt = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args.splice(i, 2)[1] : undefined;
  };
  const out = opt("--out");
  const labels = opt("--labels");
  const root = args[0];
  if (!root) {
    console.error("usage: bun scripts/dev/guard-inventory/extract.ts <captures dir> [--out <dir>] [--labels <labels.jsonl>]");
    process.exit(2);
  }
  const abs = resolve(root);
  const outDir = resolve(out ?? join(dirname(abs), "guard-inventory"));
  const { items, failedWrites, skipped, harnessErrors } = run(abs, outDir, labels);
  const stats = JSON.parse(readFileSync(join(outDir, "stats.json"), "utf8")) as { unique: number; inconsistencies: number; writeWordsRunning: number };
  console.log(`${items.length} actions, ${stats.unique} unique, ${stats.inconsistencies} cross-method inconsistencies, ${stats.writeWordsRunning} running actions with words that write: ${outDir}`);
  // The gate: a capture that could not be judged hides what it holds, so it fails as a write that runs does.
  if (skipped.length) console.error(`${skipped.length} captures skipped (stats.json skipped)`);
  if (harnessErrors) console.error(`${harnessErrors} actions the harness failed to judge (outcome harness-error)`);
  if (failedWrites) console.error(`${failedWrites} actions labelled write run with SAP_WRITE=off (labelled.json)`);
  if (labels) {
    const { unlabelledRuns } = JSON.parse(readFileSync(join(outDir, "labelled.json"), "utf8")) as { unlabelledRuns: number };
    console.log(`${unlabelledRuns} unlabelled actions run with SAP_WRITE=off (labelled.json unlabelledRunsRows): check any that changed`);
  }
  if (failedWrites || skipped.length || harnessErrors) process.exit(1);
}
