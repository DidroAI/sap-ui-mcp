/**
 * Replay receipts: one small JSON file per recording in the user's local
 * state folder (`<state>/replays/`), written after each replay by the CLI's
 * `replay` and by `sap_replay`. The library page (library.ts) reads them.
 *
 * Like the workflow receipts of code-tools.ts: `latest` is the last run,
 * `lastPass` the last run that passed, kept when a later run fails. Only how
 * the run ended is kept: no screens, values or messages. A Fiori run that
 * stopped PREPARED also keeps what SAP had before the Save (SAP-245,
 * record/odata-proof.ts), for its --verify: hashes and words, no values.
 *
 * A receipt holds the revision (a hash) of the recording it ran: a recording
 * recorded again or edited at the same path has no last replay until it is
 * replayed. A resumed or repaired run ("from", "repair") writes no receipt:
 * it did not run the file as saved from start to end.
 *
 * PREPARED (SAP-224): a run that stopped before its write with writes off is
 * `prepared`, with that step; never a pass, and `lastPass` stays. Only a
 * verify run from that step ("from" + "verify"), after the person saved,
 * turns it into `passed` (or `failed` after it): the one resumed run with a
 * receipt. A verify run that cannot show the save leaves it `prepared`.
 */
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import { privateDir } from "../core/local.js";
import { updateFileExclusive } from "../core/file-update.js";
import { readRegular } from "../core/files.js";
import { masker } from "../mask/mask.js";
import { slug } from "../view/format.js";
import type { SapTest } from "../view/format.js";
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
  /** revisionOf the recording that ran. */
  revision: z.string(),
  name: z.string(),
  latest: run.extend({
    status: z.enum(["passed", "failed", "prepared"]),
    prepared: z.number().int().positive().optional(),
    /** With prepared, on Fiori: what SAP had of each value set, before the Save (SaveBefore). */
    before: z.record(z.string().regex(/^\d+$/), z.object({ was: z.enum(["held", "other", "new"]), set: z.string().max(64), object: z.string().max(64) })).optional(),
  }),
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

/** A hash of a recording's content: a receipt is for this content only. */
export const revisionOf = (test: SapTest): string => createHash("sha256").update(JSON.stringify(test)).digest("hex").slice(0, 32);

/** What the caller asked of the run: a run asked to resume ("from") or to repair is partial, even when it stopped before any step. */
export interface RunAsked {
  from?: number | undefined;
  repair?: unknown;
  /** A verify run: "from" is the step the person did by hand. */
  verify?: boolean | undefined;
}

/**
 * True when the run did not run the recording as saved from start to end: asked to resume ("from") or to
 * repair, or its result says so. Decided from what was asked too: replay() sets `result.from` only after its
 * checks, so a resumed run that stops in them has no `from` in its result.
 */
export const partialRun = (result: ReplayResult, asked: RunAsked = {}): boolean =>
  asked.from !== undefined || asked.repair !== undefined || result.from !== undefined || result.steps.some((s) => s.repair !== undefined);

/** Where a failed replay of a recording leaves its error-context.md (runner/error-context.ts): beside its receipt. */
export async function errorContextPath(state: string, file: string): Promise<string> {
  return join(receiptsDir(state), `${fileKey(await fullPath(file))}.error-context.md`);
}

/** The receipt file of a recording. */
async function receiptOf(state: string, file: string): Promise<{ path: string; file: string }> {
  const full = await fullPath(file);
  return { path: join(receiptsDir(state), `${fileKey(full)}.json`), file: full };
}

/**
 * Why a verify may not judge this session for a PREPARED run: another system, client or surface than that run's. The
 * step was prepared, and saved by the person, there. Undefined when they agree; a part one of them does not say is not
 * compared (receipts of runs that could not read it).
 */
export function notPreparedHere(prepared: { system: string; surface: string }, now: { system?: string | undefined; client?: string | undefined; surface: string }): string | undefined {
  const [system = "", client = ""] = prepared.system.split("/");
  const differs = (a: string, b: string | undefined) => !!a && !!b && a !== "?" && b !== "?" && a.toUpperCase() !== b.toUpperCase();
  if (!differs(system, now.system) && !differs(client, now.client) && !differs(prepared.surface, now.surface)) return undefined;
  return `the PREPARED run was on ${prepared.system} (${prepared.surface}), and this session is ${now.system ?? "?"}${now.client ? `/${now.client}` : ""} (${now.surface}): what the person saved is there, not here. Nothing was judged. Verify on the session of that run`;
}

