/**
 * SAP-159 (field test 2026-12-16, 3 runs): `select` on a table control with no row selector (the IMG activity popup
 * SAPLDSYHTCODES, OBYC's TKEYS) failed with a good hint, but only after the call. The table's line says it up front:
 * no row selector, and how a row is chosen. Synthetic screens; the Web GUI part in a browser (SAP_TEST_CHROME).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { compact } from "../../src/core/compact.js";
import type { Control, Screen } from "../../src/sapgui/facts.js";
import { forAgent, fullView } from "../../src/sapgui/format.js";
import { webguiLookInFrame } from "../../src/webgui/index.js";
import { fastWebGuiFrame, openTestPage } from "../helpers/shared-chrome.js";

const TBL = "wnd[1]/usr/tblSAPLDSYHTCODES";
const HINT = "no row selector: choose a row by double-clicking one of its cells";

/** The IMG activity popup: a table of activities with a read-only "Performed" flag; `flag` editable or not. */
function activities(rowSelect: number | undefined, flagEditable = false): Screen {
  const names = ["Set Pricing Procedures", "Set Customer Pricing Procedures", "Set Document Pricing Procedures"];
  const cells: Control[] = [];
  names.forEach((n, r) => {
    cells.push({ id: `${TBL}/chkI_TSTCT-FLAG[0,${r}]`, type: "GuiCheckBox", name: "I_TSTCT-FLAG", text: "", selected: false, changeable: flagEditable });
    cells.push({ id: `${TBL}/txtI_TSTCT-TTEXT[1,${r}]`, type: "GuiTextField", name: "I_TSTCT-TTEXT", text: n, changeable: false });
  });
  return {
    transaction: "SPRO",
    program: "SAPLDSYH",
    screen: "0100",
    language: "EN",
    activeWindow: "wnd[1]",
    windows: [
      { id: "wnd[0]", title: "Display IMG", controls: [] },
      {
        id: "wnd[1]",
        title: "Select Activity:",
        controls: [
          { id: TBL, type: "GuiTableControl", name: "SAPLDSYHTCODES", rowCount: 3, visibleRowCount: 3, columns: ["Performed", "Name of Activity"], ...(rowSelect === undefined ? {} : { rowSelect }) },
          ...cells,
          { id: "wnd[1]/tbar[0]/btn[2]", type: "GuiButton", name: "btn[2]", text: "", tip: "Choose (F2)", changeable: true },
        ],
      },
    ],
  };
}

const headOf = (view: string) => view.split("\n").find((l) => l.includes("tblSAPLDSYHTCODES  table")) ?? "";

