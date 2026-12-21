/**
 * SAP-27: `sap-ui-automation test` writes a receipt per test file; the library shows a status badge on every entry
 * (passed, prepared, failed, drift, never run) and filters by it. Synthetic sessions only (FakeSap).
 */
import { describe, expect, test } from "bun:test";
import { readdir, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { renderLibraryHtml, scanLibrary, type LibraryEntry } from "../../src/cli/library.js";
import { FORMAT, serializeTest } from "../../src/record/format.js";
import { testCommand } from "../../src/runner/cli.js";
import { readTestReceipt, testReceiptsDir } from "../../src/record/test-receipts.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();
const RUNNER = JSON.stringify(resolve(import.meta.dir, "../../src/runner/index.ts"));
const head = `import { expect, test } from ${RUNNER};\n`;

const DISPLAY = (kunnr: string) => `${head}
test("shows the sold-to party", async ({ sap }) => {
  await sap.step("Display", async () => {
    await sap.okcode("/nZA03");
    await sap.set("ctxtZORD-VBELN", "5000");
    await sap.key(0);
  });
  await expect(sap.field("ZORD-KUNNR")).toHaveValue("${kunnr}");
});
`;
const SAVES = `${head}test("creates", async ({ sap }) => { await sap.okcode("/nZA01"); await sap.set("ctxtZORD-KUNNR", "2200"); await sap.key(0); await sap.key(11); });\n`;

async function folder() {
  const root = await tmp("sap-treceipt-");
  const dir = join(root, "sap-tests");
  const state = join(root, "state");
  await mkdir(dir);
  await writeFile(join(dir, "sap.config.json"), JSON.stringify({ expectTimeout: 200, testMatch: "**/*.sap.ts" }));
  return { dir, state };
}

const cli = (dir: string, state: string | undefined, argv: string[] = [], fake = new FakeSap()) =>
  testCommand(argv, { cwd: dir, surfaces: [fake], print: () => {}, ...(state ? { state } : {}) });

describe("test receipts", () => {
  test("passed, then failed: latest failed, the last pass kept; an edited file has none until it runs", async () => {
    const { dir, state } = await folder();
    const file = join(dir, "display.sap.ts");
    await writeFile(file, DISPLAY("2200"));
    expect(await cli(dir, state)).toBe(0);
    const pass = await readTestReceipt(state, file, DISPLAY("2200"));
    expect(pass).toMatchObject({ latest: { status: "passed", tests: { passed: 1, total: 1 } } });
    expect(pass?.lastPass).toBeDefined();

    // SAP now shows another sold-to party: the same file fails, its last pass stays.
    const other = new FakeSap();
    other.orders.set("5000", { customer: "1000", quantity: "2", rush: true });
    expect(await cli(dir, state, [], other)).toBe(1);
    const fail = await readTestReceipt(state, file, DISPLAY("2200"));
    expect(fail).toMatchObject({ latest: { status: "failed", tests: { passed: 0, total: 1 } } });
    expect(fail?.lastPass).toEqual(pass?.lastPass);

    // Edited: a pass of other content is not a pass of this one.
    await writeFile(file, DISPLAY("9999"));
    expect(await readTestReceipt(state, file, DISPLAY("9999"))).toBeUndefined();
  });

  test("drift is its own status; PREPARED (writes off) is prepared, never a pass", async () => {
    const { dir, state } = await folder();
    const file = join(dir, "display.sap.ts");
    await writeFile(file, DISPLAY("2200"));
    expect(await cli(dir, state)).toBe(0);
    const informing = new FakeSap();
    informing.popupsFor.set("5000", [{ title: "Information", text: "Order has a delivery block" }]);
    expect(await cli(dir, state, [], informing)).toBe(1);
    const drift = await readTestReceipt(state, file, DISPLAY("2200"));
    expect(drift).toMatchObject({ latest: { status: "drift" } });
    expect(drift?.lastPass).toBeDefined();

    const saves = join(dir, "create.sap.ts");
    await writeFile(saves, SAVES);
    const fake = new FakeSap();
    const orders = fake.orders.size;
    const saved = process.env.SAP_WRITE;
    process.env.SAP_WRITE = "off";
    try {
      expect(await cli(dir, state, ["create"], fake)).toBe(1);
    } finally {
      if (saved === undefined) delete process.env.SAP_WRITE;
      else process.env.SAP_WRITE = saved;
    }
    expect(fake.orders.size).toBe(orders);
    const prepared = await readTestReceipt(state, saves, SAVES);
    expect(prepared).toMatchObject({ latest: { status: "prepared", write: "off" } });
    expect(prepared?.lastPass).toBeUndefined();
  });

  test("a partial run (--grep, --update-locks) or no state folder writes none", async () => {
    const { dir, state } = await folder();
    const file = join(dir, "display.sap.ts");
    await writeFile(file, DISPLAY("2200"));
    expect(await cli(dir, state, ["--grep", "sold-to"])).toBe(0);
    expect(await cli(dir, state, ["--update-locks"])).toBe(0);
    expect(await readTestReceipt(state, file, DISPLAY("2200"))).toBeUndefined();
    expect(await cli(dir, undefined)).toBe(0);
    expect(await readdir(testReceiptsDir(state)).catch(() => [])).toEqual([]);
  });

  test("test.only that leaves tests out writes none; every test marked only is a full run", async () => {
    const { dir, state } = await folder();
    const file = join(dir, "only.sap.ts");
    const some = `${head}test.only("a", async () => {});\ntest("b", async () => { throw new Error("b"); });\n`;
    await writeFile(file, some);
    expect(await cli(dir, state)).toBe(0);
    expect(await readTestReceipt(state, file, some)).toBeUndefined();
    const { dir: dir2, state: state2 } = await folder();
    const all = `${head}test.only("a", async () => {});\n`;
    await writeFile(join(dir2, "all.sap.ts"), all);
    expect(await cli(dir2, state2)).toBe(0);
    expect(await readTestReceipt(state2, join(dir2, "all.sap.ts"), all)).toMatchObject({ latest: { status: "passed" } });
  });
});

describe("library status", () => {
  test("a workflow shows its last test run; badges and the status filter on every entry", async () => {
    const { dir, state } = await folder();
    await writeFile(join(dir, "display.sap.ts"), DISPLAY("2200"));
    await writeFile(join(dir, "never.sap.ts"), DISPLAY("2200").replace("shows the sold-to party", "never"));
    await writeFile(
      join(dir, "rec.saptest.json"),
      serializeTest({ format: FORMAT, name: "Rec", recorded: { at: "2026-12-01T10:00:00.000Z", by: "test", surface: "webgui" }, start: {}, variables: {}, steps: [{ action: { do: "okcode", value: "/nZA03" }, risk: "navigate" }] }),
    );
    expect(await cli(dir, state, ["display"])).toBe(0);
    const entries = await scanLibrary(dir, state);
    const by = Object.fromEntries(entries.map((e) => [e.name, e]));
    expect(by.display?.last).toMatchObject({ status: "passed", via: "test", tests: { passed: 1, total: 1 } });
    expect(by.never?.last).toBeUndefined();
    expect(by.Rec?.last).toBeUndefined();

    const html = renderLibraryHtml(entries, { dir, at: new Date(0), linkDir: "library", platform: "linux" });
    expect(html).toContain('data-status="passed"');
    expect(html).toContain('data-status="never"');
    expect(html).toContain('<span class="badge s-passed">passed</span>');
    expect(html).toContain('<span class="badge s-never">never run</span>');
    expect(html).toContain("Last run (sap-ui-automation test)");
    expect(html).toMatch(/<select id="st"[^>]*>/);
    for (const s of ["passed", "prepared", "failed", "drift", "never"]) expect(html).toContain(`<option value="${s}"`);
  });

  test("statuses map to five badges: a workflow's incomplete or timeout is failed, prepared stays prepared", () => {
    const entry = (name: string, last?: LibraryEntry["last"]): LibraryEntry => ({ kind: "workflow", file: `/x/${name}.sap.ts`, name, actor: "unknown", transactions: [], ...(last ? { last } : {}) });
    const at = "2026-12-01T00:00:00.000Z";
    const html = renderLibraryHtml(
      [entry("a", { status: "timeout", at }), entry("b", { status: "incomplete", at }), entry("c", { status: "prepared", at }), entry("d", { status: "drift", at }), entry("e")],
      { dir: "/x", at: new Date(0), linkDir: "library", platform: "linux" },
    );
    const statuses = Array.from(html.matchAll(/data-status="(\w+)"/g), (m) => m[1]);
    expect(statuses).toEqual(["failed", "failed", "prepared", "drift", "never"]);
    // Counts in the filter.
    expect(html).toContain('<option value="failed">failed (2)</option>');
  });
});
