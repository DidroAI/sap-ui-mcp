/**
 * A table control's cell cut off at the edge of the table's sideways scroll (SAP-202, release check of 0.8.0,
 * P2P-02 on Web GUI S/4: `set` on ME21N's Purchase Req. cell failed "The click on the control did not go
 * through within 5 s", 10 failed calls in 2 runs).
 *
 * Web GUI draws every column of a table control. The columns right of the fixed ones sit in a box that hides
 * what overflows it, and the scrollbar moves them by pixels (`left:-Npx`). A column scrolled out to the left
 * lies under the fixed columns: inside the table's box, so the reader counted it on screen and listed its
 * cells, but a click on it lands on the fixed columns, and no scrolling of the page brings it out.
 *
 * Now the reader counts a column on screen only where the box shows it, and an action on a cell cut off at
 * either edge first moves the table sideways by the pixels that show the whole cell. The table is built as
 * S/4HANA 2025 draws ME21N's items (a cell is a text box until clicked); values made up, no SAP data.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webgui/table-sideways-clip.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { Action } from "../../../src/core/types.js";
import { webguiActInFrame, webguiAssessInFrame, webguiLookInFrame, webguiSessionOf, webguiView } from "../../../src/surfaces/webgui/index.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const OFF = policyFromEnv({ SAP_WRITE: "off" });
const ls = (o: unknown) => JSON.stringify(o).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const T = "wnd[0]/usr/tblSAPLZPOTC_ITEMS";
/** Column 0 is fixed; columns 1 to 8 scroll, 100 px each, in a box 400 px wide. */
const TITLES = ["Itm", "Material", "Short Text", "Purchase Req.", "Requisn. item", "Plant", "Batch", "Info rec.", "Texts"];
const field = (c: number) => `ctxtZPO-F${c}`;

const cell = (r: number, c: number) => {
  const id = `${field(c)}[${c},${r}]`;
  return `<td id="tc[${r + 1},${c + 1}]" subct="STC" lsmatrixrowindex="${r + 1}" lsmatrixcolindex="${c + 1}" lsdata="${ls({ "7": { SID: `${T}/${id}`, Type: "SAPTABLECSCELL" } })}" style="padding:0;height:24px">
    <span class="lsField lsField--table"><span role="textbox" tabindex="0" id="c${r}_${c}" ct="CBS" style="display:inline-block;width:96px;height:20px" onclick="openCell(this)"
      lsdata="${ls({ "1": "FREETEXT", "21": { SID: `${T}/${id}`, Type: "GuiCTextField", value: "" } })}"></span></span></td>`;
};
/** A button in a cell of the scrolled part (row 1, column 2): what may write stays refused there too. */
const DELETE = `<td id="tc[2,3]" subct="STC" lsmatrixrowindex="2" lsmatrixcolindex="3" style="padding:0;height:24px"><div id="del" ct="B" role="button" tabindex="0" style="display:inline-block;width:96px;height:20px"
  lsdata="${ls({ "0": "Delete", "27": { SID: `${T}/btnZPO-DEL[2,1]`, Type: "GuiButton" } })}" onclick="window.deleted=true">Delete</div></td>`;
const th = (c: number) =>
  `<th id="tc[0,${c + 1}]" subct="HC" lsmatrixrowindex="0" lsmatrixcolindex="${c + 1}" style="padding:0;height:24px" lsdata="${ls({ "7": TITLES[c], "17": { SID: `${T}/col${field(c).slice(4)}`, Type: "GuiTableColumn" } })}">${TITLES[c]}</th>`;
const scrolled = (rows: string) => `<table style="border-collapse:collapse;table-layout:fixed;width:800px"><colgroup>${"<col style=\"width:100px\">".repeat(8)}</colgroup>${rows}</table>`;
const row = (r: number) => `<tr>${[1, 2, 3, 4, 5, 6, 7, 8].map((c) => (r === 1 && c === 2 ? DELETE : cell(r, c))).join("")}</tr>`;

const PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body style="margin:0">
<div id="cuaheader" lsdata="${ls({ "1": "Create Purchase Order" })}">Create Purchase Order</div>
<input id="ToolbarOkCode" lsdata="${ls({ "0": "FREETEXT", "20": { SID: "wnd[0]/tbar[0]/okcd", Type: "GuiOKCodeField" } })}">
<table id="tc" ct="STCS" style="border-collapse:collapse;margin-top:20px" lsdata="${ls({ "10": "MULTI", "34": { SID: T, Type: "GuiTableControl", ColumnIds: TITLES.map((_, c) => field(c).slice(4)) } })}">
  <tr>
    <td style="vertical-align:top;padding:0"><div style="width:120px;overflow:hidden;white-space:nowrap">
      <table style="border-collapse:collapse;table-layout:fixed;width:120px"><tr>${th(0)}</tr><tr>${cell(0, 0)}</tr><tr>${cell(1, 0)}</tr></table></div></td>
    <td style="vertical-align:top;padding:0"><div id="clip" style="width:400px;overflow:hidden;white-space:nowrap">
      <div class="slide" style="position:relative;left:0px;display:inline-block">${scrolled(`<tr>${[1, 2, 3, 4, 5, 6, 7, 8].map(th).join("")}</tr>${row(0)}${row(1)}`)}</div></div></td>
  </tr>
</table>
<div id="tc-hscroll" ct="SCB" style="width:400px;height:16px;margin-left:120px" lsdata="{5:'HORIZONTAL',6:'tc'}">&nbsp;</div>
<script>
  // As Web GUI does: a click on the text box puts an input in its place, whose lsdata holds the ids as JSON in a string.
  function openCell(span) {
    var own = JSON.parse(span.getAttribute('lsdata'));
    var input = document.createElement('input');
    input.id = span.id; input.setAttribute('ct', 'CBS'); input.value = span.innerText; input.style.width = '96px';
    input.setAttribute('lsdata', JSON.stringify({ '1': 'FREETEXT', '21': JSON.stringify(own['21']) }));
    span.replaceWith(input); input.focus();
  }
  // The horizontal scrollbar's object, as Web GUI has it: it counts pixels and moves the scrolled part by them.
  function UCF_Scrollbar() { this.bPixelDirectMode = true; this.iScrollPos = 0; this.iLargeChange = 400; this.iScrollClipping = 400; this.iScrollRange = 800; }
  UCF_Scrollbar.prototype.onmouseup = function () {};
  UCF_Scrollbar.prototype.iGetFirstVisibleItem = function () { return this.iScrollPos; };
  UCF_Scrollbar.prototype.iGetMaxScrollTo = function () { return this.iScrollRange - this.iScrollClipping; };
  UCF_Scrollbar.prototype.scrollToPosition = function (n) {
    this.iScrollPos = n;
    document.querySelectorAll('.slide').forEach(function (s) { s.style.left = (-n) + 'px'; });
  };
  var hbar = new UCF_Scrollbar();
  document.getElementById('tc-hscroll').addEventListener('mouseup', function (e) { hbar.onmouseup(e); });
