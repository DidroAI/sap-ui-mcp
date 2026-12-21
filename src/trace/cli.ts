/**
 *   sap-ui-automation show-trace <file.saptest.json> [--out file.html] [--open]
 *
 * Writes the trace page next to the file (`<name>.html`) or where --out
 * says, prints its path, and with --open shows it in the default browser.
 * A link at that path is refused, never written through: a shared trace
 * folder can hold one that points at another file of the person.
 */
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, resolve, win32 } from "node:path";
import { atomicWrite, isLink } from "../core/files.js";
import { maskTest, parseTest } from "../record/format.js";
import { renderTraceHtml } from "./html.js";
import { formatMs, screenLabel, stepCode, traceSummary } from "./summary.js";

export const TRACE_HELP = `  sap-ui-automation show-trace <file> [--out <file.html>] [--open]
                                write a recorded test or trace as one HTML page (steps, timings, screens, screenshots)
  sap-ui-automation trace summary|steps|step <n> <file> [--json]
                                read a trace as text: its summary, one line per step, or one step with its screen`;

/** The page's path for a test file: `x.saptest.json` -> `x.html`. */
export const htmlPathFor = (file: string): string => `${file.replace(/\.saptest\.json$|\.json$/i, "")}.html`;

/**
 * The command that opens a file with its default program. On Windows it is
 * explorer.exe, run without cmd: a path with & or ^ in it stays one path.
 */
export function openCommand(path: string, platform: NodeJS.Platform = process.platform): [string, string[]] {
  if (platform === "darwin") return ["open", [path]];
  if (platform === "win32") return ["explorer.exe", [win32.resolve(path)]];
  return ["xdg-open", [path]];
}

/** Opens a file in the default browser, without waiting for it. */
export function openInBrowser(path: string, platform: NodeJS.Platform = process.platform): void {
  const [cmd, args] = openCommand(path, platform);
  const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", (e) => console.error(`Could not open a browser (${e.message}); open ${path} yourself.`));
  child.unref();
}

export async function showTraceCommand(argv: string[], open: (path: string) => void = openInBrowser): Promise<number> {
  let out: string | undefined;
  let doOpen = false;
  const files: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--out") {
      out = argv[++i];
      if (!out) return console.error("--out needs a file name."), 2;
    } else if (a === "--open") doOpen = true;
    else if (a.startsWith("--")) return console.error(`Unknown option ${a}.\n${TRACE_HELP}`), 2;
    else files.push(a);
  }
  const file = files[0];
  if (!file || files.length > 1) return console.error(`Give one test or trace file.\n${TRACE_HELP}`), 2;
  let html: string;
  try {
    const test = parseTest(await readFile(file, "utf8"));
    html = await renderTraceHtml(test, { baseDir: dirname(resolve(file)) });
  } catch (e) {
    console.error(`${file}: ${(e as Error).message}`);
    return 1;
  }
  const path = resolve(out ?? htmlPathFor(file));
  if (await isLink(path)) {
    console.error(`${path} is a link: show-trace does not write through links. Pass --out <file.html>.`);
    return 1;
  }
  try {
    // A new file renamed over the path: a link made meanwhile is replaced, not followed.
    await atomicWrite(path, html);
  } catch (e) {
    console.error(`Could not write ${path}: ${(e as Error).message}. Pass --out <file.html>.`);
    return 1;
  }
  console.log(path);
  if (doOpen) open(path);
  return 0;
}

/**
 *   sap-ui-automation trace summary <file> [--json]    name, steps, time, the slowest steps
 *   sap-ui-automation trace steps <file> [--json]      one line per step: SDK line, time, where it led, status bar
 *   sap-ui-automation trace step <n> <file> [--json]   one step: action, screens, status bar, checks, the screen after it
 *
 * For an agent that reads a trace step by step instead of the whole file. Reads the file only.
 */
