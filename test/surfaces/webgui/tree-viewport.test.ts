/**
 * A Web GUI tree longer than its frame (an IMG-like tree, SPRO): the view
 * says which rows are on screen, a read of the whole tree leaves it where it
 * was, and an action on a node the tree is scrolled away from scrolls to it
 * first. Codex on SPRO (2026-12-15): a read found "Sales and Distribution",
 * left the tree scrolled past it, and the next click on its id failed.
 * Synthetic page in Web GUI's markup; the tree draws only the rows in view,
 * as Web GUI does. Needs a Chrome: SAP_TEST_CHROME=/path/to/chrome.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { webguiActInFrame, webguiAssessInFrame, webguiLookInFrame, webguiSessionOf } from "../../../src/surfaces/webgui/index.js";
import { view } from "../../../src/surfaces/webgui/reader.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string, modal = 0) => `{ModalNo:${modal},SID:'${id}',Type:'${type}'}`;
const T = "wnd[0]/usr/cntlTREE/shellcont/shell";
const N = 30;
const SD = 22;
const key = (i: number) => `K${String(i).padStart(3, "0")}`;
const keys = Array.from({ length: N }, (_, i) => `['${key(i)}',0,-1]`).join(",");

// Node i: a folder when i is a multiple of 5 ("Sales and Distribution" at 22 too), else an activity with two icons
// that are links (documentation, activity), as SPRO draws them. Five rows show at a time.
const PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Customizing\\x20tree'}">Customizing tree</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<table id="tree#7" ct="STCS" style="width:500px" lsdata="{29:{ModalNo:0,SID:'${T}',Type:'GuiTree',nodeindexes:[0,${keys}]}}"><tbody id="ROWS"></tbody></table>
<div id="tree#7-scrollV" ct="SCB" style="width:16px;height:60px" lsdata="{0:1,1:26,3:5,6:'tree\\x237',10:${N}}">&nbsp;</div>
<script>
  var SD = ${SD};
  function key(i) { return 'K' + ('00' + i).slice(-3); }
  function text(i) { return i === SD ? 'Sales and Distribution' : (i % 5 === 0 ? 'Area ' + i : 'Activity ' + i); }
  function folder(i) { return i % 5 === 0 || i === SD; }
  function note(x) { window.log = (window.log || []).concat(x); }
  function item(i, name, title) {
    return '<a id="tree#7#' + (i + 1) + '#1#' + name + '#i" ct="LN" title="' + title + '" style="display:inline-block;width:16px;height:16px" onclick="note(\\'item ' + key(i) + '/' + name + '\\')"><img alt=""><span></span></a>';
  }
  function draw(first) {
    var rows = '';
    for (var i = first; i < first + 5 && i < ${N}; i++) {
      var items = folder(i) ? '' : item(i, '1', 'IMG activity documentation') + item(i, '2', 'IMG - Activity');
      var exp = folder(i) ? '<span acf="EXP" style="display:inline-block;width:10px;height:10px" onclick="note(\\'exp ' + key(i) + '\\')"></span>' : '';
      rows += '<tr iidx="' + i + '" dddata="' + key(i) + '#2"><td id="tree#7#' + (i + 1) + '#1" subct="HIC" lsdata="{5:\\'' + (folder(i) ? 'COLLAPSED' : 'INDENT') + '\\'}" lsmatrixrowindex="' + (i + 1) + '" lsmatrixcolindex="0" lv="' + (folder(i) ? 0 : 1) + '">'
        + '<table><tbody><tr><td>' + exp + items + '</td><td><span ct="TV" id="tree#7#' + (i + 1) + '#1#TEXT#i" ondblclick="note(\\'dbl ' + key(i) + '\\')" onclick="note(\\'click ' + key(i) + '\\')">' + text(i) + '</span></td></tr></tbody></table></td></tr>';
    }
    document.getElementById('ROWS').innerHTML = rows;
    document.getElementById('tree#7-scrollV').setAttribute('lsdata', "{0:" + (first + 1) + ",1:26,3:5,6:'tree\\\\x237',10:${N}}");
  }
  function UCF_Scrollbar() { this.pos = 1; }
  UCF_Scrollbar.prototype.onmouseup = function () {};
  UCF_Scrollbar.prototype.iGetFirstVisibleItem = function () { return this.pos; };
  UCF_Scrollbar.prototype.iGetMaxScrollTo = function () { return 26; };
  UCF_Scrollbar.prototype.scrollToPosition = function (n) { this.pos = n; note('scroll ' + (n - 1)); draw(n - 1); };
  var bar = new UCF_Scrollbar();
  document.getElementById('tree#7-scrollV').addEventListener('mouseup', function (e) { bar.onmouseup(e); });
  draw(0);
</script>
</body></html>`;

describe.skipIf(!exe)("Web GUI: a tree longer than its frame", () => {
  let context: BrowserContext;
  let page: Page;
  const f = () => page.mainFrame();
  const full = async () => (await webguiLookInFrame(f(), false)) ?? "";
  // A double-click sends two clicks first: they are left out.
  const logged = async () => (await page.evaluate(() => (window as unknown as { log?: string[] }).log ?? [])).filter((x) => !x.startsWith("click "));
  const at = () => page.evaluate(() => (window as unknown as { bar: { pos: number } }).bar.pos - 1);
  /** The tree scrolled to row `n`, as a person or an earlier read left it; the log cleared. */
  const leave = async (n: number) => {
    await page.evaluate((x) => {
      const w = window as unknown as { bar: { pos: number }; draw: (n: number) => void; log?: string[] };
      w.bar.pos = x + 1;
      w.draw(x);
      w.log = [];
    }, n);
  };
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    fastWebGuiFrame(page.mainFrame());
  });
  afterAll(async () => {
    await context?.close();
  });
  const show = async () => {
    await page.setContent(PAGE);
  };

  test("the tree's line says which rows are on screen, and each node names its items by their tooltips", async () => {
    await show();
    await leave(10);
    const lines = (await full()).split("\n");
    expect(lines).toContain(`${T}  tree  5 nodes shown of 30 (rows 10 to 14 on screen; scroll for the others; an action on any node scrolls to it); "tree" with "node" and "col":"<item>" clicks a node's item; "path":["<text>","<text>"] walks down from the top, and with "col":"<item>" clicks that node's item, in one call`);
    // Each item by what SAP says it does: before, "[items 1=IMG activity documentation, 2]" left "2" to a legend.
    expect(lines).toContain("    Activity 11 [items 1=IMG activity documentation, 2=IMG - Activity]  {node K011}");
    expect(lines).toContain("  [+] Area 10  {node K010}");
  });

  test("a read of the whole tree lists every node and leaves the tree where it was", async () => {
    await show();
    await leave(10);
    const out = await view(webguiSessionOf(f()), { compact: true, id: T, rows: { from: 0, to: 29 } });
    expect(out).toContain("[+] Sales and Distribution  {node K022}");
    expect(out).toContain("Activity 29 [items 1=IMG activity documentation, 2=IMG - Activity]  {node K029}");
    expect(out).toContain("the tree is scrolled back to row 10, as it was; an action on any node scrolls to it.");
    expect(await at()).toBe(10);
  });

  test("a double-click on a node the tree is scrolled past scrolls to it first, then opens it", async () => {
    await show();
    await leave(25);
    const said = await webguiActInFrame(f(), { do: "tree", id: T, node: "K012", how: "double" });
    expect(said).toContain("tree double K012");
    expect(said).toContain(`(scrolled ${T} to it: rows 12 to 16 of 30 on screen)`);
    expect(await logged()).toEqual(["scroll 12", "dbl K012"]);
  });

  test("an item of a node off screen: the tree scrolls, then the item takes one click", async () => {
    await show();
    await leave(0);
    expect(await webguiActInFrame(f(), { do: "tree", id: T, node: "K021", col: "2" })).toContain("tree clicked item 2 of node K021");
    expect(await logged()).toEqual(["scroll 21", "item K021/2"]);
  });

  test("expand of a node off screen: the tree scrolls to it and its expander is clicked", async () => {
    await show();
    await leave(0);
    // The page's expander only notes the click (it does not open the node): the answer says so, and claims no expand.
    expect(await webguiActInFrame(f(), { do: "tree", id: T, node: "K022", how: "expand" })).toContain("clicked the expander of K022, but it still reads collapsed");
    expect(await logged()).toEqual(["scroll 22", "exp K022"]);
  });

  test("a node on screen is acted on where it is: no scroll", async () => {
    await show();
    await leave(10);
    await webguiActInFrame(f(), { do: "tree", id: T, node: "K011", how: "double" });
    expect(await logged()).toEqual(["dbl K011"]);
  });

  test("a node by its text: the whole text before one that only starts with it; several are refused by key; the only start is taken", async () => {
    await show();
    await leave(0);
    // Rows 0 to 4 are drawn: the first one's text now starts with the second one's, and two start with "Area".
    const rename = () => page.evaluate(() => {
      const t = (i: number, s: string) => ((document.querySelector(`tr[iidx="${i}"] [ct=TV]`) as HTMLElement).textContent = s);
      t(0, "Area 51 (closed)");
      t(1, "Area 51");
      t(2, "Billing");
    });
    await rename();
    const said = await webguiActInFrame(f(), { do: "tree", id: T, node: "Area 51", how: "double" });
    expect(said).toStartWith('tree double K001 ("Area 51" is node K001)');
    expect(await logged()).toEqual(["dbl K001"]);
    await leave(0);
    await rename();
    expect(await webguiActInFrame(f(), { do: "tree", id: T, node: "Area", how: "double" }).catch((e: Error) => e.message)).toContain(`"Area" fits 2 nodes of ${T}: "Area 51 (closed)" (K000), "Area 51" (K001). Give the key of the one meant, or its whole text.`);
    expect(await logged()).toEqual([]);
    // The start of one text: taken where the page holds every line, and the answer says the whole text.
    await page.evaluate(() => {
      document.getElementById("tree#7-scrollV")?.remove();
      const t = document.getElementById("tree#7") as HTMLElement;
      for (const n of ["lsdata", "data-ls"]) if (t.hasAttribute(n)) t.setAttribute(n, (t.getAttribute(n) ?? "").replace(/,\['K005'.*?\]\]/, "]"));
    });
    expect(await webguiActInFrame(f(), { do: "tree", id: T, node: "bill", how: "select" })).toStartWith('tree select K002 ("bill" is node K002 "Billing")');
  });

  test("the start of a node's text is refused while rows of the tree are not on the page: one of them may have it as its whole text", async () => {
    await show();
    await leave(0);
    await page.evaluate(() => ((document.querySelector('tr[iidx="1"] [ct=TV]') as HTMLElement).textContent = "Sales and Distribution (archived)"));
    const said = await webguiActInFrame(f(), { do: "tree", id: T, node: "Sales and Distribution", how: "double" }).catch((e: Error) => e.message);
    expect(said).toContain(`"Sales and Distribution" is only the start of node "Sales and Distribution (archived)" (K001) of ${T}, and the page does not hold the rows from 5 on, where another node may be named so. Give the key of the one meant, or its "path".`);
    expect(await logged()).toEqual([]);
    // The whole text of a node on the page is that node.
    expect(await webguiActInFrame(f(), { do: "tree", id: T, node: "Sales and Distribution (archived)", how: "double" })).toStartWith("tree double K001");
    expect(await logged()).toEqual(["dbl K001"]);
  });

  test("a key the page holds no row of goes before a text that starts with it", async () => {
    await show();
    await leave(0);
    await page.evaluate(() => ((document.querySelector('tr[iidx="1"] [ct=TV]') as HTMLElement).textContent = "K012 replacement"));
    expect(await webguiActInFrame(f(), { do: "tree", id: T, node: "K012", how: "double" })).toContain("tree double K012");
    expect(await logged()).toEqual(["scroll 12", "dbl K012"]);
  });

  test("a column or item the node has none of is said, and the node is not opened instead", async () => {
    await show();
    await leave(0);
    expect(await webguiActInFrame(f(), { do: "tree", id: T, node: "K001", col: "7", how: "double" }).catch((e: Error) => e.message)).toContain(`node K001 has no cell in column 7 of ${T} on this page: nothing was done`);
    expect(await logged()).toEqual([]);
  });

  test("a node the tree does not have is said, and nothing moves", async () => {
    await show();
    await leave(10);
    const e = await webguiActInFrame(f(), { do: "tree", id: T, node: "K999", how: "double" }).catch((x: Error) => x.message);
    expect(e).toContain("no node K999");
    expect(await logged()).toEqual([]);
  });

  test("guard: expanding a node is a read, opening one or its activity is a navigation, as before", async () => {
    await show();
    expect((await webguiAssessInFrame(f(), { do: "tree", id: T, node: "K022", how: "expand" })).risk).toBe("read");
    expect((await webguiAssessInFrame(f(), { do: "tree", id: T, node: "K012", how: "double" })).risk).toBe("navigate");
    expect((await webguiAssessInFrame(f(), { do: "tree", id: T, node: "K021", col: "2" })).risk).toBe("navigate");
  });
});
