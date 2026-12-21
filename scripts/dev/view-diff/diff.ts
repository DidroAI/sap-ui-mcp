/**
 * Three-way diff of the views of one screen read on Web GUI (W), SAP GUI
 * scripting (S) and DIAG (D), on the common model of normalise.ts: what one
 * method has that the others do not, labels and values that differ, states
 * that differ, and the size of each view. Then, over every screen: how often
 * the methods agree per category, and the divergence patterns that recur.
 *
 *   bun scripts/dev/view-diff/diff.ts <captureDir> <rerenderDir> <outDir> [--webgui-check <dir>]
 *
 * <rerenderDir> is replay.ts's output with this checkout. A Web GUI replay
 * is used only for the screens where `--webgui-check` (replay.ts's output
 * with the code of the capture's day, see below) gives back the view the
 * capture holds: there the replay is known to read the page as the live
 * one did. Elsewhere the view of the capture is used, and marked "live".
 * SAP GUI and DIAG replays are used for every screen.
 *
 *   git worktree add --detach /tmp/vd-old <commit of the capture's day>
 *   (cd /tmp/vd-old && bun <this checkout>/scripts/dev/view-diff/replay.ts <captureDir> <checkDir> --methods webgui)
 *
 * Writes <outDir>/data.json (per screen and aggregate) for viewer.ts and
 * the report. Tokens: the capture's manifest.json holds Opus token counts of
 * the capture's views; the ratio tokens/characters of each method there
 * estimates the tokens of a replayed view. chars/4 is given too.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Block, type Button, type Field, METHODS, type Method, norm, SHORT, type Tab, type ViewModel } from "./model.js";
import { parseView } from "./normalise.js";

export type Source = "rerender" | "live";
export type Category = "header" | "windows" | "fields" | "buttons" | "tabs" | "tables" | "status" | "menus";
export const CATEGORIES: readonly Category[] = ["header", "windows", "fields", "buttons", "tabs", "tables", "status", "menus"];

type Item = Field | Button | Tab | Block;
interface Entity {
  cat: Category;
  key: string;
  window: number;
  items: Partial<Record<Method, Item>>;
}

export interface Mismatch {
  cat: Category;
  key: string;
  attr: string;
  values: Partial<Record<Method, string>>;
  pattern: string;
}

export interface Presence {
  cat: Category;
  key: string;
  in: Method[];
  hint: string;
  lines: Partial<Record<Method, string>>;
  pattern: string;
}

export interface ScreenDiff {
  screen: string;
  title: string;
  sources: Record<Method, Source>;
  tokens: Record<Method, { chars: number; quarter: number; estimate: number; liveTokens?: number }>;
  counts: Record<Category, { union: number; all3: number; agreeAll3: number; pair: Record<string, { both: number; agree: number }> }>;
  presence: Presence[];
  mismatches: Mismatch[];
  score: number;
  patterns: string[];
}

const PAIRS: [Method, Method][] = [
  ["webgui", "sapgui"],
  ["webgui", "diag"],
  ["sapgui", "diag"],
];
const pairName = (a: Method, b: Method) => `${SHORT[a]}-${SHORT[b]}`;

/** Matches the items of one category across the three models: the strongest key first, within a window. */
function match(cat: Category, lists: Record<Method, Item[]>): Entity[] {
  const entities: Entity[] = [];
  const byKey = new Map<string, Entity[]>();
  const index = (e: Entity, it: Item) => {
    for (const k of it.keys) {
      const id = `${it.window}|${k}`;
      byKey.set(id, [...(byKey.get(id) ?? []), e]);
    }
  };
  for (const m of METHODS) {
    const items = lists[m];
    const placed = new Set<Item>();
    const depth = Math.max(0, ...items.map((i) => i.keys.length));
    for (let k = 0; k < depth; k++)
      for (const it of items) {
        if (placed.has(it) || !it.keys[k]) continue;
        const cand = (byKey.get(`${it.window}|${it.keys[k]}`) ?? []).find((e) => !e.items[m]);
        if (!cand) continue;
        cand.items[m] = it;
        placed.add(it);
        index(cand, it);
      }
    for (const it of items) {
      if (placed.has(it)) continue;
      const e: Entity = { cat, key: it.keys[0] ?? "?", window: it.window, items: { [m]: it } };
      entities.push(e);
      index(e, it);
    }
  }
  return entities;
}

