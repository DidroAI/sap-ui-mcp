/**
 * Runs a recorded test again, with no model, through the same driver and
 * the same guard as `sap_act`.
 *
 * For each step: fill in the variables, find the control (by its recorded
 * id, else by its field name if the screen moved it), ask the guard, run
 * the action, read the screen, then check it:
 *   - the status bar shows no error or abort message (unless the recording did);
 *   - the screen is the recorded one (program and screen number, transaction);
 *   - every check marked on the step holds;
 *   - every capture finds its value, which later steps use.
 * The first failing step stops the run; the steps after it are skipped. The
 * result carries the screen at the failure and the phase the step failed in.
 *
 * A run can resume at the failed step (`from`), on the screen as it is, with
 * a repair for that one step (repair.ts): the repair is carried out under
 * its rules, the step is judged by what the recording expected, and the
 * steps after it run as recorded. The result then holds what the repair did
 * and a proposed test. No model is called here.
 */
import { holdsPlaceholder, MASKED } from "../mask/mask.js";
import { actionText, homeOkcode, normalizeAction, type NormalizedAction } from "../guard/action.js";
import { namedToolbarButton, ratedAgain } from "../view/toolbars.js";
import { namedTree } from "../view/trees.js";
import { asFresh, asJudged, commandFieldRefusal, decide, type Policy, policyOn, preparedStep, sessionRefusal, stayRefusal, systemRefusal, writesOn } from "../guard/guard.js";
import { refusedOn, SECRET_NAME } from "../act/ledger.js";
import { ActionError, type Assessment, type Driver, type LookOptions, NotRun } from "../core/types.js";
import { compact } from "../view/compact.js";
import { judgedAgain, type Judgement, runsToo } from "../act/late-change.js";
import { lostAnswer, samePlace, sinceJudged, where as placeOf } from "../act/batch.js";
import { vkeyNumber } from "../core/sapgui-keys.js";
import { withoutShortcuts } from "../surfaces/webgui/labels.js";
import { captureValue, evaluate, evaluateCell } from "./checks.js";
import { placeRow, RowNotFound } from "./rows.js";
import { actionWith, duration, fill, inputsOf, type SapTest, type Step } from "../view/format.js";
import { applyCapture, nothingWasSent, type Phase, type Proposal, propose, type Repair, type RepairRecord, RepairRefused, repairRefusal, runRepairActions, WriteAnswer, type WriteState } from "./repair.js";
import { dialogOf, type Control, isPopupId, isWindowId, locate, type ParsedScreen, parseScreen, readSettled, savedMessage, stillWorking } from "../view/screen.js";
import { fioriControl } from "../view/fiori-screen.js";
import { odataBefore, odataProof, type SaveBefore, type SaveProof } from "./odata-proof.js";

/** @experimental */
export interface ReplayOptions {
  /** Values for the test's variables; the file's defaults fill the rest. */
  variables?: Record<string, string>;
  /** strict (default): another program or screen number after a step fails it. loose: it is a warning. */
  screens?: "strict" | "loose";
  /**
   * A screen SAP shows for some data only, that offers a choice the recording does not have (availability
   * control: complete delivery, delivery proposal, continue without confirming).
   * stop (default): the step fails there and names the ways on; nothing is pressed.
   * continue: the replay presses the screen's neutral Continue and says so in the result.
   */
  choices?: "stop" | "continue";
  /**
   * Resume at this step (from 1) on the screen as it is: no clean start, no popup closed. With the
   * variables the earlier run ended with. The result holds the steps from this one on.
   */
  from?: number;
  /** A repair for step `from` (see repair.ts). */
  repair?: Repair;
  /**
   * With `from`: the steps an earlier run sent that may have written (its `mayHaveWritten`, or `sentOf` its result).
   * None is sent again: the run stops before it starts when it would, and a repair "before" or "instead" of one is
   * refused. `verify`, a repair "after" and a capture go on from such a step; that repair writes only while SAP still
   * shows what it answered the write with (`waits`).
   */
  sent?: SentStep[];
  /**
   * With `from`: that step was done by hand (the person saved after a PREPARED run). Its action is not sent; the
   * screen it led to, its checks and captures are judged, and the steps after it run as recorded.
   */
  verify?: boolean;
  /**
   * Fiori, the person's save read by OData (GETs through the guard, record/odata-proof.ts): at a PREPARED stop, what SAP
   * has of the values the steps before it set (`ReplayResult.prepared.before`); with `verify`, once the save's toast has
   * gone, the same values again, compared with `saveBefore`. The CLI's replay sets it; sap_replay does not (OData reads
   * are never an MCP tool's).
   */
  odata?: boolean;
  /** With `odata` and `verify`: what the PREPARED run read before the Save (its `prepared.before`, kept in its receipt). */
  saveBefore?: SaveBefore;
  /** After a failure, leave the transaction with /n (default true; the CLI's --verify and --from do not). Unsaved input is dropped. Fiori: popups are closed and the launchpad's home page is opened; unsaved input keeps the app open. */
  leaveOnFailure?: boolean;
  /** Called with an action that may write, right before it is sent, or with one SAP answered with a message that it saved. */
  onWrite?: (action: NormalizedAction) => void;
  /** Called after each step, for progress output. */
  onStep?: (r: StepResult) => void;
  /** Poll pause while waiting for a busy screen to settle, in ms (tests). Default: 250 ms. */
  pollMs?: number;
}

/**
 * A step that was sent and may have written. `waits`: the popup, warning or error SAP answered it with and still waits on
 * (repair.ts waitsOn); absent when it answered otherwise, or an action after it led on. `saved`: SAP said that it saved.
 * `posts`: the action it said so to, when the guard rated that one no write.
 * @experimental
 */
export interface SentStep extends WriteState {
  n: number;
}

/** @experimental */
export interface StepResult {
  n: number;
  /** prepared: the step is a write and writes are off, so it was not sent: the run stopped before it (ReplayResult.prepared). */
  outcome: "pass" | "fail" | "skipped" | "prepared";
  /** The action as it ran, variables filled in. */
  action?: string;
  note?: string;
  ms: number;
  /** How long the action took from sending it to SAP's answer, as `ms` of a recorded step counts it. */
  actMs?: number;
  /** How long the action took when it was recorded. */
  recordedMs?: number;
  /** The action took much longer than recorded (over twice as long, and over a second more): said, never a failure. */
  slower?: string;
  /** Why it failed. */
  failures: string[];
  /** The checks that did not hold: what was expected and what is there, apart. */
  missed?: { expected: string; actual: string }[];
  /** The step sent an action that may write (or the person did it by hand, verify): sending it again could save twice. */
  mayHaveWritten?: true;
  /** What differed without failing the step. */
  warnings: string[];
  /** Checks that held. */
  passed: string[];
  /** On a failure: where the step failed (see repair.ts). */
  phase?: Phase;
  /** What a repair did at this step. A step that passed with one is not the recorded step. */
  repair?: RepairRecord;
  /** On a prepared step: what the person does, `press "Save" (key 11)`. */
  prepared?: string;
}

/** @experimental */
export interface ReplayResult {
  name: string;
  /** Every step passed. Never true for a PREPARED run. */
  passed: boolean;
  /**
   * PREPARED (SAP-224): with writes off the run reached a step that writes, sent every step before it and stopped
   * there, on that screen. `press`: what the person does. Not a pass: once they have saved, a run with
   * `from: step, verify: true` judges the rest. `before`: with `odata` on Fiori, what SAP had before the Save (hashes).
   */
  prepared?: { step: number; press: string; before?: SaveBefore };
  /** Where it ran. */
  system: string;
  surface: string;
  steps: StepResult[];
  /** The variables at the end: inputs, defaults and what the steps captured. */
  variables: Record<string, string>;
  /** Before the first step: why the run could not start. */
  aborted?: string;
  /** What the replay did before the first step to start clean (popups it closed). */
  before?: string[];
  /** Variables the steps capture that this run did not reach: their value is the recorded one. */
  notCaptured?: string[];
  /** The screen at the failure, compact, as sap_look would show it. */
  screen?: string;
  /** The full view at the failure, for tools. */
  screenFull?: string;
  /** The step the run resumed at, when it did not start at step 1. */
  from?: number;
  /** After a repair that worked: the recording with the change written in. Nothing was saved. */
  proposal?: Proposal;
  ms: number;
}

const HOME = new Set(["SESSION_MANAGER", "SMEN", "S000"]);
/** "a popup", "an availability control screen". */
const a = (what: string) => `${/^[aeiou]/i.test(what) ? "an" : "a"} ${what}`;
const first = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0] ?? "";
const where = (r: { transaction?: string | undefined; program?: string | undefined; screen?: string | undefined }) => `${r.transaction ?? "?"} ${r.program ?? "?"}/${r.screen ?? "?"}`;

/**
 * Whether a recording's `recorded.by` ("sap-ui-automation 0.9.0", "... (cli)") names a version before 0.9.1, when
 * "row" on a scrolled SAP GUI list was the row on the screen (SAP-253). A file that names none is taken as written now.
 */
export function screenRowsFrom(by: string | undefined): boolean {
  const m = /\b(\d+)\.(\d+)\.(\d+)\b/.exec(by ?? "");
  if (!m) return false;
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return major === 0 && (minor < 9 || (minor === 9 && patch < 1));
}

/**
 * SAP's answer to a step is not there: SAP is still working when the wait is over, or the answer was lost on the
 * connection (DIAG method). The screen is the one from before the step: nothing is judged on it, nor sent.
 */
class NoAnswer extends Error {
  constructor(readonly why: "busy" | "lost", message: string) {
    super(message);
  }
}

