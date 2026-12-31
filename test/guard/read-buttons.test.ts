/**
 * Buttons that only read, with writes off: a whole label that only shows or opens a list (SM36's "Own jobs", STMS's
 * "Worklist", SE16N's "Number of Entries", ST22's "Statistics", MD04's "Switch to Individual Lines", SUIM's "List of
 * Users with All Roles"), and SAP's own buttons known by their program and SAP
 * name (MIGO's Execute, ST22's Start, VL06O's selection types, XD02's data views, CJ20N's Open, SQVI's SAP Query, BP's
 * search). Each read is tested both ways: it runs, and the same words with another that writes or acts, another
 * program or another button stays refused. Synthetic screens, built like the ones in the runs' transcripts.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { asJudged, decide } from "../../src/guard/guard.js";
import { safeText } from "../../src/guard/safe-text.js";
import type { Action, Assessment, Risk } from "../../src/core/types.js";
import { actWord, commitWord, searchButton, selectButton } from "../../src/guard/words.js";
import type { DiagScreen, DiagWindow } from "../../src/surfaces/diag/decoder/index.js";
import { assessDiag, resolveTarget } from "../../src/surfaces/diag/index.js";
import { assess, toolbarButton } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen, Transport } from "../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../src/surfaces/sapgui/index.js";
import { resolve } from "../../src/surfaces/sapgui/resolve.js";
import { assessAction, assessAction as webAssess } from "../../src/surfaces/webgui/assess.js";
import { btn, com, field, lines, off, press, REFUSED, RUNS, screen, web, webRated, webScreen, win } from "../helpers/guard-screens.js";

// ---- SAP's own buttons and labels that open a list (F9 residue) ------------------------------------------------------

// Field test rerun of 2026-12-13, F9 residue: reads still refused under SAP_WRITE=off, each decided on its own, in every
// language the guard reads and everywhere the label or the button appears. Now run: MIGO's "Execute" (SAPLMIGO
// MIGO_OK_GO) takes the reference document into the screen, as Enter does (Post is its own button); ST22's "Start",
// "Today", "Yesterday" (RSSHOWRABAX) list runtime errors; "Worklist" (STMS) and "Saved Lists" (SQVI), as whole labels,
// open a list of records. Still refused: SM59's "Connection Test" (for a TCP/IP destination it starts the registered
// program, for HTTP it sends a request, for ABAP it logs on there) and SQVI's "Execute" (a QuickView is generated into
// a program before it runs).

describe("buttons that load what is shown, labels that open a list (field test rerun of 2026-12-13)", () => {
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
    test("the whole labels of the 0.9.0 check (MD04's view switch, SUIM's lists) run on every surface, DIAG too; not with another word", () => {
      for (const text of ["Switch to Individual Lines", "List of Users with All Roles", "List of Users with All Profiles"])
        for (const [surface, r] of ON(text)) expect([text, surface, r.risk, runs(r)]).toEqual([text, surface, "navigate", true]);
      for (const text of ["Switch to Individual Lines and Post", "Settle Individual Lines", "Lock List of Users with All Roles", "List of Users with All Roles to Delete", "List of Users to Unlock"])
        for (const [surface, r] of ON(text)) expect([text, surface, r.risk, runs(r)]).toEqual([text, surface, "commit", false]);
    });
    test("decided to stay refused: SM59's Connection Test, a plain Execute or Start button, SQVI's Execute", () => {
      for (const text of ["Connection Test   (Ctrl+F3)", "Connection Test", "Test Connection", "Execute", "Start"])
        for (const [surface, r] of ON(text)) expect([text, surface, r.risk, runs(r)]).toEqual([text, surface, "commit", false]);
      for (const [surface, r] of ratings("SAPMS38R", "SQVI", "", "P1", "Execute")) expect([surface, r.risk, runs(r)]).toEqual([surface, "commit", false]);
    });
  });
});

// ---- whole labels that only show -------------------------------------------------------------------------------------

// Field test of 2026-12-16 (SAP-154): SE09 "Display request/task" (two nouns joined by "/" after a display verb are one
// object shown); SM36 "Own jobs" (tooltip "A list of all your jobs"), STMS "Transport Routes", SM66 "Active Work
// Processes Only": whole labels. SM59 "Connection Test" stays refused (#179).

describe("labels that only show: SE09, SM36, STMS, SM66", () => {
  const LABELS: [string, string, string, string][] = [
    ["SE09", "RDDM0001", "wnd[0]/usr/btn%_AUTOTEXT028", "Display request/task"],
    ["SM36", "SAPLBTCH", "wnd[0]/tbar[1]/btn[14]", "Own jobs  (A list of all your jobs (Shift+F2))"],
    ["STMS", "SAPLTMSU", "wnd[0]/tbar[1]/btn[19]", "Transport Routes (Shift+F7)"],
    ["SM66", "RSM66", "wnd[0]/tbar[1]/btn[13]", "Active Work Processes Only"],
  ];
  test("Web GUI: each runs, on a screen that offers Save too (SM36 defines a job)", () => {
    for (const [tcode, program, id, text] of LABELS) {
      expect([tcode, ...web(webScreen(tcode, program, tcode, [`${id}  button  ${text}`]), press(id))]).toEqual([tcode, ...RUNS]);
      expect([tcode, ...web(webScreen(tcode, program, tcode, [`${id}  button  ${text}`], true), press(id))]).toEqual([tcode, ...RUNS]);
    }
  });
  test("SAP GUI: each runs, its tooltip read apart", () => {
    const sap: [string, string, string, string][] = [
      ["SE09", "wnd[0]/usr/btn%_AUTOTEXT028", "Display request/task", ""],
      ["SM36", "wnd[0]/tbar[1]/btn[14]", "Own jobs", "A list of all your jobs   (Shift+F2)"],
      ["STMS", "wnd[0]/tbar[1]/btn[19]", "", "Transport Routes   (Shift+F7)"],
      ["SM66", "wnd[0]/tbar[1]/btn[13]", "Active Work Processes Only", ""],
    ];
    for (const [tcode, id, text, tip] of sap) {
      const s = screen({ transaction: tcode, windows: [win("wnd[0]", tcode, [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)"), btn(id, text, tip)])] });
      expect([tcode, ...com(s, press(id))]).toEqual([tcode, ...RUNS]);
    }
  });
  test("still refused: the same words with another that writes, acts or changes", () => {
    for (const text of [
      "Display request/release",
      "Display request/delete",
      "Display request/change",
      "Display request/settle",
      "Display task/settle",
      "Delete own jobs",
      "Own jobs and Release",
      "Job wizard  (Define job using wizard (Ctrl+F1))",
      "Start condition  (Specify start condition (F5))",
      "Connection Test (Ctrl+F3)",
      "Connection Test and Save",
      "Change Transport Routes",
      "Distribute Transport Routes",
      "Process Active Work Processes",
      "Cancel Active Work Processes",
    ]) {
      const id = "wnd[0]/tbar[1]/btn[20]";
      expect([text, ...web(webScreen("SM36", "SAPLBTCH", "Define Background Job", [`${id}  button  ${text}`], true), press(id))]).toEqual([text, ...REFUSED]);
    }
  });
  test("the words: whole labels need no other word; an act word beside one still counts", () => {
    for (const t of ["Display request/task", "Own jobs", "Transport Routes", "Active Work Processes Only"]) expect([t, safeText("EN", t)]).toEqual([t, true]);
    for (const t of ["Active Work Processes Only", "Own jobs", "A list of all your jobs (Shift+F2)", "Active Work Processes Only (Shift+F1)"]) expect([t, actWord(t)]).toEqual([t, undefined]);
    for (const t of ["Process all work processes", "Schedule own jobs", "Jobs", "Release jobs"]) expect([t, actWord(t) !== undefined]).toEqual([t, true]);
  });
});

// Release check of 0.8.0, 2026-12-17 (SAP-203): STMS "Display Import Queue (F8)" shows the queue ("Import Queue" alone
// stays a commit); FB03/FBU3 "Document List (Create Document List/Find Documents)" opens the document list report's
// selection; SM66 "All Work Processes" (the same button as "Active Work Processes Only", pressed once) and ST22
// "Statistics" are whole labels.

describe("STMS: Display Import Queue shows the queue", () => {
  const stms = (text: string): string[] => [
    "TRANSACTION STMS  PROGRAM SAPMSSY0  SCREEN 120  SYSTEM ABA (800)  USER U",
    'WINDOW wnd[0]  "Import Overview: Domain DOMAIN_ABA"',
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
    `wnd[0]/tbar[1]/btn[8]  button  ${text}`,
    "wnd[0]/usr/lbl[2,6]  label  ABA",
    "wnd[0]/usr/lbl[11,6]  label  System ABA",
  ];
  test("Web GUI: it runs (refused on 43062241)", () => {
    expect(web(stms("Display Import Queue (F8)"), press("wnd[0]/tbar[1]/btn[8]"))).toEqual(RUNS);
    expect(commitWord("Display Import Queue")).toBeUndefined();
  });
  test("still refused: an import, or another word that writes beside the queue", () => {
    for (const text of ["Import Queue (F8)", "Import All Requests (F8)", "Import Request", "Display Import Queue and Import", "Delete Import Queue", "Start Import"])
      expect([text, ...web(stms(text), press("wnd[0]/tbar[1]/btn[8]"))]).toEqual([text, ...REFUSED]);
    for (const t of ["Import Queue", "Show and Import Queue", "Import"]) expect([t, commitWord(t)]).toEqual([t, "complete, publish or load"]);
  });
});

describe("FB03/FBU3: Document List opens the document list's selection", () => {
  const fbu3 = (text: string, title = "Display Transaction: Initial Screen", save = false): string[] => [
    "TRANSACTION FBU3  PROGRAM SAPMF05L  SCREEN 110  SYSTEM S4H (300)  USER U",
    `WINDOW wnd[0]  "${title}"`,
    "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
    ...(save ? ["wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)"] : []),
    `wnd[0]/tbar[1]/btn[20]  button  ${text}`,
    "wnd[0]/tbar[1]/btn[9]  button  Accompanying Documents (List Relevant Documents (F9))",
    'wnd[0]/usr/txtRF05L-BVORG  field  Cross-CC Number = ""  (edit)',
  ];
  test("Web GUI: it runs (refused on 43062241)", () => {
    expect(web(fbu3("Document List (Create Document List/Find Documents (Shift+F8))"), press("wnd[0]/tbar[1]/btn[20]"))).toEqual(RUNS);
    expect(web(fbu3("Document List: Create Document List/Find Documents (Shift+F8)"), press("wnd[0]/tbar[1]/btn[20]"))).toEqual(RUNS);
  });
  test("still refused: Create before another noun, another write beside it", () => {
    for (const text of ["Create Document (Shift+F8)", "Create Document List and Post", "Create List", "Create Document List/Delete Documents"])
      expect([text, ...web(fbu3(text), press("wnd[0]/tbar[1]/btn[20]"))]).toEqual([text, ...REFUSED]);
    for (const t of ["Create Document", "Create List", "Create Document List and Post"]) expect([t, commitWord(t) !== undefined]).toEqual([t, true]);
  });
});

describe("SM66 All Work Processes, ST22 Statistics", () => {
  const sm66 = (text: string) =>
    screen({
      transaction: "SM66",
      program: "SAPLSLVC_FULLSCREEN",
      screen: "500",
      windows: [win("wnd[0]", "Work Processes of All AS Instances of System ABA", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), btn("wnd[0]/tbar[1]/btn[8]", "Refresh", "Refresh   (F8)"), btn("wnd[0]/tbar[1]/btn[13]", text, `${text}   (Shift+F1)`)])],
    });
  const st22 = (text: string) =>
    screen({
      transaction: "ST22",
      program: "RSSHOWRABAX",
      screen: "1000",
      windows: [win("wnd[0]", "ABAP Runtime Errors - All Clients", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), btn("wnd[0]/tbar[1]/btn[5]", "Overview", "Overview   (F5)"), btn("wnd[0]/tbar[1]/btn[6]", text, `${text}   (F6)`)])],
    });
  test("SAP GUI: by key and by button (refused on 43062241)", () => {
    expect(com(sm66("All Work Processes"), { do: "key", key: 13 })).toEqual(RUNS);
    expect(com(sm66("All Work Processes"), press("wnd[0]/tbar[1]/btn[13]"))).toEqual(RUNS);
    expect(com(st22("Statistics"), press("wnd[0]/tbar[1]/btn[6]"))).toEqual(RUNS);
    expect(com(st22("Statistics"), { do: "key", key: 6 })).toEqual(RUNS);
  });
  test("Web GUI: the same", () => {
    const view = (tcode: string, title: string, id: string, text: string) => [`TRANSACTION ${tcode}  PROGRAM X  SCREEN 500  SYSTEM ABA (800)  USER U`, `WINDOW wnd[0]  "${title}"`, "wnd[0]/tbar[0]/btn[3]  button  Back (F3)", `${id}  button  ${text}`];
    expect(web(view("SM66", "Work Processes of All AS Instances of System ABA", "wnd[0]/tbar[1]/btn[13]", "All Work Processes (Shift+F1)"), press("wnd[0]/tbar[1]/btn[13]"))).toEqual(RUNS);
    expect(web(view("ST22", "ABAP Runtime Errors - All Clients", "wnd[0]/tbar[1]/btn[6]", "Statistics (F6)"), press("wnd[0]/tbar[1]/btn[6]"))).toEqual(RUNS);
  });
  test("still refused: another word beside them", () => {
    for (const text of ["Delete All Work Processes", "Cancel All Work Processes", "Restart All Work Processes", "All Work Processes and Debugging"]) expect([text, ...com(sm66(text), press("wnd[0]/tbar[1]/btn[13]"))]).toEqual([text, ...REFUSED]);
    for (const text of ["Reset Statistics", "Update Statistics", "Delete Statistics", "Statistics Collection Job"]) expect([text, ...com(st22(text), press("wnd[0]/tbar[1]/btn[6]"))]).toEqual([text, ...REFUSED]);
    for (const t of ["Process all work processes", "Update statistics"]) expect([t, actWord(t) !== undefined || commitWord(t) !== undefined]).toEqual([t, true]);
  });
});

// Release check of 0.9.0, 2026-12-23 (SAP-219), field test: MD04's "Switch to Individual Lines" (the same button as
// "Switch to Period Totals", pressed once: BUTTON_EZ_PS; "Period Totals" ran, the way back was refused) and the list of
// SUIM's users report, whose buttons "Roles" and "Profiles" say in their tooltip what they open ("List of Users with All
// Roles"). Whole labels.

describe("MD04: Switch to Individual Lines switches the list back", () => {
  const ID = "wnd[0]/usr/btnBUTTON_EZ_PS";
  const md04 = (text: string): string[] => [
    "TRANSACTION MD04  PROGRAM SAPMM61R  SCREEN 710  SYSTEM ABA (800)  USER U",
    'WINDOW wnd[0]  "Stock/Requirements List: Period Totals as of 20:27 hrs"',
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[1]/btn[18]  button  Save Settings (Shift+F6)",
    'wnd[0]/usr/ctxtRM61R-MATNR  field  Material = "M-08"  (edit)  (f4)',
    `${ID}  button  ${text}`,
    "wnd[0]/usr/btnICON_CHANGE  button  Change Element",
  ];
  const md04Com = (text: string): Screen =>
    screen({
      transaction: "MD04",
      program: "SAPMM61R",
      screen: "710",
      windows: [win("wnd[0]", "Stock/Requirements List: Period Totals as of 20:27 hrs", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), btn("wnd[0]/tbar[1]/btn[18]", "", "Save Settings   (Shift+F6)"), btn(ID, text), btn("wnd[0]/usr/btnICON_CHANGE", "Change Element")])],
    });
  test("both labels of the button run, on Web GUI and SAP GUI", () => {
    for (const text of ["Switch to Individual Lines", "Switch to Period Totals"]) {
      expect([text, ...web(md04(text), press(ID))]).toEqual([text, ...RUNS]);
      expect([text, ...com(md04Com(text), press(ID))]).toEqual([text, ...RUNS]);
    }
    expect(safeText("EN", "Switch to Individual Lines")).toBe(true);
  });
  test("still refused: its neighbours that change, and the label with another word", () => {
    expect(web(md04("Switch to Individual Lines"), press("wnd[0]/usr/btnICON_CHANGE"))).toEqual(REFUSED);
    expect(com(md04Com("Switch to Individual Lines"), press("wnd[0]/usr/btnICON_CHANGE"))).toEqual(REFUSED);
    expect(web(md04("Switch to Individual Lines"), press("wnd[0]/tbar[1]/btn[18]"))).toEqual(REFUSED);
    for (const text of ["Switch to Individual Lines and Post", "Switch to Individual Lines, Settle", "Settle Individual Lines", "Individual Lines", "Switch to Individual Postings", "Switch to Change Mode", "Convert to Individual Lines"]) {
      expect([text, ...web(md04(text), press(ID))]).toEqual([text, ...REFUSED]);
      expect([text, ...com(md04Com(text), press(ID))]).toEqual([text, ...REFUSED]);
    }
  });
});

describe("SUIM's list of users: Roles and Profiles open a list", () => {
  const LISTS: [string, string, string, string][] = [
    ["wnd[0]/tbar[1]/btn[47]", "Roles", "List of Users with All Roles", "Ctrl+Shift+F11"],
    ["wnd[0]/tbar[1]/btn[48]", "Profiles", "List of Users with All Profiles", "Ctrl+Shift+F12"],
  ];
  /** The ALV list of RSUSR002 ("Users by Complex Selection Criteria"), as the run's view showed it. */
  const suim = (id: string, label: string): string[] => [
    "TRANSACTION S_BCE_68001394  PROGRAM SAPLSLVC_FULLSCREEN  SCREEN 500  SYSTEM ABA (800)  USER U",
    'WINDOW wnd[0]  "Users by Complex Selection Criteria"',
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[1]/btn[2]  button  Display Details (F2)",
    `${id}  button  ${label}`,
    "wnd[0]/tbar[1]/btn[37]  button  Change documents (Ctrl+Shift+F1)",
  ];
  const suimCom = (id: string, text: string, tip: string): Screen =>
    screen({
      transaction: "S_BCE_68001394",
      program: "SAPLSLVC_FULLSCREEN",
      screen: "500",
      windows: [win("wnd[0]", "Users by Complex Selection Criteria", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), btn(id, text, tip), btn("wnd[0]/tbar[1]/btn[37]", "Change documents", "Change documents   (Ctrl+Shift+F1)")])],
    });
  test("they run, by their button and by their key, on Web GUI and SAP GUI", () => {
    for (const [id, text, tip, key] of LISTS) {
      expect([text, ...web(suim(id, `${text}  (${tip} (${key}))`), press(id))]).toEqual([text, ...RUNS]);
      expect([text, ...web(suim(id, `${text}  (${tip} (${key}))`), { do: "key", key })]).toEqual([text, ...RUNS]);
      expect([text, ...com(suimCom(id, text, `${tip}   (${key})`), press(id))]).toEqual([text, ...RUNS]);
      expect([tip, safeText("EN", tip)]).toEqual([tip, true]);
    }
  });
  test("still refused: the label without its tooltip, the tooltip with another word, the list's other buttons", () => {
    const [id] = LISTS[0] as [string, string, string, string];
    expect(web(suim(id, "Roles (Ctrl+Shift+F11)"), press(id))).toEqual(REFUSED);
    expect(com(suimCom(id, "Roles", "Roles   (Ctrl+Shift+F11)"), press(id))).toEqual(REFUSED);
    for (const tip of ["List of Users with All Roles to Delete", "Lock List of Users with All Roles", "List of Users with All Roles and Unlock", "List of Users", "Assign List of Users with All Roles", "List of Users with All Roles: Send"]) {
      expect([tip, ...web(suim(id, `Roles  (${tip} (Ctrl+Shift+F11))`), press(id))]).toEqual([tip, ...REFUSED]);
      expect([tip, ...com(suimCom(id, "Roles", `${tip}   (Ctrl+Shift+F11)`), press(id))]).toEqual([tip, ...REFUSED]);
    }
    expect(web(suim(id, "Roles  (List of Users with All Roles (Ctrl+Shift+F11))"), press("wnd[0]/tbar[1]/btn[37]"))).toEqual(REFUSED);
    // A label that writes with the tooltip of the list: the label still counts.
    expect(web(suim(id, "Lock  (List of Users with All Roles (Ctrl+Shift+F11))"), press(id))).toEqual(REFUSED);
    expect(com(suimCom(id, "Lock", "List of Users with All Roles   (Ctrl+Shift+F11)"), press(id))).toEqual(REFUSED);
  });
});

