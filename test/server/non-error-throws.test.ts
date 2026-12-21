import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { createServer } from "../../src/server.js";
import { FakeSurface } from "../helpers/fakes.js";

async function setup() {
  const surface = new FakeSurface("webgui");
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  return { surface, call };
}

// A driver or a browser library can throw something that is not an Error (a string): the agent reads what it said.
for (const thrown of ["the tab crashed", { code: 42 }]) {
  test(`an action that throws ${JSON.stringify(thrown)}: the answer says it, not "undefined"`, async () => {
    const { surface, call } = await setup();
    surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA03" }, { failAct: thrown as unknown as Error });
    const one = await call({ action: { do: "set", id: "ctxtA", value: "1" } });
    const batch = await call({ actions: [{ do: "set", id: "ctxtA", value: "1" }, { do: "set", id: "ctxtB", value: "2" }] });
    for (const r of [one, batch]) {
      expect(r.error).toBe(true);
      expect(r.text).not.toContain("undefined");
      if (typeof thrown === "string") expect(r.text).toContain(thrown);
    }
  });
}
