/**
 * readTable (GitHub #303): the rows of an SAP table in one action, read in SE16N with the user's own authorizations.
 *
 *   {"do":"readTable","table":"T001","where":{"LAND1":"US"},"cols":"BUKRS,BUTXT"}
 *
 * The server does what a person does in SE16N: /nSE16N, the table name, Enter, the maximum number of hits, each filter
 * in the row of its field (found by its technical name), F8, then a read of the rows. SE16N rather than SE16: its list is
 * always a grid, which SAP GUI scripting and Web GUI read with every column (SE16 gives a classic list on many systems,
 * cut at its list width and at the screen's), and its field list names each field by its technical name.
 *
 * Every step is an action of its own: normalised, judged by the guard on the screen it acts on (server.ts judge), run,
 * and kept in the history, the ledger and a recording that is on, as the agent's own step would be. readTable only
 * reads: a step the guard rates as a possible write is not run, whatever SAP_WRITE allows. The steps run in the
 * session's turn (server.ts serial), one call.
 *
 * The answers to what agents send (0.9.0 final check, SAP-255): a search with no hit is "0 rows match", not an error;
 * a range "A..B" and, on a date, ">=", ">", "<=", "<" and a year go into SE16N's From and To, dates in the user's
 * format; "value" or "id" is taken for "table", "key" for "where", and readTable alone in "actions" or beside
 * newSession runs, up to 5 of them one after another (server.ts), the rest named as the call to send next, as are the
 * ones that would take the call past its time budget. What cannot be read so is refused with what to send.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { fail, text } from "./answers.js";
import type { BatchContext } from "./batch-runner.js";
import { isLook, lostAnswer, NotRun } from "./batch.js";
import { normalizeAction, READ_TABLE } from "./core/action.js";
import { asJudged, sessionRefusal } from "./core/guard.js";
import { MASKED, masker, refusePlaceholder } from "./core/mask.js";
import { ALL_COLUMNS, allColumns, capRows, MAX_READ_ROWS, readCols, rowControls } from "./core/reads.js";
import { ActionError, type Driver, messageOf } from "./core/types.js";
import { refusedOn } from "./ledger.js";
import { stillWorking } from "./record/screen.js";

/** Is this `{"do":"readTable",...}`, in any case? */
export const isReadTable = (raw: unknown): boolean =>
  !!raw && typeof raw === "object" && !Array.isArray(raw) && typeof (raw as { do?: unknown }).do === "string" && ((raw as { do: string }).do.trim().toLowerCase() === READ_TABLE.toLowerCase());

/** The rows one readTable reads at most: as many as one read of rows. More that match are said, not read. */
export const TABLE_ROWS = MAX_READ_ROWS;

/** A day of the calendar, as a date filter types it in the user's date format. */
export interface Day {
  y: number;
  m: number;
  d: number;
}

/** What one cell of SE16N's field list gets: a text as sent, or a day the server types in the user's date format. */
export type Cell = string | Day;

/** A filter: the field, the value as sent, and what goes into its From (LOW) and, for a range, its To (HIGH) value. */
export interface Filter {
  field: string;
  sent: string;
  low: Cell;
  high?: Cell;
}

/** A readTable as sent: the table, its filters and the columns to read ("*": all). */
export interface ReadTable {
  table: string;
  where: Filter[];
  cols: string;
  /** Seconds each step may take (a large table's F8), as an action's "timeout". */
  timeout?: number;
  /** The filters as sent, field and value: what the exact call in an answer repeats. */
  sent: [string, string][];
}

/** A table's or a field's name in the ABAP Dictionary: letters, digits, "_" and a /namespace/. */
const DDIC = /^(?:\/[A-Z0-9_]{1,10}\/)?[A-Z0-9_]{1,30}$/;
const HOW = 'e.g. {"do":"readTable","table":"T001","where":{"LAND1":"US"},"cols":"BUKRS,BUTXT"}';

// ---- dates -----------------------------------------------------------------------------------------------------------

/** The day, if it is one of the calendar (0001-01-01 to 9999-12-31). */
function dayOf(y: number, m: number, d: number): Day | undefined {
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  return y >= 1 && y <= 9999 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? { y, m, d } : undefined;
}
/** The day `n` days after (before, when negative). */
function shifted(day: Day, n: number): Day | undefined {
  const t = new Date(0);
  t.setUTCFullYear(day.y, day.m - 1, day.d + n);
  return dayOf(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}
/** The first and the last day a date field holds: the open end of ">=" and "<=". */
const FIRST: Day = { y: 1, m: 1, d: 1 };
const LAST: Day = { y: 9999, m: 12, d: 31 };
const isDay = (c: unknown): c is Day => !!c && typeof c === "object";
/** Typed before the user's format is known: no standard SAP format reads it as another day (they give it an error). */
const ISO = "YYYY-MM-DD";

/** A day in a date format ("MM/DD/YYYY", "DD.MM.YYYY", "YYYY-MM-DD"). */
export function dayIn(format: string, day: Day): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return format.replace("YYYY", String(day.y).padStart(4, "0")).replace("MM", two(day.m)).replace("DD", two(day.d));
}

/**
 * A field whose name says it holds a date (ERDAT, BUDAT, DATAB, CPUDT, BEGDA): there a value written as a date
 * ("20240601", "2024-06-01", "*2024") is one. Elsewhere only after SAP said a date was typed wrong (runReadTable).
 */
const DATE_FIELD = /DAT|DT$|DA$/;

/**
 * SAP's standard date formats, by separator and where the year is: "06/01/2024" can only be MM/DD/YYYY, "01.06.2024"
 * DD.MM.YYYY, "2024-06-01" YYYY-MM-DD (SU3's date formats 1 to 6).
 */
const YEAR_LAST: Record<string, string> = { "/": "MM/DD/YYYY", ".": "DD.MM.YYYY", "-": "MM-DD-YYYY" };

/** A date as written ("2024-06-01", "06/01/2024", "01.06.2024", and "20240601" in a date field), if one: its day, or "no day". */
function dateOf(x: string, asDate: boolean): Day | undefined | "no day" {
  let m = /^(\d{4})([./-])(\d{1,2})\2(\d{1,2})$/.exec(x);
  if (m) return dayOf(Number(m[1]), Number(m[3]), Number(m[4])) ?? "no day";
  m = /^(\d{1,2})([./-])(\d{1,2})\2(\d{4})$/.exec(x);
  if (m) {
    const [a, b, y] = [Number(m[1]), Number(m[3]), Number(m[4])];
    return ((YEAR_LAST[m[2] as string] as string).startsWith("DD") ? dayOf(y, b, a) : dayOf(y, a, b)) ?? "no day";
  }
  m = asDate ? /^(\d{4})(\d{2})(\d{2})$/.exec(x) : null;
  return m ? dayOf(Number(m[1]), Number(m[2]), Number(m[3])) : undefined;
}

/** The user's date format as SAP names it in its message ("enter the date in the format MM/DD/YYYY"; German TT.MM.JJJJ). */
export function formatIn(message: string): string | undefined {
  const m = /(?<![A-Za-z])((?:YYYY|JJJJ|MM|DD|TT)([./-])(?:YYYY|JJJJ|MM|DD|TT)\2(?:YYYY|JJJJ|MM|DD|TT))(?![A-Za-z])/.exec(message);
  const f = m?.[1]?.replace("JJJJ", "YYYY").replace("TT", "DD");
  return f && ["YYYY", "MM", "DD"].every((t) => f.split(t).length === 2) ? f : undefined;
}

