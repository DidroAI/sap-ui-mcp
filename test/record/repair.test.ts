import { describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { parseTest, type SapTest, serializeTest } from "../../src/screen/format.js";
import { recorderOptionsFromEnv } from "../../src/record/recorder.js";
import { normalizeAction } from "../../src/core/action.js";
import { confirms, writeInFlight } from "../../src/record/repair.js";
import { replay, type ReplayOptions, resultText, sentOf, type StepResult } from "../../src/record/replay.js";
import { nextText, sentNow } from "../../src/mcp/record-tools.js";
import { parseScreen } from "../../src/screen/screen.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();

async function setup(env: Record<string, string> = { SAP_WRITE: "on" }, sap = new FakeSap(), at?: string, more: FakeSap[] = []) {
  const dir = at ?? (await tmp("saprepair-"));
  const record = recorderOptionsFromEnv({ SAP_RECORD_DIR: dir, ...env }, "test");
  const policy = policyFromEnv(env);
  const { server } = createServer({ recordTools: true, policy, surfaces: [sap, ...more], record });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const act = (action: Record<string, unknown>) => call("sap_act", { action });
  const rec = (op: string, more: Record<string, unknown> = {}) => call("sap_record", { op, ...more });
  const file = async (name: string) => parseTest(await readFile(join(dir, name), "utf8"));
  return { sap, dir, policy, call, act, rec, file };
}

/** Display order 5000 and go back: 4 steps, the title checked after Enter. */
async function recordDisplay() {
  const s = await setup();
  await s.rec("start", { name: "display", description: "Display order 5000 of customer 2200" });
  await s.act({ do: "okcode", value: "/nZA03" });
  await s.act({ do: "set", id: "ctxtZORD-VBELN", value: "5000" });
  await s.act({ do: "key", key: 0 });
  await s.rec("assert", { check: "field", id: "ctxtZORD-KUNNR", equals: "2200" });
  await s.rec("note", { text: "Step 1: Display the order" });
  await s.act({ do: "key", key: 3 });
  await s.rec("stop");
  return { ...s, test: await s.file("display.saptest.json") };
}

/** Create an order and display it, the number written as it was (no capture): 8 steps. */
async function recordCreate() {
  const s = await setup();
  await s.rec("start", { name: "create", description: "Create an order for customer 2200, then display it" });
  await s.act({ do: "okcode", value: "/nZA01" });
  await s.act({ do: "set", id: "ctxtZORD-KUNNR", value: "2200" });
  await s.act({ do: "set", id: "txtZORD-MENGE", value: "7" });
  await s.act({ do: "key", key: 0 });
  await s.act({ do: "key", key: 11 });
  await s.rec("assert", { check: "status", equals: "Order 5001 has been saved" });
  await s.act({ do: "okcode", value: "/nZA03" });
  await s.act({ do: "set", id: "ctxtZORD-VBELN", value: "5001" });
  await s.act({ do: "key", key: 0 });
  await s.rec("assert", { check: "title", contains: "Display Order 5001" });
  await s.rec("stop");
  return { ...s, test: await s.file("create.saptest.json") };
}

const question = { title: "Subsequent documents", text: "The order has deliveries. Display it anyway?", question: true };

describe("a failure says where the step failed", () => {
  test("landing: a question popup the recording does not have", async () => {
    const { test: t, sap, policy } = await recordDisplay();
    sap.popupsFor.set("5000", [question]);
    const r = await replay(sap.driver(), policy, t, { leaveOnFailure: false });
    expect(r.passed).toBe(false);
    expect(r.steps[2]?.phase).toBe("landing");
    expect(resultText(r)).toContain("failed (landing): SAP showed a popup");
  });

  test("act: the control is not on the screen; check: a marked check does not hold; refused: the guard", async () => {
    const { test: t, sap, policy } = await recordDisplay();
    const renamed = structuredClone(t);
    (renamed.steps[1] as { action: Record<string, unknown>; target?: unknown }).action.id = "ctxtZORD-AUFNR";
    delete (renamed.steps[1] as { target?: unknown }).target;
    expect((await replay(sap.driver(), policy, renamed)).steps[1]?.phase).toBe("act");
    (sap.orders.get("5000") as { customer: string }).customer = "3300";
    expect((await replay(sap.driver(), policy, t)).steps[2]?.phase).toBe("check");
    const c = await recordCreate();
    // The recorded save with writes off: PREPARED (SAP-224). A step that is no recorded write is refused.
    expect((await replay(c.sap.driver(), policyFromEnv({ SAP_WRITE: "off" }), c.test)).steps[4]?.outcome).toBe("prepared");
    const moved = structuredClone(c.test);
    moved.steps[4]!.risk = "navigate";
    expect((await replay(c.sap.driver(), policyFromEnv({ SAP_WRITE: "off" }), moved)).steps[4]?.phase).toBe("refused");
  });
});

describe("a repair for one step", () => {
  test("after: the popup is answered, the step is judged by the recording, the rest runs as recorded", async () => {
    const { test: t, sap, policy } = await recordDisplay();
    sap.popupsFor.set("5000", [question]);
    const first = await replay(sap.driver(), policy, t, { leaveOnFailure: false });
    expect(first.steps[2]?.outcome).toBe("fail");
    sap.acts = [];
    const r = await replay(sap.driver(), policy, t, {
      from: 3,
      variables: first.variables,
      repair: { why: "SAP asks whether to display an order that has deliveries", actions: [{ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }], place: "after" },
    });
    expect(r.passed).toBe(true);
    expect(r.from).toBe(3);
    expect(r.steps.map((s) => s.n)).toEqual([3, 4]);
    expect(r.steps[0]?.repair).toMatchObject({ outcome: "repaired", did: ['{"do":"press","id":"wnd[1]/usr/btnSPOP-OPTION1"}'] });
    // Enter was not pressed again: the popup's button, then the recorded Back.
    expect(sap.acts.map((a) => a.do)).toEqual(["press", "key"]);
    const text = resultText(r);
    expect(text).toContain("REPAIRED at step 3");
    expect(text).toContain("Proposed change to the test (nothing was saved):");
    // The proposed test: the answer is a step of its own, and it carries the checks and the business note.
    const p = r.proposal as NonNullable<typeof r.proposal>;
    expect(p.origin).toEqual([1, 2, 3, 3, 4]);
    expect(p.test.steps.length).toBe(5);
    expect(p.test.steps[2]?.expect).toBeUndefined();
    expect(p.test.steps[2]?.after?.title).toBe("Subsequent documents");
    expect(p.test.steps[3]?.expect?.[0]?.value).toBe("2200");
    expect(p.test.steps[3]?.note).toBe("Step 1: Display the order");
    expect(t.steps.length).toBe(4);
    // The proposed test replays with no model on the changed system.
    expect((await replay(sap.driver(), policy, parseTest(serializeTest(p.test)))).passed).toBe(true);
  });

  test("after, with what an earlier try already ran: the proposed test holds both tries' actions, and replays", async () => {
    const { test: t, sap, policy } = await recordDisplay();
    const second = { title: "Second question", text: "Really?", question: true };
    sap.popupsFor.set("5000", [question, second]);
    await replay(sap.driver(), policy, t, { leaveOnFailure: false });
    // A first try answers the first popup only: the step still fails, on the second popup.
    const one = await replay(sap.driver(), policy, t, { from: 3, repair: { why: "a question", actions: [{ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }], place: "after" }, leaveOnFailure: false });
    expect(one.steps[0]?.repair?.outcome).toBe("failed");
    const two = await replay(sap.driver(), policy, t, {
      from: 3,
      repair: { why: "two questions", actions: [{ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }], earlier: [{ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }], place: "after" },
    });
    expect(two.passed).toBe(true);
    const p = two.proposal as NonNullable<typeof two.proposal>;
    expect(p.test.steps.map((s) => s.action?.do)).toEqual(["okcode", "set", "key", "press", "press", "key"]);
    expect(p.origin).toEqual([1, 2, 3, 3, 3, 4]);
    expect(p.test.steps[2]?.after).toBeUndefined();
    expect(p.test.steps[4]?.expect?.length).toBe(1);
    expect((await replay(sap.driver(), policy, parseTest(serializeTest(p.test)))).passed).toBe(true);
    // Only with "after".
    const no = await replay(sap.driver(), policy, t, { from: 3, repair: { why: "x", actions: [{ do: "key", key: 0 }], earlier: [{ do: "key", key: 0 }], place: "before" } });
    expect(no.steps[0]?.failures[0]).toContain('go with place "after"');
  });

  test("instead: a renamed field is set under its new id", async () => {
    const { test: t, sap, policy } = await recordDisplay();
    const old = structuredClone(t);
    (old.steps[1] as { action: Record<string, unknown> }).action.id = "ctxtZORD-AUFNR";
    delete (old.steps[1] as { target?: unknown }).target;
    await replay(sap.driver(), policy, old, { leaveOnFailure: false });
    const r = await replay(sap.driver(), policy, old, { from: 2, repair: { why: "the order field has another name", actions: [{ do: "set", id: "ctxtZORD-VBELN", value: "5000" }], place: "instead" } });
    expect(r.passed).toBe(true);
    expect(r.proposal?.test.steps[1]?.action).toEqual({ do: "set", id: "ctxtZORD-VBELN", value: "5000" });
    expect(r.proposal?.origin).toEqual([1, 2, 3, 4]);
    expect(r.proposal?.changes[1]).toContain("Step 2 replaced by");
  });

  test("before: a field that is now required is filled with a value of the recording, then the recorded action runs", async () => {
    const { test: t, sap, policy } = await recordCreate();
    // As if the customer had been a default when recorded: the step that typed it is not in the test.
    const lean = structuredClone(t);
    lean.steps.splice(1, 1);
    const first = await replay(sap.driver(), policy, lean, { leaveOnFailure: false });
    expect(first.steps[2]).toMatchObject({ outcome: "fail", phase: "landing" });
    const r = await replay(sap.driver(), policy, lean, { from: 3, repair: { why: "Customer is empty and required", actions: [{ do: "set", id: "ctxtZORD-KUNNR", value: "2200" }], place: "before" } });
    expect(r.steps[0]?.repair?.outcome).toBe("repaired");
    expect(r.proposal?.test.steps.length).toBe(lean.steps.length + 1);
    expect(r.proposal?.origin.slice(0, 5)).toEqual([1, 2, 3, 3, 4]);
    expect(r.proposal?.test.steps[2]?.note).toContain("Added by a repair");
  });

  test("before, after the recorded action already led elsewhere: the proposed test holds the action, the repair, the action again", async () => {
    const { test: t, sap, policy } = await recordDisplay();
    // As if SAP had proposed another order: the recorded Enter opens order 4990, whose customer is not the checked one.
    sap.orders.set("4990", { customer: "1000", quantity: "1", rush: false });
    const other = structuredClone(t);
    (other.steps[1] as { action: Record<string, unknown> }).action.value = "4990";
    const first = await replay(sap.driver(), policy, other, { leaveOnFailure: false });
    expect(first.steps[2]).toMatchObject({ outcome: "fail", phase: "check" });
    const r = await replay(sap.driver(), policy, other, {
      from: 3,
      repair: { why: "another order opened", actions: [{ do: "key", key: 3 }, { do: "set", id: "ctxtZORD-VBELN", value: "5000" }], place: "before" },
    });
    expect(r.passed).toBe(true);
    const p = r.proposal as NonNullable<typeof r.proposal>;
    expect(p.test.steps.map((s) => `${s.action?.do}${s.action?.key ?? ""}`)).toEqual(["okcode", "set", "key0", "key3", "set", "key0", "key3"]);
    expect(p.origin).toEqual([1, 2, 3, 3, 3, 3, 4]);
    expect(p.test.steps[2]?.expect).toBeUndefined();
    expect(p.test.steps[2]?.after?.screen).toBe("300");
    expect(p.test.steps[5]?.expect?.length).toBe(1);
    expect(p.test.steps[5]?.note).toBe("Step 1: Display the order");
    expect(p.changes[1]).toContain("then the action of step 3 again");
    // It replays as it is, with no repair.
    expect((await replay(sap.driver(), policy, parseTest(serializeTest(p.test)))).passed).toBe(true);
  });

  test("capture: a new document number becomes a variable, and the later steps use it", async () => {
    const { test: t, sap, policy } = await recordCreate();
    const first = await replay(sap.driver(), policy, t, { leaveOnFailure: false });
    expect(first.steps[4]).toMatchObject({ outcome: "fail", phase: "check" });
    sap.acts = [];
    const r = await replay(sap.driver(), policy, t, { from: 5, repair: { why: "SAP gave the order a new number", capture: { var: "order", from: "status", pattern: "Order (\\d+) has been saved" } } });
    expect(r.passed).toBe(true);
    // Save was not pressed again; the display typed this run's number.
    expect(sap.acts.some((a) => a.do === "key" && a.key === 11)).toBe(false);
    expect(sap.acts.find((a) => a.id === "ctxtZORD-VBELN")?.value).toBe("5002");
    expect(r.steps[0]?.repair?.captured).toBe('${order} = "5002" (recorded "5001")');
    const p = r.proposal?.test as SapTest;
    expect(p.variables.order?.value).toBe("5001");
    expect(p.steps[4]?.expect?.[0]?.value).toBe("Order ${order} has been saved");
    expect(p.steps[6]?.action?.value).toBe("${order}");
    expect(p.steps[7]?.expect?.[0]?.value).toBe("Display Order ${order}");
    // The recording itself was not changed, and the proposed test passes on its own.
    expect(t.variables.order).toBeUndefined();
    expect((await replay(sap.driver(), policy, p)).passed).toBe(true);
  });
});

describe("what a repair may not do", () => {
  async function popupAt3() {
    const s = await recordDisplay();
    s.sap.popupsFor.set("5000", [question]);
    await replay(s.sap.driver(), s.policy, s.test, { leaveOnFailure: false });
    s.sap.acts = [];
    return s;
  }
  const refusedWith = async (repair: Record<string, unknown>) => {
    const { test: t, sap, policy } = await popupAt3();
    const r = await replay(sap.driver(), policy, t, { from: 3, repair: repair as never, leaveOnFailure: false });
    expect(r.passed).toBe(false);
    expect(r.proposal).toBeUndefined();
    return { r, sap, said: r.steps[0]?.failures[0] ?? "" };
  };

  test("a write the recorded step does not have", async () => {
    const { r, sap, said } = await refusedWith({ why: "x", actions: [{ do: "key", key: 11 }], place: "after" });
    expect(said).toContain("the repair was refused");
    expect(said).toContain("a repair adds no write");
    expect(r.steps[0]?.repair?.outcome).toBe("refused");
    expect(sap.acts).toEqual([]);
  });

  test("leaving the transaction, an invented value, too many actions, no actions", async () => {
    expect((await refusedWith({ why: "x", actions: [{ do: "okcode", value: "/nZA01" }], place: "after" })).said).toContain("stays in the recorded flow");
    expect((await refusedWith({ why: "x", actions: [{ do: "okcode", value: "/n" }], place: "after" })).said).toContain("stays in the recorded flow");
    expect((await refusedWith({ why: "x", actions: [{ do: "set", id: "ctxtZORD-VBELN", value: "4711" }], place: "after" })).said).toContain("does not invent data");
    expect((await refusedWith({ why: "x", actions: Array(5).fill({ do: "key", key: 0 }), place: "after" })).said).toContain("at most 4 actions");
    expect((await refusedWith({ why: "x" })).said).toContain("needs actions or a capture");
    expect((await refusedWith({ why: "x", actions: [{ do: "key", key: 0 }] })).said).toContain('"place"');
  });

  test("a second write next to the recorded one", async () => {
    const { test: t, sap, policy } = await recordCreate();
    const r = await replay(sap.driver(), policy, t, { from: 5, repair: { why: "x", actions: [{ do: "key", key: 11 }], place: "before" } });
    expect(r.steps[0]?.failures[0]).toContain("the recorded write would run after it");
  });

  test("a capture on a step that does not write; a capture that hides another difference", async () => {
    const d = await recordDisplay();
    (d.sap.orders.get("5000") as { customer: string }).customer = "3300";
    await replay(d.sap.driver(), d.policy, d.test, { leaveOnFailure: false });
    const r = await replay(d.sap.driver(), d.policy, d.test, { from: 3, repair: { why: "x", capture: { var: "customer", from: "field", id: "ctxtZORD-KUNNR", pattern: "(\\d+)" } } });
    expect(r.steps[0]?.failures[0]).toContain("this step does not write");

    const c = await recordCreate();
    // The recording expected another sentence, not only another number.
    const other = structuredClone(c.test);
    ((other.steps[4] as { expect: { value: string }[] }).expect[0] as { value: string }).value = "Order 5001 has been saved and released";
    await replay(c.sap.driver(), c.policy, other, { leaveOnFailure: false });
    const r2 = await replay(c.sap.driver(), c.policy, other, { from: 5, repair: { why: "x", capture: { var: "order", from: "status", pattern: "Order (\\d+)" } } });
    expect(r2.passed).toBe(false);
    expect(r2.steps[0]?.repair?.outcome).toBe("failed");
    expect(r2.steps[0]?.failures[0]).toContain('is not "Order 5002 has been saved and released"');
    expect(r2.proposal).toBeUndefined();
  });

  test("a repair that does not lead where the recording led fails the step", async () => {
    const { test: t, sap, policy } = await popupAt3();
    // Cancel closes the popup but the fake stays on the order: use a wrong tab press instead, which SAP refuses.
    const r = await replay(sap.driver(), policy, t, { from: 3, repair: { why: "x", actions: [{ do: "select", id: "tabpT\\02" }], place: "after" }, leaveOnFailure: false });
    expect(r.passed).toBe(false);
    expect(r.steps[0]?.repair?.outcome).toBe("failed");
  });

  test("a screen that offers a choice (availability control) is not a repair's to answer", async () => {
    const { test: t, sap, policy } = await recordCreate();
    sap.available = 5;
    const first = await replay(sap.driver(), policy, t, { leaveOnFailure: false });
    expect(first.steps[3]).toMatchObject({ outcome: "fail", phase: "landing" });
    const r = await replay(sap.driver(), policy, t, { from: 4, repair: { why: "x", actions: [{ do: "press", id: "wnd[0]/tbar[1]/btn[0]" }], place: "after" }, leaveOnFailure: false });
    expect(r.steps[0]?.failures[0]).toContain("offers a choice");
    expect(r.steps[0]?.repair?.outcome).toBe("refused");
    expect(sap.screen).toBe("500");
  });

  test("a warning SAP raises while saving: the Enter that acknowledges it is the save", async () => {
    const warned = async () => {
      const c = await recordCreate();
      c.sap.saveWarning = "Minimum quantity of free goods has not been reached";
      const first = await replay(c.sap.driver(), c.policy, c.test, { leaveOnFailure: false });
      // Save answered with the warning and saved nothing: the step did not lead where it was recorded to lead.
      expect(first.steps[4]).toMatchObject({ outcome: "fail", phase: "landing" });
      expect(c.sap.next).toBe(5002);
      c.sap.acts = [];
      return c;
    };
    // Before the recorded Save: refused, the write would run twice (the Enter saves, then Save meets an empty screen).
    let c = await warned();
    let r = await replay(c.sap.driver(), c.policy, c.test, { from: 5, repair: { why: "a warning", actions: [{ do: "key", key: 0 }], place: "before" }, leaveOnFailure: false });
    expect(r.steps[0]?.failures[0]).toContain("completes the save");
    expect(r.steps[0]?.failures[0]).toContain("the recorded write would run after it");
    expect(r.steps[0]?.repair?.outcome).toBe("refused");
    expect(c.sap.acts).toEqual([]);
    expect(c.sap.next).toBe(5002);
    // After it, as the one write of the repair, on the step that is that write: allowed, and the order is the step's.
    r = await replay(c.sap.driver(), c.policy, c.test, { from: 5, repair: { why: "a warning", actions: [{ do: "key", key: 0 }], place: "after" }, leaveOnFailure: false });
    expect(c.sap.next).toBe(5003);
    expect(r.steps[0]?.repair?.did).toEqual(['{"do":"key","key":0}']);
    // The order has a new number: a capture finishes the step, and the proposed test holds the Enter that saved.
    const done = await replay(c.sap.driver(), c.policy, c.test, { from: 5, repair: { why: "a warning, then a new number", capture: { var: "order", from: "status", pattern: "Order (\\d+) has been saved" }, earlier: [{ do: "key", key: 0 }] } });
    expect(done.passed).toBe(true);
    const proposed = done.proposal?.test as SapTest;
    expect(proposed.steps.slice(3, 7).map((s) => `${s.action?.do} ${s.action?.key ?? s.action?.value}`)).toEqual(["key 0", "key 11", "key 0", "okcode /nZA03"]);
    expect(proposed.steps[4]?.expect).toBeUndefined();
    expect(proposed.steps[5]?.capture?.[0]?.var).toBe("order");
    expect(done.proposal?.origin.slice(3, 7)).toEqual([4, 5, 5, 6]);
    expect((await replay(c.sap.driver(), c.policy, proposed)).passed).toBe(true);
    // On a step that is not the write (the one after it), with the warning still there: refused, nothing saved.
    c = await warned();
    r = await replay(c.sap.driver(), c.policy, c.test, { from: 6, repair: { why: "a warning", actions: [{ do: "key", key: 0 }], place: "before" }, leaveOnFailure: false });
    expect(r.steps[0]?.failures[0]).toContain("which SAP raised at the write of the step before");
    expect(r.steps[0]?.repair?.outcome).toBe("refused");
    expect(c.sap.next).toBe(5002);
    // With write off the same Enter is refused by the guard as a write.
    c = await warned();
    r = await replay(c.sap.driver(), policyFromEnv({ SAP_WRITE: "off" }), c.test, { from: 5, repair: { why: "a warning", actions: [{ do: "key", key: 0 }], place: "after" }, leaveOnFailure: false });
    expect(c.sap.next).toBe(5002);
  });

  test("a step that was sent and may have written: nothing sends it again, a repair after it neither; a save SAP refused with an error may be sent once more", async () => {
    const c = await recordCreate();
    const save = { why: "x", actions: [{ do: "key", key: 11 }] };
    // The save ran and its check failed (another order number).
    const first = await replay(c.sap.driver(), c.policy, c.test, { leaveOnFailure: false });
    expect(first.steps[4]).toMatchObject({ outcome: "fail", phase: "check", mayHaveWritten: true });
    expect(sentOf(first)).toEqual([{ n: 5, saved: true }]);
    const orders = c.sap.orders.size;
    c.sap.acts = [];
    let sent = sentOf(first);
    const next = (o: ReplayOptions) => replay(c.sap.driver(), c.policy, c.test, { leaveOnFailure: false, sent, ...o });
    for (const place of ["before", "instead"] as const) {
      const r = await next({ from: 5, repair: { ...save, place } });
      expect(r.steps[0]?.failures[0]).toContain(`the repair was refused: this step was sent and may have written to SAP, and "${place}" would send it again`);
      // Still so for the try after it.
      expect(r.steps[0]?.mayHaveWritten).toBe(true);
    }
    expect((await next({ from: 5, repair: { ...save, place: "after" } })).steps[0]?.failures[0]).toContain("the recorded write already ran");
    // A plain resume, at it or before it, and a verify of a step before it.
    for (const o of [{ from: 5 }, { from: 4 }, { from: 4, verify: true }]) expect((await next(o)).aborted).toStartWith("step 5 was sent by the run before and may have written");
    expect(c.sap.acts).toEqual([]);
    expect(c.sap.orders.size).toBe(orders);
    // An error on the screen that is not SAP's answer to the save: it saved, and the error came later.
    const toSave = async () => {
      for (const step of c.test.steps.slice(0, 4)) await c.sap.driver().act(normalizeAction(step.action as Record<string, unknown>));
      c.sap.status = "E: Enter a quantity";
    };
    await toSave();
    expect((await next({ from: 5, sent: [{ n: 5 }], repair: { ...save, place: "after" } })).steps[0]?.failures[0]).toContain("no question, warning or error as its answer to that write");
    expect(c.sap.orders.size).toBe(orders);
    // SAP answered the save with that error: it did not save, and the repair's save is the step's.
    sent = [{ n: 5, waits: "E: Enter a quantity" }];
    const again = await next({ from: 5, repair: { ...save, place: "after" } });
    expect(again.steps[0]?.repair?.did).toEqual(['{"do":"key","key":11}']);
    expect(c.sap.orders.size).toBe(orders + 1);
    expect(sentOf(again)).toEqual([{ n: 5, saved: true }]);
  });

  test("a repair after a save that ran, then a second one: what the first led to is no answer to the save, and nothing saves again", async () => {
    const c = await recordCreate();
    await c.call("sap_replay", { name: "create" });
    const orders = c.sap.orders.size;
    const one = await c.call("sap_replay", { name: "create", from: 5, repair: { why: "go on", place: "after", actions: [{ do: "key", key: 0 }] } });
    expect(one.text).toContain("Fill in all required fields");
    const again = { why: "fill it in", place: "after", actions: [{ do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, { do: "key", key: 0 }, { do: "key", key: 11 }] };
    const two = await c.call("sap_replay", { name: "create", from: 5, repair: again });
    expect(two.text).toContain("the recorded write already ran");
    expect(c.sap.orders.size).toBe(orders);
  });

  /** ZA01 whose first screen posts at Enter, rated no write; the first Enter is answered with an error. */
  const enterPosts = async (steps: number) => {
    const c = await recordCreate();
    const t = structuredClone(c.test);
    t.steps = [...t.steps.slice(0, 3), { action: { do: "key", key: 0 }, risk: "navigate", expect: [{ check: "status", op: "equals", value: "Order 4999 has been saved" }] }].slice(0, steps) as SapTest["steps"];
    let refused = false;
    c.sap.acting = (a, act) => {
      if (a.do !== "key" || a.key !== 0) return act(a);
      if (!refused) {
        refused = true;
        c.sap.status = "E: Try again";
        return "key Enter";
      }
      const note = act(a);
      return c.sap.screen === "200" ? act({ do: "key", key: 11 }) : note;
    };
    await writeFile(join(c.dir, "create.saptest.json"), serializeTest(t));
    return { ...c, test: t, orders: c.sap.orders.size };
  };

  test("a repair's Enter that SAP answers with a save counts as the write: no later repair sends the step or that Enter again", async () => {
    const fill = [{ do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, { do: "key", key: 0 }];
    const c = await enterPosts(4);
    const first = await c.call("sap_replay", { name: "create" });
    expect(first.text).toContain("Try again");
    const one = await c.call("sap_replay", { name: "create", from: 4, repair: { why: "again", place: "after", actions: [{ do: "key", key: 0 }] } });
    expect(one.text).toContain("Step 4 may have written");
    expect(one.text).not.toContain("To go on from step 4");
    expect(c.sap.orders.size).toBe(c.orders + 1);
    const instead = await c.call("sap_replay", { name: "create", from: 4, repair: { why: "fill it in", place: "instead", actions: fill } });
    expect(instead.text).toContain("this step was sent and may have written");
    for (const key of [0, "Enter"]) {
      const after = await c.call("sap_replay", { name: "create", from: 4, repair: { why: "fill it in", place: "after", actions: [fill[0], { do: "key", key }] } });
      expect(after.text).toContain("sending it again could save twice");
    }
    expect((await c.call("sap_replay", { name: "create", from: 4 })).text).toContain("step 4 was sent by the run before");
    expect(c.sap.orders.size).toBe(c.orders + 1);
  });

  test('a repair "before" that SAP answers with a save: the recorded action does not follow it', async () => {
    const c = await enterPosts(4);
    await replay(c.sap.driver(), c.policy, c.test, { leaveOnFailure: false });
    const r = await replay(c.sap.driver(), c.policy, c.test, { from: 4, leaveOnFailure: false, repair: { why: "again", place: "before", actions: [{ do: "key", key: 0 }] } });
    expect(r.steps[0]?.failures[0]).toContain("the recorded action was not sent after it");
    expect(r.steps[0]).toMatchObject({ mayHaveWritten: true, repair: { outcome: "failed" } });
    expect(sentOf(r)).toEqual([{ n: 4, saved: true, posts: "enter" }]);
    expect(c.sap.orders.size).toBe(c.orders + 1);
  });

  test("a save message shown with a question: the question can be answered, and what comes after it is no answer to the save", async () => {
    const c = await recordCreate();
    c.sap.acting = (a, act) => {
      const open = c.sap.popups.length;
      const note = act(a);
      if (a.do === "key" && a.key === 11) c.sap.popups = [{ title: "Output", text: "Print the order now?", question: true }];
      if (open && !c.sap.popups.length) c.sap.status = "E: No printer is set for this user";
      return note;
    };
    const orders = c.sap.orders.size;
    const go = (actions: unknown[]) => c.call("sap_replay", { name: "create", from: 5, repair: { why: "x", place: "after", actions } });
    await c.call("sap_replay", { name: "create" });
    expect(c.sap.orders.size).toBe(orders + 1);
    // Not another save, while the question is open.
    expect((await go([{ do: "key", key: 11 }])).text).toContain("SAP said that it saved");
    expect((await go([{ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }])).text).toContain("No printer is set");
    const again = await go([{ do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, { do: "key", key: 0 }, { do: "key", key: 11 }]);
    expect(again.text).toContain("SAP said that it saved");
    expect(c.sap.orders.size).toBe(orders + 1);
  });

  test("a save that ended in an error: a warning shown before it is not SAP's answer to it, a new one is", async () => {
    for (const [after, sent] of [["W: Check the date", false], ["W: Credit limit", true]] as const) {
      const c = await recordCreate();
      let saves = 0;
      c.sap.acting = (a, act) => {
        if (a.do === "key" && a.key === 11) {
          if (saves++) return "key Control+s";
          c.sap.status = after;
          throw new Error("timed out");
        }
        const note = act(a);
        if (c.sap.screen === "200") c.sap.status = "W: Check the date";
        return note;
      };
      const t = structuredClone(c.test);
      const first = await replay(c.sap.driver(), c.policy, t, { leaveOnFailure: false });
      expect(first.steps[4]).toMatchObject({ outcome: "fail", mayHaveWritten: true });
      await replay(c.sap.driver(), c.policy, t, { from: 5, leaveOnFailure: false, sent: sentOf(first), repair: { why: "x", place: "after", actions: [{ do: "key", key: 11 }] } });
      expect([after, saves]).toEqual([after, sent ? 2 : 1]);
    }
  });

  test("a warning SAP answered the save with, then a repair that was refused: the Enter that acknowledges it still goes", async () => {
    const c = await recordCreate();
    c.sap.saveWarning = "Minimum quantity has not been reached";
    await c.call("sap_replay", { name: "create" });
    const orders = c.sap.orders.size;
    const refused = await c.call("sap_replay", { name: "create", from: 5, repair: { why: "a warning", place: "before", actions: [{ do: "key", key: 0 }] } });
    expect(refused.text).toContain("the repair was refused");
    await c.call("sap_replay", { name: "create", from: 5, repair: { why: "a warning", place: "after", actions: [{ do: "key", key: 0 }] } });
    expect(c.sap.orders.size).toBe(orders + 1);
  });

  test("a write whose button is not on the screen was not sent: it does not count as written, and a repair stands in for it", async () => {
    const c = await recordCreate();
    // Web GUI rates a press it cannot find as a write, and says so when it is sent.
    const moved = structuredClone(c.test);
    moved.steps[4] = { action: { do: "press", id: "wnd[0]/usr/btnPOST" }, risk: "commit" };
    const d = c.sap.driver();
    const assess = d.assess;
    d.assess = async (a, o) => (a.do === "press" ? { risk: "commit", reason: "not on the screen" } : assess(a, o));
    const orders = c.sap.orders.size;
    const r = await replay(d, c.policy, moved, { leaveOnFailure: false });
    expect(r.steps[4]).toMatchObject({ outcome: "fail", phase: "act" });
    expect(r.steps[4]?.mayHaveWritten).toBeUndefined();
    // Nor did a repair's write whose button is not there: the next one still stands in.
    const next = (action: Record<string, unknown>, sent = sentOf(r)) => replay(d, c.policy, moved, { from: 5, leaveOnFailure: false, sent, repair: { why: "the button moved", place: "instead", actions: [action] } });
    const absent = await next({ do: "press", id: "wnd[0]/usr/btnPOST2" });
    expect(absent.steps[0]?.failures[0]).toContain("no control named");
    expect(absent.steps[0]?.mayHaveWritten).toBeUndefined();
    await next({ do: "key", key: 11 }, sentOf(absent));
    expect(c.sap.orders.size).toBe(orders + 1);
  });

  test("a popup SAP raises at a write: its confirming button is the write, its Cancel is not", async () => {
    const screen = parseScreen(
      ['TRANSACTION ZA01  PROGRAM SAPMZA01  SCREEN 200', 'WINDOW wnd[0]  "Create Order: Overview"', 'WINDOW wnd[1]  "Save incomplete document"', "wnd[1]/usr/btnSPOP-OPTION1  button  Save", "wnd[1]/usr/btnSPOP-OPTION2  button  Edit", "wnd[1]/tbar[0]/btn[12]  button  Cancel (Escape)"].join("\n"),
    );
    const write = { action: { do: "key", key: 11 }, risk: "commit" };
    const plain = { action: { do: "key", key: 0 }, risk: "navigate" };
    expect(writeInFlight(write, undefined, screen)).toBe("this");
    expect(writeInFlight(plain, write, screen)).toBe("previous");
    expect(writeInFlight(plain, plain, screen)).toBeUndefined();
    expect(confirms(normalizeAction({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }), screen)).toBe(true);
    expect(confirms(normalizeAction({ do: "key", key: 0 }), screen)).toBe(true);
    expect(confirms(normalizeAction({ do: "press", id: "wnd[1]/tbar[0]/btn[12]" }), screen)).toBe(false);
    expect(confirms(normalizeAction({ do: "key", key: 12 }), screen)).toBe(false);
    expect(confirms(normalizeAction({ do: "set", id: "x", value: "1" }), screen)).toBe(false);
  });

  test("a popup button that opens with No but does not decline confirms the write", () => {
    const screen = parseScreen(
      ['TRANSACTION ZA01  PROGRAM SAPMZA01  SCREEN 200', 'WINDOW wnd[0]  "Create Order: Overview"', 'WINDOW wnd[1]  "Save incomplete document"', "wnd[1]/usr/btnSPOP-OPTION1  button  Nein, trotzdem buchen", "wnd[1]/usr/btnSPOP-OPTION2  button  Non-Validating Action", "wnd[1]/usr/btnSPOP-OPTION3  button  Nein, nicht sichern"].join("\n"),
    );
    expect(confirms(normalizeAction({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }), screen)).toBe(true);
    expect(confirms(normalizeAction({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION2" }), screen)).toBe(true);
    expect(confirms(normalizeAction({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION3" }), screen)).toBe(false);
  });

  test("write off: a repair cannot write either", async () => {
    const c = await recordCreate();
    const r = await replay(c.sap.driver(), policyFromEnv({ SAP_WRITE: "off" }), c.test, { from: 5, repair: { why: "x", actions: [{ do: "key", key: 11 }], place: "instead" } });
    expect(r.steps[0]?.failures[0]).toContain("refused");
    expect(c.sap.next).toBe(5002);
  });
});

describe("sap_replay with from, repair and format json", () => {
  test("the tool resumes with a repair and answers as data", async () => {
    const s = await recordDisplay();
    s.sap.popupsFor.set("5000", [question]);
    const first = JSON.parse((await s.call("sap_replay", { name: "display", format: "json" })).text);
    expect(first.passed).toBe(false);
    expect(first.steps[2].phase).toBe("landing");
    expect(first.screenFull).toContain("btnSPOP-OPTION1");
    const again = await s.call("sap_replay", { name: "display", format: "json", from: 3, variables: first.variables, repair: { why: "a question popup", actions: [{ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }], place: "after" } });
    expect(again.error).toBe(false);
    const r = JSON.parse(again.text);
    expect(r.passed).toBe(true);
    expect(r.proposal.test.steps.length).toBe(5);
    expect(r.text).toContain("REPAIRED at step 3");
    // Nothing was written next to the recording.
    await writeFile(join(s.dir, "x"), "");
    expect((await s.file("display.saptest.json")).steps.length).toBe(4);
  });

  // Review of 0.9.0: "from" said "with that run's variables", and nothing kept them: a resume typed the recorded values.
  test('a resume without "variables" runs with the last run\'s: "from":2 types 7777, not the recorded 5000; none kept: pass them again', async () => {
    const s = await setup();
    await s.rec("start", { name: "display order" });
    await s.act({ do: "okcode", value: "/nZA03" });
    await s.act({ do: "set", id: "ctxtZORD-VBELN", value: "5000" });
    await s.act({ do: "key", key: 0 });
    await s.rec("variable", { name: "order", value: "5000" });
    await s.act({ do: "key", key: 3 });
    await s.rec("stop");
    // No run yet in this server: nothing is kept, so nothing runs.
    s.sap.acts = [];
    const none = await s.call("sap_replay", { name: "display order", from: 2 });
    expect(none.error).toBe(true);
    expect(none.text).toContain('Pass "variables" again, as the Variables line of that run lists them');
    expect(s.sap.acts).toEqual([]);
    const first = await s.call("sap_replay", { name: "display order", variables: { order: "7777" } });
    expect(first.error).toBe(true);
    expect(first.text).toContain('Variables: ${order} = "7777"');
    expect(first.text).toContain("FAIL 3.");
    s.sap.acts = [];
    const again = await s.call("sap_replay", { name: "display order", from: 2 });
    const typed = s.sap.acts.filter((a) => a.do === "set").map((a) => a.value);
    expect(typed).toEqual(["7777"]);
    expect(again.text).toContain('Variables: ${order} = "7777"');
    // Given "variables" win over the kept ones.
    s.sap.acts = [];
    await s.call("sap_replay", { name: "display order", from: 2, variables: { order: "5000" } });
    expect(s.sap.acts.filter((a) => a.do === "set").map((a) => a.value)).toEqual(["5000"]);
  });

  // Review of PR 320: the kept variables were the recording's last run on any session. A resume on one session went on
  // with another's inputs (a write with them, a secret of another system typed).
  test('a resume without "variables" goes on with the last run on its own session, never another session\'s (guard)', async () => {
    const other = new FakeSap("sapgui");
    other.info.id = "fake:2";
    const s = await setup({ SAP_WRITE: "on" }, new FakeSap(), undefined, [other]);
    const act = (action: Record<string, unknown>) => s.call("sap_act", { action, session: "fake:1" });
    await s.rec("start", { name: "display order", session: "fake:1" });
    await act({ do: "okcode", value: "/nZA03" });
    await act({ do: "set", id: "ctxtZORD-VBELN", value: "5000" });
    await act({ do: "key", key: 0 });
    await s.rec("variable", { name: "order", value: "5000" });
    await act({ do: "key", key: 3 });
    await s.rec("stop");
    expect((await s.call("sap_replay", { name: "display order", variables: { order: "7777" }, session: "fake:1" })).text).toContain("FAIL 3.");
    expect((await s.call("sap_replay", { name: "display order", variables: { order: "8888" }, session: "fake:2" })).text).toContain("FAIL 3.");
    s.sap.acts = [];
    other.acts = [];
    const one = await s.call("sap_replay", { name: "display order", from: 2, session: "fake:1" });
    expect(s.sap.acts.filter((a) => a.do === "set").map((a) => a.value)).toEqual(["7777"]);
    expect(one.text).toContain('Variables: ${order} = "7777"');
    expect(one.text).not.toContain("8888");
    expect(other.acts).toEqual([]);
    const two = await s.call("sap_replay", { name: "display order", from: 2, session: "fake:2" });
    expect(other.acts.filter((a) => a.do === "set").map((a) => a.value)).toEqual(["8888"]);
    expect(two.text).toContain('Variables: ${order} = "8888"');
    // Another system on the same session id (a new logon): nothing kept, nothing runs.
    other.info.system = "QAS";
    other.acts = [];
    const moved = await s.call("sap_replay", { name: "display order", from: 2, session: "fake:2" });
    expect(moved.error).toBe(true);
    expect(moved.text).toContain('Pass "variables" again');
    expect(other.acts).toEqual([]);
  });

  // Review of 0.9.0: every failure ended with "fix the screen, then sap_replay with "from":N": a save sent again, a
  // refusal of the guard worked around, an unmapped step failed again. Review of PR 320: at a save that led where it was
  // recorded to and failed its check (a new number), verify judged the same check again: a loop. The capture repair is the way on.
  test('a save that failed its check: the capture repair, never "from":N alone nor a verify that judges the same check; it sends no save (writes on)', async () => {
    const c = await recordCreate();
    const orders = c.sap.orders.size;
    const r = await c.call("sap_replay", { name: "create" });
    expect(r.error).toBe(true);
    expect(c.sap.orders.size).toBe(orders + 1);
    expect(r.text).toContain("FAIL 5.");
    expect(r.text).toContain("failed (check)");
    expect(r.text).toContain('Step 5 may have written: it led where it was recorded to, and its checks failed. Do not send it again. For a number SAP made anew: sap_replay {"from":5,"repair":{"why":"...","capture":{"var":"order","from":"status","pattern":"Order (\\\\d+)"}}}');
    expect(r.text).not.toContain('"verify"');
    expect(r.text).not.toContain('"from":5 (the');
    // As the answer says: one call, no second save, the rest runs.
    const next = await c.call("sap_replay", { name: "create", from: 5, repair: { why: "a new number", capture: { var: "order", from: "status", pattern: "Order (\\d+)" } } });
    expect(next.error).toBe(false);
    expect(next.text).toContain("REPAIRED at step 5");
    expect(c.sap.orders.size).toBe(orders + 1);
  });

  test("a resume in the same server does not send a save again, whatever the call asks; a run from the start is a new run", async () => {
    const c = await recordCreate();
    const orders = c.sap.orders.size;
    await c.call("sap_replay", { name: "create" });
    expect(c.sap.orders.size).toBe(orders + 1);
    const repair = (place: string) => ({ why: "save again", place, actions: [{ do: "key", key: 11 }] });
    // The refusals in between do not make the server forget it.
    for (const more of [{ from: 5 }, { from: 5, repair: repair("instead") }, { from: 5, repair: repair("before") }, { from: 5, repair: repair("after") }, { from: 3 }, { from: 5 }]) {
      const r = await c.call("sap_replay", { name: "create", ...more });
      expect(r.error).toBe(true);
      expect(r.text).toMatch(/was sent (by the run before )?and may have written|the recorded write already ran/);
    }
    expect(c.sap.orders.size).toBe(orders + 1);
    await c.call("sap_replay", { name: "create" });
    expect(c.sap.orders.size).toBe(orders + 2);
  });

  test("the recording edited after a run that saved: the save is still not sent again", async () => {
    const c = await recordCreate();
    const path = join(c.dir, "create.saptest.json");
    const run = async (edit: (t: SapTest) => void, from: number) => {
      await writeFile(path, serializeTest(c.test));
      await c.call("sap_replay", { name: "create" });
      const orders = c.sap.orders.size;
      const edited = structuredClone(c.test);
      edit(edited);
      await writeFile(path, serializeTest(edited));
      // On the screen the save is sent from.
      for (const step of c.test.steps.slice(0, 4)) await c.sap.driver().act(normalizeAction(step.action as Record<string, unknown>));
      const r = await c.call("sap_replay", { name: "create", from });
      expect(c.sap.orders.size).toBe(orders);
      return r.text;
    };
    // Its check relaxed, as the failure said.
    expect(await run((t) => void (t.steps[4]!.expect = [{ check: "status", op: "contains", value: "saved" }]), 5)).toContain("step 5 was sent by the run before and may have written");
    // A step added before it: the save is step 6 now.
    const moved = await run((t) => void t.steps.splice(1, 0, { action: { do: "check", id: "chkZORD-RUSH", value: true } }), 6);
    expect(moved).toContain("step 6 was sent by the run before and may have written");
    expect(moved).toContain("its step 5 is taken as step 6 now");
  });

  test("the proposed change written into the recording after a repair that saved: no step of the repair is sent again", async () => {
    /** The orders the resume saved on top of the repair's, and its answer. */
    const run = async (edit: (now: SapTest, proposed: SapTest) => SapTest, from: number) => {
      const c = await recordCreate();
      const t = structuredClone(c.test);
      t.steps[4]!.expect = [{ check: "status", op: "contains", value: "has been saved" }];
      t.steps[5]!.expect = [{ check: "title", op: "contains", value: "Another title" }];
      const path = join(c.dir, "create.saptest.json");
      await writeFile(path, serializeTest(t));
      let refused = false;
      c.sap.acting = (a, act) => {
        if (a.do !== "key" || a.key !== 11 || refused) return act(a);
        refused = true;
        c.sap.screen = "100";
        c.sap.status = "E: Fill in all required fields";
        return "key Ctrl+S";
      };
      await c.call("sap_replay", { name: "create" });
      const orders = c.sap.orders.size;
      // The save in another form than the recorded one, so only the proposal says what ran.
      const actions = [{ do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, { do: "key", key: 0 }, { do: "key", key: "Control+s" }];
      const repaired = JSON.parse((await c.call("sap_replay", { name: "create", from: 5, format: "json", repair: { why: "a quantity", place: "after", actions } })).text);
      expect(c.sap.orders.size).toBe(orders + 1);
      expect(repaired.text).toContain("Once the proposed change is in the recording, step 6 is step 9.");
      await writeFile(path, serializeTest(edit(structuredClone(t), repaired.proposal.test)));
      // On the screen the step resumed at would run on: the save on the overview, the steps before it on the initial screen.
      for (const step of t.steps.slice(0, from === 8 ? 4 : 3)) await c.sap.driver().act(normalizeAction(step.action as Record<string, unknown>));
      const r = await c.call("sap_replay", { name: "create", from });
      return { text: r.text, saved: c.sap.orders.size - orders - 1 };
    };
    const whole = (_: SapTest, p: SapTest) => p;
    for (const from of [6, 7, 8]) {
      const r = await run(whole, from);
      expect([from, r.saved, r.text.includes("step 8 was sent by the run before")]).toEqual([from, 0, true]);
    }
    // Written in with another change, or only the repair's save.
    expect((await run((_, p) => (p.steps.splice(9, 1), p), 6)).saved).toBe(0);
    expect((await run((t, p) => (t.steps.splice(5, 0, p.steps[7]!), t), 6)).saved).toBe(0);
    // The step after it goes on, also when it was changed in place.
    expect((await run(whole, 9)).text).not.toContain("was sent by the run before");
    expect((await run((t) => ((t.steps[5]!.action = { do: "key", key: 0 }), t), 6)).text).not.toContain("was sent by the run before");
  });

  test("where the steps a run sent are in the edited recording", () => {
    const at = (n: number, ran: string, now: string) => sentNow([{ n, waits: "W: x" }], [...ran], [...now]);
    for (const [n, ran, now, is] of [
      [3, "abSc", "abSc", 3],
      [3, "abSc", "xabSc", 4],
      [3, "abSc", "abSxyz", 3],
      [3, "abSc", "abTc", 3],
      // Changed around it too: the last step it can be.
      [3, "abScd", "axSyd", 4],
      // A copy of it added: the later one.
      [3, "abSc", "abSSc", 4],
    ] as const)
      expect([ran, now, at(n, ran, now)]).toEqual([ran, now, [{ n: is, waits: "W: x" }]]);
    expect(at(3, "abSc", "abc")).toEqual([]);
  });

  test("a step that may have written and did not land: verify, never \"from\":N alone", () => {
    const failed = (more: Partial<StepResult>): StepResult => ({ n: 5, outcome: "fail", ms: 0, failures: ["x"], warnings: [], passed: [], mayHaveWritten: true, ...more });
    expect(nextText(failed({ phase: "landing" }))).toBe('Step 5 may have written: check in SAP whether it saved. If it did, put the session on the screen step 5 led to and call sap_replay {"from":5,"verify":true}; never "from":5 alone. If it did not, do that step by hand first (sap_act), then the same.');
    // A refusal in the same step after its own write (a detour refused after the save): the write comes first.
    expect(nextText(failed({ phase: "refused" }))).toStartWith("Step 5 may have written: check in SAP whether it saved.");
    // Its check failed, and the step is no recorded write (a detour wrote): no capture repair, which only a write takes.
    const said = nextText(failed({ phase: "check" }), { action: { do: "key", key: 0 }, risk: "navigate" } as SapTest["steps"][number]);
    expect(said).toBe("Step 5 may have written: it led where it was recorded to, and its checks failed. Do not send it again. Check in SAP whether it saved, and change the test.");
  });

  // Review of PR 320: a refusal after a step that saved said only "change the test": replayed from the start, the save ran twice.
  test("a refusal after a step that may have written says so: never replay from the start before checking in SAP", async () => {
    const c = await recordCreate();
    const t: SapTest = structuredClone(c.test);
    t.steps[4]!.expect = [{ check: "status", op: "contains", value: "has been saved" }];
    await writeFile(join(c.dir, "create.saptest.json"), serializeTest(t));
    const blocked = await setup({ SAP_WRITE: "on", SAP_BLOCK_TCODES: "ZA03" }, c.sap, c.dir);
    const orders = c.sap.orders.size;
    const r = await blocked.call("sap_replay", { name: "create" });
    expect(c.sap.orders.size).toBe(orders + 1);
    expect(r.text).toContain("FAIL 6.");
    expect(r.text).toContain("failed (refused)");
    expect(r.text).toContain("The guard refused step 6: change the test or leave that step to the person. Step 5 may have written: never replay from the start before you have checked in SAP, it could save twice.");
  });

  test("a step the guard refused: no resume and no repair are offered", async () => {
    const d = await recordDisplay();
    const blocked = await setup({ SAP_WRITE: "on", SAP_BLOCK_TCODES: "ZA03" }, d.sap, d.dir);
    const r = await blocked.call("sap_replay", { name: "display" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("failed (refused)");
    expect(r.text).toContain("The guard refused step 1: change the test or leave that step to the person.");
    expect(r.text).not.toContain('"from"');
    expect(r.text).not.toContain('"repair"');
  });

  test('an unmapped step: "from" the next step, once that part is done by hand', async () => {
    const d = await recordDisplay();
    const t: SapTest = structuredClone(d.test);
    t.steps.splice(2, 0, { unmapped: "action/2/grid" } as SapTest["steps"][number]);
    await writeFile(join(d.dir, "display.saptest.json"), serializeTest(t));
    const r = await d.call("sap_replay", { name: "display" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("FAIL 3.");
    expect(r.text).toContain('sap_replay with "from":4 once that part is done by hand');
    expect(r.text).not.toContain('"from":3');
  });

  test("a repair without from is not run", async () => {
    const s = await recordDisplay();
    const r = await s.call("sap_replay", { name: "display", repair: { why: "x", capture: { var: "a", from: "status", pattern: "x" } } });
    expect(r.error).toBe(true);
    expect(r.text).toContain('a repair needs "from"');
  });

  test("a repair of the wrong shape is refused with its shape (the schema is checked by the tool, not in tools/list)", async () => {
    const s = await recordDisplay();
    const r = await s.call("sap_replay", { name: "display", from: 3, repair: { actions: [{ do: "key", key: "Enter" }], place: "later" } });
    expect(r.error).toBe(true);
    expect(r.text).toContain('"repair" is not a repair: why:');
    expect(r.text).toContain("place:");
    expect(r.text).toContain('Its shape: {"why":"what changed"');
  });
});
