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
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { fail, text } from "./answers.js";
import type { BatchContext } from "./batch-runner.js";
import { lostAnswer, NotRun } from "./batch.js";
import { normalizeAction, READ_TABLE } from "./core/action.js";
import { asJudged, sessionRefusal } from "./core/guard.js";
import { masker, refusePlaceholder } from "./core/mask.js";
import { ALL_COLUMNS, allColumns, capRows, MAX_READ_ROWS, readCols, rowControls } from "./core/reads.js";
import { ActionError, type Driver, messageOf } from "./core/types.js";
import { refusedOn } from "./ledger.js";
import { stillWorking } from "./record/screen.js";

/** Is this `{"do":"readTable",...}`, in any case? */
export const isReadTable = (raw: unknown): boolean =>
  !!raw && typeof raw === "object" && !Array.isArray(raw) && typeof (raw as { do?: unknown }).do === "string" && ((raw as { do: string }).do.trim().toLowerCase() === READ_TABLE.toLowerCase());

/** The rows one readTable reads at most: as many as one read of rows. More that match are said, not read. */
export const TABLE_ROWS = MAX_READ_ROWS;

/** A readTable as sent: the table, its filters (field, value) and the columns to read ("*": all). */
export interface ReadTable {
  table: string;
  where: [string, string][];
  cols: string;
  /** Seconds each step may take (a large table's F8), as an action's "timeout". */
  timeout?: number;
}

/** A table's or a field's name in the ABAP Dictionary: letters, digits, "_" and a /namespace/. */
const DDIC = /^(?:\/[A-Z0-9_]{1,10}\/)?[A-Z0-9_]{1,30}$/;
const HOW = 'e.g. {"do":"readTable","table":"T001","where":{"LAND1":"US"},"cols":"BUKRS,BUTXT"}';

/**
 * A readTable's arguments, checked, or an ActionError that says what is wrong and what to send. "where" is an object
 * of field and value, or "A=1&B=2" as a row search writes it; "columns" is taken for "cols", a list for a text.
 */
