/**
 * The ABAP Debugger in Web GUI (debugger.ts). Synthetic screens only. The browser part needs a Chrome:
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/webgui/debugger.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { ActionError } from "../../src/core/types.js";
import { isDebuggerScreen } from "../../src/core/words.js";
import { assessAction } from "../../src/webgui/assess.js";
import { debuggerView, WEBGUI_DEBUG_NOTE, WEBGUI_IN_DEBUGGER } from "../../src/webgui/debugger.js";
import { webguiActInFrame, webguiAssessInFrame, webguiLookInFrame } from "../../src/webgui/index.js";
import { fastWebGuiFrame, openTestPage } from "../helpers/shared-chrome.js";

const DEBUGGER_VIEW = [
  "TRANSACTION S000  PROGRAM RSTPDAMAIN  SCREEN 101  SYSTEM XYZ (100)  USER TESTER",
  'WINDOW wnd[0]  "ABAP Debugger(1)  (Exclusive)"',
  "okcd  command-field",
  'txtDYNPRO_INFO-PROGRAM  field  Program = "ZPROG"',
].join("\n");

const VA03 = [
  "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 102  SYSTEM XYZ (100)  USER TESTER",
  'WINDOW wnd[0]  "Display Sales Order: Initial Screen"',
  "okcd  command-field",
  'ctxtVBAK-VBELN  field  Order = ""  (edit)',
].join("\n");

/** The classic debugger (SAPMSSY3) takes over the debugged tab; its title here is in another logon language. */
const CLASSIC_VIEW = [
  "TRANSACTION VA03  PROGRAM SAPMSSY3  SCREEN 131  SYSTEM XYZ (100)  USER TESTER",
  'WINDOW wnd[0]  "Fehlersuche"',
  "okcd  command-field",
].join("\n");

describe("the ABAP Debugger's screen", () => {
  test("is known by its program, new or classic, in any logon language; by its window's title only where the program is not said", () => {
    expect(isDebuggerScreen("RSTPDAMAIN")).toBe(true);
    expect(isDebuggerScreen("SAPMSSY3", "Fehlersuche")).toBe(true);
    expect(isDebuggerScreen("sapmssy3")).toBe(true);
    expect(isDebuggerScreen("", "ABAP Debugger(2)  (Exclusive)")).toBe(true);
    expect(isDebuggerScreen("SAPMV45A", "Display Sales Order: Initial Screen")).toBe(false);
    expect(isDebuggerScreen("ZPROG", "Settings of the ABAP Debugger")).toBe(false);
    expect(isDebuggerScreen("ZPROG", "ABAP Debugger settings")).toBe(false);
    expect(debuggerView(DEBUGGER_VIEW)).toBe(true);
    expect(debuggerView(DEBUGGER_VIEW.replace("RSTPDAMAIN", ""))).toBe(true);
    expect(debuggerView(CLASSIC_VIEW)).toBe(true);
    expect(debuggerView(VA03)).toBe(false);
  });

  test("/h in Web GUI stays a write: refused with writing off", () => {
    const a = assessAction({ do: "okcode", value: "/h" }, VA03, []);
    expect(a.risk).toBe("commit");
    const v = decide(policyFromEnv({ SAP_WRITE: "off" }), { do: "okcode", value: "/h" }, a);
    expect(v.run ? "" : v.refused).toContain("/h was not sent: it switches on the ABAP Debugger");
  });

  test("the note said with /h in Web GUI is short and says how to tell", () => {
    expect(WEBGUI_DEBUG_NOTE).toBe("(Web GUI may not stop in the debugger; if the next step answers as usual, it did not.)");
  });

  test("the refusal says the agent only reads the debugger in Web GUI, and the user steps it", () => {
    expect(WEBGUI_IN_DEBUGGER).toContain("only reads it here (sap_look); the user steps it");
  });
});

const exe = process.env.SAP_TEST_CHROME;
const sid = (id: string, type: string) => `{ModalNo:0,SID:'${id}',Type:'${type}'}`;
const POS = "wnd[0]/usr/ssubTPDAMAIN:SAPLSTPDA_CARRIER:0100/subSUB_PRG_INFO:SAPLSTPDA_CARRIER:0502/txtDYNPRO_INFO-";
const sysinfo = (program: string, transaction: string) => `
<div id="sysInfoAreaMenuItemSAPITS_MBAR_SYSTEM" lsdata="{0:'abc',1:'System',13:'XYZ\\x20(100)'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_CLIENT" lsdata="{0:'abc',1:'Client',13:'100'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_USER" lsdata="{0:'abc',1:'User',13:'TESTER'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{0:'abc',1:'Screen',13:'${program}'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{0:'abc',1:'Transaction',13:'${transaction}'}"></div>`;

