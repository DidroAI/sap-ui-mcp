/**
 * A popup's Enter judged by the popup's kind, not by its words alone: ALV's view dialogs (filter values, Change Layout,
 * totals), the popup that chooses a selection option, a selection screen in a popup (its Enter runs the search),
 * Enter's own names (Copy, Adopt) only in a list's view dialog, a hit list or a popup whose title says it displays, and
 * SE91's translation popup (its Enter opens the translation editor). Saving, posting or deleting stays a write; a
 * refusal with a popup open says to close it first.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { commandFieldRefusal, decide, policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Assessment, Risk } from "../../src/core/types.js";
import type { DiagKey, DiagScreen, DiagWindow } from "../../src/surfaces/diag/decoder/index.js";
import { assessDiag } from "../../src/surfaces/diag/index.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen } from "../../src/surfaces/sapgui/facts.js";
import { resolve } from "../../src/surfaces/sapgui/resolve.js";
import { assessAction } from "../../src/surfaces/webgui/assess.js";
import { alvTotals, optionDialog } from "../../src/guard/words.js";
import * as guardScreens from "../helpers/guard-screens.js";

// Over-strict refusals with SAP_WRITE=off on dialogs that only change what a list shows (bench 2026-12-06,
// judge summary regression 2 and backlog item 1): ALV's filter-values popup (REP-03, REP-07: "Execute (Enter)"),
// S/4's Change Layout (FIN-06: "Copy (Enter)" on a popup whose field list holds "Reverse Clearing"), ALV's "Add
// Up Values" and MB51's "Material Document" (INV-06). Each is judged by the dialog's or the screen's kind, not by
// its words alone; saving, posting or deleting stays a write. Synthetic screens only.

const off = policyFromEnv({ SAP_WRITE: "off" });
const lines = (...l: string[]) => l.join("\n");

// ---- Web GUI: full views ----------------------------------------------------------------------

const VF05 = lines(
  "TRANSACTION VF05  PROGRAM SAPLSLVC_FULLSCREEN  SCREEN 500  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "List of Billing Documents"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[0]/btn[12]  button  Cancel (F12)",
  "wnd[0]/tbar[1]/btn[38]  button  Set filter (Ctrl+Shift+F2)",
  "wnd[0]/tbar[1]/btn[19]  button  Add up values (Shift+F7)",
  "wnd[0]/usr/cntlGRID1/shellcont/shell  grid  45 rows; columns: FKDAT=Billing Date | VBELN=Billing Doc.",
);
const FILTER = lines(
  VF05,
  'WINDOW wnd[1]  "Filter"',
  "wnd[1]/usr/btnAPP_WL_SING  button  Add filter criterion (F7)",
  "wnd[1]/usr/btn600_BUTTON  button  Define Values: Define Filter Values",
  "wnd[1]/tbar[0]/btn[0]  button  Adopt (Enter)",
  "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
);
/** ALV's filter values: a generated selection screen (its "%_..._%_APP_%-" ids) in a popup over the Filter dialog. */
const valuesPopup = (title: string, extra: string[] = [], below = FILTER) =>
  lines(
    below,
    `WINDOW wnd[2]  "${title}"`,
    "wnd[2]/usr/sub:SAPLSSEL:1105/txt%_%%DYN001_%_APP_%-TEXT  label  Billing Type",
    'wnd[2]/usr/sub:SAPLSSEL:1105/ctxt%%DYN001-LOW  field  Billing Type = "F2"  (edit)  (f4)',
    "wnd[2]/usr/sub:SAPLSSEL:1105/btn%_%%DYN001_%_APP_%-VALU_PUSH  button  Multiple selection",
    "wnd[2]/tbar[0]/btn[0]  button  Execute (Enter)",
    "wnd[2]/tbar[0]/btn[7]  button  Check Entries (F7)",
    "wnd[2]/tbar[0]/btn[12]  button  Cancel (F12)",
    ...extra,
  );
const VALUES = valuesPopup("Determine Values for Filter Criteria", ["wnd[2]/tbar[0]/btn[11]  button  Save as Variant (Ctrl+S)"]);

/** S/4's Change Layout, whose field list (a table control) names columns such as "Reverse Clearing" and "Payment block". */
const LAYOUT = lines(
  "TRANSACTION FBL5N  PROGRAM SAPMSSY0  SCREEN 0120  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Customer Line Item Display"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[1]/btn[32]  button  Change Layout... (Ctrl+F8)",
  'WINDOW wnd[1]  "Change Layout: Standard local currency"',
  "wnd[1]/usr/tblSAPLSKBHTC_WRITE_LIST  table  rows 3 (visible 3); columns: Column content",
  'wnd[1]/usr/tblSAPLSKBHTC_WRITE_LIST/txtGT_WRITE_LIST-SELTEXT[0,0]  field  Column content = "Cleared/Open Items Symbol"  (read-only)',
  "wnd[1]/usr/tblSAPLSKBHTC_WRITE_LIST/txtGT_WRITE_LIST-SELTEXT[0,0]  label  Cleared/Open Items Symbol",
  "wnd[1]/usr/tblSAPLSKBHTC_FIELD_LIST  table  rows 3 (visible 3); columns: Content",
  "wnd[1]/usr/tblSAPLSKBHTC_FIELD_LIST/txtGT_FIELD_LIST-SELTEXT[0,0]  label  Reverse Clearing",
  "wnd[1]/usr/tblSAPLSKBHTC_FIELD_LIST/txtGT_FIELD_LIST-SELTEXT[0,1]  label  Payment block",
  "wnd[1]/usr/btnAPP_FL_SING  button  Hide Sel. Fields (Ctrl+F2)",
  "wnd[1]/usr/btnAPP_WL_SING  button  Show Sel. Fields (Ctrl+F3)",
  "wnd[1]/usr/btnLAY_SVAD  button  Copy and Save (Shift+F1)",
  "wnd[1]/tbar[0]/btn[0]  button  Copy (Enter)",
  "wnd[1]/tbar[0]/btn[11]  button  Save Layout (Ctrl+S)",
  "wnd[1]/tbar[0]/btn[12]  button  Cancel (Escape)",
);

/** MB51's list: ALV's full-screen grid, with the report's own document keys. */
const mb51 = (tcode = "MB51", program = "SAPLSLVC_FULLSCREEN") =>
  lines(
    `TRANSACTION ${tcode}  PROGRAM ${program}  SCREEN 500  SYSTEM XYZ (100) host`,
    'WINDOW wnd[0]  "Material Document List"',
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
    "wnd[0]/tbar[1]/btn[19]  button  Add Up Values (Shift+F7)",
    "wnd[0]/tbar[1]/btn[43]  button  Material Document (Ctrl+Shift+F7)",
    "wnd[0]/tbar[1]/btn[47]  button  Accounting Document (Ctrl+Shift+F11)",
    "wnd[0]/tbar[1]/btn[34]  button  Save Layout... (Ctrl+F10)",
    "wnd[0]/tbar[1]/btn[44]  button  Post Document (Ctrl+Shift+F8)",
    "wnd[0]/usr/cntlGRID1/shellcont/shell  grid  23 rows; columns: MBLNR=Mat. Doc. | BWART=MvT",
  );

const web = (action: Action, view: string, language = "EN"): Assessment => assessAction(normalizeAction(action), view, [], { language });
const runs = (action: Action, view: string): boolean => decide(off, normalizeAction(action), web(action, view)).run;
const refusal = (action: Action, view: string, again = false, visible?: "tab"): string => {
  const v = decide(off, normalizeAction(action), web(action, view), again, false, visible);
  return v.run ? "" : v.refused;
};

