/**
 * What the server keeps per session id, apart from its views (view/views.ts). SAP GUI ids are positions
 * ("ses[0]"): when an id is seen with another logon, everything here but the logon is forgotten together
 * (server-state.ts attach), and the views with it.
 */
import type { Notation } from "../core/notation.js";
import type { HistoryEntry } from "../record/history.js";

export class SessionState {
  /**
   * The logon each session was last seen with. SAP GUI ids are positions ("ses[0]"): after a log off and a
   * logon to another system the same id is another session, and what the server kept for it (actions,
   * notation, the last view, a refused write) is forgotten.
   */
  readonly logons = new Map<string, string>();
  /** The actions that ran, per session, oldest first. */
  readonly history = new Map<string, HistoryEntry[]>();
  /**
   * The screen each session's last sap_act answer ended on, as a fingerprint
   * of its compact view. A bare sap_look right after it, on the same screen,
   * says so first (UNCHANGED), then gives the whole view: agents called it
   * after most acts, for a screen they already had (169 of them in one
   * benchmark), and a one-line answer made them call it a second time.
   */
  readonly actShown = new Map<string, string>();
  /**
   * Each session's number and date notation (core/notation.ts): from the
   * user's settings when the surface reads them (asked once), else from the
   * screens seen so far. An answer that shows a number with a point or a
   * comma and no notation of its own gets a NUMBERS line from here, or one
   * that says the notation is unknown.
   */
  readonly notations = new Map<string, Notation>();
  readonly settingsAsked = new Set<string>();
  /** Per session: the NUMBERS line it was given whole last; the same notation again is said in brief. */
  readonly numbersSaid = new Map<string, string>();
  /**
   * Per session: the lines of the report's list as the screen showed them when the server last read its rows into
   * an answer (view/report-rows.ts). The same lines on show again (Back from a line's document) are not read again:
   * the agent holds the rows, and each read is scrolls sent to SAP.
   */
  readonly reportShown = new Map<string, string>();
  /** Sessions that had a write refused: the next refusal is one line (guard/guard.ts `decide`). */
  readonly writeRefused = new Set<string>();
  /** Forgets what was kept for `id`, but its logon: the id now names another session. */
  forget(id: string): void {
    for (const m of [this.history, this.actShown, this.notations, this.numbersSaid, this.reportShown]) m.delete(id);
    this.settingsAsked.delete(id);
    this.writeRefused.delete(id);
  }
}