// Field test of 2026-12-15 (SAP-134): "Number of Entries" as the whole label (SE16N F7, SE16's selection screen) only
// counts, on every surface. A Save that only keeps a variant (S/4 SE16N) is no document open for change.

describe("SE16N: Number of Entries", () => {
  const COUNT = [
    { lang: "EN", text: "Number of Entries" },
    { lang: "DE", text: "Anzahl Einträge" },
    { lang: "FR", text: "Nombre d'entrées" },
    { lang: "ES", text: "Número de entradas" },
  ];

  function se16nWeb(count: string, save = "Save: Save as Variant (Ctrl+S)"): string[] {
    return [
      "TRANSACTION SE16N  PROGRAM SAPLSE16N  SCREEN 120  SYSTEM S4H (300) host",
      'WINDOW wnd[0]  "General Table Display"',
      "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
      `wnd[0]/tbar[0]/btn[11]  button  ${save}`,
      "wnd[0]/tbar[0]/btn[12]  button  Cancel (F12)",
      "wnd[0]/tbar[1]/btn[8]  button  Online (F8)",
      `wnd[0]/tbar[1]/btn[7]  button  ${count} (F7)`,
      "wnd[0]/tbar[1]/btn[25]  button  All Entries: Delete All Entries (Ctrl+F1)",
      'wnd[0]/usr/ctxtGD-TAB  field  Table = "T001"  (edit)',
    ];
  }
  function se16nCom(lang: string, count: string, save = "Save as Variant   (Ctrl+S)"): Screen {
    return {
      transaction: "SE16N",
      program: "SAPLSE16N",
      screen: "100",
      language: lang,
      activeWindow: "wnd[0]",
      windows: [
        win("wnd[0]", "General Table Display", [
          btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"),
          btn("wnd[0]/tbar[0]/btn[11]", "", save),
          btn("wnd[0]/tbar[1]/btn[7]", "", `${count}   (F7)`),
          btn("wnd[0]/tbar[1]/btn[25]", "", "Delete All Entries   (Ctrl+F1)"),
          field("wnd[0]/usr/ctxtGD-TAB", "T001"),
        ]),
      ],
    };
  }
  test("Web GUI and SAP GUI: it runs, by key and by its button, in every covered language", () => {
    for (const c of COUNT) {
      expect([c.lang, ...web(se16nWeb(c.text), { do: "key", key: "F7" }, c.lang)]).toEqual([c.lang, ...RUNS]);
      expect([c.lang, ...web(se16nWeb(c.text), { do: "press", id: "btn[7]" }, c.lang)]).toEqual([c.lang, ...RUNS]);
      expect([c.lang, ...com(se16nCom(c.lang, c.text), { do: "key", key: 7 })]).toEqual([c.lang, ...RUNS]);
      expect([c.lang, ...com(se16nCom(c.lang, c.text), { do: "press", id: "wnd[0]/tbar[1]/btn[7]" })]).toEqual([c.lang, ...RUNS]);
    }
  });
  test("only as the whole label: with another word it is judged by that word", () => {
    for (const text of ["Number of Entries to Delete", "Delete Number of Entries", "Number of Entries and Post", "Anzahl Einträge löschen"]) {
      expect([text, ...web(se16nWeb(text), { do: "press", id: "btn[7]" })]).toEqual([text, ...REFUSED]);
      expect([text, ...com(se16nCom("EN", text), { do: "press", id: "wnd[0]/tbar[1]/btn[7]" })]).toEqual([text, ...REFUSED]);
    }
  });
  test("a refusal there names no lock: its Save keeps a variant; a document's Save still does", () => {
    const a = normalizeAction({ do: "press", id: "btn[25]" });
    const variant = decide(off, a, webRated(se16nWeb("Number of Entries"), { do: "press", id: "btn[25]" }), false, false, "tab");
    expect(variant.run).toBe(false);
    expect(variant.run ? "" : variant.refused).toContain("Nothing on this screen is open for change, so nothing is locked.");
    expect(variant.run ? "" : variant.refused).not.toContain("stays locked");
    const document = decide(off, a, webRated(se16nWeb("Number of Entries", "Save (Ctrl+S)"), { do: "press", id: "btn[25]" }), false, false, "tab");
    expect(document.run ? "" : document.refused).toContain("stays locked until they save or leave");
  });
  test("SAP GUI too: a refusal on SE16N names no lock; with a document's Save it does", () => {
    const a = normalizeAction({ do: "press", id: "wnd[0]/tbar[1]/btn[25]" });
    const refused = (s: Screen) => {
      const v = decide(off, a, assess(s, a, resolve(s, a.id!)), false, false, "tab");
      expect(v.run).toBe(false);
      return v.run ? "" : v.refused;
    };
    const variant = refused(se16nCom("EN", "Number of Entries"));
    expect(variant).toContain("Nothing on this screen is open for change, so nothing is locked.");
    expect(variant).not.toContain("stays locked");
    expect(refused(se16nCom("EN", "Number of Entries", "Save   (Ctrl+S)"))).toContain("stays locked until they save or leave");
  });
});

