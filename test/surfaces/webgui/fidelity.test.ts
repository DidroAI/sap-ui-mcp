/**
 * What the Web GUI reader shows of screens it read wrong in the screen
 * fidelity audit of 2026-12-04: a synthetic page per case, with Web GUI's
 * markup and made-up ids and values (no SAP data). Also the "(f4)" mark of a
 * field with a value help, a menu entry whose id holds an escape, and the
 * start transaction read from Web GUI's script. Needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webgui/fidelity.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { parseScreen } from "../../../src/view/screen.js";
import { findControl, parseView } from "../../../src/surfaces/webgui/assess.js";
import { webguiActInFrame, webguiAssessInFrame, webguiLookInFrame, webguiSessionOf } from "../../../src/surfaces/webgui/index.js";
import { view } from "../../../src/surfaces/webgui/reader.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";
import { extractFacts } from "../../../src/surfaces/webgui/page/control.js";
import { extractMenus } from "../../../src/surfaces/webgui/page/menus.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string, modal = 0) => `{ModalNo:${modal},SID:'${id}',Type:'${type}'}`;
const HEAD = (title: string) => `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'${title}'}">${title}</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Save (Ctrl+S)" lsdata="{0:'Save',19:'CTRL_S',28:${sid("wnd[0]/tbar[0]/btn[11]", "GuiButton")}}">Save</div>`;
const TAIL = "</body></html>";

/** A label row: the label, then its field, side by side. */
const row = (inner: string) => `<div style="display:flex;gap:8px;height:24px">${inner}</div>`;

// CS03's initial screen shape: a plant, then the name of the plant as a text of its own (no field named in
// its key 1), then BOM Usage with its own label. And MM03's: a unit's text before a field whose label is
// elsewhere on the screen (found by the field's SAP name). And S/4HANA's: a label that is the field's only name.
const LABELS = `${HEAD("Display\\x20Synthetic\\x20BOM")}
${row(`<label id="LW" lsdata="{1:'FW',3:'Plant',19:${sid("wnd[0]/usr/lblZBOM-WERKS", "GuiLabel")}}">Plant</label>
<input id="FW" value="1200" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZBOM-WERKS", "GuiCTextField")}}">
<span ct="L" lsdata="{3:'Plantville',19:${sid("wnd[0]/usr/txtZBOM-WTEXT", "GuiLabel")}}">Plantville</span>`)}
${row(`<label id="LS" lsdata="{1:'FS',3:'Usage',19:${sid("wnd[0]/usr/lblZBOM-STLAN", "GuiLabel")}}">Usage</label>
<input id="FS" value="" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZBOM-STLAN", "GuiCTextField")}}">`)}
${row(`<span ct="L" lsdata="{3:'Group',19:${sid("wnd[0]/usr/lblZMAT-MATKL", "GuiLabel")}}">Group</span>`)}
${row(`<span ct="L" lsdata="{3:'Each',19:${sid("wnd[0]/usr/txtZUNIT-MSEHT", "GuiLabel")}}">Each</span>
<input id="FM" value="G-17" readonly lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZMAT-MATKL", "GuiCTextField")}}">`)}
${row(`<span ct="L" lsdata="{3:'Credit\\x20status',19:${sid("wnd[0]/usr/lblZSTAT-CMGST", "GuiLabel")}}">Credit status</span>
<input id="FC" value="Not Performed" readonly title="Description" lsdata="{0:'x',20:${sid("wnd[0]/usr/txtZSTAT-CMGST_BEZ", "GuiTextField")}}">`)}
${row(`<label id="LP" lsdata="{1:'FP',3:'Ship-to',19:${sid("wnd[0]/usr/lblZHDR-KUNNR", "GuiLabel")}}">Ship-to</label>
<input id="FP" value="1033" readonly lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZHDR-KUNNR", "GuiCTextField")}}">
<div id="BA" ct="B" title="Address" style="width:60px" lsdata="{4:'Address',28:${sid("wnd[0]/usr/btnZHDR-ADDR", "GuiButton")}}">Address</div>
<span ct="L" lsdata="{1:'BA',3:'Example\x20Ltd\x20\x2f\x20Main\x20Street\x201',19:${sid("wnd[0]/usr/txtZHDR-NAME", "GuiLabel")}}">Example Ltd / Main Street 1</span>`)}
${row(`<span ct="L" lsdata="{1:'BT',3:'Telephone',19:${sid("wnd[0]/usr/lblZADR-TEL", "GuiLabel")}}">Telephone</span>
<div id="BT" ct="B" title="Other numbers" style="width:20px" lsdata="{28:${sid("wnd[0]/usr/btnZADR-TELMORE", "GuiButton")}}"></div>`)}
${TAIL}`;

