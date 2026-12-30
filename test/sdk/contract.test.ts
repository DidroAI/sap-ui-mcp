/**
 * The SDK and test runner contract for 1.0 (SAP-232): what `sap-ui-automation` and `sap-ui-automation/test` keep
 * stable, pinned in test/sdk/contract.txt. Frozen: every export of the two entry points, and every member of a
 * frozen class or interface, whose declaration has no `@experimental` tag; the types their signatures use; the
 * `.saptest.json` and `sap-gui-lock/1` fields; the `sap.config.*` file names and defaults.
 *
 * The test fails when any of it changes, when a new export is added without `@experimental` (it would be frozen),
 * and when a frozen signature uses an `@experimental` type. A change that removes or alters what is there waits for
 * a major version. An addition: `UPDATE_CONTRACT=1 bun test test/sdk/contract.test.ts`, review the diff of
 * contract.txt, and say it in the CHANGELOG. docs/reference/sdk.md ("What 1.0 keeps stable") lists the frozen exports.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { FILE_SUFFIX, testSchema } from "../../src/screen/format.js";
import { CONFIG_NAMES, resolveConfig } from "../../src/runner/config.js";
import { lockPathFor, lockSchema } from "../../src/sdk/lock.js";
import { names, page, sections, tables } from "../helpers/docs-helpers.js";

const posix = (p: string) => p.replaceAll("\\", "/");
/** Code-point order: the same on every OS (localeCompare follows the machine's locale). */
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const REPO = posix(resolve(import.meta.dir, "../.."));
const SRC = `${REPO}/src/`;
const PINNED = resolve(import.meta.dir, "contract.txt");
/** The package's entry points (package.json "exports") and their source. */
const ENTRIES: [entry: string, file: string][] = [
  ["sap-ui-automation", "src/index.ts"],
  ["sap-ui-automation/test", "src/runner/index.ts"],
];

/** The program of both entry points; `edits` change source files' text first (to show what the test catches). */
function program(edits: Record<string, (text: string) => string> = {}, oldProgram?: ts.Program): ts.Program {
  const { config } = ts.readConfigFile(`${REPO}/tsconfig.json`, ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, REPO);
  const host = ts.createCompilerHost(options, true);
  const get = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version, onError, fresh) => {
    const edit = edits[posix(name).slice(REPO.length + 1)];
    if (!edit) return get(name, version, onError, fresh);
    const text = readFileSync(name, "utf8");
    const changed = edit(text);
    if (changed === text) throw new Error(`the edit of ${name} changed nothing`);
    return ts.createSourceFile(name, changed, version, true);
  };
  return ts.createProgram({ rootNames: ENTRIES.map(([, f]) => `${REPO}/${f}`), options: { ...options, noEmit: true }, host, ...(oldProgram ? { oldProgram } : {}) });
}

interface Contract {
  /** The text pinned in contract.txt. */
  text: string;
  /** Frozen export names, per entry point. */
  frozen: Map<string, string[]>;
  /** Frozen signatures that use an @experimental type: "Sap.info uses SessionInfo". */
  experimentalUsed: string[];
}

