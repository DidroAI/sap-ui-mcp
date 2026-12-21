/**
 * Tests that mostly wait on real time (a page's timers, a product's own timeout) run at once, each with state of its
 * own: a file of them takes as long as its slowest test, not the sum. `setup` makes one test's state (its own browser
 * context and page, a fake of its own), `teardown` lets it go; a test reads its state with `current()`.
 *
 *   const { test, current } = concurrentTests(async () => openTestPage(), (s) => s.context.close());
 *   test("a press is waited for", async () => { const { page } = current(); ... });
 *
 * Only for tests that share nothing: no state of the file that one test sets and another reads. A test with a lower
 * bound on time (at least 900 ms) holds under load; an upper bound (under 600 ms) may not, so give it room.
 * Each test has 20 s, not Bun's 5 s: under load a test of 4 s alone takes longer.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { test as bunTest } from "bun:test";

export function concurrentTests<S>(setup: () => Promise<S> | S, teardown: (state: S) => Promise<unknown> | unknown, timeoutMs = 20_000) {
  const als = new AsyncLocalStorage<S>();
  const current = (): S => {
    const s = als.getStore();
    if (s === undefined) throw new Error("current() is called outside a test of concurrentTests");
    return s;
  };
  const run = (fn: () => Promise<unknown> | unknown) => async () => {
    const s = await setup();
    try {
      await als.run(s, fn);
    } finally {
      await teardown(s);
    }
  };
  const test = (name: string, fn: () => Promise<unknown> | unknown, timeout?: number) => bunTest.concurrent(name, run(fn), timeout ?? timeoutMs);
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
