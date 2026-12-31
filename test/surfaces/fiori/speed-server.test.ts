/**
 * A look given again (SAP-178) through the server and its guard, both ways: a call on a page that has not changed
 * since the agent's last answer reads it once (the answer's read), not three times; a page that changes between the
 * guard's judgement and the act is still not acted on ("the screen changed after it was judged"); and the guard's
 * verdicts are the same with the read given again: a write is refused with writes off and runs with writes on.
 * The Fiori driver on the contract's fake app (test/contract/methods/fiori.ts), whose page says a change token.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { SessionInfo } from "../../../src/core/types.js";
import { policyFromEnv } from "../../../src/guard/guard.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { createServer } from "../../../src/mcp/server.js";
import { surfaceOf } from "../../contract/contract.js";
import { type FioriPlace, FioriWorld } from "../../contract/methods/fiori.js";
import { ORDER_EN } from "../../contract/scenario.js";

/**
 * The fake app with a change token: it moves with each input to the app and each place it goes to, and with `bump`.
 * `reads` counts the page reads (ui5Look); `onFacts` runs when the guard asks a control's facts (between its
 * judgement's read and the act).
 */
async function setup(at: FioriPlace, env: Record<string, string>) {
  const world = new FioriWorld(ORDER_EN, at);
  const tab = world.tab();
  const page = (tab as unknown as { page: { frames: () => { evaluate: (fn: { name: string }, arg?: unknown) => Promise<unknown> }[] } }).page;
  const frame = page.frames()[0] as { evaluate: (fn: { name: string }, arg?: unknown) => Promise<unknown> };
  const run = frame.evaluate.bind(frame);
  const state = { reads: 0, bump: 0, watching: false, onFacts: undefined as (() => void) | undefined };
  frame.evaluate = async (fn: { name: string }, arg?: unknown) => {
    const a = arg as Record<string, unknown> | undefined;
    if (fn.name === "pageWatch") {
      if (a?.op === "start") state.watching = true;
      return state.watching ? `doc:${state.bump}:${world.place}:${world.inputs.length}` : "";
    }
    if (fn.name === "ui5Idle" && a?.quick) return "idle";
    if (fn.name === "ui5Look") state.reads++;
    if (fn.name === "ui5Control" && (a as { op?: string } | undefined)?.op === "facts") state.onFacts?.();
    return run(fn, arg);
  };
  const info: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "browser tab 1" };
  const driver = new FioriDriver(tab, info, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  await driver.refresh();
  const { server } = createServer({ policy: policyFromEnv(env), surfaces: [surfaceOf("fiori", { driver, sent: () => world.inputs, close: async () => {} })], pollMs: 5 });
  const client = new Client({ name: "t", version: "0" });
  const [x, y] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(x), client.connect(y)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  return { world, state, call };
}

describe("Fiori: a call on a page that has not changed since the last answer", () => {
  test("reads the page once, for its answer (before: the guard's read, the read right before the act, the answer's)", async () => {
    const { world, state, call } = await setup("entry", { SAP_WRITE: "off" });
    await call("sap_look");
    const before = state.reads;
    const r = await call("sap_act", { do: "set", id: "order", value: "4711" });
    expect(r.error).toBe(false);
    expect(world.inputs[0]).toBe("fill so::Obj--order 4711");
    expect(state.reads - before).toBe(1);
    // The next call too: the page is as the last answer read it.
    const n = state.reads;
    expect((await call("sap_act", { do: "key", key: "Enter" })).error).toBe(false);
    expect(world.place).toBe("display");
    expect(state.reads - n).toBe(1);
  });

  test("a page that changed meanwhile (the app moved on its own) is read, and the agent sees it", async () => {
    const { world, state, call } = await setup("entry", { SAP_WRITE: "off" });
    await call("sap_look");
    world.place = "display";
    world.draw();
    state.bump++;
    const r = await call("sap_look");
    expect(r.text).toContain("Display Standard Order 4711: Overview");
  });

  test("the page changed between the guard's judgement and the act: not run, as before", async () => {
    const { world, state, call } = await setup("entry", { SAP_WRITE: "off" });
    await call("sap_look");
    state.onFacts = () => {
      state.onFacts = undefined;
      world.title = "Another Screen";
      state.bump++;
    };
    const r = await call("sap_act", { do: "set", id: "order", value: "4711" });
    expect(r.text).toContain("the screen changed after it was judged");
    expect(world.inputs).toEqual([]);
  });

  test("the guard both ways with the read given again: Save refused with writes off, run with writes on", async () => {
    for (const [write, runs] of [
      ["off", false],
      ["on", true],
    ] as const) {
      const { world, state, call } = await setup("draft", { SAP_WRITE: write });
      await call("sap_look");
      const n = state.reads;
      const r = await call("sap_act", { do: "press", id: "activate" });
      expect([write, r.error]).toEqual([write, !runs]);
      if (!runs) expect(r.text).toContain("writes are off");
      expect([write, world.inputs]).toEqual([write, runs ? ["click so::Obj--activate"] : []]);
      // The guard's read was given again: no read before the verdict.
      expect([write, state.reads - n]).toEqual([write, runs ? 1 : 0]);
    }
  });
});

describe("SAP_TIMINGS on Fiori (SAP-6): where the time of a call went", () => {
  async function timed(at: FioriPlace) {
    const was = process.env.SAP_TIMINGS;
    process.env.SAP_TIMINGS = "on";
    try {
      return await setup(at, { SAP_WRITE: "off" });
    } finally {
      if (was === undefined) delete process.env.SAP_TIMINGS;
      else process.env.SAP_TIMINGS = was;
    }
  }

  test("one action: the server's phases, then the driver's phases of this call", async () => {
    const { call } = await timed("entry");
    await call("sap_look");
    // The look before is not this call's: a moment between them, so that its phases begin before the call.
    await new Promise((r) => setTimeout(r, 5));
    const r = await call("sap_act", { do: "set", id: "order", value: "4711" });
    const line = r.text.split("\n").find((l) => l.startsWith("(timing:")) ?? "";
    expect(line).toMatch(/^\(timing: \d+ ms in the server: judge \d+, act \d+, answer \d+; the action \d+ ms: .*\)$/);
    for (const phase of ["look", "act", "read", "idle", "assess"]) expect([phase, line]).toEqual([phase, expect.stringMatching(new RegExp(`\\b${phase} `))]);
    // The guard's read and the read right before the act given again; the answer's read is new.
    expect(line).toMatch(/look 3× \d+ \(unchanged; unchanged\)/);
  });

  test("a batch: each step, the answer, and the driver's phases", async () => {
    const { call } = await timed("entry");
    await call("sap_look");
    const r = await call("sap_act", { actions: [{ do: "set", id: "order", value: "4711" }, { do: "key", key: "Enter" }] });
    const line = r.text.split("\n").find((l) => l.startsWith("(timing:")) ?? "";
    expect(line).toMatch(/^\(timing: \d+ ms in the server: step 1 \d+, step 2 \d+, answer \d+; the actions \d+ ms: .*\)$/);
  });

  test("not asked: no timing line", async () => {
    const { call } = await setup("entry", { SAP_WRITE: "off" });
    expect((await call("sap_act", { actions: [{ do: "set", id: "order", value: "4711" }] })).text).not.toContain("(timing:");
  });
});
