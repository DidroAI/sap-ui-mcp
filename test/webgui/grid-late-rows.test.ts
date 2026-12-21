/**
 * A long read of a Web GUI grid whose rows are drawn a moment after the scroll's request (live, ME2N, bench
 * 2026-12-05: rows 22 to 74 read as 22 to 65). A synthetic grid of 30 rows that shows 5, with a stand-in for
 * Web GUI's scrollbar object (see webgui/table-rows.test.ts). Needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/webgui/grid-late-rows.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { webguiSessionOf } from "../../src/webgui/index.js";
import { view } from "../../src/webgui/reader.js";
import { fastWebGuiFrame, openTestPage } from "../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const G = "wnd[0]/usr/cntlGRID/shellcont/shell";

const PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Orders'}">Orders</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<table id="grid#9" ct="STCS" lsdata="{29:{ColumnIDs:['EBELN'],${sid(G, "GuiGridView").slice(1)}}" style="width:400px">
  <thead><tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid(`${G}/colEBELN`, "GuiTableColumn")}}">Order</th></tr></thead>
  <tbody id="ROWS"></tbody>
</table>
<div id="grid-vscroll" ct="SCB" style="width:16px;height:60px" lsdata="{0:1,1:26,3:5,6:'grid\\x239',10:30}">&nbsp;</div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZT'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'ZPROG/0100'}"></div>
<script>
  function draw(first) {
    var rows = '';
    for (var i = 0; i < 5; i++) {
      var n = first + i;
      rows += '<tr><td lsmatrixrowindex="' + (n + 1) + '" lsmatrixcolindex="1">' + (4500000 + n) + '</td></tr>';
    }
    document.getElementById('ROWS').innerHTML = rows;
    document.getElementById('grid-vscroll').setAttribute('lsdata', "{0:" + (first + 1) + ",1:26,3:5,6:'grid\\\\x239',10:30}");
  }
  function UCF_Scrollbar() { this.pos = 1; }
  UCF_Scrollbar.prototype.onmouseup = function () {};
  UCF_Scrollbar.prototype.iGetFirstVisibleItem = function () { return this.pos; };
  UCF_Scrollbar.prototype.iGetMaxScrollTo = function () { return 26; };
  // The rows of the new place come a moment after the request; until then the grid shows the rows it had. A quarter
  // of a second: a read that does not wait for them comes some 20 ms after the scroll and gets the old rows.
  UCF_Scrollbar.prototype.scrollToPosition = function (n) {
    this.pos = n;
    setTimeout(function () { draw(n - 1); }, 250);
  };
  var bar = new UCF_Scrollbar();
  document.getElementById('grid-vscroll').addEventListener('mouseup', function (e) { bar.onmouseup(e); });
  draw(0);
</script>
</body></html>`;

describe.skipIf(!exe)("Web GUI grid: rows drawn late after a scroll, in a browser", () => {
  let context: BrowserContext;
  let page: Page;
  beforeAll(async () => {
    ({ context, page } = await openTestPage({ viewport: { width: 1200, height: 1400 } }));
    fastWebGuiFrame(page.mainFrame());
    await page.setContent(PAGE);
  });
  afterAll(async () => {
    await context?.close();
  });

  test("a long read waits for the rows it scrolled to: every row of the range is read", async () => {
    const out = (await view(webguiSessionOf(page.mainFrame()), { compact: true, id: "cntlGRID/shellcont/shell", rows: { from: 0, to: 29 } })).split("\n");
    const rows = out.filter((l) => /^ {2}row \d+:/.test(l));
    expect(rows.length).toBe(30);
    expect(rows.at(-1)).toBe("  row 29: 4500029");
  }, 30000);
});