/** A made-up new debugger (RSTPDAMAIN) in Web GUI's markup: its title, its program, and its position fields. */
const DEBUGGER_PAGE = `<!doctype html><html lang="en"><head><title>ABAP Debugger</title></head><body>
<div id="cuaheader" lsdata="{1:'ABAP\\x20Debugger(1)\\x20\\x20(Exclusive)'}">ABAP Debugger(1)  (Exclusive)</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Continue (F8)" lsdata="{0:'Continue',19:'F8',28:${sid("wnd[0]/tbar[1]/btn[8]", "GuiButton")}}">Continue</div>
<input id="P1" value="ZPROG" readonly lsdata="{0:'x',20:${sid(`${POS}PROGRAM`, "GuiTextField")}}">
<input id="P2" value="0200" readonly lsdata="{0:'x',20:${sid(`${POS}DYNPNR`, "GuiTextField")}}">
${sysinfo("RSTPDAMAIN/0101", "S000")}
</body></html>`;

/** A made-up classic debugger (SAPMSSY3): in the debugged tab itself, its title in another logon language. */
const CLASSIC_PAGE = `<!doctype html><html lang="de"><head><title>Fehlersuche</title></head><body>
<div id="cuaheader" lsdata="{1:'Fehlersuche'}">Fehlersuche</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Weiter (F8)" lsdata="{0:'Weiter',19:'F8',28:${sid("wnd[0]/tbar[1]/btn[8]", "GuiButton")}}">Weiter</div>
${sysinfo("SAPMSSY3/0131", "VA03")}
</body></html>`;

describe.skipIf(!exe)("the ABAP Debugger in a browser", () => {
  let context: BrowserContext;
  let page: Page;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    fastWebGuiFrame(page.mainFrame());
  });
  afterAll(async () => {
    await context?.close();
  });

  for (const [name, html, program] of [
    ["the new debugger", DEBUGGER_PAGE, "RSTPDAMAIN"],
    ["the classic debugger, in the debugged tab", CLASSIC_PAGE, "SAPMSSY3"],
  ] as const) {
    test(`${name}: sap_look reads it, and every action in it is refused, with writing on or off, before anything reaches the page`, async () => {
      await page.setContent(html);
      const view = (await webguiLookInFrame(page.mainFrame(), false)) ?? "";
      expect(view).toContain(program);
      for (const action of [{ do: "key" as const, key: "F8" }, { do: "press" as const, id: "wnd[0]/tbar[1]/btn[8]" }, { do: "okcode" as const, value: "/n" }]) {
        // assess runs before the guard decides, so the refusal does not depend on SAP_WRITE; act checks again itself.
        const judged = await webguiAssessInFrame(page.mainFrame(), action).then(() => "judged", (e: unknown) => e);
        expect(judged).toBeInstanceOf(ActionError);
        expect((judged as Error).message).toBe(WEBGUI_IN_DEBUGGER);
        const acted = await webguiActInFrame(page.mainFrame(), action).then(() => "acted", (e: unknown) => e);
        expect((acted as Error).message).toBe(WEBGUI_IN_DEBUGGER);
      }
    });
  }
});

/** A screen whose button sends a step that never comes back: the click locks the page for good, and counts. */
const EXECUTE_PAGE = `<!doctype html><html lang="en"><head><title>Report</title>
<script>window.clicks = 0; window.held = false; window.oLS = { bLocked: () => window.held };</script></head><body>
<div id="cuaheader" lsdata="{1:'Synthetic\\x20Report'}">Synthetic Report</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div id="B8" title="Execute (F8)" onclick="window.clicks++; window.held = true" lsdata="{0:'Execute',19:'F8',28:${sid("wnd[0]/tbar[1]/btn[8]", "GuiButton")}}">Execute</div>
${sysinfo("ZREPORT/1000", "ZT08")}
</body></html>`;

describe.skipIf(!exe)("a press whose step outlasts the wait", () => {
  let context: BrowserContext;
  let page: Page;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    await page.setContent(EXECUTE_PAGE);
    fastWebGuiFrame(page.mainFrame());
  });
  afterAll(async () => {
    await context?.close();
  });

  test("is clicked once: the wait's answer is said, and the button is not pressed again", async () => {
    const out = await webguiActInFrame(page.mainFrame(), { do: "press", id: "wnd[0]/tbar[1]/btn[8]", timeout: 1 }).then(
      (r) => r,
      (e: unknown) => e as Error,
    );
    const text = out instanceof Error ? out.message : JSON.stringify(out);
    expect(text).toContain("SAP was still working after 1 s");
    expect(await page.evaluate(() => (window as unknown as { clicks: number }).clicks)).toBe(1);
  }, 30_000);
});
