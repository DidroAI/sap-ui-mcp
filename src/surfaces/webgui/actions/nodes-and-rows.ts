/** Trees and grids: tree, grid. One function, since a node and a row are found, marked and clicked the same way. */
import { ActionError, type Action } from "../../../core/types.js";
import { clean, evalLs } from "../controls.js";
import { nodeByText, showChildren, treeNode, walkPath, appendNote } from "../trees.js";
import { gridColumnId, markScrolled, nodeIntoView, notOnScreen, scrollTo, selectRow } from "../lists.js";
import { freshView, look } from "../screen.js";
import { type WebGuiSession } from "../session.js";
import { markSelector } from "../page/control.js";
import { type TreeRow } from "../page/tree.js";
import { markRow, scrollControl } from "../page/grid.js";
import { type Run, unlessSent, screenName } from "./shared.js";
import { numberedColumn } from "./cells.js";

/** An action on a node of a tree, or on a row, a cell or a column of a grid: brought into view, marked in the page, then clicked. */
export async function treeOrGrid(session: WebGuiSession, a: Action, id: string, run: Run): Promise<string> {
  // A node named by the texts from the top down to it: walked down, a step at a time (SAP-138).
  if (a.do === "tree" && typeof a.path === "string" && a.path) return walkPath(session, id, a, (step) => run(session, step));
  // "select" on a grid row: the row is selected by its row selector, as a person clicks it; with a column,
  // the cell gets the cursor first. "cell" only puts the cursor on the cell.
  if (a.do === "grid" && (a.how ?? "double") === "select" && a.row !== undefined) {
    const hasSelector = await evalLs(session, markSelector, { sid: id, row: Number(a.row) }).catch(() => "");
    const selectable = typeof hasSelector !== "string" || notOnScreen(hasSelector);
    if (selectable && (a.col === undefined || a.col === "")) return selectRow(session, id, Number(a.row), true);
    if (selectable) {
      const note = await run(session, { ...a, how: "cell" });
      const sel = await selectRow(session, id, Number(a.row), true);
      return `${note}; ${sel}`;
    }
  }
  const f = session.frame;
  // A grid's column by its id or its title, as sap_look's "cols" takes it.
  const col = a.do === "grid" ? (gridColumnId(await freshView(session), id, a.col) as Action["col"]) : a.col;
  const target: Parameters<typeof markRow>[0] = { sid: id, row: a.row, node: a.node, col, dbl: a.do === "tree" && (a.how ?? "double") === "double" };
  let r = await evalLs(session, markRow, target);
  // Not a node's key: the node with that text, named by its key from here on (by its line where the page gives none).
  let line: number | undefined;
  if (a.do === "tree" && a.node !== undefined && r.startsWith("no node ")) {
    const text = String(a.node);
    const named = await nodeByText(session, id, text);
    if (named?.key && named.key !== text) return appendNote(await run(session, { ...a, node: named.key }), ` ("${clean(text)}" is node ${named.key}${named.part ? ` "${named.text}"` : ""})`);
    if (named) {
      line = target.line = named.at;
      r = await evalLs(session, markRow, target);
    }
  }
  let scrolled = "";
  if (notOnScreen(r) && a.row !== undefined && a.node === undefined) {
    // A row past the end is said so before anything moves.
    const here = await session.evaluate(scrollControl, { sid: id, to: "here" }).catch(() => "");
    if (typeof here !== "string" && a.row >= here.total) throw new ActionError(`row ${a.row}: the list has ${here.total} rows (0 to ${here.total - 1}).`);
    // The row is not drawn: scroll it into view first, as a person would.
    ({ r, scrolled } = await markScrolled(session, id, a.row, markRow, target, r));
  }
  // A node the tree is scrolled past (a read of the whole tree leaves it at its end): brought into view first,
  // as a person scrolls to it, so that an id the server gave is one the agent can act on (SPRO, 2026-12-15).
  if (a.do === "tree" && a.node !== undefined && typeof r === "string" && (notOnScreen(r) || r.startsWith("no node "))) ({ r, scrolled } = await nodeIntoView(session, id, String(a.node), target, r));
  // expand and collapse are one click on the node's expander: a node already in that state is left alone.
  let before: TreeRow | undefined;
  if (r === "ok" && a.do === "tree" && (a.how === "expand" || a.how === "collapse") && a.node !== undefined) {
    const node = String(a.node).replace(/^ +| +$/g, "");
    before = await treeNode(session, id, node, line);
    // A node whose state the page does not show, and whose next line it does not hold: the expander toggles it, so
    // an expand could close it. The tree is scrolled so that the node is its top line and the line below is read.
    if (before?.state === "?" && !before.shut) {
      const moved = await scrollTo(session, id, before.at).catch(() => "");
      if (typeof moved !== "string") {
        before = await treeNode(session, id, node, line);
        r = await evalLs(session, markRow, target);
        scrolled ||= ` (scrolled ${id}: rows ${moved.first} to ${Math.min(moved.first + moved.visible, moved.total) - 1} of ${moved.total} on screen)`;
      }
      if (r === "ok" && before?.state === "?" && !before.shut)
        throw new ActionError(
          `node ${node}: this page does not show its expand state, nor the line below it, so its expander (which toggles) was not clicked. {"do":"scroll","id":"${id}","to":${before.at}} shows it with the lines below it: deeper lines under it mean it is open.`,
        );
    }
    // A leaf only when the page says so; a state it does not show is not read as "no children" (GitHub #273).
    if (before?.state === "") throw new ActionError(`node ${node} has no children: there is nothing to ${a.how}.`);
    // Not open: the line below it is not deeper (or there is none). Whether it has children the page does not say.
    if (before?.state === "?" && before.shut && a.how === "collapse") return `node ${node} is not expanded (this page does not show whether it has children): nothing changed${scrolled}`;
    if (before && before.state === (a.how === "expand" ? "-" : "+")) return `node ${node} is already ${a.how === "expand" ? "expanded" : "collapsed"}: nothing changed${scrolled}`;
    if (before?.state === "?" && !(await session.answer(f.locator("[data-sap-act='expander']").count())))
      throw new ActionError(`node ${node}: this page shows neither its expand state nor an expander to click. Double-click it ({"do":"tree","id":"${id}","node":"${node}","how":"double"}), or select it and use the screen's Expand button.`);
  }
  const byNumber = r === "ok" ? await numberedColumn(session, a.col) : "";
  if (r !== "ok") throw new ActionError(notOnScreen(r) ? `${r}: the list does not have it, or it is not drawn. {"do":"scroll","id":"${id}","to":<row>} shows where the list ends.` : r);
  const folder = a.do === "tree" && (a.how ?? "double") === "double" && a.node !== undefined && (a.col === undefined || a.col === "") ? await treeNode(session, id, String(a.node), line).catch(() => undefined) : undefined;
  // The screen as it is now, read anew, but for which node is selected (the double-click selects it).
  const screenOf = async () => {
    session.view = undefined;
    return (await look(session).catch(() => "")).replace(/ \(selected\)/g, "");
  };
  const seen = folder?.state === "+" || folder?.state === "-" ? await screenOf() : "";
  // An item of a tree node is clicked once (a double-click would open the node itself).
  const item = a.do === "tree" && a.node !== undefined && a.col !== undefined && a.col !== "";
  const how = a.how ?? (item ? "select" : "double");
  const cell = f.locator("[data-sap-act='cell']").first();
  await cell.scrollIntoViewIfNeeded().catch(() => {});
  const sent0 = session.allPosts;
  const steps0 = session.posts;
  await session.roundtrip(async () => {
    if (how === "expand" || how === "collapse") {
      const exp = f.locator("[data-sap-act='expander']");
      if (await session.answer(exp.count())) await exp.first().click();
      else await cell.click();
    } else if (how === "double") await cell.dblclick({ timeout: 5000 }).catch(unlessSent(session, sent0, () => cell.dispatchEvent("dblclick")));
    else if (how === "context") await cell.click({ button: "right", timeout: 5000 });
    else await cell.click({ timeout: 5000 }).catch(unlessSent(session, sent0, () => cell.dispatchEvent("click")));
  }, 1200);
  if (how === "context") return `opened the context menu of row ${a.row}${a.col !== undefined && a.col !== "" ? ` column ${a.col}${byNumber}` : ""}: choose an entry with {"do":"select","id":"<menu entry>"}${scrolled}`;
  // A column and no row: the column's header was clicked (it selects the column, for the toolbar's sort or total).
  if (a.row === undefined && a.node === undefined && a.col !== undefined && a.col !== "") return `${a.do} ${how === "select" || how === "cell" ? "selected" : how} column ${a.col}${byNumber}`;
  if (item) return `tree ${how === "double" ? "double-clicked" : "clicked"} item ${a.col} of node ${a.node}`;
  // A folder that a double-click left as it was, on the same screen (the IMG opens folders only from their
  // expander, GitHub #273): its expander is clicked, as the double-click does in SAP GUI. The page is let settle
  // first, and read anew (not the view read before the click): a view cluster's folder goes on to its view, drawn
  // after the wait above, and its expander would close the node the agent needs next (field test M5: 3 of 3).
  if (a.do === "tree" && how === "double" && a.node !== undefined && (folder?.state === "+" || folder?.state === "-")) {
    const node = String(a.node).replace(/^ +| +$/g, "");
    await session.sentLate(steps0, false, sent0).catch(() => false);
    const busy = await session.roundtripPending().catch(() => true);
    const now = busy ? "" : await screenOf();
    const moved = now && seen && screenName(now) !== screenName(seen) ? screenName(now) : "";
    if (moved) return `tree double ${node}: SAP went on to ${moved}${scrolled}`;
    const after = busy ? undefined : await treeNode(session, id, node, line).catch(() => undefined);
    if (after && after.state === folder.state && seen && now === seen) {
      const toggled = await run(session, { do: "tree", id, node, how: folder.state === "+" ? "expand" : "collapse" }).catch(() => "");
      if (toggled) return `tree double ${node}: nothing opened, so its expander was clicked (${toggled})${scrolled}`;
    }
  }
  // What the click did, read from the page again: an expander that did not open the node is said, not claimed.
  if (before && (how === "expand" || how === "collapse")) {
    const node = String(a.node).replace(/^ +| +$/g, "");
    const after = await treeNode(session, id, node, line).catch(() => undefined);
    const want = how === "expand" ? "-" : "+";
    if (after && after.state === before.state && before.state !== "?")
      return `${a.do} clicked the expander of ${node}, but it still reads ${before.state === "+" ? "collapsed" : "expanded"}: look at the screen (a popup or a message may hold it)${scrolled}`;
    if (before.state === "?") {
      // Its new lines may start below the frame: scrolled so that the node is the top line, then read again.
      if (how === "expand") scrolled += await showChildren(session, id, node).catch(() => "");
      const now = await treeNode(session, id, node, line).catch(() => undefined);
      if (now && now.state !== want) {
        const kids = how === "expand" ? " No nodes show below it, and this page does not show nodes' expand state: it may have none. sap_look shows the tree as it is now." : "";
        return `${a.do} clicked the expander of ${node}${kids}${scrolled}`;
      }
      return `${a.do} ${how} ${node}${scrolled}`;
    }
  }
  // An expand whose new nodes run past the bottom of the tree: scrolled so that the answer shows them.
  if (a.do === "tree" && how === "expand" && a.node !== undefined) scrolled += await showChildren(session, id, String(a.node)).catch(() => "");
  return `${a.do} ${how === "cell" ? "cursor on" : how} ${a.node ?? `row ${a.row}`}${a.col !== undefined && a.col !== "" && a.node === undefined ? ` column ${a.col}${byNumber}` : ""}${scrolled}`;
}
