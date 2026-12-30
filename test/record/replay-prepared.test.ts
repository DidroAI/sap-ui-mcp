/**
 * PREPARED (SAP-224): with writes off a replay or test that reaches its write runs every step before it, stops there
 * on that screen and hands the write to the person. Never a pass. After the person saves, a verify run judges the
 * rest. Two-way guard tests: the steps before the write run, the write is never sent, also not by a verify run.
 * Synthetic sessions only (FakeSap).
 */
import { describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction } from "../../src/core/action.js";
import { policyFromEnv, preparedStep } from "../../src/core/guard.js";
import type { Assessment } from "../../src/core/types.js";
import { replayCommand } from "../../src/cli/record.js";
import { parseTest, type SapTest, serializeTest } from "../../src/screen/format.js";
import { notPreparedHere, readReceipt } from "../../src/record/receipts.js";
import { recorderOptionsFromEnv } from "../../src/record/recorder.js";
import { junit, replay, resultText } from "../../src/record/replay.js";
import { configFor } from "../../src/runner/config.js";
import { testCommand } from "../../src/runner/cli.js";
import { jsonReport, junitReport, listLine, listSummary } from "../../src/runner/reporters.js";
import { runTests } from "../../src/runner/run.js";
import { connect, runVerified } from "../../src/sdk/index.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();
const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });
const SAVE = (a: { do: string; key?: unknown }) => a.do === "key" && Number(a.key) === 11;

/** Records "create an order (save), then display it" through the MCP server, writes on. */
async function recorded(state?: string) {
  const dir = await tmp("prepared-");
  const sap = new FakeSap();
  const record = recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test");
  const policy = policyFromEnv({ SAP_WRITE: "on" });
  const { server } = createServer({ recordTools: true, policy, surfaces: [sap], record, pollMs: 5, state });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const act = (action: Record<string, unknown>) => call("sap_act", { action });
  await call("sap_record", { op: "start", name: "Create and display" });
  await act({ do: "okcode", value: "/nZA01" });
  await act({ do: "set", id: "ctxtZORD-KUNNR", value: "2200" });
  await act({ do: "set", id: "txtZORD-MENGE", value: "7" });
  await act({ do: "key", key: 0 });
  await act({ do: "key", key: 11 });
  await call("sap_record", { op: "capture", name: "order", from: "status", pattern: "Order (\\d+)" });
  await act({ do: "okcode", value: "/nZA03" });
  await act({ do: "set", id: "ctxtZORD-VBELN", value: "5001" });
  await act({ do: "key", key: 0 });
  await call("sap_record", { op: "assert", check: "field", id: "ctxtZORD-KUNNR", equals: "2200" });
  await call("sap_record", { op: "stop" });
  const path = join(dir, "create-and-display.saptest.json");
  const t = parseTest(await readFile(path, "utf8"));
  return { sap, dir, path, test: t, call };
}

/** The person saves on the screen the replay left: straight to the session, as their own key press. */
const personSaves = (sap: FakeSap) => sap.driver().act(normalizeAction({ do: "key", key: 11 }));

describe("preparedStep: which refusals are PREPARED", () => {
  const save = normalizeAction({ do: "key", key: 11 });
  const known: Assessment = { risk: "commit", reason: "key 11: Save (Ctrl+S)" };
  test("a write the server knows, refused only because writes are off", () => {
    expect(preparedStep(off, save, known)).toBe('press "Save (Ctrl+S)"');
  });
  test("never with writes on, for a refusal of the lists, an action the server cannot judge, no write to save, or the logon's end", () => {
    expect(preparedStep(on, save, known)).toBeUndefined();
    const blocked = policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "ZA01" });
    expect(preparedStep(blocked, normalizeAction({ do: "okcode", value: "/nZA01" }), { risk: "commit", reason: "a transaction" })).toBeUndefined();
    expect(preparedStep(off, save, { risk: "commit", reason: "key 11 has no button here, so what it does is unknown" })).toBeUndefined();
    expect(preparedStep(off, save, { risk: "commit", reason: "/h", refusal: "It starts the debugger." })).toBeUndefined();
    expect(preparedStep(off, save, { risk: "commit", reason: "/nex", closes: true })).toBeUndefined();
    expect(preparedStep(off, save, { risk: "navigate", reason: "Enter" })).toBeUndefined();
    expect(preparedStep(off, normalizeAction({ do: "open", app: "#Shell-startGUI?sap-ui2-tcode=VA02;DYNP_OKCODE=SICH" }), { risk: "commit", reason: "the address carries a function code" })).toBeUndefined();
  });
  test("a control only not known to be safe: PREPARED only when the recording marked the step as its write", () => {
    const press = normalizeAction({ do: "press", id: "wnd[0]/usr/btnGO" });
    const unsure: Assessment = { risk: "commit", reason: 'button "Go" is not known to be safe' };
    expect(preparedStep(off, press, unsure)).toBeUndefined();
    expect(preparedStep(off, press, unsure, true)).toContain("Go");
  });
});

