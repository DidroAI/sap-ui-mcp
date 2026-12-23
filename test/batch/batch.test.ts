/**
 * sap_act with "actions": several actions, one answer. What ends a batch (an error, another screen, a popup, a
 * warning after a write), what goes on (an error the next actions correct, warnings an Enter raised), and the guard's
 * decision on each action of it. The batch runner on its own (src/batch-runner.ts) is driven by a context of stubs.
 * Synthetic screens on fake surfaces.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { type CallToolResult, ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { idOn, MAX_BATCH, MAX_WARNINGS, parseBatch, shortNote, sinceJudged, staleWrite, stopAfter, unseenWrite } from "../../src/batch.js";
import { type BatchContext, batchRefusal, runBatch } from "../../src/batch-runner.js";
import { normalizeAction } from "../../src/core/action.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { ActionError } from "../../src/core/types.js";
import { parseTest } from "../../src/record/format.js";
import { recorderOptionsFromEnv } from "../../src/record/recorder.js";
import { parseScreen } from "../../src/record/screen.js";
import { createServer } from "../../src/server.js";
import { type FakeSession, FakeSurface } from "../helpers/fakes.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();

/** `canAsk`: the client supports MCP elicitation; the server must still never ask (`asked` collects it). */
async function setup(env: Record<string, string> = {}, canAsk = false) {
  const sap = new FakeSap();
  const dir = await tmp("sapbatch-");
  const { server } = createServer({ recordTools: true, policy: policyFromEnv({ SAP_WRITE: "off", ...env }), surfaces: [sap], record: recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test") });
  const client = new Client({ name: "test", version: "0" }, { capabilities: canAsk ? { elicitation: { form: {} } } : {} });
  const asked: string[] = [];
  if (canAsk)
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      asked.push((request.params as { message: string }).message);
      return { action: "accept" as const };
    });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const batch = (actions: unknown[], more: Record<string, unknown> = {}) => call("sap_act", { actions, ...more });
  return { sap, dir, call, batch, asked };
}

const OPEN = { do: "okcode", value: "/nZA01", expect: { transaction: "ZA01" } };
const CUSTOMER = { do: "set", id: "ctxtZORD-KUNNR", value: "2200" };
const QUANTITY = { do: "set", id: "txtZORD-MENGE", value: "7" };
const ENTER = { do: "key", key: 0 };
const SAVE = { do: "key", key: 11 };
const dos = (sap: FakeSap) => sap.acts.map((a) => (a.do === "key" ? `key ${a.key}` : a.do));

