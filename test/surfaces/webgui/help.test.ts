/**
 * SAP-24 on Web GUI, in a browser: a field's F1 help (sap_look id "help:<id>") read from a page built like Web GUI's
 * markup (ECC and S/4HANA 2025; values made up, no SAP data). F1 on the field opens the Performance Assistant (an HTML
 * viewer, Technical Information, Cancel); Technical Information opens its window. Each step is judged by Web GUI's own
 * guard with writes off before it runs, as the server judges it. Needs a Chrome: SAP_TEST_CHROME=/path/to/chrome.
 */
import { describe, expect } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { asJudged, decide, policyFromEnv } from "../../../src/guard/guard.js";
import { fieldHelp, type HelpSteps } from "../../../src/session/help.js";
import { messageOf } from "../../../src/core/types.js";
import { webguiActInFrame, webguiAssessInFrame, webguiLookInFrame } from "../../../src/surfaces/webgui/index.js";
import { behindPopup } from "../../../src/surfaces/webgui/popups.js";
import { concurrentTests } from "../../helpers/concurrent.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";

const exe = process.env.SAP_TEST_CHROME;
const OFF = policyFromEnv({ SAP_WRITE: "off" });
const sid = (id: string, type: string, modal = 0) => `{ModalNo:${modal},SID:'${id}',Type:'${type}'}`;

const TECH = `<div ct="PW" id="TP" style="position:absolute;top:120px;left:120px;width:400px;height:160px;background:#fff" lsdata="{0:'x',5:${sid("wnd[2]", "GuiModalWindow", 2)}}"><span id="TP-ttltxt">Technical Information</span>
<label id="TL1" lsdata="{1:'TF1',3:'Table\\x20Name',19:${sid("wnd[2]/usr/lblTCURSOR-TABNAME", "GuiLabel", 2)}}">Table Name</label><input id="TF1" readonly value="VBAK" lsdata="{0:'x',20:${sid("wnd[2]/usr/txtTCURSOR-TABNAME", "GuiTextField", 2)}}">
<label id="TL2" lsdata="{1:'TF2',3:'Data\\x20Element',19:${sid("wnd[2]/usr/lblTCURSOR-ROLLNAME", "GuiLabel", 2)}}">Data Element</label><input id="TF2" readonly value="AUART" lsdata="{0:'x',20:${sid("wnd[2]/usr/txtTCURSOR-ROLLNAME", "GuiTextField", 2)}}">
<div lsdata="{0:'Cancel',28:${sid("wnd[2]/tbar[0]/btn[12]", "GuiButton", 2)}}" onclick="document.getElementById('TP').remove();window.sent.push('cancel tech')">Cancel</div></div>`;

const HELP = `<div ct="PW" id="HP" style="position:absolute;top:60px;left:60px;width:520px;height:280px;background:#fff" lsdata="{0:'x',5:${sid("wnd[1]", "GuiModalWindow", 1)}}"><span id="HP-ttltxt">Performance Assistant</span>
<iframe id="V1" style="width:480px;height:140px" lsdata="{0:'x',20:${sid("wnd[1]/usr/cntlHELP/shellcont/shell", "GuiHtmlViewer", 1)}}" srcdoc="<h3>Sales Document Type</h3><p>A classification that distinguishes between different types of sales document.</p>"></iframe>
<div lsdata="{0:'Technical\\x20Information',28:${sid("wnd[1]/tbar[0]/btn[9]", "GuiButton", 1)}}" onclick="openTech();window.sent.push('tech')">Technical Information</div>
<div lsdata="{0:'Cancel',28:${sid("wnd[1]/tbar[0]/btn[12]", "GuiButton", 1)}}" onclick="document.getElementById('HP').remove();window.sent.push('cancel help')">Cancel</div></div>`;

const PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Create\\x20Sales\\x20Order\\x3a\\x20Initial\\x20Screen'}">Create Sales Order: Initial Screen</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div lsdata="{0:'Save',28:${sid("wnd[0]/tbar[0]/btn[11]", "GuiButton")}}" onclick="window.sent.push('SAVE')">Save</div>
<label id="L1" lsdata="{1:'F1',3:'Order\\x20Type',19:${sid("wnd[0]/usr/lblVBAK-AUART", "GuiLabel")}}">Order Type</label>
<input id="F1" value="" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtVBAK-AUART", "GuiCTextField")}}"
  onkeydown="if(event.key==='F1'){event.preventDefault();window.sent.push('F1 on '+document.activeElement.id);openHelp()}">
<script>
window.sent = [];
const openHelp = () => document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(HELP)});
const openTech = () => document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(TECH)});
</script>
</body></html>`;

// A value help's restriction popup over the screen: F1 on its field opens that field's help (wnd[2]: text, Cancel; no Technical Information).
const FIELD_HELP = `<div ct="PW" id="FH" style="position:absolute;top:120px;left:120px;width:400px;height:200px;background:#fff" lsdata="{0:'x',5:${sid("wnd[2]", "GuiModalWindow", 2)}}"><span id="FH-ttltxt" class="urPWTitleText">Performance Assistant</span>
<iframe id="V2" style="width:380px;height:100px" lsdata="{0:'x',20:${sid("wnd[2]/usr/cntlHELP/shellcont/shell", "GuiHtmlViewer", 2)}}" srcdoc="<p>Customer Number: the key of a customer.</p>"></iframe>
<div lsdata="{0:'Cancel',28:${sid("wnd[2]/tbar[0]/btn[12]", "GuiButton", 2)}}" onclick="document.getElementById('FH').remove();window.sent.push('cancel help')">Cancel</div></div>`;
const POPUP_PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'Create\\x20Sales\\x20Order\\x3a\\x20Initial\\x20Screen'}">Create Sales Order: Initial Screen</div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${sid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<label id="L1" lsdata="{1:'F1',3:'Order\\x20Type',19:${sid("wnd[0]/usr/lblVBAK-AUART", "GuiLabel")}}">Order Type</label>
<input id="F1" value="" lsdata="{0:'x',20:${sid("wnd[0]/usr/ctxtVBAK-AUART", "GuiCTextField")}}">
<div ct="PW" id="PP" style="position:absolute;top:60px;left:60px;width:520px;height:280px;background:#fff" lsdata="{0:'x',5:${sid("wnd[1]", "GuiModalWindow", 1)}}"><span id="PP-ttltxt" class="urPWTitleText">Restrict Value Range</span>
<label id="PL1" lsdata="{1:'PF1',3:'Customer',19:${sid("wnd[1]/usr/lblKNA1-KUNNR", "GuiLabel", 1)}}">Customer</label>
<input id="PF1" value="" lsdata="{0:'x',20:${sid("wnd[1]/usr/ctxtKNA1-KUNNR", "GuiCTextField", 1)}}">
<div lsdata="{0:'Continue',28:${sid("wnd[1]/tbar[0]/btn[0]", "GuiButton", 1)}}" onclick="window.sent.push('continue')">Continue</div>
<div lsdata="{0:'Cancel',28:${sid("wnd[1]/tbar[0]/btn[12]", "GuiButton", 1)}}" onclick="document.getElementById('PP').remove();window.sent.push('cancel popup')">Cancel</div></div>
<script>
window.sent = [];
document.addEventListener("keydown", (e) => {
  if (e.key !== "F1") return;
  e.preventDefault();
  const on = document.activeElement;
  window.sent.push("F1 on " + (on && on.id || on.tagName));
  if (on && on.id === "PF1") document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(FIELD_HELP)});
}, true);
</script>
</body></html>`;

// S/4HANA 2025 (M5 check 2026-12-25, SAP-24): lsdata is JSON and only a window carries ModalNo. The Performance
// Assistant is a popup (ModalNo 1) whose controls keep ids of wnd[0]/dialogshell; Technical Information is a popup above
// it (ModalNo 2) whose controls are named wnd[1]/... as in SAP GUI.
/** An lsdata attribute value as S/4HANA 2025 writes it: JSON, quotes escaped for HTML. */
const ls = (o: unknown) => JSON.stringify(o).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const DS = "wnd[0]/dialogshell/shell/shellcont[0]/shell";
const s4Button = (dom: string, sid: string, text: string, click: string, greyed = false) =>
  `<div id="${dom}" ct="B" role="button" tabindex="0"${greyed ? ' class="lsButton lsButton--disabled" aria-disabled="true"' : ""} style="display:inline-block;min-width:40px;height:20px" lsdata="${ls({ "0": text, "27": { SID: sid, Type: "GuiButton", SubType: "toolbar" } })}" onclick="${click}">${text}</div>`;
