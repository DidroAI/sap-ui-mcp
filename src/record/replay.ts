/**
 * Runs a recorded test again, with no model, through the same driver and
 * the same guard as `sap_act`.
 *
 * For each step: fill in the variables, find the control (by its recorded
 * id, else by its field name if the screen moved it), ask the guard, run
 * the action, read the screen, then check it:
 *   - the status bar shows no error or abort message (unless the recording did);
 *   - the screen is the recorded one (program and screen number, transaction);
 *   - every check marked on the step holds;
 *   - every capture finds its value, which later steps use.
 * The first failing step stops the run; the steps after it are skipped. The
 * result carries the screen at the failure and the phase the step failed in.
 *
 * A run can resume at the failed step (`from`), on the screen as it is, with
 * a repair for that one step (repair.ts): the repair is carried out under
 * its rules, the step is judged by what the recording expected, and the
 * steps after it run as recorded. The result then holds what the repair did
 * and a proposed test. No model is called here.
 *
 * The parts are in replay/: what they share (run.ts), the clean start (start.ts), a step (step.ts), the guard and the
 * driver (send.ts), popups (popups.ts), the screen against the recorded one (match.ts), what a step is judged by
 * (checks.ts), the end (end.ts), the result (result.ts) and its text (report.ts).
 */
import type { Driver } from "../core/types.js";
import type { Policy } from "../guard/guard.js";
import type { SapTest } from "../view/format.js";
import type { ParsedScreen } from "../view/screen.js";
import { finish, leave } from "./replay/end.js";
import { realVariables, type ReplayOptions, type ReplayResult } from "./replay/result.js";
import { type At, replayRun } from "./replay/run.js";
import { Abort, first, NoAnswer } from "./replay/send.js";
import { cleanStart, notStarted } from "./replay/start.js";
import { replayStep } from "./replay/step.js";

// What the rest of src, the package and the tests take from a replay.
export { cancelPopup, detour, OPTIONAL_SCREENS, popupOf } from "./replay/popups.js";
export { openable } from "./replay/start.js";
export { slowerNote } from "./replay/end.js";
export { hideSecrets, realVariablesOf, type ReplayOptions, type ReplayResult, type SentStep, sentOf, type StepResult } from "./replay/result.js";
export { junit, resultText, xml } from "./replay/report.js";

/** @experimental */
export async function replay(driver: Driver, policy: Policy, recorded: SapTest, options: ReplayOptions = {}): Promise<ReplayResult> {
  const run = await replayRun(driver, policy, recorded, options);
  const { test, resumed, from, readNow } = run;
  const no = notStarted(run);
  if (no) return finish(run, no);

  let screen: ParsedScreen;
  try {
    screen = await readNow();
    if (screen.logon) return finish(run, "the session is on the logon screen: log on first");
    // A resumed run goes on from the screen as it is: what is open there is the step's business.
    if (!resumed) screen = await cleanStart(run, screen);
  } catch (e) {
    return finish(run, e instanceof Abort || e instanceof NoAnswer ? e.message : `could not start: ${first(e)}`);
  }
  const at: At = { screen, failed: false, typed: false, stays: false };
  for (const [i, step] of test.steps.entries()) {
    if (i < from - 1) continue;
    await replayStep(run, at, i, step);
  }
  await leave(run, at);
  return finish(run);
}

/**
 * Runs several tests in order on one session; what one captures, the next can use. Stops at the first that fails.
 * @experimental
 */
export async function replayAll(driver: Driver, policy: Policy, tests: SapTest[], options: ReplayOptions = {}): Promise<ReplayResult[]> {
  const out: ReplayResult[] = [];
  let carried: Record<string, string> = { ...(options.variables ?? {}) };
  for (const t of tests) {
    const mine = Object.fromEntries(Object.entries(carried).filter(([k]) => k in t.variables));
    const r = await replay(driver, policy, t, { ...options, variables: mine });
    out.push(r);
    if (!r.passed) break;
    carried = { ...carried, ...(realVariables.get(r) ?? r.variables) };
  }
  return out;
}
