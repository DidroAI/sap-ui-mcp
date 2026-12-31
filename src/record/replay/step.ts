/**
 * One step of a replay: its repair, its control found on the screen, the action sent through the guard, and the windows
 * SAP shows after it.
 */
import { actionText, normalizeAction, type NormalizedAction } from "../../guard/action.js";
import { writesOn } from "../../guard/guard.js";
import { fioriControl } from "../../view/fiori-screen.js";
import { actionWith, type Step } from "../../view/format.js";
import { locate } from "../../view/screen.js";
import { type Repair, repairRefusal, RepairRefused, runRepairActions } from "../repair.js";
import { placeRow, RowNotFound } from "../rows.js";
import { checkStep, judgeStep } from "./checks.js";
import { endStep, stepStopped } from "./end.js";
import { asRecorded, filled, sameText } from "./match.js";
import { a, confirming, detour, MAX_DETOURS } from "./popups.js";
import type { StepResult } from "./result.js";
import { type At, type Run, type StepRun, stepRun } from "./run.js";
import { damagedText, GuardRefusal, undamaged } from "./send.js";
import { ready } from "./start.js";

/**
 * Whether a recording's `recorded.by` ("sap-ui-automation 0.9.0", "... (cli)") names a version before 0.9.1, when
 * "row" on a scrolled SAP GUI list was the row on the screen (SAP-253). A file that names none is taken as written now.
 */
function screenRowsFrom(by: string | undefined): boolean {
  const m = /\b(\d+)\.(\d+)\.(\d+)\b/.exec(by ?? "");
  if (!m) return false;
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return major === 0 && (minor < 9 || (minor === 9 && patch < 1));
}

/** The repair of the step the run resumed at, carried out under its rules (repair.ts). Throws when it is refused or does not work. */
async function repairStep(run: Run, at: At, s: StepRun, repair: Repair): Promise<void> {
  const { driver, policy, options, test, from, vars, sent } = run;
  const { i, step, r, answer, readStep, send } = s;
  r.repair = { why: repair.why, outcome: "refused", did: [], ...(repair.place ? { place: repair.place } : {}) };
  const no = repairRefusal(step, repair, test, sent.has(from));
  if (no) throw new RepairRefused(no);
  // A screen whose ways on decide what is saved is the person's to answer, as in a replay without a repair.
  const open = detour(at.screen);
  if (open?.kind === "choice" && options.choices !== "continue")
    throw new RepairRefused(`SAP shows ${a(open.what)} that offers a choice (${(open.ways ?? []).join("; ")}): which one is taken decides what is saved, so a repair does not take it. Record the test on data that shows this screen`);
  if (repair.actions?.length) {
    const run = await runRepairActions(driver, test, step, repair, vars, at.screen, send, readStep, test.steps[i - 1], () => writesOn(policy, driver.info), answer).catch((e) => {
      // An action SAP did not take: the repair was tried and did not work.
      if (!(e instanceof RepairRefused) && !(e instanceof GuardRefusal) && r.repair) r.repair.outcome = "failed";
      throw e;
    });
    at.screen = run.screen;
    s.added = run.steps;
    r.repair.did = run.did;
  }
  r.repair.outcome = "failed";
  s.runs = repair.place === "before";
}

