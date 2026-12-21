/**
 * The Web GUI reader marks a field with a value help "(f4)", as the DIAG and
 * Fiori views do. Web GUI binds F4 to the field itself: its lsevents carry
 * FieldHelpPress with vkey/4 (ECC and S/4HANA 2025 alike; the help icon only
 * shows on hover or focus). A synthetic page: invented ids and values.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/webgui/f4.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { parseScreen } from "../../src/record/screen.js";
import { findControl, parseView } from "../../src/webgui/assess.js";
import { webguiAssessInFrame, webguiLookInFrame } from "../../src/webgui/index.js";
import { fastWebGuiFrame, openTestPage } from "../helpers/shared-chrome.js";

const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const F4_EVENTS = "{Change:[{ClientAction:'none'},{rgv:[{1:'value',3:true}]}],FieldHelpPress:[{ClientAction:'none'},{rgv:[{1:'vkey/4',2:true,5:true}]}]}";
// The command field's FieldHelpPress opens its history, not a value help.
// Another key (Shift+F4 and the like, vkey/40 and up) is not F4.
const OTHER_KEY_EVENTS = F4_EVENTS.replace("vkey/4'", "vkey/40'");
const HISTORY_EVENTS = "{FieldHelpPress:[{ClientAction:'none'},{rgv:[{1:'value',3:true}]}]}";

const PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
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

const exe = process.env.SAP_TEST_CHROME;

describe.skipIf(!exe)("Web GUI: value help", () => {
  let context: BrowserContext;
  let page: Page;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    fastWebGuiFrame(page.mainFrame());
    await page.setContent(PAGE);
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
