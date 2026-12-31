/**
 * Records a session as a test while an agent drives it.
 *
 * The server calls `act` around every action it runs. While a recording is
 * on, each action that worked becomes a step: the action, the control it
 * was done on, the screen before, and the screen and status bar after. An
 * action that failed or was refused is not a step. The agent marks checks,
 * captures and variables with the other methods; each is tried on the
 * screen as it is, and refused if it does not hold there.
 *
 * The file is written after every change, so a recording survives a crash.
 */
import { lstat, mkdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { isTableCell, lastSegment } from "../core/ids.js";
import { codeOf } from "../view/code.js";
import type { NormalizedAction } from "../guard/action.js";
import { type Action, type Driver, type ObservedStep, type PersonWatcher, RecordingLost, type SessionInfo } from "../core/types.js";
import { ledgerOf, SECRET_NAME } from "../act/ledger.js";
import { captureValue, evaluate, evaluateCell, nowOf, readCell } from "./checks.js";
import { fioriGrid, gridIn, keyOf, rowTarget } from "./rows.js";
import { isVariable, masker } from "../mask/mask.js";
import { atomicWrite, NotRegularFile, readRegular } from "../core/files.js";
import { type Capture, capturedIn, capturedKey, byTitle, type Check, checkProblem, CONTROL_CHECKS, duration, FILE_SUFFIX, FORMAT, type Op, parametriseStep, parseTest, sameControl, type SapTest, serializeTest, slug, type Step, type Subject, withVariable, YES_NO_CHECKS } from "../view/format.js";
import { detour, openable } from "./replay.js";
import { fioriHandle, fioriType, generatedId, keptByClass, popupTitle } from "../view/fiori-screen.js";
import { acceptProposals, acceptWhich, fioriSuccess, propose, proposalList } from "./propose.js";
import { type Control, dialogOf, handleOn, isPopupId, locate, parseScreen, type ParsedScreen, readSettled, refOf, withoutUser } from "../view/screen.js";
import { type GridState, parseGrid, type RowKey, keyText } from "../view/grid.js";

/** @experimental */
export interface RecorderOptions {
  /** Where recordings are written and read (SAP_RECORD_DIR). */
  dir: string;
  /** Record from the first action on, without `start` (SAP_RECORD=on). */
  auto: boolean;
  /** "sap-ui-automation 0.1.0", written into the file. */
  by: string;
  now?: () => Date;
  /**
   * Keep a trace in each step: the compact screen it led to, and with
   * `screenshots` a PNG next to the file (`<name>.trace/step-N.png`). Off for
   * recordings made to be replayed: the screens make the file large.
   */
  trace?: { screens: boolean; screenshots?: boolean };
  /** Poll pause while waiting for a busy screen to settle, in ms (tests). Default: 250 ms. */
  pollMs?: number;
}

type Env = Record<string, string | undefined>;

/** @experimental */
export function recorderOptionsFromEnv(env: Env, by: string, cwd = process.cwd()): RecorderOptions {
  const mode = (env.SAP_RECORD ?? "off").toLowerCase();
  if (mode !== "off" && mode !== "on") throw new Error(`SAP_RECORD must be off or on (got "${env.SAP_RECORD}")`);
  return { dir: env.SAP_RECORD_DIR || join(cwd, "sap-tests"), auto: mode === "on", by };
}

export interface AssertInput {
  check: Subject;
  id?: string | undefined;
  /** For cell: the row, by number now (the recorder keeps the cells that name it) or by its cells. */
  row?: number | RowKey | undefined;
  col?: string | undefined;
  equals?: string | undefined;
  contains?: string | undefined;
  matches?: string | undefined;
}

export interface CaptureInput {
  name: string;
  from: "status" | "field" | "title";
  id?: string | undefined;
  pattern?: string | undefined;
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HOME = new Set(["SESSION_MANAGER", "SMEN", "S000"]);

export { handleOn } from "../view/screen.js";

const NOT_IN_VIEW = " On Fiori only the part of the page in view is read: scroll to the control first.";
/** The id a check or capture keeps. Fiori: as the agent wrote it, as a step does: a whole id may hold parts generated on each load (`__xmlview3--`). */
const checkedId = (screen: ParsedScreen, written: string, found: string | undefined): string => (screen.surface === "fiori" ? written.trim().replace(/^#/, "") : (found ?? written));

/** The screen as it is, once the step before it is over: never one from before that step. */
async function screenOf(driver: Driver, pollMs?: number): Promise<ParsedScreen> {
  // Kept: the recorder's look must not use up what the agent's next look or action is to see (a lost DIAG answer).
  return readSettled(() => driver.look({ compact: false, keep: true }), 15_000, pollMs);
}

/**
 * Is this a value that must never be written? "password": a password field (an id segment "pwd...", type
 * GuiPasswordField, or a value the view hides as "***"); "secret": a field whose id or label looks secret; "masked":
 * a field SAP_MASK_FIELDS lists.
 */
export function secretField(action: Action, control: Control | undefined, password = false): "password" | "secret" | "masked" | undefined {
  const id = String(action.id ?? "");
  // SAP_MASK_FIELDS: a listed field's value is never kept either, nor one that is hidden and typed elsewhere (mask/mask.ts).
  const m = masker();
  if (m.on && (action.do === "set" || action.do === "combo")) {
    const typed = [action.value, action.key].filter((v) => typeof v === "number" || (typeof v === "string" && v && !isVariable(v))).map(String);
    if (typed.length && (m.listed(id, control?.label) || m.listedCell(id, action.col) || typed.some((v) => m.hides(v)))) return "masked";
  }
  if (action.do !== "set" || typeof action.value !== "string" || action.value.startsWith("${")) return undefined;
  const segment = lastSegment(id);
  if (password || /^pwd/i.test(segment) || /password/i.test(control?.type ?? "") || (control?.value === "***" && control.type === "field")) return "password";
  if (SECRET_NAME.test(segment) || SECRET_NAME.test(control?.label ?? "")) return /passw|pwd|kennwort/i.test(`${segment} ${control?.label ?? ""}`) ? "password" : "secret";
  return undefined;
}

/**
 * The texts left of a cell in an ABAP list (`.../txt[34,10]`), in order: a list cell has no label of its own; what
 * names it ("PASSWORD", then maybe a type column) is on its row.
 */
export function rowLabel(screen: ParsedScreen, id: string): string | undefined {
  const cellOf = (x: string) => /^(.*\/)?[a-z]+\[(\d+),(\d+)\]$/i.exec(x);
  const m = cellOf(id);
  if (!m) return undefined;
  const [, prefix = "", col, row] = m;
  const left: [number, string][] = [];
  for (const x of screen.controls) {
    const n = cellOf(x.id);
    const text = (x.label || x.value || "").trim();
    if (n && (n[1] ?? "") === prefix && n[3] === row && Number(n[2]) < Number(col) && text) left.push([Number(n[2]), text]);
  }
  return left.length ? left.sort((p, q) => p[0] - q[0]).map(([, t]) => t).join(" ") : undefined;
}

/**
 * The rows around the row an action names by number ("row") that the screen before does not show (a Fiori table
 * shows none in the full view; a grid scrolled elsewhere): read so the recorder can name the row by its cells. A read
 * of a range scrolls the control and back; never for a table control's cell named by its place on the screen. It runs
 * after the guard's judgement: a Fiori growing list is read as loaded (asIs), not asked for more rows, which would
 * change the page and refuse the act ("the screen changed after it was judged", SAP-47 defect K).
 */
async function rowsAround(driver: Driver, action: NormalizedAction, before: ParsedScreen): Promise<GridState | undefined> {
  const placed = typeof action.row === "number" ? rowTarget(action, locate(before, String(action.id ?? ""))?.control.id, before.text) : undefined;
  if (placed?.row === undefined || gridIn(before.text, placed.table)?.rows.some((r) => r.n === placed.row)) return undefined;
  const text = await driver.look({ compact: true, id: placed.table, rows: { from: Math.max(0, placed.row - 25), to: placed.row + 25 }, keep: true, asIs: true }).catch(() => undefined);
  const g = text === undefined ? undefined : parseGrid(text, placed.table);
  return g?.found ? g : undefined;
}

/** A step's target from the control on `screen`: on Fiori with its UI5 class and popup, which a replay finds it by again. */
function targetOf(c: Control, screen: ParsedScreen, handle?: string): NonNullable<Step["target"]> {
  const popup = popupTitle(screen, c);
  return { id: c.id, type: c.type, ...(c.label ? { label: c.label } : {}), ...(handle ? { handle } : {}), ...(c.ui5 ? { ui5: c.ui5 } : {}), ...(popup !== undefined ? { popup } : {}) };
}

/** A Fiori row an action names by its own id (`__clone1198`, `rows-row0`): its table, by the handle the table's read gives, and its number there. */
interface FioriRow {
  table: Control;
  handle: string;
  n: number;
  grid: GridState;
}

/**
 * The table and number of the Fiori row an action names by the row's own id, read before the action (a press opens
 * the row, and its list is gone): so the recorder names the row by its cells, not by an id UI5 numbers per load.
 */
async function fioriRowOf(driver: Driver, action: NormalizedAction, before: ParsedScreen): Promise<FioriRow | undefined> {
  if (before.surface !== "fiori" || typeof action.row === "number" || !action.id || !/^(press|click|select|dblclick)$/.test(action.do)) return undefined;
  const row = locate(before, String(action.id))?.control;
  const table = row?.type === "row" && row.table ? before.controls.find((c) => c.id === row.table) : undefined;
  if (!row || !table) return undefined;
  // Where the row is: a grid table's row says its number, else its place among the rows on show.
  const at = Number(/(?:^| )row (\d+): /.exec(row.rest)?.[1] ?? before.controls.filter((c) => c.table === table.id).indexOf(row));
  // As loaded, as in rowsAround: this read runs between the guard's judgement and the act.
  const text = await driver.look({ compact: true, id: table.id, rows: { from: Math.max(0, at - 25), to: at + 25 }, keep: true, asIs: true }).catch(() => undefined);
  if (!text) return undefined;
  const grid = parseGrid(text, table.id);
  const n = text
    .split("\n")
    .map((l) => /^ {2}row (\d+) #(\S+?)(?=:? )/.exec(l))
    .find((m) => m && sameControl(row.id, m[2] ?? ""))?.[1];
  const handle = /^[\w.]+ #(\S+)/.exec(text)?.[1] ?? table.id;
  return grid.found && n !== undefined ? { table, handle, n: Number(n), grid } : undefined;
}

/** A row of a Fiori table as the full view shows it: its table, by the handle a replay finds it by, and its cells. */
function fioriRowIn(screen: ParsedScreen, row: Control): FioriRow | undefined {
  const table = screen.controls.find((c) => c.id === row.table);
  const grid = table && fioriGrid(screen, table);
  if (!table || !grid) return undefined;
  const n = Number(/(?:^| )row (\d+): /.exec(row.rest)?.[1] ?? screen.controls.filter((c) => c.type === "row" && c.table === table.id).indexOf(row));
  return { table, handle: fioriHandle(screen.controls, table.id), n, grid };
}

/**
 * A person's step on a Fiori control, which the page names by its whole id (surfaces/fiori/person.ts): a table's row by its
 * cells, as an agent's is (fioriRowOf); a control on a screen read around it by the handle a replay finds it by
 * (fioriHandle); one on neither (a click faster than the read) by what the page said of it. `unlabelled`: its label is
 * not known, so with SAP_MASK_FIELDS set a value typed there is not kept.
 */
function fioriPerson(o: ObservedStep, before: ParsedScreen | undefined, after: ParsedScreen | undefined): { row?: FioriRow; unlabelled: boolean; finish: (step: Step) => void } {
  const id = typeof o.action?.id === "string" ? o.action.id : "";
  if (!id || !o.action || (before ?? after)?.surface !== "fiori") return { unlabelled: false, finish: () => {} };
  const verb = o.action.do;
  const on = (s: ParsedScreen | undefined) => (s ? s.controls.find((c) => c.id === id) : undefined);
  const where = on(before) ? before : on(after) ? after : undefined;
  const c = on(where);
  const row = where === before && c?.type === "row" && c.table && /^(press|select|check)$/.test(verb) ? fioriRowIn(where as ParsedScreen, c) : undefined;
  return {
    ...(row ? { row } : {}),
    unlabelled: !on(before),
    finish: (step) => {
      if (!step.action) return;
      if (where && c) {
        step.target ??= targetOf(c, where);
        if (!step.row) step.action.id = fioriHandle(where.controls, id);
      } else if (o.control?.label !== undefined) step.target ??= { id, type: fioriType(o.control.ui5), label: o.control.label, ui5: o.control.ui5, ...(o.control.popup !== undefined ? { popup: o.control.popup } : {}) };
    },
  };
}

/** The column of a grid or table a step types into, by its id. */
function typedColumn(action: Record<string, unknown>, cell: string): string | undefined {
  if (!/^(set|check|combo)$/.test(String(action.do))) return undefined;
  return typeof action.col === "string" ? action.col : isTableCell(cell) ? lastSegment(cell).split("[", 1)[0] : undefined;
}

/** One line per step, for the agent to read back what it recorded. */
export function stepLine(s: Step, i: number): string {
  const a = s.action ? JSON.stringify(s.action) : "(check only)";
  const t = s.target?.label ? `  on ${s.target.type ?? "control"} "${s.target.label}"` : "";
  const st = s.after?.status ? `  -> status ${s.after.status.type ? `${s.after.status.type}: ` : ""}${s.after.status.text}` : "";
  const sc = s.after?.program ? `  -> ${s.after.transaction ?? ""} ${s.after.program}/${s.after.screen ?? ""}` : "";
  const more = [
    ...(s.row ? [`     row: ${keyText(s.row.key)}`] : []),
    ...(s.expect ?? []).map((c) => `     expect ${c.check}${c.id ? ` ${c.id}` : ""}${c.row ? ` row ${keyText(c.row)} col ${c.col ?? ""}` : ""} ${c.op} "${c.value}"`),
    ...(s.capture ?? []).map((c) => `     capture \${${c.var}} from ${c.from}${c.id ? ` ${c.id}` : ""}${c.pattern ? ` /${c.pattern}/` : ""}`),
    ...(s.note ? [`     note: ${s.note}`] : []),
  ];
  const ms = s.ms !== undefined ? `  (${duration(s.ms)})` : "";
  const marks = `${s.risk === "commit" ? "  [writes]" : ""}${s.prefilled ? "  [prefilled]" : ""}${s.unmapped ? `  [not replayable: ${s.unmapped}]` : ""}`;
  return [`${i + 1}. ${s.unmapped && !s.action ? "(by hand)" : a}${t}${sc}${st}${marks}${ms}`, ...more].join("\n");
}

/** What a finished recording probably still needs: values to make variables, documents to capture. */
export function hints(t: SapTest): string[] {
  const out: string[] = [];
  const known = new Set(Object.values(t.variables).map((v) => v.value));
  const typed = new Map<string, string>();
  t.steps.forEach((s) => {
    const v = s.action?.do === "set" && typeof s.action.value === "string" ? s.action.value : "";
    if (v && !v.includes("${") && !known.has(v) && !typed.has(v)) typed.set(v, s.target?.label || String(s.action?.id ?? ""));
  });
  if (typed.size)
    out.push(`Typed values that are fixed in the test: ${[...typed].map(([v, l]) => `"${v}" (${l})`).join(", ")}. Make one a variable with {"op":"variable","name":"...","value":"..."} if it changes from run to run.`);
  t.steps.forEach((s, i) => {
    const text = s.after?.status?.text ?? "";
    for (const m of text.matchAll(/\b\d{5,}\b/g)) {
      const n = m[0];
      const later = t.steps.slice(i + 1).some((x) => JSON.stringify(x.action ?? {}).includes(n) || (x.expect ?? []).some((c) => c.value.includes(n)));
      if (later && !(s.capture ?? []).length) out.push(`Step ${i + 1}'s status bar holds ${n}, which later steps use: it looks like a document this step created. Record it again with a capture after that step, or the test will reuse ${n}.`);
    }
  });
  if (t.steps.length && !t.steps.some((s) => s.expect?.length)) out.push("No check was marked: the replay will only verify that each action runs, lands on the same screen and raises no error.");
  const first = t.steps[0]?.action;
  if (first && t.recorded.surface !== "fiori" && !(first.do === "okcode" && /^\/n\S/i.test(String(first.value ?? ""))) && !t.start.transaction)
    out.push("The recording does not start with an okcode such as /nVA03, and the start screen has no transaction: the replay cannot make a clean start.");
  // An id UI5 numbers per load, with nothing on screen to find its control by again (fiori-screen.ts fioriControl).
  const generated = (s: SapTest["steps"][number]) => t.recorded.surface === "fiori" && typeof s.action?.id === "string" && generatedId(s.action.id) && !s.row;
  const steps = (n: number[]) => `Step${n.length > 1 ? "s" : ""} ${n.join(", ")}`;
  const lost = t.steps.flatMap((s, i) => (generated(s) && !s.target?.ui5 ? [i + 1] : []));
  if (lost.length)
    out.push(`${steps(lost)} act${lost.length > 1 ? "" : "s"} on an id UI5 numbers anew on each load, on a control that was not in view when recorded: a replay refuses ${lost.length > 1 ? "them" : "it"} and sends nothing. Record ${lost.length > 1 ? "them" : "it"} again with the control in view.`);
  const blind = t.steps.flatMap((s, i) => (generated(s) && s.target?.ui5 && !s.target.label ? [i + 1] : []));
  if (blind.length)
    out.push(`${steps(blind)} act${blind.length > 1 ? "" : "s"} on an id UI5 numbers anew on each load, on a control without a label: a replay acts only if one control of that kind is in that window. Record ${blind.length > 1 ? "them" : "it"} on a control with an id or a label of its own if you can.`);
  if (t.recorded.surface === "fiori" && first && first.do !== "open")
    out.push(
      `The recording does not start with {"do":"open","app":"#<app intent>"}. ${openable(t.start.transaction) ? `The replay opens #${t.start.transaction} at its first page, without the parameters or the inner page it was recorded on; in a tab already inside that app it runs from the screen as it is.` : "The start screen names no app a replay can open: it runs from the screen as it is."}`,
    );
  return out;
}

/** A recording started, got or lost a step, or ended: for the extension's side panel (extension/PROTOCOL.md, "recording"). */
export interface RecordingNote {
  state: "on" | "off";
  name: string;
  steps: number;
  actor: "person" | "agent";
  /** The session it records. */
  session?: string;
}

/** @experimental */
export class Recorder {
  private test: SapTest | undefined;
  private sessionId: string | undefined;
  private path: string | undefined;
  /** Actions on other sessions that were not recorded. */
  private skipped = 0;
  /** The `sap.step` block that runs now (sdk/session.ts): written into each step recorded meanwhile. */
  group: string | undefined;
  /** The screens read around the last action recorded: the SDK's verified mode (sdk/verify.ts) judges it on them instead of reading again. */
  last: { before?: ParsedScreen | undefined; after?: ParsedScreen | undefined } | undefined;
  /**
   * The secret variable each value typed into a secret field went to, per recording, by field and value (in memory
   * only): one variable per value, so that a replay types each where it was typed (SAP-43 R).
   */
  private readonly secretIds = new WeakMap<SapTest, Map<string, Map<string, string>>>();
  /** The secret values typed in each recording, kept in memory only: masked wherever SAP repeats them (a status bar, a screen). */
  private readonly secretValues = new WeakMap<SapTest, string[]>();
  /** The screen the last step of each person recording led to: what Stop proposes checks from (propose.ts). */
  private readonly lastScreens = new WeakMap<SapTest, ParsedScreen>();
  /** The steps on a row that no cells the recording keeps name alone: `stop` says so. */
  private readonly unnamed = new WeakSet<Step>();
  /** The watch of a person recording (`watch`), while one is on. */
  private watcher: PersonWatcher | undefined;
  /** A watch still starting: `stop` and `close` wait for it, so none is left running. */
  private starting: Promise<unknown> | undefined;
  /** The recordings `stop` is ending: a watch that starts for one of them meanwhile is not kept. */
  private readonly ending = new WeakSet<SapTest>();
  /** A `stop` under way: a watch that sees its recording ending waits for it, and is kept if the stop fails. */
  private stopping: Promise<unknown> | undefined;
  /** Actions being recorded now: `stop` waits for them, so a step that ran is in the file. */
  private readonly acting = new Set<Promise<unknown>>();

  private readonly listeners = new Set<(note: RecordingNote) => void>();
  /** Why a person recording may not run on a session (the extension's managed policy), or undefined. */
  refusePerson: ((info: SessionInfo) => string | undefined) | undefined;

  constructor(readonly options: RecorderOptions) {}

  /** Calls `f` when a recording starts, gets or drops a step, or ends. Returns the call that stops it. */
  onChange(f: (note: RecordingNote) => void): () => void {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }

  private notify(test: SapTest, state: "on" | "off", session = this.sessionId): void {
    // A step saved into a recording stopped meanwhile says nothing: its "off" was said.
    if (state === "on" && test !== this.test) return;
    const note: RecordingNote = { state, name: test.name, steps: test.steps.length, actor: test.recorded.actor ?? "agent", ...(session ? { session } : {}) };
    for (const f of this.listeners) {
      try {
        f(note);
      } catch {
        // A listener never breaks a recording.
      }
    }
  }

  get recording(): boolean {
    return !!this.test;
  }

  /** The recording that is on, as it is now. */
  get current(): SapTest | undefined {
    return this.test;
  }

  get file(): string | undefined {
    return this.path;
  }

  /** The path of a recording by name, always inside the recordings directory. */
  pathOf(name: string): string {
    return join(this.options.dir, `${slug(name.replace(/\.saptest\.json$/i, ""))}${FILE_SUFFIX}`);
  }

  /** Reads a recording by name: the file itself only, never through a link (core/files.ts). */
  async load(name: string): Promise<SapTest> {
    const p = this.pathOf(name);
    let text: string | undefined;
    try {
      text = await readRegular(p);
    } catch (e) {
      // Never the link's target: the answer goes to the agent.
      if (e instanceof NotRegularFile) throw new Error(`${p} is a link or not a regular file: recordings are read from regular files only. Put the recording itself there.`);
      throw new Error(`Could not read the recording "${name}" (${p}): ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}.`);
    }
    if (text === undefined) throw new Error(`No recording "${name}" in ${this.options.dir} (looked for ${p}).`);
    return parseTest(text);
  }

  /** Writes the recording in one step; a link at its path is replaced, never written through. */
  private async save(test = this.test, path = this.path): Promise<void> {
    if (!test || !path) return;
    await mkdir(this.options.dir, { recursive: true });
    await atomicWrite(path, serializeTest(test));
  }

  private need(): SapTest {
    if (!this.test) throw new Error('No recording is on. Start one with {"op":"start","name":"..."}.');
    return this.test;
  }

  /** `need`, to mark or change its steps: not while SAP GUI records by itself, when none is known yet. */
  private needSteps(): SapTest {
    const test = this.need();
    if (this.watcher?.atStop) throw new Error(`"${test.name}" records a person in SAP GUI, and its steps are read at stop: there is none to mark yet. Stop it first; stop proposes checks, and {"op":"assert","accept":"all"} adds them; if it proposes none, add checks by editing "expect" in the file, or with {"op":"code","tidy":true}.`);
    return test;
  }

  private vars(): Record<string, string> {
    return Object.fromEntries(Object.entries(this.test?.variables ?? {}).map(([k, v]) => [k, v.value]));
  }

  async start(driver: Driver, info: SessionInfo, name: string, description?: string, replace = false, options: { actor?: "person" | "agent" } = {}): Promise<string> {
    return (await this.begin(driver, info, name, description, replace, options)).text;
  }

  /** `start`, with the recording it made: a `stop` may end it before this returns. */
  private async begin(driver: Driver, info: SessionInfo, name: string, description: string | undefined, replace: boolean, options: { actor?: "person" | "agent" }): Promise<{ text: string; test: SapTest }> {
    if (this.test) throw new Error(`A recording is already on ("${this.test.name}", ${this.test.steps.length} steps). Stop it first with {"op":"stop"}.`);
    const path = this.pathOf(name);
    if (!replace && (await lstat(path).then(() => true, () => false))) throw new Error(`${path} exists. Choose another name, or pass replace=true to record over it.`);
    const screen = await screenOf(driver, this.options.pollMs);
    if (screen.logon) throw new Error("The session is on the logon screen: log on first.");
    const test: SapTest = {
      format: FORMAT,
      name,
      ...(description ? { description } : {}),
      recorded: {
        at: (this.options.now?.() ?? new Date()).toISOString(),
        by: this.options.by,
        surface: info.surface,
        ...(info.method ? { method: info.method } : {}),
        ...(info.system ? { system: info.system } : {}),
        ...(info.client ? { client: info.client } : {}),
        actor: options.actor ?? "agent",
      },
      // Fiori: the page's own title, not that of a popup a replay closes first.
      start: { ...refOf(screen), ...(screen.surface === "fiori" && screen.windows[0]?.title ? { title: screen.windows[0].title } : {}) },
      variables: {},
      steps: [],
    };
    this.test = test;
    this.sessionId = info.id;
    this.path = path;
    this.skipped = 0;
    await this.save(test, path);
    // Said only while it is on: a `stop` during the save has said "off" already.
    this.notify(test, "on");
    const t = screen.transaction;
    const clean =
      screen.surface === "webdynpro"
        ? `A replay opens ${t ?? "the app"} fresh before the first step ({"do":"open","app":"${t ?? "<app>"}"}), so record from its first screen.`
        : info.surface === "fiori"
          ? `Begin with {"do":"open","app":"#<app intent>"}${openable(t) && !/^Shell-/i.test(t) ? ` (now: "#${t}")` : ""}: a replay opens the app of that first step fresh, in the tab reloaded, so filters and input from before are gone.`
        : !t || HOME.has(t.toUpperCase()) ? `Begin with {"do":"okcode","value":"/n<transaction>"} so the replay starts clean.` : `The session is in ${t}: if the first step is not an okcode, the replay will start with /n${t}. Begin with {"do":"okcode","value":"/n<transaction>"} so the test does not depend on that.`;
    // A popup open now is not in the recording: a replay cancels it before its first step, so a first step that answers it would find nothing.
    const popup = screen.windows.filter((w) => isPopupId(w.id)).at(-1);
    const open = popup ? ` A popup is open ("${popup.title}"): a replay closes any popup before its first step, so answering this one as the first step cannot be replayed. Close it${screen.surface === "webdynpro" ? "" : `, then start the test with ${info.surface === "fiori" ? "open" : "an okcode"}`}.` : "";
    return { test, text: `Recording "${name}" on ${info.surface} ${info.system ?? "?"}${info.client ? `/${info.client}` : ""}, to ${path}. Every sap_act that works is now a step. ${clean}${open}` };
  }

  /**
   * Runs an action through `run` and, when a recording is on for this session, records it as a step. `written`: the
   * handle the agent wrote for the id acted on (a Fiori id's tail), which the step keeps; the whole id is its target's.
   */
  async act(driver: Driver, action: NormalizedAction, risk: string | undefined, run: () => Promise<string>, written?: unknown): Promise<string> {
    if (!this.test && this.options.auto) {
      const stamp = (this.options.now?.() ?? new Date()).toISOString().replace(/[-:]/g, "").slice(0, 15);
      await this.start(driver, driver.info, `session ${stamp}`, undefined, true).catch(() => {});
    }
    const test = this.test;
    if (!test) return run();
    if (driver.info.id !== this.sessionId) {
      this.skipped++;
      return run();
    }
    const path = this.path;
    const watcher = this.watcher;
    const done = (async () => {
      // Recording must never break the action: a screen that cannot be read leaves gaps, not errors.
      const before = await screenOf(driver, this.options.pollMs).catch(() => undefined);
      const rows = before ? await rowsAround(driver, action, before) : undefined;
      const fioriRow = before ? await fioriRowOf(driver, action, before).catch(() => undefined) : undefined;
      const started = this.options.now?.() ?? new Date();
      const t0 = performance.now();
      const note = await run();
      // A value typed in Web GUI goes out later: the person watch must not take it for the person's.
      if (action.do === "set" || action.do === "combo") watcher?.typed?.(action);
      const ms = Math.round(performance.now() - t0);
      const after = await screenOf(driver, this.options.pollMs).catch(() => undefined);
      this.last = { before, after };
      // Into the recording the action started in, even if it was stopped meanwhile.
      const step = this.buildStep(test, action, before, after, risk, started, ms, false, rows, false, fioriRow);
      // A handle the agent wrote stays as written: generated parts of a whole id (`__xmlview3--`) change from load to load.
      if (typeof written === "string" && written !== action.id && step.action && !(fioriRow && step.row)) {
        step.target ??= { id: String(action.id) };
        step.action.id = written;
        // Named by its title ("Items", a section): the target says so, or the file would not load (format.ts parseTest).
        if (!sameControl(step.target.id, written) && !byTitle(step.target, written)) step.target.label = written;
      }
      test.steps.push(step);
      if (this.options.trace?.screens) await this.traceStep(driver, test, step, test.steps.length, path).catch(() => {});
      await this.save(test, path).catch(() => {});
      this.notify(test, "on");
      return note;
    })();
    this.acting.add(done);
    try {
      return await done;
    } finally {
      this.acting.delete(done);
    }
  }

  /**
   * One step from an action and the screens around it, whoever did it (`act`: the agent, through this server;
   * `observe`: a person). A value typed into a password field, or a field whose name looks secret, is never
   * written: the step types a variable with no value (`${password}`), which a replay asks for.
   */
  buildStep(test: SapTest, action: Action, before: ParsedScreen | undefined, after: ParsedScreen | undefined, risk: string | undefined, at: Date | undefined, ms: number | undefined, password = false, rows?: GridState, unlabelled = false, fioriRow?: FioriRow): Step {
    // "do" first: the file is read by people.
    const { do: verb, ...rest } = action;
    const step: Step = { action: { do: verb, ...rest } };
    const wda = before?.surface === "webdynpro";
    if (at) step.at = at.toISOString();
    if (ms !== undefined) step.ms = ms;
    const found = before && action.id ? locate(before, String(action.id)) : undefined;
    if (found && before) {
      const handle = handleOn(before, found.control.id);
      step.target = targetOf(found.control, before, handle);
      // Web Dynpro: the action keeps the handle, as the agent reads it; the stable id whole is the target's, and a
      // replay finds the control by it first (replay/step.ts).
      if (wda && step.action) step.action.id = handle ?? found.control.id;
    }
    // A row of a grid or table: the cells that name it, so a replay finds it again after sorting or new lines.
    const placed = before ? rowTarget(action, found?.control.id, before.text) : undefined;
    // A button in a table control's row is judged by its own text, row by row: it is acted on where it was.
    if (placed?.row !== undefined && found?.control.type !== "button") {
      const g = (rows?.id === placed.table ? rows : undefined) ?? gridIn(before?.text ?? "", placed.table);
      const cell = found?.control.id ?? "";
      // The columns the recording types into: their cells change with the data of a run, so they name no row when others do.
      const acts = [typedColumn(action, cell), ...test.steps.flatMap((s) => (s.row?.table === placed.table && s.action ? [typedColumn(s.action, s.target?.id ?? "")] : []))].filter((c) => c !== undefined);
      const named = g && keyOf(g, placed.row, { hidden: this.hiddenCell(test), acts });
      if (named) step.row = { table: placed.table, key: named.key };
      if (named && !named.alone) this.unnamed.add(step);
    }
    // A Fiori row by its own id: the action on the table's row, named by its cells (a replay finds it by them).
    const fioriKey = fioriRow && step.action ? keyOf(fioriRow.grid, fioriRow.n, { hidden: this.hiddenCell(test) }) : undefined;
    if (fioriRow && fioriKey && step.action && before) {
      step.action = { ...step.action, id: fioriRow.handle, row: fioriRow.n };
      step.target = targetOf(fioriRow.table, before);
      step.row = { table: fioriRow.handle, key: fioriKey.key };
      if (!fioriKey.alone) this.unnamed.add(step);
    }
    if (this.group) step.group = this.group;
    if (risk) step.risk = risk;
    if (before) {
      step.on = refOf(before);
      // The popup the step was done on: on the DIAG method its ids do not name the window (replay/popups.ts `confirming`).
      const popup = before.windows.filter((w) => isPopupId(w.id)).at(-1);
      if (popup) {
        step.on.popup = popup.id;
        // A popup that only informs: what a replay may skip when SAP does not show it (replay/popups.ts `confirming`).
        if (detour(before)?.kind === "pass") step.on.message = true;
      }
    }
    const near = found?.control && !found.control.label && before ? rowLabel(before, found.control.id) : undefined;
    const control = found?.control && near ? { ...found.control, label: near } : found?.control;
    const known = secretField(action, control, password);
    // SAP_MASK_FIELDS may list the field by a label nobody can see here: kept back, and the variable says why.
    const unsure = !known && unlabelled && masker().on && (action.do === "set" || action.do === "combo") && [action.value, action.key].some((v) => typeof v === "number" || (typeof v === "string" && !!v && !isVariable(v)));
    const secret = known ?? (unsure ? "masked" : undefined);
    if (secret && step.action) {
      const said = action.do === "combo" && action.key !== undefined ? "key" : "value";
      const name = this.secretVariable(test, String(action.id), secret, String(action[said] ?? ""), unsure);
      // As the ledger's mask: shorter than 3 characters, not looked for in other text.
      if (typeof action.value === "string" && action.value.length >= 3) {
        const known = this.secretValues.get(test) ?? [];
        if (!known.includes(action.value)) this.secretValues.set(test, [...known, action.value]);
      }
      if (action.do === "combo") for (const k of ["key", "value"]) if (k !== said) delete step.action[k];
      step.action[said] = `\${${name}}`;
    }
    if (after) step.after = this.afterOf(test, after);
    const captured = capturedIn(test);
    for (const [name, v] of Object.entries(test.variables)) if (!v.secret) parametriseStep(step, name, v.value, { actions: true, captured: captured.has(name) });
    return step;
  }

  /** A text with every secret typed in this recording as ***: SAP's status bar often repeats a value ("Token ... is not valid"). */
  private hide(test: SapTest, text: string): string {
    return (this.secretValues.get(test) ?? []).reduce((t, v) => t.replaceAll(v, "***"), text);
  }

  /** True when a text holds a secret typed in this recording: such a check or capture would write it to the file. */
  private holdsSecret(test: SapTest, text: string): boolean {
    return (this.secretValues.get(test) ?? []).some((v) => text.includes(v));
  }

  /**
   * The cells a row's key must not hold: a secret typed in this recording, a column whose name looks secret, and a
   * column or value SAP_MASK_FIELDS hides.
   */
  private hiddenCell(test: SapTest): (column: string, title: string, value: string) => boolean {
    return (column, title, value) => SECRET_NAME.test(column) || SECRET_NAME.test(title) || masker().listedColumn(title, column) || this.holdsSecret(test, value) || this.holdsMasked(value);
  }

  /** True when a text holds a value of a field SAP_MASK_FIELDS lists: the file would keep it as [masked]. */
  private holdsMasked(text: string): boolean {
    return masker().hides(text);
  }

  /** The screen after a step as the file keeps it: where, and the status bar, with no secret in them. */
  private afterOf(test: SapTest, after: ParsedScreen): NonNullable<Step["after"]> {
    const ref = refOf(after);
    // A title is compared at replay: left out, not starred, when it repeats a secret.
    if (ref.title && this.holdsSecret(test, ref.title)) delete ref.title;
    return { ...ref, ...dialogOf(after), ...(after.status ? { status: { ...after.status, text: this.hide(test, after.status.text) } } : {}) };
  }

  /**
   * The variable a value typed into a secret field goes to, "password" (or "secret", "masked") first: one per field
   * and value. The same value typed again there takes the same one; another value, its own (SAP-43 R: a filter and
   * its exclusion in one field were one variable, so a replay typed the first value twice).
   */
  private secretVariable(test: SapTest, id: string, kind: "password" | "secret" | "masked", value: string, unsure = false): string {
    let ids = this.secretIds.get(test);
    if (!ids) this.secretIds.set(test, (ids = new Map()));
    let values = ids.get(id);
    if (!values) ids.set(id, (values = new Map()));
    const known = values.get(value);
    if (known && test.variables[known]?.secret) return known;
    let name: string = kind;
    for (let n = 2; test.variables[name]; n++) name = `${kind}_${n}`;
    // Which of the field's values it is, from the second on: the variables of one field are told apart.
    const nth = values.size ? ` (value ${values.size + 1} typed there)` : "";
    test.variables[name] = { value: "", secret: true, description: `typed into ${id}${nth}${kind === "masked" ? (unsure ? ", a field SAP_MASK_FIELDS may list by its label" : ", a field in SAP_MASK_FIELDS") : ""}: never recorded. Give it at replay (--var ${name}=...).` };
    values.set(value, name);
    return name;
  }

  /**
   * A step a person did, as the surface saw it (`watch`). It had already happened: the guard did not decide it,
   * and its rating is advice. Ignored when no recording is on for that session.
   */
  async observe(info: SessionInfo, o: ObservedStep): Promise<Step | undefined> {
    const test = this.test;
    if (!test || info.id !== this.sessionId) return undefined;
    // The watch reads the page itself, not through the driver's look: the masker learns its views here (SAP_MASK_FIELDS).
    for (const view of [o.before, o.after]) if (view) masker().learnView(view);
    const before = o.before ? parseScreen(o.before) : undefined;
    const after = o.after ? parseScreen(o.after) : undefined;
    let step: Step;
    if (o.action) {
      const fiori = fioriPerson(o, before, after);
      step = this.buildStep(test, o.action, before, after, o.risk, o.at, o.ms, o.password, undefined, o.unlabelled || fiori.unlabelled, fiori.row);
      fiori.finish(step);
    } else {
      step = { ...(o.at ? { at: o.at.toISOString() } : {}), ...(o.ms !== undefined ? { ms: o.ms } : {}), unmapped: o.unmapped ?? "?", note: `${info.surface === "sapgui" ? "SAP GUI's recorder wrote" : "Web GUI sent"} ${o.unmapped ?? "a step"}, which this version cannot replay yet` };
      if (o.risk) step.risk = o.risk;
      if (before) step.on = refOf(before);
      if (after) step.after = this.afterOf(test, after);
    }
    if (o.note) step.note = [step.note, o.note].filter(Boolean).join(". ");
    step.observed = true;
    if (o.prefilled) step.prefilled = true;
    if (after) this.lastScreens.set(test, after);
    // Fiori says what a step did in a toast (a status with no type), on screen for some seconds: one already there
    // before the step is not this step's.
    const toast = after?.surface === "fiori" && after.status && !after.status.type;
    if (toast && before?.status?.text === after.status?.text && step.after?.status) delete step.after.status;
    // Evidence of a write: a step that may write, answered with a success message (on Fiori, a new toast that says a
    // save, a post, a create...: not "could not be saved").
    if (step.risk === "commit" && (after?.status?.type === "S" || (toast && step.after?.status && fioriSuccess(step.after.status.text)))) step.wrote = "observed";
    test.steps.push(step);
    if (test === this.test) await this.save().catch(() => {});
    this.notify(test, "on");
    return step;
  }

  /**
   * Starts a person recording on a session: what the person does there is recorded, step by step, until `stop`.
   * Web GUI, and SAP GUI through scripting (its own recorder, read at `stop`: surfaces/sapgui/person.ts). `busy` says when this
   * server acts on the session itself: those steps are recorded by `act`.
   */
  async watch(driver: Driver, info: SessionInfo, name: string, options: { busy: () => boolean; description?: string | undefined; replace?: boolean }): Promise<string> {
    const refused = this.refusePerson?.(info);
    if (refused) throw new Error(refused);
    if (!driver.watchPerson) throw new Error(`Recording a person works in Web GUI, Fiori and SAP GUI for Windows through scripting: this session is ${info.surface === "sapgui" ? "SAP GUI read from its network traffic" : info.surface === "fiori" ? "Fiori" : info.surface === "webdynpro" ? "Web Dynpro" : info.surface}. Not yet supported there.`);
    const { test } = await this.begin(driver, info, name, options.description, options.replace === true, { actor: "person" });
    const path = this.pathOf(name);
    // Ending: the stop's outcome decides. A stop that fails leaves the recording on, and its watch is kept.
    const stopped = async () => {
      if (this.test === test && this.ending.has(test)) await this.stopping?.catch(() => {});
      return this.test !== test || this.ending.has(test);
    };
    // Stopped while the recording started: no watch is started for it. `stop` saved it and said "off".
    if (await stopped()) throw new Error(`The recording "${name}" was stopped before the watch had started: nothing was recorded. Start it again.`);
    // The policy can come while the recording starts: checked again, so no recording runs against it.
    const late = this.refusePerson?.(info);
    if (late) {
      if (this.test === test && !this.ending.has(test)) {
        await this.drop(test, path);
      }
      throw new Error(late);
    }
    const ledger = ledgerOf(driver);
    const starting = driver.watchPerson(options.busy, async (o) => {
      const step = await this.observe(info, o);
      // Where the step was done: the transaction then, not the one the recording started in.
      const { transaction: began, ...rest } = info;
      // No screen before the step (SAP GUI's script): where it was done is not known, and not said.
      const at = step?.on?.transaction ?? (o.before ? began : undefined);
      const where = { ...rest, ...(at ? { transaction: at } : {}) };
      if (step?.action) ledger?.observed(where, step.action as Action, step.risk, step.after?.status, step.ms);
      // A step done by hand (what Web GUI sent maps to no action, or its content was kept back): in the ledger too.
      else if (step?.unmapped) ledger?.observed(where, { do: "by hand", value: step.unmapped } as unknown as Action, step.risk, step.after?.status, step.ms);
    });
    this.starting = starting;
    let watcher: PersonWatcher;
    try {
      watcher = await starting;
    } catch (e) {
      // No watch: no recording either.
      if (this.test === test && !this.ending.has(test)) {
        await this.drop(test, path);
      }
      throw e;
    } finally {
      if (this.starting === starting) this.starting = undefined;
    }
    if (await stopped()) {
      // Stopped while the watch was starting: it ends here, never left running.
      await watcher.stop().catch(() => {});
      throw new Error(`The recording "${name}" was stopped before the watch had started: nothing was recorded. Start it again.`);
    }
    this.watcher = watcher;
    const lateWatch = this.refusePerson?.(info);
    if (lateWatch) {
      // The policy came while the watch started: the recording ends. Nothing seen yet: no file is left
      // under that name, as the refusal says. A step seen already: saved, and the error says where.
      await this.stop().catch(() => {});
      const n = test.steps.length;
      if (n === 0) {
        if (path) await rm(path, { force: true }).catch(() => {});
        throw new Error(lateWatch);
      }
      throw new Error(`${lateWatch.replace(/\s*Nothing was recorded\.$/, "")} The recording stopped; the ${n} step${n === 1 ? "" : "s"} seen before ${n === 1 ? "is" : "are"} saved to ${path}.`);
    }
    const how = watcher.atStop
      ? "Do the transaction in the SAP GUI window, starting with /n<transaction> in the command field: SAP GUI's own recorder writes each step down, and they are read at stop. Until then every server of this package refuses an agent's action in this session."
      : info.surface === "fiori"
        ? "Work in the browser tab: open the app from the launchpad, or start in it. Each click, choice and value is recorded."
        : "Do the transaction in the browser, starting with /n<transaction> in the command field: each step SAP gets is recorded.";
    return `Recording a person on ${info.surface} ${info.system ?? "?"}${info.client ? `/${info.client}` : ""}, to ${path}. ${how} Stop with sap_record {"op":"stop"} (or: sap-ui-automation record stop).`;
  }

  /** Ends a recording that has nothing in it: no empty file is left under its name. */
  private async drop(test: SapTest, path: string | undefined): Promise<void> {
    const session = this.sessionId;
    this.test = undefined;
    this.sessionId = undefined;
    if (path && !test.steps.length) await rm(path, { force: true }).catch(() => {});
    this.notify(test, "off", session);
  }

  /** Is a person recording on? */
  get watching(): boolean {
    return !!this.watcher;
  }

  /** The server ends: a recording still on is saved as it is and marked incomplete. */
  async close(): Promise<void> {
    // Not the actions under way: the server is ending.
    await this.starting?.catch(() => {});
    if (!this.test) return;
    // Marked first: the server may be stopped before the watch has handed on its last step.
    this.test.recorded.incomplete = true;
    await this.save().catch(() => {});
    const w = this.watcher;
    this.watcher = undefined;
    const lost = await w?.stop().then(() => false, (e: unknown) => e instanceof RecordingLost);
    const test = this.test;
    if (!test) return;
    if (lost) return this.drop(test, this.path);
    await this.save().catch(() => {});
    const session = this.sessionId;
    this.test = undefined;
    this.sessionId = undefined;
    this.notify(test, "off", session);
  }

  /** Adds what a trace keeps to a step: the SDK line, the compact screen, a screenshot. */
  private async traceStep(driver: Driver, test: SapTest, step: Step, n: number, path = this.path): Promise<void> {
    if (step.action) step.code = codeOf(step.action as NormalizedAction);
    // The view without the logon user: a recording is shared and committed.
    const screen = withoutUser(await driver.look({ compact: true, keep: true }));
    // SAP_MASK_FIELDS: the listed values too, and then no screenshot either.
    step.screen = masker().text(this.hide(test, screen));
    // A picture cannot be masked: none of a screen that shows a secret, or of the step that typed one.
    const secret = step.screen !== screen || [step.action?.value, step.action?.key].some((v) => typeof v === "string" && isVariable(v) && test.variables[v.slice(2, -1)]?.secret === true);
    if (!this.options.trace?.screenshots || !path || secret) return;
    // The compact view leaves lines out (behind a popup, long lists) that the picture shows: the full view decides.
    if (masker().on && masker().hides(await driver.look({ compact: false, keep: true }))) return;
    const png = await driver.screenshot().catch(() => undefined);
    if (!png) return;
    const dir = `${path.replace(/\.saptest\.json$/, "")}.trace`;
    await mkdir(dir, { recursive: true });
    // A linked folder would put the screenshots elsewhere: no screenshot then.
    if (!(await lstat(dir)).isDirectory()) return;
    await atomicWrite(join(dir, `step-${n}.png`), png);
    step.shot = `${basename(dir)}/step-${n}.png`;
    if (masker().on) step.shotMask = masker().listHash;
  }

  /** The cells that name row `n` of a grid or table now, read as a replay reads them. `checked`: the column a check reads, no part of the name. */
  private async rowKey(driver: Driver, screen: ParsedScreen, id: string, n: number, checked: string): Promise<RowKey> {
    const g = gridIn(screen.text, id) ?? parseGrid(await driver.look({ compact: true, id, rows: { from: Math.max(0, n - 25), to: n + 25 }, keep: true }), id);
    if (!g.found) throw new Error(`No grid or table ${id} on this screen. Take the id from sap_look.`);
    const key = keyOf(g, n, { hidden: this.hiddenCell(this.need()), acts: [checked] });
    if (!key?.alone) throw new Error(`Row ${n} of ${id} ${g.rows.some((r) => r.n === n) ? "has no cells a recording may keep that name it alone" : "was not read"}: name it by its cells, "row": {"<column>": "<value>"}.`);
    return key.key;
  }

  /** The last step, or a new step without an action when nothing was recorded yet. */
  private lastStep(screen: ParsedScreen): { step: Step; index: number } {
    const test = this.need();
    if (!test.steps.length) test.steps.push({ on: refOf(screen), after: { ...refOf(screen), ...dialogOf(screen), ...(screen.status ? { status: screen.status } : {}) } });
    const index = test.steps.length - 1;
    return { step: test.steps[index] as Step, index };
  }

  async assert(driver: Driver, input: AssertInput): Promise<string> {
    const test = this.needSteps();
    const screen = await screenOf(driver, this.options.pollMs);
    const given = (["equals", "contains", "matches"] as Op[]).filter((op) => input[op] !== undefined);
    if (given.length > 1) throw new Error("Give one of equals, contains or matches.");
    const c: Check = { check: input.check, op: given[0] ?? "equals", value: given[0] ? String(input[given[0]]) : "" };
    if (YES_NO_CHECKS.has(input.check) || input.check === "statusType") {
      if (c.op !== "equals") throw new Error(`A ${input.check} check takes "equals" (${input.check === "statusType" ? "S, I, W, E or A" : '"true" or "false"'}), or nothing for how it is now.`);
      if (input.check === "statusType") c.value = c.value.toUpperCase();
    }
    if (input.check !== "cell" && (input.row !== undefined || input.col !== undefined)) throw new Error(`"row" and "col" go with check "cell", not "${input.check}".`);
    if (CONTROL_CHECKS.has(input.check)) {
      if (!input.id) throw new Error(`A ${input.check} check needs "id", the control's id from sap_look.`);
      const found = locate(screen, input.id);
      // "Not visible" is about a control that is not there: kept as written.
      if (!found && !(input.check === "visible" && given.length && c.value === "false")) throw new Error(`No control ${input.id} on this screen. Take the id from sap_look.${screen.surface === "fiori" ? NOT_IN_VIEW : ""}`);
      c.id = checkedId(screen, input.id, found?.control.id);
      if (found) {
        c.type = found.control.type;
        // A grid's line holds its rows and columns, not a name.
        if (found.control.label && input.check !== "cell") c.label = found.control.label;
        const handle = handleOn(screen, c.id);
        if (handle) c.handle = handle;
      }
      // Fiori, an id UI5 numbers anew on each load: the control's class and popup, which a replay reads it by (SAP-51).
      if (input.check !== "cell") {
        const kept = keptByClass(screen, c.id, found?.control);
        if ("refused" in kept) throw new Error(`Not recorded: ${kept.refused}. Check a control with an id or a label of its own.`);
        Object.assign(c, kept);
      }
      if (input.check === "cell") {
        if (!input.col) throw new Error('A cell check needs "col", the column\'s id or title, and "row": its number now, or its cells ({"VBELN":"4711"}).');
        c.col = input.col;
        if (SECRET_NAME.test(c.col)) throw new Error(`Not recorded: column ${c.col} looks secret, and a recording never keeps such a value. Check another column.`);
        c.row = typeof input.row === "number" ? await this.rowKey(driver, screen, c.id, input.row, input.col) : { ...input.row };
        if (!c.row || !Object.keys(c.row).length) throw new Error('A cell check needs "row": the row\'s number now, or its cells ({"VBELN":"4711"}).');
      }
    }
    // "This control, as it is now."
    if (!given.length) {
      if (input.check === "text") throw new Error('A text check needs "contains" or "matches".');
      if (input.check === "cell") {
        const cell = await readCell((o) => driver.look({ ...o, keep: true }), c, this.vars());
        if ("error" in cell) throw new Error(`Not recorded: ${cell.error}.`);
        c.value = cell.actual;
      } else if (CONTROL_CHECKS.has(input.check)) {
        const now = nowOf(screen, c);
        // "editable" on a control that does not say: refused with the reason, not kept as "not editable".
        if (now === undefined) throw new Error(`Not recorded: ${evaluate(screen, { ...c, value: "true" }, {}).text}.`);
        c.value = now;
      }
      else {
        c.value = (input.check === "status" ? screen.status?.text : input.check === "title" ? screen.title : input.check === "statusType" ? screen.status?.type : screen.transaction) ?? "";
        if (!c.value) throw new Error(`There is no ${input.check === "statusType" ? "status bar message" : input.check} on this screen to check.`);
      }
    }
    if (c.op !== "matches" && !YES_NO_CHECKS.has(c.check) && c.check !== "statusType") for (const [name, v] of Object.entries(test.variables)) c.value = withVariable(c.value, name, v.value);
    for (const name of capturedIn(test)) if (c.row) c.row = capturedKey(c.row, name, test.variables[name]?.value ?? "");
    if (this.holdsSecret(test, c.value) || Object.values(c.row ?? {}).some((x) => this.holdsSecret(test, x))) throw new Error('Not recorded: this check holds a secret typed in this recording, and a recording never keeps one. Check a part without it, with "contains" or "matches".');
    if ((input.check === "field" && masker().listed(c.id, c.label)) || (c.check === "cell" && masker().listedCell(c.id, c.col)) || [c.value, ...Object.values(c.row ?? {})].some((x) => this.holdsMasked(x)) || Object.keys(c.row ?? {}).some((k) => masker().listedCell(c.id, k))) throw new Error("Not recorded: this check holds a value of a field in SAP_MASK_FIELDS, and a recording never keeps one. Check another field, or capture this one into a variable.");
    const bad = checkProblem(c);
    if (bad) throw new Error(`Not recorded: ${bad}`);
    const v = c.check === "cell" ? await evaluateCell((o) => driver.look({ ...o, keep: true }), c, this.vars()) : evaluate(screen, c, this.vars());
    if (!v.ok) throw new Error(`Not recorded: this check does not hold on the screen now: ${v.text}.`);
    const { step, index } = this.lastStep(screen);
    (step.expect ??= []).push(c);
    await this.save();
    return `Check added to step ${index + 1}: ${v.text}.`;
  }

  async capture(driver: Driver, input: CaptureInput): Promise<string> {
    const test = this.needSteps();
    if (!NAME.test(input.name)) throw new Error("A variable name is letters, digits and _, not starting with a digit.");
    const screen = await screenOf(driver, this.options.pollMs);
    const c: Capture = { var: input.name, from: input.from, ...(input.pattern ? { pattern: input.pattern } : {}) };
    if (input.from === "field") {
      if (!input.id) throw new Error('A capture from a field needs "id".');
      const found = locate(screen, input.id);
      if (!found) throw new Error(`No control ${input.id} on this screen.${screen.surface === "fiori" ? NOT_IN_VIEW : ""}`);
      c.id = checkedId(screen, input.id, found.control.id);
      if (found.control.label) c.label = found.control.label;
      const handle = handleOn(screen, c.id);
      if (handle) c.handle = handle;
      const kept = keptByClass(screen, c.id, found.control);
      if ("refused" in kept) throw new Error(`Not recorded: ${kept.refused}. Capture from a control with an id or a label of its own.`);
      Object.assign(c, kept);
    }
    const got = captureValue(screen, c);
    if ("error" in got) throw new Error(`Not recorded: ${got.error}.`);
    if (this.holdsSecret(test, got.value)) throw new Error("Not recorded: the value holds a secret typed in this recording, and a recording never keeps one. Capture a field or text without it.");
    const { step, index } = this.lastStep(screen);
    (step.capture ??= []).push(c);
    test.variables[input.name] = { value: got.value, description: `read from the ${input.from === "field" ? `field ${c.label ?? c.id}` : input.from === "status" ? "status bar" : "window title"} after step ${index + 1}` };
    // The step that produced the value still types what it typed; what it shows is the variable.
    parametriseStep(step, input.name, got.value, { actions: false, captured: true });
    await this.save();
    return `\${${input.name}} = "${got.value}", read after step ${index + 1} at every replay. Later steps that use "${got.value}" will use the variable.`;
  }

  async variable(name: string, value: string, description?: string): Promise<string> {
    const test = this.needSteps();
    if (!NAME.test(name)) throw new Error("A variable name is letters, digits and _, not starting with a digit.");
    if (!value) throw new Error("A variable needs the value it has in this recording.");
    test.variables[name] = { value, ...(description ? { description } : {}) };
    const before = JSON.stringify(test.steps);
    for (const s of test.steps) parametriseStep(s, name, value);
    const changed = test.steps.filter((s, i) => JSON.stringify(s) !== JSON.stringify((JSON.parse(before) as Step[])[i])).length;
    await this.save();
    const rows = test.steps.flatMap((s, i) => (Object.values(s.row?.key ?? {}).includes(value) ? [i + 1] : []));
    const kept = rows.length ? ` The row of step ${rows.join(", ")} has a cell "${value}" and keeps it: if that is the same value, write \${${name}} there in the file ("row").` : "";
    return `\${${name}} = "${value}" by default; ${changed} recorded step(s) now use it, and so will later ones. A replay can give another value.${kept}`;
  }

  async note(text: string): Promise<string> {
    const test = this.needSteps();
    const step = test.steps.at(-1);
    if (!step) throw new Error("There is no step yet to put a note on.");
    step.note = text;
    await this.save();
    return `Note put on step ${test.steps.length}.`;
  }

  /** Drops the last step from the recording. SAP is not touched: what the step did there stays done. */
  async undo(): Promise<string> {
    const test = this.needSteps();
    const dropped = test.steps.pop();
    if (!dropped) throw new Error("There is no step to drop.");
    for (const c of dropped.capture ?? []) delete test.variables[c.var];
    await this.save();
    this.notify(test, "on");
    return `Dropped step ${test.steps.length + 1} from the recording (${dropped.action ? JSON.stringify(dropped.action) : "check only"}). SAP was not touched: the screen is where that step left it.`;
  }

  status(): string {
    const t = this.test;
    if (!t) return `No recording is on. Recordings are kept in ${this.options.dir}.`;
    const vars = Object.entries(t.variables).map(([k, v]) => `\${${k}} = "${v.value}"`);
    return [
      `Recording "${t.name}" (${t.steps.length} steps) to ${this.path}`,
      ...(this.watcher?.atStop ? ["SAP GUI's own recorder writes the steps down: they are read at stop."] : []),
      ...(vars.length ? [`Variables: ${vars.join(", ")}`] : []),
      ...t.steps.map(stepLine),
      ...(this.skipped ? [`${this.skipped} action(s) on other sessions were not recorded.`] : []),
    ].join("\n");
  }

  /** Waits for a watch still starting and for the actions being recorded: what they add belongs to this recording. */
  private async settle(): Promise<void> {
    await this.starting?.catch(() => {});
    await Promise.allSettled([...this.acting]);
  }

  async stop(): Promise<{ test: SapTest; path: string; text: string }> {
    const run = this.end();
    this.stopping = run;
    try {
      return await run;
    } finally {
      if (this.stopping === run) this.stopping = undefined;
    }
  }

  private async end(): Promise<{ test: SapTest; path: string; text: string }> {
    // From here a watch starting for this recording is not kept (`watch`): none is left running after the stop.
    const first = this.need();
    this.ending.add(first);
    let test = first;
    let said: string | void = undefined;
    try {
      await this.settle();
      test = this.need();
      this.ending.add(test);
      // A person recording: what was seen until now is recorded, then the watch ends.
      const w = this.watcher;
      this.watcher = undefined;
      try {
        said = await w?.stop();
      } catch (e) {
        if (e instanceof RecordingLost) {
          await this.drop(test, this.path);
          throw new RecordingLost(`The recording "${test.name}" is lost: ${e.message} Start it again: sap_record {"op":"watch","name":"${test.name}"}, or: sap-ui-automation record start --person.`);
        }
        // SAP GUI still records: so does this recording, and stop can be asked again.
        if (w?.atStop) {
          this.watcher = w;
          throw new Error(`Not stopped, the recording "${test.name}" is still on: ${(e as Error).message}`);
        }
      }
      // A person recording: checks proposed from what it saw, for the person to accept (propose.ts).
      if (test.recorded.actor === "person") {
        const proposed = propose(test, this.lastScreens.get(test), (text) => this.holdsSecret(test, text) || this.holdsMasked(text));
        if (proposed.length) test.proposed = proposed;
      }
      await this.save();
    } catch (e) {
      // Not stopped: the recording stays on, and a watch starting for it is kept.
      this.ending.delete(first);
      this.ending.delete(test);
      throw e;
    }
    const path = this.path as string;
    const summary = this.status().replace(/^Recording/, "Recorded");
    const session = this.sessionId;
    this.test = undefined;
    this.sessionId = undefined;
    this.notify(test, "off", session);
    const h = hints(test);
    if (said) h.unshift(said);
    const unnamed = test.steps.flatMap((s, i) => (this.unnamed.has(s) ? [i + 1] : []));
    if (unnamed.length) h.push(`step${unnamed.length > 1 ? "s" : ""} ${unnamed.join(", ")}: no cells the recording keeps name the row alone, so a replay stops there unless one row has them. Add a column to "row" in the file, or remove "row" to act on the row by its number.`);
    const proposed = test.proposed?.length ? ["", `Proposed checks, not added yet:\n${proposalList(test)}`, `Add them with sap_record {"op":"assert","accept":"all"} (or the numbers, "1,3"), or: sap-ui-automation checks ${path} --accept all`] : [];
    return { test, path, text: [summary, ...(h.length ? ["", ...h.map((x) => `Hint: ${x}`)] : []), ...proposed, "", `Replay it with sap_replay {"name":"${test.name}"}, or: sap-ui-automation replay ${path}`].join("\n") };
  }

  /**
   * Accepts checks proposed at Stop into a recording that is saved (propose.ts): "all", or their numbers. Only
   * the file changes: no action is added, and SAP is not read.
   */
  async accept(name: string, given: string | number[]): Promise<string> {
    const which = acceptWhich(given);
    const path = this.pathOf(name);
    if (this.test && this.path === path) throw new Error(`"${this.test.name}" is still recording: stop it first, then accept its proposed checks.`);
    const test = await this.load(name);
    const added = acceptProposals(test, which);
    await this.save(test, path);
    const left = test.proposed?.length ?? 0;
    return [`${added.length} check${added.length === 1 ? "" : "s"} added to "${test.name}" (${path}):`, ...added.map((x) => `- ${x}`), ...(left ? [`${left} still proposed:\n${proposalList(test)}`] : [])].join("\n");
  }
}
