/**
 * No module of src imports itself back at load time. A cycle works only while every use across it happens inside
 * a function after both modules loaded; a use at the top level breaks depending on which file is imported first.
 * Type-only imports (`import type`, `{ type X }` alone) and dynamic `import()` are erased or lazy: they do not count.
 *
 * And each folder of src imports only from the folders listed for it (FOLDERS), which all come before it. There, types
 * and `import()` count too: the few that go the other way are named, each with its reason (AGAINST).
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

/** The parts of src that are a folder inside a folder: each surface, and the DIAG decoder, which works without its surface. */
const INNER = /^surfaces\/(?:diag\/decoder(?=\/)|[^/]+)/;

/** The folder of src a module is in (`core`, `surfaces/webgui`), or its own name for a file with none (cli.ts, index.ts, surfaces/index.ts). */
const folderOf = (file: string, root = SRC): string => {
  const p = relative(root, file).replaceAll("\\", "/");
  return INNER.exec(p)?.[0] ?? p.split("/")[0]!;
};

/** What each folder of src imports at load time, as a graph of folders. */
function folderGraph(graph: Map<string, string[]>, root = SRC): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [from, tos] of graph) {
    const a = folderOf(from, root);
    out.set(a, [...new Set([...(out.get(a) ?? []), ...tos.map((t) => folderOf(t, root)).filter((b) => b !== a)])]);
  }
  return out;
}

/**
 * The folders of src, lowest first: what each is for, and the folders it may import from. A folder is never listed for
 * one above it, so no list can make a circle. Add to a list only what the folder's purpose needs; what two folders need
 * goes into one below both. A surface imports another surface only where that pair is listed: a new pair needs a reason.
 */
const FOLDERS: [folder: string, purpose: string, may: string[]][] = [
  ["core", "types, ids, keys, notation, files: what everything needs, with no rule about what SAP does", []],
  ["mask", "SAP_MASK_FIELDS: which values are hidden in what goes out", ["core"]],
  ["guard", "whether an action may run: its normal form, the words, the policy", ["core", "mask"]],
  ["surfaces/browser", "Chrome, its tabs and the extension, for the surfaces in a browser", ["core", "mask"]],
  ["view", "a screen as text and as facts: shortened, compared, searched, read by rows", ["core", "mask", "guard"]],
  ["session", "the sessions of all surfaces, SAP's help, a session that stopped answering", ["core", "mask", "guard"]],
  ["act", "what surrounds an action: batches, late changes, the ledger, OData reads", ["core", "mask", "guard", "view"]],
  ["trace", "the page and the summary of a run", ["core", "mask", "view"]],
  ["surfaces/sapgui", "SAP GUI for Windows through scripting", ["core", "mask", "guard", "view"]],
  ["surfaces/webgui", "SAP GUI for HTML", ["core", "guard", "view", "surfaces/browser"]],
  // Web GUI: the logon cookie that says which system a tab is on.
  ["surfaces/webdynpro", "Web Dynpro ABAP", ["core", "guard", "view", "surfaces/browser", "surfaces/webgui"]],
  // Web GUI and Web Dynpro: the launchpad shows their apps in a frame, read and judged by their own surface.
  ["surfaces/fiori", "Fiori apps and the launchpad", ["core", "mask", "guard", "surfaces/browser", "surfaces/webgui", "surfaces/webdynpro"]],
  ["surfaces/diag/decoder", "SAP GUI's network traffic (DIAG) as screens and text; usable alone", ["core", "view"]],
  // SAP GUI scripting: the PowerShell host both start.
  ["surfaces/diag", "SAP GUI through its network traffic: the router, and input from outside", ["core", "mask", "guard", "surfaces/sapgui", "surfaces/diag/decoder"]],
  ["surfaces/index.ts", "which surfaces run here", ["core", "surfaces/sapgui", "surfaces/webgui", "surfaces/webdynpro", "surfaces/fiori", "surfaces/diag"]],
  ["record", "record, replay, repair, export", ["core", "mask", "guard", "view", "act", "surfaces/sapgui", "surfaces/webgui"]],
  ["sdk", "SAP from code", ["core", "mask", "guard", "view", "session", "act", "surfaces/browser", "surfaces/index.ts", "record"]],
  ["runner", "test files: found, run, reported", ["core", "mask", "guard", "view", "session", "act", "trace", "record", "sdk"]],
  ["mcp", "the MCP server: its tools, answers and transports", ["core", "mask", "guard", "view", "session", "act", "surfaces/browser", "surfaces/sapgui", "surfaces/fiori", "surfaces/index.ts", "record", "sdk", "runner"]],
  ["cli", "the command line, setup and doctor", ["core", "mask", "guard", "view", "session", "act", "trace", "surfaces/browser", "surfaces/sapgui", "surfaces/webgui", "surfaces/webdynpro", "surfaces/fiori", "surfaces/diag", "surfaces/index.ts", "record", "runner", "mcp"]],
  ["index.ts", "what the npm package exports", ["core", "guard", "view", "session", "trace", "surfaces/index.ts", "record", "sdk", "mcp"]],
  ["cli.ts", "the command", ["core", "guard", "session", "act", "trace", "surfaces/browser", "surfaces/index.ts", "runner", "mcp", "cli"]],
];

