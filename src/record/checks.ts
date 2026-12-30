/** Checks and captures, evaluated on a parsed screen. Used when a check is marked (it must hold then) and at replay. */
import { masker } from "../core/mask.js";
import { type Capture, type Check, fill, YES_NO_CHECKS } from "../screen/format.js";
import { checkedControl, type FioriTarget } from "../screen/fiori-screen.js";
import { findRow, type RowLook } from "./rows.js";
import { editableOf, locate, type ParsedScreen } from "../screen/screen.js";
import { columnOf, notLoadedTodo, parseGrid, keyText } from "../screen/grid.js";

export interface Verdict {
  ok: boolean;
  /** One line: what was expected and what is there. */
  text: string;
  /** When it does not hold: what was expected and what is there, apart. */
  missed?: { expected: string; actual: string };
  /** The id the control was found under, when it is not the recorded one. */
  relocated?: string;
}

/** What an "editable" check says of a control whose line has no state (a label, a button). */
const NO_STATE = "the screen does not say whether it takes input: check a field, dropdown, checkbox or radio button";

function subject(
  screen: ParsedScreen,
  c: { check?: string; from?: string; id?: string | undefined; label?: string | undefined; type?: string | undefined } & FioriTarget,
  vars: Record<string, string> = {},
): { name: string; actual?: string; relocated?: string; unknown?: string; missing?: string } {
  const what = c.check ?? c.from;
  // Fiori has no status bar: what it says comes in a toast.
  const bar = screen.surface === "fiori" ? "the toast" : "the status bar";
  if (what === "status") return { name: bar, actual: screen.status?.text ?? "" };
  if (what === "title") return { name: "the window title", actual: screen.title ?? "" };
  if (what === "transaction") return { name: "the transaction", actual: screen.transaction ?? "" };
  if (what === "text") return { name: "the screen", actual: screen.text };
  if (what === "statusType") return { name: `${bar}'s message type`, actual: screen.status?.type ?? "" };
  const id = c.id ?? "";
  const name = `${c.label ? `"${c.label}" ` : ""}(${id})`;
  // Fiori, an id UI5 numbers anew on each load: the control of the recorded class and label, never another one the number names now.
  const byClass = checkedControl(screen, c, (x) => fill(x, vars));
  if (byClass && "why" in byClass) return { name, unknown: byClass.why };
  const found = byClass ? ("control" in byClass ? { control: byClass.control, by: byClass.control.id === id ? "exact" : "class" } : undefined) : locate(screen, id);
  // Not on the screen is an answer for "visible", not a missing control.
  if (what === "visible") return { name, actual: String(!!found), ...(found && found.by !== "exact" ? { relocated: found.control.id } : {}) };
  if (!found) return { name, ...(byClass && "missing" in byClass ? { missing: byClass.missing } : {}) };
  // Its data has not come: it holds no value, editable or checked state yet (SAP-230 T).
  if (found.control.notLoaded) return { name, unknown: `its value has not loaded yet: ${notLoadedTodo(found.control.rest)}` };
  const editable = what === "editable" ? editableOf(found.control) : undefined;
  if (what === "editable" && editable === undefined) return { name, unknown: NO_STATE };
  const actual = what === "editable" ? String(editable) : what === "checked" ? String(found.control.value === "true") : found.control.value;
  return { name, actual, ...(found.by !== "exact" ? { relocated: found.control.id } : {}) };
}

/** What a check (not a cell check) reads on the screen now; undefined when its control is not there or says nothing of it. */
export const nowOf = (screen: ParsedScreen, c: Check): string | undefined => subject(screen, c).actual;

/** "is visible", "is not editable": what a yes-or-no check says. */
const YES_NO: Record<string, string> = { visible: "visible", editable: "editable", checked: "checked" };

const show = (s: string) => (s.length > 200 ? `${s.slice(0, 200)}...` : s);

export function evaluate(screen: ParsedScreen, c: Check, vars: Record<string, string>): Verdict {
  if (c.check === "cell") return { ok: false, text: `the cell check on ${c.id ?? "?"} reads the grid's rows: it is judged by evaluateCell` };
  const s = subject(screen, c, vars);
  const expected = fill(c.value, vars);
  if (s.unknown) {
    const verb = c.op === "equals" ? "is" : c.op === "contains" ? "contains" : "matches";
    const want = YES_NO_CHECKS.has(c.check) ? `${s.name} ${expected === "true" ? "is" : "is not"} ${YES_NO[c.check]}` : `${s.name} ${verb} "${expected}"`;
    return { ok: false, text: `${s.name}: ${s.unknown}`, missed: { expected: want, actual: s.unknown } };
  }
  if (YES_NO_CHECKS.has(c.check) && s.actual !== undefined) {
    const ok = s.actual === expected;
    const is = (yes: boolean) => `${yes ? "is" : "is not"} ${YES_NO[c.check]}`;
    const want = `${s.name} ${is(expected === "true")}`;
    return {
      ok,
      text: ok ? want : `${s.name} ${is(s.actual === "true")}; expected it ${expected === "true" ? "to be" : "not to be"} ${YES_NO[c.check]}`,
      ...(ok ? {} : { missed: { expected: want, actual: `it ${is(s.actual === "true")}` } }),
      ...(s.relocated ? { relocated: s.relocated } : {}),
    };
  }
  return compare(s, c, expected);
}

