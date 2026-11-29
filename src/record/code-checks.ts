/**
 * The static checks on a workflow's code (record/code-tools.ts), read with TypeScript's own parser: they
 * see the code as the engine runs it. A lone \r ends a `//` comment there, and so it does here; a
 * hand-written lexer that disagreed with the engine once let code through as a comment (G3 audit, fix 4).
 *
 * Loaded in the type-check worker (workflow-types.ts), never on the server's thread.
 *
 * Best effort, not a sandbox. Refused:
 *   - names that leave a test (`process`, `require`, `eval`, `Function`, `globalThis`, `fetch`, `Bun`...)
 *     and the ways around them (`constructor`, `Reflect`, `Object`, a session's `registry`, `policy`,
 *     `driver`); a name spelled with `\u` escapes;
 *   - `import()`, `import.meta`, and imports other than `expect`, `test` (and types) from the SDK;
 *   - a name built at run time: `x[k]` (only a number in brackets) and every computed key `{ [k]: v }`;
 *   - a string that is one of those names;
 *   - a line break other than \n and \r\n.
 * Only the actions a workflow sends through the SDK go through the guard.
 */
import type { Diagnostic, ImportDeclaration, Node } from "typescript";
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

/** Strings that name what the checks refuse: a way to reach it anyway. */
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

/** The problems of the code's imports, names and line breaks; empty when it passes. */
export function staticProblems(src: string): string[] {
  if (src.length > MAX_CODE) return [`the code is ${src.length} characters; at most ${MAX_CODE}`];
  const problems: string[] = [];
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
      if (FORBIDDEN_STRINGS.has(n.text.trim())) at(n, `the string "${n.text.trim()}" is not allowed in a test`);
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
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return [...new Set(problems)];
}
