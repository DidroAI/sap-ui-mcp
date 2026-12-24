/**
 * SAP-256 F3, the runner's half: an action the guard rates no write that SAP answers with "Document … was posted" (the
 * Enter that acknowledges a Save's warning, the Save pressed by a person) may have written. The test runner does not
 * run such a test again, `test --debug` takes no skip or retry after it, and a replay says the step may have written,
 * as after a step the guard rates a write. With a trace (the runner's default) and without one, in the runner and in
 * `test --debug`. The guard's verdicts do not change: the Enter runs with writes off as before.
 *
 * The SAP GUI surface over a fake host (test/helpers/fb50-sapgui.ts); synthetic values, no SAP data.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { policyFromEnv } from "../../src/core/guard.js";
import type { SapTest } from "../../src/record/format.js";
import { replay } from "../../src/record/replay.js";
import { testCommand } from "../../src/runner/cli.js";
import { connect } from "../../src/sdk/session.js";
import { atWarning, DATE, fb50, posted, SES } from "../helpers/fb50-sapgui.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();
const env = { ...process.env };
afterEach(() => {
  for (const k of ["SAP_WRITE", "SAP_LEDGER"]) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
});

const head = `import { expect, test } from ${JSON.stringify(resolve(import.meta.dir, "../../src/runner/index.ts"))};\n`;
async function project(body: string, config: object = {}): Promise<string> {
  const dir = await tmp("sap-posted-runner-");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "p.sap.ts"), head + body);
  // No reset: the test begins where the person left FB50.
  await writeFile(join(dir, "sap.config.json"), JSON.stringify({ expectTimeout: 200, ...config, use: { reset: false, ...((config as { use?: object }).use ?? {}) } }));
  return dir;
}

const ENTER_THEN_FAIL = `test("acknowledges the warning", async ({ sap }) => {
  await sap.key(0);
  throw new Error("thrown on purpose after the Enter");
});
`;

describe("SAP-256: the runner does not run again a test whose Enter SAP says posted", () => {
  for (const trace of ["on-failure", "off"] as const)
    test(`writes off, trace ${trace}: one attempt, wrote filled, the document posted once`, async () => {
      process.env.SAP_WRITE = "off";
      process.env.SAP_LEDGER = "off";
      const w = fb50("off");
      atWarning(w);
      const dir = await project(ENTER_THEN_FAIL, { use: { trace } });
      const code = await testCommand(["--retries", "2", "--reporter", "json"], { cwd: dir, surfaces: [w.surface], print: () => {} });
      expect(code).toBe(1);
      expect(w.s.posted).toHaveLength(1);
      const [t] = JSON.parse(await readFile(join(dir, "sap-results", "results.json"), "utf8")).tests;
      expect(t.attempts).toHaveLength(1);
      expect(t.attempts[0].wrote).toBe("sap.key(0)");
      expect(t.error.message).toContain("Not retried: it sent sap.key(0), which may have written to SAP");
    });

  test("two-way: an Enter SAP answers with a message that says no save is run again as before", async () => {
    process.env.SAP_WRITE = "off";
    process.env.SAP_LEDGER = "off";
    const w = fb50("off");
    Object.assign(w.s, { date: "24.12.2026", amount: "236,80" });
    const dir = await project(ENTER_THEN_FAIL);
    await testCommand(["--retries", "1", "--reporter", "json"], { cwd: dir, surfaces: [w.surface], print: () => {} });
    const [t] = JSON.parse(await readFile(join(dir, "sap-results", "results.json"), "utf8")).tests;
    expect(t.attempts).toHaveLength(2);
    expect(t.attempts[0].wrote).toBeUndefined();
    expect(w.s.message).toBe("Line items are complete");
  });
});

const ENTER_THEN_SET = `test("acknowledges the warning", async ({ sap }) => {
  await sap.key(0);
  await sap.set(${JSON.stringify(DATE)}, "25.12.2026");
});
`;

/** \`test --debug\` in a terminal: next at the Enter, then skip at the pause before the step after it, then next. */
async function debugAfterEnter(w: ReturnType<typeof fb50>, trace: "on-failure" | "off") {
  const dir = await project(ENTER_THEN_SET, { use: { trace } });
  const lines: string[] = [];
  const prompts: string[] = [];
  const answers = ["n", "s", "n"];
  const code = await testCommand(["--debug"], { cwd: dir, surfaces: [w.surface], print: (l) => lines.push(l), tty: true, prompt: async (q) => (prompts.push(q), answers.shift() ?? "q") });
  return { code, out: lines.join("\n"), prompts };
}

