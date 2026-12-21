/**
 * Field test rerun 2026-12-13, F9 residue: reads still refused under SAP_WRITE=off, each decided on its own. Synthetic
 * screens only.
 *
 * Now run (a read in every language the guard reads, everywhere the label or the button appears):
 * - MIGO's "Execute" (SAPLMIGO MIGO_OK_GO): takes the reference document into the screen, as Enter does; Post is its own button.
 * - ST22's "Start", "Today", "Yesterday" (RSSHOWRABAX): list runtime errors.
 * - "Worklist" (STMS) and "Saved Lists" (SQVI), as whole labels: they open a list of records.
 * - The App Finder's "Catalog" (its fixed id): switches the App Finder's view.
 * - An entry of a Fiori select dialog whose only commit word was its footer's "Cancel" ("Select Tag", "Select System").
 *
 * Still refused (each may write, or what it does cannot be told from what the server reads):
 * - "Connection Test" (SM59): for a TCP/IP destination it starts the registered program on the server or the front end,
 *   for HTTP it sends a request to the target, for ABAP it logs on there.
 * - SQVI's "Execute": a QuickView is generated into a program before it runs.
 * - POWL's "Apply" (MDG inbox, Web Dynpro): the changed quick criteria are kept in the user's query.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { selectButton } from "../../src/core/words.js";
import type { DiagScreen, DiagWindow } from "../../src/diag/index.js";
import { assessControl } from "../../src/fiori/risk.js";
import type { ControlFacts } from "../../src/fiori/ui5.js";
import { assessDiag, resolveTarget } from "../../src/sapgui-diag/index.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control, Screen } from "../../src/sapgui/facts.js";
import { resolve } from "../../src/sapgui/resolve.js";
import type { WdaControl, WdaPage, WdaWindow } from "../../src/webdynpro/page.js";
import { assessPress } from "../../src/webdynpro/risk.js";
import { assessAction as webAssess } from "../../src/webgui/assess.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const btn = (id: string, text: string, tip = ""): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip, changeable: true });

/** A button in the body of the main window of `program`, as SAP GUI (COM), Web GUI and DIAG rate a press on it. */
function ratings(program: string, tcode: string, path: string, name: string, text: string): [string, Assessment][] {
  const id = `wnd[0]/usr/${path}btn${name}`;
  const s: Screen = {
    transaction: tcode,
    program,
    screen: "0001",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [{ id: "wnd[0]", title: "Screen", controls: [btn("wnd[0]/tbar[0]/btn[0]", "", "Enter   (Enter)"), btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), btn(id, text)] }],
  };
  const a = normalizeAction({ do: "press", id });
  const view = [`TRANSACTION ${tcode}  PROGRAM ${program}  SCREEN 1  SYSTEM XYZ (100) host`, 'WINDOW wnd[0]  "Screen"', "wnd[0]/tbar[0]/okcd  command-field", "wnd[0]/tbar[0]/btn[3]  button  Back (F3)", `${id}  button  ${text}`].join("\n");
  const d = {
    mode: 0,
    step: 1,
    session: { language: "E", tcode },
    windows: [
      {
        index: 0, modal: false, title: "Screen", program, dynpro: "0001", guiStatus: "", guiStatusProgram: "", size: { rows: 17, cols: 124 }, menus: [], toolbar: [], keys: [], tabstrips: [], tables: [], controls: [], containers: [],
        elements: [{ kind: "button", name, text, fcode: "ZX", row: 1, col: 1, width: 20, input: true, hidden: false, path: [], etype: 115 }],
      } as unknown as DiagWindow,
    ],
  } as DiagScreen;
  const dpress = normalizeAction({ do: "press", id: "{ZX}" });
  return [
    ["com", assess(s, a, resolve(s, a.id ?? ""))],
    ["web", webAssess(a, view, [], { language: "EN" })],
    ["diag", assessDiag(d, dpress, resolveTarget(d, dpress))],
  ];
}
const press = normalizeAction({ do: "press", id: "wnd[0]/usr/btnX" });
const runs = (r: Assessment) => decide(off, press, r).run;
const MIGO_PATH = "ssubSUB_MAIN_CARRIER:SAPLMIGO:0003/subSUB_FIRSTLINE:SAPLMIGO:0010/subSUB_FIRSTLINE_REFDOC:SAPLMIGO:2000/";

