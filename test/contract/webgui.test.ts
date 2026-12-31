/**
 * Web GUI: the shared contract, then what only this method has: a step is
 * over only when SAP's answer is drawn (settling), and a table control draws
 * only the rows in view (virtualized rows). Needs SAP_TEST_CHROME.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { connect, withPollMs } from "../../src/sdk/session.js";
import { STILL_WORKING } from "../../src/surfaces/webgui/index.js";
import { contract, surfaceOf } from "./contract.js";
import { CHROME, closeChrome, openWebGui, webgui, WebGuiWorld } from "./methods/webgui.js";
import { ORDER_EN } from "./scenario.js";
import { parseGrid } from "../../src/view/grid.js";

afterAll(closeChrome);
contract(webgui);

const ENTRY = `wnd[0]/usr/ctxt${ORDER_EN.entry.field.name}`;

// The tests below open a tab and a fake SAP of their own each (openWebGui): they run at once.
describe.skipIf(!CHROME)("Web GUI: settling after an action", () => {
  test.concurrent("Enter is over when SAP's answer is drawn: the next look is the new screen, with no note that SAP still works", async () => {
    const world = new WebGuiWorld(ORDER_EN, "entry");
    world.answerMs = 900;
    const o = await openWebGui(ORDER_EN, "entry", world);
    try {
      await o.driver.act(normalizeAction({ do: "set", id: ENTRY, value: ORDER_EN.entry.value }));
      const t0 = Date.now();
      await o.driver.act(normalizeAction({ do: "key", key: 0 }));
      expect(Date.now() - t0).toBeGreaterThanOrEqual(900);
      const view = await o.driver.look({ compact: true });
      expect(view).toContain(`WINDOW wnd[0]  "${ORDER_EN.display.title}"`);
      expect(view).not.toContain(STILL_WORKING);
      expect(world.posts.map((p) => p.post)).toEqual(["vkey/0"]);
    } finally {
      await o.close?.();
    }
  }, 30_000);

  test.concurrent("a look while SAP still works on a step says the screen is from before it; the SDK reads again until it is over", async () => {
    const o = await openWebGui(ORDER_EN, "display");
    const sap = await connect(withPollMs({ surfaces: [surfaceOf("webgui", o)], env: {}, timeout: 2000 }, 5));
    try {
      await o.page.evaluate(() => {
        (window as unknown as { stuck: boolean }).stuck = true;
      });
      expect(await o.driver.look({ compact: true })).toEndWith(STILL_WORKING);
      // The step ends 200 ms after that look, not 200 ms after it began: a look slowed by a loaded machine still sees it.
      await o.page.evaluate(() => {
        setTimeout(() => {
          (window as unknown as { stuck: boolean }).stuck = false;
        }, 200);
      });
      const screen = await sap.screen();
      expect(screen.title).toBe(ORDER_EN.display.title);
      expect(screen.text).not.toContain(STILL_WORKING);
    } finally {
      await sap.close();
      await o.close?.();
    }
  }, 30_000);
});

/** A table control of 30 rows that draws 5 (Web GUI's markup, a stand-in for its scrollbar object): see test/surfaces/webgui/table-rows.test.ts. */
const T = "wnd[0]/usr/tblZITEMS";
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const VIRTUAL = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Items'}">Items</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<table id="tbl1" ct="STCS" lsdata="{10:'MULTI',29:{ColumnIds:['VBAP-POSNR','VBAP-MATNR'],${sid(T, "GuiTableControl").slice(1)}}" style="width:600px">
  <thead><tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid(`${T}/colVBAP-POSNR`, "GuiTableColumn")}}">Item</th>
      <th lsmatrixrowindex="0" lsmatrixcolindex="2" lsdata="{17:${sid(`${T}/colVBAP-MATNR`, "GuiTableColumn")}}">Material</th></tr></thead>
  <tbody id="ROWS"></tbody>
