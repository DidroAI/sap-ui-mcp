/**
 * What a run reports:
 *
 *   list   one line per test as it ends, then each failure with its error and trace
 *   junit  JUnit XML for CI servers: one suite per file, one case per test
 *   json   the whole result
 *   html   one self-contained page, linking to each test's trace page
 *
 * junit, json and html write a file (`outputFile`, default in outputDir).
 */
import { masker } from "../core/mask.js";
import { renderTraceHtml, type TraceFailure } from "../trace/html.js";
import { atomicWrite } from "../core/files.js";
import { realpathSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, posix, relative, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { parseTest } from "../record/format.js";
import { xml } from "../record/replay.js";
import type { ReporterName, ReporterOptions, ResolvedConfig } from "./config.js";
import type { RunResult, Status, TestResult } from "./run.js";

/**
 * Writes a trace's HTML page next to it and returns its path, or undefined when it cannot. `failure`: the test's error and drift, shown on the page.
 * @experimental
 */
export type TraceHtml = (tracePath: string, failure?: TraceFailure) => Promise<string | undefined>;

export interface ReportContext {
  /** Where `list` prints; default stdout. */
  print?: (line: string) => void;
  traceHtml?: TraceHtml;
}

/** @experimental */
export interface Reporter {
  onTestEnd?(r: TestResult): void;
  /** Returns the files it wrote. */
  onEnd(run: RunResult): Promise<string[]>;
}

const MARK: Record<Status, string> = { passed: "✓", flaky: "✓", failed: "✘", skipped: "-", prepared: "■" };
const secs = (ms: number) => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`);
const name = (r: TestResult) => [r.project && `[${r.project}]`, r.file, ...r.titlePath].filter(Boolean).join(" › ");

/**
 * What a report says of a PREPARED test in place of the guard's refusal, whose hand-over (leave without saving, /n) is
 * for an agent at the screen: here the screen stays for the person to save.
 */
export const preparedText = (t: Pick<TestResult, "prepared">): string => `PREPARED: writes are off, so the write was not sent; the session stays on its screen. Left to the person: ${t.prepared ?? "the write"}.`;

/** Was the test not run because a PREPARED test before it left its screen for the person (its chain's, or its session's)? */
const heldBack = (t: TestResult): boolean => t.status === "skipped" && / is PREPARED\b/.test(t.reason ?? "");

/** @experimental */
export function listLine(r: TestResult): string {
  return `  ${MARK[r.status]} ${name(r)}${r.status === "skipped" ? "" : ` (${secs(r.ms)})`}${r.status === "flaky" ? ` flaky, passed on retry ${r.attempts.length - 1}` : ""}${r.status === "prepared" ? ` PREPARED: stopped before a write (writes off); left to the person: ${r.prepared}` : ""}${r.reason ? ` (${r.reason})` : ""}${lockNote(r)}`;
}

/** What the lock said, when it says something worth a look: a repair it applied, actions it had not seen. */
function lockNote(r: TestResult): string {
  const l = r.lock;
  if (!l || r.status === "failed" || r.status === "prepared") return "";
  const said = [l.repairs.length && `${l.repairs.length} repair${l.repairs.length > 1 ? "s" : ""} from the lock`, l.written && l.unverified && `${l.unverified} unverified action${l.unverified > 1 ? "s" : ""} added to the lock`].filter(Boolean);
  return said.length ? ` [${said.join(", ")}]` : "";
}

/**
 * The drift a test failed on, in two lines: where, and the lock.
 * @experimental
 */
export function driftLines(r: TestResult): string[] {
  const d = r.drift;
  if (!d) return [];
  return [`drift: step ${d.step ? `"${d.step}"` : "(outside any sap.step)"}${d.ordinal > 1 ? ` (run ${d.ordinal})` : ""}, action ${d.actionIndex + 1} ${d.code} (${d.phase})`, `lock: ${d.lock}`];
}

const WINDOWS = process.platform === "win32";

/**
 * The line of the stack that is in the test's file, if any: where it failed, relative to `rootDir`, or the whole path
 * on another drive. `windows`: read the paths as Windows'.
 */
export function failedAt(r: TestResult, rootDir: string, windows = WINDOWS): string | undefined {
  const p = windows ? win32 : posix;
  const file = p.normalize(r.file);
  const whole = p.resolve(rootDir, file);
  // Windows' paths: either case, and "/" or "\".
  const same = windows ? (a: string, b: string) => a.toLowerCase() === b.toLowerCase() : (a: string, b: string) => a === b;
  for (const line of r.error?.stack?.split("\n") ?? []) {
    const place = placeOf(line, windows);
    if (!place) continue;
    const path = p.normalize(place.path);
    if (!same(path, whole) && !same(path.slice(-file.length - 1), p.sep + file)) continue;
    const rel = p.relative(rootDir, path);
    if (!rel.startsWith("..")) return rel + place.at;
    // The stack may name the file by its real path while rootDir goes through a link (macOS: /var -> /private/var)
    // or a short name (Windows: RUNNER~1); the native realpath resolves both.
    try {
      const real = p.relative(realpathSync.native(rootDir), path);
      return (real.startsWith("..") ? rel : real) + place.at;
    } catch {
      return rel + place.at;
    }
  }
  return undefined;
}

/**
 * "    at fn (file:///x/a.sap.ts:5:60)" or "    at /x/a.sap.ts:5:60" -> "/x/a.sap.ts:5:60". A file URL (Node names ES
 * modules by theirs) becomes a path, of Windows with `windows`: "file:///C:/my%20x/a.sap.ts?q" -> "C:\my x\a.sap.ts".
 */
export function stackPlace(line: string, windows = WINDOWS): string | undefined {
  const place = placeOf(line, windows);
  return place && place.path + place.at;
}

/** Cut with lastIndexOf, not one regex over the line: that is slow on a long line that does not end in a place. */
function placeOf(line: string, windows: boolean): { path: string; at: string } | undefined {
  const t = line.trim().replace(/\)$/, "");
  const place = t.slice(t.lastIndexOf("(") + 1).replace(/^at /, "");
  const at = /:\d+:\d+$/.exec(place);
  if (!at) return undefined;
  const path = place.slice(0, at.index);
  return { path: path.startsWith("file://") ? fromFileUrl(path, windows) : path, at: at[0] };
}

function fromFileUrl(href: string, windows: boolean): string {
  try {
    const url = new URL(href);
    url.search = "";
    url.hash = "";
    return fileURLToPath(url, { windows });
  } catch {
    // Not a path on this system ("file:///tmp/x" on Windows): as written.
    return href.slice("file://".length);
  }
}

/**
 * The failures, numbered, then the counts.
 * @experimental
 */
export function listSummary(run: RunResult): string {
  const out: string[] = [];
  // A PREPARED test is listed too: not a pass, and the person has a write to do on the screen it left.
  const failed = run.tests.filter((t) => t.status === "failed" || t.status === "prepared");
  failed.forEach((t, i) => {
    out.push("", `  ${i + 1}) ${name(t)}${t.status === "prepared" ? "  PREPARED (not passed)" : ""}`, "");
    out.push(...(t.status === "prepared" ? preparedText(t) : (t.error?.message ?? "failed")).split("\n").map((l) => `     ${l}`));
    const at = failedAt(t, run.config.rootDir);
    if (at) out.push(`     at ${at}`);
    for (const l of driftLines(t)) out.push(`     ${l}`);
    if (t.trace) out.push(`     trace: ${relative(process.cwd(), t.trace) || t.trace}`);
    if (t.errorContext) out.push(`     error context: ${relative(process.cwd(), t.errorContext) || t.errorContext}`);
  });
  const held = run.tests.filter(heldBack);
  if (held.length) out.push("", `  Not run after a PREPARED test, its screen left for the person: ${held.map(name).join("; ")}`);
  const s = run.stats;
  const counts = [s.passed && `${s.passed} passed`, s.failed && `${s.failed} failed`, s.prepared && `${s.prepared} prepared (not passed)`, s.flaky && `${s.flaky} flaky`, s.skipped && `${s.skipped} skipped`].filter(Boolean);
  out.push("", `  ${counts.join(", ") || "no tests"} (${secs(run.ms)})`);
  return out.join("\n");
}

/**
 * JUnit XML: one suite per file, one case per test (and project). A flaky test passes, with a note. A PREPARED test is
 * a failure, so CI never reads it as a pass; skipped, with the reason, when the run was asked to stop at the write.
 * @experimental
 */
export function junitReport(run: RunResult, untilWrite = run.ok && run.stats.prepared > 0): string {
  const files = [...new Set(run.tests.map((t) => t.file))];
  const suites = files.map((file) => {
    const tests = run.tests.filter((t) => t.file === file);
    const cases = tests.map((t) => {
      const head = `    <testcase name="${xml([t.project && `[${t.project}]`, ...t.titlePath].filter(Boolean).join(" › ") || t.title)}" classname="${xml(file)}" time="${(t.ms / 1000).toFixed(3)}"`;
      const said = [t.trace && `trace: ${t.trace}`, t.errorContext && `error context: ${t.errorContext}`, ...driftLines(t)].filter(Boolean).join("\n");
      const traceOut = said ? `<system-out>${xml(said)}</system-out>` : "";
      if (t.status === "skipped") return `${head}><skipped${t.reason ? ` message="${xml(t.reason)}"` : ""}/></testcase>`;
      if (t.status === "prepared") {
        const why = `PREPARED: stopped before a write (writes off), not sent. Left to the person: ${t.prepared ?? "the write"}`;
        return untilWrite ? `${head}><skipped message="${xml(why)}"/>${traceOut}</testcase>` : `${head}><failure type="prepared" message="${xml(why)}">${xml(preparedText(t))}</failure>${traceOut}</testcase>`;
      }
      if (t.status === "failed") return `${head}><failure message="${xml(t.error?.message.split("\n")[0] ?? "failed")}">${xml(t.error?.stack ?? t.error?.message ?? "")}</failure>${traceOut}</testcase>`;
      if (t.status === "flaky") return `${head}><system-out>${xml(`flaky: passed on retry ${t.attempts.length - 1}; first error: ${t.attempts[0]?.error?.message ?? ""}${t.trace ? `\ntrace: ${t.trace}` : ""}`)}</system-out></testcase>`;
      return traceOut ? `${head}>${traceOut}</testcase>` : `${head}/>`;
    });
    const n = (s: Status) => tests.filter((t) => t.status === s).length;
    const [fails, skips] = untilWrite ? [n("failed"), n("skipped") + n("prepared")] : [n("failed") + n("prepared"), n("skipped")];
    return `  <testsuite name="${xml(file)}" tests="${tests.length}" failures="${fails}" errors="0" skipped="${skips}" time="${(tests.reduce((a, t) => a + t.ms, 0) / 1000).toFixed(3)}">\n${cases.join("\n")}\n  </testsuite>`;
  });
  const total = run.tests.length;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="sap-ui-automation test" tests="${total}" failures="${run.stats.failed + (untilWrite ? 0 : run.stats.prepared)}" skipped="${run.stats.skipped + (untilWrite ? run.stats.prepared : 0)}" time="${(run.ms / 1000).toFixed(3)}">\n${suites.join("\n")}\n</testsuites>\n`;
}