export function readTableArgs(raw: Record<string, unknown>): ReadTable {
  const known = new Set(["do", "table", "where", "cols", "columns", "timeout"]);
  const other = Object.keys(raw).filter((k) => !known.has(k));
  if (other.length) throw new ActionError(`readTable takes "table", "where" and "cols", not ${other.map((k) => `"${k}"`).join(", ")}: ${HOW}.`);
  const table = typeof raw.table === "string" ? raw.table.trim().toUpperCase() : "";
  if (!DDIC.test(table)) throw new ActionError(`readTable needs "table", the table's name in the ABAP Dictionary: ${HOW}.`);
  const where: [string, string][] = [];
  const given = typeof raw.where === "string" ? Object.fromEntries(raw.where.split("&").filter((p) => p.trim()).map((p) => [p.slice(0, Math.max(0, p.indexOf("="))), p.slice(p.indexOf("=") + 1)])) : raw.where;
  if (given !== undefined && given !== null) {
    if (typeof given !== "object" || Array.isArray(given)) throw new ActionError(`readTable's "where" is an object of field and value: ${HOW}.`);
    for (const [k, v] of Object.entries(given as Record<string, unknown>)) {
      const field = k.trim().toUpperCase();
      if (!DDIC.test(field)) throw new ActionError(`"${k.slice(0, 40)}" in "where" is no field name: name each field by its technical name, ${HOW}.`);
      if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") throw new ActionError(`"where" gives ${field} one value, a text or a number: ${HOW}.`);
      const value = String(v).trim();
      if (/[\r\n]/.test(value)) throw new ActionError(`The value of ${field} in "where" is one line.`);
      // SE16N reads an empty From value as no filter: every row would come back under "where".
      if (!value) throw new ActionError(`"where" gives ${field} no value, and SE16N reads an empty value as no filter: leave ${field} out, or read the rows and look for its blank cells.`);
      refusePlaceholder({ value });
      if (where.some(([f]) => f === field)) throw new ActionError(`${field} is twice in "where".`);
      where.push([field, value]);
    }
  }
  if (where.length > 20) throw new ActionError('readTable takes 20 fields in "where" at most.');
  const c = raw.cols ?? raw.columns;
  const cols = Array.isArray(c) ? c.map(String).join(",") : typeof c === "string" ? c : c === undefined || c === null ? ALL_COLUMNS : undefined;
  if (cols === undefined || !readCols(cols).length) throw new ActionError(`readTable's "cols" names the columns to read, e.g. "BUKRS,BUTXT", or "*" for all.`);
  const timeout = typeof raw.timeout === "number" && raw.timeout > 0 ? raw.timeout : undefined;
  return { table, where, cols, ...(timeout ? { timeout } : {}) };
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
 * Runs a readTable on the session `at`, in its turn: every step judged by the guard, none that may write. The answer is
 * the rows read, after a line that says how many matched and whether the read was cut off; or why it stopped, with the
 * screen it stopped on.
 */
export async function runReadTable(ctx: BatchContext, at: string | undefined, args: ReadTable): Promise<CallToolResult> {
  const { driver, info } = await ctx.attach(at);
  if ((info.surface !== "sapgui" && info.surface !== "webgui") || info.method === "diag")
    return fail(`readTable runs in an SAP GUI or Web GUI session (SE16N); this one is ${info.method === "diag" ? "SAP GUI read by DIAG" : info.surface}. Nothing ran.`);
  // A filter's value of a listed field (SAP_MASK_FIELDS) is hidden wherever it shows, as a value typed into that field is;
  // one too short to hide so is refused (tooShort).
  const m = masker();
  const unhidden = (listed: (field: string) => boolean) => args.where.find(([field, value]) => listed(field) && !m.learn(value))?.[0];
  const short = unhidden((field) => m.listedColumn(field, field) || m.listedLabel(field));
  if (short) return fail(`${tooShort(short)} Nothing ran.`);
  const name = `readTable ${args.table}`;
  let at_ = "";
  const step = async (raw: Record<string, unknown>, field?: string) => {
    const why = await guarded(ctx, at, args.timeout ? { ...raw, timeout: args.timeout } : raw);
    if (why) {
      at_ = ` at ${stepText(field ? { ...raw, field } : raw)}`;
      throw new Stopped(why);
    }
  };
  // The screen once SAP is done; still busy after the wait, or its answer lost: stopped, never read as "no rows".
  const look = async () => {
    const v = await ctx.settled(driver);
    if (stillWorking(v) || lostAnswer(v)) throw new Stopped(`SAP is still working, or its answer was lost (waited 15 s): look again in a moment (sap_look) before anything else`);
    return v;
  };
  try {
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
    if (args.where.length) {
      const rows = await rowsOfFields(driver, v, list, args.where.map(([f]) => f));
      // A field the mask list names by its label (SE16N's Fld name): its value is hidden too.
      const byLabel = unhidden((field) => m.listedLabel(rows.get(field)?.label));
      if (byLabel) throw new Stopped(`${tooShort(byLabel)} Nothing was selected.`);
      const missing = args.where.map(([f]) => f).filter((f) => !rows.has(f));
      if (missing.length) {
        const known = [...rows.keys()];
        throw new Stopped(`${args.table} has no field ${missing.join(", ")} in SE16N's field list; ${known.length ? `its fields: ${known.slice(0, 40).join(", ")}${known.length > 40 ? ", ..." : ""}` : "it lists none"}. Nothing was selected.`);
      }
      for (const [field, value] of args.where) await step({ do: "set", id: list, row: rows.get(field)?.row, col: "LOW", value }, field);
    }
    await step({ do: "key", key: "F8" });
    v = await look();
    const grid = resultGrid(v);
    const where = args.where.length ? `, where ${args.where.map(([f]) => f).join(", ")}` : "";
    if (!grid) {
      const st = statusOf(v);
      if (popupIn(v) || st?.type === "E" || st?.type === "A") throw new Stopped(`SE16N did not list ${args.table}${said(v)}`);
      return text(`${name} (SE16N${where}): no row matches${st ? ` (SAP: "${st.text}")` : ""}. The session is on SE16N's selection screen.`);
    }
    const hits = hitsOf(v, grid);
    if (hits === 0) return text(`${name} (SE16N${where}): no row matches. The session is on SE16N's list.`);
    const n = Math.min(hits ?? TABLE_ROWS, TABLE_ROWS);
    const read = await ctx.part(driver, info.id, { id: grid, rows: `0-${n - 1}`, cols: args.cols });
    const cut = hits !== undefined && hits > TABLE_ROWS;
    const head = cut
      ? `more than ${TABLE_ROWS} rows match; rows 0 to ${TABLE_ROWS - 1} are read (narrow "where" for the others)`
      : hits === undefined
        ? "SE16N did not say how many rows match; these are read"
        : `${hits} row${hits === 1 ? "" : "s"} match`;
    // Named columns of many rows are cut as every column is (part cuts a read of "*").
    const body = allColumns(readCols(args.cols)) ? read.text : capRows(read.text, grid, undefined, args.cols);
    return text(`${name} (SE16N${where}): ${head}.\n${body}`);
  } catch (e) {
    const why = e instanceof Stopped ? e.message : messageOf(e);
    const now = await driver.look({ compact: true }).catch(() => undefined);
    const screen = now === undefined ? "" : `\n\n${ctx.views.present(info.id, now, true)}`;
    return fail(`${name} stopped${at_}: ${why}${screen}`);
  }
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
 * The rows of SE16N's field list that hold `fields`, by their technical names (the FIELDNAME column, the same in every
 * language), with their labels (SCRTEXT_M), read from the top until all are found or the list ends. A read stops short
 * of its range where the list shows few rows (it scrolls so many pages at most): the next starts after its last row.
 */
async function rowsOfFields(d: Driver, view: string, list: string, fields: string[]): Promise<Map<string, { row: number; label: string }>> {
  // Unknown when the reader cannot tell ("rows ?"): read on until the list ends.
  const total = fieldListRows(view, list);
  const found = new Map<string, { row: number; label: string }>();
  for (let from = 0, reads = 0; (total === undefined || from < total) && reads < FIELD_LIST_READS && fields.some((f) => !found.has(f)); reads++) {
    const to = from + MAX_READ_ROWS - 1;
    const read = await d.look({ compact: true, id: list, rows: { from, to: total === undefined ? to : Math.min(total - 1, to) }, cols: ["SCRTEXT_M", "FIELDNAME"] });
    for (const [f, r] of fieldRows(read)) if (!found.has(f)) found.set(f, r);
    const last = lastRowOf(read);
    if (last === undefined || last < from) break;
    from = last + 1;
  }
  return found;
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
