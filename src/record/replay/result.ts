/**
 * What a replay is asked (ReplayOptions) and what it answers (ReplayResult): its secrets hidden, the real variables and
 * the steps it sent kept beside it.
 */
import type { NormalizedAction } from "../../guard/action.js";
import type { SaveBefore } from "../odata-proof.js";
import type { Phase, Proposal, Repair, RepairRecord, WriteState } from "../repair.js";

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

/** The variables of a replay's answer before its secrets were masked (`replay` finish): what `replayAll` carries on. */
export const realVariables = new WeakMap<ReplayResult, Record<string, string>>();

/** The variables a replay ended with, secrets as they were (the answer has them as ***): what a resumed run goes on with. */
export const realVariablesOf = (r: ReplayResult): Record<string, string> | undefined => realVariables.get(r);

export const sentSteps = new WeakMap<ReplayResult, SentStep[]>();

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
