/**
 * The Web GUI reader on a synthetic page that uses Web GUI's markup (lsdata,
 * system information items, menu template). It needs a Chrome to run in:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webgui/reader.test.ts
 *
 * Without SAP_TEST_CHROME the browser tests are skipped.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, BrowserContext, Frame, Page } from "playwright-core";
import { normalizeAction } from "../../../src/guard/action.js";
import { asJudged, decide, policyFromEnv } from "../../../src/guard/guard.js";
import { ActionError } from "../../../src/core/types.js";
import { webguiActInFrame, webguiAssessInFrame, webguiFocusInFrame, webguiLookInFrame } from "../../../src/surfaces/webgui/index.js";
import { vkeyNumber } from "../../../src/surfaces/webgui/keys.js";
import { vkey } from "../../../src/surfaces/webgui/reader.js";
import { fastWebGuiFrame, openTestPage, sharedChrome } from "../../helpers/shared-chrome.js";
import { extractFacts, focusedControl, markControl, normalizeLsdata } from "../../../src/surfaces/webgui/page/control.js";
import { extractLook } from "../../../src/surfaces/webgui/page/look.js";
import { extractMenus } from "../../../src/surfaces/webgui/page/menus.js";

const sid = (id: string, type: string, modal = 0) => `{ModalNo:${modal},SID:'${id}',Type:'${type}'}`;

// A made-up screen. `lsdata` is written as Web GUI of ECC writes it, except one field in the JSON form of S/4HANA 2025.
const PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Change\\x20Synthetic\\x20Order'}">Change Synthetic Order</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Save (Ctrl+S)" lsdata="{0:'Save',19:'CTRL_S',28:${sid("wnd[0]/tbar[0]/btn[11]", "GuiButton")}}">Save</div>
<div title="Back (F3)" lsdata="{0:'Back',19:'F3',28:${sid("wnd[0]/tbar[0]/btn[3]", "GuiButton")}}">Back</div>
<label id="L1" lsdata="{1:'F1',3:'Order\\x20Type',19:${sid("wnd[0]/usr/lblZHDR-TYPE", "GuiLabel")}}">Order Type</label>
<input id="F1" value="AB" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZHDR-TYPE", "GuiCTextField")}}">
<label id="L2" lsdata="{1:'F2',3:'Net\\x20value',19:${sid("wnd[0]/usr/lblZHDR-NETWR", "GuiLabel")}}">Net value</label>
<input id="F2" value="1.250,00" readonly lsdata="{0:'x',20:${sid("wnd[0]/usr/txtZHDR-NETWR", "GuiTextField")}}">
<input id="F2C" title="Currency of the net value" value="EUR" readonly lsdata="{0:'x',20:${sid("wnd[0]/usr/txtZHDR-WAERK", "GuiTextField")}}">
<input id="F2D" title="Sales Office" value="" lsdata="{0:'x',20:${sid("wnd[0]/usr/txtZHDR-VKBUR", "GuiTextField")}}">
<br><input id="F3" title="Reference" value="R1" lsdata='{"0":"x","20":{"ModalNo":0,"SID":"wnd[0]/usr/txtZHDR-REF","Type":"GuiTextField"}}'>
<span class="lsCheckBox lsCheckBox--checked" lsdata="{4:'Complete',9:${sid("wnd[0]/usr/chkZHDR-DONE", "GuiCheckBox")}}">Complete</span>
<span aria-selected="true" lsdata="{2:'Sales',9:${sid("wnd[0]/usr/tabsTS/tabpT\\\\01", "GuiTab")}}">Sales</span>
<span lsdata="{2:'Shipping',9:${sid("wnd[0]/usr/tabsTS/tabpT\\\\02", "GuiTab")}}">Shipping</span>
<div id="B1" tabindex="0" onclick="window.pressed=(window.pressed||0)+1" onkeydown="window.keys=(window.keys||'')+event.key" lsdata="{0:'Delete\\x20item',28:${sid("wnd[0]/usr/btnBT_DEL", "GuiButton")}}">Delete item</div>
<div id="B2" tabindex="0" lsdata="{0:'Display\\x20item',28:${sid("wnd[0]/usr/btnBT_SHOW", "GuiButton")}}">Display item</div>
<input id="F4" type="password" title="Secret" value="hunter2" lsdata="{0:'x',20:${sid("wnd[0]/usr/pwdZHDR-SECRET", "GuiPasswordField")}}">
<input id="F5" type="password" title="Token" value="hunter3" lsdata="{0:'x',20:${sid("wnd[0]/usr/txtZHDR-TOKEN", "GuiTextField")}}">
<iframe id="V1" style="width:300px;height:80px" lsdata="{0:'x',20:${sid("wnd[0]/usr/cntlHTML/shellcont/shell", "GuiHtmlViewer")}}" srcdoc="<input id='p' type='password' title='PIN' value='hunter4'><input id='t' title='Query' value='abc'><button id='go'>Approve all</button><a id='l' href='#x'>Show details</a>"></iframe>
<div id="msgarea"><span id="wnd[0]/sbar_msg" lsdata="{0:'Order\\x20type\\x20ZZ\\x20is\\x20not\\x20defined',1:'ERROR'}">Order type ZZ is not defined</span><span ct="TV">XYZ (100)</span></div>
<div class="lsMnu--root"><xmp><table lsdata="{6:${sid("wnd[0]/mbar", "GuiMenu")}}"><tr lsdata="{1:'Order',6:true,18:${sid("wnd[0]/mbar/menu[0]", "GuiMenu")}}"></tr><tr lsdata="{1:'Edit',18:${sid("wnd[0]/mbar/menu[1]", "GuiMenu")}}"></tr></table></xmp>
<xmp><table lsdata="{6:${sid("wnd[0]/mbar/menu[0]", "GuiMenu")}}"><tr lsdata="{1:'Save',15:'CTRL_S',18:${sid("wnd[0]/mbar/menu[0]/menu[0]", "GuiMenu")}}"></tr><tr lsdata="{1:'Display\\x20log',15:'CTRL_F8',18:${sid("wnd[0]/mbar/menu[0]/menu[1]", "GuiMenu")}}"></tr></table></xmp></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_SYSTEM" lsdata="{0:'abc',1:'System',13:'XYZ\\x20(100)'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_CLIENT" lsdata="{0:'abc',1:'Client',13:'100'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_USER" lsdata="{0:'abc',1:'User',13:'TESTER'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{0:'abc',1:'Screen',13:'ZPROG/0200'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{0:'abc',1:'Transaction',13:'ZT02'}"></div>
<div ct="PW" id="P1" lsdata="{0:'x',5:${sid("wnd[1]", "GuiModalWindow", 1)}}"><span id="P1-ttltxt">Exit Order Processing</span>
<span lsdata="{1:'',3:'Do\\x20you\\x20wish\\x20to\\x20save\\x20your\\x20data\\x20first?',19:${sid("wnd[1]/usr/txtSPOP-TEXTLINE1", "GuiLabel", 1)}}">Do you wish to save your data first?</span>
<div id="YES" tabindex="0" onclick="window.yes=1" onkeydown="if(event.key==='Enter')window.yes=1" lsdata="{0:'Yes',28:${sid("wnd[1]/usr/btnSPOP-OPTION1", "GuiButton", 1)}}">Yes</div>
<div lsdata="{0:'No',28:${sid("wnd[1]/usr/btnSPOP-OPTION2", "GuiButton", 1)}}">No</div></div>
</body></html>`;

const EXPECTED = [
  "TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 0200  SYSTEM XYZ (100)",
  'WINDOW wnd[0]  "Change Synthetic Order"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  'wnd[0]/usr/ctxtZHDR-TYPE  field  Order Type = "AB"  (edit)',
  'wnd[0]/usr/txtZHDR-NETWR  field  Net value = "1.250,00"  (read-only)',
  // No label of its own: the one on its row, as the screen shows it (not its tooltip, the dictionary text).
  'wnd[0]/usr/txtZHDR-WAERK  field  Net value = "EUR"  (read-only)',
  // One that takes input keeps its tooltip, the words of what it takes: the label on its row is another field's.
  'wnd[0]/usr/txtZHDR-VKBUR  field  Sales Office = ""  (edit)',
  // Nothing on its row: its tooltip.
  'wnd[0]/usr/txtZHDR-REF  field  Reference = "R1"  (edit)',
  "wnd[0]/usr/chkZHDR-DONE  checkbox  [x] Complete",
  "wnd[0]/usr/tabsTS/tabpT\\01  tab  Sales (selected)",
  "wnd[0]/usr/tabsTS/tabpT\\02  tab  Shipping",
  "wnd[0]/usr/btnBT_DEL  button  Delete item",
  "wnd[0]/usr/btnBT_SHOW  button  Display item",
  'wnd[0]/usr/pwdZHDR-SECRET  field  Secret = "***"  (edit)',
  'wnd[0]/usr/txtZHDR-TOKEN  field  Token = "***"  (edit)',
  "wnd[0]/usr/cntlHTML/shellcont/shell  html-viewer",
  'wnd[0]/usr/cntlHTML/shellcont/shell/html[1]  field  PIN = "***"  (edit)',
  'wnd[0]/usr/cntlHTML/shellcont/shell/html[2]  field  Query = "abc"  (edit)',
  "wnd[0]/usr/cntlHTML/shellcont/shell/html[3]  button  Approve all",
  "wnd[0]/usr/cntlHTML/shellcont/shell/html[4]  link  Show details",
  "wnd[0]/sbar  status  E: Order type ZZ is not defined",
  'wnd[0]/mbar  menubar  Order {menu[0]}, Edit {menu[1]}  (its menus and their entries: sap_look with id "mbar"; one menu whole: id "menu[N]")',
  'WINDOW wnd[1]  "Exit Order Processing"',
  "wnd[1]/usr/txtSPOP-TEXTLINE1  label  Do you wish to save your data first?",
  "wnd[1]/usr/btnSPOP-OPTION1  button  Yes",
  "wnd[1]/usr/btnSPOP-OPTION2  button  No",
];

test("virtual keys map to the keys Web GUI listens to", () => {
  expect(vkey(0)).toBe("Enter");
  expect(vkey(3)).toBe("F3");
  expect(vkey(11)).toBe("Control+s");
  expect(vkey(12)).toBe("Escape");
  expect(vkey(15)).toBe("Shift+F3");
  expect(vkey(26)).toBe("Control+F2");
  expect(vkey(45)).toBe("Control+Shift+F9");
  expect(vkey("F8")).toBe("F8");
  expect(() => vkey(99)).toThrow("unknown virtual key");
});

test("a key spelled out has the number of the virtual key it sends", () => {
  for (const [key, n] of [[8, 8], ["F8", 8], ["Enter", 0], ["Escape", 12], ["F12", 12], ["Back", 3], ["Shift+F3", 15], ["Control+s", 11], ["Control+S", 11], ["F11", 11], ["Control+Shift+F9", 45], ["PageDown", 82]] as const)
    expect([key, vkeyNumber(key)]).toEqual([key, n]);
  for (const key of ["Tab", "Shift+Tab", "ArrowDown", "Space", "x"]) expect([key, vkeyNumber(key)]).toEqual([key, undefined]);
});

const exe = process.env.SAP_TEST_CHROME;

/** The message an action or an assessment is refused with ("" when it is not). Awaited here: `expect(...).rejects` is slow on promises that wait for the browser. */
const refusal = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => "",
    (e: unknown) => (e instanceof ActionError ? e.message : `not an ActionError: ${String(e)}`),
  );

