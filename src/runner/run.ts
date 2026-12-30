/**
 * Runs the tests: finds the files, imports them (which declares the tests),
 * then runs each test once per project, one after the other.
 *
 * Each run of a test gets its own `sap` from `connect()`, with a trace in
 * `<outputDir>/<test>/`, and lets it go after (the SAP session stays open).
 * A failing test runs again up to `retries` times; one that then passes is
 * flaky. A test that runs past its timeout fails, but the SAP action in
 * progress cannot be aborted: it may still finish in SAP, so the afterEach
 * hooks are skipped (they would act while it runs) and the next test may
 * find SAP still busy.
 *
 * The tests of a `test.describe.serial` are a chain (SAP-46): values go from one to the next, the rest is not run after
 * one that failed or is PREPARED, and once one may have written none of them is run again.
 *
 * A test the guard stops at a write the server knows, with writes off, is
 * PREPARED (SAP-224): not passed, not retried, and the run is not ok unless
 * it was asked to stop at the write (`untilWrite`, `--until-write`). Its
 * screen is the person's: its afterEach hooks are not run, and no later test
 * that may use its session is run either (their reset, or their first action,
 * would drop the input), as a replay of several files stops there. Not with
 * `untilWrite`: each test is asked to stop at its write, nobody saves (CI),
 * so the later tests run, and their reset drops the input.
 */
import { readdirSync } from "node:fs";
import { mkdir, readdir, readFile, rm, rmdir } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { workflowOf, validateInputs, workflowRevision, workflowRevisionPath } from "./workflow.js";
import { loadTestFilesAsModules } from "../sdk/esm.js";
import type { SessionInfo, Surface } from "../core/types.js";
import { parseTest, slug } from "../screen/format.js";
import { clearErrorContext, ERROR_CONTEXT, testContextPath, testFailureContext, writeErrorContext } from "./error-context.js";
import { failedAt } from "./reporters.js";
import { lockPathFor, type writeLockEntry } from "../sdk/lock.js";
import { connect, type ConnectOptions, type DebugHook, type Sap, withDebugger, withLedgerSecrets, withReset } from "../sdk/session.js";
import type { DriftInfo, LockMode, VerifySummary } from "../sdk/verify.js";
import { beginFile, chainOf, endFile, isSkip, registry, type Suite, suitesOf, type TestCase, type TestInfo, titlePath } from "../sdk/collect.js";
import { explainTypeScriptLoad, type ProjectConfig, type ResolvedConfig, type UseOptions } from "./config.js";
import { withTestRegistry } from "../sdk/turn.js";

/** @experimental */
export type Status = "passed" | "failed" | "skipped" | "flaky" | "prepared";

export interface RunError {
  name?: string;
  message: string;
  stack?: string;
  /** A failed check: what was expected and what was there (sdk/expect.ts ExpectError). */
  parts?: { expected: string; actual: string };
}

/** @experimental */
export interface Attempt {
  /** Named workflow results from a passing attempt. */
  outputs?: Record<string, string>;
  status: "passed" | "failed" | "skipped" | "prepared";
  /** PREPARED: what the person does, `press "Save" (key 11)` (sdk Refused.prepared). */
  prepared?: string;
  ms: number;
  error?: RunError;
  /** The `.saptest.json` this run wrote. */
  trace?: string;
  /** The drift it failed on, when that is why (sdk/verify.ts). */
  drift?: DriftInfo;
  /** What the lock said about this run, when one was used. */
  lock?: LockReport;
  /** Why this run must not be run again, when it failed: it sent an action that may write, or timed out while SAP had one. */
  noRetry?: string;
  /** The first action it sent that may have written to SAP, passed or not (Sap.mayHaveWritten). */
  wrote?: string;
  /** SAP_WRITE of its session, when it connected one. */
  write?: string;
  /** PREPARED with afterEach hooks: they were not run, as the screen is left for the person. */
  afterEachNotRun?: true;
}

/**
 * The lock's part of a test result.
 * @experimental
 */
export interface LockReport {
  file: string;
  key: string;
  mode: LockMode;
  verified: number;
  unverified: number;
  written: boolean;
  /** Repairs applied: saved in the lock earlier, or none (the runner has no fallback). */
  repairs: VerifySummary["repairs"];
  notes: string[];
}