/** The frozen surface of the program, as text. */
function contract(p: ts.Program): Contract {
  const checker = p.getTypeChecker();
  const inSrc = (s: ts.Symbol) => !!s.declarations?.some((d) => posix(d.getSourceFile().fileName).startsWith(SRC));
  const fileOf = (s: ts.Symbol) => posix(s.declarations?.[0]?.getSourceFile().fileName ?? "").slice(REPO.length + 1);
  const experimental = (s: ts.Symbol) => !!s.declarations?.some((d) => ts.getJSDocTags(d).some((t) => t.tagName.text === "experimental"));
  const hidden = (s: ts.Symbol) =>
    !!s.declarations?.some((d) => (ts.getCombinedModifierFlags(d as ts.Declaration) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) !== 0 || (ts.isClassElement(d) && !!d.name && ts.isPrivateIdentifier(d.name)));
  const readonly = (s: ts.Symbol) => (!!(s.flags & ts.SymbolFlags.GetAccessor) && !(s.flags & ts.SymbolFlags.SetAccessor)) || !!s.declarations?.some((d) => ts.getCombinedModifierFlags(d as ts.Declaration) & ts.ModifierFlags.Readonly);
  const original = (s: ts.Symbol) => (s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s);
  /** A class, interface or alias of src/: a type the contract names, and pins on its own. */
  const namedOf = (t: ts.Type): ts.Symbol | undefined => {
    if (t.aliasSymbol && inSrc(t.aliasSymbol)) return t.aliasSymbol;
    const s = t.getSymbol();
    return s && inSrc(s) && s.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface | ts.SymbolFlags.Enum) ? s : undefined;
  };
  /** Members a frozen type shows: declared in src/, public, not @experimental. */
  const shown = (t: ts.Type) => checker.getPropertiesOfType(t).filter((s) => inSrc(s) && !hidden(s) && !experimental(s));
  const byName = (a: ts.Symbol, b: ts.Symbol) => order(checker.symbolToString(a), checker.symbolToString(b));
  /** A property's or parameter's type as written: `trace?: TraceMode`, not the union with undefined that drops the alias. */
  const declared = (s: ts.Symbol): ts.Type => {
    const d = s.valueDeclaration;
    return d && (ts.isPropertySignature(d) || ts.isPropertyDeclaration(d) || ts.isParameter(d)) && d.type ? checker.getTypeFromTypeNode(d.type) : checker.getTypeOfSymbol(s);
  };

  /** Named types a frozen signature uses, with who used each first. */
  const used = new Map<ts.Symbol, string>();
  let user = "";
  const seen = new Set<ts.Type>();
  function use(t: ts.Type, inside = false): void {
    if (!inside && seen.has(t)) return;
    seen.add(t);
    const named = namedOf(t);
    for (const a of t.aliasTypeArguments ?? []) use(a);
    if (named && !inside) {
      if (!used.has(named)) used.set(named, user);
      return;
    }
    if (t.isUnionOrIntersection()) return t.types.forEach((x) => use(x));
    if (!(t.flags & ts.TypeFlags.Object)) return;
    if ((t as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) checker.getTypeArguments(t as ts.TypeReference).forEach((x) => use(x));
    // Promise, Array, Buffer...: only their type arguments are ours.
    const s = t.getSymbol();
    if (s && !inSrc(s)) return;
    for (const m of shown(t)) use(declared(m));
    for (const sig of [...checker.getSignaturesOfType(t, ts.SignatureKind.Call), ...checker.getSignaturesOfType(t, ts.SignatureKind.Construct)]) signature(sig);
    for (const i of checker.getIndexInfosOfType(t)) use(i.type);
  }
  function signature(sig: ts.Signature, arrow = false): string {
    for (const a of sig.parameters) use(declared(a));
    use(checker.getReturnTypeOfSignature(sig));
    return sigText(sig, arrow);
  }

  /**
   * A type as text. Not checker.typeToString: it lists a union's members in the order the checker made them, which
   * moves when unrelated code changes (`TestFn | TestDetails` one day, `TestDetails | TestFn` the next). Here they are
   * in code-point order, undefined and null last.
   */
  function str(t: ts.Type, top = false): string {
    if (t.aliasSymbol && !top) return `${checker.symbolToString(t.aliasSymbol)}${args(t.aliasTypeArguments ?? [])}`;
    if (t.isUnion()) {
      // `origin`: the union as written (`SurfaceName | SurfaceName[]`), before the checker spread SurfaceName's members into it.
      const origin = (t as { origin?: ts.Type }).origin;
      const parts = (origin?.isUnion() ? origin.types : t.types).map((x) => str(x));
      const bool = parts.includes("true") && parts.includes("false");
      const rest = [...new Set(parts.filter((x) => !(bool && (x === "true" || x === "false"))).concat(bool ? ["boolean"] : []))];
      const last = (x: string) => (x === "undefined" || x === "null" ? 1 : 0);
      return rest.sort((a, b) => last(a) - last(b) || order(a, b)).join(" | ");
    }
    if (t.isIntersection()) return t.types.map((x) => wrap(x)).sort(order).join(" & ");
    if (!(t.flags & ts.TypeFlags.Object)) return t.flags & ts.TypeFlags.TypeParameter ? checker.symbolToString(t.symbol) : checker.typeToString(t);
    if (checker.isArrayType(t)) return `${checker.symbolToString(t.symbol) === "ReadonlyArray" ? "readonly " : ""}${wrap(checker.getTypeArguments(t as ts.TypeReference)[0] as ts.Type)}[]`;
    if (checker.isTupleType(t)) return `[${checker.getTypeArguments(t as ts.TypeReference).map((x) => str(x)).join(", ")}]`;
    const s = t.getSymbol();
    if ((t as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference && s) {
      const own = ((t as ts.TypeReference).target as ts.InterfaceType).typeParameters?.length ?? 0;
      return `${checker.symbolToString(s)}${args(checker.getTypeArguments(t as ts.TypeReference).slice(0, own))}`;
    }
    if (s && s.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface | ts.SymbolFlags.Enum)) return checker.symbolToString(s);
    const calls = checker.getSignaturesOfType(t, ts.SignatureKind.Call);
    const props = checker.getPropertiesOfType(t);
    const index = checker.getIndexInfosOfType(t);
    if (calls.length === 1 && !props.length && !index.length) return sigText(calls[0] as ts.Signature, true);
    const parts = [
      ...calls.map((c) => `${sigText(c)};`),
      ...index.map((i) => `[k: ${str(i.keyType)}]: ${str(i.type)};`),
      ...props.map((m) => `${readonly(m) ? "readonly " : ""}${checker.symbolToString(m)}${optional(m) ? "?" : ""}: ${propText(m)};`),
    ];
    return parts.length ? `{ ${parts.join(" ")} }` : "{}";
  }
  const args = (ts_: readonly ts.Type[]) => (ts_.length ? `<${ts_.map((x) => str(x)).join(", ")}>` : "");
  const wrap = (t: ts.Type) => {
    const s = str(t);
    return (t.isUnionOrIntersection() && !t.aliasSymbol) || s.includes("=>") ? `(${s})` : s;
  };
  const optional = (m: ts.Symbol) => !!(m.flags & ts.SymbolFlags.Optional);
  /** A property's type; for an optional one, without the `| undefined` the `?` already says. */
  const propText = (m: ts.Symbol) => {
    const text = str(declared(m));
    return optional(m) ? text.replace(/ \| undefined$/, "") : text;
  };
  function sigText(sig: ts.Signature, arrow = false): string {
    const typeParams = sig.typeParameters?.map((tp) => {
      const c = tp.getConstraint();
      return `${checker.symbolToString(tp.symbol)}${c ? ` extends ${str(c)}` : ""}`;
    });
    const params = sig.parameters.map((a) => {
      const d = a.valueDeclaration;
      const rest = d && ts.isParameter(d) && d.dotDotDotToken ? "..." : "";
      const opt = d && ts.isParameter(d) && checker.isOptionalParameter(d);
      const text = str(declared(a));
      return `${rest}${a.name}${opt ? "?" : ""}: ${opt ? text.replace(/ \| undefined$/, "") : text}`;
    });
    return `${typeParams?.length ? `<${typeParams.join(", ")}>` : ""}(${params.join(", ")})${arrow ? " =>" : ":"} ${str(checker.getReturnTypeOfSignature(sig))}`;
  }

  /** A class's or interface's members, one line each, by name. */
  function members(owner: string, t: ts.Type): string[] {
    const out = checker.getIndexInfosOfType(t).map((i) => (use(i.type), `  [k: ${str(i.keyType)}]: ${str(i.type)}`));
    for (const m of shown(t).sort(byName)) {
      const name = checker.symbolToString(m);
      user = `${owner}.${name}`;
      const sigs = m.flags & ts.SymbolFlags.Method ? checker.getSignaturesOfType(checker.getTypeOfSymbol(m), ts.SignatureKind.Call) : [];
      const type = declared(m);
      if (sigs.length) for (const sig of sigs) out.push(`  ${name}${signature(sig)}`);
      else out.push(`  ${readonly(m) ? "readonly " : ""}${name}${optional(m) ? "?" : ""}: ${(use(type), propText(m))}`);
    }
    return out;
  }

  /** A function or constant: its call signatures, then its own properties (test.describe.serial), by name. */
  function value(path: string, t: ts.Type, out: string[]): void {
    user = path;
    const sigs = checker.getSignaturesOfType(t, ts.SignatureKind.Call);
    const props = namedOf(t) ? [] : shown(t);
    if (!sigs.length && !props.length) return void out.push(`  ${path}: ${(use(t), str(t))}`);
    for (const sig of sigs) out.push(`  ${path}${signature(sig)}`);
    for (const m of props.sort(byName)) value(`${path}.${checker.symbolToString(m)}`, checker.getTypeOfSymbol(m), out);
  }

  function block(name: string, s: ts.Symbol, where = ""): string[] {
    user = name;
    const d = s.declarations?.[0];
    if (s.flags & ts.SymbolFlags.Class) {
      const base = d && ts.isClassDeclaration(d) ? (d.heritageClauses?.map((h) => ` ${h.getText()}`).join("") ?? "") : "";
      return [`class ${name}${base}${where}`, ...members(name, checker.getDeclaredTypeOfSymbol(s))];
    }
    if (s.flags & ts.SymbolFlags.Interface) return [`interface ${name}${where}`, ...members(name, checker.getDeclaredTypeOfSymbol(s))];
    if (s.flags & ts.SymbolFlags.TypeAlias) {
      const t = checker.getDeclaredTypeOfSymbol(s);
      use(t, true);
      return [`type ${name} = ${str(t, true)}${where}`];
    }
    const out: string[] = [`${s.flags & ts.SymbolFlags.Function ? "function" : "const"} ${name}${where}`];
    value(name, checker.getTypeOfSymbol(s), out);
    return out;
  }

  const exported = new Map<ts.Symbol, string>();
  const frozen = new Map<string, string[]>();
  const lines = ["The SDK and test runner contract for 1.0 (SAP-232), written by test/sdk/contract.test.ts. Everything here is frozen;", "every other export, and every member tagged @experimental, is experimental.", ""];
  for (const [entry, file] of ENTRIES) {
    const source = p.getSourceFile(`${REPO}/${file}`);
    const module = source && checker.getSymbolAtLocation(source);
    if (!module) throw new Error(`no module ${file}`);
    lines.push(`# ${entry}`, "");
    const mine: string[] = [];
    for (const e of checker.getExportsOfModule(module).sort(byName)) {
      const s = original(e);
      if (experimental(s)) continue;
      mine.push(e.name);
      const first = exported.get(s);
      if (first) lines.push(`${e.name}: as in ${first}`, "");
      else exported.set(s, entry), lines.push(...block(e.name, s), "");
    }
    frozen.set(entry, mine);
  }
  // The types the frozen signatures use that the package does not export: pinned too, or a frozen signature could change under its name.
  const experimentalUsed: string[] = [];
  const internal: string[][] = [];
  const done = new Set<ts.Symbol>(exported.keys());
  for (let fresh = [...used.keys()].filter((s) => !done.has(s)); fresh.length; fresh = [...used.keys()].filter((s) => !done.has(s)))
    for (const s of fresh) {
      done.add(s);
      if (experimental(s)) experimentalUsed.push(`${used.get(s)} uses ${checker.symbolToString(s)}`);
      else internal.push(block(checker.symbolToString(s), s, `  [${fileOf(s)}, not exported]`));
    }
  lines.push("# Types the frozen exports use", "");
  for (const b of internal.sort((a, b) => order(a[0] ?? "", b[0] ?? ""))) lines.push(...b, "");
  lines.push(...files());
  return { text: `${lines.join("\n").trimEnd()}\n`, frozen, experimentalUsed: experimentalUsed.sort() };
}

