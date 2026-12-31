/**
 * Checks proposed when a person recording stops: what the recording saw, for the person to accept in one click
 * (the side panel, `sap_record {"op":"assert","accept":"all"}`, `sap-ui-automation checks <file> --accept all`).
 *
 *   capture      a document number in a success message: read at every replay, used by the steps after it
 *   status       that success message (any long number matched as a number)
 *   title        the last screen's window title
 *   transaction  the last screen's transaction
 *   field        a few labelled fields with a value on the last screen, read-only ones first
 *
 * A date near the day of the recording that no step typed there, and a time of day, are SAP's from the day and time
 * it runs (a requested delivery date, a document date): checked by their shape, never as that day (SAP-225 R). For a
 * field "there" is that field: the day typed into a PO date leaves the document date SAP's.
 *
 * A proposal is not a check: a replay and the exports leave `proposed` out until it is accepted. Accepting adds
 * checks and captures to steps; no action is added. An accepted capture makes the values typed after it `${var}`,
 * and a replay still sends every action, with its values filled in, through the guard.
 */
import { sapName } from "../guard/assess-helpers.js";
import { lastSegment, parentId } from "../core/ids.js";
import { SECRET_NAME } from "../act/ledger.js";
import { isVariable, MASKED, masker } from "../mask/mask.js";
import { evaluate } from "./checks.js";
import { type Check, parametriseStep, type Proposal, sameControl, type SapTest, type Step, withVariable } from "../view/format.js";
import { fioriHandle, generatedId } from "../view/fiori-screen.js";
import { type Control, handleOn, type ParsedScreen } from "../view/screen.js";

const MAX_FIELDS = 5;
const HOME = new Set(["SESSION_MANAGER", "SMEN", "S000"]);
const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A number SAP makes for a document: five digits or more, standing alone. */
const DOC = /(?<![A-Za-z0-9])\d{5,}(?![A-Za-z0-9])/;

/** A date in one of SAP's date formats: DD.MM.YYYY, MM/DD/YYYY, MM-DD-YYYY, YYYY.MM.DD, YYYY/MM/DD, YYYY-MM-DD. */
const DATE_SRC = String.raw`(?:(\d{2})([./-])(\d{2})\2(\d{4})|(\d{4})([./-])(\d{2})\6(\d{2}))`;
const DATE = new RegExp(String.raw`(?<![\d./-])${DATE_SRC}(?![\d]|[./-]\d)`, "g");
/** A time of day: HH:MM or HH:MM:SS. */
const TIME_SRC = String.raw`(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?`;
const TIME = new RegExp(String.raw`(?<![\d:])${TIME_SRC}(?![\d:])`, "g");
/** How far from the day of the recording a date SAP sets from it may be: a delivery date, a validity end a year on. */
const NEAR_DAYS = 366;

/** Is the date of `m` (DATE) within NEAR_DAYS of `today`? Day and month either way round when the year is last. */
function nearDay(m: RegExpMatchArray, today: Date): boolean {
  const [, a, , b, y1, y2, , mo2, d2] = m;
  const read = y1 ? [[+y1, +b!, +a!], [+y1, +a!, +b!]] : [[+y2!, +mo2!, +d2!]];
  return read.some(([y, mo, d]) => {
    const t = Date.UTC(y!, mo! - 1, d);
    const back = new Date(t);
    return back.getUTCMonth() === mo! - 1 && back.getUTCDate() === d && Math.abs(t - today.getTime()) <= NEAR_DAYS * 86_400_000;
  });
}

/**
 * The parts of `text` SAP sets from the day and time it runs: dates near `today`, and times of day, that are no part
 * of a value in `typed` (one typed is typed again at replay).
 */
function clocked(text: string, today: Date, typed: readonly string[]): string[] {
  const parts = [...[...text.matchAll(DATE)].filter((m) => nearDay(m, today)), ...text.matchAll(TIME)].map((m) => m[0]);
  return parts.filter((x) => !typed.some((t) => t.includes(x)));
}