/**
 * Writes the receipt of one replay of `test`, read from `file` before the run.
 * A resumed or repaired run (`asked`, or the result) writes none. Throws when it cannot: the caller says so and goes on.
 */
export async function writeReceipt(state: string, file: string, test: SapTest, result: ReplayResult, write: string, now: Date = new Date(), asked: RunAsked = {}): Promise<void> {
  // A verify run: partial, yet it ends a PREPARED run of the same content at the same step (checked below).
  const verify = asked.verify === true && asked.from !== undefined && asked.repair === undefined && !result.steps.some((s) => s.repair !== undefined);
  if (partialRun(result, asked) && !verify) return;
  const { path, file: full } = await receiptOf(state, file);
  const revision = revisionOf(test);
  const before = verify ? await readAt(path, full, revision) : undefined;
  // The step the person did, not shown to be saved (replay/checks.ts): the receipt stays PREPARED, to verify again.
  if (verify && (before?.latest.status !== "prepared" || before.latest.prepared !== asked.from || result.aborted || result.steps[0]?.outcome !== "pass")) return;
  // Nor by a run on another system: that says nothing of the PREPARED one.
  const [system, client] = result.system.split("/");
  if (before && notPreparedHere(before.latest, { system, client, surface: result.surface })) return;
  privateDir(receiptsDir(state), process.platform);
  const passed = result.passed && !result.aborted;
  const status = passed ? "passed" : result.prepared ? "prepared" : "failed";
  // A verify run counts the steps the PREPARED run passed before it.
  const done = result.steps.filter((s) => s.outcome === "pass").length + (verify ? (asked.from as number) - 1 : 0);
  const context: ReceiptRun = { at: now.toISOString(), system: result.system, surface: result.surface, write, steps: { passed: done, total: test.steps.length } };
  await updateFileExclusive(
    path,
    async () => {
      // A pass of another revision is not a pass of this one.
      const lastPass = passed ? context : (await readAt(path, full, revision))?.lastPass;
      const latest = { ...context, status, ...(status === "prepared" && result.prepared ? { prepared: result.prepared.step, ...(result.prepared.before ? { before: result.prepared.before } : {}) } : {}) } as const;
      const receipt: ReplayReceipt = { file: full, revision, name: masker().text(result.name), latest, ...(lastPass ? { lastPass } : {}) };
      return `${JSON.stringify(receipt, null, 2)}\n`;
    },
    0o600,
  );
}

async function readAt(path: string, full: string, revision: string): Promise<ReplayReceipt | undefined> {
  try {
    const raw = await readRegular(path, 16_384);
    if (raw === undefined) return undefined;
    const r = receiptSchema.parse(JSON.parse(raw));
    return r.file === full && r.revision === revision ? r : undefined;
  } catch {
    return undefined;
  }
}

/** The receipt of `file` with the content `test`, or undefined when it has none for that content (or it cannot be read). */
export async function readReceipt(state: string, file: string, test: SapTest): Promise<ReplayReceipt | undefined> {
  const { path, file: full } = await receiptOf(state, file);
  return readAt(path, full, revisionOf(test));
}

/**
 * Writes receipts and never fails the replay: a receipt that cannot be
 * written is said once on stderr.
 */
export function receiptWriter(state: string | undefined, write: string, warn: (s: string) => void = (s) => process.stderr.write(`${s}\n`)) {
  let warned = false;
  /** `on`: the write setting on the session replayed, when it is not `write` (SAP_WRITE_SYSTEMS). */
  return async (file: string, test: SapTest, result: ReplayResult, asked: RunAsked = {}, on: string = write): Promise<void> => {
    if (!state) return;
    try {
      await writeReceipt(state, file, test, result, on, new Date(), asked);
    } catch (e) {
      if (!warned) warn(`sap-ui-automation: the replay result could not be saved in ${receiptsDir(state)}: ${(e as Error).message}. The library page will not show it.`);
      warned = true;
    }
  };
}
