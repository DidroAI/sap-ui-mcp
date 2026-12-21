/**
 *   sap-ui-automation library [--open] [--dir <folder>]
 *
 * One local HTML page that lists the recordings (`*.saptest.json`) and
 * workflows (`*.sap.ts`) in SAP_RECORD_DIR and its subfolders: who made each, when, on which
 * system and transaction, its steps, whether it writes, its last replay,
 * a link to its trace page, and the commands that replay and export it.
 *
 * The page and the trace pages go to the user's state folder
 * (`<state>/library.html`, `<state>/library/`), never into the recordings
 * folder. Files are read as core/files.ts reads them: no link is followed. The
 * page is built like the trace page (trace/html.ts): every text from a file
 * is escaped, CSS and JS are inline, nothing is loaded from the network.
 */
import type { Dirent } from "node:fs";
import { lstat, readdir, rm } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { privateDir } from "./local.js";
import { stateHome } from "../ledger.js";
import { workflowOf } from "../runner/workflow.js";
import { esc, renderTraceHtml } from "../trace/html.js";
import { openInBrowser } from "../trace/cli.js";
import { LIBRARY_HELP } from "../record/cli.js";
import { CODE_SUFFIX, commitCalls, workflowResult } from "../record/code-tools.js";
import { TARGET_NAMES } from "../record/export/index.js";
import { recordedBy } from "../record/export/words.js";
import { atomicWrite, readRegular } from "../core/files.js";
import { masker } from "../core/mask.js";
import { FILE_SUFFIX, parseTest, type SapTest } from "../record/format.js";
import { proposalText } from "../record/propose.js";
import { fileKey, fullPath, readReceipt } from "../record/receipts.js";
import { readTestReceipt } from "../record/test-receipts.js";


/** What the page says about one file. */
export interface LibraryEntry {
  /** "folder": a subfolder that could not be read (`error` says why). */
  kind: "recording" | "workflow" | "folder";
  /** The file's full path. */
  file: string;
  name: string;
  /** Who did the steps: `recorded.actor`, or what an exported workflow's first comments say of it. Unknown when the file does not say. */
  actor: "person" | "agent" | "unknown";
  /** When it was recorded (a recording) or last saved (a workflow), ISO time. */
  at?: string;
  system?: string;
  client?: string;
  surface?: string;
  transactions: string[];
  steps?: number;
  /**
   * "wrote": a step left evidence of a write; "may write": a step rated commit, or a call that may save;
   * "unknown": a workflow with no such call found, as code can save in ways a read of it does not see.
   * Unset: a recording with no step that writes.
   */
  writes?: "wrote" | "may write" | "unknown" | undefined;
  incomplete?: boolean;
  description?: string;
  /**
   * `prepared`: the step a PREPARED replay stopped before (receipts.ts). A workflow's newest run: `via` "test"
   * (`sap-ui-automation test`, record/test-receipts.ts, with its `tests` counts) or "sap_workflow_run".
   */
  last?: { status: string; at: string; system?: string; steps?: { passed: number; total: number }; tests?: { passed: number; total: number }; lastPass?: string; prepared?: number; via?: "test" | "sap_workflow_run" };
  /** The trace page's file name, in the library folder. */
  trace?: string;
  /** Checks proposed when a person recording stopped, not added yet (record/propose.ts), one line each. */
  proposed?: string[];
  /** Why the file could not be read. */
  error?: string;
}

const writesOf = (t: SapTest): LibraryEntry["writes"] =>
  t.steps.some((s) => s.wrote === "observed") ? "wrote" : t.steps.some((s) => s.risk === "commit") ? "may write" : undefined;

function transactionsOf(t: SapTest): string[] {
  const seen = new Set<string>();
  for (const r of [t.start, ...t.steps.flatMap((s) => [s.on, s.after])]) {
    const code = r?.transaction?.trim();
    if (code && code !== "SESSION_MANAGER") seen.add(code);
  }
  return [...seen];
}