// FB50's items: a column of status buttons with no text, a column of blank texts, and columns scrolled out
// sideways (the table's box is 400 px, each column 100 px). And SE16N's selection table: Option and More are
// icon buttons in cells.
const T = "wnd[0]/usr/tblZITEMS";
const S = "wnd[0]/usr/tblZSEL";
const cell = (id: string, inner: string, c: number, r = 1) => `<td lsmatrixrowindex="${r}" lsmatrixcolindex="${c}" style="width:100px;min-width:100px" lsdata="{7:${sid(id, "SAPTABLECSCELL")}}">${inner}</td>`;
const btn = (id: string, inner = "") => `<div ct="B" style="width:20px;height:16px" lsdata="{28:${sid(id, "GuiButton")}}">${inner}</div>`;
const inp = (id: string, type: string, v: string, ro = false) => `<input style="width:90px" value="${v}"${ro ? " readonly" : ""} lsdata="{0:'x',20:${sid(id, type)}}">`;
const th = (tbl: string, name: string, title: string, c: number) => `<th lsmatrixrowindex="0" lsmatrixcolindex="${c}" style="width:100px;min-width:100px" lsdata="{17:${sid(`${tbl}/col${name}`, "GuiTableColumn")}}">${title}</th>`;
const TABLES = `${HEAD("Enter\\x20Synthetic\\x20Document")}
<div id="tblI" ct="STCS" style="width:400px;overflow:hidden" lsdata="{29:{ColumnIds:['ZI-STATE','ZI-HKONT','ZI-TXT','ZI-WRBTR','ZI-EOBJ','ZI-KSTRG'],${sid(T, "GuiTableControl").slice(1)}}">
<table style="table-layout:fixed;width:600px">
<tr>${th(T, "ZI-STATE", "Status", 1)}${th(T, "ZI-HKONT", "G/L acct", 2)}${th(T, "ZI-TXT", "Short Text", 3)}${th(T, "ZI-WRBTR", "Amount", 4)}${th(T, "ZI-EOBJ", "Profit.segment", 5)}${th(T, "ZI-KSTRG", "Cost object", 6)}</tr>
<tr>${cell(`${T}/btnZI-STATE[0,0]`, btn(`${T}/btnZI-STATE[0,0]`), 1)}${cell(`${T}/ctxtZI-HKONT[1,0]`, inp(`${T}/ctxtZI-HKONT[1,0]`, "GuiCTextField", "400000"), 2)}${cell(`${T}/txtZI-TXT[2,0]`, `<span ct="L" lsdata="{19:${sid(`${T}/txtZI-TXT[2,0]`, "GuiLabel")}}"></span>`, 3)}${cell(`${T}/txtZI-WRBTR[3,0]`, inp(`${T}/txtZI-WRBTR[3,0]`, "GuiTextField", "100"), 4)}${cell(`${T}/btnZI-EOBJ[4,0]`, btn(`${T}/btnZI-EOBJ[4,0]`, "Seg"), 5)}${cell(`${T}/ctxtZI-KSTRG[5,0]`, inp(`${T}/ctxtZI-KSTRG[5,0]`, "GuiCTextField", "C1"), 6)}</tr>
</table></div>
<table id="tblS" ct="STCS" style="table-layout:fixed;width:400px" lsdata="{29:{ColumnIds:['ZS-TEXT','OPTION','ZS-LOW','PUSH'],${sid(S, "GuiTableControl").slice(1)}}">
<tr>${th(S, "ZS-TEXT", "Fld name", 1)}${th(S, "OPTION", "Option", 2)}${th(S, "ZS-LOW", "Fr.Value", 3)}${th(S, "PUSH", "More", 4)}</tr>
${[0, 1].map((r) => `<tr>${cell(`${S}/txtZS-TEXT[0,${r}]`, inp(`${S}/txtZS-TEXT[0,${r}]`, "GuiTextField", r ? "Created On" : "Client", true), 1, r + 1)}${cell(`${S}/btnOPTION[1,${r}]`, btn(`${S}/btnOPTION[1,${r}]`, '<img src="data:," style="width:16px;height:16px">'), 2, r + 1)}${cell(`${S}/ctxtZS-LOW[2,${r}]`, inp(`${S}/ctxtZS-LOW[2,${r}]`, "GuiCTextField", ""), 3, r + 1)}${cell(`${S}/btnPUSH[3,${r}]`, btn(`${S}/btnPUSH[3,${r}]`, '<img src="data:," title="Multiple selection" style="width:16px;height:16px">'), 4, r + 1)}</tr>`).join("")}
</table>
${TAIL}`;

