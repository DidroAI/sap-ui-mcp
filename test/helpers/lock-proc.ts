/**
 * A process that takes a lock (src/core/local.ts), for cli/local.test.ts.
 * Arguments: lock file, log file, the time to start at (ms since the epoch),
 * how long to hold it, staleMs. It writes "in <pid>" and "out <pid>" to the
 * log around the hold, then exits.
 */
import { appendFileSync } from "node:fs";
import { underLock } from "../../src/core/local.js";

const [lock, log, at, hold, stale] = process.argv.slice(2);
if (!lock || !log) throw new Error("lock-proc.ts takes: <lock> <log> <start at> <hold ms> <stale ms>");
await new Promise((r) => setTimeout(r, Math.max(0, Number(at) - Date.now())));
await underLock(
  lock,
  async () => {
    appendFileSync(log, `in ${process.pid}\n`);
    await new Promise((r) => setTimeout(r, Number(hold)));
    appendFileSync(log, `out ${process.pid}\n`);
  },
  { staleMs: Number(stale), waitMs: 20_000 },
);
