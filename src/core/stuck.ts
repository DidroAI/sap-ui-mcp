/**
 * A session whose answers keep saying that it does not answer: SAP is still working on a step, the tab does not
 * answer, the page shows nothing. Each of these answers tells the agent to look again in a moment, which is right the
 * first time. On a tab that never comes back it made agents call on and on: in the open-ended set of the M5 check
 * (2026-12-22) four runs spent 16 to 26 calls each after the first such answer (a Web GUI page locked after its
 * request failed, a step SAP never answered, a launchpad that stayed blank).
 *
 * The server counts these answers per session. From the third in a row, 15 s or more after the first, the answer
 * starts with one line that says to stop and what to tell the user. An answer that shows a screen without such a
 * state ends the row; an answer that read no screen (a call the server refused for its shape) neither counts nor
 * ends it. Nothing here judges or sends an action: the answers' own waits and refusals are as before.
 */

/** What an answer says of a session that does not answer: SAP is working on a step, the tab is held, the page is empty. */
export type Dead = "busy" | "frozen" | "blank";

/** How many such answers in a row before the answer says to stop. */
export const STUCK_AFTER = 3;
/** The least time from the first of them: a page may take this long to draw, and an action waits this long for SAP. */
export const STUCK_MIN_MS = 15_000;

/** The lines of a view that say so (a NOTE of its surface), and the errors of a call that say so, by state. */
const SAYS: [Dead, RegExp][] = [
  // Web GUI's lock, Web Dynpro's and DIAG's pending step (record/screen.ts stillWorking); an action refused meanwhile.
  ["busy", /^NOTE SAP is still working on a step/m],
  ["busy", /SAP is still working on (?:a step sent before|the step sent \d+ s ago|the step before this one|the last step)\b/],
  ["busy", /SAP GUI is still busy with the last step/],
  // browser/frozen.ts: TabFrozen and frozenText.
  ["frozen", /[Tt]he tab (?:does not answer|stopped answering) \(no answer for \d+ s\)|The tab stopped answering while /],
  // fiori/driver.ts blankPageNote and FRAME_NOT_LOADED; webdynpro/view.ts and driver.ts.
  ["blank", /^NOTE the page shows nothing yet/m],
  ["blank", /^FRAME Web Dynpro app[^\n]*: its frame has not loaded yet/m],
  ["blank", /could not be read \(still loading\?\)/],
];

/** The state `text` (a view, or the answer of a call) says the session is in; undefined when it says none. */
export function deadState(text: string): Dead | undefined {
  return SAYS.find(([, says]) => says.test(text))?.[0];
}

const STOP = /^NOTE answer \d+ in a row /m;

/** The line that says to stop: what the answers said, for how long, and what the user does about it. */
function stopLine(state: Dead, n: number, ms: number, surface: string | undefined): string {
  const gui = surface === "sapgui";
  const where = gui ? "SAP GUI session" : "tab";
  const [said, tell, does] =
    state === "busy"
      ? [`SAP is still working on a step in this ${where}`, `the ${gui ? "session" : "tab"} still waits for SAP`, `they wait for it, or ${gui ? "end the session in SAP GUI" : "reload the tab"}`]
      : state === "frozen"
        ? [`this ${where} does not answer`, `the ${gui ? "session" : "tab"} does not answer`, `they wait for it, or ${gui ? "end the session in SAP GUI" : "reload the tab"}`]
        : ["this page shows nothing", "the page stays empty", "they reload the tab"];
  return `NOTE answer ${n} in a row (${Math.round(ms / 1000)} s) that says ${said}, and nothing changed: another look or action will not change it, whatever the text below says. Stop working in this session and tell the user what you did and that ${tell}: ${does} (input not saved in it is lost). Go on only when they say it answers again.`;
}

/** The answers of each session that said it does not answer, in a row. */
export class Stuck {
  private rows = new Map<string, { n: number; since: number }>();

  constructor(
    private readonly now: () => number = Date.now,
    /** The least time from the first answer of a row to the one that says to stop (tests shorten it). */
    private readonly minMs = STUCK_MIN_MS,
  ) {}

  /**
   * One answer of a call on `session`: `answer` as it goes out, `view` the screen the call read and gave the agent
   * (a diff hides its NOTE), if it gave one. The answer, with the stop line first once the row is long enough.
   */
  said(session: string, answer: string, view: string | undefined, surface?: string): string {
    const state = deadState(answer) ?? (view === undefined ? undefined : deadState(view));
    if (!state) {
      // A screen that is there ends the row; an answer that read none says nothing of the session.
      if (view !== undefined) this.rows.delete(session);
      return answer;
    }
    const now = this.now();
    const row = this.rows.get(session) ?? { n: 0, since: now };
    row.n++;
    this.rows.set(session, row);
    if (row.n < STUCK_AFTER || now - row.since < this.minMs || STOP.test(answer)) return answer;
    return `${stopLine(state, row.n, now - row.since, surface)}\n${answer}`;
  }

  /** The session is another one now (a new logon in its tab or window). */
  forget(session: string): void {
    this.rows.delete(session);
  }
}
