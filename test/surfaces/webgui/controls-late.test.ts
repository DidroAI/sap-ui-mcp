/**
 * Controls of Web GUI that answer late or keep their parts out of the usual
 * places, on a synthetic page built from snippets of real Web GUI markup
 * (ECC, SAP GUI for HTML, read on 2026-11-16; values made up, no SAP data):
 *
 * - a table control marks a row about 350 ms after the click on its row
 *   selector, in the page, with no request;
 * - the horizontal scrollbar of a table control counts pixels from 0 and its
 *   lsdata holds no position;
 * - the rows of a dropdown button's menu have a DOM id that changes each
 *   time the menu opens (u1234); their scripting id is in lsdata;
 * - a click on a line of a classic list is sent 300 ms after it, and in a
 *   popup the first one can do no more than give the line the cursor;
 * - the restrictions of a value help are a panel closed by default, opened
 *   with the arrow left of its title; its fields are GuiSearchHelpPageItem;
 * - the calendar of a date's value help holds its date in a field of its own;
 * - the text SAP writes after a field (the description of its value) points
 *   at the field as its label does, and a label can point at a button;
 * - a grid's column is selected by a click on its header;
 * - a tree node's first text element is empty and has no size; the node
 *   clicked last has a class on its hierarchy cell.
 *
 * Needs a Chrome: SAP_TEST_CHROME=/path/to/chrome. Without it the tests are skipped.
 */
import { describe, expect } from "bun:test";
import type { Page } from "playwright-core";
import { webguiAssessInFrame, webguiLookInFrame } from "../../../src/surfaces/webgui/index.js";
import { view as viewRaw } from "../../../src/surfaces/webgui/reader.js";
import { WebGuiSession } from "../../../src/surfaces/webgui/session.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { fastWebGuiSession, openTestPage } from "../../helpers/shared-chrome.js";
import { act as actRaw } from "../../../src/surfaces/webgui/act.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string, modal = 0) => `{ModalNo:${modal},SID:'${id}',Type:'${type}'}`;
const URL_ = "http://sap.test/sap/bc/gui/sap/its/webgui?sap-client=100";
const UNSEL = "urBorderBox urSTSCOuterDiv urSTRowUnSelIcon urST4LbUnselIcon";
const SEL = "urBorderBox urSTSCOuterDiv urSTRowSelSecIcon urST4LbSelIcon";
const row = (r: number, item: string) =>
  `<tr><td id="tbl1[${r},0]" subct="SC" lsmatrixrowindex="${r}" lsmatrixcolindex="0" class="urSTSC" onclick="selectLate(this)"><div class="${UNSEL}">&nbsp;</div></td>` +
  `<td><span class="lsField lsField--readonly"><input value="${item}" readonly lsdata="{0:'x',20:${sid(`wnd[0]/usr/tblZTC_ITEMS/txtZV-POSNR[0,${r - 1}]`, "GuiTextField")}}"></span></td></tr>`;

const PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Synthetic\\x20controls'}">Synthetic controls</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">

<table id="tbl1" ct="STCS" lsdata="{10:'MULTI',29:{ColumnIds:['ZV-POSNR'],${sid("wnd[0]/usr/tblZTC_ITEMS", "GuiTableControl").slice(1)}}" style="width:300px">
  <tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid("wnd[0]/usr/tblZTC_ITEMS/colZV-POSNR", "GuiTableColumn")}}">Item</th></tr>
  ${row(1, "10")}${row(2, "20")}
</table>
<div id="tbl1_vscroll" ct="SCB" style="width:16px;height:40px" lsdata="{0:1,1:1,3:2,6:'tbl1',10:2}">&nbsp;</div>
<div id="tbl1_hscroll" ct="SCB" style="width:300px;height:16px" lsdata="{1:0,3:-100,5:'HORIZONTAL',6:'tbl1'}">&nbsp;</div>

<label id="LA" style="position:absolute;left:600px;top:20px" lsdata="{1:'BTNS',3:'Customer',19:${sid("wnd[0]/usr/lblRF02D-KUNNR", "GuiLabel")}}">Customer</label>
<div id="BTNS" style="position:absolute;left:700px;top:20px;width:20px" title="Search" lsdata="{4:'Search',28:${sid("wnd[0]/usr/btnSEARCH_CUSTOMER", "GuiButton")}}">S</div>
<input id="FK" style="position:absolute;left:730px;top:20px;width:80px" value="1000" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtRF02D-KUNNR", "GuiCTextField")}}">
<label id="LD" style="position:absolute;left:830px;top:20px" lsdata="{1:'FK',3:'x',19:${sid("wnd[0]/usr/txtINT_KNA1-NAME1", "GuiLabel")}}">Example Trading</label>
<label id="LV" style="position:absolute;left:600px;top:50px" lsdata="{1:'FV',3:'x',19:${sid("wnd[0]/usr/lblRF02D-VKORG", "GuiLabel")}}">Sales Organization</label>
<input id="FV" style="position:absolute;left:730px;top:50px;width:80px" value="1000" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtRF02D-VKORG", "GuiCTextField")}}">
<label id="LT" style="position:absolute;left:830px;top:50px" lsdata="{1:'FV',3:'x',19:${sid("wnd[0]/usr/txtTVKOT-VTEXT", "GuiLabel")}}">Germany Frankfurt</label>

<table id="grid#9" ct="STCS" lsdata="{29:{ColumnIDs:['WERKS','ORT01'],${sid("wnd[0]/usr/cntlRESULT/shell", "GuiGridView").slice(1)}}" style="position:absolute;left:600px;top:100px;width:300px">
  <thead><tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" onclick="window.header='WERKS'" lsdata="{17:${sid("wnd[0]/usr/cntlRESULT/shell/colWERKS", "GuiTableColumn")}}">Plant</th>
    <th lsmatrixrowindex="0" lsmatrixcolindex="2" onclick="window.header='ORT01'" lsdata="{17:${sid("wnd[0]/usr/cntlRESULT/shell/colORT01", "GuiTableColumn")}}">City</th></tr></thead>
  <tbody><tr><td lsmatrixrowindex="1" lsmatrixcolindex="1" ondblclick="window.opened='0001'">0001</td><td lsmatrixrowindex="1" lsmatrixcolindex="2">Walldorf</td></tr></tbody>
</table>

<table id="tree#5" ct="STCS" lsdata="{29:{${sid("wnd[0]/usr/cntlIMAGE/shell", "GuiTree").slice(1, -1)},nodeindexes:[0,['Favo',2,-1],['F00003',1,2]]}}" style="position:absolute;left:600px;top:200px;width:300px">
  <tr iidx="0" dddata="Favo#2#1#1"><td lsmatrixrowindex="0" lsmatrixcolindex="0" subct="HIC" lsdata="{5:'EXPANDED'}"><span ct="TV"></span><span ct="TV" onclick="pickNode(this,'Favo')">Favorites</span></td></tr>
  <tr iidx="1" dddata="F00003#1#2#2"><td lsmatrixrowindex="1" lsmatrixcolindex="0" subct="HIC" lv="1"><span ct="TV"></span><span ct="TV" onclick="pickNode(this,'F00003')">Default Workbook</span></td></tr>
</table>

<table id="menu_1_1" ct="POMN" style="position:absolute;top:500px;left:700px;background:#fff">
  <tr id="u235188" ct="POMNI" onclick="window.chosen='PO'" lsdata="{1:'Purchase\\x20orders',18:${sid("wnd[0]/shellcont/shell/dbtnSELECT/mnu/menu5113NEW:PO_QUERY", "GuiMenu")}}"><td>Purchase orders</td></tr>
  <tr id="u235194" ct="POMNI" onclick="window.chosen='MINE'" lsdata="{1:'My\\x20purchase\\x20orders',18:${sid("wnd[0]/shellcont/shell/dbtnSELECT/mnu/menu5113NEW:POS_BY_USER_QUERY", "GuiMenu")}}"><td>My purchase orders</td></tr>
