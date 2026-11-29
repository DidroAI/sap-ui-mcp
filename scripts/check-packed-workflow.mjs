// Exercise the released compiler, standard library and SDK declarations together.
// The caller supplies the installed server entry point. No SAP session is needed.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const server = resolve(process.argv[2]);
const library = mkdtempSync(join(tmpdir(), "sap-packed-workflow-"));
const client = new Client({ name: "package-install-test", version: "1" });
try {
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [server],
    cwd: dirname(server),
    env: { SAP_CODE_TOOLS: "on", SAP_WRITE: "off", SAP_RECORD_DIR: library },
  }));
  const save = code => client.callTool({ name: "sap_workflow_save", arguments: { name: "package-check", code } });
  const code = [
    'import { test } from "sap-ui-automation/test";',
    'test("check", async ({ sap }) => {',
    '  const screenshot: Buffer = await sap.screenshot();',
    '  await Promise.allSettled([sap.key("Enter")]);',
    '});',
  ].join("\n");
  const valid = await save(code);
  assert.ok(!valid.isError, JSON.stringify(valid.content));
  const invalid = await save(code.replace("sap.key(", "sap.missingMethod(").replace(": Buffer", ": string"));
  assert.equal(invalid.isError, true);
  const diagnostics = JSON.stringify(invalid.content);
  assert.match(diagnostics, /TS2339.*missingMethod/);
  assert.match(diagnostics, /TS2322.*Buffer/);
} finally {
  await client.close();
  rmSync(library, { recursive: true, force: true });
}