type Json = { [k: string]: unknown };
/** A file format's fields, one per line: `steps[].target?.id: string`; `?` marks an optional field. */
function fields(schema: z.ZodType): string[] {
  const out: string[] = [];
  const walk = (n: Json, path: string) => {
    const props = n.properties as Record<string, Json> | undefined;
    if (props) {
      if (path) out.push(`${path}: object`);
      const required = new Set((n.required as string[] | undefined) ?? []);
      for (const [k, v] of Object.entries(props)) walk(v, `${path ? `${path}.` : ""}${k}${required.has(k) ? "" : "?"}`);
    } else if (n.type === "array") {
      out.push(`${path}: array${n.minItems ? `, at least ${n.minItems}` : ""}`);
      walk(n.items as Json, `${path}[]`);
    } else if (n.type === "object" && typeof n.additionalProperties === "object") {
      const keys = (n.propertyNames as Json | undefined)?.pattern;
      out.push(`${path}: object of any keys${keys ? ` matching ${keys}` : ""}`);
      walk(n.additionalProperties as Json, `${path}.<key>`);
    } else out.push(`${path}: ${scalar(n)}`);
  };
  walk(z.toJSONSchema(schema, { io: "input" }) as Json, "");
  return out;
}

function scalar(n: Json): string {
  if ("const" in n) return JSON.stringify(n.const);
  if (Array.isArray(n.enum)) return n.enum.map((v) => JSON.stringify(v)).join(" | ");
  if (Array.isArray(n.anyOf)) return (n.anyOf as Json[]).map(scalar).join(" | ");
  if (n.type === undefined) return "any";
  const limits = [n.minLength === 1 && "not empty", typeof n.minLength === "number" && n.minLength > 1 && `at least ${n.minLength} characters`, n.pattern !== undefined && `matching ${n.pattern}`, n.minimum !== undefined && `>= ${n.minimum}`, n.exclusiveMinimum !== undefined && `> ${n.exclusiveMinimum}`].filter(Boolean);
  return [String(n.type), ...limits].join(", ");
}