/** A day written in `format`, by its separators and order; undefined when it is none. */
function dayFrom(format: string, text: string): Day | undefined {
  const order: string[] = [];
  const re = new RegExp(`^${format.replace(/YYYY|MM|DD|[./-]/g, (t) => (t.length === 1 ? `\\${t}` : (order.push(t), t === "YYYY" ? "(\\d{4})" : "(\\d{1,2})")))}$`);
  const m = re.exec(text.trim());
  if (!m) return undefined;
  const v = Object.fromEntries(order.map((t, i) => [t, Number(m[i + 1])])) as Record<string, number>;
  return dayOf(v.YYYY as number, v.MM as number, v.DD as number);
}

// ---- a filter's value ------------------------------------------------------------------------------------------------

/** A value SE16N cannot take as sent, with what to send instead. */
class NoFilter extends Error {}

/**
 * What to send for an operator or an open range on a field that holds no date. No bound is made up: an amount's top,
 * a quantity's decimals, a text's order (letters in a code field) only the agent knows (review of #347).
 */
const bothEnds = (field: string) => `send a range "From..To" with both ends, or leave ${field} out and pick the rows from the answer.`;

/**
 * A filter's value as SE16N takes it. SE16N's From value takes one value or a pattern (`*`), From and To a range; an
 * operator is text to it ("No values found" for ">00", "Invalid date format" for ">=06/01/2024", live 2026-12-24). So:
 * "A..B" is a range; on a date ">=", ">", "<=", "<" are ranges to the first or last day, and a year ("*2024") the year's
 * days; "=A" is A; a date in a date field is typed in the user's format. Any other operator, and "!=", are refused with
 * what to send (NoFilter). `asDate`: the field holds dates (by its name, or SAP said so); `hide`: the field is listed in
 * SAP_MASK_FIELDS, so no answer quotes its value.
 */
export function filterOf(field: string, sent: string, asDate = DATE_FIELD.test(field), hide = false): Filter {
  const v = sent.trim();
  const q = (x: string) => (hide ? MASKED : x);
  const ne = /^(?:!=|<>|!)/.exec(v);
  if (ne) throw new NoFilter(`SE16N takes no "${ne[0]}" in ${field}'s value: leave ${field} out and pick the rows from the answer, or send one value, a pattern with * or a range From..To.`);
  // In a range or after an operator a date written as one is a date in any field: SE16N compares no other way.
  const date = (x: string) => {
    const d = dateOf(x, asDate);
    if (d === "no day") throw new NoFilter(`"${q(x)}" in ${field} is no day of the calendar.`);
    return d;
  };
  const range = /^(.*?)\s*\.\.\s*(.*)$/.exec(v);
  if (range) {
    const [a, b] = [range[1] as string, range[2] as string];
    if (!a && !b) throw new NoFilter(`"${q(v)}" in ${field} gives no end: a range is From..To.`);
    const [da, db] = [a ? date(a) : undefined, b ? date(b) : undefined];
    if (!a || !b) {
      if (da || db) return { field, sent, low: da ?? FIRST, high: db ?? LAST };
      throw new NoFilter(`SE16N takes no open range in ${field}'s value: ${bothEnds(field)}`);
    }
    return { field, sent, low: da ?? a, high: db ?? b };
  }
  const op = /^(>=|=>|<=|=<|>|<|=)\s*(.*)$/.exec(v);
  if (op) {
    const sign = (op[1] as string).replace("=>", ">=").replace("=<", "<=");
    const x = (op[2] as string).trim();
    if (!x) throw new NoFilter(`"${q(v)}" in ${field} gives no value after "${sign}".`);
    if (sign === "=") return filterOf(field, x, asDate, hide);
    const d = date(x);
    if (!d) throw new NoFilter(`SE16N takes no "${sign}" in ${field}'s value: ${bothEnds(field)}`);
    if (sign === ">=") return { field, sent, low: d, high: LAST };
    if (sign === "<=") return { field, sent, low: FIRST, high: d };
    const next = shifted(d, sign === ">" ? 1 : -1);
    if (!next) throw new NoFilter(`"${q(v)}" in ${field}: no day is ${sign === ">" ? "after" : "before"} it.`);
    return sign === ">" ? { field, sent, low: next, high: LAST } : { field, sent, low: FIRST, high: next };
  }
  if (!asDate) return { field, sent, low: v };
  // A year in a date field written as a pattern ("*2024", "2024*"): its days. A bare "2024" is typed as sent: BDATJ, a
  // posting year, has "DAT" in its name (review of #347); in a date SAP refuses it, and the run again reads it (retaken).
  // One date: typed in the user's format.
  const year = /^(?:\*(\d{4})\*?|(\d{4})\*)$/.exec(v);
  if (year) {
    const y = Number(year[1] ?? year[2]);
    return { field, sent, low: { y, m: 1, d: 1 }, high: { y, m: 12, d: 31 } };
  }
  const d = dateOf(v, true);
  return { field, sent, low: d && d !== "no day" ? d : v };
}

/**
 * The format an agent wrote its dates in, from a range, an operator or a date field (only SAP's year-last forms: an
 * agent writes ISO of its own), if one: it copied it from SAP's screens, most likely.
 */
export function writtenFormat(where: [string, string][]): string | undefined {
  for (const [field, value] of where) {
    const op = /^(?:>=|=>|<=|=<|>|<|=)\s*/.exec(value);
    if (!op && !value.includes("..") && !DATE_FIELD.test(field)) continue;
    for (const part of value.slice(op?.[0].length ?? 0).split("..").map((x) => x.trim()))
      for (const m of [/^\d{1,2}([./-])\d{1,2}\1\d{4}$/.exec(part)]) if (m && isDay(dateOf(part, true))) return YEAR_LAST[m[1] as string];
  }
  return undefined;
}

/** What a cell gets typed as: its text, or its day in `format`. */
export const cellText = (c: Cell, format: string): string => (isDay(c) ? dayIn(format, c) : c);

// ---- the call --------------------------------------------------------------------------------------------------------

/** The names an agent gave the table in: "table", and "value" and "id" as sap_act's schema has them (live: 12 calls). */
const TABLE_KEYS = ["table", "id", "value"] as const;

/**
 * A readTable's arguments, checked, or an ActionError that says what is wrong and what to send. "where" is an object
 * of field and value, or "A=1&B=2" as a row search writes it; "key" is taken for it, "value" and "id" for "table" (the
 * schema's fields, which agents fill: 0.9.0 final check), "columns" for "cols", a list for a text.
 */
