/**
 * The recorded test: one JSON file per run (`<name>.saptest.json`).
 *
 * A test is a list of steps. A step is one `sap_act` action as the server
 * ran it, the screen it was done on, the screen and status bar it led to,
 * and the checks and captures marked on that result. Values that change
 * from run to run are variables, written `${name}` wherever they occur.
 */
import { isVariable, MASKED, holdsPlaceholder, masker } from "../mask/mask.js";
import { z } from "zod";
import { normalizeAction, type NormalizedAction } from "../guard/action.js";
import { sapName } from "../guard/assess-helpers.js";
import type { Action } from "../core/types.js";
import { locate, type ParsedScreen } from "./screen.js";
import { namesSid } from "../core/webdynpro-ids.js";

export const FORMAT = "sap-gui-test/1";
export const FILE_SUFFIX = ".saptest.json";

const screenRef = z.object({
  transaction: z.string().optional(),
  program: z.string().optional(),
  screen: z.string().optional(),
  title: z.string().optional(),
});

const statusMessage = z.object({ type: z.string().optional(), text: z.string() });

const OPS = ["equals", "contains", "matches"] as const;
export type Op = (typeof OPS)[number];
const SUBJECTS = ["status", "field", "title", "transaction", "text", "visible", "editable", "checked", "statusType", "cell"] as const;
export type Subject = (typeof SUBJECTS)[number];
/** Checks whose value is "true" or "false", with "equals". */
export const YES_NO_CHECKS: ReadonlySet<string> = new Set(["visible", "editable", "checked"]);
/** Checks that name a control by "id". */
export const CONTROL_CHECKS: ReadonlySet<string> = new Set(["field", "visible", "editable", "checked", "cell"]);
/** A row named by its cells: column id or title -> the cell's text; may hold `${variables}`. */
const rowKey = z.record(z.string().min(1), z.string());

/** One thing that must hold on the screen a step leads to. */
const check = z.object({
  /**
   * status: the status bar text. field: a control's value. title: the top window's title. transaction: the code.
   * text: the whole view. visible, editable, checked: "true" or "false" for the control. statusType: the status
   * bar's message type (S, I, W, E, A). cell: one cell of a grid or table, its row named by `row`, its column by `col`.
   */
  check: z.enum(SUBJECTS),
  /** For a control (field, visible, editable, checked, cell): its SAP id, and what it was called when recorded. */
  id: z.string().optional(),
  /** For cell: the row, by its cells (`{"VBELN": "4711"}`), and the column, by id or title. */
  row: rowKey.optional(),
  col: z.string().optional(),
  label: z.string().optional(),
  type: z.string().optional(),
  op: z.enum(OPS),
  /** What is expected; may hold `${variables}`. For `matches`, a regular expression. */
  value: z.string(),
  /** For field: the shortest id unique on the screen when recorded (see `target.handle`). */
  handle: z.string().optional(),
  /**
   * Fiori, a control whose id UI5 numbers anew on each load: its UI5 class, and the title of the popup it was in
   * (absent: the page). A replay reads the one control of that class and label there (fiori-screen.ts checkedControl).
   */
  ui5: z.string().optional(),
  popup: z.string().optional(),
});

/** A value read from the screen a step leads to, kept as a variable for the steps after it. */
const capture = z.object({
  var: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  from: z.enum(["status", "field", "title"]),
  id: z.string().optional(),
  label: z.string().optional(),
  /** A regular expression; its first group is the value (the whole match without a group). Without it, the whole text. */
  pattern: z.string().optional(),
  /** For field: the shortest id unique on the screen when recorded (see `target.handle`). */
  handle: z.string().optional(),
  /** Fiori, by an id UI5 generates: as a check's `ui5` and `popup`. */
  ui5: z.string().optional(),
  popup: z.string().optional(),
});