// ---- SAP's own buttons, by program and SAP name ----------------------------------------------------------------------

// Field test of 2026-12-16 (SAP-154): XD02 "Company Code Data" (SAP GUI) is a data view of the customer master (Web
// GUI took it by its Goto menu twin).

describe("XD02: Company Code Data moves to another view of the customer (SAP GUI)", () => {
  const xd02 = (program: string, text: string, tip: string, title = "Change Customer: General Data"): Screen =>
    screen({
      transaction: "XD02",
      program,
      windows: [
        win("wnd[0]", title, [
          btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"),
          btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)"),
          btn("wnd[0]/tbar[1]/btn[26]", text, tip),
          field("wnd[0]/usr/ctxtKNA1-NAME1", "Customer 1360"),
        ]),
      ],
    });
  test("Company Code Data, Sales Area Data, General Data run in change mode, in en and de", () => {
    for (const [text, tip] of <[string, string][]>[
      ["Company Code Data", "Company Code Data   (Ctrl+F2)"],
      ["Sales Area Data", "Sales Area Data   (Ctrl+F3)"],
      ["", "General Data   (Ctrl+F1)"],
      ["Buchungskreisdaten", "Buchungskreisdaten   (Strg+F2)"],
    ])
      expect([text || tip, ...com(xd02("SAPMF02D", text, tip), press("wnd[0]/tbar[1]/btn[26]"))]).toEqual([text || tip, ...RUNS]);
    // The vendor master's too.
    expect(com(xd02("SAPMF02K", "Purchasing Data", "Purchasing Data   (Ctrl+F4)", "Change Vendor: General Data"), press("wnd[0]/tbar[1]/btn[26]"))).toEqual(RUNS);
  });
  test("still refused: another program, another word, Save", () => {
    expect(com(xd02("SAPMV45A", "Company Code Data", "Company Code Data   (Ctrl+F2)"), press("wnd[0]/tbar[1]/btn[26]"))).toEqual(REFUSED);
    expect(com(xd02("SAPMF02D", "Copy Company Code Data", ""), press("wnd[0]/tbar[1]/btn[26]"))).toEqual(REFUSED);
    expect(com(xd02("SAPMF02D", "Delete Company Code Data", ""), press("wnd[0]/tbar[1]/btn[26]"))).toEqual(REFUSED);
    expect(com(xd02("SAPMF02D", "Company Code Data", "Block Company Code   (Ctrl+F2)"), press("wnd[0]/tbar[1]/btn[26]"))).toEqual(REFUSED);
    expect(com(xd02("SAPMF02D", "Company Code Data", "Company Code Data   (Ctrl+F2)"), press("wnd[0]/tbar[0]/btn[11]"))).toEqual(REFUSED);
  });
});

