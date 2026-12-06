/**
 * The Web Dynpro judge (SAP-61 stage 4): every rule of risk.ts and assess.ts, both ways, through `decide` under
 * SAP_WRITE=off. Pure: screens are built here as the page reader gives them (page.ts), no Chrome.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../src/core/action.js";
import { decide, policyFromEnv, unknownEffect } from "../src/core/guard.js";
import { ActionError, type Assessment } from "../src/core/types.js";
import { assessWda, hotkeyPress, type WdaJudgeContext } from "../src/webdynpro/assess.js";
import type { WdaControl, WdaKind, WdaPage, WdaWindow } from "../src/webdynpro/page.js";
import { RULES, sidTail } from "../src/webdynpro/risk.js";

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
const order = ctl("field", `${FORM}.fgl2_1c98ec17ac451ed8b28fd18b10184029.1`, "Carrier", ["edit", "required", "f4"]);
const note = ctl("field", `${FORM}.inp_note`, "Note", ["read-only"]);
const prio = ctl("dropdown", `${FORM}.ddlb_priority`, "Priority", ["edit"], { options: ["High", "Normal"], value: "Normal" });
const hazard = ctl("checkbox", `${FORM}.chk_hazard`, "Dangerous Goods", [" "]);
const tabs = ctl("tabs", "fpm_ovp_component./ztest/order:page_content.panel_stack_1", "", [], { options: ["General Data", "Items"], selected: 0 });
const tree = ctl("tree", `${TREE}.dynamic_table`, "All Items", [], { table: { cols: ["Item"], rows: [{ index: 0, cells: ["Vehicle"], level: 0, open: true }], total: 1, first: 0, visible: 5, tree: true } });
const expandAll = btn(`${TREE}.fpm_expand_all`, "Expand All");
const exportBtn = btn(`${TREE}.btnc_fpm_export_new`, "Export", "menu");
const treeSearch = btn(`${TREE}.btn_fpm_search`, "Find");
const docLink = ctl("link", `${FORM}.lnk_predecessor`, "6100000050");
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
    expect(judge(ovp, { do: "press", id: help.sid, button: "Technical Help" }).risk).toBe("read");
    // An entry that names only its object is read with its menu's text: "Check Capacity".
    expect(judge(ovp, { do: "press", id: check.sid, button: "Capacity" })).toMatchObject({ risk: "navigate", reason: 'menu entry "Check > Capacity": text says it does not write' });
    expect(judge(ovp, { do: "press", id: followUp.sid, button: "House Bill of Lading" }).risk).toBe("commit");
    expect(judge(ovp, { do: "press", id: check.sid, button: "Ready for Execution" }).risk).toBe("commit");
    expect(judge(ovp, { do: "press", id: exportBtn.sid, button: "Export to Spreadsheet" }).risk).toBe("read");
    expect(judge(ovp, { do: "press", id: exportBtn.sid, button: "Send by Email" }).risk).toBe("commit");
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
    // Live, S/4 TM 2026-12-06: picking 6100000050 in the value help of the initial screen opened the freight order.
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
  test("Enter in a field runs the app's action for it: unknown, but in a search area it searches", () => {
    const a = key("Enter", [order.dom]);
    expect([a.risk, unknownEffect(a)]).toEqual(["commit", true]);
    const sel = ctl("field", "wd_select_options_20.ztest_order:v_select_options.inp_order", "Order", ["edit"]);
    expect(key("Enter", [sel.dom], pageOf(win("main", "", sel))).risk).toBe("read");
    expect(key(0, [order.dom]).risk).toBe("commit");
    // Live, S/4 TM cockpit 2026-12-06: "Save Search As" sits in the search area; Enter there may save the search.
    const saveAs = ctl("field", "wd_select_options_20.ztest_order:v_select_options.inp_save_search.1", "Save Search As", ["edit"]);
    expect(key("Enter", [saveAs.dom], pageOf(win("main", "", sel, saveAs)))).toMatchObject({ risk: "commit", reason: 'key Enter in field "Save Search As": its label says it writes' });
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

describe("Web Dynpro guard: the refusal says what to do in a Web Dynpro app", () => {
  test("the app's Cancel, not /n", () => {
    const action = normalizeAction({ do: "press", id: save.sid });
    const a = judge(ovp, { do: "press", id: save.sid });
    const first = decide(off, action, a, false, "webdynpro");
    expect(first).toMatchObject({ run: false, refused: expect.stringContaining("Use the app's Cancel") });
    expect(JSON.stringify(first)).not.toContain('"/n"');
    expect(decide(off, action, a, true, "webdynpro")).toMatchObject({ run: false, refused: expect.stringContaining("(the app's Cancel)") });
    // The other surfaces keep their words.
    expect(decide(off, action, a, true)).toMatchObject({ refused: expect.stringContaining("(/n)") });
    expect(decide(off, action, a, true, true)).toMatchObject({ refused: expect.stringContaining("Discard Draft") });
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
    expect(ran.sort()).toEqual(["6100000050", "Cancel", "Check", "Export", "Expand All", "Find", "Follow Up", "Help", "Refresh", "Search", "Settings"].sort());
  });
});
