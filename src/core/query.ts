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
 */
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

/** The terms of a query: "a|b" is either, each matched in any case. */
function termsOf(query: string): string[] {
  const terms = query
    .split("|")
    .map((t) => unquoted(t.trim()).trim().toLowerCase())
    .filter(Boolean);
  if (!terms.length) throw new ActionError('"query" is a text to find in the view, e.g. "Payment Terms", or a part of an id; "a|b" finds either.');
  return terms;
}

const indent = (l: string): number => /^ */.exec(l)?.[0].length ?? 0;

/** A line without its data binding at the end: `{ctx:/C_X(...)}`, `{value:Field ctx:...}`. */
const unbound = (l: string): string => l.replace(/ \{[a-zA-Z]+:[^{}]*\}$/, "");

/** A line that says where the session is or what SAP said: kept whatever the query. */
const isFrame = (l: string, i: number): boolean =>
  i === 0 || /^(WINDOW|PAGE|DRAFT|SCROLL|MESSAGES|STATUS) /.test(l) || /^(?:wnd\[\d+\]\/)?sbar {2}status {2}/.test(l);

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
 * searched was the full one already).
 */
export function searchView(view: string, query: string, opts: { full?: boolean } = {}): QueryResult {
  const terms = termsOf(query);
  const lines = view.split("\n");
  const keep = new Map<number, string>();
  let found = 0;
  let counted = 0;
  lines.forEach((l, i) => {
    if (!l.trim()) return;
    if (isFrame(l, i)) {
      keep.set(i, l);
      return;
    }
    counted++;
    const low = unbound(l).toLowerCase();
    if (!terms.some((t) => low.includes(t))) return;
    found++;
    keep.set(i, l);
    // Its containers: each line above less indented than the one before; past the two nearest, those with a title.
    let near = 0;
    for (let k = i - 1, at = indent(l); k >= 0 && at > 0; k--) {
      const c = lines[k] as string;
      if (!c.trim() || indent(c) >= at) continue;
      at = indent(c);
      near++;
      if (keep.has(k)) continue;
      const shown = unbound(c);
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
  if (!found) {
    // Where else to look on a Fiori object page: its sections.
    lines.forEach((l, i) => {
      if (l.startsWith("SECTIONS ")) keep.set(i, l);
    });
  }
  const shown = [...keep.entries()].sort((a, b) => a[0] - b[0]).map(([, l]) => l);
  if (!found) {
    const wider = opts.full ? "" : `, or {"full":true,"query":${q}} (every id)`;
    return { found, text: `QUERY ${q}: no line of ${counted} matches. Try a shorter word or a part of an id${wider}; without "query", the whole view.\n${shown.join("\n")}` };
  }
  return { found, text: `QUERY ${q}: ${found} of ${counted} lines match, shown with their containers; without "query", the whole view.\n${shown.join("\n")}` };
}

/** `searchView`'s answer. */
export const queryView = (view: string, query: string, opts: { full?: boolean } = {}): string => searchView(view, query, opts).text;