/** The screen a step led to: read once the step is over (see readSettled). Throws NoAnswer when SAP's answer to it is not there. */
async function read(driver: Driver, pollMs?: number): Promise<ParsedScreen> {
  const screen = await readSettled(() => driver.look({ compact: false }), 15_000, pollMs);
  if (stillWorking(screen.text)) throw new NoAnswer("busy", "SAP is still working on a step sent before (waited 15 s), and the screen is the one from before that step. Look at it again in a moment (sap_look); if it stays busy, the session may have lost its connection to SAP");
  // The view says it once: no later read would.
  if (lostAnswer(screen.text)) throw new NoAnswer("lost", "SAP's answer to a step sent before was lost on the connection, and the screen is the last one read whole. Look at it (sap_look) and check where SAP is before going on");
  return screen;
}

/** A step whose answer is not there: what it did is not known, a save least of all. */
const noAnswerText = (e: NoAnswer, n: number, wrote: boolean) =>
  e.why === "lost"
    ? `SAP's answer to step ${n} was lost on the connection: whether it ${wrote ? "saved" : "ran, or saved anything,"} is not known, so it was not judged and nothing was sent after it. Look at the screen (sap_look)${wrote ? " and check in SAP whether it saved" : ""} before running anything again`
    : `SAP is still working on step ${n} (waited 15 s): whether it ${wrote ? "saved" : "ran, or saved anything,"} is not known, so it was not judged and nothing was sent after it. Look at the screen (sap_look) until SAP is done${wrote ? ", then check in SAP whether it saved" : ""} before running anything again`;

/** The run cannot start, for a reason said as it is. */
class Abort extends Error {}

/** The guard said no. Not drift: a repair is never asked for. `prepared`: refused only because writes are off (preparedStep). */
export class GuardRefusal extends Error {
  override name = "GuardRefusal";
  constructor(message: string, readonly prepared?: string) {
    super(message);
  }
}

/** The screen a replay acts on: the last whole view it read, unset once a read may have scrolled the screen. */
interface Seen {
  view?: string | undefined;
  pollMs?: number | undefined;
}

/**
 * The last look before an action is sent, without waiting: the screen must still be the one judged (batch.ts
 * sinceJudged), as for sap_act and the SDK. A Fiori page redrawn late is judged again (late-change.ts). So is
 * the same screen elsewhere, as the view judged was read at the end of the step before: a message that came late, a
 * NOTE only one read gives; there the guard must give the same reason too. Never with a popup open or for a repair's own
 * rating, nor for a write when the late message is a warning, an error or one that says SAP saved. Throws NotRun: nothing
 * was sent.
 */
async function stillAsJudged(j: Judgement, rated: boolean): Promise<void> {
  const fresh = () => j.driver.look({ compact: false, fresh: true });
  let now = await fresh();
  let moved = sinceJudged(j.judged, now)?.why;
  if (moved === "screen" && !rated) {
    const [was, is] = [parseScreen(j.judged), parseScreen(now)];
    const late = is.status?.type !== was.status?.type || is.status?.text !== was.status?.text;
    const bars = j.assessment.risk === "commit" && late && (/^[WEA]$/.test(is.status?.type ?? "") || !!savedMessage(was.status, is.status));
    const again =
      j.info.surface === "fiori" ? await judgedAgain(j, now) : !bars && samePlace(was, is) && !popupOf(is) && (await runsToo(j))?.reason === j.assessment.reason ? now : undefined;
    if (again !== undefined) {
      now = await fresh();
      moved = sinceJudged(again, now)?.why;
    }
  }
  if (!moved) return;
  const what = actionText(j.action);
  const why =
    moved === "screen"
      ? `the screen changed after ${what} was judged: it is now ${placeOf(parseScreen(now))}`
      : moved === "lost"
        ? `SAP's answer to the step before ${what} was lost on the connection`
        : `SAP began working again after ${what} was judged`;
  throw new NotRun(moved, `${why}. Nothing was sent: look at the screen (sap_look) before going on`, now);
}

/**
 * Runs one action the way sap_act does: the same guard, then the driver. Returns the driver's note, or throws with the refusal.
 * `step`: the recorded step this is the action of; a write it reaches with writes off, that the recording marked as a
 * write too, is said as PREPARED (preparedStep). `onWrite`: called right before an action that may write is sent.
 * `fresh`: a clean start's open (guard.ts asFresh), judged as any open. `seen`: the screen it is judged on.
 */
async function guarded(driver: Driver, given: Policy, seen: Seen, asked: NormalizedAction, rated?: Assessment, step?: Step, onWrite?: () => void, fresh = false): Promise<string> {
  let action = asked;
  // Each refusal is also said in the ledger of a watched driver (src/act/ledger.ts).
  const refuse = (why: string, risk?: string, prepared?: string) => {
    refusedOn(driver, action, why, risk);
    return new GuardRefusal(`refused: ${why}`, prepared);
  };
  const field = commandFieldRefusal(action);
  if (field) throw refuse(field);
  const info = await driver.refresh();
  const outside = systemRefusal(given, info);
  if (outside) throw refuse(outside.replace(/\.$/, ""));
  const judged = seen.view ?? (await read(driver, seen.pollMs)).text;
  // The policy on this session as just read: writes are off on a system SAP_WRITE_SYSTEMS does not name, and a step
  // that reaches its write there ends PREPARED, as with SAP_WRITE=off.
  const policy = policyOn(given, info);
  // What is sent for what was asked on this screen ("/nSMEN" in a transaction goes as "/n"): judged, then acted on.
  action = homeOkcode(action, info);
  // A tree action without an id acts on the screen's only tree, as in sap_act: named before the guard judges it.
  action = await namedTree(action, driver);
  // A press on a control's toolbar with the button named in another field: that button, as in sap_act.
  const pressed = action;
  action = await namedToolbarButton(action, driver, info.surface);
  const here = stayRefusal(policy, info, action);
  if (here) throw refuse(here);
  // `rated`: a repair's own, stricter rating of the action (a confirmation that completes a write is that write).
  // A repair's rating was of the press: a press made a toolbar action is rated again (ratedAgain).
  const assessment = rated && action !== pressed ? await ratedAgain(action, rated, driver, { writes: policy.write }) : (rated ?? (await driver.assess(action, { writes: policy.write })));
  const stays = stayRefusal(policy, info, action, assessment);
  if (stays) throw refuse(stays);
  const verdict = decide(policy, action, assessment);
  // PREPARED only where the recording agrees the step is a write. An agent's step recorded as anything else that is
  // judged a write now is no write to hand over: it fails as refused. A person's step (`observed`) has advice only as
  // its risk: PREPARED there for a write the server knows.
  const marked = step !== undefined && (step.risk === "commit" || step.wrote === "observed");
  const prepared = marked || step?.observed === true ? preparedStep(policy, action, assessment, marked) : undefined;
  if (!verdict.run) throw refuse(verdict.refused, assessment.risk, prepared);
  await stillAsJudged({ driver, policy: given, info, action, assessment, judged, look: () => driver.look({ compact: false }), pollMs: seen.pollMs }, rated !== undefined);
  // From here SAP has it: a write counts as sent even if the act then fails. A changed Fiori draft is on the server at
  // once: it counts too, as in the ledger and the runner (SAP-46).
  if (assessment.risk === "commit" || assessment.changesDraft || marked) onWrite?.();
  const acting = asJudged(action, assessment);
  return driver.act(fresh ? asFresh(acting) : acting);
}

/** What the screen after a step must satisfy, beyond the marked checks. */
function implicit(step: Step, screen: ParsedScreen, strict: boolean, r: StepResult, vars: Record<string, string> = {}): void {
  const was = step.after;
  const type = screen.status?.type;
  // An error is a failure unless the recording ended this step on the same error. Fiori has no status bar: an error
  // dialog or a field in error, each by itself.
  if (screen.surface === "fiori") {
    for (const e of screen.errors ?? []) if (!filled(was?.status?.text ?? "", vars).includes(e)) r.failures.push(`SAP reported an error: ${e}`);
  } else if ((type === "E" || type === "A") && !(was?.status?.type === type && sameText(was.status.text, screen.status?.text ?? "", vars)))
    r.failures.push(`SAP reported an error in the status bar: ${screen.status?.text ?? ""}`);
  if (!was) return;
  const moved = (["transaction", "program", "screen"] as const).filter((k) => was[k] && screen[k] && was[k] !== screen[k]);
  if (moved.length) (strict ? r.failures : r.warnings).push(`landed on another screen: ${where(screen)}${screen.title ? ` "${screen.title}"` : ""}, recorded ${where(was)}`);
}

