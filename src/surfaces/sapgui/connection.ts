/**
 * The connection of a SAP GUI session: who it is, what is asked of its host and sent to it, and what is known of it
 * between two calls (the last read, the box that blocks it, the agent's stop in the debugger).
 */
import { NO_ROW_SELECTOR } from "../../guard/action.js";
import { ActionError, type SessionInfo } from "../../core/types.js";
import { LOGON_REFUSAL } from "../../guard/words.js";
import { SAPGUI_REFUSED } from "./assess.js";
import type { HostOp, Screen, SessionFacts, Transport } from "./facts.js";
import { ListTitles } from "./list.js";
import { HostError, READ_TIMEOUT_MS } from "./host.js";
import { type Blocking, blockedAfterText, blockedText, blockingBox } from "./dropped.js";
import { debuggerPosition } from "./debugger.js";
import { type DebugStops, idleText, OWN_MS, PREFIX, samePlace, stoppedText } from "./stops.js";

/** What discovery says when SAP GUI is open but gives scripting nothing. */
export const SCRIPTING_OFF = "SAP GUI is running but scripting is off (in SAP GUI options, or sapgui/user_scripting on the server)";

/** An action in a session SAP GUI records for a person: its recorder would write the step down as theirs (person.ts). */
export const RECORDING_REFUSAL =
  'Not sent: SAP GUI is recording a person in this session, and would record this step as theirs. Stop the recording first (sap_record {"op":"stop"}, or: sap-ui-automation record stop), or act in another session.';

/**
 * The hosts of person recordings, shared by the drivers of one surface. SAP GUI ends a recording when the client that
 * started it goes away, and the sessions' host is killed by any request that runs out of time and by the debugger
 * watch: each recording has a host of its own, which is sent nothing else.
 */
export interface PersonHosts {
  open(): Transport;
  close(host: Transport): Promise<void>;
  /** The sessions SAP GUI records for a person now, with how many recordings: no action of the agent goes there. */
  recorded: Map<string, number>;
}

/** The main window's place, as the last read with no popup open saw it: see mainScreen. */
export interface MainScreen {
  transaction: string;
  program: string;
  screen: string;
  title: string;
  /** The ids of the main window's screen area (usrOf): another dynpro under the same title has others. */
  usr: string;
}

/** What the host's failure means for the model. */
export function explain(e: unknown): Error {
  if (!(e instanceof HostError)) return e as Error;
  switch (e.code) {
    case "NO_SESSION":
      return new ActionError("This SAP GUI session is closed (by the user, or SAP ended it: a timeout, a dropped connection). Call sap_sessions to see what is open.");
    case "SCRIPTING_OFF":
      return new ActionError(`${SCRIPTING_OFF}. Run "npx -y sap-ui-automation doctor" for what to change.`);
    case "NO_SAPGUI":
    case "NO_ENGINE":
      return new ActionError(`${e.message}. Run "npx -y sap-ui-automation doctor" for what to change.`);
    case "LOGON":
      return new ActionError(LOGON_REFUSAL);
    case "PASSWORD":
      return new ActionError(`${e.message}: this server never types a password. Type it yourself.`);
    case "STOPPED": {
      const [id = "", , at = ""] = e.message.split("|");
      return new ActionError(stoppedText(id.trim(), at.trim(), false));
    }
    case "BUSY":
      return new ActionError('SAP GUI is still busy with the last step. Look again in a moment (sap_look); a long step can be given more time with "timeout" (seconds).');
    case "NOT_FOUND":
      // A row the grid does not have, a line the editor does not have, or a control that went away between the read and the action.
      return new ActionError(/^(row|line) \d+:/.test(e.message) ? `${e.message}.` : `${e.message}. Use an id from the screen you are on (it may have changed since your last look).`);
    case "NOT_SELECTABLE":
      return new ActionError(`${e.message}. ${NO_ROW_SELECTOR}`);
    case "RECORDING":
    case "READONLY":
      return new ActionError(e.message);
    case "NO_NODE":
      return new ActionError(/\.$/.test(e.message) ? e.message : `${e.message}.`);
    case "NO_SCROLL":
      return new ActionError(`${e.message}: "scroll" works on a grid, a table control, a tree, a list or an ABAP editor.`);
    default:
      // COM's "The object invoked has disconnected from its clients": the control went with the screen it was on
      // (field test WE02, after a tab select). Not a refusal, but the step itself may have changed the screen (a press
      // that posts, the second COM call of a grid or a cell): looked at before it is sent again (host.ts timeoutText).
      if (/disconnected from its clients/i.test(e.message)) return new ActionError("SAP GUI lost the control when the screen changed, and the step may have reached SAP: look (sap_look) before you send it again.");
      return new ActionError(`${SAPGUI_REFUSED} ${e.message}`);
  }
}