// Field test of 2026-12-15 (SAP-134): VL06O's selection-type buttons (WS_DELIVERY_MONITOR BUTTON1-6, 12, 13) each open
// the monitor's selection screen; another program's buttons stay refused.

describe("VL06O: the buttons of the delivery monitor open its selection screens", () => {
  const VL06O = [
    ["BUTTON12", "For Checking"],
    ["BUTTON13", "For Distribution"],
    ["BUTTON1", "For Picking"],
    ["BUTTON3", "For Confirmation"],
    ["BUTTON2", "For Loading"],
    ["BUTTON4", "For Goods Issue"],
    ["BUTTON5", "For Transport. Planning"],
    ["BUTTON6", "List Outbound Deliveries"],
    ["BUTTON4", "Zum Warenausgang"],
    ["BUTTON6", "Lista de entregas de salida"],
    ["BUTTON4", "Pour sortie de marchandises"],
  ] as const;

  function vl06oWeb(program: string, id: string, text: string): string[] {
    return [
      `TRANSACTION VL06O  PROGRAM ${program}  SCREEN 1000  SYSTEM S4H (300) host`,
      'WINDOW wnd[0]  "Outbound Delivery Monitor"',
      "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
      "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
      "wnd[0]/usr/txtSELTYPO  label  Selection Type",
      `wnd[0]/usr/btn${id}  button  ${text}`,
    ];
  }
  function vl06oCom(program: string, id: string, text: string): Screen {
    return {
      transaction: "VL06O",
      program,
      screen: "1000",
      language: "EN",
      activeWindow: "wnd[0]",
      windows: [win("wnd[0]", "Outbound Delivery Monitor", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), btn(`wnd[0]/usr/btn${id}`, text)])],
    };
  }
  test("Web GUI and SAP GUI: each selection type runs, in any language", () => {
    for (const [id, text] of VL06O) {
      expect([text, ...web(vl06oWeb("WS_DELIVERY_MONITOR", id, text), { do: "press", id: `btn${id}` })]).toEqual([text, ...RUNS]);
      expect([text, ...com(vl06oCom("WS_DELIVERY_MONITOR", id, text), { do: "press", id: `wnd[0]/usr/btn${id}` })]).toEqual([text, ...RUNS]);
    }
  });
  test("another program, another button, or a text that writes: still refused", () => {
    const cases: [string, string, string][] = [
      ["ZWS_DELIVERY_MONITOR", "BUTTON6", "List Outbound Deliveries"],
      ["WS_MONITOR_OUTB_DEL_GDSI", "BUTTON6", "List Outbound Deliveries"],
      ["WS_DELIVERY_MONITOR", "BUTTON7", "List Outbound Deliveries"],
      ["WS_DELIVERY_MONITOR", "BUTTON4", "Post Goods Issue"],
      ["WS_DELIVERY_MONITOR", "BUTTON1", "Create Transfer Orders"],
    ];
    for (const [program, id, text] of cases) {
      expect([program, id, text, ...web(vl06oWeb(program, id, text), { do: "press", id: `btn${id}` })]).toEqual([program, id, text, ...REFUSED]);
      expect([program, id, text, ...com(vl06oCom(program, id, text), { do: "press", id: `wnd[0]/usr/btn${id}` })]).toEqual([program, id, text, ...REFUSED]);
    }
  });
});

