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
import type { SapTest } from "../screen/format.js";
import type { ReplayResult } from "../record/replay.js";
import { locate, parseScreen } from "../screen/screen.js";
import { literal } from "../screen/code.js";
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
  /** A last line holds TYPED_SHOWN for the value it typed: its field shows it on the screen (typedOnce). */
  typedShown?: true;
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
  out.push(`- Failed at: ${c.where}`, `- Writes on this session: ${c.write ?? "unknown (no session was connected)"}`);
  if (c.trace) out.push(`- Trace: ${c.trace}`);
  out.push("", "## Error", "", fenced(c.error));
  if (c.step) out.push("", "## Failing step", "", c.step);
  if (c.expected || c.actual) out.push("", "## Expected and actual", "", `- Expected: ${c.expected ?? "(not known)"}`, `- Actual: ${c.actual ?? "(not known)"}`);
  if (c.status || c.screen) {
    out.push("", "## Screen at the failure", "");
    if (c.status) out.push(`Status bar: ${c.status}`, "");
    if (c.screen) out.push(fenced(c.screen));
  }
  if (c.last?.length) out.push("", "## Last SDK lines", "", ...c.last.map((l) => `- \`${l.replace(/`/g, "'")}\``), ...(c.typedShown ? ["", `\`${TYPED_SHOWN}\`: the value typed, which its field on the screen above shows.`] : []));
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

/** What stands in a last line for a value it typed that its field shows on the screen at the failure. */
export const TYPED_SHOWN = "…";

/** Fiori's compact view: `Input #<handle> "<label>": "<value>" (states)`, after a diff's mark and an indent. */
const FIORI_COMPACT = /^(?:[+~=-] )?\s*(?:POPUP )?[A-Za-z][\w.]* #(\S+)(.*)$/;

/**
 * Does the control `id` names show `v` on the screen, on its own line? The control a replay acts on (screen/screen.ts
 * locate: SAP GUI, Web GUI, DIAG, Web Dynpro, Fiori's full view), else the line of Fiori's compact view whose handle
 * is the id or its tail after "--" or "::". Another field with the same value, or the "[1]" of tbar[1], is not it.
 */