describe.skipIf(!exe)("Web GUI reader in a browser", () => {
  let context: BrowserContext;
  let page: Page;
  const newPage = async (): Promise<Page> => {
    const p = await context.newPage();
    fastWebGuiFrame(p.mainFrame());
    return p;
  };
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    fastWebGuiFrame(page.mainFrame());
    // Web GUI's own String.prototype.trim is slow on long text: the reader must not call it.
    await page.addInitScript(() => {
      String.prototype.trim = () => {
        throw new Error("the reader called trim()");
      };
    });
    await page.setContent(PAGE);
  });
  afterAll(async () => {
    await context?.close();
  });

  test("the full view has one line per control, by window", async () => {
    expect((await webguiLookInFrame(page.mainFrame(), false))?.split("\n")).toEqual(EXPECTED);
  });

  test("the reader keeps the text a button shows where the view names it by its tooltip, for the compact view", async () => {
    const r = (await page.evaluate(`(${extractLook})({ grid: 100, tree: 100 })`)) as { shown?: Record<string, string> };
    // "Back" with tooltip "Back (F3)": the view says "Back (F3)", the compact view "Back (F3)" too (the tooltip adds no word).
    expect(r.shown?.["wnd[0]/tbar[0]/btn[3]"]).toBe("Back");
    expect(r.shown?.["wnd[0]/usr/btnBT_DEL"]).toBeUndefined();
  });

  test("a popup field whose tooltip asks keeps the question as its name, and Yes still writes", async () => {
    const p = await newPage();
    await p.setContent(`<!doctype html><html lang="en"><body>
<div id="cuaheader" lsdata="{1:'Change\\x20Synthetic\\x20Order'}">Change Synthetic Order</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div ct="PW" id="P1" lsdata="{0:'x',5:${sid("wnd[1]", "GuiModalWindow", 1)}}"><span id="P1-ttltxt">Information</span>
<div><label id="LA" lsdata="{1:'FA',3:'Document',19:${sid("wnd[1]/usr/lblZPOP-BELNR", "GuiLabel", 1)}}">Document</label>
<input id="FA" value="4711" readonly lsdata="{0:'x',20:${sid("wnd[1]/usr/txtZPOP-BELNR", "GuiTextField", 1)}}">
<input id="FB" title="Do you want to post the document?" value="" readonly lsdata="{0:'x',20:${sid("wnd[1]/usr/txtZPOP-QUESTION", "GuiTextField", 1)}}"></div>
<div lsdata="{0:'Yes',28:${sid("wnd[1]/usr/btnSPOP-OPTION1", "GuiButton", 1)}}">Yes</div>
<div lsdata="{0:'No',28:${sid("wnd[1]/usr/btnSPOP-OPTION2", "GuiButton", 1)}}">No</div></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{0:'abc',1:'Transaction',13:'ZT02'}"></div>
</body></html>`);
    const f = p.mainFrame();
    const view = (await webguiLookInFrame(f, false))?.split("\n") ?? [];
    expect(view).toContain('wnd[1]/usr/txtZPOP-BELNR  field  Document = "4711"  (read-only)');
    // Not "Document", the label on its row: the guard reads the popup's question from it (assess.ts commitQuestion).
    expect(view).toContain('wnd[1]/usr/txtZPOP-QUESTION  field  Do you want to post the document? = ""  (read-only)');
    expect((await webguiAssessInFrame(f, { do: "press", id: "btnSPOP-OPTION1" })).risk).toBe("commit");
    expect((await webguiAssessInFrame(f, { do: "press", id: "btnSPOP-OPTION2" })).risk).toBe("navigate");
    await p.close();
  });

  test("a selection screen's texts name no field of another criterion", async () => {
    const p = await newPage();
    const ro = (id: string) => `<input title="Selection option" value="" readonly lsdata="{0:'x',20:${sid(`wnd[0]/usr/txt${id}`, "GuiTextField")}}">`;
    await p.setContent(`<!doctype html><html lang="en"><body>
<div id="cuaheader" lsdata="{1:'Synthetic\\x20Selection'}">Synthetic Selection</div>
<div><label lsdata="{1:'LOW',3:'Value',19:${sid("wnd[0]/usr/lbl%_SO_V01_%_APP_%-TEXT", "GuiLabel")}}">Value</label>
${ro("%_SO_V01_%_APP_%-OPTI_PUSH")}
<input id="LOW" value="" lsdata="{0:'x',20:${sid("wnd[0]/usr/txtSO_V01-LOW", "GuiTextField")}}">
<label lsdata="{1:'HIGH',3:'to',19:${sid("wnd[0]/usr/lbl%_SO_V01_%_APP_%-TO_TEXT", "GuiLabel")}}">to</label>
<input id="HIGH" value="" lsdata="{0:'x',20:${sid("wnd[0]/usr/txtSO_V01-HIGH", "GuiTextField")}}">
${ro("%_SO_U01_%_APP_%-OPTI_PUSH")}</div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{0:'abc',1:'Transaction',13:'ZT03'}"></div>
</body></html>`);
    const view = (await webguiLookInFrame(p.mainFrame(), false))?.split("\n") ?? [];
    // Its own criterion's name, on its row.
    expect(view).toContain('wnd[0]/usr/txt%_SO_V01_%_APP_%-OPTI_PUSH  field  Value = ""  (read-only)');
    // KSB1's second column: not the first one's "to" nor its name, its tooltip.
    expect(view).toContain('wnd[0]/usr/txt%_SO_U01_%_APP_%-OPTI_PUSH  field  Selection option = ""  (read-only)');
    await p.close();
  });

  test("a read-only field takes the label on its row only where its tooltip says something alike (VA03's currency)", async () => {
    const p = await newPage();
    await p.setContent(`<!doctype html><html lang="en"><body>
<div id="cuaheader" lsdata="{1:'Display\\x20Synthetic\\x20Order'}">Display Synthetic Order</div>
<div><label id="LN" lsdata="{1:'FN',3:'Net\\x20value',19:${sid("wnd[0]/usr/lblZHDR-NETWR", "GuiLabel")}}">Net value</label>
<input id="FN" value="9.018,00" readonly lsdata="{0:'x',20:${sid("wnd[0]/usr/txtZHDR-NETWR", "GuiTextField")}}">
<input id="FW" title="SD Document Currency" value="USD" readonly lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZHDR-WAERK", "GuiCTextField")}}"></div>
<div><label id="LM" lsdata="{1:'FM',3:'Material',19:${sid("wnd[0]/usr/lblZMAT-MATNR", "GuiLabel")}}">Material</label>
<input id="FM" value="M-08" readonly lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtZMAT-MATNR", "GuiCTextField")}}">
<input id="FD" title="Material Description" value="Flatscreen" readonly lsdata="{0:'x',20:${sid("wnd[0]/usr/txtZMAT-MAKTX", "GuiTextField")}}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{0:'abc',1:'Transaction',13:'ZT04'}"></div>
</body></html>`);
    const view = (await webguiLookInFrame(p.mainFrame(), false))?.split("\n") ?? [];
    // Not "Net value": the currency is a field of its own (O2C-10, P2P-08 named it by the amount's label).
    expect(view).toContain('wnd[0]/usr/ctxtZHDR-WAERK  field  SD Document Currency = "USD"  (read-only)');
    // MM03: the description is the material's, named as the screen shows it.
    expect(view).toContain('wnd[0]/usr/txtZMAT-MAKTX  field  Material = "Flatscreen"  (read-only)');
    await p.close();
  });

  test("the compact view shortens the ids", async () => {
    const lines = (await webguiLookInFrame(page.mainFrame(), true))?.split("\n") ?? [];
    expect(lines).toContain('ctxtZHDR-TYPE  field  Order Type = "AB"  (edit)');
    // A popup is open: behind it the view keeps what the screen shows (the selected tab), not what cannot be used (the other tabs).
    expect(lines).toContain("tabsTS  tabs  Sales {tabpT\\01} (selected)");
    expect(lines.some((l) => l.includes("Shipping"))).toBe(false);
    // The header in the shape of every surface: the page's system, client and user.
    expect(lines[0]).toBe("TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100)  USER TESTER");
    // Buttons of the screen behind cannot be pressed while the popup is open: the full view has them.
    expect(lines.some((l) => l.includes("Save"))).toBe(false);
    expect(lines).toContain("  (11 more lines behind the popup: buttons, menus, read-only and empty fields, list rows; sap_look full=true shows them)");
    expect(lines.length).toBeLessThan(EXPECTED.length);
  });

  test("session facts come from the system information items", async () => {
    expect(await page.evaluate(extractFacts)).toEqual({
      webgui: true,
      system: "XYZ",
      client: "100",
      user: "TESTER",
      transaction: "ZT02",
      title: "Change Synthetic Order",
      program: "ZPROG",
      language: "en",
      // A password field inside a Web GUI screen does not make it a logon page.
      logon: false,
    });
  });

  test("menu entries come with their shortcuts", async () => {
    const menus = await page.evaluate(extractMenus);
    expect(menus).toContainEqual({ sid: "wnd[0]/mbar/menu[0]/menu[0]", text: "Save", key: "CTRL_S" });
    expect(menus).toContainEqual({ sid: "wnd[0]/mbar/menu[0]/menu[1]", text: "Display log", key: "CTRL_F8" });
  });

  test("an id resolves by full id, tail or SAP name; a SAP name means the field, not its label", async () => {
    await page.evaluate(normalizeLsdata);
    for (const id of ["wnd[0]/usr/ctxtZHDR-TYPE", "ctxtZHDR-TYPE", "ZHDR-TYPE"]) expect(await page.evaluate(markControl, id)).toMatchObject({ sid: "wnd[0]/usr/ctxtZHDR-TYPE", type: "GuiCTextField", readonly: false });
    expect(await page.evaluate(markControl, "ZHDR-REF")).toMatchObject({ sid: "wnd[0]/usr/txtZHDR-REF" }); // JSON lsdata
    expect(await page.evaluate(markControl, "chkZHDR-DONE")).toMatchObject({ checked: true });
    expect(await page.evaluate(markControl, "nothing")).toBe("no control named nothing");
  });

  test("an id written nearly right: the guard judges one element, and the act goes to that same element (SAP-56)", async () => {
    const f = page.mainFrame();
    // txt for ctxt: the field ctxtZHDR-TYPE, as the guard reads it.
    const a = { do: "set", id: "txtZHDR-TYPE", value: "CD" };
    const judged = await webguiAssessInFrame(f, a);
    expect(judged).toMatchObject({ risk: "navigate", resolved: "wnd[0]/usr/ctxtZHDR-TYPE" });
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), a, judged)).toEqual({ run: true });
    // markControl is given the resolved id (it resolves nothing of its own): the element judged.
    await page.evaluate(normalizeLsdata);
    expect(await page.evaluate(markControl, String(judged.resolved))).toMatchObject({ sid: "wnd[0]/usr/ctxtZHDR-TYPE" });
    expect(await webguiActInFrame(f, asJudged(a, judged))).toBe("set wnd[0]/usr/ctxtZHDR-TYPE");
    expect(await page.locator("#F1").inputValue()).toBe("CD");
    await page.locator("#F1").fill("AB");
    // A field's type before a button's name never reads as the button: refused. The closest ids come from the popup in
    // front only (bench M5, MM60): btnBT_DEL is behind it, and a press there would be refused next.
    const no = await refusal(webguiAssessInFrame(f, { do: "press", id: "ctxtBT_DEL" }));
    expect(no).toStartWith('No control "ctxtBT_DEL" on this screen');
    expect(no).not.toContain("btnBT_DEL");
  });

  test("actions are assessed from the screen", async () => {
    const f = page.mainFrame();
    expect((await webguiAssessInFrame(f, { do: "press", id: "btnSPOP-OPTION1" })).risk).toBe("commit");
    expect((await webguiAssessInFrame(f, { do: "press", id: "btnSPOP-OPTION2" })).risk).toBe("navigate");
    expect((await webguiAssessInFrame(f, { do: "select", id: "menu[0]/menu[0]" })).risk).toBe("commit");
    expect((await webguiAssessInFrame(f, { do: "press", id: "btnBT_DEL" })).risk).toBe("commit");
    expect((await webguiAssessInFrame(f, { do: "set", id: "ZHDR-TYPE", value: "CD" })).risk).toBe("navigate");
  });

  test("set types into the field; a read-only field refuses", async () => {
    const f = page.mainFrame();
    expect(await webguiActInFrame(f, { do: "set", id: "ZHDR-TYPE", value: "CD" })).toBe("set wnd[0]/usr/ctxtZHDR-TYPE");
    expect(await page.locator("#F1").inputValue()).toBe("CD");
    expect(await refusal(webguiActInFrame(f, { do: "set", id: "ZHDR-NETWR", value: "1" }))).toContain("read-only");
    expect(await refusal(webguiActInFrame(f, { do: "press", id: "nothing" }))).toContain('No control "nothing" on this screen');
  });

  test("no view shows a password", async () => {
    for (const compact of [true, false]) {
      const view = (await webguiLookInFrame(page.mainFrame(), compact)) ?? "";
      for (const secret of ["hunter2", "hunter3", "hunter4"]) expect(view).not.toContain(secret);
      expect(view).toContain('Secret = "***"');
      expect(view).toContain('PIN = "***"');
    }
    await page.evaluate(normalizeLsdata);
    expect(await page.evaluate(markControl, "pwdZHDR-SECRET")).toMatchObject({ type: "GuiPasswordField", inputType: "password" });
    expect(await page.evaluate(markControl, "ZHDR-TOKEN")).toMatchObject({ type: "GuiTextField", inputType: "password" });
  });

  test("set never types a password: by the field's type, by the input's type, and in an HTML viewer", async () => {
    const f = page.mainFrame();
    for (const id of ["pwdZHDR-SECRET", "txtZHDR-TOKEN", "html[1]"]) expect(await refusal(webguiActInFrame(f, { do: "set", id, value: "new" }))).toContain("password field: this server never types a password");
    expect(await page.locator("#F4").inputValue()).toBe("hunter2");
    expect(await page.locator("#F5").inputValue()).toBe("hunter3");
    expect(await page.frameLocator("#V1").locator("#p").inputValue()).toBe("hunter4");
    // A plain field of the viewer is still typed into.
    await webguiActInFrame(f, { do: "set", id: "html[2]", value: "xyz" });
    expect(await page.frameLocator("#V1").locator("#t").inputValue()).toBe("xyz");
  });

  test("set, check and combo on a button are refused: the button is not focused, typed on or clicked", async () => {
    const f = page.mainFrame();
    await page.evaluate(() => {
      (window as unknown as { pressed: number; keys: string }).pressed = 0;
      (window as unknown as { pressed: number; keys: string }).keys = "";
      (document.activeElement as HTMLElement | null)?.blur();
    });
    expect(await refusal(webguiActInFrame(f, { do: "set", id: "btnBT_DEL", value: " " }))).toContain('not a field: "set" types into fields only');
    expect(await refusal(webguiActInFrame(f, { do: "check", id: "btnBT_DEL", value: true }))).toContain("not a checkbox");
    expect(await refusal(webguiActInFrame(f, { do: "combo", id: "btnBT_DEL", key: "A" }))).toContain("not a dropdown");
    expect(await refusal(webguiActInFrame(f, { do: "f4", id: "btnBT_DEL" }))).toContain("value help works on fields");
    // A click on a field that takes input puts the cursor in it (bench M5, INV-05).
    expect(await webguiActInFrame(f, { do: "click", id: "txtZHDR-TOKEN" })).toBe("focus wnd[0]/usr/txtZHDR-TOKEN");
    expect(await refusal(webguiActInFrame(f, { do: "set", id: "tabpT\\02", value: "x" }))).toContain("not a field");
    expect(await refusal(webguiActInFrame(f, { do: "set", id: "html[3]", value: " " }))).toContain("not a field");
    const w = await page.evaluate(() => {
      const x = window as unknown as { pressed: number; keys: string };
      return { pressed: x.pressed, keys: x.keys };
    });
    expect(w).toEqual({ pressed: 0, keys: "" });
    expect(await page.evaluate(() => document.activeElement?.id)).not.toBe("B1");
  });

  test('"click" on a button presses it, as SAP GUI scripting says it', async () => {
    const f = page.mainFrame();
    await page.evaluate(() => {
      (window as unknown as { pressed: number }).pressed = 0;
    });
    expect((await webguiActInFrame(f, { do: "click", id: "btnBT_DEL" })).split("\n")[0]).toBe("pressed wnd[0]/usr/btnBT_DEL");
    expect(await page.evaluate(() => (window as unknown as { pressed: number }).pressed)).toBe(1);
  });

  test('"click" on a tab selects it: the same answer and page as "select"', async () => {
    const f = page.mainFrame();
    const tabs = () => page.evaluate(() => Array.from(document.querySelectorAll("span[lsdata*='GuiTab']")).map((t) => t.getAttribute("aria-selected")));
    const before = await tabs();
    const selected = await webguiActInFrame(f, { do: "select", id: "tabpT\\02" });
    const after = await tabs();
    await page.evaluate((b) => {
      Array.from(document.querySelectorAll("span[lsdata*='GuiTab']")).forEach((t, i) => (b[i] === null ? t.removeAttribute("aria-selected") : t.setAttribute("aria-selected", b[i] as string)));
    }, before);
    expect(await webguiActInFrame(f, { do: "click", id: "tabpT\\02" })).toBe(selected);
    expect(await tabs()).toEqual(after);
  });

  test("the control with the cursor, by the id the full view writes (sap-ui-automation pick)", async () => {
    const f = page.mainFrame();
    await page.locator("#F1").focus();
    expect(await webguiFocusInFrame(f)).toBe("wnd[0]/usr/ctxtZHDR-TYPE");
    expect(await webguiLookInFrame(f, false)).toContain("wnd[0]/usr/ctxtZHDR-TYPE  ");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    expect(await webguiFocusInFrame(f)).toBeUndefined();
  });

  test("Enter and Space are assessed against the control that has the focus", async () => {
    const f = page.mainFrame();
    await page.locator("#B1").focus(); // "Delete item"
    expect(await page.evaluate(focusedControl)).toMatchObject({ sid: "wnd[0]/usr/btnBT_DEL", type: "GuiButton" });
    // Space presses the focused button. Enter goes to the popup that is open (a save question with its answers
    // in its body): it would press the popup's default answer, and is refused before the guard rates it.
    const space = await webguiAssessInFrame(f, { do: "key", key: "Space" });
    expect(space.risk).toBe("commit");
    expect(space.reason).toContain("Delete item");
    for (const key of [0, "Enter"]) expect(await refusal(webguiAssessInFrame(f, { do: "key", key }))).toContain("would press its default answer");
    await page.locator("#B2").focus(); // "Display item": safe, but the popup asks whether to save, so Enter stays a commit
    expect((await webguiAssessInFrame(f, { do: "key", key: "Space" })).risk).toBe("navigate");
    await page.locator("#F1").focus();
    expect(await page.evaluate(focusedControl)).toMatchObject({ sid: "wnd[0]/usr/ctxtZHDR-TYPE", type: "GuiCTextField" });
    expect((await webguiAssessInFrame(f, { do: "key", key: "Space" })).risk).toBe("navigate");
    // Inside the HTML viewer: its button, then its link.
    await page.frameLocator("#V1").locator("#go").focus();
    expect(await page.evaluate(focusedControl)).toMatchObject({ sid: "wnd[0]/usr/cntlHTML/shellcont/shell", type: "frame" });
    expect((await webguiAssessInFrame(f, { do: "key", key: "Space" })).risk).toBe("commit"); // "Approve all"
    await page.frameLocator("#V1").locator("#l").focus();
    expect((await webguiAssessInFrame(f, { do: "key", key: "Space" })).risk).toBe("navigate"); // "Show details"
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  });

  /** A screen with one HTML viewer that shows `html` (single quotes only). */
  const viewerPage = (html: string) => `<!doctype html><html lang="en"><body>
<div id="cuaheader" lsdata="{1:'Change\\x20Synthetic\\x20Order'}">Change Synthetic Order</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Save (Ctrl+S)" lsdata="{0:'Save',19:'CTRL_S',28:${sid("wnd[0]/tbar[0]/btn[11]", "GuiButton")}}">Save</div>
<iframe id="V1" style="width:300px;height:160px" lsdata="{0:'x',20:${sid("wnd[0]/usr/cntlHTML/shellcont/shell", "GuiHtmlViewer")}}" srcdoc="${html}"></iframe>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{0:'abc',1:'Transaction',13:'ZT02'}"></div>
</body></html>`;
  /** The server's steps for one action: assess, decide with writing off (or on), act. "not run" when the guard refuses it. */
  const guarded = async (f: Frame, raw: unknown, write: "on" | "off" = "off"): Promise<string> => {
    const a = normalizeAction(raw);
    if (!decide(policyFromEnv({ SAP_WRITE: write }), a, await webguiAssessInFrame(f, a)).run) return "not run";
    return webguiActInFrame(f, a).catch((e: Error) => `refused: ${e.message}`);
  };
  /** Counters the viewer's page keeps in the window around it. */
  const counted = (p: Page) => p.evaluate(() => JSON.stringify(window, ["clicks", "submits", "lone", "found", "changes"]));

  test("focus and f4 on an element of an HTML viewer click nothing, also with writing off (Fiori's Web GUI frames take the same path)", async () => {
    const p = await newPage();
    await p.setContent(viewerPage("<button id='go' onclick='parent.clicks=(parent.clicks||0)+1'>Approve all</button><a id='off' href='#x' onclick='parent.clicks=(parent.clicks||0)+1;return false'>Log off</a>"));
    const f = p.mainFrame();
    const run = (raw: unknown) => guarded(f, raw);
    expect(await run({ do: "press", id: "html[1]" })).toBe("not run"); // "Approve all"
    expect(await run({ do: "press", id: "html[2]" })).toBe("not run"); // "Log off"
    expect(await run({ do: "focus", id: "html[1]" })).toBe("focus wnd[0]/usr/cntlHTML/shellcont/shell/html[1]");
    // An element of another viewer, gone since: never the element with its number in the viewer that is here.
    for (const id of ["cntlOLD/shell/html[1]", "wnd[0]/usr/cntlOLD/shellcont/shell/html[1]"]) expect(await refusal(webguiActInFrame(f, { do: "press", id }))).toContain(`no HTML viewer control ${id} on this screen`);
    expect(await p.frameLocator("#V1").locator("#go").evaluate((e) => e === document.activeElement)).toBe(true);
    // Enter or Space would press it now: they are rated by the button that has the focus.
    expect(await run({ do: "key", key: "Space" })).toBe("not run");
    expect(await run({ do: "focus", id: "html[2]" })).toBe("focus wnd[0]/usr/cntlHTML/shellcont/shell/html[2]");
    for (const id of ["html[1]", "html[2]"]) expect(await run({ do: "f4", id })).toContain(`refused: wnd[0]/usr/cntlHTML/shellcont/shell/${id} is in an HTML viewer, which has no value help`);
    expect(await p.evaluate(() => (window as unknown as { clicks?: number }).clicks)).toBeUndefined();
    await p.close();
  });

  test("a click on an HTML viewer itself is never made: it would land on whatever its page shows in the middle", async () => {
    const p = await newPage();
    await p.setContent(viewerPage("<body style='margin:0'><button style='width:100%;height:100vh' onclick='parent.clicks=(parent.clicks||0)+1'>Approve all</button></body>"));
    const f = p.mainFrame();
    const viewer = "wnd[0]/usr/cntlHTML/shellcont/shell";
    for (const d of ["press", "select", "dblclick"]) {
      // Writing off: the guard refuses it. Writing on: the reader does, and says what to press instead.
      expect([d, await guarded(f, { do: d, id: viewer })]).toEqual([d, "not run"]);
      expect([d, await guarded(f, { do: d, id: "cntlHTML/shellcont/shell" }, "on")]).toEqual([
        d,
        `refused: ${viewer} is an HTML viewer: "${d}" on it would click whatever its page shows in the middle. Press one of its elements by its html[n] id, as sap_look lists them.`,
      ]);
    }
    expect(await guarded(f, { do: "focus", id: viewer })).toBe(`focus ${viewer}`);
    expect(await counted(p)).toBe("{}");
    await p.close();
  });

  test("Enter in a field of a form of an HTML viewer goes to the field's own page: with writing off it submits nothing", async () => {
    const p = await newPage();
    await p.setContent(
      viewerPage(
        [
          "<form onsubmit='parent.submits=(parent.submits||0)+1;return false'><input id='q' title='Comment'><button onclick='parent.clicks=(parent.clicks||0)+1'>Approve all</button></form>",
          "<form onsubmit='parent.lone=(parent.lone||0)+1;return false'><input id='l' title='Lone field'></form>",
          "<form onsubmit='parent.found=(parent.found||0)+1;return false'><input id='s' title='Find'><input type='submit' value='Search'></form>",
          "<select id='c' title='Action' onchange='parent.changes=(parent.changes||0)+1'><option value='A'>Approve</option><option value=''>-</option></select>",
        ].join(""),
      ),
    );
    const f = p.mainFrame();
    const enter = { do: "key", key: "Enter" };
    // The field of the form with "Approve all": focused, or typed into with writing on (the focus stays in it).
    expect(await guarded(f, { do: "focus", id: "html[1]" })).toBe("focus wnd[0]/usr/cntlHTML/shellcont/shell/html[1]");
    expect(await guarded(f, enter)).toBe("not run");
    expect(await guarded(f, { do: "set", id: "html[1]", value: "x" })).toBe("not run");
    expect(await guarded(f, { do: "set", id: "html[1]", value: "x" }, "on")).toStartWith("set wnd[0]/usr/cntlHTML/shellcont/shell/html[1]");
    expect(await guarded(f, enter)).toBe("not run");
    // The only field of a form without a button: Enter submits that form too.
    expect(await guarded(f, { do: "focus", id: "html[3]" })).toBe("focus wnd[0]/usr/cntlHTML/shellcont/shell/html[3]");
    expect(await guarded(f, enter)).toBe("not run");
    expect(await counted(p)).toBe("{}");
    // A dropdown asked for its entries lists them, and chooses none.
    expect(await guarded(f, { do: "combo", id: "html[6]" })).toBe("wnd[0]/usr/cntlHTML/shellcont/shell/html[6] has 2 entries: A:Approve, :-");
    expect(await counted(p)).toBe("{}");
    // A form whose button only searches: the field's own keydown listener fires first, so it is not submitted either.
    expect(await guarded(f, { do: "focus", id: "html[4]" })).toBe("focus wnd[0]/usr/cntlHTML/shellcont/shell/html[4]");
    expect(await guarded(f, enter)).toBe("not run");
    expect(await counted(p)).toBe("{}");
    await p.close();
  });

  test("keys on an element of an HTML viewer whose listeners post (addEventListener): with writing off none runs, in a popup too", async () => {
    const post = "parent.posts=(parent.posts||0)+1";
    const listen = (id: string, ev: string) => `document.getElementById('${id}').addEventListener('${ev}',function(){${post}})`;
    const body = [
      "<form onsubmit='return false'><input id='q' title='Query'><input type='submit' value='Search'></form>",
      "<div onclick='0'><input id='d' value='Display' title='Wrapped'></div>",
      "<input type='checkbox' id='c' title='Release'>",
      `<script>${listen("q", "keydown")};${listen("d", "keydown")};${listen("c", "click")}</script>`,
    ].join("");
    // The viewer on the main window: Enter in a form field, Enter and Space in a field inside a wrapper with onclick.
    const p = await newPage();
    await p.setContent(viewerPage(body));
    const f = p.mainFrame();
    for (const [id, key] of [["html[1]", "Enter"], ["html[3]", "Enter"], ["html[3]", "Space"], ["html[4]", "Space"]] as const) {
      expect(await guarded(f, { do: "focus", id })).toStartWith("focus ");
      expect([id, key, await guarded(f, { do: "key", key })]).toEqual([id, key, "not run"]);
    }
    expect(await p.evaluate(() => (window as unknown as { posts?: number }).posts ?? 0)).toBe(0);
    await p.close();
    // The same viewer in a popup (wnd[1]): Space, Tab and the arrows have no button of the popup, so they reach the element.
    const q = await newPage();
    await q.setContent(`<!doctype html><html lang="en"><body>
<div id="cuaheader" lsdata="{1:'Change\\x20Synthetic\\x20Order'}">Change Synthetic Order</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div ct="PW" id="P1" style="position:absolute;z-index:6;top:100px;left:20px;width:500px" lsdata="{0:'x',5:${sid("wnd[1]", "GuiModalWindow", 1)}}"><span class="urPWTitleText" id="P1-ttltxt">Long text</span>
<iframe id="V1" style="width:400px;height:160px" lsdata="{0:'x',20:${sid("wnd[1]/usr/cntlHTML/shellcont/shell", "GuiHtmlViewer", 1)}}" srcdoc="${body}"></iframe>
<div tabindex="0" lsdata="{0:'Continue',19:'ENTER',28:${sid("wnd[1]/tbar[0]/btn[0]", "GuiButton", 1)}}" title="Continue (Enter)">Continue</div>
</div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{0:'abc',1:'Transaction',13:'ZT02'}"></div>
</body></html>`);
    const g = q.mainFrame();
    for (const [id, key] of [["html[4]", "Space"], ["html[3]", "Tab"], ["html[3]", "ArrowDown"], ["html[1]", "F2"]] as const) {
      expect(await guarded(g, { do: "focus", id })).toStartWith("focus ");
      expect([id, key, await guarded(g, { do: "key", key })]).toEqual([id, key, "not run"]);
    }
    expect(await q.evaluate(() => (window as unknown as { posts?: number }).posts ?? 0)).toBe(0);
    await q.close();
  });

  test("an element of an HTML viewer whose id holds a quote is read: the view is not blanked", async () => {
    const p = await newPage();
    await p.setContent(viewerPage("<label for='q&quot;1'>Quantity</label><input id='q&quot;1'><a href='#x'>Show details</a>"));
    const view = (await webguiLookInFrame(p.mainFrame(), false)) ?? "";
    expect(view).toContain('html[1]  field  Quantity = ""  (edit)');
    expect(view).toContain("html[2]  link  Show details");
    await p.close();
  });

  test("an element of an HTML viewer whose own events post: with writing off nothing that fires them runs", async () => {
    const p = await newPage();
    const post = "parent.clicks=(parent.clicks||0)+1";
    await p.setContent(
      viewerPage(
        [
          `<form onsubmit='${post};return false'><select id='s' title='Decision' onchange='this.form.requestSubmit()'><option value=''>-</option><option value='A'>Approve</option></select></form>`,
          `<input type='checkbox' id='c' title='Release' onclick='${post}'>`,
          `<input id='k' title='Scan' onkeydown='if(event.key==&quot;Enter&quot;){${post}}'>`,
          `<input id='q' title='Quantity' onchange='${post}'>`,
          `<input type='radio' name='r' id='r' title='Post now' onclick='${post}'>`,
        ].join(""),
      ),
    );
    const f = p.mainFrame();
    expect(await guarded(f, { do: "combo", id: "html[1]", key: "A" })).toBe("not run");
    expect(await guarded(f, { do: "check", id: "html[2]", value: true })).toBe("not run");
    expect(await guarded(f, { do: "press", id: "html[2]" })).toBe("not run");
    expect(await guarded(f, { do: "select", id: "html[5]" })).toBe("not run");
    // A field outside any form whose keydown posts on Enter: the focus is a read, the key is not.
    expect(await guarded(f, { do: "focus", id: "html[3]" })).toBe("focus wnd[0]/usr/cntlHTML/shellcont/shell/html[3]");
    expect(await guarded(f, { do: "key", key: "Enter" })).toBe("not run");
    // Typing fires the field's change when the focus leaves it, at the next action.
    expect(await guarded(f, { do: "set", id: "html[4]", value: "7" })).toBe("not run");
    // Reading the viewer still works: the dropdown's entries, the view.
    expect(await guarded(f, { do: "combo", id: "html[1]" })).toBe("wnd[0]/usr/cntlHTML/shellcont/shell/html[1] has 2 entries: :-, A:Approve");
    expect(await webguiLookInFrame(f, false)).toContain("html[2]  checkbox  [ ] Release");
    expect(await counted(p)).toBe("{}");
    await p.close();
  });

  test("Enter on a Yes / No popup with the focus on no answer presses nothing, and names the answers", async () => {
    const f = page.mainFrame();
    await page.locator("#F1").focus();
    const r = await refusal(webguiActInFrame(f, { do: "key", key: 0 }));
    expect(r).toContain("would press its default answer");
    expect(r).toContain('wnd[1]/usr/btnSPOP-OPTION1 "Yes"');
    expect(r).toContain('wnd[1]/usr/btnSPOP-OPTION2 "No"');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  });

  test("Enter on a Yes / No popup is refused also when SAP has put the focus on an answer (KEY-03)", async () => {
    const f = page.mainFrame();
    await page.locator("#YES").focus();
    for (const key of [0, "Enter"]) {
      // The guard's step and the action itself: both say it, so it holds with writing on and off.
      for (const r of [await refusal(webguiAssessInFrame(f, { do: "key", key })), await refusal(webguiActInFrame(f, { do: "key", key }))]) {
        expect(r).toContain('would press the answer SAP has put the focus on (wnd[1]/usr/btnSPOP-OPTION1 "Yes")');
        expect(r).toContain('press the answer you mean by its id: wnd[1]/usr/btnSPOP-OPTION1 "Yes", wnd[1]/usr/btnSPOP-OPTION2 "No"');
      }
    }
    expect(await page.evaluate(() => (window as unknown as { yes?: number }).yes)).toBeUndefined();
    // The answer pressed by its id is still rated for what it does: Yes on a save question writes.
    expect((await webguiAssessInFrame(f, { do: "press", id: "btnSPOP-OPTION1" })).risk).toBe("commit");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  });

  test("the logon page: nothing is read out, and every action is refused", async () => {
    const logon = await newPage();
    await logon.setContent(
      `<html lang="en"><head><title>Logon</title></head><body><form name="loginForm"><input id="sap-user" name="sap-user" value="ME"><input id="sap-password" name="sap-password" type="password" value="hunter5"><input type="submit" id="LOGON_BUTTON" value="Log On" onclick="window.sent=1;return false"></form></body></html>`,
    );
    const f = logon.mainFrame();
    expect(await logon.evaluate(extractFacts)).toMatchObject({ webgui: false, logon: true });
    for (const action of [
      { do: "set", id: "sap-user", value: "X" },
      { do: "key", key: 0 },
      { do: "press", id: "LOGON_BUTTON" },
      { do: "okcode", value: "/nVA03" },
    ]) {
      expect(await refusal(webguiActInFrame(f, action))).toContain("This server never logs on; log on yourself, then ask again");
      expect(await refusal(webguiAssessInFrame(f, action))).toContain("This server never logs on; log on yourself, then ask again");
    }
    expect(await logon.locator("#sap-user").inputValue()).toBe("ME");
    expect(await logon.evaluate(() => (window as unknown as { sent?: number }).sent)).toBeUndefined();
    await logon.close();
  });

  test("the logon screen inside Web GUI (program SAPMSYST) is refused too, and its view holds no field", async () => {
    const inner = await newPage();
    await inner.setContent(
      `<html lang="en"><body><div id="cuaheader" lsdata="{1:'SAP'}">SAP</div><input id="ToolbarOkCode" lsdata="{0:'x',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<input id="U" value="ME" lsdata="{0:'x',20:${sid("wnd[0]/usr/txtRSYST-BNAME", "GuiTextField")}}"><input id="P" type="password" value="hunter6" lsdata="{0:'x',20:${sid("wnd[0]/usr/pwdRSYST-BCODE", "GuiPasswordField")}}">
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{0:'abc',1:'Screen',13:'SAPMSYST/0020'}"></div></body></html>`,
    );
    const f = inner.mainFrame();
    const view = (await webguiLookInFrame(f, false)) ?? "";
    expect(view).toContain("NOTE this is the SAP logon screen. This server never logs on");
    expect(view).not.toContain("hunter6");
    expect(view).not.toContain("RSYST");
    expect(await refusal(webguiActInFrame(f, { do: "set", id: "txtRSYST-BNAME", value: "X" }))).toContain("never logs on");
    expect(await refusal(webguiAssessInFrame(f, { do: "key", key: 0 }))).toContain("never logs on");
    expect(await inner.locator("#U").inputValue()).toBe("ME");
    await inner.close();
  });

  test("the logon language comes from the address, then from the page", async () => {
    expect((await page.evaluate(extractFacts)).language).toBe("en");
    const other = await newPage();
    await other.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: '<html lang="en"><body><input id="ToolbarOkCode" lsdata="{0:\'x\'}"></body></html>' }));
    await other.goto("http://sap.test/sap/bc/gui/sap/its/webgui?sap-client=100&sap-language=JA");
    expect((await other.evaluate(extractFacts)).language).toBe("JA");
    await other.close();
  });

  test("a page that is not Web GUI gives null", async () => {
    const other = await newPage();
    await other.setContent("<html><body><input id='q'></body></html>");
    expect(await webguiLookInFrame(other.mainFrame(), true)).toBeNull();
    await other.close();
  });
});