describe("sap_act with actions: several actions, one answer", () => {
  test("a whole transaction in one call: every action runs in order, the screen comes once", async () => {
    const { sap, batch } = await setup({ SAP_WRITE: "on" });
    // The save runs on screen 200, which the agent named but has not seen: it says so with "unseen".
    const r = await batch([OPEN, CUSTOMER, QUANTITY, { ...ENTER, expect: { screen: "200" } }, { ...SAVE, unseen: true }]);
    expect(r.error).toBe(false);
    expect(dos(sap)).toEqual(["okcode", "set", "set", "key 0", "key 11"]);
    expect(r.text.split("\n")[0]).toBe("Ran 5 actions.");
    // The id as the view names it, not its whole path.
    expect(r.text).toContain("2. set ctxtZORD-KUNNR\n");
    // No recording is on: no SDK lines (test/server/surface.test.ts has them while recording).
    expect(r.text).not.toContain("code:");
    expect(r.text).toContain("S: Order 5001 has been saved");
    // One screen in the answer: the last one.
    expect(r.text.match(/^TRANSACTION /gm)?.length).toBe(1);
    expect(sap.orders.get("5001")).toEqual({ customer: "2200", quantity: "7", rush: false });
  });

  test("the fields of the screen in view and the key that sends them: the next screen is the answer", async () => {
    const { sap, call, batch } = await setup();
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    const r = await batch([CUSTOMER, QUANTITY, { do: "check", id: "chkZORD-RUSH" }, ENTER]);
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe("Ran 4 actions.");
    expect(r.text).toContain("SCREEN 200");
    expect(sap.screen).toBe("200");
  });

  test("an error in the status bar ends the batch before the next action", async () => {
    const { sap, call, batch } = await setup({ SAP_WRITE: "on" });
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    const r = await batch([QUANTITY, ENTER, SAVE]);
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe("Ran 2 of 3 actions. Stopped: after action 2, the status bar shows E: Fill in all required fields. Action 3 did not run.");
    expect(r.text).toContain("STATUS E: Fill in all required fields");
    expect(dos(sap)).toEqual(["okcode", "set", "key 0"]);
  });

  test("an error, and the next actions type into the same screen: the batch goes on into them (ME21N, XD01)", async () => {
    const { sap, call, batch } = await setup({ SAP_WRITE: "on" });
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    const r = await batch([QUANTITY, ENTER, CUSTOMER, { ...ENTER, expect: { screen: "200" } }]);
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe("Ran 4 actions.");
    expect(r.text).toContain('2. key Enter (SAP said "E: Fill in all required fields"; the actions after it type into this screen, so the batch went on)');
    expect(dos(sap)).toEqual(["okcode", "set", "key 0", "set", "key 0"]);
    expect(sap.screen).toBe("200");
  });

  test("an error the batch went on through: a write later in it does not run, even marked unseen", async () => {
    const { sap, call, batch } = await setup({ SAP_WRITE: "on" });
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    const r = await batch([QUANTITY, ENTER, CUSTOMER, { ...ENTER, expect: { screen: "200" } }, { ...SAVE, unseen: true }]);
    expect(r.text.split("\n")[0]).toBe('Ran 4 of 5 actions. Stopped: action 5 ({"do":"key","key":11}) did not run: it may write, and SAP showed an error in this batch ("E: Fill in all required fields"). Read the screen below, then send it again. Action 5 did not run.');
    expect(dos(sap)).toEqual(["okcode", "set", "key 0", "set", "key 0"]);
  });

  test("an error the batch went on through: only typing runs until an Enter sends it, not a press, an okcode or another key", async () => {
    for (const later of [SAVE, { do: "press", id: "btn[11]" }, { do: "okcode", value: "/nZA03" }, { do: "key", key: 3 }]) {
      const { sap, call, batch } = await setup({ SAP_WRITE: "on" });
      await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
      const r = await batch([QUANTITY, ENTER, CUSTOMER, later]);
      expect(r.text.split("\n")[0]).toStartWith("Ran 3 of 4 actions. Stopped: action 4 (");
      expect(r.text.split("\n")[0]).toContain(' did not run: SAP shows "E: Fill in all required fields" and it does more than type into that screen. Read the screen below, then send it again.');
      expect(dos(sap)).toEqual(["okcode", "set", "key 0", "set"]);
    }
  });

  test("an error, and the next action is not one that types (a key, a press): the batch ends there as before", async () => {
    for (const next of [ENTER, SAVE, { do: "press", id: "btn[11]" }, { do: "okcode", value: "/nZA03" }]) {
      const { sap, call, batch } = await setup({ SAP_WRITE: "on" });
      await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
      const r = await batch([QUANTITY, ENTER, next, CUSTOMER]);
      expect(r.text.split("\n")[0]).toBe("Ran 2 of 4 actions. Stopped: after action 2, the status bar shows E: Fill in all required fields. Actions 3 to 4 did not run.");
      expect(dos(sap)).toEqual(["okcode", "set", "key 0"]);
    }
  });

  test("a screen the batch did not name ends it: the actions after were written for the screen before", async () => {
    const { sap, call, batch } = await setup({ SAP_WRITE: "on" });
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    const r = await batch([CUSTOMER, QUANTITY, ENTER, SAVE]);
    expect(r.text.split("\n")[0]).toBe('Ran 3 of 4 actions. Stopped: after action 3, the screen changed: it is now ZA01, program SAPMZA01, screen 200 ("Create Order: Overview"). Action 4 did not run.');
    expect(r.text).toContain("SCREEN 200");
    expect(sap.orders.size).toBe(1);
  });

  test("a screen that is not the one expected ends it too", async () => {
    const { sap, call, batch } = await setup({ SAP_WRITE: "on" });
    sap.available = 5;
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    const r = await batch([CUSTOMER, QUANTITY, { ...ENTER, expect: { screen: "200" } }, SAVE]);
    expect(r.text.split("\n")[0]).toBe("Ran 3 of 4 actions. Stopped: after action 3, expected screen 200 (it is 500). Action 4 did not run.");
    expect(r.text).toContain("Availability Control");
    expect(sap.orders.size).toBe(1);
  });

  test("a popup ends the batch, whatever screen was expected: it asks something the agent has not read", async () => {
    const { sap, call, batch } = await setup();
    sap.popupsFor.set("5000", [{ title: "Credit check", text: "Credit limit exceeded. Continue?", question: true }]);
    await call("sap_act", { action: { do: "okcode", value: "/nZA03" } });
    const r = await batch([{ do: "set", id: "ctxtZORD-VBELN", value: "5000" }, { ...ENTER, expect: { screen: "300" } }, { do: "select", id: "tabpT\\02" }]);
    expect(r.text.split("\n")[0]).toBe('Ran 2 of 3 actions. Stopped: after action 2, a popup opened ("Credit check"). Action 3 did not run.');
    expect(r.text).toContain("btnSPOP-OPTION1  button  Yes");
    expect(dos(sap)).toEqual(["okcode", "set", "key 0"]);
  });

  test("a popup a step opened does not end the batch when the next action is a control of that popup and does not write", async () => {
    const { sap, call, batch } = await setup();
    sap.popupsFor.set("5000", [{ title: "Information", text: "Order is blocked for delivery" }]);
    await call("sap_act", { action: { do: "okcode", value: "/nZA03" } });
    const r = await batch([{ do: "set", id: "ctxtZORD-VBELN", value: "5000" }, ENTER, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, { do: "select", id: "tabpT\\02" }]);
    expect(r.text.split("\n")[0]).toBe("Ran 4 actions.");
    expect(r.text).toContain('(a popup opened ("Information"))');
    expect(sap.tab).toBe("T\\02");
  });

  test("SAP-140: an error that was there before a step that sent SAP nothing does not end the batch; the same error after a round trip does", async () => {
    // VA03 document flow (field test 2026-12-15): a tree select done in the page, then the press that would clear the error.
    const stale = await setup();
    await stale.call("sap_act", { action: { do: "okcode", value: "/nZA03" } });
    await stale.batch([{ do: "set", id: "ctxtZORD-VBELN", value: "9" }, ENTER]);
    expect(stale.sap.status).toBe("E: Order 9 does not exist");
    const r = await stale.batch([{ do: "tree", id: "shell", node: "1", how: "select" }, { do: "key", key: 3 }]);
    expect(r.text.split("\n")[0]).toBe("Ran 2 actions.");
    expect(dos(stale.sap).slice(-2)).toEqual(["tree", "key 3"]);
    // An Enter goes to SAP and SAP says the same again: that is its answer, and the batch stops on it.
    const again = await setup();
    await again.call("sap_act", { action: { do: "okcode", value: "/nZA03" } });
    await again.batch([{ do: "set", id: "ctxtZORD-VBELN", value: "9" }, ENTER]);
    const r2 = await again.batch([ENTER, { do: "key", key: 3 }]);
    expect(r2.text.split("\n")[0]).toBe("Ran 1 of 2 actions. Stopped: after action 1, the status bar shows E: Order 9 does not exist. Action 2 did not run.");
  });

  test("SAP-144: whether a step stayed in the page is the driver's fact, not its note's words", async () => {
    // Field test 2026-12-16: #205 reworded Web GUI's tree note, and the check of #202, which read the note, stopped again.
    const go = async (sap: Partial<Pick<FakeSap, "treeNote" | "treeStays">>) => {
      const t = await setup();
      Object.assign(t.sap, sap);
      await t.call("sap_act", { action: { do: "okcode", value: "/nZA03" } });
      await t.batch([{ do: "set", id: "ctxtZORD-VBELN", value: "9" }, ENTER]);
      expect(t.sap.status).toBe("E: Order 9 does not exist");
      return (await t.batch([{ do: "tree", id: "shell", node: "1", how: "select" }, { do: "key", key: 3 }])).text.split("\n")[0];
    };
    expect(await go({})).toBe("Ran 2 actions.");
    expect(await go({ treeNote: "(Kept in the browser until the next step.)" })).toBe("Ran 2 actions.");
    // A note that says nothing was sent, from a driver that does not say so: the error stops the batch, as before #202.
    expect(await go({ treeNote: "Nothing was sent to SAP for this action.", treeStays: false })).toBe("Ran 1 of 2 actions. Stopped: after action 1, the status bar shows E: Order 9 does not exist. Action 2 did not run.");
  });

  test("SAP-140: an error SAP answers a popup's Cancel with does not stop an okcode that leaves the transaction; anything else after it stops", async () => {
    // SE16 "Select Fields for Selection", Cancel: "E: Abend during choice of selection criteria" (field test 2026-12-15, 3 runs).
    const go = async (next: Record<string, unknown>) => {
      const t = await setup();
      t.sap.popupsFor.set("5000", [{ title: "Information", text: "Order is blocked for delivery" }]);
      t.sap.cancelStatus = "E: Abend during choice of selection criteria";
      await t.call("sap_act", { action: { do: "okcode", value: "/nZA03" } });
      await t.batch([{ do: "set", id: "ctxtZORD-VBELN", value: "5000" }, { ...ENTER, expect: { popup: true } }]);
      return { ...t, r: await t.batch([{ do: "key", key: 12, expect: { screen: "*" } }, next]) };
    };
    const left = await go({ do: "okcode", value: "/nZA01" });
    expect(left.r.text.split("\n")[0]).toBe("Ran 2 actions.");
    expect(left.r.text).toContain('1. key Escape (SAP said "E: Abend during choice of selection criteria"; the next action leaves this transaction, so the batch went on)');
    expect(left.sap.transaction).toBe("ZA01");
    const stays = await go({ do: "key", key: 3 });
    expect(stays.r.text.split("\n")[0]).toBe("Ran 1 of 2 actions. Stopped: after action 1, the status bar shows E: Abend during choice of selection criteria. Action 2 did not run.");
    // An error that is not the answer to a closed popup still stops an okcode (the Enter of an initial screen).
    const enter = await setup();
    await enter.call("sap_act", { action: { do: "okcode", value: "/nZA03" } });
    const r = await enter.batch([{ do: "set", id: "ctxtZORD-VBELN", value: "9" }, ENTER, { do: "okcode", value: "/nZA01" }]);
    expect(r.text.split("\n")[0]).toBe("Ran 2 of 3 actions. Stopped: after action 2, the status bar shows E: Order 9 does not exist. Action 3 did not run.");
  });

  test("SAP-140: after an error answered a Cancel, a write later in the batch still waits", async () => {
    const t = await setup({ SAP_WRITE: "on" });
    t.sap.popupsFor.set("5000", [{ title: "Information", text: "Order is blocked for delivery" }]);
    t.sap.cancelStatus = "E: Abend during choice of selection criteria";
    await t.call("sap_act", { action: { do: "okcode", value: "/nZA03" } });
    await t.batch([{ do: "set", id: "ctxtZORD-VBELN", value: "5000" }, { ...ENTER, expect: { popup: true } }]);
    const r = await t.batch([{ do: "key", key: 12 }, OPEN, CUSTOMER, { ...ENTER, expect: { screen: "200" } }, { ...SAVE, unseen: true }]);
    expect(r.text.split("\n")[0]).toStartWith("Ran 4 of 5 actions. Stopped: action 5 ");
    expect(r.text.split("\n")[0]).toContain('SAP showed an error in this batch ("E: Abend during choice of selection criteria")');
    expect(t.sap.orders.size).toBe(1);
  });

  test('"expect":{"popup":true} goes on through a popup the agent knows comes', async () => {
    const { sap, call, batch } = await setup();
    sap.popupsFor.set("5000", [{ title: "Information", text: "Order is blocked for delivery" }]);
    await call("sap_act", { action: { do: "okcode", value: "/nZA03" } });
    const r = await batch([{ do: "set", id: "ctxtZORD-VBELN", value: "5000" }, { ...ENTER, expect: { popup: true } }, ENTER, { do: "select", id: "tabpT\\02" }]);
    expect(r.text.split("\n")[0]).toBe("Ran 4 actions.");
    expect(sap.tab).toBe("T\\02");
  });

  test('a warning after a save ends the batch, "expect":{"status":"W"} or not: a write ends it', async () => {
    const one = await setup({ SAP_WRITE: "on" });
    one.sap.saveWarning = "Delivery date is in the past";
    await one.batch([OPEN, CUSTOMER, { ...ENTER, expect: { screen: "200" } }]);
    const r = await one.batch([SAVE, ENTER]);
    expect(r.text.split("\n")[0]).toBe(
      'Ran 1 of 2 actions. Stopped: after action 1: it may write (SAP said "W: Delivery date is in the past"), and a batch stops after a write. Read SAP\'s message and the screen first; send the write again only if SAP says nothing was saved. Action 2 did not run.',
    );
    expect(one.sap.orders.size).toBe(1);

    const two = await setup({ SAP_WRITE: "on" });
    two.sap.saveWarning = "Delivery date is in the past";
    await two.batch([OPEN, CUSTOMER, { ...ENTER, expect: { screen: "200" } }]);
    const r2 = await two.batch([{ ...SAVE, expect: { status: "W" } }, ENTER]);
    expect(r2.text.split("\n")[0]).toStartWith('Ran 1 of 2 actions. Stopped: after action 1: it may write (SAP said "W: Delivery date is in the past"), and a batch stops after a write.');
    expect(r2.text).toContain('1. key Control+s (SAP said "W: Delivery date is in the past")');
    expect(dos(two.sap).at(-1)).toBe("key 11");
    expect(two.sap.orders.size).toBe(1);
  });

  test("warnings an Enter raised are accepted with Enter, one each, and said; the batch goes on", async () => {
    const { sap, call, batch } = await setup();
    sap.enterWarnings = ["Delivery date is in the past", "Check credit limit"];
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    const r = await batch([CUSTOMER, { ...ENTER, expect: { screen: "200" } }]);
    expect(r.text.split("\n")[0]).toBe("Ran 2 actions.");
    expect(r.text).toContain('2. key Enter (SAP warned "W: Delivery date is in the past", then "W: Check credit limit": Enter accepted each)');
    expect(dos(sap)).toEqual(["okcode", "set", "key 0", "key 0", "key 0"]);
    expect(sap.screen).toBe("200");
  });

  test("SAP_WRITE=off: an Enter the guard judges a write on the warning is not sent; the batch stops on the warning", async () => {
    for (const write of ["off", "on"]) {
      const { sap, call, batch } = await setup({ SAP_WRITE: write });
      sap.enterWarnings = ["Delivery date is in the past"];
      sap.enterOnWarningWrites = true;
      await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
      const r = await batch([CUSTOMER, ENTER, QUANTITY]);
      expect(r.text.split("\n")[0]).toBe("Ran 2 of 3 actions. Stopped: after action 2, the status bar shows W: Delivery date is in the past. Action 3 did not run.");
      expect(dos(sap)).toEqual(["okcode", "set", "key 0"]);
    }
  });

  test("a warning that was there before the Enter (Save raised it) is not accepted by the server", async () => {
    const { sap, batch } = await setup({ SAP_WRITE: "on" });
    sap.saveWarning = "Delivery date is in the past";
    await batch([OPEN, CUSTOMER, { ...ENTER, expect: { screen: "200" } }]);
    await batch([SAVE]);
    expect(sap.orders.size).toBe(1);
    sap.saveWarning = undefined;
    // The agent's own Enter saves (SAP takes it so); nothing after it is sent by the server.
    const n = sap.acts.length;
    await batch([ENTER]);
    expect(sap.acts.length).toBe(n + 1);
  });

  test("a second warning the agent's Enter raised after Save's warning is not accepted by the server", async () => {
    const { sap, call, batch } = await setup({ SAP_WRITE: "on" });
    sap.enterWarnings = ["Check credit limit"];
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    await batch([CUSTOMER]);
    // A warning in the status bar before the agent's Enter, and one after it on the same screen.
    sap.status = "W: Delivery date is in the past";
    const n = sap.acts.length;
    const r = await batch([ENTER]);
    expect(sap.acts.length).toBe(n + 1);
    expect(r.text).toContain("W: Check credit limit");
  });

  test("the same warning again is accepted once; the batch stops on it", async () => {
    const { sap, call, batch } = await setup();
    sap.enterWarnings = ["Check credit limit", "Check credit limit"];
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    const r = await batch([CUSTOMER, ENTER, QUANTITY]);
    expect(dos(sap)).toEqual(["okcode", "set", "key 0", "key 0"]);
    expect(r.text.split("\n")[0]).toContain("the status bar shows W: Check credit limit. Action 3 did not run.");
  });

  test(`at most ${MAX_WARNINGS} warnings are accepted after one Enter; the batch stops on the next`, async () => {
    const { sap, call, batch } = await setup();
    sap.enterWarnings = ["W1", "W2", "W3", "W4"];
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    const r = await batch([CUSTOMER, ENTER, QUANTITY]);
    expect(dos(sap)).toEqual(["okcode", "set", "key 0", "key 0", "key 0", "key 0"]);
    expect(r.text).toContain('(SAP warned "W: W1", then "W: W2", then "W: W3": Enter accepted each)');
    expect(r.text.split("\n")[0]).toContain("the status bar shows W: W4. Action 3 did not run.");
  });

  test("an Enter whose expect names a status keeps its warning: the server sends no Enter", async () => {
    const { sap, call, batch } = await setup();
    sap.enterWarnings = ["Check credit limit"];
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    await batch([CUSTOMER, { ...ENTER, expect: { status: "W" } }]);
    expect(dos(sap)).toEqual(["okcode", "set", "key 0"]);
    expect(sap.status).toBe("W: Check credit limit");
  });

  test("a warning that comes with another screen is not accepted", async () => {
    const { sap, call, batch } = await setup();
    sap.enterWarnings = ["Check credit limit"];
    sap.enterWarningScreen = "200";
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    await batch([CUSTOMER, ENTER]);
    expect(dos(sap)).toEqual(["okcode", "set", "key 0"]);
  });

  test("an accepted warning that leads to a transaction the agent may not work in: the server leaves it, the batch stops and says why", async () => {
    const { sap, call, batch } = await setup({ SAP_ALLOW_TCODES: "ZA01" });
    sap.enterWarnings = ["Check credit limit"];
    sap.afterWarnings = "ZA03";
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    const r = await batch([CUSTOMER, ENTER, QUANTITY]);
    expect(r.error).toBe(true);
    expect(r.text).toContain('action 2 led to a transaction the agent may not work in, after Enter accepted SAP\'s warning "W: Check credit limit": transaction ZA03 is not in SAP_ALLOW_TCODES. The server left it with /n');
    expect(dos(sap)).toEqual(["okcode", "set", "key 0", "key 0", "okcode"]);
    expect(sap.transaction).toBe("SMEN");
  });

  test("a write after warnings the batch accepted does not run: the agent reads them first", async () => {
    const { sap, call, batch } = await setup({ SAP_WRITE: "on" });
    sap.enterWarnings = ["Delivery date is in the past"];
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    const r2 = await batch([CUSTOMER, { ...ENTER, expect: { screen: "200" } }, { ...SAVE, unseen: true }]);
    expect(r2.text.split("\n")[0]).toContain("Stopped: action 3");
    expect(r2.text).toContain("SAP warned in this batch");
    expect(dos(sap)).not.toContain("key 11");
  });

  test("an action SAP does not take ends the batch with the screen as it is", async () => {
    const { sap, call, batch } = await setup();
    await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    const r = await batch([CUSTOMER, { do: "set", id: "ctxtZORD-NOPE", value: "1" }, ENTER]);
    expect(r.error).toBe(true);
    expect(r.text.split("\n")[0]).toBe('Ran 1 of 3 actions. Stopped: action 2 ({"do":"set","id":"ctxtZORD-NOPE","value":"1"}) failed: no control named ctxtZORD-NOPE. Action 3 did not run.');
    expect(r.text).toContain('Customer = "2200"');
    // The fake logs the action it then refuses; the Enter after it never came.
    expect(dos(sap)).not.toContain("key 0");
  });

  test('"show":true gives the screen after that action too: one tab after another in one call', async () => {
    const { call, batch } = await setup();
    await call("sap_act", { action: { do: "okcode", value: "/nZA03" } });
    const r = await batch([{ do: "set", id: "ctxtZORD-VBELN", value: "5000" }, { ...ENTER, expect: { screen: "300" }, show: true }, { do: "select", id: "tabpT\\02" }]);
    expect(r.text.split("\n")[0]).toBe("Ran 3 actions.");
    const shown = r.text.slice(r.text.indexOf("--- the screen after action 2"), r.text.indexOf("\n---\n"));
    expect(shown).toContain("tabpT\\01  tab  Sales (selected)");
    // The last screen is given as what changed since the one shown.
    expect(r.text).toContain("tblITEMS  table");
  });
});

