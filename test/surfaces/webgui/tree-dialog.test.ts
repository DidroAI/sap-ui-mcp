/**
 * Web GUI trees of the field test of 2026-12-15 (SAP-135, SAP-138, SAP-132):
 *
 * - a view cluster's dialog structure (OVA2, VTLA): each node's text is a
 *   link in a wide hierarchy cell; a double-click in the middle of the cell
 *   missed a short, indented text ("Fields") and stayed in the page;
 * - S/4HANA's SPRO: the row selector sits in a line of its own, so the
 *   node's items were not read and the selector's column was listed;
 * - a walk down a path of node texts in one action, and an expand whose new
 *   nodes run past the bottom of the frame;
 * - a tree select is kept in the page until the next step, as a row's is.
 *
 * Synthetic pages in Web GUI's markup; no SAP data. Needs a Chrome: SAP_TEST_CHROME=/path/to/chrome.
 */
import { describe, expect } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { webguiActInFrame, webguiAssessInFrame, webguiLookInFrame, webguiSessionOf } from "../../../src/surfaces/webgui/index.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const head = `<div id="cuaheader" lsdata="{1:'Display\\x20View'}">Display View</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">`;

// A dialog structure: three nodes whose texts are links (item Column1) in a 300px hierarchy cell, indented 40px a level.
const D = "wnd[0]/shellcont/shell";
const DIALOG = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>${head}
<table id="tree#1" ct="STCS" style="width:300px;table-layout:fixed" lsdata="{29:{ModalNo:0,SID:'${D}',Type:'GuiTree',columnnames:{1:'HierarchyHeader'},nodeindexes:[0,['01',0,-1,'true'],['02',0,1,'true'],['03',0,2,'true']]}}"><tbody>
<tr><th id="tree#1#HierarchyHeader#1#header" subct="HC" lsmatrixrowindex="0" lsmatrixcolindex="0" title="Dialog Structure">Dialog Structure</th></tr>
${[
  ["01", "Groups", 0, "EXPANDED"],
  ["02", "Procedures", 1, "EXPANDED"],
  ["03", "Fields", 2, "INDENT"],
]
  .map(
    ([k, t, lv, st], i) =>
      `<tr iidx="${i}"><td id="tree#1#${i + 1}#1" subct="HIC" lsdata="{5:'${st}'}" lsmatrixrowindex="${i + 1}" lsmatrixcolindex="0" lv="${lv}" style="width:300px;height:24px" onclick="note('row ${k}')" ondblclick="note('rowdbl ${k}')"><table style="width:100%"><tbody><tr><td style="width:${6 + 40 * Number(lv)}px"></td><td style="width:100%"><a id="tree#1#${i + 1}#1#Column1#i" ct="LN" title="Display folder contents" ondblclick="event.stopPropagation();note('dbl ${k}')" onclick="event.stopPropagation()">${t}</a></td></tr></tbody></table></td></tr>`,
  )
  .join("")}
</tbody></table>
<script>function note(x) { window.log = (window.log || []).concat(x); }</script>
</body></html>`;