describe("Web GUI: ALV's filter values (REP-03, REP-07)", () => {
  test("Execute (Enter) and Enter run with writing off: they set the list's filter", () => {
    expect(runs({ do: "press", id: "wnd[2]/tbar[0]/btn[0]" }, VALUES)).toBe(true);
    expect(runs({ do: "key", key: "Enter" }, VALUES)).toBe(true);
    expect(runs({ do: "key", key: 0 }, VALUES)).toBe(true);
    expect(web({ do: "press", id: "wnd[2]/tbar[0]/btn[0]" }, VALUES).reason).toContain("filter");
  });
  test("the popup's own title is enough, over any window", () => {
    expect(runs({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, valuesPopup("Determine Values for Filter Criteria", [], VF05).replaceAll("wnd[2]", "wnd[1]"))).toBe(true);
  });
  test("saving in that popup is still a write", () => {
    expect(web({ do: "press", id: "wnd[2]/tbar[0]/btn[11]" }, VALUES).risk).toBe("commit");
    expect(web({ do: "key", key: 11 }, VALUES).risk).toBe("commit");
  });
  test("a selection-screen popup that is not a list's filter keeps Execute (Enter) a write", () => {
    // Not over a filter, sort or layout dialog, and titled for something it does.
    const run = valuesPopup("Settlement Run Parameters", [], VF05).replaceAll("wnd[2]", "wnd[1]");
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, run).risk).toBe("commit");
    // A filter popup that asks to post is a write, whatever is under it.
    expect(web({ do: "press", id: "wnd[2]/tbar[0]/btn[0]" }, valuesPopup("Post Filtered Items")).risk).toBe("commit");
    // An Enter button whose words act ("Execute and Post") is judged by its words.
    const acts = VALUES.replace("button  Execute (Enter)", "button  Execute and Post (Enter)");
    expect(web({ do: "press", id: "wnd[2]/tbar[0]/btn[0]" }, acts).risk).toBe("commit");
  });
  test("in a language the words do not cover, nothing is read from the title", () => {
    expect(web({ do: "press", id: "wnd[2]/tbar[0]/btn[0]" }, VALUES, "JA").risk).toBe("commit");
  });
});

describe("Web GUI: S/4's Change Layout (FIN-06)", () => {
  test("Copy (Enter) runs: the field list's column names ask nothing", () => {
    expect(runs({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, LAYOUT)).toBe(true);
    expect(runs({ do: "key", key: 0 }, LAYOUT)).toBe(true);
  });
  test("saving the layout, Copy and Save, and a popup that asks to save are still writes", () => {
    for (const id of ["wnd[1]/tbar[0]/btn[11]", "wnd[1]/usr/btnLAY_SVAD"]) expect([id, web({ do: "press", id }, LAYOUT).risk]).toEqual([id, "commit"]);
    const ask = lines(...LAYOUT.split("\n").slice(0, 5), 'WINDOW wnd[1]  "Layout"', "wnd[1]/usr/txtMSG  label  Do you want to save the layout changes?", "wnd[1]/usr/btnSPOP-OPTION1  button  Yes", "wnd[1]/usr/btnSPOP-OPTION2  button  No", "wnd[1]/tbar[0]/btn[0]  button  Copy (Enter)");
    expect(web({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }, ask).risk).toBe("commit");
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, ask).risk).toBe("commit");
  });
  test("outside a list's view dialog, a table's cells still count as the popup's question", () => {
    const other = LAYOUT.replace('"Change Layout: Standard local currency"', '"Process Items"');
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, other).risk).toBe("commit");
  });
});

describe("Web GUI: ALV's totals and MB51's document keys (INV-06)", () => {
  test("Add Up Values runs on ALV's own list, by its button and by its key", () => {
    expect(runs({ do: "press", id: "wnd[0]/tbar[1]/btn[19]" }, mb51())).toBe(true);
    expect(runs({ do: "key", key: "Shift+F7" }, mb51())).toBe(true);
    expect(runs({ do: "press", id: "wnd[0]/tbar[1]/btn[19]" }, VF05)).toBe(true);
  });
  test("Material Document and Accounting Document run on MB51's list", () => {
    expect(runs({ do: "key", key: "Ctrl+Shift+F7" }, mb51())).toBe(true);
    expect(runs({ do: "press", id: "wnd[0]/tbar[1]/btn[43]" }, mb51())).toBe(true);
    expect(runs({ do: "press", id: "wnd[0]/tbar[1]/btn[47]" }, mb51())).toBe(true);
  });
  test("the same words elsewhere are still judged as unknown, and saving or posting on MB51 is a write", () => {
    // A document key of a list that is not known to only display (a worklist may create the document).
    expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[43]" }, mb51("VF04")).risk).toBe("commit");
    expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[34]" }, mb51()).risk).toBe("commit");
    expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[44]" }, mb51()).risk).toBe("commit");
  });
});

// ---- the refusal on a popup (regression 2) -------------------------------------------------------

/** The screen with Save on offer in its system toolbar: a document open for change (Assessment.editing), where the lock is said. */
const changing = (view: string) => view.replace("wnd[0]/tbar[0]/btn[3]  button  Back (F3)", "wnd[0]/tbar[0]/btn[3]  button  Back (F3)\nwnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)");

describe("a refusal with a popup open says to close it first, never /n or Back", () => {
  const save = { do: "press", id: "wnd[1]/tbar[0]/btn[11]" } as const;
  const LAYOUT_CHANGING = changing(LAYOUT);
  test("first and second refusal", () => {
    for (const [view, again] of [LAYOUT, LAYOUT_CHANGING].flatMap((v) => [false, true].map((a) => [v, a] as const))) {
      const text = refusal(save, view, again);
      expect(text).toContain("close the popup");
      expect(text).toContain("(Cancel/Escape)");
      expect(text).not.toContain("/n");
      expect(text).not.toContain("Back");
      expect(text).not.toContain("okcode");
    }
  });
  test("on a popup the user sees: left for the user; /n only after the popup is closed", () => {
    const first = refusal(save, LAYOUT_CHANGING, false, "tab");
    expect(first).toContain('It is left for the user: stop and ask the user to press "Save Layout (Ctrl+S)" (wnd[1]/tbar[0]/btn[11]) in their SAP tab; say what you prepared. Stay on this screen');
    expect(first).toContain('release the lock: close the popup "Change Layout: Standard local currency" first (Cancel/Escape), then leave without saving');
    const again = refusal(save, LAYOUT_CHANGING, true, "tab");
    expect(again).toContain('stop and ask the user to press "Save Layout (Ctrl+S)" (wnd[1]/tbar[0]/btn[11]) in their SAP tab; say what you prepared. Stay on this popup; do not retry.');
    expect(again).toContain('close the popup "Change Layout: Standard local currency" first (Cancel/Escape), then /n releases the lock');
  });
  test("a real write is said as one; an unknown step is said as refused", () => {
    expect(refusal(save, LAYOUT_CHANGING)).toContain('This step is left to the user: tell the user what you prepared (the values), so they can enter it in their own SAP and press "Save Layout (Ctrl+S)".');
    const unknown = VALUES.replace("button  Check Entries (F7)", "button  Zorbit (F7)");
    const text = refusal({ do: "press", id: "wnd[2]/tbar[0]/btn[7]" }, unknown);
    expect(text).toContain('If it is the step the task needs, tell the user what you prepared (the values), so they can enter it in their own SAP and press "Zorbit (F7)".');
    expect(text).not.toContain("another way");
    expect(text).toContain("close the popup");
    expect(text).not.toContain("/n");
  });
  test("without a popup the lock's release is said; a screen the user sees is left for them", () => {
    const text = refusal({ do: "press", id: "wnd[0]/tbar[1]/btn[44]" }, changing(mb51()));
    expect(text).toContain("This step is left to the user: tell the user what you prepared (the values), so they can enter it in their own SAP and press");
    expect(text).toContain('{"do":"okcode","value":"/n"}');
    const seen = refusal({ do: "press", id: "wnd[0]/tbar[1]/btn[44]" }, changing(mb51()), false, "tab");
    expect(seen).toContain("It is left for the user: stop and ask the user to press");
    expect(seen).toContain("in their SAP tab; say what you prepared. Stay on this screen");
    expect(seen).toContain('release the lock by leaving without saving: {"do":"okcode","value":"/n"}');
  });
});

