/**
 * Web Dynpro's searches with writes off: FPM's "Cancel Search" cancels no document; the OK of a search's select options
 * takes the conditions into the search; their "Delete Condition", "Insert New Condition", "Clear" and "Reset" change
 * only the conditions, as whole labels. A dialog of the search outside its select options, a question that writes, and
 * POWL's Apply (it keeps the quick criteria in the user's query) stay refused. Synthetic pages.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide } from "../../src/guard/guard.js";
import { commitWord } from "../../src/guard/words.js";
import type { WdaControl, WdaPage, WdaWindow } from "../../src/surfaces/webdynpro/page.js";
import { assessPress } from "../../src/surfaces/webdynpro/risk.js";
import { off, REFUSED, RUNS } from "../helpers/guard-screens.js";

// ---- Cancel Search, and the OK of the select options (field test of 2026-12-15) --------------------------------------

// Field test of 2026-12-15 (SAP-134): "Cancel Search" cancels no document (FPM's list search); OK of a search's select
// options (Maximum Number of Results, the Define Conditions popup) runs. Still refused: a select options popup with a
// question that writes, a dialog the FPM search opens outside its select options (Organize Saved Searches).

const wda = (c: Partial<WdaControl>, w: Partial<WdaWindow> = {}): [WdaControl, WdaWindow, WdaPage] => {
  const control = { kind: "button", sid: "", label: "", states: [], dom: "x", ...c } as WdaControl;
  const window = { name: "main", title: "Search: Purchase Orders", ...w, controls: [...(w.controls ?? []), control] } as WdaWindow;
  const page = { windows: window.name === "main" ? [window] : [{ name: "main", title: "Search: Purchase Orders", controls: [] }, window], ms: 0 } as WdaPage;
  return [control, window, page];
};
const wdaRisk = (c: Partial<WdaControl>, w: Partial<WdaWindow> = {}, language = "EN") => {
  const [control, window, page] = wda(c, w);
  return assessPress(control, window, page, { language }).risk;
};

describe("Cancel Search cancels no document", () => {
  test("in every covered language; Cancel with a document after it still cancels one", () => {
    for (const t of ["Cancel Search", "Cancel search", "Annuler la recherche", "Cancelar búsqueda", "Suche abbrechen"]) expect([t, commitWord(t)]).toEqual([t, undefined]);
    for (const t of ["Cancel Order", "Cancel search order", "Cancel Invoice", "Cancel 10 items"]) expect([t, commitWord(t)]).toEqual([t, "cancel a document"]);
  });
  test("Web Dynpro: FPM's Cancel Search link runs", () => {
    const sid = "fpm_list_uibb_ats.s_epm_fpm_po.fpm_list_uibb_ats_epm_po_ovp_search_list_cfg_00_:list_view.fpm_search_close";
    for (const [lang, label] of [["EN", "Cancel Search"], ["FR", "Annuler la recherche"], ["ES", "Cancelar búsqueda"], ["DE", "Suche abbrechen"]] as const)
      expect([label, wdaRisk({ kind: "link", sid, label }, {}, lang)]).toEqual([label, "navigate"]);
    expect(wdaRisk({ kind: "link", sid, label: "Cancel Purchase Order" })).toBe("commit");
  });
});

describe("Web Dynpro: OK of a search's select options takes the conditions into the search", () => {
  const MAX_OK = "wd_select_options_20.s_epm_fpm_po.fpm_search_uibb_epm_po_ovp_search_cfg_00_.sel_opts:v_edit_max_result_po.btn_ok";
  const SELOPT = "wd_select_options_20.s_epm_fpm_po.fpm_search_uibb_epm_po_ovp_search_cfg_00_.sel_opts.fiori_help_0000000001.selopt_only:v_select_options";
  const VH = "wdr_selopt_20_vh_fiori.s_epm_fpm_po.fpm_search_uibb_epm_po_ovp_search_cfg_00_.sel_opts.fiori_help_0000000001:v_main_pnl";
  const conditions = (extra: WdaControl[] = [], title = "Define Conditions: Purchase Order ID"): Partial<WdaWindow> => ({
    name: "popup1",
    title,
    controls: [
      { kind: "dropdown", sid: `${SELOPT}.operator_ddwn_single_1`, label: "Operator - Purchase Order ID", value: "equal to", states: ["edit"], dom: "a" },
      { kind: "field", sid: `${SELOPT}.inp_low_single_1.1`, label: "Purchase Order ID", value: "*", states: ["edit"], dom: "b" },
      { kind: "link", sid: `${SELOPT}.lnk_add_single_1`, label: "Insert New Condition", states: [], dom: "c" },
      { kind: "field", sid: `${VH}.tkn_include`, label: "Selected Items and Conditions (1)", value: "*", states: ["edit"], dom: "d" },
      { kind: "button", sid: "", label: "Cancel", states: [], dom: "e" },
      ...extra,
    ],
  });
  test("Maximum Number of Results' OK and the Define Conditions popup's OK run", () => {
    expect(wdaRisk({ sid: MAX_OK, label: "OK", states: ["emphasized"] })).toBe("navigate");
    expect(wdaRisk({ sid: "", label: "OK", states: ["emphasized"] }, conditions())).toBe("navigate");
    expect(wdaRisk({ sid: "", label: "Weiter", states: ["emphasized"] }, conditions(), "DE")).toBe("navigate");
  });
  test("still refused: another word, a control of the popup outside the select options, a question that writes, a POWL's OK", () => {
    expect(wdaRisk({ sid: MAX_OK.replace("btn_ok", "btn_save"), label: "Save", states: ["emphasized"] })).toBe("commit");
    expect(wdaRisk({ sid: MAX_OK.replace("btn_ok", "btn_apply"), label: "Apply", states: ["emphasized"] })).toBe("commit");
    const outside: WdaControl = { kind: "field", sid: "fpm_form_uibb.s_epm_fpm_po.po_form:main.note", label: "Note", states: ["edit"], dom: "z" };
    expect(wdaRisk({ sid: "", label: "OK", states: ["emphasized"] }, conditions([outside]))).toBe("commit");
    const question: WdaControl = { kind: "text", sid: `${SELOPT}.txt_question`, label: "", value: "Delete the saved search?", states: [], dom: "q" };
    expect(wdaRisk({ sid: "", label: "OK", states: ["emphasized"] }, conditions([question]))).toBe("commit");
    expect(wdaRisk({ sid: "", label: "OK", states: ["emphasized"] }, conditions([], "Delete View"))).toBe("commit");
    expect(wdaRisk({ sid: "", label: "OK", states: ["emphasized"] }, { name: "popup1", title: "Confirm", controls: [] })).toBe("commit");
    expect(wdaRisk({ sid: "powl_ui_comp.ibo_wda_inbox.powl:master_content.btn_ok", label: "OK", states: ["emphasized"] })).toBe("commit");
  });
  test("still refused: a dialog the FPM search opens outside its select options (Organize Saved Searches, Personalize)", () => {
    const ORG = "fpm_search_uibb_x.s_epm_fpm_po.fpm_search_uibb_epm_po_ovp_search_cfg_00_:v_organize";
    const organize = (title: string): Partial<WdaWindow> => ({
      name: "popup1",
      title,
      controls: [
        { kind: "table", sid: `${ORG}.tbl_saved_searches`, label: "Saved Searches", states: [], dom: "a" },
        { kind: "field", sid: `${ORG}.inp_name`, label: "Name", value: "My open orders", states: ["edit"], dom: "b" },
        { kind: "checkbox", sid: `${ORG}.cb_default`, label: "Default", value: "true", states: ["edit"], dom: "c" },
        { kind: "button", sid: `${ORG}.btn_delete`, label: "Delete", states: [], dom: "d" },
        { kind: "button", sid: "", label: "Cancel", states: [], dom: "e" },
      ],
    });
    for (const [lang, title, ok] of [["EN", "Organize Saved Searches", "OK"], ["EN", "Personalize Search", "OK"], ["DE", "Gespeicherte Suchen verwalten", "OK"], ["DE", "Gespeicherte Suchen verwalten", "Weiter"]] as const)
      expect([title, ok, wdaRisk({ sid: "", label: ok, states: ["emphasized"] }, organize(title), lang)]).toEqual([title, ok, "commit"]);
    expect(wdaRisk({ sid: `${ORG}.btn_ok`, label: "OK", states: ["emphasized"] }, organize("Organize Saved Searches"))).toBe("commit");
  });
});

// ---- Delete Condition, Clear and Reset (field test of 2026-12-16) ----------------------------------------------------

// Field test of 2026-12-16 (SAP-154, SAP-152): "Delete Condition", "Clear", "Reset" of a search's select options run;
// the review of #222 keeps them to whole labels.

describe("a search's select options change their conditions (SAP-152)", () => {
  const SELOPT = "wd_select_options_20.s_epm_fpm_po.fpm_search_uibb_epm_po_ovp_search_cfg_00_.sel_opts";
  const wdaRisk = (c: Partial<WdaControl>, w: Partial<WdaWindow> = {}, language = "EN"): [string, boolean] => {
    const control = { kind: "button", sid: "", label: "", states: [], dom: "x", ...c } as WdaControl;
    const window = { name: "main", title: "Search: Purchase Orders", ...w, controls: [...(w.controls ?? []), control] } as WdaWindow;
    const page = { windows: window.name === "main" ? [window] : [{ name: "main", title: "Search: Purchase Orders", controls: [] }, window], ms: 0 } as WdaPage;
    const r = assessPress(control, window, page, { language });
    return [r.risk, decide(off, normalizeAction({ do: "press", id: control.sid || "x" }), r, false, "webdynpro", "tab").run];
  };
  const adapt: Partial<WdaWindow> = { name: "popup1", title: "Adapt Filters" };

  describe("Web Dynpro: Delete Condition, Clear and Reset of a search's select options", () => {
    test("they run", () => {
      expect(wdaRisk({ kind: "link", sid: `${SELOPT}:v_select_options.lnk_remove_single_2`, label: "Delete Condition" })).toEqual(RUNS);
      expect(wdaRisk({ sid: `${SELOPT}:v_filter_fiori3.btn_clear`, label: "Clear" }, adapt)).toEqual(RUNS);
      expect(wdaRisk({ sid: `${SELOPT}:v_filter_fiori3.btn_reset`, label: "Reset" }, adapt)).toEqual(RUNS);
      expect(wdaRisk({ kind: "link", sid: `${SELOPT}:v_select_options.lnk_remove_single_2`, label: "Bedingung löschen" }, {}, "DE")).toEqual(RUNS);
    });
    test("still refused: outside the select options, a saved search, another word, the same words in a language not covered", () => {
      expect(wdaRisk({ sid: "fpm_search_uibb_x.s_epm_fpm_po.fpm_search_uibb_epm_po_ovp_search_cfg_00_:v_organize.btn_clear", label: "Clear" }, adapt)).toEqual(REFUSED);
      expect(wdaRisk({ kind: "link", sid: "fpm_list_uibb.s_epm_fpm_po:list.lnk_remove", label: "Delete Condition" })).toEqual(REFUSED);
      expect(wdaRisk({ sid: `${SELOPT}:v_filter_fiori3.btn_delete`, label: "Delete Saved Search" }, adapt)).toEqual(REFUSED);
      expect(wdaRisk({ sid: `${SELOPT}:v_filter_fiori3.btn_clear`, label: "Clear and Save" }, adapt)).toEqual(REFUSED);
      expect(wdaRisk({ sid: `${SELOPT}:v_filter_fiori3.btn_clear`, label: "Clear Purchase Orders" }, adapt)).toEqual(REFUSED);
      expect(wdaRisk({ kind: "link", sid: `${SELOPT}:v_select_options.lnk_remove_single_2`, label: "Delete Condition" }, {}, "IT")).toEqual(REFUSED);
    });
  });

  describe("review: Web Dynpro select options, whole labels only", () => {
    test("a label with another word is refused", () => {
      for (const label of ["Delete Condition and Release", "Delete Conditions, Send", "Delete Saved Search Condition", "Delete Pricing Condition", "Clear Draft", "Clear Conditions and Save", "Delete Condition and Post"])
        expect([label, ...wdaRisk({ kind: "link", sid: `${SELOPT}:v_x.btn_x`, label })]).toEqual([label, ...REFUSED]);
    });
    test("the whole labels still run", () => {
      for (const label of ["Delete Condition", "Remove Conditions", "Clear All", "Reset"]) expect([label, ...wdaRisk({ kind: "link", sid: `${SELOPT}:v_x.btn_x`, label })]).toEqual([label, ...RUNS]);
    });
  });
});

// ---- Insert New Condition (release check of 0.9.0) -------------------------------------------------------------------

// Release check of 0.9.0, 2026-12-23 (SAP-219): Fable, S_EPM_FPM_PO, the "Define Conditions" popup of a search field.
// The link "Insert New Condition" of the select options puts another condition row into the search, as "Delete
// Condition" beside it takes one out (in the TM planning search of the guard's gate set the two links stand side by
// side on each row). Nothing runs until Go. Refused as "button of a popup that is not known to be safe".

describe("a search's select options take another condition (SAP-219)", () => {
  const EPM = "wd_select_options_20.s_epm_fpm_po.fpm_search_uibb_epm_po_ovp_search_cfg_00_.sel_opts.fiori_help_0000000001.selopt_only:v_select_options";
  const TM = "wd_select_options_20./scmtms/pln.fpm_search_uibb_/scmtms/wdcc_pln_sel_criteria_si_00_.sel_opts:v_select_options";
  const rated = (c: Partial<WdaControl>, w: Partial<WdaWindow> = {}, language = "EN", entry?: string): [string, boolean] => {
    const control = { kind: "link", sid: "", label: "", states: [], dom: "x", ...c } as WdaControl;
    const window = { name: "main", title: "Search: Purchase Orders", ...w, controls: [...(w.controls ?? []), control] } as WdaWindow;
    const page = { windows: window.name === "main" ? [window] : [{ name: "main", title: "Search: Purchase Orders", controls: [] }, window], ms: 0 } as WdaPage;
    const r = assessPress(control, window, page, { language }, entry);
    return [r.risk, decide(off, normalizeAction({ do: "press", id: control.sid || "x" }), r, false, "webdynpro", "tab").run];
  };
  /** The popup as the run's view showed it: the operator, the value, the two functions of the select options, OK and Cancel. */
  const define: Partial<WdaWindow> = {
    name: "popup1",
    title: "Define Conditions: Purchase Order ID",
    controls: [
      { kind: "dropdown", sid: `${EPM}.operator_ddwn_single_1`, label: "Operator - Purchase Order ID", value: "not empty", states: ["edit"], dom: "a" },
      { kind: "button", sid: `${EPM}.exclude_lnk_single`, label: "Add Conditions To Exclude", states: [], dom: "b" },
      { kind: "button", sid: "", label: "OK", states: ["emphasized"], dom: "c" },
      { kind: "button", sid: "", label: "Cancel", states: [], dom: "d" },
    ] as WdaControl[],
  };

  test("Insert New Condition runs: in the Define Conditions popup, and beside a condition row of the search itself", () => {
    expect(rated({ sid: `${EPM}.lnk_add_single_1`, label: "Insert New Condition" }, define)).toEqual(RUNS);
    expect(rated({ sid: `${TM}.lnk_add_gr1_1`, label: "Insert New Condition" }, { title: "Transportation Cockpit" })).toEqual(RUNS);
    expect(assessPress({ kind: "link", sid: `${EPM}.lnk_add_single_1`, label: "Insert New Condition", states: [], dom: "x" } as WdaControl, define as WdaWindow, { windows: [define as WdaWindow], ms: 0 } as WdaPage, { language: "EN" }).rule).toBe(
      "changes the search's conditions",
    );
  });
  test("still refused: the same label outside the select options, in a dialog of the FPM search, or in a popup of an app", () => {
    expect(rated({ sid: "fpm_list_uibb_ats.s_epm_fpm_po.fpm_list_uibb_ats_epm_po_ovp_search_list_cfg_00_:list_view.lnk_add", label: "Insert New Condition" })).toEqual(REFUSED);
    expect(rated({ sid: "fpm_search_uibb_x.s_epm_fpm_po.fpm_search_uibb_epm_po_ovp_search_cfg_00_:v_organize.lnk_add", label: "Insert New Condition" }, define)).toEqual(REFUSED);
    expect(rated({ sid: "", label: "Insert New Condition" }, define)).toEqual(REFUSED);
    // A pricing condition of a document is data: its own app's link, not the select options'.
    expect(rated({ sid: "fpm_list_uibb.zorder.conditions:list.lnk_add", label: "Insert New Condition" }, { name: "popup1", title: "Conditions: Item 10" })).toEqual(REFUSED);
  });
  test("still refused: another word beside it, a language the words do not cover, an entry of a menu", () => {
    for (const label of ["Insert New Condition and Save", "Insert New Condition, Release", "Insert New Pricing Condition", "Insert New Condition Record", "Insert New Line", "Insert", "New Condition", "Create Condition"])
      expect([label, ...rated({ sid: `${EPM}.lnk_add_single_1`, label }, define)]).toEqual([label, ...REFUSED]);
    expect(rated({ sid: `${EPM}.lnk_add_single_1`, label: "Insert New Condition" }, define, "IT")).toEqual(REFUSED);
    expect(rated({ kind: "button", sid: `${EPM}.btn_more`, label: "More", states: ["menu"] }, define, "EN", "Insert New Condition")).toEqual(REFUSED);
  });
  test("its neighbours in the popup are judged as before: Add Conditions To Exclude refused, OK and Cancel run", () => {
    expect(rated({ kind: "button", sid: `${EPM}.exclude_lnk_single`, label: "Add Conditions To Exclude" }, { ...define, controls: [] })).toEqual(REFUSED);
    const selopts = define.controls?.filter((c) => c.sid) ?? [];
    expect(rated({ kind: "button", sid: "", label: "OK", states: ["emphasized"] }, { ...define, controls: selopts })).toEqual(RUNS);
    expect(rated({ kind: "button", sid: "", label: "Cancel" }, { ...define, controls: selopts })).toEqual(RUNS);
  });
});

// ---- POWL's Apply (F9 residue) ---------------------------------------------------------------------------------------

// Field test rerun of 2026-12-13, F9 residue: POWL's "Apply" (MDG inbox) stays refused: the changed quick criteria are
// kept in the user's query.

describe("Web Dynpro: POWL's Apply stays refused", () => {
  test("Apply of the quick criteria keeps them in the user's query: a write", () => {
    const c = { kind: "button", sid: "powl_ui_comp.ibo_wda_inbox.powl:master_content.apply_button", label: "Apply", states: [] } as unknown as WdaControl;
    const win = { name: "main", title: "Lean Workflow Inbox Application", controls: [c] } as unknown as WdaWindow;
    const page = { windows: [win] } as unknown as WdaPage;
    expect(assessPress(c, win, page, { language: "EN" }).risk).toBe("commit");
  });
});