</script>
</body></html>`;

describe.skipIf(!exe)("a table control's cell cut off by its sideways scroll (SAP-202), in a browser", () => {
  let context: BrowserContext;
  let p: Page;
  const frame = () => p.mainFrame();
  const at = (px: number) => p.evaluate((n) => (window as unknown as { hbar: { scrollToPosition(n: number): void } }).hbar.scrollToPosition(n), px);
  const position = () => p.evaluate(() => (window as unknown as { hbar: { iScrollPos: number } }).hbar.iScrollPos);
  const value = (dom: string) => p.evaluate((id) => (document.getElementById(id) as HTMLInputElement | null)?.value ?? null, dom);
  const tableLine = async () => ((await webguiLookInFrame(frame(), false)) ?? "").split("\n").find((l) => l.startsWith(`${T}  table  `)) ?? "";

  beforeAll(async () => {
    ({ context, page: p } = await openTestPage({ viewport: { width: 1000, height: 400 } }));
    fastWebGuiFrame(frame());
  });
  beforeEach(async () => {
    await p.setContent(PAGE);
  });
  afterAll(async () => {
    await context?.close();
  });

  test("the field case: scrolled 290 px, Purchase Req. is mostly under the fixed column and Short Text wholly: neither is read as shown in full", async () => {
    await at(290);
    // Short Text (column 2) lies under the fixed column, inside the table's box: before, "columns on screen: 0,2-7".
    expect(await tableLine()).toContain("; columns on screen: 0,3-7;");
    const full = (await webguiLookInFrame(frame(), false)) ?? "";
    expect(full).not.toContain(`${T}/${field(2)}[2,0]`);
    // Purchase Req. shows 10 px: on screen, its cell listed, and an action on it moves the table first (below).
    expect(full).toContain(`${T}/${field(3)}[3,0]`);
  });

  test("set on the cell cut off at the left, by its own id: the table moves 90 px left, then the value is typed", async () => {
    await at(290);
    const answer = await webguiActInFrame(frame(), { do: "set", id: `${field(3)}[3,0]`, value: "10001728" });
    expect(answer).toContain("scrolled sideways to the column");
    expect(await position()).toBe(200);
    expect(await value("c0_3")).toBe("10001728");
  });

  test("set by row and column title on a column wholly under the fixed one: the table moves to it, then the value is typed", async () => {
    await at(290);
    const answer = await webguiActInFrame(frame(), { do: "set", id: "tblSAPLZPOTC_ITEMS", row: 0, col: "Short Text", value: "RM14" });
    expect(answer).toContain("scrolled sideways to the column");
    expect(await position()).toBeLessThanOrEqual(100);
    expect(await value("c0_2")).toBe("RM14");
  });

  test("a cell cut off at the right edge: the table moves by the part cut off, not a page", async () => {
    await at(250);
    // Info rec. (column 7) spans 350 to 450 px of the 400 px box.
    const answer = await webguiActInFrame(frame(), { do: "set", id: `${field(7)}[7,1]`, value: "5300000001" });
    expect(answer).toContain("scrolled sideways to the column");
    expect(await position()).toBe(300);
    expect(await value("c1_7")).toBe("5300000001");
  });

  test("a column whose header shows a few px at the left edge has its cells listed too: a read of it is not empty", async () => {
    await p.evaluate(() => {
      document.getElementById("c0_2")!.textContent = "RM14";
    });
    // Short Text spans 100 to 200 px: scrolled 196 px, its header and its cell show 4 px, its 96 px text box none.
    await at(196);
    expect(await tableLine()).toContain("; columns on screen: 0,2-6;");
    expect((await webguiLookInFrame(frame(), false)) ?? "").toContain(`${T}/${field(2)}[2,0]`);
    const read = await webguiView(webguiSessionOf(frame()), { id: "tblSAPLZPOTC_ITEMS", rows: { from: 0, to: 1 }, cols: ["Short Text"], compact: true });
    expect(read).toContain("row 0: Short Text=RM14");
    expect(read).not.toContain("rows 0 to 1: (empty)");
  });

  test("a cell in full view: nothing moves, and the answer says nothing of it", async () => {
    await at(200);
    const answer = await webguiActInFrame(frame(), { do: "set", id: `${field(4)}[4,0]`, value: "10" });
    expect(answer).not.toContain("sideways");
    expect(await position()).toBe(200);
    expect(await value("c0_4")).toBe("10");
  });

  describe("the guard, with writes off", () => {
    test("typing into a cell cut off at the left, or a double-click on it, is judged as that cell and runs", async () => {
      await at(290);
      const actions: Action[] = [
        { do: "set", id: `${field(2)}[2,0]`, value: "RM14" },
        { do: "dblclick", id: `${field(2)}[2,0]` },
      ];
      for (const action of actions) {
        const verdict = await webguiAssessInFrame(frame(), action);
        expect({ action: action.do, commit: verdict.risk === "commit", run: decide(OFF, action, verdict).run }).toEqual({ action: action.do, commit: false, run: true });
      }
    });

    test("a Delete button in a cell cut off at the left is still refused, before and after the table moves to it", async () => {
      await at(290);
      for (const id of [`btnZPO-DEL[2,1]`, `${T}/btnZPO-DEL[2,1]`]) {
        const press: Action = { do: "press", id };
        const verdict = await webguiAssessInFrame(frame(), press);
        expect({ id, risk: verdict.risk, run: decide(OFF, press, verdict).run }).toEqual({ id, risk: "commit", run: false });
      }
      expect(await p.evaluate(() => (window as unknown as { deleted?: boolean }).deleted ?? false)).toBe(false);
    });
  });
});
