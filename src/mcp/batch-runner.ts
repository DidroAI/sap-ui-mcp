/**
 * Runs "actions", several actions in one sap_act call (batch.ts says what a batch is and when it stops). Each
 * action is judged by the guard when its turn comes, through the server's own judge: what the runner needs of
 * the server comes in one explicit context (`BatchContext`, built in server.ts createServer).
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { actionText, normalizeAction, type NormalizedAction, setAsOkcode } from "../guard/action.js";
import { type BatchStep, changedSinceSeen, idOn, isEnter, JudgeAgain, leavesAfterClose, lostAnswer, MAX_BATCH, MAX_WARNINGS, movedRow, NotRun, parseBatch, placeMoved, popupPart, readChanged, rowTable, samePlace, shortNote, shownAfter, stopAfter, type TableTop, tableKey, tableTops, trimNote, unseenWrite, where } from "../act/batch.js";
import { type LookStep, sinceLooks } from "../view/after-look.js";
import { asJudged, commandFieldRefusal, merelyUnknown, type Policy, sessionRefusal, unseenListRefusal, type Verdict } from "../guard/guard.js";
import type { SessionQueue, Turn } from "../core/queue.js";
import { cellReadBack, mayGoOn, okcodePopup, type ReadArgs, scrollAddition, startScreenNote, tabReadBack, valueHelpNote } from "../core/reads.js";
import { masker } from "../mask/mask.js";
import type { Attached } from "../session/registry.js";
import { AppsListed, type Assessment, type Driver, messageOf, ObjectNotShown, type Recalled, type SessionInfo } from "../core/types.js";
import type { Views } from "../view/views.js";
import { refusedOn } from "../act/ledger.js";
import type { HistoryEntry } from "../record/history.js";
import type { Recorder } from "../record/recorder.js";
import { newMessage, type ParsedScreen, parseScreen, savedMessage, statusText, stillWorking } from "../view/screen.js";
import { codeOf } from "../view/code.js";
import { type ActOutput, screenOf, withData } from "./structured.js";
import { fail, labelOn, readAfter, reasonOf, statusTop, submits, text, unreadAfter, withStatus } from "./answers.js";

/** What the guard said about an action on a session: the return type of act-engine.ts judge, defined here only. */
export type Judged =
  | { driver: Driver; info: SessionInfo; refused: string; screen: string | undefined; unsettled?: undefined; assessment?: undefined; verdict?: undefined }
  | { driver: Driver; info: SessionInfo; unsettled: { why: "busy" | "lost"; screen: string }; refused?: undefined; screen?: undefined; assessment?: undefined; verdict?: undefined }
  | {
      driver: Driver;
      info: SessionInfo;
      assessment: Assessment;
      verdict: Verdict;
      screen: string | undefined;
      refused?: undefined;
      unsettled?: undefined;
      /** What is sent for the action asked (homeOkcode): judged so. */
      action: NormalizedAction;
      /** Judged on this read from before the call (act-engine.ts judge `recall`): the guard lets it run, and `actAsJudged` takes the read with it. */
      recalled?: Recalled;
    };

/** What the batch runner reads and calls of the server: its state and its steps, each as server.ts defines it. */
export interface BatchContext {
  policy: Policy;
  views: Views;
  recorder: Recorder;
  queue: SessionQueue;
  attach(ref: string | undefined): Promise<Attached>;
  part(driver: Driver, session: string, a: ReadArgs): Promise<{ text: string; screen?: string }>;
  judge(ref: string | undefined, action: NormalizedAction, lookAhead?: boolean, expectedLogon?: SessionInfo, settle?: boolean, recall?: boolean): Promise<Judged>;
  failedOn(ref: string | undefined, e: unknown): Promise<CallToolResult>;
  current(ref: string | undefined, head: string): Promise<CallToolResult>;
  laneOf(ref: string | undefined): Promise<string>;
  withTurn(r: CallToolResult, turn: Turn): CallToolResult;
  withLogon(message: string): string;
  tell(info: SessionInfo, action: NormalizedAction, state: "ran" | "refused", label?: string, risk?: string): void;
  runWithHistory(session: string, action: NormalizedAction, perform: () => Promise<string>): Promise<{ note: string; entry: HistoryEntry }>;
  actAsJudged(d: Driver, action: NormalizedAction, judged: string, recalled?: Recalled): Promise<string>;
  /**
   * The answer's screen for the view `v`, with every row of the report's list the last action led to; `view` is the
   * screen it is of, another one (with `note`) when a read of the rows left the list elsewhere (act-engine.ts reportRows).
   */
  reportRows(d: Driver, v: string, led: boolean, present: (view: string) => string): Promise<{ shown: string; view: string; note?: string }>;
  leave(d: Driver, surface?: string): Promise<string>;
  settled(d: Driver, first?: string): Promise<string>;
  unsettledText(why: "busy" | "lost", what: string, then: string): string;
  said(d: Driver, session: string, view: string, answer: string): Promise<string>;
  refusedBefore(ref: string | undefined, action: NormalizedAction, why: string): Promise<void>;
  codeLine(): boolean;
  data<T extends Record<string, unknown>>(make: () => T): T | undefined;
  asWritten(acted: NormalizedAction, wrote: unknown, named?: boolean): NormalizedAction;
  youWrote(note: string, acted: unknown, wrote: unknown, named?: boolean): string;
  /** The screen each session's last sap_act answer ended on, as a fingerprint (session-state.ts). */
  actShown: Map<string, string>;
  fingerprint(view: string): string;
  /** SAP_TIMINGS=on: the answer adds where the time went, step by step, and the driver's phases. */
  timings?: boolean;
  /** Milliseconds now (ServerOptions.clock): the time a call of several readTables has taken (read-table.ts). */
  now?: () => number;
}