/** A session's host requests as one line, the longest op first; undefined when there are none. */
export function hostTiming(ops: HostOp[]): string | undefined {
  if (!ops.length) return undefined;
  const by = new Map<string, { n: number; ms: number }>();
  for (const o of ops) {
    const s = by.get(o.op) ?? { n: 0, ms: 0 };
    s.n++;
    s.ms += o.ms;
    by.set(o.op, s);
  }
  const ms = (n: number) => n.toLocaleString("en-US");
  const parts = [...by.entries()].sort((a, b) => b[1].ms - a[1].ms).map(([op, s], i) => `${op} ${s.n}× ${ms(s.ms)}${i === 0 ? " ms" : ""}`);
  return `host: ${parts.join(", ")}`;
}

/** A SAP GUI session, reached through the PowerShell host. */
export abstract class SapguiConnection {
  info: SessionInfo;
  protected sid: string;
  /**
   * The last screen read; `typed`: it is that read with what "set" or "focus" changed since (no read in between);
   * `sent`: the count of steps sent to SAP GUI before it was read; `told`: when the session's facts (refresh) last
   * said this very screen, with no step sent since it was read.
   */
  protected last: { at: number; screen: Screen; typed?: boolean; sent: number; told?: number } | undefined;
  /** Every step sent to SAP GUI (send: an action, a scroll, a debugger step), answered or not: a read before one is old. */
  protected sent = 0;
  /** Trees longer than the host reads at once: the node each is read from, until the screen changes. */
  protected treeFrom: Record<string, number> = {};
  /** The main window as the last read with no popup open saw it: the compact view's header under a popup (mainScreen). */
  protected main: MainScreen | undefined;
  /**
   * When an action this server sent from outside the debugger returned: if a read right after it (ARM_MS) finds the
   * classic debugger, that step stopped there (the classic debugger answers at once, in the same window), so moving
   * it on is the agent's. Cleared by any read and by an act that failed.
   */
  protected armed: number | undefined;
  /** The read right after the agent's own step in the debugger answered: its place becomes the stop's. */
  protected adopt = false;
  /** Said once with the next look: this session's own step stopped in the classic debugger (classicStopText). */
  protected stopNote: string | undefined;
  /** A Windows box that keeps this session from taking input (dropped.ts), as the last read saw it: no action is sent. */
  protected blocked: Blocking | undefined;
  /** Where the last scroll left its control, as SAP GUI answered it: a read of rows reuses a page it took there. */
  protected scrolled: { id: string; first?: number } | undefined;
  /**
   * The title rows of the classic lists this session measured (view/rows.ts: a read of "rows", a scroll, an action on
   * a row off the screen): a scrolled list's view and "row" in its actions number its rows with them (SAP-253).
   */
  protected readonly listTitles = new ListTitles();
  /**
   * The title rows a scroll this driver sent measured, for the screen it lands on: kept with the first read of it
   * (placeOf), whose title area can read otherwise than before the scroll (FBL5N near its end).
   */
  protected landing: { id: string; first: number; titles: number; sent: number; program: string | undefined; screen: string | undefined } | undefined;

  constructor(
    info: SessionInfo,
    protected host: Transport,
    /** A second host, asked while an action waits: did it stop at a breakpoint? (Not given: not watched.) */
    protected watch?: () => Transport,
    /** When the watch first asks, then how often (tests make it short). */
    protected watchMs: { first: number; every: number } = { first: 2000, every: 3000 },
    /** The debugger stops this server knows of, shared with the surface's other drivers. */
    protected debug: DebugStops = { own: new Map(), idle: new Map(), numbers: new Map(), expired: new Set(), exited: new Map() },
    /** SAP_WRITE=off: said in the texts of a stop (the guard decides). */
    protected writesOff = false,
    /** The hosts of person recordings, and the sessions they record. */
    protected person: PersonHosts = { open: () => host, close: async () => {}, recorded: new Map() },
    /** Whether the last read may serve the judge of an action (recall). */
    protected recalls = true,
  ) {
    this.info = info;
    this.sid = info.id.slice(PREFIX.length);
  }

  protected async ask<T>(op: string, params: Record<string, unknown> = {}, timeoutMs = READ_TIMEOUT_MS): Promise<T> {
    try {
      const r = await this.host.request<T>(op, { session: this.sid, ...params }, timeoutMs);
      // The id answers: whatever window holds it now is not the debugger an Exit closed.
      this.debug.exited?.delete(this.sid);
      return r;
    } catch (e) {
      // A debugger left idle once its program ended answers nothing: say that, not that it holds a session.
      if (e instanceof HostError && e.code === "STOPPED" && this.debug.idle.has(this.sid)) throw new ActionError(idleText(this.debug.idle.get(this.sid) || undefined));
      // The debugger the agent closed with Exit, its program still running: say that, not that it holds a session.
      const gone = this.debug.exited?.get(this.sid);
      if (e instanceof HostError && e.code === "STOPPED" && gone) throw new ActionError(gone);
      // A debugger that answers nothing runs its program on (someone moved the stop on): that stop is over.
      if (e instanceof HostError && e.code === "STOPPED") this.debug.own.delete(this.sid);
      throw explain(e);
    }
  }

