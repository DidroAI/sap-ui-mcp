/**
 * Tests that mostly wait on real time (a page's timers, a product's own timeout) run at once, each with state of its
 * own: a file of them no longer takes the sum of its tests. `setup` makes one test's state (its own browser
 * context and page, a fake of its own), `teardown` lets it go; a test reads its state with `current()`.
 *
 *   const { test, current } = concurrentTests(async () => openTestPage(), (s) => s.context.close());
 *   test("a press is waited for", async () => { const { page } = current(); ... });
 *
 * Only for tests that share nothing: no state of the file that one test sets and another reads. A test with a lower
 * bound on time (at least 900 ms) holds under load; an upper bound (under 600 ms) may not, so give it room.
 *
 * A file runs `atOnce` of them (8): Bun would start 20, and the browser files, which the suite starts first and
 * together, then open hundreds of pages on a few cores. Raise it for tests that only wait and do no work. A test's
 * timeout (90 s, or its own when longer) is there for one that hangs: it counts the time a test waits for its turn too.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { test as bunTest } from "bun:test";

export function concurrentTests<S>(setup: () => Promise<S> | S, teardown: (state: S) => Promise<unknown> | unknown, { atOnce = 8, timeoutMs = 90_000 }: { atOnce?: number; timeoutMs?: number } = {}) {
  const als = new AsyncLocalStorage<S>();
  const current = (): S => {
    const s = als.getStore();
    if (s === undefined) throw new Error("current() is called outside a test of concurrentTests");
    return s;
  };
  let running = 0;
  const waiting: (() => void)[] = [];
  const run = (fn: () => Promise<unknown> | unknown) => async () => {
    // A test that ends hands its turn to the next one waiting, so `running` stays as it is then.
    if (running < atOnce) running++;
    else await new Promise<void>((turn) => waiting.push(turn));
    try {
      const s = await setup();
      try {
        await als.run(s, fn);
      } finally {
        await teardown(s);
      }
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
  const test = (name: string, fn: () => Promise<unknown> | unknown, timeout?: number) => bunTest.concurrent(name, run(fn), Math.max(timeout ?? 0, timeoutMs));
  /** As test.each: one concurrent test per row, "%s" and "%d" in the name filled from the row. */
  test.each =
    <T,>(rows: readonly T[]) =>
    (name: string, fn: (row: T) => Promise<unknown> | unknown, timeout?: number) => {
      for (const row of rows) {
        const args = Array.isArray(row) ? row : [row];
        let i = 0;
        const title = name.replace(/%[sdip]/g, () => String(args[i++]));
        test(title, () => fn(row), timeout);
      }
    };
  return { test, current };
}