export function readTableArgs(raw: Record<string, unknown>): ReadTable {
  const known = new Set(["do", "table", "where", "cols", "columns", "timeout", "value", "id", "key"]);
  // In the order sent; "table" first of them, then "id", then "value".
  const names = Object.keys(raw)
    .filter((k): k is (typeof TABLE_KEYS)[number] => (TABLE_KEYS as readonly string[]).includes(k) && typeof raw[k] === "string" && !!(raw[k] as string).trim())
    .map((k) => [k, (raw[k] as string).trim().toUpperCase()] as const);
  const table = TABLE_KEYS.map((k) => names.find(([n]) => n === k)?.[1]).find(Boolean) ?? "";
  const given = filtersOf(raw.where);
  const byKey = filtersOf(raw.key);
  const pairs = (x: ReturnType<typeof filtersOf>) => (Array.isArray(x) ? x : []);
  const sent: [string, string][] = [...pairs(given), ...pairs(byKey)].map(([k, v]) => [k, v ?? ""]);
  const values = [...pairs(given), ...pairs(byKey)];
  const c = raw.cols ?? raw.columns;
  const cols = Array.isArray(c) ? c.map(String).join(",") : typeof c === "string" ? c : c === undefined || c === null ? ALL_COLUMNS : undefined;
  const timeout = typeof raw.timeout === "number" && raw.timeout > 0 ? raw.timeout : undefined;
  const call = (tab: string, where = sent) => callText({ table: tab, sent: where, cols: cols ?? ALL_COLUMNS, ...(timeout ? { timeout } : {}) });
  const other = Object.keys(raw).filter((k) => !known.has(k));
  if (other.length) throw new ActionError(`readTable takes "table", "where" and "cols", not ${other.map((k) => `"${k}"`).join(", ")}: ${DDIC.test(table) && given !== "bad" && byKey !== "bad" ? `send ${call(table)}` : HOW}.`);
  const first = names[0];
  const two = first && names.find(([, n]) => n !== first[1]);
  if (first && two) throw new ActionError(`"${first[0]}" (${first[1]}) and "${two[0]}" (${two[1]}) name two tables: send the one to read as "table", e.g. ${call(table, given === "bad" || byKey === "bad" ? [] : sent)}.`);
  if (!DDIC.test(table)) throw new ActionError(`readTable needs "table", the table's name in the ABAP Dictionary: ${HOW}.`);
  if (given === "bad" || byKey === "bad") throw new ActionError(`readTable's "where" is an object of field and value: ${HOW}.`);
  if (given && byKey) throw new ActionError(`readTable takes its filters in "where", not also in "key": e.g. ${call(table)}.`);
  const where: Filter[] = [];
  for (const [k, v] of values) {
    const field = k.trim().toUpperCase();
    if (!DDIC.test(field)) throw new ActionError(`"${k.slice(0, 40)}" in "where" is no field name: name each field by its technical name, ${HOW}.`);
    if (v === undefined) throw new ActionError(`"where" gives ${field} one value, a text or a number: ${HOW}.`);
    const value = v.trim();
    if (/[\r\n]/.test(value)) throw new ActionError(`The value of ${field} in "where" is one line.`);
    // SE16N reads an empty From value as no filter: every row would come back under "where".
    if (!value) throw new ActionError(`"where" gives ${field} no value, and SE16N reads an empty value as no filter: leave ${field} out, or read the rows and look for its blank cells.`);
    refusePlaceholder({ value });
    if (where.some((f) => f.field === field)) throw new ActionError(`${field} is twice in "where".`);
    try {
      where.push(filterOf(field, value, undefined, masker().listedColumn(field, field) || masker().listedLabel(field)));
    } catch (e) {
      throw e instanceof NoFilter ? new ActionError(e.message) : e;
    }
  }
  if (where.length > 20) throw new ActionError('readTable takes 20 fields in "where" at most.');
  if (cols === undefined || !readCols(cols).length) throw new ActionError(`readTable's "cols" names the columns to read, e.g. "BUKRS,BUTXT", or "*" for all.`);
  return { table, where, cols, ...(timeout ? { timeout } : {}), sent: sent.map(([f, x]): [string, string] => [f.trim().toUpperCase(), x.trim()]) };
}

/**
 * "where" (or "key") as field and value pairs: an object, or "A=1&B=2"; undefined when not given, "bad" when it is
 * neither. A value that is no text or number is kept as undefined (readTableArgs says so).
 */
function filtersOf(w: unknown): [string, string | undefined][] | undefined | "bad" {
  if (w === undefined || w === null) return undefined;
  const o = typeof w === "string" ? Object.fromEntries(w.split("&").filter((p) => p.trim()).map((p) => [p.slice(0, Math.max(0, p.indexOf("="))), p.slice(p.indexOf("=") + 1)])) : w;
  if (typeof o !== "object" || Array.isArray(o)) return "bad";
  return Object.entries(o as Record<string, unknown>).map(([k, v]) => [k, typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : undefined]);
}

/**
 * The call that reads this, as JSON an agent can send: "table", "where" as sent, "cols" unless every column, "timeout".
 * The value of a field SAP_MASK_FIELDS lists is written as it is hidden everywhere else.
 */
export function callText(r: Pick<ReadTable, "table" | "sent" | "cols" | "timeout">): string {
  const m = masker();
  const where = Object.fromEntries(r.sent.map(([f, v]) => [f, m.listedColumn(f, f) || m.listedLabel(f) ? MASKED : v]));
  return JSON.stringify({ do: READ_TABLE, table: r.table, ...(r.sent.length ? { where } : {}), ...(r.cols !== ALL_COLUMNS ? { cols: r.cols } : {}), ...(r.timeout ? { timeout: r.timeout } : {}) });
}

/** The readTables of one call, checked (readTableArgs); or why not, naming which ("Action 2 of 3: ..."): nothing ran. */
export function tablesOf(reads: Record<string, unknown>[]): ReadTable[] | string {
  const out: ReadTable[] = [];
  for (const [i, r] of reads.entries()) {
    try {
      out.push(readTableArgs(r));
    } catch (e) {
      return `${reads.length > 1 ? `Action ${i + 1} of ${reads.length}: ` : ""}${messageOf(e)} Nothing ran.`;
    }
  }
  return out;
}

/** A step of "actions" without what a batch adds to it ("show", "expect"): the readTable it asks for. */
function stepOf(s: Record<string, unknown>): Record<string, unknown> {
  const { show: _show, expect: _expect, ...rest } = s;
  return rest;
}

/**
 * A readTable step as its exact call, or as sent when it is not one yet (readTableArgs says what is wrong when it is
 * sent), a listed field's value in "where" or "key" hidden.
 */
function stepCall(s: Record<string, unknown>): string {
  try {
    return callText(readTableArgs(stepOf(s)));
  } catch {
    const m = masker();
    const hide = (w: unknown) => (w && typeof w === "object" && !Array.isArray(w) ? Object.fromEntries(Object.entries(w).map(([f, v]) => [f, m.listedColumn(f, f) || m.listedLabel(f) ? MASKED : v])) : w);
    const step = stepOf(s);
    return JSON.stringify({ ...step, ...("where" in step ? { where: hide(step.where) } : {}), ...("key" in step ? { key: hide(step.key) } : {}) });
  }
}

/** The most readTables one call runs, one after another (0.9.0 final check: 5); the others are the call to send next. */
export const MAX_TABLES = 5;

/**
 * sap_act's input when "actions" holds a readTable (0.9.0 final check: 34 calls refused): the readTables to run, in
 * order, or why not with the exact calls to send; undefined when no step is a readTable. Each runs as sent at the top
 * level, with what the top level adds to it ("do":"readTable", "timeout"; "value" naming its table, or with several
 * one of theirs: an echo); a bare {"do":"look"} beside them adds nothing. Several run one after another (runReadTables):
 * refused, agents sent them again as parallel calls, which the session runs one after another all the same (review of
 * #347); past MAX_TABLES the first run and the rest is the call to send next (0.9.0 after-fixes check: refused whole, Fable
 * sent them again). One among other steps is refused: the steps would act on SE16N's list, which no step was written for.
 */
