/**
 * Replay receipts: one small JSON file per recording in the user's local
 * state folder (`<state>/replays/`), written after each replay by the CLI's
 * `replay` and by `sap_replay`. The library page (library.ts) reads them.
 *
 * Like the workflow receipts of code-tools.ts: `latest` is the last run,
 * `lastPass` the last run that passed, kept when a later run fails. Only how
 * the run ended is kept: no screens, values or messages.
 */
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import { privateDir } from "../cli/local.js";
import { updateFileExclusive } from "../core/file-update.js";
import { readRegular } from "./files.js";
import { slug } from "./format.js";
import type { ReplayResult } from "./replay.js";

const run = z.object({
  at: z.string(),
  /** "ABA/800": the system and client it ran on. */
  system: z.string(),
  surface: z.string(),
  /** SAP_WRITE of the run. */
  write: z.string(),
  steps: z.object({ passed: z.number().int().nonnegative(), total: z.number().int().nonnegative() }),
});

const receiptSchema = z.object({
  /** The recording's full path, so a receipt is never taken for another file's. */
  file: z.string(),
  name: z.string(),
  latest: run.extend({ status: z.enum(["passed", "failed"]) }),
  lastPass: run.optional(),
});

export type ReplayReceipt = z.infer<typeof receiptSchema>;
export type ReceiptRun = z.infer<typeof run>;

/** The folder of the receipts in a state folder. */
export const receiptsDir = (state: string): string => join(state, "replays");

/** The file's full path, links in its folders resolved: one file, one receipt. */
export const fullPath = async (file: string): Promise<string> => {
  const abs = resolve(file);
  return realpath(abs).catch(() => abs);
};

/** A file name part for a file: its name and a hash of its full path, so two folders' "va03" do not share one. */
export function fileKey(full: string): string {
  let name: string;
  try {
    name = slug(basename(full).replace(/\.saptest\.json$|\.sap\.ts$|\.json$/i, "")).slice(0, 60);
  } catch {
    name = "recording";
  }
  return `${name}-${createHash("sha256").update(full).digest("hex").slice(0, 16)}`;
}

/** The receipt file of a recording. */
async function receiptOf(state: string, file: string): Promise<{ path: string; file: string }> {
  const full = await fullPath(file);
  return { path: join(receiptsDir(state), `${fileKey(full)}.json`), file: full };
}

/** Writes the receipt of one replay of `file`. Throws when it cannot: the caller says so and goes on. */
export async function writeReceipt(state: string, file: string, result: ReplayResult, total: number, write: string, now: Date = new Date()): Promise<void> {
  const { path, file: full } = await receiptOf(state, file);
  privateDir(receiptsDir(state), process.platform);
  const passed = result.passed && !result.aborted;
  const context: ReceiptRun = {
    at: now.toISOString(),
    system: result.system,
    surface: result.surface,
    write,
    steps: { passed: result.steps.filter((s) => s.outcome === "pass").length, total },
  };
  await updateFileExclusive(
    path,
    async () => {
      const lastPass = passed ? context : (await readAt(path, full))?.lastPass;
      const receipt: ReplayReceipt = { file: full, name: result.name, latest: { ...context, status: passed ? "passed" : "failed" }, ...(lastPass ? { lastPass } : {}) };
      return `${JSON.stringify(receipt, null, 2)}\n`;
    },
    0o600,
  );
}

async function readAt(path: string, full: string): Promise<ReplayReceipt | undefined> {
  try {
    const raw = await readRegular(path, 8192);
    if (raw === undefined) return undefined;
    const r = receiptSchema.parse(JSON.parse(raw));
    return r.file === full ? r : undefined;
  } catch {
    return undefined;
  }
}

/** The receipt of `file`, or undefined when it has none (or it cannot be read). */
export async function readReceipt(state: string, file: string): Promise<ReplayReceipt | undefined> {
  const { path, file: full } = await receiptOf(state, file);
  return readAt(path, full);
}

/**
 * Writes receipts and never fails the replay: a receipt that cannot be
 * written is said once on stderr.
 */
export function receiptWriter(state: string | undefined, write: string, warn: (s: string) => void = (s) => process.stderr.write(`${s}\n`)) {
  let warned = false;
  return async (file: string, result: ReplayResult, total: number): Promise<void> => {
    if (!state) return;
    try {
      await writeReceipt(state, file, result, total, write);
    } catch (e) {
      if (!warned) warn(`sap-ui-automation: the replay result could not be saved in ${receiptsDir(state)}: ${(e as Error).message}. The library page will not show it.`);
      warned = true;
    }
  };
}
