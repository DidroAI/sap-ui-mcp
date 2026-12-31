/**
 * Web GUI trees: a walk down a path of node texts, and what an expand shows
 * (SAP-138). The tree's nodes are read from the page (page/tree.ts treeRows),
 * drawn or not; each step is an action the reader runs as it runs any other.
 */
import { pathSteps } from "../../guard/action.js";
import { matchNamed } from "../../core/match.js";
import { ActionError, type Action } from "../../core/types.js";
import { evalLs } from "./controls.js";
import { scrollTo } from "./lists.js";
import type { WebGuiSession } from "./session.js";
import { scrollControl } from "./page/grid.js";
import { type TreeRead, type TreeRow, treeRows } from "./page/tree.js";

const norm = (s: string) => s.replace(/[\s ]+/g, " ").trim().toLowerCase();

/** The nodes one level below `parent` (the top level without one), in their order, among the nodes read. */
export function childrenOf(rows: TreeRow[], parent: TreeRow | undefined): TreeRow[] {
  const below = parent ? rows.slice(rows.findIndex((r) => r.at === parent.at) + 1) : rows;
  const end = parent ? below.findIndex((r) => r.depth <= parent.depth) : -1;
  const own = end < 0 ? below : below.slice(0, end);
  const level = Math.min(...own.map((r) => r.depth));
  return own.filter((r) => r.depth === level);
}

/**
 * The node of `pool` a step of a path names: the same text or key, else the only one whose text starts with it, else
 * the only one whose text holds it; the nodes when several fit. `keyed`: where a key is looked for (the first step may
 * name a node below the top): a node with that very key goes before a text that only holds it.
 */
export function nodeNamed(pool: TreeRow[], text: string, keyed: TreeRow[] = pool): TreeRow | TreeRow[] | undefined {
  const want = norm(text);
  for (const fits of [(t: string) => t === want, (t: string) => t.startsWith(want), (t: string) => t.includes(want)]) {
    let found = keyed.filter((r) => norm(r.key) === want || (pool.includes(r) && fits(norm(r.text))));
    // A key found outside the pool: a node there with that very text fits as well.
    if (found.some((r) => !pool.includes(r))) found = keyed.filter((r) => exact(r, want));
    // Rows of one node (the same key and text) are that node once.
    const hits = found.filter((r, i) => !(r.key && found.slice(0, i).some((x) => x.key === r.key && x.text === r.text)));
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) return hits;
  }
  return undefined;
}

const listed = (rows: TreeRow[]) => `${rows.slice(0, 25).map((r) => `"${r.text}"`).join(", ")}${rows.length > 25 ? ", ..." : ""}`;

/** A step names a node by its whole text or its key. */
const exact = (r: TreeRow, want: string) => norm(r.text) === want || (!!r.key && norm(r.key) === want);

/** The nodes an ambiguous error lists at most. */
const FITS_SHOWN = 10;

/**
 * Several nodes fit step `text`: each with its key as a path step takes it, its line, and its text when that is not
 * the step's own; then what to write, which must work: the whole text only when the texts differ (GitHub #273: a menu
 * with three folders of one name). `unread`: more nodes may fit than were read.
 */
export function severalFit(text: string, hits: TreeRow[], where: string, unread = false): string {
  const want = norm(text);
  const same = hits.every((h) => norm(h.text) === want);
  const one = (h: TreeRow) => {
    const name = [...(same ? [] : [`"${h.text}"`]), ...(h.key ? [`key "${h.key}"`] : [])].join(" ");
    return name ? `${name} (row ${h.at})` : `row ${h.at}`;
  };
  const list = `${hits.slice(0, FITS_SHOWN).map(one).join(", ")}${hits.length > FITS_SHOWN ? ` and ${hits.length - FITS_SHOWN} more` : ""}`;
  const differ = new Set(hits.map((h) => norm(h.text))).size === hits.length;
  const advice = hits.some((h) => h.key.includes(">") || (h.key && norm(h.key) === want))
    ? // The step is one node's key and another one's text, or a key holds ">", which parts the steps.
      'Scroll to the row of the one meant, then give its key as "node", without "path".'
    : hits.some((h) => !h.key)
      ? !hits.some((h) => hits.some((o) => o !== h && norm(o.text).startsWith(norm(h.text))))
        ? "Write the whole text of the one meant."
        : "This page gives them no key, so they cannot be told apart here: ask the user to open the one meant."
      : differ
        ? 'Write the whole text of the one meant, or its key, as this step of "path".'
        : 'Write the key of the one meant as this step of "path".';
  return `tree path: "${text}" fits ${unread ? "at least " : ""}${hits.length} nodes ${where}: ${list}. ${advice}`;
}

