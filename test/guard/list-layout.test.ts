/**
 * List functions that only change the view run with writes off: changing or choosing a layout, totals and subtotals,
 * removing a criterion of a view, more selection criteria, an ALV grid's standard functions. Saving or deleting a
 * layout, and a function that creates or posts, stay writes.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Risk } from "../../src/core/types.js";
import { layoutMenu, removesViewCriterion, safeCode, safeWord, viewDialog } from "../../src/guard/words.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen } from "../../src/surfaces/sapgui/facts.js";
import { resolve } from "../../src/surfaces/sapgui/resolve.js";
import { assessAction } from "../../src/surfaces/webgui/assess.js";
import * as guardScreens from "../helpers/guard-screens.js";
import type { MenuEntry } from "../../src/surfaces/webgui/page/menus.js";

// Guard over-refusals with SAP_WRITE=off on list functions that only change the view (eval-design's
// procedure validation, 2026-11-22: ECC REP-07 adds a column through "Change Layout..."). Changing or
// choosing a layout and opening more selection criteria navigate; saving or deleting a layout still writes.
// Synthetic screens in both formats. Each screen offers Save, so the "screen that only displays" rule
// does not carry these cases: the words and codes must.

const off = policyFromEnv({ SAP_WRITE: "off" });
const lines = (...l: string[]) => l.join("\n");

describe("words: list layouts and selection criteria", () => {
  test("changing, choosing or managing a layout is safe; saving or deleting one is not", () => {
    for (const t of ["Change Layout...", "Change Layout (Ctrl+F8)", "Layout ändern...", "Manage Layouts...", "Modifier la mise en forme"])
      expect([t, safeWord("EN", t)]).toEqual([t, "list layout"]);
    expect(safeWord("EN", "Select Layout...")).toBe("choose or select");
    for (const t of ["Save Layout...", "Layout sichern...", "Delete Layout"]) expect([t, safeWord("EN", t)]).toEqual([t, undefined]);
    // In a language the words do not cover, a text proves nothing.
    expect(safeWord("JA", "Change Layout...")).toBeUndefined();
  });
  test("more selection criteria are safe", () => {
    for (const t of ["Further Sel. Criteria", "Further Sel. Criteria (Shift+F4)", "Further sel.criteria (Shift+F8)", "Dynamic Selections", "Weitere Selektionskriterien"])
      expect([t, safeWord("EN", t)]).toEqual([t, "selection criteria and variants"]);
  });
  test("the classic ALV codes for changing and choosing a layout are safe; saving one is not", () => {
    expect(safeCode("&OL0")).toBe(true);
    expect(safeCode("&OAD")).toBe(true);
    expect(safeCode("&AVE")).toBe(false);
  });
  test("a layout menu", () => {
    expect(layoutMenu("EN", "Layout", "Settings")).toBe(true);
    expect(layoutMenu("DE", "Layout", "Einstellungen")).toBe(true);
    expect(layoutMenu("EN", "Settings")).toBe(false);
    expect(layoutMenu("EN", "Save Layout")).toBe(false);
    expect(layoutMenu("JA", "Layout")).toBe(false);
  });
});

// ---- Web GUI: full views ----------------------------------------------------------------------

const LIST = lines(
  "TRANSACTION ZREP7  PROGRAM ZREP7  SCREEN 120  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Customer Items"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[0]  button  Enter (Enter)",
  "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[1]/btn[29]  button  Set Filter (Ctrl+F5)",
  "wnd[0]/tbar[1]/btn[32]  button  Change Layout... (Ctrl+F8)",
  "wnd[0]/tbar[1]/btn[33]  button  Select Layout... (Ctrl+F9)",
  "wnd[0]/tbar[1]/btn[34]  button  Save Layout... (Ctrl+F10)",
  "wnd[0]/tbar[1]/btn[16]  button  Further Sel. Criteria (Shift+F4)",
  "wnd[0]/usr/lbl[1,3]  label  1400000003",
  "wnd[0]/mbar  menubar  List {menu[0]}, Settings {menu[1]}",
);
const MENUS: MenuEntry[] = [
  { sid: "wnd[0]/mbar/menu[1]", text: "Settings", key: "" },
  { sid: "wnd[0]/mbar/menu[1]/menu[0]", text: "Layout", key: "" },
  { sid: "wnd[0]/mbar/menu[1]/menu[0]/menu[0]", text: "Current...", key: "" },
  { sid: "wnd[0]/mbar/menu[1]/menu[0]/menu[1]", text: "Change...", key: "CTRL_F8" },
  { sid: "wnd[0]/mbar/menu[1]/menu[0]/menu[2]", text: "Save...", key: "CTRL_F10" },
  { sid: "wnd[0]/mbar/menu[1]/menu[0]/menu[3]", text: "Delete...", key: "" },
  { sid: "wnd[0]/mbar/menu[1]/menu[0]/menu[4]", text: "Print Out", key: "" },
  { sid: "wnd[0]/mbar/menu[1]/menu[1]", text: "Change...", key: "" },
];
const LAYOUT_POPUP = lines(
  ...LIST.split("\n"),
  'WINDOW wnd[1]  "Change Layout"',
  "wnd[1]/usr/tblSAPLSKBHTC_WRITE_LIST  table  rows 5 (visible 5); columns: Column Name",
  '  row 0: Column Name = "Document Number"',
  "wnd[1]/usr/btnAPP_WL_SING  button  Hide Selected Fields",
  "wnd[1]/usr/btnAPP_FL_SING  button  Show Selected Fields",
  "wnd[1]/tbar[0]/btn[0]  button  Copy (Enter)",
  "wnd[1]/tbar[0]/btn[11]  button  Save Layout (Ctrl+S)",
  "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
);

const web = (action: Action, view = LIST, language = "EN"): Risk => assessAction(action, view, MENUS, { language }).risk;
const runs = (action: Action, view = LIST) => decide(off, normalizeAction(action), assessAction(action, view, MENUS, { language: "EN" })).run;

describe("Web GUI: list functions that only change the view run with writing off", () => {
  const RUN: [string, Action, string?][] = [
    ["Change Layout...", { do: "press", id: "wnd[0]/tbar[1]/btn[32]" }],
    ["Change Layout by okcode &OL0", { do: "okcode", value: "&OL0" }],
    ["Select Layout by okcode &OAD", { do: "okcode", value: "&OAD" }],
    ["Further Sel. Criteria", { do: "press", id: "wnd[0]/tbar[1]/btn[16]" }],
    ["Set Filter (already allowed)", { do: "press", id: "wnd[0]/tbar[1]/btn[29]" }],
    ["Select Layout (already allowed)", { do: "press", id: "wnd[0]/tbar[1]/btn[33]" }],
    ["Settings > Layout > Change...", { do: "select", id: "wnd[0]/mbar/menu[1]/menu[0]/menu[1]" }],
    ["Settings > Layout > Current...", { do: "select", id: "wnd[0]/mbar/menu[1]/menu[0]/menu[0]" }],
    ["Change Layout: Hide Selected Fields", { do: "press", id: "wnd[1]/usr/btnAPP_WL_SING" }, LAYOUT_POPUP],
    ["Change Layout: Show Selected Fields", { do: "press", id: "wnd[1]/usr/btnAPP_FL_SING" }, LAYOUT_POPUP],
    ["Change Layout: Copy (Enter)", { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, LAYOUT_POPUP],
  ];
  for (const [name, action, view] of RUN) test(name, () => expect([name, runs(action, view ?? LIST)]).toEqual([name, true]));

  test("saving or deleting a layout is still a write", () => {
    expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[34]" })).toBe("commit");
    expect(web({ do: "okcode", value: "&AVE" })).toBe("commit");
    expect(web({ do: "select", id: "wnd[0]/mbar/menu[1]/menu[0]/menu[2]" })).toBe("commit");
    expect(web({ do: "select", id: "wnd[0]/mbar/menu[1]/menu[0]/menu[3]" })).toBe("commit");
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[11]" }, LAYOUT_POPUP)).toBe("commit");
  });
  test("a function named as acting in the layout menu, or a menu entry outside it, is not carried by the layout menu", () => {
    expect(web({ do: "select", id: "wnd[0]/mbar/menu[1]/menu[0]/menu[4]" })).toBe("commit");
    expect(web({ do: "select", id: "wnd[0]/mbar/menu[1]/menu[1]" })).toBe("commit");
  });
  test("in a language the words do not cover, only the codes are trusted", () => {
    expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[32]" }, LIST, "JA")).toBe("commit");
    expect(web({ do: "okcode", value: "&OL0" }, LIST, "JA")).toBe("navigate");
  });
});

// ECC's Change Layout names its Enter button "Adopt (Enter)" (bench REP-07, Web GUI ECC, 2026-12-05: refused 4 of 4 runs).
const ECC_LAYOUT_POPUP = lines(
  ...LIST.split("\n"),
  'WINDOW wnd[1]  "Change Layout"',
  "wnd[1]/usr/btnAPP_WL_SING  button  Hide Selected Fields",
  "wnd[1]/usr/btnLAY_SAVE  button  Save Layout",
  "wnd[1]/usr/btnLAY_ADOPT  button  Adopt",
  "wnd[1]/usr/btnLAY_SVAD  button  Adopt and Save (Shift+F1)",
  "wnd[1]/usr/btnLAY_TRANS  button  Transport",
  "wnd[1]/tbar[0]/btn[0]  button  Adopt (Enter)",
  "wnd[1]/tbar[0]/btn[11]  button  Save Layout (Ctrl+S)",
  "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
);
const refusal = (action: Action, view: string): string => {
  const v = decide(off, normalizeAction(action), assessAction(action, view, MENUS, { language: "EN" }));
  return v.run ? "" : v.refused;
};

describe("Web GUI: Adopt (Enter) in ECC's Change Layout", () => {
  test("Adopt on Enter navigates and runs with writing off", () => {
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, ECC_LAYOUT_POPUP)).toBe("navigate");
    expect(runs({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, ECC_LAYOUT_POPUP)).toBe(true);
    expect(runs({ do: "key", key: 0 }, ECC_LAYOUT_POPUP)).toBe(true);
  });
  test("saving the layout in the same dialog is still a write, refused as one", () => {
    for (const id of ["wnd[1]/tbar[0]/btn[11]", "wnd[1]/usr/btnLAY_SAVE", "wnd[1]/usr/btnLAY_SVAD"]) {
      expect([id, web({ do: "press", id }, ECC_LAYOUT_POPUP)]).toEqual([id, "commit"]);
      expect(refusal({ do: "press", id }, ECC_LAYOUT_POPUP)).toContain(`This step is left to the user: tell the user what you prepared (the values), so they can enter it in their own SAP and press`);
      expect(refusal({ do: "press", id }, ECC_LAYOUT_POPUP)).not.toContain(id);
    }
  });
  test("Adopt not bound to Enter, and an unknown button of the dialog, are still refused", () => {
    for (const id of ["wnd[1]/usr/btnLAY_ADOPT", "wnd[1]/usr/btnLAY_TRANS"]) {
      expect([id, web({ do: "press", id }, ECC_LAYOUT_POPUP)]).toEqual([id, "commit"]);
      expect(refusal({ do: "press", id }, ECC_LAYOUT_POPUP)).toContain("If it is the step the task needs, tell the user what you prepared (the values), so they can enter it in their own SAP and press");
    }
  });
  test("Adopt on Enter of a popup that asks to save is still a write", () => {
    const ask = lines(...LIST.split("\n"), 'WINDOW wnd[1]  "Save Layout"', "wnd[1]/usr/txtMSG  label  Do you want to save the layout?", "wnd[1]/tbar[0]/btn[0]  button  Adopt (Enter)", "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)");
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, ask)).toBe("commit");
  });
  test("a plain unknown button elsewhere is still refused, worded as a step that was refused", () => {
    const screen = lines(...LIST.split("\n"), "wnd[0]/usr/btnZDOIT  button  Process");
    expect(web({ do: "press", id: "wnd[0]/usr/btnZDOIT" }, screen)).toBe("commit");
    const text = refusal({ do: "press", id: "wnd[0]/usr/btnZDOIT" }, screen);
    expect(text).toContain('If it is the step the task needs, tell the user what you prepared (the values), so they can enter it in their own SAP and press "Process".');
    expect(text).not.toContain("It is left for the user");
  });
});

// ---- SAP GUI for Windows: the host's facts --------------------------------------------------------

// btn takes the tooltip, then the text; describes that take guard-screens' btn (the text, then the tooltip) say so.
const btn = (id: string, tip: string, text = ""): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip, changeable: true });
const menu = (id: string, text: string): Control => ({ id, type: "GuiMenu", name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", changeable: true });

function sapgui(language = "EN"): Screen {
  const main: Control[] = [
    { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Customer Items", tip: "", changeable: false },
    { id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd" },
    btn("wnd[0]/tbar[0]/btn[0]", "Enter   (Enter)"),
    btn("wnd[0]/tbar[0]/btn[11]", "Save   (Ctrl+S)"),
    btn("wnd[0]/tbar[0]/btn[3]", "Back   (F3)"),
    btn("wnd[0]/tbar[1]/btn[32]", "Change Layout...   (Ctrl+F8)"),
    btn("wnd[0]/tbar[1]/btn[34]", "Save Layout...   (Ctrl+F10)"),
    btn("wnd[0]/tbar[1]/btn[16]", "Further Sel. Criteria   (Shift+F4)", "Further Sel. Criteria"),
    menu("wnd[0]/mbar/menu[1]", "Settings"),
    menu("wnd[0]/mbar/menu[1]/menu[0]", "Layout"),
    menu("wnd[0]/mbar/menu[1]/menu[0]/menu[1]", "Change..."),
    menu("wnd[0]/mbar/menu[1]/menu[0]/menu[2]", "Save..."),
    menu("wnd[0]/mbar/menu[1]/menu[1]", "Change..."),
  ];
  return { transaction: "ZREP7", program: "ZREP7", screen: "0120", language, activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Customer Items", controls: main }] };
}
const gui = (action: Action, s = sapgui()): Risk => assess(s, action, action.id ? resolve(s, action.id) : undefined).risk;

describe("SAP GUI: list functions that only change the view run with writing off", () => {
  test("Change Layout, &OL0, Further Sel. Criteria, Settings > Layout > Change...", () => {
    expect(gui({ do: "press", id: "wnd[0]/tbar[1]/btn[32]" })).toBe("navigate");
    expect(gui({ do: "okcode", value: "&OL0" })).toBe("navigate");
    expect(gui({ do: "press", id: "wnd[0]/tbar[1]/btn[16]" })).toBe("navigate");
    expect(gui({ do: "select", id: "wnd[0]/mbar/menu[1]/menu[0]/menu[1]" })).toBe("navigate");
  });
  test("saving a layout is still a write, and Change... outside the layout menu is not carried", () => {
    expect(gui({ do: "press", id: "wnd[0]/tbar[1]/btn[34]" })).toBe("commit");
    expect(gui({ do: "select", id: "wnd[0]/mbar/menu[1]/menu[0]/menu[2]" })).toBe("commit");
    expect(gui({ do: "select", id: "wnd[0]/mbar/menu[1]/menu[1]" })).toBe("commit");
  });
});

// ---- Change Layout's button and dialog (benchmark gate) --------------------------------------------------------------

// The benchmark gate (2026-12-07, REP-07): "Change Layout..." and the layout dialog's "Show selected fields" and
// "Adopt (Enter)" run; saving a layout stays a write.

describe("Change Layout runs with writes off; saving a layout stays a write (REP-07)", () => {
  // btn here takes the text, then the tooltip (guard-screens' btn), unlike this file's own btn (tooltip, then text).
  const { btn, guiRuns, rateGui: gui, rateWeb: web, webRuns } = guardScreens;
  const VA05 = lines(
    "TRANSACTION VA05  PROGRAM SAPMV75A  SCREEN 500  SYSTEM XYZ (800) host",
    'WINDOW wnd[0]  "List of Sales Orders (9 Entries)"',
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[1]/btn[32]  button  Change Layout... (Ctrl+F8)",
    "wnd[0]/usr/cntlGRID1/shellcont/shell  grid  9 rows; columns: VBELN=Sales Doc.",
  );
  const DIALOG = lines(
    VA05,
    'WINDOW wnd[1]  "Change Layout"',
    "wnd[1]/usr/tabsG_TS_ALV/tabpALV_M_R1/ssubSUB_CONFIGURATION:SAPLSALV_CUL_COLUMN_SELECTION:0620/btnAPP_WL_SING  button  Show selected fields",
    "wnd[1]/usr/tabsG_TS_ALV/tabpALV_M_R1/ssubSUB_CONFIGURATION:SAPLSALV_CUL_COLUMN_SELECTION:0620/btnAPP_FL_SING  button  Hide selected fields",
    "wnd[1]/usr/tabsG_TS_ALV/tabpALV_M_R1/ssubSUB_CONFIGURATION:SAPLSALV_CUL_COLUMN_SELECTION:0620/cntlCONTAINER1_LAYO/shellcont/shell  grid  83 rows \"Column Set\"; columns: SELTEXT=Column Name",
    "wnd[1]/tbar[0]/btn[0]  button  Adopt (Enter)",
    "wnd[1]/tbar[0]/btn[11]  button  Save Layout (Ctrl+S)",
    "wnd[1]/tbar[0]/btn[12]  button  Cancel (Escape)",
  );
  test("Web GUI", () => {
    expect(webRuns(VA05, { do: "press", id: "wnd[0]/tbar[1]/btn[32]" })).toBe(true);
    expect(webRuns(VA05, { do: "key", key: "Ctrl+F8" })).toBe(true);
    expect(webRuns(DIALOG, { do: "press", id: "btnAPP_WL_SING" })).toBe(true);
    expect(webRuns(DIALOG, { do: "press", id: "btnAPP_FL_SING" })).toBe(true);
    expect(webRuns(DIALOG, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toBe(true);
    expect(web(DIALOG, { do: "press", id: "wnd[1]/tbar[0]/btn[11]" }).risk).toBe("commit");
  });
  test("SAP GUI", () => {
    const main: Control[] = [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), btn("wnd[0]/tbar[1]/btn[32]", "", "Change Layout...   (Ctrl+F8)")];
    const list: Screen = { transaction: "VA05", program: "SAPMV75A", screen: "0500", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "List of Sales Orders (9 Entries)", controls: main }] };
    expect(guiRuns(list, { do: "press", id: "wnd[0]/tbar[1]/btn[32]" })).toBe(true);
    expect(guiRuns(list, { do: "key", key: 32 })).toBe(true);
    const S = "wnd[1]/usr/tabsG_TS_ALV/tabpALV_M_R1/ssubSUB_CONFIGURATION:SAPLSALV_CUL_COLUMN_SELECTION:0620";
    const dialog: Screen = {
      ...list,
      activeWindow: "wnd[1]",
      windows: [...list.windows, { id: "wnd[1]", title: "Change Layout", controls: [btn(`${S}/btnAPP_WL_SING`, "", "Show selected fields"), btn(`${S}/btnAPP_FL_SING`, "", "Hide selected fields"), btn("wnd[1]/tbar[0]/btn[0]", "", "Adopt   (Enter)"), btn("wnd[1]/tbar[0]/btn[11]", "", "Save Layout   (Ctrl+S)")] }],
    };
    expect(guiRuns(dialog, { do: "press", id: `${S}/btnAPP_WL_SING` })).toBe(true);
    expect(guiRuns(dialog, { do: "press", id: `${S}/btnAPP_FL_SING` })).toBe(true);
    expect(guiRuns(dialog, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toBe(true);
    expect(guiRuns(dialog, { do: "key", key: 0 })).toBe(true);
    expect(gui(dialog, { do: "press", id: "wnd[1]/tbar[0]/btn[11]" }).risk).toBe("commit");
  });
});

// ---- ALV list functions (Haiku pilot) --------------------------------------------------------------------------------

// Over-refusals with SAP_WRITE=off seen in the Haiku pilot of 2026-11-23 (REP-01, REP-03, REP-07.ecc): ALV's list
// functions that only change the view refused. Screens are rebuilt from the runs' views.

describe("ALV list functions (Haiku pilot of 2026-11-23)", () => {
  const { label, mainScreen: gui, riskOf: risk, SYSTEM_TOOLBAR, tipButton: btn, webRisk: web } = guardScreens;

  describe("words: totals and the criteria of a view", () => {
    test("totals and subtotals of a list", () => {
      for (const t of ["Total (Ctrl+F6)", "Subtotals... (Ctrl+F7)", "Zwischensummen...", "Sous-totaux"]) expect([t, safeWord("EN", t)]).toEqual([t, "totals"]);
      expect(safeWord("EN", "Post Total")).toBeUndefined();
    });
    test("removing a criterion from a view", () => {
      for (const t of ["Remove filter criterion (F6)", "Remove Condition", "Delete Sort Criterion", "Filterkriterium entfernen"]) expect([t, removesViewCriterion("EN", t)]).toEqual([t, true]);
      for (const t of ["Delete", "Remove Item", "Delete and save filter", "Save Condition"]) expect([t, removesViewCriterion("EN", t)]).toEqual([t, false]);
      expect(removesViewCriterion("JA", "Remove Condition")).toBe(false);
      expect(viewDialog("EN", "Filter")).toBe(true);
      expect(viewDialog("EN", "Define Sort Order")).toBe(true);
      expect(viewDialog("EN", "Save Layout")).toBe(false);
    });
  });

  describe("SAP GUI: ALV list functions that only change the view run with writes off", () => {
    const VA05 = gui("VA05", "List of Sales Orders (9 Entries)", [
      ...SYSTEM_TOOLBAR(true),
      btn("wnd[0]/tbar[1]/btn[30]", "Total   (Ctrl+F6)", "Total"),
      btn("wnd[0]/tbar[1]/btn[31]", "Subtotals...   (Ctrl+F7)"),
      btn("wnd[0]/tbar[1]/btn[32]", "Change Layout...   (Ctrl+F8)"),
    ]);
    test("REP-01 / REP-07.ecc: Total, Subtotals, Change Layout", () => {
      expect(risk(VA05, { do: "press", id: "btn[30]" })).toBe("navigate");
      expect(risk(VA05, { do: "press", id: "btn[31]" })).toBe("navigate");
      expect(risk(VA05, { do: "press", id: "btn[32]" })).toBe("navigate");
    });
    test("REP-07.ecc: a screen button named as a grid toolbar button says how to press it", () => {
      expect(() => assess(VA05, { do: "toolbar", id: "btn[32]", button: "btn[32]" }, resolve(VA05, "btn[32]"))).toThrow('Press it: {"do":"press","id":"btn[32]"}');
    });
    test("REP-03: Remove filter criterion in the Filter dialog; the same words outside such a dialog stay a commit", () => {
      const filter: Screen = {
        ...VA05,
        activeWindow: "wnd[1]",
        windows: [
          ...VA05.windows,
          { id: "wnd[1]", title: "Filter", controls: [btn("wnd[1]/usr/btnAPP_FL_SING", "Remove filter criterion   (F6)", "Remove filter criterion (F6)"), btn("wnd[1]/tbar[0]/btn[0]", "Copy   (Enter)")] },
        ],
      };
      expect(risk(filter, { do: "press", id: "wnd[1]/usr/btnAPP_FL_SING" })).toBe("navigate");
      const pricing = gui("VA02", "Change Standard Order 5000: Item Data", [...SYSTEM_TOOLBAR(true), btn("wnd[0]/usr/btnDELETE_COND", "Remove Condition", "Remove Condition")]);
      expect(risk(pricing, { do: "press", id: "btnDELETE_COND" })).toBe("commit");
      const popup: Screen = { ...pricing, activeWindow: "wnd[1]", windows: [...pricing.windows, { id: "wnd[1]", title: "Conditions", controls: [label("wnd[1]/usr/txt", "Conditions"), btn("wnd[1]/usr/btnDEL", "Remove Condition", "Remove Condition")] }] };
      expect(risk(popup, { do: "press", id: "wnd[1]/usr/btnDEL" })).toBe("commit");
    });
  });

  describe("SAP GUI: an ALV grid's own toolbar", () => {
    const GRID = "wnd[0]/usr/cntlITEM_ALV/shellcont/shell";
    const grid = gui("ZORD", "Order", [
      ...SYSTEM_TOOLBAR(true),
      {
        id: GRID,
        type: "GuiShell",
        name: "shell",
        sub: "GridView",
        buttons: [
          { id: "ITEM_CREATE", text: "", tip: "Create New Item", type: "Button" },
          { id: "&DETAIL", text: "", tip: "Detail", type: "Button" },
        ],
      },
    ]);
    test("Create New Item is a commit; a standard ALV code stays navigate", () => {
      expect(risk(grid, { do: "toolbar", id: GRID, button: "ITEM_CREATE" })).toBe("commit");
      expect(risk(grid, { do: "toolbar", id: GRID, button: "&DETAIL" })).toBe("navigate");
    });
  });

  describe("Web GUI: ALV's totals and its filter", () => {
    test("ALV Total and the Filter dialog's Remove filter criterion", () => {
      const list = lines(
        "TRANSACTION VF05  PROGRAM SAPLSALV_CUL_CONFIGURATION  SCREEN 1500",
        'WINDOW wnd[0]  "List of Billing Documents"',
        "wnd[0]/tbar[0]/okcd  command-field",
        "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
        "wnd[0]/tbar[1]/btn[30]  button  Total (Ctrl+F6)",
      );
      expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[30]" }, list)).toBe("navigate");
      const filter = lines(list, 'WINDOW wnd[1]  "Filter"', "wnd[1]/usr/subSUB_CONFIGURATION:SAPLSALV_CUL_FILTER_CRITERIA:0600/btnAPP_FL_SING  button  Remove filter criterion (F6)", "wnd[1]/tbar[0]/btn[0]  button  Copy (Enter)");
      expect(web({ do: "press", id: "btnAPP_FL_SING" }, filter)).toBe("navigate");
    });
  });
});
