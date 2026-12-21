/**
 * The test runs are hermetic: no SAP_* setting from the shell reaches them (the test/setup.ts preload,
 * helpers/env-scrub.ts), and no temp dir a block made outlives its tests (helpers/tmp.ts).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keepsSapVar } from "../helpers/env-scrub.js";
import { tempDirs } from "../helpers/tmp.js";

const root = join(import.meta.dir, "../..");

// The canary for test/setup.ts: if the preload stops running (bunfig.toml, a bun upgrade, a
// parallel worker that skips it), the shell's SAP_* settings reach the tests again, and this fails.
test("no SAP_* setting from the shell reaches the tests (test/setup.ts preload ran)", () => {
  const leaked = Object.keys(process.env).filter((k) => !keepsSapVar(k, process.env));
  expect(leaked, "bunfig.toml must keep [test] preload = [\"./test/setup.ts\"]").toEqual([]);
});

describe("which SAP_* settings the preload keeps", () => {
  test("product settings go; SAP_TEST_* and the opt-in switches stay", () => {
    const env = {};
    expect(["SAP_WRITE", "SAP_URL", "SAP_PASSWORD", "SAP_CODE_TOOLS", "SAP_CONTRACT_LAB_FAMILY"].filter((k) => keepsSapVar(k, env))).toEqual([]);
    expect(["SAP_TEST_CHROME", "SAP_GUARD_INVENTORY", "SAP_GUARD_LABELS", "PATH"].every((k) => keepsSapVar(k, env))).toBe(true);
  });

  test("with SAP_CONTRACT_LAB set, every SAP_* stays (the lab smoke logs on with them)", () => {
    expect(["SAP_URL", "SAP_CONTRACT_LAB_FAMILY", "SAP_WRITE"].every((k) => keepsSapVar(k, { SAP_CONTRACT_LAB: "sapgui" }))).toBe(true);
  });

  // End to end: a bun test run started from a shell with these set, as the guard inventory and the
  // lab smoke are documented to run, sees exactly what it should. A scrub that drops an opt-in
  // switch would turn its tests into a silent skip.
  const dir = mkdtempSync(join(tmpdir(), "sap-hermetic-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const probe = join(dir, "probe.test.ts");
  writeFileSync(
    probe,
    `import { test } from "bun:test";\ntest("probe", () => { console.log("SAPENV=" + JSON.stringify(Object.keys(process.env).filter((k) => k.startsWith("SAP_")).sort())); });\n`,
  );
  const seen = (extra: Record<string, string>): string[] => {
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("SAP_")));
    const run = Bun.spawnSync([process.execPath, "test", probe], { cwd: root, env: { ...base, ...extra }, stdout: "pipe", stderr: "pipe" });
    const out = `${run.stdout.toString()}${run.stderr.toString()}`;
    const line = out.split("\n").find((l) => l.startsWith("SAPENV="));
    if (run.exitCode !== 0 || !line) throw new Error(`the probe run failed (exit ${run.exitCode}):\n${out}`);
    return JSON.parse(line.slice("SAPENV=".length)) as string[];
  };

  test("a bun test run keeps SAP_GUARD_INVENTORY, SAP_GUARD_LABELS and SAP_TEST_*, and drops SAP_WRITE", () => {
    expect(seen({ SAP_GUARD_INVENTORY: "/captures", SAP_GUARD_LABELS: "/labels.jsonl", SAP_TEST_CHROME: "/chrome", SAP_WRITE: "on", SAP_URL: "https://sap.invalid" })).toEqual([
      "SAP_GUARD_INVENTORY",
      "SAP_GUARD_LABELS",
      "SAP_TEST_CHROME",
    ]);
  }, 60_000);

  test("a bun test run with SAP_CONTRACT_LAB keeps the connection settings", () => {
    expect(seen({ SAP_CONTRACT_LAB: "sapgui", SAP_CONTRACT_LAB_FAMILY: "SAP ECC 6.0", SAP_URL: "https://sap.invalid" })).toEqual(["SAP_CONTRACT_LAB", "SAP_CONTRACT_LAB_FAMILY", "SAP_URL"]);
  }, 60_000);
});

// The temp dirs helper (tmp.ts): the dirs a block made are gone after its tests.
const made: string[] = [];

describe("tempDirs, in a block", () => {
  const tmp = tempDirs();
  test("makes dirs under the temp folder, with the prefix", async () => {
    const a = await tmp("sap-tmp-test-");
    const b = tmp.sync("sap-tmp-test-");
    const c = tmp.track(join(tmpdir(), `sap-tmp-test-tracked-${process.pid}`));
    mkdirSync(join(c, "sub"), { recursive: true });
    made.push(a, b, c);
    for (const d of [a, b, c]) expect(existsSync(d)).toBe(true);
    expect(a).not.toBe(b);
    expect(a.startsWith(join(tmpdir(), "sap-tmp-test-"))).toBe(true);
  });
});

test("removes them after the block's tests", () => {
  expect(made.length).toBe(3);
  for (const d of made) expect(existsSync(d)).toBe(false);
});
