/**
 * A session whose answers keep saying that it does not answer: SAP is still working on a step, the tab does not
 * answer, the page shows nothing. Each of these answers tells the agent to look again in a moment, which is right the
 * first time. On a tab that never comes back it made agents call on and on: in the open-ended set of the M5 check
 * (2026-12-22) four runs spent 16 to 26 calls each after the first such answer (a Web GUI page locked after its
 * request failed, a step SAP never answered, a launchpad that stayed blank).
 *
 * The server counts these answers per session. From the third in a row, 15 s or more after the first, the answer
 * starts with one line that says so: how many answers over how long, that looking again at once has not helped, and
 * the choice the agent has (wait for as long as the step may take and look once more, or stop and tell the user).
 * The line says what the server knows: whether the step will end it does not know.
 *
 * A row is of one state on one screen. An answer that says another state, or the same one on another screen, starts
 * a new row (a page that goes from empty to its frame to its first screen is loading, not stuck). An answer that
 * read the screen without such a state ends the row, whether it gave the whole screen or one control of it. An answer
 * that read no screen (a call the server refused for its shape) neither counts nor ends it. Nothing here judges or
 * sends an action: the answers' own waits and refusals are as before.
 */

/** What an answer says of a session that does not answer: SAP is working on a step, the tab is held, the page is empty. */
export type Dead = "busy" | "frozen" | "blank";

/** How many such answers in a row before the answer says so. */
export const STUCK_AFTER = 3;
/** The least time from the first of them: a page may take this long to draw, and an action waits this long for SAP. */
export const STUCK_MIN_MS = 15_000;

/**
 * The lines of a view that say so: a NOTE or FRAME line the surface wrote, at the start of a line, as the guard's
 * own check reads it (view/screen.ts stillWorking). A control's line starts with its id, so no text of the SAP
 * screen (a field's value, a list cell) is taken for the server's words.
 */
const VIEW_SAYS: [Dead, RegExp][] = [
  // Web GUI's lock (surfaces/webgui/index.ts STILL_WORKING), Web Dynpro's and DIAG's pending step.
  ["busy", /^NOTE SAP is still working on a step/m],
  // surfaces/fiori/open.ts blankPageNote and FRAME_NOT_LOADED; surfaces/webdynpro/view.ts.
  ["blank", /^NOTE the page shows nothing yet/m],
  ["blank", /^NOTE the screen could not be read \(still loading\?\)/m],
  ["blank", /^FRAME Web Dynpro app[^\n]*: its frame has not loaded yet/m],
];

/**
 * Where an answer's own words start: after the line of a call that waited for another (core/queue.ts waitedLine), after
 * "Not run: ", or after a batch's "Ran 2 of 3 actions. Stopped: action 3 ({...}) failed: " (the action is the
 * agent's own JSON, up to the first ") failed: " or ") did not run: "). Nothing of the SAP screen comes before it.
 * Or in the reason of an action that ran and whose screen could not be read (answers.ts unreadAfter): after the
 * action's own line, or after a batch's "Stopped: after action 2: ".
 */
const UNREAD = String.raw`[Ii]t ran(?: and may have written)?, but the screen after it could not be read \(`;
const RAN = String.raw`Ran (?:the \w+ and )?\d+ of \d+ actions\. Stopped: `;
const HEAD = String.raw`^(?:\(This call waited [^\n]*\)\n)?(?:Not run: |${RAN}action \d+ \((?:(?!\) (?:did not run|failed|was refused)\b)[^\n])*\) (?:did not run|failed): |${RAN}after action \d+(?:, whose warning "W: [^\n]*" Enter accepted)?: ${UNREAD}|[^\n]*\n${UNREAD})?`;
const starts = (words: string): RegExp => new RegExp(HEAD + words);

/** The errors of a call that say so, where the answer starts. */
const ANSWER_SAYS: [Dead, RegExp][] = [
  // An action refused while SAP works (act-engine.ts unsettledText, surfaces/webgui/running.ts and session.ts, surfaces/diag), SAP GUI's busy session.
  ["busy", starts(String.raw`SAP is still working on (?:a step sent before|the step sent \d+ s ago|the step before this one|the last step)\b`)],
  ["busy", starts("SAP GUI is still busy with the last step")],
  // surfaces/browser/frozen.ts: TabFrozen, and frozenText for an action that was not sent or whose fate is not known.
  ["frozen", starts(String.raw`The tab does not answer \(no answer for \d+ s\)`)],
  ["frozen", starts("The tab stopped answering while ")],
  // surfaces/webdynpro/driver.ts.
  ["blank", starts(String.raw`The Web Dynpro screen could not be read \(still loading\?\)`)],
];