/** "W=S≠D", "W≠S=D", "W=D≠S", "all differ", or for two: "W≠D (S absent)". */
function grouping(values: Partial<Record<Method, string>>): string {
  const ms = METHODS.filter((m) => values[m] !== undefined);
  if (ms.length === 2) return `${SHORT[ms[0] as Method]}≠${SHORT[ms[1] as Method]} (${SHORT[METHODS.find((m) => !ms.includes(m)) as Method]} absent)`;
  const [w, s, d] = [values.webgui, values.sapgui, values.diag];
  if (w === s) return "W=S≠D";
  if (s === d) return "W≠S=D";
  if (w === d) return "W=D≠S";
  return "all differ";
}

const yes = (b: boolean | undefined) => (b ? "yes" : "no");

/** What the items of an entity say, attribute by attribute, for the comparison. */
function attrs(cat: Category, it: Item): Record<string, string> {
  if (cat === "fields") {
    const f = it as Field;
    return {
      label: norm(f.label),
      value: f.kind === "checkbox" || f.kind === "radio" ? (f.checked ? "[x]" : "[ ]") : f.value.trim(),
      kind: f.kind === "label" ? "field" : f.kind,
      "state.input": f.states.input === undefined ? (f.kind === "label" ? "no" : "?") : yes(f.states.input),
      "state.required": yes(f.states.required),
      "state.f4": yes(f.states.f4),
      "state.greyed": yes(f.states.greyed),
    };
  }
  if (cat === "buttons") {
    const b = it as Button;
    return { text: norm(b.text), key: b.key ?? "", "state.greyed": yes(b.states.greyed) };
  }
  if (cat === "tabs") {
    const t = it as Tab;
    return { text: norm(t.text), "state.selected": yes(t.selected) };
  }
  const b = it as Block;
  return {
    kind: b.kind,
    total: b.total === undefined ? "?" : String(b.total),
    shown: String(b.shown),
    columns: String(b.columns.length),
    ...(b.title ? { title: norm(b.title) } : {}),
    unread: yes(b.unread),
  };
}

/** Attributes a method does not write anywhere in the corpus are a notation gap, kept apart in the patterns. */
const NOT_WRITTEN: Partial<Record<Method, Set<string>>> = {};

function hintOf(cat: Category, e: Entity, models: Record<Method, ViewModel>): string {
  const its = Object.values(e.items) as Item[];
  const first = its[0] as Item;
  const popupOpen = (m: Method) => models[m].windows.some((w) => w.popup || w.index > 0);
  const anyPopup = METHODS.some(popupOpen);
  const parts: string[] = [];
  if (e.window > 0) parts.push("in popup");
  else if (anyPopup) parts.push("behind popup");
  if (cat === "fields") {
    const f = first as Field;
    if (its.every((x) => !(x as Field).value && (x as Field).states.readOnly)) parts.push("empty read-only");
    else if (its.every((x) => (x as Field).states.readOnly)) parts.push("read-only");
    if (its.some((x) => (x as Field).kind === "label")) parts.push("text shown as label");
    if (/-HIGH$/.test(f.name)) parts.push("range 'to'");
    // A text field one method folds into the label of the next field (Web GUI's mergeLabels, SAP GUI's label pass).
    const missing = METHODS.filter((m) => !e.items[m]);
    for (const m of missing) if (f.value && models[m].fields.some((x) => x.window === e.window && norm(x.label).includes(norm(f.value)))) parts.push(`${SHORT[m]} uses it as a label`);
    if (f.kind !== "field" && f.kind !== "label") parts.push(f.kind);
  }
  if (cat === "buttons") {
    const b = first as Button;
    parts.push(b.where === "fkey" ? "function key/toolbar" : b.where === "control" ? "control toolbar" : "screen button");
    if (b.where === "fkey" && /^(f3|f12|shift\+f3|ctrl\+s|ctrl\+p|ctrl\+f|ctrl\+g|ctrl\+pageup|pageup|pagedown|ctrl\+pagedown|f1|f4|enter)$/.test(b.key ?? "")) parts.push(`standard (${b.text})`);
    if (its.some((x) => (x as Button).states.greyed)) parts.push("greyed");
    if (b.keys[0] === "multisel") parts.push("multiple selection");
  }
  if (cat === "tables") parts.push((first as Block).kind);
  return parts.join(", ");
}

