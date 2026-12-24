/**
 * error-context.md (SAP-42): a failed test or replay leaves one file an agent can fix it from; the trace page shows
 * the error and drift. Synthetic sessions only (FakeSap): no SAP system, values made up.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { policyFromEnv } from "../../src/core/guard.js";
import { replayCommand } from "../../src/record/cli.js";
import { FORMAT, parseTest, type SapTest, serializeTest } from "../../src/record/format.js";
import { fileKey, fullPath, receiptsDir } from "../../src/record/receipts.js";
import { testCommand } from "../../src/runner/cli.js";
import { configFor } from "../../src/runner/config.js";
import { errorContextMarkdown, NO_WORKAROUND, testFailureContext } from "../../src/runner/error-context.js";
import { collect, plan, runTests, type TestResult } from "../../src/runner/run.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();
const RUNNER = JSON.stringify(resolve(import.meta.dir, "../../src/runner/index.ts"));
const head = `import { expect, test } from ${RUNNER};\n`;

async function project(files: Record<string, string>): Promise<string> {
  const dir = await tmp("sap-errctx-");
  for (const [p, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, p)), { recursive: true });
    await writeFile(join(dir, p), text);
  }
  return dir;
}

async function cli(dir: string, argv: string[] = [], fake = new FakeSap()) {
  const lines: string[] = [];
  const code = await testCommand(argv, { cwd: dir, surfaces: [fake], print: (l) => lines.push(l) });
  return { code, out: lines.join("\n"), fake };
}

const CHECK = `${head}
test("shows the sold-to party", async ({ sap }) => {
  await sap.okcode("/nZA03");
  await sap.set("ctxtZORD-VBELN", "5000");
  await sap.key(0);
  await expect(sap.field("ZORD-KUNNR")).toHaveValue("9999");
});
test("passes", async ({ sap }) => {
  await sap.okcode("/nZA03");
});
`;

describe("a failed runner test", () => {
  test("a check: error-context.md next to the trace, with the error, the line, expected and actual, the screen, the last SDK lines, SAP_WRITE and the next call; the list prints its path", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ expectTimeout: 200, use: { write: "off" } }), "orders.sap.ts": CHECK });
    const { code, out } = await cli(dir);
    expect(code).toBe(1);
    const r = await runTests({ config: await configFor(dir), surfaces: [new FakeSap()] });
    const failed = r.tests.find((t) => t.status === "failed");
    const passed = r.tests.find((t) => t.status === "passed");
    expect(failed?.errorContext).toBe(join(dirname(failed?.trace as string), "error-context.md"));
    expect(passed?.errorContext).toBeUndefined();
    // A run that passed keeps no trace (use.trace "on-failure"), and no folder.
    expect(passed?.trace).toBeUndefined();
    expect(readdirSync(join(dir, "sap-results")).length).toBe(1);
    expect(out).toMatch(/error context: .*shows-the-sold-to-party[/\\]error-context\.md/);
    const md = await readFile(failed?.errorContext as string, "utf8");
    expect(md).toStartWith("# Failed: orders.sap.ts › shows the sold-to party\n");
    expect(md).toMatch(/- File: orders\.sap\.ts:\d+:\d+/);
    expect(md).toContain("- Failed at: check");
    expect(md).toContain("- Writes on this session: off");
    expect(md).toContain('- Expected: expect(control ZORD-KUNNR).toHaveValue("9999")');
    expect(md).toMatch(/- Actual: .*2200/);
    expect(md).toContain("## Screen at the failure");
    // The value typed is on the screen above (Order = "5000"): the SDK line does not repeat it (SAP-46, W).
    expect(md).toContain('- `await sap.set("ctxtZORD-VBELN", …);`');
    expect(md).toContain("`…`: the value typed, which its field on the screen above shows.");
    expect(md).toContain("`sap-ui-automation look`");
    expect(md).toContain("`sap-ui-automation test orders.sap.ts --grep '^shows the sold-to party$'`");
    expect(md).toContain(NO_WORKAROUND);
  });

  test("drift: the lock's screen as expected, the screen now as actual, and --update-locks only if the new screen is right", async () => {
    const SHOW = `${head}test("shows order 5000", async ({ sap }) => {\n  await sap.step("Display", async () => {\n    await sap.okcode("/nZA03");\n    await sap.set("ctxtZORD-VBELN", "5000");\n    await sap.key(0);\n  });\n});\n`;
    const dir = await project({ "orders.sap.ts": SHOW });
    expect((await cli(dir)).code).toBe(0);
    const informing = new FakeSap();
    informing.popupsFor.set("5000", [{ title: "Information", text: "Order has a delivery block" }]);
    const r = await runTests({ config: await configFor(dir), surfaces: [informing] });
    const md = await readFile(r.tests[0]?.errorContext as string, "utf8");
    expect(md).toContain("- Failed at: drift from the lock (landing)");
    expect(md).toContain('sap.step "Display", action 3: `await sap.key(0);`');
    expect(md).toMatch(/- Expected: ZA03 /);
    expect(md).toMatch(/- Actual: .*popup/);
    expect(md).toContain("If this screen is right now");
    expect(md).toContain("--update-locks");
  });

  test("refused by the guard (a blocked transaction): says so, never suggests another way or SAP_WRITE=on; a PREPARED test writes none", async () => {
    const dir = await project({
      "a.sap.ts": `${head}test("blocked", { use: { blockTcodes: ["ZA03"] } }, async ({ sap }) => { await sap.okcode("/nZA03"); });\ntest("prepared", { use: { write: "off" } }, async ({ sap }) => { await sap.okcode("/nZA01"); await sap.set("ctxtZORD-KUNNR", "2200"); await sap.key(0); await sap.key(11); });`,
    });
    const fake = new FakeSap();
    const orders = fake.orders.size;
    const r = await runTests({ config: await configFor(dir), surfaces: [fake] });
    expect(r.tests.map((t) => t.status)).toEqual(["failed", "prepared"]);
    expect(r.tests[0]?.error?.name).toBe("Refused");
    const md = await readFile(r.tests[0]?.errorContext as string, "utf8");
    expect(md).toContain("- Failed at: refused by the guard");
    expect(md).not.toContain("SAP_WRITE=on");
    expect(md).toContain(NO_WORKAROUND);
    expect(r.tests[1]?.errorContext).toBeUndefined();
    // The file is written after the run: the save was never sent.
    expect(fake.orders.size).toBe(orders);
  });

  test("the HTML report links it, and the trace page shows the error and drift above the steps", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ expectTimeout: 200, reporter: [["html", {}]], use: { trace: "always" } }), "orders.sap.ts": CHECK });
    await cli(dir);
    const report = await readFile(join(dir, "sap-results", "index.html"), "utf8");
    expect(report).toContain(">error context</a>");
    const r = await runTests({ config: await configFor(dir), surfaces: [new FakeSap()] });
    const trace = r.tests.find((t) => t.status === "failed")?.trace as string;
    const page = await readFile(trace.replace(/\.json$/, ".html"), "utf8");
    expect(page).toContain('<section class="failure failed" id="failure"><h2>Failed');
    expect(page).toContain("expect(control ZORD-KUNNR).toHaveValue(&quot;9999&quot;)");
    expect(page).toContain("error-context.md");
    const okPage = await readFile((r.tests.find((t) => t.status === "passed")?.trace as string).replace(/\.json$/, ".html"), "utf8");
    expect(okPage).not.toContain('class="failure');
  });
});

const SAVE = `await sap.okcode("/nZA01"); await sap.set("ctxtZORD-KUNNR", "2200"); await sap.key(0); await sap.key(11);`;

// Review of 0.9.0: "Run it again alone" gave an unanchored --grep, which plan() reads as a part of the title path: every
// test whose title holds the failed one's ran too.
describe("the command that runs a failed test again", () => {
  const failedTest = (titlePath: string[], chain?: string[]): TestResult =>
    ({ title: titlePath.join(" › "), titlePath, file: "ap.sap.ts", project: undefined, status: "failed", ms: 0, attempts: [{ status: "failed", ms: 0 }], error: { name: "ExpectError", message: "x" }, ...(chain ? { chain } : {}) }) as TestResult;
  const grepOf = (r: TestResult) => {
    const line = testFailureContext(r).next.find((n) => n.includes("--grep")) as string;
    const m = /--grep '([^']*)'/.exec(line);
    return new RegExp((m as RegExpExecArray)[1] as string);
  };

  test("one test: anchored, so plan() picks only it, not a test whose title holds it", async () => {
    const dir = await project({
      "ap.sap.ts": `${head}test("post invoice", async () => {});\ntest("post invoice reversal", async () => {});\ntest("repost invoice", async () => {});\ntest.describe.serial("invoice chain", () => { test("a", async () => {}); test("b", async () => {}); });\ntest("invoice chains", async () => {});`,
    });
    const config = await configFor(dir);
    const { tests } = await collect([join(dir, "ap.sap.ts")]);
    const grep = grepOf(failedTest(["post invoice"]));
    expect(grep.source).toBe("^post invoice$");
    expect(plan(tests, config, { grep }).map((p) => p.title)).toEqual(["post invoice"]);
    // A chain: every test of it, from its start.
    const chain = grepOf(failedTest(["invoice chain", "b"], ["invoice chain"]));
    expect(chain.source).toBe("^invoice chain( |$)");
    expect(plan(tests, config, { grep: chain }).map((p) => p.title)).toEqual(["invoice chain › a", "invoice chain › b"]);
  });
});

describe("a failed test that may have written", () => {
  test("after a save (check, drift, refused): the file gives no command that runs the test again, and says to check SAP first", async () => {
    const dir = await project({
      "sap.config.json": JSON.stringify({ expectTimeout: 100, use: { write: "on" } }),
      "a.sap.ts": `${head}
test("check", async ({ sap }) => { ${SAVE} await expect(sap.status()).toContainText("nope"); });
test("refused", { use: { blockTcodes: ["ZA03"] } }, async ({ sap }) => { ${SAVE} await sap.okcode("/nZA03"); });
test("throws", async ({ sap }) => { ${SAVE} throw new Error("later"); });`,
    });
    const fake = new FakeSap();
    const orders = fake.orders.size;
    const r = await runTests({ config: await configFor(dir), surfaces: [fake] });
    expect(fake.orders.size).toBe(orders + 3);
    for (const t of r.tests) {
      expect(t.status).toBe("failed");
      const md = await readFile(t.errorContext as string, "utf8");
      expect(md).toContain("Do not run this test again yet: it sent sap.key(11), which may have written to SAP");
      expect(md).toContain("Check in SAP first");
      expect(md).not.toContain("sap-ui-automation test");
      expect(md).not.toContain("--update-locks");
    }
  });

  test("drift and timeout with noRetry: no rerun and no --update-locks", () => {
    const drift = { step: "Save", ordinal: 1, actionIndex: 0, code: "await sap.key(11);", phase: "landing", expected: { after: { transaction: "ZA01" } }, actual: { after: { transaction: "ZA01" } }, screen: "x" };
    for (const noRetry of ["it sent sap.key(11), which may have written to SAP", undefined]) {
      const base = { title: "t", titlePath: ["t"], file: "a.sap.ts", project: undefined, status: "failed", ms: 1, attempts: [{ status: "failed", ms: 1, ...(noRetry ? { noRetry } : {}) }] };
      for (const r of [
        { ...base, error: { name: "Drift", message: "d" }, drift },
        { ...base, error: { name: "TimeoutError", message: "t" } },
      ]) {
        const next = testFailureContext(r as unknown as TestResult).next.join("\n");
        expect(next.includes("sap-ui-automation test")).toBe(!noRetry);
        expect(next.includes("Do not run this test again yet")).toBe(!!noRetry);
      }
    }
  });
});

describe("a later run", () => {
  test("a test that passes, or fails on fewer retries, keeps no old error-context.md; another test's file stays", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ expectTimeout: 100 }), "a.sap.ts": `${head}test("t", async ({ sap }) => { await sap.okcode("/nZA03"); if (process.env.SAP_ERRCTX_FAIL) throw new Error("x"); });` });
    const run = async (retries: number) => (await runTests({ config: await configFor(dir), surfaces: [new FakeSap()], retries })).tests[0];
    const other = join(dir, "sap-results", "other", "error-context.md");
    await mkdir(dirname(other), { recursive: true });
    await writeFile(other, "other");
    process.env.SAP_ERRCTX_FAIL = "1";
    try {
      const plain = (await run(0))?.errorContext as string;
      const retried = (await run(1))?.errorContext as string;
      expect(retried).toContain("-retry1");
      expect(existsSync(plain)).toBe(false);
      expect(existsSync(retried)).toBe(true);
      delete process.env.SAP_ERRCTX_FAIL;
      expect((await run(0))?.status).toBe("passed");
      expect(existsSync(retried)).toBe(false);
      expect(existsSync(other)).toBe(true);
    } finally {
      delete process.env.SAP_ERRCTX_FAIL;
    }
  });
});

describe("expected and actual", () => {
  test("a value with a colon is not split, in a step too", async () => {
    const dir = await project({
      "sap.config.json": JSON.stringify({ expectTimeout: 100 }),
      "a.sap.ts": `${head}test("t", async ({ sap }) => { await sap.okcode("/nZA03"); await sap.set("ctxtZORD-VBELN", "5000"); await sap.key(0); await sap.step("S", async () => { await expect(sap.field("ZORD-KUNNR")).toHaveValue("Status: 10:30"); }); });`,
    });
    const r = await runTests({ config: await configFor(dir), surfaces: [new FakeSap()] });
    const md = await readFile(r.tests[0]?.errorContext as string, "utf8");
    expect(md).toContain('- Expected: expect(control ZORD-KUNNR).toHaveValue("Status: 10:30")\n- Actual: the value is "2200"\n');
  });
});

describe("the markdown", () => {
  test("SAP text cannot close its code fence or add a heading", () => {
    const md = errorContextMarkdown({ title: "t", where: "check", error: "e", screen: "line\n````\n# Injected\n```", next: ["n"] });
    const fence = /^(`{3,})text$/m.exec(md.slice(md.indexOf("## Screen")))?.[1] as string;
    expect(fence.length).toBeGreaterThan(4);
    const lines = md.slice(md.indexOf("## Screen")).split("\n");
    expect(lines.filter((l) => l === `${fence}text`)).toHaveLength(1);
    expect(lines.filter((l) => l === fence)).toHaveLength(1);
    expect(lines.indexOf(fence)).toBeGreaterThan(lines.indexOf("# Injected"));
  });
});

/** A synthetic recording on FakeSap: display order 5000 and check its sold-to party. */
function recording(kunnr: string): SapTest {
  return {
    format: FORMAT,
    name: "Display order",
    recorded: { at: "2026-12-01T10:00:00.000Z", by: "test", surface: "webgui", system: "ABA", client: "800" },
    start: { transaction: "ZA03" },
    variables: {},
    steps: [
      { action: { do: "okcode", value: "/nZA03" }, risk: "navigate", after: { transaction: "ZA03" } },
      { action: { do: "set", id: "ctxtZORD-VBELN", value: "5000" }, risk: "navigate", on: { transaction: "ZA03" } },
      { action: { do: "key", key: 0 }, risk: "read", on: { transaction: "ZA03" }, expect: [{ check: "field", id: "ctxtZORD-KUNNR", op: "equals", value: kunnr }] },
    ],
  } as SapTest;
}

