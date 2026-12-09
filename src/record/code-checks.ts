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
import type { Diagnostic, Expression, ImportDeclaration, Node, ObjectLiteralExpression, StringLiteral } from "typescript";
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
  /** The calls that may write, for commit parity (code-tools.ts), and every string in the code. Absent: not read. */
  calls?: CallFact[];
}

/** A value of the code as the parse knows it before the run. */
export type Known = string | number | boolean;

/**
 * An SDK call commit parity judges (`sap.save()`, `.key`, `.button`, `.press`, `.okcode`, a `key:` in an action),
 * with the values its argument can have; `values` absent when the argument is not known before the run.
 * `text`: a string of the code anywhere but as the argument of `.okcode`/`.key` (a control the recording wrote with).
 */
export interface CallFact {
  line: number;
  kind: "save" | "key" | "button" | "press" | "okcode" | "text";
  values?: Known[];
  /** The argument as written, short: for the answer. */
  shown: string;
  /** The method taken as a value (`const k = sap.key`): its calls are not read. `shown` is that code. */
  lost?: true;
}

const SDK_CALLS = new Set(["key", "button", "press", "okcode"]);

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

  // Commit parity: the calls found in the walk, their arguments read once every `const` is known.
  // `lost`: a method taken as a value, its argument never seen.
  const pending: { line: number; kind: CallFact["kind"]; arg: Expression | undefined; shown: string; lost?: boolean }[] = [];
  const texts: { start: number; fact: CallFact }[] = [];
  const consts = new Map<string, Expression[]>();
  const unknownNames = new Set<string>();
  const argOf = new Set<Node>();
  const doOf = (o: ObjectLiteralExpression): string | undefined => {
    for (const p of o.properties)
      if (ts.isPropertyAssignment(p) && propName(p.name) === "do") return ts.isStringLiteralLike(p.initializer) ? p.initializer.text : "";
    return undefined;
  };
  const calls = (n: Node): void => {
    if (ts.isPropertyAccessExpression(n) && n.name.text === "save") pending.push({ line: lineOf(n.name.getStart(file)), kind: "save", arg: undefined, shown: "sap.save()" });
    else if (ts.isBindingElement(n) && propName(n.propertyName ?? n.name) === "save") pending.push({ line: lineOf(n.getStart(file)), kind: "save", arg: undefined, shown: "sap.save()" });
    else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && SDK_CALLS.has(n.expression.name.text)) {
      const kind = n.expression.name.text as CallFact["kind"];
      const arg = n.arguments[0];
      if (arg && (kind === "key" || kind === "okcode")) argOf.add(arg);
      pending.push({ line: lineOf(n.expression.name.getStart(file)), kind, arg, shown: arg ? brief(arg.getText(file)) : "" });
    } else if (ts.isObjectLiteralExpression(n)) {
      // An action as an object: `{ do: "key", key: 11 }`, `{ do: "press", id }`, `{ do: "okcode", value }`; a `key:` anywhere else too.
      const act = doOf(n);
      for (const p of n.properties) {
        const name = ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) ? propName(p.name) : undefined;
        const kind = name === "key" && (act === undefined || act === "key") ? "key" : name === "id" && act === "press" ? "press" : name === "value" && act === "okcode" ? "okcode" : undefined;
        const arg = ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : undefined;
        if (!kind || !arg) continue;
        pending.push({ line: lineOf(p.getStart(file)), kind, arg, shown: brief(arg.getText(file)) });
      }
    } else if (ts.isPropertyAccessExpression(n) && SDK_CALLS.has(n.name.text) && handedOn(n)) {
      // `const k = sap.key`, `sap.key.call(sap, 11)`: a call this walk cannot follow.
      pending.push({ line: lineOf(n.getStart(file)), kind: n.name.text as CallFact["kind"], arg: undefined, shown: brief(n.getText(file)), lost: true });
    } else if (ts.isBindingElement(n) && SDK_CALLS.has(propName(n.propertyName ?? n.name) ?? "")) {
      // `const { key } = sap`: the same.
      pending.push({ line: lineOf(n.getStart(file)), kind: propName(n.propertyName ?? n.name) as CallFact["kind"], arg: undefined, shown: brief(n.getText(file)), lost: true });
      if (ts.isIdentifier(n.name)) unknownNames.add(n.name.text);
    } else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
      const constant = (n.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const && n.initializer;
      if (constant) consts.set(n.name.text, [...(consts.get(n.name.text) ?? []), n.initializer as Expression]);
      else unknownNames.add(n.name.text);
    } else if ((ts.isParameter(n) || ts.isBindingElement(n)) && ts.isIdentifier(n.name)) unknownNames.add(n.name.text);
    else if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name) unknownNames.add(n.name.text);
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n))
      texts.push({ start: n.getStart(file), fact: { line: lineOf(n.getStart(file)), kind: "text", values: [n.text], shown: n.text } });
  };

  const visit = (n: Node): void => {
    calls(n);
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

  // What an argument can be before the run: a literal, a `const` of one (never a name bound another way too), either side of `? :`.
  const valuesOf = (e: Expression, seen: Set<string>): Known[] | undefined => {
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e)) e = e.expression;
    if (ts.isStringLiteralLike(e)) return [e.text];
    if (ts.isNumericLiteral(e)) return [Number(e.text)];
    if (e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword) return [e.kind === ts.SyntaxKind.TrueKeyword];
    if (ts.isConditionalExpression(e)) {
      const a = valuesOf(e.whenTrue, seen);
      const b = valuesOf(e.whenFalse, seen);
      return a && b ? [...a, ...b] : undefined;
    }
    if (ts.isIdentifier(e) && !unknownNames.has(e.text) && !seen.has(e.text)) {
      const inits = consts.get(e.text);
      if (!inits) return undefined;
      const out: Known[] = [];
      for (const i of inits) {
        const v = valuesOf(i, new Set([...seen, e.text]));
        if (!v) return undefined;
        out.push(...v);
      }
      return out;
    }
    return undefined;
  };
  const found: CallFact[] = pending.map((c) => {
    const values = c.lost ? undefined : c.arg ? valuesOf(c.arg, new Set()) : [];
    return { line: c.line, kind: c.kind, shown: c.shown, ...(values ? { values } : {}), ...(c.lost ? { lost: true as const } : {}) };
  });
  // A string as the argument of .okcode/.key is a command or a key, not a control.
  const args = new Set([...argOf].map((a) => a.getStart(file)));
  const strings = texts.filter((t) => !args.has(t.start)).map((t) => t.fact);
  return { problems: [...new Set(problems)], imports, vars, calls: [...found, ...strings] };
}

/** A method taken as a value, not called where it is read: `const k = sap.key`, `sap.key.call(...)`, `f(sap.key)`. */
function handedOn(n: Node): boolean {
  const p = n.parent;
  if (ts.isCallExpression(p)) return p.expression !== n;
  if (ts.isPropertyAccessExpression(p) && p.expression === n) return ["call", "apply", "bind"].includes(p.name.text);
  return ts.isVariableDeclaration(p) || ts.isBinaryExpression(p) || ts.isPropertyAssignment(p) || ts.isArrayLiteralExpression(p) || ts.isReturnStatement(p) || ts.isArrowFunction(p);
}

/** The name of a property or binding as written: `key`, `"key"`, `'key'`; undefined when computed. */
function propName(n: Node): string | undefined {
  return ts.isIdentifier(n) || ts.isStringLiteralLike(n) || ts.isNumericLiteral(n) ? n.text : undefined;
}