// S/4HANA's SPRO: the row selector in a fixed column of its own lines (left), the node in the content lines; items 1 and 2.
const S = "wnd[0]/usr/cntlTREE_CONTROL_CONTAINER/shellcont/shell";
const S4 = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>${head}
<div id="tree#2" ct="STCS" style="width:500px" lsdata="{34:{SID:'${S}',Type:'GuiTree',columnnames:{1:'HierarchyHeader'},nodeindexes:[0,['01  1      1',1,-1,'true'],['02  1      3',1,1,'true']]}}">
<table><tbody><tr>
<th subct="HC" lsdata="{2:'SELECTIONCOLUMN',9:true}" lsmatrixrowindex="0" lsmatrixcolindex="0"></th>
<th id="tree#2#HierarchyHeader#1#header" subct="HC" lsmatrixrowindex="0" lsmatrixcolindex="1" title="Structure">Structure</th></tr></tbody></table>
<table><tbody id="left">
<tr iidx="0"><td id="tree#2#1#1#sc" subct="SC" lsmatrixrowindex="1" lsmatrixcolindex="0" style="height:24px"></td></tr>
<tr iidx="1"><td id="tree#2#2#1#sc" subct="SC" lsmatrixrowindex="2" lsmatrixcolindex="0" style="height:24px"></td></tr>
</tbody></table>
<table><tbody id="content">
<tr iidx="0"><td id="tree#2#1#1" subct="HIC" lsdata="{5:'EXPANDED'}" lsmatrixrowindex="1" lsmatrixcolindex="1" lv="0" style="height:24px"><span ct="TV" id="tree#2#1#1#TEXT#i">SAP Customizing Implementation Guide</span></td></tr>
<tr iidx="1"><td id="tree#2#2#1" subct="HIC" lsdata="{5:'INDENT'}" lsmatrixrowindex="2" lsmatrixcolindex="1" lv="1" style="height:24px"><span style="display:none">Level 1</span>
<a id="tree#2#2#1#1#i" ct="LN" title="IMG activity documentation" style="display:inline-block;width:16px;height:16px" onclick="note('item 1')"><svg></svg></a>
<a id="tree#2#2#1#2#i" ct="LN" title="IMG - Activity" style="display:inline-block;width:16px;height:16px" onclick="note('item 2')"><svg></svg></a>
<span ct="TV" id="tree#2#2#1#TEXT#i">Activate Business Functions</span></td></tr>
</tbody></table></div>
<script>function note(x) { window.log = (window.log || []).concat(x); }</script>
</body></html>`;

// An IMG-like tree that loads a node's children when it is expanded and draws only the five lines in its frame.
const T = "wnd[0]/usr/cntlTREE/shellcont/shell";
const IMG = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>${head}
<table id="tree#7" ct="STCS" style="width:500px" lsdata="{29:{ModalNo:0,SID:'${T}',Type:'GuiTree',nodeindexes:[0]}}"><tbody id="ROWS"></tbody></table>
<div id="tree#7-scrollV" ct="SCB" style="width:16px;height:60px" lsdata="{0:1,1:1,3:5,6:'tree\\x237',10:1}">&nbsp;</div>
<script>
  function note(x) { window.log = (window.log || []).concat(x); }
  // The model: a node is [key, text, children or null for a leaf]; open nodes in "open".
  var kids = function (p, names) { return names.map(function (n, i) { return [p + '.' + (i + 1), n, null]; }); };
  var sales = ['Sales', [['Sales Documents', kids('S.1', ['Define Sales Document Types', 'Assign Number Ranges'])], ['Sales Document Item', null]]];
  var model = [['R', 'SAP Customizing Implementation Guide', [
    ['A', 'Activate Business Functions', null],
    ['E', 'Enterprise Structure', kids('E', ['Definition', 'Assignment'])],
    ['SD', 'Sales and Distribution', [['M', 'Master Data', kids('M', ['Business Partners'])], ['S', 'Sales', [['S.1', 'Sales Documents', kids('S.1', ['Define Sales Document Types', 'Assign Number Ranges'])], ['S.2', 'Sales Document Item', null]]], ['B', 'Billing', null]]],
    ['MM', 'Materials Management', kids('MM', ['Purchasing'])],
    ['F', 'Financial Accounting', null],
    ['L', 'Logistics Execution', kids('L', ['Shipping', 'Transportation', 'Warehouse', 'Quality', 'Picking', 'Packing'])]
  ]]];
  var open = { R: true };
  var first = 0;
  function lines() {
    var out = [];
    (function walk(nodes, lv) { nodes.forEach(function (n) { out.push({ key: n[0], text: n[1], lv: lv, folder: !!n[2] }); if (n[2] && open[n[0]]) walk(n[2], lv + 1); }); })(model, 0);
    return out;
  }
  function draw() {
    var all = lines(), rows = '';
    first = Math.max(0, Math.min(first, Math.max(0, all.length - 5)));
    for (var i = first; i < first + 5 && i < all.length; i++) {
      var n = all[i];
      var exp = n.folder ? '<span acf="' + (open[n.key] ? 'COL' : 'EXP') + '" style="display:inline-block;width:10px;height:10px" onclick="toggle(\\'' + n.key + '\\')"></span>' : '';
      rows += '<tr iidx="' + i + '" dddata="' + n.key + '#2"><td subct="HIC" lsdata="{5:\\'' + (n.folder ? (open[n.key] ? 'EXPANDED' : 'COLLAPSED') : 'INDENT') + '\\'}" lsmatrixrowindex="' + (i + 1) + '" lsmatrixcolindex="0" lv="' + n.lv + '"><table><tbody><tr><td>' + exp + '</td><td><span ct="TV" ondblclick="note(\\'dbl ' + n.key + '\\')">' + n.text + '</span></td></tr></tbody></table></td></tr>';
    }
    document.getElementById('ROWS').innerHTML = rows;
    var keys = all.map(function (n) { return "['" + n.key + "',0,-1]"; }).join(',');
    document.getElementById('tree#7').setAttribute('lsdata', "{29:{ModalNo:0,SID:'${T}',Type:'GuiTree',nodeindexes:[0," + keys + "]}}");
    document.getElementById('tree#7-scrollV').setAttribute('lsdata', "{0:" + (first + 1) + ",1:" + Math.max(1, all.length - 4) + ",3:5,6:'tree\\\\x237',10:" + all.length + "}");
  }
  function toggle(k) { open[k] = !open[k]; note((open[k] ? 'exp ' : 'col ') + k); draw(); }
  function UCF_Scrollbar() {}
  UCF_Scrollbar.prototype.onmouseup = function () {};
  UCF_Scrollbar.prototype.iGetFirstVisibleItem = function () { return first + 1; };
  UCF_Scrollbar.prototype.iGetMaxScrollTo = function () { return Math.max(1, lines().length - 4); };
  UCF_Scrollbar.prototype.scrollToPosition = function (n) { first = n - 1; note('scroll ' + (n - 1)); draw(); };
  var bar = new UCF_Scrollbar();
  document.getElementById('tree#7-scrollV').addEventListener('mouseup', function (e) { bar.onmouseup(e); });
  draw();
</script>
</body></html>`;

