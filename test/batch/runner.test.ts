/**
 * The batch runner on its own (src/batch-runner.ts): it reaches the server only through its context, so a
 * context of stubs drives it. What is refused without a screen is refused before any session is touched.
 */
import { describe, expect, test } from "bun:test";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { type BatchContext, batchRefusal, runBatch } from "../../src/batch-runner.js";
import { policyFromEnv } from "../../src/core/guard.js";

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