// Field test of 2026-12-14 (SAP-107): CJ20N's toolbar "Open" (SAPLCNPB_M OPEN) asks which project to open; on SAP GUI
// also when named by its text. Another program's OPEN stays refused.

describe("CJ20N's toolbar Open (SAPLCNPB_M OPEN)", () => {
  const TB = "wnd[0]/shellcont/shellcont/shell/shellcont[0]/shell/shellcont[0]/shell";
  const CJ_BUTTONS = [
    { id: "OPEN", text: "Open", tip: "Open", type: "Button" },
    { id: "CREA_TB", text: "Create", tip: "Create", type: "Menu" },
    { id: "DELE", text: "Delete", tip: "Delete", type: "Button" },
    { id: "PCPY", text: "Copy", tip: "Copy", type: "Button" },
  ];
  function cj20nCom(program = "SAPLCNPB_M", buttons = CJ_BUTTONS): Screen {
    return {
      transaction: "CJ20N",
      program,
      screen: "1000",
      language: "EN",
      activeWindow: "wnd[0]",
      windows: [win("wnd[0]", "Project Builder", [{ id: TB, type: "GuiShell", sub: "Toolbar", name: "shell", text: "", tip: "", changeable: true, buttons }])],
    };
  }
  function cj20nWeb(program = "SAPLCNPB_M"): string[] {
    return [
      `TRANSACTION CJ20N  PROGRAM ${program}  SCREEN 1000  SYSTEM ABA (800) host`,
      'WINDOW wnd[0]  "Project Builder"',
      "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
      `${TB}/btnOPEN  button  Open`,
      `${TB}/btnDELE  button  Delete`,
      `${TB}/btnPCPY  button  Copy`,
    ];
  }
  test("SAP GUI: by its code and by its text it runs with writes off; the button pressed is OPEN", () => {
    for (const button of ["OPEN", "Open", "open"]) expect([button, ...com(cj20nCom(), { do: "toolbar", id: TB, button })]).toEqual([button, ...RUNS]);
    expect(toolbarButton(cj20nCom().windows[0]!.controls[1], "Open")?.id).toBe("OPEN");
    expect(toolbarButton(cj20nCom().windows[0]!.controls[1], "OPEN")?.id).toBe("OPEN");
  });
  test("SAP GUI: named by its text, the act, the ledger and the recording carry its function code OPEN", async () => {
    const acts: unknown[] = [];
    const transport: Transport = {
      async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
        if (op === "screen") return cj20nCom() as T;
        if (op === "describe") return { found: false } as T;
        if (op === "act") {
          acts.push(params.action);
          return { done: true } as T;
        }
        throw new HostError(`UNKNOWN_OP: ${op}`);
      },
      close() {},
    };
    const d = await sapguiSurface({}, { platform: "win32", transport }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
    const a = { do: "toolbar", id: TB, button: "Open" };
    const r = await d.assess(a);
    expect(r).toMatchObject({ risk: "navigate", button: "OPEN" });
    expect(decide(off, a, r).run).toBe(true);
    expect(asJudged(a, r)).toEqual({ do: "toolbar", id: TB, button: "OPEN" });
    await d.act(asJudged(a, r));
    expect(acts).toEqual([expect.objectContaining({ do: "toolbar", button: "OPEN" })]);
    // By its code: nothing to carry.
    expect((await d.assess({ do: "toolbar", id: TB, button: "OPEN" })).button).toBeUndefined();
  });
  test("Web GUI: pressed or named in a toolbar action, it runs with writes off", () => {
    expect(web(cj20nWeb(), { do: "press", id: `${TB}/btnOPEN` })).toEqual(RUNS);
    expect(web(cj20nWeb(), { do: "toolbar", id: TB, button: "OPEN" })).toEqual(RUNS);
  });
  test("still refused: OPEN of another program, the other buttons by code or text, a text that names two buttons", () => {
    expect(com(cj20nCom("ZPROJECT"), { do: "toolbar", id: TB, button: "OPEN" })).toEqual(REFUSED);
    expect(web(cj20nWeb("ZPROJECT"), { do: "press", id: `${TB}/btnOPEN` })).toEqual(REFUSED);
    for (const button of ["DELE", "Delete", "PCPY", "Copy"]) expect([button, ...com(cj20nCom(), { do: "toolbar", id: TB, button })]).toEqual([button, ...REFUSED]);
    expect(web(cj20nWeb(), { do: "press", id: `${TB}/btnDELE` })).toEqual(REFUSED);
    // OPEN with a text that acts is not CJ20N's Open ("Print" acts, and writes nothing: opensObject's own word check).
    const odd = [{ id: "OPEN", text: "Open and Print", tip: "", type: "Button" }];
    expect(com(cj20nCom("SAPLCNPB_M", odd), { do: "toolbar", id: TB, button: "OPEN" })).toEqual(REFUSED);
    expect(web([...cj20nWeb().slice(0, 3), `${TB}/btnOPEN  button  Open and Print`], { do: "press", id: `${TB}/btnOPEN` })).toEqual(REFUSED);
    // A menu entry of OPEN is no Open; a body button named OPEN is no button of the toolbar control.
    expect(com(cj20nCom(), { do: "toolbar", id: TB, button: "OPEN", value: "x" })).toEqual(REFUSED);
    expect(web([...cj20nWeb(), "wnd[0]/usr/btnOPEN  button  Open"], { do: "press", id: "wnd[0]/usr/btnOPEN" })).toEqual(REFUSED);
    // Two buttons with the text: neither is taken for it.
    const twice = [...CJ_BUTTONS, { id: "OPEN2", text: "Open", tip: "", type: "Button" }];
    expect(toolbarButton(cj20nCom("SAPLCNPB_M", twice).windows[0]!.controls[1], "Open")).toBeUndefined();
    expect(com(cj20nCom("SAPLCNPB_M", twice), { do: "toolbar", id: TB, button: "Open" })).toEqual(REFUSED);
  });
});