/** Does SAP show the success message the recording had after this step? Numbers and variables may differ (a new document). */
function savedAsRecorded(step: Step, screen: ParsedScreen): boolean {
  const was = step.after?.status;
  if (was?.type !== "S" || screen.status?.type !== "S" || !was.text.trim()) return false;
  const shape = was.text
    .split(/(\$\{[^}]+\}|\d+)/)
    .map((part, k) => (k % 2 ? (part.startsWith("$") ? ".+" : "\\d+") : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${shape}$`).test(screen.status.text ?? "");
}

/** A verify run on Fiori after the save's toast went (UI5 shows it some seconds). */
const TOAST_GONE = "--verify cannot see a save on Fiori once its toast is gone (it shows for some seconds): check the object in the app, or replay with writes on";
/** The same, when the object was read by OData and that could not show the save either (SAP-245). */
const toastGone = (proof: SaveProof | undefined): string =>
  proof?.kind === "unproven" ? `--verify cannot see a save on Fiori once its toast is gone (it shows for some seconds), and OData could not show it: ${proof.why.replace(/\.$/, "")}. Check the object in the app, or replay with writes on` : TOAST_GONE;

/**
 * Can the step's own checks show that it saved (a verify run)? A check of the status bar, or a capture from it (the new
 * document number): they differ between the screen before a save and the one after it. A title, transaction, field,
 * visible, editable or text check, or a capture from the title or a field, can hold on both, and on the screen Back
 * leads to.
 */
const savedProof = (step: Step): boolean => (step.capture ?? []).some((c) => c.from === "status") || (step.expect ?? []).some((c) => c.check === "status" || c.check === "statusType");

/** A recorded text with its variables filled in; as written when one has no value. */
function filled(recorded: string, vars: Record<string, string>): string {
  try {
    return fill(recorded, vars);
  } catch {
    return recorded;
  }
}

/** Does a recorded text, its variables filled in, say what SAP says now? */
const sameText = (recorded: string, now: string, vars: Record<string, string>): boolean => filled(recorded, vars) === now;

/**
 * A window SAP showed that the recording does not have at this point, and
 * what the replay does about it:
 *   pass    an Information popup (text and a Continue button, no question, no
 *           input, no choice): confirmed, and noted;
 *   choice  a known screen that offers several ways on (availability control).
 *           Which one is taken decides what is saved, so the replay stops
 *           unless the run asked for the neutral way (`choices: "continue"`);
 *   stop    anything else: a question, input. The replay does not answer
 *           what it was not shown how to answer.
 */
export interface Detour {
  kind: "pass" | "choice" | "stop";
  /** What it is, for the report: `popup "Information" (Consider the subsequent documents)`. */
  what: string;
  /** The answer, for a pass. */
  action?: NormalizedAction;
  /** How the answer is said in the report: "pressed Continue". */
  answer?: string;
  /** For a choice: every way on the screen offers, as its buttons name them. */
  ways?: string[];
}

/**
 * Screens of the main window that SAP shows for some data only, with their
 * neutral way on. Availability control (VA01, VA02: the quantity is not
 * available on the date asked) has no Back: its ways on are its own buttons
 * (complete delivery, delivery proposal, continue). "Continue" takes the
 * order on with what the check confirmed, which can be nothing: the order
 * is then saved unconfirmed, a result the recording did not have. So this
 * is a choice, not a detail (see Detour).
 */
export const OPTIONAL_SCREENS: { what: string; is: (s: ParsedScreen) => boolean; button: RegExp }[] = [
  {
    what: "availability control",
    is: (s) => s.program === "SAPLATP4" || /availability control|verf(ü|ue)gbarkeitskontrolle/i.test(s.title ?? ""),
    button: /^(continue|weiter)\b/i,
  },
];

const topWindowOf = (s: ParsedScreen) => s.windows.filter((w) => isWindowId(w.id)).at(-1);
export const popupOf = (s: ParsedScreen) => {
  const w = topWindowOf(s);
  return w && isPopupId(w.id) ? w : undefined;
};
/** The action that presses a button: by its id, or on the DIAG method a function key or toolbar button by its key. */
export const pressOf = (c: Control): NormalizedAction => (c.vkey !== undefined && !c.id.startsWith("wnd[") ? normalizeAction({ do: "key", key: c.vkey }) : normalizeAction({ do: "press", id: c.id }));
/** A popup's Continue: SAP GUI's green tick (wnd[1]/tbar[0]/btn[0]), on the DIAG method the popup's Enter key. */
const continueOf = (mine: Control[], window: string) => mine.find((c) => c.id === `${window}/tbar[0]/btn[0]`) ?? mine.find((c) => c.zone === "bar" && c.vkey === 0);
const editable = (c: Control) => (c.type === "field" || c.type === "dropdown" || c.type === "textedit") && !/\(read-only\)|\(display\)/.test(c.rest);

/** What to do about the window in front, when it is one the replay may meet without a recording of it. */
export function detour(screen: ParsedScreen): Detour | undefined {
  const pop = popupOf(screen);
  // Fiori: a dialog is never answered by the replay. A popover or a list of suggestions asks nothing, and an error
  // dialog is said as the error it is (`implicit`).
  if (screen.surface === "fiori") {
    return dialogOf(screen).popup && pop ? { kind: "stop", what: `popup "${pop.title}"` } : undefined;
  }
  if (pop) {
    const mine = screen.controls.filter((c) => c.window === pop.id);
    const words = mine
      .filter((c) => c.type === "label" || (c.type === "field" && !editable(c)))
      .map((c) => (c.type === "field" ? c.value : c.label || c.rest))
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ");
    const what = `popup "${pop.title}"${words ? ` (${words.slice(0, 200)})` : ""}`;
    const go = continueOf(mine, pop.id);
    const question =
      mine.some((c) => c.type === "button" && (c.id.includes("/usr/") || c.zone === "area")) ||
      mine.some(editable) ||
      mine.some((c) => /^(table|grid|list|tree|checkbox|radio|dropdown|textedit|html-viewer)$/.test(c.type)) ||
      /\?\s*$/.test(words) ||
      /\?/.test(pop.title);
    if (!go || question) return { kind: "stop", what };
    return { kind: "pass", what, action: pressOf(go), answer: `pressed ${go.label || "Continue"}` };
  }
  for (const o of OPTIONAL_SCREENS) {
    if (!o.is(screen)) continue;
    const go = screen.controls.find((c) => c.type === "button" && c.window === "wnd[0]" && o.button.test(c.label));
    const what = `${o.what} screen "${screen.title ?? ""}"`;
    if (!go) return { kind: "stop", what: `${what} (no Continue button the replay could press)` };
    const ways = screen.controls.filter((c) => c.type === "button" && (/^wnd\[0\]\/tbar\[1\]\//.test(c.id) || (c.window === "wnd[0]" && c.zone === "bar" && c.rest.endsWith("(toolbar)")))).map((c) => c.label);
    return { kind: "choice", what, action: pressOf(go), answer: `pressed ${go.label}`, ways };
  }
  return undefined;
}

/** Is it the recorded title, but for its numbers ("Items (3)", "Items (4)")? True too when either is missing or was masked. */
function sameButNumbers(recorded: string | undefined, now: string | undefined, vars: Record<string, string>): boolean {
  if (!recorded || !now || recorded.includes(MASKED) || now.includes(MASKED)) return true;
  const shape = (s: string) => s.replace(/\d+(?:[.,]\d+)*/g, "#");
  return shape(filled(recorded, vars)) === shape(now);
}

/** Fiori: is the tab inside its app (parameters, an inner page), not at the app's first page? The state a launchpad keeps for a list (sap-iapp-state) is its first page. */
const insideApp = (address: string): boolean => {
  const m = /^#[A-Za-z0-9_]+-[A-Za-z0-9_]+(?:&\/)?(?:\?(.*))?$/.exec(address);
  return !m || (m[1] ?? "").split("&").some((p) => p !== "" && !/^sap-iapp-state[^=]*=/.test(p));
};

/** Is this the intent of a launchpad app a replay can open at its start: not a transaction's, a Web Dynpro's or a launchpad page's, which need more than their intent. */
export const openable = (intent: string | undefined): intent is string => !!intent && /^[A-Za-z0-9_]+-[A-Za-z0-9_]+$/.test(intent) && !/^(?:Shell-start|Launchpad-)/i.test(intent);

/** Buttons that close a Fiori dialog and choose nothing, in the languages the Fiori rules know (surfaces/fiori/risk.ts DECLINE_LABEL). */
const CLOSES = /^(?:cancel|close|abbrechen|schließen|annuler|fermer|cancelar|cerrar)$/i;
/** The same on SAP GUI and Web GUI, with Close window: the ALV "Details" popup's Enter, as F12 is off there. */
const CLOSES_WINDOW = /^(?:cancel|close(?: window)?|abbrechen|(?:fenster )?schließen|annuler|fermer(?: la fenêtre)?|cancelar|cerrar(?: (?:la )?ventana)?)$/i;
/** Of those, Cancel: preferred to Close where a popup has both. */
const CANCELS = /^(?:cancel|abbrechen|annuler|cancelar)$/i;

/**
 * A button's whole name as the view shows it, its tooltip too where that says more, without its keys and the view's notes
 * (greyed out, behind More): "Close window   (Enter)" is "Close window"; "Close  (Period close)" stays as it is.
 */
const shownName = (c: Control) =>
  withoutShortcuts(
    c.rest
      .split("  ")
      .filter((p) => !/^\((?:greyed out\b.*|behind ".*")\)$/.test(p))
      .join("  "),
  )
    .replace(/\s+/g, " ")
    .trim();

/** Does this button sit in the popup's body (SAP GUI's /usr/, DIAG's screen area), where a question's answers are? */
const inBody = (c: Control) => c.id.includes("/usr/") || c.zone === "area";

/** Does popup `window` ask something: a button in its body (Yes, No, or a "Close" that answers "Close the order?"), or a "?" in its title or text? */
function asks(screen: ParsedScreen, window: string): boolean {
  const mine = screen.controls.filter((c) => c.window === window);
  if (mine.some((c) => c.type === "button" && inBody(c))) return true;
  const title = screen.windows.find((w) => w.id === window)?.title ?? "";
  return /\?/.test(title) || mine.some((c) => (c.type === "label" || (c.type === "field" && !editable(c))) && /\?\s*$/.test(c.type === "field" ? c.value : c.label || c.rest));
}

/**
 * SAP GUI and Web GUI: the toolbar button of popup `window` that only closes it, by the whole name the view shows: Cancel
 * (first), Close, Close window. None on a popup that asks something (asks): there a Close or Cancel can be an answer
 * ("Close the order?"). Never one that does more ("Close Period", or "Close" with the tooltip "Period close"), nor one
 * greyed out.
 */
export function closingButton(screen: ParsedScreen, window: string): Control | undefined {
  if (asks(screen, window)) return undefined;
  const found = screen.controls.filter(
    (c) => c.window === window && c.type === "button" && (c.id.startsWith(`${window}/tbar[`) || c.zone === "bar") && !/\(greyed out\b/.test(c.rest) && CLOSES_WINDOW.test(shownName(c)),
  );
  return found.find((c) => CANCELS.test(shownName(c))) ?? found[0];
}

/** What cancelPopup did: the screen after it, and how the popup went; `stuck` instead says why it is still open. */
export interface Cancelled {
  screen: ParsedScreen;
  how?: string;
  stuck?: string;
}

/** What is in front, to tell the popup left open from the next one SAP shows (VA02's two Information popups): its window, title and controls. */
function front(s: ParsedScreen): string {
  const top = popupOf(s);
  if (!top) return "";
  return JSON.stringify([s.windows.length, top.id, top.title, s.controls.filter((c) => c.window === top.id).map((c) => [c.id, c.type, c.rest])]);
}

/**
 * SAP GUI and Web GUI, the way out of the popup in front at a reset or a replay start: key 12 (Cancel). Where SAP refuses
 * the key (SAP GUI, in a popup that has it off, as the ALV "Details" popup: "The virtual key is not enabled") or the popup
 * stays as it was, its button that only closes it (closingButton), never one that answers. Where key 12 was taken and
 * another popup is in front, or one just like it, the caller goes on with that one (`how` is then "cancelled it (key 12)").
 * Each action goes through `send`, the guard: a refusal of the guard, or an error of the button, is thrown.
 */
export async function cancelPopup(screen: ParsedScreen, send: (a: NormalizedAction) => Promise<unknown>, read: () => Promise<ParsedScreen>): Promise<Cancelled> {
  const pop = popupOf(screen);
  if (!pop) return { screen };
  const was = front(screen);
  let refused = false;
  try {
    await send(normalizeAction({ do: "key", key: 12 }));
  } catch (e) {
    // SAP did not take the key. A refusal of the guard is no such answer, nor a key not sent (the screen moved).
    if (!(e instanceof ActionError) || e instanceof NotRun) throw e;
    refused = true;
  }
  let now = await read();
  // Gone, or another popup in front (the next one SAP shows): the caller goes on with what is there.
  if (front(now) !== was) return { screen: now, how: refused ? "SAP refused key 12, and the popup changed" : "cancelled it (key 12)" };
  const why = refused ? "key 12 is off there" : "key 12 left it open";
  const button = closingButton(now, pop.id);
  if (!button) {
    // Key 12 taken, and a popup just like it in front: it may be the next one (two Information popups in a row). The
    // caller sends key 12 again, up to its limit, then names the popup.
    if (!refused) return { screen: now, how: "cancelled it (key 12)" };
    const names = now.controls.filter((c) => c.window === pop.id && c.type === "button").map((c) => shownName(c) || c.id);
    const list = names.length ? ` (its buttons: ${names.join(", ")})` : "";
    return { screen: now, stuck: asks(now, pop.id) ? `${why}, and it asks something: none of its buttons is pressed for you${list}` : `${why}, and it has no Cancel, Close or Close window button${list}` };
  }
  await send(pressOf(button));
  now = await read();
  if (front(now) === was) return { screen: now, stuck: `${why}, and its button ${shownName(button)} left it open` };
  return { screen: now, how: `${why}: pressed ${shownName(button)}` };
}

/** Is the screen where the step was recorded to lead? Only what the recording holds is compared. */
function asRecorded(step: Step, screen: ParsedScreen, vars: Record<string, string>): boolean {
  const was = step.after;
  if (!was) return true;
  // Fiori: only a dialog is a place of its own (detour); a page's title holds data. A recording of 0.8.4 has no title, nor knows of dialogs.
  if (screen.surface === "fiori") return !dialogOf(screen).popup || was.title === undefined || (!!was.popup && sameButNumbers(was.title, screen.title, vars));
  const moved = (["transaction", "program", "screen"] as const).some((k) => was[k] && screen[k] && was[k] !== screen[k]);
  if (moved) return false;
  return !was.title || !screen.title || sameText(was.title, screen.title, vars);
}

/**
 * The popup a recorded step confirms, if that is what it does: by its
 * Continue button (wnd[1]/tbar[0]/btn[0]). On the DIAG method, whose ids do
 * not name the window, only a popup the recorder saw as a plain message
 * (`step.on.message`: text and a Continue, no question) confirmed by Enter
 * or a press, in a step not rated a write. The answer to a question (Yes,
 * Save, any button of a popup that asks) is never one: a replay that skips
 * it would pass without the write.
 */
function confirming(step: Step, diag = false): string | undefined {
  const a = step.action;
  if (a?.do === "press") {
    const m = /^(wnd\[[1-9]\])\/tbar\[0\]\/btn\[0\]$/.exec(step.target?.id ?? String(a.id ?? ""));
    if (m) return m[1];
  }
  const popup = step.on?.popup;
  if (!diag || !popup || !a || !step.on?.message || step.risk === "commit") return undefined;
  if (a.do === "press" || (a.do === "key" && vkeyNumber(a.key ?? a.value) === 0)) return popup;
  return undefined;
}

/** How long a step waits, at most, for a screen that came whole after one marked damaged (DIAG method). */
const DAMAGED_MS = 5000;

/**
 * The screen a step is judged on, when the DIAG method marked it damaged
 * (bytes lost on the connection): read again until an undamaged one comes,
 * within the step's own timeout (seconds) or DAMAGED_MS. Still damaged then:
 * undefined, and the step fails for that reason, not on a check.
 */
async function undamaged(readNow: () => Promise<ParsedScreen>, screen: ParsedScreen, timeout: unknown, pollMs?: number): Promise<ParsedScreen | undefined> {
  if (!screen.damaged) return screen;
  const t = Number(timeout);
  const until = Date.now() + (Number.isFinite(t) && t > 0 ? t * 1000 : DAMAGED_MS);
  let now = screen;
  while (now.damaged && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, pollMs ?? 250));
    now = await readNow();
  }
  return now.damaged ? undefined : now;
}

const DAMAGED_TEXT =
  "screen damaged in transit: bytes were lost on the connection while SAP sent it, and no whole screen came after it, so the step was not judged. ";
/** What to do then: a step that may have written is not sent again before somebody looked. */
const damagedText = (r: StepResult) =>
  DAMAGED_TEXT +
  (r.mayHaveWritten
    ? "The step may have written to SAP: check there whether it saved before running anything again"
    : "Look at the screen (sap_look), then run the replay again from this step");

/** At most this many unrecorded windows are answered after one step (VA02 shows two Information popups in a row). */
const MAX_DETOURS = 5;

/** @experimental */
export async function replay(driver: Driver, policy: Policy, recorded: SapTest, options: ReplayOptions = {}): Promise<ReplayResult> {
  const t0 = Date.now();
  // The replay's own copy: a capture added by a repair changes the steps after it.
  const test = structuredClone(recorded);
  const resumed = options.from !== undefined || options.repair !== undefined || options.verify === true;
  const from = options.from ?? 1;
  // Only the test's own variables: an unknown name is refused below, not shown as a value.
  const given = Object.fromEntries(Object.entries(options.variables ?? {}).filter(([k]) => k in test.variables));
  const vars: Record<string, string> = { ...Object.fromEntries(Object.entries(test.variables).map(([k, v]) => [k, v.value])), ...given };
  const captures = new Set(test.steps.flatMap((s) => (s.capture ?? []).map((c) => c.var)));
  const captured_ = new Set<string>();
  /** The steps sent that may have written: what an earlier run sent, then this one. */
  const sent = new Map((resumed ? (options.sent ?? []) : []).map((s) => [s.n, s]));
  const info = await driver.refresh();
  const result: ReplayResult = { name: test.name, passed: false, system: `${info.system ?? "?"}${info.client ? `/${info.client}` : ""}`, surface: info.surface, steps: [], variables: vars, ms: 0 };
  const strict = (options.screens ?? "strict") === "strict";
  const finish = (aborted?: string): ReplayResult => {
    if (aborted) result.aborted = aborted;
    const missed = [...captures].filter((v) => !captured_.has(v) && !(v in given));
    if (missed.length) result.notCaptured = missed;
    result.passed = !aborted && result.steps.length === test.steps.length - (from - 1) && result.steps.every((s) => s.outcome === "pass");
    result.ms = Date.now() - t0;
    // A secret given to the run (a password) is never in what it answers: not in the steps, the variables or a report.
    const secret = (k: string) => test.variables[k]?.secret === true || SECRET_NAME.test(k);
    const shown = hideSecrets(result, Object.entries(vars).filter(([k]) => secret(k)).map(([, v]) => v));
    shown.variables = Object.fromEntries(Object.entries(shown.variables).map(([k, v]) => [k, secret(k) && v !== "" ? "***" : v]));
    // The real values, for the next file of a replayAll: only what is answered is masked.
    realVariables.set(shown, { ...vars });
    sentSteps.set(shown, [...sent.values()]);
    return shown;
  };
  const unknown = Object.keys(options.variables ?? {}).filter((k) => !(k in test.variables));
  if (unknown.length) return finish(`the test has no variable ${unknown.map((k) => `\${${k}}`).join(", ")} (it has: ${Object.keys(test.variables).join(", ") || "none"})`);
  // A secret (a password typed in a person recording) is never in the file: the run must give it.
  const missing = inputsOf(test).filter((k) => vars[k] === undefined || (test.variables[k]?.secret === true && given[k] === undefined));
  if (missing.length) return finish(`no value for ${missing.map((k) => `\${${k}}`).join(", ")}`);
  const hidden = test.steps.findIndex((s) => holdsPlaceholder(s.action));
  if (hidden >= 0) return finish(`step ${hidden + 1} holds "${MASKED}" in place of a value that SAP_MASK_FIELDS hid: it is not the value and is never sent to SAP. Record the test again, or write a variable (\${name}) there and give it at replay`);
  if (!test.steps.length) return finish("the recording has no steps");
  if (options.repair && options.from === undefined) return finish('a repair needs "from", the step it is for');
  if (options.verify && options.from === undefined) return finish('"verify" needs "from", the step the person did by hand (the PREPARED step)');
  if (options.verify && options.repair) return finish('"verify" and "repair" do not go together: verify judges the step the person did, a repair changes it');
  if (!Number.isInteger(from) || from < 1 || from > test.steps.length) return finish(`"from" is a step of the test, 1 to ${test.steps.length} (got ${from})`);
  // A write is not sent twice. Step `from` itself is not sent by a verify; a repair of it is judged by its rules (repair.ts).
  const twice = [...sent.keys()].filter((n) => n > from || (n === from && !options.verify && !options.repair)).sort((x, y) => x - y);
  if (twice.length)
    return finish(
      `step ${twice.join(", ")} was sent by the run before and may have written: this would send it again, so nothing was sent. Check in SAP whether it saved. If it did, go on after it: "from":${twice.at(-1)} with "verify", on the screen it led to. If it did not, do that step by hand first (sap_act), then the same. A run from the start, without "from", sends every step again`,
    );
  if (resumed) result.from = from;
  // SAP GUI (scripting) and Web GUI name a screen's controls alike: a recording of one replays on the other
  // (an imported SAP GUI script in Web GUI). Fiori, and SAP GUI read through DIAG, have ids of their own.
  const dynpro = (s: string) => s === "sapgui" || s === "webgui";
  const sameIds = info.surface === test.recorded.surface || (dynpro(info.surface) && dynpro(test.recorded.surface) && test.recorded.method !== "diag");
  if (!sameIds) {
    const on = test.recorded.surface === "fiori" ? "a Fiori" : test.recorded.surface === "webdynpro" ? "a Web Dynpro" : test.recorded.method === "diag" ? "a SAP GUI (DIAG)" : "a SAP GUI or Web GUI";
    return finish(`the test was recorded on ${test.recorded.surface}${test.recorded.method === "diag" ? " through DIAG" : ""}; this session is ${info.surface}, whose controls have other ids. Replay it on ${on} session`);
  }
  // SAP GUI read by scripting and by the DIAG method name controls differently (wnd[0]/usr/ctxtVBAK-VBELN, VBAK-VBELN).
  const method = (m: string | undefined) => (m === "diag" ? "the DIAG method (SAP_GUI_METHOD=diag)" : "SAP GUI scripting");
  const diag = test.recorded.method === "diag";
  if (info.surface === "sapgui" && method(info.method) !== method(test.recorded.method))
    return finish(`the test was recorded through ${method(test.recorded.method)}; this session is read through ${method(info.method)}. The two name controls differently: replay it with the method it was recorded with`);

  /** A clean start: popups left open are closed, and the recording's first transaction is opened fresh. */
  const seen: Seen = { pollMs: options.pollMs };
  const readNow = async () => {
    const now = await read(driver, options.pollMs);
    seen.view = now.text;
    return now;
  };
  /** A read of a table's rows: it may leave the table scrolled, so the next action is judged on a new read. */
  const lookAtRows = (o: LookOptions) => {
    seen.view = undefined;
    return driver.look(o);
  };
  /**
   * An action that closes a popup left open, at a clean start or after a failure: never sent where the guard rates it a
   * write with writes off, writes on too. It would run unrecorded, before step 1 (as the runner's reset rules it).
   */
  const closing = async (a: NormalizedAction) => {
    const rated = await driver.assess(a, { writes: "off" });
    if (rated.risk === "commit") {
      const why = `it may write (${rated.reason}), and the replay start never sends such an action`;
      refusedOn(driver, a, why, rated.risk);
      throw new GuardRefusal(`refused: ${actionText(a)}: ${why}`);
    }
    return guarded(driver, policy, seen, a);
  };
  /** Fiori: closes the popups open now, each with Escape, else with its Cancel or Close, through `closing`. Stops at one that stays. */
  const closeFioriPopups = async (at: ParsedScreen, say: (what: string) => void): Promise<ParsedScreen> => {
    let screen = at;
    for (let i = 0; i < MAX_DETOURS; i++) {
      const pop = popupOf(screen);
      if (!pop) break;
      const open = screen.windows.length;
      let how = "closed it with Escape";
      const close = (a: NormalizedAction) =>
        closing(a).catch((e: unknown) => {
          if (e instanceof GuardRefusal) throw new Abort(`popup "${pop.title}" is open, and the replay could not close it: ${first(e)}. Close it in SAP, then run the replay again`);
          throw e;
        });
      await close(normalizeAction({ do: "key", key: "Escape" }));
      screen = await readNow();
      const top = popupOf(screen);
      const button = top && screen.windows.length >= open ? screen.controls.find((c) => c.window === top.id && c.type === "button" && CLOSES.test(c.label.trim())) : undefined;
      if (button) {
        await close(normalizeAction({ do: "press", id: button.id }));
        how = `pressed ${button.label}`;
        screen = await readNow();
      }
      if (screen.windows.length >= open) break;
      say(`popup "${pop.title}" was open: ${how}`);
    }
    return screen;
  };
  // Fiori: a recording that begins with open starts clean by that step: sent once, in the tab reloaded, judged and reported as the step it is.
  const opensFresh = !resumed && info.surface === "fiori" && test.steps[0]?.action?.do === "open";
  /** Fiori: is the page usable after the fresh open? */
  const ready = (s: ParsedScreen) => {
    if (s.logon) throw new Abort("the session is on the logon screen: log on first");
    if (s.covered) throw new Abort("SAP Companion's Quick Tour covers the page, so nothing under it can be clicked. Close it with its own Close button (Escape does not close it), then run the replay again");
  };
  const cleanStart = async (at: ParsedScreen): Promise<ParsedScreen> => {
    let screen = at;
    // Fiori: popups closed, then the recording's app opened fresh, in the tab reloaded at its address: an open of the app
    // already on screen does nothing, and the launchpad keeps apps with their filters (SAP-50, 2026-12-21).
    if (info.surface === "fiori") {
      const note = (what: string) => void (result.before ??= []).push(what);
      ready(screen);
      screen = await closeFioriPopups(screen, note);
      const left = popupOf(screen);
      if (left) throw new Abort(`a popup is open and the replay could not close it: "${left.title}". Answer it, then run the replay again`);
      if (opensFresh) return screen;
      const intent = test.start.transaction;
      if (!openable(intent)) {
        note("the recording names no launchpad app to open: it ran from the screen as it was");
        return screen;
      }
      // Only the app is recorded, not the page in it: a tab already inside the app may be on that page, and stays.
      if (screen.transaction?.toLowerCase() === intent.toLowerCase() && screen.address && insideApp(screen.address)) {
        note(`the recording does not begin with open, and the tab is inside #${intent} already: it ran from the screen as it was`);
        return screen;
      }
      await guarded(driver, policy, seen, normalizeAction({ do: "open", app: `#${intent}` }), undefined, undefined, undefined, true);
      screen = await readNow();
      ready(screen);
      const title = screen.windows[0]?.title;
      const at = `${screen.transaction ?? "no launchpad app"}${title ? ` "${title}"` : ""}`;
      // The launchpad's home can be a page of its own (Launchpad-openFLPPage).
      if (screen.transaction?.toLowerCase() !== intent.toLowerCase() && !(/^Shell-home$/i.test(intent) && /^Launchpad-/i.test(screen.transaction ?? ""))) throw new Abort(`opening #${intent} led to ${at}`);
      if (!sameButNumbers(test.start.title, title, vars)) {
        const other = `opening #${intent} led to ${at}, but the recording started on "${test.start.title}"`;
        if (strict) throw new Abort(`${other}: open that page first, or record the test from {"do":"open","app":"#..."} on`);
        note(other);
      }
      return screen;
    }
    // Web Dynpro: the recording's application, opened fresh at its first screen (what is open in the tab is dropped).
    if (info.surface === "webdynpro") {
      if (test.steps[0]?.action?.do === "open") return screen;
      const app = test.start.transaction;
      if (!app) throw new Abort("the recording does not say which Web Dynpro application it started in: record it again from the application's first screen");
      await guarded(driver, policy, seen, normalizeAction({ do: "open", app, ...(test.start.program ? { config: test.start.program } : {}) }));
      screen = await readNow();
      if ((screen.transaction ?? "").toUpperCase() !== app.toUpperCase()) throw new Abort(`opening ${app} led to ${screen.transaction ?? "no Web Dynpro application"}${screen.title ? ` "${screen.title}"` : ""}`);
      return screen;
    }
    // A popup left open blocks the command field: an Information popup is confirmed, any other is cancelled
    // (Cancel never saves; the /n that follows drops unsaved input, as every replay start does). Where Cancel is off
    // (the ALV Details popup), its button that only closes it; never one that answers (cancelPopup). Each goes through
    // `closing`: none is sent where the guard rates it a write with writes off (an Information popup's Continue can
    // carry a save on).
    for (let i = 0; i < MAX_DETOURS && popupOf(screen); i++) {
      const d = detour(screen);
      const what = d?.what ?? "a popup";
      const stuck = (why: string) => new Abort(`${what} is open, and the replay could not close it: ${why}. Close it in SAP, then run the replay again`);
      if (d?.kind === "pass" && d.action) {
        await closing(d.action as NormalizedAction).catch((e: unknown) => {
          throw stuck(first(e));
        });
        (result.before ??= []).push(`${what} was open: ${d.answer}`);
        screen = await readNow();
        continue;
      }
      const c = await cancelPopup(screen, closing, readNow).catch((e: unknown) => {
        throw stuck(first(e));
      });
      screen = c.screen;
      if (c.stuck) throw stuck(c.stuck);
      (result.before ??= []).push(`${what} was open: ${c.how}`);
    }
    const left = popupOf(screen);
    if (left) throw new Abort(`a popup is open and the replay could not close it: "${left.title}". Answer it, then run the replay again`);
    // A clean start: the recording's first transaction, opened fresh.
    const opens = test.steps[0]?.action;
    const startsClean = opens?.do === "okcode" && /^\/n\S/i.test(String(opens.value ?? ""));
    const t = test.start.transaction;
    if (!startsClean && t && !HOME.has(t.toUpperCase())) {
      await guarded(driver, policy, seen, normalizeAction({ do: "okcode", value: `/n${t}` }));
      screen = await readNow();
      if (strict && test.start.program && screen.program && (screen.program !== test.start.program || screen.screen !== test.start.screen))
        throw new Abort(`/n${t} opened ${where(screen)}, but the recording started on ${where(test.start)}: record the test from /n${t} on`);
    }
    return screen;
  };

  let screen: ParsedScreen;
  try {
    screen = await readNow();
    if (screen.logon) return finish("the session is on the logon screen: log on first");
    // A resumed run goes on from the screen as it is: what is open there is the step's business.
    if (!resumed) screen = await cleanStart(screen);
  } catch (e) {
    return finish(e instanceof Abort || e instanceof NoAnswer ? e.message : `could not start: ${first(e)}`);
  }
  let failed = false;
  // The step before typed a value and nothing sent it yet (rows.ts PlaceOptions).
  let typed = false;
  let stays = false;
  for (const [i, step] of test.steps.entries()) {
    if (i < from - 1) continue;
    const r: StepResult = { n: i + 1, outcome: "pass", ms: 0, failures: [], warnings: [], passed: [], ...(step.note ? { note: step.note } : {}) };
    result.steps.push(r);
    if (failed) {
      r.outcome = "skipped";
      if (step.action) r.action = actionText(step.action as NormalizedAction);
      continue;
    }
    const s0 = Date.now();
    // The repair, when this is the step the run resumed at with one.
    const repair = i === from - 1 ? options.repair : undefined;
    // The step the person did by hand (verify): not sent again, judged where it led.
    const byHand = options.verify === true && i === from - 1;
    // Whether SAP still waits on the step's write: only then may a repair write after it.
    const answer = new WriteAnswer(sent.get(i + 1), screen);
    let latest: NormalizedAction | undefined;
    const onWrite = () => {
      r.mayHaveWritten = true;
      answer.writing();
      if (latest) options.onWrite?.(latest);
    };
    /** Rated no write, and SAP's answer says it saved (the Enter that acknowledges a Save's warning posts): it may have written all the same (SAP-256). */
    const heard = (now: ParsedScreen) => {
      const saved = answer.saved;
      answer.read(now);
      if (!answer.saved || saved) return;
      r.mayHaveWritten = true;
      if (latest) options.onWrite?.(latest);
    };
    const readStep = async () => {
      const now = await readNow();
      heard(now);
      return now;
    };
    /** Sends an action of the step through the guard. One that was not sent (its control is not on the screen) leaves the step still to do. */
    const send = async (action: NormalizedAction, rated?: Assessment, of?: Step, opens = false) => {
      const wrote = r.mayHaveWritten;
      const back = answer.keep();
      answer.sending(action);
      latest = action;
      return guarded(driver, policy, seen, action, rated, of, onWrite, opens).catch((e) => {
        const unsent = nothingWasSent(e);
        if (unsent && !wrote) delete r.mayHaveWritten;
        if (unsent || e instanceof GuardRefusal) back();
        else answer.threw();
        throw e;
      });
    };
    // Sent by the run before, too: what this run finds does not make it unsent.
    if (byHand || (i === from - 1 && sent.has(from))) r.mayHaveWritten = true;
    const fresh = opensFresh && i === 0;
    let phase: Phase = "act";
    let added: Step[] = [];
    let captured: { now: string; recorded: string } | undefined;
    // The person's save on Fiori, read back by OData once its toast has gone (SAP-245).
    let proof: SaveProof | undefined;
    try {
      // Does the recorded action run? Not when a repair stands in for it, or the person did it (verify).
      let runs = !byHand;
      if (repair) {
        r.repair = { why: repair.why, outcome: "refused", did: [], ...(repair.place ? { place: repair.place } : {}) };
        const no = repairRefusal(step, repair, test, sent.has(from));
        if (no) throw new RepairRefused(no);
        // A screen whose ways on decide what is saved is the person's to answer, as in a replay without a repair.
        const open = detour(screen);
        if (open?.kind === "choice" && options.choices !== "continue")
          throw new RepairRefused(`SAP shows ${a(open.what)} that offers a choice (${(open.ways ?? []).join("; ")}): which one is taken decides what is saved, so a repair does not take it. Record the test on data that shows this screen`);
        if (repair.actions?.length) {
          const run = await runRepairActions(driver, test, step, repair, vars, screen, send, readStep, test.steps[i - 1], () => writesOn(policy, driver.info), answer).catch((e) => {
            // An action SAP did not take: the repair was tried and did not work.
            if (!(e instanceof RepairRefused) && !(e instanceof GuardRefusal) && r.repair) r.repair.outcome = "failed";
            throw e;
          });
          screen = run.screen;
          added = run.steps;
          r.repair.did = run.did;
        }
        r.repair.outcome = "failed";
        runs = repair.place === "before";
      }
      // A person did something here that this version cannot turn into an action: never skipped silently.
      if (step.unmapped && !step.action) {
        r.failures.push(`step ${i + 1} was recorded from what ${test.recorded.surface === "sapgui" ? "SAP GUI's recorder wrote" : "Web GUI sent"} (${step.unmapped}), which this version cannot replay. Do that part by hand and run the replay again from the next step ("from"), or record it again without it`);
        throw undefined;
      }
      if (step.action) {
        let action = actionWith(step.action, vars);
        // As the report shows it: a Web Dynpro step with its recorded handle, not the stable id it runs with.
        const written = action;
        // The screen may have moved the control: find it by its field name before giving up on the id.
        if (runs && action.id && step.target) {
          const found = locate(screen, step.target.id) ?? locate(screen, action.id);
          // Web Dynpro: the recorded handle, read through the stable id it stood for when that control is on the screen.
          if (screen.surface === "webdynpro" && found) {
            if (found.control.id !== step.target.id && found.control.id.toLowerCase() !== step.target.id.toLowerCase())
              r.warnings.push(`${step.target.id} is not on the screen: ${String(action.id)} names ${found.control.id} now`);
            if (found.control.id !== action.id) action = normalizeAction({ ...action, id: found.control.id });
          } else if (found && found.by !== "exact") {
            r.warnings.push(`${step.target.id} was found as ${found.control.id} (same field name)`);
            action = normalizeAction({ ...action, id: found.control.id });
          }
        }
        // Fiori: the one control of the recorded class and label in the app on screen, never another one an id UI5
        // numbered names now (SAP-51). None or several: nothing is sent.
        if (runs && action.id && screen.surface === "fiori") {
          const found = fioriControl(screen, step, String(action.id), (x) => filled(x, vars));
          if (found && "why" in found) {
            r.action = actionText(action);
            r.failures.push(found.why);
            throw undefined;
          }
          if (found && found.id !== action.id) action = normalizeAction({ ...action, id: found.id });
        }
        // A classic list's line by "row", recorded by SAP GUI scripting before 0.9.1: with the list scrolled, that was the
        // row on the screen; it is the row of the whole list now (SAP-253), another line. Never sent to it: the step fails.
        if (runs && action.row !== undefined && !diag && test.recorded.surface === "sapgui" && screenRowsFrom(test.recorded.by)) {
          const list = typeof action.id === "string" ? locate(screen, action.id)?.control : undefined;
          const first = list?.type === "list" ? Number(/\bfirst (\d+)/.exec(list.rest)?.[1] ?? 0) : 0;
          if (first > 0) {
            r.action = actionText(action);
            r.failures.push(
              `step ${i + 1} was recorded by ${test.recorded.by}, when "row" on a scrolled list counted the rows on the screen; it counts the list's rows from its top now, so row ${String(action.row)} is another line. Nothing was sent. Record the steps again, or set "row" in this step to the number the view gives that line now`,
            );
            throw undefined;
          }
        }
        // A row by its recorded cells: the row they name now (sorted, new lines). None or several: nothing is sent.
        if (runs && step.row) {
          try {
            const placed = await placeRow(lookAtRows, step, action, vars, { screen, typed });
            action = placed.action;
            if (placed.moved) r.warnings.push(placed.moved);
          } catch (e) {
            if (!(e instanceof RowNotFound)) throw e;
            r.action = actionText(action);
            r.failures.push(e.message);
            throw undefined;
          }
        }
        r.action = actionText(screen.surface === "webdynpro" ? written : action);
        // The recording confirmed an Information popup here that SAP did not show this time: nothing to answer.
        const confirms = confirming(step, diag);
        // On the DIAG method a popup is named by its place only (wnd[1]): the one on show must be the one recorded.
        const recordedPopup = diag ? step.on?.popup : undefined;
        const shown = recordedPopup ? screen.windows.find((w) => w.id === recordedPopup) : undefined;
        const other = !!shown && !!step.on?.title && !!shown.title && !sameText(step.on.title, shown.title, vars);
        if (runs && confirms && !screen.windows.some((w) => w.id === confirms)) {
          // Its action is not sent; the screen is judged and its checks run as for any step (where the Continue would have led).
          r.warnings.push(`the recording confirmed a popup here ("${step.on?.title ?? ""}") that SAP did not show this time: its answer was not sent`);
          runs = false;
        } else if (runs && recordedPopup && (!shown || other)) {
          // A question's answer (or a popup not known to be a plain message) is never skipped, nor given to another popup.
          r.failures.push(
            other
              ? `the recording answered the popup "${step.on?.title ?? ""}" here, and SAP shows the popup "${shown?.title ?? ""}" instead: nothing was pressed`
              : `the recording answered the popup "${step.on?.title ?? ""}" here (${actionText(action)}), and SAP did not show it this time. An answer to a question is never skipped, so the step fails: look at what changed in the steps before it`,
          );
          throw undefined;
        }
        if (byHand) r.warnings.push("done by hand before this run: not sent, judged where it led");
        if (runs) {
          const a0 = Date.now();
          await send(action, undefined, step, fresh).catch((e) => {
            // Not opened (unsaved input, a refusal): the page is still the user's, and is not left either.
            if (fresh) stays = true;
            throw e;
          });
          typed = /^(set|check|combo)$/.test(String(action.do));
          r.actMs = Date.now() - a0;
          screen = await readStep();
        }
        phase = "landing";
        if (fresh) ready(screen);
        // A screen with bytes lost on the way is not judged: the next whole one is waited for.
        const whole = await undamaged(readStep, screen, action.timeout, options.pollMs);
        if (!whole) {
          r.failures.push(damagedText(r));
          throw undefined;
        }
        screen = whole;
        // Windows SAP showed that the recording does not have here: passed when they only inform, else the step fails.
        for (let k = 0; k < MAX_DETOURS && !asRecorded(step, screen, vars); k++) {
          const d = detour(screen);
          if (!d) break;
          if (d.kind === "stop" || !d.action) {
            // Fiori: a dialog was recorded here too, another one. Its buttons can have the same generated ids.
            if (screen.surface === "fiori" && step.after?.popup) {
              const other = `SAP showed ${a(d.what)} here, the recording "${step.after.title ?? ""}"`;
              if (strict) r.failures.push(`${other}. Record the test on data that shows this window, or run it with --loose ("screens":"loose") to go on`);
              else r.warnings.push(other);
              break;
            }
            r.failures.push(`SAP showed ${a(d.what)} that the recording does not have here. The replay answers only popups that inform (a Continue button, no question): record the test on data that shows this window, or answer it and run the steps after it by hand`);
            break;
          }
          if (d.kind === "choice" && options.choices !== "continue") {
            r.failures.push(
              `SAP showed ${a(d.what)} that the recording does not have here. It offers a choice (${(d.ways ?? []).join("; ")}), and which one is taken decides what is saved, so the replay pressed nothing. Record the test on data that shows this screen, or run the replay with "choices":"continue" to go on with ${d.answer?.replace(/^pressed /, "") ?? "Continue"} (the result then says so)`,
            );
            break;
          }
          await send(d.action);
          typed = false;
          r.warnings.push(`SAP showed ${a(d.what)} that the recording does not have: the replay ${d.answer}${d.kind === "choice" ? ', as "choices":"continue" asked; what was saved may differ from the recording' : ""}`);
          screen = await readStep();
          const after = await undamaged(readStep, screen, action.timeout, options.pollMs);
          if (!after) {
            r.failures.push(damagedText(r));
            throw undefined;
          }
          screen = after;
        }
        const landed = sessionRefusal(policy, await driver.refresh());
        if (landed) r.failures.push(`this led to a transaction the replay may not work in: ${landed}`);
        // The recording had popups here that the next steps confirm, and SAP showed none this time:
        // the step is judged by where those steps led.
        let judged = step;
        if (!asRecorded(step, screen, vars) && !popupOf(screen)) {
          let j = i + 1;
          while (test.steps[j] && confirming(test.steps[j] as Step, diag)) j++;
          const last = test.steps[j - 1];
          if (j > i + 1 && last && asRecorded(last, screen, vars)) judged = { ...step, ...(last.after ? { after: last.after } : {}) };
        }
        if (!r.failures.length) implicit(judged, screen, strict, r, vars);
        // Fiori, the toast gone: the object the page shows, as SAP has it now, holds what the steps before set, or not.
        // A GET only, through the guard (odata-proof.ts); asked for by the CLI's --verify, never by sap_replay.
        if (byHand && options.odata === true && screen.surface === "fiori" && !screen.status?.text && !r.failures.length) {
          proof = await odataProof(driver, policy, test, i, screen, vars, options.saveBefore);
          if (proof.kind === "differs") {
            r.failures.push(...proof.failures);
            (r.missed ??= []).push(...proof.missed);
          }
        }
        // The step the person did: the screen it led to is no proof of a save (Back leads there too), nor is a title,
        // transaction, field, visible or editable check, or a capture from the title or a field, which holds there too,
        // and on the PREPARED screen where a save does not change screens. A status check, a capture from the status
        // bar, the success message the recording had, or on Fiori the OData read above, is.
        if (byHand && !r.failures.length && !savedProof(step) && !savedAsRecorded(judged, screen) && proof?.kind !== "saved") {
          const was = judged.after?.status;
          const fiori = screen.surface === "fiori";
          r.failures.push(
            `nothing shows that step ${i + 1} was saved: SAP shows ${screen.status?.text ? `"${screen.status.text}"` : "no message"}${was?.type === "S" ? `, the recording "${was.text}"` : ""}, and the step has no status check or capture from the ${fiori ? "toast" : "status bar"} that would. ${fiori && !screen.status?.text ? toastGone(proof) : "Save it and verify again, or replay with writes on"}`,
          );
        }
        // Still on the screen the PREPARED run stopped on, where the save leads elsewhere: the person has not saved yet.
        const prior = test.steps[i - 1];
        if (byHand && r.failures.length && prior && asRecorded(prior, screen, vars) && !asRecorded(judged, screen, vars))
          r.failures.unshift('not saved yet: save it in SAP, then run --verify again ("verify" in sap_replay)');
      } else if (!repair) {
        screen = await readNow();
        const whole = await undamaged(readNow, screen, undefined, options.pollMs);
        if (!whole) {
          r.failures.push(damagedText(r));
          throw undefined;
        }
        screen = whole;
      }
      // On the wrong screen or after an error, the marked checks would only repeat the failure.
      if (r.failures.length) throw undefined;
      phase = "check";
      // A capture a repair adds: the step and the steps after it now hold the variable where they held the recorded number.
      if (repair?.capture) {
        captured = applyCapture(test, i, repair, screen, vars);
        if (r.repair) r.repair.captured = `\${${repair.capture.var}} = "${captured.now}" (recorded "${captured.recorded}")`;
      }
      // The save shown by OData, the toast gone: what would be read from the toast is not (SAP-245).
      const gone = proof?.kind === "saved";
      const fromToast = new Set<string>();
      if (proof?.kind === "saved") {
        r.passed.push(proof.text);
        if (proof.skipped.length) r.warnings.push(`not compared by OData: ${proof.skipped.join("; ")}`);
      }
      // Captures first: a check on the same step may use what was captured.
      for (const c of step.capture ?? []) {
        if (gone && c.from === "status") {
          fromToast.add(c.var);
          // The steps after it would run with the recorded value: another document than the one saved.
          if (test.steps.slice(i + 1).some((s) => JSON.stringify(s).includes(`\${${c.var}}`))) r.failures.push(`\${${c.var}} comes from the toast, which is gone, and a step after this one uses it: ${TOAST_GONE}`);
          else r.warnings.push(`\${${c.var}} not captured: the toast is gone`);
          continue;
        }
        const got = captureValue(screen, c, vars);
        if ("error" in got) {
          r.failures.push(got.error);
          (r.missed ??= []).push({ expected: `a value for \${${c.var}}${c.pattern ? ` that matches ${c.pattern}` : ""}`, actual: got.error });
        }
        else {
          vars[c.var] = got.value;
          captured_.add(c.var);
          r.passed.push(`\${${c.var}} = "${got.value}"`);
        }
      }
      for (const c of step.expect ?? []) {
        const uses = [...fromToast].find((x) => JSON.stringify(c).includes(`\${${x}}`));
        if (gone && (c.check === "status" || c.check === "statusType" || uses)) {
          r.warnings.push(`not checked, the toast is gone: ${c.check}${c.id ? ` ${c.id}` : ""} ${c.op} "${c.value}"${uses ? ` (it uses \${${uses}}, from the toast)` : ""}`);
          continue;
        }
        const v = c.check === "cell" ? await evaluateCell(lookAtRows, c, vars) : evaluate(screen, c, vars);
        (v.ok ? r.passed : r.failures).push(v.text);
        if (v.missed) (r.missed ??= []).push(v.missed);
        if (v.ok && v.relocated) r.warnings.push(`${c.id} was found as ${v.relocated}`);
      }
      // Fiori shows a save's toast for some seconds only, and nothing else on the page tells a save from a cancel.
      if (byHand && r.failures.length && screen.surface === "fiori" && !screen.status?.text && savedProof(step) && !gone && proof?.kind !== "differs") r.failures.push(toastGone(proof));
    } catch (e) {
      if (e instanceof GuardRefusal && !r.repair) phase = "refused";
      // A write with writes off: the run is PREPARED here, not failed. The rest is the person's (and a verify run's).
      if (e instanceof GuardRefusal && e.prepared && !r.repair && !r.failures.length) {
        r.outcome = "prepared";
        r.prepared = e.prepared;
        result.prepared = { step: i + 1, press: e.prepared };
        // The CLI, on Fiori: what SAP has, before the person's Save, of the values the steps set (GETs, SAP-245).
        if (options.odata === true && screen.surface === "fiori") {
          const before = await odataBefore(driver, policy, test, i, screen, vars).catch(() => undefined);
          if (before) result.prepared.before = before;
        }
      } else if (e instanceof RepairRefused) {
        if (r.repair) r.repair.outcome = "refused";
        r.failures.push(`the repair was refused: ${e.message}`);
      } else if (e instanceof NoAnswer) {
        // Sent, and not answered: no check, no step and no /n after it.
        phase = "landing";
        stays = true;
        answer.lost();
        r.failures.push(step.action ? noAnswerText(e, i + 1, r.mayHaveWritten === true) : e.message);
      }
      else if (e !== undefined) r.failures.push(first(e));
    }
    r.ms = Date.now() - s0;
    if (step.ms !== undefined) r.recordedMs = step.ms;
    const slower = fresh ? undefined : slowerNote(r.actMs, step.ms);
    if (slower) r.slower = slower;
    if (r.repair) {
      if (r.failures.length) {
        if (r.repair.outcome !== "refused") r.repair.outcome = "failed";
        r.repair.problem = r.failures[0] ?? "";
      } else {
        r.repair.outcome = "repaired";
        result.proposal = propose(recorded, test, i, repair as Repair, added, captured);
      }
    }
    if (r.failures.length || r.outcome === "prepared") {
      if (r.outcome !== "prepared") {
        r.outcome = "fail";
        r.phase = phase;
      }
      failed = true;
      const full = await driver.look({ compact: false }).catch(() => undefined);
      seen.view = full;
      if (full) heard(parseScreen(full));
      if (full) {
        result.screenFull = full;
        result.screen = compact(full);
      }
    }
    if (r.mayHaveWritten) sent.set(i + 1, { n: i + 1, ...answer.state() });
    options.onStep?.(r);
  }
  // PREPARED stays on the write screen: its input is what the person saves.
  if (failed && !stays && !result.prepared && (options.leaveOnFailure ?? true) && info.surface !== "webdynpro") {
    // Fiori: the popup it stopped on is closed, and the app left for the launchpad's home page. Input the launchpad knows of
    // keeps the app open (its question is answered Cancel, surfaces/fiori/opener.ts open), and a draft stays on the server.
    if (info.surface === "fiori")
      await readNow()
        .then((s) => closeFioriPopups(s, () => {}))
        .then((s) => (popupOf(s) || !openable(s.transaction) || /^Shell-home$/i.test(s.transaction) ? undefined : guarded(driver, policy, seen, normalizeAction({ do: "open", app: "#Shell-home" }))))
        .catch(() => {});
    else await guarded(driver, policy, seen, normalizeAction({ do: "okcode", value: "/n" })).catch(() => {});
  }
  return finish();
}

