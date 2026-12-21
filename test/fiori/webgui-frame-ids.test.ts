/**
 * A Web GUI app inside the launchpad, read by id (bench 2026-12-07: 16 "No control ... inside the launchpad"
 * answers on P2P-01, O2C-01, O2C-07, O2C-08). sap_look with an id, rows and cols goes to the Web GUI reader of
 * the frame, as in a Web GUI tab; an id neither the launchpad nor the frame has is refused with the frame's
 * closest ids. In Chrome (SAP_TEST_CHROME); the pages are made up.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { FioriDriver } from "../../src/fiori/driver.js";
import { fastWebGuiFrame, sharedChrome } from "../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const off = policyFromEnv({ SAP_WRITE: "off" });
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const T = "wnd[0]/usr/tblZVIEWS";

/** A Web GUI screen with a table control of 30 rows, 5 drawn, and a stand-in for its scrollbar object. */
const WEBGUI = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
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
  window.first = 0;
  function sid(id, type) { return "{ModalNo:0,SID:'" + id + "',Type:'" + type + "'}"; }
  function draw(first) {
    window.first = first;
    var rows = '';
    for (var i = 0; i < 5; i++) {
      var n = first + i;
      rows += '<tr><td subct="SC" lsmatrixrowindex="' + (i + 1) + '" lsmatrixcolindex="0" class="urSTSC"><div class="urBorderBox urSTSCOuterDiv urSTRowUnSelIcon urST4LbUnselIcon">&nbsp;</div></td>'
        + '<td><span class="lsField lsField--table lsField--readonly"><input readonly value="View ' + n + '" lsdata="{0:\\'FREETEXT\\',20:' + sid('${T}/txtMSICHTAUSW-DYTXT[0,' + i + ']', 'GuiTextField') + '}"></span></td>'
        + '<td><span class="lsField lsField--table"><input value="M-' + n + '" lsdata="{0:\\'FREETEXT\\',20:' + sid('${T}/ctxtZX-MAT[1,' + i + ']', 'GuiCTextField') + '}"></span></td></tr>';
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
  // Enter is a step: one POST to SAP.
  window.posted = [];
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    window.posted.push('vkey/0');
    fetch(location.pathname + '/post', { method: 'POST', body: JSON.stringify([{ post: 'vkey/0/ses[0]' }]) });
  });
</script>
</body></html>`;

describe.skipIf(!exe)("Fiori: a Web GUI app inside the launchpad, read by id", () => {
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let d: FioriDriver;
  beforeAll(async () => {
    browser = await sharedChrome();
    context = await browser.newContext({ viewport: { width: 1200, height: 1400 } });
    page = await context.newPage();
    await page.route("**/*", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: new URL(r.request().url()).pathname.startsWith("/sap/bc/gui/sap/its/webgui") ? WEBGUI : `<!doctype html><html><body><iframe src="/sap/bc/gui/sap/its/webgui" style="width:1100px;height:1200px"></iframe></body></html>`,
      }),
    );
    await page.goto("http://sap.test/sap/bc/ui2/flp");
    const inner = page.frames().find((f) => f.url().includes("/its/webgui"));
    await inner?.waitForSelector("#ROWS tr");
    if (inner) fastWebGuiFrame(inner);
    d = new FioriDriver({ id: "T1", title: "Launchpad", url: page.url(), page } as never, { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  });
  afterAll(async () => {
    await context?.close().catch(() => {});
  });

  test("a table control of the frame, by its short id: its rows, scrolled to", async () => {
    const out = (await d.look({ compact: true, id: "tblZVIEWS", rows: { from: 10, to: 12 } })).split("\n");
    expect(out.some((l) => /^ {2}row 10: View=View 10/.test(l))).toBe(true);
    expect(out.some((l) => /^ {2}row 12: View=View 12/.test(l))).toBe(true);
    expect(out.some((l) => /^ {2}row 13/.test(l))).toBe(false);
    expect(out.join("\n")).not.toContain("No control");
  }, 30_000);

  test("a table control of the frame, whole, and with columns", async () => {
    expect(await d.look({ compact: true, id: "tblZVIEWS" })).toContain("tblZVIEWS  table");
    const cols = await d.look({ compact: true, id: "tblZVIEWS", rows: { from: 0, to: 1 }, cols: ["Material"] });
    expect(cols).toContain("Material=M-0");
    expect(cols).not.toContain("View=View 0");
  }, 30_000);

  test("an id neither the launchpad nor the frame has: refused with the frame's closest ids", async () => {
    const e = await d.look({ compact: true, id: "tblZVIEW" }).then(
      () => "",
      (x: Error) => x.message,
    );
    expect(e).toStartWith('No control "tblZVIEW" on this screen (closest: tblZVIEWS');
  }, 30_000);

  test("a scroll by id goes to the frame and is a read under SAP_WRITE=off", async () => {
    const action = normalizeAction({ do: "scroll", id: "tblZVIEWS", to: 5 });
    const a = await d.assess(action);
    expect(decide(off, action, a).run).toBe(true);
    expect(await d.act(action)).toContain("rows 5 to 9 of 30");
  }, 30_000);

  test("the frame's last act stayed in the page, or reached SAP: said by the driver as the frame's session knows it (SAP-144)", async () => {
    await d.act(normalizeAction({ do: "key", key: "Tab" }));
    expect(d.stayedInPage()).toBe(true);
    const inner = page.frames().find((f) => f.url().includes("/its/webgui"));
    await d.act(normalizeAction({ do: "key", key: "Enter" }));
    expect(await inner?.evaluate(() => (window as unknown as { posted: string[] }).posted)).toEqual(["vkey/0"]);
    expect(d.stayedInPage()).toBe(false);
  }, 30_000);
});