// Release check of 0.8.0, 2026-12-17 (SAP-203): SQVI "SAP Query" (SAPMS38R SQ01) goes to SQ01, judged there again.

describe("SQVI: SAP Query goes to SQ01", () => {
  const sqvi = (program: string, id: string, text: string) =>
    screen({
      transaction: "SQVI",
      program,
      screen: "3050",
      windows: [
        win("wnd[0]", "QuickViewer: Initial Screen", [
          btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"),
          btn("wnd[0]/tbar[1]/btn[14]", "Delete...", "Delete...   (Shift+F2)"),
          field("wnd[0]/usr/ctxtRS38R-QNUM", ""),
          btn("wnd[0]/usr/btnP8", "Change", ""),
          btn("wnd[0]/usr/btnP7", "Create", ""),
          btn(id, text, ""),
        ]),
      ],
    });
  const webSqvi = (program: string, id: string, text: string) => [
    `TRANSACTION SQVI  PROGRAM ${program}  SCREEN 3050  SYSTEM ABA (800)  USER U`,
    'WINDOW wnd[0]  "QuickViewer: Initial Screen"',
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[1]/btn[14]  button  Delete... (Shift+F2)",
    'wnd[0]/usr/ctxtRS38R-QNUM  field  QuickView = ""  (edit)',
    "wnd[0]/usr/btnP8  button  Change",
    "wnd[0]/usr/btnP7  button  Create",
    `${id}  button  ${text}`,
  ];
  test("SAP GUI and Web GUI: it runs (refused on 43062241)", () => {
    expect(com(sqvi("SAPMS38R", "wnd[0]/usr/btnSQ01", "SAP Query"), press("wnd[0]/usr/btnSQ01"))).toEqual(RUNS);
    expect(web(webSqvi("SAPMS38R", "wnd[0]/usr/btnSQ01", "SAP Query"), press("wnd[0]/usr/btnSQ01"))).toEqual(RUNS);
  });
  test("still refused: another program, another button, words that write", () => {
    expect(com(sqvi("SAPMZZ01", "wnd[0]/usr/btnSQ01", "SAP Query"), press("wnd[0]/usr/btnSQ01"))).toEqual(REFUSED);
    expect(web(webSqvi("SAPMZZ01", "wnd[0]/usr/btnSQ01", "SAP Query"), press("wnd[0]/usr/btnSQ01"))).toEqual(REFUSED);
    expect(com(sqvi("SAPMS38R", "wnd[0]/usr/btnP7", "Create"), press("wnd[0]/usr/btnP7"))).toEqual(REFUSED);
    for (const text of ["Delete SAP Query", "Execute SAP Query", "Generate SAP Query"]) {
      expect([text, ...com(sqvi("SAPMS38R", "wnd[0]/usr/btnSQ01", text), press("wnd[0]/usr/btnSQ01"))]).toEqual([text, ...REFUSED]);
      expect([text, ...web(webSqvi("SAPMS38R", "wnd[0]/usr/btnSQ01", text), press("wnd[0]/usr/btnSQ01"))]).toEqual([text, ...REFUSED]);
    }
  });
});

