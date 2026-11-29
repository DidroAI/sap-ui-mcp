// Exercise the released compiler, standard library and SDK declarations together.
// The caller supplies the installed server entry point. No SAP session is needed.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const server = resolve(process.argv[2]);
const library = mkdtempSync(join(tmpdir(), "sap-packed-workflow-"));
const manifest = process.argv[3] ? JSON.parse(readFileSync(process.argv[3], "utf8")) : undefined;
const workflowTools = ["sap_library", "sap_workflow_save", "sap_workflow_run"];
async function connect(settings) {
  // Resolve the packed extension's own env mappings the way Desktop does.
  const env = manifest ? Object.fromEntries(Object.entries(manifest.server.mcp_config.env).map(([key, value]) => [
    key, value.replace(/\$\{user_config\.([^}]+)\}/g, (_, name) => settings[name] ?? manifest.user_config[name].default),
  ])) : settings;
  const client = new Client({ name: "package-install-test", version: "1" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [server],
    cwd: dirname(server),
    env,
  }));
  return client;
}

// Exercise the execution worker from the installed artifact, including the saved
// module's SDK import. A synthetic surface keeps this runnable on every CI host.
async function runSavedLookup() {
  const { createServer } = await import(pathToFileURL(join(dirname(server), "server.js")).href);
  const { policyFromEnv } = await import(pathToFileURL(join(dirname(server), "core/guard.js")).href);
  const info = { id: "fixture", surface: "webgui", system: "TEST", title: "Display" };
  const screen = "Display order 000042";
  const driver = { info, refresh: async () => info, look: async () => screen, close: async () => {} };
  const surface = { name: info.surface, discover: async () => [info], open: async () => driver };
  process.env.SAP_CODE_TOOLS = "on";
  const { server: mcp } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], record: { dir: library, auto: false, by: "package check" }, structured: true });
  const reader = new Client({ name: "package-workflow-reader", version: "1" });
  const [host, peer] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([mcp.connect(host), reader.connect(peer)]);
    const result = await reader.callTool({ name: "sap_workflow_run", arguments: { name: "packed-lookup", session: info.id } });
    assert.ok(!result.isError, JSON.stringify(result.content));
    assert.deepEqual(result.structuredContent.outputs, { screen });
    const status = await reader.callTool({ name: "sap_library", arguments: { name: "packed-lookup" } });
    assert.match(JSON.stringify(status.content), /Latest attempt: passed/);
  } finally {
    await reader.close();
    await mcp.close();
  }
}

const settings = { SAP_WRITE: "off", SAP_RECORD_DIR: library };
let client;
try {
  client = await connect(settings);
  const defaults = (await client.listTools()).tools.map(tool => tool.name);
  for (const name of workflowTools) assert.ok(!defaults.includes(name), `${name} should require opt-in`);
  await client.close();

  client = await connect({ ...settings, SAP_CODE_TOOLS: "on" });
  const enabled = (await client.listTools()).tools.map(tool => tool.name);
  for (const name of workflowTools) assert.ok(enabled.includes(name), `${name} missing after opt-in`);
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
  const lookup = await client.callTool({ name: "sap_workflow_save", arguments: {
    name: "packed-lookup",
    workflow: { description: "Read the displayed order", inputs: {}, outputs: { screen: "Current SAP view" }, verifies: "The displayed order is returned" },
    code: 'import { test } from "sap-ui-automation/test"; test("lookup", async ({ sap, output }) => { output("screen", await sap.look()); });',
  } });
  assert.ok(!lookup.isError, JSON.stringify(lookup.content));
  await runSavedLookup();
} finally {
  await client?.close();
  rmSync(library, { recursive: true, force: true });
}