</table>

<table class="lsField lsField--list"><tr><td><input id="CB1" ct="CB" readonly title="Industry Sector" value="" onclick="document.getElementById('LB1').style.display='block'"
  lsdata="{2:'LB1',20:${sid("wnd[0]/usr/cmbRMMG1-MBRSH", "GuiComboBox")}}"></td></tr></table>
<div id="LB1" ct="LIB_PS" class="lsListbox" style="display:none">
  <div ct="LIB_I" data-itemkey="M" data-itemvalue2="Mechanical Engineering">Mechanical Engineering</div>
  <div ct="LIB_I" data-itemkey="03" data-itemvalue2="Bottleneck Material">Bottleneck Material</div>
</div>

<div ct="PW" id="P1" style="position:absolute;top:700px;left:20px;width:500px" lsdata="{0:'x',5:${sid("wnd[1]", "GuiModalWindow", 1)}}"><span class="urPWTitleText" id="P1-ttltxt">Partner selection</span>
  <table id="userarealist1" ct="AL" lsdata="{4:3,5:1,6:3,10:${sid("wnd[1]/usr", "ABAPLIST", 1)}}"><tr><td>
    <div id="LINE5" ct="ALT" onclick="lineClick('cursor')" lsdata="{2:${sid("wnd[1]/usr/lbl[4,5]", "ABAPLISTTEXT", 1)}}">1000 Example Trading</div>
    <div id="LINE6" ct="ALT" onclick="lineClick('mark')" lsdata="{2:${sid("wnd[1]/usr/lbl[4,6]", "ABAPLISTTEXT", 1)}}">1010 Example Trading (Shipping)</div>
    <div id="LINE7" ct="ALT" lsdata="{2:${sid("wnd[1]/usr/lbl[4,7]", "ABAPLISTTEXT", 1)}}">not marked</div>
  </td></tr></table>

  <table id="u518947" ct="PST" lsdata="{5:true,8:'SH_Page10'}"><tr>
    <td><span id="u518947-tgl" class="lsPnstHdCol lsPnstTglIcon lsPnstTglIconCol" title="Expand" style="display:inline-block;width:16px;height:16px" onclick="openPanel(this)"></span></td>
    <td><div ct="P" id="SH_Page10" lsdata="{8:'Restrictions',25:${sid("wnd[1]/shell/critcol", "GuiSearchHelpPage", 1)}}"><span id="SH_Page10-title">Restrictions</span></div></td></tr>
    <tr id="SH_Page10-cnt" style="display:none"><td colspan="2">
      <label ct="L" id="SH_1800_lbl" f="DDSH[1]LOW[1]" lsdata="{1:'DDSH\\x5b1\\x5dLOW\\x5b1\\x5d',3:'Material\\x20Group'}">Material Group</label>
      <span class="lsField"><input id="DDSH[1]LOW[1]" ct="I" value="" lsdata="{6:true,26:${sid("wnd[1]/shell/critcol/crit1800", "GuiSearchHelpPageItem", 1)}}"></span>
    </td></tr>
  </table>

  <div id="cnt3" ct="CO" lsdata="{5:${sid("wnd[1]/usr/cntlCONTAINER/shellcont/shell", "GuiCalendar", 1)}}">
    <input id="cnt3_if" ct="I" value="16.11.2026" lsdata="{0:'16.11.2026',1:true,2:'DATE',9:'dd.MM.yyyy'}">
    <table id="calendar#cnt3" ct="DN"><tr><td id="cnt3:11:20261116">16</td></tr></table>
  </div>
</div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZT21'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'ZCTRL/0200'}"></div>
<script>
  window.posted = [];
  window.oLS = { n: 0, bLocked: function () { return this.n > 0; } };
  function post(what, then) {
    window.oLS.n++;
    window.posted.push(what);
    fetch('/sap/bc/gui/sap/its/webgui/post', { method: 'POST', body: JSON.stringify([{ post: what + '/ses[0]' }]) })
      .then(function () { if (then) then(); window.oLS.n--; });
  }
  // A table control marks the row a moment after the click, in the page.
  function selectLate(td) {
    setTimeout(function () {
      var div = td.firstElementChild;
      var on = /UnSel/.test(div.className);
      div.className = on ? '${SEL}' : '${UNSEL}';
      td.className = on ? 'urSTSC lsSTTDScSel2BgColor' : 'urSTSC';
    }, 350);
  }
  // A list line: Web GUI sends the click 300 ms after the last one. On LINE5 the first request only gives
  // the line the cursor and the next one chooses it; on LINE6 the first one already changes the popup.
  var pending = 0;
  function lineClick(kind) {
    clearTimeout(pending);
    pending = setTimeout(function () {
      post('action/1', function () {
        if (kind === 'mark') { document.getElementById('LINE7').innerText = 'marked'; return; }
        if (!window.cursor) { window.cursor = true; return; }
        document.getElementById('P1').style.display = 'none';
      });
    }, 300);
  }
  // A tree marks the node clicked last on its hierarchy cell.
  function pickNode(span, key) {
    Array.prototype.forEach.call(document.getElementById('tree#5').querySelectorAll('td'), function (td) { td.className = 'urSTC urST3TDHic'; });
    span.parentElement.className = 'urSTC urST3TDHic urST4CellActive urST4Sel2';
    window.node = key;
  }
  function openPanel(tgl) {
    tgl.className = 'lsPnstTglIcon lsPnstHdExp lsPnstTglIconExp';
    document.getElementById('SH_Page10-cnt').style.display = '';
  }
  // The horizontal scrollbar's object, as Web GUI has it: reached only through the event it handles.
  function UCF_Scrollbar() { this.bPixelDirectMode = true; this.iScrollPos = 0; this.iLargeChange = 400; this.iScrollClipping = 500; this.iScrollRange = 1500; }
  UCF_Scrollbar.prototype.onmouseup = function () {};
  UCF_Scrollbar.prototype.iGetFirstVisibleItem = function () { return this.iScrollPos; };
  UCF_Scrollbar.prototype.iGetMaxScrollTo = function () { return this.iScrollRange - this.iScrollClipping + 1; };
  UCF_Scrollbar.prototype.scrollToPosition = function (n) { this.iScrollPos = n; window.scrolls = (window.scrolls || []).concat(n); };
  var hbar = new UCF_Scrollbar();
  document.getElementById('tbl1_hscroll').addEventListener('mouseup', function (e) { hbar.onmouseup(e); });