describe("replay up to the write (writes off)", () => {
  test("two-way: the steps before the save run, the save is never sent, the session stays on its screen; PREPARED, not passed", async () => {
    const { sap, test: t } = await recorded();
    const orders = sap.orders.size;
    const from = sap.acts.length;
    const r = await replay(sap.driver(), off, t, { pollMs: 5 });
    expect(r.passed).toBe(false);
    expect(r.aborted).toBeUndefined();
    expect(r.prepared?.step).toBe(5);
    expect(r.prepared?.press).toContain("Save");
    expect(r.steps.map((s) => s.outcome)).toEqual(["pass", "pass", "pass", "pass", "prepared", "skipped", "skipped", "skipped"]);
    expect(r.steps[4]?.failures).toEqual([]);
    // Sent: the four steps before the save. Not sent: the save, and no /n after it (the input is the person's).
    const sent = sap.acts.slice(from);
    expect(sent.length).toBe(4);
    expect(sent.some(SAVE)).toBe(false);
    expect(sent.some((a) => a.do === "okcode" && a.value === "/n")).toBe(false);
    expect(sap.orders.size).toBe(orders);
    expect((await sap.driver().refresh()).transaction).toBe("ZA01");
    const said = resultText(r);
    expect(said.split("\n")[0]).toStartWith("PREPARED  Create and display");
    expect(said).toContain("Not a pass. Left to the person: ");
    expect(said).toContain('replay from step 5 with "verify" and the same variables (CLI: --verify)');
    expect(said).toContain("PREP 5.");
    expect(said).toContain("Screen left for the person:");
  });

  test("after the person saves, a verify run from that step judges it and runs the rest: PASS; the save is sent once, by the person", async () => {
    const { sap, test: t } = await recorded();
    const orders = sap.orders.size;
    const r = await replay(sap.driver(), off, t, { pollMs: 5 });
    expect(r.prepared?.step).toBe(5);
    await personSaves(sap);
    const from = sap.acts.length;
    const v = await replay(sap.driver(), off, t, { pollMs: 5, from: 5, verify: true });
    expect(v.passed).toBe(true);
    expect(v.prepared).toBeUndefined();
    expect(v.steps.map((s) => s.outcome)).toEqual(["pass", "pass", "pass", "pass"]);
    // The order the person saved is captured at the save step and displayed after it.
    expect(v.variables.order).toBe(String(sap.next - 1));
    expect(v.steps[0]?.warnings[0]).toContain("done by hand");
    expect(sap.acts.slice(from).some(SAVE)).toBe(false);
    expect(sap.orders.size).toBe(orders + 1);
  });

  test("verify needs proof of the save: Back to the same screen fails and the receipt stays PREPARED; the recorded success message is proof", async () => {
    const { sap, path, dir, test: t } = await recorded();
    const state = join(dir, "state");
    // The save step with no check or capture of its own, and the last step: only its screen and status bar judge it.
    const bare: SapTest = structuredClone(t);
    bare.steps = bare.steps.slice(0, 5);
    delete bare.steps[4]!.capture;
    delete bare.steps[4]!.expect;
    bare.steps[4]!.after!.status = { type: "S", text: "Order 5001 has been saved" };
    await writeFile(path, serializeTest(bare));
    const orders = sap.orders.size;
    expect(await replayCommand([path], [sap], off, () => {}, undefined, state)).toBe(1);
    const prepared = await readReceipt(state, path, bare);
    expect(prepared?.latest.status).toBe("prepared");
    // The person presses Back, not Save: the screen the save leads to, nothing saved.
    await sap.driver().act(normalizeAction({ do: "key", key: 3 }));
    const out: string[] = [];
    expect(await replayCommand([path, "--verify"], [sap], off, (s) => out.push(s), undefined, state)).toBe(1);
    expect(out.join("\n")).toContain("nothing shows that step 5 was saved");
    expect(await readReceipt(state, path, bare)).toEqual(prepared);
    expect(sap.orders.size).toBe(orders);
    // Saved now (a new number): the success message the recording had is the proof.
    await replay(sap.driver(), off, bare, { pollMs: 5 });
    await personSaves(sap);
    expect(await replayCommand([path, "--verify"], [sap], off, () => {}, undefined, state)).toBe(0);
    expect(await readReceipt(state, path, bare)).toMatchObject({ latest: { status: "passed", steps: { passed: 5, total: 5 } } });
    expect(sap.orders.size).toBe(orders + 1);
  });

  // Review of 0.9.0: a transaction, title, field, visible or editable check holds on the screen Back leads to, and on
  // the PREPARED screen itself where a save does not change screens. Only a capture, a status check or the recorded
  // success message shows the save. Two ways: Back fails and the receipt stays prepared; Save passes.
  test("verify: a transaction check on the save step is no proof of the save; Back fails, the receipt stays prepared; Save passes (guard)", async () => {
    const { sap, path, dir, test: t } = await recorded();
    const state = join(dir, "state");
    const checked: SapTest = structuredClone(t);
    checked.steps = checked.steps.slice(0, 5);
    delete checked.steps[4]!.capture;
    checked.steps[4]!.expect = [{ check: "transaction", op: "equals", value: "ZA01" }];
    checked.steps[4]!.after!.status = { type: "S", text: "Order 5001 has been saved" };
    await writeFile(path, serializeTest(checked));
    const orders = sap.orders.size;
    expect(await replayCommand([path], [sap], off, () => {}, undefined, state)).toBe(1);
    // As the command reads it: the receipt is for the file's content.
    const file = parseTest(await readFile(path, "utf8"));
    const prepared = await readReceipt(state, path, file);
    expect(prepared?.latest).toMatchObject({ status: "prepared", prepared: 5 });
    // Back (F3), not Save: ZA01 still, nothing saved.
    await sap.driver().act(normalizeAction({ do: "key", key: 3 }));
    const out: string[] = [];
    expect(await replayCommand([path, "--verify"], [sap], off, (s) => out.push(s), undefined, state)).toBe(1);
    const said = out.join("\n");
    expect(said).toStartWith("FAIL");
    expect(said).toContain("nothing shows that step 5 was saved");
    expect(await readReceipt(state, path, file)).toEqual(prepared);
    expect(sap.orders.size).toBe(orders);
    // Save: the recorded success message is the proof.
    await replay(sap.driver(), off, checked, { pollMs: 5 });
    await personSaves(sap);
    const saved: string[] = [];
    expect(await replayCommand([path, "--verify"], [sap], off, (s) => saved.push(s), undefined, state)).toBe(0);
    expect(saved.join("\n")).toStartWith("PASS");
    expect(await readReceipt(state, path, file)).toMatchObject({ latest: { status: "passed", steps: { passed: 5, total: 5 } } });
    expect(sap.orders.size).toBe(orders + 1);
  });

  test("verify: a status check or a capture on the save step is proof; a title, field, visible or editable check alone is not", async () => {
    const { sap, test: t } = await recorded();
    const base: SapTest = structuredClone(t);
    base.steps = base.steps.slice(0, 5);
    delete base.steps[4]!.capture;
    delete base.steps[4]!.after!.status;
    const run = async (expect_: SapTest["steps"][number]["expect"], capture?: SapTest["steps"][number]["capture"]) => {
      const x: SapTest = structuredClone(base);
      x.steps[4]!.expect = expect_;
      if (capture) x.steps[4]!.capture = capture;
      await replay(sap.driver(), off, x, { pollMs: 5 });
      await personSaves(sap);
      return replay(sap.driver(), off, x, { pollMs: 5, from: 5, verify: true });
    };
    const notProof = [
      { check: "title", op: "contains", value: "Create Order" },
      { check: "field", id: "ctxtZORD-KUNNR", op: "equals", value: "" },
      { check: "visible", id: "ctxtZORD-KUNNR", op: "equals", value: "true" },
      { check: "editable", id: "ctxtZORD-KUNNR", op: "equals", value: "true" },
    ] as const;
    for (const c of notProof) {
      const v = await run([{ ...c }]);
      expect([c.check, v.passed, v.steps[0]?.failures[0]]).toEqual([c.check, false, expect.stringContaining("nothing shows that step 5 was saved")]);
    }
    expect((await run([{ check: "status", op: "contains", value: "has been saved" }])).passed).toBe(true);
    expect((await run([{ check: "statusType", op: "equals", value: "S" }])).passed).toBe(true);
    expect((await run(undefined, [{ var: "order", from: "status", pattern: "Order (\\d+)" }])).passed).toBe(true);
  });

  // Review of PR 320: a capture from the title or from a field holds on the screen Back leads to, as a title or field
  // check does. Only a capture from the status bar shows the save.
  test("verify after Back: a title or field capture on the save step is no proof; FAIL, nothing saved (guard)", async () => {
    const { sap, test: t } = await recorded();
    const base: SapTest = structuredClone(t);
    base.steps = base.steps.slice(0, 5);
    delete base.steps[4]!.expect;
    delete base.steps[4]!.after!.status;
    const captures = [
      [{ var: "t", from: "title" }],
      [{ var: "c", from: "field", id: "ctxtZORD-KUNNR" }],
    ] as const;
    for (const capture of captures) {
      const x: SapTest = structuredClone(base);
      x.steps[4]!.capture = capture.map((c) => ({ ...c }));
      const orders = sap.orders.size;
      expect((await replay(sap.driver(), off, x, { pollMs: 5 })).prepared?.step).toBe(5);
      // Back (F3), not Save.
      await sap.driver().act(normalizeAction({ do: "key", key: 3 }));
      const v = await replay(sap.driver(), off, x, { pollMs: 5, from: 5, verify: true });
      expect([capture[0].from, v.passed, v.steps[0]?.failures[0]]).toEqual([capture[0].from, false, expect.stringContaining("nothing shows that step 5 was saved")]);
      expect(sap.orders.size).toBe(orders);
    }
  });

  test("verify goes through the same guard: a later write is PREPARED again and the steps between it run", async () => {
    const { sap, test: t } = await recorded();
    const twice: SapTest = structuredClone(t);
    const again = structuredClone(t.steps[4]!);
    delete again.capture;
    twice.steps.push(again);
    await replay(sap.driver(), off, twice, { pollMs: 5 });
    await personSaves(sap);
    const orders = sap.orders.size;
    const from = sap.acts.length;
    const v = await replay(sap.driver(), off, twice, { pollMs: 5, from: 5, verify: true });
    expect(v.passed).toBe(false);
    expect(v.prepared?.step).toBe(9);
    expect(v.steps.map((s) => s.outcome)).toEqual(["pass", "pass", "pass", "pass", "prepared"]);
    expect(sap.acts.slice(from).some(SAVE)).toBe(false);
    expect(sap.orders.size).toBe(orders);
  });

  test("not PREPARED: with writes on the save runs; a blocked transaction and a failed check before the save are failures", async () => {
    const { sap, test: t } = await recorded();
    const orders = sap.orders.size;
    const w = await replay(sap.driver(), on, t, { pollMs: 5 });
    expect(w.passed).toBe(true);
    expect(w.prepared).toBeUndefined();
    expect(sap.orders.size).toBe(orders + 1);
    const blocked = await replay(sap.driver(), policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "ZA01" }), t, { pollMs: 5 });
    expect(blocked.prepared).toBeUndefined();
    expect(blocked.passed).toBe(false);
    const checked: SapTest = structuredClone(t);
    checked.steps[3]!.expect = [{ check: "status", op: "contains", value: "no such text" } as never];
    const c = await replay(sap.driver(), off, checked, { pollMs: 5 });
    expect(c.prepared).toBeUndefined();
    expect(c.steps[3]?.outcome).toBe("fail");
    expect(sap.orders.size).toBe(orders + 1);
  });

  test("not PREPARED: a step recorded as navigation that the guard judges a write now fails as refused", async () => {
    const { sap, test: t } = await recorded();
    const orders = sap.orders.size;
    const moved: SapTest = structuredClone(t);
    moved.steps[4]!.risk = "navigate";
    const r = await replay(sap.driver(), off, moved, { pollMs: 5 });
    expect(r.prepared).toBeUndefined();
    expect(r.steps[4]).toMatchObject({ outcome: "fail", phase: "refused" });
    expect(sap.orders.size).toBe(orders);
  });

  test('"verify" needs "from", and goes with no repair', async () => {
    const { sap, test: t } = await recorded();
    expect((await replay(sap.driver(), off, t, { pollMs: 5, verify: true })).aborted).toContain('"verify" needs "from"');
    expect((await replay(sap.driver(), off, t, { pollMs: 5, from: 5, verify: true, repair: { why: "x", actions: [{ do: "key", key: 0 }] } as never })).aborted).toContain("do not go together");
  });

  test("JUnit: a PREPARED step is a failure, skipped with the reason only when the run asked to stop at the write", async () => {
    const { sap, test: t } = await recorded();
    const r = await replay(sap.driver(), off, t, { pollMs: 5 });
    const plain = junit([r]);
    expect(plain).toContain('<failure type="prepared" message="PREPARED: ');
    expect(plain).toContain('failures="1"');
    const asked = junit([r], { untilWrite: true });
    expect(asked).toContain('<skipped message="PREPARED: ');
    expect(asked).toContain('failures="0"');
  });
});

