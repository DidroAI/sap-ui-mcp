/**
 * Classic lists (ABAP lists) in Web GUI: read page by page and numbered, scrolled, acted on by line, and their
 * input fields. The pure part reads lists rebuilt from the Haiku benchmark of 2026-11-23 (test/fixtures/lists.ts);
 * the browser part runs on synthetic pages in Web GUI's markup (no SAP data: the pages are made up) and needs a
 * Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webgui/lists.test.ts
 *
 * Without SAP_TEST_CHROME the browser tests are skipped.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { compact } from "../../../src/view/compact.js";
import { decimalOf, numbersLine } from "../../../src/core/notation.js";
import { pageOf, readRows, titleRowsOf } from "../../../src/view/rows.js";
import type { Driver } from "../../../src/core/types.js";
import { aTypeName, isListInput, setRefusal } from "../../../src/surfaces/webgui/controls.js";
import { webguiActInFrame, webguiAssessInFrame, webguiLookInFrame, webguiSessionOf } from "../../../src/surfaces/webgui/index.js";
import { view } from "../../../src/surfaces/webgui/reader.js";
import { FBL5N, listSource, listView, ME2L } from "../../fixtures/lists.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";
import type { MarkedControl } from "../../../src/surfaces/webgui/page/control.js";

// Screen-reading bugs found by the Haiku benchmark of 2026-11-23 (its items 1, 3 and 5), each of which gave a
// silent wrong answer, on lists rebuilt from the runs' tool outputs (test/fixtures/lists.ts).
const rowLines = (out: string) => out.split("\n").filter((l) => /^ {2}row \d+/.test(l));
const numberOf = (l: string) => Number(/^ {2}row (\d+)/.exec(l)?.[1]);

describe("classic lists read page by page: every line once, title rows once, a true count", () => {
  // SAP GUI numbers a list's rows as the screen does with the list at its top (line 0 is row 5), Web GUI by line (SAP-143).
  for (const [name, f, at] of [
    ["SAP GUI", ME2L, 5],
    ["Web GUI", { ...ME2L, webgui: true }, 0],
  ] as const)
    test(`ME2L (P2P-05, ${name}): PO 4500001184 (lines 16 to 20) is read, the open quantity in pieces is 3090`, async () => {
      const out = await readRows(listSource(f), "usr", 0, 46 + at);
      const rows = rowLines(out);
      expect(rows.map(numberOf)).toEqual(Array.from({ length: 46 }, (_, i) => i + at));
      expect(rows[16]).toBe(`  row ${16 + at}: 4500001184 {1} | NB {12} | 17300002 {17} | Example Supplier 2 {28} | 001 {65} | 05/12/2021 {69}`);
      // The title rows once, as titles; never among the rows.
      expect(out.split("\n").filter((l) => l.includes("PO         Type Supplier"))).toEqual(["  title 1: PO         Type Supplier   Name                                 PGp Order Date {1}"]);
      // Every PO once.
      const pos = rows.map((l) => /: (45\d{8}) \{1\}/.exec(l)?.[1]).filter(Boolean);
      expect(pos).toEqual(["4500000028", "4500000613", "4500000614", "4500001184", "4500001264", "4500001265", "4500001385", "4500001456", "4500001762"]);
      const open = rows.filter((l) => l.includes("Still to be delivered") && l.includes("PC {45}")).reduce((n, l) => n + Number((/\| ([\d,]+) \{27\}/.exec(l)?.[1] ?? "0").replace(/,/g, "")), 0);
      expect(open).toBe(3090);
      expect(out.split("\n").at(-1)).toStartWith(at ? "  (rows 1 to 50 of 52; the control is now scrolled there." : "  (rows 0 to 45 of 47; the control is now scrolled there.");
    });

  test("ME2L: the last lines, read from the end of the list, keep their numbers", async () => {
    const out = await readRows(listSource(ME2L), "usr", 50, 51);
    expect(rowLines(out)).toEqual(["  row 50: Still to be invoiced {6} | 99 {27} | EA {45} | 9,900.00 {48} | USD {65} | 99.00 {70} | % {78}"]);
    expect(out.split("\n").at(-1)).toStartWith("  (rows 50 to 50 of 52;");
  });

  test("FBL5N (REP-06, ECC SAP GUI): 34 items, the customer header once, rows 17 to 72 of 73 (56 lines below 17 title rows)", async () => {
    const out = await readRows(listSource(FBL5N), "usr", 0, 80);
    const rows = rowLines(out);
    const items = rows.filter((l) => l.includes("EUR {72} | "));
    expect(items.length).toBe(34);
    expect(items.map(numberOf)).toEqual(Array.from({ length: 34 }, (_, i) => i + 17));
    expect(new Set(items.map((l) => /\| (\d+) \{78\}$/.exec(l)?.[1])).size).toBe(34);
    // The header block of the customer: titles, once.
    expect(out.split("\n").filter((l) => l.includes("Example Trading Ltd"))).toEqual(["  title 2: Name {0} | Example Trading Ltd {26}"]);
    expect(rows.some((l) => l.includes("2004 {26}"))).toBe(false);
    expect(Math.max(...rows.map(numberOf))).toBe(72);
    expect(rows.find((l) => l.includes("***"))).toStartWith("  row 72: ");
    expect(out.split("\n").at(-1)).toStartWith('  (rows 1 to 72 of 73; the control is now scrolled there. Rows are numbered as the screen shows them with the list at its top (rows 0 to 16 are its title rows): the view and "row" in actions take these numbers. The list is scrolled 43 lines down now: a cell id counts rows on the screen');
  });

  test("the title rows are measured on two pages one line apart, also when SAP GUI's page size is one off", () => {
    const a = pageOf(listView(FBL5N, 0, 0));
    const b = pageOf(listView(FBL5N, 1, 1));
    // One page alone guesses from the page size: 17 with it right, 18 with it one off.
    expect([a.titleRows, b.titleRows]).toEqual([17, 18]);
    for (const hint of [0, 16, 17, 18, 30]) expect(titleRowsOf([a, b], hint)).toBe(17);
    expect(titleRowsOf([pageOf(listView(ME2L, 0)), pageOf(listView(ME2L, 1))], 0)).toBe(5);
    expect(titleRowsOf([a], 17)).toBeUndefined();
  });
});

describe("rows have one number, the one rows= and actions take; the list's line says how a cell id counts", () => {
  test("Web GUI ME2L, first page: lines 0 to 15 on screen rows 5 to 20, so the next range starts at 16", () => {
    const lines = compact(listView({ ...ME2L, webgui: true }, 0)).split("\n");
    const head = lines.find((l) => l.startsWith("usr  list  ")) ?? "";
    expect(head).toContain('rows numbered in the whole list below its 5 title rows: "rows" and "row" in actions take these numbers');
    expect(head).toContain("row N is usr/lbl[col,N+5] now");
    expect(lines).toContain("  title 1: PO         Type Supplier   Name                                 PGp Order Date {1}");
    expect(lines.filter((l) => l.startsWith("  row ")).at(-1)).toBe("  row 15: Still to be invoiced {6} | 910 {27} | PC {45} | 2,730.00 {48} | USD {65} | 100.00 {70} | % {78}");
  });
  test("SAP GUI says no title rows: its rows keep the numbers the screen gives them at the top, which rows= takes too (SAP-143)", () => {
    const head = compact(listView(FBL5N, 0)).split("\n").find((l) => l.startsWith("usr  list  ")) ?? "";
    expect(head).toStartWith('usr  list  56 lines below its title rows (visible 13; all rows in one read: sap_look {"id":"usr","rows":"0-84"})');
    expect(head).toContain('rows numbered as the screen shows them with the list at its top: "rows", "row" in actions and cell ids take these numbers');
  });
});

describe("the user's number notation, once, under the header", () => {
  test("NUMBERS for a decimal comma (FBL5N, ECC) and a decimal point (ME2L, S/4)", () => {
    const fbl5n = compact(listView(FBL5N, 0)).split("\n");
    expect(fbl5n[1]).toBe('NUMBERS 1.234,56  (decimal comma: "1.000" is one thousand, "1,000" is one, "312,000" is 312)');
    expect(fbl5n.filter((l) => l.startsWith("NUMBERS ")).length).toBe(1);
    expect(compact(listView(ME2L, 0)).split("\n")[1]).toBe('NUMBERS 1,234.56  (decimal point: "1,000" is one thousand, "1.000" is one)');
  });
  test("list cells are values: their column in braces is not part of the number", () => {
    expect(decimalOf("  row 17: [ ] {1} | RV {11} | 130.005,98 {53} | EUR {72}")).toEqual({ sign: ",", example: "130.005,98" });
  });
  test("a screen without an amount says nothing, unless the surface knows the user's setting", () => {
    // MB51 (INV-06): quantities "1-" and "1.000" alone do not tell the notation.
    const mb51 = ["TRANSACTION MB51  PROGRAM SAPLSLVC_FULLSCREEN  SCREEN 500", 'WINDOW wnd[0]  "Material Document List"', "cntlGRID1/shell  grid  2 rows; columns: BWART=MvT | ERFMG=Qty in unit of entry", "  row 0: 601 | 1-", "  row 1: 561 | 1.000"].join("\n");
    expect(compact(mb51)).not.toContain("NUMBERS");
    expect(compact(mb51, { decimal: "," }).split("\n")[1]).toBe(numbersLine(","));
    expect(compact(listView(FBL5N, 0), { numbers: false })).not.toContain("NUMBERS");
  });
  test("a grouping by spaces is shown as such", () => {
    expect(numbersLine(",", "1 250,00")).toStartWith("NUMBERS 1 234,56  (decimal comma");
  });
});

// The Web GUI reader on long lists, dropdowns and handles, on a synthetic page that uses Web GUI's markup: a
// classic list with its scrollbar, a dropdown with its list box, two controls that share a last id segment.
const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string, modal = 0) => `{ModalNo:${modal},SID:'${id}',Type:'${type}'}`;
const cell = (c: number, r: number, text: string) => `<div ct="ALT" lsdata="{2:${sid(`wnd[0]/usr/lbl[${c},${r}]`, "ABAPLISTTEXT")}}">${text}</div>`;

/**
 * A list of 201 lines that shows three at a time below one title line. The
 * scrollbar object is a stand-in for Web GUI's: like the real one it is not
 * reachable by id, handles the mouseup of its element, and moves the list
 * with scrollToPosition (here: it redraws the lines and its own lsdata).
 */
const PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Synthetic\\x20list'}">Synthetic list</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Back (F3)" lsdata="{0:'Back',19:'F3',28:${sid("wnd[0]/tbar[0]/btn[3]", "GuiButton")}}">Back</div>
<div title="Choose (F2)" lsdata="{0:'Choose',19:'F2',28:${sid("wnd[0]/tbar[1]/btn[2]", "GuiButton")}}">Choose</div>
<label id="L1" lsdata="{1:'C1',3:'Delivery\\x20block',19:${sid("wnd[0]/usr/lblZHDR-BLOCK", "GuiLabel")}}">Delivery block</label>
<input id="C1" value="Credit limit" lsdata="{2:'C1_LB',3:'01',4:'Credit\\x20limit',20:${sid("wnd[0]/usr/cmbZHDR-BLOCK", "GuiComboBox")}}">
<div id="C1_LB" style="display:none"><div ct="LIB_I" data-itemkey="" lsdata="{4:'No\\x20block'}"></div><div ct="LIB_I" data-itemkey="01" lsdata="{4:'Credit\\x20limit'}"></div><div ct="LIB_I" data-itemkey="02" lsdata="{4:'Political\\x20reasons'}"></div></div>
<textarea id="E1" lsdata="{0:'x',20:${sid("wnd[0]/usr/cntlNOTE_A/shellcont/shell", "GuiTextEdit")}}">first note</textarea>
<textarea id="E2" lsdata="{0:'x',20:${sid("wnd[0]/usr/cntlNOTE_B/shellcont/shell", "GuiTextEdit")}}">second note</textarea>
<table id="userarealist0" ct="AL" lsdata="{4:201,5:1,6:3,10:${sid("wnd[0]/usr", "ABAPLIST")}}"><tbody id="LINES"></tbody></table>
<div id="userarealist0-scrollV" ct="SCB" style="width:16px;height:60px" lsdata="{0:1,1:199,2:1,3:3,6:'userarealist0',8:'ROW',10:201}">&nbsp;</div>
<div id="msgarea"><span ct="TV">XYZ (100)</span></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_SYSTEM" lsdata="{0:'abc',1:'System',13:'XYZ\\x20(100)'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZT16'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'ZLIST/0120'}"></div>
<script>
  function draw(first) {
    var rows = '<tr><td>${cell(3, 0, "Type").replace(/'/g, "\\'")}${cell(9, 0, "Name").replace(/'/g, "\\'")}</td></tr>';
    for (var i = 0; i < 3; i++) {
      var n = first + i;
      rows += '<tr><td><span ct="ALC" class="lsCheckBox' + (n === 1 ? ' lsCheckBox--checked' : '') + '" lsdata="{2:{ModalNo:0,SID:\\'wnd[0]/usr/chk[1,' + (i + 1) + ']\\',Type:\\'ABAPLISTCHECKBOX\\'}}">&nbsp;</span>'
        + '<div ct="ALT" lsdata="{2:{ModalNo:0,SID:\\'wnd[0]/usr/lbl[3,' + (i + 1) + ']\\',Type:\\'ABAPLISTTEXT\\'}}">T' + n + '</div>'
        + '<div ct="ALT" lsdata="{2:{ModalNo:0,SID:\\'wnd[0]/usr/lbl[9,' + (i + 1) + ']\\',Type:\\'ABAPLISTTEXT\\'}}">Name ' + n + '</div></td></tr>';
    }
    document.getElementById('LINES').innerHTML = rows;
    document.getElementById('userarealist0-scrollV').setAttribute('lsdata', "{0:" + (first + 1) + ",1:199,2:1,3:3,6:'userarealist0',8:'ROW',10:201}");
  }
  function UCF_Scrollbar() { this.pos = 1; }
  UCF_Scrollbar.prototype.onmouseup = function () {};
  UCF_Scrollbar.prototype.iGetFirstVisibleItem = function () { return this.pos; };
  UCF_Scrollbar.prototype.iGetMaxScrollTo = function () { return 199; };
  UCF_Scrollbar.prototype.scrollToPosition = function (n) { this.pos = n; window.scrolls = (window.scrolls || []).concat(n); draw(n - 1); };
  var bar = new UCF_Scrollbar();
  document.getElementById('userarealist0-scrollV').addEventListener('mouseup', function (e) { bar.onmouseup(e); });
  draw(0);
</script>
</body></html>`;

/** What an action was refused with; "" when it ran. (bun's `expect(p).rejects` makes a browser call take a second: not used here.) */
const refusal = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => "",
    (e: unknown) => (e as Error).message,
  );

describe.skipIf(!exe)("Web GUI reader: lists, dropdowns and handles, in a browser", () => {
  let context: BrowserContext;
  let page: Page;
  const compactView = async () => ((await webguiLookInFrame(page.mainFrame(), true)) ?? "").split("\n");
  const fullView = async () => ((await webguiLookInFrame(page.mainFrame(), false)) ?? "").split("\n");
  const look: Driver["look"] = (options) => view(webguiSessionOf(page.mainFrame()), options);
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    fastWebGuiFrame(page.mainFrame());
    await page.setContent(PAGE);
  });
  afterAll(async () => {
    await context?.close();
  });

  test("a classic list is read: a line for the list, then each cell by column and row", async () => {
    const full = await fullView();
    expect(full).toContain("wnd[0]/usr  list  201 rows (visible 3, below 1 title rows; scroll for the others)");
    expect(full).toContain("wnd[0]/usr/lbl[3,0]  label  Type");
    expect(full).toContain("wnd[0]/usr/chk[1,2]  checkbox  [x] ");
    expect(full).toContain("wnd[0]/usr/lbl[9,3]  label  Name 2");
  });

  test("the compact view writes it as one line per row of the list, and shortens the button ids", async () => {
    const c = await compactView();
    // The standard toolbar on one line; an application toolbar button keeps its own.
    expect(c).toContain("tbar[0]  toolbar  Back {btn[3]} (F3)");
    expect(c).toContain("btn[2]  button  Choose (F2)");
    const at = c.findIndex((l) => l.startsWith("usr  list  "));
    expect(c.slice(at, at + 5)).toEqual([
      'usr  list  201 rows (visible 3, below 1 title rows; read them from row 0, 200 at a time: sap_look {"id":"usr","rows":"0-199"})  (rows numbered in the whole list below its 1 title row: "rows" and "row" in actions take these numbers, e.g. {"do":"dblclick","id":"usr","row":N,"col":<col>}; a cell id counts rows on the screen: row N is usr/lbl[col,N+1] now, col in braces; rows without braces have their cells in columns 1,3,9; a checkbox is chk[col,...])',
      "  title 0: Type {3} | Name {9}",
      "  row 0: [ ] | T0 | Name 0",
      "  row 1: [x] | T1 | Name 1",
      "  row 2: [ ] | T2 | Name 2",
    ]);
  });

  test("scroll moves the list through its scrollbar object and says where it is", async () => {
    const f = page.mainFrame();
    expect((await webguiAssessInFrame(f, { do: "scroll", id: "usr", to: 50 })).risk).toBe("read");
    expect(await webguiActInFrame(f, { do: "scroll", id: "usr", to: 50 })).toBe("moved wnd[0]/usr to rows 50 to 52 of 201");
    expect(await page.evaluate(() => (window as unknown as { scrolls: number[] }).scrolls)).toEqual([51]);
    const c = await compactView();
    expect(c).toContain("  row 50: [ ] | T50 | Name 50");
    expect(c.find((l) => l.startsWith("usr  list  "))).toContain('201 rows (visible 3, first 50, below 1 title rows; read them from row 0, 200 at a time: sap_look {"id":"usr","rows":"0-199"})');
    expect(await webguiActInFrame(f, { do: "scroll", id: "usr", to: "next" })).toBe("moved wnd[0]/usr to rows 53 to 55 of 201");
    expect(await webguiActInFrame(f, { do: "scroll", id: "usr", to: "last" })).toBe("moved wnd[0]/usr to rows 198 to 200 of 201 (the end)");
    expect(await webguiActInFrame(f, { do: "scroll", id: "usr", to: "next" })).toBe("wnd[0]/usr is already there: rows 198 to 200 of 201 (the end)");
    // Without an id: the one control of the screen that scrolls.
    expect(await webguiActInFrame(f, { do: "scroll", to: "first" })).toBe("moved wnd[0]/usr to rows 0 to 2 of 201");
  });

  test("a range of rows is read by scrolling; title rows stay apart", async () => {
    const out = (await look({ compact: true, id: "usr", rows: { from: 10, to: 16 } })).split("\n");
    expect(out.slice(2)).toEqual([
      "usr  list  201 rows (visible 3, below 1 title rows; scroll for the others)  (cell ids: usr/lbl[col,row], col in braces; a checkbox is chk[col,row])",
      '  (The screen showed rows up to 2: rows 3 to 9 are not in this read ("rows":"3-9" reads them).)',
      "  title 0: Type {3} | Name {9}",
      "  row 10: [ ] {1} | T10 {3} | Name 10 {9}",
      "  row 11: [ ] {1} | T11 {3} | Name 11 {9}",
      "  row 12: [ ] {1} | T12 {3} | Name 12 {9}",
      "  row 13: [ ] {1} | T13 {3} | Name 13 {9}",
      "  row 14: [ ] {1} | T14 {3} | Name 14 {9}",
      "  row 15: [ ] {1} | T15 {3} | Name 15 {9}",
      "  row 16: [ ] {1} | T16 {3} | Name 16 {9}",
      // The list is back where the screen had it (it was left at row 14).
      '  (rows 10 to 16 of 201; the list is scrolled back to line 0, as it was. Rows are numbered in the whole list (line 0 is the first line below 1 title row): "rows" and "row" in actions take these numbers. A cell id counts rows on the screen: row 0 is lbl[col,1] now, col in braces.)',
    ]);
    await webguiActInFrame(page.mainFrame(), { do: "scroll", id: "usr", to: "first" });
  });

  test("an action on a list line takes its number in the list: the list is scrolled to it, the cell is acted on", async () => {
    const f = page.mainFrame();
    await webguiActInFrame(f, { do: "scroll", id: "usr", to: "first" });
    await page.evaluate(() => {
      document.addEventListener("dblclick", (e) => {
        const ls = (e.target as Element).closest("[lsdata]")?.getAttribute("lsdata") ?? "";
        (window as unknown as { dbl: string[] }).dbl = [...((window as unknown as { dbl?: string[] }).dbl ?? []), `${/SID:'([^']*)'/.exec(ls)?.[1]} ${(e.target as HTMLElement).innerText}`];
      });
    });
    const dbl = () => page.evaluate(() => (window as unknown as { dbl?: string[] }).dbl ?? []);
    // On the screen: row 1 is screen row 2.
    expect(await webguiActInFrame(f, { do: "dblclick", id: "usr", row: 1, col: "9" })).toStartWith("double-clicked wnd[0]/usr/lbl[9,2] (row 1 of the list)");
    // Off the screen: scrolled to, then the line's first text (no col).
    expect(await webguiActInFrame(f, { do: "dblclick", id: "usr", row: 60 })).toStartWith("double-clicked wnd[0]/usr/lbl[3,1] (row 60 of the list) (scrolled to it)");
    expect(await dbl()).toEqual(["wnd[0]/usr/lbl[9,2] Name 1", "wnd[0]/usr/lbl[3,1] T60"]);
    await webguiActInFrame(f, { do: "scroll", id: "usr", to: "first" });
  });

  test("select and check on a list line by its number are judged as that line, not as the list; focus takes the row", async () => {
    const f = page.mainFrame();
    await webguiActInFrame(f, { do: "scroll", id: "usr", to: "first" });
    expect((await webguiAssessInFrame(f, { do: "select", id: "usr", row: 1 })).risk).toBe("navigate");
    expect((await webguiAssessInFrame(f, { do: "check", id: "usr", row: 2, col: "1", value: true })).risk).toBe("navigate");
    expect((await webguiAssessInFrame(f, { do: "focus", id: "usr", row: 2, col: "9" })).risk).toBe("read");
    // Without a row the list itself is pressed: what that does is unknown.
    expect((await webguiAssessInFrame(f, { do: "press", id: "usr" })).risk).toBe("commit");
    // A list checkbox ticks in the page, as in Web GUI.
    await page.evaluate(() =>
      document.addEventListener("click", (e) => (e.target as Element).closest(".lsCheckBox")?.classList.toggle("lsCheckBox--checked")),
    );
    expect(await webguiActInFrame(f, { do: "check", id: "usr", row: 2, value: true })).toContain("(row 2 of the list)");
    expect(await webguiActInFrame(f, { do: "focus", id: "usr", row: 0, col: "9" })).toContain("wnd[0]/usr/lbl[9,1] (row 0 of the list)");
    // select clicks the line, which gives SAP the cursor (F2 then chooses it).
    await page.evaluate(() => document.addEventListener("click", (e) => ((window as unknown as { clicked?: string }).clicked = (e.target as HTMLElement).innerText)));
    expect(await webguiActInFrame(f, { do: "select", id: "usr", row: 1, col: "9" })).toStartWith("cursor on wnd[0]/usr/lbl[9,2] (row 1 of the list: Choose (F2)");
    expect(await page.evaluate(() => (window as unknown as { clicked?: string }).clicked)).toBe("Name 1");
    // A row on a control without rows is refused, not dropped.
    expect(await refusal(webguiActInFrame(f, { do: "focus", id: "cmbZHDR-BLOCK", row: 3 }))).toContain('"row" and "col" take effect only on a list, table or grid');
  });

  test("a dropdown shows its entry and its few entries; its entries come on request and nothing is chosen", async () => {
    const f = page.mainFrame();
    expect(await fullView()).toContain('wnd[0]/usr/cmbZHDR-BLOCK  dropdown  Delivery block = "01" Credit limit  (edit)  3 options: :No block, 01:Credit limit, 02:Political reasons');
    expect(await compactView()).toContain('cmbZHDR-BLOCK  dropdown  Delivery block = "01" Credit limit  (edit)  3 options: :No block, 01:Credit limit, 02:Political reasons');
    expect((await webguiAssessInFrame(f, { do: "combo", id: "cmbZHDR-BLOCK" })).risk).toBe("read");
    expect(await webguiActInFrame(f, { do: "combo", id: "cmbZHDR-BLOCK" })).toBe("wnd[0]/usr/cmbZHDR-BLOCK has 3 entries: :No block, 01:Credit limit, 02:Political reasons");
    expect(await page.locator("#C1").inputValue()).toBe("Credit limit");
    expect((await look({ compact: true, id: "cmbZHDR-BLOCK" })).split("\n").at(-1)).toBe('cmbZHDR-BLOCK  dropdown  Delivery block = "01" Credit limit  (edit)  3 options: :No block, 01:Credit limit, 02:Political reasons');
  });

  test("two controls that share their last segment get handles, and every action resolves them", async () => {
    const f = page.mainFrame();
    const c = await compactView();
    expect(c).toContain('cntlNOTE_A/shell  text-editor  "first note"');
    expect(c).toContain('cntlNOTE_B/shell  text-editor  "second note"');
    expect(await webguiActInFrame(f, { do: "set", id: "cntlNOTE_B/shell", value: "changed" })).toBe("set wnd[0]/usr/cntlNOTE_B/shellcont/shell");
    expect(await page.locator("#E2").inputValue()).toBe("changed");
    expect(await page.locator("#E1").inputValue()).toBe("first note");
  });

  test("an id that names several controls is refused with the list of them; nothing is typed", async () => {
    const f = page.mainFrame();
    const message = '"shell" names 2 controls on this screen: cntlNOTE_A/shell, cntlNOTE_B/shell. Use one of these ids.';
    expect(await refusal(webguiActInFrame(f, { do: "set", id: "shell", value: "wrong" }))).toContain(message);
    expect(await refusal(webguiAssessInFrame(f, { do: "press", id: "shell" }))).toContain(message);
    expect(await page.locator("#E1").inputValue()).toBe("first note");
  });

  test("an id of another screen is refused, not matched to something near", async () => {
    const f = page.mainFrame();
    expect(await refusal(webguiActInFrame(f, { do: "set", id: "ctxtZOLD-FIELD", value: "1" }))).toContain('No control "ctxtZOLD-FIELD" on this screen.');
    expect(await refusal(webguiActInFrame(f, { do: "grid", id: "cntlOLD_GRID/shell", row: 0, col: "A" }))).toContain("no tree or grid named cntlOLD_GRID/shell on this screen");
    expect(await refusal(webguiActInFrame(f, { do: "scroll", id: "cntlOLD_GRID/shell", to: 5 }))).toContain("no grid, table, tree or list named cntlOLD_GRID/shell");
  });

  test("one control alone, by its handle", async () => {
    expect((await look({ compact: true, id: "cntlNOTE_A/shell" })).split("\n").slice(2)).toEqual(['cntlNOTE_A/shell  text-editor  "first note"']);
    expect(await refusal(look({ compact: true, id: "cntlNONE/shell" }))).toContain('No control "cntlNONE/shell" on this screen');
  });
});