/** Finds the step's control on the screen, sends its action and reads the screen after it. Nothing is sent where that control, row or popup is another one now. Returns the action. */
async function sendStep(run: Run, at: At, s: StepRun, recordedAction: NonNullable<Step["action"]>): Promise<NormalizedAction> {
  const { test, vars, diag, lookAtRows } = run;
  const { i, step, r, byHand, readStep, send, fresh } = s;
  let action = actionWith(recordedAction, vars);
  // As the report shows it: a Web Dynpro step with its recorded handle, not the stable id it runs with.
  const written = action;
  // The screen may have moved the control: find it by its field name before giving up on the id.
  if (s.runs && action.id && step.target) {
    const found = locate(at.screen, step.target.id) ?? locate(at.screen, action.id);
    // Web Dynpro: the recorded handle, read through the stable id it stood for when that control is on the screen.
    if (at.screen.surface === "webdynpro" && found) {
      if (found.control.id !== step.target.id && found.control.id.toLowerCase() !== step.target.id.toLowerCase())
        r.warnings.push(`${step.target.id} is not on the screen: ${String(action.id)} names ${found.control.id} now`);
      if (found.control.id !== action.id) action = normalizeAction({ ...action, id: found.control.id });
    } else if (found && found.by !== "exact") {
      r.warnings.push(`${step.target.id} was found as ${found.control.id} (same field name)`);
      action = normalizeAction({ ...action, id: found.control.id });
    }
  }
  // Fiori: the one control of the recorded class and label in the app on screen, never another one an id UI5
  // numbered names now (SAP-51). None or several: nothing is sent.
  if (s.runs && action.id && at.screen.surface === "fiori") {
    const found = fioriControl(at.screen, step, String(action.id), (x) => filled(x, vars));
    if (found && "why" in found) {
      r.action = actionText(action);
      r.failures.push(found.why);
      throw undefined;
    }
    if (found && found.id !== action.id) action = normalizeAction({ ...action, id: found.id });
  }
  // A classic list's line by "row", recorded by SAP GUI scripting before 0.9.1: with the list scrolled, that was the
  // row on the screen; it is the row of the whole list now (SAP-253), another line. Never sent to it: the step fails.
  if (s.runs && action.row !== undefined && !diag && test.recorded.surface === "sapgui" && screenRowsFrom(test.recorded.by)) {
    const list = typeof action.id === "string" ? locate(at.screen, action.id)?.control : undefined;
    const first = list?.type === "list" ? Number(/\bfirst (\d+)/.exec(list.rest)?.[1] ?? 0) : 0;
    if (first > 0) {
      r.action = actionText(action);
      r.failures.push(
        `step ${i + 1} was recorded by ${test.recorded.by}, when "row" on a scrolled list counted the rows on the screen; it counts the list's rows from its top now, so row ${String(action.row)} is another line. Nothing was sent. Record the steps again, or set "row" in this step to the number the view gives that line now`,
      );
      throw undefined;
    }
  }
  // A row by its recorded cells: the row they name now (sorted, new lines). None or several: nothing is sent.
  if (s.runs && step.row) {
    try {
      const placed = await placeRow(lookAtRows, step, action, vars, { screen: at.screen, typed: at.typed });
      action = placed.action;
      if (placed.moved) r.warnings.push(placed.moved);
    } catch (e) {
      if (!(e instanceof RowNotFound)) throw e;
      r.action = actionText(action);
      r.failures.push(e.message);
      throw undefined;
    }
  }
  r.action = actionText(at.screen.surface === "webdynpro" ? written : action);
  // The recording confirmed an Information popup here that SAP did not show this time: nothing to answer.
  const confirms = confirming(step, diag);
  // On the DIAG method a popup is named by its place only (wnd[1]): the one on show must be the one recorded.
  const recordedPopup = diag ? step.on?.popup : undefined;
  const shown = recordedPopup ? at.screen.windows.find((w) => w.id === recordedPopup) : undefined;
  const other = !!shown && !!step.on?.title && !!shown.title && !sameText(step.on.title, shown.title, vars);
  if (s.runs && confirms && !at.screen.windows.some((w) => w.id === confirms)) {
    // Its action is not sent; the screen is judged and its checks run as for any step (where the Continue would have led).
    r.warnings.push(`the recording confirmed a popup here ("${step.on?.title ?? ""}") that SAP did not show this time: its answer was not sent`);
    s.runs = false;
  } else if (s.runs && recordedPopup && (!shown || other)) {
    // A question's answer (or a popup not known to be a plain message) is never skipped, nor given to another popup.
    r.failures.push(
      other
        ? `the recording answered the popup "${step.on?.title ?? ""}" here, and SAP shows the popup "${shown?.title ?? ""}" instead: nothing was pressed`
        : `the recording answered the popup "${step.on?.title ?? ""}" here (${actionText(action)}), and SAP did not show it this time. An answer to a question is never skipped, so the step fails: look at what changed in the steps before it`,
    );
    throw undefined;
  }
  if (byHand) r.warnings.push("done by hand before this run: not sent, judged where it led");
  if (s.runs) {
    const a0 = Date.now();
    await send(action, undefined, step, fresh).catch((e) => {
      // Not opened (unsaved input, a refusal): the page is still the user's, and is not left either.
      if (fresh) at.stays = true;
      throw e;
    });
    at.typed = /^(set|check|combo)$/.test(String(action.do));
    r.actMs = Date.now() - a0;
    at.screen = await readStep();
  }
  return action;
}