/** The frozen files: the two formats' fields, the config's names and defaults, where a lock goes. */
function files(): string[] {
  const root = posix(resolve("/project"));
  const d = resolveConfig({}, root);
  const rel = (p: string) => posix(p).slice(root.length + 1) || ".";
  return [
    `# ${FILE_SUFFIX} (${testSchema.shape.format.value})`,
    "",
    ...fields(testSchema),
    "",
    `# .sap.lock.json (${lockSchema.shape.format.value})`,
    "",
    `next to its test: orders.sap.ts -> ${lockPathFor("orders.sap.ts")}`,
    ...fields(lockSchema),
    "",
    "# sap.config",
    "",
    `looked for at and above the working folder: ${CONFIG_NAMES.join(", ")}`,
    `defaults: testDir ${rel(d.testDir)}, testMatch ${d.testMatch.map(String).join(" ")}, timeout ${d.timeout}, expectTimeout ${d.expectTimeout}, retries ${d.retries}, reporter ${d.reporter.map(([r]) => r).join(" ")}, outputDir ${rel(d.outputDir)}, use ${JSON.stringify(d.use)}, projects ${JSON.stringify(d.projects)}`,
  ];
}

/** What changed, line by line (a longest-common-subsequence diff): `- ` pinned, `+ ` now; at most 40 lines. */
function changes(pinned: string, now: string): string {
  const a = pinned.split("\n");
  const b = now.split("\n");
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) (lcs[i] as number[])[j] = a[i] === b[j] ? (lcs[i + 1]?.[j + 1] ?? 0) + 1 : Math.max(lcs[i + 1]?.[j] ?? 0, lcs[i]?.[j + 1] ?? 0);
  const out: string[] = [];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length)
    if (i < a.length && j < b.length && a[i] === b[j]) i++, j++;
    else if (j < b.length && (i === a.length || (lcs[i]?.[j + 1] ?? 0) >= (lcs[i + 1]?.[j] ?? 0))) out.push(`+ ${b[j++]}`);
    else out.push(`- ${a[i++]}`);
  return out.slice(0, 40).join("\n");
}

