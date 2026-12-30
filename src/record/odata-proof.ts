/**
 * A person's save on a Fiori page, read back by OData (SAP-245). UI5 shows a save's toast for some seconds only, and
 * nothing else on the page tells a save from a cancel. So the CLI reads twice:
 *
 *   - before the Save, when a replay with writes off stops there (PREPARED): what SAP has of each value the steps set
 *     (`odataBefore`), kept in the run's receipt as hashes and words, no values;
 *   - after it, in `replay --verify` once the toast has gone (`odataProof`): the same values again. A value shows the
 *     save only when SAP did not have it before and has it now. A value SAP had already shows nothing.
 *
 * Which values: the last one each step set (set, combo, check) on the page the save was done on, not in a popup, back
 * to the step that led to that page. Where: the control on the page (by id, else the one field or text of its label:
 * a draft app shows a saved object as texts), and where its value comes from (Driver `odataBinding`: the service, the
 * object, the property). How: GETs of the object through the SDK's OData path (act/odata.ts: normalise, assess by the
 * service's $metadata, the guard's decideOData, the tab's fetch with its method fixed to GET), each in the ledger, its
 * answer masked. No other method exists here. The object's path is the page's: never the agent's or a file's.
 *
 * Never a pass when it cannot be told: no read before the Save, a draft (IsActiveEntity=false) or an object SAP does
 * not have yet, a read the guard or SAP refused, a field in SAP_MASK_FIELDS (not compared, its value in no answer), a
 * value set with other variables than before the Save, or no value that changed. Only the CLI's replay asks for it
 * (ReplayOptions.odata): OData reads are never an MCP tool's.
 */
import { createHash } from "node:crypto";
import type { Policy } from "../core/guard.js";
import { MASKED, masker } from "../core/mask.js";
import type { Driver } from "../core/types.js";
import { SECRET_NAME } from "../act/ledger.js";
import { OData } from "../act/odata.js";
import { actionWith, type SapTest, type Step, usedIn } from "../screen/format.js";
import { fioriControl, labelShape, locateFiori } from "../screen/fiori-screen.js";
import type { Control, ParsedScreen } from "../screen/screen.js";

/** What the read shows. */
export type SaveProof =
  /** Values SAP did not have before the Save hold what their steps set. `text`: which, for the result; `skipped`: values not compared, and why. */
  | { kind: "saved"; text: string; skipped: string[] }
  /** SAP has another value: the step fails with these. */
  | { kind: "differs"; failures: string[]; missed: { expected: string; actual: string }[] }
  /** Neither can be told: why. Never a pass. */
  | { kind: "unproven"; why: string };

/**
 * What the read before the Save found, by step (1-based) whose value it compared. Kept in the PREPARED run's receipt:
 * hashes and words, no values.
 * @experimental
 */
export type SaveBefore = Record<string, ValueBefore>;

/** @experimental */
export interface ValueBefore {
  /** "held": SAP had the value the step sets, so it shows no save; "other": SAP had another one; "new": the object was not in SAP yet. */
  was: "held" | "other" | "new";
  /** A hash of the value the step set: a verify run that sets another one (other --var values) does not compare it. */
  set: string;
  /** A hash of where SAP keeps it: the service, the object (a draft's keys aside; none for a new one) and the property. */
  object: string;
}

/** At most this many values are read before the Save, the nearest first: the receipt stays small. */
const MAX_BEFORE = 24;

