/**
 * A static side-by-side viewer of the views of each screen: the
 * screenshots, then per method the compact view with the lines the diff
 * names marked, the full view, the view of the capture's day, the raw dump
 * (collapsed), and the diff. An index sorted by divergence. The Fiori
 * captures (another system) get their own pages, without a diff.
 *
 *   bun scripts/dev/view-diff/viewer.ts <captureDir> <rerenderDir> <outDir>
 *
 * Reads <outDir>/data.json (diff.ts). Plain HTML and CSS; screenshots and raw
 * dumps are linked by relative path into <captureDir>, nothing is fetched.
 * Keep <outDir> outside the repository: the pages hold business data.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { CATEGORIES, type ScreenDiff } from "./diff.js";
import { METHODS, type Method, SHORT } from "./model.js";

const [capture = "", rerender = "", out = ""] = process.argv.slice(2);
if (!capture || !rerender || !out) {
  console.error("usage: bun scripts/dev/view-diff/viewer.ts <captureDir> <rerenderDir> <outDir>");
  process.exit(2);
}
const data = JSON.parse(readFileSync(join(out, "data.json"), "utf8"));
const screens = data.current.screens as ScreenDiff[];
const oldBy = new Map<string, { score: number }>(data.old.screens.map((s: { screen: string; score: number }) => [s.screen, s]));
const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : "");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const NAME: Record<Method, string> = { webgui: "Web GUI", sapgui: "SAP GUI scripting", diag: "DIAG" };
const RAW_INLINE = 40_000;

const CSS = `
*{box-sizing:border-box}body{font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;margin:0;color:#1d232b;background:#f6f7f9}
header{background:#1d232b;color:#fff;padding:10px 20px}header a{color:#9cc7ff}main{padding:16px 20px}
h1{font-size:20px;margin:0}h2{font-size:16px;margin:22px 0 8px}h3{font-size:14px;margin:12px 0 6px}
table{border-collapse:collapse;background:#fff}th,td{border:1px solid #dde1e6;padding:3px 7px;text-align:left;vertical-align:top}
th{background:#eef1f4;position:sticky;top:0}td.n{text-align:right;font-variant-numeric:tabular-nums}
.cols{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.card{background:#fff;border:1px solid #dde1e6;border-radius:6px;padding:8px;min-width:0}
pre{font:12px/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-all;margin:0;background:#fbfbfc;border:1px solid #eceef1;padding:6px;max-height:70vh;overflow:auto}
pre .l{display:block}pre .p{background:#fff1c2}pre .m{background:#ffd9d9}pre .pm{background:#ffd9d9;box-shadow:inset 3px 0 #e0a800}
details{margin:6px 0}summary{cursor:pointer;color:#30507a}
.shots{display:grid;grid-template-columns:repeat(auto-fit,minmax(380px,1fr));gap:12px}.shots img{width:100%;border:1px solid #ccd;background:#fff}
.tag{display:inline-block;font-size:11px;padding:0 5px;border-radius:3px;background:#e3e8ee;margin-left:4px}.tag.re{background:#d6f0dc}.tag.live{background:#fde2c6}
.bar{display:inline-block;height:9px;background:#d9534f;vertical-align:middle}.legend span{margin-right:12px}
.small{font-size:12px;color:#5a6470}td.v{font-family:ui-monospace,monospace;font-size:12px;max-width:380px;word-break:break-word}
`;

const page = (title: string, body: string, up = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style></head><body><header><h1>${esc(title)}</h1>${up}</header><main>${body}</main></body></html>`;

/** The view with the lines the diff names marked: yellow, present in this method only or missing elsewhere; red, a value or state differs. */
function marked(text: string, d: ScreenDiff, m: Method): string {
  const presence = new Set(d.presence.filter((p) => p.lines[m]).map((p) => p.lines[m] as string));
  const models = data.models[d.screen]?.[m];
  const mismatchLines = new Set<string>();
  if (models) {
    const all = [...models.fields, ...models.buttons, ...models.tabs, ...models.blocks] as { keys: string[]; window: number; line: string }[];
    for (const x of d.mismatches) {
      const [w, key] = [Number(x.key.split("|")[0]), x.key.split("|").slice(1).join("|")];
      const it = all.find((i) => i.window === w && i.keys.includes(key));
      if (it && x.values[m] !== undefined) mismatchLines.add(it.line);
    }
  }
  return text
    .split("\n")
    .map((l) => {
      const c = presence.has(l) && mismatchLines.has(l) ? "pm" : presence.has(l) ? "p" : mismatchLines.has(l) ? "m" : "";
      return `<span class="l${c ? ` ${c}` : ""}">${esc(l) || " "}</span>`;
    })
    .join("");
}

