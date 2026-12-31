/**
 * A tab strip on Web GUI (bench 2026-12-06: MD-05 s4, O2C-02/07 ecc, P2P-06 ecc). The compact view prints
 * `tabsTS  tabs  Sales {tabpT\01} (selected), Shipping {tabpT\02}`: the strip's handle is read with sap_look,
 * and a select on it with a tab's id or title selects that tab, judged as that tab. A select on the strip
 * itself clicked nothing and answered "selected"; now it names the tabs. Needs SAP_TEST_CHROME.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { asJudged, decide, policyFromEnv } from "../../../src/guard/guard.js";
import { ActionError } from "../../../src/core/types.js";
import { webguiActInFrame, webguiAssessInFrame, webguiSessionOf } from "../../../src/surfaces/webgui/index.js";
import { view } from "../../../src/surfaces/webgui/reader.js";
import { tabOfStrip } from "../../../src/surfaces/webgui/screen.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string, modal = 0) => `{ModalNo:${modal},SID:'${id}',Type:'${type}'}`;

const FULL = [
  "TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 0100",
  'WINDOW wnd[0]  "Synthetic"',
  "wnd[0]/usr/tabsTS/tabpT\\01  tab  Sales (selected)",
  "wnd[0]/usr/tabsTS/tabpT\\02  tab  Shipping",
  "wnd[0]/usr/tabsTS/tabpT\\03  tab  MRP 1",
  'wnd[0]/usr/tabsTS/tabpT\\01/ssubBODY:ZPROG:0200/ctxtZHDR-TYPE  field  Order Type = "AB"  (edit)',
].join("\n");

describe("tabOfStrip (pure)", () => {
  test("a select on the strip means the tab its value names: by id, full id or title", () => {
    expect(tabOfStrip(FULL, { do: "select", id: "tabsTS", value: "tabpT\\02" })).toBe("wnd[0]/usr/tabsTS/tabpT\\02");
    expect(tabOfStrip(FULL, { do: "select", id: "tabsTS", value: "wnd[0]/usr/tabsTS/tabpT\\03" })).toBe("wnd[0]/usr/tabsTS/tabpT\\03");
    expect(tabOfStrip(FULL, { do: "select", id: "tabsTS", value: "mrp 1" })).toBe("wnd[0]/usr/tabsTS/tabpT\\03");
    expect(tabOfStrip(FULL, { do: "press", id: "wnd[0]/usr/tabsTS", value: "Shipping" })).toBe("wnd[0]/usr/tabsTS/tabpT\\02");
  });

  test("a strip with no tab named is refused with its tabs, never selected", () => {
    let msg = "";
    try {
      tabOfStrip(FULL, { do: "select", id: "tabsTS" });
    } catch (e) {
      msg = e instanceof ActionError ? e.message : String(e);
    }
    expect(msg).toBe('tabsTS is a tab strip: select one of its tabs by its id, e.g. {"do":"select","id":"tabpT\\02"}. Tabs: tabpT\\01 Sales (selected), tabpT\\02 Shipping, tabpT\\03 MRP 1.');
    expect(() => tabOfStrip(FULL, { do: "select", id: "tabsTS", value: "Billing" })).toThrow('tabsTS is a tab strip with no tab "Billing"');
  });

  test("a tab's own id, another control or another verb is left alone", () => {
    expect(tabOfStrip(FULL, { do: "select", id: "tabpT\\02" })).toBeUndefined();
    expect(tabOfStrip(FULL, { do: "set", id: "tabsTS", value: "x" })).toBeUndefined();
    expect(tabOfStrip(FULL, { do: "select", id: "ctxtZHDR-TYPE" })).toBeUndefined();
  });
});

const PAGE = `<!doctype html><html lang="en"><body>
<div id="cuaheader" lsdata="{1:'Synthetic\\x20Tabs'}">Synthetic Tabs</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Save (Ctrl+S)" onclick="window.saved=1" lsdata="{0:'Save',19:'CTRL_S',28:${sid("wnd[0]/tbar[0]/btn[11]", "GuiButton")}}">Save</div>
<div title="Back (F3)" lsdata="{0:'Back',19:'F3',28:${sid("wnd[0]/tbar[0]/btn[3]", "GuiButton")}}">Back</div>
<div id="TS" lsdata="{0:'x',9:${sid("wnd[0]/usr/tabsTS", "GuiTabStrip")}}">
<span id="T1" aria-selected="true" onclick="window.tab='T1'" lsdata="{2:'Sales',9:${sid("wnd[0]/usr/tabsTS/tabpT\\\\01", "GuiTab")}}">Sales</span>
<span id="T2" onclick="window.tab='T2'" lsdata="{2:'Shipping',9:${sid("wnd[0]/usr/tabsTS/tabpT\\\\02", "GuiTab")}}">Shipping</span>
<input id="F1" title="Order Type" value="AB" lsdata="{0:'x',20:${sid("wnd[0]/usr/tabsTS/tabpT\\\\01/ssubBODY:ZPROG:0200/ctxtZHDR-TYPE", "GuiCTextField")}}">
</div>
<label id="LK" lsdata="{1:'FK',3:'Customer\\x20account',19:${sid("wnd[0]/usr/lblDD_KUNNR-LOW", "GuiLabel")}}">Customer account</label>
<input id="FK" value="" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtDD_KUNNR-LOW", "GuiCTextField")}}">
<span id="C1" class="lsCheckBox" lsdata="{4:'Open\\x20items',9:${sid("wnd[0]/usr/chkZSEL-OPEN", "GuiCheckBox")}}">Open items</span>
<span id="R1" class="lsRadioButton" onclick="window.radio='R1'" lsdata="{4:'Detailed\\x20list',9:${sid("wnd[0]/usr/radZSEL-DETAIL", "GuiRadioButton")}}">Detailed list</span>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{0:'abc',1:'Transaction',13:'ZT01'}"></div>
</body></html>`;

describe.skipIf(!exe)("a tab strip in the page", () => {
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

  test("sap_look reads the strip by the handle the compact view prints: its tabs and the open tab's fields", async () => {
    const s = webguiSessionOf(page.mainFrame());
    const compactView = await view(s, { compact: true });
    expect(compactView).toContain("tabsTS  tabs  Sales {tabpT\\01} (selected), Shipping {tabpT\\02}");
    const strip = await view(s, { compact: false, id: "tabsTS" });
    expect(strip).toContain("wnd[0]/usr/tabsTS/tabpT\\02  tab  Shipping");
    expect(strip).toContain('wnd[0]/usr/tabsTS/tabpT\\01/ssubBODY:ZPROG:0200/ctxtZHDR-TYPE  field  Order Type = "AB"  (edit)');
    // The standard toolbar the compact view prints as "tbar[0]  toolbar": read the same way.
    expect(await view(s, { compact: false, id: "tbar[0]" })).toContain("wnd[0]/tbar[0]/btn[3]  button  Back (F3)");
  });

  test("select on the strip with a tab's title: the tab is judged and clicked (writing off), never the strip", async () => {
    const f = page.mainFrame();
    await page.evaluate("window.tab = undefined");
    const action = { do: "select", id: "tabsTS", value: "Shipping" } as const;
    const assessment = await webguiAssessInFrame(f, action);
    expect(assessment.resolved).toBe("wnd[0]/usr/tabsTS/tabpT\\02");
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), action, assessment)).toEqual({ run: true });
    const done = await webguiActInFrame(f, asJudged(action, assessment));
    expect(done).toContain("selected wnd[0]/usr/tabsTS/tabpT\\02");
    expect(await page.evaluate("window.tab")).toBe("T2");
    expect(await page.evaluate("window.saved")).toBeUndefined();
  });

  test("press on the strip with a tab's title: the tab is selected (select's path, a lost click is made again)", async () => {
    const f = page.mainFrame();
    await page.evaluate("window.tab = undefined");
    const action = { do: "press", id: "tabsTS", value: "Shipping" } as const;
    const assessment = await webguiAssessInFrame(f, action);
    expect(assessment.resolved).toBe("wnd[0]/usr/tabsTS/tabpT\\02");
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), action, assessment)).toEqual({ run: true });
    const done = await webguiActInFrame(f, asJudged(action, assessment));
    expect(done).toContain("selected wnd[0]/usr/tabsTS/tabpT\\02");
    expect(done).not.toContain("pressed");
    expect(await page.evaluate("window.tab")).toBe("T2");
    expect(await page.evaluate("window.saved")).toBeUndefined();
  });

  test("select on the strip with no tab: refused with the tabs, nothing clicked", async () => {
    const f = page.mainFrame();
    await page.evaluate("window.tab = undefined");
    const err = await webguiAssessInFrame(f, { do: "select", id: "tabsTS" }).then(
      () => "",
      (e: unknown) => (e instanceof ActionError ? e.message : String(e)),
    );
    expect(err).toContain('tabsTS is a tab strip: select one of its tabs by its id, e.g. {"do":"select","id":"tabpT\\02"}');
    const acted = await webguiActInFrame(f, { do: "select", id: "tabsTS" }).then(
      () => "",
      (e: unknown) => (e instanceof ActionError ? e.message : String(e)),
    );
    expect(acted).toContain("is a tab strip");
    expect(await page.evaluate("window.tab")).toBeUndefined();
  });

  test("press on the toolbar is refused with its buttons, not 'No control' and unrelated ids; nothing clicked", async () => {
    const f = page.mainFrame();
    const msg = (p: Promise<unknown>) =>
      p.then(
        () => "",
        (e: unknown) => (e instanceof ActionError ? e.message : String(e)),
      );
    const judged = await msg(webguiAssessInFrame(f, { do: "press", id: "tbar[0]" }));
    expect(judged).toBe("tbar[0] is a toolbar: press one of its buttons by its id. Buttons: btn[11] Save (Ctrl+S), btn[3] Back (F3).");
    expect(await msg(webguiActInFrame(f, { do: "click", id: "tbar[0]" }))).toBe(judged);
    expect(await page.evaluate("window.saved")).toBeUndefined();
  });

  test("an unknown id on an action: only ids within half their name are suggested, in assess as in the act", async () => {
    const f = page.mainFrame();
    const err = await webguiAssessInFrame(f, { do: "press", id: "btn[99]x" }).then(
      () => "",
      (e: unknown) => (e instanceof ActionError ? e.message : String(e)),
    );
    expect(err).toMatch(/^No control "btn\[99\]x" on this screen/);
    expect(err).not.toContain("tabpT");
  });

  test("the bare tab id selects the tab", async () => {
    await page.evaluate("window.tab = undefined");
    expect(await webguiActInFrame(page.mainFrame(), { do: "select", id: "tabpT\\02" })).toContain("selected wnd[0]/usr/tabsTS/tabpT\\02");
    expect(await page.evaluate("window.tab")).toBe("T2");
  });

  test("verb errors name the verb the control takes: set on a tab is select, check on a button is press", async () => {
    const f = page.mainFrame();
    const msg = (p: Promise<unknown>) =>
      p.then(
        () => "",
        (e: unknown) => (e instanceof ActionError ? e.message : String(e)),
      );
    expect(await msg(webguiActInFrame(f, { do: "set", id: "tabpT\\02", value: "x" }))).toContain('Use {"do":"select","id":"tabpT\\02"}.');
    expect(await msg(webguiActInFrame(f, { do: "check", id: "btn[3]" }))).toContain('use {"do":"press","id":"btn[3]"}.');
    expect(await msg(webguiActInFrame(f, { do: "click", id: "chkZSEL-OPEN" }))).toContain('use {"do":"check","id":"chkZSEL-OPEN","value":true}.');
  });

  test("set with true on a radio button chooses it, as check and select do (judged as either: it writes nothing)", async () => {
    const f = page.mainFrame();
    await page.evaluate("window.radio = undefined");
    const action = { do: "set", id: "radZSEL-DETAIL", value: "true" } as const;
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), action, await webguiAssessInFrame(f, action))).toEqual({ run: true });
    await webguiActInFrame(f, action).catch(() => "");
    expect(await page.evaluate("window.radio")).toBe("R1");
  });

  test("an id that names nothing: the error names the closest ids by SAP name and label (bench: KUNNR)", async () => {
    const f = page.mainFrame();
    const err = await webguiActInFrame(f, { do: "set", id: "KUNNR", value: "1000" }).then(
      () => "",
      (e: unknown) => (e instanceof ActionError ? e.message : String(e)),
    );
    expect(err).toContain('No control "KUNNR" on this screen (closest: ctxtDD_KUNNR-LOW (Customer account)');
    const look = await view(webguiSessionOf(f), { compact: false, id: "KUNNR" }).then(
      () => "",
      (e: unknown) => (e instanceof ActionError ? e.message : String(e)),
    );
    expect(look).toContain("(closest: ctxtDD_KUNNR-LOW (Customer account)");
  });
});