// A popup whose toolbar buttons name no key: only their ids bind btn[8] and btn[12] to virtual keys 8 and 12.
const KEY_POPUP = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Change\\x20Synthetic\\x20Order'}">Change Synthetic Order</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Save (Ctrl+S)" lsdata="{0:'Save',19:'CTRL_S',28:${sid("wnd[0]/tbar[0]/btn[11]", "GuiButton")}}">Save</div>
<div id="urPopupWindowBlockLayer" style="position:fixed;left:0;top:0;width:100%;height:100%;z-index:5"></div>
<div ct="PW" id="POP" style="position:absolute;z-index:6;top:200px;left:20px;width:400px" lsdata="{0:'x',13:${sid("wnd[1]", "GuiModalWindow", 1)}}"><span class="urPWTitleText">Items</span>
<span ct="L" lsdata="{3:'Items\\x20to\\x20process',19:${sid("wnd[1]/usr/txtX", "GuiLabel", 1)}}">Items to process</span>
<div tabindex="0" onclick="window.hits.push('post')" lsdata="{0:'Post',28:${sid("wnd[1]/tbar[0]/btn[8]", "GuiButton", 1)}}">Post</div>
<div tabindex="0" onclick="window.hits.push('cancel document')" lsdata="{0:'Cancel\\x20document',28:${sid("wnd[1]/tbar[0]/btn[12]", "GuiButton", 1)}}">Cancel document</div>
</div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'ZT02'}"></div>
<script>window.hits = []; window.oLS = { n: 0, bLocked: function () { return false; } };</script>
</body></html>`;

describe.skipIf(!exe)("a key spelled out, on a popup, in a browser", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await sharedChrome();
  });
  const open = async (): Promise<Page> => {
    const p = await (await browser.newContext()).newPage();
    await p.route("**/*", (r) => (r.request().method() === "POST" ? r.fulfill({ contentType: "text/plain", body: "ok" }) : r.fulfill({ contentType: "text/html", body: KEY_POPUP })));
    await p.goto("http://sap.test/sap/bc/gui/sap/its/webgui?sap-client=100");
    fastWebGuiFrame(p.mainFrame());
    return p;
  };
  const run = async (f: Frame, raw: unknown, write: "on" | "off"): Promise<string> => {
    const a = normalizeAction(raw);
    if (!decide(policyFromEnv({ SAP_WRITE: write }), a, await webguiAssessInFrame(f, a)).run) return "not run";
    return webguiActInFrame(f, a).catch((e: Error) => `refused: ${e.message}`);
  };

  test("writing off: 8 and F8 (btn[8] Post), 12, Escape and F12 (btn[12] Cancel document) are refused, and nothing is pressed", async () => {
    const p = await open();
    for (const key of [8, "F8", 12, "Escape", "F12"]) expect([key, await run(p.mainFrame(), { do: "key", key }, "off")]).toEqual([key, "not run"]);
    expect(await p.evaluate(() => (window as unknown as { hits: string[] }).hits)).toEqual([]);
    await p.context().close();
  });

  test("writing on: F8 presses btn[8] by its id, as 8 does", async () => {
    const p = await open();
    // (The page is not Web GUI: nothing changes after the click, and the answer says so on its next line.)
    expect((await run(p.mainFrame(), { do: "key", key: "F8" }, "on")).split("\n")[0]).toBe('key F8 (pressed wnd[1]/tbar[0]/btn[8] "Post")');
    expect(await p.evaluate(() => (window as unknown as { hits: string[] }).hits)).toEqual(["post"]);
    await p.context().close();
  });
});
