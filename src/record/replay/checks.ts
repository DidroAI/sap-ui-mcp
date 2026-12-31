/**
 * What a step is judged by once SAP has answered: the screen it led to, a save done by hand, its captures and its
 * checks.
 */
import { sessionRefusal } from "../../guard/guard.js";
import type { Step } from "../../view/format.js";
import { captureValue, evaluate, evaluateCell } from "../checks.js";
import { odataProof, type SaveProof } from "../odata-proof.js";
import { applyCapture } from "../repair.js";
import { asRecorded, implicit, savedAsRecorded, savedProof } from "./match.js";
import { confirming, popupOf } from "./popups.js";
import type { Run, At, StepRun } from "./run.js";

/** A verify run on Fiori after the save's toast went (UI5 shows it some seconds). */
const TOAST_GONE = "--verify cannot see a save on Fiori once its toast is gone (it shows for some seconds): check the object in the app, or replay with writes on";
/** The same, when the object was read by OData and that could not show the save either (SAP-245). */
const toastGone = (proof: SaveProof | undefined): string =>
  proof?.kind === "unproven" ? `--verify cannot see a save on Fiori once its toast is gone (it shows for some seconds), and OData could not show it: ${proof.why.replace(/\.$/, "")}. Check the object in the app, or replay with writes on` : TOAST_GONE;

/** Judges the screen the step led to; a step done by hand (verify) also by whether anything shows that it was saved. */
export async function judgeStep(run: Run, at: At, s: StepRun): Promise<void> {
  const { driver, policy, options, test, vars, strict, diag } = run;
  const { i, step, r, byHand } = s;
  const landed = sessionRefusal(policy, await driver.refresh());
  if (landed) r.failures.push(`this led to a transaction the replay may not work in: ${landed}`);
  // The recording had popups here that the next steps confirm, and SAP showed none this time:
  // the step is judged by where those steps led.
  let judged = step;
  if (!asRecorded(step, at.screen, vars) && !popupOf(at.screen)) {
    let j = i + 1;
    while (test.steps[j] && confirming(test.steps[j] as Step, diag)) j++;
    const last = test.steps[j - 1];
    if (j > i + 1 && last && asRecorded(last, at.screen, vars)) judged = { ...step, ...(last.after ? { after: last.after } : {}) };
  }
  if (!r.failures.length) implicit(judged, at.screen, strict, r, vars);
  // Fiori, the toast gone: the object the page shows, as SAP has it now, holds what the steps before set, or not.
  // A GET only, through the guard (odata-proof.ts); asked for by the CLI's --verify, never by sap_replay.
  if (byHand && options.odata === true && at.screen.surface === "fiori" && !at.screen.status?.text && !r.failures.length) {
    s.proof = await odataProof(driver, policy, test, i, at.screen, vars, options.saveBefore);
    if (s.proof.kind === "differs") {
      r.failures.push(...s.proof.failures);
      (r.missed ??= []).push(...s.proof.missed);
    }
  }
  // The step the person did: the screen it led to is no proof of a save (Back leads there too), nor is a title,
  // transaction, field, visible or editable check, or a capture from the title or a field, which holds there too,
  // and on the PREPARED screen where a save does not change screens. A status check, a capture from the status
  // bar, the success message the recording had, or on Fiori the OData read above, is.
  if (byHand && !r.failures.length && !savedProof(step) && !savedAsRecorded(judged, at.screen) && s.proof?.kind !== "saved") {
    const was = judged.after?.status;
    const fiori = at.screen.surface === "fiori";
    r.failures.push(
      `nothing shows that step ${i + 1} was saved: SAP shows ${at.screen.status?.text ? `"${at.screen.status.text}"` : "no message"}${was?.type === "S" ? `, the recording "${was.text}"` : ""}, and the step has no status check or capture from the ${fiori ? "toast" : "status bar"} that would. ${fiori && !at.screen.status?.text ? toastGone(s.proof) : "Save it and verify again, or replay with writes on"}`,
    );
  }
  // Still on the screen the PREPARED run stopped on, where the save leads elsewhere: the person has not saved yet.
  const prior = test.steps[i - 1];
  if (byHand && r.failures.length && prior && asRecorded(prior, at.screen, vars) && !asRecorded(judged, at.screen, vars))
    r.failures.unshift('not saved yet: save it in SAP, then run --verify again ("verify" in sap_replay)');
}

/** Takes the step's captures, then runs its checks. */
export async function checkStep(run: Run, at: At, s: StepRun): Promise<void> {
  const { test, vars, captured_, lookAtRows } = run;
  const { i, step, r, repair, byHand } = s;
  // A capture a repair adds: the step and the steps after it now hold the variable where they held the recorded number.
  if (repair?.capture) {
    s.captured = applyCapture(test, i, repair, at.screen, vars);
    if (r.repair) r.repair.captured = `\${${repair.capture.var}} = "${s.captured.now}" (recorded "${s.captured.recorded}")`;
  }
  // The save shown by OData, the toast gone: what would be read from the toast is not (SAP-245).
  const gone = s.proof?.kind === "saved";
  const fromToast = new Set<string>();
  if (s.proof?.kind === "saved") {
    r.passed.push(s.proof.text);
    if (s.proof.skipped.length) r.warnings.push(`not compared by OData: ${s.proof.skipped.join("; ")}`);
  }
  // Captures first: a check on the same step may use what was captured.
  for (const c of step.capture ?? []) {
    if (gone && c.from === "status") {
      fromToast.add(c.var);
      // The steps after it would run with the recorded value: another document than the one saved.
      if (test.steps.slice(i + 1).some((s) => JSON.stringify(s).includes(`\${${c.var}}`))) r.failures.push(`\${${c.var}} comes from the toast, which is gone, and a step after this one uses it: ${TOAST_GONE}`);
      else r.warnings.push(`\${${c.var}} not captured: the toast is gone`);
      continue;
    }
    const got = captureValue(at.screen, c, vars);
    if ("error" in got) {
      r.failures.push(got.error);
      (r.missed ??= []).push({ expected: `a value for \${${c.var}}${c.pattern ? ` that matches ${c.pattern}` : ""}`, actual: got.error });
    }
    else {
      vars[c.var] = got.value;
      captured_.add(c.var);
      r.passed.push(`\${${c.var}} = "${got.value}"`);
    }
  }
  for (const c of step.expect ?? []) {
    const uses = [...fromToast].find((x) => JSON.stringify(c).includes(`\${${x}}`));
    if (gone && (c.check === "status" || c.check === "statusType" || uses)) {
      r.warnings.push(`not checked, the toast is gone: ${c.check}${c.id ? ` ${c.id}` : ""} ${c.op} "${c.value}"${uses ? ` (it uses \${${uses}}, from the toast)` : ""}`);
      continue;
    }
    const v = c.check === "cell" ? await evaluateCell(lookAtRows, c, vars) : evaluate(at.screen, c, vars);
    (v.ok ? r.passed : r.failures).push(v.text);
    if (v.missed) (r.missed ??= []).push(v.missed);
    if (v.ok && v.relocated) r.warnings.push(`${c.id} was found as ${v.relocated}`);
  }
  // Fiori shows a save's toast for some seconds only, and nothing else on the page tells a save from a cancel.
  if (byHand && r.failures.length && at.screen.surface === "fiori" && !at.screen.status?.text && savedProof(step) && !gone && s.proof?.kind !== "differs") r.failures.push(toastGone(s.proof));
}
