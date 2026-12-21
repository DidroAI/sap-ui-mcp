import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { createServer } from "../../src/server.js";
import { FakeSurface } from "../helpers/fakes.js";

test("a look step that scrolls a table: the action after it is judged and run on the screen as the look left it", async () => {
  const surface = new FakeSurface("webgui");
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const s = surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA03" }, { view: "VA03 rows 0-9" });
  // Reading rows further down scrolls the table: the compact view now shows them.
  s.lookId = (o) => {
    s.view = `VA03 rows ${o.rows?.from ?? 0}-${o.rows?.to ?? 9}`;
    return `ONE ${o.id}`;
  };
  const r = (await client.callTool({
    name: "sap_act",
    arguments: { actions: [{ do: "set", id: "ctxtA", value: "1" }, { do: "look", id: "tblITEMS", rows: "40-49" }, { do: "set", id: "ctxtB", value: "2" }] },
  })) as { isError?: boolean; content: { text?: string }[] };
  const text = r.content.map((c) => c.text ?? "").join("\n");
  expect(text).not.toContain("did not run");
  expect(text).toContain("Ran 3 actions");
  expect(surface.acts().map((x) => x.id)).toEqual(["ctxtA", "ctxtB"]);
});

for (const write of ["off", "on"] as const)
  test(`a look step that opens a popup ends the batch before the next action (SAP_WRITE=${write})`, async () => {
    const surface = new FakeSurface("webgui");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const s = surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA03" }, { view: "VA03 rows 0-9" });
    // Scrolling the table sent SAP a request, and SAP answered with a popup.
    s.lookId = (o) => {
      s.view = `VA03 rows 40-49\nWINDOW wnd[1]  "Delete item"\nbtnYES  Yes\nbtnNO  No`;
      return `ONE ${o.id}`;
    };
    const r = (await client.callTool({
      name: "sap_act",
      arguments: { actions: [{ do: "set", id: "ctxtA", value: "1" }, { do: "look", id: "tblITEMS", rows: "40-49" }, { do: "key", key: 0 }] },
    })) as { isError?: boolean; content: { text?: string }[] };
    const text = r.content.map((c) => c.text ?? "").join("\n");
    expect(text).toContain("Ran 2 of 3");
    expect(text).toContain('a popup opened ("Delete item")');
    expect(surface.acts().map((x) => x.do)).toEqual(["set"]);
  });

test("a look step that leaves an error in the status bar ends the batch before the next action", async () => {
  const surface = new FakeSurface("webgui");
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "on" }), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const s = surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "VA03" }, { view: "VA03 rows 0-9" });
  s.lookId = (o) => {
    s.view = `VA03 rows 40-49\nsbar  status  E: No more items`;
    return `ONE ${o.id}`;
  };
  const r = (await client.callTool({
    name: "sap_act",
    arguments: { actions: [{ do: "set", id: "ctxtA", value: "1" }, { do: "look", id: "tblITEMS", rows: "40-49" }, { do: "set", id: "ctxtB", value: "2" }] },
  })) as { content: { text?: string }[] };
  const text = r.content.map((c) => c.text ?? "").join("\n");
  expect(text).toContain("Ran 2 of 3");
  expect(surface.acts().map((x) => x.id)).toEqual(["ctxtA"]);
});