describe("a batch that opens a transaction", () => {
  test("an okcode /n<tcode> first: the batch goes on into that transaction's first screen", async () => {
    const { sap, batch } = await setup();
    const r = await batch([{ do: "okcode", value: "/nZA03" }, { do: "set", id: "ctxtZORD-VBELN", value: "5000" }, ENTER]);
    expect(r.text.split("\n")[0]).toBe("Ran 3 actions.");
    expect(dos(sap)).toEqual(["okcode", "set", "key 0"]);
    expect(r.text).toContain("Display Order 5000");
  });
  test("it still ends when the transaction is not the one named, or SAP answers with an error", async () => {
    const { sap, batch } = await setup();
    const r = await batch([{ do: "okcode", value: "/nZZ99" }, { do: "set", id: "ctxtZORD-VBELN", value: "5000" }]);
    expect(r.text.split("\n")[0]).toStartWith("Ran 1 of 2 actions. Stopped: after action 1, the status bar shows E: Transaction ZZ99 does not exist.");
    expect(dos(sap)).toEqual(["okcode"]);
  });
});

describe("a set on the command field with a command", () => {
  test("runs as that okcode, and its line says so, alone and in a batch", async () => {
    const { sap, call, batch } = await setup();
    const one = await call("sap_act", { do: "set", id: "okcd", value: "/nZA03" });
    expect(one.error).toBe(false);
    expect(one.text).toContain("set on the command field ran as okcode: it submitted, no Enter needed");
    expect(dos(sap)).toEqual(["okcode"]);
    const r = await batch([{ do: "set", id: "wnd[0]/tbar[0]/okcd", value: "/nZA03" }, { do: "set", id: "ctxtZORD-VBELN", value: "5000" }]);
    expect(r.text).toContain("1. okcode /nZA03 (set on the command field ran as okcode");
    // The Enter right after it is skipped as after any okcode: its line says that instead.
    const e = await batch([{ do: "set", id: "okcd", value: "/nZA03" }, ENTER]);
    expect(e.text).toContain("(skipped Enter: okcode already submits)");
    expect(e.text).not.toContain("set on the command field ran as okcode");
  });
});

