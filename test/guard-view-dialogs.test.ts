import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../src/core/action.js";
import { commandFieldRefusal, decide, policyFromEnv } from "../src/core/guard.js";
import type { Action, Assessment, Risk } from "../src/core/types.js";
import type { DiagKey, DiagScreen, DiagWindow } from "../src/diag/index.js";
import { assessDiag } from "../src/sapgui-diag/index.js";
import { assess } from "../src/sapgui/assess.js";
import type { Control, Screen } from "../src/sapgui/facts.js";
import { resolve } from "../src/sapgui/resolve.js";
import { assessAction } from "../src/webgui/assess.js";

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
    // Another report's program: its "Add Up Values" may be anything.
    expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[19]" }, mb51("ZREP", "ZREPORT")).risk).toBe("commit");
    // A document key of a list that is not known to only display (a worklist may create the document).
    expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[43]" }, mb51("VF04")).risk).toBe("commit");
    expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[34]" }, mb51()).risk).toBe("commit");
    expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[44]" }, mb51()).risk).toBe("commit");
  });
});

// ---- the refusal on a popup (regression 2) -------------------------------------------------------

describe("a refusal with a popup open says to close it first, never /n or Back", () => {
  const save = { do: "press", id: "wnd[1]/tbar[0]/btn[11]" } as const;
  test("first and second refusal", () => {
    for (const again of [false, true]) {
      const text = refusal(save, LAYOUT, again);
      expect(text).toContain("close the popup");
      expect(text).toContain("(Cancel/Escape)");
      expect(text).not.toContain("/n");
      expect(text).not.toContain("Back");
      expect(text).not.toContain("okcode");
    }
  });
  test("on a popup the user sees: left for the user; /n only after the popup is closed", () => {
    const first = refusal(save, LAYOUT, false, "tab");
    expect(first).toContain("It is left for the user: they can see this screen. Stay on it");
    expect(first).toContain('release the lock: close the popup "Change Layout: Standard local currency" first (Cancel/Escape), then leave without saving');
    const again = refusal(save, LAYOUT, true, "tab");
    expect(again).toContain("left for the user. Stay on this popup, tell the user what to press, do not retry.");
    expect(again).toContain('close the popup "Change Layout: Standard local currency" first (Cancel/Escape), then /n releases the lock');
  });
  test("a real write is said as one; an unknown step is said as refused", () => {
    expect(refusal(save, LAYOUT)).toContain("Tell the user what you would have saved");
    const unknown = VALUES.replace("button  Check Entries (F7)", "button  Zorbit (F7)");
    const text = refusal({ do: "press", id: "wnd[2]/tbar[0]/btn[7]" }, unknown);
    expect(text).toContain("Tell the user which step was refused");
    expect(text).toContain("close the popup");
    expect(text).not.toContain("/n");
  });
  test("without a popup the lock's release is said; a screen the user sees is left for them", () => {
    const text = refusal({ do: "press", id: "wnd[0]/tbar[1]/btn[44]" }, mb51());
    expect(text).toContain("Tell the user what you would have saved");
    expect(text).toContain('{"do":"okcode","value":"/n"}');
    const seen = refusal({ do: "press", id: "wnd[0]/tbar[1]/btn[44]" }, mb51(), false, "tab");
    expect(seen).toContain("It is left for the user: they can see this screen.");
    expect(seen).toContain('release the lock by leaving without saving: {"do":"okcode","value":"/n"}');
  });
});

// ---- SAP GUI for Windows: the host's facts --------------------------------------------------------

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
    expect(guiRisk(sapList("ZREP", "ZREPORT"), { do: "press", id: "wnd[0]/tbar[1]/btn[19]" })).toBe("commit");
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
    expect(risk(diagList("ZREP", "ZREPORT"), 19)).toBe("commit");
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
    expect(commandFieldRefusal(normalizeAction({ do: "set", id: "okcd", value: "=SAVE" }))).toContain('{"do":"okcode","value":"=SAVE"}');
    expect(commandFieldRefusal(normalizeAction({ do: "focus", id: "okcd" }))).toContain('"/n<transaction>"');
    // Line breaks never make a command.
    expect(normalizeAction({ do: "set", id: "okcd", value: "/nFB50\n/nex" }).do).toBe("set");
  });
});
