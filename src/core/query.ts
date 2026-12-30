/**
 * A view searched, not read whole: `sap_look` with "query" answers the lines that hold the text (or a part of
 * an id), with the lines around them that say where they are. As an agent of Playwright CLI greps its
 * snapshot files (bench 2026-12-08: 87.5% passed by reading snapshots in parts), without a second look at a
 * long object page.
 *
 * Every surface prints its view in the same shape (docs/concepts/screen-view.md): a header line, then one
 * line per control, and a line indented under another belongs to it (Fiori nesting; the rows of a grid,
 * table, tree or list under the control's line). So a match keeps:
 * - the header, each `WINDOW` and `PAGE` line, the status bar, and Fiori's `DRAFT` and `SCROLL` lines: where the
 *   session is, what SAP said, and that the page goes on past what was read;
 * - the lines above it that are less indented: its containers (section, form, table, popup). A Fiori full view
 *   nests some 20 deep: the two nearest are kept, and those further up only when they carry a title;
 * - a `... N more rows` line of a control it keeps: the rows the view did not read are not "no match".
 * A line's data binding (`{ctx:...}`, `{value:...}`, on every line of a Fiori full view) is not searched, and
 * is left off a container's line.
 *
 * A Fiori page is searched whole, also the part scrolled away (bench 2026-12-08, MD-01: 29 of 167 searches missed a
 * field drawn below the viewport, and the agent scrolled and searched again). Such a line ends with OFF_SCREEN's
 * mark, and the answer says how to bring it into view in one action.
 */
import { MAX_READ_ROWS } from "./reads.js";
import { ActionError } from "./types.js";

/** A text without the quotes around it; a scan, not a regular expression (one with "+$" is slow on many quotes). */
function unquoted(t: string): string {
  const q = (c: string | undefined) => c === '"' || c === "'" || c === "`";
  let a = 0;
  let b = t.length;
  while (a < b && q(t[a])) a++;
  while (b > a && q(t[b - 1])) b--;
  return t.slice(a, b);
}

/**
 * The terms of a query: "a|b" is either; "a b" is a line that holds both, in any order (field test 2026-12-15: "DISMM
 * DISLS BESKZ" was taken as one text and matched nothing); a quoted term is one text. Each is matched in any case.
 */