// SE38's editor: a program of 300 lines, read-only, one line of it written like a control line of the view.
// And a short note, which keeps its one line.
const E = "wnd[0]/usr/cntlEDITOR/shellcont/shell";
const SOURCE = Array.from({ length: 300 }, (_, i) => (i === 41 ? "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)" : i % 10 === 4 ? "" : `  WRITE / 'line ${i + 1}'.`));
const EDITOR = `${HEAD("ABAP\\x20Editor")}
<textarea id="TE" readonly aria-readonly="true" style="width:600px;height:300px" lsdata="{3:true,19:${sid(E, "GuiTextEdit")}}"></textarea>
<textarea id="NOTE" style="width:600px;height:40px" lsdata="{19:${sid("wnd[0]/usr/cntlNOTE/shell", "GuiTextEdit")}}">Deliver to gate 1</textarea>
<script>document.getElementById("TE").value = ${JSON.stringify(SOURCE.join("\n"))};</script>
${TAIL}`;

// Names and values the reader took from the wrong place: a tooltip over a label (SE16N's result: "Maximum no.
// of hits"), a field named by the radio button before it (SM30: "( ) Variant [___]"), an S/4HANA dropdown whose
// key 3 is its list box's id (SICF: PA_LANGU...), and S/4HANA's placeholder "Empty" in a blank cell (SE24).
const C = "wnd[0]/usr/tblZMETH";
const WRONG = `${HEAD("Synthetic\\x20Names")}
${row(`<span ct="L" lsdata="{3:'Maximum\\x20no.\\x20of\\x20hits',19:${sid("wnd[0]/usr/lblZMAX", "GuiLabel")}}">Maximum no. of hits</span>
<input value="25" title="System Field: Row Index of Internal Tables" lsdata="{0:'x',20:${sid("wnd[0]/usr/txtZD-MAX_LINES", "GuiTextField")}}">`)}
${row(`<input value="" title="Column to insert" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZD_ADD_COLUMN", "GuiCTextField")}}">`)}
${row(`<span ct="R_standards" class="lsRadioButton--unchecked" lsdata="{4:'Variant',13:${sid("wnd[0]/usr/radZDYN-VR", "GuiRadioButton")}}"><input type="checkbox"><span>Variant</span></span>
<input value="" title="extended table maintenance: Name of a selection variant" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZVIMV-VARIANT", "GuiCTextField")}}">`)}
${row(`<span ct="R_standards" class="lsRadioButton--unchecked" lsdata="{4:'BAdI\\x20Name',13:${sid("wnd[0]/usr/radZ_IS_BADI", "GuiRadioButton")}}"><input type="checkbox"><span>BAdI Name</span></span>
<input value="" readonly style="margin-left:100px" title="Name of a BAdI in Enhancement Framework" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZ_BADINAME", "GuiCTextField")}}">`)}
${row(`<span ct="C_standards" class="lsCheckBox--unchecked" lsdata="{4:'Test\\x20run',13:${sid("wnd[0]/usr/chkZTEST", "GuiCheckBox")}}"><input type="checkbox"><span>Test run</span></span>
<input value="" title="Posting date" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZBUDAT", "GuiCTextField")}}">`)}
${row(`<span ct="R_standards" class="lsRadioButton--unchecked" lsdata="{4:'Far\\x20radio',13:${sid("wnd[0]/usr/radZFAR", "GuiRadioButton")}}"><input type="checkbox"><span>Far radio</span></span>
<input value="" style="margin-left:300px" title="Far field tip" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZFAR", "GuiCTextField")}}">`)}
${row(`<label id="LK" lsdata="{1:'FK',3:'Sold-to',19:${sid("wnd[0]/usr/lblZKUNAG", "GuiLabel")}}">Sold-to</label>
<input id="FK" value="" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZKUNAG", "GuiCTextField")}}">
<span ct="L" data-emptytext="true" lsdata="{1:'FK',19:${sid("wnd[0]/usr/txtZKUNAG_TXT", "GuiLabel")}}">Empty</span>`)}
${row(`<span ct="L" data-emptytext="true" lsdata="{1:'FE',19:${sid("wnd[0]/usr/lblZEMPTY", "GuiLabel")}}">Empty</span>
<input id="FE" value="" title="Ship-to" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZEMPTY", "GuiCTextField")}}">`)}
${row(`<label id="LL" lsdata="{1:'CBL',3:'Lang.',19:${sid("wnd[0]/usr/lblZ_LANGU", "GuiLabel")}}">Lang.</label>
<input id="CBL" ct="CB" readonly value="English" title="Language Key" aria-controls="Z_LANGURZPROG_ei" lsdata="{3:'Z_LANGURZPROG_ei',4:'EN',5:'English',21:${sid("wnd[0]/usr/cmbZ_LANGU", "GuiComboBox")}}">
<div id="Z_LANGURZPROG_ei" style="display:none"><div ct="LIB_I" data-itemkey="DE" lsdata="{4:'German'}">German</div><div ct="LIB_I" data-itemkey="EN" lsdata="{4:'English'}">English</div></div>`)}
<script>
  document.getElementById("CBL").onclick = function () { document.getElementById("Z_LANGURZPROG_ei").style.display = "block"; };
  // SAP draws the dropdown again: the entry's text with its key, and the key in lsdata key 4.
  document.querySelectorAll("#Z_LANGURZPROG_ei [ct=LIB_I]").forEach(function (it) { it.onclick = function () { var cb = document.getElementById("CBL"); cb.value = it.innerText + " (" + it.dataset.itemkey + ")"; cb.dataset.ls = cb.dataset.ls.replace(/4:'[^']*'/, "4:'" + it.dataset.itemkey + "'"); it.parentElement.style.display = "none"; }; });
</script>
<table id="tblM" ct="STCS" lsdata="{29:{ColumnIds:['ZM-NAME','ZM-TYPE'],${sid(C, "GuiTableControl").slice(1)}}">
<tr>${th(C, "ZM-NAME", "Method", 1)}${th(C, "ZM-TYPE", "Method Type", 2)}</tr>
<tr>${cell(`${C}/txtZM-NAME[0,0]`, `<span ct="DTF" lsdata="{15:${sid(`${C}/txtZM-NAME[0,0]`, "GuiLabel")}}">GET_DATA</span>`, 1)}${cell(`${C}/txtZM-TYPE[1,0]`, `<span ct="DTF" data-emptytext="true" class="lsDynproTextField--emptytext" lsdata="{0:'M0\\x3a1[1,2]_c',15:${sid(`${C}/txtZM-TYPE[1,0]`, "GuiLabel")}}">Empty</span>`, 2)}</tr>
</table>
${TAIL}`;

