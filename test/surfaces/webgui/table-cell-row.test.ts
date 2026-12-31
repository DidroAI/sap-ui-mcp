/**
 * A Web GUI table control's cell named by its own id with a "row" (#236, third point): in the value list of a
 * characteristic, {"do":"select","id":"radRCTMS-SEL01[0,0]","row":10} selected row 0 and said nothing. "row"
 * counts in the whole table, a cell id on the screen: the table is scrolled to the row, and the same column's
 * cell there is acted on; a button in another row is refused with what to do. A synthetic table of 40 rows that
 * shows 10, with Web GUI's markup and a stand-in for its scrollbar (see surfaces/webgui/table-rows.test.ts). Needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webgui/table-cell-row.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { webguiActInFrame, webguiLookInFrame } from "../../../src/surfaces/webgui/index.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const T = "wnd[0]/usr/tblSAPLCEI0VALUE_S";

const PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Characteristic\\x20values'}">Characteristic values</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<table id="tbl1" ct="STCS" lsdata="{10:'NONE',29:{ColumnIds:['RCTMS-SEL01','RCTMS-MWERT','RCTMS-INFO'],${sid(T, "GuiTableControl").slice(1)}}" style="width:600px">
  <thead><tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid(`${T}/colRCTMS-SEL01`, "GuiTableColumn")}}">Sel</th>
      <th lsmatrixrowindex="0" lsmatrixcolindex="2" lsdata="{17:${sid(`${T}/colRCTMS-MWERT`, "GuiTableColumn")}}">Value</th>
      <th lsmatrixrowindex="0" lsmatrixcolindex="3" lsdata="{17:${sid(`${T}/colRCTMS-INFO`, "GuiTableColumn")}}">Info</th></tr></thead>
  <tbody id="ROWS"></tbody>
</table>
<div id="tbl1-vscroll" ct="SCB" style="width:16px;height:120px" lsdata="{0:1,1:31,3:10,6:'tbl1',10:40}">&nbsp;</div>
<div id="msgarea"><span ct="TV"></span></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'VA21'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'SAPLCEI0/0500'}"></div>
<script>
  window.chosen = -1;
  window.info = [];
  window.first = 0;
  function sid(id, type) { return "{ModalNo:0,SID:'" + id + "',Type:'" + type + "'}"; }
  function draw(first) {
    window.first = first;
    var rows = '';
    for (var i = 0; i < 10; i++) {
      var n = first + i;
      var on = window.chosen === n;
      rows += '<tr>'
        + '<td><span ct="R_standards" class="' + (on ? 'lsRadioButton--checked' : 'lsRadioButton--unchecked') + '" onclick="window.chosen=' + n + ';draw(window.first)" lsdata="{4:\\'\\',13:' + sid('${T}/radRCTMS-SEL01[0,' + i + ']', 'GuiRadioButton') + '}"><input type="checkbox"' + (on ? ' checked' : '') + '><span>&nbsp;</span></span></td>'
        + '<td><span class="lsField lsField--table lsField--readonly"><input readonly value="VALUE_' + n + '" lsdata="{0:\\'FREETEXT\\',20:' + sid('${T}/txtRCTMS-MWERT[1,' + i + ']', 'GuiTextField') + '}"></span></td>'
        + '<td><div ct="B" title="Information" onclick="window.info.push(' + n + ')" lsdata="{4:\\'Information\\',28:' + sid('${T}/btnRCTMS-INFO[2,' + i + ']', 'GuiButton') + '}">i</div></td></tr>';
    }
    document.getElementById('ROWS').innerHTML = rows;
    document.getElementById('tbl1-vscroll').setAttribute('lsdata', "{0:" + (first + 1) + ",1:31,3:10,6:'tbl1',10:40}");
  }
  function UCF_Scrollbar() { this.pos = 1; }
  UCF_Scrollbar.prototype.onmouseup = function () {};
  UCF_Scrollbar.prototype.iGetFirstVisibleItem = function () { return this.pos; };
  UCF_Scrollbar.prototype.iGetMaxScrollTo = function () { return 31; };
  UCF_Scrollbar.prototype.scrollToPosition = function (n) { this.pos = n; draw(n - 1); };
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

describe.skipIf(!exe)("Web GUI: a table cell id with a row (#236), in a browser", () => {
  let context: BrowserContext;
  let page: Page;
  const NOTE = /\n(?:Nothing was sent to SAP for this action|\(Set in the page: SAP gets it|\(Done in the page)[^\n]*$/;
  const act = async (a: Parameters<typeof webguiActInFrame>[1]) => (await webguiActInFrame(page.mainFrame(), a)).replace(NOTE, "");
  const state = () => page.evaluate(() => ({ first: (window as unknown as { first: number }).first, chosen: (window as unknown as { chosen: number }).chosen, info: (window as unknown as { info: number[] }).info }));
  beforeAll(async () => {
    ({ context, page } = await openTestPage({ viewport: { width: 1200, height: 1400 } }));
    fastWebGuiFrame(page.mainFrame());
    await page.setContent(PAGE);
  });
  afterAll(async () => {
    await context?.close();
  });

  test("select on the radio button's cell id with row 12: the table is scrolled to row 12 and its radio button is selected", async () => {
    const out = await act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 12 });
    expect((await state()).chosen).toBe(12);
    expect(out).toContain(`(row 12 of ${T}, as "row" says: the cell id named row 0) (scrolled to it:`);
    expect((await state()).first).toBeGreaterThan(2);
  });

  test("a row on the screen is not scrolled to: that screen row's radio button is selected", async () => {
    const before = (await state()).first;
    const cell = `radRCTMS-SEL01[0,${12 - before}]`;
    const out = await act({ do: "select", id: cell, row: before + 1 });
    expect((await state()).chosen).toBe(before + 1);
    expect((await state()).first).toBe(before);
    expect(out).toContain(`(row ${before + 1} of ${T}, as "row" says: the cell id named row 12)`);
    expect(out).not.toContain("scrolled");
  });

  test("the cell id's own row selects that cell, with no note", async () => {
    const first = (await state()).first;
    const out = await act({ do: "select", id: "radRCTMS-SEL01[0,2]", row: first + 2 });
    expect((await state()).chosen).toBe(first + 2);
    expect(out).not.toContain('as "row" says');
  });

  test("a button's cell id with another row is refused with the scroll and the screen row id; it is not pressed", async () => {
    const first = (await state()).first;
    const e = await refusal(act({ do: "press", id: "btnRCTMS-INFO[2,0]", row: 35 }));
    expect(e).toBe(
      `${T}/btnRCTMS-INFO[2,0] is in row ${first} of ${T} (a cell id counts rows on the screen), and "row" 35 names another row. Nothing was done: a button is not acted on in another row by this id, as it may do something else there. Scroll the table ({"do":"scroll","id":"${T}","to":35}), then use that row's cell id as the view shows it.`,
    );
    expect((await state()).info).toEqual([]);
    expect((await state()).first).toBe(first);
  });

  test("a key or an okcode with a cell id and a row does not scroll the table first", async () => {
    const first = (await state()).first;
    const out = await act({ do: "key", key: "F1", id: "txtRCTMS-MWERT[1,0]", row: (first + 20) % 40 });
    expect((await state()).first).toBe(first);
    expect(out).not.toContain('as "row" says');
    expect(out).not.toContain("scrolled");
    const ok = await act({ do: "okcode", value: "/nVA03", id: "txtRCTMS-MWERT[1,0]", row: (first + 5) % 40 });
    expect((await state()).first).toBe(first);
    expect(ok).toBe("okcode /nVA03");
    await page.setContent(PAGE);
  });

  test("a refusal after the scroll says the table was scrolled and which row was meant", async () => {
    const first = (await state()).first;
    const row = first < 20 ? 25 : 5;
    const e = await refusal(act({ do: "set", id: "txtRCTMS-MWERT[1,0]", row, value: "x" }));
    expect((await state()).first).not.toBe(first);
    expect(e).toContain("read-only");
    expect(e).toContain(`(This was row ${row} of ${T}, as "row" says: the cell id named row ${first}.) ${T} was scrolled to row ${row} first (scrolled to it: rows `);
    expect(e).toEndWith("the cell ids of the last look now name other rows, so look again before the next action.");
  });

  test("a col that names another column is refused; a row past the end too", async () => {
    expect(await refusal(act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 20, col: "Value" }))).toBe(
      `"col" "Value" is column 1, and ${T}/radRCTMS-SEL01[0,0] is a cell of column 0. Nothing was done: name the cell meant by its own id, without "col".`,
    );
    expect(await refusal(act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 40 }))).toBe(`row 40: ${T} has 40 rows (0 to 39).`);
  });
});

// The value list of a characteristic in VA21 (live 2026-12-19, Web GUI ECC): its scrollbar has no key 3, so the view
// says "visible ?" (its object still knows the page: iLargeChange). Row 12 was taken as shown and failed with "has no
// cell in column 0 on the screen".
const NO_VISIBLE = PAGE.replaceAll(",3:10", "").replace("function UCF_Scrollbar() { this.pos = 1; }", "function UCF_Scrollbar() { this.pos = 1; this.iLargeChange = 10; }");

describe.skipIf(!exe)("Web GUI: a table cell id with a row, when the scrollbar does not say how many rows show", () => {
  let context: BrowserContext;
  let page: Page;
  const NOTE = /\n(?:Nothing was sent to SAP for this action|\(Set in the page: SAP gets it|\(Done in the page)[^\n]*$/;
  const act = async (a: Parameters<typeof webguiActInFrame>[1]) => (await webguiActInFrame(page.mainFrame(), a)).replace(NOTE, "");
  const state = () => page.evaluate(() => ({ first: (window as unknown as { first: number }).first, chosen: (window as unknown as { chosen: number }).chosen }));
  beforeAll(async () => {
    ({ context, page } = await openTestPage({ viewport: { width: 1200, height: 1400 } }));
    fastWebGuiFrame(page.mainFrame());
    await page.setContent(NO_VISIBLE);
  });
  afterAll(async () => {
    await context?.close();
  });

  test("the view says visible ?, and row 12 is scrolled to and selected", async () => {
    expect(NO_VISIBLE).not.toContain(",3:10");
    expect(NO_VISIBLE).toContain("this.iLargeChange = 10;");
    const out = await act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 12 });
    expect((await state()).chosen).toBe(12);
    expect((await state()).first).toBeGreaterThan(2);
    expect(out).toContain(`(row 12 of ${T}, as "row" says: the cell id named row 0) (scrolled to it:`);
  });

  test("the last row is scrolled to and selected", async () => {
    const out = await act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 39 });
    expect(out).toContain("(row 39 of");
    expect((await state()).chosen).toBe(39);
  });

  test("a row among the drawn ones is not scrolled to", async () => {
    const first = (await state()).first;
    const out = await act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: first + 9 });
    expect((await state()).chosen).toBe(first + 9);
    expect((await state()).first).toBe(first);
    expect(out).not.toContain("scrolled");
  });
});

// The live list again: 17 values, and SAP counts 26 lines, so rows 17 on have no cells; the table goes no further
// than rows 16 to 25. Such a row is scrolled to and then answered by what it has; it is not called "could not be
// scrolled into view" or empty from the cells on screen alone.
const EMPTY_TAIL = NO_VISIBLE.replaceAll("1:31,", "1:17,").replaceAll("10:40}", "10:26}").replace("return 31;", "return 17;").replace("var on = window.chosen === n;", "var on = window.chosen === n;\n      if (n >= 17) { rows += '<tr><td></td><td></td><td></td></tr>'; continue; }");

describe.skipIf(!exe)("Web GUI: a row after the last row with cells, when the scrollbar does not say how many rows show", () => {
  let context: BrowserContext;
  let page: Page;
  const NOTE = /\n(?:Nothing was sent to SAP for this action|\(Set in the page: SAP gets it|\(Done in the page)[^\n]*$/;
  const act = async (a: Parameters<typeof webguiActInFrame>[1]) => (await webguiActInFrame(page.mainFrame(), a)).replace(NOTE, "");
  const state = () => page.evaluate(() => ({ first: (window as unknown as { first: number }).first, chosen: (window as unknown as { chosen: number }).chosen }));
  beforeAll(async () => {
    ({ context, page } = await openTestPage({ viewport: { width: 1200, height: 1400 } }));
    fastWebGuiFrame(page.mainFrame());
    await page.setContent(EMPTY_TAIL);
  });
  afterAll(async () => {
    await context?.close();
  });

  test("the last value, row 16, is scrolled to and selected", async () => {
    expect(EMPTY_TAIL).toContain("if (n >= 17)");
    expect(EMPTY_TAIL).toContain("return 17;");
    expect(EMPTY_TAIL).not.toContain("10:40}");
    await act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 16 });
    expect((await state()).chosen).toBe(16);
  });

  test("row 20 is scrolled to, and the answer says it has no cell there; nothing is selected", async () => {
    const e = await refusal(act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 20 }));
    expect(e).toContain(`row 20 of ${T} has no cell in column 0 on the screen`);
    expect(e).not.toContain("could not be scrolled");
    expect((await state()).first).toBe(16);
    expect((await state()).chosen).toBe(16);
  });
});

// A table control with no scrollbar (the view says "visible ?"): every row is drawn. Rows 2 to 4 have a row selector
// and only blank read-only cells, so the view lists no cell for them; selecting row 3 still selects it.
const N = "wnd[0]/usr/tblZNOBAR";
const SEL_ON = "urBorderBox urSTSCOuterDiv urSTRowSelSecIcon urST4LbSelIcon";
const SEL_OFF = "urBorderBox urSTSCOuterDiv urSTRowUnSelIcon urST4LbUnselIcon";
const NO_BAR = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'No\\x20scrollbar'}">No scrollbar</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<table id="tbl2" ct="STCS" lsdata="{10:'MULTI',29:{ColumnIds:['ZX-TEXT'],${sid(N, "GuiTableControl").slice(1)}}" style="width:600px">
  <thead><tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid(`${N}/colZX-TEXT`, "GuiTableColumn")}}">Text</th></tr></thead>
  <tbody id="ROWS"></tbody>
</table>
<div id="msgarea"><span ct="TV"></span></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZNOBAR'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'SAPLZNOBAR/0100'}"></div>
<script>
  window.sel = {};
  function sid(id, type) { return "{ModalNo:0,SID:'" + id + "',Type:'" + type + "'}"; }
  function draw() {
    var rows = '';
    for (var i = 0; i < 5; i++) {
      var on = !!window.sel[i];
      rows += '<tr><td subct="SC" lsmatrixrowindex="' + (i + 1) + '" lsmatrixcolindex="0" class="urSTSC" onclick="window.sel[' + i + ']=!window.sel[' + i + '];draw()"><div class="' + (on ? '${SEL_ON}' : '${SEL_OFF}') + '">&nbsp;</div></td>'
        + (i < 2 ? '<td><span class="lsField lsField--table lsField--readonly"><input readonly value="Text ' + i + '" lsdata="{0:\\'FREETEXT\\',20:' + sid('${N}/txtZX-TEXT[0,' + i + ']', 'GuiTextField') + '}"></span></td>' : '<td></td>')
        + '</tr>';
    }
    document.getElementById('ROWS').innerHTML = rows;
  }
  draw();
</script>
</body></html>`;

describe.skipIf(!exe)("Web GUI: a row with no cell in a table control with no scrollbar", () => {
  let context: BrowserContext;
  let page: Page;
  const NOTE = /\n(?:Nothing was sent to SAP for this action|\(Set in the page: SAP gets it|\(Done in the page)[^\n]*$/;
  const act = async (a: Parameters<typeof webguiActInFrame>[1]) => (await webguiActInFrame(page.mainFrame(), a)).replace(NOTE, "");
  beforeAll(async () => {
    ({ context, page } = await openTestPage({ viewport: { width: 1200, height: 1400 } }));
    fastWebGuiFrame(page.mainFrame());
    await page.setContent(NO_BAR);
  });
  afterAll(async () => {
    await context?.close();
  });

  test("the view says visible ?, and row 3 is selected", async () => {
    expect((await webguiLookInFrame(page.mainFrame(), false)) ?? "").toContain(`${N}  table  rows ? (visible ?)`);
    expect(await act({ do: "select", id: N, row: 3 })).toBe(`selected row 3 of ${N}`);
    expect(await page.evaluate(() => (window as unknown as { sel: Record<string, boolean> }).sel)).toEqual({ 3: true });
  });
});
