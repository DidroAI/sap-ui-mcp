/**
 * The Web Dynpro judge (SAP-61 stage 4): every rule of risk.ts and assess.ts, both ways, through `decide` under
 * SAP_WRITE=off. Pure: screens are built here as the page reader gives them (page.ts), no Chrome.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv, unknownEffect } from "../../../src/guard/guard.js";
import { ActionError, type Assessment } from "../../../src/core/types.js";
import { assessWda, dropdownAsCombo, hotkeyPress, type WdaJudgeContext } from "../../../src/surfaces/webdynpro/assess.js";
import type { WdaControl, WdaKind, WdaPage, WdaWindow } from "../../../src/surfaces/webdynpro/page.js";
import { RULES, sidTail } from "../../../src/surfaces/webdynpro/risk.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });

const HEAD = "fpm_ovp_component./ztest/order:page_header";
const FOOT = "fpm_ovp_component./ztest/order:page_footer";
const FORM = "fpm_form_uibb_gl2./ztest/order.fpm_form_uibb_gl2_/ztest/wdcc_order_00_:v_form";
const TREE = "fpm_tree_uibb./ztest/order.fpm_tree_uibb_/ztest/wdcc_items_00_:v_tree";

let n = 0;
const ctl = (kind: WdaKind, sid: string, label: string, states: string[] = [], more: Partial<WdaControl> = {}): WdaControl => ({ sid, dom: `WD${(++n).toString(16).toUpperCase().padStart(2, "0")}`, kind, label, states, ...more });
const btn = (sid: string, label: string, ...states: string[]) => ctl("button", sid, label, states);
const win = (name: string, title: string, ...controls: WdaControl[]): WdaWindow => ({ name, title, controls });
const pageOf = (...windows: WdaWindow[]): WdaPage => ({ windows, ms: 1 });
const EN: WdaJudgeContext = { language: "EN", app: "/ZTEST/ORDER", title: "Display Test Order 4711" };

/** The judge's answer for one action on a screen. */
const judge = (page: WdaPage, raw: Record<string, unknown>, ctx: WdaJudgeContext = EN): Assessment => assessWda(normalizeAction(raw), page, ctx);
/** Does the action run with writes off? */
const runsOff = (page: WdaPage, raw: Record<string, unknown>, ctx: WdaJudgeContext = EN) => decide(off, normalizeAction(raw), judge(page, raw, ctx)).run;

// An object page (FPM OVP) in display: toolbar, FPM's own functions, a form, a tree, the footer.
const edit = btn(`${HEAD}.fpm_ca_toolbar_element_id_2`, "Edit", "Ctrl+E");
const copy = btn(`${HEAD}.fpm_ca_toolbar_element_id_36`, "Copy", "Ctrl+C");
const refresh = btn(`${HEAD}.fpm_ca_toolbar_element_id_37`, "Refresh", "Ctrl+F5");
const check = btn(`${HEAD}.fpm_ca_toolbar_element_id_23`, "Check", "menu");
const followUp = btn(`${HEAD}.fpm_ca_toolbar_element_id_31`, "Follow Up", "menu");
const schedule = btn(`${HEAD}.fpm_ca_toolbar_action_id_2`, "Schedule", "menu");
const carrierSel = btn(`${HEAD}.fpm_ca_toolbar_action_id_9`, "Carrier Selection");
const cancelDoc = btn(`${HEAD}.fpm_ca_toolbar_element_id_3`, "Cancel Document", "greyed out");
const unknownBtn = btn(`${HEAD}.fpm_ca_toolbar_element_id_74`, "Tracking");
const shown = btn(`${HEAD}.fpm_ca_toolbar_element_id_80`, "Display", "emphasized");
const search = btn(`${HEAD}.fpm_ca_toolbar_element_id_81`, "Search", "Ctrl+F");
const help = btn(`${HEAD}.fpm_ca_header_toolbar_standard_function_help`, "Help", "menu");
const perso = btn(`${HEAD}.fpm_ca_header_toolbar_standard_function_personalize`, "Settings", "menu");
const order = ctl("field", `${FORM}.fgl2_5e7a0c3d9b2f4e61a08c7d4220ac4711.1`, "Carrier", ["edit", "required", "f4"]);
const note = ctl("field", `${FORM}.inp_note`, "Note", ["read-only"]);
const prio = ctl("dropdown", `${FORM}.ddlb_priority`, "Priority", ["edit"], { options: ["High", "Normal"], value: "Normal" });
const hazard = ctl("checkbox", `${FORM}.chk_hazard`, "Dangerous Goods", [" "]);
const tabs = ctl("tabs", "fpm_ovp_component./ztest/order:page_content.panel_stack_1", "", [], { options: ["General Data", "Items"], selected: 0 });
const tree = ctl("tree", `${TREE}.dynamic_table`, "All Items", [], { table: { cols: ["Item"], rows: [{ index: 0, cells: ["Vehicle"], level: 0, open: true }], total: 1, first: 0, visible: 5, tree: true } });
const expandAll = btn(`${TREE}.fpm_expand_all`, "Expand All");
const exportBtn = btn(`${TREE}.btnc_fpm_export_new`, "Export", "menu");
const treeSearch = btn(`${TREE}.btn_fpm_search`, "Find");
const docLink = ctl("link", `${FORM}.lnk_predecessor`, "4711000050");
const payLink = ctl("link", `${FORM}.lnk_pay`, "Pay Invoice");
const logOff = ctl("link", "ztest_order.main:v_main.lnk_logoff", "Log Off");
const save = btn(`${FOOT}.fpm_ca_footer_toolbar_main_element_id_1`, "Save", "emphasized");
const footCancel = btn(`${FOOT}.fpm_ca_footer_toolbar_main_element_id_35`, "Cancel");
const footCheck = btn(`${FOOT}.fpm_ca_footer_toolbar_main_element_id_40`, "Check");
const ovp = pageOf(
  win(
    "main",
    "",
    edit,
    copy,
    refresh,
    check,
    followUp,
    schedule,
    carrierSel,
    cancelDoc,
    unknownBtn,
    shown,
    search,
    help,
    perso,
    tabs,
    order,
    note,
    prio,
    hazard,
    tree,
    expandAll,
    exportBtn,
    treeSearch,
    docLink,
    payLink,
    logOff,
    save,
    footCancel,
    footCheck,
  ),
);

describe("Web Dynpro guard: presses by stable id", () => {
  test("FPM's own functions read or only move, whatever their text", () => {
    for (const c of [expandAll, exportBtn, treeSearch, help, perso]) expect([c.label, runsOff(ovp, { do: "press", id: c.sid })]).toEqual([c.label, true]);
    // By id, not by text: a framework id with a text the table does not know.
    const go = btn("wd_select_options_20.ztest:v_select_options.fiori_go", "Los geht's");
    const p = pageOf(win("main", "", go));
    expect(judge(p, { do: "press", id: go.sid }, { language: "JA" }).risk).toBe("read");
  });
  test("a lookalike id is not FPM's: judged by its text, unknown is a commit", () => {
    for (const sid of ["ztest.main:v.my_fiori_go", "ztest.main:v.btn_fpm_search_x", "ztest.main:v.fiori_go_and_post", "ztest.main:v.xfpm_expand_all"]) {
      const c = btn(sid, "Apply");
      const a = judge(pageOf(win("main", "", c)), { do: "press", id: sid });
      expect([sid, a.risk, a.reason]).toEqual([sid, "commit", 'button "Apply" is not known to be safe']);
    }
  });
  test("sidTail takes the last segment that is not a number", () => {
    expect(sidTail(`${FORM}.fgl2_abc.1`)).toBe("fgl2_abc");
    expect(sidTail("a.b:c.fiori_go")).toBe("fiori_go");
  });
  test("the footer's main toolbar finalises: Save and Check commit, Cancel only leaves", () => {
    expect(judge(ovp, { do: "press", id: save.sid })).toMatchObject({ risk: "commit" });
    expect(judge(ovp, { do: "press", id: footCheck.sid })).toMatchObject({ risk: "commit", reason: expect.stringContaining("footer") });
    expect(judge(ovp, { do: "press", id: footCancel.sid }).risk).toBe("navigate");
    expect(runsOff(ovp, { do: "press", id: footCancel.sid })).toBe(true);
    expect(runsOff(ovp, { do: "press", id: save.sid })).toBe(false);
  });
  test("an app's activation functions (Save of an OIF) commit", () => {
    const act = btn("fpm_oif_component.ztest:cnr_view._cfg_activation_functions_150", "Store");
    expect(judge(pageOf(win("main", "", act)), { do: "press", id: act.sid }).risk).toBe("commit");
  });
});