describe("an Enter right after an okcode", () => {
  test("does not run: the okcode already submitted, and its line says so", async () => {
    const { sap, batch } = await setup();
    const r = await batch([{ do: "okcode", value: "/nZA03" }, ENTER, { do: "set", id: "ctxtZORD-VBELN", value: "5000" }, ENTER]);
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe("Ran 3 actions; 1 Enter skipped.");
    expect(r.text).toContain("(skipped Enter: okcode already submits)");
    // The numbers are those of the list sent: the Enter after the set is action 4.
    expect(r.text).toContain("3. set");
    expect(r.text).toContain("4. key");
    expect(dos(sap)).toEqual(["okcode", "set", "key 0"]);
    expect(r.text).toContain("Display Order 5000");
  });
  test('"Enter" by name and any okcode count; an Enter that says more, or comes later, runs', async () => {
    expect(parseBatch([{ do: "okcode", value: "=SAVE" }, { do: "key", key: "enter" }]).map((s) => [s.n, s.action.do, s.note])).toEqual([[1, "okcode", "(skipped Enter: okcode already submits)"]]);
    // An Enter that only says "whatever comes" (any screen, a popup) is skipped too (SAP GUI FB50, live 2026-11-25: "Enter valid date").
    expect(parseBatch([{ do: "okcode", value: "/nZA03" }, { ...ENTER, expect: { popup: true } }])).toHaveLength(1);
    expect(parseBatch([{ do: "okcode", value: "/nZA03" }, { ...ENTER, expect: { screen: "*" } }])).toHaveLength(1);
    // One that names what it is for runs.
    expect(parseBatch([{ do: "okcode", value: "/nZA03" }, { ...ENTER, expect: { screen: "4001" } }])).toHaveLength(2);
    expect(parseBatch([{ do: "okcode", value: "/nZA03" }, { ...ENTER, expect: { status: "W" } }])).toHaveLength(2);
    expect(parseBatch([{ do: "okcode", value: "/nZA03" }, CUSTOMER, ENTER])).toHaveLength(3);
    expect(parseBatch([{ do: "okcode", value: "/nZA03" }, { do: "look" }, ENTER])).toHaveLength(2);
  });
  test('an Enter with only "show" after an okcode is skipped too, and the okcode shows the screen (SAP-149, SMEN)', () => {
    // Field test 2026-12-16 (s4-easy-access): set okcd /nSESSION_MANAGER, then Enter with show, was refused as a write.
    const steps = parseBatch([{ do: "set", id: "okcd", value: "/nSESSION_MANAGER" }, { ...ENTER, show: true }]);
    expect(steps.map((s) => [s.n, s.action.do, s.note ?? null, s.show])).toEqual([[1, "okcode", "(skipped Enter: okcode already submits)", true]]);
    // "unseen" or an expectation that names something still runs the Enter.
    expect(parseBatch([{ do: "okcode", value: "/nZA03" }, { ...ENTER, show: true, unseen: true }])).toHaveLength(2);
    expect(parseBatch([{ do: "okcode", value: "/nZA03" }, { ...ENTER, show: true, expect: { screen: "4001" } }])).toHaveLength(2);
  });
  test("read steps between the okcode and the Enter do not count: the Enter is still skipped (VF01's extra Enter)", () => {
    const steps = parseBatch([{ do: "okcode", value: "/nVF01" }, { do: "look", id: "tblITEMS", rows: "0-5" }, { do: "look", rows: "6-9" }, ENTER]);
    expect(steps.map((s) => [s.n, s.action.do, s.note ?? null])).toEqual([
      [1, "okcode", "(skipped Enter: okcode already submits)"],
      [2, "look", null],
      [3, "look", null],
    ]);
    // An action between: the Enter runs.
    expect(parseBatch([{ do: "okcode", value: "/nVF01" }, { do: "look", id: "tblITEMS" }, CUSTOMER, ENTER])).toHaveLength(4);
  });
  test("an okcode SAP answers with an error: the answer has the error, and no Enter went after it", async () => {
    const { sap, batch } = await setup();
    const r = await batch([{ do: "okcode", value: "/nZZ99" }, ENTER]);
    expect(r.text.split("\n")[0]).toBe("Ran 1 action; 1 Enter skipped.");
    expect(r.text).toContain("STATUS E: Transaction ZZ99 does not exist");
    expect(dos(sap)).toEqual(["okcode"]);
    // With more after it, the batch stops there, and says the rest did not run.
    const more = await batch([{ do: "okcode", value: "/nZZ99" }, ENTER, CUSTOMER]);
    expect(more.text.split("\n")[0]).toStartWith("Ran 1 of 3 actions. Stopped: after action 1, the status bar shows E: Transaction ZZ99 does not exist. Actions 2 to 3 did not run.");
  });
});

describe("a write goes only to the screen the agent last saw", () => {
  // SAP moved on behind the agent's back (a step answered "nothing was sent" while SAP went on, live
  // 2026-11-20): the agent decided on screen 200, SAP is on screen 100 now.
  async function movedBehind() {
    const t = await setup({ SAP_WRITE: "on" });
    const r = await t.batch([OPEN, CUSTOMER, { ...ENTER, expect: { screen: "200" } }]);
    expect(r.text).toContain("SCREEN 200");
    t.sap.screen = "100";
    return t;
  }

  test("a single write is not run, and the answer is the screen SAP is on", async () => {
    const { sap, call } = await movedBehind();
    const before = sap.acts.length;
    const r = await call("sap_act", SAVE);
    expect(r.error).toBe(true);
    expect(r.text).toStartWith("Not run: it may write, and SAP is not on the screen you last saw: it is now ZA01, program SAPMZA01, screen 100");
    expect(r.text).toContain("SCREEN 100");
    expect(sap.acts.length).toBe(before);
    // The agent has now seen that screen: the same action again runs.
    const again = await call("sap_act", SAVE);
    expect(again.text).not.toContain("Not run");
    expect(sap.acts.length).toBe(before + 1);
  });

  test("the first write of a batch is held to it too", async () => {
    const { sap, batch } = await movedBehind();
    const before = sap.acts.length;
    const r = await batch([SAVE, { do: "okcode", value: "/nZA03" }]);
    expect(r.text.split("\n")[0]).toStartWith('Ran 0 of 2 actions. Stopped: action 1 ({"do":"key","key":11}) did not run: it may write, on a screen you have not seen in this batch');
    expect(sap.acts.length).toBe(before);
  });

  test("an action that does not write is not held: the agent's ids fail by themselves if they are gone", async () => {
    const { sap, call } = await movedBehind();
    const r = await call("sap_act", { do: "key", key: 0 });
    expect(r.text).not.toContain("Not run");
    expect(dos(sap).at(-1)).toBe("key 0");
  });

  test("with no screen shown yet there is nothing to compare: the write runs", async () => {
    const { sap, call } = await setup({ SAP_WRITE: "on" });
    const r = await call("sap_act", SAVE);
    expect(r.text).not.toContain("Not run");
    expect(dos(sap)).toEqual(["key 11"]);
  });
});

