/**
 * The static checks on a workflow's code (record/code-tools.ts), read with TypeScript's own parser: they
 * see the code as the engine runs it. A lone \r ends a `//` comment there, and so it does here; a
 * hand-written lexer that disagreed with the engine once let code through as a comment (G3 audit, fix 4).
 * The copy that runs differs from the checked text only at the places this parse found (`StaticFacts`):
 * the SDK imports' module names and the end of the first `const vars = {...}`, never by searching the text.
 *
 * Loaded in the type-check worker (workflow-types.ts), never on the server's thread.
 *
 * Best effort, not a sandbox. Refused:
 *   - names that leave a test (`process`, `require`, `eval`, `Function`, `globalThis`, `fetch`, `Bun`...)
 *     and the ways around them (`constructor`, `Reflect`, `Object`, a session's `registry`, `policy`,
 *     `driver`); a name spelled with `\u` escapes;
 *   - `import()`, `import.meta`, and imports other than `expect`, `test` (and types) from the SDK;
 *   - a name built at run time: `x[k]` (only a number in brackets) and every computed key `{ [k]: v }`;
 *   - a string as a name that is one of those names (`const { "recorder": r } = sap`), and any string
 *     that is one of the ways out (`"constructor"`, `"process"`...);
 *   - a line break other than \n and \r\n.
 * Only the actions a workflow sends through the SDK go through the guard.
 */
import type { Diagnostic, ImportDeclaration, Node, StringLiteral } from "typescript";
import { ts } from "./workflow-compiler.js";
import { MAX_CODE } from "./workflow-types.js";

/** Names code may not use: the ways out of a test, and around the checks. */
export const FORBIDDEN = [
  "process", "require", "eval", "Function", "globalThis", "global", "window", "self", "fetch", "Bun", "Deno", "child_process", "module", "exports", "__dirname", "__filename",
  "constructor", "prototype", "__proto__", "Reflect", "Proxy", "Object", "Symbol", "WebAssembly", "Worker", "XMLHttpRequest", "WebSocket", "Atomics", "SharedArrayBuffer",
  "getPrototypeOf", "setPrototypeOf", "getOwnPropertyDescriptor", "getOwnPropertyDescriptors", "defineProperty", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__",
  // A stack trace's call sites hand out functions and receivers.
  "prepareStackTrace", "captureStackTrace",
  // A session's insides: its driver acts without the guard, its policy is the guard's.
  "registry", "policy", "driver", "recorder", "options", "surfaces",
];
const FORBIDDEN_NAMES = new Set(FORBIDDEN);

/** Strings anywhere that name a way out. A string as a name (`{ "recorder": r }`) is checked against all of FORBIDDEN. */
export const FORBIDDEN_STRINGS = new Set(["constructor", "prototype", "__proto__", "eval", "Function", "globalThis", "self", "process", "require", "child_process", "registry", "policy", "driver"]);

/** What each allowed module may give. Types (`import type`, `type X`) are always allowed. */
export const ALLOWED: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["sap-ui-automation/test", new Set(["expect", "test", "ExpectError"])],
  ["sap-ui-automation", new Set(["expect", "ExpectError", "Refused"])],
]);
const FROM = [...ALLOWED.keys()].map((x) => `"${x}"`).join(" or ");

/** A line break the engine breaks a line on, and an editor, a reviewer or a line-based tool may not. */
const ODD_BREAK = /\r(?!\n)|[\u2028\u2029]/;

/** Source text for a message: on one line, short. */
const brief = (text: string) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > 40 ? `${one.slice(0, 39)}…` : one;
};

/** What the checks found, read from one parse of the code. Positions are offsets in the code (UTF-16). */
export interface StaticFacts {
  /** Empty when the code passes. */
  problems: string[];
  /** The module name of each import from the SDK, its quotes included: [start, end, module]. */
  imports: [number, number, string][];
  /**
   * The closing brace of each `const vars = {...}`, in the order of the code, and whether the last property before
   * it lacks a comma. The run copy adds the run's variables to the first only (exported code has it in its test).
   */
  vars: { at: number; comma: boolean }[];
}

/** A string as the name of a property, method, binding or export: `const { "recorder": r } = sap` reads `.recorder`. */
const isName = (n: StringLiteral): boolean => {
  const p = n.parent as { name?: Node; propertyName?: Node };
  return p.name === n || p.propertyName === n;
};

/** In a `declare`: types only, no code that runs. */
const declared = (n: Node): boolean => {
  for (let p: Node | undefined = n; p; p = p.parent) if (ts.canHaveModifiers(p) && ts.getModifiers(p)?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) return true;
  return false;
};

/** The problems of the code's imports, names and line breaks; empty when it passes. */
export const staticProblems = (src: string): string[] => staticFacts(src).problems;

