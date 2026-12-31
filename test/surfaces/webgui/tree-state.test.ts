/**
 * Web GUI trees whose node state sits in other places than key 5 of the hierarchy cell's lsdata (GitHub #273:
 * SPRO and SAP Easy Access on S/4HANA 2023, every node read as a leaf: expand refused as "no children", the path
 * walk stopped at the top, "nothing to scroll" below the first drawn rows). The markup is the one Web GUI draws
 * on S/4HANA 2025 (themes sap_horizon and sap_fiori_3) and on ECC 6.0 (sap_corbu), captured 2026-12-21, with
 * made-up labels; each mode leaves out some of the places the state is written, as a release or theme may:
 *   s4     all of them, JSON lsdata (S/4HANA 2025, both themes)
 *   s23    as s4 (S/4HANA 2023 FPS02, sap_horizon and sap_fiori_3, captured 2026-12-21), but the focus is not given
 *          back to the selected node after a round trip: it stays on the page; the tree's selectionState names the node
 *   s23menu  s23 as SAP Easy Access draws it: an "Empty" placeholder text before each node's text, and the selected
 *          node in selectionState's nodes, not itemNodeKey
 *   ecc    all of them, lsdata in single quotes (ECC 6.0)
 *   nok5   no key 5 on the cell, and a scrollbar that does not name its tree in key 6 (as #273 reads)
 *   class  only the expander icon's class
 *   aria   only aria-expanded on the row
 *   icon   no state anywhere, a plain status icon that expands
 *   none   no state and no expander
 *   stuck  as s4, but the expander of Area 7 does nothing (a popup or a message would hold it)
 *   moves  as s4, on a view cluster's dialog structure: a double-click on a folder goes on to its view, and the new
 *          screen is drawn 400 ms later, the page locked meanwhile (field test M5, OVAZ/OVA2: 3 of 3 such double-clicks)
 * The tree draws 6 lines at a time, as Web GUI does. Needs a Chrome: SAP_TEST_CHROME=/path/to/chrome.
 */
import { describe, expect } from "bun:test";
import type { Page } from "playwright-core";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { webguiActInFrame, webguiAssessInFrame, webguiLookInFrame } from "../../../src/surfaces/webgui/index.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const T = "wnd[0]/usr/cntlTREE_CONTROL_CONTAINER/shellcont/shell";
const SHORT = "cntlTREE_CONTROL_CONTAINER/shell";

