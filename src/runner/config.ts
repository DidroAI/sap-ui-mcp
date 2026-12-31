/**
 * The runner's configuration: `sap.config.ts` (or .js, .mjs, .json), found by
 * walking up from the working directory, or named with `--config`.
 *
 *   import { defineConfig } from "sap-ui-automation/test";
 *   export default defineConfig({
 *     testDir: "tests",
 *     retries: 1,
 *     reporter: ["list", ["junit", { outputFile: "sap-results/junit.xml" }]],
 *     use: { surface: "sapgui", system: "ABA/800", write: "off" },
 *     projects: [
 *       { name: "ecc", use: { surface: "webgui", system: "ECC" } },
 *       { name: "s4", use: { surface: "fiori", system: "S4H" } },
 *     ],
 *   });
 *
 * Paths in the config are relative to the directory the config is in.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadTestFilesAsModules } from "../sdk/esm.js";
import type { WriteMode } from "../guard/guard.js";
import type { SurfaceName } from "../core/types.js";

/** How a test's `sap` is connected: the `connect()` options a config, project, describe or test may set. */
export interface UseOptions {
  surface?: SurfaceName | SurfaceName[];
  /** "ABA" or "ABA/800": the first open session of that system is used. */
  system?: string;
  /** Any session reference `sap_sessions` accepts. */
  session?: string;
  /** Actions that may write: "on" runs them (the default: SAP_WRITE, else on), "off" refuses them. */
  write?: WriteMode;
  allowTcodes?: string[];
  blockTcodes?: string[];
  /** Keep a PNG of each step in the trace. Default false. */
  screenshots?: boolean;
  /**
   * When a test's trace is kept: "on-failure" (default) for a run that failed or stopped PREPARED, "always" for every
   * run, "off" never. A trace holds every screen of the test.
   */
  trace?: TraceMode;
  /**
   * The lock file next to each test file (`x.sap.ts` -> `x.sap.lock.json`, sdk/lock.ts):
   * verify (default) compares each action with it, throws Drift where SAP answers otherwise,
   * and a passing test adds what the lock does not have yet (all of it when there is none);
   * write compares nothing and adds this run's screens (`--update-locks`); off leaves it alone.
   */
  lock?: "verify" | "write" | "off";
  /**
   * Before each test, on SAP GUI and Web GUI: cancel the popups left open, then /n, which drops unsaved input. Never
   * confirms a popup, never sends an action that may write. Default true; false starts the test on the screen as it is.
   */
  reset?: boolean;
}

export type TraceMode = "always" | "on-failure" | "off";
export const TRACE_MODES: readonly TraceMode[] = ["always", "on-failure", "off"];

export type ReporterName = "list" | "junit" | "json" | "html";
export interface ReporterOptions {
  /** Where junit, json and html write; relative to the config's directory. */
  outputFile?: string;
}
export type ReporterSpec = ReporterName | [ReporterName] | [ReporterName, ReporterOptions];

/** A named variant of `use`, e.g. the same tests on ECC in the Web GUI and on S/4 in Fiori. */
export interface ProjectConfig {
  name: string;
  use?: UseOptions;
}

export interface SapConfig {
  /** Where test files are looked for. Default: the config's directory. */
  testDir?: string;
  /** Which files are tests: globs (relative to testDir) or regular expressions. Default `**\/*.sap.{ts,js,mjs}`. */
  testMatch?: string | RegExp | (string | RegExp)[];
  /** Per test, hooks included, in ms. Default 60000. */
  timeout?: number;
  /** How long `expect` waits by default, in ms. Default 5000. */
  expectTimeout?: number;
  /** How often a failing test is run again. A test that passes on a retry is reported flaky. Default 0. */
  retries?: number;
  /**
   * Always 1: tests run one after the other. An SAP session is one user on one
   * screen; two tests driving it at once would type into each other's fields.
   */
  workers?: 1;
  /** Default "list". */
  reporter?: ReporterName | ReporterSpec[];
  /** Traces and reports. Default `sap-results`. */
  outputDir?: string;
  use?: UseOptions;
  projects?: ProjectConfig[];
}

/** Only gives a config its type. */
export function defineConfig(config: SapConfig): SapConfig {
  return config;
}

/**
 * A config with every default filled in and its paths made absolute.
 * @experimental
 */
export interface ResolvedConfig {
  /** The config file, when there is one. */
  file: string | undefined;
  rootDir: string;
  testDir: string;
  testMatch: RegExp[];
  timeout: number;
  expectTimeout: number;
  retries: number;
  reporter: [ReporterName, ReporterOptions][];
  outputDir: string;
  use: UseOptions;
  projects: ProjectConfig[];
}

export const CONFIG_NAMES = ["sap.config.ts", "sap.config.mjs", "sap.config.js", "sap.config.json"];
const REPORTERS: ReporterName[] = ["list", "junit", "json", "html"];

/**
 * The nearest config file at or above `from`.
 * @experimental
 */
export function findConfig(from: string): string | undefined {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    for (const n of CONFIG_NAMES) if (existsSync(join(dir, n))) return join(dir, n);
    if (dirname(dir) === dir) return undefined;
  }
}

