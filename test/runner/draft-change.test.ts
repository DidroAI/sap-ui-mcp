/**
 * SAP-46, defects V and W (live 2026-12-22, S/4 2025, Manage Sales Orders V2, writes on). V: a test of a chain typed
 * into a new sales order open for input, then threw; with --retries 2 it ran 3 times, and results.json had no "wrote".
 * The page showed no sign of a draft the guard knows: its address names the order by its number (SalesOrderManage('')),
 * it has Cancel and no Discard Draft, and its fields' binding names no IsActiveEntity. Only its object page's edit mode
 * can tell, and the server may keep each change there. A change or Discard on such a page now counts as "may have
 * written" for the runner, a chain, a replay and `ledger --writes`, as on a draft (SAP-199). The guard's verdicts do not
 * change: typing there runs with writes off as before (SAP-164). W: the value typed was in error-context.md twice, on
 * the screen at the failure and in the last SDK lines; it is there once.
 *
 * The Fiori driver on the contract's fake app (test/contract/methods/fiori.ts), FakeSap for the replay; synthetic values.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action, Assessment, Driver } from "../../src/core/types.js";
import { ledgerCommand } from "../../src/ledger.js";
import { parseTest, type SapTest, serializeTest } from "../../src/record/format.js";
import { Recorder } from "../../src/record/recorder.js";
import { type ReplayResult, replay } from "../../src/record/replay.js";
import { errorContextMarkdown, replayFailureContext, testFailureContext } from "../../src/runner/error-context.js";
import type { TestResult } from "../../src/runner/run.js";
import { testCommand } from "../../src/runner/cli.js";
import { ledgerWithTestSurfaces } from "../../src/sdk/session.js";
import { surfaceOf } from "../contract/contract.js";
import { type FioriPlace, openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();
const env = { ...process.env };
afterEach(() => {
  ledgerWithTestSurfaces(false);
  for (const k of ["SAP_WRITE", "SAP_LEDGER_DIR"]) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
});

const head = `import { expect, test } from ${JSON.stringify(resolve(import.meta.dir, "../../src/runner/index.ts"))};\n`;
async function project(body: string, config: object = {}): Promise<string> {
  const dir = await tmp("sap-draft-change-");
  await mkdir(dirname(join(dir, "d.sap.ts")), { recursive: true });
  await writeFile(join(dir, "d.sap.ts"), head + body);
  await writeFile(join(dir, "sap.config.json"), JSON.stringify({ expectTimeout: 200, ...config }));
  return dir;
}

const CANCEL = "fe::FooterBar::StandardAction::Cancel";
const TYPE: Action = { do: "set", id: "reference", value: "PO-DRAFT-7Q" };

async function judged(at: FioriPlace, action: Action, write: "on" | "off") {
  const o = await openFiori(ORDER_EN, at);
  const a = normalizeAction(action);
  const assessment = await o.driver.assess(a, { writes: write });
  return { assessment, runs: decide(policyFromEnv({ SAP_WRITE: write }), a, assessment).run };
}

describe("V: a page open for edit that shows no draft (the driver)", () => {
  for (const write of ["on", "off"] as const)
    test(`writes ${write}: typing into it and its Cancel are marked as a draft change; they run as before`, async () => {
      for (const action of [TYPE, { do: "press", id: CANCEL }] as Action[]) {
        const { assessment, runs } = await judged("create", action, write);
        expect(assessment.changesDraft).toBe(true);
        expect(assessment.risk).not.toBe("commit");
        expect(runs).toBe(true);
      }
    });

  test("the other way: moving on it, a page of input that is not open for edit and a display page are not marked; Create stays a write", async () => {
    expect((await judged("create", { do: "key", key: "Tab" }, "on")).assessment.changesDraft).toBeUndefined();
    expect((await judged("entry", { do: "set", id: "order", value: "4711" }, "on")).assessment.changesDraft).toBeUndefined();
    expect((await judged("entry", { do: "set", id: "order", value: "4711" }, "off")).assessment.changesDraft).toBeUndefined();
    expect((await judged("display", { do: "set", id: "reference", value: "X" }, "on")).assessment.changesDraft).toBeUndefined();
    const create = await judged("create", { do: "press", id: "fe::FooterBar::StandardAction::Save" }, "off");
    expect([create.assessment.risk, create.runs]).toEqual(["commit", false]);
  });
});

describe("V: the runner, a chain and the ledger", () => {
  const CHAIN = `test.describe.serial("draft chain", () => {
  test("types into the new order, then an error", async ({ sap }) => {
    await sap.set("reference", "PO-DRAFT-7Q");
    throw new Error("thrown on purpose with the order open");
  });
  test("reads the page", async ({ sap }) => {
    await sap.screen();
  });
});
`;

  test("--retries 2: one attempt, wrote filled, no rerun advice, the rest of the chain skipped, and ledger --writes lists it", async () => {
    process.env.SAP_WRITE = "on";
    const ledger = await tmp("sap-draft-change-ledger-");
    process.env.SAP_LEDGER_DIR = ledger;
    ledgerWithTestSurfaces(true);
    const o = await openFiori(ORDER_EN, "create");
    const dir = await project(CHAIN);
    const lines: string[] = [];
    const code = await testCommand(["--retries", "2", "--reporter", "list,json"], { cwd: dir, surfaces: [surfaceOf("fiori", o)], print: (l) => lines.push(l) });
    expect(code).toBe(1);
    // Typed once: the test was not run again.
    expect(o.world.inputs.filter((s) => s.startsWith("fill "))).toEqual(["fill so::Obj--reference PO-DRAFT-7Q"]);
    const results = JSON.parse(await readFile(join(dir, "sap-results", "results.json"), "utf8"));
    const [first, second] = results.tests;
    expect(first.status).toBe("failed");
    expect(first.attempts).toHaveLength(1);
    expect(first.attempts[0].wrote).toBe('sap.set("reference")');
    expect(first.error.message).toContain('Not retried: it sent sap.set("reference"), which may have written to SAP');
    expect(second.status).toBe("skipped");
    const context = await readFile(first.errorContext, "utf8");
    expect(context).toContain("Do not run this test again yet");
    expect(context).not.toContain("sap-ui-automation test ");
    // What was sent is reported without what was typed (SAP-46).
    expect(JSON.stringify(results)).not.toContain("PO-DRAFT-7Q");
    expect(lines.join("\n")).not.toContain("PO-DRAFT-7Q");
    const writes: string[] = [];
    await ledgerCommand(["--writes"], { SAP_LEDGER_DIR: ledger }, (l) => writes.push(l));
    expect(writes.filter((l) => l.includes("reference"))).toHaveLength(1);
    expect(writes.find((l) => l.includes("reference"))).toContain("(may write)");
  });

  test("a chain: after a test that typed there and passed, a failing test of the chain is not retried", async () => {
    process.env.SAP_WRITE = "on";
    const o = await openFiori(ORDER_EN, "create");
    const dir = await project(`test.describe.serial("draft chain", () => {
  test("types into the new order", async ({ sap }) => { await sap.set("reference", "PO-DRAFT-9S"); });
  test("then fails", async ({ sap }) => { await sap.screen(); throw new Error("no"); });
});
`);
    await testCommand(["--retries", "2", "--reporter", "json"], { cwd: dir, surfaces: [surfaceOf("fiori", o)], print: () => {} });
    const [first, second] = JSON.parse(await readFile(join(dir, "sap-results", "results.json"), "utf8")).tests;
    expect([first.status, second.status, second.attempts.length]).toEqual(["passed", "failed", 1]);
    expect(second.error.message).toContain('Not retried: an earlier test of its chain ("types into the new order") sent sap.set("reference"), which may have written to SAP');
  });

  test("the other way: a test that typed into a page of input not open for edit is retried as before", async () => {
    process.env.SAP_WRITE = "on";
    const o = await openFiori(ORDER_EN, "entry");
    const dir = await project(`test("types, then an error", async ({ sap }) => { await sap.set("order", "4711"); throw new Error("no"); });\n`);
    await testCommand(["--retries", "2", "--reporter", "json"], { cwd: dir, surfaces: [surfaceOf("fiori", o)], print: () => {} });
    const t = JSON.parse(await readFile(join(dir, "sap-results", "results.json"), "utf8")).tests[0];
    expect(t.attempts).toHaveLength(3);
    expect(t.attempts.some((a: { wrote?: string }) => a.wrote)).toBe(false);
  });
});

/** FakeSap whose guard rates a set a draft change, as the Fiori driver does on a page open for edit. */
class DraftSap extends FakeSap {
  override driver(): Driver {
    const d = super.driver();
    const assess = d.assess.bind(d);
    d.assess = async (a, o): Promise<Assessment> => (a.do === "set" ? { ...(await assess(a, o)), changesDraft: true } : assess(a, o));
    return d;
  }
}