const PAGE = (mode: string) => `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Display\\x20IMG'}">Display IMG</div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'OVAZ'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'SAPL0VAZ/0170'}"></div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:{ModalNo:0,SID:'wnd[0]/tbar[0]/okcd',Type:'GuiOKCodeField'}}">
<div id="tree#C9" ct="STCS" vsbid="tree#C9_vscroll" hsbid="tree#C9_hscroll" style="width:600px;height:160px;overflow:hidden"><table role="presentation"><tbody id="ROWS"></tbody></table></div>
<div id="tree#C9_vscroll" ct="SCB" class="lsScrollbar lsScrollbar--vertical" style="width:12px;height:150px">&nbsp;</div>
<div id="tree#C9_hscroll" ct="SCB" class="lsScrollbar lsScrollbar--horizontal" style="visibility:hidden;width:1px;height:1px"></div>
<script>
  var MODE = ${JSON.stringify(mode)};
  var S23 = MODE === 's23' || MODE === 's23menu';
  var SHOW = 6;
  // The tree: a guide on top, areas below it (folders, one leaf with two items), sub-areas below the areas.
  function node(key, text, kids) { return { key: key, text: text, kids: kids || null, open: false }; }
  var guide = node('01 1 1', 'Implementation Guide', []);
  guide.open = true;
  for (var i = 2; i <= 12; i++) {
    if (i === 3) { guide.kids.push(node('02 1 3', 'Leaf Activity Three')); continue; }
    var area = node('02 1 ' + i, 'Area ' + i, []);
    for (var j = 1; j <= 3; j++) {
      var sub = node('03 ' + i + ' ' + j, (i === 7 && j === 2 ? 'Partner Settings' : 'Sub ' + i + '.' + j), i === 7 && j === 2 ? [] : null);
      if (sub.kids) for (var k = 1; k <= 2; k++) sub.kids.push(node('04 7 2 ' + k, 'Partner Activity ' + k));
      area.kids.push(sub);
    }
    guide.kids.push(area);
  }
  function lines() { var out = []; (function walk(n, lv) { out.push({ n: n, lv: lv }); if (n.kids && n.open) n.kids.forEach(function (c) { walk(c, lv + 1); }); })(guide, 0); return out; }
  function note(x) { window.log = (window.log || []).concat(x); }
  function toggle(i) { var l = lines()[i]; if (!l || !l.n.kids) return; if (MODE === 'stuck' && l.n.key === '02 1 7') return note('held 02 1 7'); l.n.open = !l.n.open; note((l.n.open ? 'exp ' : 'col ') + l.n.key); draw(); }
  function esc(s) { return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;'); }
  function cell(i, l, sel) {
    var n = l.n, folder = !!n.kids, st = folder ? (n.open ? 'EXPANDED' : 'COLLAPSED') : 'INDENT';
    var act = folder ? (n.open ? 'HICCOL' : 'HICEXP') : '';
    var all = MODE === 's4' || MODE === 'moves' || MODE === 'stuck' || MODE === 'ecc' || S23;
    var ls = {}; if (l.lv) ls['4'] = l.lv; if (all) ls['5'] = st;
    var lsdata = MODE === 'ecc' ? '{' + Object.keys(ls).map(function (k) { return k + ':' + (typeof ls[k] === 'string' ? "'" + ls[k] + "'" : ls[k]); }).join(',') + '}' : JSON.stringify(Object.assign({ x: 0 }, ls));
    var withAct = all || MODE === 'nok5';
    var iconCls = 'lsSTStatusImg lsMirrorRtl' + (folder && (all || MODE === 'nok5' || MODE === 'class') ? ' lsSTStatusIcon ' + (n.open ? 'urSTExpOp' : 'urSTExpClo') : MODE === 'icon' && folder ? ' lsSTStatusIcon' : '') + (MODE === 'none' ? '' : ' urCursorClickable');
    var icon = MODE === 'none' ? '' : '<span tabindex="0" role="none" class="' + iconCls + '" data-toggle="' + i + '" style="display:inline-block;width:' + (S23 ? 14 : 24) + 'px;height:16px"></span>';
    // SAP Easy Access on S/4HANA 2023: a blank text before the node's, which Web GUI fills with a placeholder.
    // Each in a cell of a melting group (ct="MG"), as Web GUI draws it.
    var mg = MODE === 's23menu';
    var empty = mg ? '<table ct="MG" role="group" class="lsMeltingGroup" cellpadding="0" cellspacing="0" style="display:inline-table;line-height:14px"><tbody><tr><td class="lsMeltingGroup--cell lsMeltingGroup--firstcell"><span ct="TV" tabindex="0" data-emptytext="true" class="lsTextView--design-standard lsTextView--emptytext"> Empty</span></td><td class="lsMeltingGroup--cell">' : '';
    var items = folder ? '' : '<a id="tree#C9#' + (i + 1) + '#1#1#i" ct="LN" title="IMG activity documentation" style="display:inline-block;width:16px;height:16px" onclick="note(\\'item ' + n.key + '/1\\')"></a><a id="tree#C9#' + (i + 1) + '#1#2#i" ct="LN" title="IMG - Activity" style="display:inline-block;width:16px;height:16px" onclick="note(\\'item ' + n.key + '/2\\')"></a>';
    return '<td id="tree#C9#' + (i + 1) + '#1" subct="HIC" lsdata="' + esc(lsdata) + '" lsmatrixrowindex="' + (i + 1) + '" lsmatrixcolindex="1"'
      + (withAct && act ? ' altaction="' + act + '"' : '') + (MODE === 'ecc' ? ' acf="CSEL"' : '') + ' role="gridcell" lv="' + l.lv + '"'
      + (all && folder ? ' st="' + (n.open ? '+' : '-') + '"' : '')
      + ' class="urSTC urST3TDHic urST5L urStd' + (sel ? ' urST4Sel2' : '') + '">'
      + '<table role="presentation" class="urST3HTblF"><tbody><tr role="presentation"><td style="width:6px"></td>'
      + '<td role="presentation"' + (withAct && act ? ' acf="' + act + '"' : '') + ' class="lsSTHierarchicalSpace" style="width:' + (24 + 16 * l.lv) + 'px;text-align:right"><div class="lsSTStatusIconCnt">' + icon + '</div>'
      + '<span style="display:none">Level ' + l.lv + (folder ? (n.open ? ' Expanded' : ' Collapsed') : '') + '</span></td>'
      + '<td role="group" aria-roledescription="Tree Node" class="urST5HasContentDiv urST3TDMG"><div class="urST5ContentDiv">' + items + empty
      + '<span ct="TV" tabindex="0" role="button" id="tree#C9#' + (i + 1) + '#1#TEXT#i" class="lsTextView urColorTxtStandard" data-node="' + i + '">' + n.text + '</span>' + (mg ? '</td></tr></tbody></table>' : '') + '</div></td></tr></tbody></table></td>';
  }
  var selected = -1;
  // The tree's lsdata: its node keys and, as S/4HANA writes it, the node SAP holds as selected.
  function writeLs() {
    var ls = lines();
    var idx = ls.map(function (l) { return [l.n.key, l.n.kids ? 1 : 2, l.lv - 1, 'true']; });
    var key = selected >= 0 && ls[selected] ? ls[selected].n.key.replace(/ /g, '  ') : '';
    var sel = MODE === 's23menu' ? { item: '', nodes: key, columns: '', itemNodeKey: '', nodesindexes: key ? String(selected) : '', preSelectedItem: '' }
      : { item: key ? 'TEXT' : '', nodes: '', columns: '', itemNodeKey: key, nodesindexes: '', preSelectedItem: '' };
    document.getElementById('tree#C9').setAttribute('lsdata', JSON.stringify({ '34': { SID: '${T}', Type: 'GuiTree', nodeindexes: [0].concat(idx), selectionState: S23 ? sel : undefined } }));
  }
  function draw() {
    var ls = lines(), first = bar.pos - 1, rows = '';
    if (first > Math.max(0, ls.length - SHOW)) { first = Math.max(0, ls.length - SHOW); bar.pos = first + 1; }
    for (var i = first; i < first + SHOW && i < ls.length; i++) {
      var aria = MODE === 'aria' && ls[i].n.kids ? ' aria-expanded="' + ls[i].n.open + '"' : '';
      rows += '<tr iidx="' + i + '" role="row"' + aria + ' style="height:25px">' + cell(i, ls[i], i === selected) + '</tr>';
    }
    document.getElementById('ROWS').innerHTML = rows;
    // Web GUI gives the selected node the focus back after a round trip; on S/4HANA 2023 the focus stays on the page.
    var back = selected >= 0 && document.querySelector('[data-node="' + selected + '"]');
    if (back && !S23) back.focus();
    if (S23 && document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    writeLs();
    var sb = { '0': first + 1, '1': Math.max(1, ls.length - SHOW + 1), '2': 1, '3': SHOW, '7': true, '10': ls.length };
    if (MODE !== 'nok5') sb['6'] = 'tree#C9';
    document.getElementById('tree#C9_vscroll').setAttribute('lsdata', JSON.stringify(sb));
    document.getElementById('tree#C9_hscroll').setAttribute('lsdata', JSON.stringify({ x: 0, '1': 0, '3': -100, '5': 'HORIZONTAL', '6': 'tree#C9' }));
  }
  function UCF_Scrollbar() { this.pos = 1; }
  UCF_Scrollbar.prototype.onmouseup = function () {};
  UCF_Scrollbar.prototype.iGetFirstVisibleItem = function () { return this.pos; };
  UCF_Scrollbar.prototype.iGetMaxScrollTo = function () { return Math.max(1, lines().length - SHOW + 1); };
  UCF_Scrollbar.prototype.scrollToPosition = function (n) { this.pos = n; note('scroll ' + (n - 1)); draw(); };
  var bar = new UCF_Scrollbar();
  document.getElementById('tree#C9_vscroll').addEventListener('mouseup', function (e) { bar.onmouseup(e); });
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-toggle]'), a = e.target.closest('[acf=HICEXP],[acf=HICCOL]');
    if (t && (MODE !== 'none')) return toggle(Number(t.getAttribute('data-toggle')));
    if (a) return toggle(Number(a.closest('tr[iidx]').getAttribute('iidx')));
    var tv = e.target.closest('[data-node]');
    if (tv) {
      selected = Number(tv.getAttribute('data-node'));
      note('select ' + lines()[selected].n.key);
      // Simplification: real Web GUI may write the selection only with the next round trip; the s23 tests read it after one.
      writeLs();
      Array.from(document.querySelectorAll('td[subct=HIC]')).forEach(function (td) { td.classList.toggle('urST4Sel2', td.contains(tv)); });
    }
  });
  // A double-click on a folder does nothing (the IMG opens folders from their expander); on a leaf it opens the activity.
  document.addEventListener('dblclick', function (e) {
    var tv = e.target.closest('[data-node]'); if (!tv) return;
    var l = lines()[Number(tv.getAttribute('data-node'))];
    note((l.n.kids ? 'dbl ' : 'open ') + l.n.key);
    // A view cluster's folder: SAP goes on to its view, which Web GUI draws a moment later, the page locked till then.
    if (MODE === 'moves' && l.n.kids) {
      window.oLS.n++;
      setTimeout(function () {
        document.getElementById('cuaheader').setAttribute('lsdata', "{1:'Procedures:\\x20Overview'}");
        document.getElementById('cuaheader').textContent = 'Procedures: Overview';
        document.getElementById('sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO').setAttribute('lsdata', "{13:'SAPL0VAZ/0150'}");
        window.oLS.n--;
      }, 400);
    }
  });
  window.oLS = { n: 0, bLocked: function () { return this.n > 0; } };
  draw();
</script>
</body></html>`;