// Small gaps found in the review before 0.7.0: a menu entry whose id holds an escape, and the start transaction
// read without serialising the whole page. A bare page: the title and the command field, then `body`.
const BARE_HEAD = `<div id="cuaheader" lsdata="{1:'Synthetic'}">Synthetic</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">`;
const page0 = (body: string) => `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>${BARE_HEAD}${body}</body></html>`;

describe.skipIf(!exe)("Web GUI reader fidelity, in a browser", () => {
  let context: BrowserContext;
  let page: Page;
  const fullView = async () => ((await webguiLookInFrame(page.mainFrame(), false)) ?? "").split("\n");
  const compactView = async () => ((await webguiLookInFrame(page.mainFrame(), true)) ?? "").split("\n");
  beforeAll(async () => {
    ({ context, page } = await openTestPage({ viewport: { width: 1200, height: 1400 } }));
    fastWebGuiFrame(page.mainFrame());
  });
  afterAll(async () => {
    await context?.close();
  });

  test("a text before a field with a label of its own stays a text; the field keeps its label", async () => {
    await page.setContent(LABELS);
    const v = await fullView();
    const at = (id: string) => v.find((l) => l.startsWith(`wnd[0]/usr/${id}  `));
    expect(at("ctxtZBOM-WERKS")).toBe('wnd[0]/usr/ctxtZBOM-WERKS  field  Plant = "1200"  (edit)');
    expect(at("txtZBOM-WTEXT")).toBe("wnd[0]/usr/txtZBOM-WTEXT  label  Plantville");
    expect(at("ctxtZBOM-STLAN")).toBe('wnd[0]/usr/ctxtZBOM-STLAN  field  Usage = ""  (edit)');
    // Named by the label of its SAP name, wherever that stands: the unit's text before it is not its name.
    expect(at("ctxtZMAT-MATKL")).toBe('wnd[0]/usr/ctxtZMAT-MATKL  field  Group = "G-17"  (read-only)');
    expect(at("txtZUNIT-MSEHT")).toBe("wnd[0]/usr/txtZUNIT-MSEHT  label  Each");
    // S/4HANA: the label is the field's only name, and goes into its line.
    expect(at("txtZSTAT-CMGST_BEZ")).toBe('wnd[0]/usr/txtZSTAT-CMGST_BEZ  field  Credit status = "Not Performed"  (read-only)');
    expect(at("lblZSTAT-CMGST")).toBeUndefined();
    // A text right of a button its key 1 names (VL03N: the ship-to party's name and address after "Address")
    // keeps a line of its own; a label before a button stays gone, as before (fidelity audit 2026-12-11).
    expect(at("ctxtZHDR-KUNNR")).toBe('wnd[0]/usr/ctxtZHDR-KUNNR  field  Ship-to = "1033"  (read-only)');
    expect(at("txtZHDR-NAME")).toBe("wnd[0]/usr/txtZHDR-NAME  label  Example Ltd / Main Street 1");
    expect(at("lblZADR-TEL")).toBeUndefined();
  });

  test("a table control: its columns on screen by their headers; button cells in view are listed, scrolled-out ones not", async () => {
    await page.setContent(TABLES);
    const v = await fullView();
    expect(v.find((l) => l.startsWith(`${T}  table`))).toBe(`${T}  table  rows ? (visible ?); no row selector; columns on screen: 0-3; columns: Status | G/L acct | Short Text | Amount | Profit.segment | Cost object`);
    expect(v).toContain(`${T}/btnZI-STATE[0,0]  button  (icon only; column "Status")`);
    expect(v.some((l) => l.startsWith(`${T}/btnZI-EOBJ[4,0]`) || l.startsWith(`${T}/ctxtZI-KSTRG[5,0]`))).toBe(false);
    const c = await compactView();
    expect(c).toContain('  columns: 0 Status=btnZI-STATE, 1 G/L acct=ctxtZI-HKONT, 2 Short Text, 3 Amount=txtZI-WRBTR; 2 more to the right (columns 4-5; set and sap_look reach them by "col"/"cols" title; or scroll "to":"right"): Profit.segment, Cost object');
    expect(c.find((l) => l.startsWith("tblZITEMS  table"))).not.toContain("columns on screen");
  });

  test("SE16N's Option and More buttons are in the view, named by their icon, else marked with their column", async () => {
    await page.setContent(TABLES);
    const v = await fullView();
    expect(v).toContain(`${S}/btnOPTION[1,0]  button  (icon only; column "Option")`);
    expect(v).toContain(`${S}/btnPUSH[3,1]  button  Multiple selection`);
    const c = await compactView();
    expect(c).toContain("  columns: 0 Fld name=txtZS-TEXT (read-only), 1 Option=btnOPTION, 2 Fr.Value=ctxtZS-LOW, 3 More=btnPUSH");
  });

  test("a long text editor: its line count, read-only, each line numbered; none of them is a control line", async () => {
    await page.setContent(EDITOR);
    const v = await fullView();
    expect(v).toContain(`${E}  text-editor  300 lines  (read-only)`);
    expect(v).toContain("  line 1:   WRITE / 'line 1'.");
    expect(v).toContain("  line 300:   WRITE / 'line 300'.");
    expect(v).toContain("  line 42: wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)");
    expect(v).toContain('wnd[0]/usr/cntlNOTE/shell  text-editor  "Deliver to gate 1"');
    // The guard's reading of the view: the editor's line 42 is no button.
    const ids = parseView(v.join("\n")).flatMap((w) => w.controls.map((c) => c.id));
    expect(ids.filter((id) => id === "wnd[0]/tbar[0]/btn[11]")).toEqual(["wnd[0]/tbar[0]/btn[11]"]);
    expect(ids).toContain(E);
  });

  test("the compact view shows its first lines and the call that reads the others; that call reads them", async () => {
    await page.setContent(EDITOR);
    const c = await compactView();
    expect(c).toContain("cntlEDITOR/shell  text-editor  300 lines  (read-only)");
    expect(c).toContain("  line 50:   WRITE / 'line 50'.");
    expect(c).not.toContain("  line 51:   WRITE / 'line 51'.");
    expect(c).toContain('  ... 250 more rows of cntlEDITOR/shell are left out (more than 120 rows): sap_look {"id":"cntlEDITOR/shell","rows":"51-250"} reads them (200 at a time)');
    const read = (await view(webguiSessionOf(page.mainFrame()), { compact: true, id: "cntlEDITOR/shell", rows: { from: 51, to: 60 } })).split("\n");
    expect(read).toContain("  line 51:   WRITE / 'line 51'.");
    expect(read).toContain("  line 55: ");
    expect(read.some((l) => l.startsWith("  line 61:") || l.startsWith("  line 50:"))).toBe(false);
    expect(read[read.length - 1]).toBe('  (lines 51 to 60 of 300; sap_look {"id":"cntlEDITOR/shell","rows":"61-70"} reads on)');
    // The editor alone, by its id: every line.
    const whole = (await view(webguiSessionOf(page.mainFrame()), { compact: true, id: "cntlEDITOR/shell" })).split("\n");
    expect(whole.filter((l) => l.startsWith("  line ")).length).toBe(300);
  });

  test("a label over a tooltip; a radio button's text names the field after it; no list box id as a key; no placeholder as a value", async () => {
    await page.setContent(WRONG);
    const v = await fullView();
    const at = (id: string) => v.find((l) => l.startsWith(`wnd[0]/usr/${id}  `));
    expect(at("txtZD-MAX_LINES")).toBe('wnd[0]/usr/txtZD-MAX_LINES  field  Maximum no. of hits = "25"  (edit)');
    expect(at("ctxtZVIMV-VARIANT")).toBe('wnd[0]/usr/ctxtZVIMV-VARIANT  field  Variant = ""  (edit)');
    // SE18: the fields stand in a column, some way to the right of the shorter texts.
    expect(at("ctxtZ_BADINAME")).toBe('wnd[0]/usr/ctxtZ_BADINAME  field  BAdI Name = ""  (read-only)');
    expect(at("cmbZ_LANGU")).toBe('wnd[0]/usr/cmbZ_LANGU  dropdown  Lang. = "EN" English  (edit)  2 options: DE:German, EN:English');
    expect(v).toContain(`${C}/txtZM-NAME[0,0]  field  Method = "GET_DATA"  (read-only)`);
    expect(v.some((l) => l.includes("Empty"))).toBe(false);
    expect(v.some((l) => l.startsWith(`${C}/txtZM-TYPE[1,0]`))).toBe(false);
    // A field with no radio button right before it keeps its tooltip: no radio on its row, one 300 px away, a checkbox.
    expect(at("ctxtZD_ADD_COLUMN")).toBe('wnd[0]/usr/ctxtZD_ADD_COLUMN  field  Column to insert = ""  (edit)');
    expect(at("ctxtZFAR")).toBe('wnd[0]/usr/ctxtZFAR  field  Far field tip = ""  (edit)');
    expect(at("ctxtZBUDAT")).toBe('wnd[0]/usr/ctxtZBUDAT  field  Posting date = ""  (edit)');
    // A placeholder label names no field and describes none.
    expect(at("ctxtZKUNAG")).toBe('wnd[0]/usr/ctxtZKUNAG  field  Sold-to = ""  (edit)');
    expect(at("ctxtZEMPTY")).toBe('wnd[0]/usr/ctxtZEMPTY  field  Ship-to = ""  (edit)');
  });

  test("an S/4HANA dropdown whose key 3 is its list box's id: its entries, the choice by key, the key read back", async () => {
    await page.setContent(WRONG);
    const f = page.mainFrame();
    expect(await webguiActInFrame(f, { do: "combo", id: "cmbZ_LANGU" })).toBe("wnd[0]/usr/cmbZ_LANGU has 2 entries: DE:German, EN:English");
    // Read from the page's own list box: the list was not opened.
    expect(await page.locator("#Z_LANGURZPROG_ei").isVisible()).toBe(false);
    // The key read back (lsdata key 4, not the list box's id in key 3) says SAP holds the entry chosen.
    expect(await webguiActInFrame(f, { do: "combo", id: "cmbZ_LANGU", key: "DE" })).toStartWith('wnd[0]/usr/cmbZ_LANGU = DE German (DE) (chosen as "German"; SAP shows it as "German (DE)")');
    expect(await page.locator("#CBL").inputValue()).toBe("German (DE)");
    expect((await fullView()).find((l) => l.startsWith("wnd[0]/usr/cmbZ_LANGU  "))).toBe('wnd[0]/usr/cmbZ_LANGU  dropdown  Lang. = "DE" German (DE)  (edit)  2 options: DE:German, EN:English');
  });

  test("a menu entry whose id holds an escape is read from the menu's template as from its drawn row", async () => {
    const odd = String.raw`wnd[0]/mbar/menu[0]/menu[it\'s]`;
    await page.setContent(
      page0(`<div class="lsMnu--root"><xmp><table><tr lsdata="{1:'Partner',18:${sid("wnd[0]/mbar/menu[0]", "GuiMenu")}}"></tr>
<tr lsdata="{1:'Odd\\x20one',15:'F7',18:${sid(odd, "GuiMenu")}}"></tr></table></xmp></div>`),
    );
    expect(await page.evaluate(extractMenus)).toContainEqual({ sid: odd, text: "Odd one", key: "F7" });
  });

  test("the start transaction is read from Web GUI's script, without serialising the whole page; elsewhere it is still found", async () => {
    const spy = () => {
      const w = window as unknown as { serialised: number };
      w.serialised = 0;
      const get = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML")?.get;
      Object.defineProperty(document.documentElement, "innerHTML", {
        get() {
          w.serialised++;
          return get?.call(this);
        },
      });
    };
    await page.setContent(page0(`<script>var cfg = {urltxstr:'*VA01 VBAK-VBELN=1'};</script>`));
    await page.evaluate(spy);
    expect((await page.evaluate(extractFacts)).transaction).toBe("VA01 (start)");
    expect(await page.evaluate(() => (window as unknown as { serialised: number }).serialised)).toBe(0);
    // Not in a script: the whole page is read, so the transaction lists still see it.
    await page.setContent(page0(`<div data-start="urltxstr:'SE38'"></div>`));
    expect((await page.evaluate(extractFacts)).transaction).toBe("SE38 (start)");
  });
});

