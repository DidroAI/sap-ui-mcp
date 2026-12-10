import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type CheckJob, WarmChecker } from "../src/record/workflow-types.js";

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

test("a warm worker that exits while idle is forgotten: the next job starts a new one instead of hanging", async () => {
  const c = new WarmChecker(url);
  expect(await c.run<string>(job("exit"), 2000)).toBe("exit");
  await idle();
  expect(await c.run<string>(job("ok"), 2000)).toBe("ok");
});

test("a warm worker that fails while idle throws nothing uncaught, and the next job runs", async () => {
  const c = new WarmChecker(url);
  expect(await c.run<string>(job("crash"), 2000)).toBe("crash");
  await idle();
  expect(await c.run<string>(job("ok"), 2000)).toBe("ok");
});

test("jobs run one at a time: a job that times out does not stop the job sent after it", async () => {
  const c = new WarmChecker(url);
  const slow = c.run<string>(job("hang"), 150);
  const next = c.run<string>(job("ok"), 2000);
  await expect(slow).rejects.toThrow("was stopped");
  expect(await next).toBe("ok");
});
