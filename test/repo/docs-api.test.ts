/**
 * The SDK, test runner and file-format reference pages name every public member, option, fixture, flag and
 * field the code has. Members are read from the source with the TypeScript parser (public only), the file
 * fields from the zod schemas. A failure lists what the page is missing: add it, or make it private.
 *
 * And the documentation's TypeScript (every ```ts block of docs/ and examples/sdk) compiles against the SDK's
 * types. CI checks the same snippets against the packed tarball (scripts/check-doc-snippets.ts in ci.yml).
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { blocksOf, explain, writeSnippets } from "../../scripts/check-doc-snippets.js";
import { parseTest, testSchema } from "../../src/record/format.js";
import { workflowOf } from "../../src/runner/workflow.js";
import * as sdk from "../../src/sdk/index.js";
import { lockSchema, parseLock } from "../../src/sdk/lock.js";
import { test as runnerTest } from "../../src/runner/collect.js";
import { workflowSpec } from "../../src/runner/workflow.js";
import { firstColumn, names, page, sections, sorted, tables } from "../helpers/docs-helpers.js";

const SRC = resolve(import.meta.dir, "../../src");
const REPO = resolve(import.meta.dir, "../..");

/** The public members of a class or the members of an interface, by name, in one source file. */
function members(file: string, name: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(resolve(SRC, file), "utf8"), ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) && node.name?.text === name) {
      for (const m of node.members) {
        if (ts.isConstructorDeclaration(m) || !m.name) continue;
        const mods = ts.canHaveModifiers(m) ? (ts.getModifiers(m) ?? []) : [];
        if (mods.some((x) => x.kind === ts.SyntaxKind.PrivateKeyword || x.kind === ts.SyntaxKind.ProtectedKeyword)) continue;
        // A private name, or a symbol such as [Symbol.asyncDispose] (the page says `await using` for it).
        if (ts.isPrivateIdentifier(m.name) || ts.isComputedPropertyName(m.name)) continue;
        out.push(m.name.getText(source).replace(/^["']|["']$/g, ""));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!out.length) throw new Error(`no members of ${name} in ${file}`);
  return sorted(out);
}

/** The fields of the object type a function is declared to return (`{ control?: …; several?: … }`), in one source file. */
function returnFields(file: string, name: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(resolve(SRC, file), "utf8"), ts.ScriptTarget.Latest, true);
  let out: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name && node.type && ts.isTypeLiteralNode(node.type)) out = node.type.members.flatMap((m) => (m.name ? [m.name.getText(source)] : []));
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!out.length) throw new Error(`no return fields of ${name} in ${file}`);
  return sorted(out);
}

/** Every name in backticks in a part of a page: in tables, headings and text. */
const named = (text: string) => new Set([...names(text), ...[...text.matchAll(/`[^`]*?\b(\w+)\(/g)].map((m) => m[1] ?? "")]);
const missingFrom = (text: string, wanted: string[]) => wanted.filter((w) => !named(text).has(w));

describe("docs/reference/sdk.md", () => {
  const md = page("reference/sdk.md");
  const s = sections(md, 2);
  test("connect(options): every field of ConnectOptions has a row", () => {
    expect(sorted(firstColumn(s.get("connect(options)") ?? "", ["Option", "Field"]))).toEqual(members("sdk/session.ts", "ConnectOptions"));
  });
  test.each([
    ["Sap", "sdk/session.ts"],
    ["ControlLocator", "sdk/locators.ts"],
    ["GridLocator", "sdk/locators.ts"],
    ["StatusLocator", "sdk/locators.ts"],
    ["ButtonLocator", "sdk/locators.ts"],
  ])("%s: every public member is on the page", (name, file) => {
    expect(missingFrom(s.get(name) ?? "", members(file, name))).toEqual([]);
  });
  test("Sap closes with await using", () => {
    expect(s.get("Sap") ?? "").toContain("await using");
  });
  test("expect: every matcher of every subject", () => {
    const all = ["ControlAssertions", "StatusAssertions", "GridAssertions", "SessionAssertions", "ValueAssertions"].flatMap((c) => members("sdk/expect.ts", c));
    expect(missingFrom(s.get("expect") ?? "", sorted(all).filter((m) => m !== "not"))).toEqual([]);
  });
  test("every value the SDK exports is named on the page", () => {
    const values = Object.keys(sdk).filter((k) => k !== "default");
    expect(values.filter((v) => !new RegExp(`\\b${v}\\b`).test(md))).toEqual([]);
  });
  test("findButton: its row names every answer it can give (`{ unloaded }` is not 'none')", () => {
    const row = tables(s.get("Other exports") ?? "")
      .flatMap((t) => t.rows)
      .find((r) => names(r[0] ?? "").includes("findButton"));
    const said = new Set([...(row?.[1] ?? "").matchAll(/`\{\s*(\w+)/g)].map((m) => m[1]));
    expect(returnFields("sdk/locators.ts", "findButton").filter((f) => !said.has(f))).toEqual([]);
  });
});

describe("docs/reference/test-runner.md", () => {
  const md = page("reference/test-runner.md");
  const s = sections(md, 2);
  test("test: every property of the test function", () => {
    const props = Object.keys(runnerTest).concat(Object.keys((runnerTest as unknown as { describe: object }).describe).map((k) => k));
    expect(missingFrom(s.get("test") ?? "", sorted(props))).toEqual([]);
  });
  test("Fixtures: every field a test receives", () => {
    expect(sorted(firstColumn(s.get("Fixtures") ?? "", ["Fixture", "Field", "Name"]))).toEqual(members("runner/collect.ts", "Fixtures"));
  });
  test("defineConfig, use and projects: every field", () => {
    const cfg = sections(md, 3);
    expect(missingFrom(s.get("defineConfig") ?? "", members("runner/config.ts", "SapConfig"))).toEqual([]);
    expect(missingFrom(cfg.get("use") ?? "", members("runner/config.ts", "UseOptions"))).toEqual([]);
    expect(missingFrom(cfg.get("projects") ?? "", members("runner/config.ts", "ProjectConfig"))).toEqual([]);
  });
  test("Command line: every flag the parser takes", () => {
    const parser = readFileSync(resolve(SRC, "runner/cli.ts"), "utf8");
    // Flags the runner passes to Node when it runs itself again are not the user's.
    const NODE = ["--no-warnings", "--experimental-strip-types"];
    const flags = sorted([...parser.matchAll(/"(--[a-z][a-z-]*)"/g)].map((m) => m[1] ?? "")).filter((f) => !NODE.includes(f));
    expect(flags.filter((f) => !named(s.get("Command line") ?? "").has(f))).toEqual([]);
  });
});

/** Every field name of a zod schema, at every depth. */
function fields(schema: z.ZodType, out = new Set<string>()): Set<string> {
  const def = (schema as unknown as { def: { type: string; shape?: Record<string, z.ZodType>; innerType?: z.ZodType; element?: z.ZodType; valueType?: z.ZodType; options?: z.ZodType[]; in?: z.ZodType; out?: z.ZodType } }).def;
  if (def.shape) for (const [k, v] of Object.entries(def.shape)) out.add(k), fields(v, out);
  for (const inner of [def.innerType, def.element, def.valueType, def.in, def.out]) if (inner) fields(inner, out);
  for (const o of def.options ?? []) fields(o, out);
  return out;
}

describe("docs/reference/file-formats.md", () => {
  const md = page("reference/file-formats.md");
  const s = sections(md, 2);
  /** A field counts when its section names it in backticks: in its own row, or in its parent's row (`target`: `id`, `handle`...). */
  const inTables = (text: string) => new Set(tables(text).flatMap((t) => t.rows.flatMap((r) => r.flatMap((c) => names(c)).map((n) => n.replace(/\[\]$/, "").split(".").at(-1) ?? n))));
  test.each([
    ["Recordings (.saptest.json)", testSchema],
    ["Lock files (.sap.lock.json)", lockSchema],
    ["Workflow header (@sap-workflow)", workflowSpec],
  ] as const)("%s: every field of the schema has a row", (title, schema) => {
    const have = inTables(s.get(title) ?? "");
    expect(sorted(fields(schema as z.ZodType)).filter((f) => !have.has(f))).toEqual([]);
  });
  /** The first code block of a language in a section, as written on the page. */
  const block = (title: string, lang: string) => new RegExp("^```" + lang + "\\n([\\s\\S]*?)^```", "m").exec(page("reference/file-formats.md").split(`## ${title}`)[1] ?? "")?.[1] ?? "";
  test("the examples are files the code reads: the recording, the lock and the workflow header parse", () => {
    const recording = parseTest(block("Recordings (.saptest.json)", "json"));
    expect(recording.recorded.surface).toBe("sapgui");
    expect(recording.steps.map((st) => st.action?.do)).toEqual(["okcode", "set", "key"]);
    expect(Object.keys(recording.variables)).toEqual(["order", "soldTo"]);
    expect(recording.steps[2]?.expect?.[0]?.value).toBe("${soldTo}");
    expect(Object.values(parseLock(block("Lock files (.sap.lock.json)", "json")).tests)[0]?.verified.surface).toBe("sapgui");
    const header = workflowOf(block("Workflow header (@sap-workflow)", "ts"));
    expect(header?.inputs).toEqual({ order: "Sales order number" });
    expect(Object.keys(header?.outputs ?? {})).toEqual(["soldTo"]);
  });
});

describe("the docs' TypeScript and the SDK", () => {
  test(
    "every TypeScript block of the docs compiles against the SDK",
    () => {
      const root = mkdtempSync(join(tmpdir(), "sap-doc-snippets-"));
      try {
        // node_modules/sap-ui-automation as an installed package would be, its types from this checkout's source.
        const pkg = join(root, "node_modules", "sap-ui-automation");
        mkdirSync(pkg, { recursive: true });
        const entry = (to: string) => ({ types: to, default: to });
        writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "sap-ui-automation", type: "module", exports: { ".": entry("./index.ts"), "./test": entry("./test.ts") } }));
        writeFileSync(join(pkg, "index.ts"), `export * from ${JSON.stringify(join(REPO, "src", "index.ts"))};\n`);
        writeFileSync(join(pkg, "test.ts"), `export * from ${JSON.stringify(join(REPO, "src", "runner", "index.ts"))};\n`);
        symlinkSync(join(REPO, "node_modules", "@types"), join(root, "node_modules", "@types"), "junction");
        const dir = join(root, "doc-snippets");
        const byFile = writeSnippets(REPO, dir, ["ES2023", "DOM", "DOM.Iterable"]);
        expect(byFile.size).toBeGreaterThan(10);
        const r = spawnSync(process.execPath, [join(REPO, "node_modules", "typescript-build", "bin", "tsc"), "-p", dir], { encoding: "utf8", cwd: dir });
        expect(explain(`${r.stdout}${r.stderr}`, byFile)).toBe("");
        expect(r.status).toBe(0);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    180_000,
  );

  test("a block marked typecheck: skip is left out", () => {
    const md = "```ts\nconst a: number = 1;\n```\n\n<!-- typecheck: skip -->\n```ts\nnot TypeScript\n```\n";
    expect(blocksOf(md).map((b) => b.code)).toEqual(["const a: number = 1;"]);
  });
});
