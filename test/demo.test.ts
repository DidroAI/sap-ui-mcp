/**
 * The demo SAP (SAP_SURFACES=demo), what the tutorial runs on: only when named, alone, and synthetic
 * wherever it shows. Its guard: test/guard-demo.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { doctorReport } from "../src/cli/doctor.js";
import { policyFromEnv } from "../src/core/guard.js";
import { Registry } from "../src/core/registry.js";
import { registerCodeTools } from "../src/record/code-tools.js";
import { Recorder } from "../src/record/recorder.js";
import { DemoSap } from "../src/demo/index.js";
import { connect } from "../src/sdk/index.js";
import { createServer, sessionLine } from "../src/server.js";
import { surfacesFromEnv } from "../src/surfaces.js";

async function server(demo = new DemoSap(), dir = "/nonexistent-demo-test") {
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [demo], record: { dir, auto: false, by: "test" } });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? `<${c.type}>`).join("\n") };
  };
  return { demo, call };
}

describe("opt-in only", () => {
  test("off by default, on every platform, and never one of the defaults", () => {
    for (const platform of ["win32", "linux", "darwin"] as const) {
      expect(surfacesFromEnv({}, platform).map((s) => s.name)).not.toContain("demo");
      expect(surfacesFromEnv({ SAP_SURFACES: "" }, platform).map((s) => s.name)).not.toContain("demo");
    }
  });
  test("SAP_SURFACES=demo: the demo alone", async () => {
    const surfaces = surfacesFromEnv({ SAP_SURFACES: "demo" }, "win32");
    expect(surfaces.map((s) => s.name)).toEqual(["demo"]);
    const [info] = (await surfaces[0]?.discover()) ?? [];
    expect(info).toMatchObject({ id: "demo:1", surface: "demo", system: "DEMO", client: "100", transaction: "SMEN" });
    expect((await surfaces[0]?.doctor())?.[0]).toMatchObject({ ok: true, check: "Demo SAP" });
  });
  test.each(["demo,webgui", "sapgui, DEMO", "fiori,demo,webgui"])("SAP_SURFACES=%s is refused: the demo never sits next to a real surface", (value) => {
    expect(() => surfacesFromEnv({ SAP_SURFACES: value }, "win32")).toThrow("the demo SAP is synthetic and runs alone");
  });
  test.each([{ SAP_BROWSER: "extension" }, { SAP_BROWSER: " Extension " }])("SAP_SURFACES=demo with %o is refused: the extension would offer real systems beside it", (env) => {
    expect(() => surfacesFromEnv({ SAP_SURFACES: "demo", ...env }, "linux")).toThrow("Give the demo an MCP entry of its own");
    // A Chrome endpoint wins over the extension, and the demo looks at no browser: that one is harmless.
    expect(surfacesFromEnv({ SAP_SURFACES: "demo", ...env, SAP_CHROME_CDP: "http://127.0.0.1:9222" }, "linux").map((x) => x.name)).toEqual(["demo"]);
  });
  test("connect({ surface: \"demo\" }) and SAP_SURFACES=demo attach to it; a real surface named beside it is refused", async () => {
    await using a = await connect({ surface: "demo", env: {}, write: "off" });
    expect(a.info.surface).toBe("demo");
    await using b = await connect({ env: { SAP_SURFACES: "demo" }, write: "off" });
    expect(b.info.id).toBe("demo:1");
    await expect(connect({ surface: ["demo", "webgui"], env: {} })).rejects.toThrow("runs alone");
  });
});

describe("synthetic wherever it shows", () => {
  test("the session list: surface demo, system DEMO, and where it is", async () => {
    const [info] = await new DemoSap().discover();
    expect(sessionLine(info!, 0, true)).toMatch(/^1\. \* demo {3}DEMO \(100\) .*\[demo SAP: synthetic, in memory\]  id=demo:1$/);
  });
  test("every screen's header, and SAP Easy Access says what there is to do", async () => {
    const { call } = await server();
    const home = await call("sap_look");
    expect(home.text).toContain("SYSTEM DEMO (100) synthetic");
    expect(home.text).toContain("txtDEMO-HINT  label  Demo SAP, synthetic data.");
    await call("sap_act", { do: "okcode", value: "/nZA03" });
    expect((await call("sap_look")).text).toContain("TRANSACTION ZA03  PROGRAM SAPMZA03  SCREEN 100  SYSTEM DEMO (100) synthetic");
  });
  test("its screens come in the compact view, with handles, and the full view keeps the ids", async () => {
    const { call } = await server();
    await call("sap_act", { do: "okcode", value: "/nZA03" });
    await call("sap_act", { do: "set", id: "ctxtZORD-VBELN", value: "5000" });
    expect((await call("sap_act", { do: "key", key: "Enter" })).text).toContain('ctxtZORD-KUNNR  field  Customer = "2200"  (read-only)');
    expect((await call("sap_look", { full: true })).text).toContain("wnd[0]/usr/subHEAD:SAPMZA03:0301/ctxtZORD-KUNNR  field  Customer");
    expect((await call("sap_look", { id: "ctxtZORD-KUNNR" })).text).toContain('Customer = "2200"');
  });
  test("a screenshot and a new session say why not, and what to do instead", async () => {
    const { call } = await server();
    const shot = await call("sap_screenshot");
    expect([shot.error, shot.text]).toEqual([true, "The demo SAP has no window to take a picture of: sap_look shows its screen."]);
    const open = await call("sap_act", { newSession: "ZA03" });
    expect(open.error).toBe(true);
    expect(open.text).toContain('The demo SAP has one session, "demo:1"');
  });
  test("the SDK reads it like any session", async () => {
    await using sap = await connect({ surface: "demo", env: {}, write: "off", timeout: 500 });
    await sap.okcode("/nZA03");
    await sap.set("ctxtZORD-VBELN", "4900");
    await sap.key("Enter");
    expect(await sap.field("ctxtZORD-KUNNR").value()).toBe("3100");
  });
});

describe("exports of a demo recording", () => {
  test("Gherkin names the demo as synthetic; Cloud ALM, VBS and Playwright, which drive or describe a real system, refuse it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sap-demo-export-"));
    try {
      const { call } = await server(new DemoSap(), dir);
      await call("sap_record", { op: "start", name: "demo display" });
      await call("sap_act", { actions: [{ do: "okcode", value: "/nZA03" }, { do: "set", id: "ctxtZORD-VBELN", value: "5000" }, { do: "key", key: 0 }] });
      await call("sap_record", { op: "stop" });
      const gherkin = await call("sap_record", { op: "export", name: "demo display", to: "gherkin" });
      expect(gherkin.text).toContain("with the demo SAP (synthetic data, SAP_SURFACES=demo)");
      expect(gherkin.text).not.toContain("SAP Fiori");
      for (const to of ["calm", "vbs", "playwright", "playwright-sap"]) {
        const r = await call("sap_record", { op: "export", name: "demo display", to });
        expect([to, r.error, r.text]).toEqual([to, true, expect.stringContaining("was recorded on the demo SAP, which is synthetic")]);
      }
      expect((await call("sap_record", { op: "export", name: "demo display", to: "sap-ts" })).text).toContain('await sap.okcode("/nZA03");');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("workflows on the demo: a pass is kept as verified, and a later failure answers its own failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sap-demo-workflow-"));
  try {
    const policy = policyFromEnv({ SAP_WRITE: "off" });
    const registry = new Registry([new DemoSap()], policy);
    await registry.discover();
    const mcp = new McpServer({ name: "t", version: "0" });
    expect(registerCodeTools(mcp, registry, policy, new Recorder({ dir, auto: false, by: "test" }), undefined, { SAP_CODE_TOOLS: "on" })).toBe(true);
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcp.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    const code = [
      'import { expect, test } from "sap-ui-automation/test";',
      'test("display", async ({ sap, input }) => {',
      '  await sap.okcode("/nZA03");',
      '  await sap.set("ctxtZORD-VBELN", input("order"));',
      '  await sap.key("Enter");',
      '  await expect(sap.field("ctxtZORD-KUNNR")).toHaveValue("2200", { timeout: 300 });',
      "});",
    ].join("\n");
    const workflow = { description: "Display an order", inputs: { order: "Order number" }, verifies: "the customer is 2200" };
    expect((await call("sap_workflow_save", { name: "display", code, workflow })).error).toBe(false);
    const pass = await call("sap_workflow_run", { name: "display", session: "demo:1", variables: { order: "5000" } });
    expect([pass.error, pass.text]).toEqual([false, expect.stringContaining("PASS")]);
    expect((await call("sap_library", { name: "display" })).text).toMatch(/Last verified via MCP: \S+ \(demo, SAP_WRITE=off\)/);
    const fail = await call("sap_workflow_run", { name: "display", session: "demo:1", variables: { order: "4900" } });
    expect(fail.error).toBe(true);
    expect(fail.text).toContain("FAILED");
    expect(fail.text).not.toContain("receipt could not be saved");
    const library = (await call("sap_library", { name: "display" })).text;
    expect(library).toMatch(/Last verified via MCP: \S+ \(demo, SAP_WRITE=off\)\. Latest attempt: (failed|drift)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

test("doctor on the demo: what it looked at, and the tutorial next", async () => {
  const { text, ok } = await doctorReport([new DemoSap()], "0", "linux", 200);
  expect(ok).toBe(true);
  expect(text).toContain("Demo SAP (synthetic)");
  expect(text).not.toContain("SAP GUI for Windows");
  expect(text.split("\n").at(-1)).toStartWith("Ready, on the demo SAP: synthetic data, no SAP system. Follow the tutorial");
});

test("no network and no files: the demo imports nothing but the core's types, the compact view and SAP's key names", () => {
  const source = readFileSync(resolve(import.meta.dir, "../src/demo/index.ts"), "utf8");
  const imports = [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]);
  expect(imports).toEqual(["../core/compact.js", "../core/types.js", "../core/types.js", "../sapgui/keys.js"]);
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  expect(code).not.toMatch(/\b(fetch|require|import)\(|\bprocess\.|\bBun\./);
});
