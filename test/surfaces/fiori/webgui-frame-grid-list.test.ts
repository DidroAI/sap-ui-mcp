/**
 * A Web GUI app inside the launchpad (SAP-196): an ALV grid and a classic list in the frame, read and acted on through
 * the Fiori driver as on a Web GUI tab (rows by number, grid and select on a line), and the guard on the frame's
 * toolbars both ways under SAP_WRITE=off. In Chrome (SAP_TEST_CHROME); the pages are made up in Web GUI's markup.
 */
import { describe, expect } from "bun:test";
import type { Browser, BrowserContext, Frame, Page } from "playwright-core";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { fastWebGuiFrame, sharedChrome } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const off = policyFromEnv({ SAP_WRITE: "off" });
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const SEL = "urBorderBox lsSTCellHeight100 urSTSCOuterDiv urSTRowSelSecIcon urST4LbSelIcon";
const UNSEL = "urBorderBox lsSTCellHeight100 urSTSCOuterDiv urSTRowUnSelIcon urST4LbUnselIcon";

/** The system toolbar (Back, Save) and the screen's status, as Web GUI draws them. */
const head = (title: string, tcode: string, dynpro: string) => `
<div id="cuaheader" lsdata="{1:'${title.replace(/ /g, "\\x20")}'}">${title}</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Back (F3)" lsdata="{0:'Back',19:'F3',28:${sid("wnd[0]/tbar[0]/btn[3]", "GuiButton")}}" onclick="window.pressed=(window.pressed||[]).concat('Back')">Back</div>
<div title="Save (Ctrl+S)" lsdata="{0:'Save',19:'Ctrl+S',28:${sid("wnd[0]/tbar[0]/btn[11]", "GuiButton")}}" onclick="window.pressed=(window.pressed||[]).concat('Save')">Save</div>
<div id="msgarea"><span ct="TV">XYZ (100)</span></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'${tcode}'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'${dynpro}'}"></div>`;

const G = "wnd[0]/usr/cntlGRID/shellcont/shell";
const th = (c: number, id: string, title: string) => `<th lsmatrixrowindex="0" lsmatrixcolindex="${c}" lsdata="{7:'${title}',17:${sid(`${G}/col${id}`, "GuiTableColumn")}}">${title}</th>`;
const td = (r: number, c: number, text: string) => `<td lsmatrixrowindex="${r}" lsmatrixcolindex="${c}" lsdata="{7:${sid(`${G}/[1]/rowcol/row[${r}]/cell[${c - 1}]`, "GuiGridViewCell")}}" ondblclick="window.dbl=(window.dbl||[]).concat('${r},${c}')">${text}</td>`;
const sc = (r: number) => `<td subct="SC" lsmatrixrowindex="${r}" lsmatrixcolindex="0" class="urSTSC" onclick="toggleRow(this)"><div class="${UNSEL}">&nbsp;</div></td>`;
const tbtn = (code: string, text: string) =>
  `<div ct="B" title="${text}" lsdata="{4:'${text}',28:${sid(`${G}/tbar/btn${code}`, "GuiButton")}}" onclick="window.pressed=(window.pressed||[]).concat('${code}')">${text}</div>`;
const orders = ["4500000010", "4500000011", "4500000012", "4500000013"];

/** A list of purchase orders in an ALV grid: its own toolbar (Details, Filter, Export, the app's Post), four rows that can be selected. */
const GRID_SCREEN = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>${head("Purchase Orders", "ZPO_LIST", "ZPO_LIST/0100")}
<table id="grid#9" ct="STCS" lsdata="{10:'MULTI',29:{ColumnIDs:['EBELN','LIFNR','NETWR'],${sid(G, "GuiGridView").slice(1)}}" style="width:700px">
  <thead><tr><th colspan="4"><div ct="T" lsdata="{10:${sid(`${G}/tbar`, "GuiControlToolBar")}}">${tbtn("&DETAIL", "Details")}${tbtn("&MB_FILTER", "Filter")}${tbtn("&MB_EXPORT", "Export")}${tbtn("POST", "Post")}</div></th></tr>
  <tr><th></th>${th(1, "EBELN", "Purchasing Doc.")}${th(2, "LIFNR", "Supplier")}${th(3, "NETWR", "Net Value")}</tr></thead>
  <tbody>${orders.map((o, i) => `<tr>${sc(i + 1)}${td(i + 1, 1, o)}${td(i + 1, 2, `S-${i}`)}${td(i + 1, 3, `${(i + 1) * 100},00`)}</tr>`).join("")}</tbody>