/**
 * Runs several tests in order on one session; what one captures, the next can use. Stops at the first that fails.
 * @experimental
 */
export async function replayAll(driver: Driver, policy: Policy, tests: SapTest[], options: ReplayOptions = {}): Promise<ReplayResult[]> {
  const out: ReplayResult[] = [];
  let carried: Record<string, string> = { ...(options.variables ?? {}) };
  for (const t of tests) {
    const mine = Object.fromEntries(Object.entries(carried).filter(([k]) => k in t.variables));
    const r = await replay(driver, policy, t, { ...options, variables: mine });
    out.push(r);
    if (!r.passed) break;
    carried = { ...carried, ...(realVariables.get(r) ?? r.variables) };
  }
  return out;
}

/** Over twice as long as recorded and over a second more: worth saying, not failing. */
const SLOWER_FACTOR = 2;
const SLOWER_MS = 1000;

/** The note for an action that took much longer than when it was recorded, if it did. */
export function slowerNote(actMs: number | undefined, recordedMs: number | undefined): string | undefined {
  if (actMs === undefined || recordedMs === undefined) return undefined;
  if (actMs <= recordedMs * SLOWER_FACTOR || actMs - recordedMs <= SLOWER_MS) return undefined;
  return `the action took ${duration(actMs)}, ${(actMs / Math.max(recordedMs, 1)).toFixed(1)}x the ${duration(recordedMs)} recorded`;
}

