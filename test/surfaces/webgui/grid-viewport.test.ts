/**
 * What part of a Web GUI grid is in view, on synthetic grids. Needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webgui/grid-viewport.test.ts
 *
 * A grid with no scrollbar of its own, half below the bottom of the page
 * (bench FIN-03, S/4HANA Web GUI, 2026-12-06: FD10N's balance grid of
 * 18 rows showed rows 0 to 13; the view's hint "rows 14-17 reads them" was
 * answered "no rows 14 to 17: the control has 18 rows", and "scroll" said
 * "nothing to scroll"). SAP drew every row: the page, not the grid, hides
 * the last ones. The reader reads every row in the grid's box. A synthetic
 * grid of 18 rows under a block that pushes it down.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { webguiActInFrame, webguiLookInFrame, webguiSessionOf } from "../../../src/surfaces/webgui/index.js";
import { gridColumns } from "../../../src/surfaces/webgui/observe.js";
import { view } from "../../../src/surfaces/webgui/reader.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const G = "wnd[0]/usr/cntlZBAL/shell";
const ROWS = 18;

const rowsHtml = (n: number) =>
  Array.from(
    { length: n },
    (_, i) => `<tr><td lsmatrixrowindex="${i + 1}" lsmatrixcolindex="1">${i === n - 1 ? "Total" : `P${i}`}</td><td lsmatrixrowindex="${i + 1}" lsmatrixcolindex="2">${(100 + i).toFixed(2)}</td></tr>`,
  ).join("\n");

const page = (n: number) => `<!doctype html><html lang="en"><head><title>Synthetic</title><style>td{height:30px}</style></head><body style="margin:0">
<div id="cuaheader" lsdata="{1:'Balance'}">Balance</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div style="height:120px">&nbsp;</div>
<table id="grid#3" ct="STCS" lsdata="{29:{ColumnIDs:['PERIOD','BAL'],${sid(G, "GuiGridView").slice(1)}}" style="width:600px">
  <thead><tr><th lsmatrixrowindex="0" lsmatrixcolindex="1" lsdata="{17:${sid(`${G}/colPERIOD`, "GuiTableColumn")}}">Period</th>
    <th lsmatrixrowindex="0" lsmatrixcolindex="2" lsdata="{17:${sid(`${G}/colBAL`, "GuiTableColumn")}}">Balance</th></tr></thead>
  <tbody>
${rowsHtml(n)}
  </tbody>
</table>
<div style="height:300px">&nbsp;</div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZBAL'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'ZBAL/0010'}"></div>
</body></html>`;

const rowsOf = (out: string): string[] => out.split("\n").filter((l) => /^ {2}row \d+:/.test(l));

describe.skipIf(!exe)("Web GUI grid with no scrollbar, half below the bottom of the page, in a browser", () => {
  let context: BrowserContext;
  let p: Page;
  beforeAll(async () => {
    // 460 px high: the grid starts at about 150 px, so rows past about 9 are below the page's view.
    ({ context, page: p } = await openTestPage({ viewport: { width: 1000, height: 460 } }));
    fastWebGuiFrame(p.mainFrame());
    await p.setContent(page(ROWS));
  });
  afterAll(async () => {
    await context?.close();
  });
  const frame = () => p.mainFrame();
  const session = () => webguiSessionOf(frame());

  test("the rows are below the page's view (the page as FIN-03 had it)", async () => {
    const below = await p.evaluate(() => document.querySelector("td[lsmatrixrowindex='18']")!.getBoundingClientRect().top >= innerHeight);
    expect(below).toBe(true);
  });

  test("the reader reads every row SAP drew, also those below the page's view", async () => {
    const rows = rowsOf((await webguiLookInFrame(frame(), true)) ?? "");
    expect(rows.length).toBe(ROWS);
    expect(rows.at(-1)).toBe("  row 17: Total | 117.00");
  });

  test("the view after Execute holds the whole grid: no hint to read the rest", async () => {
    const out = await view(session(), { compact: true });
    expect(rowsOf(out).length).toBe(ROWS);
    expect(out).not.toContain("more rows");
  });

  test('"rows 14-17" reads them, and says the end', async () => {
    const out = await view(session(), { compact: true, id: "cntlZBAL/shell", rows: { from: 14, to: 17 } });
    expect(out).not.toContain("no rows");
    expect(rowsOf(out)).toEqual(["  row 14: P14 | 114.00", "  row 15: P15 | 115.00", "  row 16: P16 | 116.00", "  row 17: Total | 117.00"]);
    expect(out).toContain("(rows 14 to 17 of 18 (the end);");
  });

  test("a range past the end names the rows there are, from 0", async () => {
    const out = await view(session(), { compact: true, id: "cntlZBAL/shell", rows: { from: 18, to: 30 } });
    expect(out).toContain("(no rows 18 to 30: the control has rows 0 to 17)");
  });

  test("scroll: nothing to scroll, and it says every row is in the view; the row asked for comes into the page", async () => {
    const answer = await webguiActInFrame(frame(), { do: "scroll", id: "cntlZBAL/shell", to: 17 });
    expect(answer).toStartWith(`all rows of ${G} are drawn (0 to 17) and in the view: nothing to scroll`);
    const inPage = await p.evaluate(() => document.querySelector("td[lsmatrixrowindex='18']")!.getBoundingClientRect().bottom <= innerHeight);
    expect(inPage).toBe(true);
  });
});

/**
 * More rows than the views' cap (120) and no scrollbar: the view shows the
 * first rows and names the read of the rest; that read gives them, and
 * scroll names the same read (it said "in the view" before).
 */
