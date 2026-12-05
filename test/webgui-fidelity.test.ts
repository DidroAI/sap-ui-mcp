/**
 * What the Web GUI reader shows of screens it read wrong in the screen
 * fidelity audit of 2026-12-04: a synthetic page per case, with Web GUI's
 * markup and made-up ids and values (no SAP data). Needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/webgui-fidelity.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { webguiLookInFrame } from "../src/webgui/index.js";
import { fastWebGuiFrame, openTestPage } from "./shared-chrome.js";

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
${TAIL}`;

describe.skipIf(!exe)("Web GUI reader fidelity, in a browser", () => {
  let context: BrowserContext;
  let page: Page;
  const fullView = async () => ((await webguiLookInFrame(page.mainFrame(), false)) ?? "").split("\n");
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
  });
});