export function readTableCall(top: Record<string, unknown>, actions: unknown): { reads: Record<string, unknown>[] } | { refuse: string } | undefined {
  if (!Array.isArray(actions)) return undefined;
  const reads = actions.filter(isReadTable) as Record<string, unknown>[];
  if (!reads.length) return undefined;
  const bareLook = (s: unknown) => isLook(s) && Object.keys(s as object).every((k) => k === "do" || k === "show");
  const others = actions.filter((s) => !isReadTable(s) && !bareLook(s));
  const calls = reads.map(stepCall);
  if (others.length) return { refuse: `readTable runs as a call of its own, not among other steps: send ${calls.length === 1 ? calls[0] : `each of ${calls.join(" and ")}`} alone, and the other steps in a call before or after it. Nothing ran.` };
  const { do: d, show: _show, expect: _expect, ...fields } = top;
  // Another action beside them ({"do":"set",...,"actions":[readTable]}) is said as before (act: "not both").
  if (d !== undefined && !isReadTable({ do: d }) && !isLook({ do: d })) return undefined;
  const steps = reads.map(stepOf);
  // With several, a table the top level names that one of them reads ({"do":"readTable","value":"KNVV"}) is an echo.
  const tables = new Set(steps.flatMap((st) => TABLE_KEYS.map((k) => st[k]).filter((x): x is string => typeof x === "string").map((x) => x.trim().toUpperCase())));
  const echo = (k: string) => steps.length > 1 && (TABLE_KEYS as readonly string[]).includes(k) && typeof fields[k] === "string" && tables.has((fields[k] as string).trim().toUpperCase());
  const shared = Object.fromEntries(Object.entries(fields).filter(([k]) => !echo(k)));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b) || (typeof a === "string" && typeof b === "string" && a.trim().toUpperCase() === b.trim().toUpperCase());
  for (const [i, step] of steps.entries()) {
    const clash = Object.keys(shared).find((k) => k in step && !same(shared[k], step[k]));
    if (clash) return { refuse: `Send one action ("do" and its fields) or "actions", not both: "${clash}" differs between them. To read the table: ${calls[i]}. Nothing ran.` };
  }
  return { reads: steps.map((step) => ({ ...shared, ...step, do: READ_TABLE })) };
}

// ---- SE16N's screens, as the compact views write them ----------------------------------------------------------------

/** A text as a pattern that matches it literally. */
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

/** The id of the field whose id ends with `name` ("GD-TAB", "GD-MAX_LINES"), as the view writes it. */
export function fieldId(view: string, name: string): string | undefined {
  const re = new RegExp(`^(\\S*?(?:ctxt|txt)${literal(name)}) {2}field\\b`, "m");
  return re.exec(view)?.[1];
}

/** A field's value in the view ("txtGD-NUMBER  field  Number of hits = \"25\""). */
const fieldValue = (view: string, name: string): string | undefined => new RegExp(`^\\S*?(?:ctxt|txt)${literal(name)} {2}field {2}.*?= "([^"]*)"`, "m").exec(view)?.[1];

/** SE16N's list of the table's fields (Selection Criteria), by its id. */
export const fieldList = (view: string): string | undefined => rowControls(view).find((c) => c.kind === "table" && /SE16NSELFIELDS_TC$/i.test(c.id))?.id;

/** The rows SE16N's field list has, from its line ("... table  rows 166 (visible 8) ..."). */
export const fieldListRows = (view: string, id: string): number | undefined => {
  const line = view.split("\n").find((l) => l.startsWith(`${id}  table  `));
  const n = line ? /\btable {2}rows (\d+)/.exec(line)?.[1] : undefined;
  return n === undefined ? undefined : Number(n);
};

/** The grid of SE16N's result (cntlRESULT_LIST), by its id. */
export const resultGrid = (view: string): string | undefined => rowControls(view).find((c) => c.kind === "grid")?.id;

/** The hits SE16N counted ("Number of hits", GD-NUMBER), else the rows its grid says it has. */
export function hitsOf(view: string, grid: string | undefined): number | undefined {
  const said = fieldValue(view, "GD-NUMBER")?.replace(/[^\d]/g, "");
  if (said) return Number(said);
  const line = grid ? view.split("\n").find((l) => l.startsWith(`${grid}  grid  `)) : undefined;
  const n = line ? /\bgrid {2}(\d+) rows\b/.exec(line)?.[1] : undefined;
  return n === undefined ? undefined : Number(n);
}

/** The status bar's message, type and text ("E", "Table XYZ is not active"), when there is one. */
export function statusOf(view: string): { type: string; text: string } | undefined {
  const m = /^(?:wnd\[0\]\/)?sbar {2}status {2}([A-Z]): (.*)$/m.exec(view);
  return m ? { type: m[1] as string, text: (m[2] as string).trim() } : undefined;
}

/** A popup in front ("WINDOW wnd[1] ..."). */
export const popupIn = (view: string): boolean => /^WINDOW wnd\[[1-9]\d*\] /m.test(view);

/**
 * The fields of a read of the field list's label and FIELDNAME columns ("  row 5: Fld name=Country; Technical
 * name=LAND1"): each field's row and label.
 */
export function fieldRows(read: string): Map<string, { row: number; label: string }> {
  const out = new Map<string, { row: number; label: string }>();
  for (const l of read.split("\n")) {
    const m = /^ {2}row (\d+)\b[^:]*: (?:(?:[^=;]*=)?([^;]*); )?(?:[^=;]*=)?([A-Z0-9_/]+)\s*$/.exec(l);
    if (m && !out.has(m[3] as string)) out.set(m[3] as string, { row: Number(m[1]), label: (m[2] ?? "").trim() });
  }
  return out;
}

// ---- the run -------------------------------------------------------------------------------------------------------

/** Why a step did not run, or what went wrong: the answer's reason. */
class Stopped extends Error {}

/**
 * SAP not done with a step: SAP GUI's host waited it out (host.ts timeoutText), Web GUI did (session.ts), or SAP still
 * working after the server's wait. A read of the screen then waits as long again: not read for the answer.
 */
const STILL_BUSY = /\bdid not answer within\b|\bSAP (?:is|was) still working\b|\bstill working on it\b/i;
/** A step the guard did not send (guarded): SAP never had it. */
const NOT_SENT = /^(?:Not run|Refused):/;
const SELECTION_RUNS = "SE16N's selection may run on in SAP for minutes (a large table, filtered by fields that are not its key), and the session takes no input until it ends.";
const MORE_KEYS = 'Read again with more of the table\'s key fields in "where": SE16N lists them first.';

/** A read that stopped looking for its fields to answer in time (FIELD_SEARCH_MS): its answer, not an error. */
class NotYet extends Error {}

/** F8 sent, and SAP not done with it by the time the call answers (ANSWER_BY_MS). */
class Unanswered extends Stopped {}

/** The answer of a read that stopped to answer in time: the same call again reads on (runReadTables sends it with the rest). */
export const NOT_YET = /^readTable \S+: not read yet\./m;

/** SE16N's answer to a search with no hit ("No values found", E live; S on some releases; German). */
const NO_HIT = /\b(?:no (?:values|entries|data|records) (?:were )?found|keine (?:werte|einträge|daten) gefunden)\b/i;

/** The user's date format by logon (system, client, user), once SAP took a date typed in it or named it; one map a server. */
const known = new WeakMap<BatchContext, Map<string, string>>();
const formatsOf = (ctx: BatchContext): Map<string, string> => known.get(ctx) ?? (known.set(ctx, new Map()).get(ctx) as Map<string, string>);
const logonOf = (info: { id: string; system?: string; client?: string; user?: string }) => (info.system && info.user ? `${info.system}/${info.client ?? ""}/${info.user}`.toUpperCase() : info.id);

/**
 * Runs a readTable on the session `at`, in its turn: every step judged by the guard, none that may write. The answer is
 * the rows read, after a line that says how many matched (0 too, SE16N's "No values found") with the filters as typed,
 * and whether the read was cut off; or why it stopped, with the screen it stopped on.
 *
 * Dates are typed in the user's date format: known from an earlier readTable of this logon, else the one the agent
 * wrote its dates in, else ISO (which no standard format reads as another day). When F8 answers that a date is typed
 * wrong, SAP names the format; SE16N then keeps every field closed (an E message), so the run starts again from
 * /nSE16N with the dates in that format, once, each step judged again. So does a bare 8-digit day SAP may have read as
 * another day and found nothing for (misread).
 */