/** A value as the answer shows it. */
const shown = (v: unknown): string => (typeof v === "string" ? JSON.stringify(v) : v === null || v === undefined ? '""' : String(v));
const hash = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 16);
const valueHash = (v: unknown): string => hash(JSON.stringify(v ?? null));
/** A draft's own keys aside: the draft a person edits and the object it saves to are one ("/Orders(ID=1,IsActiveEntity=false)" is "/Orders(ID=1)"). */
const objectOf = (path: string): string => path.replace(/,?\s*(?:IsActiveEntity=(?:true|false)|DraftUUID=guid'[^']*')/gi, "").replace(/\(\s*,\s*/g, "(");
const whereHash = (service: string, path: string | undefined, property: string): string => hash(`${service}\n${path === undefined ? "" : objectOf(path)}\n${property}`);
const DRAFT = /\bIsActiveEntity=false\b/i;

/** A value a step set, as the step's action had it. */
interface Entered {
  n: number;
  step: Step;
  /** The control's id as the action names it. */
  id: string;
  value: unknown;
  /** How the answer names the field: its label, else its id. */
  name: string;
  /** Picked from a dropdown: the entry's text, where SAP may keep its key. */
  picked: boolean;
}

const INPUT = /^(?:set|combo|check)$/;

/**
 * The last value each step before step `at` (0-based) set on the page the save was done on, nearest first. Steps in
 * a popup are passed over (a value help's search field); a step that led to another page ends the walk.
 */
function valuesSet(test: SapTest, at: number, vars: Record<string, string>): { set: Entered[]; skipped: string[] } {
  const save = test.steps[at];
  const set: Entered[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  const secret = (k: string) => test.variables[k]?.secret === true || SECRET_NAME.test(k);
  for (let j = at - 1; j >= 0; j--) {
    const s = test.steps[j] as Step;
    if (s.on?.transaction !== save?.on?.transaction) break;
    const kind = String(s.action?.do ?? "");
    const popup = s.on?.popup !== undefined || s.after?.popup !== undefined || s.target?.popup !== undefined;
    if (!popup && !INPUT.test(kind) && s.after?.title !== undefined && s.on?.title !== s.after.title) break;
    if (popup || !s.action || !INPUT.test(kind)) continue;
    const key = String(s.target?.id ?? s.action.id ?? "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const name = s.target?.label || String(s.action.id ?? key);
    // A row's selection is no value of the object; a value typed in a row is found by its cells, not here.
    if (s.row) {
      if (kind !== "check") skipped.push(`${name}: in a table row, not compared`);
      continue;
    }
    const raw = s.action.value;
    if (typeof raw === "string" && usedIn(raw).some(secret)) {
      skipped.push(`${name} holds a secret`);
      continue;
    }
    if (masker().listed(key, s.target?.label)) {
      skipped.push(`${name} is in SAP_MASK_FIELDS, so it is not compared`);
      continue;
    }
    let filled: ReturnType<typeof actionWith>;
    try {
      filled = actionWith(s.action, vars);
    } catch {
      skipped.push(`${name}: a variable of its step has no value`);
      continue;
    }
    set.push({ n: j + 1, step: s, id: String(filled.id ?? key), value: filled.value, name, picked: kind === "combo" });
  }
  return { set, skipped };
}

/**
 * The control a step set, on the page now: by its id (the replay's rule, fiori-screen.ts), else the one field, text,
 * checkbox or dropdown of its label (after a draft app's save the page shows the object as texts).
 */
function onPage(screen: ParsedScreen, v: Entered): Control | string {
  const main = (c: Control | undefined) => (c && c.window === "main" ? c : undefined);
  const found = fioriControl(screen, v.step, v.id);
  const byId = found && "id" in found ? screen.controls.find((c) => c.id === found.id) : found ? undefined : (locateFiori(screen.controls, v.step.target?.id ?? v.id) ?? locateFiori(screen.controls, v.id));
  if (main(byId)) return byId as Control;
  const label = v.step.target?.label;
  if (!label) return `${v.name} is not on the page`;
  const hits = screen.controls.filter((c) => c.window === "main" && /^(?:field|text|checkbox|dropdown)$/.test(c.type) && labelShape(c.label) === labelShape(label));
  if (hits.length === 1) return hits[0] as Control;
  return hits.length ? `${hits.length} fields are labelled ${label}` : `${v.name} is not on the page`;
}

interface Bound {
  service: string;
  path: string;
  fields: { v: Entered; property: string }[];
}

/** Each value's field on the page, and where its value comes from; grouped by the object, to read each once. */
async function bindings(driver: Driver, screen: ParsedScreen, set: Entered[], skipped: string[]): Promise<Map<string, Bound>> {
  const objects = new Map<string, Bound>();
  for (const v of set) {
    const c = onPage(screen, v);
    if (typeof c === "string") {
      skipped.push(c);
      continue;
    }
    const b = await (driver.odataBinding as NonNullable<Driver["odataBinding"]>)(c.id).catch((e: unknown): { why: string } => ({ why: e instanceof Error ? e.message : String(e) }));
    if ("why" in b) {
      skipped.push(`${v.name}: ${b.why}`);
      continue;
    }
    if (masker().listedColumn(b.property, b.property)) {
      skipped.push(`${v.name} is in SAP_MASK_FIELDS, so it is not compared`);
      continue;
    }
    const key = `${b.service} ${b.path}`;
    const o = objects.get(key) ?? { service: b.service, path: b.path, fields: [] };
    o.fields.push({ v, property: b.property });
    objects.set(key, o);
  }
  return objects;
}

/** The SDK's reads, with their guard, ledger and masking: GET only. One OData object per service: its $metadata is read once. */
function reader(driver: Driver, policy: Policy): (service: string, path: string) => Promise<Record<string, unknown>> {
  const services = new Map<string, OData>();
  return async (service, path) => {
    const odata = services.get(service) ?? new OData({ session: async () => ({ driver, info: await driver.refresh() }), policy, refuse: (message) => new Error(message) }, service);
    services.set(service, odata);
    const data: unknown = await odata.get(path.replace(/^\/+/, ""));
    // Not its path: a key value there may be one SAP_MASK_FIELDS lists (the read's own errors mask it).
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("OData gave no single object for the page");
    return data as Record<string, unknown>;
  };
}

/**
 * Before the person's Save (a replay with writes off stopped at step `at`, 0-based, PREPARED): what SAP has of each
 * value the steps before it set, on the page now. A draft is not what SAP keeps: its object is read through the
 * draft's SiblingEntity, and a draft of an object SAP does not have yet (HasActiveEntity false) is new. Undefined when
 * nothing could be read.
 */
export async function odataBefore(driver: Driver, policy: Policy, test: SapTest, at: number, screen: ParsedScreen, vars: Record<string, string>): Promise<SaveBefore | undefined> {
  if (!driver.odataBinding || !driver.odataGet) return undefined;
  const set = valuesSet(test, at, vars).set.slice(0, MAX_BEFORE);
  if (!set.length) return undefined;
  const objects = await bindings(driver, screen, set, []);
  const sign = (await driver.notation?.().catch(() => undefined))?.sign;
  const read = reader(driver, policy);
  const out: SaveBefore = {};
  for (const o of objects.values()) {
    let isNew = o.path.includes("$uid=");
    let data: Record<string, unknown> | undefined;
    try {
      if (!isNew && DRAFT.test(o.path)) {
        if ((await read(o.service, o.path)).HasActiveEntity === false) isNew = true;
        else data = await read(o.service, `${o.path}/SiblingEntity`);
      } else if (!isNew) data = await read(o.service, o.path);
    } catch {
      // Not read: its values show no save after it either.
      continue;
    }
    for (const { v, property } of o.fields) {
      const keep = (was: ValueBefore["was"]) => void (out[String(v.n)] = { was, set: valueHash(v.value), object: whereHash(o.service, was === "new" ? undefined : o.path, property) });
      if (isNew) keep("new");
      else {
        const r = sameValue(v.value, data?.[property], sign, v.picked);
        if (r === "same") keep("held");
        else if (r === "differs") keep("other");
      }
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Reads back what the steps before step `at` (0-based, the save the person did) set, and compares with SAP before the
 * Save (`before`, the PREPARED run's read). `screen`: the page now, the toast gone.
 */
export async function odataProof(driver: Driver, policy: Policy, test: SapTest, at: number, screen: ParsedScreen, vars: Record<string, string>, before?: SaveBefore): Promise<SaveProof> {
  const unproven = (why: string): SaveProof => ({ kind: "unproven", why });
  if (!driver.odataBinding || !driver.odataGet) return unproven("this session cannot read OData");
  if (!before) return unproven("nothing was read when the run stopped before the Save, to compare with: replay it with the CLI and writes off to PREPARED, save, then --verify");
  const all = valuesSet(test, at, vars);
  const skipped = all.skipped;
  // Only values read before the Save, set alike now: with other variables, what SAP has would be judged against another value.
  const set = all.set.filter((v) => {
    const b = before[String(v.n)];
    if (!b) skipped.push(`${v.name}: not read before the Save`);
    else if (b.set !== valueHash(v.value)) skipped.push(`${v.name}: the PREPARED run set another value: give it the same --var values`);
    return b !== undefined && b.set === valueHash(v.value);
  });
  if (!set.length) return unproven(skipped.length ? skipped.join("; ") : "no step before it set a value on this page");
  const objects = await bindings(driver, screen, set, skipped);
  if (!objects.size) return unproven(skipped.join("; "));
  // A draft, or an object the page has not sent: what SAP keeps is not what was typed, whatever it holds.
  for (const o of objects.values()) {
    if (DRAFT.test(o.path)) return unproven("the page shows a draft (IsActiveEntity=false): not saved yet");
    if (o.path.includes("$uid=")) return unproven("the page shows a new object SAP does not have yet: not saved yet");
  }
  const sign = (await driver.notation?.().catch(() => undefined))?.sign;
  const read = reader(driver, policy);
  const same: string[] = [];
  const failures: string[] = [];
  const missed: { expected: string; actual: string }[] = [];
  let unread: string | undefined;
  for (const o of objects.values()) {
    let data: Record<string, unknown>;
    try {
      data = await read(o.service, o.path);
    } catch (e) {
      unread ??= e instanceof Error ? e.message : String(e);
      continue;
    }
    for (const { v, property } of o.fields) {
      const b = before[String(v.n)] as ValueBefore;
      if (whereHash(o.service, b.was === "new" ? undefined : o.path, property) !== b.object) {
        skipped.push(`${v.name}: the page shows another object than before the Save`);
        continue;
      }
      const got = data[property];
      const r = sameValue(v.value, got, sign, v.picked);
      if (r === "same" && b.was === "held") skipped.push(`SAP had ${v.name} = ${shown(v.value)} before the Save already`);
      else if (r === "same") same.push(`${v.name} = ${shown(v.value)} (step ${v.n})`);
      else if (r === "differs") {
        failures.push(`OData has ${v.name} = ${shown(got)}, step ${v.n} set ${shown(v.value)}: not saved as recorded`);
        missed.push({ expected: `${v.name} = ${shown(v.value)}`, actual: `${v.name} = ${shown(got)}` });
      } else skipped.push(`${v.name}: ${r.skip}`);
    }
  }
  if (failures.length) return { kind: "differs", failures, missed };
  // An object that could not be read: what it holds is not known, so the save is not shown.
  if (unread) return unproven(unread);
  // No value that changed: a Save, a Cancel and a discarded draft all leave SAP so.
  if (!same.length) return unproven(skipped.join("; "));
  return { kind: "saved", text: `saved, as OData reads it now: ${same.join("; ")}`, skipped };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "2026-12-31" when it is a day of the calendar. */
function day(y: number, m: number, d: number): string | undefined {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return undefined;
  return t.toISOString().slice(0, 10);
}

/** The day an OData date gives (V2 "/Date(1798675200000)/", V4 "2026-12-31"); "time" for a time of day other than midnight. */
function odataDay(g: string): string | "time" | undefined {
  const v2 = /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/.exec(g);
  if (v2) {
    const t = new Date(Number(v2[1]));
    return t.getUTCHours() || t.getUTCMinutes() || t.getUTCSeconds() || t.getUTCMilliseconds() ? "time" : t.toISOString().slice(0, 10);
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:\d{2})?)?$/.exec(g);
  if (!iso) return undefined;
  if ([iso[4], iso[5], iso[6], iso[7]].some((x) => x !== undefined && Number(x) !== 0)) return "time";
  return day(Number(iso[1]), Number(iso[2]), Number(iso[3]));
}

/** The days a typed date can be: one, two when day and month could be either, none for a form not read here. */
function typedDays(s: string): string[] {
  const n = Number;
  const month = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  const out = (...days: (string | undefined)[]) => [...new Set(days.filter((x): x is string => !!x))];
  let m = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/.exec(s);
  if (m) return out(day(n(m[1]), n(m[2]), n(m[3])));
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  if (m) return out(day(n(m[3]), n(m[2]), n(m[1])));
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s);
  if (m) return out(day(n(m[3]), n(m[1]), n(m[2])), day(n(m[3]), n(m[2]), n(m[1])));
  m = /^([A-Za-z]{3,})\.? (\d{1,2}),? (\d{4})$/.exec(s);
  if (m && month(m[1] as string)) return out(day(n(m[3]), month(m[1] as string), n(m[2])));
  m = /^(\d{1,2})\.? ([A-Za-z]{3,})\.?,? (\d{4})$/.exec(s);
  if (m && month(m[2] as string)) return out(day(n(m[3]), month(m[2] as string), n(m[1])));
  return [];
}

/** The numbers a typed text can be: in the user's notation when known, else in each one it reads in. */
function typedNumbers(s: string, sign?: "," | "."): number[] {
  let t = s.replace(/[\s'\u00a0\u202f]/g, "");
  if (/^\d[\d.,]*-$/.test(t)) t = `-${t.slice(0, -1)}`;
  if (!/^[+-]?[\d.,]*\d[\d.,]*$/.test(t)) return [];
  const read = (dec: "," | "."): number | undefined => {
    const group = dec === "," ? "." : ",";
    const [int = "", frac, more] = t.split(dec);
    if (more !== undefined || frac?.includes(group) || frac === "") return undefined;
    const minus = /^-/.test(int) ? "-" : "";
    const parts = int.replace(/^[+-]/, "").split(group);
    if (parts.length > 1 && (!/^\d{1,3}$/.test(parts[0] ?? "") || parts.slice(1).some((p) => !/^\d{3}$/.test(p)))) return undefined;
    const v = Number(`${minus}${parts.join("")}${frac !== undefined ? `.${frac}` : ""}`);
    return Number.isFinite(v) ? v : undefined;
  };
  const readings = sign ? [read(sign)] : [read("."), read(",")];
  return [...new Set(readings.filter((x): x is number => x !== undefined))];
}

/**
 * Is the value a step set (`set`: typed text, a picked entry's text, a checkbox's true or false) the one OData gives
 * (`got`)? A date or a number is read in the forms it can be typed in; one that reads two ways, a masked value, a
 * structure, a time, a property OData does not give, or a dropdown entry's text (`picked`) that is not its key, is not
 * compared (`skip`): "differs" only where both are in forms compared here.
 */
export function sameValue(set: unknown, got: unknown, sign?: "," | ".", picked = false): "same" | "differs" | { skip: string } {
  if (got === undefined) return { skip: "OData gives no such property" };
  if (got === MASKED) return { skip: "masked" };
  if (got !== null && typeof got === "object") return { skip: "a structured value" };
  const s = typeof set === "boolean" ? String(set) : String(set ?? "").trim();
  if (typeof got === "boolean") return /^(?:true|false)$/i.test(s) ? (s.toLowerCase() === String(got) ? "same" : "differs") : { skip: "a yes/no value" };
  const g = got === null ? "" : String(got).trim();
  if (s === g) return "same";
  // A checkbox against ABAP's flag, "X" or blank.
  if (typeof set === "boolean") return g === "X" || g === "" ? (set === (g === "X") ? "same" : "differs") : { skip: "a yes/no value" };
  const d = odataDay(g);
  if (d === "time") return { skip: "a time stamp" };
  if (d) {
    const days = typedDays(s);
    if (!days.length) return { skip: "a date written in a form not read here" };
    if (days.every((x) => x === d)) return "same";
    return days.some((x) => x === d) ? { skip: "a date that reads two ways" } : "differs";
  }
  if (typeof got === "number" || /^[+-]?\d+(?:\.\d+)?$/.test(g)) {
    const n = Number(g);
    const read = typedNumbers(s, sign);
    if (read.length) {
      if (read.every((x) => x === n)) return "same";
      return read.some((x) => x === n) ? { skip: "a number that reads two ways" } : "differs";
    }
  }
  if (s.toLowerCase() === g.toLowerCase()) return "same";
  // "Standard PO (NB)", "NB (Standard PO)": an entry shown with its code, the code what SAP keeps.
  if (g && (s.toLowerCase().endsWith(`(${g.toLowerCase()})`) || s.toLowerCase().startsWith(`${g.toLowerCase()} (`))) return "same";
  // A dropdown's entry is recorded as its text ("Open"); SAP may keep its key ("O").
  if (picked && typeof set !== "boolean") return { skip: "a dropdown entry's text, where SAP may keep its key" };
  // A time of day: V2's Edm.Time ("PT10H30M00S"), V4's TimeOfDay ("10:30:00"), typed in the user's form.
  if (/^PT(?=\d)(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?$/.test(g) || /^\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(g)) return { skip: "a time of day" };
  return "differs";
}