const S4_TECH = `<div id="TI_1" ct="PW_standards" role="dialog" class="lsPWNew" style="position:absolute;top:140px;left:140px;width:400px;height:160px;background:#fff" lsdata="${ls({ "13": { SID: "wnd[1]", Type: "GuiModalWindow", ModalNo: 2 } })}">
<header><div role="heading"><span id="TI_1-header-title-txt">Technical Information</span></div></header>
<section class="lsPWNewContentSection">
<label id="TL1" lsdata="${ls({ "1": "TF1", "3": "Table Name", "19": { SID: "wnd[1]/usr/lblTCURSOR-TABNAME", Type: "GuiLabel" } })}">Table Name</label><input id="TF1" readonly value="VBAK" lsdata="${ls({ "20": { SID: "wnd[1]/usr/txtTCURSOR-TABNAME", Type: "GuiTextField" } })}">
<label id="TL2" lsdata="${ls({ "1": "TF2", "3": "Data Element", "19": { SID: "wnd[1]/usr/lblTCURSOR-ROLLNAME", Type: "GuiLabel" } })}">Data Element</label><input id="TF2" readonly value="AUART" lsdata="${ls({ "20": { SID: "wnd[1]/usr/txtTCURSOR-ROLLNAME", Type: "GuiTextField" } })}">
${s4Button("TB0", "wnd[1]/tbar[0]/btn[0]", "Close", "document.getElementById('TI_1').remove();window.sent.push('close tech')")}
</section></div>`;
const S4_HELP = `<div id="PA_1" ct="PW_standards" role="dialog" class="lsPWNew" style="position:absolute;top:60px;left:60px;width:600px;height:320px;background:#fff" lsdata="${ls({ "13": { SID: "wnd[0]/dialogshell", Type: "GuiDialogShell", ModalNo: 1 } })}">
<header><div role="heading"><span id="PA_1-header-title-txt">Performance Assistant</span></div><a id="PA_1-close" title="Close" style="display:inline-block;width:20px;height:20px" onclick="document.getElementById('PA_1').remove();window.sent.push('x help')">x</a></header>
<section class="lsPWNewContentSection">
${s4Button("PB1", `${DS}/btnBACK`, "Back", "window.sent.push('back')")}${s4Button("PB2", `${DS}/btnFORW`, "Next Page", "window.sent.push('forward')", true)}${s4Button("PB3", `${DS}/btnTECH`, "Technical Information", "openTech();window.sent.push('tech')")}${s4Button("PB4", `${DS}/btnPRINT`, "Print", "window.sent.push('PRINT')")}${s4Button("PB5", `${DS}/btnCLOSE`, "Close", "document.getElementById('PA_1').remove();window.sent.push('close help')")}
<iframe id="V9" style="width:560px;height:140px" lsdata="${ls({ "20": { SID: "wnd[0]/dialogshell/shell/shellcont[1]/shell", Type: "GuiHtmlViewer" } })}" srcdoc="<h3>Sales Document Type</h3><p>A classification that distinguishes between different types of sales document.</p>"></iframe>
</section></div>`;
const S4_PAGE = `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="${ls({ "1": "Create Sales Documents" })}">Create Sales Documents</div>
<input id="ToolbarOkCode" lsdata="${ls({ "0": "FREETEXT", "20": { SID: "wnd[0]/tbar[0]/okcd", Type: "GuiOKCodeField" } })}">
${s4Button("SV", "wnd[0]/tbar[0]/btn[11]", "Save", "window.sent.push('SAVE')")}
<label id="L1" lsdata="${ls({ "1": "F1", "3": "Order Type", "19": { SID: "wnd[0]/usr/lblVBAK-AUART", Type: "GuiLabel" } })}">Order Type</label>
<input id="F1" value="" lsdata="${ls({ "20": { SID: "wnd[0]/usr/ctxtVBAK-AUART", Type: "GuiCTextField" } })}"
  onkeydown="if(event.key==='F1'){event.preventDefault();window.sent.push('F1 on '+document.activeElement.id);openHelp()}">
<div id="webguiPopups"></div>
<script>
window.sent = [];
const openHelp = () => document.getElementById("webguiPopups").insertAdjacentHTML("beforeend", ${JSON.stringify(S4_HELP)});
const openTech = () => document.getElementById("webguiPopups").insertAdjacentHTML("beforeend", ${JSON.stringify(S4_TECH)});
</script>
</body></html>`;