function presenceText(ms: Method[]): string {
  if (ms.length === 1) return `only ${SHORT[ms[0] as Method]}`;
  return `missing in ${SHORT[METHODS.find((m) => !ms.includes(m)) as Method]}`;
}

export function diffScreen(screen: string, title: string, views: Record<Method, string>, sources: Record<Method, Source>, ratio: Record<Method, number>, liveTokens: Partial<Record<Method, number>>): ScreenDiff & { models: Record<Method, ViewModel> } {
  const models = Object.fromEntries(METHODS.map((m) => [m, parseView(views[m], m)])) as Record<Method, ViewModel>;
  const presence: Presence[] = [];
  const mismatches: Mismatch[] = [];
  const counts = {} as ScreenDiff["counts"];
  const blank = () => ({ union: 0, all3: 0, agreeAll3: 0, pair: Object.fromEntries(PAIRS.map(([a, b]) => [pairName(a, b), { both: 0, agree: 0 }])) });
  for (const c of CATEGORIES) counts[c] = blank();

  const compareValues = (cat: Category, key: string, values: Partial<Record<Method, string>>, attr: string, hint = "") => {
    const ms = METHODS.filter((m) => values[m] !== undefined);
    const distinct = new Set(ms.map((m) => values[m]));
    if (distinct.size <= 1) return true;
    const notWritten = ms.filter((m) => NOT_WRITTEN[m]?.has(`${cat}.${attr}`));
    let g = grouping(values);
    if (attr.startsWith("state.")) {
      const said = ms.filter((m) => values[m] === "yes").map((m) => SHORT[m]);
      g = `said by ${said.join("+") || "none"}, not by ${ms.filter((m) => values[m] !== "yes").map((m) => SHORT[m]).join("+")}`;
    } else if (attr === "label" || attr === "value" || attr === "title" || attr === "text") {
      const empty = ms.filter((m) => values[m] === "").map((m) => SHORT[m]);
      if (empty.length) g = `empty in ${empty.join("+")}${distinct.size > 2 ? " (others differ too)" : ""}`;
      else if (ms.every((m) => ms.every((n) => (values[m] as string).includes(values[n] as string) || (values[n] as string).includes(values[m] as string)))) g = `${grouping(values)}, one contains the other`;
    }
    mismatches.push({ cat, key, attr, values, pattern: `${cat}.${attr}: ${g}${notWritten.length ? ` [${notWritten.map((m) => SHORT[m]).join("+")} never writes it]` : ""}${hint ? ` {${hint}}` : ""}` });
    return false;
  };

  const entityCategory = (cat: Category, lists: Record<Method, Item[]>) => {
    for (const e of match(cat, lists)) {
      const ms = METHODS.filter((m) => e.items[m]);
      const cnt = counts[cat];
      cnt.union++;
      const hint = hintOf(cat, e, models);
      if (ms.length < 3)
        presence.push({ cat, key: e.key, in: ms, hint, lines: Object.fromEntries(ms.map((m) => [m, (e.items[m] as Item).line])), pattern: `${cat}: ${presenceText(ms)}${hint ? ` {${hint}}` : ""}` });
      const a = Object.fromEntries(ms.map((m) => [m, attrs(cat, e.items[m] as Item)])) as Partial<Record<Method, Record<string, string>>>;
      const names = new Set(ms.flatMap((m) => Object.keys(a[m] ?? {})));
      const agreeOn = new Map<string, boolean>();
      for (const n of names) {
        const values = Object.fromEntries(ms.filter((m) => a[m]?.[n] !== undefined).map((m) => [m, a[m]?.[n] as string]));
        // Pairwise: per attribute.
        for (const [x, y] of PAIRS) if (values[x] !== undefined && values[y] !== undefined && values[x] !== values[y]) agreeOn.set(pairName(x, y), false);
        compareValues(cat, `${e.window}|${e.key}`, values, n, cat === "fields" || cat === "buttons" ? hint.replace(/, (empty )?read-only/, "").replace(/^(empty )?read-only(, )?/, "") : (e.items[ms[0] as Method] as Block).kind ?? "");
      }
      for (const [x, y] of PAIRS)
        if (e.items[x] && e.items[y]) {
          (cnt.pair[pairName(x, y)] as { both: number; agree: number }).both++;
          if (agreeOn.get(pairName(x, y)) !== false) (cnt.pair[pairName(x, y)] as { both: number; agree: number }).agree++;
        }
      if (ms.length === 3) {
        cnt.all3++;
        if (![...agreeOn.values()].includes(false)) cnt.agreeAll3++;
      }
    }
  };
  entityCategory("fields", { webgui: models.webgui.fields, sapgui: models.sapgui.fields, diag: models.diag.fields });
  entityCategory("buttons", { webgui: models.webgui.buttons, sapgui: models.sapgui.buttons, diag: models.diag.buttons });
  entityCategory("tabs", { webgui: models.webgui.tabs, sapgui: models.sapgui.tabs, diag: models.diag.tabs });
  entityCategory("tables", { webgui: models.webgui.blocks, sapgui: models.sapgui.blocks, diag: models.diag.blocks });

  // Single-valued categories: every attribute is one "entity".
  const single = (cat: Category, key: string, values: Partial<Record<Method, string>>) => {
    const cnt = counts[cat];
    cnt.union++;
    cnt.all3++;
    const ok = compareValues(cat, key, values, key);
    if (ok) cnt.agreeAll3++;
    for (const [x, y] of PAIRS) {
      (cnt.pair[pairName(x, y)] as { both: number; agree: number }).both++;
      if (values[x] === values[y]) (cnt.pair[pairName(x, y)] as { both: number; agree: number }).agree++;
    }
  };
  const each = <T>(f: (v: ViewModel) => T) => Object.fromEntries(METHODS.map((m) => [m, f(models[m])])) as Record<Method, T>;
  single("header", "tcode", each((v) => v.header.tcode));
  single("header", "program", each((v) => v.header.program));
  single("header", "screen", each((v) => v.header.screen));
  single("header", "system", each((v) => yes(!!v.header.system)));
  single("header", "user", each((v) => yes(!!v.header.user)));
  single("header", "okcd", each((v) => yes(v.okcd)));
  single("windows", "count", each((v) => String(v.windows.length)));
  single("windows", "title", each((v) => v.windows.map((w) => w.title.trim()).join(" / ")));
  single("status", "status", each((v) => (v.status ? `${v.status.type}: ${v.status.text}` : "")));
  single("menus", "menus", each((v) => v.menus.join(" | ")));

  // How far the views diverge: the share of items not in all three or not agreeing.
  let union = 0;
  let agree = 0;
  for (const c of CATEGORIES) {
    union += counts[c].union;
    agree += counts[c].agreeAll3;
  }
  const score = union ? Math.round((1 - agree / union) * 1000) / 10 : 0;
  const tokens = Object.fromEntries(
    METHODS.map((m) => {
      const chars = views[m].length;
      return [m, { chars, quarter: Math.round(chars / 4), estimate: Math.round(chars * ratio[m]), ...(sources[m] === "live" && liveTokens[m] ? { liveTokens: liveTokens[m] } : {}) }];
    }),
  ) as ScreenDiff["tokens"];
  return { screen, title, sources, tokens, counts, presence, mismatches, score, patterns: [...new Set([...presence.map((p) => p.pattern), ...mismatches.map((x) => x.pattern)])], models };
}