describe("a batch and the guard: each action has its own decision", () => {
  test("a write on a screen the agent has not seen in the batch does not run; the answer is that screen", async () => {
    const { sap, batch } = await setup({ SAP_WRITE: "on" });
    const r = await batch([OPEN, CUSTOMER, QUANTITY, { ...ENTER, expect: { screen: "200" } }, SAVE]);
    expect(r.error).toBe(false);
    expect(dos(sap)).toEqual(["okcode", "set", "set", "key 0"]);
    expect(r.text.split("\n")[0]).toBe('Ran 4 of 5 actions. Stopped: action 5 ({"do":"key","key":11}) did not run: it may write, on a screen you have not seen in this batch (ZA01, program SAPMZA01, screen 200 ("Create Order: Overview")). Read the screen below, then send it, or mark the step "unseen": true when you know that screen. Action 5 did not run.');
    expect(r.text).toContain("SCREEN 200");
    expect(sap.orders.size).toBe(1);
    // Sent again on the screen it has now seen: it runs.
    const again = await batch([SAVE]);
    expect(again.text).toContain("S: Order 5001 has been saved");
  });
  test("writes off: the batch runs up to the save, which is refused", async () => {
    const { sap, batch } = await setup();
    const r = await batch([OPEN, CUSTOMER, { ...ENTER, expect: { screen: "200" } }, SAVE, { do: "okcode", value: "/nZA03", expect: { transaction: "ZA03" } }]);
    expect(r.error).toBe(true);
    expect(r.text.split("\n")[0]).toContain('Ran 3 of 5 actions. Stopped: action 4 ({"do":"key","key":11}) was refused: this action may write to SAP (key 11: Save) and writes are off.');
    expect(r.text.split("\n")[0]).toEndWith("Action 5 did not run.");
    expect(dos(sap)).toEqual(["okcode", "set", "key 0"]);
    expect(r.text).toContain("SCREEN 200");
  });

  test("SAP_WRITE=confirm (removed, read as off): the save is refused, ends the batch and says confirm was removed", async () => {
    const { sap, batch } = await setup({ SAP_WRITE: "confirm" }, true);
    const r = await batch([OPEN, CUSTOMER, { ...ENTER, expect: { screen: "200" } }, { ...SAVE, unseen: true }, { do: "okcode", value: "/nZA03", expect: { transaction: "ZA03" } }]);
    expect(r.error).toBe(true);
    expect(r.text.split("\n")[0]).toStartWith('Ran 3 of 5 actions. Stopped: action 4 ({"do":"key","key":11}) was refused: this action may write to SAP (key 11: Save) and writes are off.');
    expect(r.text.split("\n")[0]).toContain("SAP_WRITE=confirm was removed and now means off");
    expect(r.text.split("\n")[0]).toEndWith("Action 5 did not run.");
    expect(sap.orders.size).toBe(1);
    expect(dos(sap)).toEqual(["okcode", "set", "key 0"]);
  });

  test("writes on (the default): the save runs in the batch with no question, and the batch stops after it", async () => {
    const { sap, batch, asked } = await setup({ SAP_WRITE: "" }, true);
    const r = await batch([OPEN, CUSTOMER, { ...ENTER, expect: { screen: "200" } }, { ...SAVE, unseen: true }, { do: "okcode", value: "/nZA03" }]);
    expect(r.error).toBe(false);
    expect(asked).toEqual([]);
    expect(r.text.split("\n")[0]).toStartWith('Ran 4 of 5 actions. Stopped: after action 4: it may write (SAP said "S: Order 5001 has been saved"), and a batch stops after a write.');
    expect(r.text.split("\n")[0]).toEndWith("Action 5 did not run.");
    expect(sap.orders.size).toBe(2);
    expect(sap.transaction).toBe("ZA01");
  });

  test("a read step changes no verdict (SAP-58): the save after it is still held to the screen the agent saw, and refused when writes are off", async () => {
    const LOOK = { do: "look", id: "ctxtZORD-KUNNR" };
    const on = await setup({ SAP_WRITE: "on" });
    const r = await on.batch([OPEN, CUSTOMER, { ...ENTER, expect: { screen: "200" } }, LOOK, SAVE]);
    expect(r.text.split("\n")[0]).toStartWith('Ran 4 of 5 actions. Stopped: action 5 ({"do":"key","key":11}) did not run: it may write, on a screen you have not seen in this batch');
    expect(r.text).toContain('--- 4. sap_look {"id":"ctxtZORD-KUNNR"}');
    expect(on.sap.orders.size).toBe(1);
    const off = await setup();
    const o = await off.batch([OPEN, CUSTOMER, { ...ENTER, expect: { screen: "200" } }, LOOK, { ...SAVE, unseen: true }]);
    expect(o.error).toBe(true);
    expect(o.text.split("\n")[0]).toStartWith('Ran 4 of 5 actions. Stopped: action 5 ({"do":"key","key":11}) was refused: this action may write to SAP (key 11: Save) and writes are off.');
    expect(dos(off.sap)).toEqual(["okcode", "set", "key 0"]);
    // Only reads: they run under off, and nothing acts.
    const reads = await off.batch([LOOK, { do: "look", id: "txtZORD-MENGE", rows: "0-3" }]);
    expect(reads.error).toBe(false);
    expect(reads.text.split("\n")[0]).toBe("Ran 2 actions.");
    expect(dos(off.sap)).toEqual(["okcode", "set", "key 0"]);
  });

  test("what needs no screen to be refused is refused before anything runs", async () => {
    const { sap, call, batch } = await setup({ SAP_WRITE: "on", SAP_BLOCK_TCODES: "ZA03" });
    for (const [bad, why] of [
      [{ do: "set", id: "okcd", value: "ZA03" }, "command field"],
      // A command typed into the command field is that okcode: the lists judge it.
      [{ do: "set", id: "okcd", value: "/nZA03" }, "ZA03 is blocked"],
      [{ do: "okcode", value: "/nZA03" }, "ZA03 is blocked"],
      // The transaction a launchpad's Shell-startGUI would start, too.
      [{ do: "okcode", value: "#Shell-startGUI?sap-ui2-tcode=ZA03" }, "ZA03 is blocked"],
      [{ do: "open", app: "#Shell-startGUI?sap-ui2-tcode=/n%20ZA03" }, "ZA03 is blocked"],
      [{ do: "okcode", value: "/oZA01" }, "opens a new session"],
      [{ do: "key", key: 0, expect: { screeen: "1" } }, '"expect" has no "screeen"'],
    ] as const) {
      const r = await batch([OPEN, CUSTOMER, bad]);
      expect([why, r.error]).toEqual([why, true]);
      expect(r.text).toContain(why);
      expect(r.text.toLowerCase()).toContain("action 3 of 3");
      expect(r.text).toEndWith("Nothing ran.");
    }
    // A "do" no surface knows is refused with the list of the ones there are, before anything runs.
    const unknown = await batch([OPEN, CUSTOMER, { do: "eval", id: "x" }]);
    expect(unknown.error).toBe(true);
    expect(unknown.text).toContain('Action 3 of 3: Unknown action "eval"');
    expect(sap.acts).toEqual([]);
    expect((await batch(Array.from({ length: MAX_BATCH + 1 }, () => ENTER))).text).toContain(`${MAX_BATCH} actions at most`);
    expect((await call("sap_act", { action: ENTER, actions: [ENTER] })).text).toBe('Send one action ("do" and its fields) or "actions", not both.');
    expect((await call("sap_act", { ...ENTER, actions: [CUSTOMER, ENTER] })).error).toBe(true);
    // A step's own key next to "actions" (a top-level "expect" is taken for the last action, see below): said as such, not "not both".
    expect((await call("sap_act", { actions: [ENTER], unseen: true })).text).toBe('"unseen" next to "actions" belongs inside an action of "actions" (each step has its own, e.g. [{"do":"key","key":0,"expect":{"popup":true}}]). Nothing ran.');
    expect(sap.acts).toEqual([]);
  });

  test('beside "actions", a top-level expect, "do":"look" or "app" is taken as meant (live, Haiku, 2026-11-25)', async () => {
    const { sap, call } = await setup();
    const r = await call("sap_act", { actions: [OPEN], expect: { screen: "*" } });
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe("Ran 1 action.");
    const look = await call("sap_act", { actions: [CUSTOMER], do: "look", app: "sapgui" });
    expect(look.error).toBe(false);
    expect(dos(sap)).toEqual(["okcode", "set"]);
    // Nothing at all: the screen, as for "actions": [].
    const empty = await call("sap_act", {});
    expect(empty.error).toBe(false);
    expect(empty.text.split("\n")[0]).toBe("No action sent: this is the screen.");
    // An action of its own beside "actions" is still ambiguous: nothing runs.
    expect((await call("sap_act", { do: "press", id: "btn[8]", actions: [ENTER] })).text).toBe('Send one action ("do" and its fields) or "actions", not both.');
    expect(dos(sap)).toEqual(["okcode", "set"]);
  });

  test("a recording gets one step per action of the batch, each with its own risk and screens", async () => {
    const { dir, call, batch } = await setup({ SAP_WRITE: "on" });
    await call("sap_record", { op: "start", name: "Batch" });
    await batch([OPEN, CUSTOMER, QUANTITY, { ...ENTER, expect: { screen: "200" } }, { ...SAVE, unseen: true }]);
    await call("sap_record", { op: "stop" });
    const t = parseTest(await readFile(join(dir, "batch.saptest.json"), "utf8"));
    expect(t.steps.map((s) => s.action?.do)).toEqual(["okcode", "set", "set", "key", "key"]);
    // The step is the action alone: what the batch needed to know ("expect", "unseen") is not part of it.
    expect(t.steps[3]?.action).toEqual({ do: "key", key: 0 });
    expect(t.steps[3]).toMatchObject({ on: { screen: "100" }, after: { screen: "200" } });
    expect(t.steps[4]).toMatchObject({ risk: "commit", after: { screen: "100", status: { type: "S" } } });
    const again = await call("sap_replay", { name: "Batch" });
    expect(again.text).toContain("PASS  Batch");
  });
});

