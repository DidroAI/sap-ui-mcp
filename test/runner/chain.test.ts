/**
 * Test chains and the reset before each test (SAP-46): `test.describe.serial` runs its tests as one chain, a value an
 * earlier test gives with output() is input() of the later ones, the rest does not run after a failure, and once any
 * test of the chain may have written no test of it is run again. The reset (`use.reset`, on by default) leaves what an
 * earlier test left open, and never confirms a popup or sends an action that may write.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { Action, Assessment, Driver } from "../../src/core/types.js";
import { MASKED, resetMasker } from "../../src/core/mask.js";
import { parseTest } from "../../src/record/format.js";
import { fileStatus } from "../../src/record/test-receipts.js";
import { testCommand } from "../../src/runner/cli.js";
import { configFor } from "../../src/runner/config.js";
import { type RunOptions, runTests } from "../../src/runner/run.js";
import { DETAILS, FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();
const env = { ...process.env };
afterEach(() => {
  resetMasker();
  for (const k of ["SAP_WRITE", "SAP_MASK_FIELDS"]) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
});

const head = `import { expect, test } from ${JSON.stringify(resolve(import.meta.dir, "../../src/runner/index.ts"))};\n`;

async function project(body: string, config: object = {}): Promise<string> {
  const dir = await tmp("sap-chain-");
  await mkdir(dirname(join(dir, "a.sap.ts")), { recursive: true });
  await writeFile(join(dir, "a.sap.ts"), head + body);
  await writeFile(join(dir, "sap.config.json"), JSON.stringify({ expectTimeout: 200, ...config }));
  return dir;
}

async function run(body: string, fake = new FakeSap(), extra: Partial<RunOptions> = {}, config: object = {}) {
  const dir = await project(body, config);
  const r = await runTests({ config: await configFor(dir), surfaces: [fake], ...extra });
  return { ...r, dir, fake, statuses: r.tests.map((t) => t.status) };
}

/** Creates an order and gives its number to the chain. */
const CREATE = `
  test("creates the order", async ({ sap, output }) => {
    await sap.okcode("/nZA01");
    await sap.set("ctxtZORD-KUNNR", "2200");
    await sap.key(0);
    await sap.key(11);
    output("order", await expect(sap.status()).capture(/Order (\\d+)/));
  });`;
const DISPLAY = `
  test("displays it", async ({ sap, input }) => {
    await sap.okcode("/nZA03");
    await sap.set("ctxtZORD-VBELN", input("order"));
    await sap.key(0);
    await expect(sap.field("ZORD-KUNNR")).toHaveValue("2200");
  });`;
const chain = (...tests: string[]) => `test.describe.serial("order to display", () => {${tests.join("\n")}\n});\n`;
const saves = (f: FakeSap) => f.acts.filter((a) => a.do === "key" && a.key === 11).length;

