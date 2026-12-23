/**
 * SAP-24 on Web GUI, in a browser: a field's F1 help (sap_look id "help:<id>") read from a page built like Web GUI's
 * markup (ECC; values made up, no SAP data). F1 on the field opens the Performance Assistant (an HTML viewer, Technical
 * Information, Cancel); Technical Information opens its window. Each step is judged by Web GUI's own guard with writes
 * off before it runs, as the server judges it. Needs a Chrome: SAP_TEST_CHROME=/path/to/chrome.
 */
import { describe, expect } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { asJudged, decide, policyFromEnv } from "../../src/core/guard.js";
import { fieldHelp, type HelpSteps } from "../../src/core/help.js";
import { messageOf } from "../../src/core/types.js";
import { webguiActInFrame, webguiAssessInFrame, webguiLookInFrame } from "../../src/webgui/index.js";
import { concurrentTests } from "../helpers/concurrent.js";
import { fastWebGuiFrame, openTestPage } from "../helpers/shared-chrome.js";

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
});