describe("the rules that end a batch", () => {
  const screen = (lines: string[], head = "TRANSACTION VA01  PROGRAM SAPMV45A  SCREEN 101") => parseScreen([head, 'WINDOW wnd[0]  "Create"', ...lines].join("\n"));
  const set = normalizeAction({ do: "set", id: "a", value: "1" });
  const enter = normalizeAction({ do: "key", key: 0 });
  const error = "sbar  status  E: Enter a sales organization";

  test("an error that was there before does not end the batch at the field that corrects it; the same error after Enter does", () => {
    expect(stopAfter(set, screen([error]), screen([error]))).toBeUndefined();
    expect(stopAfter(enter, screen([error]), screen([error]))?.why).toBe("status");
    expect(stopAfter(set, screen([]), screen([error]))?.why).toBe("status");
    // A scroll that leaves the error as it was (the network reader's wheel, XD01 round 2): the next action runs.
    const scroll = normalizeAction({ do: "scroll", id: "screen", to: "next" });
    expect(stopAfter(scroll, screen([error]), screen([error]))).toBeUndefined();
    expect(stopAfter(scroll, screen([]), screen([error]))?.why).toBe("status");
    // Any action whose driver says it sent SAP nothing (Web GUI: stayedInPage), and only then.
    const tree = normalizeAction({ do: "tree", id: "shell", node: "1", how: "select" });
    expect(stopAfter(tree, screen([error]), screen([error]), undefined, true)).toBeUndefined();
    expect(stopAfter(tree, screen([error]), screen([error]))?.why).toBe("status");
    expect(stopAfter(tree, screen([]), screen([error]), undefined, true)?.why).toBe("status");
  });

  test("SAP-144: the status line itself is compared, its type and its text; an error that changed ends the batch even after a step that stayed in the page", () => {
    const tree = normalizeAction({ do: "tree", id: "shell", node: "1", how: "select" });
    expect(stopAfter(tree, screen([error]), screen(["sbar  status  E: Select a sales document"]), undefined, true)?.text).toBe("the status bar shows E: Select a sales document");
    expect(stopAfter(tree, screen(["sbar  status  W: Enter a sales organization"]), screen([error]), undefined, true)?.why).toBe("status");
    expect(stopAfter(set, screen(["sbar  status  W: Enter a sales organization"]), screen([error]))?.why).toBe("status");
  });
  test("SAP-142: a Web GUI app in the launchpad: its popup and status bar count as in a Web GUI tab", () => {
    // ME23N by Shell-startGUI (field test 2026-12-15): "expected a popup (none opened)" with wnd[1] in the answer.
    const fiori = (frame: string[]) =>
      parseScreen(
        [
          "FIORI  Shell-startGUI  system S4H/300  user U",
          "PAGE Display Purchase Order (#Shell-startGUI)",
          "WEBGUI FRAME (SAP GUI for HTML inside the launchpad; its ids are SAP GUI scripting ids, its actions those of Web GUI)",
          "TRANSACTION ME23N  PROGRAM SAPLMEGUI  SCREEN 14  SYSTEM S4H (300)",
          'WINDOW wnd[0]  "Display Purchase Order"',
          "btn[17]  button  Other Purchase Order (Shift+F5)",
          ...frame,
        ].join("\n"),
      );
    const press = normalizeAction({ do: "press", id: "btn[17]" });
    const before = fiori([]);
    const after = fiori(['WINDOW wnd[1]  "Select Document"', "ctxtMEPO_SELECT-EBELN  field  Purchase Order = \"\"  (edit)"]);
    expect(stopAfter(press, before, after, { popup: true })).toBeUndefined();
    expect(stopAfter(press, before, after)).toEqual({ why: "popup", text: 'a popup opened ("Select Document")' });
    expect(stopAfter(press, before, fiori([]), { popup: true })).toEqual({ why: "expect", text: "expected a popup (none opened)" });
    expect(stopAfter(press, before, fiori(["sbar  status  E: Purchase order 9 does not exist"]))?.why).toBe("status");
    expect(after.screen).toBe("14");
  });
  test("a success or an information message does not end it", () => {
    expect(stopAfter(enter, screen([]), screen(["sbar  status  S: Saved"]))).toBeUndefined();
  });
  test("screen numbers compare without leading zeros; a popup that closes over the same main window is not another screen", () => {
    const next = screen([], "TRANSACTION VA01  PROGRAM SAPMV45A  SCREEN 4001");
    expect(stopAfter(enter, screen([]), next, { screen: "04001" })).toBeUndefined();
    expect(stopAfter(enter, screen([]), next, { screen: "4002" })?.why).toBe("expect");
    const popup = screen(['WINDOW wnd[1]  "Information"'], "TRANSACTION VA01  PROGRAM SAPMSDYP  SCREEN 10");
    expect(stopAfter(enter, popup, screen([]))).toBeUndefined();
    expect(stopAfter(enter, screen([]), popup)?.why).toBe("popup");
    expect(stopAfter(enter, screen([]), popup, { popup: true })).toBeUndefined();
    expect(stopAfter(enter, screen([]), screen([]), { popup: true })?.text).toBe("expected a popup (none opened)");
  });
  test("SAP still working on the step ends it", () => {
    expect(stopAfter(enter, screen([]), screen(["NOTE SAP is still working on a step (locked)"]))?.why).toBe("busy");
  });
  test("SAP's answer to the step lost on the connection ends it, even on the screen expected", () => {
    const lost = screen(["NOTE SAP's answer to the last step was lost or could not be read on the connection: this is the last screen read whole."]);
    expect(stopAfter(enter, screen([]), lost, { screen: "*" })?.why).toBe("lost");
  });
  test("a write's screen (staleWrite, unseenWrite): one popup in place of another, as many, is another screen", () => {
    const info = screen(['WINDOW wnd[1]  "Information"'], "TRANSACTION VA01  PROGRAM SAPMSDYP  SCREEN 10");
    const save = screen(['WINDOW wnd[1]  "Save changes?"'], "TRANSACTION VA01  PROGRAM SAPMSDYP  SCREEN 10");
    expect(staleWrite(info, info)).toBeUndefined();
    expect(staleWrite(info, save)).toContain('it is now VA01, program SAPMSDYP, screen 10 ("Save changes?")');
    const [step] = parseBatch([{ do: "key", key: 0 }]);
    if (!step) throw new Error("no step");
    expect(unseenWrite(step, info, info)).toBeUndefined();
    expect(unseenWrite(step, info, save)).toContain("on a screen you have not seen");
  });
  test("right before the act (sinceJudged): any change of the view refuses; a toast that went away and blanks do not", () => {
    const head = "TRANSACTION ZA02  PROGRAM SAPMZA02  SCREEN 200";
    const v = (title: string, f8: string, ...more: string[]) => [head, `WINDOW wnd[0]  "${title}"`, `wnd[0]/tbar[1]/btn[8]  button  ${f8}`, ...more].join("\n");
    const list = v("Change Order: Overview", "Execute (F8)");
    expect(sinceJudged(list, list)).toBeUndefined();
    expect(sinceJudged(`${list}  \n`, list)).toBeUndefined();
    const fiori = 'FIORI SalesOrder-manage  system ABA\nbutton "Save" #b1';
    expect(sinceJudged(`${fiori}\nTOAST "Order saved"`, fiori)).toBeUndefined();
    // The same dynpro, another title and toolbar.
    expect(sinceJudged(list, v("Change Order: Check", "Post (F8)"))?.why).toBe("screen");
    // The same title, F8 now Post.
    expect(sinceJudged(list, v("Change Order: Overview", "Post (F8)"))?.why).toBe("screen");
    // One popup in place of another.
    const pop = (t: string) => v("Change Order: Overview", "Execute (F8)", `WINDOW wnd[1]  "${t}"`, "wnd[1]/usr/btnSPOP-OPTION1  button  Yes");
    expect(sinceJudged(pop("Information"), pop("Save changes?"))?.why).toBe("screen");
    expect(sinceJudged(list, `${list}\nNOTE SAP is still working on a step (locked)`)?.why).toBe("busy");
    expect(sinceJudged(list, "NOTE SAP's answer to the last step was lost on the connection.")?.why).toBe("lost");
  });
  test("expect and show are not part of the action", () => {
    const [s] = parseBatch([{ do: "key", value: 0, expect: { screen: 4001, popup: false }, show: true }]);
    expect(s).toEqual({ n: 1, action: normalizeAction({ do: "key", key: 0 }), expect: { screen: "4001", popup: false }, show: true, unseen: false });
  });
});