describe("a chain", () => {
  test("creates an order, then displays it by its number", async () => {
    const { ok, statuses, tests, fake } = await run(chain(CREATE, DISPLAY));
    expect(statuses).toEqual(["passed", "passed"]);
    expect(ok).toBe(true);
    expect(tests[0]?.outputs).toEqual({ order: "5001" });
    expect(fake.acts.find((a) => a.id === "ctxtZORD-VBELN" || String(a.id).endsWith("ctxtZORD-VBELN"))?.value).toBe("5001");
  });

  test("after a failure the rest does not run, and every report says why", async () => {
    const dir = await project(chain(CREATE, `test("breaks", async () => { throw new Error("no"); });`, DISPLAY) + `test("on its own", async () => {});`);
    const lines: string[] = [];
    const fake = new FakeSap();
    expect(await testCommand(["--reporter", "list,junit,json,html"], { cwd: dir, surfaces: [fake], print: (l) => lines.push(l) })).toBe(1);
    const why = 'not run: "breaks", before it in the chain, failed';
    expect(lines.join("\n")).toContain(`- a.sap.ts › order to display › displays it (${why})`);
    const at = (f: string) => readFile(join(dir, "sap-results", f), "utf8");
    expect(await at("junit.xml")).toContain(`<skipped message="not run: &quot;breaks&quot;, before it`);
    expect(await at("index.html")).toContain("not run: &quot;breaks&quot;, before it");
    const { tests } = JSON.parse(await at("results.json"));
    expect(tests.map((t: { status: string }) => t.status)).toEqual(["passed", "failed", "skipped", "passed"]);
    expect(tests[2]).toMatchObject({ attempts: [], reason: why });
    expect(fake.acts.some((a) => a.value === "/nZA03")).toBe(false);
  });

  test("a value nobody gave says who gives it; --var can give it to run one test alone", async () => {
    const alone = { grep: /displays it/ };
    const missing = await run(chain(CREATE, DISPLAY), new FakeSap(), alone);
    expect(missing.statuses).toEqual(["failed"]);
    expect(missing.tests[0]?.error?.message).toContain('Missing input "order". An earlier test of this chain gives it with output("order", value): run the whole chain, or give it with --var order=<value>.');
    const given = await run(chain(CREATE, DISPLAY), new FakeSap(), { ...alone, inputs: { order: "5000" } });
    expect(given.statuses).toEqual(["passed"]);
  });

  test("values stay inside their chain and their project; a nested describe is part of the chain", async () => {
    const read = `test("reads", async ({ input }) => { input("n"); });`;
    const gives = `test("gives", async ({ output, info }) => { output("n", String(info.project)); });`;
    const { tests } = await run(
      chain(gives, `test.describe("inner", () => { test("reads", async ({ input, info }) => { expect(input("n")).toBe(String(info.project)); }); });`) + `test.describe.serial("other", () => { ${read} });` + read,
      new FakeSap(),
      {},
      { projects: [{ name: "p1" }, { name: "p2" }] },
    );
    expect(tests.map((t) => t.status)).toEqual(["passed", "passed", "failed", "failed", "passed", "passed", "failed", "failed"]);
  });

  test("outside a chain output() still needs a workflow header", async () => {
    const { tests } = await run(`test("gives", async ({ output }) => { output("n", "1"); });`);
    expect(tests[0]?.error?.message).toContain('Unknown workflow output "n"');
  });

  test("a file whose chain broke is failed in its receipt", async () => {
    const { tests } = await run(chain(CREATE, `test("breaks", async () => { throw new Error("no"); });`, DISPLAY));
    expect(fileStatus(tests)).toBe("failed");
  });
});