describe("the replay command", () => {
  test("PREPARED: exit code 1, 0 only with --until-write; the receipt is prepared, never a pass, and keeps the last pass", async () => {
    const { sap, path, dir } = await recorded();
    const state = join(dir, "state");
    expect(await replayCommand([path], [sap], on, () => {}, undefined, state)).toBe(0);
    const pass = await readReceipt(state, path, parseTest(await readFile(path, "utf8")));
    const out: string[] = [];
    expect(await replayCommand([path], [sap], off, (s) => out.push(s), undefined, state)).toBe(1);
    expect(out.join("\n")).toStartWith("PREPARED");
    const prepared = await readReceipt(state, path, parseTest(await readFile(path, "utf8")));
    expect(prepared).toMatchObject({ latest: { status: "prepared", prepared: 5, write: "off", steps: { passed: 4, total: 8 } }, lastPass: pass?.lastPass });
    const report = join(dir, "r.xml");
    expect(await replayCommand([path, "--until-write", "--junit", report], [sap], off, () => {}, undefined, state)).toBe(0);
    expect(await readFile(report, "utf8")).toContain('<skipped message="PREPARED: ');
    // A failure is still exit code 1 with --until-write.
    expect(await replayCommand([path, "--until-write"], [sap], policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "ZA01" }), () => {})).toBe(1);
  });

  test("--until-write with several files: 0 only when every file ran; a PREPARED one before others is exit code 1", async () => {
    const { sap, path, dir } = await recorded();
    const display = join(dir, "display.saptest.json");
    const t = parseTest(await readFile(path, "utf8"));
    await writeFile(display, serializeTest({ ...t, name: "Display", steps: t.steps.slice(5).map((s) => ({ ...s })) }));
    const out: string[] = [];
    expect(await replayCommand([path, display, "--until-write"], [sap], policyFromEnv({ SAP_WRITE: "off" }), (s) => out.push(s), undefined, undefined)).toBe(1);
    expect(out.join("\n")).toContain("1 test(s) after the PREPARED one were not run: not a pass");
  });

  test("--verify after the person saved: resumes at the PREPARED step from the receipt; the receipt becomes passed", async () => {
    const { sap, path, dir } = await recorded();
    const state = join(dir, "state");
    const test = () => readFile(path, "utf8").then(parseTest);
    await expect(replayCommand([path, "--verify"], [sap], off, () => {}, undefined, state)).rejects.toThrow("has no PREPARED run to verify");
    expect(await replayCommand([path], [sap], off, () => {}, undefined, state)).toBe(1);
    await personSaves(sap);
    const out: string[] = [];
    expect(await replayCommand([path, "--verify"], [sap], off, (s) => out.push(s), undefined, state)).toBe(0);
    expect(out.join("\n")).toContain("Resumed at step 5");
    const r = await readReceipt(state, path, await test());
    expect(r).toMatchObject({ latest: { status: "passed", write: "off", steps: { passed: 8, total: 8 } } });
    expect(r?.lastPass?.at).toBe(r?.latest.at as string);
    expect(r?.latest.prepared).toBeUndefined();
    // Passed now: nothing left to verify.
    await expect(replayCommand([path, "--verify"], [sap], off, () => {}, undefined, state)).rejects.toThrow("its last run passed");
  });

  test("--verify on another client, system or surface than the PREPARED run's: refused with both named, nothing sent, the receipt stays", async () => {
    const { sap, path, dir } = await recorded();
    const state = join(dir, "state");
    const receipt = async () => readReceipt(state, path, parseTest(await readFile(path, "utf8")));
    expect(await replayCommand([path], [sap], off, () => {}, undefined, state)).toBe(1);
    const prepared = await receipt();
    // The save shows on the screen of each session: only where the session is differs.
    await personSaves(sap);
    const home = { ...sap.info };
    sap.acts = [];
    const was = `the PREPARED run was on ${home.system}/${home.client} (webgui), and this session is`;
    for (const [there, said] of [
      [{ client: "100" }, `${was} ${home.system}/100 (webgui)`],
      [{ system: "XYZ" }, `${was} XYZ/${home.client} (webgui)`],
    ] as const) {
      sap.info = { ...home, ...there };
      for (const args of [["--verify"], ["--verify", "--from", "5"]]) await expect(replayCommand([path, ...args], [sap], off, () => {}, undefined, state)).rejects.toThrow(said);
      expect(await receipt()).toEqual(prepared);
    }
    await expect(replayCommand([path, "--verify"], [new FakeSap("sapgui", home.system)], off, () => {}, undefined, state)).rejects.toThrow("and this session is ABA/800 (sapgui)");
    expect(sap.acts).toEqual([]);
    // Without a receipt nothing says where it was prepared: --from names the step, as before.
    sap.info = { ...home, client: "100" };
    expect(await replayCommand([path, "--verify", "--from", "5"], [sap], off, () => {}, undefined, join(dir, "none"))).toBe(0);
  });

  test("where a run was PREPARED: a part the receipt or the session does not say is not compared", () => {
    const at = { system: "ABA", client: "800", surface: "webgui" };
    expect(notPreparedHere({ system: "ABA/800", surface: "webgui" }, at)).toBeUndefined();
    for (const system of ["?", "ABA", "?/800"]) expect(notPreparedHere({ system, surface: "webgui" }, at)).toBeUndefined();
    expect(notPreparedHere({ system: "ABA/800", surface: "webgui" }, { surface: "webgui" })).toBeUndefined();
    expect(notPreparedHere({ system: "ABA/800", surface: "webgui" }, { ...at, client: "100" })).toContain("ABA/100");
  });

  // Review of 0.9.0: a failed --verify (or --from) left with /n as any failed run, and dropped the input left for the person.
  test("--verify before the person saved: exit code 1, not saved yet; no /n, the session stays on the PREPARED screen", async () => {
    const { sap, path, dir } = await recorded();
    const state = join(dir, "state");
    expect(await replayCommand([path], [sap], off, () => {}, undefined, state)).toBe(1);
    const from = sap.acts.length;
    const out: string[] = [];
    expect(await replayCommand([path, "--verify"], [sap], off, (s) => out.push(s), undefined, state)).toBe(1);
    expect(out.join("\n")).toContain("not saved yet: save it in SAP, then run --verify again");
    expect(sap.acts.slice(from)).toEqual([]);
    expect([sap.transaction, sap.screen, sap.fields["ctxtZORD-KUNNR"]]).toEqual(["ZA01", "200", "2200"]);
    // --from too: on the screen as it is, and it stays there (step 8, Enter, lands elsewhere than recorded).
    expect(await replayCommand([path, "--from", "8"], [sap], off, () => {}, undefined, state)).toBe(1);
    expect(sap.acts.slice(from)).toEqual([{ do: "key", key: 0 }]);
    expect([sap.transaction, sap.screen]).toEqual(["ZA01", "200"]);
  });

  test("a resumed run that is no verify of the PREPARED step writes no receipt", async () => {
    const { sap, path, dir } = await recorded();
    const state = join(dir, "state");
    expect(await replayCommand([path], [sap], off, () => {}, undefined, state)).toBe(1);
    const before = await readReceipt(state, path, parseTest(await readFile(path, "utf8")));
    await personSaves(sap);
    // --from alone (no verify), or verify of another step: the PREPARED receipt stays.
    await replayCommand([path, "--from", "6"], [sap], off, () => {}, undefined, state);
    await replayCommand([path, "--from", "6", "--verify"], [sap], off, () => {}, undefined, state);
    expect(await readReceipt(state, path, parseTest(await readFile(path, "utf8")))).toEqual(before);
    await expect(replayCommand([path, path, "--verify"], [sap], off, () => {}, undefined, state)).rejects.toThrow("--verify takes one recorded test file");
    await expect(replayCommand([path, "--from", "0"], [sap], off)).rejects.toThrow("--from takes a step number");
  });
});