/** Which attributes each method never writes over the corpus (e.g. SAP GUI never says "required"). */
function notWritten(models: ViewModel[]) {
  for (const m of METHODS) {
    const ms = models.filter((v) => v.method === m);
    const set = new Set<string>();
    const fieldStates = ["required", "f4", "greyed"] as const;
    for (const s of fieldStates) if (!ms.some((v) => v.fields.some((f) => f.states[s]))) set.add(`fields.state.${s}`);
    if (!ms.some((v) => v.buttons.some((b) => b.states.greyed))) set.add("buttons.state.greyed");
    if (!ms.some((v) => v.tabs.some((t) => t.selected))) set.add("tabs.state.selected");
    if (!ms.some((v) => v.header.user)) set.add("header.user");
    if (!ms.some((v) => v.header.system)) set.add("header.system");
    NOT_WRITTEN[m] = set;
  }
}

// ---------------------------------------------------------------------------------------------------------------

export interface Aggregate {
  screens: number;
  categories: Record<Category, { union: number; all3: number; agreeAll3: number; presentAll3Pct: number; agreeAll3Pct: number; pair: Record<string, { both: number; agree: number; pct: number }> }>;
  patterns: { pattern: string; screens: number; occurrences: number; examples: string[] }[];
  tokens: Record<Method, { chars: number; quarter: number; estimate: number; mean: number; median: number }>;
  sources: Record<Method, Record<Source, number>>;
  notWritten: Record<Method, string[]>;
}