/** @experimental */
export interface TestResult {
  /** Named workflow results from the successful final attempt; in a chain, the values it gave the tests after it. */
  outputs?: Record<string, string>;
  title: string;
  titlePath: string[];
  /** Relative to the config's directory. */
  file: string;
  project: string | undefined;
  status: Status;
  /**
   * Why a test was skipped: what stopped its chain, or the PREPARED test whose screen it would have left. On a PREPARED
   * test: what was not run after it (its afterEach hooks).
   */
  reason?: string;
  /** The title path of its chain (test.describe.serial), when it is in one. */
  chain?: string[];
  /** PREPARED: what the person does (Attempt.prepared). */
  prepared?: string;
  /** All runs together. */
  ms: number;
  attempts: Attempt[];
  /** The last run's error and trace. `name`: the error's class (Refused, Drift, ExpectError, TimeoutError, ...). */
  error?: RunError;
  trace?: string;
  /** A failed test: its error-context.md (error-context.ts), for an agent to fix it from. */
  errorContext?: string;
  /** The last run's drift and lock. */
  drift?: DriftInfo;
  lock?: LockReport;
}

/** @experimental */
export interface RunResult {
  config: ResolvedConfig;
  tests: TestResult[];
  stats: Record<Status, number>;
  ms: number;
  /** test.only or describe.only left tests out: the run says nothing about them. */
  only?: boolean;
  startedAt: string;
  /** No test failed (flaky ones passed in the end), and none is PREPARED unless `untilWrite`. */
  ok: boolean;
}

/** @experimental */
export interface RunOptions {
  config: ResolvedConfig;
  /** Test files to run; default every file under testDir that testMatch takes. */
  files?: string[];
  /** Keeps only files whose path (relative to the config's directory) contains one of these, or matches it as a regular expression. */
  filters?: string[];
  inputs?: Record<string, string>;
  /** Require every declared test to be considered for workflow verification. */
  forbidOnly?: boolean;
  /** Keeps only tests whose title path (joined with spaces) matches. */
  grep?: RegExp;
  /** Project names to run; default all. */
  projects?: string[];
  retries?: number;
  /**
   * A PREPARED test (stopped before a write with writes off) leaves the run ok: it was asked to stop there. Its session
   * is not held for the person either: the later tests run, and their reset drops its input (CI, where nobody saves).
   */
  untilWrite?: boolean;
  /** Surfaces to connect over instead of the real ones (tests of the runner). */
  surfaces?: Surface[];
  /**
   * Options no test, describe or project may change: they are applied over every `use`. For code an
   * agent wrote (mcp/code-tools.ts): the session and the write policy are the server's.
   */
  clamp?: UseOptions;
  /** The lock mode over every `use.lock` ("write" for `--update-locks`). */
  lock?: LockMode;
  /** The lock file of a test file; default next to it (sdk/lock.ts `lockPathFor`). */
  lockFile?: (testFile: string) => string;
  /** The isolated MCP host terminates the worker on an expired test or teardown. */
  onTimeout?: (reason: string) => void;
  writeLockEntry?: typeof writeLockEntry;
  onTestEnd?: (result: TestResult) => void;
  /** `test --debug` (debug.ts): each test's session pauses at its steps; no retries, no timeout. After a stop the tests left are not run. */
  debug?: RunDebug;
}

/** What the runner needs of a debug run (debug.ts DebugRun). */
export interface RunDebug {
  /** `vars`: the test's --var values; no pause shows the secret-named ones. */
  hook(title: string, vars?: Record<string, string>): DebugHook;
  readonly stopped: boolean;
}

/** A test to run: a declared test in one project. */
export interface Planned {
  test: TestCase;
  project: ProjectConfig | undefined;
  title: string;
  titlePath: string[];
  file: string;
  skip: boolean;
}

const SKIP_DIRS = new Set(["node_modules", ".git"]);

/**
 * Every file under `dir` that one of `match` takes (on its path relative to `dir`, with /).
 * @experimental
 */
export function findTestFiles(dir: string, match: RegExp[], skipDirs: string[] = []): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".") && !skipDirs.includes(p)) walk(p);
      } else if (match.some((m) => m.test(relative(dir, p).split(sep).join("/")))) out.push(p);
    }
  };
  walk(dir);
  return out;
}

/**
 * What each module URL declared when it was first imported. A module runs once per
 * process: importing the file again (a second run from the API) declares
 * nothing, so its tests come from here.
 */
const declared = new Map<string, TestCase[]>();

export function collect(files: string[]) {
  return withTestRegistry("collect tests", () => collectFiles(files));
}