export async function runReadTable(ctx: BatchContext, at: string | undefined, args: ReadTable, then: ReadTable[] = [], since?: number): Promise<CallToolResult> {
  const now = ctx.now ?? Date.now;
  // The call's start (several reads in one call: the first one's), which its time is counted from.
  const t0 = since ?? now();
  const deadline = t0 + ANSWER_BY_MS;
  const { driver, info } = await ctx.attach(at);
  if ((info.surface !== "sapgui" && info.surface !== "webgui") || info.method === "diag")
    return fail(`readTable runs in an SAP GUI or Web GUI session (SE16N); this one is ${info.method === "diag" ? "SAP GUI read by DIAG" : info.surface}. Nothing ran.`);
  // A filter's value of a listed field (SAP_MASK_FIELDS) is hidden wherever it shows, as a value typed into that field is;
  // one too short to hide so is refused (tooShort). A date is typed later, in the user's format: learned as it is typed.
  const m = masker();
  const pieces = (f: Filter) => [f.sent, ...[f.low, f.high].filter((c): c is string => typeof c === "string")];
  const unhidden = (listed: (field: string) => boolean) => args.where.find((f) => listed(f.field) && pieces(f).some((p) => !m.learn(p)))?.field;
  const byName = (field: string) => m.listedColumn(field, field) || m.listedLabel(field);
  const short = unhidden(byName);
  if (short) return fail(`${tooShort(short)} Nothing ran.`);
  const name = `readTable ${args.table}`;
  const logon = logonOf(info);
  const formats = formatsOf(ctx);
  let at_ = "";
  // F8 sent in this run (it ran, or its act failed on the way and may have reached SAP): SE16N's selection is SAP's to
  // finish now. Not when the guard did not send it (SAP still busy with the step before, a refusal).
  let selecting = false;
  /** The last step that ran: a read of the screen that fails after it names it. */
  let ran = "";
  const step = async (raw: Record<string, unknown>, field?: string, selects = false) => {
    const why = await guarded(ctx, at, args.timeout ? { ...raw, timeout: args.timeout } : raw);
    if (selects) selecting = !why || !NOT_SENT.test(why);
    if (why) {
      at_ = ` at ${stepText(field ? { ...raw, field } : raw)}`;
      throw new Stopped(why);
    }
    ran = stepText(field ? { ...raw, field } : raw);
  };
  // The screen once SAP is done; still busy after the wait, or its answer lost: stopped, never read as "no rows".
  let last = "";
  const look = async () => {
    const v = await ctx.settled(driver);
    if (stillWorking(v) || lostAnswer(v)) throw new Stopped(`SAP is still working, or its answer was lost (waited 15 s): look again in a moment (sap_look) before anything else`);
    return (last = v);
  };
  // An answer of rows, SAP left on SE16N (the screen read last): no screen the next action's answer calls unseen (views.ts left).
  const done = (answer: string) => {
    ctx.views.left(info.id, last);
    return text(answer);
  };
  /**
   * F8, and the screen after it: neither waited for past the call's time (ANSWER_BY_MS), unless the read has a
   * "timeout" of its own. A read of the screen still running then is left to end by itself (SAP GUI's host stops it).
   */
  const f8 = async () => {
    const sent = now();
    const left = () => Math.max(F8_LEAST_MS, deadline - now());
    await step({ do: "key", key: "F8", ...(args.timeout ? {} : { timeout: Math.ceil(left() / 1000) }) }, undefined, true);
    if (args.timeout) return look();
    const reading = look();
    reading.catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        at_ = " after key F8";
        reject(new Unanswered(`SAP had not answered it after ${Math.round((now() - sent) / 1000)} s, and this call answers in time: look at the screen in a moment (sap_look)`));
      }, left());
    });
    try {
      return await Promise.race([reading, late]);
    } finally {
      clearTimeout(timer);
    }
  };
  let rows: Map<string, { row: number; label: string }> | undefined;
  const listed = (f: Filter) => byName(f.field) || m.listedLabel(rows?.get(f.field)?.label);
  /** Each filter's From and To as typed in `format`. */
  const typedIn = (where: Filter[], format: string) => where.map((f) => [f.low, ...(f.high === undefined ? [] : [f.high])].map((c) => cellText(c, format)));
  /** SE16N from the start: the table, its field list, the maximum of hits, the filters as typed, F8; the screen after. */
  const run = async (where: Filter[], typed: string[][]) => {
    selecting = false;
    await step({ do: "okcode", value: "/nSE16N" });
    let v = await look();
    const tab = fieldId(v, "GD-TAB");
    if (!tab || popupIn(v)) throw new Stopped(`SE16N did not open${said(v)}`);
    await step({ do: "set", id: tab, value: args.table });
    await step({ do: "key", key: "Enter" });
    v = await look();
    const s = statusOf(v);
    if (s?.type === "E" || s?.type === "A" || popupIn(v)) throw new Stopped(`SE16N did not take table ${args.table}${said(v)}`);
    const list = fieldList(v);
    if (!list) throw new Stopped(`SE16N shows no field list for ${args.table}${said(v)}`);
    // One hit more than is read: more than TABLE_ROWS that match are told apart from exactly TABLE_ROWS.
    const max = fieldId(v, "GD-MAX_LINES");
    if (max) await step({ do: "set", id: max, value: String(TABLE_ROWS + 1) });
    if (where.length) {
      if (!rows) {
        // Past the call's search time, once this search read for a while of its own (FIELD_SEARCH_LEAST_MS).
        const searching = now();
        const late = () => now() - t0 > FIELD_SEARCH_MS && now() - searching > FIELD_SEARCH_LEAST_MS;
        const search = await rowsOfFields(driver, v, list, where.map((f) => f.field), listsOf(ctx), `${logon}|${args.table}`, late);
        rows = search.list.rows;
        // A field the mask list names by its label (SE16N's Fld name): its value is hidden too.
        const byLabel = unhidden((field) => m.listedLabel(rows?.get(field)?.label));
        if (byLabel) throw new Stopped(`${tooShort(byLabel)} Nothing was selected.`);
        const missing = where.map((f) => f.field).filter((f) => !rows?.has(f));
        if (missing.length && search.cut) {
          const { searched, total } = search.list;
          const few = search.visible !== undefined && search.visible <= 4 ? ` This window shows ${search.visible} rows of the list at a time; a taller one reads it in fewer steps.` : "";
          const call = then.length ? `{"actions":[${[args, ...then].map(callText).join(",")}]}` : callText(args);
          throw new NotYet(
            `readTable ${args.table}: not read yet. ${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} not in rows 0 to ${searched - 1} of SE16N's field list (${total ?? "more"} rows), read so far; nothing was selected, so that this call answers in time.${few} The same call again reads on from row ${searched}; send next:\n${call}`,
          );
        }
        if (missing.length) {
          const known = [...rows.keys()];
          throw new Stopped(`${args.table} has no field ${missing.join(", ")} in SE16N's field list; ${known.length ? `its fields: ${known.slice(0, 40).join(", ")}${known.length > 40 ? ", ..." : ""}` : "it lists none"}. Nothing was selected.`);
        }
      }
      // From the top of the field list down: ECC's Web GUI did not scroll the list back up one row after a filter was
      // typed (0.9.1 check: PLAF PEDTR on row 13, then PSTTR on row 12, stopped; PSTTR first ran).
      const inList = rows;
      const down = [...where.entries()].sort(([, a], [, b]) => (inList.get(a.field)?.row ?? 0) - (inList.get(b.field)?.row ?? 0));
      for (const [i, f] of down) {
        const [low, high] = typed[i] as string[];
        const row = rows.get(f.field)?.row;
        // A listed field's date, as typed in the user's format, is hidden before its step is kept anywhere. A bound
        // (the first or the last day) is no value of SAP's: not learned.
        if (listed(f)) for (const [c, t] of [[f.low, low], [f.high, high]] as const) if (isDay(c) && c !== FIRST && c !== LAST) m.learn(t);
        await step({ do: "set", id: list, row, col: "LOW", value: low }, f.field);
        if (high !== undefined) await step({ do: "set", id: list, row, col: "HIGH", value: high }, f.field);
      }
    }
    return f8();
  };
  try {
    let where = args.where;
    let format = formats.get(logon) ?? writtenFormat(args.sent) ?? ISO;
    let typed = typedIn(where, format);
    let v = await run(where, typed);
    let grid = resultGrid(v);
    // A date SAP did not take: it names the user's format. The dates in it once more from the start, with what else
    // is a date (retaken). The same values again would only fail again: said instead.
    const asked = () => (grid ? undefined : statusOf(v)?.type === "E" ? formatIn(statusOf(v)?.text ?? "") : undefined);
    const days = (w: Filter[]) => w.some(hasDay);
    let wanted = asked();
    if (wanted) {
      const again = retaken(where);
      const retyped = typedIn(again, wanted);
      if (JSON.stringify(retyped) === JSON.stringify(typed)) throw new Stopped(noDate(where, typed, wanted));
      formats.set(logon, wanted);
      [where, format, typed] = [again, wanted, retyped];
      v = await run(where, typed);
      grid = resultGrid(v);
      wanted = asked();
      if (wanted) throw new Stopped(noDate(where, typed, wanted));
    }
    // No row for bare 8-digit days typed as sent, their fields' names not saying they hold dates (GLTRP "20021204"): a
    // DD.MM.YYYY logon reads one as 20.02.1204, with no error to start again on (0.9.0 after-fixes check, N1). Once more
    // with each as the day, in the logon's format (DD.MM.YYYY when not known: the one of SAP's that reads such a number as
    // another day). Rows prove they were dates. Else the answer as typed stands: true either way for one; for several
    // (PSTTR and PEDTR, review of #348), one may be a date and another a number, which neither run typed: said.
    const none = (view: string, g: string | undefined) => {
      const st = statusOf(view);
      return g ? hitsOf(view, g) === 0 : !popupIn(view) && (!st || !/^[EA]$/.test(st.type) || NO_HIT.test(st.text));
    };
    const day = formats.get(logon) ?? DAY_FIRST;
    const again = none(v, grid) ? misread(where, typed, day) : undefined;
    let mixed = "";
    if (again) {
      const retyped = typedIn(again, day);
      const v2 = await run(again, retyped);
      const g2 = resultGrid(v2);
      const named = g2 || statusOf(v2)?.type !== "E" ? undefined : formatIn(statusOf(v2)?.text ?? "");
      if (g2 && hitsOf(v2, g2) !== 0) {
        formats.set(logon, day);
        [where, format, typed, v, grid] = [again, day, retyped, v2, g2];
      } else if (named) formats.set(logon, named);
      const read = again.filter((f, i) => f !== where[i]).map((f) => f.field);
      if (read.length > 1 && !named && where !== again)
        mixed = `, also with ${read.slice(0, -1).join(", ")} and ${read.at(-1)} as days. SAP may read 8 digits as ${day.replace(/[^YMD]/g, "")}: send each date among them as YYYY-MM-DD`;
    }
    const filters = where.map((f, i) => `${f.field}=${(typed[i] as string[]).join("..")}`).join(", ");
    const head = `${name} (SE16N${filters ? `, where ${filters}` : ""})`;
    // SAP took the dates as typed (it listed rows, or found none): that is the user's format when nothing else could
    // read them, ISO or a day past 12 (the bound 12/31/9999 of ">=" is one). "06/01/2024" proves nothing: a DD.MM.YYYY
    // logon may read it as 6 January.
    const proven = format === ISO || where.some((f) => [f.low, f.high].some((c) => isDay(c) && c.d > 12));
    const took = () => days(where) && proven && formats.set(logon, format);
    if (!grid) {
      const st = statusOf(v);
      if (popupIn(v) || ((st?.type === "E" || st?.type === "A") && !NO_HIT.test(st.text))) throw new Stopped(`SE16N did not list ${args.table}${said(v)}`);
      took();
      return done(`${head}: 0 rows match${st && !NO_HIT.test(st.text) ? ` (SAP: "${st.text}")` : ""}${mixed}.`);
    }
    took();
    const hits = hitsOf(v, grid);
    if (hits === 0) return done(`${head}: 0 rows match${mixed}.`);
    const n = Math.min(hits ?? TABLE_ROWS, TABLE_ROWS);
    const read = await ctx.part(driver, info.id, { id: grid, rows: `0-${n - 1}`, cols: args.cols });
    const cut = hits !== undefined && hits > TABLE_ROWS;
    const said_ = cut
      ? `more than ${TABLE_ROWS} rows match; rows 0 to ${TABLE_ROWS - 1} are read (narrow "where" for the others)`
      : hits === undefined
        ? "SE16N did not say how many rows match; these are read"
        : `${hits} row${hits === 1 ? "" : "s"} match`;
    // Named columns of many rows are cut as every column is (part cuts a read of "*").
    const body = allColumns(readCols(args.cols)) ? read.text : capRows(read.text, grid, undefined, args.cols);
    return done(`${head}: ${said_}.\n${body}`);
  } catch (e) {
    if (e instanceof NotYet) return text(e.message);
    const why = e instanceof Stopped ? e.message : messageOf(e);
    // F8 that SAP has not answered: the selection runs on, and the session waits for it (ACDOCA by a field that is not
    // its key ran 13 min on S/4, M5 checks). Said with what the user and the agent can do.
    const busy = e instanceof Unanswered || STILL_BUSY.test(why);
    const runs = selecting && busy ? `${/[.!?]$/.test(why) ? "" : "."} ${SELECTION_RUNS}${info.surface === "sapgui" ? " The user can end it in SAP GUI with Stop Transaction." : ""} ${MORE_KEYS}` : "";
    // A read failed after a step that ran, not the step: said so.
    if (!at_ && !(e instanceof Stopped) && ran) at_ = ` after ${ran}, which ran`;
    // SAP not done: a read of the screen would wait as long again (SAP GUI's host, 60 s), for a screen that says so.
    const screen_ = busy ? undefined : await driver.look({ compact: true }).catch(() => undefined);
    const screen = screen_ === undefined ? (busy ? "" : `${/[.!?]$/.test(why) ? "" : "."} The screen could not be read: look at it (sap_look) before you send anything.`) : `\n\n${ctx.views.present(info.id, screen_, true)}`;
    return fail(`${name} stopped${at_}: ${why}${runs}${screen}`);
  }
}