describe("Web Dynpro guard: presses by text", () => {
  test("Edit commits: it locks the document for other users", () => {
    const a = judge(ovp, { do: "press", id: edit.sid });
    expect(a).toMatchObject({ risk: "commit", reason: 'button "Edit": opens the object for editing' });
    expect(decide(off, normalizeAction({ do: "press", id: edit.sid }), a).run).toBe(false);
    expect(decide(on, normalizeAction({ do: "press", id: edit.sid }), a).run).toBe(true);
  });
  test("Copy, Carrier Selection, a commit word: commit; Refresh, Search: navigate", () => {
    expect(judge(ovp, { do: "press", id: copy.sid }).reason).toContain("names a function that acts");
    expect(judge(ovp, { do: "press", id: carrierSel.sid }).reason).toContain("transport planning");
    for (const text of ["Calculate Charges", "Assign Vehicle", "Optimizer", "Vehicle Scheduling and Routing", "Set Status", "Send to Carrier", "Change", "Bearbeiten"]) {
      const c = btn("ztest.main:v.b1", text);
      expect([text, judge(pageOf(win("main", "", c)), { do: "press", id: c.sid }).risk]).toEqual([text, "commit"]);
    }
    expect(judge(ovp, { do: "press", id: refresh.sid }).risk).toBe("navigate");
    expect(judge(ovp, { do: "press", id: search.sid }).risk).toBe("navigate");
  });
  test("a safe word with an act word or a second function beside it: commit (review P0 #2, safeTexts)", () => {
    for (const text of ["Email Preview", "Trigger Preview", "Execute Print Preview", "Preview of Email", "Refresh and Settle", "Display (Ctrl+S)", "Refresh with Posting", "Refresh/Settle"]) {
      const c = btn("ztest.main:v.b1", text);
      const p = pageOf(win("main", "", c));
      expect([text, judge(p, { do: "press", id: c.sid }).risk, runsOff(p, { do: "press", id: c.sid })]).toEqual([text, "commit", false]);
    }
    for (const text of ["Print Preview", "Show Details", "Other G/L Account", "Transaction Code Display On/Off"]) {
      const c = btn("ztest.main:v.b1", text);
      expect([text, judge(pageOf(win("main", "", c)), { do: "press", id: c.sid }).risk]).toEqual([text, "navigate"]);
    }
  });
  test("an emphasized button commits, whatever its text says", () => {
    expect(judge(ovp, { do: "press", id: shown.sid })).toMatchObject({ risk: "commit", reason: 'button "Display": emphasized, accept or reject button' });
  });
  test("a button nothing says is safe: commit, not known to be safe", () => {
    const a = judge(ovp, { do: "press", id: "fpm_ca_toolbar_element_id_74" });
    expect(a).toEqual({ risk: "commit", reason: 'button "Tracking" is not known to be safe', resolved: unknownBtn.sid });
    expect(runsOff(ovp, { do: "press", id: unknownBtn.sid })).toBe(false);
  });
  test('"No" counts only as a whole label: "Non-Validating Action" is not known to be safe', () => {
    // Live, S/4 FPM_TEST_OVP 2026-12-06: both pressed with writes off, because "Non" read as French "no".
    for (const label of ["Non-Validating Action", "Apply (Non-Validating)"]) {
      const b = btn("ztest.main:v.b_apply", label);
      const p = pageOf(win("main", "", b));
      expect(judge(p, { do: "press", id: b.sid })).toEqual({ risk: "commit", reason: `button "${label}" is not known to be safe` });
      expect(runsOff(p, { do: "press", id: b.sid })).toBe(false);
    }
  });
  test("safe words count only in a language the word table covers", () => {
    const de = btn("ztest.main:v.b_show", "Anzeigen");
    const p = pageOf(win("main", "", de));
    expect(judge(p, { do: "press", id: de.sid }, { language: "DE" }).risk).toBe("navigate");
    expect(judge(p, { do: "press", id: de.sid }, { language: "JA" }).risk).toBe("commit");
    expect(judge(ovp, { do: "press", id: refresh.sid }, { language: "" }).risk).toBe("commit");
    const sichern = btn("ztest.main:v.b_save", "Sichern");
    expect(judge(pageOf(win("main", "", sichern)), { do: "press", id: sichern.sid }, { language: "DE" }).risk).toBe("commit");
  });
  test("a link that shows a document number opens it; any other link is judged by its text", () => {
    expect(judge(ovp, { do: "press", id: docLink.sid }).risk).toBe("navigate");
    expect(judge(ovp, { do: "press", id: payLink.sid }).risk).toBe("commit");
  });
  test("Log Off ends the logon: refused on its own rule, also with writes on", () => {
    const a = judge(ovp, { do: "press", id: logOff.sid });
    expect(a.closes).toBe(true);
    expect(decide(on, normalizeAction({ do: "press", id: logOff.sid }), a).run).toBe(false);
  });
  test("a greyed-out control is refused before it is judged: nothing is sent", () => {
    expect(() => judge(ovp, { do: "press", id: cancelDoc.sid })).toThrow(ActionError);
    expect(() => judge(ovp, { do: "press", id: cancelDoc.sid })).toThrow(/greyed out/);
  });
  test("the judged control's whole stable id is resolved, so the act uses it", () => {
    expect(judge(ovp, { do: "press", id: "fpm_ca_toolbar_element_id_37" }).resolved).toBe(refresh.sid);
    expect(judge(ovp, { do: "press", id: refresh.sid }).resolved).toBeUndefined();
  });
});

describe("Web Dynpro guard: menus", () => {
  test("a button with a menu only opens it", () => {
    expect(judge(ovp, { do: "press", id: check.sid }).risk).toBe("navigate");
    expect(judge(ovp, { do: "press", id: followUp.sid }).risk).toBe("navigate");
  });
  test("an entry is judged by its text, and by the menu's when that writes or acts", () => {
    expect(judge(ovp, { do: "press", id: check.sid, button: "Check Consistency" }).risk).toBe("navigate");
    expect(judge(ovp, { do: "press", id: followUp.sid, button: "Display Freight Unit" }).risk).toBe("navigate");
    expect(judge(ovp, { do: "press", id: followUp.sid, button: "Create Service Order" }).risk).toBe("commit");
    expect(judge(ovp, { do: "press", id: followUp.sid, button: "Consistency" }).risk).toBe("commit");
    expect(judge(ovp, { do: "press", id: schedule.sid, button: "Display Schedule" })).toMatchObject({ risk: "commit", reason: expect.stringContaining('the menu of "Display Schedule"') });
    expect(judge(ovp, { do: "press", id: help.sid, button: "Technical Help" }).risk).toBe("navigate");
    // An entry that names only its object is read with its menu's text: "Check Capacity".
    expect(judge(ovp, { do: "press", id: check.sid, button: "Capacity" })).toMatchObject({ risk: "navigate", reason: 'menu entry "Check > Capacity": text says it does not write' });
    expect(judge(ovp, { do: "press", id: followUp.sid, button: "House Bill of Lading" }).risk).toBe("commit");
    expect(judge(ovp, { do: "press", id: check.sid, button: "Ready for Execution" }).risk).toBe("commit");
    expect(judge(ovp, { do: "press", id: exportBtn.sid, button: "Export to Spreadsheet" }).risk).toBe("read");
    expect(judge(ovp, { do: "press", id: exportBtn.sid, button: "Send by Email" }).risk).toBe("commit");
  });
});