</table>
<script>
  function toggleRow(td) {
    var div = td.firstElementChild;
    div.className = /UnSel/.test(div.className) ? '${SEL}' : '${UNSEL}';
  }
</script>
</body></html>`;

const cell = (c: number, r: number, text: string) => `<div ct="ALT" lsdata="{2:${sid(`wnd[0]/usr/lbl[${c},${r}]`, "ABAPLISTTEXT")}}">${text}</div>`;

/**
 * A classic list of 201 lines that shows three below its title line, with Web GUI's scrollbar object (a stand-in: it
 * redraws the lines and its own lsdata), and the application toolbar's Choose (F2) and Post.
 */
const LIST_SCREEN = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>${head("Open Items", "ZLIST", "ZLIST/0120")}
<div title="Choose (F2)" lsdata="{0:'Choose',19:'F2',28:${sid("wnd[0]/tbar[1]/btn[2]", "GuiButton")}}" onclick="window.pressed=(window.pressed||[]).concat('Choose')">Choose</div>
<div title="Post (Shift+F1)" lsdata="{0:'Post',19:'Shift+F1',28:${sid("wnd[0]/tbar[1]/btn[13]", "GuiButton")}}" onclick="window.pressed=(window.pressed||[]).concat('Post')">Post</div>
<table id="userarealist0" ct="AL" lsdata="{4:201,5:1,6:3,10:${sid("wnd[0]/usr", "ABAPLIST")}}"><tbody id="LINES"></tbody></table>
<div id="userarealist0-scrollV" ct="SCB" style="width:16px;height:60px" lsdata="{0:1,1:199,2:1,3:3,6:'userarealist0',8:'ROW',10:201}">&nbsp;</div>
<script>
  function draw(first) {
    var rows = '<tr><td>' + ${JSON.stringify(cell(3, 0, "Item") + cell(12, 0, "Amount"))} + '</td></tr>';
    for (var i = 0; i < 3; i++) {
      var n = first + i;
      rows += '<tr><td><span ct="ALC" class="lsCheckBox" lsdata="{2:{ModalNo:0,SID:\\'wnd[0]/usr/chk[1,' + (i + 1) + ']\\',Type:\\'ABAPLISTCHECKBOX\\'}}">&nbsp;</span>'
        + '<div ct="ALT" lsdata="{2:{ModalNo:0,SID:\\'wnd[0]/usr/lbl[3,' + (i + 1) + ']\\',Type:\\'ABAPLISTTEXT\\'}}">I' + n + '</div>'
        + '<div ct="ALT" lsdata="{2:{ModalNo:0,SID:\\'wnd[0]/usr/lbl[12,' + (i + 1) + ']\\',Type:\\'ABAPLISTTEXT\\'}}">' + (n * 10) + ',00</div></td></tr>';
    }
    document.getElementById('LINES').innerHTML = rows;
    document.getElementById('userarealist0-scrollV').setAttribute('lsdata', "{0:" + (first + 1) + ",1:199,2:1,3:3,6:'userarealist0',8:'ROW',10:201}");
  }
  function UCF_Scrollbar() { this.pos = 1; }
  UCF_Scrollbar.prototype.onmouseup = function () {};
  UCF_Scrollbar.prototype.iGetFirstVisibleItem = function () { return this.pos; };
  UCF_Scrollbar.prototype.iGetMaxScrollTo = function () { return 199; };
  UCF_Scrollbar.prototype.scrollToPosition = function (n) { this.pos = n; draw(n - 1); };
  var bar = new UCF_Scrollbar();
  document.getElementById('userarealist0-scrollV').addEventListener('mouseup', function (e) { bar.onmouseup(e); });
  document.addEventListener('click', function (e) { var t = e.target.closest('[ct=ALT]'); if (t) window.clicked = t.innerText; });
  draw(0);
</script>
</body></html>`;

