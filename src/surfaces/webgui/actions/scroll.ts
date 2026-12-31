/** Scrolling: scroll. */
import { shortIds } from "../../../core/ids.js";
import { scrollAnswer } from "../../../core/reads.js";
import { ActionError, type Action } from "../../../core/types.js";
import { scrollTo, tableIntoView } from "../lists.js";
import { statusMessage } from "../popups.js";
import { freshView, scrollables } from "../screen.js";
import { type WebGuiSession } from "../session.js";

/** Scrolls a grid, a table, a tree or a list, and says which rows are on the screen then. */
export async function scrollRows(session: WebGuiSession, a: Action, id: string): Promise<string> {
  let sid = id;
  if (!sid) {
    const all = scrollables(await freshView(session));
    if (all.length !== 1) throw new ActionError(all.length ? `scroll needs "id": one of ${all.map((x) => shortIds(all).get(x) ?? x).join(", ")}.` : "Nothing on this screen scrolls: no grid, table, tree or list.");
    sid = all[0] as string;
  }
  const to = (a.to ?? "next") as number | string;
  const r = await scrollTo(session, sid, to);
  if (typeof r === "string") return r;
  const last = Math.min(r.first + r.visible, r.total) - 1;
  if (to === "right" || to === "left" || to === "rightmost" || to === "leftmost")
    return r.first === r.from ? `${r.sid} cannot move further ${to.replace(/most$/, "")}` : `scrolled ${r.sid} sideways: the view lists the columns on screen now`;
  // Rows the table shows below the bottom of the page are not read until the page shows them (shortTables).
  const paged = await tableIntoView(session, r.sid, typeof to === "number" ? to - r.first : 0);
  if (r.first === r.from && paged && (r.aimed === undefined || r.aimed === r.first)) return `moved the page to show ${r.sid}: rows ${r.first} to ${last} of ${r.total}; its rows did not move`;
  // SAP kept the control short of the row asked for: an error or a warning in the status bar holds the screen.
  const held = r.first === r.from && r.aimed !== undefined && r.aimed !== r.first ? statusMessage(await freshView(session).catch(() => "")) : undefined;
  const why = held ? `SAP holds the screen while the status bar shows the ${held.type === "E" ? "error" : "warning"} "${held.text}": ${held.type === "E" ? "correct the field it is about, then Enter" : "Enter accepts it"}; then scroll` : "";
  return scrollAnswer({ id: r.sid, from: r.from, first: r.first, last, total: r.total, aimed: r.aimed, why });
}