describe("Web Dynpro guard: the ALV (SALV_WD_TABLE), its toolbar and its settings dialog (SAP-195)", () => {
  const ALV = "salv_wd_table.ztest_orders.alv:view_table";
  const settings = btn(`${ALV}.salv_wd_settings`, "Open Settings");
  const alvExport = btn(`${ALV}.salv_wd_export`, "Export", "menu");
  const del = btn(`${ALV}.f_delete`, "Delete");
  const complete = btn(`${ALV}.f_complete`, "Complete");
  const forward = btn(`${ALV}.f_forward`, "Forward");
  const views = ctl("dropdown", `${ALV}.salv_wd_view_list`, "View", ["edit"], { options: ["[Standard View]", "Open Orders"], value: "[Standard View]" });
  const list = ctl("table", `${ALV}.salv_wd_uie_table`, "Orders (30)", [], { table: { cols: ["Order"], rows: [{ index: 0, cells: ["4711000"] }], total: 30, first: 0, visible: 5, tree: false } });
  const alv = pageOf(win("main", "My Orders", views, alvExport, del, complete, forward, settings, list));

  test("Open Settings opens the dialog, Export its menu, an export to a file reads: they run with writes off", () => {
    expect(judge(alv, { do: "press", id: settings.sid })).toMatchObject({ risk: "navigate", reason: 'button "Open Settings": opens the settings dialog of the list (id)' });
    expect(judge(alv, { do: "press", id: "salv_wd_settings" }).risk).toBe("navigate");
    expect(runsOff(alv, { do: "press", id: "salv_wd_settings" })).toBe(true);
    expect(runsOff(alv, { do: "press", id: "salv_wd_export" })).toBe(true);
    expect(judge(alv, { do: "press", id: "salv_wd_export", button: "Export to Microsoft Excel" })).toMatchObject({ risk: "read", reason: 'menu entry "Export to Microsoft Excel": exports the list to a file' });
    expect(runsOff(alv, { do: "press", id: "salv_wd_export", button: "Export to Microsoft Excel" })).toBe(true);
    // The rows, and the View dropdown (unsaved input: which view the list shows).
    expect(runsOff(alv, { do: "scroll", id: "salv_wd_uie_table", to: 20 })).toBe(true);
    expect(runsOff(alv, { do: "select", id: "salv_wd_uie_table", row: 3 })).toBe(true);
    expect(runsOff(alv, { do: "combo", id: "salv_wd_view_list", key: "Open Orders" })).toBe(true);
  });

  test("the app's own functions in the ALV's toolbar, and an export entry that is no export: refused with writes off", () => {
    for (const c of [del, complete, forward]) expect([c.label, runsOff(alv, { do: "press", id: c.sid })]).toEqual([c.label, false]);
    expect(judge(alv, { do: "press", id: "salv_wd_export", button: "Send by Email" }).risk).toBe("commit");
    expect(runsOff(alv, { do: "press", id: "salv_wd_export", button: "Send by Email" })).toBe(false);
    // An entry no rule knows is not read with the menu's word "Export" ("Export Forward"): refused, as under FPM's menu.
    for (const button of ["Forward", "Weiterleiten", "Mark as Exported", "Microsoft Word", "Add to Favorites"]) {
      expect([button, judge(alv, { do: "press", id: "salv_wd_export", button }).risk]).toEqual([button, "commit"]);
      expect([button, runsOff(alv, { do: "press", id: "salv_wd_export", button })]).toEqual([button, false]);
      expect([button, runsOff(ovp, { do: "press", id: exportBtn.sid, button })]).toEqual([button, false]);
    }
    // The other way: an export to a file still reads, under both menus.
    for (const button of ["Export to Microsoft Excel", "Nach Excel exportieren", "Export as PDF"]) {
      expect([button, runsOff(alv, { do: "press", id: "salv_wd_export", button })]).toEqual([button, true]);
      expect([button, runsOff(ovp, { do: "press", id: exportBtn.sid, button })]).toEqual([button, true]);
    }
  });

  test("the settings id with words that write, and lookalike ids: judged by their text, unknown is a commit", () => {
    expect(runsOff(pageOf(win("main", "", btn(`${ALV}.salv_wd_settings`, "Save Settings"))), { do: "press", id: "salv_wd_settings" })).toBe(false);
    for (const sid of [`${ALV}.salv_wd_settings_apply`, `${ALV}.my_salv_wd_settings`, `${ALV}.salv_wd_export_x`]) {
      const c = btn(sid, "Apply");
      expect([sid, judge(pageOf(win("main", "", c)), { do: "press", id: sid }).risk]).toEqual([sid, "commit"]);
    }
    // An entry of a lookalike export menu is not an export of the list.
    const lookalike = btn(`${ALV}.salv_wd_export_x`, "Export", "menu");
    expect(judge(pageOf(win("main", "", lookalike)), { do: "press", id: lookalike.sid, button: "Export to Microsoft Excel" }).risk).toBe("commit");
  });

  test("the settings dialog: tabs and the view's name are input, Cancel declines; Save and OK are refused with writes off", () => {
    const S = "salv_wd_table.ztest_orders.alv:view_settings";
    const tabs = ctl("tabs", `${S}.tabstrip`, "", [], { options: ["Column Selection", "Sort", "Filter", "Display"], selected: 0 });
    const viewName = ctl("field", `${S}.view_name`, "View", ["edit"], { value: "My Orders" });
    const save = btn(`${S}.btn_save`, "Save");
    const ok = btn("", "OK", "emphasized");
    const cancel = btn("", "Cancel");
    const dialog = pageOf(win("main", "My Orders", views, settings, list), win("popup1", "Settings", viewName, tabs, save, ok, cancel));
    expect(runsOff(dialog, { do: "select", id: tabs.sid, value: "Sort" })).toBe(true);
    expect(runsOff(dialog, { do: "set", id: viewName.sid, value: "Mine" })).toBe(true);
    expect(runsOff(dialog, { do: "press", id: "popup1/btn[1]" })).toBe(true);
    expect(runsOff(dialog, { do: "press", id: save.sid })).toBe(false);
    // OK agrees to what the dialog holds, which the judge does not read: as on any popup, not known to be safe.
    expect(runsOff(dialog, { do: "press", id: "popup1/btn[0]" })).toBe(false);
  });

  // SAP-214, live on S/4 (SALV_WD_UT_ALV_SIMPLE and the EPM purchase order list, 2026-12-20, writes off): Export's
  // menu is `salv_wd_export` and holds these three entries. Excel and PDF each downloaded a file and nothing else.
  test("the live entries of Export: Excel, PDF and Export As run with writes off (SAP-214)", () => {
    for (const button of ["Microsoft Excel (*.xlsx)", "Portable Document Format (*.pdf)", "Export As..."]) {
      expect([button, judge(alv, { do: "press", id: "salv_wd_export", button })]).toMatchObject([button, { risk: "read", reason: `menu entry "${button}": exports the list to a file` }]);
      expect([button, runsOff(alv, { do: "press", id: "salv_wd_export", button })]).toEqual([button, true]);
    }
  });

  describe("the Export As dialog (component SALV_WD_EXPORT_AS_UI, SAP-214)", () => {
    const X = "salv_wd_export_as_ui.ztest_orders.alv.salv_wd_usage_export_as";
    const fileName = ctl("field", `${X}:view_file_settings.filename.1`, "File Name", ["edit"], { value: "export_20261220_093804" });
    const format = ctl("dropdown", `${X}:view_file_settings.file_format`, "Format", ["edit"], { options: ["Microsoft Excel (*.xlsx)", "Portable Document Format (*.pdf)"], value: "Microsoft Excel (*.xlsx)" });
    const sheet = ctl("field", `${X}:view_xlsx.worksheet_title.1`, "Worksheet Name", ["edit"], { value: "" });
    const filters = ctl("checkbox", `${X}:view_xlsx.export_filter_criteria`, "Include Filter Settings", [" "]);
    const exportAs = (...buttons: WdaControl[]) => pageOf(win("main", "My Orders", views, alvExport, del, list), win("popup1", "Export As", fileName, format, sheet, filters, ...buttons));
    const exp = btn("", "Export", "emphasized");
    const cancel = btn("", "Cancel");

    test("its settings, its Export (the file is downloaded) and Cancel run with writes off", () => {
      const dialog = exportAs(exp, cancel);
      expect(judge(dialog, { do: "press", id: "popup1/btn[0]" })).toMatchObject({ risk: "read", reason: 'button "Export": exports the list to a file (the list\'s Export As dialog)' });
      expect(runsOff(dialog, { do: "press", id: "popup1/btn[0]" })).toBe(true);
      expect(runsOff(dialog, { do: "set", id: fileName.sid, value: "orders" })).toBe(true);
      expect(runsOff(dialog, { do: "combo", id: format.sid, key: "Portable Document Format (*.pdf)" })).toBe(true);
      expect(runsOff(dialog, { do: "check", id: filters.sid, value: true })).toBe(true);
      expect(runsOff(dialog, { do: "press", id: "popup1/btn[1]" })).toBe(true);
      for (const text of ["Exportieren", "Exporter", "Exportar"]) expect([text, runsOff(exportAs(btn("", text, "emphasized"), cancel), { do: "press", id: "popup1/btn[0]" })]).toEqual([text, true]);
    });

    test("a button that is no plain Export, one with an id of its own, the same dialog of another component: refused with writes off", () => {
      for (const text of ["Export and Send", "Send", "Save", "OK", "Export to Server", "Exported"]) {
        expect([text, runsOff(exportAs(btn("", text, "emphasized"), cancel), { do: "press", id: "popup1/btn[0]" })]).toEqual([text, false]);
      }
      // A button of the app's own, with its own id, is not the dialog's Export.
      const own = btn("ztest_orders.main:v_popup.btn_export", "Export", "emphasized");
      expect(runsOff(exportAs(own, cancel), { do: "press", id: own.sid })).toBe(false);
      // A popup of another component asking to "Export" (to a partner system, say): not the ALV's dialog.
      const other = ctl("field", "ztest_orders.main:v_export.target_system", "Target System", ["edit"], { value: "PRD" });
      const foreign = pageOf(win("main", "My Orders", views, list), win("popup1", "Export", other, btn("", "Export", "emphasized"), btn("", "Cancel")));
      expect(runsOff(foreign, { do: "press", id: "popup1/btn[0]" })).toBe(false);
      // The ALV's dialog with a control of another component in it: not only the ALV's dialog.
      const mixed = pageOf(win("main", "My Orders", views, list), win("popup1", "Export As", fileName, format, other, btn("", "Export", "emphasized"), btn("", "Cancel")));
      expect(runsOff(mixed, { do: "press", id: "popup1/btn[0]" })).toBe(false);
      // A lookalike component name.
      const look = ctl("field", "zsalv_wd_export_as_ui.ztest.alv.u:view_file_settings.filename.1", "File Name", ["edit"], { value: "x" });
      expect(runsOff(pageOf(win("main", "", list), win("popup1", "Export As", look, btn("", "Export", "emphasized"))), { do: "press", id: "popup1/btn[0]" })).toBe(false);
    });
  });
});