/** Imports test files and returns what they declared. A file that fails to load is a failed test of its own. */
async function collectFiles(files: string[]): Promise<{ tests: TestCase[]; broken: { file: string; error: Error }[] }> {
  loadTestFilesAsModules();
  const r = registry();
  const tests: TestCase[] = [];
  const broken: { file: string; error: Error }[] = [];
  for (const file of files) {
    r.tests = [];
    beginFile(file);
    try {
      const source = await readFile(file, "utf8");
      const spec = workflowOf(source);
      const workflow = spec && { spec, lock: workflowRevisionPath(file, source) + ".sap.lock.json" };
      const url = pathToFileURL(file);
      // An edited workflow must execute the source that owns its inputs and lock.
      if (spec) url.searchParams.set("sap-revision", workflowRevision(source));
      // Bun drops the query on file URLs but honors it on absolute path specifiers.
      const moduleId = spec && "Bun" in globalThis ? file + url.search : url.href;
      await import(moduleId);
      if (r.tests.length || !declared.has(moduleId)) declared.set(moduleId, r.tests);
      for (const test of declared.get(moduleId) ?? []) tests.push(workflow ? { ...test, workflow } : test);
    } catch (e) {
      broken.push({ file, error: explainTypeScriptLoad(e) as Error });
    } finally {
      endFile();
    }
  }
  r.tests = [];
  return { tests, broken };
}

const isOnly = (t: TestCase): boolean => t.mode === "only" || suitesOf(t).some((s) => s.mode === "only");

/** The tests to run in order, after only, skip, grep and projects. */
export function plan(tests: TestCase[], config: ResolvedConfig, o: Pick<RunOptions, "grep" | "projects" | "forbidOnly"> = {}): Planned[] {
  const only = tests.some(isOnly);
  if (only && o.forbidOnly) throw new Error("Remove test.only and test.describe.only before running a saved workflow so all its tests run.");
  const kept = tests.filter((t) => !only || isOnly(t));
  let projects: (ProjectConfig | undefined)[] = config.projects.length ? config.projects : [undefined];
  if (o.projects?.length) {
    const missing = o.projects.filter((p) => !config.projects.some((c) => c.name === p));
    if (missing.length) throw new Error(`No project ${missing.join(", ")}. Projects: ${config.projects.map((p) => p.name).join(", ") || "none"}.`);
    projects = config.projects.filter((p) => o.projects?.includes(p.name));
  }
  const out: Planned[] = [];
  for (const project of projects)
    for (const test of kept) {
      const path = titlePath(test);
      if (o.grep && !o.grep.test(path.join(" "))) continue;
      const skip = test.mode === "skip" || suitesOf(test).some((s) => s.mode === "skip");
      out.push({ test, project, title: path.join(" › "), titlePath: path, file: relative(config.rootDir, test.file).split(sep).join("/"), skip });
    }
  return out;
}

/** Waits for `p` until `ms`; the limit can be changed while it waits. */
class Deadline {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private fire: (() => void) | undefined;
  private start = Date.now();
  readonly expired: Promise<never>;
  constructor(public ms: number) {
    this.expired = new Promise<never>((_, reject) => (this.fire = () => reject(new TimeoutSignal(this.ms))));
    this.expired.catch(() => {});
    this.reset(ms);
  }
  reset(ms: number): void {
    this.ms = ms;
    clearTimeout(this.timer);
    if (ms > 0) this.timer = setTimeout(() => this.fire?.(), Math.max(0, this.start + ms - Date.now()));
  }
  stop(): void {
    clearTimeout(this.timer);
  }
}

class TimeoutSignal extends Error {
  constructor(ms: number) {
    super(`Test timeout of ${ms} ms exceeded. The SAP action in progress cannot be aborted and may still finish in SAP; the afterEach hooks were skipped and the session was let go.`);
    this.name = "TimeoutError";
  }
}

const errorOf = (e: unknown): RunError => (e instanceof Error ? { ...(e.name && e.name !== "Error" ? { name: e.name } : {}), message: e.message, ...(e.stack ? { stack: e.stack.replace(/\?sap-revision=[0-9a-f]{64}(?=:\d+)/g, "") } : {}), ...(e.name === "ExpectError" && (e as RunError).parts ? { parts: (e as RunError).parts } : {}) } : { message: String(e) });

/**
 * Does this test or hook function ask for the `sap` fixture? Read from its
 * parameter list, as Playwright does: `async ({ sap }) =>` does, `async ({ info }) =>`
 * and `async () =>` do not. Anything else (a parameter used as a whole) counts as asking.
 * A test that does not ask never connects, so it runs with no SAP session open.
 */
export function wantsSap(fn: unknown): boolean {
  if (typeof fn !== "function") return false;
  const src = Function.prototype.toString.call(fn);
  const single = /^(?:async\s+)?([\w$]+)\s*=>/.exec(src);
  if (single) return true;
  const head = /^(?:async\s*)?(?:function\s*\*?\s*[\w$]*\s*)?\(/.exec(src);
  if (!head) return true;
  const open = head[0].length - 1;
  const list = src.slice(open + 1, closing(src, open)).trim();
  if (!list) return false;
  if (!list.startsWith("{")) return true;
  // The first parameter's own keys, at the top level of its pattern: `{ info: { sap }, x }` does not ask.
  const body = list.slice(1, closing(list, 0));
  return topLevel(body).some((entry) => {
    const e = entry.trim();
    if (e.startsWith("...")) return true;
    const key = /^(?:([\w$]+)|"([^"]*)"|'([^']*)')\s*(?:[:=]|$)/.exec(e);
    return key ? (key[1] ?? key[2] ?? key[3]) === "sap" : e !== "";
  });
}

