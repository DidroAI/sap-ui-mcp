/**
 * error-context.md (SAP-42): one file per failed test or replay, with what an
 * agent needs to fix it without reading the trace: the error, where it failed,
 * expected and actual, the screen and status bar at the failure, the last SDK
 * lines, the SAP_WRITE mode, and the next call to try.
 *
 *   sap-results/<test>/error-context.md        a failed `sap-ui-automation test`
 *   <state>/replays/<recording>.error-context.md  a failed `sap-ui-automation replay`
 *
 * Built only from what the run already holds (the result and its trace): it
 * reads nothing from SAP and runs nothing. Every file goes through
 * writeErrorContext, where SAP_MASK_FIELDS applies (core/mask.ts).
 */
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { atomicWrite } from "../core/files.js";
import { masker } from "../core/mask.js";
import type { SapTest } from "../record/format.js";
import type { ReplayResult } from "../record/replay.js";
import { refText } from "../sdk/lock.js";
import { screenLabel, stepCode } from "../trace/summary.js";
import type { TestResult } from "./run.js";

export const ERROR_CONTEXT = "error-context.md";

/** The fixed line: the guard is not something to get around. */
export const NO_WORKAROUND =
  "Never work around a refusal of the guard: do not reach the same write another way (another control, key, transaction or SAP_WRITE). Change the test, or leave the write to the person.";

export interface FailureContext {
  title: string;
  /** "orders.sap.ts:12:5", or the recording's path. */
  file?: string;
  /** Where it failed: check, act, landing, refused, timeout, error. */
  where: string;
  error: string;
  /** The failing step, as one line. */
  step?: string;
  expected?: string;
  actual?: string;
  status?: string;
  screen?: string;
  /** The last SDK lines before the failure, oldest first. */
  last?: string[];
  write?: string;
  trace?: string;
  next: string[];
}

