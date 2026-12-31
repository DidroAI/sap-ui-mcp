/**
 * The layout of test/ (CONTRIBUTING.md, "Where tests go"): a test file sits in the folder of the module it tests and is
 * named by its topic, so a module's tests are found in one place. A file per ticket, date, release or round of fixes
 * scatters them; the ticket or the date goes in the test or describe name instead.
 *
 * Only files git tracks are judged: a scratch file of yours that is not added never fails the suite.
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../..");

/** The folders a test file may sit in: those that mirror src/, contract (every method on one scenario) and repo (docs, CI, packaging). */
const FOLDERS = [
  "core",
  "mask",
  "guard",
  "view",
  "session",
  "act",
  "surfaces/browser",
  "surfaces/browser/extension",
  "surfaces/sapgui",
  "surfaces/webgui",
  "surfaces/webdynpro",
  "surfaces/fiori",
  "surfaces/diag",
  "surfaces/diag/decoder",
  "record",
  "sdk",
  "runner",
  "mcp",
  "cli",
  "contract",
  "repo",
];

/** What bun test runs: its own file patterns. */
const IS_TEST = /[._](?:test|spec)\.[jt]sx?$/;

function tracked(...paths: string[]): string[] {
  const run = Bun.spawnSync(["git", "ls-files", "-z", "--", ...paths], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ls-files failed in ${root} (exit ${run.exitCode}): ${run.stderr.toString()}`);
  // A file deleted or moved with plain mv, not staged yet, is judged where it is now.
  return run.stdout
    .toString()
    .split("\0")
    .filter((p) => p !== "" && existsSync(join(root, p)));
}

const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/"));
const baseOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** One part of a name: from its start or a separator (- _ .) to its end or a separator. */
const part = (body: string) => new RegExp(String.raw`(?<![^._-])(?:${body})(?![^._-])`, "gi");

/** In order: a part an earlier rule took is not judged again (2026-12-16 is a date, not three numbers). */
const NAME_RULES: [kind: string, re: RegExp][] = [
  ["a ticket id", part(String.raw`(?:sap|gh|issue)-?\d+`)],
  ["a date", part(String.raw`(?:(?:19|20)\d\d[-_.]?)?(?:0[1-9]|1[0-2])[-_.]?(?:0[1-9]|[12]\d|3[01])`)],
  ["a version", part(String.raw`(?:rel|release)-?\d+(?:[-_.]\d+)*|v?\d+(?:[-_.]\d+)+`)],
  ["an issue number", part(String.raw`\d{2,}`)],
  ["a round of fixes", part(String.raw`round(?:-?\d+)?(?!-?(?:trip|robin))`)],
  ["a round of fixes", part("gaps")],
  ["a live run", part(String.raw`live-?\d+`)],
  ["a scratch name", /scratch/gi],
  ["a scratch name", part("zz")],
];

/** What in a test file's name is not a topic, as `sap172 is a ticket id`; empty when the name is fine. */
function nameFaults(file: string): string[] {
  const stem = baseOf(file).replace(IS_TEST, "");
  const taken: [number, number][] = [];
  const faults: string[] = [];
  for (const [kind, re] of NAME_RULES)
    for (const m of stem.matchAll(re)) {
      const [from, to] = [m.index, m.index + m[0].length];
      if (taken.some(([a, b]) => from < b && to > a)) continue;
      taken.push([from, to]);
      faults.push(`${m[0]} is ${kind}`);
    }
  return faults;
}

describe("test/ layout (CONTRIBUTING.md, Where tests go)", () => {
  const files = tracked("test");
  const tests = files.filter((p) => IS_TEST.test(p));

  test("no test file sits directly in test/", () => {
    const loose = tests.filter((p) => dirOf(p) === "test").map((p) => `${p}: move it to the folder of the module it tests (test/core, test/surfaces/webgui, ...)`);
    expect(loose, `test/ holds folders only; a test goes into the folder of its module: ${FOLDERS.map((f) => `test/${f}`).join(", ")}`).toEqual([]);
  });

  test("every test file sits in one of the test folders", () => {
    const elsewhere = tests
      .filter((p) => dirOf(p) !== "test" && !FOLDERS.includes(dirOf(p).slice("test/".length)))
      .map((p) => `${p}: ${dirOf(p)} is not a test folder`);
    expect(
      elsewhere,
      `Move these into the folder of the module they test: ${FOLDERS.map((f) => `test/${f}`).join(", ")}. ` +
        "A new src/ module gets a folder: add it to FOLDERS in test/repo/layout.test.ts and to CONTRIBUTING.md.",
    ).toEqual([]);
  });

  test("test file names say the topic, not a ticket, date, version or round", () => {
    const named = tests.flatMap((p) => {
      const faults = nameFaults(p);
      return faults.length ? [`${p}: ${faults.join(", ")}`] : [];
    });
    expect(
      named,
      "Name files by topic: the module and the behaviour they test. Move these tests into the file of their module and topic, " +
        "or rename the file; put the ticket or date in the test or describe name.",
    ).toEqual([]);
  });

  test("test/ itself holds only setup.ts and timings.json", () => {
    const loose = files.filter((p) => dirOf(p) === "test" && !IS_TEST.test(p) && !["test/setup.ts", "test/timings.json"].includes(p));
    expect(loose, "Helpers go to test/helpers, fixtures to test/fixtures or the folder of the tests that read them").toEqual([]);
  });

  test("no test file sits outside test/, where bun run test never looks", () => {
    // scripts/dev holds the dev-only tests (a lab, a CDN or captures): CI must not run them, they are run by path.
    const outside = tracked(".").filter((p) => IS_TEST.test(p) && !p.startsWith("test/") && !p.startsWith("scripts/dev/"));
    expect(
      outside,
      "bun run test runs ./test only. Tests that CI runs go into test/<module>; " +
        "dev-only tests that need a lab, a CDN or captures go into scripts/dev and are run by path (bun test scripts/dev/<file>).",
    ).toEqual([]);
  });
});

describe("the name rule", () => {
  test.each([
    ["test/guard/commit-words-sap97.test.ts", "sap97 is a ticket id"],
    ["test/guard/output-edit-sap-210.test.ts", "sap-210 is a ticket id"],
    ["test/surfaces/webgui/mac-keys-okcode-236.test.ts", "236 is an issue number"],
    ["test/surfaces/webgui/reads-field-1214.test.ts", "1214 is a date"],
    ["test/guard/inventory-2026-12-16.test.ts", "2026-12-16 is a date"],
    ["test/server/friction-0-8-2.test.ts", "0-8-2 is a version"],
    ["test/surfaces/fiori/reads-rel082.test.ts", "rel082 is a version"],
    ["test/surfaces/webgui/review-round2.test.ts", "round2 is a round of fixes"],
    ["test/surfaces/webgui/small-gaps.test.ts", "gaps is a round of fixes"],
    ["test/surfaces/fiori/live2.test.ts", "live2 is a live run"],
    ["test/core/scratch.test.ts", "scratch is a scratch name"],
  ])("%s is refused: %s", (file, fault) => {
    expect(nameFaults(file)).toEqual([fault]);
  });

  test("every part that is not a topic is named", () => {
    expect(nameFaults("test/surfaces/fiori/gaps-sap172.test.ts")).toEqual(["sap172 is a ticket id", "gaps is a round of fixes"]);
    expect(nameFaults("test/zz-scratch-260.test.ts")).toEqual(["260 is an issue number", "scratch is a scratch name", "zz is a scratch name"]);
  });

  test.each([
    "test/surfaces/webgui/sort-v4.test.ts",
    "test/surfaces/diag/fb50-entry.test.ts",
    "test/surfaces/webgui/f4.test.ts",
    "test/surfaces/webgui/s4-combo-cell.test.ts",
    "test/surfaces/fiori/idle-real-ui5-chrome.test.ts",
    "test/record/round-trip.test.ts",
    "test/core/rounding.test.ts",
    "test/surfaces/sapgui/live-faults.test.ts",
    "test/core/utf-8.test.ts",
    "test/repo/tmp.test.ts",
    "test/surfaces/fiori/release-review.test.ts",
    "test/surfaces/browser/extension/systems.test.ts",
  ])("%s is a topic", (file) => {
    expect(nameFaults(file)).toEqual([]);
  });
});