describe("SAP-256: test --debug takes no skip after an Enter SAP says posted", () => {
  for (const trace of ["on-failure", "off"] as const)
    test(`writes off, trace ${trace}: the pause after it offers no skip and refuses one; the document posted once`, async () => {
      process.env.SAP_WRITE = "off";
      process.env.SAP_LEDGER = "off";
      const w = fb50("off");
      atWarning(w);
      const { code, out, prompts } = await debugAfterEnter(w, trace);
      expect(w.s.posted).toHaveLength(1);
      expect(prompts[0]).toContain("[s] skip");
      expect(prompts[1]).not.toContain("[s] skip");
      expect(out).toContain("skip: not after a step that may have written (sap.key(0))");
      expect(out).not.toContain("skipped in debug");
      // The step after it ran when asked.
      expect(w.s.date).toBe("25.12.2026");
      expect(code).toBe(0);
    });

  test("two-way: after an Enter whose message says no save, skip is offered and taken", async () => {
    process.env.SAP_WRITE = "off";
    process.env.SAP_LEDGER = "off";
    const w = fb50("off");
    Object.assign(w.s, { date: "24.12.2026", amount: "236,80" });
    const { out, prompts } = await debugAfterEnter(w, "off");
    expect(w.s.message).toBe("Line items are complete");
    expect(prompts[1]).toContain("[s] skip");
    expect(out).not.toContain("not after a step that may have written");
    expect(out).toContain("1 step skipped in debug");
    expect(w.s.date).toBe("24.12.2026");
  });
});

describe("SAP-256: the SDK's mayHaveWritten", () => {
  test("set by an Enter SAP says posted, at the next read without a trace; not by one whose message says no save", async () => {
    const w = fb50("on");
    atWarning(w);
    const sap = await connect({ surfaces: [w.surface], env: { SAP_WRITE: "on", SAP_LEDGER: "off" } });
    await sap.key(0);
    expect(w.s.message).toBe(posted(0));
    await sap.screen();
    expect(sap.mayHaveWritten).toBe("sap.key(0)");
    await sap.close();

    const other = fb50("on");
    Object.assign(other.s, { date: "24.12.2026", amount: "236,80" });
    const plain = await connect({ surfaces: [other.surface], env: { SAP_WRITE: "on", SAP_LEDGER: "off" } });
    await plain.key(0);
    await plain.screen();
    expect(other.s.message).toBe("Line items are complete");
    expect(plain.mayHaveWritten).toBeUndefined();
    await plain.close();
  });

  test("an Enter SAP says posted as the last action: close() still finds it", async () => {
    const w = fb50("on");
    atWarning(w);
    const sap = await connect({ surfaces: [w.surface], env: { SAP_WRITE: "on", SAP_LEDGER: "off" } });
    await sap.key(0);
    await sap.close();
    expect(sap.mayHaveWritten).toBe("sap.key(0)");
  });
});

describe("SAP-256: a replay's step that SAP says posted may have written", () => {
  test("the Enter step is marked mayHaveWritten; the step before it, a focus, is not", async () => {
    const w = fb50("on");
    atWarning(w);
    const driver = await w.surface.open({ id: `sapgui:${SES}`, surface: "sapgui", where: "test" });
    const recording: SapTest = {
      format: "sap-gui-test/1",
      name: "acknowledge",
      recorded: { at: "2026-12-24T10:00:00.000Z", surface: "sapgui", by: "test" },
      start: { transaction: "FB50", program: "SAPMF05A", screen: "1001" },
      variables: {},
      steps: [{ action: { do: "focus", id: "ctxtACGL_HEAD-BLDAT" } }, { action: { do: "key", key: 0 } }],
    } as SapTest;
    const r = await replay(driver, policyFromEnv({ SAP_WRITE: "on" }), recording, { pollMs: 5 });
    expect(w.s.posted).toHaveLength(1);
    expect(r.steps.map((s) => s.mayHaveWritten === true)).toEqual([false, true]);
    await driver.close();
  });
});