describe("no test of a chain runs again once one may have written (guard)", () => {
  const FLAKY = `
  let n = 0;
  test("fails once", async ({ sap }) => { await sap.okcode("/nZA03"); if (n++ === 0) throw new Error("once"); });`;

  test("a later test that only reads is not retried after the save", async () => {
    const { tests, fake, dir } = await run(chain(CREATE, FLAKY, DISPLAY), new FakeSap(), { retries: 3 });
    expect(tests.map((t) => [t.status, t.attempts.length])).toEqual([["passed", 1], ["failed", 1], ["skipped", 0]]);
    expect(saves(fake)).toBe(1);
    const why = 'an earlier test of its chain ("creates the order") sent sap.key(11), which may have written to SAP';
    expect(tests[1]?.error?.message).toContain(`Not retried: ${why}`);
    // The file an agent fixes it from does not tell it to run the chain again.
    const context = await readFile(tests[1]?.errorContext as string, "utf8");
    expect(context).toContain("Do not run this test again yet");
    expect(context).not.toContain("sap-ui-automation test ");
    expect(dir).toBeTruthy();
  });

  test("the save may be in a hook, or in a test between", async () => {
    const hook = `test.afterEach(async ({ sap, info }) => { if (info.title !== "first") return; await sap.okcode("/nZA01"); await sap.set("ctxtZORD-KUNNR", "2200"); await sap.key(0); await sap.key(11); });`;
    const { tests, fake } = await run(chain(hook, `test("first", async () => {});`, `test("second", async () => {});`, FLAKY), new FakeSap(), { retries: 2 });
    expect(tests.map((t) => [t.status, t.attempts.length])).toEqual([["passed", 1], ["passed", 1], ["failed", 1]]);
    expect(saves(fake)).toBe(1);
  });

  test("a changed Fiori draft counts as a write, as in the ledger", async () => {
    class DraftSap extends FakeSap {
      override driver(): Driver {
        const d = super.driver();
        const assess = d.assess.bind(d);
        d.assess = async (a, o): Promise<Assessment> => (a.do === "set" ? { risk: "navigate", reason: "set", changesDraft: true } : assess(a, o));
        return d;
      }
    }
    const { tests } = await run(chain(`test("types", async ({ sap }) => { await sap.okcode("/nZA01"); await sap.set("ctxtZORD-KUNNR", "2200"); });`, FLAKY), new DraftSap(), { retries: 2 });
    expect(tests.map((t) => [t.status, t.attempts.length])).toEqual([["passed", 1], ["failed", 1]]);
  });

  test("the other way: before any write a test is retried, alone, and the chain goes on", async () => {
    const { tests, fake } = await run(chain(FLAKY, CREATE, DISPLAY), new FakeSap(), { retries: 1 });
    expect(tests.map((t) => [t.status, t.attempts.length])).toEqual([["flaky", 2], ["passed", 1], ["passed", 1]]);
    expect(saves(fake)).toBe(1);
  });

  test("a write in one chain does not stop the retries of the next one, nor of a test outside", async () => {
    const { tests } = await run(chain(CREATE) + `test.describe.serial("next", () => {${FLAKY}});`, new FakeSap(), { retries: 1 });
    expect(tests.map((t) => t.status)).toEqual(["passed", "flaky"]);
  });

  test("SAP_WRITE=off: the save is refused whatever the chain says, the rest does not run, 0 writes", async () => {
    process.env.SAP_WRITE = "off";
    const { tests, ok, fake } = await run(`test.use({ write: "on" });` + chain(CREATE, DISPLAY), new FakeSap(), { retries: 2 });
    expect(tests.map((t) => [t.status, t.attempts.length])).toEqual([["prepared", 1], ["skipped", 0]]);
    expect(tests[1]?.reason).toBe('not run: "creates the order", before it in the chain, is PREPARED (stopped before a write)');
    expect(ok).toBe(false);
    expect(saves(fake)).toBe(0);
    expect(fake.orders.size).toBe(1);
  });

  test("a failure before any write says how to run the chain, not the test alone", async () => {
    const { tests } = await run(chain(`test("reads", async ({ sap }) => { await sap.okcode("/nZA03"); });`, `test("breaks", async ({ sap }) => { await sap.okcode("/nZA03"); throw new Error("no"); });`));
    const context = await readFile(tests[1]?.errorContext as string, "utf8");
    expect(context).toContain("Run its chain again: `sap-ui-automation test a.sap.ts --grep 'order to display'`");
    expect(context).not.toContain("breaks'`");
  });
});