describe.skipIf(!exe)("Web GUI: dialog structures, S/4HANA's SPRO, tree paths", () => {
  // Each test loads its own page: they run at once, each in a browser context of its own.
  const { test, current } = concurrentTests(
    async () => {
      const opened = await openTestPage();
      fastWebGuiFrame(opened.page.mainFrame());
      return opened;
    },
    (s) => s.context.close(),
  );
  const f = () => current().page.mainFrame();
  const full = async () => (await webguiLookInFrame(f(), false)) ?? "";
  const logged = async () => current().page.evaluate(() => (window as unknown as { log?: string[] }).log ?? []);
  const act = (a: Record<string, unknown>) => webguiActInFrame(f(), normalizeAction(a));
  /** A page of its own; the log of the one before does not carry over. */
  const load = async (html: string) => {
    const { page } = current();
    await page.setContent(html);
    await page.evaluate(() => {
      (window as unknown as { log: string[] }).log = [];
    });
  };

  test("a double-click on a dialog structure's node goes to its text, also on a short, indented one (OVA2's Fields)", async () => {
    await load(DIALOG);
    await act({ do: "tree", id: D, node: "03", how: "double" });
    // Before: the middle of the 300px cell, past the text "Fields": "rowdbl 03" only, and SAP heard nothing.
    expect(await logged()).toEqual(["dbl 03"]);
  });

  test("the hierarchy column named by its title (\"Dialog Structure\") is the node's text", async () => {
    await load(DIALOG);
    await act({ do: "tree", id: D, node: "02", how: "double", col: "Dialog Structure" });
    expect(await logged()).toEqual(["dbl 02"]);
  });

  test("a tree without an id is the screen's only tree, named before the guard judges it", async () => {
    await load(DIALOG);
    const { onlyTree } = await import("../../../src/view/trees.js");
    expect(onlyTree(await full())).toBe(D);
  });

  test("a select stays in the page and says SAP gets it with the next step; a double-click SAP did not hear says what to try", async () => {
    const { page } = current();
    await load(DIALOG);
    expect(await act({ do: "tree", id: D, node: "03", how: "select" })).toContain("(Set in the page: the node is selected; SAP gets it with the next button or key.)");
    // Said as a fact beside the words: a batch reads that, not the note (SAP-144).
    expect(webguiSessionOf(f()).stayedInPage).toBe(true);
    // The next action starts from false: one that fails leaves no fact of the select behind.
    expect(await act({ do: "tree", id: D, node: "99", how: "select" }).then(() => "ran", () => "threw")).toBe("threw");
    expect(webguiSessionOf(f()).stayedInPage).toBe(false);
    await page.evaluate(() => {
      for (const a of Array.from(document.querySelectorAll("a"))) a.remove();
    });
    expect(await act({ do: "tree", id: D, node: "03", how: "double" })).toContain('Try one of the node\'s items ("col", as its line lists them), or "select" it');
  });

  test("S/4HANA's SPRO: each node names its items; the row selector's column is no column of the tree", async () => {
    await load(S4);
    const lines = (await full()).split("\n");
    const tree = lines.find((l) => l.includes("  tree  ")) ?? "";
    expect(tree).not.toContain("Column for row selection");
    expect(tree).toContain(`"tree" with "node" and "col":"<item>" clicks a node's item; "path":["<text>","<text>"] walks down from the top, and with "col":"<item>" clicks that node's item, in one call`);
    expect(lines).toContain("    Activate Business Functions [items 1=IMG activity documentation, 2=IMG - Activity]  {node 02 1 3}");
    await act({ do: "tree", id: S, node: "02 1 3", col: "2" });
    expect(await logged()).toEqual(["item 2"]);
    // A path that ends on an item: the item takes its one click (live S/4 2026-12-15: the path stopped at the node).
    await act({ do: "tree", id: S, path: ["SAP Customizing Implementation Guide", "Activate Business Functions"], col: "2" });
    expect(await logged()).toEqual(["item 2", "item 2"]);
  });

  test("a path of node texts expands each node down to the last in one action", async () => {
    await load(IMG);
    const said = await act({ do: "tree", id: T, path: ["Sales and Distribution", "Sales", "Sales Documents"] });
    expect(said).toStartWith("tree expand S.1 (path Sales and Distribution > Sales > Sales Documents)");
    expect((await logged()).filter((x) => x.startsWith("exp "))).toEqual(["exp SD", "exp S", "exp S.1"]);
    expect(await full()).toContain("Define Sales Document Types");
  });

  test("a path given as one text with \">\", ending in a double-click: nodes on the way expanded, the last one opened", async () => {
    await load(IMG);
    await act({ do: "tree", id: T, path: "Sales and Distribution > Sales > Sales Documents > Assign Number Ranges", how: "double" });
    expect((await logged()).filter((x) => !x.startsWith("scroll "))).toEqual(["exp SD", "exp S", "exp S.1", "dbl S.1.2"]);
  });

  test("a node below the frame is found by turning the tree's pages", async () => {
    await load(IMG);
    await act({ do: "tree", id: T, path: ["Logistics Execution", "Packing"], how: "double" });
    expect((await logged()).filter((x) => !x.startsWith("scroll "))).toEqual(["exp L", "dbl L.6"]);
  });

  test("a text no node has: refused with the nodes that are there, and what was expanded so far", async () => {
    await load(IMG);
    const e = await act({ do: "tree", id: T, path: ["Sales and Distribution", "Shipping"] }).catch((x: Error) => x.message);
    expect(e).toBe('tree path: no node "Shipping" under "Sales and Distribution"; its nodes are "Master Data", "Sales", "Billing". Expanded so far: Sales and Distribution.');
  });

  test("an expand whose new nodes run past the frame scrolls the node to the top, so the answer lists them", async () => {
    await load(IMG);
    // Rows 0 to 4: the guide, Activate, Enterprise Structure, Sales and Distribution, Materials Management.
    const said = await act({ do: "tree", id: T, node: "SD", how: "expand" });
    expect(said).toContain(`(scrolled ${T} to show its nodes: rows 3 to 7 of`);
    const view = await full();
    expect(view).toContain("Master Data");
    expect(view).toContain("Billing");
  });

  test("an expand whose nodes fit stays where it is", async () => {
    const { page } = current();
    await load(IMG);
    await page.evaluate(() => {
      const w = window as unknown as { first: number; draw: () => void };
      w.first = 2;
      w.draw();
    });
    // Enterprise Structure at the top line, its two nodes below it.
    expect(await act({ do: "tree", id: T, node: "E", how: "expand" })).not.toContain("scrolled");
  });

  test("guard: a path that expands is a read; one that ends in a double-click or an item is a navigation, as a node's", async () => {
    await load(IMG);
    expect((await webguiAssessInFrame(f(), normalizeAction({ do: "tree", id: T, path: ["Sales and Distribution", "Sales"] }))).risk).toBe("read");
    expect((await webguiAssessInFrame(f(), normalizeAction({ do: "tree", id: T, path: ["Sales and Distribution", "Billing"], how: "double" }))).risk).toBe("navigate");
    expect((await webguiAssessInFrame(f(), normalizeAction({ do: "tree", id: T, path: ["Sales and Distribution", "Billing"], col: "2", how: "select" }))).risk).toBe("navigate");
  });
});