// Fewer failed calls (0.8.3 release check): a habit whose meaning is clear is taken as meant.
describe("f4 without an id right after a focus: value help on the field focused", () => {
  test("[focus X, f4] is [focus X, f4 X]", () => {
    const steps = parseBatch([{ do: "focus", id: "ctxtRS38M-PROGRAMM" }, { do: "f4" }, { do: "look" }]);
    expect(steps.map((s) => s.action)).toEqual([{ do: "focus", id: "ctxtRS38M-PROGRAMM" }, { do: "f4", id: "ctxtRS38M-PROGRAMM" }]);
  });
  test("f4 without an id after anything else still says it needs one", () => {
    expect(() => parseBatch([{ do: "key", key: "Back" }, { do: "f4" }])).toThrow('Action 2 of 2: f4 needs "id"');
    expect(() => parseBatch([{ do: "f4" }])).toThrow('f4 needs "id"');
  });
});

describe("a batch through a screen change it did not name (P6)", () => {
  const ORDER = { do: "set", id: "ctxtZORD-VBELN", value: "77" };
  const ITEMS = { do: "select", id: "tabpT\\02" };
  const withOrder = async () => {
    const t = await setup();
    t.sap.orders.set("77", { customer: "2200", quantity: "7", rush: false });
    await t.call("sap_act", { do: "okcode", value: "/nZA03" });
    return t;
  };
  test("goes on when the next action's id is on the new screen and it does not write", async () => {
    const { sap, batch } = await withOrder();
    const r = await batch([ORDER, ENTER, ITEMS]);
    expect(r.error).toBe(false);
    expect(r.text.split("\n")[0]).toBe("Ran 3 actions.");
    expect(r.text).toContain('2. key Enter (the screen changed: it is now ZA03, program SAPMZA03, screen 300');
    expect(sap.tab).toBe("T\\02");
  });
  test("stops as before when the next action's id is not on the new screen", async () => {
    const { sap, batch } = await withOrder();
    const r = await batch([ORDER, ENTER, { do: "set", id: "txtZORD-MENGE", value: "1" }]);
    expect(r.text.split("\n")[0]).toStartWith("Ran 2 of 3 actions. Stopped: after action 2, the screen changed: it is now ZA03");
    expect(dos(sap)).toEqual(["okcode", "set", "key 0"]);
  });
  test("stops before a key (it has no id to show where it is meant) and before a write", async () => {
    const { batch } = await setup({ SAP_WRITE: "on" });
    const r = await batch([OPEN, CUSTOMER, ENTER, SAVE]);
    expect(r.text.split("\n")[0]).toStartWith("Ran 3 of 4 actions. Stopped: after action 3, the screen changed");
  });
  test('open goes on like an okcode; {"screen":"*"} is any screen', () => {
    const [open] = parseBatch([{ do: "open", app: "#SalesOrder-manage" }]);
    expect(open?.expect).toEqual({ screen: "*" });
    const a = parseScreen('TRANSACTION ZA01  PROGRAM SAPMZA01  SCREEN 100\nWINDOW wnd[0]  "A"');
    const b = parseScreen('TRANSACTION ZA03  PROGRAM SAPMZA03  SCREEN 300\nWINDOW wnd[0]  "B"');
    expect(stopAfter(normalizeAction({ do: "key", key: 0 }), a, b, { screen: "*" })).toBeUndefined();
    expect(stopAfter(normalizeAction({ do: "key", key: 0 }), a, b)?.why).toBe("screen");
  });
  test("idOn: an id, its last part, a handle, a table cell by its column", () => {
    const v = "wnd[0]/usr/ctxtA-B  field  X = \"\"\nwnd[0]/usr/tblT/ctxtC-D[1,0]  field  = \"\"\ncntlGRID1/shell  grid  3 rows";
    expect(idOn(v, "ctxtA-B")).toBe(true);
    expect(idOn(v, "wnd[0]/usr/ctxtA-B")).toBe(true);
    expect(idOn(v, "ctxtC-D[1,4]")).toBe(true);
    expect(idOn(v, "cntlGRID1/shell")).toBe(true);
    expect(idOn(v, "ctxtA")).toBe(false);
    expect(idOn('Button #save "Save"', "#save")).toBe(true);
  });
});

/**
 * An id the agent wrote for a screen its batch led to, and that is not on it (0.8.3 release check: 35 of 177 failed
 * calls, most right after an okcode: "MARA-MATNR" on MM02's first screen, whose field is ctxtRMMG1-MATNR). The agent
 * never saw that screen: the batch ends there as after any step that leads to another screen (batch-runner.ts
 * goesOnAfter), with the new screen and the closest ids, and is not answered as a failed action. An unknown id on the
 * screen the agent saw stays a failure, and a refusal is never turned into a stop.
 * The real server on a fake surface; synthetic screens, no SAP data.
 */