function termsOf(query: string): string[][] {
  const terms = query
    .split("|")
    .map((t) => {
      const q = t.trim();
      const quoted = /^["'`].*["'`]$/.test(q) && q.length > 1;
      const text = unquoted(q).trim().toLowerCase();
      return quoted ? [text] : text.split(/\s+/);
    })
    .map((words) => words.filter(Boolean))
    .filter((words) => words.length);
  if (!terms.length) throw new ActionError('"query" is a text to find in the view, e.g. "Payment Terms", or a part of an id; "a|b" finds either.');
  return terms;
}

/** Does `low` (lowercased) hold one of the terms: every word of it? */
const holds = (terms: string[][], low: string): boolean => terms.some((words) => words.every((w) => low.includes(w)));

/** A table or grid line whose control has rows the view did not read: `tbl  table  rows 328 (visible 16)`. */
const PART_READ = /^(\S+) {2}(?:table|grid) {2}rows (\d+) \(visible (\d+)/;

const indent = (l: string): number => /^ */.exec(l)?.[0].length ?? 0;

/** The mark at the end of a line drawn outside the viewport (fiori/page/look.ts, a look with `page`): where it is. */
export const OFF_SCREEN = / \(off screen: (above|below|aside)\)$/;

/** A line without its data binding at the end: `{ctx:/C_X(...)}`, `{value:Field ctx:...}`; nor the off-screen mark. */
const unbound = (l: string): string => l.replace(OFF_SCREEN, "").replace(/ \{[a-zA-Z]+:[^{}]*\}$/, "");

/** The id a line of a view names: `#handle` (compact) or `id=...` (Fiori's full view). */
const idOf = (l: string): string | undefined => /(?:^|\s)(?:#|id=)(\S+)/.exec(l.trim())?.[1];

/** A line that says where the session is or what SAP said: kept whatever the query. */
const isFrame = (l: string, i: number): boolean =>
  i === 0 || /^(WINDOW|PAGE|DRAFT|SCROLL|MESSAGES|STATUS) /.test(l) || /^(?:wnd\[\d+\]\/)?sbar {2}status {2}/.test(l);

/** What a frame line is, for an answer: "the status bar", "the PAGE line", "the header". */
const frameName = (l: string, i: number): string => (i === 0 ? "the header" : /^(?:wnd\[\d+\]\/)?sbar /.test(l) ? "the status bar" : `the ${l.split(" ", 1)[0]} line`);

/** The rows a control's view did not read: "  ... 68 more rows (shown: ...)". */
const isMore = (l: string): boolean => /^ +\.\.\. \d+ more /.test(l);

export interface QueryResult {
  /** The answer: a `QUERY` line, then the lines kept. */
  text: string;
  /** The lines that hold the query. */
  found: number;
}

/**
 * The lines of `view` that hold one of the query's terms, with their frame and containers, in the view's
 * order; the first line says how many matched. With none, the frame and what to do instead (`full`: the view
 * searched was the full one already; `both`: the compact and the full one were, `view` is the compact one; `read`: `view`
 * is a control's rows as read by id and rows, so its table line's "rows N (visible M)" says nothing of what was searched). Words no
 * line holds together: the lines with any of them, unless `anyWords` is false (another view is searched first).
 */
export function searchView(view: string, query: string, opts: { full?: boolean; both?: boolean; anyWords?: boolean; read?: boolean } = {}): QueryResult {
  const terms = termsOf(query);
  const lines = view.split("\n");
  const keep = new Map<number, string>();
  let found = 0;
  let counted = 0;
  const matched: number[] = [];
  /** The kept frame lines that hold the query: not counted as found (a search for a field goes on in the full view). */
  const framed: string[] = [];
  lines.forEach((l, i) => {
    if (!l.trim()) return;
    if (isFrame(l, i)) {
      keep.set(i, l);
      if (holds(terms, l.toLowerCase())) framed.push(frameName(l, i));
      return;
    }
    counted++;
    const low = unbound(l).toLowerCase();
    if (!holds(terms, low)) return;
    found++;
    matched.push(i);
    keep.set(i, l);
    // Its containers: each line above less indented than the one before; past the two nearest, those with a title.
    let near = 0;
    for (let k = i - 1, at = indent(l); k >= 0 && at > 0; k--) {
      const c = lines[k] as string;
      if (!c.trim() || indent(c) >= at) continue;
      at = indent(c);
      near++;
      if (keep.has(k)) continue;
      const off = OFF_SCREEN.exec(c)?.[0] ?? "";
      const shown = unbound(c) + off;
      if (near <= 2 || shown.includes('"')) keep.set(k, shown);
    }
  });
  // The rows a kept control did not show: its "... more" line (the line's parent is kept).
  lines.forEach((l, i) => {
    if (!isMore(l) || keep.has(i)) return;
    for (let k = i - 1; k >= 0; k--) {
      const c = lines[k] as string;
      if (!c.trim() || indent(c) >= indent(l)) continue;
      if (keep.has(k)) keep.set(i, l);
      return;
    }
  });
  const q = JSON.stringify(query.trim());
  // Words that no one line holds together: the lines that hold any of them, as "a|b" asks (an agent listing the fields
  // it wants, "DISMM DISLS BESKZ", meant that).
  const words = [...new Set(terms.flat())];
  if (!found && opts.anyWords !== false && terms.some((t) => t.length > 1) && words.length > 1) {
    const any = searchView(view, words.join("|"), opts);
    if (any.found) return { found: any.found, text: any.text.replace(/^QUERY "[^\n]*?": /, `QUERY ${q}: no line holds all of its words; the lines with any of them (${JSON.stringify(words.join("|"))}): `) };
  }
  // Tables the view holds only some rows of: a search of the view did not see the others (field test 2026-12-15:
  // "Sold-To" was row 30 of SE16N's 328 fields, 16 on screen). Said when nothing matched, or a match is in one.
  // Not after a read of the rows (sap_look id+rows): that read is the call the hint would name.
  const partRead = lines.flatMap((l, i) => {
    const m = opts.read ? null : PART_READ.exec(l);
    if (!m || Number(m[3]) >= Number(m[2]) || (found && !keep.has(i))) return [];
    const n = Number(m[2]);
    const rows = `0-${Math.min(n, MAX_READ_ROWS) - 1}`;
    return [`${m[1]} shows ${m[3]} of its ${n} rows: {"id":"${m[1]}","rows":"${rows}","query":${q}} searches ${n > MAX_READ_ROWS ? `rows ${rows}` : "them all"}`];
  });
  // A grid or list whose view ends in "... N more rows (...): sap_look {...} reads them": that read, searched.
  if (!found)
    for (const l of lines) {
      const call = isMore(l) ? /sap_look (\{"id":"[^"]+","rows":"[^"]+"\}) reads them/.exec(l)?.[1] : undefined;
      const more = call && /^ +\.\.\. (\d+) more /.exec(l)?.[1];
      if (!call || !more) continue;
      // The call reads a range (200 rows at most, one of two when the stub offers two): the rows it searches, named.
      const { id, rows } = JSON.parse(call) as { id: string; rows: string };
      const [from = 0, to = from] = rows.split("-").map(Number);
      const all = to - from + 1 >= Number(more);
      partRead.push(`${id} has ${more} more rows: ${call.slice(0, -1)},"query":${q}} searches ${all ? "them" : `rows ${rows}`}`);
    }
  const unread = partRead.length ? ` Only the rows on screen were searched: ${partRead.slice(0, 2).join("; ")}.` : "";
  if (!found) {
    // Where else to look on a Fiori object page: its sections.
    lines.forEach((l, i) => {
      if (l.startsWith("SECTIONS ")) keep.set(i, l);
    });
  }
  const shown = [...keep.entries()].sort((a, b) => a[0] - b[0]).map(([, l]) => l);
  if (!found) {
    const wider = opts.full ? "" : `, or {"full":true,"query":${q}} (every id)`;
    const of = opts.both ? "the compact or the full view" : `${counted}`;
    const unloaded = unloadedSections(lines, query.trim());
    // "Required=X" here is a text, not a value in a column: a Fiori table, a view without an id (SAP-151).
    const filter = query.split("|").some((t) => /^[^=\s][^=]*=/.test(unquoted(t.trim()))) ? ` A "<column>=<value>" term is searched as text here: it is a row filter only with the id of a grid, table control, tree or list.` : "";
    // Only a line kept whatever the query holds it (bench 2026-12-09, P2P-01: "sbar" answered "no line matches" above
    // the status bar it named): said so, not "no line".
    const only = [...new Set(framed)];
    const none = only.length ? `only ${only.join(" and ")} matches (below); no other line of ${of} does` : `no line of ${of} matches. Try a shorter word or a part of an id${wider}`;
    return { found, text: `QUERY ${q}: ${none}; without "query", the whole view.${filter}${unread}${unloaded}\n${shown.join("\n")}` };
  }
  const where = offScreenHint(matched.map((i) => lines[i] as string));
  return { found, text: `QUERY ${q}: ${found} of ${counted} lines match, shown with their containers; without "query", the whole view.${where}${unread}\n${shown.join("\n")}` };
}

/** A table whose object-page section has not loaded its rows (fiori/page/look.ts tableLoad). */
const UNLOADED = /\(rows not loaded yet\b/;

/**
 * The sections of a Fiori object page whose tables have not loaded their rows (the page loads a section when it is
 * scrolled to or selected): a search finds nothing in them yet (live 2026-12-08, Manage Customer Master: "1710" in
 * Sales Areas and Company Codes). Which ones, and the one call that loads one and searches again.
 */
function unloadedSections(lines: string[], query: string): string {
  const titles: string[] = [];
  /** The selected section loads as it is scrolled through: another is the one to select. */
  const selected: string[] = [];
  lines.forEach((l, i) => {
    if (!UNLOADED.test(l)) return;
    for (let k = i - 1, at = indent(l); k >= 0; k--) {
      const c = lines[k] as string;
      if (!c.trim() || indent(c) >= at) continue;
      at = indent(c);
      const t = /ObjectPageSection\b.*?(?:"|title=")([^"]+)"/.exec(c)?.[1];
      if (t) {
        if (!titles.includes(t)) titles.push(t);
        if (/\(selected\)/.test(c)) selected.push(t);
        break;
      }
      if (!at) break;
    }
  });
  if (!titles.length) return "";
  const call = JSON.stringify({ actions: [{ do: "select", id: titles.find((t) => !selected.includes(t)) ?? titles[0] }, { do: "look", query }] });
  return ` The tables of ${titles.length === 1 ? "section" : "sections"} ${titles.join(", ")} have not loaded their rows yet: sap_act ${call} loads one and searches again.`;
}

/**
 * Matches drawn outside the viewport: that they are, and the one action that brings the first into view. An action
 * takes their ids as they are (the driver scrolls to the control it acts on).
 */
function offScreenHint(matched: string[]): string {
  const off = matched.filter((l) => OFF_SCREEN.test(l));
  if (!off.length) return "";
  const where = [...new Set(off.map((l) => OFF_SCREEN.exec(l)?.[1]))].join(" and ");
  const who = off.length === matched.length ? (off.length === 1 ? "It is" : "All are") : `${off.length} ${off.length === 1 ? "is" : "are"}`;
  const id = off.map(idOf).find(Boolean);
  const to = id ? `; {"do":"scroll","id":${JSON.stringify(id)},"how":"to"} brings ${off.length > 1 ? "the first" : "it"} into view` : "";
  return ` ${who} off screen (${where}): actions take ${off.length > 1 ? "their ids" : "its id"} as shown${to}.`;
}

/** `searchView`'s answer. */
export const queryView = (view: string, query: string, opts: { full?: boolean; both?: boolean; read?: boolean } = {}): string => searchView(view, query, opts).text;