describe("a failed replay", () => {
  test("writes <state>/replays/<recording>.error-context.md and prints its path; a pass removes it", async () => {
    const dir = await tmp("sap-errctx-replay-");
    const state = join(dir, "state");
    const file = join(dir, "display.saptest.json");
    await writeFile(file, serializeTest(recording("9999")));
    const off = policyFromEnv({ SAP_WRITE: "off" });
    const out: string[] = [];
    expect(await replayCommand([file], [new FakeSap()], off, (s) => out.push(s), undefined, state)).toBe(1);
    const ctx = join(receiptsDir(state), `${fileKey(await fullPath(file))}.error-context.md`);
    expect(out.join("\n")).toContain(`error context: ${ctx}`);
    const md = await readFile(ctx, "utf8");
    expect(md).toStartWith("# Failed: Display order\n");
    expect(md).toContain("- Writes on this session: off");
    expect(md).toContain("Step 3: `");
    expect(md).toMatch(/- Expected: .*ZORD-KUNNR\) is "9999"\n- Actual: "2200"/);
    expect(md).toContain("## Screen at the failure");
    expect(md).toContain(`--from 3\``);
    expect(md).toContain(NO_WORKAROUND);

    await writeFile(file, serializeTest(recording("2200")));
    parseTest(await readFile(file, "utf8"));
    expect(await replayCommand([file], [new FakeSap()], off, () => {}, undefined, state)).toBe(0);
    expect(existsSync(ctx)).toBe(false);
  });

  /** Create an order and save it; `risk` of the save as recorded, and a check on it that does not hold unless `value` is in the message. */
  const saving = (value: string, risk = "commit", more: SapTest["steps"] = []): SapTest => ({
    ...recording(""),
    start: { transaction: "ZA01" },
    steps: [
      { action: { do: "okcode", value: "/nZA01" }, risk: "navigate" },
      { action: { do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, risk: "navigate" },
      { action: { do: "key", key: 0 }, risk: "navigate" },
      { action: { do: "key", key: 11 }, risk, expect: [{ check: "status", op: "contains", value }] },
      ...more,
    ],
  });
  const fail = async (t: SapTest, argv: string[] = [], fake = new FakeSap(), write = "on") => {
    const dir = await tmp("sap-errctx-save-");
    const file = join(dir, "save.saptest.json");
    await writeFile(file, serializeTest(t));
    const before = fake.orders.size;
    expect(await replayCommand([file, ...argv], [fake], policyFromEnv({ SAP_WRITE: write }), () => {}, undefined, join(dir, "state"))).toBe(1);
    const md = await readFile(join(receiptsDir(join(dir, "state")), `${fileKey(await fullPath(file))}.error-context.md`), "utf8");
    return { md, saved: fake.orders.size - before };
  };

  test("a save that ran and failed on its check: check SAP first, then --verify; never a plain --from, whatever the recording called the step", async () => {
    for (const risk of ["commit", "navigate"]) {
      const { md, saved } = await fail(saving("nope", risk));
      expect(saved).toBe(1);
      expect(md).toContain("- Failed at: check");
      expect(md).toContain('- Expected: the status bar contains "nope"');
      expect(md).toContain('- Actual: "Order 5001 has been saved"');
      expect(md).toContain("Step 4 may have written to SAP. Check there first");
      expect(md).toContain("--from 4 --verify`");
      expect(md).not.toMatch(/--from 4`/);
    }
  });

  test("a save done by hand (--verify) that fails its check is not offered for sending either", async () => {
    const { md, saved } = await fail(saving("nope"), ["--from", "4", "--verify"]);
    expect(saved).toBe(0);
    expect(md).toContain("Step 4 may have written to SAP");
    expect(md).not.toMatch(/--from 4`/);
  });

  // Review of 0.9.0: the commands lacked the run's --session and --var, an unmapped step was resumed at itself, and an
  // aborted run was told to open the start screen whatever the reason.
  test("the commands carry the run's --session and --var; a secret is <value>", async () => {
    const t: SapTest = { ...recording("9999"), variables: { order: { value: "5000" }, pin: { value: "", secret: true } } };
    t.steps[1]!.action = { do: "set", id: "ctxtZORD-VBELN", value: "${order}" };
    const { md } = await fail(t, ["--session", "fake:1", "--var", "order=5000", "--var", "pin=4242"], new FakeSap(), "off");
    expect(md).toContain("`sap-ui-automation replay ");
    expect(md).toContain(" --session fake:1 --var pin=<value> --from 3`");
    expect(md).not.toContain("4242");
    // A value given that is not the recorded one is in the command too.
    const other = new FakeSap();
    other.orders.set("4711", { customer: "2200", quantity: "1", rush: false });
    const { md: given } = await fail(t, ["--var", "order=4711", "--var", "pin=4242"], other, "off");
    expect(given).toContain(" --var order=4711 --var pin=<value> --from 3`");
  });

  test("an unmapped step: --from the next step, once that part is done by hand", async () => {
    const t = recording("2200");
    t.steps.splice(2, 0, { unmapped: "action/2/grid" } as SapTest["steps"][number]);
    const { md } = await fail(t, [], new FakeSap(), "off");
    expect(md).toContain("- Failed at: act");
    expect(md).toMatch(/--from 4`/);
    expect(md).not.toMatch(/--from 3`/);
  });

  test("an aborted run: Next is the abort's own remedy; no value for a variable: the command with --var", async () => {
    const t: SapTest = { ...recording("2200"), variables: { pin: { value: "", secret: true } } };
    t.steps[1]!.action = { do: "set", id: "ctxtZORD-VBELN", value: "${pin}" };
    const { md } = await fail(t, [], new FakeSap(), "off");
    expect(md).toContain("- Failed at: before step 1");
    expect(md).toContain("--var pin=<value>`");
    expect(md).not.toContain("Open the screen the recording starts on");
    const fiori: SapTest = { ...recording("2200"), recorded: { ...recording("2200").recorded, surface: "fiori" } };
    const { md: other } = await fail(fiori, [], new FakeSap(), "off");
    expect(other).toContain("- Replay it on a Fiori session.");
    expect(other).not.toContain("Open the screen the recording starts on");
  });

  test("a later step that fails after the save: resume at that step, not from the start", async () => {
    const { md, saved } = await fail(saving("saved", "commit", [{ expect: [{ check: "status", op: "contains", value: "nope" }] }]));
    expect(saved).toBe(1);
    expect(md).toContain("Step 4 may have written to SAP: do not replay the recording from the start again");
    expect(md).toMatch(/--from 5`/);
  });
});
