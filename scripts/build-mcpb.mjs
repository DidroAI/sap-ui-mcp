// Builds the Claude Desktop extension: sap-ui-automation-<version>.mcpb at the repository root.
//
//   bun run build && bun run build:mcpb
//
// Stages dist/, package.json, LICENSE, README.md, assets/icon.png and mcpb/manifest.json (its version
// set from package.json) in a temporary folder, installs the production dependencies
// there, then validates, packs and tests the extracted bundle.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import ts from "typescript";

const MCPB_CLI = "@anthropic-ai/mcpb@2.1.2";
const root = resolve(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

if (!existsSync(join(root, "dist", "cli.js"))) {
  console.error("dist/cli.js is missing: run `bun run build` first.");
  process.exit(1);
}

const win = process.platform === "win32";
const run = (cmd, args, cwd) => execFileSync(win ? `${cmd}.cmd` : cmd, args, { cwd, stdio: "inherit", shell: win });

const work = mkdtempSync(join(tmpdir(), "sap-ui-automation-mcpb-"));
const stage = join(work, "stage");
const out = join(root, `${pkg.name}-${pkg.version}.mcpb`);
try {
  // The compiled server, without source maps.
  cpSync(join(root, "dist"), join(stage, "dist"), { recursive: true, filter: (src) => !src.endsWith(".map") });
  for (const f of ["LICENSE", "README.md"]) cpSync(join(root, f), join(stage, f));
  // The icon Claude Desktop shows for the extension (manifest "icon").
  cpSync(join(root, "assets", "icon.png"), join(stage, "icon.png"));

  // package.json without scripts or dev dependencies: npm installs only what the server needs.
  const { scripts: _scripts, devDependencies: _dev, ...runtime } = pkg;
  writeFileSync(join(stage, "package.json"), `${JSON.stringify(runtime, null, 2)}\n`);

  const manifest = JSON.parse(readFileSync(join(root, "mcpb", "manifest.json"), "utf8"));
  manifest.version = pkg.version;
  writeFileSync(join(stage, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  run("npm", ["install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock"], stage);

  // MCPB normally strips declarations. Restore the transitive types used by
  // the two public SDK entries from this install, plus our private ES library.
  const publicTypes = ["dist/index.d.ts", "dist/runner/index.d.ts"].map(file => join(stage, file));
  const sdk = ts.createProgram(publicTypes, {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: ["node"],
    typeRoots: [join(stage, "node_modules/@types")],
    skipLibCheck: true,
  });
  const declarations = sdk.getSourceFiles()
    .filter(file => file.isDeclarationFile)
    .map(file => relative(stage, file.fileName).split(sep).join("/"))
    .filter(file => file.startsWith("dist/") || file.startsWith("node_modules/"));
  const includes = ["!dist/record/compiler/*.d.ts", ...declarations.map(file => `!${file}`)];
  writeFileSync(join(stage, ".mcpbignore"), includes.join("\n") + "\n");

  run("npx", ["-y", MCPB_CLI, "validate", join(stage, "manifest.json")], stage);
  rmSync(out, { force: true });
  run("npx", ["-y", MCPB_CLI, "pack", stage, out], stage);
  // Use sibling folders so Node cannot resolve files omitted from the archive
  // through the staging install. No live SAP session is needed for a save.
  const extracted = join(work, "extracted");
  run("npx", ["-y", MCPB_CLI, "unpack", out, extracted], stage);
  for (const file of declarations) {
    if (!existsSync(join(extracted, file))) throw new Error(`Desktop bundle is missing SDK declaration: ${file}`);
  }
  execFileSync(process.execPath, [join(root, "scripts/check-packed-workflow.mjs"), join(extracted, manifest.server.entry_point), join(extracted, "manifest.json")], { stdio: "inherit" });
  console.log(`\n${out} (${(statSync(out).size / 1024 / 1024).toFixed(1)} MB)`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