/** A launchpad tab whose app is the Web GUI screen `screen`, in its iframe; the Fiori driver on it. */
async function launchpad(browser: Browser, screen: string): Promise<{ context: BrowserContext; page: Page; inner: Frame; d: FioriDriver }> {
  const context = await browser.newContext({ viewport: { width: 1200, height: 1400 } });
  const page = await context.newPage();
  await page.route("**/*", (r) =>
    r.fulfill({
      contentType: "text/html",
      body: new URL(r.request().url()).pathname.startsWith("/sap/bc/gui/sap/its/webgui") ? screen : `<!doctype html><html><body><iframe src="/sap/bc/gui/sap/its/webgui" style="width:1100px;height:1200px"></iframe></body></html>`,
    }),
  );
  await page.goto("http://sap.test/sap/bc/ui2/flp");
  const inner = page.frames().find((f) => f.url().includes("/its/webgui")) as Frame;
  await inner.waitForSelector("#cuaheader");
  fastWebGuiFrame(inner);
  const d = new FioriDriver({ id: "T1", title: "Launchpad", url: page.url(), page } as never, { id: "chrome:T1", surface: "fiori", where: "Chrome tab 1" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  return { context, page, inner, d };
}

/** Each test has a launchpad tab of its own, in a browser context of its own: the tests of a describe run at once. */
const ownLaunchpad = (screen: string) =>
  concurrentTests(
    async () => launchpad(await sharedChrome(), screen),
    (s) => s.context.close().catch(() => {}),
  );

describe.skipIf(!exe)("Fiori: an ALV grid in a Web GUI app inside the launchpad", () => {
  const { test, current } = ownLaunchpad(GRID_SCREEN);
  /** Does the action run under SAP_WRITE=off, as the Fiori driver judges it? */
  const runsOff = async (raw: Record<string, unknown>) => {
    const a = normalizeAction(raw);
    return decide(off, a, await current().d.assess(a)).run;
  };
  const pressed = () => current().inner.evaluate(() => (window as unknown as { pressed?: string[] }).pressed ?? []);

  test("read: the grid in the frame's part of the view, with its toolbar and rows", async () => {
    const { d } = current();
    const view = (await d.look({ compact: false })).split("\n");
    expect(view.some((l) => l.startsWith("WEBGUI FRAME (SAP GUI for HTML inside the launchpad"))).toBe(true);
    expect(view.some((l) => l.startsWith(`${G}  grid  4 rows`) && l.includes("columns: EBELN=Purchasing Doc. | LIFNR=Supplier | NETWR=Net Value"))).toBe(true);
    expect(view).toContain(`${G}/tbar/btnPOST  button  Post`);
    expect(view).toContain("  row 2: 4500000012 | S-2 | 300,00");
  }, 30_000);

  test("rows by number, by the grid's id: those rows only", async () => {
    const { d } = current();
    const out = (await d.look({ compact: true, id: "cntlGRID/shellcont/shell", rows: { from: 1, to: 2 } })).split("\n");
    expect(out.some((l) => /^ {2}row 1: 4500000011/.test(l))).toBe(true);
    expect(out.some((l) => /^ {2}row 2: 4500000012/.test(l))).toBe(true);
    expect(out.some((l) => /^ {2}row [03]:/.test(l))).toBe(false);
    const cols = await d.look({ compact: true, id: "cntlGRID/shellcont/shell", rows: { from: 0, to: 0 }, cols: ["Supplier"] });
    expect(cols).toContain("S-0");
    expect(cols).not.toContain("4500000010");
  }, 30_000);

  test("act: grid select on a row and a double-click on a cell run with writes off, in the frame", async () => {
    const { inner, d } = current();
    expect(await runsOff({ do: "grid", id: G, row: 1, how: "select" })).toBe(true);
    expect(await d.act(normalizeAction({ do: "grid", id: G, row: 1, how: "select" }))).toStartWith(`selected row 1 of ${G}`);
    expect((await d.look({ compact: false })).split("\n")).toContain("  row 1 (selected): 4500000011 | S-1 | 200,00");
    expect(await runsOff({ do: "grid", id: G, row: 2, col: "EBELN", how: "double" })).toBe(true);
    await d.act(normalizeAction({ do: "grid", id: G, row: 2, col: "EBELN", how: "double" }));
    expect(await inner.evaluate(() => (window as unknown as { dbl?: string[] }).dbl)).toEqual(["3,1"]);
  }, 30_000);

  test("guard: the grid's Details, Filter and Export run with writes off; its Post and the system toolbar's Save do not", async () => {
    const { d } = current();
    for (const code of ["&DETAIL", "&MB_FILTER", "&MB_EXPORT"]) expect([code, await runsOff({ do: "press", id: `${G}/tbar/btn${code}` })]).toEqual([code, true]);
    await d.act(normalizeAction({ do: "press", id: `${G}/tbar/btn&DETAIL` }));
    expect(await runsOff({ do: "press", id: `${G}/tbar/btnPOST` })).toBe(false);
    expect(await runsOff({ do: "press", id: "wnd[0]/tbar[0]/btn[11]" })).toBe(false);
    expect(await runsOff({ do: "key", key: "Ctrl+S" })).toBe(false);
    expect(await pressed()).toEqual(["&DETAIL"]);
  }, 30_000);
});

describe.skipIf(!exe)("Fiori: a classic list in a Web GUI app inside the launchpad", () => {
  const { test, current } = ownLaunchpad(LIST_SCREEN);
  const runsOff = async (raw: Record<string, unknown>) => {
    const a = normalizeAction(raw);
    return decide(off, a, await current().d.assess(a)).run;
  };

  test("read: the list in the frame's part of the view, one line per row", async () => {
    const { d } = current();
    const view = (await d.look({ compact: true })).split("\n");
    const at = view.findIndex((l) => l.startsWith("usr  list  201 rows"));
    expect(at).toBeGreaterThan(0);
    expect(view.slice(at + 1, at + 5)).toEqual(["  title 0: Item {3} | Amount {12}", "  row 0: [ ] | I0 | 0,00", "  row 1: [ ] | I1 | 10,00", "  row 2: [ ] | I2 | 20,00"]);
  }, 30_000);

  test("rows by number past the screen, by the list's id: scrolled to, read, and scrolled back", async () => {
    const { d } = current();
    const out = (await d.look({ compact: true, id: "usr", rows: { from: 40, to: 42 } })).split("\n");
    expect(out).toContain("  row 40: [ ] {1} | I40 {3} | 400,00 {12}");
    expect(out).toContain("  row 42: [ ] {1} | I42 {3} | 420,00 {12}");
    expect(out.some((l) => /^ {2}row 43/.test(l))).toBe(false);
    expect((await d.look({ compact: true })).split("\n")).toContain("  row 0: [ ] | I0 | 0,00");
  }, 30_000);

  test("act: select on a line by its number in the list, scrolled to; it runs with writes off", async () => {
    const { inner, d } = current();
    expect(await runsOff({ do: "select", id: "usr", row: 60 })).toBe(true);
    expect(await d.act(normalizeAction({ do: "select", id: "usr", row: 60 }))).toStartWith("cursor on wnd[0]/usr/lbl[3,1] (row 60 of the list");
    expect(await inner.evaluate(() => (window as unknown as { clicked?: string }).clicked)).toBe("I60");
    await d.act(normalizeAction({ do: "scroll", id: "usr", to: "first" }));
  }, 30_000);

  test("guard: Choose (F2) runs with writes off; the application toolbar's Post and the system toolbar's Save do not", async () => {
    const { inner } = current();
    expect(await runsOff({ do: "press", id: "wnd[0]/tbar[1]/btn[2]" })).toBe(true);
    expect(await runsOff({ do: "key", key: "F2" })).toBe(true);
    expect(await runsOff({ do: "press", id: "wnd[0]/tbar[1]/btn[13]" })).toBe(false);
    expect(await runsOff({ do: "key", key: "Shift+F1" })).toBe(false);
    expect(await runsOff({ do: "press", id: "wnd[0]/tbar[0]/btn[11]" })).toBe(false);
    expect(await inner.evaluate(() => (window as unknown as { pressed?: string[] }).pressed ?? [])).toEqual([]);
  }, 30_000);
});