/** A code fence longer than any run of backticks in `text`, so SAP text cannot close it. */
function fenced(text: string): string {
  const run = Math.max(2, ...Array.from(text.matchAll(/`+/g), (m) => m[0].length));
  const f = "`".repeat(run + 1);
  return `${f}text\n${text.replace(/\s+$/, "")}\n${f}`;
}

export function errorContextMarkdown(c: FailureContext): string {
  const out = [`# Failed: ${c.title.replace(/\s+/g, " ")}`, ""];
  if (c.file) out.push(`- File: ${c.file}`);
  out.push(`- Failed at: ${c.where}`, `- SAP_WRITE: ${c.write ?? "unknown (no session was connected)"}`);
  if (c.trace) out.push(`- Trace: ${c.trace}`);
  out.push("", "## Error", "", fenced(c.error));
  if (c.step) out.push("", "## Failing step", "", c.step);
  if (c.expected || c.actual) out.push("", "## Expected and actual", "", `- Expected: ${c.expected ?? "(not known)"}`, `- Actual: ${c.actual ?? "(not known)"}`);
  if (c.status || c.screen) {
    out.push("", "## Screen at the failure", "");
    if (c.status) out.push(`Status bar: ${c.status}`, "");
    if (c.screen) out.push(fenced(c.screen));
  }
  if (c.last?.length) out.push("", "## Last SDK lines", "", ...c.last.map((l) => `- \`${l.replace(/`/g, "'")}\``));
  out.push("", "## Next", "", ...c.next.map((n) => `- ${n}`), `- ${NO_WORKAROUND}`, "");
  return out.join("\n");
}

/**
 * Writes an error-context file (atomically, owner-only, never through a link). The one sink of this
 * file: the values of fields in SAP_MASK_FIELDS are hidden here, after the run, so it can change no verdict.
 */
export async function writeErrorContext(path: string, c: FailureContext): Promise<string> {
  const m = masker();
  await atomicWrite(path, m.text(errorContextMarkdown(m.json(c))), 0o600);
  return path;
}

/** Removes a stale error-context file (the run passed). */
export const clearErrorContext = (path: string): Promise<void> => rm(path, { force: true });

const statusText = (s: { type?: string | undefined; text: string } | undefined): string | undefined => (s && (s.type || s.text) ? `${s.type ?? ""} ${s.text}`.trim() : undefined);
const regex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const quote = (s: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The error's kind: from its name, else the first word of its stack ("Refused: ..."). */
function kindOf(e: { name?: string; stack?: string } | undefined): string {
  return e?.name ?? /^(\w+):/.exec(e?.stack ?? "")?.[1] ?? "Error";
}

/** The last steps of a trace: SDK lines, and the screen and status bar after the last one that kept them. */
function fromTrace(t: SapTest | undefined): Pick<FailureContext, "last" | "screen" | "status"> {
  if (!t?.steps.length) return {};
  const last = t.steps.slice(-5).flatMap((s) => stepCode(s) ?? []);
  const shown = [...t.steps].reverse().find((s) => s.screen);
  const status = statusText([...t.steps].reverse().find((s) => s.after?.status)?.after?.status);
  return { ...(last.length ? { last } : {}), ...(shown?.screen ? { screen: shown.screen } : {}), ...(status ? { status } : {}) };
}

export interface TestContextOptions {
  /** "orders.sap.ts:12:5", when the stack says. */
  at?: string;
  /** The SAP_WRITE the test ran under. */
  write?: string;
  /** The test's trace, read back. */
  trace?: SapTest;
  /** The trace's path as shown. */
  tracePath?: string;
}

/** The context of a failed runner test. */
export function testFailureContext(r: TestResult, o: TestContextOptions = {}): FailureContext {
  const kind = kindOf(r.error);
  const fromT = fromTrace(o.trace);
  const base = { title: [r.project && `[${r.project}]`, r.file, ...r.titlePath].filter(Boolean).join(" › ") || r.title, ...(o.at || r.file ? { file: o.at ?? r.file } : {}), error: r.error?.message ?? "failed", ...(o.write ? { write: o.write } : {}), ...(o.tracePath ? { trace: o.tracePath } : {}), ...fromT };
  const steps = o.tracePath ? [`Read its steps: \`sap-ui-automation trace steps ${quote(o.tracePath)}\`.`] : [];
  // A test of a chain needs the values of those before it.
  const only = r.chain ? r.chain.join(" ") : r.titlePath.join(" ") || r.title;
  const rerun = `Run ${r.chain ? "its chain again" : "it again alone"}: \`sap-ui-automation test ${quote(r.file)}${only ? ` --grep ${quote(regex(only))}` : ""}\`.`;
  const look = "Read the screen as it is now: `sap-ui-automation look`.";
  // The run may have written: a second run could save it twice, so no command here runs the test again.
  const wrote = r.attempts.at(-1)?.noRetry;
  const again = wrote ? [] : [rerun];
  const first = wrote
    ? [`Do not run this test again yet: ${wrote}. Check in SAP first whether it saved (the screen above, then display the document). If it did, a new run saves a second one: ask the person before running it.`]
    : [];
  const d = r.drift;
  if (d) {
    const step = `sap.step ${d.step ? `"${d.step}"` : "(outside any sap.step)"}${d.ordinal > 1 ? ` (run ${d.ordinal})` : ""}, action ${d.actionIndex + 1}: \`${d.code}\`${d.site ? ` at ${d.site}` : ""}`;
    const st = statusText(d.actual.status);
    const withStatus = (ref: string, s: { type?: string | undefined; text?: string } | undefined) => `${ref}${s?.type ? ` with status ${s.type}${s.text ? `: ${s.text}` : ""}` : ""}`;
    return {
      ...base,
      where: `drift from the lock (${d.phase})`,
      step,
      expected: withStatus(refText(d.expected.after), d.expected.after.status),
      actual: withStatus(refText(d.actual.after), d.actual.status),
      screen: d.screen,
      ...(st ? { status: st } : {}),
      next: [
        ...first,
        look,
        ...steps,
        ...(wrote ? [] : [`If this screen is right now (other data, a branch the lock has not seen), add it to the lock: \`sap-ui-automation test ${quote(r.file)} --update-locks\`.`]),
        `If this screen is wrong, fix the step at ${d.site ?? "the line above"}.`,
        ...again,
      ],
    };
  }
  if (kind === "Refused")
    return { ...base, where: "refused by the guard", next: [...first, "Read the guard's reason above: the action did not run.", "Change the test so it does not need that action, or ask the person to do it."] };
  if (kind === "TimeoutError") return { ...base, where: "timeout", next: [...first, `${look} SAP may still be busy with the last action: wait until it is not.`, ...again] };
  if (kind === "ExpectError") {
    return { ...base, where: "check", ...(r.error?.parts ?? {}), next: [...first, look, ...steps, `If SAP is right, change the expected value${o.at ? ` at ${o.at}` : ""}; if not, fix the step before the check.`, ...again] };
  }
  return { ...base, where: "error", next: [...first, look, ...steps, ...again] };
}

/** The context of a failed replay of a recording. */
export function replayFailureContext(file: string, test: SapTest, r: ReplayResult, write: string): FailureContext {
  const failed = r.steps.find((s) => s.outcome === "fail");
  const recorded = failed ? test.steps[failed.n - 1] : undefined;
  const last = r.steps.filter((s) => s.action && s.outcome !== "skipped").slice(-5).map((s) => `${s.n}. ${s.action as string}`);
  const look = "Read the screen as it is now: `sap-ui-automation look`.";
  const base = { title: r.name, file, write, ...(r.screen ? { screen: r.screen } : {}), ...(last.length ? { last } : {}) };
  if (r.aborted || !failed)
    return { ...base, where: "before step 1", error: r.aborted ?? "failed", next: [look, `Open the screen the recording starts on, then: \`sap-ui-automation replay ${quote(file)}\`.`] };
  const after = recorded?.after;
  const expected = [screenLabel(after), after?.title && `"${after.title}"`, statusText(after?.status) && `status ${statusText(after?.status)}`].filter(Boolean).join(", ");
  const missed = failed.missed?.length ? { expected: failed.missed.map((m) => m.expected).join("; "), actual: failed.missed.map((m) => m.actual).join("; ") } : undefined;
  const refused = failed.phase === "refused";
  const replayIt = `sap-ui-automation replay ${quote(file)}`;
  // Steps that may have written: sending one again could save it twice.
  const before = r.steps.filter((s) => s.mayHaveWritten && s.n !== failed.n).map((s) => s.n);
  const earlier = before.length ? [`Step ${before.join(", ")} may have written to SAP: do not replay the recording from the start again before you have checked there, it could save twice.`] : [];
  return {
    ...base,
    where: refused ? "refused by the guard" : (failed.phase ?? "step"),
    error: failed.failures.join("\n") || "failed",
    step: `Step ${failed.n}: \`${failed.action ?? "(check only)"}\`${recorded?.note ? ` (${recorded.note})` : ""}`,
    ...(expected ? { expected: `the recorded screen: ${expected}` } : {}),
    actual: failed.failures[0] ?? "failed",
    ...missed,
    next: failed.mayHaveWritten
      ? [
          `Step ${failed.n} may have written to SAP. Check there first whether it saved (the screen above, then display the document). Do not send step ${failed.n} again, alone or by replaying the recording, before you know: it could save twice.`,
          look,
          `If it saved: put the session on the screen step ${failed.n} led to, then \`${replayIt} --from ${failed.n} --verify\` judges that step without sending it and runs the steps after it.`,
          "If it did not save, ask the person before sending it again. If the recording is wrong, edit the step's checks.",
        ]
      : refused
      ? [...earlier, "Read the guard's reason above: the action did not run.", "Re-record the step without that action, or leave it to the person."]
      : [...earlier, look, `Put the session on the screen step ${failed.n} expects, then resume there: \`${replayIt} --from ${failed.n}\` (writes no receipt).`, "If the recording is wrong, record it again or edit the step's checks."],
  };
}

/** The error-context path of a test result: next to its trace, else in its own output folder. */
export const testContextPath = (trace: string | undefined, dir: string): string => join(trace ? dirname(trace) : dir, ERROR_CONTEXT);