// SAP-127: on Web GUI (S/4HANA), "rows" and "scroll" on a classic list that fits on the screen failed with "the
// scrollbar of wnd[0]/usr could not be read" (VKM1 "SD Documents", MI24, release checks 0.7.2 and 0.7.4: most of
// O2C-04's failed calls). SAP draws a scrollbar there that counts nothing (no key 10: the reader says "all rows
// shown"). Now the list reads what is shown; a scrollbar that counts rows but cannot be read says what to do
// instead, and "rows" reads the rows on show. A synthetic page in Web GUI's markup: no SAP data.
const line = (r: number, cells: [number, string][]) => `<tr><td>${cells.map(([c, t]) => cell(c, r, t)).join("")}</td></tr>`;

/** A blocked-documents list: a heading at row 1 and four documents at rows 3 to 6, with the scrollbar `bar` draws. */
const page = (bar: string) => `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Blocked\\x20documents'}">Blocked documents</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Back (F3)" lsdata="{0:'Back',19:'F3',28:${sid("wnd[0]/tbar[0]/btn[3]", "GuiButton")}}">Back</div>
<table id="userarealist0" ct="AL" lsdata="{4:7,5:1,10:${sid("wnd[0]/usr", "ABAPLIST")}}"><tbody>
${line(1, [[16, "Document"], [41, "SOrg."], [55, "Cred. Acct"]])}
${line(3, [[16, "9001"], [41, "1000"], [55, "50000001"]])}
${line(4, [[16, "9002"], [41, "1000"], [55, "50000001"]])}
${line(5, [[16, "9003"], [41, "2000"], [55, "50000001"]])}
${line(6, [[16, "9004"], [41, "2000"], [55, "50000001"]])}
</tbody></table>
${bar}
<div id="msgarea"><span ct="TV">XYZ (100)</span></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_SYSTEM" lsdata="{0:'abc',1:'System',13:'XYZ\\x20(100)'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZBLK'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'SAPMSSY0/0120'}"></div>
</body></html>`;

