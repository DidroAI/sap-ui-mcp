/**
 * The screen at the end of a batch, after look steps that read it: what they
 * printed is not printed again. The field test of 2026-12-15 (Opus 5.5,
 * Fable 5.2: 9 of 64 runs) found the whole screen after a batched look
 * repeated the rows the look had just returned, with overlapping row ranges
 * that "could confuse row numbering".
 *
 * Only for a screen that did not change since the look (the caller compares
 * the views), and only in a whole view (a diff is short already):
 * - a look of the whole screen (`full`, no id, rows or query): the answer is
 *   one line, "unchanged since step N";
 * - a look of one control (`id`, no query, no cols): the rows of that
 *   control that the look printed as the view has them (same number, same
 *   cells) are left out of the view, with a line that says which and where
 *   they are. Its other lines (its legend, rows the look did not read or read
 *   otherwise, the line that says how to read the rest) stay. A look with
 *   cols printed some cells only; a classic list numbers its rows otherwise in
 *   a look and in the view: those leave the view as it was.
 *
 * What the agent is given is shorter; what the server remembers of the view
 * (views.ts, for the next diff) is the view as read.
 */
import { endsWithId, names } from "../core/ids.js";
import type { ReadArgs } from "../core/reads.js";
import { WHOLE_SCREEN } from "./views.js";

/** A look step of a batch: its number, what it asked, and what it answered. */
export interface LookStep {
  n: number;
  read: ReadArgs;
  text: string;
}

/** The number of a row line ("  row 12: ...", "  row 12 (selected): ..."), if it is one. */
const rowOf = (line: string): string | undefined => /^ +row (\d+)\b/.exec(line)?.[1];
/** A Fiori row's id: `ColumnListItem #__clone12 row: ...` in a view, `row 3 #__clone12: ...` in a read. */
const fioriRowOf = (line: string): string | undefined => (/\brow\b/.test(line) ? /(?:^|\s)#([^\s:]+)/.exec(line)?.[1] : undefined);
const indentOf = (line: string): number => line.length - line.trimStart().length;
/** A Fiori row's cells: after `row: ` in a view, after `#id: ` in a read. */
const fioriCells = (line: string): string => /(?:\brow|#[^\s:]+): (.*)$/.exec(line)?.[1] ?? "";
/** A classic list: a look numbers its lines below the title rows, the view may number screen rows. */
const LIST_HEAD = /^\S+ {2}list {2}/;

/** Does this view line stand for the control `want` (its id as the agent sent it: a handle, a whole id, "#id")? */
function heads(line: string, want: string, fiori: boolean): boolean {
  if (fiori) {
    const bare = want.replace(/^#/, "");
    return new RegExp(`(?:^|\\s)#${bare.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[\\s:]|$)`).test(line.trim());
  }
  if (line.startsWith(" ")) return false;
  const got = line.split("  ", 1)[0] ?? "";
  if (!got || got.startsWith("WINDOW ")) return false;
  return got === want || endsWithId(got, want) || names(want, got);
}

/**
 * `shown` (an action's answer for the screen, WHOLE_SCREEN first) with what the `looks` printed left out; the
 * looks are those of this batch on the screen `shown` is of, unchanged since. `shown` as it was otherwise.
 */
export function sinceLooks(shown: string, looks: readonly LookStep[]): string {
  if (!looks.length || !shown.startsWith(`${WHOLE_SCREEN}\n`)) return shown;
  const whole = [...looks].reverse().find((l) => l.read.full === true && !l.read.id && !l.read.rows && !l.read.cols && l.read.query === undefined);
  if (whole) return `The screen is unchanged since step ${whole.n}, which showed it whole.`;
  let lines = shown.split("\n");
  const fiori = (lines[1] ?? "").startsWith("FIORI");
  for (const look of looks) {
    const want = look.read.id;
    if (!want || look.read.query !== undefined || look.read.cols !== undefined) continue;
    const readLines = look.text.split("\n");
    // A row is left out only when the look printed it as the view has it: the same line, or a Fiori row's same cells.
    const rows = new Set(readLines.filter((l) => rowOf(l) !== undefined).map((l) => l.trim()));
    const fioriRows = new Map<string, string>();
    for (const l of fiori ? readLines : []) {
      const id = fioriRowOf(l);
      if (id !== undefined) fioriRows.set(id, fioriCells(l));
    }
    if (!rows.size && !fioriRows.size) continue;
    const at = lines.findIndex((l, i) => i > 0 && heads(l, want, fiori));
    if (at < 0 || (!fiori && LIST_HEAD.test(lines[at] ?? ""))) continue;
    const depth = indentOf(lines[at] ?? "");
    const kept: string[] = [];
    const gone: number[] = [];
    let place = -1;
    let j = at + 1;
    for (; j < lines.length; j++) {
      const l = lines[j] ?? "";
      if (!l.trim() || indentOf(l) <= depth) break;
      const row = rowOf(l);
      const fioriRow = fiori ? fioriRowOf(l) : undefined;
      if ((row !== undefined && rows.has(l.trim())) || (fioriRow !== undefined && fioriRows.get(fioriRow) === fioriCells(l))) {
        if (place < 0) place = kept.length;
        gone.push(row !== undefined ? Number(row) : Number.NaN);
        continue;
      }
      kept.push(l);
    }
    if (!gone.length) continue;
    const numbered = gone.every((r) => !Number.isNaN(r));
    const from = Math.min(...gone);
    const to = Math.max(...gone);
    const which = numbered && to - from + 1 === gone.length ? (from === to ? `row ${from}` : `rows ${from} to ${to}`) : `${gone.length} row${gone.length === 1 ? "" : "s"}`;
    const pad = " ".repeat(indentOf(lines[at + 1] ?? "") || depth + 2);
    kept.splice(place, 0, `${pad}(${which}: unchanged since step ${look.n}, which read ${gone.length === 1 ? "it" : "them"} above)`);
    lines = [...lines.slice(0, at + 1), ...kept, ...lines.slice(j)];
  }
  return lines.join("\n");
}