/** Imports against the lists above, file by file. A `type` one is gone when the code runs; an `import()` runs only when its function does. */
const AGAINST: [kind: "type" | "import()", from: string, to: string, why: string][] = [
  ["type", "surfaces/browser/extension/index.ts", "record/recorder.ts", "the side panel is handed the recorder it starts and stops"],
  ["type", "trace/html.ts", "record/replay.ts", "a trace shows a replay's result"],
  ["type", "record/history.ts", "mcp/structured.ts", "sap_history gives a screen as the tools do"],
  ["type", "record/tidy.ts", "sdk/session.ts", "a tidied recording can be checked on a session of the SDK"],
  ["type", "sdk/collect.ts", "runner/config.ts", "test.use takes the options of the runner's config"],
  ["type", "sdk/collect.ts", "runner/workflow.ts", "a collected test carries its workflow"],
  ["import()", "surfaces/sapgui/person.ts", "record/import-vbs.ts", "SAP GUI's own recorder writes a VBScript, read when it stops"],
  ["import()", "mcp/record-panel.ts", "cli/library.ts", "the side panel's Stop writes the page `library` writes"],
];

type Import = { kind: "load" | "type" | "import()"; from: string; to: string };

/** Every import of a file of `root` by another: at load time, for a type only, or by `import("...")`. Paths below `root`. */
function allImports(root: string): Import[] {
  const out: Import[] = [];
  const rel = (f: string) => relative(root, f).replaceAll("\\", "/");
  for (const f of tsFiles(root)) {
    const add = (kind: Import["kind"], spec: string) => {
      const t = target(f, spec);
      if (t) out.push({ kind, from: rel(f), to: rel(t) });
    };
    const load = loadTimeSpecifiers(f);
    for (const spec of load) add("load", spec);
    const visit = (n: ts.Node): void => {
      if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
        if (!load.includes(n.moduleSpecifier.text)) add("type", n.moduleSpecifier.text);
      } else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument) && ts.isStringLiteral(n.argument.literal)) add("type", n.argument.literal.text);
      else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])) add("import()", n.arguments[0].text);
      ts.forEachChild(n, visit);
    };
    visit(ts.createSourceFile(f, readFileSync(f, "utf8"), ts.ScriptTarget.Latest, false, ts.ScriptKind.TS));
  }
  return out;
}

/** The imports no list allows and no exception names, as a line each. */
function notAllowed(imports: Import[], folders = FOLDERS, against = AGAINST): string[] {
  const may = new Map(folders.map(([folder, , list]) => [folder, list]));
  const dir = (p: string) => folderOf(p, "");
  return imports
    .filter(({ kind, from, to }) => dir(from) !== dir(to) && !may.get(dir(from))?.includes(dir(to)) && !against.some(([k, a, b]) => k === kind && a === from && b === to))
    .map(({ kind, from, to }) => `${from} -> ${to} (${kind}): ${dir(from)} may not import from ${dir(to)}`);
}