describe("Web Dynpro guard: popups", () => {
  const descr = ctl("field", "ztest_order.main:v_main.inp_descr", "Description", ["edit"], { value: "Rush" });
  const question = (...buttons: WdaControl[]) => pageOf(win("main", "", descr), win("popup1", "Save Changes", ctl("text", "", "", [], { value: "Do you want to save your changes?" }), ...buttons));
  const yes = btn("", "Yes", "accept");
  const no = btn("", "No", "reject");
  const cancel = btn("", "Cancel");
  const confirm = question(yes, no, cancel);
  test("Yes agrees to what it asks: commit; No and Cancel decline: navigate", () => {
    expect(judge(confirm, { do: "press", id: "popup1/btn[0]" })).toMatchObject({ risk: "commit", reason: expect.stringContaining('button "Yes": agrees') });
    expect(judge(confirm, { do: "press", id: "popup1/btn[1]" }).risk).toBe("navigate");
    expect(judge(confirm, { do: "press", id: "popup1/btn[2]" }).risk).toBe("navigate");
    expect(runsOff(confirm, { do: "press", id: "popup1/btn[0]" })).toBe(false);
    expect(runsOff(confirm, { do: "press", id: "popup1/btn[1]" })).toBe(true);
  });
  test("OK or Continue of a popup with more buttons agrees: commit; the only OK of a popup that informs: navigate", () => {
    expect(judge(question(btn("", "OK"), btn("", "Cancel")), { do: "press", id: "popup1/btn[0]" }).risk).toBe("commit");
    expect(judge(question(btn("", "Continue"), btn("", "Cancel")), { do: "press", id: "popup1/btn[0]" }).risk).toBe("commit");
    expect(judge(question(btn("", "OK")), { do: "press", id: "popup1/btn[0]" }).risk).toBe("navigate");
    expect(judge(question(btn("", "OK", "emphasized")), { do: "press", id: "popup1/btn[0]" }).risk).toBe("commit");
    expect(judge(question(btn("", "Ja"), btn("", "Nein")), { do: "press", id: "popup1/btn[0]" }, { language: "DE" }).risk).toBe("commit");
    expect(judge(question(btn("", "Ja"), btn("", "Nein")), { do: "press", id: "popup1/btn[1]" }, { language: "DE" }).risk).toBe("navigate");
  });
  test("a popover (SAP-139): its only OK is not the OK of a popup that informs (commit, as in the main window); Cancel declines it", () => {
    const popover = (...controls: WdaControl[]) => pageOf(win("main", "", descr), { ...win("popup1", "Restrict Results", ...controls), kind: "popover" });
    for (const label of ["OK", "Continue", "Yes"]) {
      expect([label, judge(popover(btn("", label)), { do: "press", id: "popup1/btn[0]" }).risk]).toEqual([label, "commit"]);
      expect([label, runsOff(popover(btn("", label)), { do: "press", id: "popup1/btn[0]" })]).toEqual([label, false]);
    }
    // Cancel, also emphasized: it closes the popover and sends nothing of it, as on a popup (main window: commit).
    for (const cancel of [btn("", "Cancel"), btn("", "Cancel", "emphasized")]) {
      expect(judge(popover(btn("", "OK"), cancel), { do: "press", id: "popup1/btn[1]" })).toMatchObject({ risk: "navigate", reason: expect.stringContaining("declines the popup") });
      expect(runsOff(popover(btn("", "OK"), cancel), { do: "press", id: "popup1/btn[1]" })).toBe(true);
    }
    expect(judge(pageOf(win("main", "", descr, btn("", "Cancel", "emphasized"))), { do: "press", id: "main/btn[0]" }).risk).toBe("commit");
  });
  test("any other button of a popup is not known to be safe, with the way out", () => {
    const a = judge(question(btn("", "Proceed"), btn("", "Cancel")), { do: "press", id: "popup1/btn[0]" });
    expect(a).toMatchObject({ risk: "commit", reason: expect.stringContaining("press its Cancel or No, or key Escape") });
  });
  test("a value help reads: its Go, its fields, its rows, its other buttons; a commit word still commits", () => {
    const VH = "wd_select_options_20.wdr_f4_elementary_/ztest/sh_order:v_select_options";
    const go = btn(`${VH}.fiori_go`, "Go", "emphasized");
    const f = ctl("field", `${VH}.inp_1`, "Order", ["edit"]);
    const list = ctl("table", "wdr_f4_elementary.wdr_f4_elementary_/ztest/sh_order:v_value_list.c_table", "", [], { table: { cols: ["Order"], rows: [{ index: 0, cells: ["4711"] }], total: 1, first: 0, visible: 5, tree: false } });
    const hide = btn(`${VH}.fiori_hide`, "Hide Filters");
    const other = btn("", "Apply");
    const saveSearch = btn(`${VH}.btn_save_search`, "Save Search");
    const vh = pageOf(win("main", "", order), win("popup1", "Select: Order", go, f, list, hide, other, saveSearch, btn("", "Cancel")));
    expect(judge(vh, { do: "press", id: "fiori_go" }).risk).toBe("read");
    expect(judge(vh, { do: "set", id: "inp_1", value: "47*" }).risk).toBe("read");
    expect(judge(vh, { do: "select", id: "c_table", row: 0 }).risk).toBe("navigate");
    expect(judge(vh, { do: "press", id: "popup1/btn[0]" }).risk).toBe("read");
    expect(judge(vh, { do: "press", id: "btn_save_search" }).risk).toBe("commit");
    expect(judge(vh, { do: "key", key: "Enter" }, { ...EN, focus: [f.dom, "WD99"] }).risk).toBe("read");
  });
});

