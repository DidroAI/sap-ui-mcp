/**
 * One action on a session: judged (the guard decides), run, and its answer written.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { namedToolbarButton } from "../view/toolbars.js";
import { namedTree } from "../view/trees.js";
import { actionText, homeOkcode, normalizeAction, type NormalizedAction, setAsOkcode, opensWdaInWebgui } from "../guard/action.js";
import { changedSinceSeen, JudgeAgain, lostAnswer, NotRun, samePlace, shortNote, sinceJudged, trimNote, placeMoved, staleWrite } from "../act/batch.js";
import { type Judged } from "./batch-runner.js";
import { fail, labelOn, readAfter, statusTop, submits, text, unreadAfter, withStatus } from "./answers.js";
import { asJudged, commandFieldRefusal, decide, policyOn, sessionRefusal, stayRefusal, userSees } from "../guard/guard.js";
import { cellReadBack, mayGoOn, okcodePopup, scrollAddition, startScreenNote, tabReadBack, valueHelpNote } from "../core/reads.js";
import { listOnShow, reportRead, withReportRows } from "../view/report-rows.js";
import { ActionError, AppsListed, type Assessment, type Driver, messageOf, NotAsRecalled, ObjectNotShown, type Recalled, type SessionInfo } from "../core/types.js";
import { parseScreen, savedMessage, stillWorking } from "../view/screen.js";
import { refusedOn } from "../act/ledger.js";
import { codeOf } from "../view/code.js";
import { namesSid } from "../core/webdynpro-ids.js";
import { type ActOutput, screenOf, withData } from "./structured.js";
import { WDA_WAY_OUT, withNextStep } from "./texts.js";
import type { ServerState } from "./server-state.js";
import type { SessionOpener } from "./open-session.js";

export function actEngine(shared: ServerState, opener: SessionOpener) {
  const {
    policy, reportShown, views, runWithHistory, recorder, codeLine, data, actShown, fingerprint, said, ranOn, attach, writeRefused, headless, withLogon,
    refusedBefore, laneOf, queue, withTurn, tell, busyWaitMs, pollMs,
  } = shared;
  const { openSession, sameWebGuiLogon, changedTab } = opener;
  /**
   * Where the time of an action went, when asked for (SAP_TIMINGS=on, or "timing":true in the action):
   * a line after the note. `marks` are the times the phases ended, from the start of the call.
   */
  const timingsOn = /^(on|true|1)$/i.test(process.env.SAP_TIMINGS ?? "");
  function timed(note: string, d: Driver, wanted: boolean, t0: number, phases: [string, number][]): string {
    if (!wanted) return note;
    const total = Date.now() - t0;
    const driver = d.timing?.(t0);
    return `${note}\n(timing: ${total} ms in the server: ${phases.map(([k, v]) => `${k} ${v}`).join(", ")}${driver ? `; the action ${driver}` : ""})`;
  }

  /** Leaves a transaction the agent may not work in, and says how that went. A Web Dynpro tab has no /n: the agent opens another app. A Fiori tab has none either: the launchpad's home. */
  async function leave(d: Driver, surface?: string): Promise<string> {
    if (surface === "webdynpro") return `A Web Dynpro tab has no /n: ${WDA_WAY_OUT}`;
    if (surface === "fiori") {
      try {
        await d.act(normalizeAction({ do: "open", app: "#Shell-home" }));
      } catch (e) {
        return `The server could not open the launchpad home (${(e as Error).message.split("\n")[0]}): leave the app before doing anything else.`;
      }
      // The app may keep the tab (its data-loss or keep-draft question), where the guard lets the agent do nothing but leave.
      const after = await d.refresh().catch(() => undefined);
      if (!after || sessionRefusal(policy, after)) return "The server could not leave it: the app stayed open, maybe asking whether to lose its input. Stop and ask the user to leave it.";
      return "The server opened the launchpad home (#Shell-home).";
    }
    try {
      await d.act(normalizeAction({ do: "okcode", value: "/n" }));
      return "The server left it with /n; input that was not saved there is gone.";
    } catch (e) {
      return `The server could not leave it with /n (${messageOf(e).split("\n")[0]}): leave it before doing anything else.`;
    }
  }

  /**
   * A Web Dynpro handle the agent wrote for the stable id the act ran with (the judge gives the id whole): what the
   * agent wrote is right, and it is what the code line and the note keep.
   */
  const handleOfActed = (acted: unknown, wrote: unknown, named = false): boolean =>
    typeof acted === "string" && typeof wrote === "string" && acted !== wrote && (named || (!acted.startsWith("wnd[") && namesSid(acted, wrote)));
  /** The action as the agent's code repeats it: with the handle it wrote (Web Dynpro, Fiori: `named`), not the id whole. */
  const asWritten = (acted: NormalizedAction, wrote: unknown, named = false): NormalizedAction => (handleOfActed(acted.id, wrote, named) ? ({ ...acted, id: wrote as string } as NormalizedAction) : acted);
  /** The note of an act on an id written nearly right says what it was read as: "set txtX (you wrote ctxtX)". */
  const youWrote = (note: string, acted: unknown, wrote: unknown, named = false): string => {
    if (wrote === undefined || acted === wrote || handleOfActed(acted, wrote, named)) return note;
    const nl = note.indexOf("\n");
    const line = ` (you wrote ${String(wrote)})`;
    return nl < 0 ? `${note}${line}` : `${note.slice(0, nl)}${line}${note.slice(nl)}`;
  };

  /**
   * An action's answer for the screen `v`, with every row of the report's list the action led to
   * (view/report-rows.ts): the read sap_look makes, made here, so that the agent does not spend its next turn on it.
   * `present` writes the answer's screen from a view and counts that view as given (views.acted).
   * `led`: the call's last action ran, sent the screen to SAP, led to another screen, was no write, and its step is
   * over. After a write the server sends SAP nothing on its own, after input not yet sent no scroll (a request to
   * SAP) is made, and a screen SAP may still be working on is left alone.
   * A list is read into an answer once: the same lines on show again (Back from a line's document) stay as the
   * screen has them.
   *
   * A read whose rows do not go into the answer (it failed, it holds no row, it is too long: REPORT_CHARS) may have
   * left the list scrolled: it puts the list back only at its end. So the screen is read again, and when it is not
   * `v` any more the answer is that screen (`view`), with `note` saying why: the rows an answer names are the rows
   * "row" in the next action takes (SAP GUI counts them on the screen). Review of #342: a read that timed out at
   * its third scroll left the answer naming rows of the list's top, and "row" 4 was the line 13 further down.
   */
  async function reportRows(d: Driver, v: string, led: boolean, present: (view: string) => string): Promise<{ shown: string; view: string; note?: string }> {
    const shown = present(v);
    const r = led ? reportRead(shown) : undefined;
    if (!r) return { shown, view: v };
    const session = d.info.id;
    const onShow = listOnShow(shown, r.id);
    if (reportShown.get(session) === onShow) return { shown, view: v };
    // Read once, also when its rows do not go into the answer.
    reportShown.set(session, onShow);
    // What the line above the screen says when that screen is no longer `v`: the read failed, or its rows did not go in.
    let unread = `(The server's read of all rows of the list ${r.id} is not in this answer.`;
    try {
      const merged = withReportRows(shown, r.id, await d.look({ compact: true, id: r.id, rows: { from: r.from, to: r.to } }));
      if (merged) return { shown: merged, view: v };
    } catch (e) {
      unread = `(The server's read of all rows of the list ${r.id} did not finish: ${messageOf(e).split("\n")[0]?.replace(/[.\s]+$/, "") ?? ""}.`;
    }
    let now: string;
    try {
      now = await d.look({ compact: true, fresh: true });
    } catch (e) {
      // Nothing says where the list stands now: no row is named, and the agent looks before it acts.
      views.withdraw(session);
      return { shown: `(the screen could not be read: ${messageOf(e).split("\n")[0]})`, view: v, note: `${unread} The list may be scrolled now: look at the screen (sap_look) before you act on a row.)` };
    }
    if (now === v) return { shown, view: v };
    views.withdraw(session);
    return { shown: present(now), view: now, note: `${unread} The screen below was read after it and is as it is now: act on the rows it shows.)` };
  }

  /**
   * Acts, once the screen is read again without waiting and is still the view the action was judged on (`judged`, the
   * compact view; batch.ts `sinceJudged`): the recorder's read before it waits for SAP, and SAP may move on in that time.
   */
  async function actAsJudged(d: Driver, action: NormalizedAction, judged: string, recalled?: Recalled): Promise<string> {
    // Read whole, never a read before it (LookOptions.fresh): a tick or a button changed since the judge's read refuses.
    if (!recalled) {
      const now = await d.look({ compact: true, fresh: true });
      const moved = sinceJudged(judged, now);
      if (moved) throw new NotRun(moved.why, moved.text, now);
      return d.act(action);
    }
    // Judged on a read from before this call (Driver.recall): the screen read now must be that read, control for
    // control (the driver compares the reads, also the focus, which no view says), and its view the one judged. A
    // screen that is not sends nothing, and the action is judged again on a read of its own; one that cannot be read
    // fails as the judge's own read would.
    const now = await d.look({ compact: true, fresh: true, recalled }).catch((e: unknown) => {
      throw new JudgeAgain(e instanceof NotAsRecalled ? undefined : e);
    });
    if (sinceJudged(judged, now)) throw new JudgeAgain();
    return d.act(action);
  }

  /** Runs an action that passed the guard on the screen `judged` (the compact view), then checks where it led. */
  async function perform(d: Driver, action: NormalizedAction, judged: string, whole = false, risk?: string, clock?: { t0: number; judged: number; wanted: boolean }, expectedLogon?: SessionInfo, wrote?: unknown, named = false, recalled?: Recalled, agent?: string, draft = false): Promise<CallToolResult> {
    const session = d.info.id;
    const a0 = Date.now();
    // "/oVA03" opens the transaction in a new session (SAP GUI: a window; Web GUI: a browser window): follow it there.
    const opens = action.do === "okcode" && typeof action.value === "string" && /^\/o\S/i.test(action.value) && (d.info.surface === "sapgui" || d.info.surface === "webgui");
    // It is sent with no check of the screen right before it: never on a read from before the call.
    if (opens && recalled) throw new JudgeAgain();
    if (opens) return openSession(d, action, risk, agent);
    // While a recording is on, an action that works becomes a step of it.
    const execute = async () => {
      if (expectedLogon && !sameWebGuiLogon(expectedLogon, await d.refresh())) throw new ActionError(changedTab);
      return actAsJudged(d, action, judged, recalled);
    };
    // History and recording keep the handle the agent wrote; the act runs on the whole id the guard judged.
    const asSaid = asWritten(action, wrote, named);
    const { note, entry } = await runWithHistory(session, asSaid, () => recorder.act(d, action, risk, execute, asSaid.id));
    const done = `${youWrote(trimNote(shortNote(note), wrote, d.info.surface === "fiori"), action.id, wrote, named)}${setAsOkcode(action)}`;
    const acted = Date.now();
    // The line that repeats this action in a script: last in the note block. Kept for a draft test when the action ran where it should.
    const line = codeLine() ? `\ncode: ${codeOf(asWritten(action, wrote, named))}` : "";
    // The action closed the session's own window (the ABAP Debugger's Exit): its note says what now; nothing to read,
    // not even the header (a read that still reached the closing window would forget the Exit).
    const gone = d.closed?.();
    if (gone) return withData(text(`${done}${line}`), data((): ActOutput => ({ ran: 1, total: 1, stopped: { why: "closed", text: gone }, screen: {} })));
    // A menu entry, a favourite or a tree node can open a transaction no okcode named.
    let lost: unknown;
    const after = await d.refresh().catch((e: unknown) => {
      lost = e;
      return undefined;
    });
    if (expectedLogon && after && !sameWebGuiLogon(expectedLogon, after)) {
      entry.outcome = { error: changedTab };
      return fail(changedTab);
    }
    const landed = after && sessionRefusal(policy, after);
    if (landed) {
      const left = await leave(d, after.surface);
      entry.outcome = { error: `${landed}. ${left}` };
      const screen = await d
        .look({ compact: true })
        .then((v) => views.present(session, v, true))
        .catch((e: Error) => `(the screen could not be read: ${e.message.split("\n")[0]})`);
      return fail(`${done}\nThis led to a transaction the agent may not work in: ${landed}. ${left}\n\n${screen}`);
    }
    // A new tab whose logon could not be read is not verified, whatever its screen says.
    const read = expectedLogon && !after ? { error: lost } : await readAfter(() => d.look({ compact: true }), lost);
    if ("error" in read) {
      // The action ran: no failure (failedOn), whose answer would have the agent send it again.
      const why = unreadAfter(read.error, risk === "commit" || draft);
      actShown.delete(session);
      const msg = `${done}\n${why[0]?.toUpperCase()}${why.slice(1)}.${line}`;
      // In a new tab the logon is checked on this screen (openRequestedSession): not opened as asked.
      return withData(expectedLogon ? fail(msg) : text(msg), data((): ActOutput => ({ ran: 1, total: 1, stopped: { why: "unread", text: why }, screen: {} })));
    }
    const first = read.view;
    const sent = submits(action, d.stayedInPage?.() === true);
    // A report's list the action led to, whole (reportRows): not after a write, nor after a step SAP says saved (its read
    // could hide that message, SAP-256), nor when the screen is the one judged, nor when the action's own note says its
    // step may not be over.
    const [was, now] = judged === "" ? [undefined, undefined] : [parseScreen(judged), parseScreen(first)];
    const led = sent && risk !== undefined && risk !== "commit" && !!was && !!now && !mayGoOn(note) && !samePlace(was, now) && !savedMessage(was.status, now.status);
    // SAP was not on the agent's last view when the action ran: the answer is whole, and says so (SAP-258).
    const away = was ? changedSinceSeen(views.lastComplete(session), was, "this action ran", views.leftBy(session)) : undefined;
    // `v`: the screen the answer is of, which is another one when a read of the list's rows failed and left it scrolled.
    const { shown, view: v, note: unread } = await reportRows(d, first, led, (view) => withStatus(views.acted(session, view, whole || away !== undefined), view, sent));
    const n = clock ? timed(done, d, clock.wanted, clock.t0, [["judge", clock.judged], ["act", acted - a0], ["answer", Date.now() - acted]]) : done;
    const top = statusTop(shown, v);
    entry.outcome = screenOf(v);
    actShown.set(session, fingerprint(v));
    // What the agent would look for next: the rows a scroll brought into view, the table cell a set wrote (core/reads.ts).
    // A tab that did not open, what a popup an okcode raised says, how to close the value help an f4 left open (core/reads.ts).
    const add = action.do === "scroll" ? scrollAddition(shortNote(note), v, shown) : action.do === "set" ? cellReadBack(action, v, shown) : tabReadBack(action, v) || okcodePopup(action, judged, v) || startScreenNote(action, judged, v) || valueHelpNote(action, judged, v);
    const more = add ? (add.includes("\n") ? `\n${add}` : ` (${add})`) : "";
    return withData(text(await said(d, session, v, `${n}${more}${away ? `\n${away}` : ""}${top ? `\n${top}` : ""}${unread ? `\n${unread}` : ""}${line}\n\n${shown}`)), data(() => ranOn(v)));
  }

  /**
   * The session as it is now, and what the guard says about this action on it. A look-ahead (`goesOnAfter`) keeps no record.
   * With `settle`, the action is judged once SAP is done with a step sent before it, on the screen it will act on (`screen`,
   * the compact view): a screen read while SAP works is the one from before that step, and judged on it a key could pass as
   * Execute and run as Post. Nothing may wait for SAP between this judgement and the act: `actAsJudged` reads the screen again right before it (on Fiori,
   * the read it was judged on when nothing on the page changed since: FioriDriver.look).
   * `unsettled`: nothing was judged, and the agent is shown that screen first: SAP was still working when the wait was over
   * ("busy"), or SAP's answer to that step was lost and the look took the last screen read as the state ("lost", DIAG).
   * `recall` (with `settle`; SAP GUI scripting, where a read walks every control over COM): the action is judged first on
   * the screen read before the call, with no new read (Driver.recall), and that judgement is the answer only when the
   * guard lets the action run: `recalled` then names the read, and `actAsJudged` sends the action only once the screen,
   * read whole right before it, is that very read. Every other outcome is judged on a new read, as without `recall`.
   */
  async function judge(ref: string | undefined, asked: NormalizedAction, lookAhead = false, expectedLogon?: SessionInfo, settle = false, recall = false): Promise<Judged> {
    let { driver, info } = await attach(ref);
    // What is sent for what the agent asked, on this session's screen ("/nSMEN" in a transaction goes as "/n"): judged, then acted on.
    let action = homeOkcode(asked, info);
    // What refuses the action on this session, whatever its screen.
    const refusal = (action: NormalizedAction, facts: SessionInfo, assessed?: Assessment): string | undefined => {
      if (expectedLogon && !sameWebGuiLogon(expectedLogon, facts)) return changedTab;
      // The transaction the session is in counts too, however it was opened. An open by title is judged on its intent once assessed.
      const here = stayRefusal(policy, facts, action, assessed);
      if (here)
        return facts.surface === "webdynpro"
          ? `this tab runs an app the agent may not work in: ${here}. ${WDA_WAY_OUT}`
          : facts.surface === "fiori"
            ? `this tab is in an app the agent may not work in: ${here}. Open an allowed app by its intent ({"do":"open","app":"#Object-action"}).`
            : `this session is in a transaction the agent may not work in: ${here}. Leave it with {"do":"okcode","value":"/n"} or open an allowed transaction with {"do":"okcode","value":"/n<transaction>"}.`;
      // Opening an app by its intent is the Fiori launchpad's: said here, as the refusal of an action that cannot run.
      // Web GUI opens a Web Dynpro application in a new tab (SAP-139).
      if (action.do === "open" && facts.surface !== "fiori" && facts.surface !== "webdynpro" && !(facts.surface === "webgui" && opensWdaInWebgui(action)))
        throw new ActionError('open works in a Fiori launchpad or Web Dynpro tab only (sap_sessions lists the tabs). On an SAP GUI or Web GUI screen, open a transaction with {"do":"okcode","value":"/n<transaction>"}.');
      return undefined;
    };
    /**
     * What the guard says about `action` on `screen` (the compact view it acts on; undefined: the driver reads). `quiet`:
     * nothing is kept of a refusal. `recalled`: `screen` is a read from before the call, and the driver judges on that read.
     */
    const rate = async (action: NormalizedAction, screen: string | undefined, quiet: boolean, recalled?: Recalled): Promise<Judged> => {
      if (screen !== undefined) action = homeOkcode(asked, info, screen);
      // A tree action without an id acts on the screen's only tree: named here, so the guard judges that tree.
      action = await namedTree(action, driver, screen);
      // A press on a control's toolbar with the button named in "button", "value" or "key": that button, judged and pressed.
      action = await namedToolbarButton(action, driver, info.surface, screen);
      // The policy on this session as just read: writes are off on a system SAP_WRITE_SYSTEMS does not name.
      const onSession = policyOn(policy, info);
      const assessment = await driver.assess(action, { writes: onSession.write, ...(recalled ? { recalled } : {}) });
      const stays = refusal(action, info, assessment);
      if (stays) return { driver, info, refused: stays, screen };
      const verdict = decide(onSession, action, assessment, writeRefused.has(info.id), info.surface === "fiori" || info.surface === "webdynpro" ? info.surface : false, userSees(info, headless));
      // A look-ahead refuses nothing to the agent: the first refusal it sees stays the long one.
      if (!quiet && !verdict.run && "refused" in verdict && verdict.refused.startsWith("this action may write")) writeRefused.add(info.id);
      return { driver, info, assessment, verdict, screen, action, ...(recalled ? { recalled } : {}) };
    };
    let refused = refusal(action, info);
    if (refused) return { driver, info, refused, screen: undefined };
    let screen: string | undefined;
    if (settle) {
      // The screen read before this call, when no step was sent since and SAP GUI says that screen still (Driver.recall):
      // judged with no new read. Only a verdict that lets the action run is taken from it, and the action is sent only
      // if the read right before it finds that very screen (actAsJudged). A refusal, a failure, a screen SAP is still
      // working on: judged below on a read of its own, as if nothing had been recalled.
      const recalled = recall ? driver.recall?.() : undefined;
      if (recalled && !stillWorking(recalled.view) && !lostAnswer(recalled.view)) {
        const first = await rate(action, recalled.view, true, recalled).catch(() => undefined);
        if (first?.verdict?.run) return first;
      }
      screen = await driver.look({ compact: true });
      const waited = stillWorking(screen);
      if (waited) screen = await settled(driver, screen);
      if (stillWorking(screen)) return { driver, info, unsettled: { why: "busy" as const, screen } };
      if (lostAnswer(screen)) return { driver, info, unsettled: { why: "lost" as const, screen } };
      if (waited) {
        // That step may have led to another transaction or logon: the session's facts are read and checked again.
        ({ driver, info } = await attach(ref));
        action = homeOkcode(asked, info);
        refused = refusal(action, info);
        if (refused) return { driver, info, refused, screen };
      }
    }
    return rate(action, screen, lookAhead);
  }

  /**
   * An action that could not run, said with where the session is now when
   * that is not what the agent last saw: an id from an earlier screen fails
   * here, and the agent gets the screen it is really on in the same answer.
   */
  async function failedOn(ref: string | undefined, e: unknown): Promise<CallToolResult> {
    let message = withLogon(withNextStep(messageOf(e)));
    // A list asked for (an open by words several apps' titles have), or SAP's message page where an open's object was
    // asked for (ObjectNotShown, nothing after it in this call): the answer, not a failure.
    const answer = e instanceof AppsListed || e instanceof ObjectNotShown ? text : fail;
    try {
      const { driver, info } = await attach(ref);
      if (info.surface === "webdynpro") message = withLogon(withNextStep(messageOf(e), info.surface));
      const now = await driver.look({ compact: true });
      const last = views.last(info.id);
      // Compared as the driver reads it: the view given last may say its menu or columns as listed before.
      const same = views.unchanged(info.id, now);
      // Where the session is, in one line: the header and the window in front.
      const lines = now.split("\n");
      const here = [lines[0], lines.filter((l) => l.startsWith("WINDOW ")).at(-1)].filter(Boolean).join("  ");
      if (same) return answer(`${message}\nThe screen is as you last saw it: ${here}`);
      return answer(await said(driver, info.id, now, `${message}\n${last === undefined ? "The screen is:" : "The screen is not as you last saw it:"}\n\n${views.present(info.id, now)}`));
    } catch {
      return answer(message);
    }
  }

  /** `agent`: a CLI agent's, whose active session a "/o" moves (openSession). */
  async function run(ref: string | undefined, input: unknown, whole = false, expectedLogon?: SessionInfo, agent?: string): Promise<CallToolResult> {
    // "timing" asks for where the time went; it is not part of the action.
    let raw = input;
    let wanted = timingsOn;
    if (raw && typeof raw === "object" && !Array.isArray(raw) && "timing" in raw) {
      const { timing, ...rest } = raw as Record<string, unknown>;
      wanted = timing === true || timingsOn;
      raw = rest;
    }
    // Fields of a batch step mean nothing on one action: said, not silently dropped.
    const stepOnly = raw && typeof raw === "object" && !Array.isArray(raw) ? ["expect", "show", "unseen"].filter((k) => k in raw) : [];
    if (stepOnly.length) return fail(`Refused: ${stepOnly.map((k) => `"${k}"`).join(", ")} belong${stepOnly.length === 1 ? "s" : ""} to a step of "actions" (a batch), not to a single action. Send {"actions":[{...action, ${stepOnly.map((k) => `"${k}": ...`).join(", ")}}]}, or leave ${stepOnly.length === 1 ? "it" : "them"} out.`);
    // One normalised action for the guard, for assess and for act.
    const action = normalizeAction(raw);
    const field = commandFieldRefusal(action);
    if (field) {
      // Written in the session's turn, but the refusal does not wait for it: it needs no screen.
      void refusedBefore(ref, action, field).catch(() => {});
      return fail(`Refused: ${field}`);
    }
    // The call keeps to the session it queued for: a sap_use or a new logon while it waits does not move it.
    const at = await laneOf(ref);
    return queue.run(at, actionText(action), async (turn): Promise<CallToolResult> => {
      const q0 = Date.now();
      /**
       * The action, judged and run. `recall`: judged first on the screen read before this call (judge). Undefined only
       * then: that read is not the screen any more, nothing was sent, and the action is judged on a read of its own.
       */
      const once = async (recall: boolean): Promise<CallToolResult | undefined> => {
        let j: Awaited<ReturnType<typeof judge>>;
        try {
          // Judged once SAP is done with a step sent before it: on the screen it acts on (see judge).
          j = await judge(at, action, false, expectedLogon, true, recall);
        } catch (e) {
          return withTurn(await failedOn(at, e), turn);
        }
        if ("refused" in j) {
          refusedOn(j.driver, action, String(j.refused));
          return withTurn(fail(`Refused: ${j.refused}`), turn);
        }
        if ("unsettled" in j && j.unsettled) return withTurn(fail(`Not run: ${unsettledText(j.unsettled.why, "this action", "send it again")}.\n\n${views.present(j.info.id, j.unsettled.screen)}`), turn);
        const { driver, info, assessment, verdict, screen, recalled } = j;
        // A write goes only to the screen the agent was last shown (staleWrite); before any first view there is nothing to compare.
        const seen = assessment.risk === "commit" && !("refused" in verdict) ? views.last(info.id) : undefined;
        if (seen !== undefined) {
          const now = screen ?? (await settled(driver));
          const stale = staleWrite(parseScreen(seen), parseScreen(now));
          // Said of the screen as it is, never of a read from before the call.
          if (stale && recalled) return undefined;
          if (stale) return withTurn(fail(`Not run: ${stale}.\n\n${views.present(info.id, now, true)}`), turn);
        }
        const elsewhere = verdict.run ? placeMoved(views.lastComplete(info.id), screen, asJudged(j.action, assessment).id) : undefined;
        if (elsewhere && recalled) return undefined;
        if (elsewhere) return withTurn(fail(`Not run: ${elsewhere}.\n\n${views.present(info.id, screen ?? "", true)}`), turn);
        if (verdict.run) {
          // An id written nearly right: the act goes to the control the guard judged (asJudged).
          const acting = asJudged(j.action, assessment);
          const label = labelOn(views.lastComplete(info.id), acting.id);
          const r = await perform(driver, acting, screen ?? "", whole, assessment.risk, { t0: q0, judged: Date.now() - q0, wanted }, expectedLogon, action.id, assessment.named, recalled, agent, assessment.changesDraft).catch((e: unknown) =>
            // The read from before is not the screen: judged again. The screen could not be read: said as when the judge's read fails.
            e instanceof JudgeAgain ? (e.failed === undefined ? undefined : failedOn(at, e.failed)) : e instanceof NotRun ? fail(`Not run: ${e.message}.\n\n${views.present(info.id, e.view, true)}`) : expectedLogon ? fail(messageOf(e)) : failedOn(at, e),
          );
          if (!r) return undefined;
          if (!r.isError) tell(info, acting, "ran", label);
          return withTurn(r, turn);
        }
        tell(info, action, "refused", undefined, assessment.risk);
        refusedOn(driver, action, verdict.refused, assessment.risk);
        return withTurn(fail(`Refused: ${verdict.refused}`), turn);
      };
      // Without `recall` there is always an answer.
      return (await once(true)) ?? (await once(false)) ?? withTurn(fail("Not run: the screen could not be judged. Look at it (sap_look), then send the action again."), turn);
    });
  }

  /** The screen once SAP is done with the step before it (at most busyWaitMs, 15 s by default), as the compact view. `first`: a view just read. */
  async function settled(d: Driver, first?: string): Promise<string> {
    const until = Date.now() + busyWaitMs;
    let view = first ?? (await d.look({ compact: true }));
    while (stillWorking(view) && Date.now() < until) {
      await new Promise((r) => setTimeout(r, pollMs ?? 250));
      view = await d.look({ compact: true });
    }
    return view;
  }
  /** Why an action was not judged (judge's `unsettled`), and what to do. */
  const unsettledText = (why: "busy" | "lost", what: string, then: string) =>
    why === "busy"
      ? `SAP is still working on a step sent before ${what} (waited 15 s). Look at the screen again in a moment (sap_look), then ${then}; if it stays busy, the session may have lost its connection to SAP: ask the user to check it`
      : `SAP's answer to a step sent before ${what} was lost on the connection, so the session's state is not known for sure. Read the screen below (the last one read) and its NOTE, then ${then}`;

  return { timingsOn, leave, asWritten, youWrote, reportRows, actAsJudged, judge, failedOn, run, settled, unsettledText };
}

/** What `actEngine` gives. */
export type ActEngine = ReturnType<typeof actEngine>;
