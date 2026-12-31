/**
 * Rows by content on what the surfaces' own readers write (SAP-47 b), not on a fake's text: a Fiori grid table that
 * draws few of its rows (test/helpers/fiori-fixtures.ts, in the contract's fake tab), and a Web GUI table control with Web
 * GUI's markup in a browser. Synthetic values. The Web GUI part needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/record/rows-readers.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { compact } from "../../src/view/compact.js";
import { findRow, gridIn, keyOf } from "../../src/record/rows.js";
import { webguiSessionOf } from "../../src/surfaces/webgui/index.js";
import { view } from "../../src/surfaces/webgui/reader.js";
import type { LookOptions } from "../../src/core/types.js";
import { openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";
import { FakeControl, FakeEl } from "../helpers/fiori-fixtures.js";
import { fastWebGuiFrame, openTestPage, rejected } from "../helpers/shared-chrome.js";
import { oneRow, parseGrid, rowsWhere } from "../../src/view/grid.js";

const exe = process.env.SAP_TEST_CHROME;
const ID = "fin.ar.lineitems.display.TableItems";

/** An analytical table of `n` data rows and a total row (index n), drawing `shown` data rows from firstVisibleRow. */
function analytical(n: number, shown: number) {
  let first = 0;
  const columns = ["Journal Entry", "Amount"].map((t) => ({ getVisible: () => true, getLabel: () => ({ getText: () => t }) }));
  const cell = (id: string, text: string) => ({ getDomRef: () => new FakeEl(id), getText: () => text });
  const rowsAt = (): FakeControl[] => {
    const out: FakeControl[] = [];
    for (let i = 0; i < shown && first + i < n; i++) {
      const k = first + i;
      out.push(new FakeControl({ type: "sap.ui.table.Row", id: `${ID}-rows-row${i}`, methods: { getIndex: () => k, getBindingContext: () => ({}), getCells: () => [cell(`c${k}a`, `94000${String(k).padStart(5, "0")}`), cell(`c${k}b`, `${k + 1}.00 USD`)] } }));
    }
    out.push(new FakeControl({ type: "sap.ui.table.Row", id: `${ID}-rows-row${shown}`, methods: { getIndex: () => n, getBindingContext: () => ({}), getCells: () => [cell("tA", ""), cell("tB", "999.00 USD")] } }));
    return out;
  };
  const table = new FakeControl({
    type: "sap.ui.table.AnalyticalTable",
    id: `application-x-display-component---${ID}`,
    isA: ["sap.ui.table.Table", "sap.ui.table.AnalyticalTable"],
    methods: {
      getColumns: () => columns,
      getRows: () => rowsAt(),
      getFirstVisibleRow: () => first,
      setFirstVisibleRow: ((v: number) => {
        first = Math.max(0, Math.min(v, n - shown));
      }) as never,
      getBinding: ((k: string) => (k === "rows" ? { getLength: () => n + 1 } : undefined)) as never,
    },
  });
  return { table, first: () => first };
}


describe("a table control's compact rows", () => {
  const T = "wnd[0]/usr/tblSAPMV45ATCTRL_U_ERF_AUFTRAG";
  const cell = (id: string, c: number, r: number, v: string) => `${T}/${id}[${c},${r}]  field   = "${v}"  (read-only)`;
  const full = [
    "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001",
    'WINDOW wnd[0]  "Display Standard Order 4711: Overview"',
    `${T}  table  rows 2 (visible 2); columns: Item | Material | Description | Order Quantity`,
    ...[
      ["10", "M-01", "Pump; large", "5"],
      ["20", "M-02", "Hose; Item=XL", "1"],
    ].flatMap((row, r) => row.map((v, c) => cell(["txtVBAP-POSNR", "ctxtRV45A-MABNR", "txtVBAP-ARKTX", "txtRV45A-KWMENG"][c] as string, c, r, v))),
  ].join("\n");

  test("a cell that holds '; ' is read whole, and a part that reads like another column's cell stays in it", () => {
    const text = compact(full);
    expect(text).toContain("Description=Pump; large");
    expect(text).toContain("Description=Hose; Item=XL");
    const want = [
      ["10", "M-01", "Pump; large", "5"],
      ["20", "M-02", "Hose; Item=XL", "1"],
    ];
    expect(parseGrid(text, T).rows.map((r) => r.cells)).toEqual(want);
    expect(gridIn(full, T)?.rows.map((r) => r.cells)).toEqual(want);
  });

  test("a box and an empty cell: by their titles", () => {
    const text = ["x  table  rows 1", "  columns: 0 Item=txtX-POSNR, 1 Rej=chkX-ABGRU, 2 Text=txtX-T", "  row 0: Item=10; Rej [x]; Text=a; b=c"].join("\n");
    expect(parseGrid(text, "x").rows[0]?.cells).toEqual(["10", "true", "a; b=c"]);
    expect(parseGrid(text.replace("Item=10; ", ""), "x").rows[0]?.cells).toEqual(["", "true", "a; b=c"]);
  });
});