/** The screen the step led to, read whole, past the windows that only inform. `timeout`: the step's own, in seconds. */
async function landStep(run: Run, at: At, s: StepRun, timeout: unknown): Promise<void> {
  const { options, vars, strict } = run;
  const { step, r, readStep, send, fresh } = s;
  s.phase = "landing";
  if (fresh) ready(at.screen);
  // A screen with bytes lost on the way is not judged: the next whole one is waited for.
  const whole = await undamaged(readStep, at.screen, timeout, options.pollMs);
  if (!whole) {
    r.failures.push(damagedText(r));
    throw undefined;
  }
  at.screen = whole;
  // Windows SAP showed that the recording does not have here: passed when they only inform, else the step fails.
  for (let k = 0; k < MAX_DETOURS && !asRecorded(step, at.screen, vars); k++) {
    const d = detour(at.screen);
    if (!d) break;
    if (d.kind === "stop" || !d.action) {
      // Fiori: a dialog was recorded here too, another one. Its buttons can have the same generated ids.
      if (at.screen.surface === "fiori" && step.after?.popup) {
        const other = `SAP showed ${a(d.what)} here, the recording "${step.after.title ?? ""}"`;
        if (strict) r.failures.push(`${other}. Record the test on data that shows this window, or run it with --loose ("screens":"loose") to go on`);
        else r.warnings.push(other);
        break;
      }
      r.failures.push(`SAP showed ${a(d.what)} that the recording does not have here. The replay answers only popups that inform (a Continue button, no question): record the test on data that shows this window, or answer it and run the steps after it by hand`);
      break;
    }
    if (d.kind === "choice" && options.choices !== "continue") {
      r.failures.push(
        `SAP showed ${a(d.what)} that the recording does not have here. It offers a choice (${(d.ways ?? []).join("; ")}), and which one is taken decides what is saved, so the replay pressed nothing. Record the test on data that shows this screen, or run the replay with "choices":"continue" to go on with ${d.answer?.replace(/^pressed /, "") ?? "Continue"} (the result then says so)`,
      );
      break;
    }
    await send(d.action);
    at.typed = false;
    r.warnings.push(`SAP showed ${a(d.what)} that the recording does not have: the replay ${d.answer}${d.kind === "choice" ? ', as "choices":"continue" asked; what was saved may differ from the recording' : ""}`);
    at.screen = await readStep();
    const after = await undamaged(readStep, at.screen, timeout, options.pollMs);
    if (!after) {
      r.failures.push(damagedText(r));
      throw undefined;
    }
    at.screen = after;
  }
}

/** Runs step `i` of the test and puts its result in the run's. After a step that failed it is only listed, as skipped. */
export async function replayStep(run: Run, at: At, i: number, step: Step): Promise<void> {
  const { options, test, result, readNow } = run;
  const r: StepResult = { n: i + 1, outcome: "pass", ms: 0, failures: [], warnings: [], passed: [], ...(step.note ? { note: step.note } : {}) };
  result.steps.push(r);
  if (at.failed) {
    r.outcome = "skipped";
    if (step.action) r.action = actionText(step.action as NormalizedAction);
    return;
  }
  const s = stepRun(run, at, i, step, r);
  const { repair } = s;
  try {
    if (repair) await repairStep(run, at, s, repair);
    // A person did something here that this version cannot turn into an action: never skipped silently.
    if (step.unmapped && !step.action) {
      r.failures.push(`step ${i + 1} was recorded from what ${test.recorded.surface === "sapgui" ? "SAP GUI's recorder wrote" : "Web GUI sent"} (${step.unmapped}), which this version cannot replay. Do that part by hand and run the replay again from the next step ("from"), or record it again without it`);
      throw undefined;
    }
    if (step.action) {
      const action = await sendStep(run, at, s, step.action);
      await landStep(run, at, s, action.timeout);
      await judgeStep(run, at, s);
    } else if (!repair) {
      at.screen = await readNow();
      const whole = await undamaged(readNow, at.screen, undefined, options.pollMs);
      if (!whole) {
        r.failures.push(damagedText(r));
        throw undefined;
      }
      at.screen = whole;
    }
    // On the wrong screen or after an error, the marked checks would only repeat the failure.
    if (r.failures.length) throw undefined;
    s.phase = "check";
    await checkStep(run, at, s);
  } catch (e) {
    await stepStopped(run, at, s, e);
  }
  await endStep(run, at, s);
}
