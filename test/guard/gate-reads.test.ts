/**
 * Over-refusals with writes off found by the benchmark gate (2026-12-07, P3 and P4), on every surface that judges
 * by SAP's labels, and the writes beside them that stay refused. Synthetic screens only.
 *
 * - P3: ME23N's item area button "Expand Items Ctrl+F3" (its key after a space, no parentheses) was refused:
 *   "F3" beside the safe word. A key at the end of a label is the key, not a word.
 * - P4: the popup that chooses a selection option ("Define Selection Options", F2 on a field; in ALV's filter
 *   values too) refused its "Copy (Enter)" and Enter: its Enter puts the option into the field, nothing else.
 * - "Change Layout..." and the layout dialog's "Show selected fields" and "Adopt (Enter)" run (REP-07).
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { labelKey, safeText, withoutShortcut } from "../../src/core/safe-text.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { optionDialog } from "../../src/core/words.js";
import type { DiagKey, DiagScreen, DiagWindow } from "../../src/diag/index.js";
import { assessDiag, resolveTarget } from "../../src/sapgui-diag/index.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control, Screen } from "../../src/sapgui/facts.js";
import { resolve } from "../../src/sapgui/resolve.js";
import { assessAction } from "../../src/webgui/assess.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const lines = (...l: string[]) => l.join("\n");
const btn = (id: string, text: string, tip = ""): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip, changeable: true });
const gui = (s: Screen, action: Action): Assessment => {
  const a = normalizeAction(action);
  return assess(s, a, a.id ? resolve(s, a.id) : undefined);
};
const guiRuns = (s: Screen, action: Action) => decide(off, normalizeAction(action), gui(s, action)).run;
const web = (view: string, action: Action, language = "EN"): Assessment => assessAction(normalizeAction(action), view, [], { language });
const webRuns = (view: string, action: Action) => decide(off, normalizeAction(action), web(view, action)).run;

// ---- P3: a key after a space at the end of a label -------------------------------------------------

describe("a key combination at the end of a label, without parentheses (P3)", () => {
  test("is taken off the label; a word with a plus sign is not", () => {
    expect(withoutShortcut("Expand Items Ctrl+F3")).toBe("Expand Items");
    expect(withoutShortcut("Display Ctrl+Shift+F7")).toBe("Display");
    expect(withoutShortcut("Collapse Header Ctrl+F5")).toBe("Collapse Header");
    expect(withoutShortcut("Display   (F7)")).toBe("Display");
    expect(withoutShortcut("Copy+Paste")).toBe("Copy+Paste");
    expect(withoutShortcut("Ctrl+F3")).toBe("Ctrl+F3");
    expect(safeText("EN", "Expand Items Ctrl+F3")).toBe(true);
  });

  const me23n = (text: string, tip = ""): Screen => {
    const b = btn("wnd[0]/usr/subSUB0:SAPLMEGUI:0010/subSUB1:SAPLMEVIEWS:4001/btnDYN_4000-BUTTON", text, tip);
    return { transaction: "ME23N", program: "SAPLMEGUI", screen: "0014", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Standard PO 4500000001", controls: [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), b] }] };
  };
  const press = { do: "press", id: "btnDYN_4000-BUTTON" } as const;
  test("SAP GUI: ME23N's Expand Items Ctrl+F3 runs with writes off, as text or tooltip", () => {
    expect(guiRuns(me23n("Expand Items Ctrl+F3"), press)).toBe(true);
    expect(guiRuns(me23n("", "Expand Items Ctrl+F3"), press)).toBe(true);
    expect(guiRuns(me23n("Collapse Item Details Ctrl+F7"), press)).toBe(true);
  });
  test("SAP GUI: a word that writes stays a write; Ctrl+S after a space is Save", () => {
    expect(gui(me23n("Expand Items and Post Ctrl+F3"), press).risk).toBe("commit");
    expect(gui(me23n("Display Ctrl+S"), press).risk).toBe("commit");
    expect(gui(me23n("Release Ctrl+F3"), press).risk).toBe("commit");
  });
  test("Web GUI: the same label", () => {
    const view = (label: string) =>
      lines(
        "TRANSACTION ME23N  PROGRAM SAPLMEGUI  SCREEN 14  SYSTEM XYZ (100) host",
        'WINDOW wnd[0]  "Standard PO 4500000001"',
        "wnd[0]/tbar[0]/okcd  command-field",
        "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
        `wnd[0]/usr/subSUB0:SAPLMEGUI:0010/subSUB1:SAPLMEVIEWS:4001/btnDYN_4000-BUTTON  button  ${label}`,
      );
    const id = "wnd[0]/usr/subSUB0:SAPLMEGUI:0010/subSUB1:SAPLMEVIEWS:4001/btnDYN_4000-BUTTON";
    expect(webRuns(view("Expand Items Ctrl+F3"), { do: "press", id })).toBe(true);
    expect(web(view("Expand Items and Post Ctrl+F3"), { do: "press", id }).risk).toBe("commit");
  });
});

// ---- P4: the choice of a selection option ------------------------------------------------------------

describe("optionDialog: the popup that chooses a selection option, by its title", () => {
  test("its titles in the covered languages", () => {
    for (const t of ["Define Selection Options", "Selection Options", "Maintain Selection Options", "Selektionsoptionen festlegen", "Selektionsoptionen", "Options de sélection", "Opciones de selección"]) expect([t, optionDialog("EN", t)]).toEqual([t, true]);
  });
  test("not another title, one that also writes, or a language not covered", () => {
    for (const t of ["Copy Selection Options", "Save Selection Options", "Delete Selection Options", "Define Selection Options and Post", "Selection Screen", "Copy Program ZTEST", ""]) expect([t, optionDialog("EN", t)]).toEqual([t, false]);
    expect(optionDialog("JA", "Define Selection Options")).toBe(false);
  });
});

/** ALV's filter over VA05's list, its values popup, and the selection options popup (REP-07 S/4) with buttons in its body. */
const FILTER_STACK = lines(
  "TRANSACTION VA05  PROGRAM SAPLSLVC_FULLSCREEN  SCREEN 500  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "List of Sales Orders (12 Entries)"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  'WINDOW wnd[1]  "Filter"',
  "wnd[1]/usr/btnAPP_WL_SING  button  Add filter criterion (F7)",
  "wnd[1]/usr/btn600_BUTTON  button  Define Values: Define Filter Values",
  "wnd[1]/tbar[0]/btn[0]  button  Copy (Enter)",
  'WINDOW wnd[2]  "Determine Values for Filter Criteria"',
  'wnd[2]/usr/ssub%_SUBSCREEN_FREESEL:SAPLSSEL:1105/ctxt%%DYN001-LOW  field  Reason for Rejection = ""  (edit)  (f4)',
  "wnd[2]/usr/ssub%_SUBSCREEN_FREESEL:SAPLSSEL:1105/btn%_%%DYN001_%_APP_%-VALU_PUSH  button  Multiple Selection",
  "wnd[2]/tbar[0]/btn[0]  button  Execute (Enter)",
  'WINDOW wnd[3]  "Define Selection Options"',
  'wnd[3]/usr/cntlOPTION_CONTAINER/shellcont/shell  grid  6 rows "Reason for Rejection"; columns: ICON=Selection Options | TEXT=Description',
  "wnd[3]/usr/tbtnINCL  button  Select",
  "wnd[3]/usr/tbtnEXCL  button  Exclude from Selection",
  "wnd[3]/tbar[0]/btn[0]  button  Copy (Enter)",
  "wnd[3]/tbar[0]/btn[14]  button  Delete Row: Delete selection criterion (Shift+F2)",
  "wnd[3]/tbar[0]/btn[12]  button  Cancel (F12)",
);

