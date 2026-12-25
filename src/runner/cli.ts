/**
 *   sap-ui-automation test [files or filters] [--config f] [--project p] [--reporter list,junit] [--session s]
 *                           [--var name=value] [--grep re] [--retries n] [--trace mode] [--list] [--update-locks] [--until-write] [--debug]
 *   sap-ui-automation test --step <id> [next|skip|go|stop|retry]
 *
 * Exit code 0 when no test failed (flaky ones count as passed), 1 otherwise. A test
 * stopped before a write with writes off is PREPARED: exit code 1 unless --until-write.
 *
 * Test files and configs may be TypeScript. Bun loads it as is; Node strips
 * the types itself from 22.18 (and 23.6). An older Node 22 needs
 * --experimental-strip-types, so the command starts itself again with it.
 */
import { spawnSync } from "node:child_process";
import type { Surface } from "../core/types.js";
import { configFor, type ReporterName, type ResolvedConfig, TRACE_MODES, type TraceMode } from "./config.js";
import { reporters, type TraceHtml } from "./reporters.js";
import { collect, plan, runTests, selectFiles } from "./run.js";
import { testReceiptsDir, writeTestReceipts } from "../record/test-receipts.js";
import { readRegular } from "../core/files.js";
import type { Env } from "../cli/local.js";
import { DebugRun, debugHost, spawnHost, startCommand, stepCommand, terminalAsk } from "./debug.js";

export const TEST_HELP = `  sap-ui-automation test [files or filters] [--config f] [--project p] [--reporter list,junit,json,html] [--session s]
                         [--var name=value] [--grep re] [--retries n] [--trace always|on-failure|off] [--list] [--update-locks] [--until-write]
                                run *.sap.ts tests (sap.config.ts) on open sessions; exit code 1 on a failure.
                                --session: every test on that session (an id or number from sessions), over use.session.
                                A trace is kept for a run that failed (use.trace, --trace).
                                With writes off a test that reaches a write stops there, PREPARED: exit code 1, 0 with --until-write.
                                Passing runs write a lock beside the test, or in .workflows/ per workflow revision;
                                --update-locks compares nothing and adds this run's screens to the locks
                                --debug: pause before each action (the step, the guard's verdict, the screen) and at a failure.
                                In a terminal it asks; without one (an agent) the run waits in the background, one step per call:
  sap-ui-automation test --step <id> [next|skip|go|stop|retry]`;

const VALUE_FLAGS = new Set(["--config", "--project", "--reporter", "--grep", "--retries", "--var", "--trace", "--session", "--step", "--debug-host"]);
const BOOL_FLAGS = new Set(["--list", "--update-locks", "--until-write", "--debug"]);

export interface TestArgs {
  filters: string[];
  inputs?: Record<string, string>;
  config?: string;
  projects: string[];
  reporters: ReporterName[];
  grep?: RegExp;
  retries?: number;
  list: boolean;
  /** --update-locks: lock mode "write" for every test. */
  updateLocks: boolean;
  /** --until-write: a PREPARED test leaves the exit code 0. */
  untilWrite?: boolean;
  /** --trace: when traces are kept, over every use.trace. */
  trace?: TraceMode;
  /** --session: the session every test runs on, over every use.session. */
  session?: string;
  /** --debug: step through the run (debug.ts). */
  debug?: boolean;
  /** --step <id>: one step of a debug run waiting in the background; the filter after it is the choice. */
  step?: string;
  /** --debug-host <id>: the debug run in the background (started by test --debug without a terminal). */
  debugHost?: string;
}

