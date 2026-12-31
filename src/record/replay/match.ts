/**
 * The screen on show against the recorded one: is it where the step led, does it say what SAP said then, does it show
 * that the step saved.
 */
import { MASKED } from "../../mask/mask.js";
import { fill, type Step } from "../../view/format.js";
import { dialogOf, type ParsedScreen } from "../../view/screen.js";
import type { StepResult } from "./result.js";

export const where = (r: { transaction?: string | undefined; program?: string | undefined; screen?: string | undefined }) => `${r.transaction ?? "?"} ${r.program ?? "?"}/${r.screen ?? "?"}`;

/** What the screen after a step must satisfy, beyond the marked checks. */
export function implicit(step: Step, screen: ParsedScreen, strict: boolean, r: StepResult, vars: Record<string, string> = {}): void {
  const was = step.after;
  const type = screen.status?.type;
  // An error is a failure unless the recording ended this step on the same error. Fiori has no status bar: an error
  // dialog or a field in error, each by itself.
  if (screen.surface === "fiori") {
    for (const e of screen.errors ?? []) if (!filled(was?.status?.text ?? "", vars).includes(e)) r.failures.push(`SAP reported an error: ${e}`);
  } else if ((type === "E" || type === "A") && !(was?.status?.type === type && sameText(was.status.text, screen.status?.text ?? "", vars)))
    r.failures.push(`SAP reported an error in the status bar: ${screen.status?.text ?? ""}`);
  if (!was) return;
  const moved = (["transaction", "program", "screen"] as const).filter((k) => was[k] && screen[k] && was[k] !== screen[k]);
  if (moved.length) (strict ? r.failures : r.warnings).push(`landed on another screen: ${where(screen)}${screen.title ? ` "${screen.title}"` : ""}, recorded ${where(was)}`);
}

/** Does SAP show the success message the recording had after this step? Numbers and variables may differ (a new document). */
export function savedAsRecorded(step: Step, screen: ParsedScreen): boolean {
  const was = step.after?.status;
  if (was?.type !== "S" || screen.status?.type !== "S" || !was.text.trim()) return false;
  const shape = was.text
    .split(/(\$\{[^}]+\}|\d+)/)
    .map((part, k) => (k % 2 ? (part.startsWith("$") ? ".+" : "\\d+") : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${shape}$`).test(screen.status.text ?? "");
}

/**
 * Can the step's own checks show that it saved (a verify run)? A check of the status bar, or a capture from it (the new
 * document number): they differ between the screen before a save and the one after it. A title, transaction, field,
 * visible, editable or text check, or a capture from the title or a field, can hold on both, and on the screen Back
 * leads to.
 */
export const savedProof = (step: Step): boolean => (step.capture ?? []).some((c) => c.from === "status") || (step.expect ?? []).some((c) => c.check === "status" || c.check === "statusType");

/** A recorded text with its variables filled in; as written when one has no value. */
export function filled(recorded: string, vars: Record<string, string>): string {
  try {
    return fill(recorded, vars);
  } catch {
    return recorded;
  }
}

/** Does a recorded text, its variables filled in, say what SAP says now? */
export const sameText = (recorded: string, now: string, vars: Record<string, string>): boolean => filled(recorded, vars) === now;

/** Is it the recorded title, but for its numbers ("Items (3)", "Items (4)")? True too when either is missing or was masked. */
export function sameButNumbers(recorded: string | undefined, now: string | undefined, vars: Record<string, string>): boolean {
  if (!recorded || !now || recorded.includes(MASKED) || now.includes(MASKED)) return true;
  const shape = (s: string) => s.replace(/\d+(?:[.,]\d+)*/g, "#");
  return shape(filled(recorded, vars)) === shape(now);
}

/** Is the screen where the step was recorded to lead? Only what the recording holds is compared. */
export function asRecorded(step: Step, screen: ParsedScreen, vars: Record<string, string>): boolean {
  const was = step.after;
  if (!was) return true;
  // Fiori: only a dialog is a place of its own (detour); a page's title holds data. A recording of 0.8.4 has no title, nor knows of dialogs.
  if (screen.surface === "fiori") return !dialogOf(screen).popup || was.title === undefined || (!!was.popup && sameButNumbers(was.title, screen.title, vars));
  const moved = (["transaction", "program", "screen"] as const).some((k) => was[k] && screen[k] && was[k] !== screen[k]);
  if (moved) return false;
  return !was.title || !screen.title || sameText(was.title, screen.title, vars);
}