const step = z.object({
  /** The action, as `sap_act` takes it; absent for a step that only checks. */
  action: z.record(z.string(), z.unknown()).optional(),
  /**
   * The control the action was done on: full SAP id, type and label when recorded. `handle`: the
   * shortest id that named this control alone on that screen (core/ids.ts `shortIds`), when it is a
   * tail of the full id; never for a numbered control (btn[0], whose number a popup's buttons share). `ui5`, on
   * Fiori: the control's UI5 class; a replay acts on the one control of that class and label (fiori-screen.ts fioriControl).
   * `popup`, on Fiori: the title of the popup the control was in ("" for one without a title); absent, the page.
   */
  target: z.object({ id: z.string(), type: z.string().optional(), label: z.string().optional(), handle: z.string().optional(), ui5: z.string().optional(), popup: z.string().optional() }).optional(),
  /** read, navigate or commit, as the surface classified the action when recorded. */
  risk: z.string().optional(),
  /** What this step is for, in the recorder's words. */
  note: z.string().optional(),
  /** The `sap.step(name, ...)` block the action ran in, when it ran from code (nested blocks joined with " › "). */
  group: z.string().optional(),
  /** The screen the action was done on. */
  /**
   * The screen the step was done on; `popup`: the popup window on top then
   * (wnd[1]...), if one was; `message`: that popup only informed (text and a
   * Continue, no question, no input), so a replay may skip the step when SAP
   * does not show it.
   */
  on: screenRef.extend({ popup: z.string().optional(), message: z.boolean().optional() }).optional(),
  /** The screen and status bar the action led to. `popup`, on Fiori only: the dialog in front then (popup1...), if one was that is no error. */
  after: screenRef.extend({ popup: z.string().optional(), status: statusMessage.optional() }).optional(),
  expect: z.array(check).optional(),
  capture: z.array(capture).optional(),
  /** How long the action took, from sending it to SAP having answered (the driver's own wait included), in ms. */
  ms: z.number().nonnegative().optional(),
  /** When the step started (ISO time). */
  at: z.string().optional(),
  /** Trace only: the screen the action led to, as the compact view an agent reads. */
  screen: z.string().optional(),
  /** Trace only: a screenshot of the screen the action led to, a path relative to the test file. */
  shot: z.string().optional(),
  /** Trace only, with SAP_MASK_FIELDS: a hash of the list `shot` was boxed by. Under another list the trace page leaves the picture out. */
  shotMask: z.string().optional(),
  /** Trace only: the SDK line that repeats this action. */
  code: z.string().optional(),
  /** A person did this step (a person recording): it had already happened, so the guard did not decide it. `risk` is advice. */
  observed: z.boolean().optional(),
  /** The step left evidence of a write: rated commit, and SAP answered with a success message. */
  wrote: z.literal("observed").optional(),
  /** A value SAP had filled in (from its memory) and the person left as it was: set again at replay, so the replay does not depend on it. */
  prefilled: z.boolean().optional(),
  /** What the surface sent that this version cannot turn into an action (Web GUI: "action/12/wnd[0]/usr/cntlGRID/shell"). A replay stops at this step. */
  unmapped: z.string().optional(),
  /**
   * The row of a grid or table the action is on, by its cells when recorded (`key`, column id or title -> text): a
   * replay acts on the row these cells name then (record/rows.ts), and fails, sending nothing, when none or several do.
   */
  row: z.object({ table: z.string().min(1), key: rowKey.refine((k) => Object.keys(k).length > 0, "a row key names at least one cell") }).optional(),
});

/**
 * A check or capture proposed when a person recording stopped (propose.ts), not yet accepted: a replay does
 * not run it. Accepting moves it into step `step` (1-based). `value`: for a capture, the value it read then; for a
 * check of a date or time SAP sets by its shape (op "matches"), the text it had then.
 */
const proposal = z.object({ step: z.number().int().min(1), expect: check.optional(), capture: capture.optional(), value: z.string().optional() });

/** `secret`: a password or other secret, never written to the file: its value is "" and a replay needs it given. */
const variable = z.object({ value: z.string(), description: z.string().optional(), secret: z.boolean().optional() });