/** `text` as a pattern: each of `parts` by its shape (\d{2}.\d{2}.\d{4}); with `numbers`, each long number as \d+. */
function patternOf(text: string, parts: readonly string[], numbers: boolean): string {
  let re = reEscape(text);
  // The longest first: "12:51" must not cut "12:51:03".
  for (const x of [...new Set(parts)].sort((a, b) => b.length - a.length)) re = re.replaceAll(reEscape(x), reEscape(x).replace(/\d+/g, (d) => `\\d{${d.length}}`));
  return numbers ? re.replace(/\d{5,}/g, "\\d+") : re;
}

/** "date" or "time" for a text that is one date or one time of day, else undefined. */
const shapeOf = (text: string): "date" | "time" | undefined => (new RegExp(`^${DATE_SRC}$`).test(text.trim()) ? "date" : new RegExp(`^${TIME_SRC}$`).test(text.trim()) ? "time" : undefined);
/** The same for a pattern of one date's or one time's shape (patternOf): `^\d{2}\.\d{2}\.\d{4}$` is a date. */
const shapeOfPattern = (re: string) =>
  shapeOf(
    re
      .replace(/^\^|\$$/g, "")
      .replace(/\\d\{(\d+)\}/g, (_all, n: string) => "0".repeat(Number(n)))
      .replace(/\\(.)/g, "$1"),
  );