</table>
<div id="tbl1-vscroll" ct="SCB" style="width:16px;height:60px" lsdata="{0:1,1:26,3:5,6:'tbl1',10:30}">&nbsp;</div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'VA03'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'SAPMV45A/4001'}"></div>
<script>
  window.first = 0;
  function sid(id, type) { return "{ModalNo:0,SID:'" + id + "',Type:'" + type + "'}"; }
  function draw(first) {
    window.first = first;
    var rows = '';
    for (var i = 0; i < 5; i++) {
      var n = first + i;
      rows += '<tr><td subct="SC" lsmatrixrowindex="' + (i + 1) + '" lsmatrixcolindex="0" class="urSTSC"><div class="urBorderBox urSTSCOuterDiv urSTRowUnSelIcon urST4LbUnselIcon">&nbsp;</div></td>'
        + '<td><span class="lsField lsField--table lsField--readonly"><input readonly value="' + ((n + 1) * 10) + '" lsdata="{0:\\'FREETEXT\\',20:' + sid('${T}/txtVBAP-POSNR[0,' + i + ']', 'GuiTextField') + '}"></span></td>'
        + '<td><span class="lsField lsField--table lsField--readonly"><input readonly value="M-' + n + '" lsdata="{0:\\'FREETEXT\\',20:' + sid('${T}/txtVBAP-MATNR[1,' + i + ']', 'GuiTextField') + '}"></span></td></tr>';
    }
    document.getElementById('ROWS').innerHTML = rows;
    document.getElementById('tbl1-vscroll').setAttribute('lsdata', "{0:" + (first + 1) + ",1:26,3:5,6:'tbl1',10:30}");
  }
  function UCF_Scrollbar() { this.pos = 1; }
  UCF_Scrollbar.prototype.onmouseup = function () {};
  UCF_Scrollbar.prototype.iGetFirstVisibleItem = function () { return this.pos; };
  UCF_Scrollbar.prototype.iGetMaxScrollTo = function () { return 26; };
  UCF_Scrollbar.prototype.scrollToPosition = function (n) { this.pos = n; draw(n - 1); };
  var bar = new UCF_Scrollbar();
  document.getElementById('tbl1-vscroll').addEventListener('mouseup', function (e) { bar.onmouseup(e); });
  draw(0);
</script>
</body></html>`;

describe.skipIf(!CHROME)("Web GUI: virtualized rows", () => {
  async function open() {
    const o = await openWebGui(ORDER_EN, "display");
    await o.page.setContent(VIRTUAL);
    return o;
  }
  const want = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => [from + i, String((from + i + 1) * 10), `M-${from + i}`]);

  test.concurrent("the view has the rows Web GUI drew, and says how many the table has", async () => {
    const o = await open();
    try {
      const g = parseGrid(await o.driver.look({ compact: true, id: "tblZITEMS" }), T);
      expect(g.total).toBe(30);
      expect(g.rows.map((r) => [r.n, ...r.cells])).toEqual(want(0, 4));
      expect(await o.driver.look({ compact: true })).toContain("rows 30 (visible 5)");
    } finally {
      await o.close?.();
    }
  }, 30_000);

  test.concurrent("rows beyond those drawn are read by scrolling, each once and in order; the table is left where it was", async () => {
    const o = await open();
    try {
      await o.driver.act(normalizeAction({ do: "scroll", id: "tblZITEMS", to: 7 }));
      const g = parseGrid(await o.driver.look({ compact: true, id: "tblZITEMS", rows: { from: 0, to: 29 } }), T);
      expect(g.rows.map((r) => [r.n, ...r.cells])).toEqual(want(0, 29));
      expect(await o.page.evaluate(() => (window as unknown as { first: number }).first)).toBe(7);
    } finally {
      await o.close?.();
    }
  }, 30_000);

  test.concurrent("the SDK reads a cell of a row that is not drawn", async () => {
    const o = await open();
    const sap = await connect(withPollMs({ surfaces: [surfaceOf("webgui", o)], env: {}, timeout: 2000 }, 5));
    try {
      expect(await sap.grid("tblZITEMS").cell(22, "Material")).toBe("M-22");
      expect(await sap.grid("tblZITEMS").cell(22, "VBAP-POSNR")).toBe("230");
    } finally {
      await sap.close();
      await o.close?.();
    }
  }, 30_000);
});