describe("SAP GUI: a table control with no row selector says how a row is chosen", () => {
  test("RowSelectMode 0: the line says so, and the compact view says how to choose a row", () => {
    const full = fullView(forAgent(activities(0)));
    expect(headOf(full)).toContain("rows 3 (visible 3); no row selector; columns: Performed | Name of Activity");
    expect(headOf(compact(full))).toBe(`tblSAPLDSYHTCODES  table  rows 3 (visible 3); ${HINT}  (cell id: <id>[col,row], e.g. chkI_TSTCT-FLAG[0,0])`);
  });
  test("a row selector: 'rows can be selected', as before; RowSelectMode not known (old SAP GUI): nothing said", () => {
    expect(headOf(compact(fullView(forAgent(activities(2)))))).toContain("rows 3 (visible 3); rows can be selected  (cell id:");
    const unknown = headOf(compact(fullView(forAgent(activities(undefined)))));
    expect(unknown).not.toContain("row selector");
    expect(unknown).not.toContain("double-click");
  });
  test("a column that takes input (a checkbox select ticks, an entry field where a double-click is F2): the fact only", () => {
    const head = headOf(compact(fullView(forAgent(activities(0, true)))));
    expect(head).toContain("rows 3 (visible 3); no row selector  (cell id:");
    expect(head).not.toContain("double-click");
    const entry = activities(0);
    for (const c of entry.windows[1]?.controls ?? []) if (c.id.includes("TTEXT")) c.changeable = true;
    expect(headOf(compact(fullView(forAgent(entry))))).not.toContain("double-click");
  });
  test("columns off screen, whose cells are not known: the fact only", () => {
    const t = [
      "wnd[0]/usr/tblT  table  rows 3 (visible 3); no row selector; off screen: columns 2; columns: Name | Text | Flag",
      'wnd[0]/usr/tblT/txtZ-NAME[0,0]  field  Name = "A"  (read-only)',
    ].join("\n");
    const head = compact(t, { emptyColumns: true }).split("\n")[0] ?? "";
    expect(head).toContain("no row selector");
    expect(head).not.toContain("double-click");
  });
  test("review of #229: a read of rows (emptyColumns off) with a column off screen: the fact only, whatever its cells", () => {
    const head = (cells: string[]) =>
      compact(["wnd[0]/usr/tblT  table  rows 3 (visible 3); no row selector; off screen: columns 2; columns: Name | Text | Flag", ...cells].join("\n"), { emptyColumns: false }).split("\n")[0] ?? "";
    const ro = ['wnd[0]/usr/tblT/txtZ-NAME[0,0]  field  Name = "A"  (read-only)', 'wnd[0]/usr/tblT/txtZ-TEXT[1,0]  field  Text = "B"  (read-only)'];
    expect(head(ro)).toContain("no row selector; off screen: columns 2");
    expect(head(ro)).not.toContain("double-click");
    expect(head([...ro, 'wnd[0]/usr/tblT/txtZ-FLAG[2,0]  field  Flag = ""  (edit)'])).not.toContain("double-click");
  });
  test("review of #229: a column with no cell in the view (not drawn, or scrolled out to the side): the fact only", () => {
    const line = "wnd[0]/usr/tblT  table  rows 3 (visible 3); no row selector; columns on screen: 0-1; columns: Name | Text | Amount";
    const ro = ['wnd[0]/usr/tblT/txtZ-NAME[0,0]  field  Name = "A"  (read-only)', 'wnd[0]/usr/tblT/txtZ-TEXT[1,0]  field  Text = "B"  (read-only)'];
    for (const emptyColumns of [true, false]) {
      const head = compact([line, ...ro].join("\n"), { emptyColumns }).split("\n")[0] ?? "";
      expect(head).toContain("no row selector");
      expect(head).not.toContain("double-click");
    }
    // Every column on screen and read-only: the hint.
    const all = compact([line.replace("0-1", "0-2"), ...ro, 'wnd[0]/usr/tblT/txtZ-AMT[2,0]  field  Amount = "3"  (read-only)'].join("\n")).split("\n")[0] ?? "";
    expect(all).toContain(HINT);
  });
  test("review of #229: a Web GUI table none of whose cells is in the view (MIGO's item overview): the fact only", () => {
    const t = "wnd[0]/usr/tblSAPLMIGOTV_GOITEM  table  rows ? (visible ?); no row selector; columns on screen: 0-12; columns: Line | Mat. Short Text | OK | Qty in UnE";
    for (const emptyColumns of [true, false]) {
      const head = compact(t, { emptyColumns }).split("\n")[0] ?? "";
      expect(head).toContain("no row selector");
      expect(head).not.toContain("double-click");
    }
  });
  test("the host says RowSelectMode 0 as such (live SAP GUI checks the rest)", async () => {
    const lib = await Bun.file(new URL("../../src/sapgui/ps/host-lib.ps1", import.meta.url)).text();
    expect(lib).toContain("if ($null -ne $mode -and [int]$mode -eq 0) { $n.rowSelect = 0 }");
  });
});

describe("the compact view of a reader's line that says no row selector", () => {
  test("TKEYS (OBYC): read-only cells only, the hint is on the table's line", () => {
    const t = [
      "wnd[0]/usr/tblSAPDFKB1CTRL_TKEYS  table  rows 101 (visible 14); no row selector; columns: Description | Transaction | Account Determ.",
      'wnd[0]/usr/tblSAPDFKB1CTRL_TKEYS/txtT030W-LTEXT[0,0]  field  Description = "Inventory posting"  (read-only)',
      'wnd[0]/usr/tblSAPDFKB1CTRL_TKEYS/txtT030A-KTOSL[1,0]  field  Transaction = "BSX"  (read-only)',
      "wnd[0]/usr/tblSAPDFKB1CTRL_TKEYS/chkR030-XKONT[2,0]  checkbox  Account Determ. [x]  (read-only)",
    ].join("\n");
    expect(compact(t).split("\n")[0]).toBe(`tblSAPDFKB1CTRL_TKEYS  table  rows 101 (visible 14); ${HINT}  (cell id: <id>[col,row], e.g. txtT030W-LTEXT[0,0])`);
  });
});