describe("SAP's own buttons that load or select what is shown (SELECT_BUTTONS)", () => {
  test("MIGO's Execute, in every covered language, runs with writes off on every surface", () => {
    for (const text of ["Execute", "Ausführen", "Exécuter", "Ejecutar", ""])
      for (const [surface, r] of ratings("SAPLMIGO", "MIGO", MIGO_PATH, "MIGO_OK_GO", text)) expect([text, surface, r.risk, runs(r)]).toEqual([text, surface, "navigate", true]);
  });
  test("ST22's Start, Today and Yesterday run with writes off on every surface", () => {
    for (const [name, text] of [["STARTSEL", "Start"], ["STARTSEL", "Starten"], ["TODAY", "Today"], ["YESTERD", "Yesterday"], ["TODAY", "Heute"]] as const)
      for (const [surface, r] of ratings("RSSHOWRABAX", "ST22", "", name, text)) expect([name, text, surface, r.risk, runs(r)]).toEqual([name, text, surface, "navigate", true]);
  });
  test("the same names in another program, other buttons of MIGO and ST22, and a text that writes or acts stay refused", () => {
    const refused: [string, string, string, string, string][] = [
      ["ZMIGO", "ZMIG", MIGO_PATH, "MIGO_OK_GO", "Execute"],
      ["SAPLMIGO", "MIGO", "", "OK_POST", "Post"],
      ["SAPLMIGO", "MIGO", MIGO_PATH, "MIGO_OK_GO", "Post"],
      ["SAPLMIGO", "MIGO", MIGO_PATH, "MIGO_OK_GO", "Execute and Print"],
      ["SAPLMIGO", "MIGO", MIGO_PATH, "MIGO_OK_EXECUTE", "Execute"],
      ["ZREPORT", "ZR01", "", "STARTSEL", "Start"],
      ["RSSHOWRABAX", "ST22", "", "DELETE", "Start"],
      ["RSSHOWRABAX", "ST22", "", "STARTSEL", "Delete"],
      ["RSSHOWRABAX", "ST22", "", "STARTSEL", "Start Background Job"],
    ];
    for (const [program, tcode, path, name, text] of refused)
      for (const [surface, r] of ratings(program, tcode, path, name, text)) expect([program, name, text, surface, r.risk, runs(r)]).toEqual([program, name, text, surface, "commit", false]);
  });
  test("selectButton: by program and SAP name, its text read for commit and act words", () => {
    expect(selectButton("SAPLMIGO", "MIGO_OK_GO", "Execute")).toBe(true);
    expect(selectButton("saplmigo ", "MIGO_OK_GO", "Ausführen")).toBe(true);
    expect(selectButton(undefined, "MIGO_OK_GO", "Execute")).toBe(false);
    expect(selectButton("SAPLMIGO", "MIGO_OK_GO", "Execute", "Post Goods Receipt")).toBe(false);
    expect(selectButton("SAPLMIGO", "MIGO_OK_GO", "Copy")).toBe(false);
  });
});

describe("labels that open a list of records, as the whole label", () => {
  const ON = (text: string) => ratings("ZPROG", "ZT01", "", "X", text);
  test("Worklist and Saved Lists run with writes off on every surface, in every covered language", () => {
    for (const text of ["Worklist", "Work list", "Saved Lists", "Saved lists...", "Arbeitsvorrat", "Gesicherte Listen", "Liste de travail", "Listes sauvegardées", "Lista de trabajo", "Listas grabadas"])
      for (const [surface, r] of ON(text)) expect([text, surface, r.risk, runs(r)]).toEqual([text, surface, "navigate", true]);
  });
  test("with its key, as SAP GUI and Web GUI give a toolbar button's text, Worklist runs too", () => {
    for (const [surface, r] of ON("Worklist   (F6)").filter(([s]) => s !== "diag")) expect([surface, r.risk, runs(r)]).toEqual([surface, "navigate", true]);
    // SQVI's toolbar button on SAP GUI: its text and its tooltip, each judged.
    const id = "wnd[0]/tbar[1]/btn[16]";
    const s: Screen = { transaction: "SQVI", program: "SAPMS38R", screen: "3050", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "QuickViewer: Initial Screen", controls: [btn(id, "Saved Lists", "Saved lists...   (Shift+F4)")] }] };
    const a = normalizeAction({ do: "press", id });
    expect(runs(assess(s, a, resolve(s, id)))).toBe(true);
  });
  test("with any other word beside them, or a label that saves, they stay refused", () => {
    for (const text of ["Generate Worklist", "Process Worklist", "Worklist Release", "Delete Saved Lists", "Save List", "Saved Lists and Settle", "Send Worklist", "Arbeitsvorrat abarbeiten", "Worklist (Ctrl+S)"])
      for (const [surface, r] of ON(text)) expect([text, surface, r.risk, runs(r)]).toEqual([text, surface, "commit", false]);
  });
  test("decided to stay refused: SM59's Connection Test, a plain Execute or Start button, SQVI's Execute", () => {
    for (const text of ["Connection Test   (Ctrl+F3)", "Connection Test", "Test Connection", "Execute", "Start"])
      for (const [surface, r] of ON(text)) expect([text, surface, r.risk, runs(r)]).toEqual([text, surface, "commit", false]);
    for (const [surface, r] of ratings("SAPMS38R", "SQVI", "", "P1", "Execute")) expect([surface, r.risk, runs(r)]).toEqual([surface, "commit", false]);
  });
});