/** @experimental */
export function jsonReport(run: RunResult): string {
  const { config, ...rest } = run;
  return `${JSON.stringify({ rootDir: config.rootDir, config: config.file, outputDir: config.outputDir, ...rest }, null, 2)}\n`;
}

const html = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The trace page of the trace viewer (src/trace/html.ts), written next to the trace as `<name>.saptest.html`; undefined when it cannot be made (the report then links the JSON). */
export const defaultTraceHtml: TraceHtml = async (tracePath, failure) => {
  try {
    const page = await renderTraceHtml(parseTest(await readFile(tracePath, "utf8")), { baseDir: dirname(tracePath), ...(failure ? { failure } : {}) });
    const out = tracePath.replace(/\.json$/i, ".html");
    // A link there is replaced, never written through (core/files.ts).
    await atomicWrite(out, page);
    return out;
  } catch {
    return undefined;
  }
};

/** What a test's trace page shows of its failure: the error and the drift, as plain text. */
export function traceFailure(t: TestResult): TraceFailure | undefined {
  if (!t.error || (t.status !== "failed" && t.status !== "prepared")) return undefined;
  return { status: t.status, text: [t.status === "prepared" ? preparedText(t) : t.error.message, ...driftLines(t)].join("\n"), ...(t.errorContext ? { errorContext: t.errorContext } : {}) };
}

