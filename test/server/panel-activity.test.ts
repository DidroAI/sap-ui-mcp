import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/core/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { Ledger } from "../../src/ledger.js";
import { createServer } from "../../src/server.js";
import { FakeSurface } from "../helpers/fakes.js";

const assess = (a: Action): Assessment => ({ risk: "navigate", reason: a.do });

test("the side panel's activity masks secrets as the ledger does, and shows a combo's key", async () => {
  const before = process.env.SAP_PASSWORD;
  process.env.SAP_PASSWORD = "Hunter2-synthetic";
  try {
    const steps: Record<string, unknown>[] = [];
    const surface = new FakeSurface("webgui");
    const systems = { list: async () => [], logon: async () => ({}) as never, panel: () => {}, activity: (e: Record<string, unknown>) => steps.push(e) };
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "on" }), surfaces: [surface], systems });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "SU3" }, { assess });
    const act = (action: Record<string, unknown>) => client.callTool({ name: "sap_act", arguments: { action } });
    await act({ do: "set", id: "txtZ_API_TOKEN", value: "tok-123456" });
    await act({ do: "set", id: "txtNOTE", value: "my Hunter2-synthetic here" });
    await act({ do: "combo", id: "cmbPRIO", key: "HIGH" });
    await act({ do: "set", id: "txtNAME", value: "Smith" });
    expect(steps.map((s) => [s.do, s.value])).toEqual([
      ["set", "***"],
      ["set", "my *** here"],
      ["combo", "HIGH"],
      ["set", "Smith"],
    ]);
  } finally {
    if (before === undefined) delete process.env.SAP_PASSWORD;
    else process.env.SAP_PASSWORD = before;
  }
});

test("the side panel hides a value the ledger learned is secret, wherever it is typed again", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sap-panel-ledger-"));
  try {
    const steps: Record<string, unknown>[] = [];
    const surface = new FakeSurface("webgui");
    const systems = { list: async () => [], logon: async () => ({}) as never, panel: () => {}, activity: (e: Record<string, unknown>) => steps.push(e) };
    const ledger = new Ledger(dir, "mcp", () => new Date("2026-12-09T10:00:00Z"), {});
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "on" }), surfaces: [surface], systems, ledger });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    surface.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "SU3" }, { assess });
    const act = (action: Record<string, unknown>) => client.callTool({ name: "sap_act", arguments: { action } });
    await act({ do: "set", id: "txtZ_API_TOKEN", value: "tok-123456" });
    await act({ do: "set", id: "txtNOTE", value: "tok-123456" });
    expect(steps.map((s) => s.value)).toEqual(["***", "***"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