async function recordingEntry(file: string, t: SapTest, state: string): Promise<LibraryEntry> {
  const r = await readReceipt(state, file, t);
  const r0 = t.recorded;
  return {
    kind: "recording",
    file,
    name: t.name,
    actor: r0.actor ?? "unknown",
    at: r0.at,
    ...(r0.system ? { system: r0.system } : {}),
    ...(r0.client ? { client: r0.client } : {}),
    surface: r0.surface,
    transactions: transactionsOf(t),
    steps: t.steps.length,
    ...(writesOf(t) ? { writes: writesOf(t) } : {}),
    ...(r0.incomplete ? { incomplete: true } : {}),
    ...(t.description ? { description: t.description } : {}),
    ...(t.proposed?.length ? { proposed: t.proposed.map(proposalText) } : {}),
    ...(r
      ? { last: { status: r.latest.status, at: r.latest.at, system: r.latest.system, steps: r.latest.steps, ...(r.latest.prepared ? { prepared: r.latest.prepared } : {}), ...(r.latest.status !== "passed" && r.lastPass ? { lastPass: r.lastPass.at } : {}) } }
      : {}),
  };
}

/** The newest run of a workflow: its last `sap-ui-automation test` (state folder) or its last sap_workflow_run (`.workflows/`). */
async function workflowLast(file: string, src: string, state: string): Promise<LibraryEntry["last"]> {
  const [mcp, cli] = await Promise.all([workflowResult(file, src), readTestReceipt(state, file, src)]);
  const fromMcp = mcp && { status: mcp.latest.status, at: mcp.latest.at, via: "sap_workflow_run" as const, ...(mcp.latest.status !== "passed" && mcp.lastPass ? { lastPass: mcp.lastPass.at } : {}) };
  const fromCli = cli && { status: cli.latest.status, at: cli.latest.at, via: "test" as const, tests: cli.latest.tests, ...(cli.latest.status !== "passed" && cli.lastPass ? { lastPass: cli.lastPass.at } : {}) };
  if (!fromMcp || !fromCli) return fromMcp ?? fromCli;
  return fromCli.at >= fromMcp.at ? fromCli : fromMcp;
}

