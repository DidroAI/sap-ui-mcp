/**
 * A screen that only displays (a display title, a display transaction, no Save on offer), and the popups and links over
 * it: its own buttons navigate with writes off, a popup's Enter or a body button over it runs, a link of its help
 * viewer that only shows runs. Save on offer, a title that changes, a word that acts, a question in a popup or a
 * language the words do not cover keeps the rule from holding.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Risk } from "../../src/core/types.js";
import { displayScreen, displayTitle, showsOnly } from "../../src/guard/words.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen } from "../../src/surfaces/sapgui/facts.js";
import { resolve } from "../../src/surfaces/sapgui/resolve.js";
import { assessAction } from "../../src/surfaces/webgui/assess.js";
import * as guardScreens from "../helpers/guard-screens.js";

// Guard false positives with SAP_WRITE=off on display transactions (bench smoke test of 2026-11-14:
// "Continue" on MM03's Select View(s) popup was refused as a possible write, and the lookup task failed).
// Synthetic screens, built like the live ones, in both formats: the Web GUI reader's full view and the
// SAP GUI host's facts. Each case says what SAP_WRITE=off does with it: a refused write, or it runs.

const off = policyFromEnv({ SAP_WRITE: "off" });
const lines = (...l: string[]) => l.join("\n");

// ---- Web GUI: full views ----------------------------------------------------------------------

const MM03_INIT = lines(
  "TRANSACTION MM03  PROGRAM SAPLMGMM  SCREEN 60  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Display Material (Initial Screen)"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[0]  button  Enter (Enter)",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
  "wnd[0]/tbar[0]/btn[12]  button  Cancel (Escape)",
  "wnd[0]/tbar[1]/btn[5]  button  Select View(s) (F5)",
  "wnd[0]/tbar[1]/btn[6]  button  Org. Levels (F6)",
  "wnd[0]/tbar[1]/btn[7]  button  Data (F7)",
  'wnd[0]/usr/ctxtRMMG1-MATNR  field  Material = "P-109"  (edit)',
  "wnd[0]/mbar  menubar  Material {menu[0]}, Edit {menu[1]}, Goto {menu[2]}, Defaults {menu[3]}, System {menu[4]}, Help {menu[5]}",
);
const VIEWS_POPUP = [
  'WINDOW wnd[1]  "Select View(s)"',
  "wnd[1]/usr/tblSAPLMGMMTC_VIEW  table  rows 14 (visible 14); columns: View",
  '  row 0: View = "Basic Data 1"',
  '  row 1: View = "Basic Data 2"',
  '  row 2: View = "Sales: Sales Org. Data 1"',
  '  row 3: View = "MRP 1"',
  '  row 4: View = "Accounting 1"',
  "wnd[1]/usr/chkUSRM1-AAUSW  checkbox  [ ] View selection only on request",
  "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)",
  "wnd[1]/tbar[0]/btn[6]  button  Org. Levels (F6)",
  "wnd[1]/tbar[0]/btn[7]  button  Data (F7)",
  "wnd[1]/tbar[0]/btn[20]  button  Select All (Shift+F8)",
  "wnd[1]/tbar[0]/btn[21]  button  Deselect All (Shift+F9)",
  "wnd[1]/tbar[0]/btn[14]  button  Default Setting  (Save as Default Values (Shift+F2))",
  "wnd[1]/tbar[0]/btn[12]  button  Cancel (Escape)",
];
const MM03_VIEWS = lines(...MM03_INIT.split("\n"), ...VIEWS_POPUP);

// The same popup over MM01, which creates: Save is on offer, the title says Create, and the popup has its checkbox.
const MM01_VIEWS = lines(
  ...MM03_INIT.replace(/MM03/g, "MM01")
    .replace("Display Material (Initial Screen)", "Create Material (Initial Screen)")
    .split("\n"),
  "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
  ...VIEWS_POPUP,
  "wnd[1]/usr/chkRMMG1_REF-KZCRE  checkbox  [ ] Create views selected",
);

// A display screen whose Save is on offer after all: the title alone does not make it display-only.
const DISPLAY_WITH_SAVE = lines(...MM03_INIT.split("\n"), "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)", ...VIEWS_POPUP);

// A question with a commit word over the display screen: its rules come first.
const SAVE_OVER_DISPLAY = lines(
  ...MM03_INIT.split("\n"),
  'WINDOW wnd[1]  "Save Changes"',
  "wnd[1]/usr/txtSPOP-TEXTLINE1  label  Do you want to save the changes?",
  "wnd[1]/usr/btnSPOP-OPTION1  button  Yes",
  "wnd[1]/usr/btnSPOP-OPTION2  button  No",
  "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)",
);

const web = (action: Action, view: string, language = "EN"): Risk => assessAction(normalizeAction(action), view, [], { language }).risk;

describe("Web GUI: MM03's Select View(s) popup runs with writing off", () => {
  const RUN: [string, Action][] = [
    ["Continue", { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }],
    ["Continue by its short id", { do: "press", id: "btn[0]" }],
    ["Enter", { do: "key", key: 0 }],
    ["Enter by name", { do: "key", key: "Enter" }],
    ["Enter by okcode", { do: "okcode", value: "/0" }],
    ["Select All", { do: "press", id: "wnd[1]/tbar[0]/btn[20]" }],
    ["Select All by key", { do: "key", key: 20 }],
    ["Deselect All", { do: "press", id: "wnd[1]/tbar[0]/btn[21]" }],
    ["Org. Levels", { do: "press", id: "wnd[1]/tbar[0]/btn[6]" }],
    // No menus read: the popup's Data is the display screen's Data again.
    ["Data, without the menus", { do: "press", id: "wnd[1]/tbar[0]/btn[7]" }],
    ["Data by key, without the menus", { do: "key", key: 7 }],
    ["Cancel", { do: "press", id: "wnd[1]/tbar[0]/btn[12]" }],
    ["tick a view", { do: "select", id: "tblSAPLMGMMTC_VIEW", row: 3 }],
    ["the checkbox", { do: "check", id: "chkUSRM1-AAUSW", value: true }],
  ];
  for (const [name, action] of RUN)
    test(name, () => {
      const a = assessAction(normalizeAction(action), MM03_VIEWS, [], { language: "EN" });
      expect([name, a.risk, decide(off, normalizeAction(action), a).run]).toEqual([name, a.risk === "read" ? "read" : "navigate", true]);
    });

  test("Default Setting saves the user's default views: still a write", () => {
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[14]" }, MM03_VIEWS)).toBe("commit");
    expect(web({ do: "key", key: 14 }, MM03_VIEWS)).toBe("commit");
  });
  test("over MM01, which creates, the popup's Data is not ruled safe; Continue (Enter) stays Enter", () => {
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[7]" }, MM01_VIEWS)).toBe("commit");
    expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[7]" }, MM01_VIEWS)).toBe("commit");
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, MM01_VIEWS)).toBe("navigate");
  });
  test("a display title with Save on offer is not a display screen", () => {
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[7]" }, DISPLAY_WITH_SAVE)).toBe("commit");
  });
  test("a save question over a display screen: Yes, Continue and Enter are writes, No is not", () => {
    expect(web({ do: "press", id: "btnSPOP-OPTION1" }, SAVE_OVER_DISPLAY)).toBe("commit");
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, SAVE_OVER_DISPLAY)).toBe("commit");
    expect(web({ do: "key", key: 0 }, SAVE_OVER_DISPLAY)).toBe("commit");
    expect(web({ do: "press", id: "btnSPOP-OPTION2" }, SAVE_OVER_DISPLAY)).toBe("navigate");
  });
  test("in a language the words do not cover, the display rule does not hold", () => {
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[7]" }, MM03_VIEWS, "JA")).toBe("commit");
    // Where the words are not covered, only Back, Exit and Cancel decide by their key: Continue (Enter) is a write.
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, MM03_VIEWS, "JA")).toBe("commit");
  });
});

// ---- SAP GUI for Windows: the host's facts --------------------------------------------------------

// btn takes the tooltip, then the text; describes that take guard-screens' btn (the text, then the tooltip) say so.
const btn = (id: string, tip: string, text = "", changeable = true): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip, changeable });

function sapgui(opts: { transaction?: string; title?: string; saveOn?: boolean; popup?: Control[]; popupTitle?: string; language?: string } = {}): Screen {
  const main: Control[] = [
    { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: opts.title ?? "Display Material (Initial Screen)", tip: "", changeable: false },
    { id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd" },
    btn("wnd[0]/tbar[0]/btn[0]", "Enter   (Enter)"),
    // SAP GUI keeps the Save icon on every screen and greys it out where nothing can be saved.
    btn("wnd[0]/tbar[0]/btn[11]", "Save   (Ctrl+S)", "", opts.saveOn === true),
    btn("wnd[0]/tbar[0]/btn[3]", "Back   (F3)"),
    btn("wnd[0]/tbar[0]/btn[12]", "Cancel   (F12)"),
    btn("wnd[0]/tbar[1]/btn[5]", "Select View(s)   (F5)", "Select View(s)"),
    btn("wnd[0]/tbar[1]/btn[6]", "Org. Levels   (F6)", "Org. Levels"),
    btn("wnd[0]/tbar[1]/btn[7]", "Data   (F7)", "Data"),
    btn("wnd[0]/tbar[1]/btn[18]", "Print   (Shift+F6)", "Print"),
    { id: "wnd[0]/usr/ctxtRMMG1-MATNR", type: "GuiCTextField", name: "RMMG1-MATNR", text: "P-109", tip: "", changeable: true, label: "Material" },
  ];
  const windows = [{ id: "wnd[0]", title: opts.title ?? "Display Material (Initial Screen)", controls: main }];
  if (opts.popup) windows.push({ id: "wnd[1]", title: opts.popupTitle ?? "Select View(s)", controls: [{ id: "wnd[1]", type: "GuiModalWindow", name: "wnd[1]", text: opts.popupTitle ?? "Select View(s)", tip: "", changeable: false }, ...opts.popup] });
  return { transaction: opts.transaction ?? "MM03", program: "SAPLMGMM", screen: "0060", language: opts.language ?? "EN", activeWindow: opts.popup ? "wnd[1]" : "wnd[0]", windows };
}

const VIEWS_FACTS: Control[] = [
  { id: "wnd[1]/usr/tblSAPLMGMMTC_VIEW", type: "GuiTableControl", name: "SAPLMGMMTC_VIEW", rowCount: 14, visibleRowCount: 14, columns: ["View"] },
  { id: "wnd[1]/usr/tblSAPLMGMMTC_VIEW/txtMSICHTAUSW-DYTXT[0,0]", type: "GuiTextField", name: "MSICHTAUSW-DYTXT", text: "Basic Data 1", tip: "", changeable: false },
  { id: "wnd[1]/usr/tblSAPLMGMMTC_VIEW/txtMSICHTAUSW-DYTXT[0,1]", type: "GuiTextField", name: "MSICHTAUSW-DYTXT", text: "MRP 1", tip: "", changeable: false },
  { id: "wnd[1]/usr/chkUSRM1-AAUSW", type: "GuiCheckBox", name: "USRM1-AAUSW", text: "View selection only on request", tip: "", selected: false, changeable: true },
  btn("wnd[1]/tbar[0]/btn[0]", "Continue   (Enter)"),
  btn("wnd[1]/tbar[0]/btn[6]", "Org. Levels   (F6)", "Org. Levels"),
  btn("wnd[1]/tbar[0]/btn[7]", "Data   (F7)", "Data"),
  btn("wnd[1]/tbar[0]/btn[20]", "Select All   (Shift+F8)"),
  btn("wnd[1]/tbar[0]/btn[21]", "Deselect All   (Shift+F9)"),
  btn("wnd[1]/tbar[0]/btn[14]", "Save as Default Values   (Shift+F2)", "Default Setting"),
  btn("wnd[1]/tbar[0]/btn[12]", "Cancel   (F12)"),
];

const gui = (s: Screen, action: Action): Risk => assess(s, action, action.id ? resolve(s, action.id) : undefined).risk;

describe("SAP GUI: MM03's Select View(s) popup runs with writing off", () => {
  const s = sapgui({ popup: VIEWS_FACTS });
  const RUN: [string, Action][] = [
    ["Continue", { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }],
    ["Enter", { do: "key", key: 0 }],
    ["Enter by okcode", { do: "okcode", value: "/0" }],
    ["Select All", { do: "press", id: "wnd[1]/tbar[0]/btn[20]" }],
    ["Deselect All", { do: "press", id: "wnd[1]/tbar[0]/btn[21]" }],
    ["Org. Levels", { do: "press", id: "wnd[1]/tbar[0]/btn[6]" }],
    ["Data: the display screen's Data again", { do: "press", id: "wnd[1]/tbar[0]/btn[7]" }],
    ["Data by key", { do: "key", key: 7 }],
    ["Cancel", { do: "press", id: "wnd[1]/tbar[0]/btn[12]" }],
  ];
  for (const [name, action] of RUN)
    test(name, () => {
      const a = assess(s, action, action.id ? resolve(s, action.id) : undefined);
      expect([name, a.risk, decide(off, normalizeAction(action), a).run]).toEqual([name, "navigate", true]);
    });
  test("Default Setting (Save as Default Values) is still a write", () => {
    expect(gui(s, { do: "press", id: "wnd[1]/tbar[0]/btn[14]" })).toBe("commit");
    expect(gui(s, { do: "key", key: 14 })).toBe("commit");
  });
});

describe("SAP GUI: a screen that only displays", () => {
  test("its own buttons navigate (Data, F7), but not one named as acting (Print)", () => {
    const s = sapgui();
    expect(gui(s, { do: "press", id: "wnd[0]/tbar[1]/btn[7]" })).toBe("navigate");
    expect(gui(s, { do: "key", key: 7 })).toBe("navigate");
    expect(gui(s, { do: "press", id: "wnd[0]/tbar[1]/btn[18]" })).toBe("commit");
  });
  test("Save on offer, a Create title or an uncovered language: not a display screen", () => {
    for (const s of [sapgui({ saveOn: true }), sapgui({ title: "Create Material (Initial Screen)", transaction: "MM01" }), sapgui({ language: "JA" })]) {
      expect(gui(s, { do: "press", id: "wnd[0]/tbar[1]/btn[7]" })).toBe("commit");
      expect(gui({ ...s, activeWindow: "wnd[1]", windows: [...s.windows, ...sapgui({ popup: VIEWS_FACTS }).windows.slice(1)] }, { do: "press", id: "wnd[1]/tbar[0]/btn[7]" })).toBe("commit");
    }
  });
  test("a save question over a display screen: Yes and Enter are writes, No is not", () => {
    const ask = sapgui({
      popupTitle: "Save Changes",
      popup: [
        { id: "wnd[1]/usr/txtSPOP-TEXTLINE1", type: "GuiTextField", name: "SPOP-TEXTLINE1", text: "Do you want to save the changes?", tip: "", changeable: false },
        btn("wnd[1]/usr/btnSPOP-OPTION1", "", "Yes"),
        btn("wnd[1]/usr/btnSPOP-OPTION2", "", "No"),
      ],
    });
    expect(gui(ask, { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" })).toBe("commit");
    expect(gui(ask, { do: "key", key: 0 })).toBe("commit");
    expect(gui(ask, { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION2" })).toBe("navigate");
  });
});

// ---- "Display deletion log": a commit word as the name of what is shown ------------------------------

describe("a display button whose commit word is a noun (showsOnly)", () => {
  test("the words", () => {
    for (const t of ["Display deletion log", "Show reversal document", "Display release strategy (Shift+F5)", "Löschprotokoll anzeigen", "Afficher la suppression"]) expect([t, showsOnly("EN", t)]).toEqual([t, true]);
    for (const t of ["Display and release", "Show + delete", "Delete", "Deletion log", "Display/Delete", "Show print output"]) expect([t, showsOnly("EN", t)]).toEqual([t, false]);
    expect(showsOnly("JA", "Display deletion log")).toBe(false);
  });
  test("a second function joined in any way is not only shown (review P0 #1)", () => {
    for (const t of ["Display order/delete", "Display order+release", "Display order&post", "Display order or delete", "Display order, save", "Display order; post", "Display then release", "Display order with release", "Display log (Delete)"])
      expect([t, showsOnly("EN", t)]).toEqual([t, false]);
    // An "&" may be a mnemonic or a join: read both ways, the join wins. Without it, the same label only shows.
    expect(showsOnly("EN", "Display &deletion log")).toBe(false);
    expect(showsOnly("EN", "Display deletion log (Shift+F5)")).toBe(true);
    // A key combination's "+" joins nothing: written after a space (Web GUI, ME2xN) or before a Web GUI note
    // (review of the guard-words PR, #1). A commit word in any parenthesis still counts.
    for (const t of ["Display deletion log Ctrl+F5", 'Display deletion log (Shift+F5)  (behind ">>")', "Display deletion log Strg+Umsch+F5", "Display deletion log (Ctrl+Shift+F5)"]) expect([t, showsOnly("EN", t)]).toEqual([t, true]);
    for (const t of ["Display order/delete", 'Display log (Delete)  (behind ">>")', "Display order Ctrl+Delete", "Display deletion log + F5"]) expect([t, showsOnly("EN", t)]).toEqual([t, false]);
  });
  test('a term is no join: "Display G/L account", "Display Totals On/Off"; Ctrl+S is no mere key (follow-up of #126)', () => {
    for (const t of ["Display G/L account", "Display A/R line items", "Display Totals On/Off"]) expect([t, showsOnly("EN", t)]).toEqual([t, true]);
    for (const t of ["Display order Ctrl+S", "Display G/L/delete", "Display AB/CD"]) expect([t, showsOnly("EN", t)]).toEqual([t, false]);
    for (const t of ["Display deletion log Ctrl+F5", 'Display deletion log (Shift+F5)  (behind ">>")']) expect([t, web({ do: "press", id: "btnX" }, withButton(MM03_INIT, t))]).toEqual([t, "navigate"]);
    for (const t of ["Display order/delete", "Display order&post", "Display order, save"]) {
      expect([t, web({ do: "press", id: "btnX" }, withButton(MM03_INIT, t))]).toEqual([t, "commit"]);
      expect([t, decide(off, normalizeAction({ do: "press", id: "btnX" }), assessAction(normalizeAction({ do: "press", id: "btnX" }), withButton(MM03_INIT, t), [], { language: "EN" })).run]).toEqual([t, false]);
      const base = sapgui();
      const s = { ...base, windows: [{ ...base.windows[0]!, controls: [...base.windows[0]!.controls, btn("wnd[0]/usr/btnX", "", t)] }] };
      expect([t, gui(s, { do: "press", id: "wnd[0]/usr/btnX" })]).toEqual([t, "commit"]);
    }
  });
  const withButton = (view: string, text: string) => lines(...view.split("\n"), `wnd[0]/usr/btnX  button  ${text}`);
  test("Web GUI: navigates on a screen that only displays, nowhere else", () => {
    expect(web({ do: "press", id: "btnX" }, withButton(MM03_INIT, "Display deletion log"))).toBe("navigate");
    expect(web({ do: "press", id: "btnX" }, withButton(MM03_INIT, "Show reversal document"))).toBe("navigate");
    expect(web({ do: "press", id: "btnX" }, withButton(MM03_INIT, "Display and release"))).toBe("commit");
    expect(web({ do: "press", id: "btnX" }, withButton(MM03_INIT, "Release"))).toBe("commit");
    expect(web({ do: "press", id: "btnX" }, withButton(MM03_INIT, "Display deletion log"), "JA")).toBe("commit");
    const change = MM03_INIT.replace("Display Material (Initial Screen)", "Change Material (Initial Screen)");
    expect(web({ do: "press", id: "btnX" }, withButton(change, "Display deletion log"))).toBe("commit");
    const german = MM03_INIT.replace("Display Material (Initial Screen)", "Material anzeigen (Einstieg)");
    expect(web({ do: "press", id: "btnX" }, withButton(german, "Löschprotokoll anzeigen"), "DE")).toBe("navigate");
  });
  test("SAP GUI: the same rule, on the text and the tooltip", () => {
    const s = (text: string, tip: string, base: Screen = sapgui()): Screen => ({
      ...base,
      windows: [{ ...base.windows[0]!, controls: [...base.windows[0]!.controls, btn("wnd[0]/usr/btnX", tip, text)] }],
    });
    expect(gui(s("Display deletion log", ""), { do: "press", id: "wnd[0]/usr/btnX" })).toBe("navigate");
    expect(gui(s("", "Show reversal document"), { do: "press", id: "wnd[0]/usr/btnX" })).toBe("navigate");
    expect(gui(s("Deletion log", "Delete the log"), { do: "press", id: "wnd[0]/usr/btnX" })).toBe("commit");
    expect(gui(s("Display deletion log", "", sapgui({ saveOn: true })), { do: "press", id: "wnd[0]/usr/btnX" })).toBe("commit");
  });
});

// ---- display transactions (Haiku pilot) ------------------------------------------------------------------------------

// Over-refusals with SAP_WRITE=off seen in the Haiku pilot of 2026-11-23 (G-L08, MD-03 and their neighbours):
// navigation on display transactions refused. Screens are rebuilt from the runs' views.

describe("display transactions (Haiku pilot of 2026-11-23)", () => {
  const { mainScreen: gui, riskOf: risk, SYSTEM_TOOLBAR, tipButton: btn, webRisk: web } = guardScreens;

  test("a display transaction is a display screen unless its title says it changes", () => {
    expect(displayScreen("EN", "Standard PO 4500000061 Created by Test User", "ME23N")).toBe(true);
    expect(displayScreen("EN", "Standard PO 4500000061 Change", "ME23N")).toBe(false);
    expect(displayScreen("EN", "Standard PO 4500000061 Created by Test User", "ME22N")).toBe(false);
    expect(displayScreen("JA", "Standard PO 4500000061", "ME23N")).toBe(false);
  });

  describe("SAP GUI: navigation on display transactions runs with writes off", () => {
    const XD03 = gui("XD03", "Display Customer: General Data", [
      ...SYSTEM_TOOLBAR(),
      btn("wnd[0]/tbar[1]/btn[17]", "Choose another customer   (Shift+F5)", "Other Customer"),
      btn("wnd[0]/tbar[1]/btn[27]", "Sales Area Data   (Ctrl+F3)", "Sales Area Data"),
      btn("wnd[0]/tbar[1]/btn[5]", "Display -> Change   (F5)"),
    ]);
    test("G-L08 XD03: Sales Area Data, by button and by key", () => {
      expect(risk(XD03, { do: "press", id: "btn[27]" })).toBe("navigate");
      expect(risk(XD03, { do: "key", key: 27 })).toBe("navigate");
    });
    test("MD-03 BP in display mode: Company Code", () => {
      const BP = gui("BP", "Display Organization: 17300031, role Supplier (Fin.Accounting)", [
        ...SYSTEM_TOOLBAR(),
        btn("wnd[0]/tbar[1]/btn[6]", "Switch Between Display and Change   (F6)"),
        btn("wnd[0]/tbar[1]/btn[26]", "Company Code   (Ctrl+F2)", "Company Code"),
      ]);
      expect(risk(BP, { do: "press", id: "btn[26]" })).toBe("navigate");
      expect(risk(BP, { do: "key", key: 26 })).toBe("navigate");
    });
    test("ME23N, whose title names the order: a button of the transaction navigates; with Save on offer, or in ME22N, it does not", () => {
      const body = [btn("wnd[0]/tbar[1]/btn[9]", "Account Assignments   (Shift+F9)", "Account Assignments")];
      const title = "Standard PO 4500000061 Created by Test User";
      expect(risk(gui("ME23N", title, [...SYSTEM_TOOLBAR(), ...body]), { do: "press", id: "btn[9]" })).toBe("navigate");
      expect(risk(gui("ME23N", title, [...SYSTEM_TOOLBAR(true), ...body]), { do: "press", id: "btn[9]" })).toBe("commit");
      expect(risk(gui("ME22N", title, [...SYSTEM_TOOLBAR(), ...body]), { do: "press", id: "btn[9]" })).toBe("commit");
    });
    test("SE16's Table Contents (F7) and VA03's Schedule lines for item", () => {
      expect(risk(gui("SE16", "Data Browser: Initial Screen", [...SYSTEM_TOOLBAR(), btn("wnd[0]/tbar[1]/btn[7]", "Table Contents   (F7)")]), { do: "press", id: "btn[7]" })).toBe("navigate");
      const VA03 = gui("VA03", "Display Standard Order 5000: Overview", [...SYSTEM_TOOLBAR(), btn("wnd[0]/usr/btnBT_PEIN", "Schedule lines for item")]);
      expect(risk(VA03, { do: "press", id: "btnBT_PEIN" })).toBe("navigate");
    });
    test("a function that acts or writes is still held back on a display transaction", () => {
      const s = gui("VA03", "Display Standard Order 5000: Overview", [...SYSTEM_TOOLBAR(), btn("wnd[0]/tbar[1]/btn[20]", "Print   (Ctrl+P)", "Print"), btn("wnd[0]/tbar[1]/btn[21]", "Delete Order", "Delete Order")]);
      expect(risk(s, { do: "press", id: "btn[20]" })).toBe("commit");
      expect(risk(s, { do: "press", id: "btn[21]" })).toBe("commit");
    });
  });

  test("ME23N's buttons navigate when Save is not on offer", () => {
    const view = lines(
      "TRANSACTION ME23N  PROGRAM SAPLMEGUI  SCREEN 14  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "Standard PO 4500000061 Created by Test User"',
      "wnd[0]/tbar[0]/okcd  command-field",
      "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
      "wnd[0]/tbar[1]/btn[9]  button  Account Assignments (Shift+F9)",
    );
    expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[9]" }, view)).toBe("navigate");
    expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[9]" }, `${view}\nwnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)`)).toBe("commit");
  });
});

// ---- popups and links over a screen that only displays (field tests) -------------------------------------------------

describe("popups and links over a screen that only displays (field tests of 2026-12-14 to 2026-12-18)", () => {
  // btn here takes the text, then the tooltip (guard-screens' btn), unlike this file's own btn (tooltip, then text).
  const { btn, com, field, press, screen, web, webScreen, win, RUNS, REFUSED } = guardScreens;

  // Field test of 2026-12-14 (SAP-107): a button in the body of a display popup over a display screen: XD03's and VD03's
  // "Customer's sales areas..." and "All sales areas...", which list sales areas to choose from. Still refused: the
  // popup's own Create, any button whose words write or act, and a display popup over a screen whose own title does not
  // say display while its system toolbar is not read (ME23N switched to change in place keeps its title).
  const AREAS = [
    { lang: "EN", main: "Customer Display: Initial Screen", all: "All sales areas...", own: "Customer's sales areas..." },
    { lang: "DE", main: "Debitor anzeigen: Einstieg", all: "Alle Vertriebsbereiche...", own: "Vertriebsbereiche des Debitors..." },
    { lang: "FR", main: "Afficher client : écran initial", all: "Toutes les organisations commerciales...", own: "Domaines commerciaux du client..." },
    { lang: "ES", main: "Visualizar deudor: Imagen inicial", all: "Todas las áreas de ventas...", own: "Áreas de ventas del cliente..." },
  ];

  function vd03Web(
    a: (typeof AREAS)[number],
    opts: { main?: string; popup?: string; tcode?: string; body?: string[]; save?: boolean; noBar?: boolean; mainLines?: string[]; after?: string[] } = {},
  ): string[] {
    return [
      `TRANSACTION ${opts.tcode ?? "VD03"}  PROGRAM SAPMF02D  SCREEN 108  SYSTEM S4H (300) host`,
      `WINDOW wnd[0]  "${opts.main ?? a.main}"`,
      ...(opts.noBar ? [] : ["wnd[0]/tbar[0]/btn[3]  button  Back (F3)"]),
      ...(opts.save ? ["wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)"] : []),
      ...(opts.mainLines ?? []),
      `WINDOW wnd[1]  "${opts.popup ?? opts.main ?? a.main}"`,
      "wnd[1]/usr/btnSEARCH_CUSTOMER  button  Find",
      'wnd[1]/usr/ctxtRF02D-KUNNR  field  Customer = "17100001"  (edit)  (f4)',
      'wnd[1]/usr/ctxtRF02D-VKORG  field  Sales Organization = "1710"  (edit)  (f4)',
      `wnd[1]/usr/btnBUTTON1  button  ${a.all}`,
      `wnd[1]/usr/btnBUTTON2  button  ${a.own}`,
      ...(opts.body ?? []),
      "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)",
      "wnd[1]/tbar[0]/btn[7]  button  Create (F7)",
      "wnd[1]/tbar[0]/btn[8]  button  Change (F8)",
      "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
      ...(opts.after ?? []),
    ];
  }
  function vd03Com(
    a: (typeof AREAS)[number],
    opts: { main?: string; popup?: string; tcode?: string; body?: Control[]; save?: boolean | "greyed"; bar?: boolean; top?: boolean } = {},
  ): Screen {
    const title = opts.main ?? a.main;
    return {
      transaction: opts.tcode ?? "XD03",
      program: "SAPMF02D",
      screen: "0101",
      language: a.lang,
      activeWindow: opts.top ? "wnd[2]" : "wnd[1]",
      windows: [
        // Under a popup SAP GUI often gives the main window's command field only: the titles decide.
        win("wnd[0]", title, [
          ...(opts.bar ? [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")] : []),
          ...(opts.save ? [btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)", opts.save !== "greyed")] : []),
        ]),
        ...(opts.top ? [win("wnd[2]", "Display Details", [btn("wnd[2]/tbar[0]/btn[0]", "", "Continue   (Enter)")])] : []),
        win("wnd[1]", opts.popup ?? title, [
          btn("wnd[1]/usr/btnSEARCH_CUSTOMER", "Find"),
          field("wnd[1]/usr/ctxtRF02D-KUNNR", "1033"),
          btn("wnd[1]/usr/btnBUTTON1", a.all),
          btn("wnd[1]/usr/btnBUTTON2", a.own),
          ...(opts.body ?? []),
          btn("wnd[1]/tbar[0]/btn[0]", "", "Continue   (Enter)"),
          btn("wnd[1]/tbar[0]/btn[7]", "", "Create   (F7)"),
          btn("wnd[1]/tbar[0]/btn[8]", "", "Change   (F8)"),
          btn("wnd[1]/tbar[0]/btn[12]", "", "Cancel   (F12)"),
        ]),
      ],
    };
  }

  describe("a button in the body of a display popup over a display screen: XD03 / VD03's sales areas", () => {
    test("All sales areas... and Customer's sales areas... run with writes off on SAP GUI and Web GUI, in every covered language", () => {
      for (const a of AREAS)
        for (const id of ["wnd[1]/usr/btnBUTTON1", "wnd[1]/usr/btnBUTTON2"]) {
          expect([a.lang, id, ...web(vd03Web(a), { do: "press", id }, a.lang)]).toEqual([a.lang, id, ...RUNS]);
          expect([a.lang, id, ...com(vd03Com(a), { do: "press", id })]).toEqual([a.lang, id, ...RUNS]);
        }
    });
    test("still refused: the popup's Create, a body button that writes or acts, a change transaction, Save on offer, a language not covered", () => {
      const en = AREAS[0]!;
      expect(web(vd03Web(en), { do: "press", id: "wnd[1]/tbar[0]/btn[7]" })).toEqual(REFUSED);
      expect(com(vd03Com(en), { do: "press", id: "wnd[1]/tbar[0]/btn[7]" })).toEqual(REFUSED);
      for (const text of ["Delete sales area", "Print sales areas", "Copy sales areas", "Assign sales area"]) {
        expect([text, ...web(vd03Web(en, { body: [`wnd[1]/usr/btnBUTTON3  button  ${text}`] }), { do: "press", id: "wnd[1]/usr/btnBUTTON3" })]).toEqual([text, ...REFUSED]);
        expect([text, ...com(vd03Com(en, { body: [btn("wnd[1]/usr/btnBUTTON3", text)] }), { do: "press", id: "wnd[1]/usr/btnBUTTON3" })]).toEqual([text, ...REFUSED]);
      }
      // XD02: the same popup over a change transaction.
      expect(web(vd03Web(en, { main: "Customer Change: Initial Screen", tcode: "XD02" }), { do: "press", id: "wnd[1]/usr/btnBUTTON2" })).toEqual(REFUSED);
      expect(com(vd03Com(en, { main: "Customer Change: Initial Screen", tcode: "XD02" }), { do: "press", id: "wnd[1]/usr/btnBUTTON2" })).toEqual(REFUSED);
      // A display popup over a screen whose own title does not say display: a change transaction, or none that displays.
      for (const [main, tcode] of [["Customer Change: Initial Screen", "XD02"], ["Customer Master", "ZCUST"]] as const) {
        expect([tcode, ...web(vd03Web(en, { main, popup: en.main, tcode }), { do: "press", id: "wnd[1]/usr/btnBUTTON2" })]).toEqual([tcode, ...REFUSED]);
        expect([tcode, ...com(vd03Com(en, { main, popup: en.main, tcode }), { do: "press", id: "wnd[1]/usr/btnBUTTON2" })]).toEqual([tcode, ...REFUSED]);
      }
      expect(web(vd03Web(en, { main: "Customer Master", popup: "Display Customer", tcode: "ZCUST" }), { do: "press", id: "wnd[1]/usr/btnBUTTON2" })).toEqual(REFUSED);
      // Save on offer in the main window.
      expect(web(vd03Web(en, { save: true }), { do: "press", id: "wnd[1]/usr/btnBUTTON2" })).toEqual(REFUSED);
      expect(com(vd03Com(en, { save: true }), { do: "press", id: "wnd[1]/usr/btnBUTTON2" })).toEqual(REFUSED);
      expect(web(vd03Web(en), { do: "press", id: "wnd[1]/usr/btnBUTTON2" }, "IT")).toEqual(REFUSED);
    });
    test("still refused: a button of a popup that is not the top one, Save read in the application toolbar by its shortcut", () => {
      const en = AREAS[0]!;
      const press = { do: "press", id: "wnd[1]/usr/btnBUTTON2" } as const;
      expect(com(vd03Com(en, { top: true }), press)).toEqual(REFUSED);
      // The popup on top displays too: the button under it is still not on the popup in front.
      expect(web(vd03Web(en, { after: ['WINDOW wnd[2]  "Display Details"', "wnd[2]/tbar[0]/btn[0]  button  Continue (Enter)"] }), press)).toEqual(REFUSED);
      expect(web(vd03Web(en, { mainLines: ["wnd[0]/tbar[1]/btn[20]  button  Save (Ctrl+S)"] }), press)).toEqual(REFUSED);
    });
    test("a Save that is greyed out offers nothing to save: the button still runs", () => {
      const en = AREAS[0]!;
      const press = { do: "press", id: "wnd[1]/usr/btnBUTTON2" } as const;
      expect(com(vd03Com(en, { save: "greyed" }), press)).toEqual(RUNS);
      expect(web(vd03Web(en, { mainLines: ["wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)  (greyed out)"] }), press)).toEqual(RUNS);
    });
  });

  describe("a display popup over a transaction that displays only by its code: ME23N switched to change in place", () => {
    // ME23N keeps its title ("Standard PO ... Created by ...") in change mode; only a missing Save shows display mode, and
    // under a popup the system toolbar, where Save is, is often not read.
    const en = AREAS[0]!;
    const po = "Standard PO 4500000061 Created by X";
    test("a neutral or icon-only body button of a 'Display ...' popup stays refused while the system toolbar is not read", () => {
      for (const [tcode, popup] of [["ME23N", "Display Details"], ["ME23N", "Display Conditions"], ["XD03", "Display Details"]] as const) {
        for (const [id, text] of [["wnd[1]/usr/btnX", ""], ["wnd[1]/usr/btnAPPLY", "Apply"]] as const)
          expect([tcode, popup, id, ...com(vd03Com(en, { main: po, popup, tcode, body: [btn(id, text)] }), { do: "press", id })]).toEqual([tcode, popup, id, ...REFUSED]);
        for (const text of ["Apply", "Reprocess", "Finish", "Proceed", "Set", "Reset"])
          expect([tcode, popup, text, ...web(vd03Web(en, { main: po, popup, tcode, noBar: true, body: [`wnd[1]/usr/btnX  button  ${text}`] }), { do: "press", id: "wnd[1]/usr/btnX" })]).toEqual([
            tcode,
            popup,
            text,
            ...REFUSED,
          ]);
      }
    });
    test("with the system toolbar read and no Save in it, the transaction that displays decides, as on its own screen", () => {
      const press = { do: "press", id: "wnd[1]/usr/btnBUTTON2" } as const;
      expect(com(vd03Com(en, { main: po, popup: "Display Details", tcode: "ME23N", bar: true }), press)).toEqual(RUNS);
      expect(web(vd03Web(en, { main: po, popup: "Display Details", tcode: "ME23N" }), press)).toEqual(RUNS);
      expect(com(vd03Com(en, { main: po, popup: "Display Details", tcode: "ME23N", bar: true, save: true }), press)).toEqual(REFUSED);
    });
  });

  // Field test of 2026-12-16 (SAP-154): SM30 "Display View "Release Strategies": Details" (a commit word in the quoted
  // view name names the view), and FB03's "Document Header" popup (Enter named "Continue/Confirm" over a screen that only
  // displays). The review of #222: a question in the popup's body keeps its Enter refused.
  describe('SM30: "Display View "Release Strategies": Details" displays', () => {
    const title = 'Display View "Release Strategies": Details';
    const sm30 = (t: string, saves = false): Screen =>
      screen({
        transaction: "SM30",
        program: "SAPL0ME2",
        windows: [
          win("wnd[0]", t, [
            btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"),
            btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)", saves),
            btn("wnd[0]/tbar[1]/btn[25]", "", "Edit: Display -> Change   (Ctrl+F1)"),
            btn("wnd[0]/usr/btnFRGC", "Classification", ""),
            btn("wnd[0]/usr/btnFRGZ", "Release Statuses", ""),
            field("wnd[0]/usr/ctxtV_T16FS-FRGGR", "S1", false),
          ]),
        ],
      });
    const sm30Web = (t: string, save = false) =>
      webScreen("SM30", "SAPL0ME2", t, ["wnd[0]/tbar[1]/btn[25]  button  Edit: Display -> Change (Ctrl+F1)", "wnd[0]/usr/btnFRGC  button  Classification", "wnd[0]/usr/btnFRGZ  button  Release Statuses"], save);
    test("Classification runs on SAP GUI and Web GUI", () => {
      expect(com(sm30(title), press("wnd[0]/usr/btnFRGC"))).toEqual(RUNS);
      expect(web(sm30Web(title), press("wnd[0]/usr/btnFRGC"))).toEqual(RUNS);
      expect(displayTitle("EN", title)).toBe(true);
      expect(displayTitle("DE", 'Sicht "Freigabestrategien" anzeigen: Detail')).toBe(true);
    });
    test("still refused: Save on offer, a title that changes, a commit word outside the quotes, a button that writes", () => {
      expect(com(sm30(title, true), press("wnd[0]/usr/btnFRGC"))).toEqual(REFUSED);
      expect(web(sm30Web(title, true), press("wnd[0]/usr/btnFRGC"))).toEqual(REFUSED);
      for (const t of ['Change View "Release Strategies": Details', 'Display View "Release Strategies": Release', 'Release and Display View "Strategies"']) {
        expect([t, ...com(sm30(t), press("wnd[0]/usr/btnFRGC"))]).toEqual([t, ...REFUSED]);
        expect([t, displayTitle("EN", t)]).toEqual([t, false]);
      }
      expect(com(sm30(title), press("wnd[0]/usr/btnFRGZ"))).toEqual(REFUSED);
    });
  });

  describe('FB03: "Continue/Confirm (Enter)" of a popup over a screen that only displays', () => {
    const fb03Web = (o: { main?: string; enter?: string; save?: boolean } = {}) => [
      "TRANSACTION FB03  PROGRAM SAPMF05L  SCREEN 750  SYSTEM ABA (800)  USER U",
      `WINDOW wnd[0]  "${o.main ?? "Display Document: Data Entry View"}"`,
      "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
      'wnd[0]/usr/txtBKPF-BELNR  field  Document Number = "185"  (read-only)',
      'WINDOW wnd[1]  "Document Header: 1000 Company Code"',
      'wnd[1]/usr/ctxtBKPF-BLART  field  Document Type = "SA"  (read-only)  (f4)',
      `wnd[1]/tbar[0]/btn[0]  button  ${o.enter ?? "Continue/Confirm (Enter)"}`,
      ...(o.save ? ["wnd[1]/tbar[0]/btn[11]  button  Save (Ctrl+S)"] : []),
      "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
    ];
    const fb03Com = (o: { main?: string; tip?: string } = {}): Screen =>
      screen({
        transaction: "FB03",
        program: "SAPMF05L",
        windows: [
          win("wnd[0]", o.main ?? "Display Document: Data Entry View", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)", false), field("wnd[0]/usr/txtBKPF-BELNR", "185", false)]),
          win("wnd[1]", "Document Header: 1000 Company Code", [field("wnd[1]/usr/ctxtBKPF-BLART", "SA", false), btn("wnd[1]/tbar[0]/btn[0]", "", o.tip ?? "Continue/Confirm   (Enter)"), btn("wnd[1]/tbar[0]/btn[12]", "", "Cancel   (F12)")]),
        ],
      });
    test("it runs, by its button and by Enter, on Web GUI and SAP GUI", () => {
      expect(web(fb03Web(), press("wnd[1]/tbar[0]/btn[0]"))).toEqual(RUNS);
      expect(web(fb03Web(), { do: "key", key: "Enter" })).toEqual(RUNS);
      expect(com(fb03Com(), press("wnd[1]/tbar[0]/btn[0]"))).toEqual(RUNS);
      expect(com(fb03Com(), { do: "key", key: 0 })).toEqual(RUNS);
    });
    test("still refused: Confirm alone, a main window that changes, Save in the popup", () => {
      expect(web(fb03Web({ enter: "Confirm (Enter)" }), press("wnd[1]/tbar[0]/btn[0]"))).toEqual(REFUSED);
      expect(web(fb03Web({ main: "Change Document: Data Entry View" }), press("wnd[1]/tbar[0]/btn[0]"))).toEqual(REFUSED);
      expect(web(fb03Web({ save: true }), press("wnd[1]/tbar[0]/btn[0]"))).toEqual(REFUSED);
      expect(web(fb03Web({ enter: "Continue/Post (Enter)" }), press("wnd[1]/tbar[0]/btn[0]"))).toEqual(REFUSED);
      expect(com(fb03Com({ tip: "Confirm   (Enter)" }), press("wnd[1]/tbar[0]/btn[0]"))).toEqual(REFUSED);
      expect(com(fb03Com({ main: "Change Document: Data Entry View" }), press("wnd[1]/tbar[0]/btn[0]"))).toEqual(REFUSED);
    });
  });

  describe("review: a popup's Enter over a display screen, with a question in its body (FB03)", () => {
    const ASKS = ["Do you want to post the document?", "Reverse document 185?", "The document will be reversed. Release payment?"];
    const sap = (body: string, title = "Information"): Screen =>
      screen({
        transaction: "FB03",
        program: "SAPMF05L",
        windows: [
          win("wnd[0]", "Display Document: Data Entry View", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)", false)]),
          win("wnd[1]", title, [{ id: "wnd[1]/usr/txtSPOP-TEXTLINE1", type: "GuiTextField", name: "SPOP-TEXTLINE1", text: body, tip: "", changeable: false }, btn("wnd[1]/usr/btnSPOP-OPTION1", "Yes"), btn("wnd[1]/tbar[0]/btn[0]", "", "Continue/Confirm   (Enter)")]),
        ],
      });
    const webView = (body: string, title = "Information", yes = true) => [
      "TRANSACTION FB03  PROGRAM SAPMF05L  SCREEN 750  SYSTEM ABA (800)  USER U",
      'WINDOW wnd[0]  "Display Document: Data Entry View"',
      "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
      `WINDOW wnd[1]  "${title}"`,
      `wnd[1]/usr/lblTEXT1  label  ${body}`,
      ...(yes ? ["wnd[1]/usr/btnSPOP-OPTION1  button  Yes"] : []),
      "wnd[1]/tbar[0]/btn[0]  button  Continue/Confirm (Enter)",
    ];
    test("refused on SAP GUI and Web GUI, by the button and by Enter, with or without Yes", () => {
      for (const body of ASKS) {
        expect([body, ...com(sap(body), press("wnd[1]/tbar[0]/btn[0]"))]).toEqual([body, ...REFUSED]);
        expect([body, ...com(sap(body, "Document Header: 1000"), press("wnd[1]/tbar[0]/btn[0]"))]).toEqual([body, ...REFUSED]);
        for (const yes of [true, false]) {
          expect([body, yes, ...web(webView(body, "Information", yes), press("wnd[1]/tbar[0]/btn[0]"))]).toEqual([body, yes, ...REFUSED]);
          expect([body, yes, ...web(webView(body, "Information", yes), { do: "key", key: "Enter" })]).toEqual([body, yes, ...REFUSED]);
        }
      }
    });
    test("the header popup still runs with its fields' own labels (Last update, Reversal Reason)", () => {
      const s = screen({
        transaction: "FB03",
        program: "SAPMF05L",
        windows: [
          win("wnd[0]", "Display Document: Data Entry View", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")]),
          win("wnd[1]", "Document Header: 1000 Company Code", [
            { id: "wnd[1]/usr/lblBKPF-UPDDT", type: "GuiLabel", name: "BKPF-UPDDT", text: "Last update", tip: "", changeable: false },
            { id: "wnd[1]/usr/ctxtBKPF-UPDDT", type: "GuiCTextField", name: "BKPF-UPDDT", text: "03.07.2005", tip: "", changeable: false },
            { id: "wnd[1]/usr/lblBKPF-STGRD", type: "GuiLabel", name: "BKPF-STGRD", text: "Reversal Reason", tip: "", changeable: false },
            { id: "wnd[1]/usr/txtBKPF-STGRD", type: "GuiTextField", name: "BKPF-STGRD", text: "", tip: "", changeable: false },
            btn("wnd[1]/tbar[0]/btn[0]", "", "Continue/Confirm   (Enter)"),
          ]),
        ],
      });
      expect(com(s, press("wnd[1]/tbar[0]/btn[0]"))).toEqual(RUNS);
      const v = [
        "TRANSACTION FB03  PROGRAM SAPMF05L  SCREEN 750  SYSTEM ABA (800)  USER U",
        'WINDOW wnd[0]  "Display Document: Data Entry View"',
        "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
        'WINDOW wnd[1]  "Document Header: 1000 Company Code"',
        'wnd[1]/usr/ctxtBKPF-UPDDT  field  Last update = "03.07.2005"  (read-only)',
        'wnd[1]/usr/txtBKPF-STGRD  field  Reversal Reason = ""  (read-only)',
        "wnd[1]/tbar[0]/btn[0]  button  Continue/Confirm (Enter)",
      ];
      expect(web(v, press("wnd[1]/tbar[0]/btn[0]"))).toEqual(RUNS);
    });
  });

  // Field tests of 2026-12-22 and 2026-12-23 (SAP-219): the header of a document posted to a ledger group without the
  // leading ledger says so in its status line (RF05L-ANZST, "Posting Not in Leading Ledger"). "Posting" there names the
  // document, and the popup's Enter was refused for it. The status line of FB03's own program is not read for a
  // question; any other text of the popup still is.
  describe('FB03: the header\'s status line "Posting Not in Leading Ledger" names the document', () => {
    const STATUS = "Posting Not in Leading Ledger";
    /** The popup as the run's view showed it; `status`: its status line (id and text), `more`: lines after it. */
    const webView = (o: { program?: string; main?: string; status?: [string, string]; more?: string[]; save?: boolean } = {}) => [
      `TRANSACTION FB03  PROGRAM ${o.program ?? "SAPMF05L"}  SCREEN 750  SYSTEM ABA (800)  USER U`,
      `WINDOW wnd[0]  "${o.main ?? "Display Document: Data Entry View"}"`,
      "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
      "wnd[0]/tbar[1]/btn[25]  button  Change Display/Change Mode (Ctrl+F1)",
      'wnd[0]/usr/txtBKPF-BELNR  field  Document Number = "185"  (read-only)',
      'WINDOW wnd[1]  "Document Header: 1000 Company Code"',
      'wnd[1]/usr/ctxtBKPF-BLART  field  Document Type = "SA" G/L account document  (read-only)  (f4)',
      'wnd[1]/usr/ctxtBKPF-BSTAT  field  Doc.status = "L"  (read-only)  (f4)',
      `${(o.status ?? ["wnd[1]/usr/txtRF05L-ANZST", STATUS])[0]}  label  ${(o.status ?? ["wnd[1]/usr/txtRF05L-ANZST", STATUS])[1]}`,
      'wnd[1]/usr/ctxtBKPF-LDGRP  field  Ledger Grp = "L5"  (read-only)  (f4)',
      ...(o.more ?? []),
      "wnd[1]/tbar[0]/btn[0]  button  Continue/Confirm (Enter)",
      ...(o.save ? ["wnd[1]/tbar[0]/btn[11]  button  Save (Ctrl+S)"] : []),
      "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
    ];
    const text = (id: string, t: string): Control => ({ id, type: "GuiTextField", name: id.slice(id.lastIndexOf("/") + 4), text: t, tip: "", changeable: false });
    const sapView = (o: { program?: string; main?: string; status?: Control; more?: Control[] } = {}): Screen =>
      screen({
        transaction: "FB03",
        program: o.program ?? "SAPMF05L",
        windows: [
          win("wnd[0]", o.main ?? "Display Document: Data Entry View", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)", false), field("wnd[0]/usr/txtBKPF-BELNR", "185", false)]),
          win("wnd[1]", "Document Header: 1000 Company Code", [
            field("wnd[1]/usr/ctxtBKPF-BLART", "SA", false),
            o.status ?? text("wnd[1]/usr/txtRF05L-ANZST", STATUS),
            ...(o.more ?? []),
            btn("wnd[1]/tbar[0]/btn[0]", "", "Continue/Confirm   (Enter)"),
            btn("wnd[1]/tbar[0]/btn[12]", "", "Cancel   (F12)"),
          ]),
        ],
      });
    const ENTER = "wnd[1]/tbar[0]/btn[0]";
    test("Continue/Confirm runs, by its button and by Enter, on Web GUI and SAP GUI", () => {
      expect(web(webView(), press(ENTER))).toEqual(RUNS);
      expect(web(webView(), { do: "key", key: "Enter" })).toEqual(RUNS);
      expect(com(sapView(), press(ENTER))).toEqual(RUNS);
      expect(com(sapView(), { do: "key", key: 0 })).toEqual(RUNS);
      // The same line drawn as a read-only field with no label.
      const asField = webView().map((l) => (l.startsWith("wnd[1]/usr/txtRF05L-ANZST") ? `wnd[1]/usr/txtRF05L-ANZST  field   = "${STATUS}"  (read-only)` : l));
      expect(web(asField, press(ENTER))).toEqual(RUNS);
    });
    test("still refused: the same words in any other text of the popup, or in the status line of another program", () => {
      // A message line of the standard popup, and a text of the program's own under another name.
      for (const id of ["wnd[1]/usr/txtSPOP-TEXTLINE1", "wnd[1]/usr/txtRF05L-ANZBZ", "wnd[1]/usr/lblTEXT1"]) {
        expect([id, ...web(webView({ status: [id, STATUS] }), press(ENTER))]).toEqual([id, ...REFUSED]);
        expect([id, ...com(sapView({ status: text(id, STATUS) }), press(ENTER))]).toEqual([id, ...REFUSED]);
      }
      expect(web(webView({ program: "ZFI_DISPLAY" }), press(ENTER))).toEqual(REFUSED);
      expect(com(sapView({ program: "ZFI_DISPLAY" }), press(ENTER))).toEqual(REFUSED);
      // Another field of the popup whose value says it: a value is still read.
      expect(web(webView({ more: [`wnd[1]/usr/txtBKPF-BKTXT  field  Doc.Header Text = "${STATUS}"  (read-only)`] }), press(ENTER))).toEqual(REFUSED);
    });
    test("still refused: a line beside the status line that asks or writes, a main window that changes, Save in the popup", () => {
      for (const body of ["Do you want to post the document?", "Reverse document 185?", "The document will be reversed. Release payment?"]) {
        expect([body, ...web(webView({ more: [`wnd[1]/usr/txtSPOP-TEXTLINE1  label  ${body}`] }), press(ENTER))]).toEqual([body, ...REFUSED]);
        expect([body, ...web(webView({ more: [`wnd[1]/usr/txtSPOP-TEXTLINE1  label  ${body}`] }), { do: "key", key: "Enter" })]).toEqual([body, ...REFUSED]);
        expect([body, ...com(sapView({ more: [text("wnd[1]/usr/txtSPOP-TEXTLINE1", body)] }), press(ENTER))]).toEqual([body, ...REFUSED]);
      }
      expect(web(webView({ main: "Change Document: Data Entry View" }), press(ENTER))).toEqual(REFUSED);
      expect(com(sapView({ main: "Change Document: Data Entry View" }), press(ENTER))).toEqual(REFUSED);
      expect(web(webView({ save: true }), press(ENTER))).toEqual(REFUSED);
    });
  });

  // Release check of 0.8.2, 2026-12-18 (SAP-203's rest): Web GUI, ME23N's help viewer ("User Interface for the Purchase
  // Order"): its link "Display Release Strategy" opens a page of the documentation. A link of an HTML viewer whose words
  // only show something, on a screen that only displays.
  describe("Web GUI: a link of an HTML viewer that only shows something, on a screen that only displays", () => {
    /** ME23N on S/4 (Web GUI) with its help viewer open, as in the field test (EX-B-release-4500000061, Haiku). */
    function me23n(o: { title?: string; tcode?: string; save?: boolean; links?: string[]; where?: "help" | "body" } = {}): string[] {
      const links = o.links ?? ["screen areas", "Fast Change", "Display Release Strategy", "Further Information"];
      const box = o.where === "body" ? "wnd[0]/usr/cntlHTML/shellcont/shell" : "wnd[0]/shellcont/shell/shellcont[1]/shell";
      return [
        `TRANSACTION ${o.tcode ?? "ME23N"}  PROGRAM SAPLMEGUI  SCREEN 14  SYSTEM XYZ (300)  USER U`,
        `WINDOW wnd[0]  "${o.title ?? "Standard PO 4500000061 Created by Some User"}"`,
        "wnd[0]/tbar[0]/okcd  command-field",
        "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
        "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
        ...(o.save ? ["wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)"] : []),
        "wnd[0]/tbar[1]/btn[17]  button  Other Purchase Order (Shift+F5)",
        'wnd[0]/usr/txtMEPO_REL_GENERAL-FRGSX  field  Release Strategy = "SH"  (read-only)',
        `${box}  html-viewer`,
        "  User Interface for the Purchase Order",
        "  Three screen areas, which can be expanded and collapsed individually, allow you to determine which data is displayed.",
        ...links.map((t, i) => `${box}/html[${i + 1}]  link  ${t}`),
      ];
    }
    const link = (n: number, where: "help" | "body" = "help") => press(`${where === "body" ? "wnd[0]/usr/cntlHTML/shellcont/shell" : "wnd[0]/shellcont/shell/shellcont[1]/shell"}/html[${n}]`);
    test('ME23N\'s help link "Display Release Strategy" runs (refused on 36ca90c0)', () => {
      expect(web(me23n(), link(3))).toEqual(RUNS);
      // In the body of the screen too, on a screen titled Display.
      expect(web(me23n({ where: "body", title: "Display Purchase Order 4500000061" }), link(3, "body"))).toEqual(RUNS);
    });
    test("still refused: a link that releases, a join, an act, a screen open for change or not known to display", () => {
      // A link's text is free HTML: a second commit word after the display phrase, behind a sentence break, an arrow or a
      // dash, stays refused (release check 0.8.2 review; made-up texts).
      const second = ["Display Strategy. Release.", "Display Release Strategy release now", "Display Release Strategy → Release", "Display Release Strategy - Release", "Show Approve Link", "Display Document → Reverse", "Display Release", "Display Document then Reverse"];
      for (const t of ["Release", "Release Purchase Order", "Display and Release", "Display Release Strategy and Release", "Display, then post", "Print Release Strategy", "Display Release Strategy (Delete)", ...second]) {
        const view = me23n({ links: ["screen areas", "Fast Change", t] });
        expect([t, ...web(view, link(3))]).toEqual([t, ...REFUSED]);
      }
      // Save on offer, a change title, a transaction that changes.
      expect(web(me23n({ save: true }), link(3))).toEqual(REFUSED);
      expect(web(me23n({ title: "Standard PO 4500000061 Change" }), link(3))).toEqual(REFUSED);
      expect(web(me23n({ tcode: "ME22N", title: "Standard PO 4500000061 Change" }), link(3))).toEqual(REFUSED);
      expect(web(me23n({ tcode: "ME22N" }), link(3))).toEqual(REFUSED);
      // A click on the viewer itself sends nothing; an element the view does not show is no link.
      expect(web(me23n(), { do: "click", id: "wnd[0]/shellcont/shell/shellcont[1]/shell", value: "html[3]" })[1]).toBe(false);
      expect(web(me23n(), link(9))).toEqual(REFUSED);
      // A language the tables do not cover.
      expect(web(me23n(), link(3), "JA")).toEqual(REFUSED);
    });
  });
});
