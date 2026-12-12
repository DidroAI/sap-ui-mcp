/**
 * No module of src imports itself back at load time. A cycle works only while every use across it happens inside
 * a function after both modules loaded; a use at the top level breaks depending on which file is imported first.
 * Type-only imports (`import type`, `{ type X }` alone) and dynamic `import()` are erased or lazy: they do not count.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const SRC = resolve(import.meta.dir, "../src");

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return tsFiles(p);
    return n.endsWith(".ts") && !n.endsWith(".d.ts") ? [p] : [];
  });
}

/** `import ... from "x"`, `export ... from "x"` and `import "x"` at the start of a line, with what they import. */
const STATEMENT = /^[ \t]*(import|export)\s+(?:([\s\S]*?)\s+from\s+)?["']([^"'\n]+)["']/gm;

/** Whether a statement only brings in types: `import type`, `export type`, or braces with only `type X` in them. */
function typeOnly(clause: string | undefined): boolean {
  if (clause === undefined) return false;
  const c = clause.trim();
  if (/^type\s/.test(c)) return true;
  const braces = /^\{([\s\S]*)\}$/.exec(c);
  if (!braces) return false;
  const names = (braces[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return names.length > 0 && names.every((s) => /^type\s/.test(s));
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
    for (const m of readFileSync(f, "utf8").matchAll(STATEMENT)) {
      if (typeOnly(m[2])) continue;
      const t = target(f, m[3] ?? "");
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

describe("import cycles", () => {
  test("no module of src imports itself back at load time", () => {
    const graph = runtimeImports(SRC);
    expect(graph.size).toBeGreaterThan(100);
    const named = cycles(graph).map((c) => c.map((f) => relative(SRC, f).replaceAll("\\", "/")).join(" <-> "));
    expect(named).toEqual([]);
  });

  test("a cycle is found and named; type-only and dynamic imports are not one", () => {
    const dir = mkdtempSync(join(tmpdir(), "import-cycles-"));
    try {
      writeFileSync(join(dir, "a.ts"), 'import { b } from "./b.js";\nexport const a = () => b;\n');
      writeFileSync(join(dir, "b.ts"), 'import {\n  a,\n  type A,\n} from "./a.js";\nexport const b = 1;\nexport const c = () => a;\nexport type A = 1;\n');
      writeFileSync(join(dir, "c.ts"), 'import type { b } from "./b.js";\nimport { type A } from "./d.js";\nexport const c: b = 1;\nexport const f = () => import("./d.js");\n');
      writeFileSync(join(dir, "d.ts"), 'import "./c.js";\nexport type A = 1;\n');
      expect(cycles(runtimeImports(dir)).map((c) => c.map((f) => relative(dir, f)))).toEqual([["a.ts", "b.ts"]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