</script>
</body></html>`;

const refusal = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => "",
    (e: unknown) => (e as Error).message,
  );

describe.skipIf(!exe)("Web GUI reader: controls that answer late or hide their parts, in a browser", () => {
  // Each test has a browser context, a page and a session of its own, so the tests run at once.
  const { test, current } = concurrentTests(
    async () => {
      const { context, page } = await openTestPage({ viewport: { width: 1200, height: 1400 } });
      await page.route("**/*", async (r) => {
        if (r.request().method() === "POST") {
          await new Promise((x) => setTimeout(x, 100));
          return r.fulfill({ contentType: "text/plain", body: "ok" });
        }
        return r.fulfill({ contentType: "text/html", body: PAGE });
      });
      return { context, page, session: undefined as WebGuiSession | undefined };
    },
    (s) => s.context.close(),
  );
  const P = (): Page => current().page;
  const S = (): WebGuiSession => {
    const s = current().session;
    if (!s) throw new Error("open() first");
    return s;
  };
  const fullView = async () => ((await webguiLookInFrame(P().mainFrame(), false)) ?? "").split("\n");
  // The note of the action, without the line that says whether a request went to SAP.
  const act = async (a: Parameters<typeof actRaw>[1]) => (await actRaw(S(), a)).split("\n")[0] ?? "";
  const view = (o: Parameters<typeof viewRaw>[1]) => viewRaw(S(), o);
  const inPage = <T>(expr: string) => P().evaluate(expr) as Promise<T>;

  async function open(opts?: { realListWait?: boolean }): Promise<void> {
    await P().goto(URL_);
    current().session = fastWebGuiSession(new WebGuiSession(P().mainFrame()), opts?.realListWait ? { uiScale: 1 } : undefined);
  }

  /**
   * Two more table controls: VA01's items (a material and a quantity per row, both taking input) and MM02's Select
   * View(s) (nine views drawn as labels, with a row selector each).
   */
  const moreTables = async () => {
    await P().evaluate(() => {
      const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
      const T = "wnd[0]/usr/tblSAPMV45ATCTRL_U_ERF_AUFTRAG";
      const V = "wnd[0]/usr/tblSAPLMGMMTC_VIEW";
      const items = [0, 1]
        .map(
          (r) =>
            `<tr><td subct="SC" lsmatrixrowindex="${r + 1}" lsmatrixcolindex="0" class="urSTSC"><div class="urBorderBox urSTSCOuterDiv urSTRowUnSelIcon urST4LbUnselIcon">&nbsp;</div></td>` +
            `<td><span class="lsField"><input id="MAT${r}" value="" lsdata="{0:'x',20:${sid(`${T}/ctxtRV45A-MABNR[1,${r}]`, "GuiCTextField")}}"></span></td>` +
            `<td><span class="lsField"><input id="QTY${r}" value="" lsdata="{0:'x',20:${sid(`${T}/txtRV45A-KWMENG[2,${r}]`, "GuiTextField")}}"></span></td></tr>`,
        )
        .join("");
      const views = ["Basic Data 1", "Basic Data 2", "Sales 1", "Sales 2", "Purchasing", "MRP 1", "MRP 2", "Accounting 1", "Accounting 2"]
        .map(
          (v, r) =>
            `<tr><td subct="SC" lsmatrixrowindex="${r + 1}" lsmatrixcolindex="0" class="urSTSC" onclick="selectLate(this)"><div class="urBorderBox urSTSCOuterDiv urSTRowUnSelIcon urST4LbUnselIcon">&nbsp;</div></td>` +
            `<td lsmatrixrowindex="${r + 1}" lsmatrixcolindex="1"><span ct="L" lsdata="{3:'${v.replace(/ /g, "\\x20")}',19:${sid(`${V}/txtMSICHTAUSW-DYTXT[0,${r}]`, "GuiLabel")}}">${v}</span></td></tr>`,
        )
        .join("");
      // MIRO's items (MR1M): a final-invoice checkbox and a tax code dropdown per row, with a row selector each.
      const M = "wnd[0]/usr/tblSAPLMR1MTC_MR1M";
      const flip = "this.className=/--unchecked/.test(this.className)?'lsCheckBox--checked':'lsCheckBox--unchecked'";
      const invoice = [0, 1]
        .map(
          (r) =>
            `<tr><td subct="SC" lsmatrixrowindex="${r + 1}" lsmatrixcolindex="0" class="urSTSC" onclick="selectLate(this)"><div class="urBorderBox urSTSCOuterDiv urSTRowUnSelIcon urST4LbUnselIcon">&nbsp;</div></td>` +
            `<td><span ct="C_standards" id="FIN${r}" class="lsCheckBox--unchecked" onclick="${flip}" lsdata="{4:'',15:${sid(`${M}/chkDRSEG-EREKZ[0,${r}]`, "GuiCheckBox")}}"><input type="checkbox"></span></td>` +
            `<td><table class="lsField lsField--list"><tr><td><input id="TAX${r}" ct="CB" readonly value="" onclick="document.getElementById('LBT${r}').style.display='block'" lsdata="{2:'LBT${r}',20:${sid(`${M}/cmbDRSEG-MWSKZ[1,${r}]`, "GuiComboBox")}}"></td></tr></table>` +
            `<div id="LBT${r}" ct="LIB_PS" class="lsListbox" style="display:none"><div ct="LIB_I" data-itemkey="V0" data-itemvalue2="Input tax 0%">Input tax 0%</div><div ct="LIB_I" data-itemkey="V1" data-itemvalue2="Input tax 10%">Input tax 10%</div></div></td></tr>`,
        )
        .join("");
      const div = document.createElement("div");
      div.style.cssText = "position:absolute;left:20px;top:900px";
      div.innerHTML =
        `<table id="tbl2" ct="STCS" lsdata="{10:'MULTI',29:{ColumnIds:['RV45A-MABNR','RV45A-KWMENG'],${sid(T, "GuiTableControl").slice(1)}}" style="width:400px">` +
        `<tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid(`${T}/colRV45A-MABNR`, "GuiTableColumn")}}">Material</th><th lsmatrixrowindex="0" lsmatrixcolindex="2" lsdata="{17:${sid(`${T}/colRV45A-KWMENG`, "GuiTableColumn")}}">Order Quantity</th></tr>${items}</table>` +
        `<div id="tbl2_vscroll" ct="SCB" style="width:16px;height:40px" lsdata="{0:1,1:1,3:2,6:'tbl2',10:2}">&nbsp;</div>` +
        `<table id="tbl3" ct="STCS" lsdata="{10:'MULTI',29:{ColumnIds:['MSICHTAUSW-DYTXT'],${sid(V, "GuiTableControl").slice(1)}}" style="width:300px">` +
        `<tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid(`${V}/colMSICHTAUSW-DYTXT`, "GuiTableColumn")}}">View</th></tr>${views}</table>` +
        `<div id="tbl3_vscroll" ct="SCB" style="width:16px;height:40px" lsdata="{0:1,1:1,3:9,6:'tbl3',10:9}">&nbsp;</div>` +
        `<table id="tbl4" ct="STCS" lsdata="{10:'MULTI',29:{ColumnIds:['DRSEG-EREKZ','DRSEG-MWSKZ'],${sid(M, "GuiTableControl").slice(1)}}" style="width:300px">` +
        `<tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid(`${M}/colDRSEG-EREKZ`, "GuiTableColumn")}}">Final Invoice</th><th lsmatrixrowindex="0" lsmatrixcolindex="2" lsdata="{17:${sid(`${M}/colDRSEG-MWSKZ`, "GuiTableColumn")}}">Tax Code</th></tr>${invoice}</table>` +
        `<div id="tbl4_vscroll" ct="SCB" style="width:16px;height:40px" lsdata="{0:1,1:1,3:2,6:'tbl4',10:2}">&nbsp;</div>`;
      document.body.appendChild(div);
    });
  };

  const tableLine = async (id: string) => (await fullView()).find((l) => l.startsWith(`wnd[0]/usr/${id}  table`)) ?? "";
  const notWrite = async (a: Parameters<typeof actRaw>[1]) => expect((await webguiAssessInFrame(P().mainFrame(), a)).risk).not.toBe("commit");

  test("a column's id with a row is that row's cell of the one table that has the column (bench M5, O2C-01)", async () => {
    await open();
    await moreTables();
    const T = "wnd[0]/usr/tblSAPMV45ATCTRL_U_ERF_AUFTRAG";
    const set = { do: "set", id: "ctxtRV45A-MABNR", row: 1, value: "M-02" } as const;
    await notWrite(set);
    expect(await act(set)).toBe(`set ${T}/ctxtRV45A-MABNR[1,1] (row 1, column RV45A-MABNR of ${T})`);
    expect(await P().locator("#MAT1").inputValue()).toBe("M-02");
    expect(await act({ do: "set", id: "ctxtRV45A-MABNR", row: 0, value: "M-01" })).toStartWith(`set ${T}/ctxtRV45A-MABNR[1,0]`);
    expect(await P().locator("#MAT0").inputValue()).toBe("M-01");
    // focus and a click name the cell the same way; a click puts the cursor there.
    expect(await act({ do: "focus", id: "txtRV45A-KWMENG", row: 1 })).toStartWith(`focus ${T}/txtRV45A-KWMENG[2,1]`);
    expect(await inPage<string>("document.activeElement.id")).toBe("QTY1");
    expect(await act({ do: "click", id: "txtRV45A-KWMENG", row: 0 })).toStartWith(`focus ${T}/txtRV45A-KWMENG[2,0]`);
    expect(await inPage<string>("document.activeElement.id")).toBe("QTY0");
  });

  test("Select View(s) drawn as labels: check and click on a view select its row (bench M5, MD-05, MD-09)", async () => {
    await open();
    await moreTables();
    const V = "wnd[0]/usr/tblSAPLMGMMTC_VIEW";
    const check = { do: "check", id: "tblSAPLMGMMTC_VIEW[0,8]", value: true } as const;
    await notWrite(check);
    expect(await act(check)).toBe(`selected row 8 of ${V} (the row of txtMSICHTAUSW-DYTXT[0,8], which is no checkbox)`);
    expect(await tableLine("tblSAPLMGMMTC_VIEW")).toContain("selected rows 8");
    const click = { do: "click", id: "txtMSICHTAUSW-DYTXT[0,7]" } as const;
    await notWrite(click);
    expect(await act(click)).toStartWith(`selected row 7 of ${V}`);
    expect(await tableLine("tblSAPLMGMMTC_VIEW")).toContain("selected rows 7,8");
  });

  test("a press on a view selects its row too, as on SAP GUI (MM02 Select View(s))", async () => {
    await open();
    await moreTables();
    const press = { do: "press", id: "txtMSICHTAUSW-DYTXT[0,7]" } as const;
    await notWrite(press);
    expect(await act(press)).toBe("selected row 7 of wnd[0]/usr/tblSAPLMGMMTC_VIEW (the press on its cell wnd[0]/usr/tblSAPLMGMMTC_VIEW/txtMSICHTAUSW-DYTXT[0,7])");
    expect(await tableLine("tblSAPLMGMMTC_VIEW")).toContain("selected rows 7");
  });

  test("a click on a table's checkbox cell is no row select: it is refused with the check call, and nothing changes (MIRO)", async () => {
    await open();
    await moreTables();
    const click = { do: "click", id: "chkDRSEG-EREKZ[0,1]" } as const;
    expect(await refusal(actRaw(S(), click))).toContain('{"do":"check","id":"chkDRSEG-EREKZ[0,1]","value":true}');
    expect(await P().locator("#FIN1").getAttribute("class")).toBe("lsCheckBox--unchecked");
    expect(await tableLine("tblSAPLMR1MTC_MR1M")).not.toContain("selected rows");
  });

  test("combo with a column's id and a row picks in that row's dropdown (F1)", async () => {
    await open();
    await moreTables();
    const M = "wnd[0]/usr/tblSAPLMR1MTC_MR1M";
    // A key the dropdown lacks: refused with the entries of that row's cell, so the call reached the cell.
    expect(await refusal(actRaw(S(), { do: "combo", id: "cmbDRSEG-MWSKZ", row: 1, key: "ZZ" }))).toStartWith(`no entry "ZZ" in ${M}/cmbDRSEG-MWSKZ[1,1]`);
    expect(await refusal(actRaw(S(), { do: "combo", id: M, row: 1, col: "DRSEG-MWSKZ", key: "ZZ" }))).toStartWith(`no entry "ZZ" in ${M}/cmbDRSEG-MWSKZ[1,1]`);
    const combo = { do: "combo", id: "cmbDRSEG-MWSKZ", row: 1, key: "V1" } as const;
    await notWrite(combo);
    expect(await act(combo)).toBe(`${M}/cmbDRSEG-MWSKZ[1,1] = V1 Input tax 10% (row 1, column DRSEG-MWSKZ of ${M})`);
    // Without a column it is a cell's call too: the answer asks for the column.
    expect(await refusal(actRaw(S(), { do: "combo", id: M, row: 1, key: "V1" }))).toContain('"combo" on one of its cells needs "row"');
  });

  test("a click or press on a grid with a row is its grid action, judged as that action (bench M5, REP-07, O2C-08)", async () => {
    await open();
    const double = { do: "click", id: "cntlRESULT/shell", row: 0, how: "double" } as const;
    expect(await webguiAssessInFrame(P().mainFrame(), double)).toEqual(await webguiAssessInFrame(P().mainFrame(), { do: "grid", id: "cntlRESULT/shell", row: 0, how: "double" }));
    expect(await act(double)).toStartWith("grid double row 0");
    expect(await inPage<string>("window.opened")).toBe("0001");
    expect(await act({ do: "press", id: "cntlRESULT/shell", row: 0, col: "WERKS" })).toStartWith("grid cursor on row 0 column WERKS");
  });

  test("a click on a tree by its node's key or text selects the node (bench M5, ST03N)", async () => {
    await open();
    const click = { do: "click", id: "cntlIMAGE/shell", value: "Default Workbook" } as const;
    expect(await webguiAssessInFrame(P().mainFrame(), click)).toEqual(await webguiAssessInFrame(P().mainFrame(), { do: "tree", id: "cntlIMAGE/shell", node: "F00003", how: "select" }));
    expect(await act(click)).toStartWith("tree select F00003");
    expect(await inPage<string>("window.node")).toBe("F00003");
    expect(await act({ do: "click", id: "cntlIMAGE/shell", node: "Favo" })).toStartWith("tree select Favo");
    expect(await inPage<string>("window.node")).toBe("Favo");
  });

  test("a click on a cell of a classic list is the press there; a click on a field puts the cursor in it (bench M5, SE38, INV-05)", async () => {
    // The list sends its click 300 ms after it, as Web GUI does: the real waits.
    await open({ realListWait: true });
    const line = { do: "click", id: "wnd[1]/usr/lbl[4,6]" } as const;
    await notWrite(line);
    // Its click leaves late: waited for, and not said to have sent nothing.
    expect(await actRaw(S(), line)).toBe("pressed wnd[1]/usr/lbl[4,6]");
    expect(await inPage<string[]>("window.posted")).toEqual(["action/1"]);
    expect(await P().locator("#LINE7").innerText()).toBe("marked");
    const field = { do: "click", id: "ctxtRF02D-KUNNR" } as const;
    expect((await webguiAssessInFrame(P().mainFrame(), field)).risk).toBe("read");
    expect(await act(field)).toBe("focus wnd[0]/usr/ctxtRF02D-KUNNR");
    expect(await inPage<string>("document.activeElement.id")).toBe("FK");
  });

  test("a grid or a tree with no row or node: the answer gives its call; a grid's unknown column lists its columns with their titles", async () => {
    await open();
    expect(await refusal(actRaw(S(), { do: "press", id: "cntlRESULT/shell" }))).toContain('{"do":"grid","id":"cntlRESULT/shell","how":"cell","row":0');
    expect(await refusal(actRaw(S(), { do: "click", id: "cntlIMAGE/shell" }))).toContain('{"do":"tree","id":"cntlIMAGE/shell","node":"<key or text>","how":"select"}');
    expect(await refusal(actRaw(S(), { do: "grid", id: "cntlRESULT/shell", row: 0, col: "NAME1" }))).toContain("its columns are WERKS=Plant, ORT01=City");
  });

  test("a row that shows its selection 350 ms after the click is waited for: no false \"still not selected\"", async () => {
    await open();
    expect(await act({ do: "select", id: "tblZTC_ITEMS", row: 0 })).toBe("selected row 0 of wnd[0]/usr/tblZTC_ITEMS");
    // A row selected adds to the selection: said, with how to clear one.
    expect(await act({ do: "select", id: "tblZTC_ITEMS", row: 1 })).toBe('selected row 1 of wnd[0]/usr/tblZTC_ITEMS (row 0 is selected too: {"do":"select","id":"wnd[0]/usr/tblZTC_ITEMS","row":N,"value":false} clears one)');
    expect((await fullView()).find((l) => l.startsWith("wnd[0]/usr/tblZTC_ITEMS  table"))).toContain("selected rows 0,1");
    expect(await act({ do: "check", id: "tblZTC_ITEMS", row: 0, value: false })).toBe("deselected row 0 of wnd[0]/usr/tblZTC_ITEMS");
    expect(await act({ do: "select", id: "tblZTC_ITEMS", row: 1 })).toBe("row 1 of wnd[0]/usr/tblZTC_ITEMS was already selected: nothing changed");
  });

  test('"click" on a read-only cell of a table control selects its row, and says so', async () => {
    await open();
    expect(await act({ do: "click", id: "txtZV-POSNR[0,1]" })).toBe("selected row 1 of wnd[0]/usr/tblZTC_ITEMS (the click on its cell wnd[0]/usr/tblZTC_ITEMS/txtZV-POSNR[0,1])");
    expect((await fullView()).find((l) => l.startsWith("wnd[0]/usr/tblZTC_ITEMS  table"))).toContain("selected rows 1");
  });

  test('"check" on a read-only cell of a table control selects its row (MM02 Select View(s)), judged as no write', async () => {
    await open();
    const a = { do: "check", id: "txtZV-POSNR[0,1]", value: true } as const;
    expect((await webguiAssessInFrame(P().mainFrame(), a)).risk).not.toBe("commit");
    expect(await act(a)).toBe("selected row 1 of wnd[0]/usr/tblZTC_ITEMS (the row of txtZV-POSNR[0,1], which is no checkbox)");
    expect((await fullView()).find((l) => l.startsWith("wnd[0]/usr/tblZTC_ITEMS  table"))).toContain("selected rows 1");
    expect(await act({ ...a, value: false })).toBe("deselected row 1 of wnd[0]/usr/tblZTC_ITEMS (the row of txtZV-POSNR[0,1], which is no checkbox)");
  });

  test("a table control scrolls sideways through its pixel scrollbar, to both ends", async () => {
    await open();
    const moved = "scrolled wnd[0]/usr/tblZTC_ITEMS sideways: the view lists the columns on screen now";
    expect(await act({ do: "scroll", id: "tblZTC_ITEMS", to: "left" })).toBe("wnd[0]/usr/tblZTC_ITEMS cannot move further left");
    expect(await act({ do: "scroll", id: "tblZTC_ITEMS", to: "right" })).toBe(moved);
    expect(await act({ do: "scroll", id: "tblZTC_ITEMS", to: "rightmost" })).toBe(moved);
    expect(await act({ do: "scroll", id: "tblZTC_ITEMS", to: "right" })).toBe("wnd[0]/usr/tblZTC_ITEMS cannot move further right");
    expect(await act({ do: "scroll", id: "tblZTC_ITEMS", to: "left" })).toBe(moved);
    expect(await act({ do: "scroll", id: "tblZTC_ITEMS", to: "leftmost" })).toBe(moved);
    expect(await inPage<number[]>("window.scrolls")).toEqual([400, 1001, 601, 0]);
  });

  /** A second column, Plnt, scrolled out: the bar draws its cells once the table has moved right. */
  const plantColumn = async () => {
      await P().evaluate(() => {
      const t = document.getElementById("tbl1") as HTMLElement;
      t.setAttribute("lsdata", (t.getAttribute("lsdata") ?? "").replace("ColumnIds:['ZV-POSNR']", "ColumnIds:['ZV-POSNR','ZV-WERKS']"));
      const th = document.createElement("th");
      th.setAttribute("lsmatrixrowindex", "0");
      th.setAttribute("lsmatrixcolindex", "2");
      th.setAttribute("lsdata", "{17:{ModalNo:0,SID:'wnd[0]/usr/tblZTC_ITEMS/colZV-WERKS',Type:'GuiTableColumn'}}");
      th.textContent = "Plnt";
      // Scrolled out: Web GUI draws its header only once the table has moved right.
      th.style.display = "none";
      t.querySelector("tr")?.appendChild(th);
      // Ctrl+A in a cell of a table control selects all its rows, as in Web GUI.
      t.addEventListener("keydown", (e) => {
        if (e.key.toLowerCase() === "a" && (e.ctrlKey || e.metaKey))
          t.querySelectorAll("td[subct='SC']").forEach((td) => {
            td.className = "urSTSC lsSTTDScSel2BgColor";
            (td.firstElementChild as HTMLElement).className = "urBorderBox urSTSCOuterDiv urSTRowSelSecIcon urST4LbSelIcon";
          });
      });
      // The bar draws the Plant cells once the table has moved right, and hides the Item cells.
      const w = window as unknown as { UCF_Scrollbar: { prototype: { scrollToPosition: (n: number) => void; iScrollPos: number } } };
      const orig = w.UCF_Scrollbar.prototype.scrollToPosition;
      w.UCF_Scrollbar.prototype.scrollToPosition = function (n: number) {
        orig.call(this, n);
        if (n <= 0 || document.getElementById("PLANT0")) return;
        th.style.display = "";
        t.querySelectorAll("tr").forEach((tr, i) => {
          if (i === 0) return;
          tr.querySelector("input")?.closest("td")?.remove();
          const td = document.createElement("td");
          td.innerHTML = `<input id="PLANT${i - 1}" value="" lsdata="{0:'x',20:{ModalNo:0,SID:'wnd[0]/usr/tblZTC_ITEMS/ctxtZV-WERKS[1,${i - 1}]',Type:'GuiCTextField'}}">`;
          tr.appendChild(td);
        });
      };
    });
  };

  test("set on a cell of a column scrolled out sideways scrolls to it and types there; no row gets selected (ME21N Plnt, live 2026-11-23)", async () => {
    await open();
    await plantColumn();
    expect(await act({ do: "set", id: "tblZTC_ITEMS", row: 0, col: "Plnt", value: "1000" })).toBe("set wnd[0]/usr/tblZTC_ITEMS/ctxtZV-WERKS[1,0] (row 0, column Plnt of wnd[0]/usr/tblZTC_ITEMS) (scrolled sideways to the column)");
    expect(await P().locator("#PLANT0").inputValue()).toBe("1000");
    expect((await fullView()).find((l) => l.startsWith("wnd[0]/usr/tblZTC_ITEMS  table"))).not.toContain("selected rows");
  });

  test('a read with "cols" naming a column scrolled out sideways scrolls to it first (FB50 Cost center, bench 2026-12-05)', async () => {
    await open();
    await plantColumn();
    const got = await view({ compact: true, id: "tblZTC_ITEMS", rows: { from: 0, to: 1 }, cols: ["Plnt"] });
    expect(got).toContain("Plnt");
    expect(await P().locator("#PLANT0").count()).toBe(1);
  });

  test('a read with "cols" naming a column on screen whose cells are all blank reads it where it is, with no sideways bar', async () => {
    await open();
    await P().evaluate(() => {
      document.getElementById("tbl1_hscroll")?.remove();
      const t = document.getElementById("tbl1") as HTMLElement;
      t.setAttribute("lsdata", (t.getAttribute("lsdata") ?? "").replace("ColumnIds:['ZV-POSNR']", "ColumnIds:['ZV-POSNR','ZV-KOSTL']"));
      const th = document.createElement("th");
      th.setAttribute("lsmatrixrowindex", "0");
      th.setAttribute("lsmatrixcolindex", "2");
      th.setAttribute("lsdata", "{17:{ModalNo:0,SID:'wnd[0]/usr/tblZTC_ITEMS/colZV-KOSTL',Type:'GuiTableColumn'}}");
      th.textContent = "Cost center";
      t.querySelector("tr")?.appendChild(th);
      t.querySelectorAll("tr").forEach((tr, i) => {
        if (i === 0) return;
        const td = document.createElement("td");
        // A display cell with no text: the reader lists no line for it.
        td.setAttribute("lsmatrixrowindex", String(i));
        td.setAttribute("lsmatrixcolindex", "2");
        td.setAttribute("lsdata", `{7:{ModalNo:0,SID:'wnd[0]/usr/tblZTC_ITEMS/txtZV-KOSTL[1,${i - 1}]',Type:'SAPTABLECSCELL'}}`);
        td.innerHTML = "<span></span>";
        tr.appendChild(td);
      });
    });
    expect((await fullView()).find((l) => l.startsWith("wnd[0]/usr/tblZTC_ITEMS  table"))).toContain("columns on screen: 0-1");
    const got = await view({ compact: true, id: "tblZTC_ITEMS", rows: { from: 0, to: 1 }, cols: ["Cost center"] });
    expect(got).toContain("Cost center");
    expect((await inPage<number[] | undefined>("window.scrolls")) ?? []).toEqual([]);
  });

  test("a read under a warning in the status bar scrolls nothing, not even sideways for \"cols\": a scroll would confirm the warning", async () => {
    await open();
    await plantColumn();
    await P().evaluate(() => {
      const m = document.createElement("div");
      m.id = "wnd[0]/sbar_msg";
      m.setAttribute("lsdata", "{0:'Delivery\\x20date\\x20lies\\x20in\\x20the\\x20past',1:'WARNING'}");
      m.textContent = "Delivery date lies in the past";
      document.body.appendChild(m);
    });
    const got = await view({ compact: true, id: "tblZTC_ITEMS", rows: { from: 0, to: 1 }, cols: ["Plnt"] });
    expect(got).toContain("not scrolled: the status bar shows a warning");
    // The column is only scrolled out: not said to be missing, nor the table said to be scrolled.
    expect(got).toContain("Column Plnt is not on show: not read.");
    expect(got).not.toContain("no column Plnt");
    expect(got).not.toContain("scrolled there");
    expect(await P().locator("#PLANT0").count()).toBe(0);
    expect(await inPage<number[] | undefined>("window.scrolls")).toBeUndefined();
  });

  test("a read under a warning asking for rows past those on show scrolls nothing down either, and says they were not read", async () => {
    await open();
    await P().evaluate(() => {
      const m = document.createElement("div");
      m.id = "wnd[0]/sbar_msg";
      m.setAttribute("lsdata", "{0:'Delivery\\x20date\\x20lies\\x20in\\x20the\\x20past',1:'WARNING'}");
      m.textContent = "Delivery date lies in the past";
      document.body.appendChild(m);
      document.getElementById("tbl1_vscroll")?.setAttribute("lsdata", "{0:1,1:5,3:2,6:'tbl1',10:8}");
    });
    const got = await view({ compact: true, id: "tblZTC_ITEMS", rows: { from: 5, to: 7 } });
    expect(got).toContain("not scrolled: the status bar shows a warning");
    // A scroll was not even tried (it would have found no scrollbar object here and said so instead).
    expect(got).not.toContain("does not let the server move");
    expect(got).toContain("Rows 5 to 7 are not on show: not read.");
    expect(got).not.toContain("hold nothing");
    expect((await inPage<number[] | undefined>("window.scrolls")) ?? []).toEqual([]);
  });

  test("a read where the server cannot move the scrollbar answers with what is on show, and says how to scroll", async () => {
    await open();
    // A vertical bar with more rows than on show, and no scrollbar object to move.
    await P().evaluate(() => document.getElementById("tbl1_vscroll")?.setAttribute("lsdata", "{0:1,1:5,3:2,6:'tbl1',10:6}"));
    const got = await view({ compact: true, id: "tblZTC_ITEMS", rows: { from: 0, to: 5 } });
    expect(got).toContain("not scrolled: this Web GUI does not let the server move tblZTC_ITEMS to a row");
    expect(got).toContain('"to":"next"');
    // Rows past those on show were not read: not said to hold nothing.
    expect(got).toContain("are not on show: not read.");
    expect(got).not.toContain("hold nothing");
    expect(got).not.toContain("scrolled there");
    const later = await view({ compact: true, id: "tblZTC_ITEMS", rows: { from: 3, to: 5 } });
    expect(later).toContain("Rows 3 to 5 are not on show: not read.");
    expect(later).not.toContain("hold nothing");
  });

  test("the rows of a dropdown button's menu are named by their scripting id, judged and pressed", async () => {
    await open();
    const mine = "wnd[0]/shellcont/shell/dbtnSELECT/mnu/menu5113NEW:POS_BY_USER_QUERY";
    const full = await fullView();
    expect(full).toContain(`${mine}  menu  My purchase orders`);
    expect(full.some((l) => l.startsWith("u2351"))).toBe(false);
    // The guard knows the row: it is judged by its text, not refused as "no control".
    expect((await webguiAssessInFrame(P().mainFrame(), { do: "press", id: "menu5113NEW:POS_BY_USER_QUERY" })).reason).not.toContain("not on the screen");
    expect(await act({ do: "press", id: "menu5113NEW:POS_BY_USER_QUERY" })).toBe(`chose menu entry ${mine}`);
    expect(await inPage<string>("window.chosen")).toBe("MINE");
    expect(await act({ do: "select", id: "wnd[0]/shellcont/shell/dbtnSELECT/mnu/menu5113NEW:PO_QUERY" })).toBe("chose menu entry wnd[0]/shellcont/shell/dbtnSELECT/mnu/menu5113NEW:PO_QUERY");
    expect(await inPage<string>("window.chosen")).toBe("PO");
  });

  test("a field is named by its own label; the text after it is the description of its value", async () => {
    await open();
    const full = await fullView();
    // "Customer" points at the search button before the field, and the customer's name at the field.
    expect(full).toContain('wnd[0]/usr/ctxtRF02D-KUNNR  field  Customer = "1000" Example Trading  (edit)');
    expect(full).toContain('wnd[0]/usr/ctxtRF02D-VKORG  field  Sales Organization = "1000" Germany Frankfurt  (edit)');
  });

  test("a grid column the grid does not have is refused; a column without a row is selected by its header", async () => {
    await open();
    expect(await refusal(actRaw(S(), { do: "grid", id: "cntlRESULT/shell", row: 0, col: "NOPE", how: "double" }))).toBe("no column NOPE in wnd[0]/usr/cntlRESULT/shell: its columns are WERKS=Plant, ORT01=City");
    expect(await inPage<string | undefined>("window.opened")).toBeUndefined();
    expect(await act({ do: "grid", id: "cntlRESULT/shell", col: "ORT01", how: "select" })).toBe("grid selected column ORT01");
    expect(await inPage<string>("window.header")).toBe("ORT01");
    expect(await act({ do: "grid", id: "cntlRESULT/shell", row: 0, col: "WERKS", how: "double" })).toBe("grid double row 0 column WERKS");
    expect(await inPage<string>("window.opened")).toBe("0001");
  });

  test("a grid column: its id, its whole title, its number, then the only title that holds the text; several are refused by name", async () => {
    await open();
    // Six columns; "Street 1" holds the number of another column, two titles start with "Net", two are the same.
    const cols = [["ZSTR1", "Street 1"], ["ZQTY", "Quantity"], ["ZNETOLD", "Net price (old)"], ["ZNET", "Net price"], ["ZNOTE1", "Remark"], ["ZNOTE2", "Remark"]] as const;
    await P().evaluate((c) => {
      const g = document.getElementById("grid#9") as HTMLElement;
      const G = "wnd[0]/usr/cntlRESULT/shell";
      g.setAttribute("lsdata", `{29:{ColumnIDs:[${c.map((x) => `'${x[0]}'`).join(",")}],ModalNo:0,SID:'${G}',Type:'GuiGridView'}}`);
      g.removeAttribute("data-ls");
      const th = c.map((x, i) => `<th lsmatrixrowindex="0" lsmatrixcolindex="${i + 1}" onclick="window.header='${x[0]}'" lsdata="{17:{ModalNo:0,SID:'${G}/col${x[0]}',Type:'GuiTableColumn'}}">${x[1]}</th>`).join("");
      const td = c.map((x, i) => `<td lsmatrixrowindex="1" lsmatrixcolindex="${i + 1}" ondblclick="window.opened='${x[0]}'">v${i}</td>`).join("");
      g.innerHTML = `<thead><tr>${th}</tr></thead><tbody><tr>${td}</tr></tbody>`;
    }, cols as unknown as [string, string][]);
    const hit = async (col: string, row?: number) => {
      const said = await actRaw(S(), { do: "grid", id: "cntlRESULT/shell", col, ...(row === undefined ? { how: "select" } : { row, how: "double" }) }).then(() => "", (e: Error) => e.message);
      return said || (await inPage<string>(row === undefined ? "window.header" : "window.opened"));
    };
    for (const [col, id] of [["ZQTY", "ZQTY"], ["1", "ZQTY"], ["Net price", "ZNET"], ["net price", "ZNET"], ["Quan", "ZQTY"], ["(old)", "ZNETOLD"], ["znote2", "ZNOTE2"]] as const) {
      expect([col, await hit(col, 0)]).toEqual([col, id]);
      expect([col, await hit(col)]).toEqual([col, id]);
    }
    expect(await hit("Net", 0)).toBe('"Net" fits several columns of wnd[0]/usr/cntlRESULT/shell: "Net price (old)" (ZNETOLD), "Net price" (ZNET). Give "col" as the id of the one meant');
    expect(await hit("Remark", 0)).toContain('"Remark" (ZNOTE1), "Remark" (ZNOTE2)');
    expect(await refusal(actRaw(S(), { do: "set", id: "cntlRESULT/shell", row: 0, col: "Net", value: "5" }))).toContain('"Net" fits several columns');
  });

  test("a grid column while others are scrolled out of view: a part of a title is refused, for grid and set; a number is no part of a title, and its column is said", async () => {
    await open();
    /** The grid with these columns; those without a title have no header drawn. Each cell takes input. */
    const grid = (cols: [string, string?][]) =>
      P().evaluate((c) => {
        const g = document.getElementById("grid#9") as HTMLElement;
        const G = "wnd[0]/usr/cntlRESULT/shell";
        g.setAttribute("lsdata", `{29:{ColumnIDs:[${c.map((x) => `'${x[0]}'`).join(",")}],ModalNo:0,SID:'${G}',Type:'GuiGridView'}}`);
        g.removeAttribute("data-ls");
        const th = c.map((x, i) => (x[1] ? `<th lsmatrixrowindex="0" lsmatrixcolindex="${i + 1}" onclick="window.header='${x[0]}'" lsdata="{17:{ModalNo:0,SID:'${G}/col${x[0]}',Type:'GuiTableColumn'}}">${x[1]}</th>` : "")).join("");
        const td = c.map((x, i) => `<td lsmatrixrowindex="1" lsmatrixcolindex="${i + 1}" ondblclick="window.opened='${x[0]}'"><input id="in${x[0]}" value="v${i}" style="width:40px"></td>`).join("");
        g.innerHTML = `<thead><tr>${th}</tr></thead><tbody><tr>${td}</tr></tbody>`;
        (window as unknown as { opened?: string | undefined }).opened = undefined;
      }, cols as [string, string][]);
    const G = "wnd[0]/usr/cntlRESULT/shell";
    const double = (col: string) => actRaw(S(), { do: "grid", id: "cntlRESULT/shell", row: 0, col, how: "double" }).then((said) => said.split("\n")[0]);
    const values = () => P().evaluate(() => Array.from(document.querySelectorAll("[id='grid#9'] input")).map((e) => (e as HTMLInputElement).value));

    // ZP's whole title is "Price", which the page does not say.
    await grid([["ZQ", "Quantity"], ["ZN", "Net price"], ["ZP"]]);
    const why = `"Price" is only a part of a column title in ${G} (ZN=Net price), and the titles of columns out of view are not known (ZP). Give "col" as the id of the one meant`;
    expect(await refusal(double("Price"))).toContain(why);
    expect(await inPage<string | undefined>("window.opened")).toBeUndefined();
    expect(await refusal(actRaw(S(), { do: "set", id: "cntlRESULT/shell", row: 0, col: "Price", value: "5" }))).toContain(why);
    expect(await values()).toEqual(["v0", "v1", "v2"]);
    expect(await double("Net price")).toBe("grid double row 0 column Net price");
    expect(await inPage<string>("window.opened")).toBe("ZN");
    expect(await actRaw(S(), { do: "set", id: "cntlRESULT/shell", row: 0, col: "ZP", value: "5" })).toContain("set row 0 column ZP");
    expect(await values()).toEqual(["v0", "v1", "5"]);

    await grid([["ZS", "Street 5"], ["ZN", "Net price"]]);
    expect(await refusal(double("5"))).toBe(`no column 5 in ${G}: its columns are ZS=Street 5, ZN=Net price`);
    expect(await inPage<string | undefined>("window.opened")).toBeUndefined();

    // Titles that are numbers: the title while it is drawn, else the place, which the answer names.
    await grid([["ZM", "Material"], ["D1", "1"], ["D2", "2"]]);
    await double("1");
    expect(await inPage<string>("window.opened")).toBe("D1");
    await grid([["ZM", "Material"], ["D0"], ["D1"]]);
    expect(await double("1")).toBe("grid double row 0 column 1 (D0)");
    expect(await actRaw(S(), { do: "set", id: "cntlRESULT/shell", row: 0, col: "1", value: "7" })).toContain("set row 0 column 1 (D0) of");
    expect(await actRaw(S(), { do: "grid", id: "cntlRESULT/shell", col: "0", how: "select" })).toStartWith("grid selected column 0 (ZM)");
  });

  test("a grid column the page holds no cell of is refused with the way to it, by id and by number: no other cell is opened or typed into", async () => {
    await open();
    const G = "wnd[0]/usr/cntlRESULT/shell";
    /** Four columns, of which the page holds these: the header (h) and the cell (c), which takes input. */
    const grid = async (held: Record<string, string>) => {
      await P().evaluate(({ G, held }) => {
        const g = document.getElementById("grid#9") as HTMLElement;
        const ids = ["ZA", "ZQ", "ZN", "ZP"];
        g.setAttribute("lsdata", `{29:{ColumnIDs:[${ids.map((x) => `'${x}'`).join(",")}],ModalNo:0,SID:'${G}',Type:'GuiGridView'}}`);
        g.removeAttribute("data-ls");
        g.removeAttribute("data-ls-src");
        const th = ids.map((x, i) => (held[x]?.includes("h") ? `<th lsmatrixrowindex="0" lsmatrixcolindex="${i + 1}" lsdata="{17:{ModalNo:0,SID:'${G}/col${x}',Type:'GuiTableColumn'}}">Title ${x}</th>` : "")).join("");
        const td = ids.map((x, i) => (held[x]?.includes("c") ? `<td lsmatrixrowindex="1" lsmatrixcolindex="${i + 1}" onclick="window.opened='${x}'" ondblclick="window.opened='${x}'"><input value="${x}" style="width:40px"></td>` : "")).join("");
        g.innerHTML = `<thead><tr>${th}</tr></thead><tbody><tr>${td}</tr></tbody>`;
        (window as unknown as { opened?: string | undefined }).opened = undefined;
      }, { G, held });
    };
    const untouched = async () => {
      expect(await inPage<string | undefined>("window.opened")).toBeUndefined();
      expect(await P().evaluate(() => Array.from(document.querySelectorAll("[id='grid#9'] input")).every((e) => (e as HTMLInputElement).value === e.getAttribute("value")))).toBe(true);
    };
    const out = (col: string, to: string) => `column ${col} of ${G} is out of view: {"do":"scroll","id":"${G}","to":"${to}"} until the view lists it, then repeat this action`;

    await grid({ ZQ: "hc", ZN: "hc" });
    for (const [col, said] of [["ZP", out("ZP", "right")], ["3", out("3 (ZP)", "right")], ["ZA", out("ZA", "left")], ["0", out("0 (ZA)", "left")]] as const) {
      for (const how of ["double", "cell", "context", "select"]) expect(await refusal(actRaw(S(), { do: "grid", id: "cntlRESULT/shell", row: 0, col, how }))).toBe(said);
      expect(await refusal(actRaw(S(), { do: "set", id: "cntlRESULT/shell", row: 0, col, value: "5" }))).toBe(said);
      await untouched();
    }
    // ZA is a fixed column, always drawn: what is hidden beside it is to the left.
    await grid({ ZA: "hc", ZP: "hc" });
    expect(await refusal(actRaw(S(), { do: "grid", id: "cntlRESULT/shell", row: 0, col: "ZQ" }))).toBe(out("ZQ", "left"));
    // Its header is on the page, the row's cell is not.
    await grid({ ZQ: "hc", ZN: "hc", ZP: "h" });
    expect(await refusal(actRaw(S(), { do: "grid", id: "cntlRESULT/shell", row: 0, col: "ZP" }))).toBe(`row 0 has no cell in column ZP of ${G} on this page: nothing was done`);
    await untouched();
    // Scrolled to, it is taken; without a column, the row's first filled cell is.
    await grid({ ZN: "hc", ZP: "hc" });
    expect(await actRaw(S(), { do: "set", id: "cntlRESULT/shell", row: 0, col: "ZP", value: "5" })).toContain("set row 0 column ZP of");
    expect(await P().evaluate(() => Array.from(document.querySelectorAll("[id='grid#9'] input")).map((e) => (e as HTMLInputElement).value))).toEqual(["ZN", "5"]);
    expect(await actRaw(S(), { do: "grid", id: "cntlRESULT/shell", row: 0 })).toContain("grid double row 0");
  });

  test("a tree node is clicked on its text, not on the empty element before it, and the view marks it", async () => {
    await open();
    // Every click that reaches the tree, and whether the browser made it (a click of the mouse) or a script did.
    await P().evaluate(() =>
      document.getElementById("tree#5")?.addEventListener(
        "click",
        (e) => {
          const w = window as unknown as { clicks?: string[] };
          w.clicks = (w.clicks ?? []).concat(`${e.isTrusted ? "mouse" : "script"} on ${(e.target as HTMLElement).textContent || "the empty element"}`);
        },
        true,
      ),
    );
    expect(await act({ do: "tree", id: "cntlIMAGE/shell", node: "F00003", how: "select" })).toBe("tree select F00003");
    // The click on the element without a size waited 5 s, then a script's click went to that element. One click of
    // the mouse, on the node's text, is the click that did not wait (a bound on the time fails on a loaded machine).
    expect(await inPage<string[]>("window.clicks")).toEqual(["mouse on Default Workbook"]);
    expect(await inPage<string>("window.node")).toBe("F00003");
    const full = await fullView();
    expect(full).toContain("    Default Workbook (selected)  {node F00003}");
    expect(full).toContain("  [-] Favorites  {node Favo}");
  });

  test("a wrong dropdown key is answered with the entries as the list writes them", async () => {
    await open();
    expect(await refusal(actRaw(S(), { do: "combo", id: "cmbRMMG1-MBRSH", key: "ZZ" }))).toBe('no entry "ZZ" in wnd[0]/usr/cmbRMMG1-MBRSH: give an entry\'s key exactly ("" for the blank entry, which clears the field). Its entries (key:text): M:Mechanical Engineering, 03:Bottleneck Material');
  });

  test("a double-click on a popup's list line that only gave it the cursor is made once more, after its late request", async () => {
    await open({ realListWait: true });
    expect(await act({ do: "dblclick", id: "wnd[1]/usr/lbl[4,5]" })).toBe("double-clicked wnd[1]/usr/lbl[4,5] (twice: the first double-click only gave the list the cursor)");
    expect(await inPage<string[]>("window.posted")).toEqual(["action/1", "action/1"]);
    expect(await inPage<string>("document.getElementById('P1').style.display")).toBe("none");
  });

  test("a double-click that changed the popup is not made again", async () => {
    await open({ realListWait: true });
    expect(await act({ do: "dblclick", id: "wnd[1]/usr/lbl[4,6]" })).toBe("double-clicked wnd[1]/usr/lbl[4,6]");
    expect(await inPage<string[]>("window.posted")).toEqual(["action/1"]);
    expect(await fullView()).toContain("wnd[1]/usr/lbl[4,7]  label  marked");
  });

  test("the restrictions of a value help: closed, opened by select, then its fields are read and typed into", async () => {
    await open();
    expect(await fullView()).toContain('wnd[1]/shell/critcol  tab  Restrictions  (closed: "select" opens it and shows its fields)');
    expect((await fullView()).some((l) => l.includes("crit1800"))).toBe(false);
    expect(await act({ do: "select", id: "critcol" })).toBe("selected wnd[1]/shell/critcol");
    const full = await fullView();
    expect(full).toContain("wnd[1]/shell/critcol  tab  Restrictions (selected)");
    expect(full).toContain('wnd[1]/shell/critcol/crit1800  field  Material Group = ""  (edit)');
    expect(await act({ do: "set", id: "crit1800", value: "001*" })).toBe("set wnd[1]/shell/critcol/crit1800");
    expect(await fullView()).toContain('wnd[1]/shell/critcol/crit1800  field  Material Group = "001*"  (edit)');
  });

  test("a calendar shows the date it holds as a field, and set types the date into it", async () => {
    await open();
    const cal = "wnd[1]/usr/cntlCONTAINER/shellcont/shell";
    expect(await fullView()).toContain(`${cal}  field  Date = "16.11.2026"  (edit)  calendar (dd.MM.yyyy): "set" the date here, then Continue copies it to the field`);
    expect(await act({ do: "set", id: cal, value: "24.12.2026" })).toBe(`set ${cal}`);
    expect(await inPage<string>("document.getElementById('cnt3_if').value")).toBe("24.12.2026");
    expect((await fullView()).find((l) => l.startsWith(cal))).toContain('Date = "24.12.2026"');
  });
});