export function parseTestArgs(argv: string[]): TestArgs {
  const out: TestArgs = { filters: [], projects: [], reporters: [], list: false, updateLocks: false };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i] as string;
    let v: string | undefined;
    if (!a.startsWith("--")) {
      out.filters.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    if (eq > 0) [a, v] = [a.slice(0, eq), a.slice(eq + 1)];
    if (BOOL_FLAGS.has(a)) {
      if (a === "--list") out.list = true;
      else if (a === "--until-write") out.untilWrite = true;
      else if (a === "--debug") out.debug = true;
      else out.updateLocks = true;
      continue;
    }
    if (!VALUE_FLAGS.has(a)) throw new Error(`Unknown option ${a}.\n${TEST_HELP}`);
    v ??= argv[++i];
    if (v === undefined) throw new Error(`${a} needs a value`);
    if (a === "--var") {
      const split = v.indexOf("=");
      if (split <= 0) throw new Error("--var needs name=value");
      out.inputs = { ...out.inputs, [v.slice(0, split)]: v.slice(split + 1) };
    } else if (a === "--step") out.step = v;
    else if (a === "--session") out.session = v;
    else if (a === "--debug-host") out.debugHost = v;
    else if (a === "--config") out.config = v;
    else if (a === "--project") out.projects.push(...v.split(",").filter(Boolean));
    else if (a === "--reporter") out.reporters.push(...(v.split(",").filter(Boolean) as ReporterName[]));
    else if (a === "--grep") out.grep = new RegExp(v);
    else if (a === "--trace") {
      if (!TRACE_MODES.includes(v as TraceMode)) throw new Error(`--trace takes ${TRACE_MODES.join(", ")}`);
      out.trace = v as TraceMode;
    }
    else if (a === "--retries") {
      out.retries = Number(v);
      if (!Number.isInteger(out.retries) || out.retries < 0) throw new Error("--retries needs a whole number");
    }
  }
  if (out.step !== undefined && out.filters.length > 1) throw new Error(`--step takes the run's id and one choice: next, skip, go, stop or retry.\n${TEST_HELP}`);
  if ((out.debug || out.debugHost) && (out.list || out.updateLocks)) throw new Error(`--debug runs tests step by step: it does not go with ${out.list ? "--list" : "--update-locks"}.`);
  return out;
}

/** Whether this runtime can import .ts files. */
function loadsTypeScript(): boolean {
  if ("Bun" in globalThis) return true;
  return Boolean((process.features as { typescript?: unknown }).typescript);
}

/** On a Node that cannot load .ts by default, runs this command again with type stripping on; else undefined. */
function rerunWithTypes(): number | undefined {
  if (loadsTypeScript() || process.env.SAP_TEST_STRIP_TYPES === "1") return undefined;
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 6)) return undefined; // .js tests still run
  const r = spawnSync(process.execPath, [...process.execArgv, "--experimental-strip-types", "--no-warnings", ...process.argv.slice(1)], {
    stdio: "inherit",
    env: { ...process.env, SAP_TEST_STRIP_TYPES: "1" },
  });
  return r.status ?? 1;
}

export interface TestCommandOptions {
  cwd?: string;
  print?: (line: string) => void;
  /** For the runner's own tests. */
  surfaces?: Surface[];
  traceHtml?: TraceHtml;
  /** The state folder: each test file's receipt goes to `<state>/tests/` (record/test-receipts.ts), for the library. None: no receipts. */
  state?: string;
  /** --debug: whether a person answers in a terminal; default: stdin and stdout are one. */
  tty?: boolean;
  /** --debug in a terminal: reads the answer at a pause (default: readline). */
  prompt?: (question: string) => Promise<string>;
  /** --debug without a terminal: starts the run in the background (default: this CLI again, detached). */
  debugStart?: (id: string, argv: string[]) => void | Promise<void>;
  /** Where a debug run's socket goes (SAP_CLI_STATE_DIR) and SAP_CLI_IDLE; default process.env. */
  env?: Env;
}

/** @experimental */
export async function testCommand(argv: string[], o: TestCommandOptions = {}): Promise<number> {
  const args = parseTestArgs(argv);
  const print = o.print ?? ((l: string) => console.log(l));
  const env = o.env ?? process.env;
  if (args.step !== undefined) return stepCommand(env, args.step, args.filters[0], print);
  // Without a terminal (an agent's shell): the run waits in the background, one step per call.
  if (args.debug && !(o.tty ?? (!!process.stdin.isTTY && !!process.stdout.isTTY))) {
    const rest = argv.filter((a) => a !== "--debug");
    return startCommand(env, rest, print, o.debugStart ?? ((id, a) => spawnHost(env, o.cwd ?? process.cwd(), id, a)));
  }
  if (!o.surfaces) {
    const code = rerunWithTypes();
    if (code !== undefined) return code;
  }
  // The run in the background: it listens first, so the agent's call hears of anything that stops it, its end too.
  if (args.debugHost !== undefined) {
    const host = await debugHost(args.debugHost, env);
    const printed: string[] = [];
    const out = (l: string) => (printed.push(l), print(l));
    const code = await runCommand(args, o, out, new DebugRun(host.ask)).catch((e: unknown) => (out(`The debug run failed: ${(e as Error).message}`), 1));
    await host.end(printed.join("\n"), code);
    return code;
  }
  const terminal = args.debug ? terminalAsk(print, o.prompt) : undefined;
  try {
    return await runCommand(args, o, print, terminal && new DebugRun(terminal.ask));
  } finally {
    terminal?.close();
  }
}

