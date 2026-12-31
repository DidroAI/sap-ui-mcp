/**
 * Test receipts (SAP-27): one small JSON file per test file in the user's
 * state folder (`<state>/tests/`), written after each `sap-ui-automation test`.
 * The library page (cli/library.ts) reads them for its status badges.
 *
 * As replay receipts (record/receipts.ts): `latest` is the last run,
 * `lastPass` the last that passed, kept when a later run fails; a receipt is
 * for the file's content (a hash of its source): an edited file has none
 * until it runs. Only how the run ended is kept: no screens, values or
 * messages. A file's status: drift or failed when a test failed (drift when
 * one drifted from its lock), else prepared when one stopped before a write
 * with writes off (never a pass), else passed; a file whose tests were all
 * skipped gets none. A partial run (--grep, a part of the projects,
 * test.only, --update-locks) writes none: it did not run the file as it is.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { privateDir } from "../core/local.js";
import { updateFileExclusive } from "../core/file-update.js";
import { readRegular } from "../core/files.js";
import { policyFromEnv } from "../guard/guard.js";
import { fileKey, fullPath } from "../record/receipts.js";
import type { RunResult, TestResult } from "./run.js";

const run = z.object({
  at: z.string(),
  /** SAP_WRITE of the run's sessions: "on", "off", or "mixed" when tests ran under both. */
  write: z.string(),
  tests: z.object({ passed: z.number().int().nonnegative(), total: z.number().int().nonnegative() }),
});

const schema = z.object({
  file: z.string(),
  revision: z.string(),
  latest: run.extend({ status: z.enum(["passed", "failed", "prepared", "drift"]) }),
  lastPass: run.optional(),
});

export type TestReceipt = z.infer<typeof schema>;
export type TestFileStatus = TestReceipt["latest"]["status"];

export const testReceiptsDir = (state: string): string => join(state, "tests");

const revisionOf = (source: string): string => createHash("sha256").update(source).digest("hex").slice(0, 32);

/** How a file's tests ended together; undefined when none ran (all skipped). */
export function fileStatus(tests: TestResult[]): TestFileStatus | undefined {
  if (tests.some((t) => t.status === "failed")) return tests.some((t) => t.status === "failed" && t.drift) ? "drift" : "failed";
  if (tests.some((t) => t.status === "prepared")) return "prepared";
  return tests.some((t) => t.status === "passed" || t.status === "flaky") ? "passed" : undefined;
}

function writeOf(tests: TestResult[]): string {
  const modes = new Set(tests.flatMap((t) => t.attempts.flatMap((a) => (a.write ? [a.write] : []))));
  if (modes.size === 1) return [...modes][0] as string;
  return modes.size > 1 ? "mixed" : policyFromEnv(process.env).write;
}

async function pathOf(state: string, file: string): Promise<{ path: string; full: string }> {
  const full = await fullPath(file);
  return { path: join(testReceiptsDir(state), `${fileKey(full)}.json`), full };
}

async function readAt(path: string, full: string, revision: string): Promise<TestReceipt | undefined> {
  try {
    const raw = await readRegular(path, 8192);
    if (raw === undefined) return undefined;
    const r = schema.parse(JSON.parse(raw));
    return r.file === full && r.revision === revision ? r : undefined;
  } catch {
    return undefined;
  }
}

/** The receipt of a test file with this source, or undefined when it has none for it. */
export async function readTestReceipt(state: string, file: string, source: string): Promise<TestReceipt | undefined> {
  const { path, full } = await pathOf(state, file);
  return readAt(path, full, revisionOf(source));
}

/** Writes one receipt per test file of a run. `sources`: each file's source as it ran, by absolute path. Throws when one cannot be written. */
export async function writeTestReceipts(state: string, result: RunResult, sources: Map<string, string>, now: Date = new Date()): Promise<void> {
  const byFile = new Map<string, TestResult[]>();
  for (const t of result.tests) byFile.set(t.file, [...(byFile.get(t.file) ?? []), t]);
  for (const [rel, tests] of byFile) {
    const abs = join(result.config.rootDir, rel);
    const source = sources.get(abs);
    const status = fileStatus(tests);
    if (source === undefined || !status) continue;
    privateDir(testReceiptsDir(state), process.platform);
    const { path, full } = await pathOf(state, abs);
    const revision = revisionOf(source);
    const ran = tests.filter((t) => t.status !== "skipped");
    const context = { at: now.toISOString(), write: writeOf(tests), tests: { passed: ran.filter((t) => t.status === "passed" || t.status === "flaky").length, total: ran.length } };
    await updateFileExclusive(
      path,
      async () => {
        const lastPass = status === "passed" ? context : (await readAt(path, full, revision))?.lastPass;
        const receipt: TestReceipt = { file: full, revision, latest: { ...context, status }, ...(lastPass ? { lastPass } : {}) };
        return `${JSON.stringify(receipt, null, 2)}\n`;
      },
      0o600,
    );
  }
}