describe("Web Dynpro guard: the wizard (GAF) and the initial screen", () => {
  const GAF = "fpm_gaf_component.ztest_wizard:cnr_view";
  const next = btn(`${GAF}.next_step_cp`, "Next");
  const prev = btn(`${GAF}.previous_step_cp`, "Previous");
  const wizard = (selected?: number) => pageOf(win("main", "", ctl("roadmap", `${GAF}.roadmap`, "", [], { options: ["Header", "Items", "Review", "Confirmation"], ...(selected === undefined ? {} : { selected }) }), prev, next));
  test("Next moves on, but not into the last step, where FPM saves; Previous moves back", () => {
    expect(judge(wizard(0), { do: "press", id: next.sid }).risk).toBe("navigate");
    expect(judge(wizard(1), { do: "press", id: next.sid }).risk).toBe("navigate");
    expect(judge(wizard(2), { do: "press", id: next.sid }).risk).toBe("commit");
    expect(judge(wizard(undefined), { do: "press", id: next.sid }).risk).toBe("commit");
    expect(judge(pageOf(win("main", "", next)), { do: "press", id: next.sid }).risk).toBe("commit");
    expect(judge(wizard(3), { do: "press", id: prev.sid }).risk).toBe("navigate");
  });
  test("selecting the last step ahead commits; another step navigates", () => {
    expect(judge(wizard(1), { do: "select", id: "roadmap", value: "Confirmation" }).risk).toBe("commit");
    expect(judge(wizard(1), { do: "select", id: "roadmap", value: "Conf" }).risk).toBe("commit");
    expect(judge(wizard(1), { do: "select", id: "roadmap", value: "Review" }).risk).toBe("navigate");
    expect(judge(wizard(3), { do: "select", id: "roadmap", value: "Header" }).risk).toBe("navigate");
  });
  test("the initial screen's Continue opens a display app's object; elsewhere it may open it for editing", () => {
    const cont = btn(`${FOOT}.fpm_ca_footer_toolbar_init_fpm_leave_initial_screen_1`, "Continue");
    const p = pageOf(win("main", "", cont));
    expect(judge(p, { do: "press", id: cont.sid }, { language: "EN", title: "Display Test Order" }).risk).toBe("navigate");
    expect(judge(p, { do: "press", id: cont.sid }, { language: "EN", title: "Test Order" }).risk).toBe("commit");
    expect(judge(p, { do: "press", id: cont.sid }, { language: "EN", title: "Change Test Order" }).risk).toBe("commit");
    // Enter in its field does what Continue does.
    const num = ctl("field", `${FORM}.fgl2_init_order.1`, "Order", ["edit", "required", "f4"]);
    const init = pageOf(win("main", "", num, cont));
    expect(judge(init, { do: "key", key: "Enter" }, { language: "EN", title: "Display Test Order", focus: [num.dom] }).risk).toBe("navigate");
    expect(judge(init, { do: "key", key: "Enter" }, { language: "EN", title: "Test Order", focus: [num.dom] }).risk).toBe("commit");
  });
  test("a value help's row on an initial screen: it opens the object picked (SAP TM), for display only on a display screen", () => {
    // Live, S/4 TM 2026-12-06: picking a row in the value help of the initial screen opened the freight order.
    const num = ctl("field", `${FORM}.fgl2_init_order.1`, "Order", ["edit", "required", "f4"]);
    const cont = btn(`${FOOT}.fpm_ca_footer_toolbar_init_fpm_leave_initial_screen_1`, "Continue", "emphasized");
    const list = ctl("table", "wdr_f4_elementary.wdr_f4_elementary_/ztest/sh_order:v_value_list.c_table", "", [], { table: { cols: ["Order"], rows: [{ index: 0, cells: ["4711"] }], total: 1, first: 0, visible: 5, tree: false } });
    const p = pageOf(win("main", "", num, cont), win("popup1", "Select: Order", list, btn("", "Cancel")));
    expect(judge(p, { do: "select", id: "c_table", row: 0 }, { language: "EN", title: "Display Test Order" }).risk).toBe("navigate");
    expect(judge(p, { do: "select", id: "c_table", row: 0 }, { language: "EN", title: "Change Test Order" })).toMatchObject({ risk: "commit", reason: expect.stringContaining("may open the object for editing") });
    expect(runsOff(p, { do: "select", id: "c_table", row: 0 }, { language: "EN", title: "Test Order" })).toBe(false);
    // Not on an initial screen: a value help's row only fills the field.
    const form = pageOf(win("main", "", num), win("popup1", "Select: Order", list, btn("", "Cancel")));
    expect(judge(form, { do: "select", id: "c_table", row: 0 }, { language: "EN", title: "Change Test Order" }).risk).toBe("navigate");
  });
  test("a value help's OK, a value link, Enter on them: they pick a row too, so they commit on an initial screen not for display", () => {
    const num = ctl("field", `${FORM}.fgl2_init_order.1`, "Order", ["edit", "required", "f4"]);
    const cont = btn(`${FOOT}.fpm_ca_footer_toolbar_init_fpm_leave_initial_screen_1`, "Continue", "emphasized");
    const OVS = "wdr_ovs./ztest/order:v_ovs";
    const list = ctl("table", `${OVS}.c_table`, "", [], { table: { cols: ["Order"], rows: [{ index: 0, cells: ["4711000001"] }], total: 1, first: 0, visible: 5, tree: false } });
    const ok = btn(`${OVS}.btn_ok`, "OK", "emphasized");
    const transfer = btn(`${OVS}.btn_transfer`, "Transfer");
    const value = ctl("link", `${OVS}.lnk_value`, "4711000001");
    const find = btn(`${OVS}.btn_search`, "Search");
    const cancel = btn(`${OVS}.btn_cancel`, "Cancel");
    const p = pageOf(win("main", "", num, cont), win("popup1", "Select: Order", list, ok, transfer, value, find, cancel));
    const change = { language: "EN", app: "/ZTEST/ORDER", title: "Change Test Order" };
    const display = { language: "EN", app: "/ZTEST/ORDER", title: "Display Test Order" };
    const picks: Record<string, unknown>[] = [
      { do: "press", id: ok.sid },
      { do: "press", id: transfer.sid },
      { do: "press", id: value.sid },
    ];
    for (const raw of picks) {
      expect([raw, judge(p, raw, change).risk]).toEqual([raw, "commit"]);
      expect([raw, runsOff(p, raw, change)]).toEqual([raw, false]);
      // On a display screen they only fill the field ("Transfer" names a function: refused anywhere).
      if (raw.id !== transfer.sid) expect([raw, runsOff(p, raw, display)]).toEqual([raw, true]);
    }
    for (const k of ["Enter", "Space"]) {
      const raw = { do: "key", key: k };
      expect([k, runsOff(p, raw, { ...change, focus: [ok.dom] })]).toEqual([k, false]);
      expect([k, runsOff(p, raw, { ...display, focus: [ok.dom] })]).toEqual([k, true]);
    }
    // Its search and its Cancel still run.
    expect(judge(p, { do: "press", id: find.sid }, change).risk).toBe("read");
    expect(runsOff(p, { do: "press", id: cancel.sid }, change)).toBe(true);
    // Not on an initial screen: the value help only fills the field.
    const form = pageOf(win("main", "", num), win("popup1", "Select: Order", list, ok, value));
    expect(runsOff(form, { do: "press", id: ok.sid }, change)).toBe(true);
  });
});

describe("Web Dynpro guard: other actions", () => {
  test("input is unsaved: set, check, combo, select a tab, a row, open a node, scroll, f4", () => {
    const ok: [Record<string, unknown>, string][] = [
      [{ do: "set", id: order.sid, value: "CARRIER1" }, "navigate"],
      [{ do: "f4", id: order.sid }, "read"],
      [{ do: "combo", id: prio.sid, key: "High" }, "navigate"],
      [{ do: "set", id: prio.sid, value: "High" }, "navigate"],
      [{ do: "check", id: hazard.sid, value: true }, "navigate"],
      [{ do: "select", id: tabs.sid, value: "Items" }, "navigate"],
      [{ do: "select", id: tree.sid, row: 0 }, "navigate"],
      [{ do: "tree", id: tree.sid, row: 0, how: "collapse" }, "read"],
      [{ do: "tree", id: tree.sid, row: 0, how: "select" }, "navigate"],
      [{ do: "scroll", id: tree.sid, to: "next" }, "read"],
      [{ do: "okcode", value: "/n" }, "read"],
    ];
    for (const [raw, risk] of ok) {
      expect([raw, judge(ovp, raw).risk as string]).toEqual([raw, risk]);
      expect([raw, runsOff(ovp, raw)]).toEqual([raw, true]);
    }
  });
  test("f4, and select with an entry, on a dropdown are its combo: judged as combo, acted on as combo (MDG inbox field test)", () => {
    // Field test: f4 ddtask_sel and select ddtask_sel "Completed Work Items" were refused as unknown; set with that value ran.
    for (const raw of [
      { do: "f4", id: prio.sid },
      { do: "select", id: prio.sid, value: "High" },
      { do: "select", id: "ddlb_priority", key: "High" },
    ]) {
      const action = normalizeAction(raw);
      const asCombo = dropdownAsCombo(action, ovp);
      expect(asCombo.do).toBe("combo");
      expect([raw, judge(ovp, raw)]).toEqual([raw, assessWda(asCombo, ovp, EN)]);
      expect([raw, judge(ovp, raw).risk, runsOff(ovp, raw)]).toEqual([raw, "navigate", true]);
    }
    // The entry it names is the combo's: by its text or its key.
    expect(dropdownAsCombo(normalizeAction({ do: "select", id: prio.sid, value: "High" }), ovp)).toMatchObject({ do: "combo", id: prio.sid, key: "High" });
    expect(dropdownAsCombo(normalizeAction({ do: "f4", id: prio.sid }), ovp)).toMatchObject({ do: "combo", id: prio.sid });
    // Only on a dropdown, and select only with an entry: the rest stays as it was, and is judged as before.
    for (const raw of [{ do: "select", id: prio.sid }, { do: "f4", id: order.sid }, { do: "select", id: tabs.sid, value: "Items" }, { do: "press", id: save.sid }]) {
      const action = normalizeAction(raw);
      expect(dropdownAsCombo(action, ovp)).toBe(action);
    }
    // Writes stay refused with writes off.
    expect(runsOff(ovp, { do: "select", id: prio.sid })).toBe(false);
    expect(runsOff(ovp, { do: "press", id: save.sid })).toBe(false);
    expect(runsOff(ovp, { do: "key", key: "Ctrl+S" })).toBe(false);
  });
  test("an action a control does not take is unknown: refused with writes off", () => {
    for (const raw of [
      { do: "set", id: edit.sid, value: "x" },
      { do: "select", id: edit.sid },
      { do: "dblclick", id: tree.sid },
      { do: "check", id: order.sid },
      { do: "press", id: order.sid },
      { do: "press", id: "dummy" },
    ]) {
      if (raw.id === "dummy") {
        expect(() => judge(ovp, raw)).toThrow(/No control "dummy"/);
        continue;
      }
      const a = judge(ovp, raw);
      expect([raw, a.risk, unknownEffect(a), runsOff(ovp, raw)]).toEqual([raw, "commit", true, false]);
    }
  });
  test("without a screen read, nothing with an id is known", () => {
    const a = assessWda(normalizeAction({ do: "press", id: "x" }), undefined, EN);
    expect([a.risk, unknownEffect(a)]).toEqual(["commit", true]);
  });
});