async function runCommand(args: TestArgs, o: TestCommandOptions, print: (l: string) => void, debug?: DebugRun): Promise<number> {
  let config: ResolvedConfig = await configFor(o.cwd ?? process.cwd(), args.config);
  if (args.reporters.length) config = { ...config, reporter: args.reporters.map((r) => [r, {}]) };
  // A debug run is no run to report or compare: the list only, no lock.
  if (debug) config = { ...config, reporter: [["list", {}]] };
  for (const [r] of config.reporter) if (!["list", "junit", "json", "html"].includes(r)) throw new Error(`Unknown reporter "${r}": use list, junit, json, html.`);

  if (args.list) {
    // The same files a run takes.
    const { tests, broken } = await collect(selectFiles(config, args.filters));
    const planned = plan(tests, config, { ...(args.grep ? { grep: args.grep } : {}), projects: args.projects });
    for (const p of planned) print(`  ${[p.project && `[${p.project.name}]`, p.file, ...p.titlePath].filter(Boolean).join(" › ")}${p.skip ? " (skipped)" : ""}`);
    for (const b of broken) print(`  cannot load ${b.file}: ${b.error.message}`);
    print(`Total: ${planned.length} test${planned.length === 1 ? "" : "s"}`);
    return broken.length ? 1 : 0;
  }

  const reps = reporters(config, { print, ...(o.traceHtml ? { traceHtml: o.traceHtml } : {}) });
  // A run of a part of each file (--grep, some projects) or one that compares nothing (--update-locks) gives no receipt; nor does one test.only narrowed (run.only) or a debug run.
  const partial = !!debug || !!args.grep || args.updateLocks || (args.projects.length > 0 && config.projects.some((p) => !args.projects.includes(p.name)));
  const sources = new Map<string, string>();
  if (o.state && !partial)
    for (const f of selectFiles(config, args.filters)) {
      const text = await readRegular(f).catch(() => undefined);
      if (text !== undefined) sources.set(f, text);
    }
  const run = await runTests({
    config,
    filters: args.filters,
    ...(args.inputs ? { inputs: args.inputs } : {}),
    projects: args.projects,
    ...(args.grep ? { grep: args.grep } : {}),
    ...(args.retries !== undefined ? { retries: args.retries } : {}),
    ...(args.updateLocks ? { lock: "write" as const } : debug ? { lock: "off" as const } : {}),
    ...(args.untilWrite ? { untilWrite: true } : {}),
    ...(args.trace || args.session !== undefined ? { clamp: { ...(args.trace ? { trace: args.trace } : {}), ...(args.session !== undefined ? { session: args.session } : {}) } } : {}),
    ...(o.surfaces ? { surfaces: o.surfaces } : {}),
    ...(debug ? { debug } : {}),
    onTestEnd: (r) => reps.forEach((x) => x.onTestEnd?.(r)),
  });
  if (!run.tests.length) {
    print("No tests found.");
    return 1;
  }
  for (const r of reps) for (const f of await r.onEnd(run)) print(`  report: ${f}`);
  if (debug?.skipped) print(`${debug.skipped} step${debug.skipped === 1 ? "" : "s"} skipped in debug: the run left ${debug.skipped === 1 ? "it" : "them"} out.`);
  if (o.state && !partial && !run.only)
    await writeTestReceipts(o.state, run, sources).catch((e: unknown) => print(`  The result could not be saved for the library in ${testReceiptsDir(o.state as string)}: ${(e as Error).message}`));
  return run.ok ? 0 : 1;
}
