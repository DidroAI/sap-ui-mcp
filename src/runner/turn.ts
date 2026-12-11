/**
 * Whose turn it is with the test registry (collect.ts). Test declarations, test.info() and an SDK import of a
 * `*.sap.ts` file (runVerified) all use that one registry, so MCP sessions and SDK callers in one process take
 * turns: a collection, a run, or an import at a time. Code that already holds the turn (a runner test that
 * calls runVerified) goes on at once: waiting for the run it is part of would never end.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { SessionQueue } from "../core/queue.js";

// Shared through globalThis: the package can be loaded twice in one process (dist and src, two versions).
const QUEUE = Symbol.for("sap-ui-automation/test-queue");
const HOLDER = Symbol.for("sap-ui-automation/test-queue-holder");
const shared = globalThis as { [QUEUE]?: SessionQueue; [HOLDER]?: AsyncLocalStorage<true> };
const queue = (shared[QUEUE] ??= new SessionQueue());
const holder = (shared[HOLDER] ??= new AsyncLocalStorage<true>());

/** Runs `f` with the registry to itself: after the collections, runs and imports before it, or at once inside one. */
export function withTestRegistry<T>(label: string, f: () => Promise<T>): Promise<T> {
  if (holder.getStore()) return f();
  return queue.run("registry", label, () => holder.run(true, f));
}