function rawBlock(dir: string, here: string): string {
  const parts: string[] = [];
  for (const f of ["raw.json", "raw.html"]) {
    const p = join(dir, f);
    if (!existsSync(p)) continue;
    const t = readFileSync(p, "utf8");
    const link = relative(here, p);
    parts.push(`<details><summary>${f} (${(t.length / 1024).toFixed(0)} KB) <a href="${esc(link)}">open whole</a></summary><pre>${esc(t.slice(0, RAW_INLINE))}${t.length > RAW_INLINE ? `\n... ${t.length - RAW_INLINE} more characters: open the file` : ""}</pre></details>`);
  }
  return parts.join("") || "<p class=small>no raw dump</p>";
}

function screenPage(d: ScreenDiff): string {
  const dir = join(out, "screens");
  const shots = new Map<string, Method[]>();
  for (const m of METHODS) {
    const p = join(capture, m, d.screen, "screenshot.png");
    if (!existsSync(p)) continue;
    const key = createHash("sha1").update(readFileSync(p)).digest("hex"); // SAP GUI and DIAG share one window: one picture
    shots.set(key, [...(shots.get(key) ?? []), m]);
  }
  const shotHtml = [...shots.values()].map((ms) => `<figure class=card><img loading=lazy src="${esc(relative(dir, join(capture, ms[0] as Method, d.screen, "screenshot.png")))}" alt="screenshot"><figcaption class=small>${ms.map((m) => NAME[m]).join(" and ")}</figcaption></figure>`).join("");
  const counts = `<table><tr><th>category</th><th>items</th><th>in all 3</th><th>in all 3 and equal</th>${["W-S", "W-D", "S-D"].map((p) => `<th>${p} equal / both</th>`).join("")}</tr>${CATEGORIES.map((c) => {
    const x = d.counts[c];
    return `<tr><td>${c}</td><td class=n>${x.union}</td><td class=n>${x.all3}</td><td class=n>${x.agreeAll3}</td>${Object.values(x.pair).map((p) => `<td class=n>${p.agree} / ${p.both}</td>`).join("")}</tr>`;
  }).join("")}</table>`;
  const tok = `<table><tr><th></th>${METHODS.map((m) => `<th>${NAME[m]}</th>`).join("")}</tr><tr><td>view source</td>${METHODS.map((m) => `<td>${d.sources[m] === "rerender" ? "<span class='tag re'>re-rendered</span>" : "<span class='tag live'>capture (old reader)</span>"}</td>`).join("")}</tr><tr><td>characters</td>${METHODS.map((m) => `<td class=n>${d.tokens[m].chars}</td>`).join("")}</tr><tr><td>tokens, chars/4</td>${METHODS.map((m) => `<td class=n>${d.tokens[m].quarter}</td>`).join("")}</tr><tr><td>tokens, estimated</td>${METHODS.map((m) => `<td class=n>${d.tokens[m].estimate}</td>`).join("")}</tr></table>`;
  const presence = d.presence.length
    ? `<table><tr><th>category</th><th>in</th><th>hint</th>${METHODS.map((m) => `<th>${SHORT[m]} line</th>`).join("")}</tr>${d.presence.map((p) => `<tr><td>${p.cat}</td><td>${p.in.map((m) => SHORT[m]).join("+")}</td><td class=small>${esc(p.hint)}</td>${METHODS.map((m) => `<td class=v>${esc((p.lines[m] ?? "").slice(0, 160))}</td>`).join("")}</tr>`).join("")}</table>`
    : "<p>none</p>";
  const mism = d.mismatches.length
    ? `<table><tr><th>category</th><th>item</th><th>attribute</th>${METHODS.map((m) => `<th>${SHORT[m]}</th>`).join("")}<th>pattern</th></tr>${d.mismatches.map((x) => `<tr><td>${x.cat}</td><td class=v>${esc(x.key)}</td><td>${x.attr}</td>${METHODS.map((m) => `<td class=v>${esc(x.values[m] ?? "—")}</td>`).join("")}<td class=small>${esc(x.pattern)}</td></tr>`).join("")}</table>`
    : "<p>none</p>";
  const cols = METHODS.map((m) => {
    const src = d.sources[m];
    const compact = src === "rerender" ? read(join(rerender, m, `${d.screen}.compact.txt`)) : read(join(capture, m, d.screen, "look-compact.txt"));
    const full = src === "rerender" ? read(join(rerender, m, `${d.screen}.full.txt`)) : read(join(capture, m, d.screen, "look-full.txt"));
    const old = read(join(capture, m, d.screen, "look-compact.txt"));
    return `<div class=card><h3>${NAME[m]} <span class='tag ${src === "rerender" ? "re" : "live"}'>${src === "rerender" ? "re-rendered" : "capture, old reader"}</span></h3>
<details><summary>raw dump</summary>${rawBlock(join(capture, m, d.screen), dir)}</details>
<details><summary>full view (${full.length} chars)</summary><pre>${esc(full)}</pre></details>
${src === "rerender" ? `<details><summary>compact view of the capture's day (${old === compact ? "same" : "differs"})</summary><pre>${esc(old)}</pre></details>` : ""}
<h3>compact view (${compact.length} chars, ~${d.tokens[m].estimate} tokens)</h3><pre>${marked(compact, d, m)}</pre></div>`;
  }).join("");
  const body = `<p>${esc(d.title)} — divergence <b>${d.score}%</b> (capture-day views: ${oldBy.get(d.screen)?.score ?? "?"}%)</p>
<div class=shots>${shotHtml}</div>
<h2>Size and sources</h2>${tok}
<h2>Agreement by category</h2>${counts}
<h2>Views</h2><p class="legend small"><span class=l style="background:#fff1c2">&nbsp;in this method only, or missing in one other&nbsp;</span> <span style="background:#ffd9d9">&nbsp;a label, value or state differs&nbsp;</span></p><div class=cols>${cols}</div>
<h2>Present in some methods only (${d.presence.length})</h2>${presence}
<h2>Differences in what they say (${d.mismatches.length})</h2>${mism}`;
  return page(`${d.screen}`, body, `<a href="../index.html">index</a>`);
}

function indexPage(): string {
  const agg = data.current.aggregate;
  const oldAgg = data.old.aggregate;
  const sorted = [...screens].sort((a, b) => b.score - a.score);
  const catTable = `<table><tr><th>category</th><th>items</th><th>in all 3</th><th>in all 3 and equal</th><th>capture-day views</th>${["W-S", "W-D", "S-D"].map((p) => `<th>${p} equal when both</th>`).join("")}</tr>${CATEGORIES.map((c) => {
    const x = agg.categories[c];
    return `<tr><td>${c}</td><td class=n>${x.union}</td><td class=n>${x.presentAll3Pct}%</td><td class=n>${x.agreeAll3Pct}%</td><td class=n>${oldAgg.categories[c].agreeAll3Pct}%</td>${Object.values(x.pair as Record<string, { pct: number; both: number }>).map((p) => `<td class=n>${p.pct}% <span class=small>of ${p.both}</span></td>`).join("")}</tr>`;
  }).join("")}</table>`;
  const pats = `<table><tr><th>#</th><th>pattern</th><th>screens</th><th>times</th><th>examples</th></tr>${agg.patterns.slice(0, 40).map((p: { pattern: string; screens: number; occurrences: number; examples: string[] }, i: number) => `<tr><td class=n>${i + 1}</td><td>${esc(p.pattern)}</td><td class=n>${p.screens}</td><td class=n>${p.occurrences}</td><td>${p.examples.slice(0, 4).map((e) => `<a href="screens/${e}.html">${e}</a>`).join(", ")}</td></tr>`).join("")}</table>`;
  const rows = sorted.map((d) => `<tr><td><a href="screens/${d.screen}.html">${d.screen}</a></td><td class=small>${esc(d.title)}</td><td class=n>${d.score}% <span class=bar style="width:${Math.round(d.score)}px"></span></td><td class=n>${oldBy.get(d.screen)?.score ?? ""}%</td><td class=n>${d.presence.length}</td><td class=n>${d.mismatches.length}</td>${METHODS.map((m) => `<td class=n>${d.tokens[m].estimate}${d.sources[m] === "live" ? " <span class='tag live'>old</span>" : ""}</td>`).join("")}</tr>`).join("");
  const tokens = `<table><tr><th></th>${METHODS.map((m) => `<th>${NAME[m]}</th>`).join("")}</tr><tr><td>views re-rendered / from the capture</td>${METHODS.map((m) => `<td class=n>${agg.sources[m].rerender} / ${agg.sources[m].live}</td>`).join("")}</tr><tr><td>tokens, chars/4, sum</td>${METHODS.map((m) => `<td class=n>${agg.tokens[m].quarter}</td>`).join("")}</tr><tr><td>tokens, estimated, sum</td>${METHODS.map((m) => `<td class=n>${agg.tokens[m].estimate}</td>`).join("")}</tr><tr><td>mean / median per screen (estimated)</td>${METHODS.map((m) => `<td class=n>${agg.tokens[m].mean} / ${agg.tokens[m].median}</td>`).join("")}</tr></table>
<p class=small>Estimated tokens: characters times the tokens/characters ratio of the method's capture-day views, whose Opus token counts are in manifest.json (${METHODS.map((m) => `${SHORT[m]} ${(data.ratio[m] as number).toFixed(3)}`).join(", ")}). chars/4 under-counts these views by about 2.3x.</p>`;
  const body = `<p>${screens.length} ECC screens read on Web GUI (W), SAP GUI scripting (S) and DIAG (D), captured 2026-12-04. Views re-rendered offline with today's readers where possible. <a href="fiori/index.html">Fiori captures</a> (another system: not diffed). <a href="report.md">report.md</a></p>
<h2>Size</h2>${tokens}
<h2>Agreement by category</h2><p class=small>An item is a field, button, tab or table/grid/tree/list/editor, matched across methods by SAP name, key or text. "in all 3 and equal": present in all three and no attribute differs (label, value, input/read-only, required, value help, greyed, selected, key, rows, columns).</p>${catTable}
<h2>Recurring divergences</h2>${pats}
<h2>Screens, most divergent first</h2><table><tr><th>screen</th><th>title</th><th>divergence</th><th>capture day</th><th>only in some</th><th>differ</th>${METHODS.map((m) => `<th>${SHORT[m]} tokens</th>`).join("")}</tr>${rows}</table>`;
  return page("SAP UI MCP: one screen, three views", body);
}

function fioriPages() {
  const dir = join(out, "fiori");
  mkdirSync(dir, { recursive: true });
  const apps = existsSync(join(capture, "fiori")) ? readdirSync(join(capture, "fiori")).sort() : [];
  const rows: string[] = [];
  for (const a of apps) {
    const d = join(capture, "fiori", a);
    const meta = JSON.parse(read(join(d, "meta.json")) || "{}");
    const compact = read(join(d, "look-compact.txt"));
    const full = read(join(d, "look-full.txt"));
    rows.push(`<tr><td><a href="${a}.html">${a}</a></td><td class=small>${esc(meta.title ?? "")}</td><td class=n>${compact.length}</td><td class=n>${meta.metrics?.compactTokens ?? ""}</td><td>${meta.ok === false ? "failed" : ""}</td></tr>`);
    const shot = existsSync(join(d, "screenshot.png")) ? `<div class=shots><figure class=card><img loading=lazy src="${esc(relative(dir, join(d, "screenshot.png")))}" alt="screenshot"></figure></div>` : "";
    const body = `<p>${esc(meta.title ?? a)} (capture, old reader; Fiori is not replayed)</p>${shot}<div class=cols style="grid-template-columns:1fr 1fr"><div class=card><h3>compact view (${compact.length} chars, ${meta.metrics?.compactTokens ?? "?"} tokens)</h3><pre>${esc(compact)}</pre></div><div class=card><details><summary>raw dump</summary>${rawBlock(d, dir)}</details><details><summary>full view (${full.length} chars)</summary><pre>${esc(full)}</pre></details></div></div>`;
    writeFileSync(join(dir, `${a}.html`), page(a, body, `<a href="index.html">Fiori index</a> · <a href="../index.html">index</a>`));
  }
  writeFileSync(join(dir, "index.html"), page("Fiori captures", `<p>${apps.length} Fiori apps on S/4HANA, captured 2026-12-04 with the reader of that day. Another system than the ECC screens: no three-way diff.</p><table><tr><th>app</th><th>title</th><th>compact chars</th><th>tokens (Opus)</th><th></th></tr>${rows.join("")}</table>`, `<a href="../index.html">index</a>`));
}

mkdirSync(join(out, "screens"), { recursive: true });
for (const d of screens) writeFileSync(join(out, "screens", `${d.screen}.html`), screenPage(d));
writeFileSync(join(out, "index.html"), indexPage());
fioriPages();
console.log(`viewer: ${join(out, "index.html")} (${screens.length} screens)`);
