/**
 * A report's list, whole, in the answer of the action that ran it.
 *
 * After F8 the answer showed the rows on the screen (9 to 25 of them) and, on the list's line, the sap_look call
 * that reads them all; the agent's next turn was that call. 0.9.0 check, replayed offline: of 3,654 sap_act answers
 * in the 528 campaign runs, 39 ended on such a list of 21 to 56 rows, and after 29 of them the next turn was that
 * read and nothing else: a model call of some 11.5k tokens each, for rows of some 1.9k. So the server makes the read
 * itself, as sap_look would, and puts its lines where the list's rows were: 0.055 turns less per run (8.39 to 8.34)
 * and 0.5% fewer tokens on the campaign, 0.02 and 0.01 turns on the field test and the open-ended runs.
 *
 * Only where the read is the agent's next step for sure (measured on those three sets):
 * - a classic list of REPORT_ROWS rows or fewer. A longer one keeps its line with the call: agents search it,
 *   read its end (the totals) or need its first rows only. Its first 60 or 120 rows in every answer cost the
 *   open-ended runs 2.5% and 6% more tokens for one turn saved in 16 answers.
 * - alone in the main window, at its top, with no popup: the hit list of a value help is no report (the field
 *   test's 501-row lists), and one row of it is all the agent takes.
 * - no error, warning or termination in the status bar: the agent reads SAP's message first, and a scroll is a
 *   request to SAP.
 * - no NOTE line: SAP still working on a step (the screen is from before it), its answer lost, a session that has
 *   ended, a box over it. Nothing is sent to such a screen.
 * - Web GUI's grids are left as they are: under the same rule 6 of 16 were read next (lists: 33 of 47), and the
 *   field test's tokens rose.
 *
 * The caller (act-engine.ts reportRows, batch-runner.ts) adds what the answer's text does not tell: the call's last
 * action ran, sent the screen to SAP, led to another screen, was no write, and its step is over (core/reads.ts mayGoOn).
 *
 * The answer stays true by taking the read's own lines: its note says which rows it read, where the list is
 * scrolled now and how rows are numbered, also when it read fewer than asked. The list's own line keeps the hints
 * the screen's view gives it (how rows are numbered, the action on a row by "row"), without the call: what the
 * agent had from the action's answer and from its own read, in one answer.
 *
 * A read whose rows do not go into the answer may have left the list scrolled: withReportRows answers undefined,
 * and the caller reads the screen again and answers that one (review of #342: the answer named rows at the top of
 * a list the failed read had left 13 lines down, and "row" 4 was another line).
 */
import { AT_TOP_NUMBERS } from "./compact.js";
import { LEFT_SCROLLED, PAST_THE_SCREEN } from "./rows.js";
import { WHOLE_SCREEN } from "./views.js";

/** A list with this many rows or fewer is read whole into the answer of the action that led to it. */
export const REPORT_ROWS = 60;

/**
 * The most characters of a list an answer takes in: some 10k tokens, about the model call the rows save (the
 * reads replayed added 750 to 6,550 characters to their answers). A wider list is read and found too long: it
 * keeps its line with the call.
 */
export const REPORT_CHARS = 16_000;

/** The read of a list's rows: the control and the range, as the list's line names it. */
export interface ReportRead {
  id: string;
  from: number;
  to: number;
  /** The rows (Web GUI) or lines below the title rows (SAP GUI) the list has. */
  total: number;
}

/**
 * A classic list's line with the call that reads all its rows, as view/compact.ts writes it (listRest, screenList):
 * `usr  list  56 rows (visible 13, below 17 title rows; all of them in one read: sap_look {...})` on Web GUI,
 * `usr  list  56 lines below its title rows (visible 13; all rows in one read: sap_look {...})` on SAP GUI.
 * A list that is scrolled says `, first N` after "visible": not matched.
 */
const LIST = /^(\S+) {2}list {2}(\d+) (?:rows|lines below its title rows) \(visible \d+(?:, below \d+ title rows)?; all (?:of them|rows) in one read: sap_look (\{[^{}]*\})\)/;

/** A message the agent reads before anything else is sent: the status bar's line, also as answers.ts withStatus adds it. */
const MESSAGE = /^(?:= )?(?:wnd\[0\]\/)?sbar {2}status {2}[EWA]: /;

/**
 * The read to make for an action's answer `shown`: the screen whole, with one classic list of REPORT_ROWS rows or
 * fewer whose line names the read of all its rows, no popup, no message to read first, and no NOTE (a screen from
 * before a step SAP is still working on, a lost answer, a session that ended). Undefined otherwise.
 */