/** The scrollbar SAP draws on a list that fits: it names its list and counts nothing. */
const IDLE_BAR = `<div id="userarealist0-scrollV" ct="SCB" style="width:16px;height:60px" lsdata="{6:'userarealist0',8:'ROW'}">&nbsp;</div>`;
/** A scrollbar that counts 40 rows but says neither where it is nor its page, and has no object to ask. */
const MUTE_BAR = `<div id="userarealist0-scrollV" ct="SCB" style="width:16px;height:60px" lsdata="{6:'userarealist0',8:'ROW',10:40}">&nbsp;</div>`;

const ROWS = ["  row 1: Document | SOrg. | Cred. Acct", "  row 3: 9001 | 1000 | 50000001", "  row 4: 9002 | 1000 | 50000001", "  row 5: 9003 | 2000 | 50000001", "  row 6: 9004 | 2000 | 50000001"];
const rowsOf = (out: string) => out.split("\n").filter((l) => l.startsWith("  row ")).map((l) => l.replace(/ \{\d+\}/g, ""));

describe.skipIf(!exe)("SAP-127: Web GUI rows and scroll on a classic list with a scrollbar that cannot be read", () => {
  let context: BrowserContext;
  let tab: Page;
  const look: Driver["look"] = (options) => view(webguiSessionOf(tab.mainFrame()), options);
  beforeAll(async () => {
    ({ context, page: tab } = await openTestPage());
    fastWebGuiFrame(tab.mainFrame());
  });
  afterAll(async () => {
    await context?.close();
  });

  test("a list that fits, with a scrollbar that counts nothing: rows reads what is shown, numbered as the view numbers it", async () => {
    await tab.setContent(page(IDLE_BAR));
    const whole = (await webguiLookInFrame(tab.mainFrame(), true)) ?? "";
    expect(whole).toContain("usr  list  all rows shown");
    expect(rowsOf(whole)).toEqual(ROWS);
    const all = await look({ compact: true, id: "usr", rows: { from: 0, to: 200 } });
    expect(rowsOf(all)).toEqual(ROWS);
    // Nothing scrolled: the read says no word of a scroll.
    expect(all.split("\n").at(-1)).toStartWith("  (rows 1 to 6 of 7. ");
    // The batch's "rows":"0-0" after F8: no error, row 0 is the list's blank first line.
    const first = await look({ compact: true, id: "usr", rows: { from: 0, to: 0 } });
    expect(first).not.toContain("could not be read");
    expect(first.split("\n").at(-1)).toStartWith("  (no rows 0 to 0");
    const cols = await look({ compact: true, id: "usr", rows: { from: 0, to: 200 }, cols: ["Document", "Cred. Acct"] });
    expect(cols).not.toContain("could not be read");
    expect(cols).toContain("9004");
    expect(await webguiActInFrame(tab.mainFrame(), { do: "scroll", id: "usr", to: "last" })).toBe("all rows of wnd[0]/usr are drawn and in the view: nothing to scroll");
  });

  test("a scrollbar that counts rows but cannot be read: rows reads the rows on show and says so; scroll says what to do instead", async () => {
    await tab.setContent(page(MUTE_BAR));
    const out = await look({ compact: true, id: "usr", rows: { from: 0, to: 200 } });
    expect(rowsOf(out)).toEqual(ROWS);
    expect(out).toContain("(not scrolled: the scrollbar of usr could not be read; only the rows on show were read)");
    expect(out).not.toContain("now scrolled there");
    const err = await webguiActInFrame(tab.mainFrame(), { do: "scroll", id: "usr", to: "last" }).then(
      () => "",
      (e: unknown) => (e as Error).message,
    );
    expect(err).toBe('The scrollbar of wnd[0]/usr could not be read, so wnd[0]/usr was not scrolled. sap_look with id "wnd[0]/usr" (no "rows") shows its rows on the screen now.');
  });
});