describe("import direction", () => {
  const imports = allImports(SRC);

  test("every file of src is in a listed folder, and every listed folder is there", () => {
    const there = new Set(tsFiles(SRC).map((f) => folderOf(f)));
    expect([...there].sort(), "A new folder of src: give it a row in FOLDERS, here and in CONTRIBUTING.md (Where things are)").toEqual(FOLDERS.map(([f]) => f).sort());
  });

  test("a folder may import only from folders before it", () => {
    const names = FOLDERS.map(([f]) => f);
    expect(FOLDERS.flatMap(([folder, , may], i) => may.filter((m) => !names.slice(0, i).includes(m)).map((m) => `${folder}: ${m} does not come before it`))).toEqual([]);
  });

  test("no import goes against the lists", () => {
    expect(imports.length).toBeGreaterThan(1000);
    expect(notAllowed(imports), "Move what both need into a folder below both, or hand it in as an argument").toEqual([]);
  });

  test("every exception and every surface that may import a surface is still in use", () => {
    const gone = AGAINST.filter(([kind, a, b]) => !imports.some((i) => i.kind === kind && i.from === a && i.to === b)).map(([, a, b]) => `${a} -> ${b}`);
    const isSurface = (f: string) => f.startsWith("surfaces/") && f !== "surfaces/index.ts";
    const pairs = FOLDERS.filter(([f]) => isSurface(f)).flatMap(([f, , may]) => may.filter(isSurface).map((m) => [f, m] as const));
    const unused = pairs.filter(([a, b]) => !imports.some((i) => folderOf(i.from, "") === a && folderOf(i.to, "") === b)).map(([a, b]) => `${a} -> ${b}`);
    expect([...gone, ...unused], "Nothing imports so any more: take it off the list").toEqual([]);
  });

  test("the DIAG decoder and router load without the DIAG surface", () => {
    const reach = (start: string): string[] => {
      const seen = new Set([start]);
      for (const f of seen) for (const i of imports) if (i.from === f && i.kind !== "type") seen.add(i.to);
      return [...seen];
    };
    expect(reach("surfaces/diag/router.ts")).toEqual(["surfaces/diag/router.ts"]);
    for (const start of ["surfaces/diag/decoder/index.ts", "surfaces/diag/router-main.ts"])
      expect(reach(start).filter((f) => f === "surfaces/diag/index.ts" || (f.startsWith("surfaces/") && !f.startsWith("surfaces/diag/"))), start).toEqual([]);
  });

  test("an import against the lists is found, of every kind; a named exception holds for its two files and its kind only", () => {
    const dir = mkdtempSync(join(tmpdir(), "import-direction-"));
    try {
      const put = (p: string, text: string) => (mkdirSync(dirname(join(dir, p)), { recursive: true }), writeFileSync(join(dir, p), text));
      put("core/a.ts", 'import { d } from "../guard/d.js";\nexport const a = () => d;\nexport type A = 1;\n');
      put("core/b.ts", 'import type { d } from "../guard/d.js";\nexport const b: typeof d = 1;\n');
      put("core/c.ts", 'export const c = () => import("../guard/d.js");\nexport type C = import("../guard/d.js").D;\n');
      put("guard/d.ts", 'import type { A } from "../core/a.js";\nexport const d: A = 1;\nexport type D = 1;\n');
      put("surfaces/webgui/e.ts", 'import { f } from "../fiori/f.js";\nexport const e = f;\n');
      put("surfaces/fiori/f.ts", 'export { d as f } from "../../guard/d.js";\nexport { g } from "../webgui/g.js";\n');
      put("surfaces/webgui/g.ts", "export const g = 1;\n");
      const found = notAllowed(allImports(dir), FOLDERS, [["type", "core/b.ts", "guard/d.ts", ""], ["type", "core/a.ts", "guard/d.ts", ""]]);
      expect(found.sort()).toEqual([
        "core/a.ts -> guard/d.ts (load): core may not import from guard",
        "core/c.ts -> guard/d.ts (import()): core may not import from guard",
        "core/c.ts -> guard/d.ts (type): core may not import from guard",
        "surfaces/webgui/e.ts -> surfaces/fiori/f.ts (load): surfaces/webgui may not import from surfaces/fiori",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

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