describe("sap_replay", () => {
  test("PREPARED is no error and names the control; after the user saves, verify gives PASS and the receipt passed", async () => {
    const state = await tmp("prepared-state-");
    const dir = await tmp("prepared-off-");
    // The recording, made with writes on; the replays under a server with writes off.
    const made = await recorded();
    const path = join(dir, "create-and-display.saptest.json");
    await writeFile(path, await readFile(made.path, "utf8"));
    const record = recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test");
    const { server } = createServer({ recordTools: true, policy: off, surfaces: [made.sap], record, pollMs: 5, state });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_replay", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    const p = await call({ name: "Create and display" });
    expect(p.error).toBe(false);
    expect(p.text).toStartWith("PREPARED");
    expect(p.text).toContain("Left to the person: ");
    expect(made.sap.acts.some(SAVE)).toBe(true); // only the recording's own save, with writes on
    const saves = made.sap.acts.filter(SAVE).length;
    expect(await readReceipt(state, path, parseTest(await readFile(path, "utf8")))).toMatchObject({ latest: { status: "prepared", prepared: 5 } });
    await personSaves(made.sap);
    const home = made.sap.info;
    made.sap.info = { ...home, client: "100" };
    const other = await call({ name: "Create and display", from: 5, verify: true, variables: {} });
    expect(other.error).toBe(true);
    expect(other.text).toContain("the PREPARED run was on ABA/800 (webgui), and this session is ABA/100 (webgui)");
    made.sap.info = home;
    const v = await call({ name: "Create and display", from: 5, verify: true });
    expect(v.error).toBe(false);
    expect(v.text).toStartWith("PASS");
    expect(made.sap.acts.filter(SAVE).length).toBe(saves + 1);
    expect(await readReceipt(state, path, parseTest(await readFile(path, "utf8")))).toMatchObject({ latest: { status: "passed", steps: { passed: 8, total: 8 } } });
  });
});