/**
 * An id the agent wrote for a screen this batch led to (an okcode, an Enter, an app opened), and that is not on it: the
 * agent never saw that screen, so the batch ends there as it does after any step that leads to another screen
 * (`goesOnAfter`), with the new screen and the closest ids, not as a failed action. 0.8.3 release check: 35 of the
 * 177 failed calls were such ids, most written right after an okcode ("MARA-MATNR" on MM02's ctxtRMMG1-MATNR).
 * Only for "No control": a refusal, a field SAP closed or any other failure stays what it is.
 */
export function unseenScreenStop(message: string, n: number, acted: boolean, start: ParsedScreen | undefined, before: ParsedScreen | undefined, movedBy: number | undefined): { why: "screen"; text: string; error: false; next: number } | undefined {
  if (!acted || !start || !before || samePlace(start, before) || !/^No control "/.test(message)) return undefined;
  // `movedBy`: the action after which the screen was last another one (not the last that ran: the steps after an
  // okcode whose ids are on the new screen run). The answer's rest() says action n did not run.
  const moved = movedBy === undefined ? "the screen is not the one you last saw" : `after action ${movedBy}, the screen changed`;
  return { why: "screen", text: `${moved}: it is now ${where(before)}; action ${n}: ${message}`, error: false, next: n };
}

/** Actions that only type into the screen: a batch goes on into them after an error SAP shows on that screen (runBatch). */
const TYPES_IN = new Set(["set", "check", "combo", "focus"]);

/** Actions that type or move on a control named by its id: judged again when the page changed under them (runBatch). */
const REJUDGED = new Set(["set", "check", "combo", "focus", "select", "scroll"]);

/** What the SDK hands a tool beside its arguments, as far as sap_act uses it: cancellation and progress. */
export interface CallContext {
  signal: AbortSignal;
  _meta?: { progressToken?: string | number | undefined } | undefined;
  sendNotification: (n: { method: "notifications/progress"; params: { progressToken: string | number; progress: number; total: number; message: string } }) => Promise<void>;
}

/**
 * After a step that led to another screen: may the batch go on with the
 * `next` step? Yes when that step names a control that is on the new screen
 * (compact view, else the full one) and does not write; an okcode and an
 * open name no control and go on when they do not write. A step without an
 * id (a key) means the screen it was sent for: the batch ends there.
 */
async function goesOnAfter(ctx: BatchContext, d: Driver, session: string, next: BatchStep, view: string, inPopup = false): Promise<boolean> {
  const { judge } = ctx;
  const a = next.action;
  const id = typeof a.id === "string" ? a.id : undefined;
  // Through a popup a step opened: only an action on a control of that popup goes on.
  const part = (v: string) => (inPopup ? popupPart(v) : v);
  if (inPopup && !id) return false;
  if (!id && a.do !== "okcode" && a.do !== "open") return false;
  if (id && !idOn(part(view), id)) {
    const full = await d.look({ compact: false }).catch(() => "");
    if (!idOn(part(full), id)) return false;
  }
  try {
    const j = await judge(session, a, true);
    return !("refused" in j) && !("unsettled" in j) && j.verdict.run && j.assessment.risk !== "commit";
  } catch {
    return false;
  }
}

/** Would the guard let `action` run on the screen as it is now, and judge it no write? A look-ahead: nothing is recorded. */
async function readsOn(ctx: BatchContext, session: string, action: NormalizedAction): Promise<boolean> {
  try {
    const j = await ctx.judge(session, action, true);
    return !("refused" in j) && !("unsettled" in j) && j.verdict.run && j.assessment.risk !== "commit";
  } catch {
    return false;
  }
}

/**
 * The warnings an Enter of a batch raised on its own screen, accepted with Enter as the agent would, one
 * turn each otherwise: each Enter is judged by the guard on the screen it acts on, as a typed one, and
 * recorded as an action of its own. It stops at anything else: a warning that was there before the
 * agent's Enter (Save may have raised it: its Enter would save), another screen or a popup, an error, the
 * same warning again, and an Enter the guard does not let run or judges a write. `view`: the screen after
 * the agent's Enter (compact). Returns the screen now and the warnings accepted; `landed`, when an accepted
 * Enter led to a transaction the agent may not work in (the server has left it, as after any action); `unread`, when
 * the screen could not be read after an Enter; `failed`, when the Enter itself failed: SAP may have it.
 */
async function acceptWarnings(ctx: BatchContext, d: Driver, session: string, before: ParsedScreen, view: string): Promise<{ view: string; accepted: string[]; landed?: string; unread?: { error: unknown }; failed?: { error: unknown; warning: string } }> {
  const { policy, recorder, judge, settled, runWithHistory, actAsJudged, tell, leave } = ctx;
  const accepted: string[] = [];
  if (before.status?.type === "W") return { view, accepted };
  // One more read than Enters: the screen can still change after its first read (Web GUI draws late), and an
  // Enter judged on one view is not sent on another (actAsJudged); it is judged again on the next.
  for (let k = 0; k <= MAX_WARNINGS + 1 && accepted.length < MAX_WARNINGS; k++) {
    if (k) {
      const read = await readAfter(() => settled(d));
      if ("error" in read) return { view, accepted, unread: read };
      view = read.view;
    }
    const now = parseScreen(view);
    const st = now.status;
    if (st?.type !== "W" || !samePlace(before, now) || accepted.includes(st.text)) break;
    const enter = normalizeAction({ do: "key", key: 0 });
    const j = await judge(session, enter, true).catch(() => undefined);
    if (!j || "refused" in j || ("unsettled" in j && j.unsettled) || !j.verdict.run || j.assessment.risk === "commit") break;
    const again = await readAfter(() => settled(d));
    if ("error" in again) return { view, accepted, unread: again };
    const judged = again.view;
    if (judged !== view) continue;
    const r = await runWithHistory(session, enter, () => recorder.act(d, enter, j.assessment.risk, () => actAsJudged(d, enter, judged))).catch((e: unknown) => (e instanceof NotRun ? ("again" as const) : { error: e }));
    if (r === "again") continue;
    if ("error" in r) return { view, accepted, failed: { error: r.error, warning: st.text } };
    tell(j.info, enter, "ran");
    accepted.push(st.text);
    let lost: unknown;
    const info = await d.refresh().catch((e: unknown) => {
      lost = e;
      return undefined;
    });
    const landed = info && sessionRefusal(policy, info);
    if (landed) {
      r.entry.outcome = { error: `${landed}. ${await leave(d, info.surface)}` };
      return { view, accepted, landed: r.entry.outcome.error };
    }
    const read = await readAfter(() => settled(d), lost);
    if ("error" in read) return { view, accepted, unread: read };
    view = read.view;
    r.entry.outcome = screenOf(view);
  }
  return { view, accepted };
}

/**
 * What a batch is refused for without a screen: a step that does not parse (thrown), a command or list the
 * policy refuses, a "/o". Checked before anything runs, also before newSession opens the session.
 */
export async function batchRefusal(ctx: BatchContext, ref: string | undefined, input: unknown, first = 1): Promise<string | undefined> {
  const { policy, refusedBefore } = ctx;
  const steps = parseBatch(input, first);
  const total = (Array.isArray(input) ? input.length : steps.length) + first - 1;
  for (const [i, s] of steps.entries()) {
    // A read step is no action: nothing to refuse, and it never reaches the guard.
    if (s.read) continue;
    const no =
      commandFieldRefusal(s.action) ??
      // A code alone ("UER1") is a transaction only on SAP Easy Access: SAP_ALLOW_TCODES judges it on its screen (SAP-211).
      unseenListRefusal(policy, s.action) ??
      (s.action.do === "okcode" && /^\/o\S/i.test(String(s.action.value)) ? `"${String(s.action.value)}" opens a new session: send it on its own, not in "actions"` : undefined);
    if (no) {
      void refusedBefore(ref, s.action, no).catch(() => {});
      return `Refused: action ${steps[i]?.n ?? i + first} of ${total}: ${no}\nNothing ran.`;
    }
  }
  return undefined;
}

/**
 * Several actions in one call (batch.ts). Each is judged by the guard when
 * its turn comes, on the screen as it is then, and recorded as its own
 * step. The batch holds the session for all of them: no other call runs
 * in between. It ends before the next action when one fails or is refused,
 * or SAP moved after it was judged, and when the screen is not what the agent could
 * foresee (`stopAfter`). The answer says what ran and why it ended, then
 * the screen once.
 *
 * `first` 0: the first entry is a step the server put before the agent's list (a top-level "okcode"): it is step 0, and
 * the agent's steps keep their numbers, in the answer's lines, its stop and its counts.
 */
export async function runBatch(ctx: BatchContext, ref: string | undefined, input: unknown, whole = false, call?: CallContext, first = 1): Promise<CallToolResult> {
  const { views, recorder, queue, policy, attach, part, judge, failedOn, current, laneOf, withTurn, withLogon, tell, runWithHistory, leave, settled, unsettledText, said, codeLine, data, asWritten, youWrote, actShown, fingerprint, actAsJudged, reportRows } = ctx;
  const token = call?._meta?.progressToken;
  const steps = parseBatch(input, first);
  const total = (Array.isArray(input) ? input.length : steps.length) + first - 1;
  /** Okcodes with no command, with only looks after them: not sent (batch.ts parseBatch). */
  const unsent = (steps.emptyOkcodes ?? []).map((n) => `${n}. okcode with no "value": nothing was sent`);
  if (!steps.length) return current(ref, unsent.length ? `${unsent.join("\n")}\nThis is the screen.` : total ? "No action to run: this is the screen." : 'No actions sent ("actions" is empty): this is the screen.');
  // What can be refused without a screen is refused before anything runs.
  const no = await batchRefusal(ctx, ref, input, first);
  if (no) return fail(no);
  const rest = (from: number) => (from > total ? "" : from === total ? ` Action ${total} did not run.` : ` Actions ${from} to ${total} did not run.`);
  const at = await laneOf(ref);
  return queue.run(at, `${total} actions`, async (turn): Promise<CallToolResult> => {
    const t0 = Date.now();
    /** When each step began (SAP_TIMINGS), by its number. */
    const began: [number, number][] = [];
    const lines: string[] = [...unsent];
    const codes: string[] = [];
    /** The number of the last step that ran (`first - 1`: none). */
    let ran = first - 1;
    /** An action sent the screen to SAP: the status bar is said, even unchanged (answers.ts withStatus). */
    let submitted = false;
    /**
     * The last step that ran was an action that sent the screen to SAP, led to another screen, was no write and whose
     * step is over: the list of the report it ran is read into the answer (act-engine.ts reportRows). Not after a read
     * step (the agent asked for what it wants), nor after a step that only typed (a scroll would send that input),
     * nor when the action's note says SAP may still be working on it (reads.ts mayGoOn).
     */
    let led = false;
    /** Why the batch ended early (`why`: one word for code); `error` when an action failed or was refused; `next` is the first action after the one it names. */
    let end: { why: string; text: string; error: boolean; next: number } | undefined;
    let note: string | undefined;
    let driver: Driver | undefined;
    let id: string | undefined;
    let before: ParsedScreen | undefined;
    /** The screen the agent saw when it sent the batch. */
    let start: ParsedScreen | undefined;
    /** The first action was judged on another screen than the agent last saw (changedSinceSeen): the answer whole once an action ran, after this line unless it is "". */
    let changed: string | undefined;
    let acted = false;
    /** The action after which the screen was last another one (unseenScreenStop). */
    let movedBy: number | undefined;
    let view: string | undefined;
    /** The screen could not be read after the last action: the answer has none, and an older one is not shown for it. */
    let blank = false;
    /**
     * A stop after an action that read steps come between: they run (a read changes nothing), and the batch
     * ends before the next action, as it would have right after the action.
     */
    let held: typeof end;
    /** Warnings an Enter of this batch accepted (acceptWarnings): a write after them waits until the agent has read them. */
    const warned: string[] = [];
    /** Errors SAP showed that the batch went on through, into input to the same screen: a write after them waits too. */
    const erred: string[] = [];
    /** The error SAP shows that the batch went on through: until an Enter sends the input, only typing into that screen runs. */
    let inError: string | undefined;
    /** Rows a scroll brought into view, and a table cell read back after a set: added to the step's line once the answer's screen is known. */
    const extras: { line: number; add: (shown: string) => string }[] = [];
    /** The batch's last action, when it is an f4 that opened a value help: its line, and the screen it ran on. The line says how to close a value help still open when the batch ends (valueHelpNote). */
    let help: { line: number; before: string } | undefined;
    /** The look steps that ran after an action, with the screen right after each: the answer's screen leaves out what they printed when it is that screen still (sinceLooks). */
    const looks: (LookStep & { view: string })[] = [];
    /** Where each table control began in the last view that showed it; the tables an action moved (not the agent's scroll or row), by that action (SAP-161). */
    const tops = new Map<string, TableTop>();
    const moved = new Map<string, { n: number; top: TableTop }>();
    const seenTops = (v: string) => {
      for (const [t, top] of tableTops(v)) tops.set(t, top);
    };
    /**
     * The first action's judgement took the screen read before the call (judge `recall`), and that read is not the
     * screen any more: the action is judged again, on a read of its own.
     */
    let noRecall = false;
    /** The read right before that action failed (JudgeAgain `failed`): said as a failure of its judgement, with no new read. */
    let unread: { error: unknown } | undefined;
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i] as BatchStep;
      const n = s.n;
      // Past the first MAX_BATCH entries: the rest is the agent's next call (M5, 2026-12-22: a list of 24 was refused whole).
      if (n > MAX_BATCH) {
        end ??= held ?? { why: "limit", text: `a call runs ${MAX_BATCH} actions at most; send ${n === total ? `action ${n}` : `actions ${n} to ${total}`} next`, error: false, next: total + 1 };
        break;
      }
      began.push([n, Date.now()]);
      const what = `action ${n} (${actionText(s.action)})`;
      // The client cancelled the call (the user pressed Esc): the actions after the one running end here.
      if (call?.signal.aborted) {
        end = { why: "cancelled", text: `the client cancelled the call before ${what}`, error: false, next: n };
        break;
      }
      if (s.read) {
        // A read: what sap_look with these arguments answers, on the screen after the step before it. Never judged:
        // it acts on nothing, and the verdicts of the actions around it are their own.
        const asked = `sap_look ${JSON.stringify(s.read)}`;
        led = false;
        try {
          const { driver: d, info } = await attach(id ?? at);
          driver ??= d;
          id ??= info.id;
          const r = await part(d, info.id, s.read);
          // No id and not one table: the hint ends "The screen:", and the screen is the answer's, at its end.
          const got = r.screen === undefined ? r.text : r.text.replace(/ The screen:$/, " The screen, or what changed on it, is at the end of this answer.");
          lines.push(`--- ${n}. ${asked}\n${got}\n---`);
          ran = n;
          const look: LookStep = { n, read: s.read, text: got };
          // A read may scroll a table or load rows: what follows is checked against the screen it left. A read
          // that changed more (a popup, another screen, a status) ends the batch before the next action.
          if (before) {
            view = await settled(d);
            seenTops(view);
            const now = parseScreen(view);
            const changed = readChanged(before, now);
            const next = steps.slice(i + 1).find((x) => !x.read);
            looks.push({ ...look, view });
            if (!changed) before = now;
            else if (next) held ??= { why: changed.why, text: `after step ${n} (${asked}), ${changed.text}`, error: false, next: next.n };
          }
        } catch (e) {
          const why = withLogon(messageOf(e));
          lines.push(`${n}. ${asked} could not read: ${why}`);
          // The actions after it were written for what it would have shown: they do not run, nor the reads before them.
          if (steps.slice(i + 1).some((x) => !x.read)) {
            // A stop held from the action before it stays the reason: the read most often fails because of it.
            const failed = `step ${n} (${asked}) could not read: ${why}`;
            end = held ? { ...held, text: `${held.text}; ${failed}` } : { why: "read", text: failed, error: false, next: n + 1 };
            break;
          }
        }
        continue;
      }
      if (held) {
        end = held;
        break;
      }
      if (inError !== undefined && !TYPES_IN.has(s.action.do) && !isEnter(s.action)) {
        end = { why: "status", text: `${what} did not run: SAP shows "E: ${inError}" and it does more than type into that screen. Read the screen below, then send it again`, error: false, next: n };
        break;
      }
      // A row of a table an action of this batch moved, out of view now: the agent named it before it saw the table move.
      const away = before ? movedRow(s.action, before.text, moved) : undefined;
      if (away) {
        end = { why: "moved", text: `${what} did not run: ${away}`, error: false, next: n };
        break;
      }
      let j: Awaited<ReturnType<typeof judge>>;
      try {
        // The session the first action ran on is the session of all of them. Each action is judged on the screen it
        // acts on: the first once SAP is done with a step sent before the batch (`settle`), the others on the screen
        // read after the action before them (`settled` below). The first may be judged on the read before the call
        // (`recall`): it then runs only if the read right before it finds that very screen (actAsJudged).
        if (unread) throw unread.error;
        j = await judge(id ?? at, s.action, false, undefined, !before, !before && !noRecall);
      } catch (e) {
        // A list asked for (an open by words several apps' titles have) first, with steps after it: a stop, so the
        // answer says they did not run (review of #325), on the screen of the session. A look after it is such a step
        // too, though it is none of `steps` (0.9.0 check, hunt check 38: [open "credit", look] answered the list with
        // no word that nothing ran): the answer is no error, so only "Ran 0 of 2" says the look did not run.
        const listed = e instanceof AppsListed;
        if (i === 0 && listed && total > n) {
          end = { why: "listed", text: `${what} ran nothing: ${messageOf(e)}`, error: false, next: n + 1 };
          try {
            const { driver: d, info } = await attach(at);
            driver = d;
            id = info.id;
          } catch {
            /* the answer without the screen */
          }
          break;
        }
        // No session, or an id that names nothing here: with nothing run yet, the answer is the one of a single action.
        if (i === 0) return withTurn(await failedOn(at, e), turn);
        const unseen = unseenScreenStop(messageOf(e), n, ran >= first, start, before, movedBy);
        // A list asked for (an open by words several apps' titles have): the batch stops there, with no error.
        end = unseen ?? (listed ? { why: "listed", text: `${what} ran nothing: ${messageOf(e)}`, error: false, next: n + 1 } : { why: "failed", text: `${what} could not run: ${messageOf(e)}`, error: true, next: n + 1 });
        view = undefined;
        break;
      }
      driver = j.driver;
      id = j.info.id;
      if ("unsettled" in j && j.unsettled) {
        end = { why: j.unsettled.why, text: `${what} did not run: ${unsettledText(j.unsettled.why, "it", "send the actions")}`, error: false, next: n };
        view = j.unsettled.screen;
        break;
      }
      // The screen the first action is judged on: shown in the answer when it does not run.
      if (j.screen !== undefined) view = j.screen;
      if ("refused" in j) {
        refusedOn(j.driver, s.action, String(j.refused));
        end = { why: "refused", text: `${what} was refused: ${j.refused}`, error: true, next: n + 1 };
        break;
      }
      if (!j.verdict.run) {
        tell(j.info, s.action, "refused", undefined, j.assessment.risk);
        refusedOn(j.driver, s.action, j.verdict.refused, j.assessment.risk);
        end = { why: "refused", text: `${what} was refused: ${j.verdict.refused}`, error: true, next: n + 1 };
        break;
      }
      const recalled = j.recalled;
      /** Nothing is said or sent on a read from before the call that is not the screen: this action again, judged on a new read. */
      const again = () => {
        noRecall = true;
        began.pop();
        before = undefined;
        start = undefined;
        changed = undefined;
        view = undefined;
        tops.clear();
        i--;
      };
      // The first action: the screen it was judged on (judge reads it with `settle`) is the one the batch begins on.
      before ??= parseScreen(j.screen ?? (await settled(driver)));
      // The screen the agent saw when it sent the batch: the one it was last shown, else the one the batch began on.
      if (!start) {
        const seen = views.last(id);
        start = seen === undefined ? before : parseScreen(seen);
        changed = changedSinceSeen(views.lastComplete(id), before, "the batch began", views.leftBy(id));
        seenTops(start.text);
        seenTops(before.text);
      }
      const elsewhere = s.unseen ? undefined : placeMoved(views.lastComplete(id), before.text, asJudged(j.action, j.assessment).id);
      if (elsewhere && recalled) {
        again();
        continue;
      }
      if (elsewhere) {
        end = { why: "unseen", text: `${what} did not run: ${elsewhere}`, error: false, next: n };
        break;
      }
      const blind =
        j.assessment.risk === "commit"
          ? (unseenWrite(s, start, before) ??
            (warned.length ? `it may write, and SAP warned in this batch (${warned.map((w) => `"${w}"`).join(", ")}; Enter accepted it). Read the screen below, then send it again` : undefined) ??
            (erred.length ? `it may write, and SAP showed an error in this batch (${erred.map((w) => `"E: ${w}"`).join(", ")}). Read the screen below, then send it again` : undefined))
          : undefined;
      if (blind && recalled) {
        again();
        continue;
      }
      if (blind) {
        end = { why: "unseen", text: `${what} did not run: ${blind}`, error: false, next: n };
        break;
      }
      let recorded: Awaited<ReturnType<typeof runWithHistory>> | undefined;
      // An id written nearly right: the act goes to the control the guard judged (asJudged).
      let acting = asJudged(j.action, j.assessment);
      const label = labelOn(view ?? views.lastComplete(j.info.id), acting.id);
      const actOnce = async (d: Driver, a: NormalizedAction, risk: string, judged: string, named?: boolean, read?: Recalled) => {
        const asSaid = asWritten(a, s.action.id, named);
        return runWithHistory(d.info.id, asSaid, () => recorder.act(d, a, risk, () => actAsJudged(d, a, judged, read), asSaid.id));
      };
      try {
        recorded = await actOnce(driver, acting, j.assessment.risk, before.text, j.assessment.named, recalled);
      } catch (e) {
        if (e instanceof JudgeAgain && recalled) {
          if (e.failed !== undefined) unread = { error: e.failed };
          again();
          continue;
        }
        // SAP's message page where an open's object was asked for, and nothing after it in the call: its line says so,
        // with no error (act-engine.ts failedOn: as for one action). With a step after it, a failure that stops the batch.
        if (e instanceof ObjectNotShown && n === total) {
          lines.push(`${n}. ${messageOf(e)}`);
          ran = n;
          acted = true;
          view = undefined;
          break;
        }
        if (!(e instanceof NotRun)) {
          end = unseenScreenStop(messageOf(e), n, ran >= first, start, before, movedBy) ?? { why: "failed", text: `${what} failed: ${withLogon(messageOf(e))}`, error: true, next: n + 1 };
          view = undefined;
          break;
        }
        // The page changed between the judgement and the act, on the same screen (Fiori redraws an object page after
        // a field is typed: 18 batches stopped so in the 0.7.0 release check). An action that types or moves on a
        // control by its id is judged again on the screen as it is now, and runs when that judgement is the same
        // and it may not write; anything else stops as before. It still acts only on the view it was judged on.
        // Same screen means no other popup and no new status bar either (readChanged), on the view the act read and on
        // the one judged again: an error or warning SAP shows late is read by the agent, not typed past. A look-ahead
        // judgement: a refusal here is not the agent's, so it does not shorten the next one (writeRefused).
        let stopped: NotRun = e;
        if (e.why === "screen" && REJUDGED.has(acting.do) && j.assessment.risk !== "commit" && !readChanged(before, parseScreen(e.view))) {
          try {
            const again = await judge(id, s.action, true, undefined, true);
            if (
              "verdict" in again &&
              again.verdict?.run &&
              again.assessment &&
              again.assessment.risk === j.assessment.risk &&
              again.screen !== undefined &&
              !readChanged(before, parseScreen(again.screen))
            ) {
              const a2 = asJudged(again.action, again.assessment);
              recorded = await actOnce(again.driver, a2, again.assessment.risk, again.screen, again.assessment.named);
              acting = a2;
              before = parseScreen(again.screen);
            }
          } catch (e2) {
            if (e2 instanceof NotRun) stopped = e2;
            else {
              end = { why: "failed", text: `${what} failed: ${withLogon(messageOf(e2))}`, error: true, next: n + 1 };
              view = undefined;
              break;
            }
          }
        }
        if (!recorded) {
          end = { why: stopped.why, text: `${what} did not run: ${stopped.message}`, error: false, next: n };
          view = stopped.view;
          break;
        }
      }
      ran = n;
      acted = true;
      help = undefined;
      if (isEnter(acting)) inError = undefined;
      tell(j.info, acting, "ran", label);
      if (token !== undefined)
        await call?.sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: i + 1, total: steps.length, message: masker().text(`action ${n} (${actionText(masker().action(s.action))}) done`) } }).catch(() => {});
      lines.push(`${n}. ${youWrote(trimNote(shortNote(recorded.note), s.action.id, j.info.surface === "fiori"), acting.id, s.action.id, j.assessment.named)}${s.note ? ` ${s.note}` : setAsOkcode(acting)}`);
      codes.push(codeOf(asWritten(acting, s.action.id, j.assessment.named)));
      // The action closed the session's own window (the ABAP Debugger's Exit): its answer says what now; nothing to
      // read, not even the header (a read that still reached the closing window would forget the Exit).
      const gone = driver.closed?.();
      if (gone) {
        end = { why: "closed", text: `after action ${n}, ${gone.replace(/^This/, "this")}`, error: false, next: n + 1 };
        view = undefined;
        break;
      }
      // A menu entry, a favourite or a tree node can open a transaction no okcode named.
      let lost: unknown;
      const info = await driver.refresh().catch((e: unknown) => {
        lost = e;
        return undefined;
      });
      const landed = info && sessionRefusal(policy, info);
      if (landed) {
        recorded.entry.outcome = { error: `${landed}. ${await leave(driver, info.surface)}` };
        end = { why: "transaction", text: `action ${n} led to a transaction the agent may not work in: ${recorded.entry.outcome.error}`, error: true, next: n + 1 };
        view = undefined;
        break;
      }
      const d = driver;
      const read = await readAfter(() => settled(d), lost);
      const mayWrite = j.assessment.risk === "commit" || j.assessment.changesDraft === true;
      if ("error" in read) {
        // It ran, and what SAP answered is not known: said so, and nothing more is sent (or read: `blank`).
        end = { why: "unread", text: `after action ${n}: ${unreadAfter(read.error, mayWrite)}`, error: false, next: n + 1 };
        blank = true;
        break;
      }
      view = read.view;
      recorded.entry.outcome = screenOf(view);
      if (j.assessment.risk === "commit") {
        // A write ran (judged so, as it was acted): its line keeps SAP's message from right after it, and the batch ends
        // here, before any later step (no warning accepted, no error typed past). Live (FB50, release check 0.7.1): the
        // posting came back to the same empty screen, the batch's Enter replaced "Document … was posted" with "E: Enter
        // valid date", and the agent, seeing no posting, posted again.
        // SAP still working, or its answer lost: whether it saved is not known, and the screen is not its answer.
        const unsure = stillWorking(view) ? ("busy" as const) : lostAnswer(view) ? ("lost" as const) : undefined;
        if (unsure) {
          const how = unsure === "busy" ? "SAP is still working on it" : "SAP's answer to it was lost on the connection";
          lines[lines.length - 1] += ` (${how})`;
          if (steps[i + 1]) {
            end = { why: unsure, text: `after action ${n}: it may write, and ${how}, so whether it saved is not known. Look at the screen again (sap_look) before you send anything`, error: false, next: n + 1 };
            break;
          }
        } else {
          const after = parseScreen(view);
          const shown = shownAfter(before, after);
          const msg = shown ?? "SAP showed no message";
          // A write only because nothing says the control is safe (a dialog's OK, "Add Row", a toggle), SAP showed
          // nothing after it and it stayed on its screen: the batch goes on (SAP-90: 18 of 21 Fiori write stops of the
          // 0.7.1 check were such). Save, Post, Ctrl+S and every write named by its words, id or handler still stop,
          // whatever SAP shows; so does one that moved to another screen, even one its `expect` names.
          const goOn = !shown && merelyUnknown(j.assessment) && samePlace(before, after);
          lines[lines.length - 1] += ` (${msg}${goOn && steps[i + 1] ? ", so the batch went on" : ""})`;
          if (steps[i + 1] && !goOn) {
            end = { why: "write", text: `after action ${n}: it may write (${msg}), and a batch stops after a write. Read SAP's message and the screen first; send the write again only if SAP says nothing was saved`, error: false, next: n + 1 };
            break;
          }
        }
      }
      // After a write, not even a warning is accepted: its Enter could carry that write further.
      if (isEnter(acting) && !s.expect?.status && j.assessment.risk !== "commit") {
        const w = await acceptWarnings(ctx, driver, id, before, view);
        if (w.landed) {
          const warnings = w.accepted.map((x) => `"W: ${x}"`).join(", then ");
          end = { why: "transaction", text: `action ${n} led to a transaction the agent may not work in, after Enter accepted SAP's warning ${warnings}: ${w.landed}`, error: true, next: n + 1 };
          view = undefined;
          break;
        }
        const accepted = w.accepted.length ? `, whose warning ${w.accepted.map((x) => `"W: ${x}"`).join(", then ")} Enter accepted` : "";
        if (w.unread) {
          end = { why: "unread", text: `after action ${n}${accepted}: ${unreadAfter(w.unread.error, mayWrite)}`, error: false, next: n + 1 };
          blank = true;
          break;
        }
        if (w.failed) {
          // The server's own Enter, not the agent's action: whether SAP has it is not known, and the screen from before it is not shown.
          end = { why: "failed", text: `after action ${n}${accepted}: Enter to accept SAP's warning "W: ${w.failed.warning}" failed (${reasonOf(w.failed.error)}); it may have reached SAP. Look at the screen (sap_look) before you send anything`, error: true, next: n + 1 };
          blank = true;
          break;
        }
        if (w.accepted.length) {
          view = w.view;
          warned.push(...w.accepted);
          lines[lines.length - 1] += ` (SAP warned ${w.accepted.map((x) => `"W: ${x}"`).join(", then ")}: Enter accepted ${w.accepted.length === 1 ? "it" : "each"})`;
        }
      }
      const after = parseScreen(view);
      // SAP's own message after a step rated no write: on its line when more steps follow, so that no later message hides
      // it; one that says SAP saved stops the batch as a write does. SAP-256 (0.9.0 final check, FIN-01 SAP GUI): the
      // Enter that acknowledged a Save's warning posted, the next step's "E: Enter valid date" replaced "S: Document … was
      // posted", and the agent posted again.
      const own = j.assessment.risk !== "commit" ? newMessage(before.status, after.status) : undefined;
      const saved = own && savedMessage(before.status, own);
      if (own && steps[i + 1] && !lines[lines.length - 1]?.includes(own.text)) lines[lines.length - 1] += ` (SAP said "${statusText(own)}")`;
      if (saved && steps[i + 1]) {
        end = { why: "write", text: `after action ${n}: SAP says it saved ("${statusText(saved)}"), and a batch stops after a write. Read SAP's message and the screen first; send the write again only if SAP says nothing was saved`, error: false, next: n + 1 };
        break;
      }
      led = !saved && j.assessment.risk !== "commit" && submits(acting, driver.stayedInPage?.() === true) && !mayGoOn(recorded.note) && !samePlace(before, after);
      // A table this action moved and the agent did not (SAP's Position, an Enter): where it begins now, on the step's
      // line, as later steps that name its rows are checked against it (movedRow).
      for (const [t, top] of tableTops(view)) {
        const prev = tops.get(t);
        const own = typeof acting.id === "string" && (acting.do === "scroll" || acting.row !== undefined) && (tableKey(acting.id) === t || (before !== undefined && rowTable(acting.id, before.text) === t));
        if (own) moved.delete(t);
        else if (prev ? prev.first !== top.first : top.first > 0) {
          moved.set(t, { n, top });
          lines[lines.length - 1] += ` (${t} now starts at row ${top.first}${top.row ? `: ${top.row}` : ""})`;
        }
        tops.set(t, top);
      }
      // The next action, past any read steps: reads do not count as what follows (they act on nothing).
      const next = steps.slice(i + 1).find((x) => !x.read);
      // A tab SAP did not open, what a popup an okcode raised says: on the step's line. Steps meant for that tab wait.
      const tabMiss = tabReadBack(acting, view);
      const said = tabMiss || okcodePopup(acting, before.text, view) || startScreenNote(acting, before.text, view);
      if (said) lines[lines.length - 1] += ` (${said})`;
      // A step that sent the screen to SAP: the answer says the status bar, also a message the same as before.
      if (submits(acting, driver.stayedInPage?.() === true)) submitted = true;
      const stop = stopAfter(acting, before, after, s.expect, driver.stayedInPage?.() === true) ?? (tabMiss && next ? { why: "tab" as const, text: tabMiss } : undefined);
      const readsNext = !!steps[i + 1]?.read;
      const seenView = view;
      if (acting.do === "scroll") extras.push({ line: lines.length - 1, add: (shown) => scrollAddition(shortNote(recorded.note), seenView, shown) });
      else if (acting.do === "set") extras.push({ line: lines.length - 1, add: (shown) => cellReadBack(acting, seenView, shown) });
      // An f4 that opened a value help: its line says how to close it, when the batch ends with it still in front.
      else if (acting.do === "f4" && valueHelpNote(acting, before.text, view)) help = { line: lines.length - 1, before: before.text };
      if (stop && next) {
        // Another screen the agent expected (Enter on an initial screen, Back, a popup answered): the next action shows where it means to be.
        if ((stop.why === "screen" || stop.why === "popup") && (await goesOnAfter(ctx, driver, id, next, view, stop.why === "popup"))) {
          lines[lines.length - 1] += ` (${stop.text})`;
        } else if (stop.why === "status" && after.status?.type === "E" && (isEnter(acting) || TYPES_IN.has(acting.do)) && !s.expect && TYPES_IN.has(next.action.do) && !next.expect && samePlace(before, after)) {
          // An error after an Enter or a field typed, on the same screen, and the agent's next actions type into it: SAP asks for input ("Enter Purchasing
          // Org", "Check tax classification; maintenance is incomplete"), and the batch was written to give it. Before,
          // each such error ended the batch, and the agent sent the rest one step per turn (XD01 tax rows: 8 turns).
          // Each action is still judged on its own; a field SAP closed fails the set; a write later in the batch waits.
          erred.push(after.status.text);
          inError = after.status.text;
          lines[lines.length - 1] += ` (SAP said "E: ${after.status.text}"; the actions after it type into this screen, so the batch went on)`;
        } else if (stop.why === "status" && after.status && leavesAfterClose(before, after, next.action)) {
          // SAP's answer to a popup closed, and the next action leaves the transaction: nothing there to correct. A write
          // later in the batch still waits (erred).
          erred.push(after.status.text);
          lines[lines.length - 1] += ` (SAP said "E: ${after.status.text}"; the next action leaves this transaction, so the batch went on)`;
        } else {
          // A key names no control to check on the new screen (goesOnAfter): the stop says how to go on (M5, 2026-12-22:
          // 13 such stops, each a turn), when the guard would let the key run there and it may not write. The key and the
          // steps after it, sent now, are judged on the screen the answer shows; the actions that ran are not named, as
          // sent again they would act on this screen (review of #321: an Execute sent again was a Post on the list). With
          // the "expect" in a later batch the key is still judged when its turn comes; a write there waits for "unseen".
          const key = stop.why === "screen" && next.action.do === "key" && typeof next.action.id !== "string" && (await readsOn(ctx, id, next.action));
          const text = `after action ${n}, ${stop.text}${key ? `; a key is sent only to the screen it was written for: send it now, from action ${next.n} (in a later batch, "expect":{"screen":"*"} on the action before such a key lets it go on)` : ""}`;
          // The reads right after it still run, on the screen as it is now (a read of an id that is not on it fails as sap_look would).
          if (readsNext && stop.why !== "busy" && stop.why !== "lost") held = { why: stop.why, text, error: false, next: next.n };
          else {
            end = { why: stop.why, text, error: false, next: n + 1 };
            break;
          }
        }
      }
      // Nothing follows the last action: only what it said it expects is worth a line.
      if (stop?.why === "expect" && !next) note = `Action ${n}: ${stop.text}.`;
      if (s.show && next) lines.push(`--- the screen after action ${n}\n${views.present(id, view, whole)}\n---`);
      if (!samePlace(before, after)) movedBy = n;
      before = after;
    }
    // All ran: the actions run (a look is none), and the Enters left out after an okcode.
    const skipped = steps.filter((s) => s.note).length;
    /** Step 0 (the server's okcode) ran: the head names it, and counts the agent's steps. */
    const lead = steps[0]?.n === 0 && ran >= 0 ? `the ${steps[0].action.do} and ` : "";
    const count = steps.length - (steps[0]?.n === 0 ? 1 : 0);
    const head = end
      ? `Ran ${lead}${Math.max(ran, 0)} of ${total} actions. Stopped: ${end.text.replace(/[.\s]+$/, "")}.${rest(end.next)}`
      : `Ran ${lead}${count} action${count === 1 ? "" : "s"}${skipped ? `; ${skipped} Enter skipped` : ""}.`;
    const stopped = end ? { why: end.why, text: end.text } : undefined;
    const answering = Date.now();
    // Counted from a view SAP had left before the batch began, the answer would mix those changes with the batch's: whole (SAP-258).
    const away = acted ? changed : undefined;
    let screen = "";
    let seen: string | undefined;
    if (blank && id) actShown.delete(id);
    if (driver && id && !blank && !driver.closed?.()) {
      try {
        const first = view ?? (await settled(driver));
        seen = first;
        // Printed by look steps on this very screen: not again (after-look.ts). Not with full: the agent asked for the screen whole.
        const present = (x: string) => withStatus(sinceLooks(views.acted(id, x, whole || away !== undefined), whole ? [] : looks.filter((l) => l.view === x)), x, submitted);
        // Every action ran, and the last one ran a report: its list whole, in place of the rows on show. `v`: the screen
        // the answer is of, another one when that read failed and left the list scrolled.
        const { shown, view: v, note: unread } = await reportRows(driver, first, led && !end && view !== undefined, present);
        seen = v;
        actShown.set(id, fingerprint(v));
        const top = statusTop(shown, v);
        screen = `${top ? `\n${top}` : ""}${unread ? `\n${unread}` : ""}\n\n${shown}`;
        for (const x of extras) {
          const add = x.add(shown);
          if (add && lines[x.line] !== undefined) lines[x.line] += add.includes("\n") ? `\n${add}` : ` (${add})`;
        }
        // The value help the last action, an f4, left in front of the answer's screen: how to close it, on that line.
        const open = help && valueHelpNote({ do: "f4" }, help.before, v);
        if (help && open && lines[help.line] !== undefined) lines[help.line] += ` (${open})`;
      } catch (e) {
        screen = `\n\n(the screen could not be read: ${messageOf(e).split("\n")[0]})`;
      }
    }
    const timing = ctx.timings ? batchTiming(t0, began, answering, driver?.timing?.(t0)) : undefined;
    const body = [head, ...(away ? [away] : []), ...(note ? [note] : []), ...lines, ...(timing ? [timing] : []), ...(codeLine() && codes.length ? [`code:\n${codes.join("\n")}`] : [])].join("\n");
    const out = data((): ActOutput => ({ ran: Math.max(ran, 0), total, ...(stopped ? { stopped } : {}), ...(seen !== undefined ? screenOf(seen) : { screen: {} }) }));
    const all = driver && id && seen !== undefined ? await said(driver, id, seen, `${body}${screen}`) : `${body}${screen}`;
    return withTurn(withData(end?.error ? fail(all) : text(all), out), turn);
  });
}

/**
 * Where the time of a batch went (SAP_TIMINGS=on): each step from its start to the next one's (its judgement, act and
 * the read after it), the answer's read, and the driver's phases over the whole call when it times them (Fiori).
 */
export function batchTiming(t0: number, began: [number, number][], answering: number, driver: string | undefined): string {
  const total = Date.now() - t0;
  const steps = began.map(([n, at], i) => `step ${n} ${(began[i + 1]?.[1] ?? answering) - at}`);
  return `(timing: ${total} ms in the server: ${[...steps, `answer ${Date.now() - answering}`].join(", ")}${driver ? `; the actions ${driver}` : ""})`;
}