/** The variables of a replay's answer before its secrets were masked (`replay` finish): what `replayAll` carries on. */
const realVariables = new WeakMap<ReplayResult, Record<string, string>>();

/** The variables a replay ended with, secrets as they were (the answer has them as ***): what a resumed run goes on with. */
export const realVariablesOf = (r: ReplayResult): Record<string, string> | undefined => realVariables.get(r);

const sentSteps = new WeakMap<ReplayResult, SentStep[]>();

/** The steps that were sent and may have written, by this run and those it resumed: `sent` of the run that goes on from it. */
export const sentOf = (r: ReplayResult): SentStep[] => sentSteps.get(r) ?? [];

/**
 * A copy of `x` with each of `secrets` in its strings replaced by ***. As the ledger's mask: a secret shorter than
 * 3 characters is not looked for, or every "80" in the answer would go.
 */
export function hideSecrets<T>(x: T, secrets: string[]): T {
  const values = [...new Set(secrets.filter((v) => v.length >= 3))].sort((a, b) => b.length - a.length);
  if (!values.length) return x;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return values.reduce((s, secret) => s.split(secret).join("***"), v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(Object.entries(v).map(([k, e]) => [k, walk(e)]));
    return v;
  };
  return walk(x) as T;
}

/** @experimental */
export function resultText(r: ReplayResult): string {
  // What the replay did that the recording does not have (a popup it confirmed, a control it found elsewhere)
  // is said in the first line too: a PASS with notes is not the recorded run.
  const noted = r.steps.filter((s) => s.warnings.length).map((s) => s.n);
  const notes = noted.length + (r.before?.length ? 1 : 0);
  const repaired = r.steps.filter((s) => s.repair?.outcome === "repaired").map((s) => s.n);
  const lines = [
    `${r.passed ? "PASS" : r.prepared ? "PREPARED" : "FAIL"}  ${r.name}  on ${r.surface} ${r.system}  (${r.steps.filter((s) => s.outcome === "pass").length}/${r.steps.length} steps, ${(r.ms / 1000).toFixed(1)} s)${
      r.passed && repaired.length ? `  REPAIRED at step ${repaired.join(", ")}: this run is not the recorded one (see "repaired:" and the proposed change below)` : ""
    }${
      r.passed && notes ? `  WITH NOTES: this run differed from the recording${noted.length ? ` at step${noted.length > 1 ? "s" : ""} ${noted.join(", ")}` : " before step 1"} (see "note:" below)` : ""
    }`,
  ];
  if (r.aborted) lines.push(`Not run: ${r.aborted}.`);
  if (r.prepared)
    lines.push(
      `Stopped before the write at step ${r.prepared.step}: writes are off, so it was not sent, and the session stays on its screen. Not a pass. Left to the person: ${r.prepared.press}. Once it is saved, verify the rest: replay from step ${r.prepared.step} with "verify" and the same variables (CLI: --verify).`,
    );
  if (r.from !== undefined) lines.push(`Resumed at step ${r.from}, on the screen as it was.`);
  for (const b of r.before ?? []) lines.push(`Before step 1: ${b}.`);
  for (const s of r.steps) {
    const took = s.outcome === "skipped" ? "" : `  (${duration(s.ms)}${s.recordedMs !== undefined ? `; recorded ${duration(s.recordedMs)}` : ""})`;
    lines.push(`${s.outcome === "pass" ? "ok  " : s.outcome === "fail" ? "FAIL" : s.outcome === "prepared" ? "PREP" : "skip"} ${s.n}. ${s.action ?? "(check only)"}${s.note ? `  — ${s.note}` : ""}${took}`);
    if (s.slower) lines.push(`       slower: ${s.slower}`);
    for (const f of s.failures) lines.push(`       failed${s.phase ? ` (${s.phase})` : ""}: ${f}`);
    if (s.repair) lines.push(`       ${s.repair.outcome === "repaired" ? "repaired" : `repair ${s.repair.outcome}`}: ${s.repair.why}${s.repair.did.length ? `  did: ${s.repair.did.join(", ")}${s.repair.place ? ` (${s.repair.place})` : ""}` : ""}${s.repair.captured ? `  ${s.repair.captured}` : ""}`);
    for (const w of s.warnings) lines.push(`       note: ${w}`);
    for (const p of s.passed) lines.push(`       ok: ${p}`);
  }
  const missed = new Set(r.notCaptured ?? []);
  const vars = Object.entries(r.variables);
  if (vars.length) lines.push(`Variables: ${vars.map(([k, v]) => (missed.has(k) ? `\${${k}} not captured in this run (recorded "${v}")` : `\${${k}} = "${v}"`)).join(", ")}`);
  if (r.proposal) lines.push("", "Proposed change to the test (nothing was saved):", ...r.proposal.changes.map((c) => `  ${c}`));
  if (r.screen) lines.push("", r.prepared ? "Screen left for the person:" : "Screen at the failure:", r.screen);
  return lines.join("\n");
}