// An input field of a classic list (FORMAT INPUT: the target line of SE63's translation editor, GitHub #138). Web
// GUI draws it as an <input ct="ALT">; ECC types it ABAPLISTTEXT in its lsdata, S/4HANA 2025 gives only its id.
// The reader shows it as a field, and "set" types into it as into one.
//
// On a fresh screen Ctrl+A in such a field selects nothing and Delete takes one character away (live, SE63 on
// S/4HANA, 2026-12-11): the page's script stands in for that, so a set that empties the field as an ordinary
// field leaves the old text behind. Values made up, no SAP data.
const control = (c: Partial<MarkedControl>): MarkedControl => ({
  sid: "wnd[0]/usr/txt[0,4]",
  type: "ABAPLISTTEXT",
  modal: 0,
  checked: false,
  readonly: false,
  tag: "INPUT",
  inputType: "text",
  overflow: "",
  dom: "",
  drawnAsText: false,
  disabled: false,
  face: "",
  ...c,
});

describe("setRefusal: an input field of a classic list", () => {
  test("an <input> or <textarea> of a list takes set", () => {
    expect(setRefusal(control({}))).toBeUndefined();
    expect(setRefusal(control({ tag: "TEXTAREA" }))).toBeUndefined();
    expect(isListInput(control({}))).toBe(true);
  });
  test("a list text drawn as text (a div or span) is refused, with the type named in plain words", () => {
    for (const tag of ["DIV", "SPAN"]) {
      const r = setRefusal(control({ sid: "wnd[0]/usr/lbl[0,4]", tag }));
      expect(r).toBe('wnd[0]/usr/lbl[0,4] is a list text, not a field: "set" types into fields only. Use "press" for a button, "select" for a tab or a menu entry.');
      expect(isListInput(control({ tag }))).toBe(false);
    }
  });
  test("a password input of a list is still refused", () => {
    expect(setRefusal(control({ inputType: "password" }))).toContain("this server never types a password");
  });
  test("other list cells are not fields; names take the right article", () => {
    expect(setRefusal(control({ type: "ABAPLISTCHECKBOX", tag: "INPUT" }))).toContain("is a list checkbox, not a field");
    expect(setRefusal(control({ type: "ABAPLISTIMAGE", tag: "DIV" }))).toContain("is a list icon, not a field");
    expect(aTypeName("GuiTab")).toBe("a tab");
    expect(aTypeName("GuiOKCodeField")).toBe("an okcode field");
    expect(aTypeName("ABAPLIST")).toBe("a list");
  });
});