describe.skipIf(!exe)("Web GUI trees: node state from every place Web GUI writes it (#273)", () => {
  // Each test has a browser context and a page of its own (and so a Web GUI session of its own), so the tests run at once.
  const { test, current } = concurrentTests(
    async () => {
      const opened = await openTestPage();
      fastWebGuiFrame(opened.page.mainFrame());
      return opened;
    },
    (s) => s.context.close(),
  );
  const P = (): Page => current().page;
  const f = () => P().mainFrame();
  const look = async () => (await webguiLookInFrame(f(), false)) ?? "";
  const act = (a: Record<string, unknown>) => webguiActInFrame(f(), normalizeAction({ id: SHORT, ...a }));
  // What reached the tree: expands, collapses, double-clicks, items (selections and scrolls left out; scrolled() has those).
  const all = async () => await P().evaluate(() => (window as unknown as { log?: string[] }).log ?? []);
  const logged = async () => (await all()).filter((x) => !x.startsWith("select ") && !x.startsWith("scroll "));
  const scrolled = async () => (await all()).filter((x) => x.startsWith("scroll "));
  const show = async (mode: string) => {
    await P().setContent(PAGE(mode));
    await P().evaluate(() => {
      (window as unknown as { log: string[] }).log = [];
    });
  };
  for (const mode of ["s4", "ecc", "s23", "s23menu", "nok5", "class", "aria"]) {
    test(`${mode}: folders read [+]/[-], leaves bare, and the tree's line counts its lines`, async () => {
      await show(mode);
      const v = await look();
      expect(v).toContain("  [-] Implementation Guide  {node 01 1 1}");
      expect(v).toContain("    [+] Area 2  {node 02 1 2}");
      expect(v).toContain("    Leaf Activity Three [items 1=IMG activity documentation, 2=IMG - Activity]  {node 02 1 3}");
      expect(v).toContain("6 nodes shown of 12 (rows 0 to 5 on screen;");
      expect(v).not.toContain("cannot be read");
    });

    test(`${mode}: expand and collapse click the node's expander`, async () => {
      await show(mode);
      expect(await act({ do: "tree", node: "02 1 4", how: "expand" })).toContain("tree expand 02 1 4");
      expect(await act({ do: "tree", node: "02 1 4", how: "collapse" })).toContain("tree collapse 02 1 4");
      expect(await logged()).toEqual(["exp 02 1 4", "col 02 1 4"]);
      // A leaf is one when the page says so.
      expect(await act({ do: "tree", node: "02 1 3", how: "expand" }).catch((e: Error) => e.message)).toContain("has no children");
    });

    test(`${mode}: a path is walked down, each node expanded on the way, past the drawn lines`, async () => {
      await show(mode);
      const said = await act({ do: "tree", path: ["Implementation Guide", "Area 7", "Partner Settings"], how: "expand" });
      expect(said).toStartWith("tree expand 03 7 2");
      expect(said).toContain("(path Implementation Guide > Area 7 > Partner Settings)");
      expect(await logged()).toContain("exp 02 1 7");
      expect(await logged()).toContain("exp 03 7 2");
    });
  }

  test("nok5: the scrollbar its tree names (vsbid) scrolls it, and a query reads the lines past the drawn ones", async () => {
    await show("nok5");
    expect(await act({ do: "scroll", to: "next" })).toContain("rows 6 to 11 of 12");
    expect(await scrolled()).toEqual(["scroll 6"]);
    await act({ do: "tree", node: "02 1 12", how: "expand" });
    const v = await webguiActInFrame(f(), { do: "scroll", id: SHORT, to: "first" });
    expect(v).toContain("rows 0 to 5 of 15");
  });

  test("a path whose expand does not open a node stops there, with that answer and the path so far (review F3)", async () => {
    await show("stuck");
    const said = await act({ do: "tree", path: ["Implementation Guide", "Area 7", "Partner Settings"], how: "expand" });
    expect(said).toContain("clicked the expander of 02 1 7, but it still reads collapsed");
    expect(said).toContain("(path Implementation Guide > Area 7)");
    expect(said).not.toContain("tree expand along");
    expect(await logged()).toEqual(["held 02 1 7"]);
  });

  test("a path's last expand answers as the expand itself, with the path", async () => {
    await show("s4");
    const said = await act({ do: "tree", path: ["Implementation Guide", "Area 4"], how: "expand" });
    expect(said).toStartWith("tree expand 02 1 4");
    expect(said).toContain("(path Implementation Guide > Area 4)");
  });

  test("a double-click on a folder that goes on to another screen, drawn late, clicks no expander and names that screen (field test M5)", async () => {
    await show("moves");
    const said = await act({ do: "tree", node: "02 1 5", how: "double" });
    expect(said).not.toContain("expander");
    expect(said).toContain('SCREEN 0150 "Procedures: Overview"');
    expect(await logged()).toEqual(["dbl 02 1 5"]);
  });

  test("a double-click on a folder that opens nothing clicks its expander; on a leaf it only opens", async () => {
    await show("s4");
    expect(await act({ do: "tree", node: "02 1 5", how: "double" })).toContain("nothing opened, so its expander was clicked (tree expand 02 1 5");
    expect(await logged()).toEqual(["dbl 02 1 5", "exp 02 1 5"]);
    await show("s4");
    expect(await act({ do: "tree", node: "02 1 3", how: "double" })).not.toContain("expander");
    expect(await logged()).toEqual(["open 02 1 3"]);
  });

  for (const mode of ["nok5", "s23", "s23menu"])
    test(`${mode}: Right and Left on the focused node expand and collapse it`, async () => {
      await show(mode);
      await act({ do: "tree", node: "02 1 2", how: "select" });
      expect(await act({ do: "key", key: "Right" })).toContain("tree expand 02 1 2");
      // S/4HANA 2023: the round trip of the expand left the focus on the page; the node SAP holds as selected gets Left.
      expect(await act({ do: "key", key: "Left" })).toContain("tree collapse 02 1 2");
      expect(await logged()).toEqual(["exp 02 1 2", "col 02 1 2"]);
    });

  test("s23: Right on a node SAP preselected says so; on a selected leaf it answers, and nothing reaches the tree", async () => {
    await show("s23");
    // SPRO opens with the guide's top node selected, and the focus on the page.
    await P().evaluate(() => {
      const w = window as unknown as { selected: number; writeLs: () => void };
      w.selected = 0;
      w.writeLs();
    });
    expect(await act({ do: "key", key: "Left" })).toContain("key ArrowLeft on node 01 1 1 (the node SAP holds as selected; the focus is on no node): tree collapse 01 1 1");
    await show("s23");
    await act({ do: "tree", node: "02 1 3", how: "select" });
    await P().evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const r = await act({ do: "key", key: "Right" });
    expect(r).toContain("key ArrowRight on node 02 1 3 (the node SAP holds as selected; the focus is on no node): node 02 1 3 has no children");
    expect(r).toContain('"how":"select"');
    expect(await logged()).toEqual([]);
  });

  test("s23: Right in a field, or with no node selected, is not given to the tree", async () => {
    await show("s23");
    await P().focus("#ToolbarOkCode");
    expect(await act({ do: "key", key: "Right" })).not.toContain("tree expand");
    await P().evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    expect(await act({ do: "key", key: "Right" })).not.toContain("tree expand");
    expect(await logged()).toEqual([]);
  });

  test("s23menu: the node reads, is found by its text and is clicked on its text, not on the placeholder", async () => {
    await show("s23menu");
    const v = await look();
    expect(v).not.toContain("Empty");
    expect(await act({ do: "tree", path: ["Implementation Guide", "Area 4"], how: "select" })).toContain("02 1 4");
    // The areas below it are read too: another "Area 4" would make the step ambiguous.
    expect((await all()).filter((x) => !x.startsWith("scroll "))).toEqual(["select 02 1 4"]);
    await act({ do: "scroll", to: "first" });
    // A real "Empty" in a node's text stays, before or after the placeholder (review of the 2023 fix).
    await P().evaluate(() => {
      const tv = (i: number) => document.querySelector(`[data-node="${i}"]`) as HTMLElement;
      tv(1).textContent = "Empty Area 2";
      tv(3).textContent = "Empty Area 4";
      const ph = tv(3).closest("tr")?.querySelector("[data-emptytext]")?.closest("td");
      if (ph) ph.parentElement?.appendChild(ph);
    });
    const w = await look();
    expect(w).toContain("    [+] Empty Area 2  {node 02 1 2}");
    expect(w).toContain("    [+] Empty Area 4 (selected)  {node 02 1 4}");
  });

  test("icon: no state anywhere: the view says so, expand clicks the icon, a path is walked by what the click drew", async () => {
    await show("icon");
    const v = await look();
    expect(v).toContain("which nodes have children cannot be read on this page");
    expect(v).not.toMatch(/\[[-+]\] (Implementation|Area)/);
    expect(await act({ do: "tree", node: "02 1 4", how: "expand" })).toContain("02 1 4");
    expect(await logged()).toEqual(["exp 02 1 4"]);
    await show("icon");
    expect(await act({ do: "tree", path: ["Implementation Guide", "Area 7", "Partner Settings"], how: "expand" })).toContain("(path Implementation Guide > Area 7 > Partner Settings)");
    expect(await logged()).toContain("exp 03 7 2");
  });

  test("icon: an open node whose children are below the held lines is not closed by an expand (review of #274)", async () => {
    await show("icon");
    expect(await act({ do: "tree", node: "02 1 6", how: "expand" })).toContain("02 1 6");
    expect(await logged()).toEqual(["exp 02 1 6"]);
    // Area 6 open on the bottom line, its children past the lines the page holds: its state cannot be read there.
    await act({ do: "scroll", to: "first" });
    expect(await act({ do: "tree", node: "02 1 6", how: "expand" })).toContain("already expanded");
    // The last node of the tree: an expand opens it and scrolls so that its children show; a second one leaves it.
    expect(await act({ do: "tree", node: "02 1 12", how: "expand" })).toContain("scrolled");
    expect(await look()).toContain("Sub 12.3");
    expect(await act({ do: "tree", node: "02 1 12", how: "expand" })).toContain("already expanded");
    // A node that is not open is not toggled by a collapse.
    expect(await act({ do: "tree", node: "02 1 11", how: "collapse" })).toContain("not expanded");
    expect(await logged()).toEqual(["exp 02 1 6", "exp 02 1 12"]);
  });

  test("icon: a path through an open node whose children are below the held lines walks on, without closing it", async () => {
    await show("icon");
    await act({ do: "tree", node: "02 1 6", how: "expand" });
    await act({ do: "scroll", to: "first" });
    expect(await act({ do: "tree", path: ["Implementation Guide", "Area 6", "Sub 6.2"], how: "select" })).toContain("Sub 6.2");
    expect(await logged()).toEqual(["exp 02 1 6"]);
  });

  test("no scrollbar found, rows held past the tree's frame: scroll says so, not 'nothing to scroll' (review of #274)", async () => {
    await show("s4");
    await P().evaluate(() => {
      const w = window as unknown as { SHOW: number; draw: () => void };
      w.SHOW = 100;
      w.draw();
      const tree = document.getElementById("tree#C9") as HTMLElement;
      tree.removeAttribute("vsbid");
      tree.removeAttribute("hsbid");
      for (const id of ["tree#C9_vscroll", "tree#C9_hscroll"]) document.getElementById(id)?.removeAttribute("ct");
    });
    expect(await look()).toContain("nodes shown of 12");
    const r = await act({ do: "scroll", to: "next" }).catch((e: Error) => e.message);
    expect(r).not.toContain("nothing to scroll");
    expect(r).toContain("could not be found");
  });

  test("none: no state and no expander: never 'no children'; the answer says what to do instead", async () => {
    await show("none");
    const e = await act({ do: "tree", node: "02 1 4", how: "expand" }).catch((x: Error) => x.message);
    expect(e).not.toContain("no children");
    expect(e).toContain("neither its expand state nor an expander");
    expect(await logged()).toEqual([]);
  });

  test("guard: tree verbs, Right and scroll run with writes off; opening a node or its activity keeps its judgement", async () => {
    const off = policyFromEnv({ SAP_WRITE: "off" });
    const runs = async (a: Record<string, unknown>) => {
      const action = normalizeAction(a);
      const judged = await webguiAssessInFrame(f(), action);
      return [JSON.stringify(a), judged.risk, decide(off, action, judged, false, false).run];
    };
    for (const mode of ["s4", "s23", "s23menu", "nok5", "none"]) {
      await show(mode);
      for (const a of [
        { id: SHORT, do: "tree", node: "02 1 4", how: "expand" },
        { id: SHORT, do: "tree", node: "02 1 4", how: "collapse" },
        { id: SHORT, do: "tree", path: ["Implementation Guide", "Area 7"], how: "expand" },
        { id: SHORT, do: "scroll", to: "next" },
      ])
        expect(await runs(a)).toEqual([JSON.stringify(a), "read", true]);
      // Right and Left open and close the focused node now: judged as before (a key that stays in the page), run with writes off.
      const right = { do: "key", key: "Right" };
      expect(await runs(right)).toEqual([JSON.stringify(right), "navigate", true]);
      // Opening a node or its activity: a navigation, as before.
      for (const a of [
        { id: SHORT, do: "tree", node: "02 1 3", how: "double" },
        { id: SHORT, do: "tree", node: "02 1 3", col: "2" },
      ])
        expect((await runs(a)).slice(0, 2)).toEqual([JSON.stringify(a), "navigate"]);
    }
  });
});
