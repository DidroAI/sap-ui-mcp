/**
 * The demo SAP's guard: its actions go through normalise, assess and decide like any surface's. Under
 * SAP_WRITE=off nothing that may save runs, alone, in a batch or in a replay, and what the demo does not
 * know counts as a write; under on, Save runs. The demo itself: test/demo.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../src/core/guard.js";
import type { Action } from "../src/core/types.js";
import { DemoSap } from "../src/demo/index.js";
import { createServer } from "../src/server.js";

async function server(write: "on" | "off", demo = new DemoSap(), dir = "/nonexistent-guard-demo") {
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [demo], record: { dir, auto: false, by: "test" } });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? `<${c.type}>`).join("\n") };
  };
  return { demo, call };
}

const FILL = [
  { do: "okcode", value: "/nZA01" },
  { do: "set", id: "ctxtZORD-KUNNR", value: "2200" },
  { do: "set", id: "txtZORD-MENGE", value: "1" },
  { do: "key", key: 0 },
];
/** ZA01 filled in and on its overview, where Save is the next step. */
const readyToSave = async (call: Awaited<ReturnType<typeof server>>["call"]) => call("sap_act", { actions: FILL });
const orders = (demo: DemoSap) => [...demo.orders.keys()].sort();

describe("SAP_WRITE=off", () => {
  test.each<[string, Record<string, unknown>]>([
    ["Save by key", { do: "key", key: 11 }],
    ["Save by key name", { do: "key", key: "Control+S" }],
    ["the Save button", { do: "press", id: "btn[11]" }],
    ["a function code", { do: "okcode", value: "/11" }],
    ["a command it does not know", { do: "okcode", value: "=SAVE" }],
    ["a key it does not know", { do: "key", key: 8 }],
  ])("%s is refused, and nothing is saved", async (_, action) => {
    const { demo, call } = await server("off");
    await readyToSave(call);
    expect(demo.screen).toBe("200");
    const r = await call("sap_act", action);
    expect(r.error).toBe(true);
    expect(r.text).toStartWith("Refused:");
    expect(orders(demo)).toEqual(["4900", "5000"]);
  });
  test("a batch stops before a write on a screen it reached itself; marked unseen, the write reaches the guard and is refused", async () => {
    const { demo, call } = await server("off");
    const stopped = await call("sap_act", { actions: [...FILL, { do: "key", key: 11 }] });
    expect(stopped.text.split("\n")[0]).toStartWith("Ran 4 of 5 actions. Stopped:");
    expect(orders(demo)).toEqual(["4900", "5000"]);
    await call("sap_act", { do: "okcode", value: "/nZA01" });
    const unseen = await call("sap_act", { actions: [...FILL.slice(1, 3), { do: "key", key: 0, expect: { screen: "200" } }, { do: "key", key: 11, unseen: true }] });
    expect(unseen.error).toBe(true);
    expect(unseen.text.split("\n")[0]).toMatch(/^Ran 3 of 4 actions\. Stopped: action 4 .*writes are off/);
    expect(demo.screen).toBe("200");
    expect(orders(demo)).toEqual(["4900", "5000"]);
  });
  test("a replay of a recording that saves is refused at the save, and saves nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sap-guard-demo-"));
    try {
      // Recorded where writes are on: the recording's Save is a commit.
      const on = await server("on", new DemoSap(), dir);
      await on.call("sap_record", { op: "start", name: "create order" });
      await readyToSave(on.call);
      await on.call("sap_act", { do: "key", key: 11 });
      await on.call("sap_record", { op: "assert", check: "status", contains: "has been saved" });
      expect((await on.call("sap_record", { op: "stop" })).error).toBe(false);
      expect(orders(on.demo)).toEqual(["4900", "5000", "5001"]);
      // Replayed where writes are off, on a fresh demo.
      const off = await server("off", new DemoSap(), dir);
      const r = await off.call("sap_replay", { name: "create order" });
      expect(r.error).toBe(true);
      expect(r.text).toContain("failed (refused)");
      expect(orders(off.demo)).toEqual(["4900", "5000"]);
      // The same file replayed where writes are on saves again: the replay judges the step on the live screen.
      const again = await server("on", new DemoSap(), dir);
      expect((await again.call("sap_replay", { name: "create order" })).text).toStartWith("PASS");
      expect(orders(again.demo)).toEqual(["4900", "5000", "5001"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("the Enter that acknowledges a save warning is the save, and is refused", async () => {
    const demo = new DemoSap();
    demo.saveWarning = "Delivery date is in the past";
    const on = await server("on", demo);
    await readyToSave(on.call);
    expect((await on.call("sap_act", { do: "key", key: 11 })).text).toContain("W: Delivery date is in the past");
    // The same session, now through a server with writes off: the Enter that would save is refused.
    const off = await server("off", demo);
    const r = await off.call("sap_act", { do: "key", key: 0 });
    expect(r.error).toBe(true);
    expect(r.text).toStartWith("Refused:");
    expect(orders(demo)).toEqual(["4900", "5000"]);
    expect(demo.assess({ do: "key", key: 3 })).toMatchObject({ risk: "navigate" });
  });
  test("Yes on a question is a write; No and Continue are not", () => {
    const demo = new DemoSap();
    demo.popups = [{ title: "Save changes?", text: "Do you want to save?", question: true }];
    expect(demo.assess({ do: "press", id: "btnSPOP-OPTION1" }).risk).toBe("commit");
    expect(demo.assess({ do: "key", key: 0 }).risk).toBe("commit");
    expect(demo.assess({ do: "press", id: "btnSPOP-OPTION2" }).risk).toBe("navigate");
    demo.popups = [{ title: "Information", text: "Rush order" }];
    expect(demo.assess({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }).risk).toBe("navigate");
  });
  test("verbs it does not take are writes to the guard", () => {
    const demo = new DemoSap();
    for (const action of [{ do: "toolbar", id: "x", button: "y" }, { do: "grid", id: "x", row: 0 }, { do: "tree", id: "x" }, { do: "open", app: "#X-y" }, { do: "dblclick", id: "x" }] as Action[])
      expect([action.do, demo.assess(action).risk]).toEqual([action.do, "commit"]);
  });
  test("navigation, typing and reading still run", async () => {
    const { demo, call } = await server("off");
    expect((await readyToSave(call)).error).toBe(false);
    expect(demo.screen).toBe("200");
    expect((await call("sap_act", { do: "key", key: 3 })).error).toBe(false);
    expect((await call("sap_act", { do: "okcode", value: "/nZA03" })).error).toBe(false);
  });
});

describe("SAP_WRITE=on: the Save and Back the screen shows work", () => {
  test.each<[string, Record<string, unknown>]>([
    ["key 11", { do: "key", key: 11 }],
    ["the Save button", { do: "press", id: "btn[11]" }],
    ["the Save button by its full id", { do: "press", id: "wnd[0]/tbar[0]/btn[11]" }],
    ["the command /11", { do: "okcode", value: "/11" }],
  ])("%s saves the order", async (_, action) => {
    const { demo, call } = await server("on");
    await readyToSave(call);
    const r = await call("sap_act", action);
    expect([r.error, r.text]).toEqual([false, expect.stringContaining("S: Order 5001 has been saved")]);
    expect(orders(demo)).toEqual(["4900", "5000", "5001"]);
  });
  test.each<[string, Record<string, unknown>]>([
    ["the Back button", { do: "press", id: "btn[3]" }],
    ["the command /3", { do: "okcode", value: "/3" }],
  ])("%s goes back without saving", async (_, action) => {
    const { demo, call } = await server("on");
    await readyToSave(call);
    expect((await call("sap_act", action)).error).toBe(false);
    expect([demo.transaction, demo.screen]).toEqual(["ZA01", "100"]);
    expect(orders(demo)).toEqual(["4900", "5000"]);
  });
  test("a button the demo does not take says which it does", async () => {
    const { call } = await server("on");
    await call("sap_act", { do: "okcode", value: "/nZA03" });
    const r = await call("sap_act", { do: "dblclick", id: "ctxtZORD-VBELN" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("the demo SAP takes set, check, select, okcode, key, and press on Back, Save and the buttons of popups");
  });
});

test("SAP_WRITE=on: Save runs, in memory only", async () => {
  const { demo, call } = await server("on");
  await readyToSave(call);
  expect((await call("sap_act", { do: "key", key: 11 })).text).toContain("S: Order 5001 has been saved");
  expect(demo.orders.get("5001")).toEqual({ customer: "2200", quantity: "1", rush: false });
  expect(orders(new DemoSap())).toEqual(["4900", "5000"]);
});