/** An answer that gives a read of the screen to go on with ("sap_look {...} reads on", core/reads.ts capRows). */
const READS_ON = /\breads on\b/;

/**
 * The time a call of several readTables may take: none starts that would take it past this, at the pace of the longest
 * so far. An MCP client waits 60 s for an answer by default (the SDK's; progress does not extend it unless the client
 * asks); five reads took 62 s on Web GUI, single reads 12 to 33 s (0.9.0 after-fixes check).
 */
export const READS_BUDGET_MS = 40_000;

/**
 * Several readTables of one call (readTableCall), in order on the session `at` in its one turn: their answers one after
 * another. One that stops ends the call, and so does one whose rows go on, as its "reads on" read is of the screen it
 * left; past MAX_TABLES, or when the next would take the call (since `since`) past READS_BUDGET_MS, the call ends too. The
 * ones not run are given as the exact call to send next. Each runs as runReadTable runs it, every step judged by the
 * guard; the first always runs.
 */
export async function runReadTables(ctx: BatchContext, at: string | undefined, list: ReadTable[], since?: number): Promise<CallToolResult> {
  const now = ctx.now ?? Date.now;
  const t0 = since ?? now();
  const parts: string[] = [];
  let r: CallToolResult = text("");
  let longest = 0;
  const next = (why: string, rest: ReadTable[]) => `Not run, ${why}; send next:\n${rest.length === 1 ? callText(rest[0] as ReadTable) : `{"actions":[${rest.map(callText).join(",")}]}`}`;
  for (const [i, args] of list.entries()) {
    const spent = now() - t0;
    const why = i >= MAX_TABLES ? `as a call reads ${MAX_TABLES} tables at most` : i > 0 && spent + longest > READS_BUDGET_MS ? `so that this call answers in time (${Math.round(spent / 1000)} s so far)` : undefined;
    if (why) {
      parts.push(next(why, list.slice(i)));
      break;
    }
    const start = now();
    const rest = list.slice(i + 1);
    r = await runReadTable(ctx, at, args, rest, t0);
    longest = Math.max(longest, now() - start);
    parts.push(r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n"));
    // One that stopped to answer in time names itself and the reads after it as the call to send next.
    if (NOT_YET.test(parts.at(-1) as string)) break;
    if (rest.length && (r.isError || READS_ON.test(parts.at(-1) as string))) {
      parts.push(next(r.isError ? "as the one above stopped" : "as the rows above go on from this screen", rest));
      break;
    }
  }
  return { ...r, content: [{ type: "text", text: parts.join("\n\n") }] };
}

const hasDay = (f: Filter): boolean => isDay(f.low) || isDay(f.high);

/** The one standard SAP date format that reads a bare 8-digit day of 2001 to 2012 as another day (20021204: 20.02.1204). */
const DAY_FIRST = "DD.MM.YYYY";

/**
 * The filters with each bare 8-digit day SAP may have read as another day typed as the day, or undefined when there is
 * none: its every value typed as sent is 8 digits, a day as YYYYMMDD that `format` reads (in its order, without
 * separators) as another day. Each may be a document's number too: SAP's rows say (runReadTable).
 */
function misread(where: Filter[], typed: string[][], format: string): Filter[] | undefined {
  const other = (t: string) => {
    const ymd = dateOf(t, true);
    const as = dayFrom(format.replace(/[^YMD]/g, ""), t);
    return /^\d{8}$/.test(t) && isDay(ymd) && !!as && dayIn(ISO, as) !== dayIn(ISO, ymd);
  };
  const read = where.map((f, i): Filter | undefined => {
    const cells = typed[i] as string[];
    if (hasDay(f) || !cells.every((t) => /^\d{8}$/.test(t)) || !cells.some(other)) return undefined;
    try {
      const g = filterOf(f.field, f.sent, true);
      return hasDay(g) ? { ...g, sent: f.sent } : undefined;
    } catch {
      return undefined;
    }
  });
  return read.some(Boolean) ? where.map((f, i) => read[i] ?? f) : undefined;
}

/**
 * The filters to type again once SAP said a date was typed wrong, naming the user's format. A value written as a date
 * ("2024-06-01") in a field whose name did not say it holds one is one now. A bare number may be a plant, a year or a
 * document as well ("1000", "80000112"; review of #347): it is read as a date ("20240601", "*2024", a year "2024" in a
 * field named as a date) only when nothing was typed or written as a date and it is the only value that can be one.
 * SAP taking the run again then proves it was the date: every other value is typed as before.
 */
function retaken(where: Filter[]): Filter[] {
  const read = where.map((f): Filter | undefined => {
    if (hasDay(f)) return undefined;
    const v = f.sent.trim();
    try {
      const g = filterOf(f.field, /^\d{4}$/.test(v) && DATE_FIELD.test(f.field) ? `*${v}` : v, true);
      return hasDay(g) ? { ...g, sent: f.sent } : undefined;
    } catch {
      return undefined;
    }
  });
  const written = read.map((g, i) => !!g && /\d[./-]\d/.test((where[i] as Filter).sent));
  const bare = read.filter((g, i) => g && !written[i]).length;
  const alone = bare === 1 && !written.some(Boolean) && !where.some(hasDay);
  return where.map((f, i) => (read[i] && (written[i] || alone) ? (read[i] as Filter) : f));
}

/**
 * Why no date SAP takes could be typed: the filters whose values are no date in `format` and may hold one (a field named
 * as a date, a value written like one, 8 digits), as sent, and the format SAP wants. Several that may each be the date
 * (8 digits: a document number too) are named as one or the other.
 */
function noDate(where: Filter[], typed: string[][], format: string): string {
  const sure = (f: Filter) => DATE_FIELD.test(f.field) || /\d[./-]|\*/.test(f.sent);
  const bad = where.filter((f, i) => (typed[i] as string[]).some((t) => !dayFrom(format, t)) && (sure(f) || /^\d{8}$/.test(f.sent.trim())));
  const which = bad.length ? ` in ${bad.map((f) => `${f.field} "${f.sent}"`).join(bad.length > 1 && !bad.every(sure) ? " or " : ", ")}` : " as typed";
  return `SAP took no date${which}: it wants ${format}, one date or a range "${format}..${format}"${bad.some((f) => f.sent.includes("*")) ? ' (a date takes no "*")' : ""}.`;
}

/**
 * Why a filter on a listed field is refused: SE16N's field list shows its value in a row of its own (Fr.Value), which the
 * masker cannot tie to the field, so only a value it hides wherever it appears may be set (mask.ts learn).
 */
const tooShort = (field: string) => `${field} is in SAP_MASK_FIELDS, and its value is too short to hide in SE16N's field list (under 3 characters, or a unit): filter by other fields.`;

/** A step as the answer names it: "okcode /nSE16N", "set GD-TAB", "set LAND1", "key F8" (no value: it may be masked). */
function stepText(raw: Record<string, unknown>): string {
  if (raw.do === "okcode") return `okcode ${String(raw.value)}`;
  if (raw.do === "key") return `key ${String(raw.key)}`;
  return `set ${typeof raw.field === "string" ? raw.field : String(raw.id).split("/").pop()?.replace(/^(?:ctxt|txt)/, "")}`;
}

/** ": E Table XYZ is not active" from the status bar, or a popup's mention; "" when neither. */
function said(view: string): string {
  const s = statusOf(view);
  return `${s ? `: SAP says ${s.type} "${s.text}"` : ""}${popupIn(view) ? "; a popup is open" : ""}`;
}

/** The last row a read of rows gives ("  row 119: ...", "  rows 120 to 130: (empty)"), if any. */
function lastRowOf(read: string): number | undefined {
  let last: number | undefined;
  for (const m of read.matchAll(/^ {2}rows? (\d+)(?: to (\d+))?\b/gm)) last = Math.max(last ?? 0, Number(m[2] ?? m[1]));
  return last;
}

/** The most reads of SE16N's field list for the filters' rows: some 2,400 fields where it shows 2 rows. */
const FIELD_LIST_READS = 20;

/**
 * The time a readTable may spend looking for its fields in SE16N's field list: past it, it answers how far it read, and
 * the same call again reads on (SAP-243: ECC's SAP GUI shows 2 rows of the list a page, 0.6 s each; BSEG's row 362 took
 * 2 min, past the 60 s an MCP client waits). The rest of the read (F8, the rows) fits in what is left of a minute.
 */
export const FIELD_SEARCH_MS = 30_000;

/**
 * The least time a search of the field list reads in a call, past FIELD_SEARCH_MS too: each call reads on, also where
 * SE16N's start took the call's time (a slow system), and the same call again gets further (review of #359).
 */
const FIELD_SEARCH_LEAST_MS = 10_000;

/**
 * The time from the call's start by which a readTable stops waiting for SAP's answer to F8, unless the read has a
 * "timeout" of its own: an MCP client waits 60 s (the SDK's default). Live, SAP GUI took F8, and its read of the screen
 * after it waited 60 s, then the read for the answer 60 s more: the answer came 2 min 40 s after the call (ACDOCA, S/4,
 * M5 checks). F8 waits at least F8_LEAST_MS.
 */
export const ANSWER_BY_MS = 50_000;
const F8_LEAST_MS = 1_000;

/** A field's row in SE16N's field list (from 0) and its label there (SCRTEXT_M). */
type FieldRow = { row: number; label: string };

/**
 * SE16N's field list of one table, as this server read it on one logon: the row and label of each field it read,
 * how far it read (rows 0 to `searched` - 1), and how many rows the list said it has. A later read takes a field's row
 * from here, and reads that row again before it sets a filter there: a table's fields may move (a transport).
 */
interface FieldList {
  rows: Map<string, FieldRow>;
  searched: number;
  total: number | undefined;
}
const fieldLists = new WeakMap<BatchContext, Map<string, FieldList>>();
const listsOf = (ctx: BatchContext): Map<string, FieldList> => fieldLists.get(ctx) ?? (fieldLists.set(ctx, new Map()).get(ctx) as Map<string, FieldList>);
/** The most tables whose field lists a server keeps. */
const FIELD_LISTS_KEPT = 100;

/** Does a row's line, as read with every column, hold `field` as a cell's whole value (its technical name)? */
const holds = (line: string, field: string): boolean => new RegExp(`[:;=] ?${literal(field)}\\s*(?:;|$)`).test(line);

/** The fields' rows: all found, or not (some not in the list, or the search stopped at its time: `cut`). */
interface Search {
  /** The kept list of the table: every field read so far, the ones asked for among them. */
  list: FieldList;
  /** The search stopped at its time with fields not found, past row `list.searched` - 1 of the list. */
  cut: boolean;
  /** Rows of the list on the screen at a time, as it said. */
  visible: number | undefined;
}

/**
 * The rows of SE16N's field list that hold `fields`, by their technical names (the FIELDNAME column, the same in every
 * language), with their labels (SCRTEXT_M). A field this server found before on this logon is checked first: its row
 * read again (the label fresh, which masking reads). Any other is looked for from the top of the list, or from where an
 * earlier search of it stopped, page by page, until all are found (a read stops at the page that holds the last: ECC's
 * SAP GUI shows 2 rows a page, and a read of the whole list took 25 to 50 s for a field on row 1 or 4, M5 checks), the
 * list ends, or `late` says the search's time is up. A kept row that holds another field now, or a list of another
 * length, means the table changed: what was kept of it is dropped and the list read from the top.
 */
async function rowsOfFields(d: Driver, view: string, list: string, fields: string[], kept: Map<string, FieldList>, key: string, late: () => boolean): Promise<Search> {
  // Unknown when the reader cannot tell ("rows ?"): read on until the list ends.
  const total = fieldListRows(view, list);
  const visible = Number(new RegExp(`^${literal(list)} {2}table {2}rows \\S+ \\(visible (\\d+)`, "m").exec(view)?.[1] ?? Number.NaN) || undefined;
  let known = kept.get(key);
  if (known && known.total !== total) known = undefined;
  const fresh = (): FieldList => ({ rows: new Map(), searched: 0, total });
  let l = known ?? fresh();
  const found = new Set<string>();
  const read = async (from: number, to: number, until: (rows: string[]) => boolean) =>
    d.look({ compact: true, id: list, rows: { from, to: total === undefined ? to : Math.min(total - 1, to) }, cols: ["SCRTEXT_M", "FIELDNAME"], until });
  const take = (text: string) => {
    for (const [f, r] of fieldRows(text)) {
      l.rows.set(f, r);
      if (fields.includes(f)) found.add(f);
    }
  };
  // The rows kept: each read again, one at a time; one on the list's first page from the top, which moves nothing.
  for (const f of fields) {
    const at = known && !found.has(f) ? known.rows.get(f)?.row : undefined;
    if (at === undefined) continue;
    const text = await read(visible !== undefined && at < visible ? 0 : at, at, () => true);
    if (fieldRows(text).get(f)?.row === at) take(text);
    else {
      // Another field there now: the table changed since it was read.
      l = fresh();
      found.clear();
      known = undefined;
      break;
    }
  }
  const missing = () => fields.filter((f) => !found.has(f));
  // The others, from where the list was read to. Cut at its time only once this call read on (a page at least): else
  // the same call again would stop where this one did (review of #359: rows 0 to -1, three times).
  const begun = l.searched;
  let cut = false;
  for (let from = l.searched, reads = 0; missing().length && (total === undefined || from < total) && reads < FIELD_LIST_READS; reads++) {
    if (from > begun && late()) {
      cut = true;
      break;
    }
    const want = missing();
    const text = await read(from, from + MAX_READ_ROWS - 1, (rows) => want.every((f) => rows.some((r) => holds(r, f))) || late());
    take(text);
    const last = lastRowOf(text);
    if (last === undefined || last < from) break;
    from = last + 1;
    l.searched = Math.max(l.searched, from);
  }
  if (missing().length && l.searched > begun && late() && (total === undefined || l.searched < total)) cut = true;
  kept.delete(key);
  if (kept.size >= FIELD_LISTS_KEPT) kept.delete(kept.keys().next().value as string);
  kept.set(key, l);
  return { list: l, cut, visible };
}

/**
 * One step of a readTable, as one action of sap_act: normalised, judged on the screen it acts on once SAP is done with
 * the step before, run as judged, kept in the history and recording. Undefined when it ran; else why it did not. A step
 * the guard rates as a possible write is not run, whatever SAP_WRITE allows: readTable only reads.
 */
async function guarded(ctx: BatchContext, at: string | undefined, raw: Record<string, unknown>): Promise<string | undefined> {
  const action = normalizeAction(raw);
  const j = await ctx.judge(at, action, false, undefined, true);
  if ("refused" in j && j.refused !== undefined) {
    refusedOn(j.driver, action, String(j.refused));
    return `Refused: ${j.refused}`;
  }
  if (j.unsettled) return `Not run: ${ctx.unsettledText(j.unsettled.why, "this step", "send readTable again")}`;
  const { driver, info, assessment, verdict, screen } = j;
  if (!assessment || !verdict) return "Not run: the step was not judged";
  if (assessment.risk === "commit" || assessment.closes) {
    const why = `readTable only reads, and this step may write (${assessment.reason})`;
    ctx.tell(info, action, "refused", undefined, assessment.risk);
    refusedOn(driver, action, why, assessment.risk);
    return `Not run: ${why}`;
  }
  if (!verdict.run) {
    const why = "refused" in verdict ? verdict.refused : "the guard did not let it run";
    ctx.tell(info, action, "refused", undefined, assessment.risk);
    refusedOn(driver, action, why, assessment.risk);
    return `Refused: ${why}`;
  }
  const acting = asJudged(j.action, assessment);
  try {
    await ctx.runWithHistory(info.id, acting, () => ctx.recorder.act(driver, acting, assessment.risk, () => ctx.actAsJudged(driver, acting, screen ?? ""), acting.id));
  } catch (e) {
    return e instanceof NotRun ? `Not run: ${e.message}` : messageOf(e);
  }
  ctx.tell(info, acting, "ran");
  // A step that led into a transaction the agent may not work in is left at once, as after any action (server.ts perform).
  const after = await driver.refresh().catch(() => undefined);
  const landed = after && sessionRefusal(ctx.policy, after);
  if (landed) return `this led to a transaction the agent may not work in: ${landed}. ${await ctx.leave(driver, after.surface)}`;
  return undefined;
}