describe("what was sent is reported without what was typed", () => {
  class DraftFiori extends FakeSap {
    constructor() {
      super("fiori");
      this.transaction = "ZA01";
    }
    override view(): string {
      return super.view().replace("Customer =", "API token =");
    }
    override driver(): Driver {
      const d = super.driver();
      const assess = d.assess.bind(d);
      d.assess = async (a, o): Promise<Assessment> => (a.do === "set" ? { risk: "navigate", reason: "set", changesDraft: true } : assess(a, o));
      return d;
    }
  }
  const TYPE = `await sap.set("ctxtZORD-KUNNR", "Hunter2Secret");`;

  for (const [name, end, status] of [["failed", ` throw new Error("no");`, "failed"], ["passed", "", "passed"]] as const)
    test(`a ${name} test that typed a secret into a Fiori draft: the value is in no report`, async () => {
      const dir = await project(`test("types", async ({ sap }) => { ${TYPE}${end} });`, { retries: 1, use: { trace: "off" } });
      const lines: string[] = [];
      const fake = new DraftFiori();
      await testCommand(["--reporter", "list,junit,json,html"], { cwd: dir, surfaces: [fake], print: (l) => lines.push(l) });
      expect(fake.acts.map((a) => a.value)).toEqual(["Hunter2Secret"]);
      const out = join(dir, "sap-results");
      const files = (await readdir(out, { recursive: true, withFileTypes: true })).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
      expect(files.some((f) => f.endsWith("error-context.md"))).toBe(status === "failed");
      for (const text of [lines.join("\n"), ...(await Promise.all(files.map((f) => readFile(f, "utf8"))))]) expect(text).not.toContain("Hunter2Secret");
      const t = JSON.parse(await readFile(join(out, "results.json"), "utf8")).tests[0];
      expect(t.status).toBe(status);
      expect(t.attempts).toHaveLength(1);
      expect(t.attempts[0].wrote).toBe('sap.set("ctxtZORD-KUNNR")');
    });

  test("nor a value SAP was still working on when the test timed out", async () => {
    class Slow extends FakeSap {
      override driver(): Driver {
        const d = super.driver();
        const act = d.act.bind(d);
        d.act = async (a) => {
          if (a.do === "set") await Bun.sleep(700);
          return act(a);
        };
        return d;
      }
    }
    const { tests } = await run(`test("types", async ({ sap }) => { await sap.okcode("/nZA01"); ${TYPE} });`, new Slow(), {}, { timeout: 400 });
    expect(tests[0]?.attempts[0]?.noRetry).toContain('still working on sap.set("ctxtZORD-KUNNR")');
    expect(JSON.stringify(tests)).not.toContain("Hunter2Secret");
  });
});

describe("masking", () => {
  test("SAP_MASK_FIELDS: the chain passes the real value, the reports hide it", async () => {
    process.env.SAP_MASK_FIELDS = "ZORD-KUNNR";
    const dir = await project(
      chain(
        `test("reads the customer", async ({ sap, output }) => { await sap.okcode("/nZA03"); await sap.set("ctxtZORD-VBELN", "5000"); await sap.key(0); output("customer", await sap.field("ZORD-KUNNR").value()); });`,
        `test("creates with it", async ({ sap, input }) => { await sap.okcode("/nZA01"); await sap.set("ctxtZORD-KUNNR", input("customer")); await sap.key(0); throw new Error("customer " + input("customer")); });`,
      ),
    );
    const fake = new FakeSap();
    fake.orders.set("5000", { customer: "77123456", quantity: "2", rush: false });
    const lines: string[] = [];
    await testCommand(["--reporter", "list,junit,json,html"], { cwd: dir, surfaces: [fake], print: (l) => lines.push(l) });
    expect(fake.acts.some((a) => a.value === "77123456")).toBe(true);
    const files = await Promise.all(["junit.xml", "index.html", "results.json", "a-order-to-display-creates-with-it/error-context.md"].map((f) => readFile(join(dir, "sap-results", f), "utf8")));
    for (const text of [lines.join("\n"), ...files]) expect(text).not.toContain("77123456");
    expect(files[2]).toContain(MASKED);
  });
});

