import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../src/core/guard.js";
import { createServer } from "../src/server.js";
import { FakeSurface } from "./fakes.js";

test("save attaches only the session actions that the author reviewed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sap-history-"));
  const surface = new FakeSurface("webgui");
  surface.add({ id: "one" });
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
    return { name: "lookup", source: JSON.parse(comment!.slice("// sap_code_save source: ".length)), code: code.join("\n") };
  };
  try {
    await call("sap_act", { session: "one", do: "set", id: "field", value: "A" });
    const earlier = await draft();
    await call("sap_act", { session: "one", do: "set", id: "field", value: "B" });
    expect((await call("sap_code_save", earlier)).isError).toBe(true);
    expect(await readdir(dir)).toEqual([]);
    const current = await draft();
    expect((await call("sap_code_save", current)).isError).toBeFalsy();
    const entries = await readdir(join(dir, ".workflows"));
    const evidence = JSON.parse(await readFile(join(dir, ".workflows", entries[0]!), "utf8"));
    expect(evidence.actions).toEqual([{ do: "set", id: "field", value: "B" }]);
    expect(evidence.digest).toEqual(current.source.digest);
    expect(surface.acts()).toHaveLength(2);
  } finally {
    await client.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
