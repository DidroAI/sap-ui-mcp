/**
 * No module of src imports itself back at load time. A cycle works only while every use across it happens inside
 * a function after both modules loaded; a use at the top level breaks depending on which file is imported first.
 * Type-only imports (`import type`, `{ type X }` alone) and dynamic `import()` are erased or lazy: they do not count.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const SRC = resolve(import.meta.dir, "../../src");

/** Sorted: readdir order differs between file systems, and the cycles are listed in the order files are visited. */
function tsFiles(dir: string): string[] {
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return tsFiles(p);
    return n.endsWith(".ts") && !n.endsWith(".d.ts") ? [p] : [];
  });
}

/**
 * The specifiers a file imports or re-exports at load time, read from its syntax tree: `import type`, `export type`
 * and braces with only `type X` in them are erased by TypeScript, so they are left out. A regex cannot tell where a
 * statement ends; `export type T = 1;` above an import would swallow it.
 */
function loadTimeSpecifiers(file: string): string[] {
  const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const typeOnlyNames = (els: readonly { isTypeOnly: boolean }[]) => els.length > 0 && els.every((e) => e.isTypeOnly);
  const out: string[] = [];
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st)) {
      const c = st.importClause;
      if (c && (c.isTypeOnly || (!c.name && c.namedBindings && ts.isNamedImports(c.namedBindings) && typeOnlyNames(c.namedBindings.elements)))) continue;
      if (ts.isStringLiteral(st.moduleSpecifier)) out.push(st.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
      if (st.isTypeOnly || (st.exportClause && ts.isNamedExports(st.exportClause) && typeOnlyNames(st.exportClause.elements))) continue;
      out.push(st.moduleSpecifier.text);
    }
  }
  return out;
}

/** The module a relative specifier names: `./a.js` is `./a.ts` (NodeNext); anything else is not a file of src. */
function target(from: string, spec: string): string | undefined {
  if (!spec.startsWith(".")) return undefined;
  const p = resolve(dirname(from), spec);
  for (const c of [p.replace(/\.js$/, ".ts"), p, `${p}.ts`, join(p, "index.ts")]) if (c.endsWith(".ts") && existsSync(c)) return c;
  return undefined;
}

function runtimeImports(root: string): Map<string, string[]> {
  const graph = new Map<string, string[]>();
  for (const f of tsFiles(root)) {
    const out = new Set<string>();
    for (const spec of loadTimeSpecifiers(f)) {
      const t = target(f, spec);
      if (t) out.add(t);
    }
    graph.set(f, [...out]);
  }
  return graph;
}

/** The cycles of a graph: its strongly connected components of two or more modules, or one that imports itself (Tarjan). */
function cycles(graph: Map<string, string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const on = new Set<string>();
  const found: string[][] = [];
  let n = 0;
  const visit = (v: string) => {
    index.set(v, n);
    low.set(v, n++);
    stack.push(v);
    on.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) !== index.get(v)) return;
    const scc: string[] = [];
    let w: string;
    do {
      w = stack.pop()!;
      on.delete(w);
      scc.push(w);
    } while (w !== v);
    if (scc.length > 1 || (graph.get(v) ?? []).includes(v)) found.push(scc.sort());
  };
  for (const v of graph.keys()) if (!index.has(v)) visit(v);
  return found;
}

/** The folder of src a module is in, or its own name for a file right in src (cli.ts, index.ts, surfaces.ts). */
const folderOf = (file: string, root = SRC): string => relative(root, file).replaceAll("\\", "/").split("/")[0]!;

/** What each folder of src imports at load time, as a graph of folders. */
function folderGraph(graph: Map<string, string[]>, root = SRC): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [from, tos] of graph) {
    const a = folderOf(from, root);
    out.set(a, [...new Set([...(out.get(a) ?? []), ...tos.map((t) => folderOf(t, root)).filter((b) => b !== a)])]);
  }
  return out;
}

describe("import cycles", () => {
  test("no module of src imports itself back at load time, and no folder, on any way", () => {
    const graph = runtimeImports(SRC);
    expect(graph.size).toBeGreaterThan(100);
    const named = cycles(graph).map((c) => c.map((f) => relative(SRC, f).replaceAll("\\", "/")).join(" <-> "));
    expect(named).toEqual([]);
    expect(cycles(folderGraph(graph)), "Move what both folders need into one below them: the order is in CONTRIBUTING.md (Where things are)").toEqual([]);
  });

  test("a cycle is found and named; type-only and dynamic imports are not one", () => {
    const dir = mkdtempSync(join(tmpdir(), "import-cycles-"));
    try {
      writeFileSync(join(dir, "a.ts"), 'import { b } from "./b.js";\nexport const a = () => b;\n');
      writeFileSync(join(dir, "b.ts"), 'import {\n  a,\n  type A,\n} from "./a.js";\nexport const b = 1;\nexport const c = () => a;\nexport type A = 1;\n');
      writeFileSync(join(dir, "c.ts"), 'import type { b } from "./b.js";\nimport { type A } from "./d.js";\nexport const c: b = 1;\nexport const f = () => import("./d.js");\n');
      writeFileSync(join(dir, "d.ts"), 'import "./c.js";\nexport type A = 1;\n');
      // A type alias above a runtime re-export or import does not hide it.
      writeFileSync(join(dir, "e.ts"), 'export type T = string;\nexport { f } from "./f.js";\nexport const e = 1;\n');
      writeFileSync(join(dir, "f.ts"), 'export type K = "a" | "b";\nimport { e } from "./e.js";\nexport const f = () => e;\n');
      expect(cycles(runtimeImports(dir)).map((c) => c.map((f) => relative(dir, f)))).toEqual([["a.ts", "b.ts"], ["e.ts", "f.ts"]]);
      // Two folders that import each other through different modules: no module cycle, but one of folders.
      mkdirSync(join(dir, "x"));
      mkdirSync(join(dir, "y"));
      writeFileSync(join(dir, "x", "g.ts"), 'import { h } from "../y/h.js";\nexport const g = () => h;\n');
      writeFileSync(join(dir, "y", "h.ts"), 'export const h = 1;\n');
      writeFileSync(join(dir, "y", "i.ts"), 'import { j } from "../x/j.js";\nexport const i = () => j;\n');
      writeFileSync(join(dir, "x", "j.ts"), 'import type { h } from "../y/h.js";\nexport const j: typeof h = 1;\n');
      const graph = runtimeImports(dir);
      expect(cycles(graph).length).toBe(2);
      expect(cycles(folderGraph(graph, dir))).toContainEqual(["x", "y"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