describe.skipIf(!exe)("Web GUI grid with no scrollbar and more rows than the view shows, in a browser", () => {
  const MANY = 130;
  let context: BrowserContext;
  let p: Page;
  beforeAll(async () => {
    ({ context, page: p } = await openTestPage({ viewport: { width: 1000, height: 460 } }));
    fastWebGuiFrame(p.mainFrame());
    await p.setContent(page(MANY));
  });
  afterAll(async () => {
    await context?.close();
  });
  const session = () => webguiSessionOf(p.mainFrame());

  test('the view\'s hint reads rows 120 to 129: "rows 120-129" gives them, and says the end', async () => {
    const v = await view(session(), { compact: true });
    expect(v).toContain(`"rows":"120-129"`);
    const out = await view(session(), { compact: true, id: "cntlZBAL/shell", rows: { from: 120, to: 129 } });
    expect(out).not.toContain("not read");
    expect(rowsOf(out)).toHaveLength(10);
    expect(rowsOf(out).at(-1)).toBe("  row 129: Total | 229.00");
    expect(out).toContain("(rows 120 to 129 of 130 (the end);");
  });

  test("scroll names the same read, not \"in the view\"", async () => {
    const answer = await webguiActInFrame(p.mainFrame(), { do: "scroll", id: "cntlZBAL/shell", to: 125 });
    expect(answer).not.toContain("in the view");
    expect(answer).toStartWith(`all rows of ${G} are drawn (0 to 129): nothing to scroll; sap_look {"id":"${G}","rows":"120-129"} reads the rest`);
  });
});

/**
 * A grid scrolled sideways: SAP draws a fixed key column and the columns
 * scrolled to, and a cell Web GUI sends names its column by place
 * (lsmatrixcolindex). The grid's line says the places of the columns it lists,
 * so that a person's double-click there is recorded on its own column
 * (SAP-177).
 */
const WIDE = "wnd[0]/usr/cntlZW/shell";

const grid = (cols: [number, string][]) => `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Wide'}">Wide</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<table id="grid#3" ct="STCS" lsdata="{29:{${sid(WIDE, "GuiGridView").slice(1)}}">
  <thead><tr>${cols.map(([c, n]) => `<th lsmatrixrowindex="0" lsmatrixcolindex="${c}" lsdata="{17:${sid(`${WIDE}/col${n}`, "GuiTableColumn")}}">${n}</th>`).join("")}</tr></thead>
  <tbody><tr>${cols.map(([c, n]) => `<td lsmatrixrowindex="1" lsmatrixcolindex="${c}">${n.toLowerCase()}</td>`).join("")}</tr></tbody>
</table>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZW'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'ZW/0100'}"></div>
</body></html>`;

describe.skipIf(!exe)("Web GUI grid scrolled sideways, in a browser", () => {
  const G = WIDE;
  let context: BrowserContext;
  let p: Page;
  beforeAll(async () => {
    ({ context, page: p } = await openTestPage({ viewport: { width: 1000, height: 600 } }));
    fastWebGuiFrame(p.mainFrame());
  });
  afterAll(async () => {
    await context?.close();
  });

  test("the first columns: the line lists them, no places", async () => {
    await p.setContent(grid([[1, "KEY"], [2, "B"], [3, "C"]]));
    const v = await view(webguiSessionOf(p.mainFrame()), { compact: false });
    expect(v).not.toContain("columns on screen");
    expect(gridColumns(v, G)).toEqual(["KEY", "B", "C"]);
  });

  test("a fixed key column, then columns 7 and 8: the line gives their places, the recorder reads them", async () => {
    await p.setContent(grid([[1, "KEY"], [7, "G"], [8, "H"]]));
    const v = await view(webguiSessionOf(p.mainFrame()), { compact: false });
    expect(v).toContain("; columns on screen: 0,6-7; columns: ");
    expect(gridColumns(v, G)?.[7]).toBe("H");
    expect(gridColumns(v, G)?.[0]).toBe("KEY");
  });
});