export function reportRead(shown: string): ReportRead | undefined {
  if (!shown.startsWith(`${WHOLE_SCREEN}\n`)) return undefined;
  const lines = shown.split("\n");
  if (lines.some((l) => /^WINDOW wnd\[[1-9]\d*\]/.test(l) || l.startsWith("POPUP ") || l.startsWith("NOTE ") || MESSAGE.test(l))) return undefined;
  const lists = lines.filter((l) => /^\S+ {2}list {2}/.test(l));
  const m = lists.length === 1 ? LIST.exec(lists[0] ?? "") : null;
  if (!m) return undefined;
  const total = Number(m[2]);
  if (total > REPORT_ROWS) return undefined;
  let call: { id?: unknown; rows?: unknown };
  try {
    call = JSON.parse(m[3] ?? "") as typeof call;
  } catch {
    return undefined;
  }
  const range = /^(\d+)-(\d+)$/.exec(typeof call.rows === "string" ? call.rows : "");
  if (call.id !== m[1] || !range) return undefined;
  return { id: m[1] ?? "", from: Number(range[1]), to: Number(range[2]), total };
}

/** AT_TOP_NUMBERS (view/compact.ts) above rows that are not all on the screen: a cell id counts the rows on the screen only. */
const ON_SCREEN_NUMBERS = '"rows" and "row" in actions take these numbers, cell ids those of the rows on the screen (the note after the rows says which)';

/** A list's line without its hints, and its hints (`  (rows numbered ...)`, as view/compact.ts and the readers write them; "" when it has none). */
function headOf(line: string): [string, string] {
  const at = line.indexOf(")  (");
  return at < 0 ? [line, ""] : [line.slice(0, at + 1), line.slice(at + 1)];
}

/** Where the lines of list `id` are in a view: its own line and the lines under it (title rows, rows, a note). */
function block(lines: string[], id: string): [number, number] | undefined {
  const at = lines.findIndex((l) => l.startsWith(`${id}  list  `));
  if (at < 0) return undefined;
  let end = at + 1;
  while (end < lines.length && (lines[end] ?? "").startsWith("  ")) end++;
  return [at, end];
}

/**
 * The lines of list `id` as an answer shows them: what tells the same list on show again (Back from a line's
 * document) from another result, so that a list is read into an answer once. Its own line without its hints,
 * which a later view says in brief (view/views.ts hintsOnce). "" when the answer has no such list.
 */
export function listOnShow(shown: string, id: string): string {
  const lines = shown.split("\n");
  const at = block(lines, id);
  if (!at) return "";
  return [headOf(lines[at[0]] ?? "")[0], ...lines.slice(at[0] + 1, at[1])].join("\n");
}

/** How many title rows a list's line says the list has (Web GUI: "below 3 title rows"); undefined when it does not say. */
const titleRows = (line: string): number | undefined => {
  const n = /\bbelow (\d+) title rows?\b/.exec(headOf(line)[0])?.[1];
  return n === undefined ? undefined : Number(n);
};

/**
 * `shown` with the lines of list `id` (its own line, its title rows and the rows on show) replaced by those of
 * `read`, what sap_look with the list's id and rows answers: the list's line, its title rows, every row read and
 * the read's note. The list's line keeps the hints the screen's view gave it (how rows are numbered, the action on
 * a row by "row": models act on them, and later views of the screen say them "as explained before"); its counts are
 * the read's. The read's header and window lines are the answer's already.
 *
 * Undefined, and the answer is not this one, when `read`:
 * - holds no row of that list, or more than REPORT_CHARS characters of it;
 * - left the list where it stopped (it could not put it back): the rows on the screen are no longer the answer's;
 * - counts other title rows than the screen's view (Web GUI): "row" in actions takes the view's numbers, and the
 *   read's would be one off.
 */
export function withReportRows(shown: string, id: string, read: string): string | undefined {
  const mine = shown.split("\n");
  const theirs = read.split("\n");
  const [a, b] = [block(mine, id), block(theirs, id)];
  if (!a || !b) return undefined;
  const got = theirs.slice(b[0], b[1]);
  if (!got.some((l) => /^ {2}row \d+/.test(l)) || got.reduce((n, l) => n + l.length + 1, 0) > REPORT_CHARS) return undefined;
  // The read's notes are its lines in brackets; a row's own text is never looked at.
  if (got.some((l) => l.startsWith("  (") && l.includes(LEFT_SCROLLED))) return undefined;
  const [screen, line] = [mine[a[0]] ?? "", got[0] ?? ""];
  const [was, now] = [titleRows(screen), titleRows(line)];
  if (was !== undefined && now !== undefined && was !== now) return undefined;
  // The read's own line still says "scroll for the others" (Web GUI): the rows that follow are the others.
  const counts = headOf(line)[0].replace("; scroll for the others)", ")");
  // SAP GUI: the screen's hint names cell ids for every row. With rows from further down under it, it says which.
  const past = got.some((l) => l.startsWith("  (") && l.includes(PAST_THE_SCREEN));
  const hints = headOf(screen)[1] || headOf(line)[1];
  got[0] = `${counts}${past ? hints.replace(AT_TOP_NUMBERS, ON_SCREEN_NUMBERS) : hints}`;
  return [...mine.slice(0, a[0]), ...got, ...mine.slice(a[1])].join("\n");
}
