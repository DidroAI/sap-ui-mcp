/**
 * One action through the guard to the driver (guarded), the read of the screen after it, and what is said when SAP's
 * answer is lost, late or damaged.
 */
import { lostAnswer, samePlace, sinceJudged, where as placeOf } from "../../act/batch.js";
import { judgedAgain, type Judgement, runsToo } from "../../act/late-change.js";
import { refusedOn } from "../../act/ledger.js";
import { type Assessment, type Driver, NotRun } from "../../core/types.js";
import { actionText, homeOkcode, type NormalizedAction } from "../../guard/action.js";
import { asFresh, asJudged, commandFieldRefusal, decide, type Policy, policyOn, preparedStep, stayRefusal, systemRefusal } from "../../guard/guard.js";
import type { Step } from "../../view/format.js";
import { type ParsedScreen, parseScreen, readSettled, savedMessage, stillWorking } from "../../view/screen.js";
import { namedToolbarButton, ratedAgain } from "../../view/toolbars.js";
import { namedTree } from "../../view/trees.js";
import { popupOf } from "./popups.js";
import type { StepResult } from "./result.js";

export const first = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0] ?? "";

/**
 * SAP's answer to a step is not there: SAP is still working when the wait is over, or the answer was lost on the
 * connection (DIAG method). The screen is the one from before the step: nothing is judged on it, nor sent.
 */
export class NoAnswer extends Error {
  constructor(readonly why: "busy" | "lost", message: string) {
    super(message);
  }
}

/** The screen a step led to: read once the step is over (see readSettled). Throws NoAnswer when SAP's answer to it is not there. */
export async function read(driver: Driver, pollMs?: number): Promise<ParsedScreen> {
  const screen = await readSettled(() => driver.look({ compact: false }), 15_000, pollMs);
  if (stillWorking(screen.text)) throw new NoAnswer("busy", "SAP is still working on a step sent before (waited 15 s), and the screen is the one from before that step. Look at it again in a moment (sap_look); if it stays busy, the session may have lost its connection to SAP");
  // The view says it once: no later read would.
  if (lostAnswer(screen.text)) throw new NoAnswer("lost", "SAP's answer to a step sent before was lost on the connection, and the screen is the last one read whole. Look at it (sap_look) and check where SAP is before going on");
  return screen;
}

/** A step whose answer is not there: what it did is not known, a save least of all. */
export const noAnswerText = (e: NoAnswer, n: number, wrote: boolean) =>
  e.why === "lost"
    ? `SAP's answer to step ${n} was lost on the connection: whether it ${wrote ? "saved" : "ran, or saved anything,"} is not known, so it was not judged and nothing was sent after it. Look at the screen (sap_look)${wrote ? " and check in SAP whether it saved" : ""} before running anything again`
    : `SAP is still working on step ${n} (waited 15 s): whether it ${wrote ? "saved" : "ran, or saved anything,"} is not known, so it was not judged and nothing was sent after it. Look at the screen (sap_look) until SAP is done${wrote ? ", then check in SAP whether it saved" : ""} before running anything again`;

/** The run cannot start, for a reason said as it is. */
export class Abort extends Error {}

/** The guard said no. Not drift: a repair is never asked for. `prepared`: refused only because writes are off (preparedStep). */
export class GuardRefusal extends Error {
  override name = "GuardRefusal";
  constructor(message: string, readonly prepared?: string) {
    super(message);
  }
}

/** The screen a replay acts on: the last whole view it read, unset once a read may have scrolled the screen. */
export interface Seen {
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
export async function guarded(driver: Driver, given: Policy, seen: Seen, asked: NormalizedAction, rated?: Assessment, step?: Step, onWrite?: () => void, fresh = false): Promise<string> {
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

/** How long a step waits, at most, for a screen that came whole after one marked damaged (DIAG method). */
const DAMAGED_MS = 5000;

/**
 * The screen a step is judged on, when the DIAG method marked it damaged
 * (bytes lost on the connection): read again until an undamaged one comes,
 * within the step's own timeout (seconds) or DAMAGED_MS. Still damaged then:
 * undefined, and the step fails for that reason, not on a check.
 */
export async function undamaged(readNow: () => Promise<ParsedScreen>, screen: ParsedScreen, timeout: unknown, pollMs?: number): Promise<ParsedScreen | undefined> {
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
export const damagedText = (r: StepResult) =>
  DAMAGED_TEXT +
  (r.mayHaveWritten
    ? "The step may have written to SAP: check there whether it saved before running anything again"
    : "Look at the screen (sap_look), then run the replay again from this step");