/** The state the answer of a call says the session is in, in its own first words; undefined when it says none. */
export function deadAnswer(answer: string): Dead | undefined {
  return ANSWER_SAYS.find(([, says]) => says.test(answer))?.[0];
}

/** The state a view (the screen as a call read it) says the session is in; undefined when it says none. */
export function deadView(view: string): Dead | undefined {
  return VIEW_SAYS.find(([, says]) => says.test(view))?.[0];
}

/** The screen under a view's notes: a NOTE counts the seconds of a running step, the screen below it stays. */
const screenOf = (view: string): string =>
  view
    .split("\n")
    .filter((l) => !l.startsWith("NOTE "))
    .join("\n");

const LINE = /^NOTE answer \d+ in a row /;

/** The line: what the answers said, for how long, and the choice the agent has. */
function line(state: Dead, n: number, ms: number, same: boolean, surface: string | undefined): string {
  const gui = surface === "sapgui";
  const where = gui ? "SAP GUI session" : "tab";
  const here = gui ? "session" : "tab";
  const user = `they wait for it, or ${gui ? "end the session in SAP GUI" : "reload the tab"}`;
  const [said, wait, tell, does] =
    state === "busy"
      ? [`SAP is still working on a step in this ${where}`, "A long step (a report) may still end: wait about as long as it may take, then look once more", `the ${here} still waits for SAP`, user]
      : state === "frozen"
        ? [`this ${where} does not answer`, "SAP may still answer: wait a minute, then look once more", `the ${here} does not answer`, user]
        : ["this page shows nothing", "The app may still load: wait some seconds, then look once more", "the page stays empty", "they reload the tab"];
  return `NOTE answer ${n} in a row (${Math.round(ms / 1000)} s) that says ${said}${same ? ", on the same screen" : ""}: looking again at once has not helped. ${wait}; or stop working in this session and tell the user what you did and that ${tell}: ${does} (input not saved in it is lost).`;
}

/** One row: the state its answers said, the screen they read (when they read one), how many, since when. */
interface Row {
  state: Dead;
  screen: string | undefined;
  n: number;
  since: number;
}

/** The answers of each session that said it does not answer, in a row. */
export class Stuck {
  private rows = new Map<string, Row>();

  constructor(
    private readonly now: () => number = Date.now,
    /** The least time from the first answer of a row to the one that says so (tests shorten it). */
    private readonly minMs = STUCK_MIN_MS,
  ) {}

  /**
   * One answer of a call on `session`: `answer` as it goes out, `view` the screen the call read for it (whole, or
   * to answer one control or a query from it; a diff hides its NOTE), if it read one. The answer, with the line
   * first once the row is long enough.
   */
  said(session: string, answer: string, view: string | undefined, surface?: string): string {
    const state = deadAnswer(answer) ?? (view === undefined ? undefined : deadView(view));
    if (!state) {
      // A screen read without such a state ends the row; an answer that read none says nothing of the session.
      if (view !== undefined) this.rows.delete(session);
      return answer;
    }
    const now = this.now();
    const screen = view === undefined ? undefined : screenOf(view);
    let row = this.rows.get(session);
    // Another state, or another screen under it: the session moved, and the row starts with this answer.
    if (!row || row.state !== state || (screen !== undefined && row.screen !== undefined && screen !== row.screen)) row = { state, screen, n: 0, since: now };
    row.n++;
    row.screen = screen ?? row.screen;
    this.rows.set(session, row);
    if (row.n < STUCK_AFTER || now - row.since < this.minMs || LINE.test(answer)) return answer;
    return `${line(state, row.n, now - row.since, row.screen !== undefined, surface)}\n${answer}`;
  }

  /** The session is another one now (a new logon in its tab or window). */
  forget(session: string): void {
    this.rows.delete(session);
  }
}