export function aggregate(diffs: ScreenDiff[]): Aggregate {
  const categories = {} as Aggregate["categories"];
  for (const c of CATEGORIES) {
    const s = { union: 0, all3: 0, agreeAll3: 0 };
    const pair: Record<string, { both: number; agree: number; pct: number }> = {};
    for (const d of diffs) {
      const x = d.counts[c];
      s.union += x.union;
      s.all3 += x.all3;
      s.agreeAll3 += x.agreeAll3;
      for (const [k, v] of Object.entries(x.pair)) {
        const p = (pair[k] ??= { both: 0, agree: 0, pct: 0 });
        p.both += v.both;
        p.agree += v.agree;
      }
    }
    for (const p of Object.values(pair)) p.pct = p.both ? Math.round((p.agree / p.both) * 1000) / 10 : 0;
    categories[c] = { ...s, presentAll3Pct: s.union ? Math.round((s.all3 / s.union) * 1000) / 10 : 0, agreeAll3Pct: s.union ? Math.round((s.agreeAll3 / s.union) * 1000) / 10 : 0, pair };
  }
  const pat = new Map<string, { screens: Set<string>; occurrences: number }>();
  for (const d of diffs)
    for (const p of [...d.presence.map((x) => x.pattern), ...d.mismatches.map((x) => x.pattern)]) {
      const e = pat.get(p) ?? { screens: new Set(), occurrences: 0 };
      e.screens.add(d.screen);
      e.occurrences++;
      pat.set(p, e);
    }
  const patterns = [...pat]
    .map(([pattern, e]) => ({ pattern, screens: e.screens.size, occurrences: e.occurrences, examples: [...e.screens].slice(0, 6) }))
    .sort((a, b) => b.screens - a.screens || b.occurrences - a.occurrences);
  const tokens = {} as Aggregate["tokens"];
  const sources = {} as Aggregate["sources"];
  for (const m of METHODS) {
    const est = diffs.map((d) => d.tokens[m].estimate).sort((a, b) => a - b);
    tokens[m] = {
      chars: diffs.reduce((n, d) => n + d.tokens[m].chars, 0),
      quarter: diffs.reduce((n, d) => n + d.tokens[m].quarter, 0),
      estimate: est.reduce((n, x) => n + x, 0),
      mean: Math.round(est.reduce((n, x) => n + x, 0) / Math.max(1, est.length)),
      median: est[Math.floor(est.length / 2)] ?? 0,
    };
    sources[m] = { rerender: diffs.filter((d) => d.sources[m] === "rerender").length, live: diffs.filter((d) => d.sources[m] === "live").length };
  }
  return { screens: diffs.length, categories, patterns, tokens, sources, notWritten: Object.fromEntries(METHODS.map((m) => [m, [...(NOT_WRITTEN[m] ?? [])]])) as Record<Method, string[]> };
}

// ---------------------------------------------------------------------------------------------------------------

