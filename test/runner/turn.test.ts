/** Turns with the test registry (runner/turn.ts): who waits, who goes on at once. */
import { expect, test } from "bun:test";
import { SessionQueue } from "../../src/core/queue.js";
import { withTestRegistry } from "../../src/runner/turn.js";

const gate = () => {
  let open!: () => void;
  const p = new Promise<void>((ok) => (open = ok));
  return { p, open };
};

test("code inside the turn running now goes on at once", async () => {
  const inner = await Promise.race([
    withTestRegistry("outer", () => withTestRegistry("inner", async () => "inner ran")),
    Bun.sleep(2_000).then(() => "waited"),
  ]);
  expect(inner).toBe("inner ran");
});

test("code left over from an ended turn waits for the turn running now", async () => {
  // A test body abandoned at its timeout: started in turn 1, it goes on after turn 1 has ended.
  const later = gate();
  let leftover!: Promise<void>;
  const order: string[] = [];
  await withTestRegistry("turn 1", async () => {
    leftover = later.p.then(() => withTestRegistry("leftover", async () => void order.push("leftover")));
  });
  const second = gate();
  const turn2 = withTestRegistry("turn 2", async () => {
    later.open();
    await Bun.sleep(100);
    order.push("turn 2 still running");
    await second.p;
    order.push("turn 2 ends");
  });
  await Bun.sleep(200);
  try {
    expect(order).toEqual(["turn 2 still running"]);
  } finally {
    second.open();
  }
  await Promise.all([turn2, leftover]);
  expect(order).toEqual(["turn 2 still running", "turn 2 ends", "leftover"]);
});

test("a 0.7.0 copy holding its queue does not hold this version's turn", async () => {
  // 0.7.0 queued on this key, with no way for code of this version to see it holds the turn: no waiting on it.
  const OLD = Symbol.for("sap-ui-automation/test-queue");
  const g = globalThis as { [OLD]?: SessionQueue };
  const had = OLD in g;
  const old = (g[OLD] ??= new SessionQueue());
  const held = gate();
  const run = old.run("registry", "run tests", () => held.p);
  try {
    const r = await Promise.race([withTestRegistry("import code", async () => "ran"), Bun.sleep(2_000).then(() => "waited")]);
    expect(r).toBe("ran");
  } finally {
    held.open();
    await run;
    if (!had) delete g[OLD];
  }
});