const base = program();
const now = contract(base);

describe("the 1.0 contract (SAP-232)", () => {
  test("the frozen exports, types and file fields are the ones pinned in test/sdk/contract.txt", () => {
    if (process.env.UPDATE_CONTRACT === "1") writeFileSync(PINNED, now.text);
    const pinned = readFileSync(PINNED, "utf8").replaceAll("\r\n", "\n");
    if (pinned !== now.text)
      throw new Error(
        "The 1.0 contract changed (test/sdk/contract.txt):\n" +
          `${changes(pinned, now.text)}\n` +
          "Removing or changing a frozen export, member, type or file field breaks the scripts and files of users: keep it, " +
          "or wait for a major version. A new export is frozen unless its declaration is tagged @experimental: tag it. " +
          "A deliberate addition: run UPDATE_CONTRACT=1 bun test test/sdk/contract.test.ts, review the diff, add it to the CHANGELOG " +
          'and to docs/reference/sdk.md ("What 1.0 keeps stable").',
      );
  });

  test("no frozen signature uses an @experimental type", () => {
    expect(now.experimentalUsed, "Freeze the type (remove @experimental), or mark the member that uses it @experimental").toEqual([]);
  });

  test("the contract names its types the way users import them: no source paths", () => {
    expect(now.text).not.toContain("import(");
    expect(now.text).not.toContain(REPO);
  });

  test("the frozen core is the agreed one: connect, locators, expect, test and hooks, defineConfig", () => {
    expect(now.frozen.get("sap-ui-automation")).toEqual(expect.arrayContaining(["connect", "ConnectOptions", "Sap", "ControlLocator", "GridLocator", "RowLocator", "StatusLocator", "ButtonLocator", "expect", "ExpectError", "Refused", "ActionError", "FORMAT", "LOCK_FORMAT"]));
    expect(now.frozen.get("sap-ui-automation/test")).toEqual(expect.arrayContaining(["test", "expect", "Fixtures", "TestInfo", "defineConfig", "SapConfig", "UseOptions", "ProjectConfig"]));
    // Verified mode, the runner as a library and the MCP server's parts are experimental.
    for (const name of ["runVerified", "Verifier", "Drift", "createServer", "Registry", "Recorder", "replay", "decide", "parseTest", "parseLock"]) expect(now.frozen.get("sap-ui-automation")).not.toContain(name);
    for (const name of ["runTests", "testCommand", "reporters", "resolveConfig", "loadConfig"]) expect(now.frozen.get("sap-ui-automation/test")).not.toContain(name);
  });
});

