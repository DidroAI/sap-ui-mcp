import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";

test("save attaches only the session actions that the author reviewed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sap-history-"));
  const surface = new FakeSurface("webgui");
  const session = surface.add({ id: "one" }, {
    view: 'TRANSACTION VA03  PROGRAM ZORDER  SCREEN 100\nWINDOW wnd[0]  "Display order"\nsbar  status  E: Order unavailable',
  });
  surface.add({ id: "two" });
  const was = process.env.SAP_CODE_TOOLS;
  process.env.SAP_CODE_TOOLS = "on";
  const { server } = (() => {
    try {
      return createServer({ surfaces: [surface], policy: policyFromEnv({ SAP_WRITE: "off" }), record: { dir, auto: false, by: "test" } });
    } finally {
      if (was === undefined) delete process.env.SAP_CODE_TOOLS;
      else process.env.SAP_CODE_TOOLS = was;
    }
  })();
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
  const draft = async () => {
    const result = await call("sap_record", { op: "code", session: "one", lastSteps: 1 });
    const body = (result.content as { text: string }[])[0]!.text;
    const [comment, ...code] = body.split("\n");
    const prefix = "// sap_workflow_save source: ";
    expect(comment).toStartWith(prefix);
    return { name: "lookup", source: JSON.parse(comment!.slice(prefix.length)), code: code.join("\n") };
  };
  try {
    await call("sap_act", { session: "one", do: "set", id: "field", value: "A" });
    const earlier = await draft();
    await call("sap_act", { session: "one", do: "set", id: "field", value: "B" });
    expect((await call("sap_workflow_save", earlier)).isError).toBe(true);
    expect(await readdir(dir)).toEqual([]);
    const current = await draft();
    const readHistory = async (id: string, options: { includeSdk?: boolean; lastSteps?: number } = {}) => {
      const r = await call("sap_history", { session: id, ...options });
      return (r.content as { text: string }[])[0]!.text;
    };
    expect(await readHistory("two")).toContain("No recent actions");
    const reviewed = JSON.parse(await readHistory("one"));
    const withSdk = JSON.parse(await readHistory("one", { includeSdk: true, lastSteps: 1 }));
    expect(withSdk.entries).toEqual([{ ...reviewed.entries[1], sdk: 'await sap.set("field", "B");' }]);
    expect(reviewed.entries[1]).not.toHaveProperty("sdk");
    expect(withSdk.source).toEqual(current.source);
    const legacy = await call("sap_record", { op: "history", session: "one" });
    expect(JSON.parse((legacy.content as { text: string }[])[0]!.text)).toEqual(reviewed);
    const names = (await client.listTools()).tools.map(tool => tool.name);
    for (const name of ["sap_library", "sap_workflow_save", "sap_workflow_run", "sap_history"]) expect(names).toContain(name);
    for (const name of ["sap_code_library", "sap_code_save", "sap_code_test"]) expect(names).not.toContain(name);
    expect(reviewed.entries.map((e: { action: { value: string } }) => e.action.value)).toEqual(["A", "B"]);
    expect(reviewed.entries[0].outcome).toMatchObject({
      screen: { transaction: "VA03", number: "100", title: "Display order" },
      status: { type: "E", text: "Order unavailable" },
    });
    expect((await call("sap_workflow_save", current)).isError).toBeFalsy();
    const entries = await readdir(join(dir, ".workflows"));
    const evidence = JSON.parse(await readFile(join(dir, ".workflows", entries[0]!), "utf8"));
    expect(evidence.actions).toEqual([{ do: "set", id: "field", value: "B" }]);
    expect(evidence.digest).toEqual(current.source.digest);
    expect(evidence.entries).toEqual(reviewed.entries.slice(-1));
    expect(surface.acts()).toHaveLength(2);
    session.failAct = new Error("Control unavailable");
    expect((await call("sap_act", { session: "one", do: "key", key: 0 })).isError).toBe(true);
    const failed = JSON.parse(await readHistory("one", { includeSdk: true }));
    expect(failed.entries.at(-1).sdk).toBe("await sap.key(0);");
    expect(failed.entries.at(-1).outcome).toEqual({ error: "Control unavailable" });
    const failedSave = await call("sap_workflow_save", { ...current, source: reviewed.source });
    expect(failedSave.isError).toBe(true);
    const saved = await call("sap_workflow_save", { ...current, source: failed.source, workflow: {
      description: "Look up an order", inputs: { order: "Order number" }, verifies: "Order overview",
    } });
    expect(saved.isError).toBeFalsy();
    expect((saved.content as { text: string }[])[0]!.text).toContain('"variables":{"order":"<order>"}');

    expect((await call("sap_code_library", { name: current.name })).isError).toBeFalsy();
    expect((await call("sap_code_save", { ...current, name: "legacy", source: failed.source })).isError).toBeFalsy();
    const legacyRun = await call("sap_code_test", { name: "missing" });
    expect((legacyRun.content as { text: string }[])[0]!.text).toContain('No test "missing"');
    delete session.failAct;
    session.onAct = (action, s) => {
      s.view = `TRANSACTION VA03  PROGRAM ZORDER  SCREEN 100\nWINDOW wnd[0]  "Display order"\nsbar  status  S: ${action.value}`;
    };
    await call("sap_act", { session: "one", actions: [
      { do: "set", id: "field", value: "first" }, { do: "set", id: "field", value: "second" },
    ] });
    const batch = JSON.parse(await readHistory("one")).entries.slice(-2);
    expect(batch.map((e: { outcome: { status: { text: string } } }) => e.outcome.status.text)).toEqual(["first", "second"]);
  } finally {
    await client.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
