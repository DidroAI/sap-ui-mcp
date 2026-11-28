import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { policyFromEnv } from "../src/core/guard.js";
import type { SessionInfo } from "../src/core/types.js";
import { createServer } from "../src/server.js";
import { FakeSurface, type FakeSession } from "./fakes.js";

const logon = { system: "AAA", client: "100", user: "TEST", url: "https://a.example.invalid/sap/bc/gui/sap/its/webgui" };

async function open(configure: (s: FakeSession) => void, answer?: () => "accept" | "decline") {
  const surface = new FakeSurface("webgui");
  surface.add({ ...logon, id: "source" }, { openWebGuiTab: async () => {
    const child = surface.add({ ...logon, id: "child", transaction: "VA03" });
    configure(child);
    return { id: "child", verified: true };
  } });
  const { server } = createServer({ surfaces: [surface], policy: policyFromEnv({ SAP_WRITE: "confirm" }), structured: true });
  const client = new Client({ name: "test", version: "1" }, { capabilities: answer ? { elicitation: { form: {} } } : {} });
  if (answer) client.setRequestHandler(ElicitRequestSchema, async () => ({ action: answer() }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const result = await client.callTool({ name: "sap_act", arguments: { session: "source", newSession: "VA03" } });
    return { result, actions: surface.acts() };
  } finally {
    await client.close();
    await server.close();
  }
}

const changes: Partial<SessionInfo>[] = [
  { surface: "fiori" }, { system: "BBB" }, { client: "200" }, { user: "SECOND" }, { url: "https://b.example.invalid" },
];
for (const change of changes) {
  test("changing verified tab " + Object.keys(change)[0] + " refuses queued navigation", async () => {
    const { result, actions } = await open(child => Object.assign(child.info, change));
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ sessionOpen: { source: "source", child: "child", outcome: "needs_attention" } });
    expect(actions).toEqual([]);
  });
}

test("redirect during assessment stops the navigation", async () => {
  const { result, actions } = await open(child => {
    child.assess = () => {
      child.info.url = "https://b.example.invalid";
      return { risk: "navigate", reason: "open" };
    };
  });
  expect(result.isError).toBe(true);
  expect(actions).toEqual([]);
});

test("redirect after dispatch cannot be reported as opening the requested transaction", async () => {
  const { result, actions } = await open(child => { child.onAct = () => { child.info.client = "200"; }; });
  expect(actions).toHaveLength(1);
  expect(result.structuredContent).toMatchObject({ sessionOpen: { outcome: "needs_attention" } });
});

test("declining navigation never reports an already-matching transaction as opened", async () => {
  const { result, actions } = await open(child => { child.assess = () => ({ risk: "commit", reason: "may write" }); }, () => "decline");
  expect(actions).toEqual([]);
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({ ran: 0, stopped: { why: "declined" }, sessionOpen: { outcome: "needs_attention" } });
});

test("client acceptance after a redirect cannot authorize a different origin", async () => {
  let pending: FakeSession | undefined;
  const { result, actions } = await open(child => {
    pending = child;
    child.assess = () => ({ risk: "commit", reason: "may write" });
  }, () => {
    if (!pending) throw new Error("Expected a pending navigation");
    pending.info.url = "https://b.example.invalid";
    return "accept";
  });
  expect(actions).toEqual([]);
  expect(result.structuredContent).toMatchObject({ sessionOpen: { outcome: "needs_attention" } });
});
