/** What several kinds of action need. */
import { type Action } from "../../../core/types.js";
import { closedByMessage } from "../popups.js";
import { freshView } from "../screen.js";
import { frozenAt, type WebGuiSession } from "../session.js";

/**
 * A click that timed out falls back to the event sent in the page only when no request left since and the page answers
 * and is in no round trip: a request that left may be the click's, taken by a tab that froze after it (SAP-235), and an
 * event given to a page that holds its script runs when it answers again, a second step. The page is asked within the
 * action's time (TabFrozen when it does not answer).
 */
export const unlessSent =
  (session: WebGuiSession, before: number, fallback: () => Promise<void>) =>
  async (e: unknown): Promise<void> => {
    if (session.allPosts > before || frozenAt(session.page) !== undefined) throw e;
    if (await session.roundtripPending()) throw e;
    if (session.allPosts > before) throw e;
    return fallback();
  };

/** The end of a note that already says that SAP got nothing. */
export const NOTHING_TO_SAP = "nothing was sent to SAP)";

/** The lines of one window of the full view, its WINDOW line first: "" when the window is not open. */
export function windowBlock(view: string, n: number): string {
  const lines = view.split("\n");
  const start = lines.findIndex((l) => l.startsWith(`WINDOW wnd[${n}]`));
  if (start < 0) return "";
  const next = lines.findIndex((l, i) => i > start && l.startsWith("WINDOW wnd["));
  return lines.slice(start, next < 0 ? lines.length : next).join("\n");
}

/** One action, as `run` takes it: handed to the actions that end in another one (no file imports the dispatch back). */
export type Run = (session: WebGuiSession, a: Action) => Promise<string>;

/**
 * The refusal for a control that takes no input, with the reason when it is
 * a message: SAP closes the fields of a screen while its status bar shows a
 * warning or an error, and the agent must know that Enter (or a correction) opens them.
 */
export async function closedText(session: WebGuiSession, refusal: string): Promise<string> {
  const why = closedByMessage(await freshView(session).catch(() => ""));
  return why ? `${refusal.replace(/\.$/, "")} now: ${why}` : refusal;
}

/** The screen's header line (transaction, program, screen, title): what tells one screen from another. */
export function headerOf(view: string): string {
  return view.slice(0, view.indexOf("\n") >>> 0);
}

/** A screen as an answer names it: its transaction, program and screen number, and the main window's title. */
export function screenName(view: string): string {
  const head = /^(TRANSACTION \S* {2}PROGRAM \S* {2}SCREEN \S*)/.exec(headerOf(view))?.[1] ?? headerOf(view);
  const title = /^WINDOW wnd\[0\] {2}"(.*)"$/m.exec(view)?.[1];
  return `${head}${title ? ` "${title}"` : ""}`;
}