export const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

/**
 * JUnit XML, the format CI servers read: one suite per test, one case per step. A PREPARED step is a failure, so CI
 * never reads it as a pass; with `untilWrite` (the run asked to stop at the write) it is skipped, with the reason.
 * @experimental
 */
export function junit(results: ReplayResult[], options: { untilWrite?: boolean } = {}): string {
  const suites = results.map((r) => {
    const cases = r.steps.map((s) => {
      const head = `    <testcase name="${xml(`${s.n}. ${s.action ?? "check"}`)}" classname="${xml(r.name)}" time="${(s.ms / 1000).toFixed(3)}"`;
      if (s.outcome === "skipped") return `${head}><skipped/></testcase>`;
      if (s.outcome === "prepared") {
        const why = `PREPARED: a write with writes off, not sent. Left to the person: ${s.prepared ?? "the write"}`;
        return options.untilWrite ? `${head}><skipped message="${xml(why)}"/></testcase>` : `${head}><failure type="prepared" message="${xml(why)}">${xml([why, "", r.screen ?? ""].join("\n"))}</failure></testcase>`;
      }
      // The recorded time, and a step much slower than recorded: said in the case's output.
      const said = [s.recordedMs !== undefined ? `recorded ${(s.recordedMs / 1000).toFixed(3)} s` : "", s.slower ? `slower: ${s.slower}` : ""].filter(Boolean).join("\n");
      const out = said ? `<system-out>${xml(said)}</system-out>` : "";
      if (s.outcome === "fail") return `${head}><failure message="${xml(s.failures[0] ?? "failed")}">${xml([...s.failures, "", r.screen ?? ""].join("\n"))}</failure>${out}</testcase>`;
      return out ? `${head}>${out}</testcase>` : `${head}/>`;
    });
    if (r.aborted) cases.unshift(`    <testcase name="start" classname="${xml(r.name)}"><error message="${xml(r.aborted)}"/></testcase>`);
    const prep = r.steps.filter((s) => s.outcome === "prepared").length;
    const fails = r.steps.filter((s) => s.outcome === "fail").length + (options.untilWrite ? 0 : prep);
    return `  <testsuite name="${xml(r.name)}" tests="${cases.length}" failures="${fails}" errors="${r.aborted ? 1 : 0}" skipped="${r.steps.filter((s) => s.outcome === "skipped").length + (options.untilWrite ? prep : 0)}" time="${(r.ms / 1000).toFixed(3)}">\n${cases.join("\n")}\n  </testsuite>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n${suites.join("\n")}\n</testsuites>\n`;
}
