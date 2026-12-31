/**
 * Call shapes of sap_act whose meaning is clear, run as meant instead of refused (M5, 2026-12-22: 20 failed calls in
 * the campaign, the masked slice and the field test, and every next call was the rewrite the refusal gave). A step's
 * "expect" on one action runs it as the one-step batch the refusal asked for, judged as that batch is; "unseen" there
 * stays refused (it lets a write run). Synthetic screens on the fake SAP.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import type { Action } from "../../src/core/types.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSap } from "../helpers/record-fakes.js";

async function setup(env: Record<string, string> = {}) {
  const sap = new FakeSap();
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", ...env }), surfaces: [sap] });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  return { sap, call };
}

const OPEN = { do: "okcode", value: "/nZA01" };
const CUSTOMER = { do: "set", id: "ctxtZORD-KUNNR", value: "2200" };
const ENTER = { do: "key", key: 0 };
const SAVE = { do: "key", key: 11 };
const dos = (sap: FakeSap) => sap.acts.map((a) => (a.do === "key" ? `key ${a.key}` : a.do));
/** The head of an answer, without the mode line the first answer of a session starts with. */
const head = (text: string) => text.split("\n").filter((l) => !l.startsWith("WRITES "))[0];

describe('"show" and "expect" on a single action', () => {
  test('"show" is dropped: the action runs, and its answer is the screen', async () => {
    const { sap, call } = await setup();
    const r = await call({ ...OPEN, show: true });
    expect(r.error).toBe(false);
    expect(dos(sap)).toEqual(["okcode"]);
    expect(r.text).toContain("TRANSACTION ZA01");
  });
  test('"expect" runs the action as the one-step batch [{...action, expect}]', async () => {
    const { sap, call } = await setup();
    await call(OPEN);
    await call(CUSTOMER);
    const r = await call({ ...ENTER, expect: { screen: "200" } });
    expect(r.error).toBe(false);
    expect(head(r.text)).toBe("Ran 1 action.");
    expect(dos(sap)).toEqual(["okcode", "set", "key 0"]);
    // An expectation not met is said, as in any batch.
    const miss = await call({ do: "key", key: 3, expect: { screen: "300" } });
    expect(miss.text).toContain("Action 1: expected screen 300 (it is 100).");
  });
  test('"show" and "expect" together: the one-step batch', async () => {
    const { sap, call } = await setup();
    const r = await call({ ...OPEN, show: true, expect: { transaction: "ZA01" } });
    expect(r.error).toBe(false);
    expect(head(r.text)).toBe("Ran 1 action.");
    expect(dos(sap)).toEqual(["okcode"]);
  });
  test('"unseen" on a single action stays refused: it is a guard field, and nothing runs', async () => {
    const { sap, call } = await setup({ SAP_WRITE: "on" });
    await call(OPEN);
    await call(CUSTOMER);
    await call(ENTER);
    for (const shape of [{ ...SAVE, unseen: true }, { ...SAVE, unseen: true, show: true }, { ...SAVE, unseen: true, expect: { status: "S" } }]) {
      const r = await call(shape);
      expect(r.error).toBe(true);
      expect(r.text).toStartWith("Refused: ");
      expect(r.text).toContain('"unseen"');
      expect(r.text).toContain('to a step of "actions"');
      // "show" was dropped: the refusal names only what stays refused.
      expect(r.text).not.toContain('"show"');
    }
    expect(dos(sap)).toEqual(["okcode", "set", "key 0"]);
    expect(sap.orders.size).toBe(1);
  });
});

