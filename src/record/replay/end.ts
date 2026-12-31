/**
 * The end of a step, and of the run: why it stopped, the screen it stopped on, the way back out of the transaction, and
 * the result.
 */
import { SECRET_NAME } from "../../act/ledger.js";
import { normalizeAction } from "../../guard/action.js";
import { compact } from "../../view/compact.js";
import { duration } from "../../view/format.js";
import { parseScreen } from "../../view/screen.js";
import { odataBefore } from "../odata-proof.js";
import { propose, type Repair, RepairRefused } from "../repair.js";
import { popupOf } from "./popups.js";
import { hideSecrets, realVariables, type ReplayResult, sentSteps } from "./result.js";
import type { Run, At, StepRun } from "./run.js";
import { first, guarded, GuardRefusal, NoAnswer, noAnswerText } from "./send.js";
import { closeFioriPopups, openable } from "./start.js";

/** Over twice as long as recorded and over a second more: worth saying, not failing. */
const SLOWER_FACTOR = 2;
const SLOWER_MS = 1000;

/** The note for an action that took much longer than when it was recorded, if it did. */
export function slowerNote(actMs: number | undefined, recordedMs: number | undefined): string | undefined {
  if (actMs === undefined || recordedMs === undefined) return undefined;
  if (actMs <= recordedMs * SLOWER_FACTOR || actMs - recordedMs <= SLOWER_MS) return undefined;
  return `the action took ${duration(actMs)}, ${(actMs / Math.max(recordedMs, 1)).toFixed(1)}x the ${duration(recordedMs)} recorded`;
}

/** What stopped the step (`undefined`: said in its failures already): PREPARED at a write with writes off, a repair refused, no answer of SAP, or an error. */
export async function stepStopped(run: Run, at: At, s: StepRun, e: unknown): Promise<void> {
  const { driver, policy, options, test, vars, result } = run;
  const { i, step, r, answer } = s;
  if (e instanceof GuardRefusal && !r.repair) s.phase = "refused";
  // A write with writes off: the run is PREPARED here, not failed. The rest is the person's (and a verify run's).
  if (e instanceof GuardRefusal && e.prepared && !r.repair && !r.failures.length) {
    r.outcome = "prepared";
    r.prepared = e.prepared;
    result.prepared = { step: i + 1, press: e.prepared };
    // The CLI, on Fiori: what SAP has, before the person's Save, of the values the steps set (GETs, SAP-245).
    if (options.odata === true && at.screen.surface === "fiori") {
      const before = await odataBefore(driver, policy, test, i, at.screen, vars).catch(() => undefined);
      if (before) result.prepared.before = before;
    }
  } else if (e instanceof RepairRefused) {
    if (r.repair) r.repair.outcome = "refused";
    r.failures.push(`the repair was refused: ${e.message}`);
  } else if (e instanceof NoAnswer) {
    // Sent, and not answered: no check, no step and no /n after it.
    s.phase = "landing";
    at.stays = true;
    answer.lost();
    r.failures.push(step.action ? noAnswerText(e, i + 1, r.mayHaveWritten === true) : e.message);
  }
  else if (e !== undefined) r.failures.push(first(e));
}

/** Closes the step's result: its times, its repair, the screen it failed on, and whether it may have written. */
export async function endStep(run: Run, at: At, s: StepRun): Promise<void> {
  const { driver, recorded, options, test, sent, result, seen } = run;
  const { i, step, r, s0, repair, answer, heard, fresh } = s;
  r.ms = Date.now() - s0;
  if (step.ms !== undefined) r.recordedMs = step.ms;
  const slower = fresh ? undefined : slowerNote(r.actMs, step.ms);
  if (slower) r.slower = slower;
  if (r.repair) {
    if (r.failures.length) {
      if (r.repair.outcome !== "refused") r.repair.outcome = "failed";
      r.repair.problem = r.failures[0] ?? "";
    } else {
      r.repair.outcome = "repaired";
      result.proposal = propose(recorded, test, i, repair as Repair, s.added, s.captured);
    }
  }
  if (r.failures.length || r.outcome === "prepared") {
    if (r.outcome !== "prepared") {
      r.outcome = "fail";
      r.phase = s.phase;
    }
    at.failed = true;
    const full = await driver.look({ compact: false }).catch(() => undefined);
    seen.view = full;
    if (full) heard(parseScreen(full));
    if (full) {
      result.screenFull = full;
      result.screen = compact(full);
    }
  }
  if (r.mayHaveWritten) sent.set(i + 1, { n: i + 1, ...answer.state() });
  options.onStep?.(r);
}

/** After a failure, leaves the transaction, unless the run was asked to stay or its screen is somebody's still. */
export async function leave(run: Run, at: At): Promise<void> {
  const { driver, policy, options, info, result, seen, readNow } = run;
  // PREPARED stays on the write screen: its input is what the person saves.
  if (at.failed && !at.stays && !result.prepared && (options.leaveOnFailure ?? true) && info.surface !== "webdynpro") {
    // Fiori: the popup it stopped on is closed, and the app left for the launchpad's home page. Input the launchpad knows of
    // keeps the app open (its question is answered Cancel, surfaces/fiori/opener.ts open), and a draft stays on the server.
    if (info.surface === "fiori")
      await readNow()
        .then((s) => closeFioriPopups(run, s, () => {}))
        .then((s) => (popupOf(s) || !openable(s.transaction) || /^Shell-home$/i.test(s.transaction) ? undefined : guarded(driver, policy, seen, normalizeAction({ do: "open", app: "#Shell-home" }))))
        .catch(() => {});
    else await guarded(driver, policy, seen, normalizeAction({ do: "okcode", value: "/n" })).catch(() => {});
  }
}

/** The run's answer, whole or `aborted` before its first step: secrets hidden, with what a later run goes on with kept beside it. */
export function finish(run: Run, aborted?: string): ReplayResult {
  const { t0, test, from, given, vars, captures, captured_, sent, result } = run;
  if (aborted) result.aborted = aborted;
  const missed = [...captures].filter((v) => !captured_.has(v) && !(v in given));
  if (missed.length) result.notCaptured = missed;
  result.passed = !aborted && result.steps.length === test.steps.length - (from - 1) && result.steps.every((s) => s.outcome === "pass");
  result.ms = Date.now() - t0;
  // A secret given to the run (a password) is never in what it answers: not in the steps, the variables or a report.
  const secret = (k: string) => test.variables[k]?.secret === true || SECRET_NAME.test(k);
  const shown = hideSecrets(result, Object.entries(vars).filter(([k]) => secret(k)).map(([, v]) => v));
  shown.variables = Object.fromEntries(Object.entries(shown.variables).map(([k, v]) => [k, secret(k) && v !== "" ? "***" : v]));
  // The real values, for the next file of a replayAll: only what is answered is masked.
  realVariables.set(shown, { ...vars });
  sentSteps.set(shown, [...sent.values()]);
  return shown;
}
