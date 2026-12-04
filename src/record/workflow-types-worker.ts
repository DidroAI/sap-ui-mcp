// Loaded only while checking an MCP workflow. The JS compiler runs on every
// platform the server ships on, including a Desktop bundle built on Linux.
import { parentPort, workerData } from "node:worker_threads";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { CompilerOptions, Program, SourceFile } from "typescript";
import { staticFacts } from "./code-checks.js";
import { ts } from "./workflow-compiler.js";
import { workflowDiagnostics } from "./workflow-diagnostics.js";
import type { CheckJob } from "./workflow-types.js";

const sourceTree = import.meta.url.endsWith(".ts");
const sdkFile = (entry: string) => fileURLToPath(new URL(`../${entry}${sourceTree ? ".ts" : ".d.ts"}`, import.meta.url));
const virtualFile = fileURLToPath(new URL("./__workflow__.mts", import.meta.url)).replaceAll("\\", "/");
const options: CompilerOptions = {
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.es2023.d.ts", "lib.esnext.disposable.d.ts"],
  types: ["node"],
  typeRoots: [dirname(dirname(createRequire(import.meta.url).resolve("@types/node/package.json")))],
  paths: {
    "sap-ui-automation": [sdkFile("index")],
    "sap-ui-automation/test": [sdkFile("runner/index")],
  },
};

// What the compiler may read: the workflow in memory, this package's own files (src/ or dist/, with the
// bundled TypeScript library), and declarations in the node_modules folders this package resolves from
// (@types/node, the SDK's dependencies, TypeScript's library in the source tree). An import of any other
// path does not resolve (TS2307), so no diagnostic can quote another file's text.
const caseless = !ts.sys.useCaseSensitiveFileNames;
const norm = (path: string) => {
  const p = resolve(path).replaceAll("\\", "/");
  return caseless ? p.toLowerCase() : p;
};
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
const folders = (dirs: string[]) => [...new Set(dirs.flatMap((d) => [d, real(d)]).map((d) => `${norm(d).replace(/\/$/, "")}/`))];
const own = fileURLToPath(new URL("../", import.meta.url));
const lookup: string[] = [];
for (let dir = dirname(own); ; dir = dirname(dir)) {
  if (basename(dir) !== "node_modules") lookup.push(join(dir, "node_modules"));
  if (dirname(dir) === dir) break;
}
const ownFolders = folders([own, dirname(ts.getDefaultLibFilePath(options))]);
const moduleFolders = folders(lookup);
const DECLARATION = /\.d\.[cm]?ts$|\/package\.json$/;
// The workflow itself, and the package's package.json (the compiler reads its module type).
const files = new Set([norm(virtualFile), ...[join(own, "..", "package.json")].flatMap((p) => [norm(p), norm(real(p))])]);

function readable(name: string): boolean {
  const f = norm(name);
  if (files.has(f)) return true;
  if (!f.includes("/node_modules/") && ownFolders.some((d) => f.startsWith(d))) return true;
  return DECLARATION.test(f) && moduleFolders.some((d) => f.startsWith(d));
}

const baseHost = ts.createCompilerHost(options);
const baseGetSourceFile = baseHost.getSourceFile.bind(baseHost);
const baseFileExists = baseHost.fileExists.bind(baseHost);
const baseReadFile = baseHost.readFile.bind(baseHost);
const sourceFileCache = new Map<string, SourceFile | undefined>();
const fileExistsCache = new Map<string, boolean>();
const readFileCache = new Map<string, string | undefined>();
let previousProgram: Program | undefined;

/** Check the workflow text in memory, even when its library lives outside
 * the package tree. The compiler reads only what `readable` allows. */
function workflowTypeProblems(code: string, inputNames?: string[], outputNames?: string[]): string[] {
  const file = ts.createSourceFile(virtualFile, code, options.target!, true);
  const directives = ts.getLeadingCommentRanges(code, 0) ?? [];
  const mode = directives.flatMap(({ pos, end }) => {
    const directive = /^\/\/\/?\s*@ts-(check|nocheck)(?=[:\s]|$)/i.exec(code.slice(pos, end));
    return directive ? [{ pos, mode: directive[1]!.toLowerCase() }] : [];
  }).at(-1);
  if (mode?.mode === "nocheck")
    return [`line ${file.getLineAndCharacterOfPosition(mode.pos).line + 1}: Remove @ts-nocheck so the workflow can be checked against the SDK.`];
  if (file.referencedFiles.length || file.typeReferenceDirectives.length || file.libReferenceDirectives.length || file.hasNoDefaultLib)
    return ["Use types exported by the SDK. Workflow files cannot reference external declarations with a triple-slash directive."];
  const host: typeof baseHost = {
    ...baseHost,
    getSourceFile: (name, languageVersion, ...args) => {
      if (name === virtualFile) return file;
      if (!readable(name)) return undefined;
      const version = typeof languageVersion === "object" ? languageVersion.languageVersion : languageVersion;
      const key = `${norm(name)}|${version}`;
      if (sourceFileCache.has(key)) return sourceFileCache.get(key);
      const parsed = baseGetSourceFile(name, languageVersion, ...args);
      sourceFileCache.set(key, parsed);
      return parsed;
    },
    fileExists: (name) => {
      if (name === virtualFile) return true;
      if (!readable(name)) return false;
      const key = norm(name);
      const cached = fileExistsCache.get(key);
      if (cached !== undefined) return cached;
      const exists = baseFileExists(name);
      fileExistsCache.set(key, exists);
      return exists;
    },
    readFile: (name) => {
      if (name === virtualFile) return code;
      if (!readable(name)) return undefined;
      const key = norm(name);
      if (readFileCache.has(key)) return readFileCache.get(key);
      const text = baseReadFile(name);
      readFileCache.set(key, text);
      return text;
    },
  };
  const program = ts.createProgram([virtualFile], options, host, previousProgram);
  previousProgram = program;
  const diagnostics = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)];
  const problems = diagnostics.map(diagnostic => {
    const { line, character } = file.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
    const detail = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
    return `line ${line + 1}:${character + 1} (TS${diagnostic.code}): ${detail}`;
  });
  const fixtures = program.getSourceFile(sdkFile("runner/collect"));
  return problems.concat(workflowDiagnostics(file, program.getTypeChecker(), fixtures, inputNames, outputNames));
}

function runJob(job: CheckJob): unknown {
  return job.task === "static" ? staticFacts(job.code) : workflowTypeProblems(job.code, job.inputNames, job.outputNames);
}

if (workerData && typeof workerData === "object" && "task" in (workerData as Record<string, unknown>)) {
  parentPort!.postMessage(runJob(workerData as CheckJob));
} else {
  parentPort!.on("message", (msg: { id: number; job: CheckJob }) => {
    try {
      parentPort!.postMessage({ id: msg.id, result: runJob(msg.job) });
    } catch (error) {
      parentPort!.postMessage({ id: msg.id, error: error instanceof Error ? error.message : String(error) });
    }
  });
}