if (import.meta.main) {
  const args = process.argv.slice(2);
  const i = args.indexOf("--webgui-check");
  const check = i >= 0 ? args.splice(i, 2)[1] : undefined;
  const [capture, rerender, out] = args;
  if (!capture || !rerender || !out) {
    console.error("usage: bun scripts/dev/view-diff/diff.ts <captureDir> <rerenderDir> <outDir> [--webgui-check <dir>]");
    process.exit(2);
  }
  const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : "");
  const manifest = JSON.parse(read(join(capture, "manifest.json")) || "{}") as { records?: { id: string; method: Method; metrics?: { compactChars: number; compactTokens: number } }[] };
  const ratio = {} as Record<Method, number>;
  const liveTokens = new Map<string, number>();
  for (const m of METHODS) {
    const recs = (manifest.records ?? []).filter((r) => r.method === m && r.metrics?.compactTokens);
    const chars = recs.reduce((n, r) => n + (r.metrics?.compactChars ?? 0), 0);
    const toks = recs.reduce((n, r) => n + (r.metrics?.compactTokens ?? 0), 0);
    ratio[m] = chars ? toks / chars : 0.25;
    for (const r of recs) liveTokens.set(`${m}/${r.id}`, r.metrics?.compactTokens ?? 0);
  }
  const screens = readdirSync(join(capture, "sapgui")).filter((s) => existsSync(join(capture, "diag", s)) && existsSync(join(capture, "webgui", s))).sort();
  const pick = (m: Method, s: string, which: "compact" | "full", useOld = false): { text: string; source: Source } => {
    const live = read(join(capture, m, s, which === "compact" ? "look-compact.txt" : "look-full.txt"));
    const again = read(join(rerender, m, `${s}.${which}.txt`));
    if (useOld || !again) return { text: live, source: "live" };
    if (m === "webgui") {
      const ok = check && read(join(check, "webgui", `${s}.compact.txt`)) === read(join(capture, m, s, "look-compact.txt"));
      return ok ? { text: again, source: "rerender" } : { text: live, source: "live" };
    }
    return { text: again, source: "rerender" };
  };
  const run = (useOld: boolean) => {
    const views = screens.map((s) => {
      const meta = JSON.parse(read(join(capture, "sapgui", s, "meta.json")) || "{}");
      const c = Object.fromEntries(METHODS.map((m) => [m, pick(m, s, "compact", useOld)])) as Record<Method, { text: string; source: Source }>;
      return { s, title: meta.title ?? s, c };
    });
    notWritten(views.flatMap((v) => METHODS.map((m) => parseView(v.c[m].text, m))));
    const diffs = views.map((v) =>
      diffScreen(
        v.s,
        v.title,
        Object.fromEntries(METHODS.map((m) => [m, v.c[m].text])) as Record<Method, string>,
        Object.fromEntries(METHODS.map((m) => [m, v.c[m].source])) as Record<Method, Source>,
        ratio,
        Object.fromEntries(METHODS.map((m) => [m, liveTokens.get(`${m}/${v.s}`)])),
      ),
    );
    return { diffs, agg: aggregate(diffs) };
  };
  const old = run(true);
  const cur = run(false);
  mkdirSync(out, { recursive: true });
  const strip = (d: ScreenDiff & { models?: unknown }) => {
    const { models: _m, ...rest } = d;
    return rest;
  };
  writeFileSync(
    join(out, "data.json"),
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      ratio,
      current: { aggregate: cur.agg, screens: cur.diffs.map(strip) },
      old: { aggregate: old.agg, screens: old.diffs.map((d) => ({ screen: d.screen, score: d.score, tokens: d.tokens, counts: d.counts, patterns: d.patterns })) },
      models: Object.fromEntries(cur.diffs.map((d) => [d.screen, d.models])),
    }),
  );
  const pct = (a: Aggregate) => CATEGORIES.map((c) => `${c} ${a.categories[c].agreeAll3Pct}%`).join(", ");
  console.log(`${screens.length} screens. Agreement (all three present and equal), current: ${pct(cur.agg)}`);
  console.log(`old views: ${pct(old.agg)}`);
  console.log("sources:", JSON.stringify(cur.agg.sources));
}