/** An lsdata attribute value as S/4HANA 2025 writes it: JSON, quotes escaped for HTML. */
const ls = (o: unknown) => JSON.stringify(o).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const OLD = "Texte de la traduction";
/** The list: a label on line 4 and the input after it, typed (ECC) or not (S/4HANA 2025). */
const inputList = (typed: boolean) => {
  const cell = (id: string) => (typed ? `{2:{ModalNo:0,SID:'${id}',Type:'ABAPLISTTEXT'}}` : ls({ "2": { SID: id } }));
  return `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Synthetic\\x20translation'}">Synthetic translation</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:{ModalNo:0,SID:'wnd[0]/tbar[0]/okcd',Type:'GuiOKCodeField'}}">
<table id="userarealist0" ct="AL" lsdata="{4:5,5:0,6:5,10:{ModalNo:0,SID:'wnd[0]/usr',Type:'ABAPLIST'}}"><tr><td>
  <div ct="ALT" lsdata="${cell("wnd[0]/usr/lbl[0,2]")}">Source</div>
  <div ct="ALT" lsdata="${cell("wnd[0]/usr/lbl[10,2]")}">Translation text</div>
  <div ct="ALT" lsdata="${cell("wnd[0]/usr/lbl[0,4]")}">Target</div>
  <input id="IN" ct="ALT" value="${OLD}" lsdata="${cell("wnd[0]/usr/txt[10,4]")}">
  <div ct="ALT" lsdata="${cell("wnd[0]/usr/lbl[0,5]")}">Empty</div>
  <input id="EMPTY" ct="ALT" value="" lsdata="${cell("wnd[0]/usr/txt[10,5]")}">
  <div ct="ALT" lsdata="${cell("wnd[0]/usr/lbl[0,6]")}">Fixed</div>
  <input id="RO" ct="ALT" value="Fixe" readonly lsdata="${cell("wnd[0]/usr/txt[10,6]")}">
</td></tr></table>
<script>
  // As Web GUI's list input on a fresh screen: the first Ctrl+A selects nothing, and Delete takes one character.
  var first = true;
  document.getElementById('IN').addEventListener('keydown', function (e) {
    if (first && (e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) { e.preventDefault(); first = false; this.setSelectionRange(0, 0); }
  });
</script>
</body></html>`;
};

