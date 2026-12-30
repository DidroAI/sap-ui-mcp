/**
 * The test runner (src/runner, `sap-ui-automation test`) on the fake SAP: declaring and running, retries and timeouts,
 * traces, reporters, config and projects, the environment as a ceiling, the sap fixture, lock files, and the turns
 * tests take with the test registry.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { lstat, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseTest } from "../../src/record/format.js";
import { configFor, explainTypeScriptLoad, globToRegExp, resolveConfig } from "../../src/runner/config.js";
import { parseTestArgs, testCommand } from "../../src/runner/cli.js";
import { failedAt, htmlReport, junitReport, listLine, stackPlace } from "../../src/runner/reporters.js";
import { workflowOf, workflowRevisionPath } from "../../src/runner/workflow.js";
import { runTests, type TestResult } from "../../src/runner/run.js";
import { withTestRegistry } from "../../src/runner/turn.js";
import { SessionQueue } from "../../src/core/queue.js";
import { FakeSap } from "../helpers/record-fakes.js";
import type { Driver } from "../../src/core/types.js";
import { FakeSurface } from "../helpers/fakes.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();

const RUNNER = JSON.stringify(resolve(import.meta.dir, "../../src/runner/index.ts"));
const head = `import { expect, test } from ${RUNNER};\n`;

/** A project in a temp dir: files by relative path. */
async function project(files: Record<string, string>): Promise<string> {
  const dir = await tmp("sap-runner-");
  for (const [p, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, p)), { recursive: true });
    await writeFile(join(dir, p), text);
  }
  return dir;
}

/** Runs `sap-ui-automation test` in `dir` on a FakeSap; returns the exit code and what it printed. */
async function cli(dir: string, argv: string[] = [], fake = new FakeSap()) {
  const lines: string[] = [];
  const code = await testCommand(argv, { cwd: dir, surfaces: [fake], print: (l) => lines.push(l) });
  return { code, out: lines.join("\n"), fake };
}

async function run(dir: string, extra: Partial<Parameters<typeof runTests>[0]> = {}) {
  return runTests({ config: await configFor(dir), surfaces: [new FakeSap()], ...extra });
}

const DISPLAY = `
test("displays order 5000", async ({ sap }) => {
  await sap.okcode("/nZA03");
  await sap.set("ctxtZORD-VBELN", "5000");
  await sap.key(0);
  await expect(sap.field("ZORD-KUNNR")).toHaveValue("2200");
});
`;

describe("declaring and running", () => {
  test("pass, fail, skip and describe; the list reporter", async () => {
    const dir = await project({
      "sap.config.json": JSON.stringify({ expectTimeout: 200 }),
      "orders.sap.ts":
        head +
        DISPLAY +
        `
test.describe("unknown orders", () => {
  test("shows an error", async ({ sap }) => {
    await sap.okcode("/nZA03");
    await sap.set("ctxtZORD-VBELN", "9999");
    await sap.key(0);
    await expect(sap.status()).toBeSuccess();
  });
  test.skip("not yet", async () => {});
  test("skips itself", async () => { test.skip(true, "later"); throw new Error("not reached"); });
});
`,
    });
    const { code, out } = await cli(dir);
    expect(code).toBe(1);
    expect(out).toContain("  ✓ orders.sap.ts › displays order 5000 (");
    expect(out).toContain("  ✘ orders.sap.ts › unknown orders › shows an error (");
    expect(out).toContain("  - orders.sap.ts › unknown orders › not yet");
    expect(out).toContain("  - orders.sap.ts › unknown orders › skips itself");
    expect(out).toContain("  1) orders.sap.ts › unknown orders › shows an error");
    expect(out).toContain('the status bar is E: "Order 9999 does not exist"');
    expect(out).toMatch(/at orders\.sap\.ts:\d+:\d+/);
    expect(out).toMatch(/trace: .*unknown-orders-shows-an-error\.saptest\.json/);
    expect(out).toMatch(/1 passed, 1 failed, 2 skipped/);
  });

  test("a project reached through a symlink: the failure is at its file, not a ../.. path", async () => {
    // macOS's temp dir is behind one (/var -> /private/var): the stack can name the real path, rootDir the linked one.
    const dir = await project({
      "real/proj/orders.sap.ts": `${head}test("fails", async ({ sap }) => {\n  await sap.okcode("/nZA03");\n  throw new Error("boom");\n});\n`,
    });
    try {
      await symlink(join(dir, "real"), join(dir, "link"), process.platform === "win32" ? "junction" : "dir");
    } catch {
      return; // cannot make the link here
    }
    const { code, out } = await cli(join(dir, "link", "proj"));
    expect(code).toBe(1);
    expect(out).toMatch(/\n {5}at orders\.sap\.ts:4:\d+\n/);
  });

  test("the CLI and SDK run the current workflow revision with exact string inputs", async () => {
    const script = (name: string) => `// @sap-workflow ${JSON.stringify({ description: "Look up an order", inputs: { [name]: "Order identifier" }, verifies: "Requested identifier" })}
${head}test("${name}", async ({ input }) => {
  if (input("${name}") !== "0005=x") throw new Error("wrong input");
});`;
    const dir = await project({ "orders.sap.ts": script("id") });
    const args = ["orders", "--var", "id=0005=x"];
    expect((await cli(dir, args)).code).toBe(0);
    expect((await cli(dir)).out).toContain('Missing required workflow input "id"');
    expect((await cli(dir, [...args, "--var", "extra=x"])).out).toContain('Unknown workflow input "extra"');

    await writeFile(join(dir, "orders.sap.ts"), script("order"));
    const edited = await run(dir, { inputs: { order: "0005=x" } });
    expect(edited.tests.map(t => [t.title, t.status])).toEqual([["order", "passed"]]);
    expect((await cli(dir, args)).out).toContain('Missing required workflow input "order"');
    await writeFile(join(dir, "orders.sap.ts"), script("id"));
    expect((await cli(dir, args)).code).toBe(0);
  });

  test("workflow metadata stays within one JavaScript comment on CRLF files", () => {
    const header = '// @sap-workflow {"description":"Read an order","inputs":{},"verifies":"Order screen"}';
    expect(workflowOf(header + "\r\n" + head)?.verifies).toBe("Order screen");
    for (const separator of ["\u2028", "\u2029", "\r"]) {
      expect(() => workflowOf(header.replace("an order", separator + "an order"))).toThrow("one line");
    }
  });

  test("revision sidecars fit long local filenames and remain distinct", () => {
    const name = "é".repeat(112);
    const left = workflowRevisionPath(name + "a.sap.ts", "source");
    const right = workflowRevisionPath(name + "b.sap.ts", "source");
    expect(left).not.toBe(right);
    expect(Buffer.byteLength(basename(left) + "-" + "a".repeat(64) + ".actions.json")).toBeLessThanOrEqual(255);
  });

  test("only runs the tests marked only", async () => {
    const dir = await project({
      "a.sap.ts": `${head}test("one", async () => {});\ntest.only("two", async () => {});\ntest.describe.only("group", () => { test("three", async () => {}); });`,
    });
    const r = await run(dir);
    expect(r.tests.map((t) => t.title)).toEqual(["two", "group › three"]);
  });

  test("beforeEach and afterEach get the fixtures; the session is let go after each test", async () => {
    const dir = await project({
      "a.sap.ts": `${head}
const seen = (globalThis as any).seen = [] as string[];
test.beforeEach(async ({ sap, info }) => { seen.push("before " + info.title); await sap.okcode("/nZA03"); });
test.afterEach(async ({ sap, info }) => { seen.push("after " + info.title + " " + info.retry); });
test("uses the fixture", async ({ sap, info }) => {
  seen.push("test " + sap.info.transaction + " " + info.file.endsWith("a.sap.ts"));
  (globalThis as any).sap = sap;
  throw new Error("boom");
});`,
    });
    const r = await run(dir);
    expect(r.tests[0]?.status).toBe("failed");
    expect((globalThis as { seen?: string[] }).seen).toEqual(["before uses the fixture", "test ZA03 true", "after uses the fixture 0"]);
    // Closed: the registry holds no driver any more.
    const sap = (globalThis as { sap?: { registry: { drivers: Map<string, unknown> } } }).sap;
    expect(sap?.registry.drivers.size).toBe(0);
  });

  test("a file that cannot load is a failure of its own", async () => {
    const dir = await project({ "bad.sap.ts": `${head}throw new Error("syntax of a kind");` });
    const r = await run(dir);
    expect(r.tests[0]?.title).toBe("loading bad.sap.ts");
    expect(r.tests[0]?.error?.message).toContain("syntax of a kind");
    expect(r.ok).toBe(false);
  });

  test("grep and file filters", async () => {
    const dir = await project({
      "a.sap.ts": `${head}test("alpha", async () => {});\ntest("beta", async () => {});`,
      "sub/b.sap.ts": `${head}test("gamma", async () => {});`,
      "c.test.ts": `${head}test("not a sap test", async () => {});`,
    });
    expect((await run(dir)).tests.map((t) => t.title)).toEqual(["alpha", "beta", "gamma"]);
    expect((await run(dir, { grep: /alp|gam/ })).tests.map((t) => t.title)).toEqual(["alpha", "gamma"]);
    expect((await run(dir, { filters: ["sub/"] })).tests.map((t) => t.title)).toEqual(["gamma"]);
  });
});