/**
 * One page: counts, then a row per test with status, duration, error and trace link. `links` maps a trace to the page to link.
 * @experimental
 */
export function htmlReport(run: RunResult, at: string, links: Map<string, string>): string {
  const href = (p: string) => relative(dirname(at), p).split(sep).map(encodeURIComponent).join("/");
  const rows = run.tests.map((t) => {
    const link = t.trace ? (links.get(t.trace) ?? t.trace) : undefined;
    const error = t.error ? `<pre>${html([t.status === "prepared" ? preparedText(t) : t.error.message, ...driftLines(t)].join("\n"))}</pre>` : t.status === "flaky" ? `<pre class="flaky">${html(`passed on retry ${t.attempts.length - 1}; first: ${t.attempts[0]?.error?.message ?? ""}`)}</pre>` : t.reason ? `<div class="f">${html(t.reason)}</div>` : "";
    const ctx = t.errorContext ? ` <a href="${html(href(t.errorContext))}">error context</a>` : "";
    return `<tr class="${t.status}"><td class="st">${MARK[t.status]} ${t.status}</td><td><div class="t">${html(t.titlePath.join(" › ") || t.title)}</div><div class="f">${html([t.project && `[${t.project}]`, t.file].filter(Boolean).join(" "))}</div>${error}</td><td class="ms">${secs(t.ms)}</td><td>${link ? `<a href="${html(href(link))}">trace</a>` : ""}${ctx}</td></tr>`;
  });
  const s = run.stats;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SAP test report</title>
<style>
:root{--bg:#fff;--fg:#1d1d1f;--mute:#6e6e73;--line:#e5e5ea;--pass:#1a7f37;--fail:#cf222e;--flaky:#9a6700;--code:#f6f8fa}
@media (prefers-color-scheme: dark){:root{--bg:#161618;--fg:#f2f2f7;--mute:#a1a1a6;--line:#2c2c2e;--pass:#3fb950;--fail:#f85149;--flaky:#d29922;--code:#1f1f23}}
body{margin:0;padding:24px 16px;background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,sans-serif}
main{max-width:1100px;margin:0 auto}h1{font-size:20px;margin:0 0 4px}.sum{color:var(--mute);margin-bottom:16px}
table{width:100%;border-collapse:collapse}td{border-top:1px solid var(--line);padding:8px 6px;vertical-align:top}
.st{white-space:nowrap;font-weight:600}.passed .st{color:var(--pass)}.failed .st{color:var(--fail)}.flaky .st{color:var(--flaky)}.skipped .st{color:var(--mute)}.prepared .st{color:var(--flaky)}
.f,.ms{color:var(--mute)}.ms{white-space:nowrap;text-align:right}pre{background:var(--code);padding:8px;border-radius:6px;white-space:pre-wrap;overflow-wrap:anywhere;margin:6px 0 0}
a{color:inherit}
</style></head><body><main>
<h1>SAP test report</h1>
<div class="sum">${s.passed} passed · ${s.failed} failed${s.prepared ? ` · ${s.prepared} prepared` : ""} · ${s.flaky} flaky · ${s.skipped} skipped · ${secs(run.ms)} · ${html(run.startedAt)}</div>
<table><tbody>
${rows.join("\n")}
</tbody></table>
</main></body></html>
`;
}

const DEFAULT_FILE: Record<Exclude<ReporterName, "list">, string> = { junit: "junit.xml", json: "results.json", html: "index.html" };

/** A link at `path` is replaced, never written through (core/files.ts). */
async function write(path: string, text: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await atomicWrite(path, text);
  return path;
}

/**
 * The reporters a config names.
 * @experimental
 */
export function reporters(config: ResolvedConfig, ctx: ReportContext = {}): Reporter[] {
  const print = ctx.print ?? ((l: string) => console.log(l));
  // SAP_MASK_FIELDS: errors, captured outputs and screens quoted in a report hide the listed values (core/mask.ts).
  const masked = (run: RunResult): RunResult => (masker().on ? { ...run, tests: masker().json(run.tests) } : run);
  return config.reporter.map(([kind, opts]: [ReporterName, ReporterOptions]): Reporter => {
    if (kind === "list") return { onTestEnd: (r) => print(masker().text(listLine(r))), onEnd: async (run) => (print(listSummary(masked(run))), []) };
    const file = opts.outputFile ? (isAbsolute(opts.outputFile) ? opts.outputFile : join(config.rootDir, opts.outputFile)) : join(config.outputDir, DEFAULT_FILE[kind]);
    if (kind === "junit") return { onEnd: async (run) => [await write(file, junitReport(masked(run)))] };
    if (kind === "json") return { onEnd: async (run) => [await write(file, jsonReport(masked(run)))] };
    return {
      onEnd: async (all) => {
        const run = masked(all);
        const make = ctx.traceHtml ?? defaultTraceHtml;
        const links = new Map<string, string>();
        for (const t of run.tests) {
          if (!t.trace) continue;
          const page = await make(t.trace, traceFailure(t)).catch(() => undefined);
          if (page) links.set(t.trace, page);
        }
        return [await write(file, htmlReport(run, file, links))];
      },
    };
  });
}