test("Fiori: a grid table's row fixed at its bottom is read, and found by its cells", async () => {
  const page = [
    "PAGE Stock",
    "Table #stock columns: Material | Plant (4 rows, 4 drawn; rows 0-3 here)",
    "  row 0 #stock-rows-row0: M-01 | 1000",
    "  row 1 #stock-rows-row1: M-02 | 1000",
    "  row 2 #stock-rows-row2: M-03 | 2000",
    "  row 3 (fixed at the bottom) #stock-rows-row3: M-04 | 2000",
  ].join("\n");
  const g = parseGrid(page, "stock");
  expect(g.rows.map((r) => [r.n, ...r.cells])).toEqual([[0, "M-01", "1000"], [1, "M-02", "1000"], [2, "M-03", "2000"], [3, "M-04", "2000"]]);
  expect(g.total).toBe(4);
  const f = await rowsWhere(async () => page, "stock", { Material: "M-04" });
  expect(oneRow(f, "stock", { Material: "M-04" })).toBe(3);
  // A line of notes with no cells is no row; notes and an id in any order before the cells are read.
  expect(parseGrid(`${page}\n  row 4${" ()".repeat(1_000)}\n  row 5${") (".repeat(1_000)}`, "stock").rows.length).toBe(4);
  expect(parseGrid("Table #s columns: A | B (1 rows)\n  row 0 r2 (selected) #s-row0 (fixed at the bottom): x | y", "s").rows[0]?.cells).toEqual(["x", "y"]);
  // An id may hold ":" but never ": ": the cells start at the first ": " after the notes and the id, whatever they hold.
  expect(parseGrid("Table #s columns: A | B (1 rows)\n  row 0 #s:row:0: x: 1 | y", "s").rows[0]?.cells).toEqual(["x: 1", "y"]);
  const long = parseGrid(`Table #s columns: A | B (1 rows)\n  row 0${" #!:".repeat(20_000)} x\u2028 | y`, "s").rows[0];
  expect(long?.cells).toEqual([`${"#!: ".repeat(19_999)}x`, "y"]);
});

test("Fiori: a row past the drawn ones is found by its cells; cells no row has are refused", async () => {
  const o = await openFiori(ORDER_EN, "display");
  const t = analytical(31, 12);
  Object.defineProperty(o.world, "controls", { get: () => [t.table], configurable: true });
  o.world.draw = () => {};
  const look = (x: Parameters<typeof o.driver.look>[0]) => o.driver.look(x);
  const shown = await look({ compact: true, id: ID, rows: { from: 25, to: 25 } });
  const entry = /row 25[^:]*: (\S+)/.exec(shown)?.[1] ?? "";
  expect(entry).toStartWith("94000");
  expect(await findRow(look, ID, { "Journal Entry": entry })).toBe(25);
  await expect(findRow(look, ID, { "Journal Entry": "1" })).rejects.toThrow("no row of");
});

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

describe.skipIf(!exe)("Web GUI: a table control's row by its cells, in a browser", () => {
  let context: BrowserContext;
  let page: Page;
  const look = (o: LookOptions) => view(webguiSessionOf(page.mainFrame()), o);
  beforeAll(async () => {
    ({ context, page } = await openTestPage({ viewport: { width: 1200, height: 1400 } }));
    fastWebGuiFrame(page.mainFrame());
    await page.setContent(PAGE);
  });
  afterAll(async () => {
    await context?.close();
  });

  test("the full view names a row on show by its cells; a row below is found, and the table is back where it was", async () => {
    const g = gridIn(await look({ compact: false }), T);
    expect(g && keyOf(g, 3)).toEqual({ key: { "RCTMS-MWERT": "VALUE_3" }, alone: true });
    expect(await findRow(look, T, { "RCTMS-MWERT": "VALUE_25" })).toBe(25);
    expect(await page.evaluate(() => (window as unknown as { first: number }).first)).toBe(0);
    expect(await rejected(findRow(look, T, { "RCTMS-MWERT": "VALUE_99" }))).toThrow("no row of");
    expect(await rejected(findRow(look, T, { "RCTMS-NOPE": "1" }))).toThrow("has no column");
  });
});
