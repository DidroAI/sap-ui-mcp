/**
 * A Web GUI table control half below the bottom of the page (bench MD-01,
 * Web GUI ECC, 2026-12-05: XD01's Taxes table said "rows 13 (visible 6)"
 * and showed rows 0 to 2; "rows 3-8" said they hold nothing and "scroll to
 * 3" said it was already there). The reader reads only the cells in the
 * page's view: the table is brought into view before its rows are read. A
 * synthetic table of 13 rows that shows 6, under a block that pushes it
 * down. Needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/webgui-table-below-page.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { BrowserContext, Frame, Page } from "playwright-core";
import { webguiActInFrame, webguiLookInFrame, webguiSessionOf } from "../src/webgui/index.js";
import { assess, view } from "../src/webgui/reader.js";
import { fastWebGuiFrame, openTestPage } from "./shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const T = "wnd[0]/usr/tblZTAXES";
const COUNTRIES = ["AR", "CN", "DE", "ES", "FR", "GB", "IT", "JP", "NL", "PL", "SE", "US", "ZA"];

const page = (all: boolean) => `<!doctype html><html lang="en"><head><title>Synthetic</title><style>td{height:40px}</style></head><body style="margin:0">
<div id="cuaheader" lsdata="{1:'Create\\x20customer'}">Create customer</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div style="height:260px">&nbsp;</div>
<table id="tbl1" ct="STCS" lsdata="{10:'NONE',29:{ColumnIds:['ZKNVI-ALAND','ZKNVI-TAXKD'],${sid(T, "GuiTableControl").slice(1)}}" style="width:600px">
  <thead><tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid(`${T}/colZKNVI-ALAND`, "GuiTableColumn")}}">Country</th>
      <th lsmatrixrowindex="0" lsmatrixcolindex="2" lsdata="{17:${sid(`${T}/colZKNVI-TAXKD`, "GuiTableColumn")}}">Tax classification</th></tr></thead>
  <tbody id="ROWS"></tbody>
</table>
<div id="tbl1-vscroll" ct="SCB" style="width:16px;height:60px" lsdata="{0:1,1:${all ? 1 : 8},3:6,6:'tbl1',10:13}">&nbsp;</div>
<div style="height:600px">&nbsp;</div>
<div id="msgarea"><span ct="TV">XYZ (100)</span></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'XD01'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'SAPMF02D/7000'}"></div>
<script>
  var countries = ${JSON.stringify(COUNTRIES)};
  window.first = 0;
  function sid(id, type) { return "{ModalNo:0,SID:'" + id + "',Type:'" + type + "'}"; }
  function draw(first) {
    window.first = first;
    var rows = '';
    for (var i = 0; i < ${all ? 13 : 6}; i++) {
      var n = first + i;
      rows += '<tr><td><span class="lsField lsField--table lsField--readonly"><input readonly value="' + countries[n] + '" lsdata="{0:\\'FREETEXT\\',20:' + sid('${T}/ctxtZKNVI-ALAND[0,' + i + ']', 'GuiCTextField') + '}"></span></td>'
        + '<td><span class="lsField lsField--table"><input value="' + (n % 2) + '" lsdata="{0:\\'FREETEXT\\',20:' + sid('${T}/ctxtZKNVI-TAXKD[1,' + i + ']', 'GuiCTextField') + '}"></span></td></tr>';
    }
    document.getElementById('ROWS').innerHTML = rows;
    document.getElementById('tbl1-vscroll').setAttribute('lsdata', "{0:" + (first + 1) + ",1:${all ? 1 : 8},3:6,6:'tbl1',10:13}");
  }
  function UCF_Scrollbar() { this.pos = 1; }
  UCF_Scrollbar.prototype.onmouseup = function () {};
  UCF_Scrollbar.prototype.iGetFirstVisibleItem = function () { return this.pos; };
  UCF_Scrollbar.prototype.iGetMaxScrollTo = function () { return ${all ? 1 : 8}; };
  UCF_Scrollbar.prototype.scrollToPosition = function (n) { this.pos = n; draw(n - 1); };
  var bar = new UCF_Scrollbar();
  document.getElementById('tbl1-vscroll').addEventListener('mouseup', function (e) { bar.onmouseup(e); });
  draw(0);
</script>
</body></html>`;

const rowsOf = (out: string): string[] => out.split("\n").filter((l) => /^ {2}row \d+:/.test(l));

function suite(name: string, all: boolean, more: (ctx: { frame: () => Frame }) => void) {
  describe.skipIf(!exe)(name, () => {
    let context: BrowserContext;
    let p: Page;
    beforeAll(async () => {
      // 460 px high: the table starts at about 280 px, so only its rows 0 to 2 are in the page's view.
      ({ context, page: p } = await openTestPage({ viewport: { width: 1000, height: 460 } }));
      fastWebGuiFrame(p.mainFrame());
      await p.setContent(page(all));
    });
    beforeEach(async () => {
      await p.evaluate(() => {
        (window as unknown as { bar: { scrollToPosition(n: number): void } }).bar.scrollToPosition(1);
        window.scrollTo(0, 0);
      });
    });
    afterAll(async () => {
      await context?.close();
    });
    const frame = () => p.mainFrame();
    const session = () => webguiSessionOf(frame());

    test("the reader alone shows the rows in the page's view only (what MD-01 saw)", async () => {
      expect(rowsOf((await webguiLookInFrame(frame(), true)) ?? "").map((l) => l.replace(/;.*$/, ""))).toEqual(["  row 0: Country=AR", "  row 1: Country=CN", "  row 2: Country=DE"]);
    });

    test("the view of the screen reads the rows below the bottom of the page", async () => {
      const shown = rowsOf(await view(session(), { compact: true })).map((l) => l.replace(/;.*$/, ""));
      expect(shown.slice(0, 6)).toEqual(["  row 0: Country=AR", "  row 1: Country=CN", "  row 2: Country=DE", "  row 3: Country=ES", "  row 4: Country=FR", "  row 5: Country=GB"]);
    });

    test('"rows 3-8" reads rows 3 to 8, not "hold nothing"', async () => {
      const out = await view(session(), { compact: true, id: "tblZTAXES", rows: { from: 3, to: 8 } });
      expect(out).not.toContain("hold nothing");
      expect(rowsOf(out).map((l) => l.replace(/;.*$/, ""))).toEqual(["  row 3: Country=ES", "  row 4: Country=FR", "  row 5: Country=GB", "  row 6: Country=IT", "  row 7: Country=JP", "  row 8: Country=NL"]);
    });

    test("a table in the page's view is not read again", async () => {
      await p.evaluate(() => document.getElementById("tbl1")?.scrollIntoView({ block: "start" }));
      const y = await p.evaluate(() => window.scrollY);
      expect(rowsOf(await view(session(), { compact: true })).length).toBeGreaterThanOrEqual(6);
      expect(await p.evaluate(() => window.scrollY)).toBe(y);
    });

    test("after a look moved the page, a cell above the page's view is judged as that cell, not as unknown", async () => {
      await view(session(), { compact: true });
      const above = await p.evaluate(() => (document.querySelector("#ROWS tr")?.getBoundingClientRect().bottom ?? 0) <= 0);
      expect(above).toBe(true);
      const r = await assess(session(), { do: "dblclick", id: `${T}/ctxtZKNVI-ALAND[0,0]` });
      expect(r.reason).not.toContain("not on the screen the server read");
      expect(r.risk).not.toBe("commit");
    });

    more({ frame });
  });
}

suite("Web GUI table control half below the bottom of the page, in a browser", false, () => {});

// As ECC drew XD01's Taxes table: every row in the page, and a scrollbar that does not move (its maximum is 1).
suite("Web GUI table control with all its rows in the page, half below its bottom, in a browser", true, ({ frame }) => {
  test("scroll to a row SAP shows but the page does not: the page moves, and the answer says so", async () => {
    expect(await webguiActInFrame(frame(), { do: "scroll", id: "tblZTAXES", to: 3 })).toStartWith(`scrolled ${T}: rows 0 to 5 of 13 (the page, to show the table; its rows did not move)`);
    expect(rowsOf((await webguiLookInFrame(frame(), true)) ?? "")).toContain("  row 3: Country=ES; Tax classification=1");
    // In view now: nothing moves.
    expect(await webguiActInFrame(frame(), { do: "scroll", id: "tblZTAXES", to: 3 })).toStartWith(`${T} is already there: rows 0 to 5 of 13`);
  });
});