describe('the guard judges the one-step batch made from "expect" as it judges that batch', () => {
  for (const write of ["off", "on"] as const)
    test(`a Save with "expect" on its own and as [{...Save, expect}] get the same answer (SAP_WRITE=${write})`, async () => {
      const answers: string[] = [];
      const saved: number[] = [];
      const acts: string[][] = [];
      for (const shape of [{ ...SAVE, expect: { status: "S" } }, { actions: [{ ...SAVE, expect: { status: "S" } }] }]) {
        const { sap, call } = await setup({ SAP_WRITE: write });
        await call({ actions: [OPEN, CUSTOMER, { ...ENTER, expect: { screen: "200" } }] });
        const r = await call(shape);
        answers.push(`${r.error} ${r.text}`);
        saved.push(sap.orders.size);
        acts.push(dos(sap));
      }
      expect(answers[0]).toBe(answers[1] as string);
      expect(saved[0]).toBe(saved[1] as number);
      expect(acts[0]).toEqual(acts[1] as string[]);
      if (write === "off") {
        // Writes off: refused, nothing saved.
        expect(answers[0]).toStartWith("true ");
        expect(answers[0]).toContain("this action may write to SAP (key 11: Save) and writes are off");
        expect(saved[0]).toBe(1);
        expect(acts[0]).not.toContain("key 11");
      } else {
        expect(answers[0]).toContain("Ran 1 action.");
        expect(saved[0]).toBe(2);
      }
    });
  test('writes off: a Save with "expect" and "show" is refused, never sent', async () => {
    const { sap, call } = await setup();
    await call({ actions: [OPEN, CUSTOMER, { ...ENTER, expect: { screen: "200" } }] });
    const r = await call({ ...SAVE, show: true, expect: { screen: "*" } });
    expect(r.error).toBe(true);
    expect(r.text).toContain("writes are off");
    expect(sap.acts.some((a: Action) => a.do === "key" && a.key === 11)).toBe(false);
  });
});

describe('one action and "actions" in the same call', () => {
  test("a top-level action that is a copy of actions[0] runs the batch, the action once", async () => {
    const { sap, call } = await setup();
    const r = await call({ ...OPEN, actions: [OPEN, CUSTOMER] });
    expect(r.error).toBe(false);
    expect(head(r.text)).toBe("Ran 2 actions.");
    expect(dos(sap)).toEqual(["okcode", "set"]);
  });
  test("a copy equal after normalizeAction: a number for its text, the okcode as the command field", async () => {
    const { sap, call } = await setup();
    await call(OPEN);
    const r = await call({ do: "set", id: "ctxtZORD-KUNNR", value: 2200, actions: [CUSTOMER, { ...ENTER, expect: { screen: "200" } }] });
    expect(r.error).toBe(false);
    expect(head(r.text)).toBe("Ran 2 actions.");
    const again = await call({ do: "set", id: "okcd", value: "/nZA01", actions: [OPEN, CUSTOMER] });
    expect(again.error).toBe(false);
    expect(dos(sap)).toEqual(["okcode", "set", "key 0", "okcode", "set"]);
  });
  test('one action beside "actions":[] runs that action', async () => {
    const { sap, call } = await setup();
    const r = await call({ ...OPEN, actions: [] });
    expect(r.error).toBe(false);
    expect(dos(sap)).toEqual(["okcode"]);
    expect(r.text).toContain("TRANSACTION ZA01");
  });
  test("a top-level action that differs from actions[0] stays refused, and nothing runs", async () => {
    const { sap, call } = await setup();
    for (const shape of [
      { do: "press", id: "btn[8]", actions: [ENTER] },
      { ...OPEN, actions: [CUSTOMER, OPEN] },
      { do: "set", id: "ctxtZORD-KUNNR", value: "2300", actions: [CUSTOMER] },
    ]) {
      const r = await call(shape);
      expect(r.error).toBe(true);
      expect(r.text).toBe('Send one action ("do" and its fields) or "actions", not both.');
    }
    expect(sap.acts).toEqual([]);
  });
});