export const testSchema = z.object({
  format: z.literal(FORMAT),
  name: z.string().min(1),
  description: z.string().optional(),
  recorded: z.object({
    at: z.string(),
    by: z.string().optional(),
    surface: z.string(),
    /** SAP GUI: "diag" when recorded through the DIAG method (its ids are SAP field names); absent for scripting. */
    method: z.string().optional(),
    system: z.string().optional(),
    client: z.string().optional(),
    /** Who did the steps: "person" (recorded while a person worked, or a SAP GUI recorder script imported) or "agent" (actions sent through this server). Absent in older files. */
    actor: z.enum(["person", "agent"]).optional(),
    /** The recording was not stopped: the server ended while it was on. The steps saved so far are all there. */
    incomplete: z.boolean().optional(),
  }),
  /** The screen the recording started on. */
  start: screenRef,
  variables: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), variable),
  steps: z.array(step),
  /** Checks proposed at Stop that nobody accepted yet (propose.ts). Not checks: a replay and the exports leave them out. */
  proposed: z.array(proposal).optional(),
});

export type ScreenRefT = z.infer<typeof screenRef>;
/** @experimental */
export type Check = z.infer<typeof check>;
/** @experimental */
export type Capture = z.infer<typeof capture>;
/** @experimental */
export type Step = z.infer<typeof step>;
export type Proposal = z.infer<typeof proposal>;
/** @experimental */
export type SapTest = z.infer<typeof testSchema>;

/** @experimental */
export function parseTest(json: string): SapTest {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (e) {
    throw new Error(`not JSON: ${(e as Error).message}`);
  }
  const r = testSchema.safeParse(raw);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new Error(`not a ${FORMAT} file: ${i ? `${i.path.join(".") || "(root)"}: ${i.message}` : "invalid"}`);
  }
  r.data.steps.forEach((s, n) => {
    // Every action must be one the server accepts today.
    if (s.action)
      try {
        // A trace may hold "[masked]" (mask/mask.ts): it can be read, and a replay refuses it before its first step.
        normalizeAction(holdsPlaceholder(s.action) ? (JSON.parse(JSON.stringify(s.action).replaceAll(MASKED, "masked")) as unknown) : s.action);
      } catch (e) {
        throw new Error(`step ${n + 1}: ${(e as Error).message}`);
      }
    // The target is what exports and pages show for the step: it must be the control the action acts on.
    if (s.target) {
      const id = s.action?.id;
      if (typeof id !== "string") throw new Error(`step ${n + 1}: target "${s.target.id}" names a control, and the step's action names none. Remove target.`);
      if (!sameControl(s.target.id, id) && !(r.data.recorded.surface === "fiori" && byTitle(s.target, id))) throw new Error(`step ${n + 1}: target "${s.target.id}" is not the control the action acts on ("${id}"). Correct target.id or remove target.`);
    }
    if (s.row && !s.action) throw new Error(`step ${n + 1}: "row" names the row an action is on, and the step has no action. Remove row.`);
    s.expect?.forEach((c, k) => {
      const bad = checkProblem(c);
      if (bad) throw new Error(`step ${n + 1}: expect.${k}: ${bad}`);
    });
  });
  r.data.proposed?.forEach((p, n) => {
    const bad = p.expect && checkProblem(p.expect);
    if (bad) throw new Error(`proposed.${n}: ${bad}`);
    if (!p.expect === !p.capture) throw new Error(`proposed.${n}: a proposal holds one "expect" or one "capture".`);
    if (p.step > r.data.steps.length) throw new Error(`proposed.${n}: step ${p.step} is not in the recording (it has ${r.data.steps.length}). Remove the proposal.`);
  });
  return r.data;
}

