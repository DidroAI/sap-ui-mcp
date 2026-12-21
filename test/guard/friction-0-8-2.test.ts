/**
 * Guard friction for 0.8.2, both ways under SAP_WRITE=off:
 *
 * - SAP-200: the launchpad's "Display Purchase Order - Advanced" starts "*ME23N UITYPE=advancedNoPar;", a display
 *   transaction with a screen field and no function code: it runs. A refused long address says the part that decided.
 * - SAP-192: a value-help value (Web Dynpro) and a stored query's name (SAP GUI's query menu) are data: the words their
 *   parts spell do not refuse them. The reasons name the word that did.
 * - SAP-191: Yes on SAP GUI's "Cancel Entry" popup, whose question SAP GUI scripting cannot read, stays refused; the
 *   refusal says Yes leaves without saving and names No and /n<tcode>.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action } from "../../src/core/types.js";
import { assessAction as fioriAssess, targetWrites } from "../../src/fiori/risk.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control, Screen } from "../../src/sapgui/facts.js";
import { resolve } from "../../src/sapgui/resolve.js";
import { assessWda, type WdaJudgeContext } from "../../src/webdynpro/assess.js";
import type { WdaControl, WdaKind, WdaPage, WdaWindow } from "../../src/webdynpro/page.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });

// ---- SAP-200 -------------------------------------------------------------------------------------------------------

describe("SAP-200: a display transaction started with * and screen fields, no function code", () => {
  const open = (app: string): [string, boolean] => {
    const a = normalizeAction({ do: "open", app });
    const r = fioriAssess(a, undefined);
    return [r.risk, decide(off, a, r, false, "fiori", "tab").run];
  };
  test("the launchpad's target for #PurchaseOrder-display?uitype=advancedNoPar runs", () => {
    for (const url of [
      "/sap/bc/gui/sap/its/webgui?~transaction=*ME23N UITYPE=advancedNoPar;",
      "/sap/bc/gui/sap/its/webgui?%7etransaction=*ME23N%20UITYPE%3dadvancedNoPar%3b&sap-client=300&sap-language=EN",
      "/sap/bc/gui/sap/its/webgui?~transaction=%2aME23N%2520UITYPE%253dadvancedNoPar%253b&sap-client=300",
      "/sap/bc/gui/sap/its/webgui?~transaction=*ME23N+UITYPE=advancedNoPar;MEPO_TOPLINE-EBELN=4500000001;",
    ])
      expect([url, targetWrites(url)]).toEqual([url, undefined]);
    expect(open("#Shell-startGUI?sap-ui2-tcode=*ME23N%20UITYPE=advancedNoPar;")).toEqual(["navigate", true]);
  });
  test("still refused: a function code after the fields, a field that is one, another transaction, a value that is not plain", () => {
    for (const app of [
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%20UITYPE=x;DYNP_OKCODE=SICH",
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%20UITYPE=x;BDC_OKCODE=SAVE",
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%20DYNP_NO1ST=1;",
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%20UITYPE=x;%26DYNP_OKCODE=SICH",
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%20UITYPE=a*b;",
      "#Shell-startGUI?sap-ui2-tcode=*ME22N%20UITYPE=advancedNoPar;",
      "#Shell-startGUI?sap-ui2-tcode=*VA02%20VBAK-VBELN=1",
      // An OK-code field by another name than *OKCODE (review of #248): not on the allow-list.
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%20OK_CODE=SAVE;",
      "#Shell-startGUI?sap-ui2-tcode=*VA03%20FCODE=SICH;",
      "#Shell-startGUI?sap-ui2-tcode=*VA03%20SY-UCOMM=SICH;",
      "#Shell-startGUI?sap-ui2-tcode=*VA03%20SYST-UCOMM=SICH;",
      "#Shell-startGUI?sap-ui2-tcode=*VA03%20UITYPE=x;GV_OKCODE=SICH;",
      "#Shell-startGUI?sap-ui2-tcode=*VA03%20VBAK-VBELN=1;FUNCT=SICH;",
    ])
      expect([app, ...open(app)]).toEqual([app, "commit", false]);
    expect(targetWrites("/sap/bc/gui/sap/its/webgui?~transaction=*ME23N UITYPE=x;DYNP_OKCODE=SICH")).toContain("function code");
    for (const url of ["/x?~transaction=*ME23N OK_CODE=SAVE;", "/x?~transaction=*VA03 FCODE=SICH;", "/x?~transaction=*VA03 SY-UCOMM=SICH;"])
      expect([url, targetWrites(url)]).toEqual([url, expect.stringContaining("function code")]);
    // The allow-list both ways: a document key of a screen structure runs.
    expect(open("#Shell-startGUI?sap-ui2-tcode=*VA03%20VBAK-VBELN=1;")).toEqual(["navigate", true]);
  });
  test("a long refused address says the part that decided, decoded", () => {
    const pad = "&sap-client=300&sap-language=EN&sap-theme=sap_horizon&sap-ie=edge&sap-ui2-flp-version=1.120&sap-shell=FLP";
    const url = `https://flp.example.invalid/sap/bc/gui/sap/its/webgui;~sysid=XYZ;~service=3200?sap-keepclientsession=1${pad}&%7etransaction=*MMPURPAMEPO%20DYNP_NO1ST%3d1%3bDYNP_OKCODE%3dONLI%3bUITYPE%3dadvanced%3b`;
    expect(url.length).toBeGreaterThan(160);
    const why = targetWrites(url) ?? "";
    expect(why).toContain("DYNP_OKCODE=ONLI");
    expect(why).toContain("function code");
    // A short one is said whole, as before.
    expect(targetWrites("/sap/bc/gui/sap/its/webgui?~transaction=*ME23N%20DYNP_OKCODE=SICH")).toContain("~transaction=*ME23N%20DYNP_OKCODE=SICH");
  });
});

// ---- SAP-192: Web Dynpro value help ----------------------------------------------------------------------------------

let n = 0;
const ctl = (kind: WdaKind, sid: string, label: string, states: string[] = [], more: Partial<WdaControl> = {}): WdaControl => ({ sid, dom: `WX${(++n).toString(16)}`, kind, label, states, ...more });
const wwin = (name: string, title: string, ...controls: WdaControl[]): WdaWindow => ({ name, title, controls });
const pageOf = (...windows: WdaWindow[]): WdaPage => ({ windows, ms: 1 });
const FORM = "fpm_form_uibb_gl2./ztest/job.fpm_form_uibb_gl2_/ztest/wdcc_job_00_:v_form";
const FOOT = "fpm_ovp_component./ztest/job:page_footer";
const OVS = "wdr_f4_elementary.wdr_f4_elementary_/ztest/sh_prog:v_value_list";

describe("SAP-192: a value of a Web Dynpro value help is data", () => {
  const field = ctl("field", `${FORM}.inp_prog`, "Program", ["edit", "f4"]);
  const valueLink = (text: string) => ctl("link", `${OVS}.lnk_value`, text);
  const vh = (link: WdaControl, ...main: WdaControl[]) => pageOf(wwin("main", "", field, ...main), wwin("popup1", "Select: Program", ctl("table", `${OVS}.c_table`, "", []), link, ctl("button", `${OVS}.btn_cancel`, "Cancel")));
  const display: WdaJudgeContext = { language: "EN", app: "/ZTEST/JOB", title: "Display Job" };
  const change: WdaJudgeContext = { language: "EN", app: "/ZTEST/JOB", title: "Change Job" };
  const run = (page: WdaPage, raw: Record<string, unknown>, ctx: WdaJudgeContext) => {
    const a = normalizeAction(raw);
    const r = assessWda(a, page, ctx);
    return [r.risk, decide(off, a, r).run] as const;
  };
  test("a value link whose parts spell a word that writes or acts runs: it fills the field", () => {
    for (const v of ["Z_RENAME_USERS", "Z_POST_GR", "Z_COPY_ORDERS", "/ZTEST/DELETE_LOG", "ZT01"]) {
      const l = valueLink(v);
      expect([v, ...run(vh(l), { do: "press", id: l.sid }, change)]).toEqual([v, "read", true]);
    }
  });
  test("still refused: a word alone or text with spaces, a button, a link on the main page, a pick on an initial screen not for display", () => {
    for (const v of ["Delete", "RELEASE", "Copy Orders", "Rename Users"]) {
      const l = valueLink(v);
      expect([v, ...run(vh(l), { do: "press", id: l.sid }, change)]).toEqual([v, "commit", false]);
    }
    const saveSearch = ctl("button", `${OVS}.btn_save_search`, "Z_SAVE_1");
    const withButton = pageOf(wwin("main", "", field), wwin("popup1", "Select: Program", ctl("table", `${OVS}.c_table`, "", []), saveSearch));
    expect(run(withButton, { do: "press", id: saveSearch.sid }, change)).toEqual(["commit", false]);
    const mainLink = ctl("link", `${FORM}.lnk_prog`, "Z_RENAME_USERS");
    expect(run(pageOf(wwin("main", "", field, mainLink)), { do: "press", id: mainLink.sid }, display)).toEqual(["commit", false]);
    const cont = ctl("button", `${FOOT}.fpm_ca_footer_toolbar_init_fpm_leave_initial_screen_1`, "Continue");
    const l = valueLink("ZT01");
    expect(run(vh(l, cont), { do: "press", id: l.sid }, change)).toEqual(["commit", false]);
    // On a display app's initial screen the pick opens the object for display.
    expect(run(vh(l, cont), { do: "press", id: l.sid }, display)).toEqual(["read", true]);
  });
  test("a word rule's reason names the word", () => {
    const l = valueLink("Rename Users");
    expect(assessWda(normalizeAction({ do: "press", id: l.sid }), vh(l), change).reason).toContain("text says it writes (rename)");
    const c = valueLink("Copy Orders");
    expect(assessWda(normalizeAction({ do: "press", id: c.sid }), vh(c), change).reason).toContain('("copy")');
  });
});

// ---- SAP-192: SAP GUI's query menu ------------------------------------------------------------------------------------

const TB = "wnd[0]/shellcont[1]/shell/shellcont[1]/shell[0]";
const gbtn = (id: string, text: string, tip = ""): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip, changeable: true });
const gwin = (id: string, title: string, controls: Control[]) => ({ id, title, controls: [{ id, type: id === "wnd[0]" ? "GuiMainWindow" : "GuiModalWindow", name: id, text: title, tip: "", changeable: false }, ...controls] });
const gscreen = (o: Partial<Screen> & Pick<Screen, "windows">): Screen => ({ transaction: "", program: "", screen: "100", language: "EN", activeWindow: o.windows.at(-1)?.id ?? "wnd[0]", ...o });

describe("SAP-192: a stored query's name on SAP GUI's query menu is data", () => {
  const bar = (tip: string): Control => ({ id: TB, type: "GuiShell", name: "shell", text: "", tip: "", sub: "Toolbar", buttons: [{ id: "SELECT", text: "", tip, type: "Menu" }] });
  const s = gscreen({ transaction: "ME23N", program: "SAPLMEGUI", windows: [gwin("wnd[0]", "Standard PO 4500000001", [gbtn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")])] });
  const pick = (t: Control, value: string): [string, boolean] => {
    const a: Action = { do: "toolbar", id: TB, button: "SELECT", value };
    const r = assess(s, a, t);
    return [r.risk, decide(off, a, r).run];
  };
  test("a name holding a word that acts runs", () => {
    for (const q of ["Orders to Clean Up", "Debugging Cases", "Purchase orders"]) expect([q, ...pick(bar("Selection variant"), q)]).toEqual([q, "navigate", true]);
  });
  test("still refused: a bare act word, one on a query or list, a word that edits or writes, another menu", () => {
    for (const q of ["Copy", "Print", "Copy Query", "Print List", "Change Query", "Orders to Release", "Delete Query"]) expect([q, ...pick(bar("Selection variant"), q)]).toEqual([q, "commit", false]);
    // Any word that acts besides the data-safe ones (clean up, debug) keeps a name of several words refused (review of #248).
    for (const q of ["Execute in Background", "Schedule Job", "Run Payment Program", "Start Workflow", "Print Orders", "Issue Output", "Archive Old Orders", "Reassign Orders", "Distribute Orders", "Mass Processing", "Im Hintergrund ausführen", "Clean Up and Print Orders", "Debug and Run"])
      expect([q, ...pick(bar("Selection variant"), q)]).toEqual([q, "commit", false]);
    expect(pick(bar("Actions"), "Orders to Clean Up")).toEqual(["commit", false]);
    expect(assess(s, { do: "toolbar", id: TB, button: "SELECT", value: "Copy Query" }, bar("Selection variant")).reason).toContain('"copy"');
  });
});

// ---- SAP-191: SAP GUI's "Cancel Entry" ------------------------------------------------------------------------------

describe('SAP-191: Yes on SAP GUI\'s "Cancel Entry" popup, whose question is not read', () => {
  const viewer = (text = ""): Control => ({ id: "wnd[1]/usr/cntlHTML_CONTROL_CON/shell", type: "GuiShell", name: "shell", text, tip: "", sub: "HTMLViewer" });
  const cancelEntry = (o: { title?: string; extra?: Control[]; text?: string } = {}) =>
    gscreen({
      transaction: "OVA2",
      program: "SAPLSVIM",
      windows: [
        gwin("wnd[0]", "Change View \"Sales Document Types\": Details", [gbtn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)"), gbtn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")]),
        gwin("wnd[1]", o.title ?? "Cancel Entry", [viewer(o.text), ...(o.extra ?? []), gbtn("wnd[1]/usr/btnBUTTON_1", "Yes"), gbtn("wnd[1]/usr/btnBUTTON_2", "No"), gbtn("wnd[1]/usr/btnSPOP-OPTION_CAN", "Cancel")]),
      ],
    });
  const verdict = (s: Screen, raw: Action, policy = off) => {
    const a = normalizeAction(raw);
    const r = assess(s, a, a.id ? resolve(s, a.id) : undefined);
    return { r, v: decide(policy, a, r) };
  };
  test("Yes is refused; the refusal says Yes leaves without saving, and names No and /n<tcode>", () => {
    const { r, v } = verdict(cancelEntry(), { do: "press", id: "wnd[1]/usr/btnBUTTON_1" });
    expect(r.risk).toBe("commit");
    expect(v.run).toBe(false);
    const said = v.run ? "" : v.refused;
    expect(said).toContain("leaves the entry without saving");
    expect(said).toContain('"/nOVA2"');
    expect(said).toContain("No (or F12)");
    expect(said).not.toContain("tell the user");
    // Enter on it too.
    const enter = verdict(cancelEntry(), { do: "key", key: 0 });
    expect(enter.v.run).toBe(false);
    if (!enter.v.run) expect(enter.v.refused).toContain('"/nOVA2"');
  });
  test("No and Cancel run; with writes on, Yes runs", () => {
    expect(verdict(cancelEntry(), { do: "press", id: "wnd[1]/usr/btnBUTTON_2" }).v.run).toBe(true);
    expect(verdict(cancelEntry(), { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION_CAN" }).v.run).toBe(true);
    expect(verdict(cancelEntry(), { do: "press", id: "wnd[1]/usr/btnBUTTON_1" }, on).v.run).toBe(true);
  });
  test("the usual hand-off where the popup says more: another title, a document number, a word that writes, a read viewer", () => {
    const cases: [string, Screen][] = [
      ["Cancel Document", cancelEntry({ title: "Cancel Document" })],
      ["a number", cancelEntry({ extra: [{ id: "wnd[1]/usr/txtTEXT1", type: "GuiTextField", name: "TEXT1", text: "Billing document 90000001", tip: "", changeable: false }] })],
      ["a write", cancelEntry({ extra: [{ id: "wnd[1]/usr/txtTEXT1", type: "GuiTextField", name: "TEXT1", text: "Save the changes?", tip: "", changeable: false }] })],
      ["a read viewer", cancelEntry({ text: "Cancel billing document 90000001?" })],
    ];
    for (const [what, s] of cases) {
      const { r, v } = verdict(s, { do: "press", id: "wnd[1]/usr/btnBUTTON_1" });
      expect([what, r.risk, v.run, r.refusal]).toEqual([what, "commit", false, undefined]);
    }
  });
});
