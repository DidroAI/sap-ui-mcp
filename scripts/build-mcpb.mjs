// Builds the Claude Desktop extension: sap-ui-automation-<version>.mcpb at the repository root.
//
//   bun run build && bun run build:mcpb
//
// Stages dist/, package.json, LICENSE, README.md, assets/icon.png and mcpb/manifest.json (its version
// set from package.json) in a temporary folder, installs the production dependencies
// there, then validates, packs and tests the extracted bundle.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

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

  cpSync(join(root, "mcpb", ".mcpbignore"), join(stage, ".mcpbignore"));
  const manifest = JSON.parse(readFileSync(join(root, "mcpb", "manifest.json"), "utf8"));
  manifest.version = pkg.version;
  writeFileSync(join(stage, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  run("npm", ["install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock"], stage);

  run("npx", ["-y", MCPB_CLI, "validate", join(stage, "manifest.json")], stage);
  rmSync(out, { force: true });
  run("npx", ["-y", MCPB_CLI, "pack", stage, out], stage);
  // Use sibling folders so Node cannot resolve files omitted from the archive
  // through the staging install. No live SAP session is needed for a save.
  const extracted = join(work, "extracted");
  run("npx", ["-y", MCPB_CLI, "unpack", out, extracted], stage);
  const client = new Client({ name: "mcpb-install-test", version: "1" });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(extracted, manifest.server.entry_point)],
      cwd: extracted,
      env: { SAP_CODE_TOOLS: "on", SAP_WRITE: "off", SAP_RECORD_DIR: join(work, "library") },
    }));
    const save = code => client.callTool({ name: "sap_workflow_save", arguments: { name: "bundle-check", code } });
    const code = 'import { test } from "sap-ui-automation/test";\ntest("check", async ({ sap }) => { await sap.key("Enter"); });';
    const valid = await save(code);
    assert.ok(!valid.isError, JSON.stringify(valid.content));
    const invalid = await save(code.replace("sap.key(", "sap.missingMethod("));
    assert.equal(invalid.isError, true);
    assert.match(JSON.stringify(invalid.content), /TS2339.*missingMethod/);
  } finally {
    await client.close();
  }
  console.log(`\n${out} (${(statSync(out).size / 1024 / 1024).toFixed(1)} MB)`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