/** What is wrong with a check, or undefined: what each kind needs (id, row and col, a yes or no, a message type). */
export function checkProblem(c: Check): string | undefined {
  if (CONTROL_CHECKS.has(c.check) && !c.id) return `a ${c.check} check needs "id", the control's id.`;
  if (YES_NO_CHECKS.has(c.check) && (c.op !== "equals" || (c.value !== "true" && c.value !== "false"))) return `a ${c.check} check is "op": "equals" with "value" "true" or "false".`;
  if (c.check === "statusType" && (c.op !== "equals" || !/^[SIWEA]$/.test(c.value))) return 'a statusType check is "op": "equals" with "value" S, I, W, E or A.';
  if (c.check === "cell" && (!c.col || !c.row || !Object.keys(c.row).length)) return 'a cell check needs "row" (the row\'s cells, {"VBELN": "4711"}) and "col".';
  if (c.check !== "cell" && (c.row || c.col)) return `"row" and "col" go with a cell check, not ${c.check}.`;
  return undefined;
}

/** A screen of one control: what locate() finds on it is that control. */
const only = (id: string): ParsedScreen => ({ windows: [], controls: [{ id, type: "", rest: "", label: "", value: "", window: "" }], logon: false, text: "" });

/** A Web Dynpro stable id and a handle of it (core/webdynpro-ids.ts), either way round: never a SAP GUI path. */
const wdaPair = (a: string, b: string): boolean => !a.startsWith("wnd[") && !b.startsWith("wnd[") && (namesSid(a, b) || namesSid(b, a));

/**
 * Whether two ids name one control by the rules locate() finds a control by
 * (screen.ts): the same id, one a tail of the other after "/", the same last
 * named segment, or the same field name. A numbered control (btn[3]) only by
 * the same id or a tail. A Web Dynpro stable id and its handle.
 */