describe("retries and timeouts", () => {
  test("a test that passes on a retry is flaky; each run has its own trace", async () => {
    const dir = await project({
      "sap.config.json": JSON.stringify({ use: { trace: "always" } }),
      "a.sap.ts": `${head}
let n = 0;
test("flaky one", async ({ sap, info }) => {
  await sap.okcode("/nZA03");
  if (n++ === 0) throw new Error("first time fails");
});
test("always fails", async () => { throw new Error("no"); });`,
    });
    const r = await run(dir, { retries: 2 });
    const [flaky, failed] = r.tests;
    expect(flaky?.status).toBe("flaky");
    expect(flaky?.attempts.map((a) => a.status)).toEqual(["failed", "passed"]);
    expect(flaky?.attempts[0]?.trace).toMatch(/a-flaky-one[\\/]/);
    expect(flaky?.attempts[1]?.trace).toMatch(/a-flaky-one-retry1[\\/]/);
    expect(failed?.status).toBe("failed");
    expect(failed?.attempts.length).toBe(3);
    expect(r.ok).toBe(false);
    expect(listLine(flaky as never)).toContain("flaky, passed on retry 1");
  });

  test("a test past its timeout fails and says the SAP action was not aborted", async () => {
    const dir = await project({
      "sap.config.json": JSON.stringify({ timeout: 150 }),
      "a.sap.ts": `${head}
test("hangs", async () => { await new Promise((r) => setTimeout(r, 1000)); });
test("own timeout", { timeout: 2000 }, async () => { await new Promise((r) => setTimeout(r, 300)); });
test("sets its timeout", async () => { test.setTimeout(2000); await new Promise((r) => setTimeout(r, 300)); });`,
    });
    const r = await run(dir);
    expect(r.tests.map((t) => t.status)).toEqual(["failed", "passed", "passed"]);
    expect(r.tests[0]?.error?.message).toMatch(/Test timeout of 150 ms exceeded\. The SAP action in progress cannot be aborted/);
    expect(r.tests[0]?.ms).toBeLessThan(900);
  });
});

