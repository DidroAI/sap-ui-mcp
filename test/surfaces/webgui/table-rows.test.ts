/**
 * Rows of a Web GUI table control. Synthetic tables with Web GUI's markup and a stand-in for its scrollbar object
 * (see surfaces/webgui/lists.test.ts). The browser part needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webgui/table-rows.test.ts
 *
 * Rows by the one number the view prints (live 2026-11-23, MM03 "Select View(s)": after a scroll to 10 the view
 * printed "row 12 (cell row 2): View=MRP 2", and "select row 12" selected the row it called 22). A synthetic table
 * of 30 rows that shows 5.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { BrowserContext, Frame, Page } from "playwright-core";
import { compact } from "../../../src/view/compact.js";
import { webguiActInFrame, webguiLookInFrame, webguiSessionOf } from "../../../src/surfaces/webgui/index.js";
import { assess, cellLessTables, drawnRows, mergeTable, shortTables, spliceTable, view } from "../../../src/surfaces/webgui/reader.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const T = "wnd[0]/usr/tblZVIEWS";
const SEL = "urBorderBox urSTSCOuterDiv urSTRowSelSecIcon urST4LbSelIcon";
const UNSEL = "urBorderBox urSTSCOuterDiv urSTRowUnSelIcon urST4LbUnselIcon";

const PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Select\\x20views'}">Select views</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<table id="tbl1" ct="STCS" lsdata="{10:'MULTI',29:{ColumnIds:['MSICHTAUSW-DYTXT','ZX-MAT'],${sid(T, "GuiTableControl").slice(1)}}" style="width:600px">
  <thead><tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid(`${T}/colMSICHTAUSW-DYTXT`, "GuiTableColumn")}}">View</th>
      <th lsmatrixrowindex="0" lsmatrixcolindex="2" lsdata="{17:${sid(`${T}/colZX-MAT`, "GuiTableColumn")}}">Material</th></tr></thead>
  <tbody id="ROWS"></tbody>
</table>
<div id="tbl1-vscroll" ct="SCB" style="width:16px;height:60px" lsdata="{0:1,1:26,3:5,6:'tbl1',10:30}">&nbsp;</div>
<div id="msgarea"><span ct="TV">XYZ (100)</span></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'MM03'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'SAPLMGMM/0070'}"></div>
<script>
  window.sel = {};
  window.mat = {};
  window.first = 0;
  function sid(id, type) { return "{ModalNo:0,SID:'" + id + "',Type:'" + type + "'}"; }
  function draw(first) {
    window.first = first;
    var rows = '';
    for (var i = 0; i < 5; i++) {
      var n = first + i;
      var on = !!window.sel[n];
      rows += '<tr><td subct="SC" lsmatrixrowindex="' + (i + 1) + '" lsmatrixcolindex="0" class="urSTSC" onclick="toggleRow(' + n + ')"><div class="' + (on ? '${SEL}' : '${UNSEL}') + '">&nbsp;</div></td>'
        + '<td><span class="lsField lsField--table lsField--readonly"><input readonly value="View ' + n + '" lsdata="{0:\\'FREETEXT\\',20:' + sid('${T}/txtMSICHTAUSW-DYTXT[0,' + i + ']', 'GuiTextField') + '}"></span></td>'
        + '<td><span class="lsField lsField--table"><input value="' + (window.mat[n] || '') + '" oninput="window.mat[' + n + ']=this.value" lsdata="{0:\\'FREETEXT\\',20:' + sid('${T}/ctxtZX-MAT[1,' + i + ']', 'GuiCTextField') + '}"></span></td></tr>';
    }
    document.getElementById('ROWS').innerHTML = rows;
    document.getElementById('tbl1-vscroll').setAttribute('lsdata', "{0:" + (first + 1) + ",1:26,3:5,6:'tbl1',10:30}");
  }
  function toggleRow(n) { window.sel[n] = !window.sel[n]; draw(window.first); }
  function UCF_Scrollbar() { this.pos = 1; }
  UCF_Scrollbar.prototype.onmouseup = function () {};
  UCF_Scrollbar.prototype.iGetFirstVisibleItem = function () { return this.pos; };
  UCF_Scrollbar.prototype.iGetMaxScrollTo = function () { return 26; };
  UCF_Scrollbar.prototype.scrollToPosition = function (n) { this.pos = n; window.scrolls = (window.scrolls || []).concat(n); draw(n - 1); };
  var bar = new UCF_Scrollbar();
  document.getElementById('tbl1-vscroll').addEventListener('mouseup', function (e) { bar.onmouseup(e); });
  draw(0);
</script>
</body></html>`;

const refusal = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => "",
    (e: unknown) => (e as Error).message,
  );

describe.skipIf(!exe)("Web GUI table control: one row number for the view and the actions, in a browser", () => {
  let context: BrowserContext;
  let page: Page;
  const compactView = async () => ((await webguiLookInFrame(page.mainFrame(), true)) ?? "").split("\n");
  const fullView = async () => ((await webguiLookInFrame(page.mainFrame(), false)) ?? "").split("\n");
  const NOTHING_SENT = /\n(?:Nothing was sent to SAP for this action|\(Set in the page: SAP gets it|\(Done in the page)[^\n]*$/;
  const act = async (a: Parameters<typeof webguiActInFrame>[1]) => (await webguiActInFrame(page.mainFrame(), a)).replace(NOTHING_SENT, "");
  const state = () => page.evaluate(() => ({ first: (window as unknown as { first: number }).first, sel: Object.entries((window as unknown as { sel: Record<string, boolean> }).sel).filter(([, on]) => on).map(([n]) => Number(n)), mat: (window as unknown as { mat: Record<string, string> }).mat }));
  beforeAll(async () => {
    ({ context, page } = await openTestPage({ viewport: { width: 1200, height: 1400 } }));
    fastWebGuiFrame(page.mainFrame());
    await page.setContent(PAGE);
  });
  afterAll(async () => {
    await context?.close();
  });

  test("scrolled to 10, the view numbers the rows 10 to 14 and prints no cell row", async () => {
    expect(await act({ do: "scroll", id: "tblZVIEWS", to: 10 })).toBe(`moved ${T} to rows 10 to 14 of 30`);
    const c = await compactView();
    expect(c.find((l) => l.startsWith("tblZVIEWS  table"))).toBe(
      'tblZVIEWS  table  rows 30 (visible 5, first 10); rows can be selected  (rows numbered in the whole table: "row" in actions takes these numbers; a cell id counts rows on the screen: txtMSICHTAUSW-DYTXT[0,0] is row 10)',
    );
    expect(c).toContain("  row 12: View=View 12");
    expect(c.some((l) => l.includes("cell row"))).toBe(false);
  });

  test('"select row 12" selects the row the view calls 12, and the header names it 12', async () => {
    expect(await act({ do: "select", id: "tblZVIEWS", row: 12 })).toBe(`selected row 12 of ${T}`);
    expect((await state()).sel).toEqual([12]);
    expect((await fullView()).find((l) => l.startsWith(`${T}  table`))).toContain("selected rows 12;");
    expect(await compactView()).toContain("  row 12 (selected): View=View 12");
  });

  test("a row off the screen is scrolled to first", async () => {
    const out = await act({ do: "select", id: "tblZVIEWS", row: 2 });
    expect(out).toStartWith(`selected row 2 of ${T} (scrolled to it: rows 2 to 6 of 30 are shown)`);
    expect((await state()).sel).toEqual([2, 12]);
    expect(await act({ do: "check", id: "tblZVIEWS", row: 12, value: false })).toStartWith(`deselected row 12 of ${T}`);
    expect((await state()).sel).toEqual([2]);
    expect(await refusal(act({ do: "select", id: "tblZVIEWS", row: 30 }))).toBe(`row 30: ${T} has 30 rows (0 to 29).`);
  });

  test("set with row and col types into the cell: col by title, field name or number", async () => {
    await act({ do: "scroll", id: "tblZVIEWS", to: 0 });
    expect(await act({ do: "set", id: "tblZVIEWS", row: 1, col: "Material", value: "M-08" })).toBe(`set ${T}/ctxtZX-MAT[1,1] (row 1, column Material of ${T})`);
    expect(await act({ do: "set", id: "tblZVIEWS", row: 3, col: "ZX-MAT", value: "M-09" })).toBe(`set ${T}/ctxtZX-MAT[1,3] (row 3, column ZX-MAT of ${T})`);
    const far = await act({ do: "set", id: "tblZVIEWS", row: 20, col: "1", value: "M-20" });
    expect(far).toStartWith(`set ${T}/ctxtZX-MAT[1,`);
    expect(far).toContain("(row 20, column 1 of");
    expect(far).toContain("(scrolled to it:");
    expect((await state()).mat).toEqual({ 1: "M-08", 3: "M-09", 20: "M-20" });
  });

  test("set on the table without a column, or with one it does not have, names the forms that work", async () => {
    expect(await refusal(act({ do: "set", id: "tblZVIEWS", row: 1, value: "X" }))).toContain('needs "row" (as the view numbers it) and "col"');
    expect(await refusal(act({ do: "set", id: "tblZVIEWS", value: "X" }))).toContain("or use the cell's own id from the view (<table>/ctxt<FIELD>[col,<row on screen>])");
    expect(await refusal(act({ do: "set", id: "tblZVIEWS", row: 1, col: "Plant", value: "X" }))).toContain(`${T} has no column "Plant". "col" is a column number, title or field name: 0 View=txtMSICHTAUSW-DYTXT, 1 Material=ctxtZX-MAT.`);
  });

  test("a read of rows leaves the table where it was", async () => {
    await act({ do: "scroll", id: "tblZVIEWS", to: 7 });
    const out = (await view(webguiSessionOf(page.mainFrame()), { compact: true, id: "tblZVIEWS", rows: { from: 0, to: 29 } })).split("\n");
    expect(out.filter((l) => /^ {2}row \d+[ :]/.test(l)).length).toBe(30);
    // The head says where the table is now: where it was before the read.
    expect(out[2]).toStartWith("tblZVIEWS  table  rows 30 (visible 5, first 7);");
    expect(out.some((l) => l.includes("cell row") || l.includes("row 0 here"))).toBe(false);
    expect(out.at(-1)).toContain("the table is scrolled back to row 7, as it was.");
    expect((await state()).first).toBe(7);
  });

  test("SAP-142: a table without row selectors (the IMG's Select Activity): the answer says to double-click a cell", async () => {
    await page.setContent(PAGE.replace('subct="SC"', 'subct="X"'));
    const e = await refusal(act({ do: "select", id: "tblZVIEWS", row: 1 }));
    expect(e).toStartWith(`the rows of ${T} cannot be selected (it has no row selector). To choose a row of such a table, double-click one of its cells`);
    await page.setContent(PAGE);
  });
});

// XD01's Taxes table on Web GUI ECC (bench MD-01), a synthetic table of 13 rows that shows 6.
//
// Half below the bottom of the page (2026-12-05: the table said "rows 13 (visible 6)" and showed rows 0 to 2;
// "rows 3-8" said they hold nothing and "scroll to 3" said it was already there). The reader reads only the cells
// in the page's view: the table is brought into view before its rows are read. The table stands under a block
// that pushes it down.
//
// Kept in place by SAP, because the status bar shows an error (2026-12-06: the table stood at rows 6 to 11 under
// "Check tax classification"; "scroll to 0", "first" and "prev" answered "already there: rows 6 to 11", and "rows
// 0-5" said they "hold nothing", though they held countries). A scroll SAP did not make is said so, with the
// reason; rows not read are not called empty.
const TAXES = "wnd[0]/usr/tblZTAXES";
const COUNTRIES = ["AR", "CN", "DE", "ES", "FR", "GB", "IT", "JP", "NL", "PL", "SE", "US", "ZA"];

const belowPage = (all: boolean) => `<!doctype html><html lang="en"><head><title>Synthetic</title><style>td{height:40px}</style></head><body style="margin:0">
<div id="cuaheader" lsdata="{1:'Create\\x20customer'}">Create customer</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div style="height:260px">&nbsp;</div>
<table id="tbl1" ct="STCS" lsdata="{10:'NONE',29:{ColumnIds:['ZKNVI-ALAND','ZKNVI-TAXKD'],${sid(TAXES, "GuiTableControl").slice(1)}}" style="width:600px">
  <thead><tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid(`${TAXES}/colZKNVI-ALAND`, "GuiTableColumn")}}">Country</th>
      <th lsmatrixrowindex="0" lsmatrixcolindex="2" lsdata="{17:${sid(`${TAXES}/colZKNVI-TAXKD`, "GuiTableColumn")}}">Tax classification</th></tr></thead>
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
      rows += '<tr><td><span class="lsField lsField--table lsField--readonly"><input readonly value="' + countries[n] + '" lsdata="{0:\\'FREETEXT\\',20:' + sid('${TAXES}/ctxtZKNVI-ALAND[0,' + i + ']', 'GuiCTextField') + '}"></span></td>'
        + '<td><span class="lsField lsField--table"><input value="' + (n % 2) + '" lsdata="{0:\\'FREETEXT\\',20:' + sid('${TAXES}/ctxtZKNVI-TAXKD[1,' + i + ']', 'GuiCTextField') + '}"></span></td></tr>';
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

const HELD_PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body style="margin:0">
<div id="cuaheader" lsdata="{1:'Create\\x20customer'}">Create customer</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<table id="tbl1" ct="STCS" lsdata="{10:'NONE',29:{ColumnIds:['ZKNVI-ALAND','ZKNVI-TAXKD'],${sid(TAXES, "GuiTableControl").slice(1)}}" style="width:600px">
  <thead><tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid(`${TAXES}/colZKNVI-ALAND`, "GuiTableColumn")}}">Country</th>
      <th lsmatrixrowindex="0" lsmatrixcolindex="2" lsdata="{17:${sid(`${TAXES}/colZKNVI-TAXKD`, "GuiTableColumn")}}">Tax classification</th></tr></thead>
  <tbody id="ROWS"></tbody>
</table>
<div id="tbl1-vscroll" ct="SCB" style="width:16px;height:60px" lsdata="{0:7,1:8,3:6,6:'tbl1',10:13}">&nbsp;</div>
<table id="msgarea" lsdata="{0:'32px',6:${sid("wnd[0]/sbar", "GuiStatusBar")}}" style="width:900px"><tr>
<td><div id="wnd[0]/sbar_msg" ct="MB" lsdata="{0:'Check\\x20tax\\x20classification',1:'ERROR'}"><span>Check tax classification</span></div></td></tr></table>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'XD01'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'SAPMF02D/7000'}"></div>
<script>
  var countries = ${JSON.stringify(COUNTRIES)};
  window.asked = [];
  function sid(id, type) { return "{ModalNo:0,SID:'" + id + "',Type:'" + type + "'}"; }
  function draw(first) {
    var rows = '';
    for (var i = 0; i < 6; i++) {
      var n = first + i;
      rows += '<tr><td><span class="lsField lsField--table lsField--readonly"><input readonly value="' + countries[n] + '" lsdata="{0:\\'FREETEXT\\',20:' + sid('${TAXES}/ctxtZKNVI-ALAND[0,' + i + ']', 'GuiCTextField') + '}"></span></td>'
        + '<td><span class="lsField lsField--table"><input value="1" lsdata="{0:\\'FREETEXT\\',20:' + sid('${TAXES}/ctxtZKNVI-TAXKD[1,' + i + ']', 'GuiCTextField') + '}"></span></td></tr>';
    }
    document.getElementById('ROWS').innerHTML = rows;
  }
  // SAP answers each scroll with the same error and leaves the table at row 6.
  function UCF_Scrollbar() { this.pos = 7; }
  UCF_Scrollbar.prototype.onmouseup = function () {};
  UCF_Scrollbar.prototype.iGetFirstVisibleItem = function () { return this.pos; };
  UCF_Scrollbar.prototype.iGetMaxScrollTo = function () { return 8; };
  UCF_Scrollbar.prototype.scrollToPosition = function (n) { window.asked.push(n); draw(this.pos - 1); };
  var bar = new UCF_Scrollbar();
  document.getElementById('tbl1-vscroll').addEventListener('mouseup', function (e) { bar.onmouseup(e); });
  draw(6);
</script>
</body></html>`;

const rowsOf = (out: string): string[] => out.split("\n").filter((l) => /^ {2}row \d+:/.test(l));

describe("XD01's Taxes table: rows out of the page's view, or held by SAP", () => {
  const T = TAXES;

  function suite(name: string, all: boolean, more: (ctx: { frame: () => Frame }) => void) {
    describe.skipIf(!exe)(name, () => {
      let context: BrowserContext;
      let p: Page;
      beforeAll(async () => {
        // 460 px high: the table starts at about 280 px, so only its rows 0 to 2 are in the page's view.
        ({ context, page: p } = await openTestPage({ viewport: { width: 1000, height: 460 } }));
        fastWebGuiFrame(p.mainFrame());
        await p.setContent(belowPage(all));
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
      expect(await webguiActInFrame(frame(), { do: "scroll", id: "tblZTAXES", to: 3 })).toStartWith(`moved the page to show ${T}: rows 0 to 5 of 13; its rows did not move`);
      expect(rowsOf((await webguiLookInFrame(frame(), true)) ?? "")).toContain("  row 3: Country=ES; Tax classification=1");
      // In view now: nothing moves.
      expect(await webguiActInFrame(frame(), { do: "scroll", id: "tblZTAXES", to: 3 })).toStartWith(`${T} is already there: rows 0 to 5 of 13`);
    });
  });

  describe.skipIf(!exe)("Web GUI table control SAP keeps in place under an error, in a browser", () => {
    let context: BrowserContext;
    let p: Page;
    beforeAll(async () => {
      ({ context, page: p } = await openTestPage({ viewport: { width: 1000, height: 700 } }));
      fastWebGuiFrame(p.mainFrame());
      await p.setContent(HELD_PAGE);
    });
    afterAll(async () => {
      await context?.close();
    });
    const frame = () => p.mainFrame();
    const session = () => webguiSessionOf(frame());

    for (const to of [0, "first", "prev"] as const)
      test(`scroll to ${to}: "did not move", with the error that holds it, never "already there"`, async () => {
        const answer = await webguiActInFrame(frame(), { do: "scroll", id: "tblZTAXES", to });
        expect(answer).not.toContain("already there");
        expect(answer).toStartWith(`${T} did not move: it still shows rows 6 to 11 of 13, not row 0. SAP holds the screen while the status bar shows the error "Check tax classification"`);
      });

    test("scroll to a row it shows: already there", async () => {
      expect(await webguiActInFrame(frame(), { do: "scroll", id: "tblZTAXES", to: 6 })).toStartWith(`${T} is already there: rows 6 to 11 of 13`);
    });

    test('"rows 0-5": not read, with the reason; never "hold nothing"', async () => {
      const out = await view(session(), { compact: true, id: "tblZTAXES", rows: { from: 0, to: 5 } });
      expect(out).not.toContain("hold nothing");
      expect(out).toContain("Rows 0 to 5 are not read: SAP did not scroll the table there; it starts at row 6.");
      expect(out).toContain('(why: the status bar shows the error "Check tax classification"');
    });

    test('"rows 0-12": the rows on show, and which were not read', async () => {
      const out = await view(session(), { compact: true, id: "tblZTAXES", rows: { from: 0, to: 12 } });
      expect(rowsOf(out).map((l) => l.replace(/;.*$/, ""))).toEqual(["  row 6: Country=IT", "  row 7: Country=JP", "  row 8: Country=NL", "  row 9: Country=PL", "  row 10: Country=SE", "  row 11: Country=US"]);
      expect(out).toContain("Rows 0 to 5 are not read: SAP did not scroll the table there; it starts at row 6. Row 12 is not read");
    });
  });
});

// Found by the Haiku benchmark of 2026-11-23 (its item 2), each a silent wrong answer, on screens rebuilt from the
// runs' tool outputs.
describe("a table control's values are read: Web GUI out of view, cells that are labels", () => {
  // MD-02 (S/4 Web GUI): the Output Tax table below the part of the page in view had its line and no cell.
  const OUT_OF_VIEW = [
    "TRANSACTION BP  PROGRAM SAPLBUS_LOCATOR  SCREEN 3000",
    'WINDOW wnd[0]  "Change Organization: CUST-04, role Customer"',
    "wnd[0]/usr/boxGV_A06  group  Output Tax",
    "wnd[0]/usr/tblSAPLCVI_FS_UI_CUSTOMER_SALESTCTRL_KNVI  table  rows 9 (visible 8); columns: Dep. Ctry/Reg. | Country/Region | Tax Cndn Type | Name | Tax Classific. | Description",
    "wnd[0]/usr/btnPUSH_CVIC_TAX_LICENSE  button  Licenses  (License Detail)",
  ].join("\n");
  const T = "wnd[0]/usr/tblSAPLCVI_FS_UI_CUSTOMER_SALESTCTRL_KNVI";
  // The same table read again with it scrolled into view (cells as the S/4 SAP GUI run showed them).
  const IN_VIEW = [
    OUT_OF_VIEW.split("\n").slice(0, 4).join("\n"),
    `${T}/ctxtGT_KNVI_TC-ALAND[0,0]  field  Dep. Ctry/Reg. = "DE"  (read-only)`,
    `${T}/txtGT_KNVI_TC-ALANDT[1,0]  field  Country/Region = "Germany"  (read-only)`,
    `${T}/ctxtGT_KNVI_TC-TATYP[2,0]  field  Tax Cndn Type = "TTX1"  (read-only)`,
    `${T}/txtGT_KNVI_TC-TATYPT[3,0]  field  Name = "Output Tax"  (read-only)`,
    `${T}/ctxtGT_KNVI_TC-TAXKD[4,0]  field  Tax Classific. = ""  (edit)`,
    `${T}/ctxtGT_KNVI_TC-ALAND[0,1]  field  Dep. Ctry/Reg. = "US"  (read-only)`,
    `${T}/ctxtGT_KNVI_TC-TATYP[2,1]  field  Tax Cndn Type = "UTXJ"  (read-only)`,
    `${T}/ctxtGT_KNVI_TC-TAXKD[4,1]  field  Tax Classific. = "0"  (edit)`,
    "wnd[0]/usr/btnPUSH_CVIC_TAX_LICENSE  button  Licenses  (License Detail)",
  ].join("\n");

  test("a table without a cell in the view is not said to be empty", () => {
    const out = compact(OUT_OF_VIEW);
    expect(out).not.toContain("no row is filled");
    expect(out).toContain('  (no cell of this table is in the view: its rows on screen are blank lines, or the table is outside the part of the page that is drawn. sap_look with id "tblSAPLCVI_FS_UI_CUSTOMER_SALESTCTRL_KNVI" reads it on its own.)');
  });
  test("Web GUI reads such a table again in view: its cells take the place of its line", () => {
    expect(cellLessTables(OUT_OF_VIEW)).toEqual([T]);
    expect(cellLessTables(IN_VIEW)).toEqual([]);
    const spliced = spliceTable(OUT_OF_VIEW, IN_VIEW, T);
    expect(spliced.split("\n").at(-1)).toBe("wnd[0]/usr/btnPUSH_CVIC_TAX_LICENSE  button  Licenses  (License Detail)");
    const out = compact(spliced);
    expect(out).toContain("  row 0: Dep. Ctry/Reg.=DE; Country/Region=Germany; Tax Cndn Type=TTX1; Name=Output Tax");
    expect(out).toContain("  row 1: Dep. Ctry/Reg.=US; Tax Cndn Type=UTXJ; Tax Classific.=0");
    // Read again and still no cell: the view stays as it was.
    expect(spliceTable(OUT_OF_VIEW, OUT_OF_VIEW, T)).toBe(OUT_OF_VIEW);
  });
  test("Web GUI reads a table again that shows fewer rows than it has on the screen (MD-01: rows 13, visible 6, rows 0 to 2 shown)", () => {
    const X = "wnd[0]/usr/tblSAPMF02DTCTRL_STEUERN";
    const cell = (r: number, v: string) => `${X}/ctxtKNVI-ALAND[0,${r}]  field  Country = "${v}"  (read-only)`;
    const head = (more = "") => `${X}  table  rows 13 (visible 6${more}); columns: Country`;
    const after = "wnd[0]/usr/btnNEXT  button  Next";
    const top = [head(), cell(0, "AR"), cell(1, "CN"), cell(2, "DE"), after].join("\n");
    expect(drawnRows(top, X)).toEqual([0, 1, 2]);
    expect(shortTables(top)).toEqual([X]);
    // Rows 3 to 8 read with the page moved down: rows 0 to 2 are above it now.
    const below = [head(), cell(3, "ES"), cell(4, "FR"), cell(5, "GB"), cell(6, "IT"), after].join("\n");
    const merged = mergeTable(top, below, X);
    expect(drawnRows(merged, X)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(merged.split("\n").at(-1)).toBe(after);
    expect(shortTables(merged)).toEqual([]);
    // Every row SAP shows has a cell (the last page of the table: 13 - 10 = 3 rows), or no visible count to go by.
    expect(shortTables([head(", first 10"), cell(0, "SE"), cell(1, "US"), cell(2, "ZA")].join("\n"))).toEqual([]);
    expect(shortTables([`${X}  table  rows 13; columns: Country`, cell(0, "AR")].join("\n"))).toEqual([]);
  });
  test("cells that are labels (SAP GUI GuiLabel) or radio buttons hold values: the row is filled", () => {
    const view = [
      "wnd[0]/usr/tblT  table  rows 2 (visible 2); columns: Country | Tax category | Kind",
      "wnd[0]/usr/tblT/lblKNVI-ALAND[0,0]  label  DE",
      "wnd[0]/usr/tblT/lblKNVI-TATYP[1,0]  label  TTX1",
      "wnd[0]/usr/tblT/radKNVI-KIND[2,0]  radio  [x] ",
    ].join("\n");
    const out = compact(view);
    expect(out).toContain("  row 0: Country=DE; Tax category=TTX1; Kind [x]");
    expect(out).not.toContain("no cell of this table");
  });
});