/** Where the string or comment at `at` ends, or `at` when none starts there. */
function skipped(src: string, at: number): number {
  const c = src[at];
  if (c === "/" && src[at + 1] === "/") return (src.indexOf("\n", at) + 1 || src.length + 1) - 1;
  if (c === "/" && src[at + 1] === "*") return (src.indexOf("*/", at + 2) + 2 || src.length + 1) - 1;
  if (c !== '"' && c !== "'" && c !== "`") return at;
  for (let i = at + 1; i < src.length; i++) {
    if (src[i] === "\\") i++;
    else if (src[i] === c) return i;
  }
  return src.length;
}

/** Where the bracket at `at` closes, past strings and comments; the end of the text when it never does. */
function closing(src: string, at: number): number {
  let depth = 0;
  for (let i = at; i < src.length; i++) {
    i = skipped(src, i);
    const c = src[i] ?? "";
    if ("({[".includes(c)) depth++;
    else if (")}]".includes(c) && --depth === 0) return i;
  }
  return src.length;
}

/** The text split at its top-level commas. */
function topLevel(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    i = skipped(text, i);
    const c = text[i] ?? "";
    if ("({[".includes(c)) i = closing(text, i);
    else if (c === ",") {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  out.push(text.slice(from));
  return out;
}

/** Stands in for `sap` in a test that did not ask for it. */
const NO_SAP = new Proxy({} as Sap, {
  get(_, k) {
    if (k === "then") return undefined;
    throw new Error('This test does not take the "sap" fixture: name it in the test\'s parameters, e.g. test("...", async ({ sap }) => ...).');
  },
});

/** A drift, as its own class or a copy of it from another load of the SDK. */
const driftOf = (e: unknown): DriftInfo | undefined =>
  e instanceof Error && e.name === "Drift" && typeof (e as { toJSON?: unknown }).toJSON === "function" ? ((e as unknown as { toJSON(): DriftInfo }).toJSON()) : undefined;

/**
 * The test's entry in its lock: its title path, after its project.
 * @experimental
 */
export const lockKey = (p: Pick<Planned, "title" | "project">): string => (p.project ? `[${p.project.name}] ${p.title}` : p.title);

interface Locking {
  onTimeout?: ((reason: string) => void) | undefined;
  writeEntry?: typeof writeLockEntry | undefined;
  mode?: LockMode | undefined;
  file?: ((testFile: string) => string) | undefined;
}

/** A chain (test.describe.serial) as it runs in one project. */
interface Chain {
  suite: Suite;
  project: ProjectConfig | undefined;
  titlePath: string[];
  /** What its tests gave with output() so far. */
  values: Record<string, string>;
  /** The first action of any of its tests that may have written, and who sent it: no test of the chain is retried after. */
  wrote?: string;
  /** What stopped it: the tests after are not run. */
  stopped?: string;
  /** Its first test as declared: no test of the chain comes before it to give it a value. */
  first?: TestCase | undefined;
}

/** The options of `use` that go to connect. */
const PASSED = ["surface", "system", "session", "write", "allowTcodes", "blockTcodes"] as const satisfies readonly (keyof UseOptions & keyof ConnectOptions)[];

/** The options a planned test runs with: the config's, its project's, its suites', its own, then the clamp. */
const useOf = (p: Planned, config: ResolvedConfig, clamp: UseOptions = {}): UseOptions => Object.assign({}, config.use, p.project?.use, ...suitesOf(p.test).map((s) => s.use), p.test.details.use, clamp);

/** Does the test, or a hook of its suites, take `sap`? One that does not never connects: it runs with no SAP session open. */
const takesSap = (p: Planned): boolean => [p.test.fn, ...suitesOf(p.test).flatMap((s) => [...s.beforeEach, ...s.afterEach])].some(wantsSap);

/** A PREPARED test's session, left for the person: no later test that may use it is run. */
interface Held {
  title: string;
  /** The session it connected to; unknown: every later test that takes sap may use it. */
  info?: SessionInfo | undefined;
}

/**
 * May a later test land on the session a PREPARED test left? Yes unless its `use` rules that session out (another
 * surface, system or client), as connect() picks it; a session named by reference may be the same one.
 */
function mayUse(use: UseOptions, held: Held): boolean {
  const info = held.info;
  if (!info) return true;
  if (use.surface && !([] as string[]).concat(use.surface).includes(info.surface)) return false;
  const [sys, cl] = (use.system ?? "").toUpperCase().split("/");
  if (sys && (info.system ?? "").toUpperCase() !== sys) return false;
  return !cl || (info.client ?? "") === cl;
}

/** The reason of a test not run because a PREPARED test before it left its screen for the person. */
const heldReason = (title: string): string => `not run: "${title}" is PREPARED and its screen is left for the person`;

/**
 * One run of one test: connect (when the test asks for sap), beforeEach, the test, afterEach, close. `seen`: told the
 * session it connected to. `hold`: a PREPARED test's screen is left for the person (no afterEach).
 */
async function attempt(p: Planned, retry: number, slugDir: string, config: ResolvedConfig, surfaces: Surface[] | undefined, clamp: UseOptions = {}, locking: Locking = {}, values: Record<string, string> = {}, chain?: Chain, seen?: (info: SessionInfo) => void, hold = true, debug?: RunDebug): Promise<Attempt> {
  const outputs = new Map<string, string>();
  const output = (name: string, value: string): void => {
    if ((p.test.workflow || !chain) && !Object.hasOwn(p.test.workflow?.spec.outputs ?? {}, name)) throw new Error(`Unknown workflow output "${name}". Declare its name and description in workflow.outputs.`);
    if (typeof value !== "string") throw new Error(`Workflow output "${name}" must be a string. Read the displayed field value before returning it.`);
    if (outputs.has(name)) throw new Error(`Duplicate workflow output "${name}". Emit each output once.`);
    outputs.set(name, value);
  };
  const input = (name: string): string => {
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    // Said as a condition: the name may be one no test gives (a typo).
    if (value === undefined)
      throw new Error(`Missing input "${name}".${chain && chain.first !== p.test ? ` If an earlier test of this chain gives it with output("${name}", value), run the whole chain; else give it with --var ${name}=<value>.` : ""}`);
    return value;
  };
  const suites = suitesOf(p.test);
  const use = useOf(p, config, clamp);
  // A debug run waits at its pauses for as long as the person or agent takes: no timeout.
  const timeout = debug ? 0 : (p.test.details.timeout ?? suites.reduce<number | undefined>((t, s) => s.timeout ?? t, undefined) ?? config.timeout);
  const outputDir = join(config.outputDir, retry ? `${slugDir}-retry${retry}` : slugDir);
  const info: TestInfo = { title: p.test.title, titlePath: p.titlePath, file: p.test.file, project: p.project?.name, retry, outputDir, timeout };
  const { screenshots, lock: lockUse } = use;
  // When the trace is kept (config.ts TraceMode): by default only for a run that failed or stopped PREPARED.
  const traceMode = use.trace ?? "on-failure";
  // Only what UseOptions names reaches connect: a test's test.use({ allowLogoff, allowSystems, env })
  // would undo the clamp (its policy is the server's).
  const connectUse: Pick<ConnectOptions, (typeof PASSED)[number]> = {};
  for (const k of PASSED) if (use[k] !== undefined) Object.assign(connectUse, { [k]: use[k] });
  const lockMode: LockMode = locking.mode ?? lockUse ?? "verify";
  const lockFile = locking.file?.(p.test.file) ?? p.test.workflow?.lock ?? lockPathFor(p.test.file);
  const t0 = Date.now();
  const deadline = new Deadline(timeout);
  const r = registry();
  r.running = { info, setTimeout: (ms) => void (debug || deadline.reset(ms)) };
  const needed = takesSap(p);
  // The session, once connected: what it sent decides whether a failed run may run again (runOne).
  let session: Sap | undefined;
  const reset = <T extends ConnectOptions>(o: T): T => (use.reset === false ? o : withReset(o, (sap) => (session = sap)));
  const debugged = <T extends ConnectOptions>(o: T): T => (debug ? withDebugger(o, debug.hook(`${p.file} › ${p.title}`, values)) : o);
  const sapP: Promise<Sap> = needed
    ? connect(
        withLedgerSecrets(
          debugged(reset({
            ...connectUse,
            timeout: config.expectTimeout,
            ...(traceMode !== "off" ? { trace: { dir: outputDir, name: p.title, screenshots: screenshots ?? false } } : {}),
            ...(lockMode !== "off" ? { verify: { lock: lockFile, key: lockKey(p), mode: lockMode, ...(locking.writeEntry && { writeEntry: locking.writeEntry }) } } : {}),
            ...(surfaces ? { surfaces } : {}),
          })),
          values,
        ),
      )
    : Promise.resolve(NO_SAP);
  sapP.catch(() => {});
  let error: unknown;
  let skipped = false;
  let timedOut = false;
  let inFlightAtTimeout: string | undefined;
  const body = (async () => {
    const sap = await sapP;
    if (sap !== NO_SAP) {
      session = sap;
      seen?.(sap.info);
    }
    // Timed out while connecting, resetting or in a hook: the result is given, so nothing more is sent, a save least of all.
    for (const s of suites)
      for (const h of s.beforeEach) {
        if (timedOut) return;
        await h({ sap, info, input, output });
      }
    if (timedOut) return;
    await p.test.fn({ sap, info, input, output });
  })();
  body.catch(() => {});
  try {
    await Promise.race([body, deadline.expired]);
  } catch (e) {
    if (isSkip(e)) skipped = true;
    else error = e;
    timedOut = e instanceof TimeoutSignal;
    if (e instanceof TimeoutSignal) {
      inFlightAtTimeout = session?.inFlight;
      locking.onTimeout?.(e.message);
    }
  }
  // Teardown gets a time of its own, as long as the test's.
  const down = new Deadline(deadline.ms);
  let trace: string | undefined;
  let lock: LockReport | undefined;
  // PREPARED: the guard refused a write the server knows only because writes are off. The screen is the person's.
  const preparedOf = (e: unknown) => (!timedOut && e instanceof Error && e.name === "Refused" ? (e as { prepared?: unknown }).prepared : undefined);
  const held = hold && typeof preparedOf(error) === "string";
  const afterEachNotRun = held && suites.some((s) => s.afterEach.length > 0);
  // afterEach hooks, innermost suite first; not after a timeout, as the test may still be running; not after PREPARED,
  // as they could leave the screen left for the person.
  const afterEach = async (sap: Sap) => {
    if (timedOut || held) return;
    for (const s of [...suites].reverse())
      for (const h of s.afterEach)
        await Promise.resolve(h({ sap, info, input, output })).catch((e: unknown) => {
          if (!isSkip(e)) error ??= e;
        });
  };
  const teardown = (async () => {
    const sap = await sapP.catch(() => undefined);
    if (!sap) return;
    if (sap === NO_SAP) return afterEach(sap);
    try {
      await afterEach(sap);
      // A test that passed writes the lock: what it saw that the lock did not have yet.
      if (sap.lock) {
        const s = await sap.lock.finish(!error && !skipped && !timedOut).catch((e: unknown) => {
          error ??= (e as Error).name === "Drift" ? e : new Error(`Could not write the lock ${lockFile}: ${(e as Error).message}`);
          return sap.lock?.result;
        });
        if (s) lock = { file: s.lock, key: s.key, mode: s.mode, verified: s.verified, unverified: s.unverified, written: s.written, repairs: s.repairs, notes: s.notes };
      }
    } finally {
      trace = (await sap.close().catch(() => ({ trace: sap.traceFile }))).trace ?? sap.traceFile;
    }
  })();
  teardown.catch(() => {});
  try {
    await Promise.race([teardown, down.expired]);
  } catch (e) {
    const message = `Teardown (afterEach hooks, closing the session) did not end within ${down.ms} ms.`;
    if (e instanceof TimeoutSignal) locking.onTimeout?.(message);
    error ??= new Error(message);
    void e;
  }
  deadline.stop();
  down.stop();
  r.running = undefined;
  const ms = Date.now() - t0;
  // The guard refused a write the server knows only because writes are off: PREPARED, the write is the person's.
  const prepared = preparedOf(error);
  const status = typeof prepared === "string" ? "prepared" : error ? "failed" : skipped ? "skipped" : "passed";
  const drift = driftOf(error);
  // A run that passed or was skipped leaves no trace with "on-failure": its folder goes, with its screenshots.
  if (trace && traceMode === "on-failure" && (status === "passed" || status === "skipped")) {
    await rm(trace, { force: true }).catch(() => {});
    await rm(trace.replace(/\.json$/, ".html"), { force: true }).catch(() => {});
    await rm(`${trace.replace(/\.saptest\.json$/, "")}.trace`, { recursive: true, force: true }).catch(() => {});
    await rmdir(outputDir).catch(() => {});
    trace = undefined;
  }
  // Read after the afterEach hooks, which may have written too.
  const wrote = session?.mayHaveWritten;
  const noRetry =
    status !== "failed" ? undefined : wrote ? `it sent ${wrote}, which may have written to SAP; a retry could save it twice` : inFlightAtTimeout ? `it timed out while SAP was still working on ${inFlightAtTimeout}, which may still finish` : undefined;
  // The setting on the test's session: off on a system SAP_WRITE_SYSTEMS does not name.
  const write = session?.writes;
  return { status, ms, ...(wrote ? { wrote } : {}), ...(write ? { write } : {}), ...(typeof prepared === "string" ? { prepared, ...(afterEachNotRun ? { afterEachNotRun } : {}) } : {}), ...(noRetry ? { noRetry } : {}), ...(status === "passed" && outputs.size ? { outputs: Object.fromEntries(outputs) } : {}), ...(error ? { error: errorOf(error) } : {}), ...(trace ? { trace } : {}), ...(drift ? { drift } : {}), ...(lock ? { lock } : {}) };
}

/** Runs one planned test with its retries. `seen`: told the session each run connected to. `hold`: as attempt's. */
async function runOne(p: Planned, slugDir: string, config: ResolvedConfig, retries: number, surfaces: Surface[] | undefined, clamp?: UseOptions, locking?: Locking, inputs: Record<string, string> = {}, chain?: Chain, seen?: (info: SessionInfo) => void, hold = true, debug?: RunDebug): Promise<TestResult> {
  const base = { title: p.title, titlePath: p.titlePath, file: p.file, project: p.project?.name, ...(chain ? { chain: chain.titlePath } : {}) };
  if (p.skip) return { ...base, status: "skipped", ms: 0, attempts: [] };
  if (chain?.stopped) return { ...base, status: "skipped", reason: chain.stopped, ms: 0, attempts: [] };
  try {
    if (p.test.workflow) validateInputs(p.test.workflow.spec, inputs);
  } catch (error) {
    return { ...base, status: "failed", ms: 0, attempts: [], error: errorOf(error) };
  }
  const attempts: Attempt[] = [];
  for (let retry = 0; retry <= retries; retry++) {
    const a = await attempt(p, retry, slugDir, config, surfaces, clamp, locking, chain ? { ...inputs, ...chain.values } : inputs, chain, seen, hold, debug);
    attempts.push(a);
    // An earlier test of the chain may have written: this one is not run again either, though it only reads.
    if (a.status === "failed" && !a.noRetry && chain?.wrote) a.noRetry = chain.wrote;
    if (chain && a.wrote) chain.wrote ??= `an earlier test of its chain ("${p.test.title}") sent ${a.wrote}, which may have written to SAP`;
    if (a.status !== "failed") break;
    // A run that may have written is not run again: a second VA01 would post a second order.
    if (a.noRetry && retry < retries) {
      if (a.error) a.error = { ...a.error, message: `${a.error.message}\nNot retried: ${a.noRetry}.` };
      break;
    }
  }
  const last = attempts[attempts.length - 1] as Attempt;
  const status: Status = last.status === "failed" ? "failed" : last.status === "passed" && attempts.length > 1 ? "flaky" : last.status;
  if (chain) {
    Object.assign(chain.values, last.outputs);
    if (status === "failed" || status === "prepared") chain.stopped = `not run: "${p.test.title}", before it in the chain, ${status === "failed" ? "failed" : "is PREPARED (stopped before a write)"}`;
  }
  const failed = [...attempts].reverse().find((a) => a.error);
  return {
    ...base,
    status,
    ms: attempts.reduce((n, a) => n + a.ms, 0),
    attempts,
    ...((status === "failed" || status === "prepared") && failed?.error ? { error: failed.error } : {}),
    ...(last.prepared ? { prepared: last.prepared, ...(last.afterEachNotRun ? { reason: "afterEach not run: the screen is left for the person" } : {}) } : {}),
    ...(last.outputs ? { outputs: last.outputs } : {}),
    ...(last.trace ? { trace: last.trace } : {}),
    ...(status === "failed" && failed?.drift ? { drift: failed.drift } : {}),
    ...(last.lock ? { lock: last.lock } : {}),
  };
}

/** The test files of a config (or `files`), kept to those a filter names: by part of the path, the path itself, or a regular expression. */
export function selectFiles(config: ResolvedConfig, filters: string[] = [], files?: string[]): string[] {
  const all = (files ?? findTestFiles(config.testDir, config.testMatch, [config.outputDir])).map((f) => resolve(config.rootDir, f));
  if (!filters.length) return all;
  return all.filter((f) => {
    const rel = relative(config.rootDir, f).split(sep).join("/");
    return filters.some((x) => rel.includes(x) || resolve(x) === f || safeRegExp(x)?.test(rel));
  });
}

/**
 * Finds, plans and runs the tests.
 * @experimental
 */
export function runTests(o: RunOptions): Promise<RunResult> {
  return withTestRegistry("run tests", () => run(o));
}

async function run(o: RunOptions): Promise<RunResult> {
  const { config } = o;
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const files = selectFiles(config, o.filters, o.files);
  const { tests, broken } = await collectFiles(files);
  const planned = plan(tests, config, o);
  const results: TestResult[] = broken.map(({ file, error }) => ({
    title: `loading ${relative(config.rootDir, file)}`,
    titlePath: [],
    file: relative(config.rootDir, file).split(sep).join("/"),
    project: undefined,
    status: "failed",
    ms: 0,
    attempts: [],
    error: errorOf(error),
  }));
  for (const r of results) o.onTestEnd?.(r);
  const used = new Map<string, number>();
  const dirs = planned.map((p) => {
    // The test's directory: unique, readable, stable across runs.
    let dir = slug([p.project?.name, p.file.replace(/\.sap\.[mc]?[jt]s$/, ""), ...p.titlePath].filter(Boolean).join(" ")) || "test";
    const n = (used.get(dir) ?? 0) + 1;
    used.set(dir, n);
    return n > 1 ? `${dir}-${n}` : dir;
  });
  await clearContexts(config.outputDir, dirs);
  let chain: Chain | undefined;
  // The sessions PREPARED tests left for the person. None with untilWrite: each test stops at its write, nobody saves.
  const held: Held[] = [];
  const hold = o.untilWrite !== true;
  for (const [i, p] of planned.entries()) {
    const dir = dirs[i] as string;
    // The tests of a chain follow each other in the plan, one project after the other.
    const suite = chainOf(p.test);
    if (!suite) chain = undefined;
    else if (chain?.suite !== suite || chain.project !== p.project)
      chain = { suite, project: p.project, titlePath: p.titlePath.slice(0, suitesOf(p.test).filter((s) => s.title).indexOf(suite) + 1), values: {}, first: tests.find((t) => chainOf(t) === suite) };
    // A PREPARED test before it left a session for the person: a test that may use it is not run (its reset, or its first
    // action, would drop that input). A test of a chain already stopped says the chain's reason.
    const by = !p.skip && !chain?.stopped && takesSap(p) ? held.find((h) => mayUse(useOf(p, config, o.clamp), h)) : undefined;
    if (by || o.debug?.stopped) {
      const reason = by ? heldReason(by.title) : "not run: the debug run was stopped";
      const r: TestResult = { title: p.title, titlePath: p.titlePath, file: p.file, project: p.project?.name, ...(chain ? { chain: chain.titlePath } : {}), status: "skipped", reason, ms: 0, attempts: [] };
      if (chain) chain.stopped = reason;
      results.push(r);
      o.onTestEnd?.(r);
      continue;
    }
    let info: SessionInfo | undefined;
    const r = await runOne(p, dir, config, o.debug ? 0 : (o.retries ?? config.retries), o.surfaces, o.clamp, { mode: o.lock, file: o.lockFile, onTimeout: o.onTimeout, writeEntry: o.writeLockEntry }, o.inputs, chain, (s) => (info = s), hold, o.debug);
    if (r.status === "prepared" && hold) held.push({ title: p.test.title, info });
    if (r.status === "failed") {
      const retry = r.attempts.length > 1 ? `-retry${r.attempts.length - 1}` : "";
      const file = await failureFile(r, join(config.outputDir, `${dir}${retry}`), config.rootDir);
      if (file) r.errorContext = file;
    }
    results.push(r);
    o.onTestEnd?.(r);
  }
  const stats: Record<Status, number> = { passed: 0, failed: 0, flaky: 0, skipped: 0, prepared: 0 };
  for (const r of results) stats[r.status]++;
  return { config, tests: results, stats, ms: Date.now() - t0, ...(tests.some(isOnly) && !tests.every(isOnly) ? { only: true } : {}), startedAt, ok: stats.failed === 0 && (stats.prepared === 0 || o.untilWrite === true) };
}

/** Removes the error-context.md an earlier run left for these tests, retries included: a passed test keeps none. */
async function clearContexts(outputDir: string, dirs: string[]): Promise<void> {
  const mine = new Set(dirs);
  const there = await readdir(outputDir).catch(() => [] as string[]);
  for (const d of there) if (mine.has(d) || mine.has(d.replace(/-retry\d+$/, ""))) await clearErrorContext(join(outputDir, d, ERROR_CONTEXT)).catch(() => {});
}

/** Writes a failed test's error-context.md; undefined when it cannot (the run goes on without it). */
async function failureFile(r: TestResult, dir: string, rootDir: string): Promise<string | undefined> {
  try {
    const trace = r.trace ? await readFile(r.trace, "utf8").then(parseTest, () => undefined) : undefined;
    const write = r.attempts.at(-1)?.write;
    const at = failedAt(r, rootDir);
    const c = testFailureContext(r, { ...(at ? { at } : {}), ...(write ? { write } : {}), ...(trace ? { trace } : {}), ...(r.trace ? { tracePath: relative(rootDir, r.trace) || r.trace } : {}) });
    await mkdir(dir, { recursive: true });
    return await writeErrorContext(testContextPath(r.trace, dir), c);
  } catch {
    return undefined;
  }
}

function safeRegExp(s: string): RegExp | undefined {
  try {
    return new RegExp(s);
  } catch {
    return undefined;
  }
}