/** A Fiori handle (src/surfaces/fiori/page/look.ts idsOf: a tail cut at "-", ":" or ".") and the whole id it named when recorded. */
const fioriTail = (x: string, y: string): boolean => y.length >= 4 && x.length > y.length && !/[/[]/.test(x) && x.endsWith(y) && /[-:.]/.test(x.charAt(x.length - y.length - 1));
export const sameControl = (a: string, b: string): boolean => !!locate(only(a), b) || !!locate(only(b), a) || wdaPair(a, b) || fioriTail(a, b) || fioriTail(b, a);

/** The id of an object page's section, as Fiori elements V2 ("ItemsFacet::Section") and V4 ("fe::FacetSection::Items") name them. */
const SECTION = /::Section$|::(?:Facet|Custom)Section::/;
/**
 * A Fiori control an action names by its title (`{"do":"select","id":"Items"}`: a section), not by an id: the recorder
 * keeps the title as the target's label. Recordings of 0.8.4 and before have the section's id alone.
 */
export const byTitle = (target: { id: string; label?: string | undefined }, written: string): boolean => (target.label === undefined ? SECTION.test(target.id) && !/[:]|--/.test(written) : target.label === written);

/** A duration, short: "812 ms", "2.4 s". */
export const duration = (ms: number): string => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/**
 * The file's text, without the values of fields in SAP_MASK_FIELDS (maskTest).
 * @experimental
 */
export const serializeTest = (t: SapTest): string => `${JSON.stringify(maskTest(t), null, 2)}\n`;

/**
 * A copy of the test without the values of fields in SAP_MASK_FIELDS (mask/mask.ts), one that can still be replayed:
 * a hidden value that is typed or checked becomes a secret variable, which a replay asks for, never "[masked]". So
 * does one that an earlier version wrote as "[masked]". An empty value typed (a field cleared) stays empty: it hides
 * nothing. Screens, titles and messages say [masked].
 */
export function maskTest(given: SapTest): SapTest {
  const m = masker();
  if (!m.on && !JSON.stringify(given).includes(MASKED)) return given;
  // Every typed value first: it is hidden wherever it stands.
  m.json(given);
  const t = structuredClone(given);
  // A number typed (`"value": 61234`) too: an export writes it as a number, which maskCode leaves as it is.
  const hidden = (v: unknown) => (typeof v === "string" && (v.includes(MASKED) || m.hides(v))) || (typeof v === "number" && m.hides(String(v)));
  // A check proposed by a date's shape keeps the date it had (propose.ts): not one of a listed field, which is hidden
  // wherever else it stands, as the value of its check would be; nor one hidden.
  for (const p of t.proposed ?? []) {
    const c = p.expect;
    if (!c || p.value === undefined || (c.check !== "field" && c.check !== "cell")) continue;
    const listed = c.check === "field" ? m.listed(c.id, c.label) : m.listedCell(c.id, c.col);
    if (listed) m.learn(p.value);
    if (listed || hidden(p.value)) delete p.value;
  }
  const captured = new Set(t.steps.flatMap((s) => (s.capture ?? []).map((c) => c.var)));
  // One variable per place and value (in memory only): another value typed or checked there has its own (SAP-43 R).
  const names = new Map<string, Map<string, string>>();
  const variable = (where: string, value: unknown = ""): string => {
    let values = names.get(where);
    if (!values) names.set(where, (values = new Map()));
    const known = values.get(String(value));
    if (known) return known;
    let name = "masked";
    for (let n = 2; t.variables[name]; n++) name = `masked_${n}`;
    const nth = values.size ? ` (value ${values.size + 1} there)` : "";
    t.variables[name] = { value: "", secret: true, description: `${where}${nth}, a value SAP_MASK_FIELDS hides: never recorded. Give it at replay (--var ${name}=...).` };
    values.set(String(value), name);
    return name;
  };
  // A variable that holds such a value, or is typed into such a field, keeps its name and loses its value.
  const empty = (name: string) => {
    const v = t.variables[name];
    if (v && !v.secret) t.variables[name] = { ...v, value: "", ...(captured.has(name) ? {} : { secret: true }) };
  };
  // ... and one read from such a field: a pattern takes a part of the value, which is not hidden by itself.
  const read = new Set(t.steps.flatMap((s) => (s.capture ?? []).filter((c) => m.listed(c.id, c.label)).map((c) => c.var)));
  for (const [name, v] of Object.entries(t.variables)) if (hidden(v.value) || read.has(name)) empty(name);
  for (const s of t.steps) {
    const a = s.action;
    if (a) {
      const shown: Record<string, unknown> = m.action({ ...a, ...(s.target?.label ? { label: s.target.label } : {}) });
      const listed = m.listed(typeof a.id === "string" ? a.id : undefined, s.target?.label) || m.listedId(s.target?.id) || m.listedCell(typeof a.id === "string" ? a.id : undefined, a.col) || m.listedCell(s.target?.id, a.col);
      for (const k of ACTION_TEXT_KEYS) {
        const v = a[k];
        if (typeof v === "string" && isVariable(v)) {
          if (listed && k !== "node") empty(v.slice(2, -1));
        } else if (hidden(v) || (typeof v !== "object" && holdsPlaceholder((shown as Record<string, unknown>)[k])) || (listed && k !== "node" && a.do !== "key" && ((typeof v === "string" && v !== "") || typeof v === "number"))) {
          a[k] = `\${${variable(`typed into ${String(a.id ?? s.target?.id ?? "the command field")}`, v)}}`;
          delete s.code;
        }
      }
      // open: the parameters of the app's address, and the key by its properties.
      if (typeof shown.app === "string" && hidden(shown.app)) {
        const given = String(a.app);
        const seen = new Map<string, number>();
        a.app = m.text(shown.app).replaceAll(MASKED, (_all, at: number, app: string) => {
          const param = /([\w.-]+)='?$/.exec(app.slice(0, at))?.[1];
          // The parameter's value in the address as recorded (its nth, for a parameter given twice): a variable per value.
          const nth = seen.get(param ?? "") ?? 0;
          seen.set(param ?? "", nth + 1);
          const value = param ? [...given.matchAll(new RegExp(`(?:^|[?&(,/])${reEscape(param)}='?([^'&,)]*)`, "g"))][nth]?.[1] : undefined;
          return `\${${variable(`the ${param ?? "address"} of the app opened`, value ?? given)}}`;
        });
        delete s.code;
      }
      if (a.key && typeof a.key === "object") {
        const key = { ...(a.key as Record<string, unknown>) };
        const said = shown.key as Record<string, unknown>;
        for (const k of Object.keys(key)) if (said[k] === MASKED || hidden(key[k])) (key[k] = `\${${variable(`the ${k} of the app opened`, key[k])}}`), delete s.code;
        a.key = key;
      }
    }
    if (!s.expect) continue;
    // A pattern has no place for a variable: that check goes.
    s.expect = s.expect.filter((c) => !(c.op === "matches" && hidden(c.value)));
    for (const c of s.expect) {
      // A pattern left is a date's shape, or holds nothing hidden: it stays (the masker hides one with a value).
      if (typeof c.value !== "string" || isVariable(c.value) || c.op === "matches") continue;
      // Two fields under one label (SAP lends a field the label left of it on its row): a variable each.
      const on = c.check === "field" && c.label && c.id ? `${c.label} (${sapName(c.id) || c.id})` : c.label || c.id || "the screen";
      if (hidden(c.value) || (c.check === "field" && m.listed(c.id, c.label)) || (c.check === "cell" && m.listedCell(c.id, c.col))) c.value = `\${${variable(`checked on ${on}`, c.value)}}`;
    }
  }
  // A row's cells, once every variable is known: a hidden one is the variable that holds the same value (the order typed
  // is the order in the key), else it names no row (record/rows.ts HIDDEN_CELL). A variable holds it by then if the
  // replay asks for it (a secret above, an input) or a step before captured it; one captured later is still empty there.
  const capturedBy = new Map<string, number>();
  t.steps.forEach((s, i) => s.capture?.forEach((c) => capturedBy.has(c.var) || capturedBy.set(c.var, i)));
  const holding = (v: string, known: (name: string) => boolean): string | undefined => {
    for (const values of names.values()) if (values.has(v)) return values.get(v);
    const name = Object.entries(given.variables).find(([k, x]) => v && x.value === v && t.variables[k] && known(k))?.[0];
    // Its value is the hidden cell's: the file keeps it no more than the cell.
    if (name) empty(name);
    return name;
  };
  const cells = (id: string | undefined, key: Record<string, string>, known: (name: string) => boolean) =>
    Object.fromEntries(Object.entries(key).map(([k, v]) => [k, isVariable(v) || !(m.listedCell(id, k) || hidden(v)) ? v : ((n) => (n ? `\${${n}}` : MASKED))(holding(v.trim(), known))]));
  t.steps.forEach((s, i) => {
    const at = (name: string) => capturedBy.get(name) ?? -1;
    // The row is looked for before the step's captures; its checks are judged after them (replay/step.ts, replay/checks.ts).
    if (s.row) s.row.key = cells(s.row.table, s.row.key, (name) => !captured.has(name) || at(name) < i);
    for (const c of s.expect ?? []) if (c.row) c.row = cells(c.id, c.row, (name) => !captured.has(name) || at(name) <= i);
  });
  return m.json(t);
}

/** "VA03 display order" -> "va03-display-order": a file name with nothing a path could use. */
export function slug(name: string): string {
  const s = name
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") // one dash at most: the line above leaves no run of them
    .toLowerCase()
    .slice(0, 80);
  if (!s) throw new Error("a recording needs a name with at least one letter or digit");
  return s;
}

// ---- variables ---------------------------------------------------------------

const VAR = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export class MissingVariable extends Error {
  override name = "MissingVariable";
}

/** Replaces `${name}` with its value; an unknown name is an error, never an empty string. */
export function fill(text: string, vars: Record<string, string>): string {
  return text.replace(VAR, (_, name: string) => {
    const v = vars[name];
    if (v === undefined) throw new MissingVariable(`variable \${${name}} has no value`);
    return v;
  });
}

/** The variable names a text uses. */
export const usedIn = (text: string): string[] => Array.from(text.matchAll(VAR), (m) => m[1] ?? "");

const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replaces a value by `${name}` where it stands alone, not inside a longer word or number ("19097", not "219097"). */
export function withVariable(text: string, name: string, value: string): string {
  if (!value) return text;
  return text.replace(new RegExp(`(?<![A-Za-z0-9])${reEscape(value)}(?![A-Za-z0-9])`, "g"), `\${${name}}`);
}

/**
 * A row's key with a value SAP produced (a captured document number, 5 characters or more) as `${name}`, where it is
 * the whole cell. A typed value is never put in a key: item 10 with quantity 10 would be looked for as item 20 when
 * the quantity is 20, and another row would be changed. Whoever means it writes `${name}` in the cell.
 */
export function capturedKey(key: Record<string, string>, name: string, value: string): Record<string, string> {
  if (value.length < 5) return key;
  return Object.fromEntries(Object.entries(key).map(([k, v]) => [k, v.trim() === value ? `\${${name}}` : v]));
}

/** The variables a step of the test captures: values SAP produced, not typed ones. */
export const capturedIn = (t: SapTest): ReadonlySet<string> => new Set(t.steps.flatMap((s) => (s.capture ?? []).map((c) => c.var)));

const ACTION_TEXT_KEYS = ["value", "key", "node"] as const;

/** The action with `f` on each text a variable may stand in: what is typed or chosen, an app's address and its key. */
function mapTexts(action: Record<string, unknown>, f: (text: string) => string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...action };
  for (const k of [...ACTION_TEXT_KEYS, "app"]) if (typeof out[k] === "string") out[k] = f(out[k]);
  if (out.key && typeof out.key === "object") out.key = Object.fromEntries(Object.entries(out.key).map(([k, v]) => [k, typeof v === "string" ? f(v) : v]));
  return out;
}