async function rowsOf(session: WebGuiSession, sid: string): Promise<TreeRead> {
  const read = await evalLs(session, treeRows, { sid });
  if (typeof read === "string") throw new ActionError(read);
  return read;
}

/**
 * Node `node` of tree `sid` as the page holds it now, by its key; with `line`, the node on that line (one the page gives
 * no key, nodeByText). Undefined when the page does not hold it.
 */
export async function treeNode(session: WebGuiSession, sid: string, node: string, line?: number): Promise<TreeRow | undefined> {
  const { rows } = await rowsOf(session, sid);
  const want = norm(node);
  return rows.find((r) => (line !== undefined ? r.at === line : norm(r.key) === want));
}

/**
 * The node of tree `sid` whose text is `text`, as the view shows it ("Dresden | 1,000": the node's own text comes
 * first), else the only one whose text starts with it, among the nodes the page holds. Nodes that share the text: the
 * one on screen, else the first one ("path" tells them apart). Texts that differ are refused, with the nodes that fit;
 * so is the start of a text (`part`) while the page does not hold every line: a node further down may have it as its
 * whole text. Undefined when none fits, or when `text` is the key of a node the page holds no row of.
 */
export async function nodeByText(session: WebGuiSession, sid: string, text: string): Promise<(TreeRow & { part: boolean }) | undefined> {
  const { rows, total, keys } = await rowsOf(session, sid);
  if (keys?.some((k) => norm(k) === norm(text)) && !rows.some((r) => norm(r.key) === norm(text))) return undefined;
  const named = rows.map((r) => ({ key: r.key, texts: [r.text] }));
  const whole = matchNamed(named, text, "start");
  const { hits, several } = whole.hits.length || !text.includes(" | ") ? whole : matchNamed(named, text.split(" | ")[0] ?? "", "start");
  const fit = hits.map((i) => rows[i] as TreeRow);
  if (new Set(fit.map((r) => norm(r.text))).size > 1)
    throw new ActionError(`"${text}" fits ${fit.length} nodes of ${sid}: ${several}. Give the key of the one meant, or its whole text.`);
  const hit = fit.find((r) => r.drawn) ?? fit[0];
  if (!hit) return undefined;
  const part = ![text, text.split(" | ")[0] ?? ""].some((t) => norm(t) === norm(hit.text));
  const unread = part ? linesFrom(rows, 0, undefined, total).unread : undefined;
  // A tree without a scrollbar has all its lines on the page.
  if (unread !== undefined && !String(await evalLs(session, scrollControl, { sid, to: "here" })).startsWith("all rows"))
    throw new ActionError(
      `"${text}" is only the start of node "${hit.text}"${hit.key ? ` (${hit.key})` : ""} of ${sid}, and the page does not hold the rows from ${unread} on, where another node may be named so. Give ${hit.key ? "the key of the one meant" : "the whole text of the one meant"}, or its "path".`,
    );
  return { ...hit, part };
}

/**
 * The lines of `rows` from line `from` on without a gap, up to the first line at `depth` or above it (the end of a
 * node's own lines), and the first line not held (undefined when none is missing). Lines past a gap are left out:
 * whose nodes they are is not known.
 */
export function linesFrom(rows: TreeRow[], from: number, depth: number | undefined, total: number): { lines: TreeRow[]; unread: number | undefined } {
  const lines: TreeRow[] = [];
  let at = from;
  for (const r of rows) {
    if (r.at < at) continue;
    if (r.at > at) return { lines, unread: at };
    if (depth !== undefined && r.at > from && r.depth <= depth) return { lines, unread: undefined };
    lines.push(r);
    at++;
  }
  return { lines, unread: at < total ? at : undefined };
}

/** Pages turned at most to find a step's node, and after a node with its whole text or key was found, to see whether another one fits too. */
const PAGES = 30;
const PAGES_AFTER = 10;

interface Step {
  hit: TreeRow | TreeRow[] | undefined;
  /** The nodes the step was looked for among, and every line read. */
  pool: TreeRow[];
  rows: TreeRow[];
  /** The first line that could hold another node that fits, and was not read. */
  unread: number | undefined;
  /** The lines the page holds now, and whether the tree was scrolled. */
  now: TreeRow[];
  moved: boolean;
}

