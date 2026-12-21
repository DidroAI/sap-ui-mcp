/**
 * The documentation's TypeScript (every ```ts block of docs/ and examples/sdk) compiles against the SDK's
 * types. CI checks the same snippets against the packed tarball (scripts/check-doc-snippets.ts in ci.yml).
 */
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { blocksOf, explain, writeSnippets } from "../../scripts/check-doc-snippets.js";

const REPO = resolve(import.meta.dir, "../..");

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