describe("a run that may have written is not run again (SAP-41, 2026-12-06)", () => {
  const SAVE = `await sap.okcode("/nZA01"); await sap.set("ctxtZORD-KUNNR", "2200"); await sap.key(0); await sap.key(11);`;

  test("a test that saves and then fails is not retried, and says why", async () => {
    const dir = await project({ "a.sap.ts": `${head}test("saves then fails", async ({ sap }) => { ${SAVE} throw new Error("check after save failed"); });` });
    const fake = new FakeSap();
    const before = fake.orders.size;
    const r = await runTests({ config: await configFor(dir), surfaces: [fake], retries: 2 });
    const t = r.tests[0];
    expect(t?.status).toBe("failed");
    expect(t?.attempts.length).toBe(1);
    // One order, not three.
    expect(fake.orders.size).toBe(before + 1);
    expect(t?.attempts[0]?.noRetry).toContain("sap.key(11)");
    expect(t?.error?.message).toContain("check after save failed");
    expect(t?.error?.message).toContain("Not retried: it sent sap.key(11), which may have written to SAP");
    expect(t?.error?.message).toContain("a retry could save it twice");
  });

  test("a save in an afterEach hook counts too", async () => {
    const dir = await project({ "a.sap.ts": `${head}test.afterEach(async ({ sap }) => { ${SAVE} });\ntest("fails", async ({ sap }) => { await sap.okcode("/nZA03"); throw new Error("no"); });` });
    const fake = new FakeSap();
    const before = fake.orders.size;
    const r = await runTests({ config: await configFor(dir), surfaces: [fake], retries: 2 });
    expect(r.tests[0]?.attempts.length).toBe(1);
    expect(fake.orders.size).toBe(before + 1);
  });

  test("a test that only reads and navigates is retried as before", async () => {
    const dir = await project({ "a.sap.ts": `${head}test("navigates then fails", async ({ sap }) => { await sap.okcode("/nZA03"); throw new Error("no"); });` });
    const r = await run(dir, { retries: 2 });
    expect(r.tests[0]?.attempts.length).toBe(3);
    expect(r.tests[0]?.attempts.every((a) => a.noRetry === undefined)).toBe(true);
    expect(r.tests[0]?.error?.message).not.toContain("Not retried");
  });

  test("a save the guard refused never reached SAP: the test is PREPARED, not retried (a retry stops at the same write)", async () => {
    const dir = await project({ "a.sap.ts": `${head}test("refused", { use: { write: "off" } }, async ({ sap }) => { ${SAVE} });` });
    const fake = new FakeSap();
    const before = fake.orders.size;
    const r = await runTests({ config: await configFor(dir), surfaces: [fake], retries: 1 });
    expect(r.tests[0]?.status).toBe("prepared");
    expect(r.tests[0]?.attempts.length).toBe(1);
    expect(fake.orders.size).toBe(before);
  });

  test("without retries nothing changes: one run, no note", async () => {
    const dir = await project({ "a.sap.ts": `${head}test("saves then fails", async ({ sap }) => { ${SAVE} throw new Error("no"); });` });
    const r = await run(dir);
    expect(r.tests[0]?.attempts.length).toBe(1);
    expect(r.tests[0]?.error?.message).toBe("no");
  });

  test("a test that timed out while SAP was working on an action is not retried", async () => {
    class SlowSap extends FakeSap {
      override async open(): Promise<Driver> {
        const d = await super.open();
        const act = d.act.bind(d);
        d.act = async (a) => {
          if (a.do === "okcode" && a.value === "/nZA03") await new Promise((r) => setTimeout(r, 3000));
          return act(a);
        };
        return d;
      }
    }
    const dir = await project({
      // Long enough that the action is sent before it ends, on a slow machine too.
      "sap.config.json": JSON.stringify({ timeout: 1500 }),
      "a.sap.ts": `${head}test("slow", async ({ sap }) => { await sap.okcode("/nZA03"); });`,
    });
    const r = await runTests({ config: await configFor(dir), surfaces: [new SlowSap()], retries: 2 });
    const t = r.tests[0];
    expect(t?.status).toBe("failed");
    expect(t?.attempts.length).toBe(1);
    expect(t?.error?.message).toContain("Test timeout of 1500 ms exceeded");
    expect(t?.error?.message).toContain('Not retried: it timed out while SAP was still working on sap.okcode("/nZA03"), which may still finish.');
  });
});

describe("traces", () => {
  test("with trace always, every test leaves a .saptest.json trace named after the test", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ use: { trace: "always" } }), "orders.sap.ts": head + DISPLAY });
    const r = await run(dir);
    const trace = r.tests[0]?.trace as string;
    expect(trace).toBe(join(dir, "sap-results", "orders-displays-order-5000", "displays-order-5000.saptest.json"));
    const t = parseTest(await readFile(trace, "utf8"));
    expect(t.name).toBe("displays order 5000");
    expect(t.steps.map((s) => s.code)).toEqual(['await sap.okcode("/nZA03");', 'await sap.set("ctxtZORD-VBELN", "5000");', "await sap.key(0);"]);
  });

  test("by default only a failed run keeps its trace; a passing one leaves no folder", async () => {
    const dir = await project({ "orders.sap.ts": `${head}${DISPLAY}test("fails", async ({ sap }) => { await sap.okcode("/nZA03"); throw new Error("no"); });` });
    const r = await run(dir);
    const [passed, failed] = r.tests;
    expect(passed?.status).toBe("passed");
    expect(passed?.trace).toBeUndefined();
    expect(existsSync(join(dir, "sap-results", "orders-displays-order-5000"))).toBe(false);
    expect(failed?.trace).toBe(join(dir, "sap-results", "orders-fails", "fails.saptest.json"));
    expect(existsSync(failed?.trace as string)).toBe(true);
  });

  test("--trace always keeps a passing run's trace, over the config", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ use: { trace: "off" } }), "orders.sap.ts": head + DISPLAY });
    const { code } = await cli(dir, ["--trace", "always"]);
    expect(code).toBe(0);
    expect(existsSync(join(dir, "sap-results", "orders-displays-order-5000", "displays-order-5000.saptest.json"))).toBe(true);
    expect(() => parseTestArgs(["--trace", "on"])).toThrow("--trace takes always, on-failure, off");
  });

  test("trace off keeps none, a failure included; an unknown mode is refused", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ use: { trace: "off" } }), "orders.sap.ts": `${head}test("fails", async ({ sap }) => { await sap.okcode("/nZA03"); throw new Error("no"); });` });
    const r = await run(dir);
    expect(r.tests[0]?.status).toBe("failed");
    expect(r.tests[0]?.trace).toBeUndefined();
    // Only its error-context.md, which needs no trace.
    expect(readdirSync(join(dir, "sap-results", "orders-fails"))).toEqual(["error-context.md"]);
    expect(() => resolveConfig({ use: { trace: "sometimes" as never } }, "/r")).toThrow('use.trace must be always, on-failure, off, not "sometimes".');
  });
});