/** The static checks, and the places the run copy may change. */
export function staticFacts(src: string): StaticFacts {
  if (src.length > MAX_CODE) return { problems: [`the code is ${src.length} characters; at most ${MAX_CODE}`], imports: [], vars: [] };
  const problems: string[] = [];
  const imports: StaticFacts["imports"] = [];
  const vars: StaticFacts["vars"] = [];
  // Lines as the saved file and the run's error lines count them: by \n.
  const starts = [0];
  for (let i = src.indexOf("\n"); i >= 0; i = src.indexOf("\n", i + 1)) starts.push(i + 1);
  const lineOf = (pos: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] as number) <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const odd = ODD_BREAK.exec(src);
  if (odd) problems.push(`line ${lineOf(odd.index)}: a lone \\r, U+2028 or U+2029 is not allowed in a test: end each line with \\n`);

  const file = ts.createSourceFile("workflow.ts", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const syntax = (file as unknown as { parseDiagnostics?: readonly Diagnostic[] }).parseDiagnostics?.[0];
  if (syntax) problems.push(`syntax: line ${lineOf(syntax.start ?? 0)}: ${ts.flattenDiagnosticMessageText(syntax.messageText, " ")}`);
  const at = (n: Node, text: string): void => {
    problems.push(`line ${lineOf(n.getStart(file))}: ${text}`);
  };

  const checkImport = (n: ImportDeclaration): void => {
    const spec = ts.isStringLiteral(n.moduleSpecifier) ? n.moduleSpecifier.text : undefined;
    const names = spec === undefined ? undefined : ALLOWED.get(spec);
    if (!names) return at(n, `imports only from ${FROM}${spec === undefined ? "" : ` (not "${brief(spec)}")`}`);
    imports.push([n.moduleSpecifier.getStart(file), n.moduleSpecifier.end, spec as string]);
    const clause = n.importClause;
    if (clause?.phaseModifier === ts.SyntaxKind.TypeKeyword) return;
    const bindings = clause?.namedBindings;
    if (!clause || clause.name || !bindings || !ts.isNamedImports(bindings)) return at(n, `import named exports only: import { expect, test } from "${spec}"`);
    for (const e of bindings.elements) {
      if (e.isTypeOnly) continue;
      const name = (e.propertyName ?? e.name).text;
      if (!names.has(name)) at(e, `"${brief(name)}" from "${spec}" is not allowed in a test (allowed: ${[...names].join(", ")})`);
    }
  };

  const visit = (n: Node): void => {
    if (ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) {
      const name = ts.isPrivateIdentifier(n) ? n.text.slice(1) : n.text;
      if (FORBIDDEN_NAMES.has(name)) at(n, `"${name}" is not allowed in a test`);
      // "\u0070rocess" is the name "process".
      if (n.getText(file) !== n.text) at(n, "a \\u escape in a name is not allowed in a test");
    } else if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
      if (ts.isStringLiteral(n) && isName(n) && FORBIDDEN_NAMES.has(n.text)) at(n, `the string "${n.text}" is not allowed in a test`);
      else if (FORBIDDEN_STRINGS.has(n.text.trim())) at(n, `the string "${n.text.trim()}" is not allowed in a test`);
    } else if (ts.isElementAccessExpression(n)) {
      // A name built at run time reaches anything: only a number in brackets.
      if (!ts.isNumericLiteral(n.argumentExpression)) at(n, `x[${brief(n.argumentExpression.getText(file))}] is not allowed: only a number in brackets (use .at(i) for an array)`);
    } else if (ts.isComputedPropertyName(n)) {
      at(n, `a computed name [${brief(n.expression.getText(file))}] is not allowed in a test: write the name itself`);
    } else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
      at(n, `import() is not allowed: only static imports from ${FROM}`);
    } else if (ts.isImportTypeNode(n)) {
      at(n, `import("...") types are not allowed: only static imports from ${FROM}`);
    } else if (ts.isMetaProperty(n) && n.keywordToken === ts.SyntaxKind.ImportKeyword) {
      at(n, `import.meta is not allowed: only static imports from ${FROM}`);
    } else if (ts.isImportDeclaration(n)) {
      checkImport(n);
    } else if (ts.isImportEqualsDeclaration(n)) {
      at(n, `imports only from ${FROM}: import { expect, test } from "sap-ui-automation/test"`);
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier) {
      const spec = ts.isStringLiteral(n.moduleSpecifier) ? n.moduleSpecifier.text : "";
      at(n, ALLOWED.has(spec) ? "a test does not re-export" : `imports only from ${FROM} (not "${brief(spec)}")`);
    } else if (n.kind === ts.SyntaxKind.WithStatement) {
      at(n, `"with" is not allowed in a test`);
    } else if (n.kind === ts.SyntaxKind.DebuggerStatement) {
      at(n, `"debugger" is not allowed in a test`);
    } else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === "vars" && n.initializer && ts.isObjectLiteralExpression(n.initializer)) {
      // Where run-time variables go (code-tools.ts): code that runs, so not in a `declare`.
      const o = n.initializer;
      if ((n.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const && !declared(n) && src[o.end - 1] === "}")
        vars.push({ at: o.end - 1, comma: o.properties.length > 0 && !o.properties.hasTrailingComma });
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return { problems: [...new Set(problems)], imports, vars };
}