/** A fake SAP GUI session: the easy access menu, an okcode /nMM02 draws MM02's first screen. */
function sapgui(): { surface: FakeSurface; s: FakeSession } {
  const surface = new FakeSurface("sapgui");
  const s = surface.add({ id: "sapgui:1", system: "ECC", client: "800", transaction: "SMEN" });
  const draw = (tcode: string, program: string, screen: string, title: string, ids: string[]) => {
    s.info.transaction = tcode;
    s.view = [`TRANSACTION ${tcode}  PROGRAM ${program}  SCREEN ${screen}  SYSTEM ECC (800)`, `WINDOW wnd[0]  "${title}"`, "okcd  command-field", ...ids.map((i) => `${i}  field`)].join("\n");
    s.fullView = s.view;
  };
  draw("SMEN", "SAPLSMTR_NAVIGATION", "101", "SAP Easy Access", []);
  let ids: string[] = [];
  s.onAct = (a) => {
    if (a.do === "okcode" && a.value === "/nMM02") {
      ids = ["ctxtRMMG1-MATNR", "ctxtRMMG1-WERKS"];
      draw("MM02", "SAPLMGMM", "60", "Change Material (Initial Screen)", ids);
    }
  };
  s.assess = (a) => {
    if (typeof a.id === "string" && a.id !== "okcd" && !ids.includes(a.id)) throw new ActionError(`No control "${a.id}" on this screen (closest: ctxtRMMG1-MATNR (Material)). Use an id from sap_look (the screen may have changed).`);
    return { risk: a.do === "key" && a.key === 11 ? "commit" : "navigate", reason: a.do };
  };
  return { surface, s };
}

async function serve(surface: FakeSurface) {
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" });
  const [x, y] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(x), client.connect(y)]);
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  return { call, close: () => client.close() };
}

describe("an id written for a screen the batch opened, not on it: the batch stops at the new screen, as for any screen the agent has not seen", () => {
  test("okcode /nMM02, then set MARA-MATNR: stopped after the okcode, with the new screen and the closest ids, nothing typed", async () => {
    const { surface } = sapgui();
    const { call, close } = await serve(surface);
    const r = await call({ actions: [{ do: "okcode", value: "/nMM02" }, { do: "set", id: "MARA-MATNR", value: "M-01" }, { do: "key", key: "Enter" }] });
    expect(r.error).toBe(false);
    const head = r.text.split("\n")[0]!;
    expect(head).toStartWith('Ran 1 of 3 actions. Stopped: after action 1, the screen changed: it is now MM02, program SAPLMGMM, screen 60 ("Change Material (Initial Screen)"); action 2');
    expect(head).toContain('No control "MARA-MATNR" on this screen (closest: ctxtRMMG1-MATNR (Material))');
    expect(r.text).toContain("ctxtRMMG1-MATNR  field");
    expect(surface.acts().map((a) => a.do)).toEqual(["okcode"]);
    await close();
  });

  test("okcode, two ids of the new screen, then a wrong one: the stop names the okcode as the action that changed the screen, and says once that the last did not run", async () => {
    const { surface } = sapgui();
    const { call, close } = await serve(surface);
    const r = await call({ actions: [{ do: "okcode", value: "/nMM02" }, { do: "set", id: "ctxtRMMG1-MATNR", value: "M-01" }, { do: "set", id: "ctxtRMMG1-WERKS", value: "1000" }, { do: "set", id: "MARC-LGORT", value: "0001" }] });
    expect(r.error).toBe(false);
    const head = r.text.split("\n")[0]!;
    expect(head).toStartWith("Ran 3 of 4 actions. Stopped: after action 1, the screen changed: it is now MM02");
    expect(head).toContain('action 4: No control "MARC-LGORT" on this screen');
    expect(head.match(/did not run/g)?.length).toBe(1);
    expect(surface.acts().map((a) => a.do)).toEqual(["okcode", "set", "set"]);
    await close();
  });

  test("an unknown id on the screen the agent saw stays a failed call (the agent had the ids)", async () => {
    const { surface } = sapgui();
    const { call, close } = await serve(surface);
    await call({ actions: [{ do: "okcode", value: "/nMM02" }] });
    const r = await call({ actions: [{ do: "set", id: "ctxtRMMG1-MATNR", value: "M-01" }, { do: "set", id: "MARA-MATNR", value: "M-01" }] });
    expect(r.error).toBe(true);
    expect(r.text.split("\n")[0]).toStartWith('Ran 1 of 2 actions. Stopped: action 2 ({"do":"set","id":"MARA-MATNR","value":"M-01"}) could not run: No control "MARA-MATNR"');
    await close();
  });

  test("a refusal is never turned into a stop: a write on the new screen stays refused under writes off", async () => {
    const { surface, s } = sapgui();
    const { call, close } = await serve(surface);
    const r = await call({ actions: [{ do: "okcode", value: "/nMM02" }, { do: "key", key: 11 }] });
    expect(r.text.split("\n")[0]).not.toContain("the screen changed: it is now");
    expect(surface.acts().map((a) => a.do)).toEqual(["okcode"]);
    expect(s.info.transaction).toBe("MM02");
    await close();
  });
});

test("shortNote: an id path in a note is cut to the id the view names", () => {
  expect(shortNote("set wnd[0]/usr/tabsTAXI_TABSTRIP_OVERVIEW/tabpT\\01/ssubSUBSCREEN_BODY:SAPMV45A:4400/subSUBSCREEN_TC:SAPMV45A:4900/tblSAPMV45ATCTRL_U_ERF_AUFTRAG/ctxtRV45A-MABNR[1,0]")).toBe("set ctxtRV45A-MABNR[1,0]");
  expect(shortNote("grid double row 3 of wnd[0]/usr/cntlGRID1/shellcont/shell")).toBe("grid double row 3 of cntlGRID1/shell");
  expect(shortNote('pressed wnd[1]/usr/btnSPOP-OPTION1 "Yes"')).toBe('pressed btnSPOP-OPTION1 "Yes"');
  expect(shortNote("selected wnd[0]/mbar/menu[1]/menu[0]")).toBe("selected wnd[0]/mbar/menu[1]/menu[0]");
});

/**
 * The batch runner on its own (src/batch-runner.ts): it reaches the server only through its context, so a
 * context of stubs drives it. What is refused without a screen is refused before any session is touched.
 */
/** A context whose every step fails the test, but those given. */
function context(over: Partial<BatchContext> = {}): { ctx: BatchContext; refused: string[] } {
  const refused: string[] = [];
  const never = (name: string) => () => {
    throw new Error(`the runner called ${name}`);
  };
  const ctx = new Proxy({ policy: policyFromEnv({ SAP_WRITE: "off" }), refusedBefore: async (_ref: string | undefined, _a: unknown, why: string) => void refused.push(why), ...over } as BatchContext, {
    get: (t, k: string) => (k in t ? t[k as keyof BatchContext] : never(k)),
  });
  return { ctx, refused };
}

describe("batchRefusal", () => {
  test('a "/o" in a batch is refused before anything runs, and written to the ledger of its session', async () => {
    const { ctx, refused } = context();
    const no = await batchRefusal(ctx, "ses[0]", [{ do: "set", id: "ctxtA", value: "1" }, { do: "okcode", value: "/oVA03" }]);
    expect(no).toBe('Refused: action 2 of 2: "/oVA03" opens a new session: send it on its own, not in "actions"\nNothing ran.');
    expect(refused).toEqual(['"/oVA03" opens a new session: send it on its own, not in "actions"']);
  });

  test("a transaction the lists refuse is refused before anything runs", async () => {
    const { ctx } = context({ policy: policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "SE38" }) });
    expect(await batchRefusal(ctx, undefined, [{ do: "okcode", value: "/nSE38" }])).toStartWith("Refused: action 1 of 1: ");
  });

  test("reads and plain actions pass", async () => {
    const { ctx, refused } = context();
    expect(await batchRefusal(ctx, undefined, [{ do: "look", id: "tblX", rows: "0-5" }, { do: "key", key: "Enter" }])).toBeUndefined();
    expect(refused).toEqual([]);
  });
});

describe("runBatch", () => {
  test("no actions: the screen as it is, from the server's current, and no session queued", async () => {
    const heads: string[] = [];
    const { ctx } = context({ current: async (_ref, head): Promise<CallToolResult> => (heads.push(head), { content: [{ type: "text", text: head }] }) });
    const r = await runBatch(ctx, "ses[0]", []);
    expect(r.content[0]).toEqual({ type: "text", text: 'No actions sent ("actions" is empty): this is the screen.' });
    expect(heads).toHaveLength(1);
  });

  test("a refused step: the answer says so and nothing is judged", async () => {
    const { ctx } = context();
    const r = await runBatch(ctx, "ses[0]", [{ do: "okcode", value: "/oVA03" }]);
    expect(r.isError).toBe(true);
    expect((r.content[0] as { text: string }).text).toEndWith("Nothing ran.");
  });
});