describe("Web Dynpro guard: keys", () => {
  const key = (k: unknown, focus: string[] = [], page: WdaPage = ovp) => judge(page, { do: "key", key: k }, { ...EN, focus });
  test("a hotkey is a press of the button it is bound to", () => {
    expect(key("Ctrl+C")).toMatchObject({ risk: "commit", reason: expect.stringContaining('presses button "Copy"') });
    expect(key("Ctrl+E").risk).toBe("commit");
    expect(key("Ctrl+F").risk).toBe("navigate");
    expect(key("control+f").risk).toBe("navigate");
    expect(key("Ctrl+F5").risk).toBe("navigate");
    expect(runsOff(ovp, { do: "key", key: "Ctrl+C" })).toBe(false);
    expect(runsOff(ovp, { do: "key", key: "Ctrl+F" })).toBe(true);
  });
  test("a key no button is bound to and that the surface does not know: unknown", () => {
    for (const k of ["Ctrl+X", "Shift+F3", "F8", "Alt+F4"]) {
      const a = key(k);
      expect([k, a.risk, unknownEffect(a)]).toEqual([k, "commit", true]);
    }
  });
  test("Ctrl+S saves", () => {
    expect(key("Control+S")).toMatchObject({ risk: "commit", reason: "key Control+s saves" });
    expect(key(11).risk).toBe("commit");
  });
  test("focus keys, page keys and F4 read; Escape closes what is on top", () => {
    for (const k of ["Tab", "Shift+Tab", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "PageDown", "PageUp", "Home", "End", "F4"]) expect([k, key(k).risk]).toEqual([k, "read"]);
    expect(key("Escape").risk).toBe("navigate");
    expect(key(12).risk).toBe("navigate");
  });
  test("Enter and Space press the focused button, by its rules", () => {
    expect(key("Enter", [refresh.dom]).risk).toBe("navigate");
    expect(key("Enter", ["WD-inner", edit.dom, "WD-outer"])).toMatchObject({ risk: "commit", reason: expect.stringContaining('presses button "Edit"') });
    expect(key("Space", [save.dom]).risk).toBe("commit");
    expect(key("Enter", [logOff.dom]).closes).toBe(true);
  });
  test("Enter in a field runs the app's action for it: unknown, but in a search area with its own Go it searches", () => {
    const a = key("Enter", [order.dom]);
    expect([a.risk, unknownEffect(a)]).toEqual(["commit", true]);
    const sel = ctl("field", "wd_select_options_20.ztest_order:v_select_options.inp_order", "Order", ["edit"]);
    const go = btn("wd_select_options_20.ztest_order:v_select_options.fiori_go", "Go");
    expect(key("Enter", [sel.dom], pageOf(win("main", "", sel, go))).risk).toBe("read");
    // Without a search button of its own, or with another area's: Enter runs the screen's action.
    expect(key("Enter", [sel.dom], pageOf(win("main", "", sel))).risk).toBe("commit");
    expect(key("Enter", [sel.dom], pageOf(win("main", "", sel, treeSearch))).risk).toBe("commit");
    expect(key(0, [order.dom]).risk).toBe("commit");
    // Live, S/4 TM cockpit 2026-12-06: "Save Search As" sits in the search area; Enter there may save the search.
    const saveAs = ctl("field", "wd_select_options_20.ztest_order:v_select_options.inp_save_search.1", "Save Search As", ["edit"]);
    expect(key("Enter", [saveAs.dom], pageOf(win("main", "", sel, go, saveAs)))).toMatchObject({ risk: "commit", reason: 'key Enter in field "Save Search As": its label says it writes' });
  });
  test("Space ticks or selects; Delete and Backspace edit a field and nothing else", () => {
    expect(key("Space", [hazard.dom]).risk).toBe("navigate");
    expect(key("Delete", [order.dom]).risk).toBe("navigate");
    expect(key("Backspace", [order.dom]).risk).toBe("navigate");
    expect(key("Delete", [note.dom]).risk).toBe("commit");
    expect(key("Delete", [tree.dom]).risk).toBe("commit");
  });
  test("Enter, Space, Delete with the focus on nothing read: unknown, refused with writes off", () => {
    for (const k of ["Enter", "Space", "Delete", "Backspace"])
      for (const focus of [[], ["WD-nothing"]]) {
        const a = key(k, focus);
        expect([k, focus, a.risk, decide(off, normalizeAction({ do: "key", key: k }), a).run]).toEqual([k, focus, "commit", false]);
      }
  });
  test("in a launchpad frame (unreadFloor), a key whose control the reader does not see is refused but Tab and Shift+Tab; one it sees is its rules'", () => {
    const floor = (k: unknown, focus: string[] = [], page: WdaPage | undefined = ovp) => assessWda(normalizeAction({ do: "key", key: k }), page, { ...EN, focus, unreadFloor: true });
    for (const page of [ovp, undefined])
      for (const focus of [[], ["WD-nothing"]])
        for (const k of ["Escape", 12, "F4", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "PageDown", "PageUp", "Home", "End", "Enter", "Space", "Delete"]) {
          const a = floor(k, focus, page);
          expect([k, a.risk, decide(off, normalizeAction({ do: "key", key: k }), a).run]).toEqual([k, "commit", false]);
        }
    for (const k of ["Tab", "Shift+Tab"]) expect([k, floor(k).risk, floor(k, [], undefined).risk]).toEqual([k, "read", "read"]);
    // The reader sees the control: its rules as in a tab of its own.
    for (const k of ["ArrowDown", "PageDown", "F4"]) expect([k, floor(k, [order.dom]).risk]).toEqual([k, "read"]);
    expect(floor("Escape", [order.dom]).risk).toBe("navigate");
    expect(floor("Ctrl+F").risk).toBe("navigate");
    expect(floor("Ctrl+C").risk).toBe("commit");
  });
  test("hotkeys as Playwright presses them", () => {
    expect(["Ctrl+E", "CTRL_SHIFT_F5", "Strg+e", "F8", "Shift+F3", "Alt+F4", "Enter", "e", "Shift+E", "Ctrl+Foo"].map((k) => hotkeyPress(k))).toEqual([
      "Control+e",
      "Control+Shift+F5",
      "Control+e",
      "F8",
      "Shift+F3",
      "Alt+F4",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe("Web Dynpro guard: review of the judge (keys, split buttons, wizards, popups)", () => {
  const ctxOf = (title: string, focus: string[] = [], more: Partial<WdaJudgeContext> = {}): WdaJudgeContext => ({ language: "EN", title, focus, ...more });
  const runs = (p: WdaPage, raw: Record<string, unknown>, ctx: WdaJudgeContext) => decide(off, normalizeAction(raw), assessWda(normalizeAction(raw), p, ctx)).run;

  test("Space or Enter on a button or link the screen does not read is unknown, whatever control holds it", () => {
    const list = ctl("table", `${TREE}.worklist`, "Worklist", [], { table: { cols: ["Task"], rows: [{ index: 0, cells: ["Approve"] }], total: 1, first: 0, visible: 5, tree: false } });
    const p = pageOf(win("main", "", tabs, list, tree));
    // A row-action button in a cell (not read: a cell's control is read with its row), a split button's root.
    for (const [focus, c] of [
      [["WD-cellbtn", "WD-td", list.dom], list],
      [["WD-cellbtn", "WD-td", tree.dom], tree],
      [["WD02E2-r", "WD-toolbar", tabs.dom], tabs],
    ] as const)
      for (const k of ["Space", "Enter"]) {
        const raw = { do: "key", key: k };
        const a = judge(p, raw, ctxOf("Display Test Order", [...focus], { focusPress: true }));
        expect([c.kind, k, a.risk, runs(p, raw, ctxOf("Display Test Order", [...focus], { focusPress: true }))]).toEqual([c.kind, k, "commit", false]);
        // Unknown whether it is a button: the same.
        expect([c.kind, k, judge(p, raw, ctxOf("Display Test Order", [...focus])).risk]).toEqual([c.kind, k, "commit"]);
      }
    // A cell that is no button (its text, its row selector): Space selects the row.
    expect(judge(p, { do: "key", key: "Space" }, ctxOf("Display Test Order", ["WD-td", list.dom], { focusPress: false })).risk).toBe("navigate");
    expect(judge(p, { do: "key", key: "Space" }, ctxOf("Display Test Order", [list.dom])).risk).toBe("navigate");
  });

  test("a value help's row picked on an initial screen not for display: tree select, Space and the moving keys commit too", () => {
    const num = ctl("field", `${FORM}.fgl2_init_order.1`, "Order", ["edit", "required", "f4"]);
    const cont = btn(`${FOOT}.fpm_ca_footer_toolbar_init_fpm_leave_initial_screen_1`, "Continue", "emphasized");
    const list = ctl("table", "wdr_f4_elementary.wdr_f4_elementary_/ztest/sh_order:v_value_list.c_table", "", [], { table: { cols: ["Order"], rows: [{ index: 0, cells: ["4711"] }], total: 1, first: 0, visible: 5, tree: false } });
    const p = pageOf(win("main", "", num, cont), win("popup1", "Select: Order", list, btn("", "Cancel")));
    const change = ctxOf("Change Test Order", [list.dom], { focusPress: false });
    expect(judge(p, { do: "tree", id: "c_table", row: 0, how: "select" }, change).risk).toBe("commit");
    expect(runs(p, { do: "tree", id: "c_table", row: 0, how: "select" }, change)).toBe(false);
    expect(judge(p, { do: "tree", id: "c_table", row: 0, how: "expand" }, change).risk).toBe("read");
    for (const k of ["Space", "ArrowDown", "ArrowUp", "PageDown", "Home", "End"]) expect([k, runs(p, { do: "key", key: k }, change)]).toEqual([k, false]);
    expect(runs(p, { do: "key", key: "Tab" }, change)).toBe(true);
    // On a display screen, the same keys only move.
    const display = ctxOf("Display Test Order", [list.dom], { focusPress: false });
    expect(judge(p, { do: "tree", id: "c_table", row: 0, how: "select" }, display).risk).toBe("navigate");
    expect(judge(p, { do: "key", key: "Space" }, display).risk).toBe("navigate");
    expect(judge(p, { do: "key", key: "ArrowDown" }, display).risk).toBe("read");
  });

  test("a Next without FPM's stable id, by a roadmap: into the last step it commits, like selecting that step", () => {
    const rm = (selected: number) => ctl("roadmap", "", "", [], { options: ["Select", "Details", "Review", "Confirmation"], selected });
    const next = btn("", "Next");
    const at = (n: number) => pageOf(win("main", "", rm(n), btn("", "Previous"), next));
    expect(judge(at(2), { do: "press", id: "main/btn[1]" }).risk).toBe("commit");
    expect(judge(at(2), { do: "key", key: "Enter" }, ctxOf("Create", [next.dom])).risk).toBe("commit");
    expect(judge(at(2), { do: "select", id: "main/rm[0]", value: "Confirmation" }).risk).toBe("commit");
    expect(judge(at(0), { do: "press", id: "main/btn[1]" }).risk).toBe("navigate");
    // Previous goes back: never into the last step.
    expect(judge(at(2), { do: "press", id: "main/btn[0]" }).risk).toBe("navigate");
    // Without a roadmap, a Next (of a list's pages) only moves.
    expect(judge(pageOf(win("main", "", btn("", "Next"))), { do: "press", id: "main/btn[0]" }).risk).toBe("navigate");
  });

  test("a wizard in a popup is judged by its own roadmap, not the page's", () => {
    const GAF = "fpm_gaf_component.ztest_wizard:cnr_view";
    const main = ctl("roadmap", `${GAF}.roadmap`, "", [], { options: ["A", "B", "C", "D", "E"], selected: 0 });
    const inner = ctl("roadmap", "", "", [], { options: ["One", "Two", "Three"], selected: 1 });
    const next = btn(`fpm_gaf_component.ztest_dialog:cnr_view.next_step_cp`, "Next");
    const p = pageOf(win("main", "", main, btn(`${GAF}.next_step_cp`, "Next")), win("popup1", "Wizard", inner, next));
    expect(judge(p, { do: "press", id: next.sid }).risk).toBe("commit");
    expect(judge(p, { do: "press", id: `${GAF}.next_step_cp` }).risk).toBe("navigate");
    // Several roadmaps, none in Next's window: unknown, so it finishes.
    const two = pageOf(win("main", "", main, inner), win("popup1", "Wizard", next));
    expect(judge(two, { do: "press", id: next.sid }).risk).toBe("commit");
  });

  test("the TM cockpit's selection: no Go, so Enter in a field does what Continue does: commit", () => {
    // From the S/4 TM cockpit's selection screen: fields in a search area, no search button, the footer's Continue.
    const SEL = "wd_select_options_20./scmtms/pln.fpm_search_uibb_/scmtms/wdcc_pln_sel:v_select_options";
    const low = ctl("field", `${SEL}.inp_low_gr1_1`, "Freight Order", ["edit"]);
    const cont = btn(`${FOOT}.fpm_ca_footer_toolbar_initialscreen_aid_start_planning`, "Continue", "emphasized", "Ctrl+F8");
    const p = pageOf(win("main", "", low, cont));
    const ctx = ctxOf("Transportation Cockpit", [low.dom], { focusPress: false });
    expect(judge(p, { do: "key", key: "Enter" }, ctx).risk).toBe("commit");
    expect(runs(p, { do: "key", key: "Enter" }, ctx)).toBe(false);
    expect(judge(p, { do: "press", id: cont.sid }, ctx).risk).toBe("commit");
    expect(judge(p, { do: "set", id: low.sid, value: "4711000050" }, ctx).risk).toBe("read");
  });

  test("a split button's press runs its main part: judged by its text, not as a menu that only opens", () => {
    const split = btn(`${HEAD}.fpm_ca_toolbar_element_id_32`, "Follow Up", "menu", "split");
    const p = pageOf(win("main", "", split, followUp));
    expect(judge(p, { do: "press", id: split.sid }).risk).toBe("commit");
    expect(runs(p, { do: "press", id: split.sid }, EN)).toBe(false);
    // Its menu's entries are judged as any menu's: the act opens it on its other part.
    expect(judge(p, { do: "press", id: split.sid, button: "Display Freight Unit" }).risk).toBe("navigate");
    expect(judge(p, { do: "press", id: followUp.sid }).risk).toBe("navigate");
  });

  test("the only OK of a popup with input submits it: commit", () => {
    const reason = ctl("field", "", "Reason", ["edit"]);
    const p = pageOf(win("main", "", order), win("popup1", "Reject", reason, btn("", "OK")));
    expect(judge(p, { do: "press", id: "popup1/btn[0]" })).toMatchObject({ risk: "commit", reason: expect.stringContaining("agrees") });
    const shownOnly = pageOf(win("main", "", order), win("popup1", "Info", ctl("field", "", "Reason", ["read-only"]), btn("", "OK")));
    expect(judge(shownOnly, { do: "press", id: "popup1/btn[0]" }).risk).toBe("navigate");
  });

  test("a hotkey bound to several buttons: the worst of them", () => {
    const a1 = btn("ztest.a:v_one.btn_refresh", "Refresh", "Ctrl+X");
    const a2 = btn("ztest.b:v_two.btn_purge", "Purge", "Ctrl+X");
    const p = pageOf(win("main", "", a1, a2));
    expect(judge(p, { do: "key", key: "Ctrl+X" })).toMatchObject({ risk: "commit", reason: expect.stringContaining("bound to 2 buttons") });
    expect(judge(pageOf(win("main", "", a1)), { do: "key", key: "Ctrl+X" }).risk).toBe("navigate");
  });
});

describe("Web Dynpro guard: the refusal says what to do in a Web Dynpro app", () => {
  test("the app's Cancel, not /n", () => {
    const action = normalizeAction({ do: "press", id: save.sid });
    const a = judge(ovp, { do: "press", id: save.sid });
    const first = decide(off, action, a, false, "webdynpro");
    expect(first).toMatchObject({ run: false, refused: expect.stringContaining("Use the app's Cancel") });
    expect(JSON.stringify(first)).not.toContain('"/n"');
    expect(decide(off, action, a, true, "webdynpro")).toMatchObject({ run: false, refused: expect.stringContaining("(the app's Cancel)") });
    // On a tab the user sees, left for them: released with the app's Cancel, never /n.
    for (const again of [false, true]) {
      const seen = decide(off, action, a, again, "webdynpro", "tab");
      const text = seen.run ? "" : seen.refused;
      expect(seen.run).toBe(false);
      expect(text).toContain("the app's Cancel");
      expect(text).toContain("page");
      expect(text).not.toContain('"/n"');
      expect(text).not.toContain("/n releases");
    }
    // The other surfaces keep their words.
    expect(decide(off, action, a, true)).toMatchObject({ refused: expect.stringContaining("(/n)") });
    expect(decide(off, action, a, true, true)).toMatchObject({ refused: expect.stringContaining("Discard Draft") });
  });
});

describe("Web Dynpro guard: Log Off refused", () => {
  test("the way out is another app, not /n: a Web Dynpro tab has no command field", () => {
    const action = normalizeAction({ do: "press", id: logOff.sid });
    const a = judge(ovp, { do: "press", id: logOff.sid });
    expect(a.closes).toBe(true);
    const v = decide(off, action, a, false, "webdynpro");
    const text = v.run ? "" : v.refused;
    expect(text).toContain('{"do":"open","app":"/NS/APP"}');
    expect(text).not.toContain('"/n"');
    expect(decide(off, action, a)).toMatchObject({ refused: expect.stringContaining('"value":"/n"') });
  });
});

describe("Web Dynpro guard: under writes off nothing that may write runs", () => {
  test("every rule that commits refuses; every press of the object page is judged", () => {
    expect(RULES.filter((r) => r.risk === "commit").length).toBeGreaterThan(8);
    const ran: string[] = [];
    for (const c of ovp.windows[0]?.controls ?? []) {
      if (c.kind !== "button" && c.kind !== "link") continue;
      let run = false;
      try {
        run = runsOff(ovp, { do: "press", id: c.sid });
      } catch (e) {
        expect(e).toBeInstanceOf(ActionError);
      }
      if (run) ran.push(c.label);
    }
    expect(ran.sort()).toEqual(["4711000050", "Cancel", "Check", "Export", "Expand All", "Find", "Follow Up", "Help", "Refresh", "Search", "Settings"].sort());
  });
});

describe("Web Dynpro guard: review of the judge (empty entries, Save and Log Off, search areas, menus of FPM ids)", () => {
  const offLogoff = policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_LOGOFF: "on" });
  const ctxOf = (title: string, focus: string[] = []): WdaJudgeContext => ({ language: "EN", title, focus, focusPress: false });

  test('an empty "button" names no entry: the press is judged as the plain press the act runs', () => {
    for (const b of ["", "  "]) expect("button" in normalizeAction({ do: "press", id: "x", button: b })).toBe(false);
    expect(normalizeAction({ do: "press", id: "x", button: "Display" }).button).toBe("Display");
    // A split button that is emphasized, and one in the page's footer: their main part runs their own action.
    const split = btn(`${HEAD}.fpm_ca_toolbar_element_id_31`, "Display", "menu", "split", "emphasized");
    const preview = btn(`${FOOT}.fpm_ca_footer_toolbar_main_element_id_9`, "Show Preview", "menu", "split");
    const p = pageOf(win("main", "", split, preview));
    for (const c of [split, preview])
      for (const b of ["", " "]) {
        const raw = { do: "press", id: c.sid, button: b };
        expect([c.label, judge(p, raw).risk, runsOff(p, raw)]).toEqual([c.label, "commit", false]);
      }
  });

  test("Save and Log Off is refused, also with log off allowed: writing and logging off run as separate steps", () => {
    const both = ctl("link", "ztest_order.main:v_main.lnk_save_logoff", "Save and Log Off");
    const p = pageOf(win("main", "", both, logOff));
    expect(() => judge(p, { do: "press", id: both.sid })).toThrow(/would save and log off at once/);
    const de = ctl("button", "ztest_order.main:v_main.btn_sichern_abmelden", "Sichern und Abmelden", ["Ctrl+Q"]);
    const pd = pageOf(win("main", "", de));
    expect(() => assessWda(normalizeAction({ do: "press", id: de.sid }), pd, { language: "DE" })).toThrow(ActionError);
    // Its hotkey, and Enter on it, too.
    expect(() => assessWda(normalizeAction({ do: "key", key: "Ctrl+Q" }), pd, { language: "DE" })).toThrow(ActionError);
    expect(() => judge(p, { do: "key", key: "Enter" }, { ...EN, focus: [both.dom], focusPress: true })).toThrow(ActionError);
    // A menu entry Log Off under a menu that saves.
    const menu = btn(`${HEAD}.fpm_ca_toolbar_element_id_50`, "Save", "menu");
    expect(() => judge(pageOf(win("main", "", menu)), { do: "press", id: menu.sid, button: "Log Off" })).toThrow(ActionError);
    // Log Off alone still ends the logon, on its own rule.
    const a = judge(p, { do: "press", id: logOff.sid });
    expect(decide(offLogoff, normalizeAction({ do: "press", id: logOff.sid }), a).run).toBe(true);
  });

  test("a search area is its view: another area's Go does not make Enter here a search", () => {
    // The TM cockpit's selection (no Go) with a second select-options area that has one: the same component name.
    const SEL = "wd_select_options_20./scmtms/pln.fpm_search_uibb_/scmtms/wdcc_pln_sel_criteria_si_00_.sel_opts:v_select_options";
    const OTHER = "wd_select_options_20./ztm/pln.fpm_search_uibb_/ztm/wdcc_other_search_00_.sel_opts:v_select_options";
    const low = ctl("field", `${SEL}.inp_low_gr1_1.1`, "Source Location", ["edit"]);
    const start = btn(`${FOOT}.fpm_ca_footer_toolbar_initialscreen_aid_start_planning`, "Continue", "emphasized");
    const otherField = ctl("field", `${OTHER}.inp_low_gr1_1.1`, "Order", ["edit"]);
    const otherGo = btn(`${OTHER}.fiori_go`, "Go");
    const p = pageOf(win("main", "", low, start, otherField, otherGo));
    expect(judge(p, { do: "key", key: "Enter" }, ctxOf("Transportation Cockpit", [low.dom])).risk).toBe("commit");
    expect(runsOff(p, { do: "key", key: "Enter" }, ctxOf("Transportation Cockpit", [low.dom]))).toBe(false);
    // In the area with its own Go, Enter searches.
    expect(judge(p, { do: "key", key: "Enter" }, ctxOf("Transportation Cockpit", [otherField.dom])).risk).toBe("read");
  });

  test("an entry of FPM's Help or Settings menu is judged by its text: unknown commits", () => {
    for (const [c, entry] of [
      [help, "Frobnicate"],
      [perso, "Adapt Configuration"],
    ] as const) {
      const raw = { do: "press", id: c.sid, button: entry };
      expect([entry, judge(ovp, raw).risk, runsOff(ovp, raw)]).toEqual([entry, "commit", false]);
    }
    // Opening the menu itself only reads or moves.
    expect(runsOff(ovp, { do: "press", id: help.sid })).toBe(true);
    expect(runsOff(ovp, { do: "press", id: perso.sid })).toBe(true);
  });

  test("Enter on a display-titled initial screen opens for display only with FPM's Continue, not an app's own action", () => {
    const num = ctl("field", `${FORM}.fgl2_init_order.1`, "Order", ["edit"]);
    const start = btn(`${FOOT}.fpm_ca_footer_toolbar_initialscreen_aid_start_planning`, "Start", "emphasized");
    const cont = btn(`${FOOT}.fpm_ca_footer_toolbar_init_fpm_leave_initial_screen_1`, "Continue");
    const ctx = ctxOf("Display Planning Workbench", [num.dom]);
    expect(judge(pageOf(win("main", "", num, start)), { do: "press", id: start.sid }, ctx).risk).toBe("commit");
    expect(judge(pageOf(win("main", "", num, start)), { do: "key", key: "Enter" }, ctx).risk).toBe("commit");
    expect(runsOff(pageOf(win("main", "", num, start)), { do: "key", key: "Enter" }, ctx)).toBe(false);
    // With both, which one Enter runs is not known.
    expect(judge(pageOf(win("main", "", num, cont, start)), { do: "key", key: "Enter" }, ctx).risk).toBe("commit");
    expect(judge(pageOf(win("main", "", num, cont)), { do: "key", key: "Enter" }, ctx).risk).toBe("navigate");
  });
});
