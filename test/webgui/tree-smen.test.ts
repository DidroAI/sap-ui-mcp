/**
 * SAP Easy Access (SMEN) in Web GUI with the lsdata of S/4HANA 2023 FPS03, whose keys are names (GitHub #273, third
 * report): the hierarchy cell's state in sStatus, a text view's text in sText, the scrollbar's values in iValue,
 * iMaximum, iLargeChange, sScrolledElementId and iItemCount. The cell is the one the reporter posted (made-up labels);
 * the row around it is SAP Easy Access's on S/4HANA 2025, with the "Empty" placeholder S/4HANA 2023 draws before each
 * node's text. The page holds every line of the tree; the lines outside the frame have no size, as Web GUI draws them.
 * A path walk there failed with "fits N nodes" for names the view showed once. Modes:
 *   fps03   as described, every place of the node state filled
 *   stale   rows past the tree's last line stay in the page after a collapse (not drawn)
 *   dup     a second row, not drawn, for each node line that has a key
 *   held    the nodes of a collapsed folder stay in the page below it, not drawn
 *   hint    each text view also holds hidden text for screen readers before the node's text
 *   named   the node state only in sStatus; no nodeindexes; the tree does not name its scrollbar, which names the
 *           tree in sScrolledElementId, and whose object does not say where it is (only its lsdata does)
 * Modes combine with "+" ("held+named").
 * Needs a Chrome: SAP_TEST_CHROME=/path/to/chrome.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { webguiActInFrame, webguiAssessInFrame, webguiLookInFrame } from "../../src/webgui/index.js";
import { fastWebGuiFrame, openTestPage } from "../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const T = "wnd[0]/usr/cntlIMAGE_CONTAINER/shellcont/shell/shellcont[0]/shell";
const SHORT = "cntlIMAGE_CONTAINER/shell";
const ROOT = "User Menu for TESTER";

const PAGE = (mode: string) => `<!doctype html><html lang="en"><head><title>Synthetic</title><style>table{border-collapse:collapse;border-spacing:0}td{padding:0;line-height:16px}</style></head><body>
<div id="cuaheader" lsdata="{1:'SAP\\x20Easy\\x20Access\\x20-\\x20User\\x20Menu'}">SAP Easy Access - User Menu</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:{ModalNo:0,SID:'wnd[0]/tbar[0]/okcd',Type:'GuiOKCodeField'}}">
<div id="tree#C7" ct="STCS" ${mode.split("+").includes("named") ? "" : 'vsbid="tree#C7_vscroll"'} style="width:600px;height:240px;overflow:hidden"><table role="presentation"><tbody id="ROWS"></tbody></table></div>
<div id="tree#C7_vscroll" ct="SCB" scd="VERTICAL" class="lsScrollbar lsScrollbar--vertical" style="width:12px;height:200px">&nbsp;</div>
<script>
  var MODE = ${JSON.stringify(mode)};
  function has(m) { return MODE.split('+').indexOf(m) >= 0; }
  var SHOW = 8;
  function node(key, text, kids) { return { key: key, text: text, kids: kids || null, open: false }; }
  function leaves(prefix, k, n) { var out = []; for (var i = 1; i <= n; i++) out.push(node(prefix + (k + i), 'Report ' + i)); return out; }
  var fav = node('Favo', 'Favorites', [node('F01', 'Display Sales Order'), node('F02', 'Display Customer')]);
  var root = node('', ${JSON.stringify(ROOT)}, [
    node('0000000002', 'Deep Tree', [node('0000000003', 'Level Two', [node('0000000004', 'Level Three')])]),
    node('0000000006', 'Test Case: New Menu', [node('0000000007', 'Display Material'), node('0000000008', 'Change Material')]),
    node('0000000009', 'APIs', [node('0000000010', 'Released APIs'), node('0000000011', 'APIs for Partners'), node('0000000012', 'API Hub')]),
    node('0000000013', 'Reports', leaves('00000000', 13, 6)),
    node('0000000020', 'Display Material'),
    node('0000000021', 'Tools', [node('0000000022', 'Tool One'), node('0000000023', 'Tool Two')]),
  ]);
  root.open = true;
  function lines() { var out = []; [fav, root].forEach(function (top) { (function walk(n, lv) { out.push({ n: n, lv: lv }); if (n.kids && n.open) n.kids.forEach(function (c) { walk(c, lv + 1); }); })(top, 0); }); return out; }
  function note(x) { window.log = (window.log || []).concat(x); }
  function toggle(i) { var l = lines()[i]; if (!l || !l.n.kids) return; l.n.open = !l.n.open; note((l.n.open ? 'exp ' : 'col ') + (l.n.key || 'Root')); draw(); }
  function esc(s) { return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;'); }
  // One line: the hierarchy cell as FPS03 draws it (named lsdata), the melting group of SAP Easy Access.
  function row(i, l, hidden, copy) {
    var n = l.n, folder = !!n.kids, st = folder ? (n.open ? 'EXPANDED' : 'COLLAPSED') : 'INDENT';
    var all = !has('named'), act = folder ? (n.open ? 'HICCOL' : 'HICEXP') : '';
    var cellLs = { x: 0, sStatus: st };
    var icon = '<span tabindex="0" role="none"' + (folder ? ' data-toggle="' + i + '"' : '') + ' class="lsSTStatusImg lsMirrorRtl' + (folder ? ' lsSTStatusIcon' + (all ? (n.open ? ' urSTExpOp' : ' urSTExpClo') : '') : '') + ' urCursorClickable" style="display:inline-block;width:24px;height:16px"></span>';
    var tvLs = { sText: n.text, bWrapping: false, bUsedInSapTable: true, sCustomData: { ctmenu: true, focusable: 'X' } };
    var hint = has('hint') ? '<span style="display:none">' + (folder ? 'Folder ' : 'Transaction ') + '</span>' : '';
    var style = hidden ? ' style="display:none"' : ' style="height:25px"';
    return '<tr iidx="' + i + '" role="row"' + (n.key ? ' dddata="' + n.key + '#1#1#1"' : '') + style + (copy ? ' data-copy="1"' : '') + '>'
      + '<td id="tree#C7#' + (i + 1) + '#1" subct="HIC" lsdata="' + esc(JSON.stringify(cellLs)) + '" lsmatrixrowindex="' + (copy ? 900 + i : i) + '" lsmatrixcolindex="0"'
      + (all && act ? ' altaction="' + act + '"' : '') + ' role="gridcell" ut="2" lv="' + l.lv + '"' + (all && folder ? ' st="' + (n.open ? '+' : '-') + '"' : '')
      + ' class="urSTC urST3TDHic urST5L">'
      + '<table role="presentation" class="urST3HTblF"><tbody><tr role="presentation"><td style="width:6px"></td>'
      + '<td role="presentation"' + (all && act ? ' acf="' + act + '"' : '') + ' class="lsSTHierarchicalSpace" style="width:' + (24 + 16 * l.lv) + 'px;text-align:right"><div class="lsSTStatusIconCnt">' + icon + '</div>'
      + '<span style="display:none">Level ' + l.lv + '</span></td>'
      + '<td role="group" aria-roledescription="Tree Node" class="urST5HasContentDiv urST3TDMG"><div class="urST5ContentDiv">'
      + '<table ct="MG" role="group" class="lsMeltingGroup" cellpadding="0" cellspacing="0" style="display:inline-table"><tbody><tr>'
      + '<td class="lsMeltingGroup--cell lsMeltingGroup--firstcell"><span ct="TV" tabindex="0" lsdata="' + esc(JSON.stringify({ bUsedInSapTable: true, sCustomData: { focusable: 'X' } })) + '" data-emptytext="true" class="lsTextView lsTextView--emptytext"> Empty</span></td>'
      + '<td class="lsMeltingGroup--cell"><span ct="L" class="lsLabel lsLabel--onlyimage" style="display:inline-block;width:16px;height:16px"></span></td>'
      + '<td class="lsMeltingGroup--cell lsMeltingGroup--lastcell"><span ct="TV" tabindex="0" role="button" lsdata="' + esc(JSON.stringify(tvLs)) + '" class="lsTextView urColorTxtStandard" data-node="' + i + '">' + hint + n.text + '</span></td>'
      + '</tr></tbody></table></div></td></tr></tbody></table></td></tr>';
  }
  var drawn = {};
  function draw() {
    var ls = lines(), first = bar.pos - 1, out = '';
    if (first > Math.max(0, ls.length - SHOW)) { first = Math.max(0, ls.length - SHOW); bar.pos = first + 1; }
    var now = {};
    for (var i = 0; i < ls.length; i++) {
      var hidden = i < first || i >= first + SHOW;
      now[i] = row(i, ls[i], true, false);
      out += row(i, ls[i], hidden, false);
      if (has('dup') && ls[i].n.key) out += row(i, ls[i], true, true);
      // The nodes of a collapsed folder, held below it without a size (and without a line of their own).
      if (has('held') && ls[i].n.kids && !ls[i].n.open) ls[i].n.kids.forEach(function (c) { out += row(i, { n: c, lv: ls[i].lv + 1 }, true, true); });
    }
    // Rows past the last line, from an earlier draw: left in the page.
    if (has('stale')) Object.keys(drawn).forEach(function (k) { if (Number(k) >= ls.length) { out += drawn[k]; now[k] = drawn[k]; } });
    drawn = now;
    document.getElementById('ROWS').innerHTML = out;
    var idx = ls.map(function (l) { return [l.n.key || 'Root', l.n.kids ? 1 : 2, l.lv - 1]; });
    var treeLs = { '34': { SID: '${T}', Type: 'GuiTree' } };
    if (!has('named')) treeLs['34'].nodeindexes = [0].concat(idx);
    document.getElementById('tree#C7').setAttribute('lsdata', JSON.stringify(treeLs));
    document.getElementById('tree#C7_vscroll').setAttribute('lsdata', JSON.stringify({ iValue: first + 1, iMaximum: Math.max(1, ls.length - SHOW + 1), iMinimum: 1, iLargeChange: SHOW, sScrolledElementId: 'tree#C7', bShowScrollTip: true, iItemCount: ls.length }));
  }
  // Web GUI's scrollbar object knows its page size; in the named mode only the lsdata says it.
  function UCF_Scrollbar() { this.pos = 1; if (!has('named')) this.iLargeChange = SHOW; }
  UCF_Scrollbar.prototype.onmouseup = function () {};
  UCF_Scrollbar.prototype.scrollToPosition = function (n) { this.pos = n; note('scroll ' + (n - 1)); draw(); };
  if (!has('named')) {
    UCF_Scrollbar.prototype.iGetFirstVisibleItem = function () { return this.pos; };
    UCF_Scrollbar.prototype.iGetMaxScrollTo = function () { return Math.max(1, lines().length - SHOW + 1); };
  }
  var bar = new UCF_Scrollbar();
  document.getElementById('tree#C7_vscroll').addEventListener('mouseup', function (e) { bar.onmouseup(e); });
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-toggle]');
    if (t) return toggle(Number(t.getAttribute('data-toggle')));
    var a = e.target.closest('[acf=HICEXP],[acf=HICCOL]');
    if (a) return toggle(Number(a.closest('tr[iidx]').getAttribute('iidx')));
    var tv = e.target.closest('[data-node]');
    if (tv) note('select ' + (lines()[Number(tv.getAttribute('data-node'))].n.key || 'Root'));
  });
  // A double-click on a transaction starts it; on a folder it opens or closes it, as SAP Easy Access does.
  document.addEventListener('dblclick', function (e) {
    var tv = e.target.closest('[data-node]'); if (!tv) return;
    var i = Number(tv.getAttribute('data-node')), l = lines()[i];
    if (l.n.kids) return toggle(i);
    note('start ' + l.n.key);
  });
  draw();
</script>
</body></html>`;

describe.skipIf(!exe)("Web GUI SAP Easy Access with named lsdata keys (S/4HANA 2023 FPS03, #273)", () => {
  let context: BrowserContext;
  let page: Page;
  const f = () => page.mainFrame();
  const look = async () => (await webguiLookInFrame(f(), false)) ?? "";
  const act = (a: Record<string, unknown>) => webguiActInFrame(f(), normalizeAction({ id: SHORT, ...a }));
  const fails = (a: Record<string, unknown>) => act(a).then(
    (r) => `ok: ${r}`,
    (e: Error) => e.message,
  );
  const all = async () => await page.evaluate(() => (window as unknown as { log?: string[] }).log ?? []);
  const logged = async () => (await all()).filter((x) => !x.startsWith("select ") && !x.startsWith("scroll "));
  const show = async (mode: string) => {
    await page.setContent(PAGE(mode));
    await page.evaluate(() => {
      (window as unknown as { log: string[] }).log = [];
    });
  };
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    fastWebGuiFrame(page.mainFrame());
  });
  afterAll(async () => {
    await context?.close();
  });

  for (const mode of ["fps03", "stale", "dup", "held", "hint", "named"]) {
    test(`${mode}: the view reads each node once, with its state and without the placeholder`, async () => {
      await show(mode);
      const v = await look();
      expect(v).toContain(`  [-] ${ROOT}  {node Root}`.replace("{node Root}", mode === "named" ? "{node }" : "{node Root}"));
      expect(v).toContain("    [+] Deep Tree  {node 0000000002}");
      expect(v).toContain("  [+] Favorites  {node Favo}");
      expect(v).not.toContain("Empty");
      expect(v).not.toContain("cannot be read");
      expect(v.match(/Deep Tree/g)?.length).toBe(1);
    });

    test(`${mode}: a path walk finds names shown once, also after a folder above them was opened and closed`, async () => {
      await show(mode);
      await act({ do: "tree", node: "0000000013", how: "expand" });
      await act({ do: "tree", node: "0000000013", how: "collapse" });
      expect(await act({ do: "tree", path: [ROOT, "Deep Tree"], how: "expand" })).toContain(`tree expand along ${ROOT} > Deep Tree: node 0000000002`);
      expect(await act({ do: "tree", path: [ROOT, "Test Case: New Menu"], how: "expand" })).toContain("node 0000000006");
      // A node below the top named alone: found among all the nodes, as before.
      expect(await act({ do: "tree", path: ["APIs"], how: "expand" })).toContain("node 0000000009");
      expect(await act({ do: "tree", path: [ROOT, "Tools"], how: "expand" })).toContain("node 0000000021");
      expect(await logged()).toEqual(["exp 0000000013", "col 0000000013", "exp 0000000002", "exp 0000000006", "exp 0000000009", "exp 0000000021"]);
    });
  }

  test("stale: rows left past the last line are no nodes: a name fits one node, and an unknown one is said absent with the real nodes", async () => {
    await show("stale");
    await act({ do: "tree", node: "0000000013", how: "expand" });
    await act({ do: "tree", node: "0000000013", how: "collapse" });
    // Main read the rows left past the end as nodes: "Tools" fits 2 nodes under the user menu, and 2 at the top.
    expect(await fails({ do: "tree", path: [ROOT, "Tools"], how: "select" })).toContain("ok: tree select 0000000021");
    expect(await fails({ do: "tree", path: ["Tools"], how: "select" })).toContain("ok: tree select 0000000021");
    const e = await fails({ do: "tree", path: [ROOT, "Report 6"], how: "expand" });
    expect(e).toContain(`no node "Report 6" under "${ROOT}"`);
    expect(e).not.toContain("Report 3");
    expect(await logged()).toEqual(["exp 0000000013", "col 0000000013"]);
  });

  test("dup: a second row of a node is the same node: the walk clicks the one drawn", async () => {
    await show("dup");
    expect(await fails({ do: "tree", path: [ROOT, "Deep Tree", "Level Two"], how: "expand" })).toContain("ok: tree expand along");
    expect(await logged()).toEqual(["exp 0000000002", "exp 0000000003"]);
  });

  test("two different nodes with one text still fit two nodes: the walk asks which", async () => {
    await show("fps03");
    await act({ do: "tree", node: "0000000006", how: "expand" });
    // "Display Material" is a transaction under Test Case: New Menu and one under the user menu: named alone, both fit.
    const e = await fails({ do: "tree", path: ["Display Material"], how: "double" });
    expect(e).toContain('"Display Material" fits 2 nodes');
    expect(await logged()).toEqual(["exp 0000000006"]);
  });

  test("hint: the node's text is the one its lsdata holds (sText), not the hidden text before it", async () => {
    await show("hint");
    await act({ do: "tree", node: "0000000009", how: "expand" });
    // Main read "Folder APIs", "Transaction Released APIs", ...: "APIs" was in 3 of them and the same as none.
    expect(await fails({ do: "tree", path: ["APIs"], how: "collapse" })).toContain("ok: tree collapse 0000000009");
    expect(await fails({ do: "tree", path: [ROOT, "APIs", "Released APIs"], how: "select" })).toContain("ok: tree select 0000000010");
    expect(await logged()).toEqual(["exp 0000000009", "col 0000000009", "exp 0000000009"]);
  });

  test("named: state from sStatus only; the scrollbar found by sScrolledElementId, read from iValue, iMaximum, iLargeChange, iItemCount", async () => {
    await show("named");
    const v = await look();
    expect(v).toContain("    [+] Reports  {node 0000000013}");
    expect(v).toContain("    Display Material  {node 0000000020}");
    expect(await act({ do: "tree", node: "0000000013", how: "expand" })).toContain("tree expand 0000000013");
    expect(await act({ do: "scroll", to: "first" })).toContain("rows 0 to 7 of 14");
    expect(await look()).toContain("8 nodes shown of 14 (rows 0 to 7 on screen");
    expect(await act({ do: "scroll", to: "next" })).toContain("rows 6 to 13 of 14");
    // A leaf, by its sStatus INDENT, is one.
    expect(await fails({ do: "tree", node: "0000000020", how: "expand" })).toContain("has no children");
  });

  test("held+named: without nodeindexes, a node's own row keeps its line over a row of a closed folder (review)", async () => {
    await show("held+named");
    await act({ do: "tree", node: "0000000013", how: "expand" });
    await act({ do: "scroll", to: "next" });
    expect(await fails({ do: "tree", path: ["Favorites"], how: "expand" })).toContain("ok: tree expand along Favorites: node Favo");
    expect(await logged()).toEqual(["exp 0000000013", "exp Favo"]);
  });

  test("lsdata text: \\u escapes in single-quoted lsdata are read; an empty one gives way to the text shown (review)", async () => {
    await show("fps03");
    await page.evaluate(() => {
      const tv = (key: string) => document.querySelector(`tr[dddata^="${key}#"] [data-node]`) as HTMLElement;
      tv("0000000021").setAttribute("lsdata", "{0:'Tools\\x20\\u00e4ndern'}");
      tv("0000000021").textContent = "Tools \u00e4ndern";
      tv("0000000013").setAttribute("lsdata", '{"sText":""}');
    });
    expect(await fails({ do: "tree", path: [ROOT, "Tools \u00e4ndern"], how: "select" })).toContain("ok: tree select 0000000021");
    expect(await fails({ do: "tree", path: [ROOT, "Reports"], how: "select" })).toContain("ok: tree select 0000000013");
  });

  test("guard: the walk and the tree verbs stay reads with writes off; a double-click on a transaction keeps its judgement", async () => {
    const off = policyFromEnv({ SAP_WRITE: "off" });
    const judged = async (a: Record<string, unknown>) => {
      const action = normalizeAction(a);
      const j = await webguiAssessInFrame(f(), action);
      return [j.risk, decide(off, action, j, false, false).run];
    };
    for (const mode of ["fps03", "stale", "dup", "named"]) {
      await show(mode);
      for (const a of [
        { id: SHORT, do: "tree", node: "0000000013", how: "expand" },
        { id: SHORT, do: "tree", node: "0000000013", how: "collapse" },
        { id: SHORT, do: "tree", path: [ROOT, "Deep Tree"], how: "expand" },
        { id: SHORT, do: "scroll", to: "next" },
      ])
        expect(await judged(a)).toEqual(["read", true]);
      for (const a of [
        { id: SHORT, do: "tree", node: "0000000020", how: "double" },
        { id: SHORT, do: "tree", path: [ROOT, "Display Material"], how: "double" },
      ])
        expect((await judged(a))[0]).toBe("navigate");
    }
  });
});