describe('"timeout" and "okcode" beside "actions"', () => {
  test('a top-level "timeout" goes to every step that has none', async () => {
    const { sap, call } = await setup();
    const r = await call({ actions: [OPEN, { ...CUSTOMER, timeout: 30 }, ENTER], timeout: 600 });
    expect(r.error).toBe(false);
    expect(head(r.text)).toBe("Ran 3 actions.");
    expect(sap.acts.map((a) => a.timeout)).toEqual([600, 30, 600]);
  });
  test('a top-level "timeout" beside reads only: the reads run', async () => {
    const { sap, call } = await setup();
    const r = await call({ actions: [{ do: "look" }], timeout: 60 });
    expect(r.error).toBe(false);
    expect(sap.acts).toEqual([]);
  });
  test('a top-level "okcode" is step 0 {"do":"okcode","value":...}', async () => {
    const { sap, call } = await setup();
    const r = await call({ okcode: "/nZA01", actions: [CUSTOMER, { ...ENTER, expect: { screen: "200" } }] });
    expect(r.error).toBe(false);
    expect(head(r.text)).toBe("Ran the okcode and 2 actions.");
    expect(r.text).toContain("\n0. okcode /nZA01\n1. set ctxtZORD-KUNNR\n2. key Enter\n");
    expect(dos(sap)).toEqual(["okcode", "set", "key 0"]);
    expect(sap.screen).toBe("200");
  });
  test("the answer numbers the steps as the agent's list does: the okcode is step 0 (review of #321)", async () => {
    const { sap, call } = await setup({ SAP_WRITE: "on" });
    const QUANTITY = { do: "set", id: "txtZORD-MENGE", value: "5" };
    const r = await call({ okcode: "/nZA01", actions: [CUSTOMER, ENTER, QUANTITY, SAVE] });
    expect(head(r.text)).toStartWith("Ran the okcode and 2 of 4 actions. Stopped: after action 2, the screen changed");
    expect(head(r.text)).toEndWith(" Actions 3 to 4 did not run.");
    expect(dos(sap)).toEqual(["okcode", "set", "key 0"]);
  });
  test("over 20 steps beside a top-level okcode: the limit names the agent's own numbers", async () => {
    const { sap, call } = await setup();
    const many = Array.from({ length: 21 }, () => CUSTOMER);
    const r = await call({ okcode: "/nZA01", actions: many });
    expect(head(r.text)).toBe("Ran the okcode and 20 of 21 actions. Stopped: a call runs 20 actions at most; send action 21 next.");
    expect(sap.acts).toHaveLength(21);
  });
  test("a step of the list that does not parse is named by the agent's number", async () => {
    const { sap, call } = await setup();
    const r = await call({ okcode: "/nZA01", actions: [CUSTOMER, { do: "eval" }] });
    expect(r.error).toBe(true);
    expect(r.text).toStartWith('Action 2 of 2: Unknown action "eval"');
    expect(sap.acts).toEqual([]);
  });
  test('a top-level "okcode" is judged as the step it becomes: a blocked transaction is refused, nothing runs', async () => {
    const { sap, call } = await setup({ SAP_BLOCK_TCODES: "ZA01" });
    const r = await call({ okcode: "/nZA01", actions: [CUSTOMER] });
    expect(r.error).toBe(true);
    expect(r.text).toContain("ZA01 is blocked");
    expect(sap.acts).toEqual([]);
  });
});

describe("an okcode with no value, followed only by looks", () => {
  test('sends nothing and answers the look ({"do":"okcode","id":"","key":""}, the first call of 4 SAP GUI runs)', async () => {
    const { sap, call } = await setup();
    for (const actions of [[{ do: "okcode", id: "", key: "" }, { do: "look" }], [{ do: "okcode", id: "", key: "" }], [{ do: "okcode" }, { do: "look" }, { do: "look" }]]) {
      const r = await call({ actions });
      expect(r.error).toBe(false);
      expect(r.text).toContain('okcode with no "value"');
      expect(r.text).toContain("TRANSACTION SMEN");
    }
    expect(sap.acts).toEqual([]);
  });
  test("a read step after it runs, as sap_look", async () => {
    const { sap, call } = await setup();
    const r = await call({ actions: [{ do: "okcode", id: "", key: "" }, { do: "look", id: "okcd" }] });
    expect(r.error).toBe(false);
    expect(r.text).toContain('sap_look {"id":"okcd"}');
    expect(sap.acts).toEqual([]);
  });
  test("followed by an action, it is still refused, and nothing runs", async () => {
    const { sap, call } = await setup();
    const r = await call({ actions: [{ do: "okcode", id: "", key: "" }, CUSTOMER] });
    expect(r.error).toBe(true);
    expect(r.text).toBe('Action 1 of 2: okcode needs "value", a string, e.g. {"do":"okcode","value":"/nVA03"}.\nNothing ran.');
    expect(sap.acts).toEqual([]);
  });
});
