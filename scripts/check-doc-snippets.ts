// Type-checks the TypeScript of the documentation against the package: every ```ts block of docs/**/*.md
// and every file of examples/sdk. Used two ways:
//
//   bun test test/repo/docs-snippets.test.ts                       against this checkout's source
//   node scripts/check-doc-snippets.ts <repository> [<tsc>]   in a project where the packed package is
//                                                             installed (CI): writes doc-snippets/ and runs tsc
//
// A block is checked as a module of its own (.mts, so top-level await works in any project). A block that
// is not meant to compile on its own (a fragment, another tool's code) says so with `<!-- typecheck: skip -->`
// just before it. Fragments that use a session declare it: `declare const sap: Sap;`.
// No relative imports: Node runs this file as it is (type stripping), outside the repository too.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface Snippet {
  /** Where it comes from, for the error: docs/guides/sdk-tests.md:42 or examples/sdk/check-order.ts. */
  from: string;
  /** The file it is written to, in the snippets folder. */
  file: string;
  code: string;
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "node_modules" || e.name.startsWith(".")) return [];
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

/** The ```ts blocks of one page, but those marked to skip. */
export function blocksOf(markdown: string): { line: number; code: string }[] {
  const lines = markdown.split("\n");
  const out: { line: number; code: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^```(ts|typescript)\s*$/.test(lines[i] ?? "")) continue;
    const close = lines.findIndex((l, j) => j > i && /^```\s*$/.test(l));
    if (close < 0) break;
    let k = i - 1;
    while (k >= 0 && (lines[k] ?? "").trim() === "") k--;
    const skip = /^<!--\s*typecheck:\s*skip\s*-->$/.test((lines[k] ?? "").trim());
    if (!skip) out.push({ line: i + 2, code: lines.slice(i + 1, close).join("\n") });
    i = close;
  }
  return out;
}

export function snippets(repo: string): Snippet[] {
  const out: Snippet[] = [];
  const name = (s: string) => s.replace(/[^\w]+/g, "-").replace(/^-|-$/g, "");
  for (const page of walk(join(repo, "docs")).filter((p) => p.endsWith(".md")).sort()) {
    const rel = relative(repo, page).replace(/\\/g, "/");
    for (const b of blocksOf(readFileSync(page, "utf8"))) out.push({ from: `${rel}:${b.line}`, file: `${name(rel.replace(/\.md$/, ""))}-${b.line}.mts`, code: b.code });
  }
  for (const file of walk(join(repo, "examples", "sdk")).filter((p) => p.endsWith(".ts")).sort()) {
    const rel = relative(repo, file).replace(/\\/g, "/");
    out.push({ from: rel, file: `${name(rel.replace(/\.ts$/, ""))}.mts`, code: readFileSync(file, "utf8") });
  }
  return out;
}

/**
 * Writes the snippets and a tsconfig into `dir` (emptied first); answers the snippets, by file name.
 * `lib` is a Node project's (ES2023); checked against the source instead of the package's .d.ts files,
 * the source's browser code needs "DOM" too.
 */
export function writeSnippets(repo: string, dir: string, lib: string[] = ["ES2023"]): Map<string, Snippet> {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const all = snippets(repo);
  for (const s of all) writeFileSync(join(dir, s.file), `${s.code}\nexport {};\n`);
  const tsconfig = {
    compilerOptions: { target: "ES2023", lib, module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true, skipLibCheck: true, types: ["node"], allowImportingTsExtensions: true },
    include: ["*.mts"],
  };
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify(tsconfig, null, 2));
  return new Map(all.map((s) => [s.file, s]));
}

/** tsc's errors with each snippet's file named by where it comes from in the docs. */
export function explain(output: string, byFile: Map<string, Snippet>): string {
  return output.replace(/^([\w.-]+\.mts)\((\d+),(\d+)\)/gm, (all, file: string, line: string) => {
    const s = byFile.get(file);
    if (!s) return all;
    const [page, start] = s.from.split(":");
    return start ? `${page}:${Number(start) + Number(line) - 1}` : `${s.from}:${line}`;
  });
}

// As a program: node scripts/check-doc-snippets.ts <repository> [<tsc.js>]
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repo = resolve(process.argv[2] ?? ".");
  const tsc = resolve(process.argv[3] ?? "node_modules/typescript/bin/tsc");
  const dir = resolve("doc-snippets");
  const byFile = writeSnippets(repo, dir);
  const r = spawnSync(process.execPath, [tsc, "-p", dir], { encoding: "utf8", cwd: dir });
  if (r.status !== 0) {
    console.error(explain(`${r.stdout}${r.stderr}`, byFile));
    console.error(`The documentation's TypeScript does not compile against the installed package (${byFile.size} snippets).`);
    process.exit(1);
  }
  console.log(`${byFile.size} TypeScript snippets of the documentation compile against the installed package.`);
}