/** Words of a toast that reports a failure or nothing done, in the languages the guard reads (en, de, fr, es). */
const NOT_DONE = /(?<![\p{L}\p{N}])(?:not|no(?![.:]|\s*\d)|nothing|none|failed|fails?|error|errors|cannot|can't|unable|nicht|nichts|kein(?:e|en|er)?|fehler|fehlgeschlagen|pas|rien|aucun(?:e)?|échec|erreur|impossible|ningún|ninguna|nada|falló|fallo)(?![\p{L}\p{N}])/iu;

/** Does a Fiori toast (no type of its own) say something was done? Not when it reports a failure or nothing done. */
export const fioriSuccess = (text: string): boolean => !!text.trim() && !NOT_DONE.test(text);

/** The values the steps typed (a combo's key too). */
const typedIn = (steps: readonly Step[]): string[] => steps.flatMap((s) => [s.action?.value, s.action?.key].flatMap((v) => (typeof v === "string" || typeof v === "number" ? [String(v)] : [])));

/** A variable name not taken yet: `base`, then base_2... */
function freeVar(test: SapTest, base: string, taken: Set<string> = new Set()): string {
  let name = base;
  for (let n = 2; test.variables[name] || taken.has(name); n++) name = `${base}_${n}`;
  return name;
}

/** "Order" -> "order"; a word that is no variable name -> "document". */
const varFrom = (word: string | undefined): string => {
  const w = (word ?? "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  return /^[a-z_]/.test(w) ? w : "document";
};

/**
 * `"Net value" (VBAK-NETWR)`: a field as a proposal names it, as the exports do (export/words.ts). SAP GUI and Web GUI
 * give a field with no label of its own the label left of it on its row: when the screen does not show whose label
 * that is (borrowsLabel), the SAP name says which field it is. The check keeps the label the screen shows, which
 * SAP_MASK_FIELDS matches (maskTest).
 */
function fieldName(c: Check): string {
  const tech = sapName(c.id ?? "");
  const named = /[A-Z]/.test(tech) && !/[.:]/.test(tech) && tech !== c.label;
  return c.label ? `"${c.label}"${named ? ` (${tech})` : ""}` : `"${c.id ?? ""}"`;
}

/**
 * Does `f` show the label of another field on its screen? SAP GUI scripting names a field with no label of its own
 * (and no tooltip) by the label left of it on its row: VA03's currency VBAK-WAERK reads "Net value", the text of
 * lblVBAK-NETWR, and VBAK-NETWR is on the screen (SAP-67). The label, the field it is named after and `f` are in one
 * container: a label of the screen around a subscreen may name a field there (surfaces/sapgui/format.ts ownLabels).
 */
function borrowsLabel(controls: readonly Control[], f: Control): boolean {
  const home = parentId(f.id);
  const own = sapName(f.id);
  return controls.some((l) => {
    if (l.type !== "label" || l.label !== f.label || parentId(l.id) !== home || !lastSegment(l.id).startsWith("lbl")) return false;
    const of = lastSegment(l.id).slice(3);
    return of !== own && controls.some((c) => c.type !== "label" && c.type !== "icon" && parentId(c.id) === home && /^[a-z]/.test(lastSegment(c.id)) && sapName(c.id) === of);
  });
}

/**
 * The proposals for a person recording that just stopped. `last`: the screen its last step led to.
 * `holdsSecret`: true for a text with a secret typed in the recording; such a text is never proposed. `today`: the
 * day of the recording, for the dates SAP sets from it.
 */
export function propose(test: SapTest, last: ParsedScreen | undefined, holdsSecret: (text: string) => boolean = () => false, today: Date = new Date()): Proposal[] {
  const n = test.steps.length;
  if (!n) return [];
  const out: Proposal[] = [];
  // A date in the status bar or the title may be one typed anywhere; in a field, only one typed into that field.
  const typed = typedIn(test.steps);
  const typedInto = (id: string) => typedIn(test.steps.filter((s) => [s.action?.id, s.target?.id].some((x) => typeof x === "string" && sameControl(x, id))));
  const varies = (text: string, into: readonly string[] = typed) => clocked(text, today, into);
  const vars = Object.fromEntries(Object.entries(test.variables).map(([k, v]) => [k, v.value]));
  const withVars = (value: string) => Object.entries(test.variables).reduce((t, [k, v]) => (v.secret ? t : withVariable(t, k, v.value)), value);
  const safe = (text: string) => !!text.trim() && !text.includes("***") && !holdsSecret(text);
  const marked = (i: number, kind: string) => (test.steps[i]?.expect ?? []).some((c) => c.check === kind);

  // The last success message, preferably one a write led to: a capture of its document number, and a check. Fiori has
  // no status bar: a toast says it (a status with no type; an error has one) when it says a save, a post, a create.
  const fiori = test.recorded.surface === "fiori";
  const said = (st: { type?: string | undefined; text?: string } | undefined) => !!st && (st.type === "S" || (fiori && !st.type && fioriSuccess(st.text ?? "")));
  const success = test.steps.map((s, i) => ({ s, i })).filter((x) => said(x.s.after?.status) && safe(x.s.after?.status?.text ?? ""));
  const msg = success.filter((x) => x.s.wrote === "observed" || x.s.risk === "commit").at(-1) ?? success.at(-1);
  if (msg) {
    const text = msg.s.after?.status?.text ?? "";
    const m = DOC.exec(text);
    if (m && !(msg.s.capture ?? []).length && !text.includes("${")) {
      const word = /([A-Za-z][A-Za-z0-9]*)\s*$/.exec(text.slice(0, m.index))?.[1];
      out.push({ step: msg.i + 1, capture: { var: freeVar(test, varFrom(word)), from: "status", pattern: word ? `${reEscape(word)} (\\d+)` : "(\\d{5,})" }, value: m[0] });
    }
    if (!marked(msg.i, "status")) {
      const dated = varies(text);
      const loose = (DOC.test(text) || dated.length > 0) && !text.includes("${");
      out.push({ step: msg.i + 1, expect: loose ? { check: "status", op: "matches", value: `^${patternOf(text, dated, true)}$` } : { check: "status", op: "contains", value: text }, ...(loose && dated.length ? { value: text } : {}) });
    }
  }

  // The last screen: its title, transaction and a few fields, each one that holds there.
  const lastStep = test.steps[n - 1];
  const title = last?.title ?? lastStep?.after?.title;
  const transaction = last?.transaction ?? lastStep?.after?.transaction;
  const capturedValue = out.find((p) => p.capture)?.value;
  const holds = (c: Check) => !last || evaluate(last, c, vars).ok;
  // `was`: the text a check by its shape had then (a date or time SAP sets), which the proposal says.
  const screenCheck = (c: Check, was?: string) => {
    if (holds(c)) out.push({ step: n, expect: c, ...(was !== undefined ? { value: was } : {}) });
  };
  if (title && safe(title) && !marked(n - 1, "title")) {
    // A long number other than the captured one: any number, as it differs from run to run. So with a date SAP sets.
    const other = [...title.matchAll(new RegExp(DOC.source, "g"))].some((x) => x[0] !== capturedValue);
    const dated = varies(title);
    screenCheck(other || dated.length ? { check: "title", op: "matches", value: `^${patternOf(title, dated, true)}$` } : { check: "title", op: "equals", value: withVars(title) }, dated.length ? title : undefined);
  }
  if (transaction && !HOME.has(transaction) && !marked(n - 1, "transaction")) screenCheck({ check: "transaction", op: "equals", value: transaction });
  if (last) {
    // Fiori: the page's fields by the handle a replay finds them by; one whose id UI5 numbers on each load is left out.
    const idOf = (id: string) => (last.surface === "fiori" ? fioriHandle(last.controls, id) : id);
    // A field named by another field's label gets none: its check would say "Net value" is "EUR".
    const fields = last.controls.filter((c) => {
      if (c.type !== "field" || c.window !== (last.surface === "fiori" ? "main" : "wnd[0]") || !c.label.trim() || !safe(c.value) || (last.surface === "fiori" && generatedId(idOf(c.id)))) return false;
      if (borrowsLabel(last.controls, c)) return false;
      const seg = lastSegment(c.id);
      return !/^pwd/i.test(seg) && !SECRET_NAME.test(seg) && !SECRET_NAME.test(c.label) && !masker().listed(c.id, c.label);
    });
    const readOnly = (c: { rest: string }) => /read-only/.test(c.rest);
    const chosen = [...fields.filter(readOnly), ...fields.filter((c) => !readOnly(c))].slice(0, MAX_FIELDS);
    for (const f of chosen) {
      const dated = varies(f.value, typedInto(f.id));
      const c: Check = { check: "field", id: idOf(f.id), label: f.label, type: f.type, ...(dated.length ? { op: "matches" as const, value: `^${patternOf(f.value, dated, false)}$` } : { op: "equals" as const, value: withVars(f.value) }) };
      const handle = handleOn(last, f.id);
      if (handle) c.handle = handle;
      screenCheck(c, dated.length ? f.value : undefined);
    }
  }
  return out;
}

/** One line for a proposal, as the stop answer, the side panel and the CLI show it. */
export function proposalText(p: Proposal): string {
  if (p.capture) return `capture \${${p.capture.var}} from the status bar after step ${p.step} (now "${p.value ?? ""}"): later steps use it`;
  const c = p.expect as Check;
  const what = c.check === "status" ? "the status bar" : c.check === "title" ? "the window title" : c.check === "transaction" ? "the transaction" : c.check === "field" ? `field ${fieldName(c)}` : "the screen";
  // A field SAP_MASK_FIELDS lists, in a file written before the list: its value is not said, and is hidden wherever
  // else it stands (the masker learns it). A date's shape holds none.
  const m = masker();
  const listed = m.on && ((c.check === "field" && m.listed(c.id, c.label)) || (c.check === "cell" && m.listedCell(c.id, c.col)));
  const said = (v: string) => (listed && !isVariable(v) ? (m.learn(v), MASKED) : v);
  // A check by the shape of a date or time SAP sets (propose): what it was, and why it is not checked as that.
  const shape = c.op === "matches" ? (p.value !== undefined ? shapeOf(p.value) : shapeOfPattern(String(c.value))) : undefined;
  if (c.op === "matches" && (p.value !== undefined || shape)) {
    const why = !shape ? "no step typed its date or time, and SAP may set it from when it runs" : `no step typed it${c.check === "field" ? " there" : ""}, and SAP may set it from the ${shape === "date" ? "day" : "time"} it runs`;
    const was = p.value !== undefined && said(p.value) !== MASKED ? `not "${p.value}": ` : "";
    return `${what} ${shape ? `is a ${shape}` : `matches "${c.value}"`} after step ${p.step} (${was}${why})`;
  }
  const verb = c.op === "equals" ? "is" : c.op === "contains" ? "contains" : "matches";
  return `${what} ${verb} "${typeof c.value === "string" && c.op !== "matches" ? said(c.value) : c.value}" after step ${p.step}`;
}

/** The numbered list of a recording's proposals. */
export const proposalList = (t: SapTest): string => (t.proposed ?? []).map((p, i) => `  ${i + 1}. ${proposalText(p)}`).join("\n");

/** "all", "1,3", "1 3" or [1, 3]: the proposals to accept, 1-based. */
export function acceptWhich(given: string | number[] | undefined): "all" | number[] {
  if (Array.isArray(given)) return given;
  const s = (given ?? "").trim().toLowerCase();
  if (s === "all") return "all";
  const parts = s.split(/[\s,]+/).filter(Boolean);
  if (!parts.length || parts.some((x) => !/^\d+$/.test(x))) throw new Error(`"accept" takes "all" or the numbers of proposed checks, e.g. "1,3" (got "${given ?? ""}").`);
  return parts.map(Number);
}

/**
 * Moves the chosen proposals into their steps; the others stay proposed. A capture also becomes a variable, and
 * the steps after it (and its own checks) use it where its value stood. Returns one line per check added.
 */
export function acceptProposals(test: SapTest, which: "all" | number[]): string[] {
  const all = test.proposed ?? [];
  if (!all.length) throw new Error(`"${test.name}" has no proposed checks: add checks by editing "expect" in the file, or with {"op":"code","tidy":true}.`);
  const picked = which === "all" ? all.map((_, i) => i + 1) : [...new Set(which)];
  const wrong = picked.filter((k) => !Number.isInteger(k) || k < 1 || k > all.length);
  if (wrong.length) throw new Error(`No proposed check ${wrong.join(", ")}: "${test.name}" has ${all.length} (1 to ${all.length}).`);
  const done: string[] = [];
  const taken = new Set<string>();
  const captures: { at: number; var: string; value: string }[] = [];
  // A document number whose capture stays proposed differs at every replay: a check on it matches any number.
  const varying = all.filter((p, i) => p.capture && p.value && !picked.includes(i + 1)).map((p) => p.value as string);
  const loosen = (c: Check): Check => {
    if (c.op !== "equals" || typeof c.value !== "string") return c;
    const v = c.value;
    const hit = varying.filter((n) => new RegExp(`(?<![A-Za-z0-9])${n}(?![A-Za-z0-9])`).test(v));
    if (!hit.length) return c;
    const re = hit.reduce((t, n) => t.replace(new RegExp(`(?<![A-Za-z0-9])${n}(?![A-Za-z0-9])`, "g"), "\\d+"), reEscape(v));
    return { ...c, op: "matches", value: `^${re}$` };
  };
  for (const k of picked.sort((a, b) => a - b)) {
    const p = all[k - 1] as Proposal;
    const step = test.steps[p.step - 1];
    if (!step) continue;
    if (p.capture) {
      // A name taken since (a variable added by hand): the next free one.
      const name = freeVar(test, p.capture.var, taken);
      taken.add(name);
      (step.capture ??= []).push({ ...p.capture, var: name });
      test.variables[name] = { value: p.value ?? "", description: `read from the status bar after step ${p.step}` };
      if (p.value) captures.push({ at: p.step - 1, var: name, value: p.value });
      done.push(proposalText({ ...p, capture: { ...p.capture, var: name } }));
    } else if (p.expect) {
      const c = loosen({ ...p.expect });
      (step.expect ??= []).push(c);
      done.push(proposalText({ ...p, expect: c }));
    }
  }
  // As a capture marked while recording: its own step still types what it typed; the steps after it use the variable.
  for (const c of captures)
    test.steps.forEach((s, i) => {
      if (i >= c.at) parametriseStep(s, c.var, c.value, { actions: i > c.at, captured: true });
    });
  const left = all.filter((_, i) => !picked.includes(i + 1));
  // The checks still proposed after an accepted capture use its variable too, for when they are accepted later.
  for (const c of captures)
    for (const p of left) if (p.expect && p.step - 1 >= c.at && p.expect.op !== "matches") p.expect = { ...p.expect, value: withVariable(p.expect.value, c.var, c.value) };
  if (left.length) test.proposed = left;
  else delete test.proposed;
  return done;
}