describe("what the contract test catches", () => {
  // Two edited programs (each takes a second): every change below at once, then an @experimental type a frozen signature uses.
  const changed = contract(
    program(
      {
        "src/sdk/session.ts": (t) => t.replace(/(\n {2}timeout\?: )number;/, "$1string;"),
        "src/sdk/locators.ts": (t) => t.replace(/\n(\s+)async rowCount\(/, "\n$1/** @experimental */\n$1async rowCount("),
        "src/screen/grid.ts": (t) => t.replace(/(export interface RowsFound \{[\s\S]*?\n {2}read: )number;/, "$1string;"),
        "src/runner/index.ts": (t) => `${t}export const extra = 1;\n/** @experimental */\nexport const extraExperimental = 1;\n`,
      },
      base,
    ),
  );
  const taggedType = contract(program({ "src/sdk/locators.ts": (t) => t.replace("export interface StatusState", "/** @experimental */\nexport interface StatusState") }, base));

  test("a frozen field whose type changes, a frozen method marked @experimental, a new export without the tag, a type used but not exported", () => {
    expect(changes(now.text, changed.text).split("\n").sort()).toEqual(
      [
        "-   timeout?: number", // ConnectOptions.timeout
        "+   timeout?: string",
        "-   rowCount(): Promise<number | undefined>", // GridLocator.rowCount, now @experimental
        "+ const extra", // a new export is frozen...
        "+   extra: 1",
        "+ ", // (its block's blank line)
        "-   read: number", // RowsFound.read: what GridLocator.where resolves with
        "+   read: string",
      ].sort(),
    );
    // ...unless it is tagged.
    expect(changed.text).not.toContain("extraExperimental");
  });

  test("a frozen signature that uses an @experimental type", () => {
    expect(taggedType.experimentalUsed.some((u) => u.endsWith(" uses StatusState")), taggedType.experimentalUsed.join("\n")).toBe(true);
  });

  test("a file field that changes, goes or comes", () => {
    const recording = fields(testSchema);
    expect(fields(testSchema.extend({ name: z.number() }))).not.toEqual(recording);
    expect(fields(testSchema.omit({ description: true }))).not.toEqual(recording);
    expect(fields(lockSchema.extend({ extra: z.string().optional() }))).toContain("extra?: string");
  });
});

describe('docs/reference/sdk.md, "What 1.0 keeps stable"', () => {
  const md = sections(page("reference/sdk.md"), 2).get("What 1.0 keeps stable") ?? "";
  const listed = new Set(tables(md).flatMap((t) => t.rows.flatMap((r) => names(r[1] ?? ""))));
  const all = new Set([...now.frozen.values()].flat());

  test("the table names every frozen export", () => {
    expect([...all].filter((n) => !listed.has(n)).sort()).toEqual([]);
  });

  test("an export the table names as stable is frozen, not @experimental", () => {
    const exported = new Set(ENTRIES.flatMap(([, f]) => Object.keys(readExports(f))));
    expect([...listed].filter((n) => exported.has(n) && !all.has(n)).sort()).toEqual([]);
  });
});

/** The names an entry point exports, values and types. */
function readExports(file: string): Record<string, true> {
  const checker = base.getTypeChecker();
  const source = base.getSourceFile(`${REPO}/${file}`);
  const module = source && checker.getSymbolAtLocation(source);
  return Object.fromEntries((module ? checker.getExportsOfModule(module) : []).map((e) => [e.name, true as const]));
}
