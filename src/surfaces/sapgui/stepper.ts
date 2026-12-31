/**
 * Sending a step to SAP GUI and watching it: one that stops at a breakpoint never returns, so a second host sees which
 * debugger holds the session. Also the agent's moves of a stopped program.
 */
import { type Action, ActionError } from "../../core/types.js";
import type { Control, DebuggerFacts, Screen, SessionFacts, SessionsFacts, Transport } from "./facts.js";
import { vkeyNumber } from "../../core/sapgui-keys.js";
import { HostTimeout } from "./host.js";
import { behindPopup } from "./popup.js";
import { type DebuggerMove, debuggerPosition, isClassicDebugger, isDebugger, moveName, sourceAround } from "./debugger.js";
import { ACT_MS, FRESH_MS, SapguiReader } from "./reader.js";
import { exitEntry, holdingDebuggers, PREFIX, stoppedAt, stoppedText } from "./stops.js";

/**
 * Whether the watch's own read ran out of time while SAP GUI showed its scripting notice: the watch of this step then
 * goes quiet (the step itself goes on). A new watch host would attach again, and SAP GUI would ask the person again.
 */
const sideStuck = (e: unknown): boolean => e instanceof HostTimeout && e.notice;

/** The action an internal step is (run's "do"), as the agent wrote it: for the answer that refuses it. */
const SENT_AS: Record<string, string> = { cell: "set", editor: "set", selectrow: "select", gridcol: "grid" };

/**
 * The screen after an action that SAP GUI keeps to itself, worked out from
 * the screen before it: "set" into a text field or a text editor (its text),
 * "focus" (the cursor). undefined for every other action, and for a field
 * the screen does not have: then the screen is read again.
 *
 * Each read walks every control of the screen through COM; FB50's table of
 * 74 columns took seconds, and a batch read it twice per field typed (live,
 * 2026-11-25: 23 s for 7 cells and Enter).
 */
export function typed(screen: Screen, action: Record<string, unknown>): Screen | undefined {
  if (action.do !== "set" && action.do !== "focus") return undefined;
  const id = String(action.id ?? "");
  const at = screen.windows.flatMap((w) => w.controls).find((c) => c.id === id);
  if (!at) return undefined;
  if (action.do === "focus") return { ...screen, focus: id };
  const text = at.type === "GuiTextField" || at.type === "GuiCTextField" || (at.type === "GuiShell" && at.sub === "TextEdit");
  if (!text || typeof action.value !== "string") return undefined;
  return { ...screen, windows: screen.windows.map((w) => ({ ...w, controls: w.controls.map((c) => (c.id === id ? { ...c, text: action.value as string } : c)) })) };
}

/** A SAP GUI session that is sent steps, each watched for a stop in the ABAP Debugger. */
export abstract class SapguiStepper extends SapguiReader {
  /**
   * The action's request, watched: a step that stops at a breakpoint never returns from SAP GUI (the call waits
   * until the debugger lets the session go), and no other call answers about that session meanwhile. A second
   * host reads the sessions on threads with a time limit; once this session does not answer and an ABAP
   * Debugger holds it, the stuck host is stopped and the agent is told.
   */
  private async watched<T>(request: Promise<T>): Promise<T> {
    const watch = this.watch;
    if (!watch) return request;
    let timer: NodeJS.Timeout | undefined;
    let over = false;
    const pause = (ms: number) =>
      new Promise<void>((r) => {
        timer = setTimeout(r, ms);
        timer.unref?.();
      });
    const watcher = async (): Promise<never> => {
      await pause(this.watchMs.first);
      while (!over) {
        let quiet = false;
        const held = await this.heldByDebugger(watch()).catch((e: unknown) => void (quiet = sideStuck(e)));
        if (quiet) break;
        if (held !== undefined && !over) {
          // The server sent this step and the guard judged it: the agent may move it on in the debugger, the one
          // whose title names this session's number (another stopped session's debugger is the user's).
          if (held.debugger && held.place) {
            this.debug.own.set(held.debugger, { held: this.sid, at: Date.now(), place: held.place });
            this.debug.idle.delete(held.debugger);
            this.debug.expired?.delete(held.debugger);
            this.debug.exited?.delete(held.debugger);
          }
          const e = new ActionError(held.text);
          this.host.abort?.(e);
          throw e;
        }
        await pause(this.watchMs.every);
      }
      return new Promise<never>(() => {});
    };
    try {
      return await Promise.race([request, watcher()]);
    } finally {
      over = true;
      clearTimeout(timer);
    }
  }