// Guard over-refusals with SAP_WRITE=off found by eval-design's master-data validation (2026-11-22): S/4 transaction
// BP ("Open BP", the locator's "Start"). Synthetic screens built like the live ones (S/4 Web GUI, checked live the same
// day). Each screen offers Create, so nothing here rides on the display-screen rule.

describe("BP opens and finds partners (master-data validation of 2026-11-22)", () => {

  const LOC = "wnd[0]/usr/subSCREEN_3000_RESIZING_AREA:SAPLBUS_LOCATOR:2240/subSCREEN_1010_LEFT_AREA:SAPLBUS_LOCATOR:3100/tabsGS_SCREEN_3100_TABSTRIP/tabpBUS_LOCATOR_TAB_02/ssubSCREEN_3100_TABSTRIP_AREA:SAPLBUS_LOCATOR:3202/subSCREEN_3200_SEARCH_AREA:SAPLBUS_LOCATOR:3211/subSCREEN_3200_SEARCH_BUTTON_AREA:SAPLBUS_LOCATOR:3240";

  describe("words: a search button by its SAP name", () => {
    test("names that start a search", () => {
      for (const id of [`${LOC}/btnBUS_LOCA_SRCH01-GO`, "wnd[0]/usr/btnZ_SEARCH", "wnd[1]/usr/btnP_FIND"]) expect([id, searchButton(id)]).toEqual([id, true]);
    });
    test("other buttons, toolbars and fields do not", () => {
      for (const id of [`${LOC}/btnBUS_LOCA_SRCH01-CLEAR`, "wnd[0]/tbar[1]/btn[8]", "wnd[0]/usr/txtZ_SEARCH", "wnd[0]/usr/btnGOODS_ISSUE", "wnd[0]/usr/btnPOST_GO_LIVE"]) expect([id, searchButton(id)]).toEqual([id, false]);
    });
  });

  // ---- Web GUI: S/4 transaction BP, its first screen --------------------------------------------------------

  const BP = lines(
    "TRANSACTION BP  PROGRAM SAPLBUS_LOCATOR  SCREEN 3000  SYSTEM XYZ (100) host",
    'WINDOW wnd[0]  "Maintain Business Partner"',
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[0]  button  Enter (Enter)",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[1]/btn[5]  button  Person  (Create Person (F5))",
    "wnd[0]/tbar[1]/btn[17]  button  Open BP  ((Shift+F5))",
    `${LOC.replace(/\/subSCREEN_3200_SEARCH_BUTTON_AREA.*$/, "")}/subSCREEN_3200_SEARCH_FIELDS_AREA:SAPLBUS_LOCATOR:3212/txtBUS_JOEL_SEARCH-PARTNER_NUMBER  field  Business Partner Number = "17100002"  (edit)`,
    `${LOC}/btnBUS_LOCA_SRCH01-GO  button  Start`,
    `${LOC}/btnBUS_LOCA_SRCH01-CLEAR  button  Delete Search Field Contents`,
  );
  const web = (action: Action, view = BP, language = "EN"): Risk => assessAction(action, view, [], { language }).risk;

  describe("Web GUI: BP opens and finds partners with writing off", () => {
    test("Open BP and the locator's Start run", () => {
      for (const action of [{ do: "press", id: "wnd[0]/tbar[1]/btn[17]" }, { do: "press", id: `${LOC}/btnBUS_LOCA_SRCH01-GO` }] as Action[])
        expect([action.id, decide(off, normalizeAction(action), assessAction(action, BP, [], { language: "EN" })).run]).toEqual([action.id, true]);
    });
    test("Create Person is still a write", () => {
      expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[5]" })).toBe("commit");
    });
    test("a search button named as acting is held back; the name works in any language", () => {
      expect(web({ do: "press", id: `${LOC}/btnBUS_LOCA_SRCH01-GO` }, BP.replace("button  Start", "button  Execute mass run"))).toBe("commit");
      expect(web({ do: "press", id: `${LOC}/btnBUS_LOCA_SRCH01-GO` }, BP, "JA")).toBe("navigate");
      // "Open BP" is safe by its words only in a covered language.
      expect(web({ do: "press", id: "wnd[0]/tbar[1]/btn[17]" }, BP, "JA")).toBe("commit");
    });
  });

  // ---- SAP GUI for Windows: the same screen as the host's facts ---------------------------------------------

  // btn here takes the tooltip, then the text, unlike this file's btn from guard-screens (the text, then the tooltip).
  const btn = (id: string, tip: string, text = ""): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip, changeable: true });
  const bp: Screen = {
    transaction: "BP",
    program: "SAPLBUS_LOCATOR",
    screen: "3000",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [
      {
        id: "wnd[0]",
        title: "Maintain Business Partner",
        controls: [
          { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Maintain Business Partner", tip: "", changeable: false },
          { id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd" },
          btn("wnd[0]/tbar[1]/btn[5]", "Create Person   (F5)", "Person"),
          btn("wnd[0]/tbar[1]/btn[17]", "Open BP   (Shift+F5)", "Open BP"),
          btn(`${LOC}/btnBUS_LOCA_SRCH01-GO`, "Start", "Start"),
        ],
      },
    ],
  };
  const gui = (id: string): Risk => assess(bp, { do: "press", id }, resolve(bp, id)).risk;

  describe("SAP GUI: BP opens and finds partners with writing off", () => {
    test("Open BP and Start run; Create Person is still a write", () => {
      expect(gui("wnd[0]/tbar[1]/btn[17]")).toBe("navigate");
      expect(gui(`${LOC}/btnBUS_LOCA_SRCH01-GO`)).toBe("navigate");
      expect(gui("wnd[0]/tbar[1]/btn[5]")).toBe("commit");
    });
  });
});