/**
 * The node step `text` names under `parent` (at the top without one). The page may hold only the lines it draws: its
 * pages are turned until every node there was read, also after one fits, since a second one with the same text may
 * stand further down (GitHub #273). `before`: lines read by the step before, when nothing was opened since.
 */
async function findStep(session: WebGuiSession, sid: string, text: string, parent: TreeRow | undefined, before: TreeRow[]): Promise<Step> {
  const want = norm(text);
  const held = new Map(before.map((r) => [r.at, r]));
  const read = async () => {
    const now = await rowsOf(session, sid);
    for (const r of now.rows) held.set(r.at, r);
    return now;
  };
  let { total, tops, rows: now } = await read();
  let found = 0;
  let moved = false;
  // A tree without a scrollbar has all its lines on the page.
  let whole = false;
  for (let page = 0; ; page++) {
    const rows = [...held.values()].sort((x, y) => x.at - y.at);
    let { lines, unread } = linesFrom(rows, parent?.at ?? 0, parent?.depth, total);
    if (whole) [lines, unread] = [rows, undefined];
    const pool = !parent && tops ? rows.filter((r) => tops?.includes(r.at)) : childrenOf(lines, parent);
    // The first text may name a node below the top (SPRO's top node is the guide itself): any line read counts.
    const hit = nodeNamed(pool, text, parent ? pool : rows) ?? (parent ? undefined : nodeNamed(rows, text));
    const hits = [hit ?? []].flat();
    // A top node found by its whole text: only another top node could be meant too, and the tree says where those are.
    if (!parent && tops && hits.length && hits.every((h) => pool.includes(h) && norm(h.text) === want)) unread = tops.find((at) => !held.has(at));
    if (hits.some((h) => exact(h, want))) found++;
    const done: Step = { hit, pool, rows, unread, now, moved };
    if (unread === undefined || page >= PAGES || found > PAGES_AFTER) return done;
    const r = await scrollTo(session, sid, Math.max(0, unread - 1)).catch(() => "");
    if (typeof r === "string") {
      if (!r.startsWith("all rows")) return done;
      whole = true;
      continue;
    }
    moved = true;
    ({ total, tops, rows: now } = await read());
    // A tree that did not move holds nothing new.
    if (!held.has(unread)) return { ...done, now, moved };
  }
}

/**
 * A tree action with "path": each node on the path is found by its text or key among the children of the one before
 * it and expanded (one that is open already is left so), then the action's "how" is done on the last one (expand when
 * it says none). `act` runs one tree action as the reader runs it. Where not every line could be read, the answer says
 * which node was taken and from which row on another one may fit.
 */