  /**
   * What to tell the agent when this session waits in the ABAP Debugger, and the debugger when it is known to hold
   * this session (its title names this session's number); undefined while the session answers, or while no
   * debugger may hold it (a long step).
   */
  private async heldByDebugger(side: Transport): Promise<{ text: string; debugger?: string; place?: DebuggerFacts } | undefined> {
    const facts = await side.request<SessionsFacts>("sessions", {}, 20_000);
    const con = facts.connections.find((c) => this.sid.startsWith(`${c.id}/`));
    if (!con || con.sessions.some((s) => s.id === this.sid)) return undefined;
    const all = holdingDebuggers(con);
    const number = this.debug.numbers?.get(this.sid);
    const mine = number === undefined ? undefined : all.find((s) => s.debugger?.session === number);
    if (mine) {
      // Where it stopped, as the server first saw it: a later read elsewhere is someone else's step. No place read:
      // the agent's stop cannot be told from another one there, so it is not the agent's.
      const place = mine.debugger;
      if (!place?.program) return { text: stoppedText(mine.id, "", false) };
      const readOnly = this.writesOff && !place.exclusive;
      const exit = readOnly ? undefined : await exitEntry(side, mine.id);
      return { text: stoppedText(mine.id, stoppedAt(place), true, { readOnly, ...(exit ? { exit } : {}) }), debugger: mine.id, place };
    }
    // A debugger whose title names no number may be this session's: said, but not the agent's to step.
    const maybe = number === undefined ? all : all.filter((s) => s.debugger?.session === undefined);
    if (!maybe.length) return undefined;
    const one = maybe.length === 1 ? maybe[0] : undefined;
    return { text: stoppedText(one?.id ?? "", one ? stoppedAt(one.debugger) : "", false) };
  }

  /**
   * A move of the program the debugger holds (F5, F6, F7, F8, Exit with the program running on). SAP GUI answers
   * the key once the program stops again, quickly; when the program runs to the end of its dialog step instead, the
   * call never returns (live, ECC, 2026-12-07): a second host watches until the debugged session answers again,
   * then the stuck host is stopped. The answer is the new place and its source, or that the program ended.
   */
  protected async debuggerStep(now: Screen, action: Action, move: DebuggerMove, target: Control | undefined, timeoutMs: number): Promise<string> {
    const before = debuggerPosition(now);
    const send = action.do === "key" ? { do: "key", key: vkeyNumber(action.key ?? action.value) } : { do: move === "exit" ? "select" : "press", id: target?.id };
    this.last = undefined;
    this.treeFrom = {};
    // The agent moves its own stop: the read once the step answered takes the new place as the stop's. A step that
    // failed leaves the place as it was: a later read elsewhere is then not the agent's.
    const mine = this.debug.own.get(this.sid);
    if (mine) mine.at = Date.now();
    if (before.classic) {
      // The classic debugger answers every step at once, in the debugged session's own window (live, ECC, 2026-12-07).
      await this.send(send, timeoutMs);
      const screen = await this.adopting();
      if (isClassicDebugger(screen)) {
        const at = debuggerPosition(screen);
        const source = sourceAround(screen, at.line);
        return `${moveName(move)}: stopped at ${stoppedAt(at) || "a place the debugger does not show"}${source.length ? `\n${source.join("\n")}` : ""}`;
      }
      return `${moveName(move)}: the program ran on and left the debugger; this session shows ${screen.transaction || "its"} screen ${screen.program} ${screen.screen} again.`;
    }
    const end = await this.stepWatched(this.send(send, timeoutMs), before);
    const debugged = end.debugged ?? this.debug.own.get(this.sid)?.held;
    if (move === "exit" || end.ended) {
      this.debug.own.delete(this.sid);
      const back = debugged ? ` Session "${PREFIX}${debugged}" answers again: read it with sap_look.` : " Call sap_sessions.";
      // The debugger's window is gone with Exit; after the last step it stays, idle, until the transaction ends.
      if (move === "exit") {
        this.debug.exited?.set(this.sid, `This ABAP Debugger closed with Exit.${debugged ? ` Work in session "${PREFIX}${debugged}" once its program is done.` : " Call sap_sessions."}`);
        return `${moveName(move)}: the debugger closed and the program runs on without it.${debugged ? ` Session "${PREFIX}${debugged}" is yours again once it is done: read it with sap_look.` : " Call sap_sessions."}`;
      }
      this.debug.idle.set(this.sid, debugged ?? "");
      return `${moveName(move)}: the program ran to the end of its step.${back} This debugger window stays open, idle, until that session leaves its transaction (/n).`;
    }
    const screen = await this.adopting();
    if (!isDebugger(screen)) return `${moveName(move)}: done`;
    const at = debuggerPosition(screen);
    const source = sourceAround(screen, at.line);
    return `${moveName(move)}: stopped at ${stoppedAt(at) || "a place the debugger does not show"}${source.length ? `\n${source.join("\n")}` : ""}`;
  }

