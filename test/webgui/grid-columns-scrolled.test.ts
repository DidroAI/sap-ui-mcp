/**
 * A Web GUI grid scrolled sideways: SAP draws a fixed key column and the
 * columns scrolled to, and a cell Web GUI sends names its column by place
 * (lsmatrixcolindex). The grid's line says the places of the columns it lists,
 * so that a person's double-click there is recorded on its own column
 * (SAP-177). A synthetic grid. Needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/webgui/grid-columns-scrolled.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { webguiSessionOf } from "../../src/webgui/index.js";
import { view } from "../../src/webgui/reader.js";
import { gridColumns } from "../../src/webgui/observe.js";
import { fastWebGuiFrame, openTestPage } from "../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const G = "wnd[0]/usr/cntlZW/shell";

const grid = (cols: [number, string][]) => `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Wide'}">Wide</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<table id="grid#3" ct="STCS" lsdata="{29:{${sid(G, "GuiGridView").slice(1)}}">
  <thead><tr>${cols.map(([c, n]) => `<th lsmatrixrowindex="0" lsmatrixcolindex="${c}" lsdata="{17:${sid(`${G}/col${n}`, "GuiTableColumn")}}">${n}</th>`).join("")}</tr></thead>
  <tbody><tr>${cols.map(([c, n]) => `<td lsmatrixrowindex="1" lsmatrixcolindex="${c}">${n.toLowerCase()}</td>`).join("")}</tr></tbody>
</table>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZW'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'ZW/0100'}"></div>
</body></html>`;

describe.skipIf(!exe)("Web GUI grid scrolled sideways, in a browser", () => {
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
