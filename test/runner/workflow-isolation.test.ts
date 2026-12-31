import { expect } from "bun:test";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { policyFromEnv } from "../../src/guard/guard.js";
import { SessionQueue } from "../../src/core/queue.js";
import { Registry } from "../../src/session/registry.js";
import type { Driver, Surface } from "../../src/core/types.js";
import { resolveConfig } from "../../src/runner/config.js";
import { runIsolatedWorkflow } from "../../src/runner/isolated-workflow.js";
import { concurrentTests } from "../helpers/concurrent.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();
// Each test makes its own fake SAP, registry and workflow folder, and most wait on a worker process and its deadlines:
// they run at once, each with 20 s.
const { test } = concurrentTests(() => ({}), () => {});

async function job(target: FakeSap, code: string, timeout: number) {
  const dir = await tmp("workflow-worker-");
  const file = join(dir, "workflow.mjs");
  await writeFile(file, `import { test } from ${JSON.stringify(new URL("../../src/runner/index.ts", import.meta.url).href)};\n${code}`);
  return { session: target.info, lockFile: join(dir, "workflow.lock"), options: {
    config: resolveConfig({ timeout }, dir), files: [file], clamp: { session: target.info.id, write: "off" as const },
  } };
}
function latch() {
  let release!: () => void;
  const done = new Promise<void>(resolve => { release = resolve; });
  return { release, done };
}
const policy = policyFromEnv({ SAP_WRITE: "off" });

test("a workflow's SAP action can wait while another workflow completes on its own session", async () => {
  const first = new FakeSap(), second = new FakeSap();
  second.info.id = "fake:2";
  const started = latch(), resume = latch();
  const firstDriver = first.driver();
  const surface: Surface = {
    name: first.name, discover: async () => [first.info, second.info], doctor: async () => [],
    open: async info => info.id === second.info.id ? second.driver() : {
      ...firstDriver,
      act: async action => { started.release(); await resume.done; return firstDriver.act(action); },
    },
  };
  const registry = new Registry([surface], policy);
  const body = 'test("lookup", async ({sap}) => { await sap.okcode("/nZA03"); });';
  const slow = runIsolatedWorkflow(await job(first, body, 6000), registry, policy);
  try {
    await started.done;
    expect((await runIsolatedWorkflow(await job(second, body, 6000), registry, policy)).ok).toBe(true);
    expect(second.acts).toHaveLength(1);
    expect(first.acts).toHaveLength(0);
  } finally {
    resume.release();
    expect((await slow).ok).toBe(true);
  }
});

test("module loading and a test that disables its timeout still obey the workflow deadline", async () => {
  const target = new FakeSap();
  const registry = new Registry([target], policy);
  for (const code of ['await new Promise(() => {});', 'test("wait", () => { test.setTimeout(0); return new Promise(() => {}); });']) {
    const execute = runIsolatedWorkflow(await job(target, code, 500), registry, policy);
    const error = await execute.then(() => undefined, error => error as Error);
    expect(error?.message).toMatch(/deadline.*sap_look on session fake:1.*before retrying a write/);
  }
  const next = await job(target, 'test("resume", async ({sap}) => { await sap.okcode("/nZA03"); });', 4000);
  expect((await runIsolatedWorkflow(next, registry, policy)).ok).toBe(true);
  expect(target.acts).toHaveLength(1);
});

test("timeout answers while the lane drains an already dispatched action; a later script step never runs", async () => {
  const target = new FakeSap();
  const started = latch(), resume = latch();
  const driver = target.driver();
  const surface: Surface = { name: target.name, discover: () => target.discover(), doctor: async () => [],
    open: async (): Promise<Driver> => ({ ...driver, act: async action => { started.release(); await resume.done; return driver.act(action); } }),
  };
  const registry = new Registry([surface], policy);
  const run = await job(target, 'test("wait", async ({sap}) => { test.setTimeout(450); await sap.okcode("/nZA03"); await sap.key("Enter"); });', 9000);
  const queue = new SessionQueue();
  const result = queue.run(target.info.id, "workflow", turn => runIsolatedWorkflow(run, registry, policy, turn.holdUntil));
  try {
    await Promise.race([started.done, result]);
    const error = await result.then(() => undefined, error => error as Error);
    expect(error?.message).toContain("Test timeout of 450 ms exceeded");
    expect(queue.busy(target.info.id)).toBe(true);
  } finally { resume.release(); }
  await queue.run(target.info.id, "inspect", async () => {});
  expect(target.acts.map(a => a.do)).toEqual(["okcode"]);
});