describe("Web GUI: Define Selection Options over ALV's filter values (REP-07 S/4, P4)", () => {
  test("Copy (Enter) and Enter run with writes off", () => {
    expect(webRuns(FILTER_STACK, { do: "press", id: "wnd[3]/tbar[0]/btn[0]" })).toBe(true);
    expect(webRuns(FILTER_STACK, { do: "key", key: "Enter" })).toBe(true);
    expect(webRuns(FILTER_STACK, { do: "key", key: 0 })).toBe(true);
  });
  test("its Delete Row stays a write; Copy (Enter) under another title stays a write", () => {
    expect(web(FILTER_STACK, { do: "press", id: "wnd[3]/tbar[0]/btn[14]" }).risk).toBe("commit");
    const other = FILTER_STACK.replace('"Define Selection Options"', '"Copy Selection Variant"');
    expect(web(other, { do: "press", id: "wnd[3]/tbar[0]/btn[0]" }).risk).toBe("commit");
    expect(web(other, { do: "key", key: 0 }).risk).toBe("commit");
  });
  test("a language the words do not cover reads nothing from the title", () => {
    expect(web(FILTER_STACK, { do: "press", id: "wnd[3]/tbar[0]/btn[0]" }, "JA").risk).toBe("commit");
  });
});

function sapStack(title = "Define Selection Options"): Screen {
  const grid: Control = { id: "wnd[3]/usr/cntlOPTION_CONTAINER/shellcont/shell", type: "GuiShell", name: "shell", sub: "GridView", grid: { cols: ["ICON", "TEXT"], titles: ["Selection Options", "Description"], rowCount: 6, first: 0, rows: [["@20@", "Single Value"]] } } as Control;
  return {
    transaction: "VA05",
    program: "SAPLSLVC_FULLSCREEN",
    screen: "0500",
    language: "EN",
    activeWindow: "wnd[3]",
    windows: [
      { id: "wnd[0]", title: "List of Sales Orders (12 Entries)", controls: [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")] },
      { id: "wnd[1]", title: "Filter", controls: [btn("wnd[1]/usr/btn600_BUTTON", "Define Values", "Define Filter Values"), btn("wnd[1]/tbar[0]/btn[0]", "", "Copy   (Enter)")] },
      { id: "wnd[2]", title: "Determine Values for Filter Criteria", controls: [btn("wnd[2]/tbar[0]/btn[0]", "", "Execute   (Enter)")] },
      {
        id: "wnd[3]",
        title,
        controls: [
          grid,
          // Buttons in its body: the popup is no hit list, so only its title says what its Enter does.
          btn("wnd[3]/usr/btnINCL", "Select"),
          btn("wnd[3]/usr/btnEXCL", "Exclude from Selection"),
          btn("wnd[3]/tbar[0]/btn[0]", "Copy", "Copy   (Enter)"),
          btn("wnd[3]/tbar[0]/btn[14]", "Delete Row", "Delete selection criterion   (Shift+F2)"),
          btn("wnd[3]/tbar[0]/btn[12]", "Cancel", "Cancel   (F12)"),
        ],
      },
    ],
  };
}

describe("SAP GUI: Define Selection Options (REP-07 S/4, P4)", () => {
  test("Copy (Enter) and Enter run with writes off", () => {
    expect(guiRuns(sapStack(), { do: "press", id: "wnd[3]/tbar[0]/btn[0]" })).toBe(true);
    expect(guiRuns(sapStack(), { do: "key", key: 0 })).toBe(true);
  });
  test("its Delete Row stays a write; under another title Copy (Enter) is a write", () => {
    expect(gui(sapStack(), { do: "press", id: "wnd[3]/tbar[0]/btn[14]" }).risk).toBe("commit");
    expect(gui(sapStack("Copy Selection Variant"), { do: "press", id: "wnd[3]/tbar[0]/btn[0]" }).risk).toBe("commit");
    expect(gui(sapStack("Copy Selection Variant"), { do: "key", key: 0 }).risk).toBe("commit");
  });
});

describe("DIAG: Define Selection Options (P4)", () => {
  const key = (vkey: number, text: string, k: string): DiagKey => ({ vkey, key: k, text, tooltip: `${text} (${k})`, icon: "", enabled: true });
  const screen = (title: string): DiagScreen =>
    ({
      mode: 0,
      step: 1,
      session: { language: "E", tcode: "VA05" },
      windows: [
        { index: 0, modal: false, title: "List of Sales Orders", program: "SAPLSLVC_FULLSCREEN", dynpro: "0500", guiStatus: "STANDARD_FULLSCREEN", guiStatusProgram: "SAPLSLVC_FULLSCREEN", size: { rows: 17, cols: 124 }, menus: [], toolbar: [key(3, "Back", "F3")], keys: [], tabstrips: [], tables: [], controls: [], containers: [], elements: [] },
        {
          index: 1, modal: true, title, program: "SAPLALDB", dynpro: "3000", guiStatus: "OPTI", guiStatusProgram: "SAPLALDB", size: { rows: 12, cols: 50 }, menus: [],
          toolbar: [key(0, "Copy", "Enter"), key(14, "Delete Row", "Shift+F2"), key(12, "Cancel", "F12")], keys: [], tabstrips: [], tables: [], controls: [], containers: [],
          elements: [{ kind: "button", name: "INCL", text: "Select" }],
        },
      ] as unknown as DiagWindow[],
    }) as DiagScreen;
  const risk = (title: string, k: number) => assessDiag(screen(title), normalizeAction({ do: "key", key: k })).risk;
  test("Enter (Copy) navigates; Delete Row and another title stay writes", () => {
    expect(risk("Define Selection Options", 0)).toBe("navigate");
    expect(risk("Define Selection Options", 14)).toBe("commit");
    expect(risk("Copy Selection Variant", 0)).toBe("commit");
  });
});

// ---- Change Layout (REP-07): the button and its dialog run ------------------------------------------

describe("Change Layout runs with writes off; saving a layout stays a write (REP-07)", () => {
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

// ---- A Save key at the end of a label, in every language SHORTCUT reads (review of #111) -------------

describe("a Save key at the end of a label is Save, with or without parentheses, in each language", () => {
  const ID = "wnd[0]/usr/subSUB0:SAPLMEGUI:0010/subSUB1:SAPLMEVIEWS:4001/btnDYN_4000-BUTTON";
  const me23n = (language: string, text: string, tip = "", id = ID): Screen => ({
    transaction: "ME23N",
    program: "SAPLMEGUI",
    screen: "0014",
    language,
    activeWindow: "wnd[0]",
    windows: [{ id: "wnd[0]", title: "Normalbestellung 4500000001", controls: [btn("wnd[0]/tbar[0]/btn[3]", "", "Zurück   (F3)"), btn(id, text, tip)] }],
  });
  const SAVES: [string, string, string][] = [
    ["DE", "Anzeigen Strg+S", ""],
    ["DE", "", "Anzeigen Strg+S"],
    ["DE", "Anzeigen", "Anzeigen Strg+S"],
    ["DE", "Anzeigen (Strg+S)", ""],
    ["DE", "Anzeigen Control+S", ""],
    ["EN", "Display Ctrl+S", "Display"],
    ["EN", "Display", "Display Ctrl+S"],
  ];
  test("SAP GUI: a body button", () => {
    for (const [lang, text, tip] of SAVES) expect([text, tip, gui(me23n(lang, text, tip), { do: "press", id: ID }).risk]).toEqual([text, tip, "commit"]);
  });
  test("SAP GUI: an application toolbar button (\"Weiter Strg+S\")", () => {
    const id = "wnd[0]/tbar[1]/btn[40]";
    expect(gui(me23n("DE", "Weiter Strg+S", "", id), { do: "press", id }).risk).toBe("commit");
    expect(guiRuns(me23n("DE", "Anzeigen Strg+F3", "", id), { do: "press", id })).toBe(true);
  });
  test("SAP GUI: another key after a space still runs", () => {
    expect(guiRuns(me23n("DE", "Positionen aufklappen Strg+F3"), { do: "press", id: ID })).toBe(true);
    expect(guiRuns(me23n("DE", "Anzeigen Umsch+F3"), { do: "press", id: ID })).toBe(true);
  });
  test("Web GUI", () => {
    const view = (label: string) => lines("TRANSACTION ME23N  PROGRAM SAPLMEGUI  SCREEN 14  SYSTEM XYZ (100) host", 'WINDOW wnd[0]  "Standard PO 4500000001"', "wnd[0]/tbar[0]/okcd  command-field", "wnd[0]/tbar[0]/btn[3]  button  Back (F3)", `${ID}  button  ${label}`);
    expect(web(view("Display Ctrl+S"), { do: "press", id: ID }).risk).toBe("commit");
    expect(web(view("Anzeigen Strg+S"), { do: "press", id: ID }, "DE").risk).toBe("commit");
    expect(web(view("Afficher Maj+Ctrl+S"), { do: "press", id: ID }, "FR").risk).not.toBe("read");
    expect(webRuns(view("Display Ctrl+F3"), { do: "press", id: ID })).toBe(true);
  });
  test("DIAG: a button in the body", () => {
    const d = (text: string, tooltip = ""): DiagScreen =>
      ({
        mode: 0,
        step: 1,
        session: { language: "D", tcode: "ME23N" },
        windows: [
          {
            index: 0, modal: false, title: "Normalbestellung 4500000001", program: "SAPLMEGUI", dynpro: "0014", guiStatus: "", guiStatusProgram: "", size: { rows: 17, cols: 124 }, menus: [], toolbar: [], keys: [], tabstrips: [], tables: [], controls: [], containers: [],
            elements: [{ kind: "button", name: "DYN_4000-BUTTON", text, tooltip, fcode: "ZX", row: 1, col: 1, width: 20, input: true, hidden: false, path: [], etype: 115 }],
          },
        ] as unknown as DiagWindow[],
      }) as DiagScreen;
    const p = normalizeAction({ do: "press", id: "{ZX}" });
    const risk = (s: DiagScreen) => assessDiag(s, p, resolveTarget(s, p)).risk;
    expect(risk(d("Anzeigen Strg+S"))).toBe("commit");
    expect(risk(d("Anzeigen", "Anzeigen Strg+S"))).toBe("commit");
    expect(risk(d("Anzeigen (Strg+S)"))).toBe("commit");
    expect(risk(d("Positionen aufklappen Strg+F3"))).toBe("navigate");
  });
  test("labelKey: the key withoutShortcut takes off, in SAP's English", () => {
    expect(["Anzeigen Strg+S", "Display (Ctrl+S)", "Anzeigen Umsch+F3", "Back   (F3)", "Afficher Maj+F3", "Expand Items Ctrl+F3", "Display", "Copy+Paste"].map(labelKey)).toEqual(["Ctrl+S", "Ctrl+S", "Shift+F3", "F3", "Shift+F3", "Ctrl+F3", undefined, undefined]);
  });
});