async function recorded() {
  const sap = new FakeSap();
  const rec = new Recorder({ dir: await tmp("sap-draft-change-rec-"), auto: false, by: "test", pollMs: 1 });
  const d = sap.driver();
  await rec.start(d, d.info, "draft");
  for (const raw of [{ do: "okcode", value: "/nZA01" }, { do: "set", id: "ctxtZORD-KUNNR", value: "2299" }, { do: "key", key: 0 }] as Action[]) {
    const a = normalizeAction(raw);
    await rec.act(d, a, "navigate", () => d.act(a));
  }
  await rec.stop();
  return parseTest(serializeTest(await rec.load("draft")));
}

describe("V: a replay", () => {
  test("a step that changed a draft may have written: its failure, or a later one, says to check in SAP first", async () => {
    const t = await recorded();
    // The step after the set fails: its screen is not the recorded one.
    const sap = new DraftSap();
    sap.enterWarnings = ["Check the quantity"];
    const r = await replay(sap.driver(), policyFromEnv({ SAP_WRITE: "on" }), t, { pollMs: 1 });
    expect(r.passed).toBe(false);
    expect(r.steps[1]?.mayHaveWritten).toBe(true);
    const failed = r.steps.find((s) => s.outcome === "fail");
    expect(failed?.n).toBe(3);
    const next = replayFailureContext("draft.saptest.json", t, r, "on").next.join("\n");
    expect(next).toContain("Step 2 may have written to SAP");
  });

  test("the other way: without a draft change the step is not marked", async () => {
    const t = await recorded();
    const sap = new FakeSap();
    sap.enterWarnings = ["Check the quantity"];
    const r = await replay(sap.driver(), policyFromEnv({ SAP_WRITE: "on" }), t, { pollMs: 1 });
    expect(r.steps[1]?.mayHaveWritten).toBeUndefined();
    expect(replayFailureContext("draft.saptest.json", t, r, "on").next.join("\n")).not.toContain("may have written");
  });
});