describe("the reset before each test", () => {
  const LEAVES = `test("leaves a screen", async ({ sap }) => { await sap.okcode("/nZA01"); await sap.set("ctxtZORD-KUNNR", "2200"); await sap.key(0); throw new Error("broken"); });`;
  const HOME = `test("starts clean", async ({ sap }) => { expect((await sap.screen()).transaction).toBe("SMEN"); expect(await sap.popup()).toBe(undefined); });`;
  /** What was sent besides opening transactions. */
  const sent = (f: FakeSap) => f.acts.map((a: Action) => `${a.do} ${String(a.value ?? a.key ?? a.id)}`);

  test("a broken test does not break the next one", async () => {
    const { statuses, fake } = await run(LEAVES + HOME);
    expect(statuses).toEqual(["failed", "passed"]);
    expect(sent(fake).at(-1)).toBe("okcode /n");
  });

  test("on SAP Easy Access it sends nothing; the trace, the code and the lock hold the test's own actions only", async () => {
    const { fake } = await run(HOME);
    expect(fake.acts).toEqual([]);
    const dirty = new FakeSap();
    dirty.transaction = "ZA01";
    const r = await run(`test("displays", async ({ sap }) => { await sap.okcode("/nZA03"); expect(sap.code()).toEqual(['await sap.okcode("/nZA03");']); });`, dirty, {}, { use: { trace: "always" } });
    expect(r.statuses).toEqual(["passed"]);
    expect(sent(dirty)).toEqual(["okcode /n", "okcode /nZA03"]);
    const trace = parseTest(await readFile(r.tests[0]?.trace as string, "utf8"));
    expect(trace.steps.map((s) => s.code)).toEqual(['await sap.okcode("/nZA03");']);
    expect(trace.start.transaction).toBe("SMEN");
    expect(await readFile(join(r.dir, "a.sap.lock.json"), "utf8")).not.toContain('"/n"');
  });

  for (const [name, popup] of [
    ["a question", { title: "Save?", text: "Save the order?", question: true }],
    ["a popup with only Continue, whose Continue may go on to the save", { title: "Information", text: "The order will be saved" }],
  ] as const)
    test(`${name} is cancelled, never confirmed`, async () => {
      const fake = new FakeSap();
      fake.transaction = "ZA01";
      fake.popups = [popup];
      const { statuses } = await run(HOME, fake);
      expect(statuses).toEqual(["passed"]);
      expect(sent(fake)).toEqual(["key 12", "okcode /n"]);
    });

  test("a popup Cancel does not close fails the test and names it; nothing else is pressed", async () => {
    class Stuck extends FakeSap {
      override driver(): Driver {
        const d = super.driver();
        const act = d.act.bind(d);
        d.act = async (a) => (a.do === "key" && a.key === 12 ? (this.acts.push(a), "key Escape") : act(a));
        return d;
      }
    }
    const fake = new Stuck();
    fake.popups = [{ title: "Information", text: "Consider the subsequent documents" }];
    const { tests } = await run(HOME, fake);
    expect(tests[0]?.status).toBe("failed");
    expect(tests[0]?.error?.message).toContain('Reset before the test: the popup "Information" is still open after Cancel, and the reset confirms none. Close it in SAP, then run the test again.');
    // Key 12 again each round, as SAP may show a popup just like the last: never Continue.
    expect(sent(fake)).toEqual(["key 12", "key 12", "key 12", "key 12", "key 12"]);
    expect(await readFile(tests[0]?.errorContext as string, "utf8")).not.toContain("no session was connected");
  });

  // Review of #308: key 12 taken, and SAP shows the next popup, with the same title (VA02's two Information popups in a
  // row), or one just like it: key 12 again, as before, not the "no Cancel or Close button" failure.
  for (const [name, next] of [
    ["another text", "Order is blocked for delivery"],
    ["the same text", "Consider the subsequent documents"],
  ] as const)
    test(`a second popup with the same title after key 12 (${name}) is cancelled too, and the test runs`, async () => {
      const fake = new FakeSap();
      fake.cancelsOne = true;
      fake.transaction = "ZA03";
      fake.popups = [
        { title: "Information", text: "Consider the subsequent documents" },
        { title: "Information", text: next },
      ];
      const { statuses } = await run(HOME, fake);
      expect(statuses).toEqual(["passed"]);
      expect(sent(fake)).toEqual(["key 12", "key 12", "okcode /n"]);
    });

  // SAP-46/SAP-47 O (live, ECC VA05, 2026-12-21): the ALV "Details" popup has F12 off; SAP GUI refused the reset's key 12.
  test("a popup with F12 off (ALV Details) is closed with its Close window button, and the test runs", async () => {
    const fake = new FakeSap();
    fake.transaction = "ZA03";
    fake.popups = [DETAILS];
    const { statuses } = await run(HOME, fake);
    expect(statuses).toEqual(["passed"]);
    expect(sent(fake)).toEqual(["key 12", "press wnd[1]/tbar[0]/btn[0]", "okcode /n"]);
  });

  test("F12 taken but doing nothing there (a page that does not bind it): the Close window button, and the test runs", async () => {
    const fake = new FakeSap();
    fake.transaction = "ZA03";
    fake.popups = [{ ...DETAILS, f12Off: "silent" }];
    const { statuses } = await run(HOME, fake);
    expect(statuses).toEqual(["passed"]);
    expect(sent(fake)).toEqual(["key 12", "press wnd[1]/tbar[0]/btn[0]", "okcode /n"]);
  });

  test("F12 off and no button that only closes: the test fails naming the popup and its buttons; Continue is never pressed", async () => {
    const fake = new FakeSap();
    fake.popups = [{ ...DETAILS, buttons: { 0: "Continue (Enter)", 71: "Find (Ctrl+F)" } }];
    const { tests } = await run(HOME, fake);
    expect(tests[0]?.status).toBe("failed");
    expect(tests[0]?.error?.message).toContain(
      'Reset before the test: the popup "Details" is still open: key 12 is off there, and it has no Cancel, Close or Close window button (its buttons: Continue, Find). The reset confirms none: close it in SAP, then run the test again.',
    );
    expect(sent(fake)).toEqual(["key 12"]);
  });

  // Review of #308: on a question, a Close or a Cancel in its body can be the answer ("Do you want to close the order?").
  test("F12 off on a question: none of its buttons is pressed, Close and Cancel neither; the test fails naming it", async () => {
    const fake = new FakeSap();
    fake.popups = [{ title: "Close Order", text: "Do you want to close the order?", question: true, answers: ["Close", "Cancel"], f12Off: true }];
    const { tests } = await run(HOME, fake);
    expect(tests[0]?.status).toBe("failed");
    expect(tests[0]?.error?.message).toContain(
      'Reset before the test: the popup "Close Order" is still open: key 12 is off there, and it asks something: none of its buttons is pressed for you (its buttons: Close, Cancel). The reset confirms none: close it in SAP, then run the test again.',
    );
    expect(sent(fake)).toEqual(["key 12"]);
  });

  for (const asks of [true, false])
    test(`/n that does not leave the transaction (${asks ? "it asks, and Cancel stays" : "it does nothing"}) fails the test: the leftover input is never saved (guard)`, async () => {
      class Stays extends FakeSap {
        override driver(): Driver {
          const d = super.driver();
          const act = d.act.bind(d);
          d.act = async (a) => {
            if (a.do !== "okcode" || a.value !== "/n") return act(a);
            this.acts.push(a);
            if (asks) this.popups = [{ title: "Exit", text: "Unsaved data will be lost", question: true }];
            return "okcode /n";
          };
          return d;
        }
      }
      const fake = new Stays();
      Object.assign(fake, { transaction: "ZA01", screen: "200", fields: { "ctxtZORD-KUNNR": "LEFTOVER" } });
      const { tests } = await run(`test("saves", async ({ sap }) => { await sap.key(11); });`, fake);
      expect(tests[0]?.status).toBe("failed");
      expect(tests[0]?.error?.message).toContain(`Reset before the test: /n did not leave ZA01${asks ? ': SAP asked "Exit"' : "."}`);
      expect(sent(fake)).toEqual(asks ? ["okcode /n", "key 12"] : ["okcode /n"]);
      expect(fake.orders.size).toBe(1);
    });

  test("a popup over SAP Easy Access after /n is cancelled, and the test runs", async () => {
    class Greets extends FakeSap {
      override driver(): Driver {
        const d = super.driver();
        const act = d.act.bind(d);
        d.act = async (a) => {
          const note = await act(a);
          if (a.value === "/n") this.popups = [{ title: "Information", text: "System message" }];
          return note;
        };
        return d;
      }
    }
    const fake = new Greets();
    fake.transaction = "ZA01";
    expect((await run(HOME, fake)).statuses).toEqual(["passed"]);
  });

  for (const slow of ["act", "assess"] as const)
    for (const retries of [0, 1])
      test(`a timeout during the reset (${slow} of /n, ${retries} retries): the timed-out run sends nothing of the test (guard)`, async () => {
        let first = true;
        class Slow extends FakeSap {
          override driver(): Driver {
            const d = super.driver();
            const was = { act: d.act.bind(d), assess: d.assess.bind(d) };
            const wait = async (at: string, a: Action) => {
              if (at !== slow || a.value !== "/n" || !first) return;
              first = false;
              await Bun.sleep(700);
            };
            d.act = async (a) => (await wait("act", a), was.act(a));
            d.assess = async (a, o) => (await wait("assess", a), was.assess(a, o));
            return d;
          }
        }
        const fake = new Slow();
        fake.transaction = "ZA03";
        const { tests } = await run(chain(CREATE), fake, { retries }, { timeout: 500 });
        await Bun.sleep(500);
        // In flight in SAP: not retried. Not sent yet: the retry, if any, is the only one that saves.
        const again = slow === "assess" && retries === 1;
        expect(tests[0]?.attempts.length).toBe(again ? 2 : 1);
        expect(tests[0]?.attempts[0]?.status).toBe("failed");
        expect(saves(fake)).toBe(again ? 1 : 0);
        expect(tests[0]?.attempts.at(-1)?.wrote).toBe(again ? "sap.key(11)" : undefined);
      });

  test("a timeout in a beforeEach hook: the test does not start after it", async () => {
    const { tests, fake } = await run(`test.beforeEach(async () => { await new Promise((r) => setTimeout(r, 500)); });` + CREATE, new FakeSap(), {}, { timeout: 200 });
    await Bun.sleep(500);
    expect(tests[0]?.status).toBe("failed");
    expect(fake.acts).toEqual([]);
  });

  test("an action the guard rates a write is not sent, writes on or off: failed, not PREPARED (guard)", async () => {
    class Writes extends FakeSap {
      override driver(): Driver {
        const d = super.driver();
        const assess = d.assess.bind(d);
        d.assess = async (a, o): Promise<Assessment> => (a.do === "key" && a.key === 12 ? { risk: "commit", reason: "key 12: posts" } : assess(a, o));
        return d;
      }
    }
    for (const write of ["on", "off"] as const) {
      const fake = new Writes();
      fake.popups = [{ title: "Post", text: "Post now?", question: true }];
      const { tests } = await run(HOME, fake, {}, { use: { write } });
      expect(tests[0]?.status).toBe("failed");
      expect(tests[0]?.error?.message).toContain("Reset before the test: ");
      expect(tests[0]?.error?.message).toContain("may write");
      expect(fake.acts).toEqual([]);
    }
  });

  test("reset: false leaves the screen as it is, for a test that goes on where the one before ended", async () => {
    const { statuses, fake } = await run(
      chain(`test("opens", async ({ sap }) => { await sap.okcode("/nZA03"); });`, `test("goes on", { use: { reset: false } }, async ({ sap }) => { expect((await sap.screen()).transaction).toBe("ZA03"); });`),
    );
    expect(statuses).toEqual(["passed", "passed"]);
    expect(sent(fake)).toEqual(["okcode /nZA03"]);
  });

  test("Fiori and Web Dynpro have no /n: nothing is sent", async () => {
    for (const surface of ["fiori", "webdynpro"] as const) {
      const fake = new FakeSap(surface);
      fake.transaction = "ZA03";
      const { statuses } = await run(`test("stays", async ({ sap }) => { expect((await sap.screen()).transaction).toBe("ZA03"); });`, fake);
      expect(statuses).toEqual(["passed"]);
      expect(fake.acts).toEqual([]);
    }
  });

  test("a test without sap connects to nothing and resets nothing", async () => {
    const fake = new FakeSap();
    fake.transaction = "ZA01";
    await run(`test("pure", async () => {});`, fake);
    expect(fake.acts).toEqual([]);
  });

  test("a mistyped reset is an error, not off", async () => {
    const dir = await project(HOME, { use: { reset: "off" } });
    await expect(configFor(dir)).rejects.toThrow("use.reset must be true or false");
  });
});