// ---- SAP GUI for Windows: the host's facts --------------------------------------------------------

// btn takes the tooltip, then the text; describes that take guard-screens' btn (the text, then the tooltip) say so.
const btn = (id: string, tip: string, text = ""): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip, changeable: true });
const label = (id: string, text: string): Control => ({ id, type: "GuiTextField", name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", changeable: false });

function sapList(tcode = "MB51", program = "SAPLSLVC_FULLSCREEN"): Screen {
  const main: Control[] = [
    { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Material Document List", tip: "", changeable: false },
    btn("wnd[0]/tbar[0]/btn[3]", "Back   (F3)"),
    btn("wnd[0]/tbar[1]/btn[19]", "Add Up Values   (Shift+F7)"),
    btn("wnd[0]/tbar[1]/btn[43]", "Material Document   (Ctrl+Shift+F7)", "Material Document"),
    btn("wnd[0]/tbar[1]/btn[44]", "Post Document   (Ctrl+Shift+F8)"),
  ];
  return { transaction: tcode, program, screen: "0500", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Material Document List", controls: main }] };
}
function sapLayout(title = "Change Layout: Standard local currency"): Screen {
  const s = sapList("FBL5N", "SAPMSSY0");
  const popup: Control[] = [
    { id: "wnd[1]", type: "GuiModalWindow", name: "wnd[1]", text: title, tip: "", changeable: false },
    label("wnd[1]/usr/tblSAPLSKBHTC_FIELD_LIST/txtGT_FIELD_LIST-SELTEXT[0,0]", "Reverse Clearing"),
    label("wnd[1]/usr/tblSAPLSKBHTC_FIELD_LIST/txtGT_FIELD_LIST-SELTEXT[0,1]", "Payment block"),
    btn("wnd[1]/usr/btnAPP_WL_SING", "Show Sel. Fields   (Ctrl+F3)"),
    btn("wnd[1]/usr/btnLAY_SVAD", "Copy and Save   (Shift+F1)"),
    btn("wnd[1]/tbar[0]/btn[0]", "Copy   (Enter)"),
    btn("wnd[1]/tbar[0]/btn[11]", "Save Layout   (Ctrl+S)"),
    btn("wnd[1]/tbar[0]/btn[12]", "Cancel   (Escape)"),
  ];
  return { ...s, activeWindow: "wnd[1]", windows: [...s.windows, { id: "wnd[1]", title, controls: popup }] };
}
function sapValues(): Screen {
  const s = sapList("VF05");
  const popup: Control[] = [
    { id: "wnd[1]", type: "GuiModalWindow", name: "wnd[1]", text: "Determine Values for Filter Criteria", tip: "", changeable: false },
    label("wnd[1]/usr/sub:SAPLSSEL:1105/txt%_%%DYN001_%_APP_%-TEXT", "Billing Type"),
    btn("wnd[1]/tbar[0]/btn[0]", "Execute   (Enter)"),
    btn("wnd[1]/tbar[0]/btn[11]", "Save as Variant   (Ctrl+S)"),
  ];
  return { ...s, activeWindow: "wnd[1]", windows: [...s.windows, { id: "wnd[1]", title: "Determine Values for Filter Criteria", controls: popup }] };
}
const gui = (s: Screen, action: Action): Assessment => {
  const a = normalizeAction(action);
  return assess(s, a, a.id ? resolve(s, a.id) : undefined);
};
const guiRisk = (s: Screen, action: Action): Risk => gui(s, action).risk;

describe("SAP GUI: the same dialogs and keys", () => {
  test("Add Up Values and Material Document on MB51 navigate; posting stays a write", () => {
    expect(guiRisk(sapList(), { do: "press", id: "wnd[0]/tbar[1]/btn[19]" })).toBe("navigate");
    expect(guiRisk(sapList(), { do: "press", id: "wnd[0]/tbar[1]/btn[43]" })).toBe("navigate");
    expect(guiRisk(sapList(), { do: "press", id: "wnd[0]/tbar[1]/btn[44]" })).toBe("commit");
    expect(guiRisk(sapList("VF04"), { do: "press", id: "wnd[0]/tbar[1]/btn[43]" })).toBe("commit");
  });
  test("Copy (Enter) in S/4's Change Layout navigates; saving the layout stays a write", () => {
    expect(guiRisk(sapLayout(), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toBe("navigate");
    expect(guiRisk(sapLayout(), { do: "key", key: 0 })).toBe("navigate");
    expect(guiRisk(sapLayout(), { do: "press", id: "wnd[1]/tbar[0]/btn[11]" })).toBe("commit");
    expect(guiRisk(sapLayout(), { do: "press", id: "wnd[1]/usr/btnLAY_SVAD" })).toBe("commit");
    // Under another title the cells still read as the popup's question.
    expect(guiRisk(sapLayout("Process Items"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toBe("commit");
  });
  test("Execute (Enter) in the filter values navigates; Save as Variant stays a write", () => {
    expect(guiRisk(sapValues(), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toBe("navigate");
    expect(guiRisk(sapValues(), { do: "press", id: "wnd[1]/tbar[0]/btn[11]" })).toBe("commit");
  });
  test("a refusal on the popup says to close it, not /n", () => {
    const a = gui(sapLayout(), { do: "press", id: "wnd[1]/tbar[0]/btn[11]" });
    expect(a.popup).toBe("Change Layout: Standard local currency");
    const v = decide(off, normalizeAction({ do: "press", id: "wnd[1]/tbar[0]/btn[11]" }), a);
    expect(JSON.stringify(v)).toContain("close the popup");
    expect(JSON.stringify(v)).not.toContain("/n");
  });
});

// ---- DIAG: the same list as SAP GUI's traffic reads it -----------------------------------------------

function diagList(tcode = "MB51", program = "SAPLSLVC_FULLSCREEN"): DiagScreen {
  const key = (vkey: number, text: string, k: string): DiagKey => ({ vkey, key: k, text, tooltip: `${text} (${k})`, icon: "", enabled: true });
  return {
    mode: 0,
    step: 1,
    session: { language: "E", tcode },
    windows: [
      {
        index: 0, modal: false, title: "Material Document List", program, dynpro: "0500", guiStatus: "STANDARD_FULLSCREEN", guiStatusProgram: "SAPLSLVC_FULLSCREEN", size: { rows: 17, cols: 124 }, menus: [],
        toolbar: [key(3, "Back", "F3"), key(19, "Add Up Values", "Shift+F7"), key(43, "Material Document", "Ctrl+Shift+F7"), key(44, "Post Document", "Ctrl+Shift+F8")], keys: [], tabstrips: [], tables: [], controls: [], containers: [], elements: [],
      } as unknown as DiagWindow,
    ],
  } as DiagScreen;
}

describe("DIAG: ALV's totals and MB51's document keys", () => {
  const risk = (s: DiagScreen, key: number) => assessDiag(s, normalizeAction({ do: "key", key })).risk;
  test("navigate on MB51's ALV list; posting stays a write; elsewhere unknown", () => {
    expect(risk(diagList(), 19)).toBe("navigate");
    expect(risk(diagList(), 43)).toBe("navigate");
    expect(risk(diagList(), 44)).toBe("commit");
    expect(risk(diagList("VF04"), 43)).toBe("commit");
  });
});

// ---- the command field (regression 5) ----------------------------------------------------------------

describe("set on the command field", () => {
  test("a command (/n, /o, /*) is that okcode, which the guard judges", () => {
    for (const value of ["/nFB50", " /oVA03 ", "/*SE38", "/NFB50", "/n"]) {
      const a = normalizeAction({ do: "set", id: "okcd", value });
      expect([value, a]).toEqual([value, { do: "okcode", value: value.trim() }]);
      expect(commandFieldRefusal(a)).toBeUndefined();
    }
    // Judged as the okcode: a blocked transaction is refused, logging off too.
    const block = policyFromEnv({ SAP_WRITE: "on", SAP_BLOCK_TCODES: "FB50" });
    const nav: Assessment = { risk: "navigate", reason: "" };
    expect(decide(block, normalizeAction({ do: "set", id: "wnd[0]/tbar[0]/okcd", value: "/nFB50" }), nav)).toMatchObject({ run: false, refused: expect.stringContaining("FB50 is blocked") });
  });
  test("anything else typed there is refused, and the example is the agent's own command", () => {
    const fb50 = commandFieldRefusal(normalizeAction({ do: "set", id: "okcd", value: "FB50" }));
    expect(fb50).toContain('{"do":"okcode","value":"/nFB50"}');
    expect(fb50).not.toContain("VA03");
    // (normalizeAction makes a set of "/nVA03" an okcode; a command that reaches here is echoed.)
    expect(commandFieldRefusal({ do: "set", id: "okcd", value: "/nVA03" } as Action)).toContain('{"do":"okcode","value":"/nVA03"}');
    expect(commandFieldRefusal({ do: "set", id: "okcd", value: "/oFB03" } as Action)).toContain('{"do":"okcode","value":"/oFB03"}');
    // A function code is no example: with writes off "=SAVE" would be refused a second time.
    for (const value of ["=SAVE", "=BU", "/h", "%sc"]) {
      const r = commandFieldRefusal(normalizeAction({ do: "set", id: "okcd", value }));
      expect([value, r?.includes(JSON.stringify(value))]).toEqual([value, false]);
      expect(r).toContain('"/n<transaction>"');
    }
    expect(commandFieldRefusal(normalizeAction({ do: "focus", id: "okcd" }))).toContain('"/n<transaction>"');
    // Line breaks never make a command.
    expect(normalizeAction({ do: "set", id: "okcd", value: "/nFB50\n/nex" }).do).toBe("set");
  });
});

// ---- review of the view dialogs (Enter's names, ALV's totals, DIAG popups) -----------------------------

/** SE38's Copy popup: its Enter does the copy, which creates a program. Titled for the function, it asks nothing. */
const copyPopupWeb = (title: string) =>
  lines(
    "TRANSACTION SE38  PROGRAM SAPLWBABAP  SCREEN 100  SYSTEM XYZ (100) host",
    'WINDOW wnd[0]  "ABAP Editor: Initial Screen"',
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    `WINDOW wnd[1]  "${title}"`,
    "wnd[1]/usr/txtRS38L-NAME  label  Source program",
    'wnd[1]/usr/ctxtRS38L-NAME  field  Source program = "ZTEST"  (read-only)',
    'wnd[1]/usr/ctxtRS38L-NEW  field  Target program = "ZTEST2"  (edit)',
    "wnd[1]/tbar[0]/btn[0]  button  Copy (Enter)",
    "wnd[1]/tbar[0]/btn[12]  button  Cancel (Escape)",
  );
const COPY_TITLES = ["Copy Program ZTEST", "Copy Plan Version", "Copy Budget", "Copy Condition Records", "Copy Layout"];

/** VA05's Change Layout on ECC: two grids (Displayed Columns, Column Set), no table control (bench REP-07 ecc). */
const VA05_LAYOUT = lines(
  "TRANSACTION VA05  PROGRAM SAPLSLVC_FULLSCREEN  SCREEN 500  SYSTEM XYZ (800) host",
  'WINDOW wnd[0]  "List of Sales Orders (9 Entries)"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[1]/btn[32]  button  Change Layout... (Ctrl+F8)",
  'WINDOW wnd[1]  "Change Layout"',
  'wnd[1]/usr/txtGS_SCREEN-LAYOUT_TITLE  field  Current Layout = "1SAP ( Orders - Items )"  (read-only)',
  "wnd[1]/usr/tabsG_TS_ALV/tabpALV_M_R1  tab  Column Selection (selected)",
  "wnd[1]/usr/tabsG_TS_ALV/tabpALV_M_R2  tab  Sort Order",
  "wnd[1]/usr/tabsG_TS_ALV/tabpALV_M_R1/ssubSUB_CONFIGURATION:SAPLSALV_CUL_COLUMN_SELECTION:0620/cntlCONTAINER2_LAYO/shellcont/shell  grid  12 rows \"Displayed Columns\"; columns: SELTEXT=Column Name | DO_SUM=Aggregation",
  "wnd[1]/usr/tabsG_TS_ALV/tabpALV_M_R1/ssubSUB_CONFIGURATION:SAPLSALV_CUL_COLUMN_SELECTION:0620/btnDTC_UP  button  Move Up (F8)",
  "wnd[1]/usr/tabsG_TS_ALV/tabpALV_M_R1/ssubSUB_CONFIGURATION:SAPLSALV_CUL_COLUMN_SELECTION:0620/btnAPP_WL_SING  button  Show selected fields",
  "wnd[1]/usr/tabsG_TS_ALV/tabpALV_M_R1/ssubSUB_CONFIGURATION:SAPLSALV_CUL_COLUMN_SELECTION:0620/cntlCONTAINER1_LAYO/shellcont/shell  grid  83 rows \"Column Set\"; columns: SELTEXT=Column Name",
  "wnd[1]/tbar[0]/btn[0]  button  Adopt (Enter)",
  "wnd[1]/tbar[0]/btn[11]  button  Save Layout (Ctrl+S)",
  "wnd[1]/tbar[0]/btn[12]  button  Cancel (Escape)",
);

/** A value help's hit list: list lines, Copy (Enter) in its toolbar. */
const HIT_LIST = lines(
  "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 102  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Display Sales Order: Initial Screen"',
  "wnd[0]/tbar[0]/okcd  command-field",
  'WINDOW wnd[1]  "Sales Document Type (3)"',
  "wnd[1]/usr/lbl[1,3]  label  OR",
  "wnd[1]/usr/lbl[6,3]  label  Standard Order",
  "wnd[1]/tbar[0]/btn[0]  button  Copy (Enter)",
  "wnd[1]/tbar[0]/btn[12]  button  Cancel (Escape)",
);

describe("Enter's own names (Copy, Adopt) hold only in a list's view dialog or a hit list", () => {
  test("Web GUI: Copy (Enter) on a popup titled for a copy is a write, by its button and by Enter", () => {
    for (const title of COPY_TITLES) {
      expect([title, web({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, copyPopupWeb(title)).risk]).toEqual([title, "commit"]);
      expect([title, web({ do: "key", key: 0 }, copyPopupWeb(title)).risk]).toEqual([title, "commit"]);
    }
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, copyPopupWeb("Copy Program ZTEST").replace("Copy (Enter)", "Adopt (Enter)")).risk).toBe("commit");
  });
  test("Web GUI: Adopt (Enter) in VA05's grid Change Layout and Copy (Enter) of a hit list run (REP-07 ecc)", () => {
    expect(runs({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, VA05_LAYOUT)).toBe(true);
    expect(runs({ do: "key", key: 0 }, VA05_LAYOUT)).toBe(true);
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[11]" }, VA05_LAYOUT).risk).toBe("commit");
    expect(runs({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, HIT_LIST)).toBe(true);
  });

  const sapCopy = (title: string): Screen => {
    const main: Control[] = [{ id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "ABAP Editor: Initial Screen", tip: "", changeable: false }, btn("wnd[0]/tbar[0]/btn[3]", "Back   (F3)")];
    const popup: Control[] = [
      { id: "wnd[1]", type: "GuiModalWindow", name: "wnd[1]", text: title, tip: "", changeable: false },
      label("wnd[1]/usr/txtRS38L-NAME", "Source program"),
      { id: "wnd[1]/usr/ctxtRS38L-NEW", type: "GuiCTextField", name: "RS38L-NEW", text: "ZTEST2", tip: "", changeable: true },
      btn("wnd[1]/tbar[0]/btn[0]", "Copy   (Enter)"),
      btn("wnd[1]/tbar[0]/btn[12]", "Cancel   (Escape)"),
    ];
    return { transaction: "SE38", program: "SAPLWBABAP", screen: "0100", language: "EN", activeWindow: "wnd[1]", windows: [{ id: "wnd[0]", title: "ABAP Editor: Initial Screen", controls: main }, { id: "wnd[1]", title, controls: popup }] };
  };
  test("SAP GUI: Copy (Enter) on a popup titled for a copy is a write, by its button and by Enter", () => {
    for (const title of COPY_TITLES) {
      expect([title, guiRisk(sapCopy(title), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })]).toEqual([title, "commit"]);
      expect([title, guiRisk(sapCopy(title), { do: "key", key: 0 })]).toEqual([title, "commit"]);
    }
    const adopt = sapCopy("Copy Program ZTEST");
    adopt.windows[1]!.controls[3] = btn("wnd[1]/tbar[0]/btn[0]", "Adopt   (Enter)");
    expect(guiRisk(adopt, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toBe("commit");
    // A plain Continue still goes on.
    adopt.windows[1]!.controls[3] = btn("wnd[1]/tbar[0]/btn[0]", "Continue   (Enter)");
    expect(guiRisk(adopt, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toBe("navigate");
  });
  test("SAP GUI: Copy (Enter) of a hit list runs", () => {
    const s = sapCopy("Sales Document Type (3)");
    const w = s.windows[1]!;
    w.controls = [w.controls[0]!, label("wnd[1]/usr/lbl[1,3]", "OR"), label("wnd[1]/usr/lbl[6,3]", "Standard Order"), btn("wnd[1]/tbar[0]/btn[0]", "Copy   (Enter)"), btn("wnd[1]/tbar[0]/btn[12]", "Cancel   (Escape)")];
    expect(guiRisk(s, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toBe("navigate");
  });

  const diagPopup = (title: string, enter: string, extra: Partial<DiagWindow> = {}): DiagScreen => {
    const s = diagList("SE38", "SAPLWBABAP");
    const key = (vkey: number, text: string, k: string): DiagKey => ({ vkey, key: k, text, tooltip: `${text} (${k})`, icon: "", enabled: true });
    const popup = {
      index: 1, modal: true, title, program: "SAPLWBABAP", dynpro: "0110", guiStatus: "POPUP", guiStatusProgram: "SAPLWBABAP", size: { rows: 8, cols: 60 }, menus: [],
      toolbar: [], keys: [key(0, enter, "Enter"), key(12, "Cancel", "Escape")], tabstrips: [], tables: [], controls: [], containers: [],
      elements: [{ kind: "field", name: "RS38L-NEW", text: "ZTEST2", input: true, row: 2, col: 20 }],
      ...extra,
    } as unknown as DiagWindow;
    return { ...s, windows: [...s.windows, popup] } as DiagScreen;
  };
  test("DIAG: Copy (Enter) on a popup titled for a copy is a write; in Change Layout or a hit list it runs", () => {
    const risk = (s: DiagScreen) => assessDiag(s, normalizeAction({ do: "key", key: 0 })).risk;
    for (const title of COPY_TITLES) expect([title, risk(diagPopup(title, "Copy"))]).toEqual([title, "commit"]);
    expect(risk(diagPopup("Copy Program ZTEST", "Adopt"))).toBe("commit");
    expect(risk(diagPopup("Change Layout", "Adopt"))).toBe("navigate");
    expect(risk(diagPopup("Sales Document Type (3)", "Copy", { elements: [], list: { rows: [{ text: "OR Standard Order" }] } } as unknown as Partial<DiagWindow>))).toBe("navigate");
    // Enter with no words, or a plain Continue, still goes on.
    expect(risk(diagPopup("Copy Program ZTEST", "Continue"))).toBe("navigate");
  });
});

describe("ALV's totals: only ALV's own function names, not a report's button on ALV's screen", () => {
  // A Z report's list is shown by ALV's own program too (REUSE_ALV_GRID_DISPLAY): its own buttons share the toolbar.
  const zList = (text: string) => mb51("ZSALES", "SAPLSLVC_FULLSCREEN").replace("button  Add Up Values (Shift+F7)", `button  ${text}`);
  test("only ALV's standard texts count, not a bare Total, Summe or Add Up a report may give its own button", () => {
    for (const text of ["Total", "Totals", "Summe", "Subtotal", "Add Up", "Total partiel", "Sum Up and Post"]) expect([text, alvTotals("SAPLSLVC_FULLSCREEN", text)]).toEqual([text, false]);
    for (const text of ["Add Up Values (Shift+F7)", "Subtotals...", "Zwischensummen..."]) expect([text, alvTotals("SAPLKKBL", text)]).toEqual([text, true]);
    // ("Total", "Totals", "Summe", "Subtotal" are SAFE_WORDS on any screen, before and apart from this rule: guard/words.ts.)
  });
  test("Web GUI: a Z report's button Add Up on ALV's screen stays a write", () => {
    expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[19]" }, zList("Add Up (Shift+F7)")).risk).toBe("commit");
  });
  test("Web GUI: ALV's own names run on ALV's screen, whatever the transaction (the expected outcome for a Z report too)", () => {
    for (const text of ["Add Up Values (Shift+F7)", "Subtotals... (Ctrl+F1)", "Zwischensummen... (Ctrl+F1)"]) expect([text, web({ do: "press", id: "wnd[0]/tbar[1]/btn[19]" }, zList(text)).risk]).toEqual([text, "navigate"]);
  });
  test("SAP GUI and DIAG: Add Up on a Z report's ALV list stays a write; Add Up Values runs", () => {
    const s = sapList("ZSALES");
    s.windows[0]!.controls[2] = btn("wnd[0]/tbar[1]/btn[19]", "Add Up   (Shift+F7)");
    expect(guiRisk(s, { do: "press", id: "wnd[0]/tbar[1]/btn[19]" })).toBe("commit");
    expect(guiRisk(sapList("ZSALES"), { do: "press", id: "wnd[0]/tbar[1]/btn[19]" })).toBe("navigate");
    const d = diagList("ZSALES");
    d.windows[0]!.toolbar[1] = { ...d.windows[0]!.toolbar[1]!, text: "Add Up", tooltip: "Add Up (Shift+F7)" };
    expect(assessDiag(d, normalizeAction({ do: "key", key: 19 })).risk).toBe("commit");
  });
  test("ALV's own words off ALV's own programs stay a write, on every surface", () => {
    expect(guiRisk(sapList("ZSALES", "ZPROG"), { do: "press", id: "wnd[0]/tbar[1]/btn[19]" })).toBe("commit");
    expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[19]" }, mb51("ZSALES", "ZPROG")).risk).toBe("commit");
    expect(assessDiag(diagList("ZSALES", "ZPROG"), normalizeAction({ do: "key", key: 19 })).risk).toBe("commit");
  });
  test("DIAG: ALV's totals on a modal window are not the list's", () => {
    const d = diagList();
    d.windows[0]!.modal = true;
    expect(assessDiag(d, normalizeAction({ do: "key", key: 19 })).risk).toBe("commit");
  });
  test("DIAG: only keys of the application toolbar count, not a function key alone", () => {
    const d = diagList();
    const w = d.windows[0]!;
    w.keys = w.toolbar.filter((k) => k.vkey === 19);
    w.toolbar = w.toolbar.filter((k) => k.vkey !== 19);
    expect(assessDiag(d, normalizeAction({ do: "key", key: 19 })).risk).toBe("commit");
  });
});

describe("DIAG: a refusal with a popup open says to close it first", () => {
  test("key 11 on a modal window over the list", () => {
    const s = diagList();
    const popup = {
      index: 1, modal: true, title: "Change Layout", program: "SAPLSLVC_DIALOG", dynpro: "0501", guiStatus: "STDPOPUP", guiStatusProgram: "SAPLSLVC_DIALOG", size: { rows: 20, cols: 80 }, menus: [],
      toolbar: [], keys: [{ vkey: 0, key: "Enter", text: "Adopt", tooltip: "Adopt (Enter)", icon: "", enabled: true }, { vkey: 11, key: "Ctrl+S", text: "Save Layout", tooltip: "Save Layout (Ctrl+S)", icon: "", enabled: true }], tabstrips: [], tables: [], controls: [], containers: [], elements: [],
    } as unknown as DiagWindow;
    const d = { ...s, windows: [...s.windows, popup] } as DiagScreen;
    const action = normalizeAction({ do: "key", key: 11 });
    const a = assessDiag(d, action);
    expect(a).toMatchObject({ risk: "commit", popup: "Change Layout" });
    for (const again of [false, true]) {
      const v = decide(off, action, a, again);
      const text = v.run ? "" : v.refused;
      expect(text).toContain('close the popup "Change Layout" first (Cancel/Escape)');
      expect(text).not.toContain("/n");
    }
  });
});

// ---- the popup that chooses a selection option (benchmark gate, P4) --------------------------------------------------

// Over-refusals with writes off found by the benchmark gate (2026-12-07, P4): the popup that chooses a selection option
// ("Define Selection Options", F2 on a field; in ALV's filter values too) refused its "Copy (Enter)" and Enter: its
// Enter puts the option into the field, nothing else. Synthetic screens only.

describe("the popup that chooses a selection option (benchmark gate of 2026-12-07, P4)", () => {
  // btn here takes the text, then the tooltip (guard-screens' btn), unlike this file's own btn (tooltip, then text).
  const { btn, guiRuns, rateGui: gui, rateWeb: web, webRuns } = guardScreens;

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
    // The filter values' own popup: its field carries the column's name, which may name a write.
    test("the filter values run whatever the filtered column is called or holds; a field that asks to write does not", () => {
      const values = FILTER_STACK.slice(0, FILTER_STACK.indexOf("\nWINDOW wnd[3]"));
      const execute = [{ do: "press", id: "wnd[2]/tbar[0]/btn[0]" }, { do: "key", key: 0 }];
      for (const field of ['Payment block = ""', 'Billing block = ""', 'Reverse Clearing = ""', 'Deletion flag = "X"', 'Text = "Release"'])
        for (const a of execute) expect([field, webRuns(values.replace('Reason for Rejection = ""', field), a)]).toEqual([field, true]);
      for (const a of execute) expect(web(values.replace('Reason for Rejection = ""', 'Delete the selected items? = ""'), a).risk).toBe("commit");
      expect(web(values.replace("Determine Values for Filter Criteria", "Post Document"), execute[0]!).risk).toBe("commit");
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
});

// ---- Enter of a popup that searches or displays (field test) ---------------------------------------------------------

// Field test of 2026-12-14 (SAP-107), reads still refused under SAP_WRITE=off, each the run's only way forward:
// "Execute (Enter)" on a selection screen in a popup, the Repository Info System's "Find" popup (SE11, SE24, SE80 F4
// when the personal value list is empty): Enter there runs the search, as F8 runs a report; a popup whose switches say
// it updates still refuses it (updateRun). Enter's own names ("Copy (Enter)", "Übernehmen") on a popup whose title says
// it displays: SE09's "Display..." (Display Individually) takes the request to display. Still refused: the same names
// elsewhere (SE38's "Copy Program", a title that acts or changes, a language not covered).

describe("Enter of a popup that searches or displays (field test of 2026-12-14)", () => {
  // btn here takes the text, then the tooltip (guard-screens' btn), unlike this file's own btn (tooltip, then text).
  const { btn, com, field, web, win, RUNS, REFUSED } = guardScreens;

  describe("Execute (Enter) on a selection screen in a popup: the Repository Info System's Find", () => {
    const LANGS = [
      { lang: "EN", title: "Repository Info System: Find Tables", execute: "Execute", enter: "Enter", multi: "Multiple selection" },
      { lang: "DE", title: "Infosystem: Tabellen suchen", execute: "Ausführen", enter: "Enter", multi: "Mehrfachselektion" },
      { lang: "FR", title: "Système d'information du référentiel : rechercher tables", execute: "Exécuter", enter: "Entrée", multi: "Sélection multiple" },
      { lang: "ES", title: "Sistema info repository: buscar tablas", execute: "Ejecutar", enter: "Intro", multi: "Selección múltiple" },
    ];

    function risWeb(l: (typeof LANGS)[number], opts: { selection?: boolean; enterText?: string; extra?: string[] } = {}): string[] {
      const sel = opts.selection ?? true;
      return [
        "TRANSACTION SE11  PROGRAM SAPLSD_ENTRY  SCREEN 1000  SYSTEM ABA (800) host",
        'WINDOW wnd[0]  "ABAP Dictionary: Initial Screen"',
        "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
        `WINDOW wnd[1]  "${l.title}"`,
        `wnd[1]/usr/txt${sel ? "KEY1-LOW" : "TABNAME"}  field  Table Name = "T000"  (edit)`,
        ...(sel ? [`wnd[1]/usr/btn%_KEY1_%_APP_%-VALU_PUSH  button  ${l.multi}`] : []),
        'wnd[1]/usr/txtLOOPC  field  Maximum No. of Hits = "200"  (edit)',
        ...(opts.extra ?? []),
        `wnd[1]/tbar[0]/btn[0]  button  ${opts.enterText ?? `${l.execute} (${l.enter})`}`,
        "wnd[1]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
        "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
      ];
    }

    function risCom(l: (typeof LANGS)[number]): Screen {
      return {
        transaction: "SE11",
        program: "SAPLSD_ENTRY",
        screen: "1000",
        language: l.lang,
        activeWindow: "wnd[1]",
        windows: [
          win("wnd[0]", "ABAP Dictionary: Initial Screen", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")]),
          win("wnd[1]", l.title, [
            field("wnd[1]/usr/txtKEY1-LOW", "T000"),
            btn("wnd[1]/usr/btn%_KEY1_%_APP_%-VALU_PUSH", "", l.multi),
            btn("wnd[1]/tbar[0]/btn[0]", "", `${l.execute}   (${l.enter})`),
            btn("wnd[1]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)"),
            btn("wnd[1]/tbar[0]/btn[12]", "", "Cancel   (F12)"),
          ]),
        ],
      };
    }
    test("Web GUI: the button and the key Enter run with writes off, in every covered language", () => {
      for (const l of LANGS) {
        expect([l.lang, ...web(risWeb(l), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, l.lang)]).toEqual([l.lang, ...RUNS]);
        expect([l.lang, ...web(risWeb(l), { do: "key", key: "Enter" }, l.lang)]).toEqual([l.lang, ...RUNS]);
      }
    });
    test("SAP GUI: the same, as before", () => {
      for (const l of LANGS) {
        expect([l.lang, ...com(risCom(l), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })]).toEqual([l.lang, ...RUNS]);
        expect([l.lang, ...com(risCom(l), { do: "key", key: 0 })]).toEqual([l.lang, ...RUNS]);
      }
    });
    test("Web GUI: stays refused on a popup that is no selection screen, with another word, and where the selection updates", () => {
      const en = LANGS[0]!;
      const press = { do: "press", id: "wnd[1]/tbar[0]/btn[0]" } as const;
      expect(web(risWeb(en, { selection: false }), press)).toEqual(REFUSED);
      for (const enterText of ["Execute and Print (Enter)", "Execute Transport (Enter)", "Process (Enter)", "Start (Enter)", "Delete (Enter)"])
        expect([enterText, ...web(risWeb(en, { enterText }), press)]).toEqual([enterText, ...REFUSED]);
      // A test-run switch not ticked, or an update run chosen, in the popup's selection: Execute updates.
      expect(web(risWeb(en, { extra: ["wnd[1]/usr/chkP_TEST  checkbox  [ ] Test Run"] }), press)).toEqual(REFUSED);
      expect(web(risWeb(en, { extra: ["wnd[1]/usr/radP_UPDATE  radio  [x] Update Run"] }), press)).toEqual(REFUSED);
      expect(web(risWeb(en, { extra: ["wnd[1]/usr/chkP_TEST  checkbox  [x] Test Run"] }), press)).toEqual(RUNS);
    });
  });

  describe("Enter's own names on a popup whose title says it displays: SE09's Display...", () => {
    const DISPLAY = [
      { lang: "EN", title: "Display...", copy: "Copy", enter: "Enter" },
      { lang: "DE", title: "Anzeigen...", copy: "Übernehmen", enter: "Enter" },
      { lang: "FR", title: "Afficher...", copy: "Copier", enter: "Entrée" },
      { lang: "ES", title: "Visualizar...", copy: "Copiar", enter: "Intro" },
    ];

    function se09Web(title: string, enterText: string): string[] {
      return [
        "TRANSACTION SE09  PROGRAM RDDM0001  SCREEN 100  SYSTEM ABA (800) host",
        'WINDOW wnd[0]  "Transport Organizer"',
        "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
        "wnd[0]/tbar[1]/btn[5]  button  Display Individually (F5)",
        `WINDOW wnd[1]  "${title}"`,
        'wnd[1]/usr/ctxtGV_1200_TRKORR  field  Request/Task = "ABAK900018"  (edit)  (f4)',
        `wnd[1]/tbar[0]/btn[0]  button  ${enterText}`,
        "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
      ];
    }
    function se09Com(lang: string, title: string, enterTip: string, tcode = "SE09", main = "Transport Organizer"): Screen {
      return {
        transaction: tcode,
        program: "RDDM0001",
        screen: "1200",
        language: lang,
        activeWindow: "wnd[1]",
        windows: [
          win("wnd[0]", main, [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), btn("wnd[0]/tbar[1]/btn[5]", "", "Display Individually   (F5)")]),
          win("wnd[1]", title, [field("wnd[1]/usr/ctxtGV_1200_TRKORR", "ABAK900018"), btn("wnd[1]/tbar[0]/btn[0]", "", enterTip), btn("wnd[1]/tbar[0]/btn[12]", "", "Cancel   (F12)")]),
        ],
      };
    }
    test("Copy (Enter) and its key run with writes off on SAP GUI and Web GUI, in every covered language", () => {
      for (const d of DISPLAY) {
        const label = `${d.copy} (${d.enter})`;
        expect([d.lang, ...web(se09Web(d.title, label), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, d.lang)]).toEqual([d.lang, ...RUNS]);
        expect([d.lang, ...web(se09Web(d.title, label), { do: "key", key: "Enter" }, d.lang)]).toEqual([d.lang, ...RUNS]);
        const s = se09Com(d.lang, d.title, `${d.copy}   (${d.enter})`);
        expect([d.lang, ...com(s, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })]).toEqual([d.lang, ...RUNS]);
        expect([d.lang, ...com(s, { do: "key", key: 0 })]).toEqual([d.lang, ...RUNS]);
      }
    });
    test("elsewhere Copy (Enter) still copies: SE38's Copy Program, a title that acts or changes, a language not covered", () => {
      for (const title of ["Copy Program", "Display and Copy Request", "Change...", "Create Request", "Transport Organizer"]) {
        expect([title, ...web(se09Web(title, "Copy (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })]).toEqual([title, ...REFUSED]);
        expect([title, ...com(se09Com("EN", title, "Copy   (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })]).toEqual([title, ...REFUSED]);
      }
      expect(web(se09Web("Display...", "Copy (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, "IT")).toEqual(REFUSED);
      expect(com(se09Com("IT", "Display...", "Copy   (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toEqual(REFUSED);
      // A word that acts besides Enter's names, on the display popup.
      expect(web(se09Web("Display...", "Copy and Release (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toEqual(REFUSED);
      expect(com(se09Com("EN", "Display...", "Release   (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toEqual(REFUSED);
    });
  });
});

// ---- SE91's Translate popup (GitHub #138) ---------------------------------------------------------------------------

// SE91 > Goto > Translation (GitHub #138): the Workbench's popup "Target language for translation" (fields RSETX-*)
// opens the translation editor with "Translate (Enter)", and the editor is a classic list whose target line is an
// input field (txt[0,4]). With SAP_WRITE=off the editor opens and its field takes input; Save stays a write.
// "Translate" is no safe word elsewhere: AW01N's "Translate currency amounts" and consolidation's currency
// translation are other functions. Synthetic screens only.

describe("SE91's Translate popup opens the translation editor (GitHub #138)", () => {
  const MESSAGES = lines(
    "TRANSACTION SE91  PROGRAM SAPLWBMESSAGES  SCREEN 101  SYSTEM XYZ (100) host",
    'WINDOW wnd[0]  "Display Messages"',
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
  );
  const popup = (enter = "Translate (Enter)", field = "wnd[1]/usr/ctxtRSETX-TARG_LANGU", title = "Target language for translation", below = MESSAGES) =>
    lines(
      below,
      `WINDOW wnd[1]  "${title}"`,
      'wnd[1]/usr/ctxtRSETX-MASTERLANG  field  Original language = "DE"  (edit)  (f4)',
      'wnd[1]/usr/txtRSETX-LANG_TEXT  field  Name of Language = "German"  (read-only)',
      `${field}  field  Target language = "FR"  (edit)  (f4)`,
      `wnd[1]/tbar[0]/btn[0]  button  ${enter}`,
      "wnd[1]/tbar[0]/btn[5]  button  Translate (F5)",
      "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
    );
  /** SE63's editor: a classic list whose target line is an input field. */
  const EDITOR = lines(
    "TRANSACTION SE91  PROGRAM SAPMSSY0  SCREEN 120  SYSTEM XYZ (100) host",
    'WINDOW wnd[0]  "MESS (BC) deDE -> frFR: ZZ 001"',
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
    "wnd[0]/tbar[0]/btn[0]  button  Refresh (Enter)",
    "wnd[0]/tbar[1]/btn[26]  button  Delete Target Text (Ctrl+F2)",
    "wnd[0]/tbar[1]/btn[20]  button  Copy Source Text (Shift+F8)",
    "wnd[0]/usr  list  all rows shown",
    "wnd[0]/usr/lbl[0,3]  label  Ein Beispieltext",
    'wnd[0]/usr/txt[0,4]  field   = "Un exemple"  (edit)',
  );

  const enter = { do: "press", id: "wnd[1]/tbar[0]/btn[0]" } as const;

  describe("Web GUI: SE91's Translate opens the editor with writes off", () => {
    test("Translate (Enter), by its button and by Enter, runs", () => {
      expect(runs(enter, popup())).toBe(true);
      expect(runs({ do: "key", key: 0 }, popup())).toBe(true);
      expect(runs({ do: "key", key: "Enter" }, popup())).toBe(true);
      expect(web(enter, popup()).reason).toContain("opens the translation editor");
      // German logon: "Übersetzen (Enter)".
      expect(decide(off, normalizeAction(enter), web(enter, popup("Übersetzen (Enter)"), "DE")).run).toBe(true);
    });
    test("the same words elsewhere are still refused", () => {
      // A popup without the Workbench's target language field: a currency translation, say.
      expect(runs(enter, popup("Translate (Enter)", "wnd[1]/usr/ctxtRWCUR-TARGET_CURR", "Translate currency amounts"))).toBe(false);
      // A button of the popup that is not Enter, though it says Translate.
      expect(runs({ do: "press", id: "wnd[1]/tbar[0]/btn[5]" }, popup())).toBe(false);
      // A button labelled "(Enter)" that is not Enter's (btn[5], a body button), and Enter labelled with another key.
      expect(runs({ do: "press", id: "wnd[1]/tbar[0]/btn[5]" }, popup().replace("Translate (F5)", "Translate (Enter)"))).toBe(false);
      expect(runs({ do: "press", id: "wnd[1]/usr/btnGO" }, lines(popup(), "wnd[1]/usr/btnGO  button  Translate (Enter)"))).toBe(false);
      expect(runs(enter, popup("Translate (F8)"))).toBe(false);
      // The field deeper in a subscreen of some other program: not the Workbench's popup.
      expect(runs(enter, popup("Translate (Enter)", "wnd[1]/usr/subS:ZPROG:0100/ctxtRSETX-TARG_LANGU"))).toBe(false);
      // Enter whose words say more than Translate.
      expect(runs(enter, popup("Translate and Save (Enter)"))).toBe(false);
      expect(runs(enter, popup("Translate and Release (Enter)"))).toBe(false);
      // The popup not on top: another popup over it.
      const covered = lines(popup(), 'WINDOW wnd[2]  "Information"', "wnd[2]/usr/txtMSG  label  Something", "wnd[2]/tbar[0]/btn[0]  button  Translate (Enter)");
      expect(runs(enter, covered)).toBe(false);
      // On the main window, "Translate (Enter)" is no Workbench popup.
      expect(runs({ do: "press", id: "wnd[0]/tbar[0]/btn[0]" }, lines(MESSAGES, "wnd[0]/usr/ctxtRSETX-TARG_LANGU  field  Target language = \"FR\"  (edit)", "wnd[0]/tbar[0]/btn[0]  button  Translate (Enter)"))).toBe(false);
    });
    test("in the editor: the list's input field takes set; Save and the editing functions stay writes, Enter as before", () => {
      expect(runs({ do: "set", id: "wnd[0]/usr/txt[0,4]", value: "Test" }, EDITOR)).toBe(true);
      expect(runs({ do: "set", id: "txt[0,4]", value: "Test" }, EDITOR)).toBe(true);
      expect(web({ do: "press", id: "wnd[0]/tbar[0]/btn[11]" }, EDITOR).risk).toBe("commit");
      expect(web({ do: "key", key: 11 }, EDITOR).risk).toBe("commit");
      expect(runs({ do: "press", id: "wnd[0]/tbar[1]/btn[26]" }, EDITOR)).toBe(false);
      expect(runs({ do: "press", id: "wnd[0]/tbar[1]/btn[20]" }, EDITOR)).toBe(false);
      expect(runs({ do: "key", key: 0 }, EDITOR)).toBe(true);
      expect(runs({ do: "press", id: "wnd[0]/tbar[0]/btn[3]" }, EDITOR)).toBe(true);
    });
  });

  // ---- SAP GUI for Windows: Enter there is decided by its key unless its words act (unchanged) ----------------

  const field = (id: string, text: string): Control => ({ id, type: "GuiCTextField", name: id.slice(id.lastIndexOf("/") + 4), text, tip: "", changeable: true });
  function sapPopup(enterTip: string): Screen {
    const main: Control[] = [{ id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Display Messages", tip: "", changeable: false }, btn("wnd[0]/tbar[0]/btn[11]", "Save   (Ctrl+S)")];
    const pop: Control[] = [
      { id: "wnd[1]", type: "GuiModalWindow", name: "wnd[1]", text: "Target language for translation", tip: "", changeable: false },
      field("wnd[1]/usr/ctxtRSETX-TARG_LANGU", "FR"),
      btn("wnd[1]/tbar[0]/btn[0]", enterTip),
      btn("wnd[1]/tbar[0]/btn[12]", "Cancel   (F12)"),
    ];
    return {
      transaction: "SE91",
      program: "SAPLWBMESSAGES",
      screen: "0101",
      language: "EN",
      activeWindow: "wnd[1]",
      windows: [
        { id: "wnd[0]", title: "Display Messages", controls: main },
        { id: "wnd[1]", title: "Target language for translation", controls: pop },
      ],
    };
  }

  describe("SAP GUI: the same popup", () => {
    test("Translate (Enter) navigates, by its button and by Enter; with words that save it is a write", () => {
      expect(gui(sapPopup("Translate   (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }).risk).toBe("navigate");
      expect(gui(sapPopup("Translate   (Enter)"), { do: "key", key: 0 }).risk).toBe("navigate");
      expect(gui(sapPopup("Translate and Save   (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }).risk).toBe("commit");
    });
  });
});
