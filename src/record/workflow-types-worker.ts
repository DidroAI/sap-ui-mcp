// Loaded only while saving an MCP workflow. The JS compiler runs on every
// platform the server ships on, including a Desktop bundle built on Linux.
import { parentPort, workerData } from "node:worker_threads";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { CompilerOptions } from "typescript";
import { ts } from "./workflow-compiler.js";
import { workflowDiagnostics } from "./workflow-diagnostics.js";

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

/** Check the submitted file in memory, even when its library lives outside
 * the package tree. Only the installed SDK supplies its imports and types. */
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
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...args) => name === virtualFile ? file : getSourceFile(name, ...args);
  const program = ts.createProgram([virtualFile], options, host);
  const diagnostics = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)];
  const problems = diagnostics.map(diagnostic => {
    const { line, character } = file.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
    const detail = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
    return `line ${line + 1}:${character + 1} (TS${diagnostic.code}): ${detail}`;
  });
  const fixtures = program.getSourceFile(sdkFile("runner/collect"));
  return problems.concat(workflowDiagnostics(file, program.getTypeChecker(), fixtures, inputNames, outputNames));
}

const { code, inputNames, outputNames } = workerData as { code: string; inputNames?: string[]; outputNames?: string[] };
parentPort!.postMessage(workflowTypeProblems(code, inputNames, outputNames));