describe("SDK and runner", () => {
  test("runVerified of a saving recording with writes off: PREPARED, not passed, no repair asked for", async () => {
    const dir = await tmp("prepared-sdk-");
    const rec = await connect({ surfaces: [new FakeSap()], write: "on", trace: { dir, name: "create" } });
    await rec.okcode("/nZA01");
    await rec.set("ctxtZORD-KUNNR", "2200");
    await rec.key(0);
    await rec.key(11);
    const { trace } = await rec.close();
    const fake = new FakeSap();
    const sap = await connect({ surfaces: [fake], write: "off" });
    let asked = 0;
    const r = await runVerified(sap, trace as string, { fallback: () => (asked++, undefined) });
    expect(r.passed).toBe(false);
    expect(r.prepared?.step).toBe(4);
    expect(asked).toBe(0);
    expect(fake.acts.some(SAVE)).toBe(false);
    await sap.close();
  });

  const RUNNER = JSON.stringify(resolve(import.meta.dir, "../../src/runner/index.ts"));
  async function project(): Promise<string> {
    const dir = await tmp("prepared-runner-");
    const file = join(dir, "a.sap.ts");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(
      file,
      `import { test } from ${RUNNER};\ntest("creates", { use: { write: "off" } }, async ({ sap }) => { await sap.okcode("/nZA01"); await sap.set("ctxtZORD-KUNNR", "2200"); await sap.key(0); await sap.key(11); });\n`,
    );
    return dir;
  }

  test("a test that reaches a save with writes off is PREPARED: exit code 1, 0 with --until-write; the save is never sent", async () => {
    const dir = await project();
    const fake = new FakeSap();
    const lines: string[] = [];
    expect(await testCommand([], { cwd: dir, surfaces: [fake], print: (l) => lines.push(l) })).toBe(1);
    const out = lines.join("\n");
    expect(out).toContain("PREPARED: stopped before a write (writes off); left to the person: ");
    expect(out).toContain("1 prepared (not passed)");
    expect(out).toContain("writes are off");
    expect(await testCommand(["--until-write"], { cwd: dir, surfaces: [fake], print: () => {} })).toBe(0);
    expect(fake.acts.some(SAVE)).toBe(false);
  });

  // Review of 0.9.0: the next test's reset (/n), or its own first okcode, dropped the input left for the person, and the
  // PREPARED test's afterEach hooks could leave the screen too. The run stops on that session, as replayAll does.
  const heldProject = async () => {
    const dir = await tmp("prepared-runner-");
    await writeFile(
      join(dir, "a.sap.ts"),
      `import { test } from ${RUNNER};\n` +
        `test.describe("orders", () => {\n` +
        `  test.afterEach(async ({ sap }) => { await sap.okcode("/n"); });\n` +
        `  test("creates", { use: { write: "off" } }, async ({ sap }) => { await sap.okcode("/nZA01"); await sap.set("ctxtZORD-KUNNR", "2200"); await sap.key(0); await sap.key(11); });\n` +
        `  test("reads", async ({ sap }) => { await sap.okcode("/nZA03"); });\n` +
        `});\n` +
        `test("no session", async () => {});\n`,
    );
    return dir;
  };

  test("after a PREPARED test nothing more is sent on its session: its afterEach is not run, the later tests are skipped with the reason (guard)", async () => {
    const dir = await heldProject();
    const config = await configFor(dir);
    const fake = new FakeSap();
    const r = await runTests({ config, surfaces: [fake] });
    const reason = 'not run: "creates" is PREPARED and its screen is left for the person';
    expect(r.tests.map((t) => [t.title, t.status, t.reason])).toEqual([
      ["orders › creates", "prepared", "afterEach not run: the screen is left for the person"],
      ["orders › reads", "skipped", reason],
      // A test that takes no sap never touches the session: it runs.
      ["no session", "passed", undefined],
    ]);
    expect(r.ok).toBe(false);
    // Nothing after the refused save: no /n of a reset or of the afterEach, no /nZA03. The input is still there.
    const sent = fake.acts.map((a) => (a.do === "okcode" ? String(a.value) : a.do === "key" ? `key ${String(a.key)}` : a.do));
    expect(sent).toEqual(["/nZA01", "set", "key 0"]);
    expect([fake.transaction, fake.screen, fake.fields["ctxtZORD-KUNNR"]]).toEqual(["ZA01", "200", "2200"]);
    // The list, its summary, JUnit and results.json say so; nothing tells anyone to leave without saving.
    const lines = r.tests.map(listLine);
    const said = [...lines, listSummary(r)].join("\n");
    expect(lines[0]).toContain('PREPARED: stopped before a write (writes off); left to the person: press "Save');
    expect(lines[0]).toContain("(afterEach not run: the screen is left for the person)");
    expect(lines[1]).toContain(`orders › reads (${reason})`);
    expect(said).toContain("Not run after a PREPARED test, its screen left for the person: a.sap.ts › orders › reads");
    expect(said).not.toMatch(/leave without saving|"\/n"/);
    const xml = junitReport(r);
    expect(xml).toContain(`<skipped message="${reason.replace(/"/g, "&quot;")}"/>`);
    expect(xml).not.toMatch(/leave without saving|&quot;\/n&quot;/);
    expect(JSON.parse(jsonReport(r)).tests[1]).toMatchObject({ title: "orders › reads", status: "skipped", reason });
    // The command: exit code 1, the skipped test named.
    const printed: string[] = [];
    const again = new FakeSap();
    expect(await testCommand([], { cwd: dir, surfaces: [again], print: (l) => printed.push(l) })).toBe(1);
    expect(printed.join("\n")).toContain("Not run after a PREPARED test, its screen left for the person: a.sap.ts › orders › reads");
    expect(again.transaction).toBe("ZA01");
  });

  // Review of PR 320: in CI (writes off, --until-write) nobody saves, and the hold skipped every later test on the
  // session while the run stayed green. --until-write asks to stop each test at its write: nothing is held.
  test("--until-write: nothing is held, every later test runs (its reset drops the input), the afterEach runs; the save is never sent", async () => {
    const dir = await heldProject();
    const config = await configFor(dir);
    const fake = new FakeSap();
    const r = await runTests({ config, surfaces: [fake], untilWrite: true });
    expect(r.tests.map((t) => [t.title, t.status, t.reason])).toEqual([
      ["orders › creates", "prepared", undefined],
      ["orders › reads", "passed", undefined],
      ["no session", "passed", undefined],
    ]);
    expect(r.ok).toBe(true);
    expect(fake.acts.some(SAVE)).toBe(false);
    // The afterEach of both, and the read test's own okcode.
    const sent = fake.acts.filter((a) => a.do === "okcode").map((a) => String(a.value));
    expect(sent).toEqual(["/nZA01", "/n", "/nZA03", "/n"]);
    expect(listSummary(r)).not.toContain("Not run after a PREPARED test");
    const printed: string[] = [];
    expect(await testCommand(["--until-write"], { cwd: dir, surfaces: [new FakeSap()], print: (l) => printed.push(l) })).toBe(0);
    expect(printed.join("\n")).not.toContain("Not run after a PREPARED test");
  });

  test("the run: PREPARED is its own status, not ok, not retried; JUnit says failure unless the run asked to stop at the write", async () => {
    const dir = await project();
    const config = await configFor(dir);
    const r = await runTests({ config, surfaces: [new FakeSap()], retries: 2 });
    expect(r.tests[0]).toMatchObject({ status: "prepared", attempts: [{ status: "prepared" }] });
    expect(r.tests[0]?.prepared).toContain("Save");
    expect(r.stats).toMatchObject({ passed: 0, failed: 0, prepared: 1 });
    expect(r.ok).toBe(false);
    expect(junitReport(r)).toContain('<failure type="prepared"');
    const asked = await runTests({ config, surfaces: [new FakeSap()], untilWrite: true });
    expect(asked.ok).toBe(true);
    expect(junitReport(asked)).toContain('<skipped message="PREPARED: ');
  });
});
