/**
 * Rows by content on what the surfaces' own readers write (SAP-47 b), not on a fake's text: a Fiori grid table that
 * draws few of its rows (test/helpers/fiori-fixtures.ts, in the contract's fake tab), and a Web GUI table control with Web
 * GUI's markup in a browser. Synthetic values. The Web GUI part needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/record/rows-readers.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { findRow, gridIn, keyOf } from "../../src/record/rows.js";
import { webguiSessionOf } from "../../src/webgui/index.js";
import { view } from "../../src/webgui/reader.js";
import type { LookOptions } from "../../src/core/types.js";
import { openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";
import { FakeControl, FakeEl } from "../helpers/fiori-fixtures.js";
import { fastWebGuiFrame, openTestPage, rejected } from "../helpers/shared-chrome.js";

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