describe.skipIf(!exe)("Web GUI: a field's F1 help, in a browser", () => {
  const { test, current } = concurrentTests(
    async () => {
      const opened = await openTestPage({ viewport: { width: 1200, height: 900 } });
      fastWebGuiFrame(opened.page.mainFrame(), { uiScale: 0.1 });
      return opened;
    },
    (s) => s.context.close(),
  );

  test("F1 on the field, its text and technical information read, both windows closed; every step judged with writes off", async () => {
    const { page } = current();
    await page.setContent(PAGE);
    const frame = page.mainFrame();
    const judged: string[] = [];
    const steps: HelpSteps = {
      full: async () => (await webguiLookInFrame(frame, false)) ?? "",
      step: async (raw) => {
        const a = normalizeAction(raw);
        const r = await webguiAssessInFrame(frame, a);
        const v = decide(OFF, a, r);
        judged.push(`${String(a.key ?? a.id)}: ${r.risk}`);
        if (!v.run) return { why: `Refused: ${v.refused}` };
        return webguiActInFrame(frame, asJudged(a, r)).then(
          () => undefined,
          (e: unknown) => ({ why: messageOf(e), sent: true }),
        );
      },
      wait: (ms) => page.waitForTimeout(ms),
    };
    const r = await fieldHelp(steps, "ctxtVBAK-AUART");
    expect(r.text).toBe(
      [
        'F1 help of wnd[0]/usr/ctxtVBAK-AUART "Order Type" (SAP\'s help window, closed again):',
        "Sales Document Type",
        "A classification that distinguishes between different types of sales document.",
        "Technical information: Table Name: VBAK; Data Element: AUART",
      ].join("\n"),
    );
    expect(r.closed).toBe(true);
    // What reached the page: F1 on the field, Technical Information, the two Cancels. Never Save.
    expect(await page.evaluate(() => (window as unknown as { sent: string[] }).sent)).toEqual(["F1 on F1", "tech", "cancel tech", "cancel help"]);
    expect(judged.every((j) => !j.endsWith("commit"))).toBe(true);
    expect(await page.locator("#HP").count()).toBe(0);
  });

  test("a popup's field: F1 reaches that field (the popup's title is not clicked away from it), its help closed, the popup left open", async () => {
    const { page } = current();
    await page.setContent(POPUP_PAGE);
    const frame = page.mainFrame();
    const steps: HelpSteps = {
      full: async () => (await webguiLookInFrame(frame, false)) ?? "",
      step: async (raw) => {
        const a = normalizeAction(raw);
        const r = await webguiAssessInFrame(frame, a);
        const v = decide(OFF, a, r);
        if (!v.run) return { why: `Refused: ${v.refused}` };
        return webguiActInFrame(frame, asJudged(a, r)).then(
          () => undefined,
          (e: unknown) => ({ why: messageOf(e), sent: true }),
        );
      },
      wait: (ms) => page.waitForTimeout(ms),
    };
    const r = await fieldHelp(steps, "wnd[1]/usr/ctxtKNA1-KUNNR");
    expect(r.text).toBe(
      [
        'F1 help of wnd[1]/usr/ctxtKNA1-KUNNR "Customer" (SAP\'s help window, closed again):',
        "Customer Number: the key of a customer.",
        "(No Technical Information button found in the help window.)",
      ].join("\n"),
    );
    expect([r.closed, r.keep]).toEqual([true, false]);
    expect(await page.evaluate(() => (window as unknown as { sent: string[] }).sent)).toEqual(["F1 on PF1", "cancel help"]);
    expect(await page.locator("#PP").count()).toBe(1);
  });

  test("S/4HANA 2025: the Performance Assistant's controls (ids of wnd[0], no ModalNo of their own) are its window's; its text and technical information read, both closed", async () => {
    const { page } = current();
    await page.setContent(S4_PAGE);
    const frame = page.mainFrame();
    const judged: string[] = [];
    const steps: HelpSteps = {
      full: async () => (await webguiLookInFrame(frame, false)) ?? "",
      step: async (raw) => {
        const a = normalizeAction(raw);
        const r = await webguiAssessInFrame(frame, a);
        const v = decide(OFF, a, r);
        judged.push(`${String(a.key ?? a.id)}: ${r.risk}`);
        if (!v.run) return { why: `Refused: ${v.refused}` };
        return webguiActInFrame(frame, asJudged(a, r)).then(
          () => undefined,
          (e: unknown) => ({ why: messageOf(e), sent: true }),
        );
      },
      wait: (ms) => page.waitForTimeout(ms),
    };
    const r = await fieldHelp(steps, "ctxtVBAK-AUART");
    expect(r.text).toBe(
      [
        'F1 help of wnd[0]/usr/ctxtVBAK-AUART "Order Type" (SAP\'s help window, closed again):',
        "Sales Document Type",
        "A classification that distinguishes between different types of sales document.",
        "Technical information: Table Name: VBAK; Data Element: AUART",
      ].join("\n"),
    );
    expect([r.closed, r.keep]).toEqual([true, true]);
    expect(await page.evaluate(() => (window as unknown as { sent: string[] }).sent)).toEqual(["F1 on F1", "tech", "close tech", "close help"]);
    expect(judged.every((j) => !j.endsWith("commit"))).toBe(true);
    expect(await page.locator("#PA_1").count()).toBe(0);
  });

  test("S/4HANA 2025: the view lists the Performance Assistant's controls in its window, and the guard still refuses its Print there with writes off", async () => {
    const { page } = current();
    await page.setContent(S4_PAGE);
    const frame = page.mainFrame();
    await page.evaluate("openHelp()");
    const view = (await webguiLookInFrame(frame, false)) ?? "";
    const pa = view.slice(view.indexOf('WINDOW wnd[1]  "Performance Assistant"'));
    expect(pa).toContain('WINDOW wnd[1]  "Performance Assistant"');
    for (const b of ["btnTECH  button  Technical Information", "btnPRINT  button  Print", "btnCLOSE  button  Close"]) expect(pa).toContain(`${DS}/${b}`);
    expect(pa).toContain("wnd[0]/dialogshell/shell/shellcont[1]/shell  html-viewer\n  Sales Document Type");
    // It has buttons of its own: the x in its title is not listed as its one button.
    expect(pa).not.toContain("wnd[1]/close");
    expect(view.slice(0, view.indexOf("WINDOW wnd[1]"))).not.toContain("dialogshell");
    // Two ways: what only reads runs, what may write does not (the guard rates these buttons by their text, in either window).
    const verdict = async (raw: Record<string, unknown>) => {
      const a = normalizeAction(raw);
      return decide(OFF, a, await webguiAssessInFrame(frame, a)).run;
    };
    expect(await verdict({ do: "press", id: `${DS}/btnPRINT` })).toBe(false);
    expect(await verdict({ do: "press", id: "wnd[0]/tbar[0]/btn[11]" })).toBe(false);
    expect(await verdict({ do: "press", id: `${DS}/btnTECH` })).toBe(true);
    expect(await verdict({ do: "press", id: `${DS}/btnCLOSE` })).toBe(true);
    // Its buttons are the popup's (pressed, live: "behind a popup" before); the screen's are behind it.
    expect(behindPopup(view, `${DS}/btnCLOSE`, "press")).toBeUndefined();
    expect(behindPopup(view, "wnd[0]/tbar[0]/btn[11]", "press")).toContain("is behind a popup");
  });
});
