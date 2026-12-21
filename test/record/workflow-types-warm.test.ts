import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type CheckJob, WarmChecker } from "../../src/record/workflow-types.js";

// A stand-in checker: answers the code back; "exit" and "crash" end the worker once it answered (it is then idle);
// "hang" never answers.
const dir = mkdtempSync(join(tmpdir(), "sap-warm-checker-"));
const file = join(dir, "worker.mjs");
writeFileSync(
  file,
  `import { parentPort } from "node:worker_threads";
parentPort.on("message", ({ id, job }) => {
  if (job.code === "hang") return;
  parentPort.postMessage({ id, result: job.code });
  if (job.code === "exit") setTimeout(() => process.exit(3), 10);
  if (job.code === "crash") setTimeout(() => { throw new Error("idle crash"); }, 10);
});
`,
);
const url = pathToFileURL(file);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const job = (code: string): CheckJob => ({ task: "static", code });
const idle = () => new Promise((r) => setTimeout(r, 100));
// A job's budget includes starting its worker, which can take seconds when every core is busy: only "hang" is meant
// to run out. The tests' own limit is above the sum of their budgets, so a slow start fails here, not in bun.
const START = 20_000;
const TEST = 3 * START;

test("a warm worker that exits while idle is forgotten: the next job starts a new one instead of hanging", async () => {
  const c = new WarmChecker(url);
  expect(await c.run<string>(job("exit"), START)).toBe("exit");
  await idle();
  expect(await c.run<string>(job("ok"), START)).toBe("ok");
}, TEST);

test("a warm worker that fails while idle throws nothing uncaught, and the next job runs", async () => {
  const c = new WarmChecker(url);
  expect(await c.run<string>(job("crash"), START)).toBe("crash");
  await idle();
  expect(await c.run<string>(job("ok"), START)).toBe("ok");
}, TEST);

test("jobs run one at a time: a job that times out does not stop the job sent after it", async () => {
  const c = new WarmChecker(url);
  const slow = c.run<string>(job("hang"), 150);
  const next = c.run<string>(job("ok"), START);
  await expect(slow).rejects.toThrow("was stopped");
  expect(await next).toBe("ok");
}, TEST);