test("an expired workflow cannot dispatch an action whose host assessment is still waiting", async () => {
  const target = new FakeSap();
  const driver = target.driver();
  const assessing = latch(), resume = latch();
  let assessments = 0;
  const surface: Surface = { name: target.name, discover: () => target.discover(), doctor: async () => [],
    open: async (): Promise<Driver> => ({ ...driver, assess: async action => {
      // The first assessment supplies the worker's trace; the host guards the actual dispatch.
      if (++assessments === 2) { assessing.release(); await resume.done; }
      return driver.assess(action);
    } }),
  };
  const registry = new Registry([surface], policy);
  const run = await job(target, 'test("wait", async ({sap}) => { test.setTimeout(450); await sap.okcode("/nZA03"); });', 9000);
  let draining: Promise<unknown> | undefined;
  const result = runIsolatedWorkflow(run, registry, policy, op => { draining = op; });
  try {
    await Promise.race([assessing.done, result]);
    const error = await result.then(() => undefined, error => error as Error);
    expect(error?.message).toContain("Test timeout of 450 ms exceeded");
    expect(draining).toBeDefined();
  } finally { resume.release(); }
  await draining;
  expect(target.acts).toHaveLength(0);
});

test("a missing failure screen cannot hide the test error or release a session still reading", async () => {
  const target = new FakeSap();
  const resume = latch();
  const driver = target.driver();
  const surface: Surface = { name: target.name, discover: () => target.discover(), doctor: async () => [],
    open: async (): Promise<Driver> => ({ ...driver, look: async options => { await resume.done; return driver.look(options); } }),
  };
  const registry = new Registry([surface], policy);
  const run = await job(target, 'test("broken", () => { throw new Error("original error"); });', 6000);
  let draining: Promise<unknown> | undefined;
  try {
    const result = await runIsolatedWorkflow(run, registry, policy, op => { draining = op; });
    expect(result.tests[0]?.error?.message).toBe("original error");
    expect(result.failureScreen).toBeUndefined();
    expect(draining).toBeDefined();
  } finally { resume.release(); }
  await draining;
});

test("the host refuses a write even if the worker's local policy would allow it", async () => {
  const target = new FakeSap();
  const registry = new Registry([target], policy);
  const run = await job(target, 'test("save", async ({sap}) => { await sap.key(11); });', 8000);
  const result = await runIsolatedWorkflow({ ...run, options: { ...run.options, clamp: { session: target.info.id, write: "on" } } }, registry, policy);
  expect(result.ok).toBe(false);
  expect(result.tests[0]?.error?.message).toContain("writes are off");
  expect(target.acts).toHaveLength(0);
});

test("timing out during lock publication preserves the other writer's file and permits a later verification", async () => {
  const target = new FakeSap();
  const registry = new Registry([target], policy);
  const run = await job(target, 'test("verify", async ({sap}) => { test.setTimeout(450); await sap.okcode("/nZA03"); });', 9000);
  const pending = run.lockFile + ".pending";
  await writeFile(pending, "existing writer");
  let draining: Promise<unknown> | undefined;
  const error = await runIsolatedWorkflow(run, registry, policy, operation => { draining = operation; }).then(() => undefined, error => error as Error);
  expect(error?.name).toBe("WorkflowTimeoutError");
  await draining;
  expect(await readFile(pending, "utf8")).toBe("existing writer");
  await rm(pending);
  expect((await runIsolatedWorkflow(run, registry, policy)).ok).toBe(true);
});

test("the worker's assessments are judged with the host's SAP_WRITE (a surface may judge by it)", async () => {
  for (const write of ["on", "off"] as const) {
    const target = new FakeSap();
    const driver = target.driver();
    const options: unknown[] = [];
    const surface: Surface = { name: target.name, discover: () => target.discover(), doctor: async () => [],
      open: async (): Promise<Driver> => ({ ...driver, assess: async (action, o) => { options.push(o); return driver.assess(action, o); } }),
    };
    const hostPolicy = policyFromEnv({ SAP_WRITE: write });
    const registry = new Registry([surface], hostPolicy);
    const run = await job(target, 'test("lookup", async ({sap}) => { await sap.okcode("/nZA03"); });', 6000);
    expect((await runIsolatedWorkflow({ ...run, options: { ...run.options, clamp: { ...run.options.clamp, write } } }, registry, hostPolicy)).ok).toBe(true);
    expect(options.length).toBeGreaterThan(0);
    expect(options.every((o) => (o as { writes?: string } | undefined)?.writes === write)).toBe(true);
  }
});
