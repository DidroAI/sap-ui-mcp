/**
 * What the parts of one replay share: what it was asked and what it found out before it starts (Run), where it is now (At),
 * and the step it is at (StepRun).
 */
import { refusedOn } from "../../act/ledger.js";
import type { Driver, LookOptions, Assessment } from "../../core/types.js";
import { actionText, type NormalizedAction } from "../../guard/action.js";
import type { Policy } from "../../guard/guard.js";
import type { SapTest, Step } from "../../view/format.js";
import type { ParsedScreen } from "../../view/screen.js";
import type { SaveProof } from "../odata-proof.js";
import { nothingWasSent, type Phase, WriteAnswer } from "../repair.js";
import type { ReplayOptions, ReplayResult, StepResult } from "./result.js";
import { guarded, GuardRefusal, read, type Seen } from "./send.js";

/** The run: its own copy of the test, its variables, what it keeps, and how it reads the screen. Asks SAP only which system this is. */
export async function replayRun(driver: Driver, policy: Policy, recorded: SapTest, options: ReplayOptions) {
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
  const diag = test.recorded.method === "diag";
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
  // Fiori: a recording that begins with open starts clean by that step: sent once, in the tab reloaded, judged and reported as the step it is.
  const opensFresh = !resumed && info.surface === "fiori" && test.steps[0]?.action?.do === "open";
  return {
    driver, policy, recorded, options, t0, test, resumed, from, given, vars, captures, captured_, sent, info, result, strict, diag, seen, readNow,
    lookAtRows, closing, opensFresh,
  };
}

/** What `replayRun` gives. Its `vars`, `sent`, `captured_`, `result`, `seen` and `test` are written to as the run goes. */
export type Run = Awaited<ReturnType<typeof replayRun>>;

/** Where a run is, from step to step. */
export interface At {
  /** The screen as last read whole. */
  screen: ParsedScreen;
  /** A step failed, or the run is PREPARED: the steps after it are skipped. */
  failed: boolean;
  /** The step before typed a value and nothing sent it yet (rows.ts PlaceOptions). */
  typed: boolean;
  /** The transaction is not left at the end. */
  stays: boolean;
}

/** One step of the run: how it sends and reads, and what is known of it so far. `r`: its result, filled in as it goes. */
export function stepRun(run: Run, at: At, i: number, step: Step, r: StepResult) {
  const { driver, policy, options, from, sent, seen, readNow, opensFresh } = run;
  const s0 = Date.now();
  // The repair, when this is the step the run resumed at with one.
  const repair = i === from - 1 ? options.repair : undefined;
  // The step the person did by hand (verify): not sent again, judged where it led.
  const byHand = options.verify === true && i === from - 1;
  // Whether SAP still waits on the step's write: only then may a repair write after it.
  const answer = new WriteAnswer(sent.get(i + 1), at.screen);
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
  return {
    i, step, r, s0, repair, byHand, answer, heard, readStep, send, fresh,
    /** Does the recorded action run? Not when a repair stands in for it, or the person did it (verify). */
    runs: !byHand,
    phase: "act" as Phase,
    /** The steps a repair added. */
    added: [] as Step[],
    /** What a capture of the repair took. */
    captured: undefined as { now: string; recorded: string } | undefined,
    /** The person's save on Fiori, read back by OData once its toast has gone (SAP-245). */
    proof: undefined as SaveProof | undefined,
  };
}

/** What `stepRun` gives. */
export type StepRun = ReturnType<typeof stepRun>;