describe("W: a value the test typed is in error-context.md once", () => {
  const count = (text: string, v: string) => text.split(v).length - 1;

  test("the screen at the failure shows it: the last SDK lines do not repeat it", async () => {
    process.env.SAP_WRITE = "on";
    const o = await openFiori(ORDER_EN, "create");
    const dir = await project(`test("types, then an error", async ({ sap }) => {\n  await sap.set("reference", "PO-DRAFT-8R");\n  throw new Error("no");\n});\n`);
    await testCommand([], { cwd: dir, surfaces: [surfaceOf("fiori", o)], print: () => {} });
    const out = join(dir, "sap-results");
    const file = (await readdir(out, { recursive: true })).find((f) => f.endsWith("error-context.md")) as string;
    const md = await readFile(join(out, file), "utf8");
    expect(md).toContain('"PO-DRAFT-8R"');
    expect(count(md, "PO-DRAFT-8R")).toBe(1);
    // The line is still there, the value given by the screen above.
    expect(md).toContain('- `await sap.set("reference", …);`');
  });

  test("the other way: a value the screen does not show stays in its SDK line", async () => {
    const dir = await project(`test("types, then an error", async ({ sap }) => {\n  await sap.okcode("/nZA01");\n  await sap.set("ctxtZORD-KUNNR", "2299");\n  await sap.okcode("/nZA03");\n  throw new Error("no");\n});\n`, { use: { write: "off" } });
    await testCommand([], { cwd: dir, surfaces: [new FakeSap()], print: () => {} });
    const out = join(dir, "sap-results");
    const file = (await readdir(out, { recursive: true })).find((f) => f.endsWith("error-context.md")) as string;
    const md = await readFile(join(out, file), "utf8");
    expect(md).toContain('- `await sap.set("ctxtZORD-KUNNR", "2299");`');
    expect(count(md, "2299")).toBe(1);
  });

  test("a replay's last steps: the same", async () => {
    const t = await recorded();
    const sap = new FakeSap();
    sap.enterWarnings = ["Check the quantity"];
    const r = await replay(sap.driver(), policyFromEnv({ SAP_WRITE: "on" }), t, { pollMs: 1 });
    const c = replayFailureContext("draft.saptest.json", t, r, "on");
    expect(c.screen).toContain('"2299"');
    const md = errorContextMarkdown(c);
    expect(count(md, "2299")).toBe(1);
    expect(md).toContain('- `2. {"do":"set","id":"ctxtZORD-KUNNR","value":…}`');
  });
});

