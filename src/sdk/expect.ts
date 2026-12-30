/**
 * Assertions that wait: each re-reads the screen until it holds or its
 * timeout ends (default: the session's `timeout`, 5 s), as Playwright's
 * web-first assertions do. A plain value gets plain, immediate matchers.
 *
 *   await expect(sap.field("VBAK-NETWR")).toHaveValue("100.00");
 *   await expect(sap.field("VBAK-VBELN")).not.toBeEditable();
 *   await expect(sap.status()).toBeSuccess();
 *   await expect(sap.status()).toContainText("saved");
 *   await expect(sap.grid("cntlGRID1/shellcont/shell")).toHaveRowCount(52);
 *   await expect(sap).toHaveTransaction("VA03");
 *   expect(await sap.field("X").value()).toBe("1");
 */
import { isDeepStrictEqual } from "node:util";
import { masker } from "../core/mask.js";
import { ControlLocator, type ControlState, GridLocator, StatusLocator, type StatusState, WORKING } from "./locators.js";
import { stillWorking } from "../screen/screen.js";
import { DEBUG_HOOK, Sap } from "./session.js";
import { type GridState, notLoadedTodo } from "../screen/grid.js";

export class ExpectError extends Error {
  override name = "ExpectError";
  /** `parts`: what was expected and what was there, apart: the message joins them, and SAP text may hold ": " too. */
  constructor(
    message: string,
    /** @experimental */
    readonly parts?: { expected: string; actual: string },
  ) {
    super(message);
  }
}

export interface ExpectOptions {
  timeout?: number;
}

type Text = string | RegExp;
/** `re` tested from lastIndex 0 every time: a /g regex keeps no lastIndex between readings, a /y one stays anchored at 0. */
const matches = (re: RegExp, s: string) => new RegExp(re.source, re.flags.replace(/g/g, "")).test(s);
const fits = (actual: string, want: Text, whole: boolean) => (typeof want === "string" ? (whole ? actual.trim() === want.trim() : actual.includes(want)) : matches(want, actual));
/** `v` without the keys of plain objects that hold undefined, at any depth: toEqual reads them as missing, as Jest does. */
function defined(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(defined);
  if (v === null || typeof v !== "object" || Object.getPrototypeOf(v) !== Object.prototype) return v;
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, defined(x)]));
}
const show = (v: unknown) => (typeof v === "string" ? JSON.stringify(v.length > 300 ? `${v.slice(0, 300)}...` : v) : String(v));

/**
 * Polls `read` until `test` holds (or, negated, stops holding), then passes; else throws with the last reading. In
 * `test --debug` a check that fails pauses there (runner/debug.ts): `on` is the session it reads.
 */
function poll<T>(on: Sap, subject: string, name: string, negate: boolean, timeout: number, read: () => Promise<T>, test: (v: T) => boolean, describe: (v: T) => string): Promise<void> {
  const once = () => pollOnce(subject, name, negate, timeout, read, test, describe);
  const debug = on[DEBUG_HOOK];
  return debug ? debug.check(on, once) : once();
}