for (const [name, typed] of [
  ["ECC: typed ABAPLISTTEXT", true],
  ["S/4HANA 2025: no Type, ct=ALT only", false],
] as const) {
  describe.skipIf(!exe)(`Web GUI: set on an input field of a classic list (${name})`, () => {
    let context: BrowserContext;
    let p: Page;
    beforeAll(async () => {
      ({ context, page: p } = await openTestPage());
      fastWebGuiFrame(p.mainFrame());
      await p.setContent(inputList(typed));
    });
    afterAll(async () => {
      await context?.close();
    });

    test("the view shows it as a field, and the compact view names its id", async () => {
      expect(await webguiLookInFrame(p.mainFrame(), false)).toContain(`wnd[0]/usr/txt[10,4]  field   = "${OLD}"  (edit)`);
      const compact = (await webguiLookInFrame(p.mainFrame(), true)) ?? "";
      expect(compact).toContain(`row 4: Target | "${OLD}" {txt[10,4]}`);
      expect(compact).toMatch(/row 6: Fixed \| "Fixe"$/m);
      expect(compact).toContain("a cell that takes input has its id in braces");
    });
    test("set leaves exactly the value typed, though Ctrl+A selects nothing there", async () => {
      const answer = await webguiActInFrame(p.mainFrame(), { do: "set", id: "wnd[0]/usr/txt[10,4]", value: "Test" });
      expect(answer).toStartWith("set wnd[0]/usr/txt[10,4]");
      expect(answer).not.toContain("holds");
      expect(await p.locator("#IN").inputValue()).toBe("Test");
    });
    test("an empty list input takes set; a read-only one is refused as read-only", async () => {
      await webguiActInFrame(p.mainFrame(), { do: "set", id: "wnd[0]/usr/txt[10,5]", value: "Neu" });
      expect(await p.locator("#EMPTY").inputValue()).toBe("Neu");
      const r = await webguiActInFrame(p.mainFrame(), { do: "set", id: "wnd[0]/usr/txt[10,6]", value: "x" }).then(
        () => "",
        (e: unknown) => (e as Error).message,
      );
      expect(r).toContain("is read-only");
      expect(await p.locator("#RO").inputValue()).toBe("Fixe");
    });
    test("a label of the list is still refused", async () => {
      const r = await webguiActInFrame(p.mainFrame(), { do: "set", id: "wnd[0]/usr/lbl[0,4]", value: "x" }).then(
        () => "",
        (e: unknown) => (e as Error).message,
      );
      expect(r).toContain("is a list text, not a field");
    });
  });
}