describe("the place of a failure in its stack line", () => {
  test("with and without parentheses, with and without file://", () => {
    expect(stackPlace("    at <anonymous> (/tmp/x/o.sap.ts:5:60)")).toBe("/tmp/x/o.sap.ts:5:60");
    expect(stackPlace("    at async fn (file:///tmp/x/o.sap.ts:5:60)")).toBe("/tmp/x/o.sap.ts:5:60");
    expect(stackPlace("    at /tmp/x/o.sap.ts:5:60")).toBe("/tmp/x/o.sap.ts:5:60");
    expect(stackPlace("    at fn (native)")).toBeUndefined();
  });
  // SAP-46 L: Node names a test file by its URL. On Windows "file:///C:/work/tests/va03.sap.ts" read as a path is
  // "/C:/work/...", printed as "..\..\..\C:\work\tests\va03.sap.ts:8:3".
  const failed = (file: string, ...frames: string[]) => ({ file, error: { message: "no", stack: ["Error: no", ...frames.map((f) => `    at ${f}`)].join("\n") } }) as unknown as TestResult;
  test("Windows: a file URL is the file, relative to the project; on another drive, the whole path", () => {
    const root = "C:\\work\\tests";
    const at = (file: string, frame: string, rootDir = root) => failedAt(failed(file, "fn (file:///C:/work/tests/helpers.ts:1:1)", frame), rootDir, true);
    expect(at("va03.sap.ts", "file:///C:/work/tests/va03.sap.ts:8:3")).toBe("va03.sap.ts:8:3");
    expect(at("va03.sap.ts", "async <anonymous> (file:///c:/work/tests/va03.sap.ts:8:3)")).toBe("va03.sap.ts:8:3");
    expect(at("sales/va03.sap.ts", "file:///C:/work/tests/sales/va03.sap.ts:8:3")).toBe("sales\\va03.sap.ts:8:3");
    expect(at("my tests/va03.sap.ts", "file:///C:/work/tests/my%20tests/va03.sap.ts?sap-revision=1a2b:8:3")).toBe("my tests\\va03.sap.ts:8:3");
    expect(at("D:/tests/va03.sap.ts", "file:///D:/tests/va03.sap.ts:8:3")).toBe("D:\\tests\\va03.sap.ts:8:3");
    expect(at("va03.sap.ts", "file://server/share/t/va03.sap.ts:8:3", "\\\\server\\share\\t")).toBe("va03.sap.ts:8:3");
    // Bun names it by its path.
    expect(at("va03.sap.ts", "<anonymous> (C:\\work\\tests\\va03.sap.ts:8:3)")).toBe("va03.sap.ts:8:3");
    expect(at("va03.sap.ts", "file:///C:/work/tests/other.sap.ts:8:3")).toBeUndefined();
  });
  test("this system: the URL Node gives a test file in a folder with a space", async () => {
    const root = await tmp("sap-runner-place-");
    const file = join(root, "my tests", "va03.sap.ts");
    expect(failedAt(failed("my tests/va03.sap.ts", `<anonymous> (${pathToFileURL(file).href}:8:3)`), root)).toBe(`${join("my tests", "va03.sap.ts")}:8:3`);
    expect(failedAt(failed("my tests/va03.sap.ts", `<anonymous> (${file}:8:3)`), root)).toBe(`${join("my tests", "va03.sap.ts")}:8:3`);
  });
  test("a long line that names no place is read in linear time", () => {
    const t0 = performance.now();
    expect(stackPlace(`at ${"'".repeat(100_000)}`)).toBeUndefined();
    expect(stackPlace(`at ${":9".repeat(50_000)}x`)).toBeUndefined();
    expect(performance.now() - t0).toBeLessThan(100);
  });
});