async function workflowEntry(file: string, src: string, mtime: Date, state: string): Promise<LibraryEntry> {
  let description: string | undefined;
  try {
    description = workflowOf(src)?.description;
  } catch {
    description = undefined;
  }
  const last = await workflowLast(file, src, state);
  return {
    kind: "workflow",
    file,
    name: basename(file, CODE_SUFFIX),
    actor: recordedBy(src) ?? "unknown",
    at: mtime.toISOString(),
    transactions: [...new Set(Array.from(src.matchAll(/\.okcode\(\s*["'`]\/[no]?([A-Za-z0-9_]+)["'`]/g), (m) => (m[1] ?? "").toUpperCase()))],
    // Code is never "reads only": a press of a popup's Yes (btnSPOP-OPTION1) saves, and a read of the code does not see it.
    writes: (await commitCalls(src)).length ? ("may write" as const) : ("unknown" as const),
    ...(description ? { description } : {}),
    ...(last ? { last } : {}),
  };
}

/** Folders the library does not enter, with those whose name starts with a dot: packages, and the runner's traces, which are `.saptest.json` files too. */
const SKIP_DIRS = new Set(["node_modules", "sap-results"]);

/**
 * The files of the library in `dir` and its subfolders, added to `found`. A linked folder is never entered, so the walk stays in `dir` and ends.
 * A subfolder that cannot be read goes to `bad`; `dir` itself throws, unless it is not there.
 */
async function walk(dir: string, bad: LibraryEntry[], found: { dir: string; d: Dirent }[] = [], sub = false): Promise<{ dir: string; d: Dirent }[]> {
  let items: Dirent[];
  try {
    items = await readdir(dir, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return found;
    if (!sub) throw e;
    bad.push({ kind: "folder", file: resolve(dir), name: basename(dir), actor: "unknown", transactions: [], error: (e as Error).message });
    return found;
  }
  const real = await fullPath(dir);
  for (const d of items) {
    if (d.name.startsWith(".")) continue;
    if (kindOf(d.name)) found.push({ dir, d });
    if (!d.isDirectory() || SKIP_DIRS.has(d.name) || kindOf(d.name)) continue;
    // Its real place too: a folder made a link since it was listed, or a Windows junction, leads elsewhere.
    const next = join(dir, d.name);
    if ((await fullPath(next)) === join(real, d.name)) await walk(next, bad, found, true);
  }
  return found;
}

const kindOf = (name: string) => (name.endsWith(FILE_SUFFIX) ? "recording" : name.endsWith(CODE_SUFFIX) ? "workflow" : undefined);

/**
 * The recordings and workflows in `dir` and its subfolders, newest first.
 * A link or anything but a regular file is listed as not read. Trace pages
 * of the recordings are written to `traces` (a folder of the state folder).
 */
export async function scanLibrary(dir: string, state: string, traces?: string): Promise<LibraryEntry[]> {
  const out: LibraryEntry[] = [];
  for (const { dir: at, d } of await walk(dir, out)) {
    const kind = kindOf(d.name);
    if (!kind) continue;
    if (!d.isFile()) {
      // Its own path, never where a link points.
      const error = d.isSymbolicLink() ? "a link: not read" : "not a regular file: not read";
      out.push({ kind, file: resolve(at, d.name), name: d.name, actor: "unknown", transactions: [], error });
      continue;
    }
    const file = await fullPath(join(at, d.name));
    const base: LibraryEntry = { kind, file, name: d.name, actor: "unknown", transactions: [] };
    try {
      const text = await readRegular(file);
      if (text === undefined) continue; // removed meanwhile
      if (kind === "recording") {
        // Parsed once, for the entry and its trace page.
        const t = parseTest(text);
        const e = await recordingEntry(file, t, state);
        if (traces) {
          const page = `${fileKey(file)}.html`;
          await atomicWrite(join(traces, page), await renderTraceHtml(t, { baseDir: dirname(file) }), 0o600);
          e.trace = page;
        }
        // SAP_MASK_FIELDS: the page hides the listed values (its trace page has learned them); the paths stay, commands use them.
        out.push({ ...masker().json(e), file: e.file });
      } else out.push(await workflowEntry(file, text, (await lstat(file)).mtime, state));
    } catch (e) {
      out.push({ ...base, error: (e as Error).message });
    }
  }
  return out.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "") || a.name.localeCompare(b.name));
}

/**
 * A path as one shell word: as it is when nothing in it needs quoting, else
 * quoted so that the shell runs nothing from it; undefined when it cannot be.
 *
 * On Windows the word must be safe in both cmd and PowerShell, as the page
 * cannot know where it is pasted. In double quotes when neither runs
 * anything there: no `%` (cmd expands %VAR% even in quotes), no `$`,
 * backtick or double quote (PowerShell). Else in single quotes, a literal in
 * PowerShell; cmd does not take ' as a quote, so only when nothing in the
 * path is special to cmd: no & | < > ^ % or double quote. Else undefined.
 */
export function shellArg(s: string, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform === "win32") {
    if (/[\x00-\x1f\x7f]/.test(s)) return undefined;
    if (/^[A-Za-z0-9_.:\\/-]+$/.test(s)) return s;
    // PowerShell also takes the typographic quotes as quotes.
    if (!/[$`%"“”„]/.test(s)) return `"${s}"`;
    if (!/[&|<>^%"]/.test(s)) return `'${s.replace(/['‘’‚‛]/g, "$&$&")}'`;
    return undefined;
  }
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Why an entry shows no command: its path cannot be quoted safely for both cmd and PowerShell. */
export const NO_COMMAND =
  "No command shown: cmd or PowerShell could run part of this path as a command (it has a %, or one of & | < > ^ with a $ or backtick). Rename the file or its folder to get one.";

/** The commands shown for an entry: how to run it, and (a recording) how to export it; none when its path cannot be quoted safely. */
export function commandsOf(e: LibraryEntry, platform: NodeJS.Platform = process.platform): { run: string; exports: string[]; accept?: string } | undefined {
  const f = shellArg(e.file, platform);
  if (f === undefined) return undefined;
  if (e.kind === "workflow") return { run: `sap-ui-automation test ${f}`, exports: [] };
  return { run: `sap-ui-automation replay ${f}`, exports: TARGET_NAMES.map((t) => `sap-ui-automation export ${f} --to ${t}`), ...(e.proposed?.length ? { accept: `sap-ui-automation checks ${f} --accept all` } : {}) };
}

const CSS = `:root{--bg:#fff;--fg:#1d1f23;--dim:#6a6f78;--line:#e3e5e8;--card:#f7f8fa;--acc:#2b6cb0;--ok:#1f7a3a;--warn:#a46500;--err:#c0262d}
@media (prefers-color-scheme:dark){:root{--bg:#15171a;--fg:#e4e6ea;--dim:#959ba5;--line:#2b2f35;--card:#1d2024;--acc:#78a9e6;--ok:#5cc27c;--warn:#e0a63a;--err:#f06b6f}}
*{box-sizing:border-box}body{margin:0;padding:16px;background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,sans-serif;max-width:1100px;margin-inline:auto}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:0;display:flex;gap:8px;align-items:center;flex-wrap:wrap}a{color:var(--acc)}
code{font:12px/1.4 ui-monospace,Menlo,Consolas,monospace;word-break:break-all}.dim{color:var(--dim)}
input[type=search]{font:inherit;width:100%;padding:6px 8px;margin:8px 0 4px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg)}
.entry{border:1px solid var(--line);border-radius:8px;padding:10px 12px;margin:10px 0}.entry.writes{border-left:4px solid var(--err)}.entry.bad{border-left:4px solid var(--warn)}
.meta{color:var(--dim);display:flex;flex-wrap:wrap;gap:2px 14px;margin:4px 0}
.badge{font-size:11px;padding:1px 6px;border-radius:9px;border:1px solid var(--line);color:var(--dim)}.b-write{color:var(--err);border-color:var(--err);font-weight:600}
.last{margin:4px 0}.pass{color:var(--ok);font-weight:600}.fail{color:var(--err);font-weight:600}.prep{color:var(--warn);font-weight:600}
.s-passed{color:var(--ok);border-color:var(--ok)}.s-failed,.s-drift{color:var(--err);border-color:var(--err)}.s-prepared{color:var(--warn);border-color:var(--warn)}
.filters{display:flex;gap:8px;align-items:center}.filters input{flex:1}select{font:inherit;padding:5px 6px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg)}
.cmd{display:flex;gap:6px;align-items:flex-start;margin:4px 0}.cmd code{flex:1;background:var(--card);border:1px solid var(--line);border-radius:4px;padding:3px 6px}
.copy{font:inherit;font-size:12px;cursor:pointer;background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:4px}
summary{cursor:pointer;color:var(--dim);margin-top:4px}.err{color:var(--warn)}`;

const JS = `document.addEventListener("click",function(e){var b=e.target.closest&&e.target.closest(".copy");if(!b)return;var t=b.previousElementSibling.textContent;function done(){b.textContent="Copied";setTimeout(function(){b.textContent="Copy"},1500)}if(navigator.clipboard)navigator.clipboard.writeText(t).then(done,function(){sel(b.previousElementSibling)});else sel(b.previousElementSibling)});
function sel(n){var r=document.createRange();r.selectNodeContents(n);var s=getSelection();s.removeAllRanges();s.addRange(r)}
var q=document.getElementById("q"),st=document.getElementById("st"),E=[].slice.call(document.querySelectorAll(".entry"));function f(){var v=q.value.toLowerCase().trim(),s=st.value;E.forEach(function(x){x.hidden=!!v&&x.textContent.toLowerCase().indexOf(v)<0||!!s&&x.getAttribute("data-status")!==s})}q&&q.addEventListener("input",f);st&&st.addEventListener("change",f);`;

const cmd = (c: string) => `<div class="cmd"><code>${esc(c)}</code><button type="button" class="copy">Copy</button></div>`;

/** The five statuses the page shows and filters by; a workflow run's incomplete or timeout is failed. */
export const STATUSES = ["passed", "prepared", "failed", "drift", "never"] as const;
export type LibraryStatus = (typeof STATUSES)[number];
const STATUS_TEXT: Record<LibraryStatus, string> = { passed: "passed", prepared: "prepared", failed: "failed", drift: "drift", never: "never run" };

export function statusOf(e: LibraryEntry): LibraryStatus {
  const s = e.last?.status;
  if (!s) return "never";
  return s === "passed" || s === "prepared" || s === "drift" ? s : "failed";
}

function lastHtml(e: LibraryEntry): string {
  const l = e.last;
  const what = e.kind === "workflow" ? `Last run${l?.via === "test" ? " (sap-ui-automation test)" : l?.via === "sap_workflow_run" ? " (sap_workflow_run)" : ""}` : "Last replay";
  if (!l) return `<div class="last dim">${what}: none yet</div>`;
  const cls = { passed: "pass", prepared: "prep", failed: "fail", drift: "fail", never: "" }[statusOf(e)];
  return `<div class="last">${what}: <span class="${cls}">${esc(l.status)}</span> ${esc(l.at)}${l.system ? ` on ${esc(l.system)}` : ""}${l.steps ? `, ${l.steps.passed} of ${l.steps.total} steps passed` : ""}${l.tests ? `, ${l.tests.passed} of ${l.tests.total} tests passed` : ""}${l.prepared ? `. Stopped before the write at step ${l.prepared}: once the person saves, replay --verify` : ""}${l.lastPass ? `. Last passed ${esc(l.lastPass)}` : ""}</div>`;
}

function entryHtml(e: LibraryEntry, linkDir: string, platform: NodeJS.Platform): string {
  if (e.error)
    return `<section class="entry bad"><h2>${esc(e.name)} <span class="badge">${e.kind}</span></h2><div class="err">Not listed: ${esc(e.error)}</div><div class="dim"><code>${esc(e.file)}</code></div></section>`;
  const where = [e.system, e.client ? `client ${e.client}` : ""].filter(Boolean).join(" ");
  const meta = [
    e.at ? `<span>${e.kind === "workflow" ? "saved" : "recorded"} ${esc(e.at)}</span>` : "",
    where ? `<span>${esc(where)}</span>` : "",
    e.transactions.length ? `<span>${esc(e.transactions.join(", "))}</span>` : "",
    e.surface ? `<span>${esc(e.surface)}</span>` : "",
    e.steps !== undefined ? `<span>${e.steps} step${e.steps === 1 ? "" : "s"}</span>` : "",
  ].filter(Boolean);
  // Who did the steps, not who started the recording: you or the agent can start either kind.
  const by = e.actor === "unknown" ? "made by: unknown" : e.actor === "agent" ? "made by an agent" : "made by a person";
  const writes =
    e.writes === "unknown"
      ? `<span class="badge" title="the code may save in ways the page cannot see: run it with SAP_WRITE=off first">writes: unknown</span>`
      : e.writes
        ? `<span class="badge b-write" title="${e.writes === "wrote" ? "a step wrote to SAP when recorded" : "a step may write to SAP"}">${e.writes === "wrote" ? "wrote" : "may write"}</span>`
        : `<span class="badge">reads only</span>`;
  const red = e.writes === "wrote" || e.writes === "may write";
  const c = commandsOf(e, platform);
  const trace = e.trace ? `<a href="${esc(`${linkDir}/${e.trace}`)}">Trace page</a>` : "";
  const status = statusOf(e);
  return `<section class="entry${red ? " writes" : ""}" data-status="${status}">
<h2>${esc(e.name)} <span class="badge s-${status}">${STATUS_TEXT[status]}</span> <span class="badge">${e.kind}</span> <span class="badge">${by}</span> ${writes}${e.incomplete ? ' <span class="badge">incomplete</span>' : ""}</h2>
${e.description ? `<div>${esc(e.description)}</div>` : ""}<div class="meta">${meta.join("")}</div>
${lastHtml(e)}${trace}
${e.proposed?.length ? `<details open><summary>${e.proposed.length} check${e.proposed.length === 1 ? "" : "s"} proposed, not added yet</summary><ol>${e.proposed.map((p) => `<li>${esc(p)}</li>`).join("")}</ol>${c?.accept ? cmd(c.accept) : ""}</details>` : ""}
${c ? `${cmd(c.run)}${c.exports.length ? `<details><summary>Export</summary>${c.exports.map(cmd).join("")}</details>` : ""}` : `<div class="err">${esc(NO_COMMAND)}</div>`}
<div class="dim"><code>${esc(e.file)}</code></div>
</section>`;
}

function statusSelect(entries: LibraryEntry[]): string {
  const listed = entries.filter((e) => !e.error);
  const n = (s: LibraryStatus) => listed.filter((e) => statusOf(e) === s).length;
  return `<select id="st" aria-label="status"><option value="">every status</option>${STATUSES.map((s) => `<option value="${s}">${STATUS_TEXT[s]} (${n(s)})</option>`).join("")}</select>`;
}

/** The library page. `linkDir`: the trace pages' folder, relative to the page. */
export function renderLibraryHtml(entries: LibraryEntry[], o: { dir: string; at: Date; linkDir: string; platform?: NodeJS.Platform }): string {
  const platform = o.platform ?? process.platform;
  const recordings = entries.filter((e) => e.kind === "recording" && !e.error).length;
  const workflows = entries.filter((e) => e.kind === "workflow" && !e.error).length;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>SAP recordings and workflows</title><style>${CSS}</style></head><body>
<h1>Recordings and workflows</h1>
<div class="dim"><code>${esc(o.dir)}</code>: ${recordings} recording${recordings === 1 ? "" : "s"}, ${workflows} workflow${workflows === 1 ? "" : "s"}. Written ${esc(o.at.toISOString())}; run <code>sap-ui-automation library</code> again to update it.</div>
${entries.length ? `<div class="filters"><input type="search" id="q" placeholder="Filter: name, system, transaction, person, agent ..." aria-label="filter">${statusSelect(entries)}</div>\n${entries.map((e) => entryHtml(e, o.linkDir, platform)).join("\n")}` : `<p>No recordings or workflows here yet. You or the agent can start a recording: <code>sap-ui-automation record start --person</code>, or <code>sap_record</code> from the agent. Or set SAP_RECORD_DIR.</p>`}
<script>${JS}</script></body></html>
`;
}

export interface LibraryOptions {
  env?: Record<string, string | undefined>;
  cwd?: string;
  /** The state folder; default stateHome(env). */
  state?: string;
  open?: (path: string) => void;
  out?: (s: string) => void;
  err?: (s: string) => void;
  now?: Date;
}

/**
 * Writes the library page of the recordings and workflows in `folder` to `<state>/library.html` (and their trace
 * pages to `<state>/library/`): the page `library` writes, and the one the side panel links after Stop.
 */
export async function writeLibrary(folder: string, stateDir: string, now: Date = new Date()): Promise<{ page: string; count: number }> {
  const state = privateDir(stateDir, process.platform);
  const traces = privateDir(join(state, "library"), process.platform);
  const entries = await scanLibrary(folder, state, traces);
  // Trace pages of recordings no longer there.
  const kept = new Set(entries.flatMap((e) => (e.trace ? [e.trace] : [])));
  for (const f of await readdir(traces, { withFileTypes: true }))
    if (f.isFile() && f.name.endsWith(".html") && !kept.has(f.name)) await rm(join(traces, f.name), { force: true });
  const page = join(state, "library.html");
  await atomicWrite(page, renderLibraryHtml(entries, { dir: folder, at: now, linkDir: relative(state, traces).split("\\").join("/") }), 0o600);
  return { page, count: entries.filter((e) => !e.error).length };
}

export async function libraryCommand(argv: string[], o: LibraryOptions = {}): Promise<number> {
  const env = o.env ?? process.env;
  const out = o.out ?? ((s: string) => console.log(s));
  const err = o.err ?? ((s: string) => console.error(s));
  let dir: string | undefined;
  let doOpen = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--open") doOpen = true;
    else if (a === "--dir") {
      dir = argv[++i];
      if (!dir) return err("--dir needs a folder."), 2;
    } else return err(`Unknown option ${a}.\n${LIBRARY_HELP}`), 2;
  }
  const folder = resolve(o.cwd ?? process.cwd(), dir ?? (env.SAP_RECORD_DIR || "sap-tests"));
  const { page, count: n } = await writeLibrary(folder, o.state ?? stateHome(env), o.now);
  out(page);
  if (!n) err(`No recordings or workflows in ${folder}. Pass --dir <folder> or set SAP_RECORD_DIR.`);
  if (doOpen) (o.open ?? openInBrowser)(page);
  return 0;
}