async function pollOnce<T>(subject: string, name: string, negate: boolean, timeout: number, read: () => Promise<T>, test: (v: T) => boolean, describe: (v: T) => string): Promise<void> {
  const until = Date.now() + timeout;
  let last: T | undefined;
  let error: unknown;
  for (;;) {
    try {
      last = await read();
      error = undefined;
      if (test(last) !== negate) return;
    } catch (e) {
      // Drift from the lock (sdk/verify.ts) is not a reading to wait out.
      if ((e as Error).name === "Drift") throw e;
      error = e;
    }
    if (Date.now() >= until) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  const got = error ? `reading it failed: ${(error as Error).message}` : last !== undefined ? describe(last) : "nothing was read";
  const expected = `expect(${subject})${negate ? ".not" : ""}.${name}`;
  throw new ExpectError(`${expected}: ${got} (waited ${timeout} ms)`, { expected, actual: got });
}

class ControlAssertions {
  constructor(
    private l: ControlLocator,
    private negate: boolean,
    private timeout: number,
  ) {}
  get not(): ControlAssertions {
    return new ControlAssertions(this.l, !this.negate, this.timeout);
  }
  /**
   * A control whose data has not come (`loaded` false) holds no value yet: a matcher on it, negated too, does not pass
   * (SAP-230 T: toBeEmpty() passed on a field that held a supplier). Nor does one on a control not on the screen: it is
   * not unticked, nor of another value (an exported `.not.toBeChecked()`). Only `toBeVisible` (`known`) is told by then.
   * While SAP still works on a step (`working`) the screen is the one from before it: no matcher passes.
   */
  private check(name: string, test: (s: ControlState) => boolean, describe: (s: ControlState) => string, o?: ExpectOptions, known = false, expected?: Text) {
    const unknown = (s: ControlState) => s.working === true || (!known && (s.loaded === false || !s.found));
    // SAP_MASK_FIELDS: the value a listed field is checked against is as hidden as the one it holds, in every message.
    const read = async () => {
      const s = await this.l.state();
      if (expected !== undefined) masker().action({ id: s.id || this.l.id, ...(s.label ? { label: s.label } : {}), op: typeof expected === "string" ? "equals" : "matches", value: typeof expected === "string" ? expected : expected.source });
      return s;
    };
    return poll(
      this.l.sap,
      `${this.l}`,
      name,
      this.negate,
      o?.timeout ?? this.timeout,
      read,
      (s) => (unknown(s) ? this.negate : test(s)),
      (s) => (s.working ? WORKING : !s.found ? "it is not on the screen" : unknown(s) ? `it is on the screen, but its value has not loaded yet: ${notLoadedTodo(s.rest ?? "")}` : describe(s)),
    );
  }
  toHaveValue(v: Text, o?: ExpectOptions) {
    return this.check(`toHaveValue(${show(v)})`, (s) => s.found && fits(s.value ?? "", v, true), (s) => `the value is ${show(s.value)}`, o, false, v);
  }
  toContainValue(v: string, o?: ExpectOptions) {
    return this.check(`toContainValue(${show(v)})`, (s) => s.found && (s.value ?? "").includes(v), (s) => `the value is ${show(s.value)}`, o, false, v);
  }
  toBeEmpty(o?: ExpectOptions) {
    return this.check("toBeEmpty()", (s) => s.found && !(s.value ?? "").trim(), (s) => `the value is ${show(s.value)}`, o);
  }
  toBeEditable(o?: ExpectOptions) {
    return this.check("toBeEditable()", (s) => s.found && s.editable === true, (s) => (s.editable === undefined ? "the view does not say whether it is editable" : s.editable ? "it is editable" : "it is read-only"), o);
  }
  toBeReadOnly(o?: ExpectOptions) {
    return this.check("toBeReadOnly()", (s) => s.found && s.editable === false, (s) => (s.editable ? "it is editable" : "the view does not say it is read-only"), o);
  }
  toBeVisible(o?: ExpectOptions) {
    return this.check("toBeVisible()", (s) => s.found, () => "it is on the screen", o, true);
  }
  toBeChecked(o?: ExpectOptions) {
    return this.check("toBeChecked()", (s) => s.found && s.value === "true", (s) => `it is ${s.value === "true" ? "checked" : "not checked"}`, o);
  }
  toHaveLabel(v: Text, o?: ExpectOptions) {
    return this.check(`toHaveLabel(${show(v)})`, (s) => s.found && fits(s.label ?? "", v, true), (s) => `the label is ${show(s.label)}`, o);
  }
}

class StatusAssertions {
  constructor(
    private l: StatusLocator,
    private negate: boolean,
    private timeout: number,
  ) {}
  get not(): StatusAssertions {
    return new StatusAssertions(this.l, !this.negate, this.timeout);
  }
  private check(name: string, test: (s: StatusState) => boolean, o?: ExpectOptions) {
    return poll(this.l.sap, "status bar", name, this.negate, o?.timeout ?? this.timeout, () => this.l.state(), (s) => (s.working ? this.negate : test(s)), (s) => (s.working ? WORKING : `the status bar is ${s.type ? `${s.type}: ` : ""}${show(s.text)}`));
  }
  toHaveText(v: Text, o?: ExpectOptions) {
    return this.check(`toHaveText(${show(v)})`, (s) => fits(s.text, v, true), o);
  }
  toContainText(v: string, o?: ExpectOptions) {
    return this.check(`toContainText(${show(v)})`, (s) => s.text.includes(v), o);
  }
  /** S: success. */
  toBeSuccess(o?: ExpectOptions) {
    return this.check("toBeSuccess()", (s) => s.type === "S", o);
  }
  /** E or A. */
  toBeError(o?: ExpectOptions) {
    return this.check("toBeError()", (s) => s.type === "E" || s.type === "A", o);
  }
  toHaveType(t: "S" | "I" | "W" | "E" | "A", o?: ExpectOptions) {
    return this.check(`toHaveType(${show(t)})`, (s) => s.type === t, o);
  }
  /** No message at all. */
  toBeEmpty(o?: ExpectOptions) {
    return this.check("toBeEmpty()", (s) => !s.text.trim(), o);
  }
  /**
   * Waits until the status bar matches `re` and returns its first group (the
   * whole match without a group): a number SAP made, for the steps after.
   *   const order = await expect(sap.status()).capture(/Order (\d+)/);
   */
  async capture(re: RegExp, o?: ExpectOptions): Promise<string> {
    if (this.negate) throw new ExpectError("expect(status bar).not.capture: a capture cannot be negated");
    const once = new RegExp(re.source, re.flags.replace(/[gy]/g, ""));
    let got = "";
    await this.check(
      `capture(${re})`,
      (s) => {
        const m = once.exec(s.text);
        if (m) got = m[1] ?? m[0];
        return !!m && got !== "";
      },
      o,
    );
    return got;
  }
}

class GridAssertions {
  constructor(
    private l: GridLocator,
    private negate: boolean,
    private timeout: number,
  ) {}
  get not(): GridAssertions {
    return new GridAssertions(this.l, !this.negate, this.timeout);
  }
  /** Rows that have not come (`loaded` false) say nothing: a matcher on them, negated too, does not pass; `toBeVisible` (`known`) is told. */
  private check(name: string, test: (s: GridState) => boolean, describe: (s: GridState) => string, o?: ExpectOptions, range?: { from: number; to: number }, known = false) {
    const unknown = (s: GridState) => s.working === true || (!known && s.found && s.loaded === false);
    return poll(
      this.l.sap,
      `${this.l}`,
      name,
      this.negate,
      o?.timeout ?? this.timeout,
      () => this.l.state(range),
      (s) => (unknown(s) ? this.negate : s.found && test(s)),
      (s) => (s.working ? WORKING : !s.found ? "it is not on the screen" : unknown(s) ? `it is on the screen, but its rows have not loaded yet: ${notLoadedTodo(s.text)}` : describe(s)),
    );
  }
  toHaveRowCount(n: number, o?: ExpectOptions) {
    // A table that says no total and gives no rows read alone (a Fiori table whose binding gives no length) has no
    // known count: the check fails either way, .not too, and says how to read its rows.
    const unknown = (s: GridState) => s.total === undefined && s.rows.length === 0;
    return this.check(
      `toHaveRowCount(${n})`,
      (s) => (unknown(s) ? this.negate : (s.total ?? s.rows.length) === n),
      (s) => (unknown(s) ? 'its row count is not known: the table says no total and gives no rows read alone. Read its rows with sap.grid(id).state({ from, to }) or cell(row, col), and count those' : `it has ${s.total ?? s.rows.length} rows`),
      o,
    );
  }
  /** Some row read (on screen, or in `rows`) contains the text. */
  toContainText(v: Text, o?: ExpectOptions & { rows?: { from: number; to: number } }) {
    return this.check(`toContainText(${show(v)})`, (s) => s.rows.some((r) => fits(r.text, v, false)), (s) => `no row read holds it (${s.rows.length} rows read)`, o, o?.rows);
  }
  toBeVisible(o?: ExpectOptions) {
    return this.check("toBeVisible()", () => true, () => "it is on the screen", o, undefined, true);
  }
}

class SessionAssertions {
  constructor(
    private sap: Sap,
    private negate: boolean,
    private timeout: number,
  ) {}
  get not(): SessionAssertions {
    return new SessionAssertions(this.sap, !this.negate, this.timeout);
  }
  private check(name: string, test: (s: Awaited<ReturnType<Sap["screen"]>>) => boolean, describe: (s: Awaited<ReturnType<Sap["screen"]>>) => string, o?: ExpectOptions) {
    return poll(this.sap, "sap", name, this.negate, o?.timeout ?? this.timeout, () => this.sap.screen(), (s) => (stillWorking(s.text) ? this.negate : test(s)), (s) => (stillWorking(s.text) ? WORKING : describe(s)));
  }
  toHaveTransaction(t: string, o?: ExpectOptions) {
    return this.check(`toHaveTransaction(${show(t)})`, (s) => (s.transaction ?? "").toUpperCase() === t.toUpperCase(), (s) => `the transaction is ${show(s.transaction)}`, o);
  }
  toHaveTitle(v: Text, o?: ExpectOptions) {
    return this.check(`toHaveTitle(${show(v)})`, (s) => fits(s.title ?? "", v, true), (s) => `the title is ${show(s.title)}`, o);
  }
  /** program and/or dynpro number, e.g. { program: "SAPMV45A", screen: "4001" }. */
  toBeOnScreen(want: { program?: string; screen?: string }, o?: ExpectOptions) {
    return this.check(
      `toBeOnScreen(${JSON.stringify(want)})`,
      (s) => (!want.program || s.program === want.program) && (!want.screen || s.screen === want.screen),
      (s) => `the screen is ${s.program ?? "?"}/${s.screen ?? "?"}`,
      o,
    );
  }
  /** The screen's text (the full view) holds this. */
  toContainText(v: Text, o?: ExpectOptions) {
    return this.check(`toContainText(${show(v)})`, (s) => fits(s.text, v, false), () => "the screen does not hold it", o);
  }
}

class ValueAssertions {
  constructor(
    private v: unknown,
    private negate: boolean,
  ) {}
  get not(): ValueAssertions {
    return new ValueAssertions(this.v, !this.negate);
  }
  private check(name: string, ok: boolean, want?: unknown): void {
    if (ok !== this.negate) return;
    // A value read from a listed field or column is hidden (SAP_MASK_FIELDS): so is the one it was compared with.
    const m = masker();
    if (m.on && typeof this.v === "string" && m.holds(this.v)) for (const w of [want].flat()) m.learn(w instanceof RegExp ? w.source : w);
    const not = this.negate ? ".not" : "";
    throw new ExpectError(`expect(${show(this.v)})${not}.${name} failed`, { expected: `expect(value)${not}.${name}`, actual: show(this.v) });
  }
  toBe(want: unknown) {
    this.check(`toBe(${show(want)})`, Object.is(this.v, want), want);
  }
  toEqual(want: unknown) {
    this.check(`toEqual(${show(JSON.stringify(want))})`, isDeepStrictEqual(defined(this.v), defined(want)), want);
  }
  toContain(want: string) {
    this.check(`toContain(${show(want)})`, typeof this.v === "string" ? this.v.includes(want) : Array.isArray(this.v) && this.v.includes(want), want);
  }
  toMatch(re: RegExp) {
    this.check(`toMatch(${re})`, typeof this.v === "string" && matches(re, this.v), re);
  }
  toBeTruthy() {
    this.check("toBeTruthy()", !!this.v);
  }
  toBeGreaterThan(n: number) {
    this.check(`toBeGreaterThan(${n})`, typeof this.v === "number" && this.v > n);
  }
  toBeLessThan(n: number) {
    this.check(`toBeLessThan(${n})`, typeof this.v === "number" && this.v < n);
  }
}

export function expect(subject: ControlLocator, options?: ExpectOptions): ControlAssertions;
export function expect(subject: StatusLocator, options?: ExpectOptions): StatusAssertions;
export function expect(subject: GridLocator, options?: ExpectOptions): GridAssertions;
export function expect(subject: Sap, options?: ExpectOptions): SessionAssertions;
export function expect(subject: unknown): ValueAssertions;
export function expect(subject: unknown, options?: ExpectOptions): ControlAssertions | StatusAssertions | GridAssertions | SessionAssertions | ValueAssertions {
  if (subject instanceof ControlLocator) return new ControlAssertions(subject, false, options?.timeout ?? subject.sap.timeout);
  if (subject instanceof StatusLocator) return new StatusAssertions(subject, false, options?.timeout ?? subject.sap.timeout);
  if (subject instanceof GridLocator) return new GridAssertions(subject, false, options?.timeout ?? subject.sap.timeout);
  if (subject instanceof Sap) return new SessionAssertions(subject, false, options?.timeout ?? subject.timeout);
  return new ValueAssertions(subject, false);
}
