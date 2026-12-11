/**
 * Whose turn it is with the test registry (collect.ts). Test declarations, test.info() and an SDK import of a
 * `*.sap.ts` file (runVerified) all use that one registry, so MCP sessions and SDK callers in one process take
 * turns: a collection, a run, or an import at a time. Code that holds the current turn (a runner test that calls
 * runVerified) goes on at once: waiting for the run it is part of would never end.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { SessionQueue } from "../core/queue.js";

interface Turns {
  queue: SessionQueue;
  /** The turn the calling code was started in. */
  holder: AsyncLocalStorage<object>;
  /** The turn running now. */
  active: object | undefined;
}

// Shared through globalThis: the package can be loaded twice in one process (dist and src, two versions). The key
// is new with the holder: 0.7.0 queued on "sap-ui-automation/test-queue" without one, and code from this version
// inside a 0.7.0 run could not see that it holds the turn. The two versions do not exclude each other, as before.
const KEY = Symbol.for("sap-ui-automation/test-turns-2");
const shared = globalThis as { [KEY]?: Turns };
const turns = (shared[KEY] ??= { queue: new SessionQueue(), holder: new AsyncLocalStorage<object>(), active: undefined });

/** Runs `f` with the registry to itself: after the collections, runs and imports before it, or at once inside one. */
export function withTestRegistry<T>(label: string, f: () => Promise<T>): Promise<T> {
  // Only the turn running now: code left over from an ended turn (a test body abandoned at its timeout) waits.
  const mine = turns.holder.getStore();
  if (mine && mine === turns.active) return f();
  const t = {};
  return turns.queue.run("registry", label, () =>
    turns.holder.run(t, async () => {
      turns.active = t;
      try {
        return await f();
      } finally {
        if (turns.active === t) turns.active = undefined;
      }
    }),
  );
}
