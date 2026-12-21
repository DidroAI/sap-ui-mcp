/**
 * Web GUI trees: a walk down a path of node texts, and what an expand shows
 * (SAP-138). The tree's nodes are read from the page (page.ts treeRows),
 * drawn or not; each step is an action the reader runs as it runs any other.
 */
import { pathSteps } from "../core/action.js";
import { ActionError, type Action } from "../core/types.js";
import { evalLs } from "./controls.js";
import { scrollTo } from "./lists.js";
import { type TreeRow, treeRows } from "./page.js";
import type { WebGuiSession } from "./session.js";

const norm = (s: string) => s.replace(/[\s ]+/g, " ").trim().toLowerCase();

/**
 * The nodes one level below `parent` (the top level without one), in their
 * order, among the nodes the page holds; `more` when they may go on past them.
 */
export function childrenOf(rows: TreeRow[], parent: TreeRow | undefined, total = 0): { kids: TreeRow[]; more: boolean } {
  if (!parent) {
    const top = Math.min(...rows.map((r) => r.depth));
    return { kids: rows.filter((r) => r.depth === top), more: false };
  }
  const below: TreeRow[] = [];
  let ended = false;
  for (const r of rows) {
    if (r.at <= parent.at) continue;
    if (r.depth <= parent.depth) {
      ended = true;
      break;
    }
    below.push(r);
  }
  const level = Math.min(...below.map((r) => r.depth));
  const last = rows.at(-1);
  return { kids: below.filter((r) => r.depth === level), more: !ended && !!last && last.at + 1 < total };
}

/** The node of `pool` a text names: the same text, else the only one that starts with it, else the only one that holds it. */
export function nodeNamed(pool: TreeRow[], text: string): TreeRow | TreeRow[] | undefined {
  const want = norm(text);
  for (const fits of [(t: string) => t === want, (t: string) => t.startsWith(want), (t: string) => t.includes(want)]) {
    // Rows of one node (the same key and text) are that node once.
    const hits = pool.filter((r, i) => (fits(norm(r.text)) || norm(r.key) === want) && !(r.key && pool.slice(0, i).some((x) => x.key === r.key && x.text === r.text)));
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) return hits;
  }
  return undefined;
}

const listed = (rows: TreeRow[]) => `${rows.slice(0, 25).map((r) => `"${r.text}"`).join(", ")}${rows.length > 25 ? ", ..." : ""}`;

async function rowsOf(session: WebGuiSession, sid: string): Promise<{ rows: TreeRow[]; total: number; known: boolean }> {
  const read = await evalLs(session, treeRows, { sid });
  if (typeof read === "string") throw new ActionError(read);
  return read;
}

/** Node `node` of tree `sid` (by its key, else its text) as the page holds it now; undefined when the page does not hold it. */
export async function treeNode(session: WebGuiSession, sid: string, node: string): Promise<TreeRow | undefined> {
  const { rows } = await rowsOf(session, sid);
  const want = norm(node);
  return rows.find((r) => norm(r.key) === want) ?? rows.find((r) => want && norm(r.text).startsWith(want.split(" | ")[0] ?? want));
}

/**
 * A tree action with "path": each node on the path is found by its text among
 * the children of the one before it and expanded (one that is open already is
 * left so), then the action's "how" is done on the last one (expand when it
 * says none). `act` runs one tree action as the reader runs it.
 */
export async function walkPath(session: WebGuiSession, sid: string, a: Action, act: (step: Action) => Promise<string>): Promise<string> {
  const steps = pathSteps(a.path);
  // Expand, unless the action says what to do on the last node: a "how", or an item of it ("col").
  const how = a.how ?? (a.col !== undefined && a.col !== "" ? "item" : "expand");
  let parent: TreeRow | undefined;
  let opened = false;
  for (let i = 0; i < steps.length; i++) {
    const text = steps[i] as string;
    let { rows, total } = await rowsOf(session, sid);
    let { kids: pool, more } = childrenOf(rows, parent, total);
    // The first text may name a node below the top (SPRO's top node is the guide itself).
    const find = () => nodeNamed(pool, text) ?? (parent ? undefined : nodeNamed(rows, text));
    let hit = find();
    // A tree that holds only the lines it draws: its pages are turned until the node shows or its nodes end.
    const seen = [...pool];
    const onwards = () => (parent ? more : ((rows.at(-1) as TreeRow | undefined)?.at ?? total) + 1 < total);
    for (let page = 0; !hit && onwards() && page < 30; page++) {
      const was = (rows.at(-1) as TreeRow).at;
      const r = await scrollTo(session, sid, was).catch(() => "");
      if (typeof r === "string") break;
      ({ rows, total } = await rowsOf(session, sid));
      // A tree that did not move holds nothing new.
      if (((rows.at(-1) as TreeRow | undefined)?.at ?? was) <= was) break;
      ({ kids: pool, more } = childrenOf(rows, parent, total));
      for (const k of pool) if (!seen.some((x) => x.at === k.at)) seen.push(k);
      hit = find();
    }
    pool = seen;
    const where = parent ? `under "${parent.text}"` : "at the top of the tree";
    if (!hit) {
      const blind = parent && opened && !pool.length ? ` The page shows no nodes below it, and it does not show nodes' expand state: sap_look shows the tree as it is now.` : "";
      throw new ActionError(`tree path: no node "${text}" ${where}${pool.length ? `; its nodes are ${listed(pool)}` : ""}.${i ? ` Expanded so far: ${steps.slice(0, i).join(" > ")}.` : ""}${blind}`);
    }
    if (Array.isArray(hit)) throw new ActionError(`tree path: "${text}" fits ${hit.length} nodes ${where}: ${listed(hit)}. Write the whole text of the one meant.`);
    hit = hit as TreeRow;
    const last = i === steps.length - 1;
    if (!last && hit.state === "") throw new ActionError(`tree path: "${hit.text}" has no nodes below it, so "${steps[i + 1]}" is not under it.`);
    const node = hit.key || hit.text;
    if (last && how !== "expand") {
      session.view = undefined;
      return `${await act({ ...a, path: undefined, node })} (path ${steps.join(" > ")})`;
    }
    // Expanded as the walk goes: a closed node, and one whose state the page does not show (GitHub #273).
    opened = hit.state === "?";
    if (hit.state === "+" || hit.state === "?") {
      // The node's state was just read from the page: a view read before the last step must not say otherwise.
      session.view = undefined;
      await act({ do: "tree", id: sid, node, how: "expand" });
    }
    parent = hit;
  }
  return `tree expand along ${steps.join(" > ")}: node ${parent?.key || parent?.text}`;
}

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