export async function walkPath(session: WebGuiSession, sid: string, a: Action, act: (step: Action) => Promise<string>): Promise<string> {
  const steps = pathSteps(a.path);
  // Expand, unless the action says what to do on the last node: a "how", or an item of it ("col").
  const how = a.how ?? (a.col !== undefined && a.col !== "" ? "item" : "expand");
  let parent: TreeRow | undefined;
  let opened = false;
  let read: TreeRow[] = [];
  let notes = "";
  let moved = false;
  for (let i = 0; i < steps.length; i++) {
    const text = steps[i] as string;
    const step = await findStep(session, sid, text, parent, read);
    const { pool, rows, unread } = step;
    read = rows;
    moved ||= step.moved;
    const where = parent ? `under "${parent.text}"` : "at the top of the tree";
    if (!step.hit) {
      const blind = parent && opened && !pool.length ? ` The page shows no nodes below it, and it does not show nodes' expand state: sap_look shows the tree as it is now.` : "";
      const rest = unread === undefined ? "" : ` The rows from ${unread} on were not all read.`;
      throw new ActionError(`tree path: no node "${text}" ${where}${pool.length ? `; its nodes are ${listed(pool)}` : ""}.${rest}${i ? ` Expanded so far: ${steps.slice(0, i).join(" > ")}.` : ""}${blind}`);
    }
    if (Array.isArray(step.hit)) {
      const top = !!parent || step.hit.every((h) => pool.includes(h));
      throw new ActionError(severalFit(text, step.hit, top ? where : "in the tree", unread !== undefined));
    }
    const hit = step.hit;
    // A part of a text is no name while a node further down may have it as its whole text or key.
    if (unread !== undefined && !exact(hit, norm(text)))
      throw new ActionError(
        `tree path: "${text}" fits "${hit.text}"${hit.key ? ` key "${hit.key}"` : ""} (row ${hit.at}), but the rows from ${unread} on were not all read. Write its whole text${hit.key ? " or key" : ""} as this step of "path"; a node further down: scroll to it and give its key as "node".`,
      );
    if (unread !== undefined) notes += ` ("${text}": took ${hit.key ? `node ${hit.key}, ` : ""}row ${hit.at}; the rows from ${unread} on were not all read, and another node may fit)`;
    const last = i === steps.length - 1;
    if (!last && hit.state === "") throw new ActionError(`tree path: "${hit.text}" has no nodes below it, so "${steps[i + 1]}" is not under it.`);
    const node = hit.key || hit.text;
    // Its line may have left the page while the lines after it were read.
    const shown = async () => {
      if (!step.now.some((r) => r.at === hit.at)) await scrollTo(session, sid, hit.at).catch(() => "");
      session.view = undefined;
      if (hit.key) return;
      // Without a key the node is asked for by its text: another node with that text may be the one taken.
      const taken = await nodeByText(session, sid, hit.text);
      if (taken && taken.at !== hit.at) throw new ActionError(`tree path: "${hit.text}" (row ${hit.at}) has no key on this page, and row ${taken.at} starts with the same text: it cannot be told apart here. Ask the user to open it.`);
    };
    if (last && how !== "expand") {
      await shown();
      return `${await act({ ...a, path: undefined, node })} (path ${steps.join(" > ")})${notes}`;
    }
    // Expanded as the walk goes: a closed node, and one whose state the page does not show (GitHub #273).
    opened = hit.state === "?";
    if (hit.state === "+" || hit.state === "?") {
      // The node's state was just read from the page: a view read before the last step must not say otherwise.
      await shown();
      const said = await act({ do: "tree", id: sid, node, how: "expand" });
      const path = ` (path ${steps.slice(0, i + 1).join(" > ")})${notes}`;
      // The expand's own answer: a node that did not open ends the walk there, said as the expand said it (review F3: the
      // walk went on, and its answer claimed the path); the last one is answered as its expand, with the path.
      if (last || / still reads |No nodes show below it/.test(said)) return `${appendNote(said, path)}`;
      // Its nodes are new lines: those read before stand elsewhere now.
      read = [];
    } else if (last && moved) await scrollTo(session, sid, hit.at).catch(() => "");
    parent = hit;
  }
  return `tree expand along ${steps.join(" > ")}: node ${parent?.key || parent?.text}${notes}`;
}

/** `note` added to the first line of an answer, before the lines that follow it (a request note). */
export const appendNote = (done: string, note: string): string => {
  const at = done.indexOf("\n");
  return at < 0 ? `${done}${note}` : `${done.slice(0, at)}${note}${done.slice(at)}`;
};

/**
 * After an expand: when the node's new nodes run past the bottom of the
 * tree's frame, the tree is scrolled so that the node is its top line. The
 * view lists the lines on screen, and an expand's answer left out the nodes
 * below them (SAP-138, SAP Menu). A note for the answer; "" when nothing moved.
 */
export async function showChildren(session: WebGuiSession, sid: string, node: string): Promise<string> {
  const { rows, total } = await rowsOf(session, sid);
  const want = norm(node);
  const at = rows.findIndex((r) => norm(r.key) === want);
  const self = rows[at];
  // An open node, or one whose state the page does not show and whose next line it does not hold (GitHub #273).
  if (!self || !self.drawn || (self.state !== "-" && !(self.state === "?" && !self.shut))) return "";
  const drawn = rows.filter((r) => r.drawn);
  const first = drawn[0]?.at ?? 0;
  const lastDrawn = drawn.at(-1)?.at ?? self.at;
  if (self.at <= first) return "";
  // The node's own lines: those after it that are deeper, as far as the page holds them.
  let end = self.at;
  for (let j = at + 1; j < rows.length && (rows[j] as TreeRow).depth > self.depth && (rows[j] as TreeRow).at === end + 1; j++) end = (rows[j] as TreeRow).at;
  // They go on past the frame; or they reach its bottom and the page does not hold the line after it.
  const runsOn = end > lastDrawn || (end === lastDrawn && lastDrawn + 1 < total && !rows.some((r) => r.at === lastDrawn + 1));
  if (!runsOn) return "";
  const r = await scrollTo(session, sid, self.at).catch(() => "");
  if (typeof r === "string") return "";
  return ` (scrolled ${sid} to show its nodes: rows ${r.first} to ${Math.min(r.first + r.visible, r.total) - 1} of ${r.total} on screen)`;
}
