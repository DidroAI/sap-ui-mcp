/**
 * Trees on a screen, read from its text view (the same lines on every
 * surface: `<id>  tree  ...`).
 */
import { ActionError } from "./types.js";

/** The ids of the trees of a view: those of the window in front when it has any (a popup's tree), else all. */
export function treeIds(view: string): string[] {
  const blocks = view.split(/^(?=WINDOW wnd\[\d+\])/m);
  const ids = (text: string) => [...text.matchAll(/^(\S+) {2}tree {2}/gm)].map((m) => m[1] as string);
  const front = ids(blocks.at(-1) ?? "");
  return front.length ? front : ids(view);
}

/**
 * The id of a tree action that names none: the screen's only tree (SAP-138:
 * "tree needs id" on a screen with one tree cost a call). An ActionError
 * that names the trees when there is none or more than one.
 */
export function onlyTree(view: string): string {
  const ids = treeIds(view);
  if (ids.length === 1) return ids[0] as string;
  if (!ids.length) throw new ActionError('tree: this screen has no tree. "tree" acts on a control the view lists as "<id>  tree".');
  throw new ActionError(`tree needs "id": this screen has ${ids.length} trees, ${ids.join(", ")}.`);
}