export async function traceCommand(argv: string[], out: (s: string) => void = console.log, err: (s: string) => void = console.error): Promise<number> {
  const json = argv.includes("--json");
  const [sub, ...rest] = argv.filter((a) => a !== "--json");
  const usage = `Use: sap-ui-automation trace summary|steps|step <n> <file> [--json]`;
  if (sub !== "summary" && sub !== "steps" && sub !== "step") return err(`Give summary, steps or step <n>. ${usage}`), 2;
  const n = sub === "step" ? Number(rest.shift()) : undefined;
  if (sub === "step" && (!Number.isInteger(n) || (n as number) < 1)) return err(`step needs a step number from 1. ${usage}`), 2;
  const file = rest[0];
  if (!file || rest.length > 1 || file.startsWith("--")) return err(`Give one trace file. ${usage}`), 2;
  let test;
  try {
    // SAP_MASK_FIELDS: a trace written before the list is read without its values too (core/mask.ts).
    test = maskTest(parseTest(await readFile(file, "utf8")));
  } catch (e) {
    return err(`${file}: ${(e as Error).message}`), 1;
  }
  const status = (s: { type?: string | undefined; text: string } | undefined) => (s ? `${s.type ?? ""} ${s.text}`.trim() : undefined);
  if (sub === "summary") {
    const sum = traceSummary(test);
    if (json) return out(JSON.stringify(sum, null, 2)), 0;
    const slow = sum.slowest.map((t) => `${t.step}. ${t.action} ${formatMs(t.ms ?? 0)}`).join("; ");
    out(`${sum.name}: ${sum.steps} step${sum.steps === 1 ? "" : "s"}${sum.timed ? `, ${formatMs(sum.totalMs)} in steps` : ""}${sum.wallMs !== undefined ? `, ${formatMs(sum.wallMs)} overall` : ""}`);
    if (slow) out(`slowest: ${slow}`);
    return 0;
  }
  const lineOf = (i: number) => {
    const s = test.steps[i] as (typeof test.steps)[number];
    return { step: i + 1, code: stepCode(s) ?? "(check)", ms: typeof s.ms === "number" ? s.ms : null, ...(screenLabel(s.after) ? { after: screenLabel(s.after) } : {}), ...(status(s.after?.status) ? { status: status(s.after?.status) } : {}) };
  };
  if (sub === "steps") {
    const lines = test.steps.map((_, i) => lineOf(i));
    if (json) return out(JSON.stringify(lines, null, 2)), 0;
    for (const l of lines) out(`${l.step}. ${l.code}${l.ms !== null ? `  ${formatMs(l.ms)}` : ""}${l.after ? `  -> ${l.after}` : ""}${l.status ? `  [${l.status}]` : ""}`);
    return 0;
  }
  const i = (n as number) - 1;
  const s = test.steps[i];
  if (!s) return err(`${file} has ${test.steps.length} steps: give a step from 1 to ${test.steps.length}.`), 1;
  const checks = [...(s.expect ?? []).map((c) => `expect ${c.check}${c.id ? ` ${c.label ?? c.id}` : ""} ${c.op} "${c.value}"`), ...(s.capture ?? []).map((c) => `capture \${${c.var}} from ${c.from}`)];
  const one = { ...lineOf(i), ...(s.action ? { action: s.action } : {}), ...(screenLabel(s.on) ? { on: screenLabel(s.on) } : {}), ...(s.risk ? { risk: s.risk } : {}), ...(checks.length ? { checks } : {}), ...(s.note ? { note: s.note } : {}), ...(s.screen ? { screen: s.screen } : {}) };
  if (json) return out(JSON.stringify(one, null, 2)), 0;
  out(`Step ${one.step}: ${one.code}${one.ms !== null ? `  (${formatMs(one.ms)})` : ""}`);
  if (one.risk) out(`risk: ${one.risk}`);
  if (one.on) out(`on: ${one.on}`);
  if (one.after) out(`after: ${one.after}`);
  if (one.status) out(`status bar: ${one.status}`);
  if (one.note) out(`note: ${one.note}`);
  for (const c of checks) out(c);
  if (one.screen) out(`\nScreen after the step:\n${one.screen}`);
  return 0;
}