/** The action with its variables filled in, normalised as `sap_act` would. */
export function actionWith(action: Record<string, unknown>, vars: Record<string, string>): NormalizedAction {
  return normalizeAction(mapTexts(action, (text) => fill(text, vars)));
}

/** Writes `${name}` for `value` in one step: what is typed, what is expected, and the recorded status bar and titles. */
export function parametriseStep(s: Step, name: string, value: string, opts: { actions: boolean; captured?: boolean } = { actions: true }): void {
  const sub = (t: string) => withVariable(t, name, value);
  if (s.action && opts.actions) for (const k of ACTION_TEXT_KEYS) if (typeof s.action[k] === "string") s.action[k] = sub(s.action[k]);
  for (const c of s.expect ?? []) {
    if (c.op !== "matches") c.value = sub(c.value);
    if (c.row && opts.captured) c.row = capturedKey(c.row, name, value);
    if (c.popup && opts.actions) c.popup = sub(c.popup);
  }
  for (const c of s.capture ?? []) if (c.popup && opts.actions) c.popup = sub(c.popup);
  if (s.row && opts.actions && opts.captured) s.row.key = capturedKey(s.row.key, name, value);
  if (s.after?.status) s.after.status.text = sub(s.after.status.text);
  if (s.after?.title) s.after.title = sub(s.after.title);
  if (s.on?.title && opts.actions) s.on.title = sub(s.on.title);
  if (s.target?.popup && opts.actions) s.target.popup = sub(s.target.popup);
}

/** The variables a test needs from outside: used before any step captures them. */
export function inputsOf(t: SapTest): string[] {
  const captured = new Set<string>();
  const need = new Set<string>();
  for (const s of t.steps) {
    const use = (x: unknown) => {
      if (typeof x === "string") for (const v of usedIn(x)) if (!captured.has(v)) need.add(v);
    };
    if (s.action) mapTexts(s.action, (text) => (use(text), text));
    for (const v of Object.values(s.row?.key ?? {})) use(v);
    // A step's captures are read before its checks, so a check may use them.
    for (const c of s.capture ?? []) captured.add(c.var);
    for (const c of s.expect ?? []) {
      use(c.value);
      for (const v of Object.values(c.row ?? {})) use(v);
    }
  }
  return [...need];
}

export type { Action };
