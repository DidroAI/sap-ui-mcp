/**
 * A Web GUI table control SAP does not scroll, because the status bar shows
 * an error (bench MD-01, Web GUI ECC, 2026-12-06: XD01's Taxes table stood
 * at rows 6 to 11 under "Check tax classification"; "scroll to 0", "first"
 * and "prev" answered "already there: rows 6 to 11", and "rows 0-5" said
 * they "hold nothing", though they held countries). A scroll SAP did not
 * make is said so, with the reason; rows not read are not called empty.
 * A synthetic table of 13 rows that shows 6. Needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/webgui/table-held.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { webguiActInFrame, webguiSessionOf } from "../../src/webgui/index.js";
import { view } from "../../src/webgui/reader.js";
import { fastWebGuiFrame, openTestPage } from "../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const T = "wnd[0]/usr/tblZTAXES";
const COUNTRIES = ["AR", "CN", "DE", "ES", "FR", "GB", "IT", "JP", "NL", "PL", "SE", "US", "ZA"];

const PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body style="margin:0">
<div id="cuaheader" lsdata="{1:'Create\\x20customer'}">Create customer</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<table id="tbl1" ct="STCS" lsdata="{10:'NONE',29:{ColumnIds:['ZKNVI-ALAND','ZKNVI-TAXKD'],${sid(T, "GuiTableControl").slice(1)}}" style="width:600px">
  <thead><tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid(`${T}/colZKNVI-ALAND`, "GuiTableColumn")}}">Country</th>
      <th lsmatrixrowindex="0" lsmatrixcolindex="2" lsdata="{17:${sid(`${T}/colZKNVI-TAXKD`, "GuiTableColumn")}}">Tax classification</th></tr></thead>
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
      rows += '<tr><td><span class="lsField lsField--table lsField--readonly"><input readonly value="' + countries[n] + '" lsdata="{0:\\'FREETEXT\\',20:' + sid('${T}/ctxtZKNVI-ALAND[0,' + i + ']', 'GuiCTextField') + '}"></span></td>'
        + '<td><span class="lsField lsField--table"><input value="1" lsdata="{0:\\'FREETEXT\\',20:' + sid('${T}/ctxtZKNVI-TAXKD[1,' + i + ']', 'GuiCTextField') + '}"></span></td></tr>';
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

describe.skipIf(!exe)("Web GUI table control SAP keeps in place under an error, in a browser", () => {
  let context: BrowserContext;
  let p: Page;
  beforeAll(async () => {
    ({ context, page: p } = await openTestPage({ viewport: { width: 1000, height: 700 } }));
    fastWebGuiFrame(p.mainFrame());
    await p.setContent(PAGE);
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