const EN = { language: "EN" };
const fioriRuns = (f: ControlFacts) => decide(off, normalizeAction({ do: "press", id: f.id } as Action), assessControl(f, EN)).run;

describe("Fiori: the App Finder's Catalog, and entries of a select dialog with a Cancel in its footer", () => {
  test("the App Finder's Catalog, User Menu and SAP Menu run with writes off", () => {
    for (const id of ["catalog-button", "userMenu-button", "sapMenu-button"]) {
      const f: ControlFacts = { type: "sap.m.Button", id, text: id === "catalog-button" ? "Catalog" : id === "userMenu-button" ? "User Menu" : "SAP Menu", buttonType: "Default" };
      expect([id, assessControl(f, EN).risk, fioriRuns(f)]).toEqual([id, "navigate", true]);
    }
  });
  test("an app's own button with a like id, or another text on it, is not the App Finder's", () => {
    for (const id of ["application-Z-display-component---main--catalog-button", "my-catalog-button", "catalog-button2"]) {
      const f: ControlFacts = { type: "sap.m.Button", id, text: "Catalog", buttonType: "Default" };
      expect([id, assessControl(f, EN).risk]).toEqual([id, "commit"]);
    }
    for (const id of ["catalog-button", "userMenu-button", "sapMenu-button"])
      for (const text of ["Delete Catalog", "Remove from Catalog", "Save User Menu", "Delete SAP Menu", "Katalog löschen", "Assign", ""]) {
        const f: ControlFacts = { type: "sap.m.Button", id, text, buttonType: "Default" };
        expect([id, text, assessControl(f, EN).risk, fioriRuns(f)]).toEqual([id, text, "commit", false]);
      }
  });
  test("the App Finder's labels in German, French and Spanish run with writes off", () => {
    for (const [id, text] of [["catalog-button", "Katalog"], ["userMenu-button", "Benutzermenü"], ["sapMenu-button", "Menu SAP"], ["catalog-button", "Catálogo"]] as const) {
      const f: ControlFacts = { type: "sap.m.Button", id, text, buttonType: "Default" };
      expect([id, text, assessControl(f, EN).risk, fioriRuns(f)]).toEqual([id, text, "navigate", true]);
    }
  });

  const entry = (title: string, text: string, buttons: string[] | undefined, confirms?: string[]): ControlFacts => ({
    type: "sap.m.StandardListItem",
    id: "__clone54",
    text: "Labor Demand Planning",
    dialog: { type: "sap.m.Dialog", kind: "sap.m.SelectDialog", title, text, ...(buttons ? { buttons } : {}), ...(confirms ? { confirms } : {}) },
  });
  test("an entry of Select Tag or Select System runs: the footer's Cancel cancels no document", () => {
    for (const f of [
      entry("Select Tag", "Select Tag Search AP AVC BUDGET Key Figures Labor Demand Planning Net Working Capital Cancel", ["Cancel"]),
      entry("Select System", "Select System Search S4H LOCAL FIORI_MENU FIORI_MENU Cancel", ["Cancel"], ["systemConfirmHandler"]),
      entry("Werte auswählen", "Werte auswählen Suchen A B Abbrechen", ["Abbrechen"]),
      entry("Select Tag", "Select Tag Search AP … Net Working Capital Close", ["Close"]),
    ])
      expect([f.dialog?.title, assessControl(f, EN).risk, fioriRuns(f)]).toEqual([f.dialog?.title, "navigate", true]);
  });
  test("a select dialog named for a write, a commit word among its entries, a confirm renamed for a write or one not read: still a write", () => {
    for (const f of [
      entry("Assign Processor", "Assign Processor Search A B Cancel", ["Cancel"]),
      entry("Select Document", "Select Document Search Cancel Billing Document 90000001 Cancel", ["Cancel"]),
      entry("Select Tag", "Select Tag Search A B Assign Cancel", ["Assign", "Cancel"]),
      entry("Select Tag", "Select Tag Search A B Cancel", undefined),
      entry("Select Tag", "Select Tag Search A B Cancel", ["Cancel"], ["onReleaseConfirm"]),
    ])
      expect([f.dialog?.title, f.dialog?.text, assessControl(f, EN).risk]).toEqual([f.dialog?.title, f.dialog?.text, "commit"]);
  });
});

describe("Web Dynpro: POWL's Apply stays refused", () => {
  test("Apply of the quick criteria keeps them in the user's query: a write", () => {
    const c = { kind: "button", sid: "powl_ui_comp.ibo_wda_inbox.powl:master_content.apply_button", label: "Apply", states: [] } as unknown as WdaControl;
    const win = { name: "main", title: "Lean Workflow Inbox Application", controls: [c] } as unknown as WdaWindow;
    const page = { windows: [win] } as unknown as WdaPage;
    expect(assessPress(c, win, page, { language: "EN" }).risk).toBe("commit");
  });
});