/** An `equals`, `contains` or `matches` of what is there against what is expected. */
function compare(s: { name: string; actual?: string; relocated?: string; missing?: string }, c: Check, expected: string): Verdict {
  const verb = c.op === "equals" ? "is" : c.op === "contains" ? "contains" : "matches";
  const want = `${s.name} ${verb} "${expected}"`;
  const gone = `${s.name} is not on the screen${s.missing ? `: ${s.missing}` : ""}`;
  if (s.actual === undefined) return { ok: false, text: `${gone}; expected it to ${c.op === "equals" ? "be" : c.op === "contains" ? "contain" : "match"} "${expected}"`, missed: { expected: want, actual: s.missing ? `it is not on the screen: ${s.missing}` : "it is not on the screen" } };
  let ok: boolean;
  if (c.op === "equals") ok = s.actual.trim() === expected.trim();
  else if (c.op === "contains") ok = s.actual.includes(expected);
  else {
    try {
      ok = new RegExp(expected).test(s.actual);
    } catch (e) {
      return { ok: false, text: `"${expected}" is not a regular expression (${(e as Error).message})` };
    }
  }
  const actual = c.check === "text" ? "" : ok && c.op === "equals" ? "" : ` (it is "${show(s.actual)}")`;
  return {
    ok,
    text: ok ? `${want}${actual}` : `${s.name} ${c.op === "equals" ? "is not" : c.op === "contains" ? "does not contain" : "does not match"} "${expected}"${actual}`,
    ...(ok ? {} : { missed: { expected: want, actual: c.check === "text" ? "the screen does not hold it" : `"${show(s.actual)}"` } }),
    ...(s.relocated ? { relocated: s.relocated } : {}),
  };
}

/**
 * A cell check: the row its cells name (`row`), found among the grid's rows (record/rows.ts reads them as a replay
 * does, scrolling and back), then the cell in column `col`. No row or several rows with those cells: the check fails.
 */
export async function evaluateCell(look: RowLook, c: Check, vars: Record<string, string>): Promise<Verdict> {
  const cell = await readCell(look, c, vars);
  const expected = fill(c.value, vars);
  if ("error" in cell) return { ok: false, text: cell.error, missed: { expected: `${cell.name} ${c.op === "equals" ? "is" : c.op} "${expected}"`, actual: cell.error } };
  return compare(cell, c, expected);
}

/** The text of the cell a cell check names, or why it could not be read (no row, several rows, no such column). */
export async function readCell(look: RowLook, c: Check, vars: Record<string, string>): Promise<{ name: string; actual: string } | { name: string; error: string }> {
  const id = c.id ?? "";
  const key = Object.fromEntries(Object.entries(c.row ?? {}).map(([k, v]) => [k, fill(v, vars)]));
  const name = `column ${c.col ?? "?"} of the row with ${keyText(key)} in ${c.label ? `"${c.label}" ` : ""}(${id})`;
  try {
    const n = await findRow(look, id, key);
    // The row read on its own: the cells of the whole row, whatever columns the page held.
    const g = parseGrid(await look({ compact: true, id, rows: { from: n, to: n }, keep: true }), id);
    const row = g.rows.find((r) => r.n === n);
    if (!row) return { name, error: `${name} could not be read: row ${n} was not in the answer` };
    const i = columnOf(g, c.col ?? "");
    if (i >= 0) return { name, actual: row.cells[i] ?? "" };
    return { name, error: `${name} could not be read: ${id} has no column "${c.col}" (columns: ${[...g.columns, ...g.titles].filter(Boolean).join(", ") || "none named"})` };
  } catch (e) {
    return { name, error: `${name} could not be read: ${(e as Error).message}` };
  }
}

/** The captured value, or why there is none. `vars`: the replay's, for a popup title recorded with one. */
export function captureValue(screen: ParsedScreen, c: Capture, vars: Record<string, string> = {}): { value: string } | { error: string } {
  const s = subject(screen, c, vars);
  if (s.unknown) return { error: `${s.name}: ${s.unknown}; \${${c.var}} could not be read` };
  if (s.actual === undefined) return { error: `${s.name} is not on the screen${s.missing ? `: ${s.missing}` : ""}, so \${${c.var}} could not be read` };
  if (!c.pattern && masker().listed(c.id, c.label)) masker().learn(s.actual);
  if (!c.pattern) return s.actual.trim() ? { value: s.actual.trim() } : { error: `${s.name} is empty, so \${${c.var}} could not be read` };
  let m: RegExpExecArray | null;
  try {
    m = new RegExp(c.pattern).exec(s.actual);
  } catch (e) {
    return { error: `"${c.pattern}" is not a regular expression (${(e as Error).message})` };
  }
  const v = m?.[1] ?? m?.[0];
  // A part of a value SAP_MASK_FIELDS hides is hidden too: from a listed field, or from a text it is not left in.
  if (v && masker().on && (masker().listed(c.id, c.label) || !masker().text(s.actual).includes(v))) masker().learn(v);
  return v ? { value: v } : { error: `${s.name} is "${show(s.actual)}", which does not match ${c.pattern}: \${${c.var}} could not be read` };
}