describe("W: the failing step's line too", () => {
  const SET = { do: "set", id: "ctxtZORD-KUNNR", value: "2299" };
  const CODE = 'await sap.set("ctxtZORD-KUNNR", "2299");';
  const SHOWS = 'wnd[0]/usr/ctxtZORD-KUNNR  field  Customer = "2299"  (edit)';
  const count = (text: string, v: string) => text.split(v).length - 1;

  test("a drift: the screen it shows is the screen now, and the drifted line says the value there", () => {
    const trace = { format: "sap-gui-test/1", name: "t", recorded: { at: "2026-12-22T00:00:00Z", surface: "webgui" }, start: {}, variables: {}, steps: [{ action: SET, code: CODE, screen: "the screen before, without it" }] } as unknown as SapTest;
    const drift = { step: "Enter", ordinal: 1, actionIndex: 0, code: CODE, phase: "landing", expected: { after: { transaction: "ZA01" } }, actual: { after: { transaction: "ZA01" } } };
    const result = (screen: string) => ({ title: "t", titlePath: ["t"], file: "a.sap.ts", status: "failed", ms: 1, attempts: [{ status: "failed", ms: 1 }], error: { name: "Drift", message: "d" }, drift: { ...drift, screen } }) as unknown as TestResult;
    const shown = errorContextMarkdown(testFailureContext(result(SHOWS), { trace }));
    expect(count(shown, "2299")).toBe(1);
    expect(shown).toContain('action 1: `await sap.set("ctxtZORD-KUNNR", …);`');
    // The other way: the screen now does not show it, so the lines keep it.
    const hidden = errorContextMarkdown(testFailureContext(result("wnd[0]/usr/ctxtZORD-KUNNR  field  Customer = \"\"  (edit)"), { trace }));
    expect(hidden).toContain(`action 1: \`${CODE}\``);
    expect(hidden).not.toContain("the value typed, as the screen above shows it");
  });

  test("a replay that failed on the step that typed it", () => {
    const text = JSON.stringify(SET);
    const r = { name: "t", passed: false, ms: 1, steps: [{ n: 1, outcome: "fail", ms: 1, action: text, failures: ["SAP reported an error in the status bar: no"], warnings: [], passed: [] }], screen: SHOWS } as unknown as ReplayResult;
    const t = { format: "sap-gui-test/1", name: "t", recorded: { at: "2026-12-22T00:00:00Z", surface: "webgui" }, start: {}, variables: {}, steps: [{ action: SET }] } as unknown as SapTest;
    const md = errorContextMarkdown(replayFailureContext("t.saptest.json", t, r, "on"));
    expect(count(md, "2299")).toBe(1);
    expect(md).toContain('Step 1: `{"do":"set","id":"ctxtZORD-KUNNR","value":…}`');
  });
});