  /**
   * An action to SAP GUI, never while a box blocks the session. `server`: it may go to SAP (not "set" or "focus",
   * which stay in SAP GUI), so the boxes found right after it count: a connection that dropped meanwhile is said, and
   * the answer never claims the step ran.
   */
  protected async send<T>(action: Record<string, unknown>, timeoutMs: number, server = true): Promise<T> {
    this.notRecorded();
    if (this.blocked) throw new ActionError(blockedText(this.blocked));
    // Counted before it goes: one that fails or times out may still have reached SAP GUI.
    this.sent++;
    // The host's answer carries the boxes it found right after the step (ps/host-lib.ps1, op "act").
    const r = await this.ask<T & Pick<Screen, "boxes" | "connectionString">>("act", { action }, timeoutMs);
    if (!server) return r;
    this.blocked = blockingBox(r?.boxes, r?.connectionString);
    if (this.blocked) throw new ActionError(blockedAfterText(this.blocked));
    return r;
  }

  /**
   * The agent's stop, read again: kept while the debugger stands where the server last saw it, and the server saw
   * it within OWN_MS; otherwise someone else moved it (the user, in their window) and it is theirs.
   */
  protected keepOwn(screen: Screen): void {
    const mine = this.debug.own.get(this.sid);
    if (!mine || this.expire()) return;
    const place = debuggerPosition(screen);
    // A place that cannot be read is not known to be the agent's.
    if (!place.program) {
      this.debug.own.delete(this.sid);
      return;
    }
    if (this.adopt) {
      // The agent's own step just answered: wherever it went is the stop's place now.
      mine.at = Date.now();
      mine.place = place;
      return;
    }
    if (!samePlace(mine.place, place)) {
      this.debug.own.delete(this.sid);
      return;
    }
    mine.at = Date.now();
    mine.place = place.line === undefined && mine.place.line !== undefined ? { ...place, line: mine.place.line } : place;
  }

  /** Drops the agent's stop the server has not seen for OWN_MS, remembered so the refusal says why; true when it did. */
  private expire(): boolean {
    const mine = this.debug.own.get(this.sid);
    if (!mine || Date.now() - mine.at <= OWN_MS) return false;
    this.debug.own.delete(this.sid);
    this.debug.expired?.add(this.sid);
    return true;
  }

  /** Whether moving this debugger's stop on is the agent's (a stop its own step caused, seen within OWN_MS), and whether it was until it expired. */
  protected ownStop(): [own: boolean, expired: boolean] {
    this.expire();
    return [this.debug.own.has(this.sid), !!this.debug.expired?.has(this.sid)];
  }

  closed(): string | undefined {
    return this.debug.exited?.get(this.sid);
  }

  /** The window the host sends a key to (ps/host-lib.ps1: ActiveWindow.SendVKey), from "info": no walk of the controls. */
  async activeWindow(): Promise<string> {
    return (await this.ask<SessionFacts>("info")).activeWindow ?? "wnd[0]";
  }

  /**
   * SAP GUI's amodal windows in this session's process, which scripting does not reach (ps/host-lib.ps1 Op-Outside):
   * the Performance Assistant, where F1 help goes with SAP's default setting (live, M5 checks 2026-12-25). Each by its
   * window handle. Read with Windows' calls; none when they cannot be read.
   */
  async outsideWindows(): Promise<{ id: string; title: string }[]> {
    const r = await this.ask<{ windows?: { handle?: unknown; title?: unknown }[] }>("outside").catch(() => undefined);
    return (r?.windows ?? []).filter((w) => /^\d+$/.test(String(w.handle ?? ""))).map((w) => ({ id: String(w.handle), title: typeof w.title === "string" ? w.title.trim() : "" }));
  }

  /**
   * Closes the Performance Assistant (WM_SYSCOMMAND SC_CLOSE, a person's click on its x): the host closes only a visible
   * amodal window of SAP GUI's with its title in this session's process (Op-CloseOutside). True once it is no longer
   * shown; SAP GUI hides it a moment after, and shows it again at the next F1.
   */
  async closeOutside(id: string): Promise<boolean> {
    const r = await this.ask<{ closed?: boolean }>("closeOutside", { handle: id }).catch(() => undefined);
    if (!r?.closed) return false;
    for (let i = 0; i < 5; i++) {
      if (!(await this.outsideWindows()).some((w) => w.id === id)) return true;
      await new Promise((done) => setTimeout(done, 100));
    }
    return false;
  }

  /**
   * Where the time went in the host (SAP_TIMINGS=on, or "timing":true): this session's requests since the call began,
   * by op, with how many and how long, e.g. "host: screen 3× 2,100 ms, act 1× 450, info 3× 90".
   */
  timing(since = 0): string | undefined {
    return hostTiming(this.host.ops?.(since).filter((o) => o.session === this.sid) ?? []);
  }

  /** No action goes to a session SAP GUI records for a person, whichever host would carry it. */
  protected notRecorded(): void {
    if (this.person.recorded.has(this.sid)) throw new ActionError(RECORDING_REFUSAL);
  }
}