  /**
   * The step's request, watched by a second host: `ended` once the debugged session answers again (not busy), with
   * its id; otherwise the request's own end (the debugger answers with the program stopped again).
   */
  private async stepWatched(request: Promise<unknown>, before: DebuggerFacts): Promise<{ ended: boolean; debugged?: string }> {
    let decided: { ended: boolean; debugged?: string } | undefined;
    const req = request.then(
      () => ({ ended: false }),
      (e: unknown) => {
        if (decided) return decided;
        throw e;
      },
    );
    const watch = this.watch;
    if (!watch) return req;
    let timer: NodeJS.Timeout | undefined;
    let over = false;
    const pause = (ms: number) =>
      new Promise<void>((r) => {
        timer = setTimeout(r, ms);
        timer.unref?.();
      });
    const watcher = async (): Promise<{ ended: boolean; debugged?: string }> => {
      await pause(this.watchMs.first);
      while (!over) {
        let quiet = false;
        const end = await this.stepEnded(watch(), before).catch((e: unknown) => void (quiet = sideStuck(e)));
        if (quiet) break;
        if (end && !over) {
          decided = end;
          this.host.abort?.(new ActionError("the debugger step was watched to its end"));
          return end;
        }
        await pause(this.watchMs.every);
      }
      return new Promise<never>(() => {});
    };
    try {
      return await Promise.race([req, watcher()]);
    } finally {
      over = true;
      clearTimeout(timer);
    }
  }

  /** Has the debugged program ended its step (its session answers, not busy), or stopped elsewhere (the debugger answers with another place)? */
  private async stepEnded(side: Transport, before: DebuggerFacts): Promise<{ ended: boolean; debugged?: string } | undefined> {
    const facts = await side.request<SessionsFacts>("sessions", {}, 20_000);
    const con = facts.connections.find((c) => this.sid.startsWith(`${c.id}/`));
    if (!con) return undefined;
    const known = this.debug.own.get(this.sid)?.held;
    const debugged = con.sessions.find((s) => !s.debugger && !s.busy && (s.id === known || (before.session !== undefined && s.sessionNumber === before.session)));
    if (debugged) return { ended: true, debugged: debugged.id };
    const me = con.sessions.find((s) => s.id === this.sid);
    if (me?.debugger && stoppedAt(me.debugger) !== stoppedAt(before)) return { ended: false };
    return undefined;
  }

  /**
   * A control of a window behind a modal popup: SAP GUI scripting takes the call and SAP ignores it (field test
   * 2026-12-12: "select tabpTAB2" answered while the popup stayed open). Refused at once, naming the popup, as Web GUI
   * does. Checked where a step is sent, after the action itself was judged sound; a scroll only reads (not checked).
   */
  protected coveredCheck(screen: Screen, id: string, doing: string): void {
    const covered = behindPopup(screen, id, doing);
    if (covered) throw new ActionError(covered);
  }

  protected async run<T = unknown>(action: Record<string, unknown>, note: string | ((answered: T) => string), timeoutMs = ACT_MS): Promise<string> {
    if (typeof action.id === "string") this.coveredCheck(await this.screen(true), action.id, SENT_AS[String(action.do)] ?? String(action.do));
    const prior = this.last;
    this.last = undefined;
    const local = prior && Date.now() - prior.at < FRESH_MS ? typed(prior.screen, action) : undefined;
    // Another screen may follow: a tree's paging belongs to the screen it was asked on.
    if (!local) this.treeFrom = {};
    // Sent from outside the debugger: a stop in the classic debugger that a read right after finds is this step's.
    const arm = !local && !!prior && !isDebugger(prior.screen);
    this.armed = undefined;
    // The number a debugger's title names: which debugger holds this session if the step stops (asked once).
    if (!local && this.watch && !this.debug.numbers?.has(this.sid)) {
      const n = await this.ask<SessionFacts>("info").then((f) => f.sessionNumber, () => undefined);
      if (n) this.debug.numbers?.set(this.sid, n);
    }
    const answered = await this.watched(this.send<T>(action, timeoutMs, !local));
    if (arm) this.armed = Date.now();
    // Typing into a field or moving the cursor stays in SAP GUI: the screen is the one read, with that change.
    if (local) this.last = { at: Date.now(), screen: local, typed: true, sent: this.sent };
    return typeof note === "function" ? note(answered) : note;
  }
}
