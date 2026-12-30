/**
 * What src/core/local.ts guarantees the CLI daemon and the DIAG router: a
 * state directory only this user can use, and a lock that one process holds
 * at a time. The lock file is created exclusively with mode 0600, and its
 * holder keeps touching it. It is taken over only once nobody touches it,
 * never from a live holder, and two waiters never both take a stale one.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privateDir, stateDir, underLock } from "../../src/core/local.js";

const dirs: string[] = [];
const procs: ChildProcess[] = [];
afterEach(() => {
  for (const p of procs.splice(0)) p.kill("SIGKILL");
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), "sap-local-"));
  dirs.push(d);
  return d;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const unix = process.platform !== "win32";
/** A lock file its holder stopped touching a minute ago. */
const leftOver = (lock: string) => {
  writeFileSync(lock, "999999999");
  const then = new Date(Date.now() - 60_000);
  utimesSync(lock, then, then);
};
/** lock-proc.ts in a process of its own. */
const locker = (lock: string, log: string, at: number, holdMs: number, staleMs: number) => {
  const p = spawn(process.execPath, [join(import.meta.dir, "../helpers/lock-proc.ts"), lock, log, String(at), String(holdMs), String(staleMs)], { stdio: ["ignore", "ignore", "inherit"] });
  procs.push(p);
  return { p, exited: new Promise<number | null>((r) => p.once("exit", (code) => r(code))) };
};
const lines = (log: string) => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
const until = async (ok: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; !ok(); await sleep(20)) if (Date.now() > end) throw new Error("timed out");
};

describe("underLock", () => {
  test("creates the lock for this process alone, mode 0600 with its pid, and removes it after", async () => {
    const lock = join(scratch(), "x.lock");
    const seen = await underLock(lock, async () => ({ pid: readFileSync(lock, "utf8"), mode: statSync(lock).mode & 0o777 }));
    expect(seen.pid).toBe(String(process.pid));
    if (unix) expect(seen.mode).toBe(0o600);
    expect(existsSync(lock)).toBe(false);
  });

  test("a lock nobody touches any more is taken over at once; a fresh one only after staleMs", async () => {
    const dir = scratch();
    leftOver(join(dir, "old.lock"));
    let t = Date.now();
    expect(await underLock(join(dir, "old.lock"), async () => "ran", { staleMs: 5000 })).toBe("ran");
    // At once: two polls 25 ms apart. A lock that had to go stale first would take staleMs (5 s); the room is for a loaded runner.
    expect(Date.now() - t).toBeLessThan(4000);
    writeFileSync(join(dir, "new.lock"), "999999999");
    t = Date.now();
    await underLock(join(dir, "new.lock"), async () => {}, { staleMs: 150 });
    expect(Date.now() - t).toBeGreaterThanOrEqual(120);
    expect(existsSync(join(dir, "new.lock.break"))).toBe(false);
  });

  test("a holder that runs longer than staleMs keeps its lock: it touches it", async () => {
    const lock = join(scratch(), "x.lock");
    const order: string[] = [];
    const hold = (n: string, ms: number) =>
      underLock(
        lock,
        async () => {
          order.push(`${n} in`);
          await sleep(ms);
          order.push(`${n} out`);
        },
        { staleMs: 60 },
      );
    const a = hold("a", 220);
    await sleep(20);
    await Promise.all([a, hold("b", 10)]);
    expect(order).toEqual(["a in", "a out", "b in", "b out"]);
  });

  test("a live holder stalled along with its waiter keeps its lock", async () => {
    // A stall longer than staleMs (loaded runner, machine asleep) makes the holder's touch and the waiter's poll
    // both overdue; the waiter may run first. Stalls of 70, 100 and 200 ms at several timer phases.
    const lock = join(scratch(), "x.lock");
    const order: string[] = [];
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    const a = underLock(lock, async () => (order.push("a in"), await held, order.push("a out")), { staleMs: 60 });
    await sleep(20);
    const b = underLock(lock, async () => order.push("b in"), { staleMs: 60 });
    for (const stall of [70, 100, 200])
      for (const gap of [1, 9, 17, 25]) {
        await sleep(gap);
        for (const end = Date.now() + stall; Date.now() < end; );
      }
    release();
    await Promise.all([a, b]);
    expect(order).toEqual(["a in", "a out", "b in"]);
  }, 20_000);

  test.skipIf(!unix)("at the end, a holder whose lock was taken from it leaves the new holder's lock", async () => {
    const lock = join(scratch(), "x.lock");
    await underLock(lock, async () => {
      // As if a waiter had judged it stale and taken it: another file is at the path now.
      rmSync(lock);
      writeFileSync(lock, "12345");
    });
    expect(readFileSync(lock, "utf8")).toBe("12345");
  });

  test("something else at the lock's path is refused, with what to do", async () => {
    const lock = join(scratch(), "x.lock");
    mkdirSync(lock);
    await expect(underLock(lock, async () => {})).rejects.toThrow("is not a lock file: remove it");
  });
});

describe("underLock across processes", () => {
  test("six processes on one left-over lock: it is taken once, and they hold it one at a time", async () => {
    const dir = scratch();
    const lock = join(dir, "x.lock");
    const log = join(dir, "log");
    leftOver(lock);
    // They all start at the same moment, once each process has loaded.
    const at = Date.now() + 800;
    const runs = Array.from({ length: 6 }, () => locker(lock, log, at, 30, 2000));
    expect(await Promise.all(runs.map((r) => r.exited))).toEqual([0, 0, 0, 0, 0, 0]);
    const got = lines(log);
    expect(got).toHaveLength(12);
    for (let i = 0; i < got.length; i += 2) {
      const pid = got[i]?.split(" ")[1];
      expect([got[i], got[i + 1]]).toEqual([`in ${pid}`, `out ${pid}`]);
    }
    expect(new Set(got.map((l) => l.split(" ")[1])).size).toBe(6);
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(`${lock}.break`)).toBe(false);
  }, 20_000);

  test("a live holder in another process keeps its lock; killed, its lock is taken over", async () => {
    const dir = scratch();
    const lock = join(dir, "x.lock");
    const log = join(dir, "log");
    const holder = locker(lock, log, 0, 60_000, 150);
    await until(() => lines(log).length === 1, 10_000);
    // Waited for three times staleMs: the holder touched it all along.
    await expect(underLock(lock, async () => {}, { staleMs: 150, waitMs: 450 })).rejects.toThrow("is held by another sap-ui-automation process");
    holder.p.kill("SIGKILL");
    await holder.exited;
    const t = Date.now();
    expect(await underLock(lock, async () => "ran", { staleMs: 150, waitMs: 5000 })).toBe("ran");
    // Taken over once untouched for staleMs (150 ms), judged on two polls 25 ms apart: a few hundred ms. The room is for a loaded runner.
    expect(Date.now() - t).toBeLessThan(3000);
    expect(lines(log)).toHaveLength(1);
  }, 20_000);
});

describe.skipIf(!unix)("the state directory", () => {
  test("is made this user's alone (0700), and a link in its place is refused", () => {
    const dir = scratch();
    const state = join(dir, "state");
    mkdirSync(state, { mode: 0o755 });
    chmodSync(state, 0o755);
    expect(stateDir({ SAP_CLI_STATE_DIR: state })).toBe(state);
    expect(statSync(state).mode & 0o777).toBe(0o700);
    const link = join(dir, "link");
    symlinkSync(state, link);
    expect(() => privateDir(link, process.platform)).toThrow("is not a directory of this user");
  });
});