/**
 * Node loads TypeScript without a flag from 22.18, with --experimental-strip-types
 * from 22.6 (the test command re-runs itself with it), and not at all before.
 * Where it cannot, its error is only `Unknown file extension ".ts" for <file>`:
 * this says what to do. Other errors come back as they are.
 */
export function explainTypeScriptLoad(e: unknown, node: string = process.versions.node): unknown {
  const err = e as { code?: unknown; message?: unknown } | null;
  if (err?.code !== "ERR_UNKNOWN_FILE_EXTENSION" || typeof err.message !== "string" || !/"\.[cm]?ts"/.test(err.message)) return e;
  return new Error(`${err.message}: Node ${node} cannot load TypeScript here. Use Node 22.18 or later, which loads it without a flag, or write the file as .js or .mjs.`, { cause: e });
}

/**
 * Reads a config file: JSON, or a module whose default export is the config.
 * @experimental
 */
export async function loadConfig(file: string): Promise<SapConfig> {
  if (file.endsWith(".json")) return JSON.parse(await readFile(file, "utf8")) as SapConfig;
  loadTestFilesAsModules();
  const m = (await import(pathToFileURL(file).href).catch((e: unknown) => {
    throw explainTypeScriptLoad(e);
  })) as { default?: SapConfig; config?: SapConfig };
  const c = m.default ?? m.config;
  if (!c || typeof c !== "object") throw new Error(`${file}: export the config as default (export default defineConfig({...}))`);
  return c;
}

/** A glob (`**`, `*`, `?`, `{a,b}`, wildcards inside braces too) as a regular expression on a /-separated path. */
export function globToRegExp(glob: string): RegExp {
  return new RegExp(`^${globBody(glob)}$`);
}

function globBody(glob: string): string {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === "*" && glob[i + 1] === "*") {
      // "**/" matches no directory too.
      re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "{") {
      // The matching "}" and the commas at this depth: `{ts,{js,mjs}}`.
      const parts: string[] = [];
      let depth = 0;
      let from = i + 1;
      let end = -1;
      for (let j = i + 1; j < glob.length && end < 0; j++) {
        if (glob[j] === "{") depth++;
        else if (glob[j] === "}" && depth > 0) depth--;
        else if (glob[j] === "}") end = j;
        else if (glob[j] === "," && depth === 0) (parts.push(glob.slice(from, j)), (from = j + 1));
      }
      // No "}" for it: a plain "{" (with i = -1 the loop would start over and never end).
      if (end < 0) {
        re += "\\{";
        continue;
      }
      parts.push(glob.slice(from, end));
      re += `(?:${parts.map(globBody).join("|")})`;
      i = end;
    } else re += esc(c);
  }
  return re;
}
const esc = (s: string) => s.replace(/[.+^$()|[\]\\]/g, "\\$&");

/** @experimental */
export function resolveConfig(config: SapConfig, rootDir: string, file?: string): ResolvedConfig {
  const at = (p: string) => (isAbsolute(p) ? p : join(rootDir, p));
  if (config.workers !== undefined && config.workers !== 1) throw new Error("workers must be 1: one SAP session cannot be driven by two tests at once.");
  const reporter = ([] as ReporterSpec[]).concat(config.reporter ?? "list").map((r): [ReporterName, ReporterOptions] => (typeof r === "string" ? [r, {}] : [r[0], r[1] ?? {}]));
  for (const [r] of reporter) if (!REPORTERS.includes(r)) throw new Error(`Unknown reporter "${r}": use ${REPORTERS.join(", ")}.`);
  for (const u of [config.use, ...(config.projects ?? []).map((p) => p.use)])
    if (u?.trace !== undefined && !TRACE_MODES.includes(u.trace)) throw new Error(`use.trace must be ${TRACE_MODES.join(", ")}, not "${String(u.trace)}".`);
  for (const u of [config.use, ...(config.projects ?? []).map((p) => p.use)])
    if (u?.reset !== undefined && typeof u.reset !== "boolean") throw new Error(`use.reset must be true or false, not "${String(u.reset)}".`);
  const names = (config.projects ?? []).map((p) => p.name);
  if (new Set(names).size !== names.length) throw new Error("Project names must differ.");
  return {
    file,
    rootDir,
    testDir: at(config.testDir ?? "."),
    testMatch: ([] as (string | RegExp)[]).concat(config.testMatch ?? "**/*.sap.{ts,js,mjs}").map((m) => (typeof m === "string" ? globToRegExp(m) : m)),
    timeout: config.timeout ?? 60_000,
    expectTimeout: config.expectTimeout ?? 5000,
    retries: config.retries ?? 0,
    reporter,
    outputDir: at(config.outputDir ?? "sap-results"),
    use: config.use ?? {},
    projects: config.projects ?? [],
  };
}

/**
 * The config named, else the nearest one, else the defaults in `cwd`.
 * @experimental
 */
export async function configFor(cwd: string, file?: string): Promise<ResolvedConfig> {
  const path = file ? resolve(cwd, file) : findConfig(cwd);
  if (!path) return resolveConfig({}, resolve(cwd));
  if (!existsSync(path)) throw new Error(`No config file ${path}.`);
  return resolveConfig(await loadConfig(path), dirname(path), path);
}
