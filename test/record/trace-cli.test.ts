/**
 * `sap-ui-automation trace summary | steps | step <n>` (SAP-42): an agent reads a trace step by step, as text or JSON.
 * And the trace page's Copy prompt for a failed test. Synthetic traces only.
 */
import { describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FORMAT, type SapTest, serializeTest } from "../../src/record/format.js";
import { traceCommand } from "../../src/trace/cli.js";
import { renderTraceHtml } from "../../src/trace/html.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();

const TRACE: SapTest = {
  format: FORMAT,
  name: "shows order 5000",
  recorded: { at: "2026-12-01T10:00:00.000Z", by: "sap-ui-automation sdk", surface: "webgui", system: "ABA", client: "800" },
  start: { transaction: "SMEN" },
  variables: {},
  steps: [
    { action: { do: "okcode", value: "/nZA03" }, risk: "navigate", ms: 420, after: { transaction: "ZA03", program: "SAPMZA03", screen: "100" } },
    { action: { do: "set", id: "ctxtZORD-VBELN", value: "5000" }, risk: "navigate", ms: 30, after: { transaction: "ZA03", program: "SAPMZA03", screen: "100" } },
    { action: { do: "key", key: 0 }, risk: "read", ms: 1300, after: { transaction: "ZA03", program: "SAPMZA03", screen: "300", status: { type: "S", text: "Order shown" } }, screen: "TRANSACTION ZA03\nctxtZORD-KUNNR  field  Customer = \"2200\"" },
  ],
} as SapTest;

async function file() {
  const dir = await tmp("sap-tracecli-");
  const path = join(dir, "t.saptest.json");
  await writeFile(path, serializeTest(TRACE));
  return path;
}

async function run(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await traceCommand(argv, (s) => out.push(s), (s) => err.push(s));
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("trace command", () => {
  test("summary: steps, time and the slowest steps; --json the same as data", async () => {
    const path = await file();
    const r = await run(["summary", path]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("shows order 5000: 3 steps, 1.8 s in steps");
    expect(r.out).toContain("slowest: 3. await sap.key(0); 1.3 s");
    const j = JSON.parse((await run(["summary", path, "--json"])).out);
    expect(j).toMatchObject({ name: "shows order 5000", steps: 3, totalMs: 1750 });
  });

  test("steps: one line each; step <n>: the action, where it led, the status bar and the screen", async () => {
    const path = await file();
    const s = await run(["steps", path]);
    expect(s.out.split("\n")).toEqual([
      '1. await sap.okcode("/nZA03");  420 ms  -> ZA03 SAPMZA03/100',
      '2. await sap.set("ctxtZORD-VBELN", "5000");  30 ms  -> ZA03 SAPMZA03/100',
      "3. await sap.key(0);  1.3 s  -> ZA03 SAPMZA03/300  [S Order shown]",
    ]);
    const one = await run(["step", "3", path]);
    expect(one.out).toContain("Step 3: await sap.key(0);");
    expect(one.out).toContain("status bar: S Order shown");
    expect(one.out).toContain('Customer = "2200"');
    const j = JSON.parse((await run(["step", "3", path, "--json"])).out);
    expect(j).toMatchObject({ step: 3, code: "await sap.key(0);", screen: expect.stringContaining("Customer") });
  });

  test("wrong use says what to do instead", async () => {
    const path = await file();
    expect((await run(["step", "9", path])).err).toContain("has 3 steps: give a step from 1 to 3");
    expect((await run(["steps"])).code).toBe(2);
    expect((await run(["bogus", path])).err).toContain("summary, steps or step <n>");
  });
});

describe("trace page: Copy prompt", () => {
  test("a failed test's page has a Copy prompt with the error-context path and the no-workaround line; a passed one has none", async () => {
    const failed = await renderTraceHtml(TRACE, { baseDir: "/tmp", failure: { status: "failed", text: "boom", errorContext: "/x/error-context.md" } });
    expect(failed).toContain('<button type="button" class="copy-prompt">Copy prompt</button>');
    expect(failed).toContain("Read /x/error-context.md");
    expect(failed).toContain("Never work around a refusal");
    expect(await renderTraceHtml(TRACE, { baseDir: "/tmp" })).not.toContain('class="copy-prompt"');
    expect(await renderTraceHtml(TRACE, { baseDir: "/tmp", failure: { status: "prepared", text: "PREPARED" } })).not.toContain('class="copy-prompt"');
  });
});
