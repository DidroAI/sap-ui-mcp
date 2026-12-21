/**
 * A `*.sap.ts` test: the recording written with the scripting API (src/sdk),
 * run by `sap-ui-automation/test`.
 *
 *   steps      one SDK line each (sdk/code.ts `codeOf`)
 *   variables  `const vars = {...}` with the recorded values; written
 *              `${vars.order}` where they were typed or expected
 *   captures   `const order = ...` read from the status bar, a field or the
 *              title, with the recorded pattern; later steps use `${order}`
 *   checks     `await expect(...)`: they wait, as a replay's checks do not
 *   notes      comments
 *
 * A step that confirmed a popup that only informs (`on.message`) is run only
 * when that popup is there: a replay skips it when SAP does not show it
 * again, and so does the test.
 *
 * Not written: the checks a replay makes on its own after every step (no
 * error in the status bar, the recorded screen). The test checks what the
 * recording marked, as a hand-written test would.
 */
import type { NormalizedAction } from "../../core/action.js";
import { codeOf, draftTest, literal } from "../../sdk/code.js";
import type { Capture, SapTest, Step } from "../format.js";
import { inputsOf } from "../format.js";
import { checkLine, comment, groups, reading, type Refs, regex, rowLine, secretChecks, startLine, TAKEN, varValue, withRefs } from "./sap-ts-lines.js";
import { exportTidy } from "./sap-ts-tidy.js";
import { oneLine, refuseUnmapped } from "./words.js";

const q = literal;

/** A capture: the line that reads it and, with a pattern, the one that makes sure it was found. */
function captureLines(c: Capture, refs: Refs, local: Set<string>): string[] {
  const target = local.has(c.var) ? `const ${c.var}` : (refs.get(c.var) as string);
  if (!c.pattern) {
    const read = c.from === "field" ? reading(c) : `(${reading(c)}).trim()`;
    return [`${target} = ${read};`];
  }
  const g = groups(c.pattern) > 0 ? 1 : 0;
  const name = local.has(c.var) ? c.var : (refs.get(c.var) as string);
  return [`${target} = ${regex(c.pattern, refs)}.exec(${reading(c)})?.[${g}] ?? "";`, `expect(${name}).toBeTruthy();`];
}

/** The SDK line(s) of a step's action, guarded when it confirms a popup SAP may not show again. */
function actionLines(s: Step, refs: Refs): string[] {
  if (!s.action) return [];
  const line = rowLine(s, refs) ?? withRefs(codeOf(s.action as NormalizedAction), refs);
  if (!s.on?.message || !s.on.popup) return [line];
  const id = typeof s.action.id === "string" ? s.action.id : "";
  const there = id.startsWith(`${s.on.popup}/`) ? `await sap.control(${q(id)}).exists()` : `(await sap.screen()).windows.some((w) => w.id === ${q(s.on.popup)})`;
  return [`// a popup that only informs${s.on.title ? ` ("${oneLine(s.on.title)}")` : ""}: SAP may not show it again`, `if (${there}) ${line}`];
}

export interface SapTsOptions {
  /** Where the test imports from; default the package's test entry. */
  from?: string;
  /** Tidy the recording first (record/tidy.ts) and write it as a person would: see `exportTidy`. */
  tidy?: boolean;
}

/** The recording as a `*.sap.ts` test. */
export function exportSapTs(test: SapTest, options: SapTsOptions = {}): string {
  refuseUnmapped(test);
  if (options.tidy) return exportTidy(test, options).text;
  const inputs = new Set(inputsOf(test));
  const times = new Map<string, number>();
  for (const s of test.steps) for (const c of s.capture ?? []) times.set(c.var, (times.get(c.var) ?? 0) + 1);
  // A value captured once, not given from outside, under a free name: a `const` at the step that reads it.
  const local = new Set([...times].filter(([v, n]) => n === 1 && !inputs.has(v) && !TAKEN.has(v)).map(([v]) => v));
  const refs: Refs = new Map();
  const kept = Object.entries(test.variables).filter(([k]) => !local.has(k));
  for (const [k] of kept) refs.set(k, `vars.${k}`);

  const lines: string[] = [];
  if (kept.length) lines.push("const vars = {", ...kept.flatMap(([k, v]) => [...(v.description ? comment(v.description).map((l) => `  ${l}`) : []), `  ${k}: ${varValue(k, v)},`]), "};", ...secretChecks(kept));
  // A replay opens the start transaction fresh when the recording does not begin with an okcode: so does the test.
  const start = startLine(test);
  if (start) lines.push(start);
  for (const s of test.steps) {
    if (s.note) lines.push(...comment(s.note));
    lines.push(...actionLines(s, refs));
    // Captures first, as a replay does: a check on the same step may use what was captured.
    for (const c of s.capture ?? []) {
      lines.push(...captureLines(c, refs, local));
      if (local.has(c.var)) refs.set(c.var, c.var);
    }
    for (const c of s.expect ?? []) lines.push(checkLine(c, refs));
  }

  const r = test.recorded;
  const where = `${r.surface}${r.method ? ` (${r.method})` : ""}${r.system ? ` ${r.system}${r.client ? `/${r.client}` : ""}` : ""}`;
  const head = [oneLine(`// Recorded on ${where}${r.at ? `, ${r.at.slice(0, 10)}` : ""}.`), ...(test.description ? comment(test.description) : [])];
  return `${head.join("\n")}\n${draftTest({ name: test.name, lines, ...(options.from ? { from: options.from } : {}) })}`;
}