const exe = process.env.SAP_TEST_CHROME;
const ls = (o: unknown) => JSON.stringify(o).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const W = "wnd[0]/usr/tblSAPLDSYHTCODES";
const td = (r: number, c: number, id: string, text: string) =>
  `<td id="tc[${r},${c}]" subct="STC" lsmatrixrowindex="${r}" lsmatrixcolindex="${c}" lsdata="${ls({ "7": { SID: `${W}/${id}`, Type: "SAPTABLECSCELL" } })}"><span class="lsField lsField--table lsField--readonly"><span role="textbox" tabindex="0" id="d${r}${c}" ct="CBS" style="display:inline-block;min-width:80px;height:20px" aria-readonly="true" readonly lsdata="${ls({ "1": "FREETEXT", "21": { SID: `${W}/${id}`, Type: "GuiTextField", value: text } })}">${text}</span></span></td>`;
const th = (c: number, name: string, title: string) =>
  `<th id="tc[0,${c}]" subct="HC" lsmatrixrowindex="0" lsmatrixcolindex="${c}" lsdata="${ls({ "7": title, "17": { SID: `${W}/col${name}`, Type: "GuiTableColumn" } })}">${title}</th>`;
const sc = (r: number) => `<td id="tc[${r},0]#sc" subct="SC" lsmatrixrowindex="${r}" lsmatrixcolindex="0" class="urSTSC"><div class="urSTRowUnSelIcon">&nbsp;</div></td>`;
const page = (selectors: boolean) => `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="${ls({ "1": "Display IMG" })}">Display IMG</div>
<input id="ToolbarOkCode" lsdata="${ls({ "0": "FREETEXT", "20": { SID: "wnd[0]/tbar[0]/okcd", Type: "GuiOKCodeField" } })}">
<table id="tc" ct="STCS" style="width:600px" lsdata="${ls({ "34": { SID: W, Type: "GuiTableControl", ColumnIds: ["I_TSTCT-TTEXT"] } })}">
  <tr>${selectors ? "<th></th>" : ""}${th(1, "I_TSTCT-TTEXT", "Name of Activity")}</tr>
  <tr>${selectors ? sc(1) : ""}${td(1, 1, "txtI_TSTCT-TTEXT[0,0]", "Set Pricing Procedures")}</tr>
  <tr>${selectors ? sc(2) : ""}${td(2, 1, "txtI_TSTCT-TTEXT[0,1]", "Set Customer Pricing Procedures")}</tr>
</table></body></html>`;

describe.skipIf(!exe)("Web GUI: a table control with no row selector says how a row is chosen", () => {
  let context: BrowserContext;
  let p: Page;
  beforeAll(async () => {
    ({ context, page: p } = await openTestPage({ viewport: { width: 1200, height: 900 } }));
    fastWebGuiFrame(p.mainFrame(), { uiScale: 0.1 });
  });
  afterAll(async () => {
    await context?.close();
  });
  test("no selector column: said on the table's line, with the double-click", async () => {
    await p.setContent(page(false));
    const full = (await webguiLookInFrame(p.mainFrame(), false)) ?? "";
    expect(headOf(full)).toContain("(visible ?); no row selector; columns on screen: 0; columns: Name of Activity");
    expect(headOf((await webguiLookInFrame(p.mainFrame(), true)) ?? "")).toContain(HINT);
  });
  test("a selector column: 'rows can be selected', and no hint", async () => {
    await p.setContent(page(true));
    const view = (await webguiLookInFrame(p.mainFrame(), true)) ?? "";
    expect(headOf(view)).toContain("rows can be selected");
    expect(view).not.toContain("no row selector");
  });
});