describe("reporters", () => {
  const files = {
    "sap.config.ts": `import { defineConfig } from ${RUNNER};
export default defineConfig({
  expectTimeout: 100,
  use: { trace: "always" },
  reporter: ["list", ["junit", { outputFile: "out/junit.xml" }], "json", "html"],
});`,
    "orders.sap.ts":
      head +
      DISPLAY +
      `test("fails <here>", async ({ sap }) => { await sap.okcode("/nZA03"); await expect(sap).toHaveTransaction("VA03"); });
test.skip("skipped", async () => {});`,
  };

  test("junit, json and html write their files", async () => {
    const dir = await project(files);
    const { code, out } = await cli(dir);
    expect(code).toBe(1);
    expect(out).toContain(`report: ${join(dir, "out/junit.xml")}`);

    const xml = await readFile(join(dir, "out/junit.xml"), "utf8");
    expect(xml).toContain('<testsuites name="sap-ui-automation test" tests="3" failures="1" skipped="1"');
    expect(xml).toContain('<testsuite name="orders.sap.ts" tests="3" failures="1" errors="0" skipped="1"');
    expect(xml).toContain('<testcase name="fails &lt;here&gt;" classname="orders.sap.ts"');
    expect(xml).toContain("<failure message=");
    expect(xml).toContain('<testcase name="skipped" classname="orders.sap.ts" time="0.000"><skipped/></testcase>');

    const json = JSON.parse(await readFile(join(dir, "sap-results/results.json"), "utf8"));
    expect(json.stats).toEqual({ passed: 1, failed: 1, flaky: 0, skipped: 1, prepared: 0 });
    expect(json.tests.map((t: { status: string }) => t.status)).toEqual(["passed", "failed", "skipped"]);
    expect(json.tests[1].error.message).toContain("toHaveTransaction");
    expect(json.config).toBe(join(dir, "sap.config.ts"));

    const html = await readFile(join(dir, "sap-results/index.html"), "utf8");
    expect(html).toContain("1 passed · 1 failed · 0 flaky · 1 skipped");
    expect(html).toContain("fails &lt;here&gt;");
    // Each trace gets its page from the trace viewer, and the report links it.
    expect(html).toContain('<a href="orders-displays-order-5000/displays-order-5000.saptest.html">trace</a>');
    expect(await readFile(join(dir, "sap-results/orders-displays-order-5000/displays-order-5000.saptest.html"), "utf8")).toContain("<!doctype html>");
  });

  test("a report replaces a link at its path, never writes through it", async () => {
    const dir = await project(files);
    const victim = join(dir, "victim.txt");
    await writeFile(victim, "keep");
    await mkdir(join(dir, "out"), { recursive: true });
    await symlink(victim, join(dir, "out/junit.xml"));
    await cli(dir);
    expect(await readFile(victim, "utf8")).toBe("keep");
    expect((await lstat(join(dir, "out/junit.xml"))).isFile()).toBe(true);
  });

  test("html links each trace's page made by the trace hook", async () => {
    const dir = await project(files);
    const made: string[] = [];
    await testCommand(["--reporter", "html"], {
      cwd: dir,
      surfaces: [new FakeSap()],
      print: () => {},
      traceHtml: async (p) => {
        made.push(p);
        const out = p.replace(/\.json$/, ".html");
        await writeFile(out, "<html></html>");
        return out;
      },
    });
    expect(made.length).toBe(2);
    const html = await readFile(join(dir, "sap-results/index.html"), "utf8");
    expect(html).toContain('<a href="orders-displays-order-5000/displays-order-5000.saptest.html">trace</a>');
    expect(existsSync(join(dir, "out/junit.xml"))).toBe(false);
  });

  test("the html page escapes and the junit marks flaky tests passed", () => {
    const config = resolveConfig({}, "/r");
    const run = {
      config,
      startedAt: "now",
      ms: 5,
      ok: true,
      stats: { passed: 0, failed: 0, flaky: 1, skipped: 0, prepared: 0 },
      tests: [{ title: "<b>", titlePath: ["<b>"], file: "a.sap.ts", project: "s4", status: "flaky" as const, ms: 5, attempts: [{ status: "failed" as const, ms: 2, error: { message: "first" } }, { status: "passed" as const, ms: 3 }] }],
    };
    expect(htmlReport(run, "/r/sap-results/index.html", new Map())).toContain("&lt;b&gt;");
    // No script, no request: test titles and errors come from SAP screens.
    expect(htmlReport(run, "/r/sap-results/index.html", new Map())).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`);
    expect(junitReport(run)).toContain('<testcase name="[s4] › &lt;b&gt;" classname="a.sap.ts" time="0.005"><system-out>flaky: passed on retry 1; first error: first</system-out></testcase>');
  });
});

describe("config", () => {
  test("found by walking up; testDir and outputDir relative to it", async () => {
    const dir = await project({
      "sap.config.mjs": `export default { testDir: "tests", outputDir: "results", retries: 3, use: { system: "ABA", trace: "always" } };`,
      "tests/deep/a.sap.ts": `${head}test("x", async ({ sap }) => { void sap; });`,
    });
    const c = await configFor(join(dir, "tests/deep"));
    expect(c.file).toBe(join(dir, "sap.config.mjs"));
    expect(c.testDir).toBe(join(dir, "tests"));
    expect(c.outputDir).toBe(join(dir, "results"));
    expect(c.retries).toBe(3);
    const r = await runTests({ config: c, surfaces: [new FakeSap()], retries: 0 });
    expect(r.tests[0]?.trace?.startsWith(join(dir, "results/"))).toBe(true);
  });

  test("--config names one; defaults without any", async () => {
    const dir = await project({ "conf/my.json": JSON.stringify({ timeout: 5 }) });
    expect((await configFor(dir, "conf/my.json")).timeout).toBe(5);
    const none = await configFor(dir);
    expect(none.file).toBeUndefined();
    expect(none.timeout).toBe(60_000);
    expect(none.outputDir).toBe(join(dir, "sap-results"));
  });

  test("workers other than 1 is refused, with why", () => {
    expect(() => resolveConfig({ workers: 2 as 1 }, "/r")).toThrow(/one SAP session cannot be driven by two tests at once/);
  });

  test("globs", () => {
    const m = globToRegExp("**/*.sap.{ts,js,mjs}");
    expect(["a.sap.ts", "x/y/a.sap.mjs"].every((p) => m.test(p))).toBe(true);
    expect(m.test("a.ts")).toBe(false);
    expect(globToRegExp("e2e/*.sap.ts").test("e2e/sub/a.sap.ts")).toBe(false);
    // An unclosed "{" is a plain character (it used to loop forever).
    expect(globToRegExp("a{b*.ts").test("a{bc.ts")).toBe(true);
    expect(globToRegExp("a{b*.ts").test("abc.ts")).toBe(false);
    // Wildcards inside braces are wildcards (they used to throw a SyntaxError).
    const w = globToRegExp("e2e/{*.sap.ts,**/*.sap.js}");
    expect(["e2e/a.sap.ts", "e2e/a.sap.js", "e2e/x/y/a.sap.js"].every((p) => w.test(p))).toBe(true);
    expect(w.test("e2e/x/a.sap.ts")).toBe(false);
    expect(globToRegExp("{a.b,c?}").test("aXb")).toBe(false);
    // Nested braces: the commas of the outer braces only.
    const n = globToRegExp("x.{ts,{js,mjs}}");
    expect(["x.ts", "x.js", "x.mjs"].every((p) => n.test(p))).toBe(true);
    expect(n.test("x.{js")).toBe(false);
    expect(globToRegExp("x{a{b}").test("x{ab")).toBe(true);
  });

  test("args", () => {
    const a = parseTestArgs(["orders", "--project=s4,ecc", "--reporter", "list,junit", "--grep", "save", "--retries", "2", "--list"]);
    expect(a).toEqual({ filters: ["orders"], projects: ["s4", "ecc"], reporters: ["list", "junit"], grep: /save/, retries: 2, list: true, updateLocks: false });
    expect(parseTestArgs(["--update-locks"]).updateLocks).toBe(true);
    expect(parseTestArgs(["--var", "order=0005", "--var=text=a=b"]).inputs).toEqual({ order: "0005", text: "a=b" });
    expect(() => parseTestArgs(["--var", "order"])).toThrow("name=value");
    expect(() => parseTestArgs(["--workers", "2"])).toThrow(/Unknown option --workers/);
  });
});

describe("a Node that cannot load TypeScript (22.0-22.5; 22.6-22.12 inside the server)", () => {
  // What such a Node throws on importing a .ts file; a module that throws it stands in for one.
  const NODE_ERROR = `const e = new Error('Unknown file extension ".ts" for /p/helper.ts'); e.code = "ERR_UNKNOWN_FILE_EXTENSION"; throw e;`;

  test("says to use Node 22.18 or later, keeping Node's own words and error", () => {
    const e = Object.assign(new Error('Unknown file extension ".ts" for /p/a.sap.ts'), { code: "ERR_UNKNOWN_FILE_EXTENSION" });
    const out = explainTypeScriptLoad(e, "22.5.1") as Error;
    expect(out.message).toBe('Unknown file extension ".ts" for /p/a.sap.ts: Node 22.5.1 cannot load TypeScript here. Use Node 22.18 or later, which loads it without a flag, or write the file as .js or .mjs.');
    expect(out.cause).toBe(e);
    const mts = Object.assign(new Error('Unknown file extension ".mts" for /p/a.mts'), { code: "ERR_UNKNOWN_FILE_EXTENSION" });
    expect((explainTypeScriptLoad(mts, "22.5.1") as Error).message).toContain("Node 22.18 or later");
  });

  test("other errors come back as they are", () => {
    const css = Object.assign(new Error('Unknown file extension ".css" for /p/a.css'), { code: "ERR_UNKNOWN_FILE_EXTENSION" });
    const plain = new Error('Unknown file extension ".ts"');
    for (const e of [css, plain, "text", null, undefined]) expect(explainTypeScriptLoad(e, "22.5.1")).toBe(e);
  });

  test("a test file that cannot load says it", async () => {
    const dir = await project({ "sap-tests/a.sap.mjs": NODE_ERROR, "sap-tests/b.sap.mjs": `throw new Error("broken");` });
    const { code, out } = await cli(dir, ["--list"]);
    expect(code).toBe(1);
    expect(out).toContain(`cannot load ${join(dir, "sap-tests/a.sap.mjs")}: Unknown file extension ".ts" for /p/helper.ts: Node ${process.versions.node} cannot load TypeScript here. Use Node 22.18 or later`);
    expect(out).toContain(`cannot load ${join(dir, "sap-tests/b.sap.mjs")}: broken\n`);
  });

  test("a config that cannot load says it", async () => {
    const dir = await project({ "sap.config.mjs": NODE_ERROR });
    await expect(configFor(dir)).rejects.toThrow(`Node ${process.versions.node} cannot load TypeScript here. Use Node 22.18 or later`);
  });
});

describe("projects", () => {
  const files = {
    "sap.config.json": JSON.stringify({
      use: { surface: "webgui" },
      projects: [
        { name: "ecc", use: { system: "ABA" } },
        { name: "s4", use: { system: "S4H" } },
      ],
    }),
    "a.sap.ts": `${head}test("system", async ({ sap, info }) => { expect(info.project).toBe(sap.info.system === "ABA" ? "ecc" : "s4"); });`,
  };

  test("every project runs by default; --project picks", async () => {
    const dir = await project(files);
    const all = await cli(dir);
    // The fake is system ABA only: the s4 project finds no session.
    expect(all.out).toContain("  ✓ [ecc] › a.sap.ts › system");
    expect(all.out).toContain("  ✘ [s4] › a.sap.ts › system");
    expect(all.out).toContain("No open SAP session with surface webgui, system S4H");
    const ecc = await cli(dir, ["--project", "ecc"]);
    expect(ecc.code).toBe(0);
    expect(ecc.out).not.toContain("[s4]");
    await expect(cli(dir, ["--project", "bw"])).rejects.toThrow(/No project bw\. Projects: ecc, s4/);
  });

  test("--session runs every test on that session, over the config's (SAP-45: two tabs open, the runner took the first)", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ use: { reset: false } }), "a.sap.ts": `${head}test("system", async ({ sap }) => { expect(sap.info.system).toBe("S4H"); });` });
    // Two Web GUI tabs of one browser: the first is ABA's.
    const web = new FakeSurface("webgui");
    web.add({ id: "chrome:1", system: "ABA", client: "800", transaction: "SMEN" });
    web.add({ id: "chrome:2", system: "S4H", client: "100", transaction: "SMEN" });
    const lines: string[] = [];
    const run = (argv: string[]) => testCommand(argv, { cwd: dir, surfaces: [web], print: (l) => lines.push(l) });
    expect(await run([])).toBe(1);
    expect(lines.join("\n")).toContain('expect("ABA").toBe("S4H") failed');
    lines.length = 0;
    expect(await run(["--session", "chrome:2"])).toBe(0);
    expect(lines.join("\n")).toContain("1 passed");
    expect(await run(["--session=2", "--trace", "off"])).toBe(0);
    expect(parseTestArgs(["--session", "chrome:2"]).session).toBe("chrome:2");
  });

  test("--list lists without running", async () => {
    const dir = await project(files);
    const { code, out, fake } = await cli(dir, ["--list"]);
    expect(code).toBe(0);
    expect(out).toBe("  [ecc] › a.sap.ts › system\n  [s4] › a.sap.ts › system\nTotal: 2 tests");
    expect(fake.acts.length).toBe(0);
  });

  test("--list takes the files a run takes: a filter as a regular expression, on the path from the config", async () => {
    const dir = await project({ "a.sap.ts": `${head}test("one", async () => {});`, "b.sap.ts": `${head}test("two", async () => {});` });
    const listed = await cli(dir, ["--list", "^b\\."]);
    expect(listed.out).toBe("  b.sap.ts › two\nTotal: 1 test");
    // Not the folders above the config: every path there has them.
    expect((await cli(dir, ["--list", basename(dir)])).out).toBe("Total: 0 tests");
  });

  test("test.use and per-test use override the project", async () => {
    const dir = await project({
      "sap.config.json": JSON.stringify({ projects: [{ name: "p", use: { system: "S4H" } }] }),
      "a.sap.ts": `${head}test.use({ system: "ABA" });\ntest("blocked here", { use: { blockTcodes: ["ZA03"] } }, async ({ sap }) => { await sap.okcode("/nZA03"); });\ntest("free", async ({ sap }) => { await sap.okcode("/nZA03"); });`,
    });
    const r = await run(dir);
    expect(r.tests.map((t) => t.status)).toEqual(["failed", "passed"]);
    expect(r.tests[0]?.error?.message).toMatch(/blocked/);
  });
});

describe("what test.use may set (review, 2026-11-24)", () => {
  test("write, allowLogoff and env from a test do not undo the clamp: under a clamp of off a save is still refused", async () => {
    const dir = await project({
      "a.sap.ts": `${head}test.use({ write: "on", allowLogoff: true, env: { SAP_WRITE: "on" } } as never);\ntest("saves", async ({ sap }) => { await sap.okcode("/nZA03"); await sap.key(11); });`,
    });
    const fake = new FakeSap();
    const r = await runTests({ config: await configFor(dir), surfaces: [fake], clamp: { write: "off" } });
    expect(r.tests.map((t) => t.status)).toEqual(["prepared"]);
    expect(r.ok).toBe(false);
    expect(r.tests[0]?.error?.message).toContain("writes are off");
    expect(fake.acts.some((a) => a.do === "key" && a.key === 11)).toBe(false);
  });
  test("by default (SAP_WRITE unset: on) a test's save runs; write: off refuses it", async () => {
    const saved = process.env.SAP_WRITE;
    delete process.env.SAP_WRITE;
    try {
      const dir = await project({
        // The save first: after a PREPARED test no other test is run on its session.
        "a.sap.ts": `${head}test("saves", async ({ sap }) => { await sap.okcode("/nZA01"); await sap.set("ctxtZORD-KUNNR", "2200"); await sap.key(0); await sap.key(11); });\ntest("refused", { use: { write: "off" } }, async ({ sap }) => { await sap.okcode("/nZA01"); await sap.set("ctxtZORD-KUNNR", "2200"); await sap.key(0); await sap.key(11); });`,
      });
      const fake = new FakeSap();
      const r = await runTests({ config: await configFor(dir), surfaces: [fake] });
      expect(r.tests.map((t) => t.status)).toEqual(["passed", "prepared"]);
      expect(r.tests[1]?.error?.message).toContain("writes are off");
      expect(fake.orders.size).toBe(2);
    } finally {
      if (saved === undefined) delete process.env.SAP_WRITE;
      else process.env.SAP_WRITE = saved;
    }
  });
});

describe("the environment is a ceiling for the test command (2026-12-05)", () => {
  async function withEnv<T>(vars: Record<string, string>, f: () => Promise<T>): Promise<T> {
    const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    Object.assign(process.env, vars);
    try {
      return await f();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }

  test("SAP_WRITE=off: a test's write: on (test.use, per-test use, a project) does not let a save run", async () => {
    const save = `async ({ sap }) => { await sap.okcode("/nZA01"); await sap.set("ctxtZORD-KUNNR", "2200"); await sap.key(0); await sap.key(11); }`;
    const dir = await project({
      "sap.config.json": JSON.stringify({ use: { write: "on" }, projects: [{ name: "p", use: { write: "on" } }] }),
      "a.sap.ts": `${head}test.use({ write: "on" });\ntest("file", ${save});\ntest("per test", { use: { write: "on" } }, ${save});`,
    });
    // One run each: after a PREPARED test no other test is run on its session.
    for (const which of ["file", "per test"]) {
      const fake = new FakeSap();
      const { code, out } = await withEnv({ SAP_WRITE: "off" }, () => cli(dir, ["--grep", `^${which}$`], fake));
      expect(code).toBe(1);
      expect(out).toContain(`${which}  PREPARED (not passed)`);
      expect(out.match(/writes are off/g)?.length).toBe(1);
      expect(fake.acts.some((a) => a.do === "key" && a.key === 11)).toBe(false);
      expect(fake.orders.size).toBe(new FakeSap().orders.size);
    }
  });

  test("SAP_BLOCK_TCODES stays blocked when a test sets its own blockTcodes", async () => {
    const dir = await project({ "a.sap.ts": `${head}test.use({ blockTcodes: ["ZA01"] });\ntest("opens ZA03", async ({ sap }) => { await sap.okcode("/nZA03"); });` });
    const { code, out } = await withEnv({ SAP_BLOCK_TCODES: "ZA03" }, () => cli(dir));
    expect(code).toBe(1);
    expect(out).toMatch(/ZA03/);
  });

  test("an allowTcodes outside SAP_ALLOW_TCODES fails and says what to do", async () => {
    const dir = await project({ "a.sap.ts": `${head}test.use({ allowTcodes: ["ZA01"] });\ntest("opens ZA01", async ({ sap }) => { await sap.okcode("/nZA01"); });` });
    const { code, out } = await withEnv({ SAP_ALLOW_TCODES: "ZA03" }, () => cli(dir));
    expect(code).toBe(1);
    expect(out).toContain('allowTcodes: "ZA01" is not in SAP_ALLOW_TCODES (ZA03). Remove it, or change SAP_ALLOW_TCODES where the run is started.');
  });

  test("with SAP_WRITE unset a test's write: off still refuses: options may narrow", async () => {
    const dir = await project({ "a.sap.ts": `${head}test("refused", { use: { write: "off" } }, async ({ sap }) => { await sap.okcode("/nZA01"); await sap.set("ctxtZORD-KUNNR", "2200"); await sap.key(0); await sap.key(11); });` });
    const saved = process.env.SAP_WRITE;
    delete process.env.SAP_WRITE;
    try {
      const { code, out } = await cli(dir);
      expect(code).toBe(1);
      expect(out).toContain("writes are off");
    } finally {
      if (saved !== undefined) process.env.SAP_WRITE = saved;
    }
  });
});

describe("the sap fixture", () => {
  test("is asked for by name in the parameters", async () => {
    const { wantsSap } = await import("../../src/runner/run.js");
    expect(wantsSap(async ({ sap }: { sap: unknown }) => sap)).toBe(true);
    expect(wantsSap(async ({ info, sap: s }: { info: unknown; sap: unknown }) => [info, s])).toBe(true);
    expect(wantsSap(async ({ info }: { info: unknown }) => info)).toBe(false);
    expect(wantsSap(async () => 1)).toBe(false);
    expect(wantsSap(async function (f: unknown) { return f; })).toBe(true);
    expect(wantsSap(async (f: unknown) => f)).toBe(true);
  });

  test("is found past nested patterns, defaults and strings before it", async () => {
    const { wantsSap } = await import("../../src/runner/run.js");
    type P = { info: { title: string; tags: string[] }; sap: unknown };
    expect(wantsSap(async ({ info: { title }, sap }: P) => [title, sap])).toBe(true);
    expect(wantsSap(async ({ info: { tags = [")", "}"] }, sap }: P) => [tags, sap])).toBe(true);
    expect(wantsSap(async ({ info: { title }, ...rest }: P) => [title, rest])).toBe(true);
    // A key named sap inside another parameter's pattern is not the fixture.
    expect(wantsSap(async ({ info: { sap } }: { info: { sap: unknown } }) => sap)).toBe(false);
    expect(wantsSap(async ({ info: { title } }: P) => title)).toBe(false);
  });
});

describe("lock files", () => {
  const SHOW = `${head}
test("shows order 5000", async ({ sap }) => {
  await sap.step("Display", async () => {
    await sap.okcode("/nZA03");
    await sap.set("ctxtZORD-VBELN", "5000");
    await sap.key(0);
  });
  await expect(sap.field("ZORD-KUNNR")).toHaveValue("2200");
});
`;
  const informing = () => {
    const f = new FakeSap();
    f.popupsFor.set("5000", [{ title: "Information", text: "Order has a delivery block" }]);
    return f;
  };

  test("written by a pass, verified next; drift fails with the step and the lock; --update-locks adds the new screen", async () => {
    const dir = await project({ "sap.config.json": JSON.stringify({ expectTimeout: 300, reporter: ["list", "junit"] }), "orders.sap.ts": SHOW });
    const lockFile = join(dir, "orders.sap.lock.json");
    const first = await cli(dir);
    expect(first.code).toBe(0);
    expect(existsSync(lockFile)).toBe(true);
    expect(first.out).toContain("[3 unverified actions added to the lock]");
    const lock = JSON.parse(await readFile(lockFile, "utf8"));
    expect(Object.keys(lock.tests)).toEqual(["shows order 5000"]);
    expect(lock.tests["shows order 5000"].steps[0].step).toBe("Display");

    const again = await cli(dir);
    expect(again.code).toBe(0);
    expect(again.out).not.toContain("unverified");

    // SAP now shows an Information popup after Enter: the code would pass it, the lock has not seen it.
    const drift = await cli(dir, [], informing());
    expect(drift.code).toBe(1);
    expect(drift.out).toContain('Drift in step "Display", action 3 (await sap.key(0);');
    expect(drift.out).toContain('drift: step "Display", action 3 await sap.key(0); (landing)');
    expect(drift.out).toContain(`lock: ${lockFile}`);
    const junit = await readFile(join(dir, "sap-results", "junit.xml"), "utf8");
    expect(junit).toContain('<failure message="Drift in step &quot;Display&quot;, action 3');

    const update = await cli(dir, ["--update-locks"], informing());
    expect(update.code).toBe(0);
    const paths = JSON.parse(await readFile(lockFile, "utf8")).tests["shows order 5000"].steps[0].paths;
    expect(paths.length).toBe(2);
    expect((await cli(dir, [], informing())).code).toBe(0);
    expect((await cli(dir)).code).toBe(0);
  });

  test('use: { lock: "off" } writes no lock; the HTML report shows the drift', async () => {
    const off = await project({ "sap.config.json": JSON.stringify({ use: { lock: "off" } }), "orders.sap.ts": SHOW });
    expect((await cli(off)).code).toBe(0);
    expect(existsSync(join(off, "orders.sap.lock.json"))).toBe(false);

    const dir = await project({ "sap.config.json": JSON.stringify({ expectTimeout: 300 }), "orders.sap.ts": SHOW });
    await run(dir);
    const r = await runTests({ config: await configFor(dir), surfaces: [informing()] });
    expect(r.tests[0]?.drift).toMatchObject({ step: "Display", actionIndex: 2, phase: "landing" });
    const page = htmlReport(r, join(dir, "index.html"), new Map());
    expect(page).toContain("drift: step &quot;Display&quot;, action 3");
  });
});

describe("turns with the test registry (runner/turn.ts): who waits, who goes on at once", () => {
  const gate = () => {
    let open!: () => void;
    const p = new Promise<void>((ok) => (open = ok));
    return { p, open };
  };

  test("code inside the turn running now goes on at once", async () => {
    const inner = await Promise.race([
      withTestRegistry("outer", () => withTestRegistry("inner", async () => "inner ran")),
      Bun.sleep(2_000).then(() => "waited"),
    ]);
    expect(inner).toBe("inner ran");
  });

  test("code left over from an ended turn waits for the turn running now", async () => {
    // A test body abandoned at its timeout: started in turn 1, it goes on after turn 1 has ended.
    const later = gate();
    let leftover!: Promise<void>;
    const order: string[] = [];
    await withTestRegistry("turn 1", async () => {
      leftover = later.p.then(() => withTestRegistry("leftover", async () => void order.push("leftover")));
    });
    const second = gate();
    const turn2 = withTestRegistry("turn 2", async () => {
      later.open();
      await Bun.sleep(100);
      order.push("turn 2 still running");
      await second.p;
      order.push("turn 2 ends");
    });
    await Bun.sleep(200);
    try {
      expect(order).toEqual(["turn 2 still running"]);
    } finally {
      second.open();
    }
    await Promise.all([turn2, leftover]);
    expect(order).toEqual(["turn 2 still running", "turn 2 ends", "leftover"]);
  });

  test("a 0.7.0 copy holding its queue does not hold this version's turn", async () => {
    // 0.7.0 queued on this key, with no way for code of this version to see it holds the turn: no waiting on it.
    const OLD = Symbol.for("sap-ui-automation/test-queue");
    const g = globalThis as { [OLD]?: SessionQueue };
    const had = OLD in g;
    const old = (g[OLD] ??= new SessionQueue());
    const held = gate();
    const run = old.run("registry", "run tests", () => held.p);
    try {
      const r = await Promise.race([withTestRegistry("import code", async () => "ran"), Bun.sleep(2_000).then(() => "waited")]);
      expect(r).toBe("ran");
    } finally {
      held.open();
      await run;
      if (!had) delete g[OLD];
    }
  });
});