function showsTyped(screen: string, id: string, v: string): boolean {
  const c = locate(parseScreen(screen), id)?.control;
  if (c) return (c.type === "field" || c.type === "dropdown") && c.value === v;
  const want = id.trim().replace(/^#|^id=/, "");
  return screen.split("\n").some((l) => {
    const m = FIORI_COMPACT.exec(l);
    const h = m?.[1];
    if (!h || !(want === h || want.endsWith(`--${h}`) || want.endsWith(`::${h}`))) return false;
    // Its label ("Cust. Reference":), then its value in quotes.
    return `${(m[2] ?? "").replace(/^ "[^"]*":(?= |$)/, "")} `.includes(` "${v}" `);
  });
}

/**
 * A last line with the value its action typed (set, fill) as TYPED_SHOWN when the field it typed into shows that value
 * on the screen at the failure: the value is in the file once (SAP-46, defect W, live 2026-12-22: a value typed into a
 * Fiori draft was in it twice). The line as it is otherwise, and when SAP_MASK_FIELDS hides the value: writeErrorContext
 * learns it from the line and hides it on the whole page, whatever this process learned before.
 */
function typedOnce(line: string, action: Record<string, unknown> | undefined, screen: string | undefined): string {
  const v = action && (action.do === "set" || action.do === "fill") ? action.value : undefined;
  // A cell by row or column: its value is in the row, not on the line of the control the id names.
  const id = typeof action?.id === "string" && action.row === undefined && action.col === undefined ? action.id : undefined;
  if (!action || typeof v !== "string" || !v.trim() || !screen || !id || !showsTyped(screen, id, v)) return line;
  const m = masker();
  m.learnView(screen);
  if (m.action(action) !== action || m.holds(v)) return line;
  const lit = literal(v);
  const at = line.lastIndexOf(lit);
  return at < 0 ? line : `${line.slice(0, at)}${TYPED_SHOWN}${line.slice(at + lit.length)}`;
}

type Typed = { line: string; action?: Record<string, unknown> | undefined };

/** The last lines, each typed value its field shows on the screen said there only (typedOnce). */
function lastOnce(lines: Typed[], screen: string | undefined): Pick<FailureContext, "last" | "typedShown"> {
  if (!lines.length) return {};
  const last = lines.map((l) => typedOnce(l.line, l.action, screen));
  return { last, ...(last.some((l, i) => l !== lines[i]?.line) ? { typedShown: true as const } : {}) };
}

/** The SDK lines of a trace's last steps, with their actions. */
const traceLines = (t: SapTest): Typed[] =>
  t.steps.slice(-5).flatMap((s) => {
    const line = stepCode(s);
    return line ? [{ line, action: s.action }] : [];
  });

/**
 * The last steps of a trace: SDK lines, and the screen and status bar after the last one that kept them. `shows`: the
 * screen the file shows instead, when it is not the trace's own (a drift's screen now).
 */
function fromTrace(t: SapTest | undefined, shows?: { screen: string | undefined }): Pick<FailureContext, "last" | "typedShown" | "screen" | "status"> {
  if (!t?.steps.length) return {};
  const shown = [...t.steps].reverse().find((s) => s.screen);
  const last = lastOnce(traceLines(t), shows ? shows.screen : shown?.screen);
  const status = statusText([...t.steps].reverse().find((s) => s.after?.status)?.after?.status);
  return { ...last, ...(shown?.screen ? { screen: shown.screen } : {}), ...(status ? { status } : {}) };
}

/** An action's text (actionText, JSON) read back; undefined when it is no object. */
function actionOf(text: string): Record<string, unknown> | undefined {
  try {
    const a: unknown = JSON.parse(text);
    return a && typeof a === "object" && !Array.isArray(a) ? (a as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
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
  const fromT = fromTrace(o.trace, r.drift ? { screen: r.drift.screen } : undefined);
  const base = { title: [r.project && `[${r.project}]`, r.file, ...r.titlePath].filter(Boolean).join(" › ") || r.title, ...(o.at || r.file ? { file: o.at ?? r.file } : {}), error: r.error?.message ?? "failed", ...(o.write ? { write: o.write } : {}), ...(o.tracePath ? { trace: o.tracePath } : {}), ...fromT };
  const steps = o.tracePath ? [`Read its steps: \`sap-ui-automation trace steps ${quote(o.tracePath)}\`.`] : [];
  // A test of a chain needs the values of those before it. --grep matches the title path joined with spaces, anywhere
  // in it (plan): anchored, so a test whose title holds this one's ("post invoice reversal") does not run too.
  const only = r.chain ? r.chain.join(" ") : r.titlePath.join(" ") || r.title;
  const grep = only && (r.chain ? `^${regex(only)}( |$)` : `^${regex(only)}$`);
  const rerun = `Run ${r.chain ? "its chain again" : "it again alone"}: \`sap-ui-automation test ${quote(r.file)}${grep ? ` --grep ${quote(grep)}` : ""}\`.`;
  const look = "Read the screen as it is now: `sap-ui-automation look`.";
  // The run may have written: a second run could save it twice, so no command here runs the test again.
  const wrote = r.attempts.at(-1)?.noRetry;
  const again = wrote ? [] : [rerun];
  const first = wrote
    ? [`Do not run this test again yet: ${wrote}. Check in SAP first whether it saved (the screen above, then display the document). If it did, a new run saves a second one: ask the person before running it.`]
    : [];
  const d = r.drift;
  if (d) {
    // The drifted action's line as the last lines give it: its value typed said once, on the screen now.
    const code = typedOnce(d.code, (o.trace ? traceLines(o.trace) : []).find((l) => l.line === d.code)?.action, d.screen);
    const step = `sap.step ${d.step ? `"${d.step}"` : "(outside any sap.step)"}${d.ordinal > 1 ? ` (run ${d.ordinal})` : ""}, action ${d.actionIndex + 1}: \`${code}\`${d.site ? ` at ${d.site}` : ""}`;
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

/** How the failed replay ran: what its commands give again. */
export interface ReplayRun {
  /** The --session it ran on, when one was named. */
  session?: string | undefined;
}

/**
 * The flags that run a recording as this run did: its --session, and a --var for each value that is not the recorded one
 * (given, or captured before the failure, which a run resumed after it does not capture again). A secret is <value>.
 */
function replayFlags(test: SapTest, r: ReplayResult, run: ReplayRun): string {
  // The result has a secret as *** (replay.ts finish: a secret variable, or one whose name looks secret), "" when not given.
  const secret = (k: string, v: string) => test.variables[k]?.secret === true || v === "***";
  const vars = Object.entries(r.variables ?? {})
    .filter(([k, v]) => k in test.variables && (secret(k, v) ? v !== "" : v !== test.variables[k]?.value))
    .map(([k, v]) => (secret(k, v) ? `--var ${k}=<value>` : `--var ${quote(`${k}=${v}`)}`));
  return [run.session !== undefined ? `--session ${quote(run.session)}` : "", ...vars].filter(Boolean).map((f) => ` ${f}`).join("");
}

/** What an abort's text says to do: its last sentence, else what follows its colon ("...: log on first"); none when it says no remedy. */
function remedyOf(why: string): string | undefined {
  const sentences = why.split(/\.\s+/);
  if (sentences.length > 1) return sentences.at(-1);
  const colon = why.lastIndexOf(": ");
  return colon > 0 && !/^(?:could not start|the test has no variable)/.test(why) ? why.slice(colon + 2) : undefined;
}

/** The context of a failed replay of a recording. `run`: how it ran (its session), for the commands it gives. */
export function replayFailureContext(file: string, test: SapTest, r: ReplayResult, write: string, run: ReplayRun = {}): FailureContext {
  const failed = r.steps.find((s) => s.outcome === "fail");
  const recorded = failed ? test.steps[failed.n - 1] : undefined;
  const last = lastOnce(
    r.steps
      .filter((s) => s.action && s.outcome !== "skipped")
      .slice(-5)
      .map((s) => ({ line: `${s.n}. ${s.action as string}`, action: actionOf(s.action as string) })),
    r.screen,
  );
  const look = "Read the screen as it is now: `sap-ui-automation look`.";
  const base = { title: r.name, file, write, ...(r.screen ? { screen: r.screen } : {}), ...last };
  const replayIt = `sap-ui-automation replay ${quote(file)}${replayFlags(test, r, run)}`;
  if (r.aborted || !failed) {
    // The replay opens its start screen itself: what stopped it is what to do first, as its reason says.
    const why = r.aborted ?? "failed";
    const missing = /^no value for /.test(why) ? Array.from(why.matchAll(/\$\{([^}]+)\}/g), (m) => m[1] as string) : [];
    const said = remedyOf(why);
    const next = missing.length
      ? [`Give ${missing.map((n) => `\${${n}}`).join(", ")}: \`${replayIt}${missing.map((n) => ` --var ${n}=<value>`).join("")}\`.`]
      : [...(said ? [`${said.charAt(0).toUpperCase()}${said.slice(1)}.`] : []), `Then run it again: \`${replayIt}\`.`];
    return { ...base, where: "before step 1", error: why, next: [look, ...next] };
  }
  const after = recorded?.after;
  const expected = [screenLabel(after), after?.title && `"${after.title}"`, statusText(after?.status) && `status ${statusText(after?.status)}`].filter(Boolean).join(", ");
  const missed = failed.missed?.length ? { expected: failed.missed.map((m) => m.expected).join("; "), actual: failed.missed.map((m) => m.actual).join("; ") } : undefined;
  const refused = failed.phase === "refused";
  // A step this version cannot replay: done by hand, then the run goes on after it.
  const unmapped = !!recorded?.unmapped && !recorded.action;
  // Steps that may have written: sending one again could save it twice.
  const before = r.steps.filter((s) => s.mayHaveWritten && s.n !== failed.n).map((s) => s.n);
  const earlier = before.length ? [`Step ${before.join(", ")} may have written to SAP: do not replay the recording from the start again before you have checked there, it could save twice.`] : [];
  return {
    ...base,
    where: refused ? "refused by the guard" : (failed.phase ?? "step"),
    error: failed.failures.join("\n") || "failed",
    step: `Step ${failed.n}: \`${failed.action ? typedOnce(failed.action, actionOf(failed.action), r.screen) : "(check only)"}\`${recorded?.note ? ` (${recorded.note})` : ""}`,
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
      : unmapped
      ? [...earlier, look, `Do that part by hand, then go on after it: \`${replayIt} --from ${failed.n + 1}\` (writes no receipt).`, "Or record the test again without it."]
      : [...earlier, look, `Put the session on the screen step ${failed.n} expects, then resume there: \`${replayIt} --from ${failed.n}\` (writes no receipt).`, "If the recording is wrong, record it again or edit the step's checks."],
  };
}

/** The error-context path of a test result: next to its trace, else in its own output folder. */
export const testContextPath = (trace: string | undefined, dir: string): string => join(trace ? dirname(trace) : dir, ERROR_CONTEXT);