// The reader marks a field with a value help "(f4)", as the DIAG and Fiori views do. Web GUI binds F4 to the field
// itself: its lsevents carry FieldHelpPress with vkey/4 (ECC and S/4HANA 2025 alike; the help icon only shows on
// hover or focus). A synthetic page: invented ids and values.
const F4_EVENTS = "{Change:[{ClientAction:'none'},{rgv:[{1:'value',3:true}]}],FieldHelpPress:[{ClientAction:'none'},{rgv:[{1:'vkey/4',2:true,5:true}]}]}";
// The command field's FieldHelpPress opens its history, not a value help.
// Another key (Shift+F4 and the like, vkey/40 and up) is not F4.
const OTHER_KEY_EVENTS = F4_EVENTS.replace("vkey/4'", "vkey/40'");
const HISTORY_EVENTS = "{FieldHelpPress:[{ClientAction:'none'},{rgv:[{1:'value',3:true}]}]}";

const F4_PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Synthetic'}">Synthetic</div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{0:'abc',1:'Transaction',13:'ZT01'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{0:'abc',1:'Screen',13:'ZPROG/0100'}"></div>
<input id="ToolbarOkCode" lsevents="${HISTORY_EVENTS}" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Save (Ctrl+S)" lsdata="{0:'Save',19:'CTRL_S',28:${sid("wnd[0]/tbar[0]/btn[11]", "GuiButton")}}">Save</div>
<label id="L1" lsdata="{1:'F1',3:'Plant',19:${sid("wnd[0]/usr/lblZHDR-WERKS", "GuiLabel")}}">Plant</label>
<input id="F1" value="" lsevents="${F4_EVENTS}" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZHDR-WERKS", "GuiCTextField")}}">
<label id="L2" lsdata="{1:'F2',3:'Org',19:${sid("wnd[0]/usr/lblZHDR-VKORG", "GuiLabel")}}">Org</label>
<input id="F2" value="N1" readonly lsevents="${F4_EVENTS}" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZHDR-VKORG", "GuiCTextField")}}">
<label id="L3" lsdata="{1:'F3',3:'Note',19:${sid("wnd[0]/usr/lblZHDR-NOTE", "GuiLabel")}}">Note</label>
<input id="F3" value="" lsevents="${HISTORY_EVENTS}" lsdata="{0:'x',20:${sid("wnd[0]/usr/txtZHDR-NOTE", "GuiTextField")}}">
<input id="C1" title="Material" value="M1" lsevents="${F4_EVENTS}" lsdata="{0:'x',20:${sid("wnd[0]/usr/tblZPROGTC/ctxtZITM-MATNR[0,0]", "GuiCTextField")}}">
<input id="C2" title="Customer" value="K1" lsevents="${F4_EVENTS}" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxt[20,0]", "GuiCTextField")}}">
<label id="L4" lsdata="{1:'F4',3:'Key',19:${sid("wnd[0]/usr/lblZHDR-KEY", "GuiLabel")}}">Key</label>
<input id="F4" value="" lsevents="${OTHER_KEY_EVENTS}" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZHDR-KEY", "GuiCTextField")}}">
</body></html>`;

describe.skipIf(!exe)("Web GUI: value help", () => {
  let context: BrowserContext;
  let page: Page;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    fastWebGuiFrame(page.mainFrame());
    await page.setContent(F4_PAGE);
  });
  afterAll(async () => {
    await context?.close();
  });

  test('a field F4 opens a value help on says "(f4)", read-only too; the others do not', async () => {
    const full = ((await webguiLookInFrame(page.mainFrame(), false)) ?? "").split("\n");
    expect(full).toContain('wnd[0]/usr/ctxtZHDR-WERKS  field  Plant = ""  (edit)  (f4)');
    expect(full).toContain('wnd[0]/usr/ctxtZHDR-VKORG  field  Org = "N1"  (read-only)  (f4)');
    expect(full).toContain('wnd[0]/usr/txtZHDR-NOTE  field  Note = ""  (edit)');
    expect(full.find((l) => l.includes("ctxtZITM-MATNR[0,0]"))).not.toContain("(f4)");
    // A classic list cell is left unmarked too, as in the SAP GUI view.
    expect(full.find((l) => l.includes("ctxt[20,0]"))).not.toContain("(f4)");
    // vkey/40 is another key, not F4.
    expect(full).toContain('wnd[0]/usr/ctxtZHDR-KEY  field  Key = ""  (edit)');
    const compact = (await webguiLookInFrame(page.mainFrame(), true)) ?? "";
    expect(compact).toContain('ctxtZHDR-WERKS  field  Plant = ""  (edit)  (f4)');
  });

  test('the recorder and parseView read "(f4)" as a note: label, value and id stay', async () => {
    const full = (await webguiLookInFrame(page.mainFrame(), false)) ?? "";
    const werks = parseScreen(full).controls.find((c) => c.id === "wnd[0]/usr/ctxtZHDR-WERKS");
    expect(werks).toMatchObject({ type: "field", label: "Plant", value: "" });
    expect(parseScreen(full).controls.find((c) => c.id === "wnd[0]/usr/ctxtZHDR-VKORG")).toMatchObject({ label: "Org", value: "N1" });
    const hit = findControl(parseView(full), "ZHDR-WERKS");
    expect(hit).toMatchObject({ id: "wnd[0]/usr/ctxtZHDR-WERKS", kind: "field" });
    expect(hit?.text).toBe('Plant = ""  (edit)  (f4)');
  });

  test("the guard rates f4 and set on such a field, and Save, as before", async () => {
    const off = policyFromEnv({ SAP_WRITE: "off" });
    const verdict = async (raw: Record<string, unknown>) => {
      const a = normalizeAction(raw);
      const r = await webguiAssessInFrame(page.mainFrame(), a);
      return [r.risk, decide(off, a, r).run];
    };
    expect(await verdict({ do: "f4", id: "ctxtZHDR-WERKS" })).toEqual(["read", true]);
    expect(await verdict({ do: "set", id: "ctxtZHDR-WERKS", value: "1000" })).toEqual(["navigate", true]);
    expect(await verdict({ do: "key", key: "Ctrl+S" })).toEqual(["commit", false]);
  });
});
