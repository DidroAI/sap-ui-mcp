/**
 * The demo SAP (SAP_SURFACES=demo), what the tutorial runs on: only when named, alone, and synthetic
 * wherever it shows. Its guard: test/guard-demo.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../src/core/guard.js";
import { DemoSap } from "../src/demo/index.js";
import { connect } from "../src/sdk/index.js";
import { createServer, sessionLine } from "../src/server.js";
import { surfacesFromEnv } from "../src/surfaces.js";

async function server(demo = new DemoSap()) {
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [demo], record: { dir: "/nonexistent-demo-test", auto: false, by: "test" } });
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

test("no network and no files: the demo imports nothing but the core's types, the compact view and SAP's key names", () => {
  const source = readFileSync(resolve(import.meta.dir, "../src/demo/index.ts"), "utf8");
  const imports = [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]);
  expect(imports).toEqual(["../core/compact.js", "../core/types.js", "../core/types.js", "../sapgui/keys.js"]);
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  expect(code).not.toMatch(/\b(fetch|require|import)\(|\bprocess\.|\bBun\./);
});
