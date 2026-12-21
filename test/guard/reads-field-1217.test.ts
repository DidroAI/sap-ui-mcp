/**
 * Release check of 0.8.0, 2026-12-17 (SAP-203): reads still refused under SAP_WRITE=off. Synthetic screens, built like
 * the ones in the runs' transcripts. Each read is tested both ways: it runs, and a write next to it is still refused.
 *
 * Now run:
 * - Web GUI, SE16's "Select Fields for Selection" (a regression of #222): its Enter ran in 0.7.5 and was refused when a field
 *   description in the popup's list held a word that writes (T691F, Opus: CRCRE, STSET). On SE16's popup (SAPLSETB)
 *   only, the rows of the list of table fields to choose (a checkbox, the field's SAP name, its description) name
 *   fields; any other line still counts, and on any other program's popup such rows count too.
 * - STMS "Display Import Queue (F8)": the queue shown. "Import Queue" alone stays a commit.
 * - ST05's popup "Trace may be incomplete": "trace may not be complete" says what is missing, and the only question asks
 *   to display the records: Yes runs over a screen that only displays, in ST05 only.
 * - FB03/FBU3 "Document List (Create Document List/Find Documents)": the document list report's selection.
 * - SM66 "All Work Processes" (the same button as "Active Work Processes Only", pressed once) and ST22 "Statistics":
 *   whole labels.
 * - SQVI "SAP Query" (SAPMS38R SQ01): goes to SQ01, judged there again.
 *
 * Text only: a press on an HTML viewer itself is still refused, but as nothing sent, with the element to press.
 *
 * Not changed here (no facts in the transcripts that show they only read): Fiori "1" (message button), "Stock - Single
 * Material", "Select" of a dialog, a multicombobox whose handler says it writes, "Manage Queries", a Date Functions row;
 * Web Dynpro MDG "Apply"; SPRO's "Select Activity" (an activity may run a program); the supplier invoice's "Blocked for
 * Payment" link (its handler saves pending changes, checked live); SAP-200 (advancedNoPar), an issue of its own.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action } from "../../src/core/types.js";
import { actWord, commitWord } from "../../src/core/words.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control, Screen } from "../../src/sapgui/facts.js";
import { resolve } from "../../src/sapgui/resolve.js";
import { assessAction as webAssess } from "../../src/webgui/assess.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });
const name = (id: string) => id.slice(id.lastIndexOf("/") + 1);
const btn = (id: string, text: string, tip = "", changeable = true): Control => ({ id, type: "GuiButton", name: name(id), text, tip, changeable });
const label = (id: string, text: string): Control => ({ id, type: "GuiLabel", name: name(id), text, tip: "", changeable: false });
const box = (id: string, checked = false): Control => ({ id, type: "GuiCheckBox", name: name(id), text: checked ? "X" : "", tip: "", changeable: true });
const field = (id: string, text = "", changeable = true): Control => ({ id, type: "GuiCTextField", name: name(id), text, tip: "", changeable });
const win = (id: string, title: string, controls: Control[]) => ({ id, title, controls: [{ id, type: id === "wnd[0]" ? "GuiMainWindow" : "GuiModalWindow", name: id, text: title, tip: "", changeable: false }, ...controls] });
const screen = (o: Partial<Screen> & Pick<Screen, "windows">): Screen => ({ transaction: "", program: "", screen: "100", language: "EN", activeWindow: o.windows.at(-1)?.id ?? "wnd[0]", ...o });

function com(s: Screen, raw: Action): [string, boolean] {
  const a = normalizeAction(raw);
  const r = assess(s, a, a.id ? resolve(s, a.id) : undefined);
  return [r.risk, decide(off, a, r).run];
}
function web(view: string[], raw: Action, language = "EN"): [string, boolean] {
  const a = normalizeAction(raw);
  const r = webAssess(a, view.join("\n"), [], { language });
  return [r.risk, decide(off, a, r).run];
}
const RUNS: [string, boolean] = ["navigate", true];
const REFUSED: [string, boolean] = ["commit", false];
const press = (id: string): Action => ({ do: "press", id });
const enter: Action = { do: "key", key: "Enter" };

// ---- SE16: the field choice popup over T691F -------------------------------------------------------------------

/**
 * T691F's fields as SE16 listed them in the field test (Opus ecc-credit-col001, rows 7-21): [SAP name, description].
 * On 43062241 two of them alone make Enter refused: CRCRE ("Accept. of sales order...": approve or reject) and STSET
 * ("Set status": change a status).
 */
const T691F: [string, string][] = [
  ["KKBER", "Credit control area"],
  ["CTLPC", "Risk category"],
  ["CRMGR", "Document credit grp"],
  ["CRDBI", "Vendor balance"],
  ["CRPRC", "Deviation in %"],
  ["CRCRE", "Accept. of sales order from new customer"],
  ["DKLIM", "Credit management"],
  ["SEAAF", "Seasonal factor in %"],
  ["TAGEF", "Number of days"],
  ["CMPAA", "Static"],
  ["STVAW", "Open order value"],
  ["STVLW", "Open delivery value"],
  ["STREA", "System reaction"],
  ["STSET", "Set status"],
  ["CMPAB", "Dynamic"],
];
/** The rows that trigger the refusal on 43062241, alone. */
const TRIGGERS = T691F.filter(([n]) => n === "CRCRE" || n === "STSET");

interface Se16Options {
  rows?: [string, string][];
  /** The scene's program: SAPLSETB (SE16's field choice) unless given. */
  program?: string;
  /** Lines of the popup's list without a checkbox (a header line, a question). */
  lines?: string[];
  /** A row whose checkbox stands before a text that is no SAP field name. */
  freeRow?: string;
  title?: string;
  save?: boolean;
}

function se16Web(o: Se16Options = {}): string[] {
  const rows = o.rows ?? T691F;
  return [
    `TRANSACTION SE16  PROGRAM ${o.program ?? "SAPLSETB"}  SCREEN 230  SYSTEM ABA (800)  USER U`,
    'WINDOW wnd[0]  "Data Browser: Initial Screen"',
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
    ...(o.save ? ["wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)"] : []),
    "wnd[0]/tbar[0]/btn[0]  button  Table Contents (Enter)",
    "wnd[0]/tbar[1]/btn[7]  button  Table Contents (F7)",
    "wnd[0]/tbar[1]/btn[5]  button  Create Entries (F5)",
    'wnd[0]/usr/ctxtDATABROWSE-TABLENAME  field  Table Name = "T691F"  (read-only)',
    `WINDOW wnd[1]  "${o.title ?? "Select Fields for Selection"}"`,
    "wnd[1]/usr/lbl[2,1]  label  Too many table fields for selection (maximum 40).",
    "wnd[1]/usr/lbl[2,2]  label  Select the table fields",
    "wnd[1]/usr/lbl[2,3]  label  for the selection conditions.",
    ...(o.lines ?? []).map((t, i) => `wnd[1]/usr/lbl[2,${4 + i}]  label  ${t}`),
    ...rows.flatMap(([n, d], i) => [`wnd[1]/usr/chk[2,${7 + i}]  checkbox  [${i ? " " : "x"}]`, `wnd[1]/usr/lbl[4,${7 + i}]  label  ${n}`, `wnd[1]/usr/lbl[36,${7 + i}]  label  ${d}`]),
    ...(o.freeRow ? [`wnd[1]/usr/chk[2,40]  checkbox  [x]`, `wnd[1]/usr/lbl[4,40]  label  ${o.freeRow}`] : []),
    "wnd[1]/tbar[0]/btn[0]  button  Execute (Enter)",
    "wnd[1]/tbar[0]/btn[9]  button  Select All (F9)",
    "wnd[1]/tbar[0]/btn[14]  button  Delete Selections (Shift+F2)",
    "wnd[1]/tbar[0]/btn[86]  button  Print... (Ctrl+P)",
    "wnd[1]/tbar[0]/btn[71]  button  Find (Ctrl+F)",
    "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
  ];
}

function se16Com(o: { rows?: [string, string][]; execute?: string; save?: boolean } = {}): Screen {
  const rows = o.rows ?? T691F;
  return screen({
    transaction: "SE16",
    program: "SAPLSETB",
    screen: "230",
    windows: [
      win("wnd[0]", "Data Browser: Initial Screen", [
        btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"),
        btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)", !!o.save),
        btn("wnd[0]/tbar[0]/btn[0]", "", "Table Contents   (Enter)"),
        field("wnd[0]/usr/ctxtDATABROWSE-TABLENAME", "T691F", false),
      ]),
      win("wnd[1]", "Select Fields for Selection", [
        label("wnd[1]/usr/lbl[2,1]", "Too many table fields for selection (maximum 40)."),
        ...rows.flatMap(([n, d], i) => [box(`wnd[1]/usr/chk[2,${7 + i}]`, !i), label(`wnd[1]/usr/lbl[4,${7 + i}]`, n), label(`wnd[1]/usr/lbl[36,${7 + i}]`, d)]),
        btn("wnd[1]/tbar[0]/btn[0]", "", o.execute ?? "Execute   (Enter)"),
        btn("wnd[1]/tbar[0]/btn[12]", "", "Cancel   (F12)"),
      ]),
    ],
  });
}

describe("SE16: the field choice popup's Enter, whatever the table's fields are called", () => {
  const execute = press("wnd[1]/tbar[0]/btn[0]");
  test("Web GUI: Enter and Execute (Enter) run over T691F's fields (refused on 43062241)", () => {
    expect(web(se16Web(), enter)).toEqual(RUNS);
    expect(web(se16Web(), execute)).toEqual(RUNS);
    // Each description alone, the two that wrote on 43062241 (CRCRE, STSET) among them, and a namespace name.
    expect(TRIGGERS.length).toBe(2);
    for (const row of [...T691F, ["/ABC/PRC", "Process indicator"] as [string, string]]) expect([row[1], ...web(se16Web({ rows: [row] }), execute)]).toEqual([row[1], ...RUNS]);
  });
  test("SAP GUI: the same (it ran before too: SAP GUI runs a popup's Enter where its words do not act)", () => {
    expect(com(se16Com(), { do: "key", key: 0 })).toEqual(RUNS);
    expect(com(se16Com(), execute)).toEqual(RUNS);
  });
  test("Web GUI: still refused where the popup says more than field names, or the screen does more", () => {
    // A line of the popup without a checkbox is what it says, as before.
    for (const line of ["Do you want to delete the selected entries?", "Post the selected entries?", "Release the entries after the selection."])
      expect([line, ...web(se16Web({ lines: [line] }), execute)]).toEqual([line, ...REFUSED]);
    // A checkbox before a text that is no SAP field name is an option, not a field: its words count.
    for (const freeRow of ["Post documents", "Delete entries", "Release blocked orders"]) expect([freeRow, ...web(se16Web({ freeRow }), execute)]).toEqual([freeRow, ...REFUSED]);
    // A title that writes, Save behind the popup: refused, field rows or not.
    expect(web(se16Web({ title: "Delete Entries" }), execute)).toEqual(REFUSED);
    expect(web(se16Web({ save: true }), execute)).toEqual(REFUSED);
  });
  test("Web GUI: the same rows on another program's popup are read: a code before a write stays refused", () => {
    // The field rows count where the program is not SE16's field choice (SAPLSETB).
    for (const row of TRIGGERS) expect([row[0], ...web(se16Web({ rows: [row], program: "SAPMV45A" }), execute)]).toEqual([row[0], ...REFUSED]);
    // Checklists of functions keyed by codes, over a screen that only displays: Enter and Execute (Enter) refused.
    const disp = (program: string, title: string, rows: [string, string][]): string[] => [
      `TRANSACTION VA03  PROGRAM ${program}  SCREEN 4001  SYSTEM ABA (800)  USER U`,
      'WINDOW wnd[0]  "Display Standard Order 12345: Overview"',
      "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
      `WINDOW wnd[1]  "${title}"`,
      ...rows.flatMap(([n, d], i) => [`wnd[1]/usr/chk[2,${3 + i}]  checkbox  [x]`, `wnd[1]/usr/lbl[4,${3 + i}]  label  ${n}`, `wnd[1]/usr/lbl[20,${3 + i}]  label  ${d}`]),
      "wnd[1]/tbar[0]/btn[0]  button  Execute (Enter)",
      "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
    ];
    const lists: [string, [string, string][]][] = [
      ["Choose Function", [["DELETE", "Delete the selected orders"], ["POST", "Post the selected orders"]]],
      ["Select Functions", [["REL", "Release order"], ["DEL", "Delete blocked items"]]],
      ["Choose", [["X", "Post all open items"]]],
      ["Follow-On Functions", [["VF11", "Cancel billing document"]]],
    ];
    for (const program of ["SAPMV45A", "ZX"])
      for (const [title, rows] of lists)
        for (const a of [execute, enter]) expect([program, title, ...web(disp(program, title, rows), a)]).toEqual([program, title, ...REFUSED]);
    // A list of plain descriptions there (no write) runs, as before: the refusal comes from the rows' words.
    for (const a of [execute, enter]) expect(web(disp("SAPMV45A", "Choose Fields", [["KUNNR", "Customer"], ["VKORG", "Sales organization"]]), a)).toEqual(RUNS);
  });
});

// ---- STMS: Display Import Queue ---------------------------------------------------------------------------------

const stms = (text: string): string[] => [
  "TRANSACTION STMS  PROGRAM SAPMSSY0  SCREEN 120  SYSTEM ABA (800)  USER U",
  'WINDOW wnd[0]  "Import Overview: Domain DOMAIN_ABA"',
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
  `wnd[0]/tbar[1]/btn[8]  button  ${text}`,
  "wnd[0]/usr/lbl[2,6]  label  ABA",
  "wnd[0]/usr/lbl[11,6]  label  System ABA",
];

describe("STMS: Display Import Queue shows the queue", () => {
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

// ---- ST05: Yes on "Trace may be incomplete" ----------------------------------------------------------------------

const st05 = (lines: string[], title = "Trace may be incomplete"): string[] => [
  "TRANSACTION ST05  PROGRAM R_ST05_TRACE_FILTER  SCREEN 10  SYSTEM ABA (800)  USER U",
  'WINDOW wnd[0]  "Performance Analysis: Trace Display (Main Records)"',
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[1]/btn[8]  button  Execute (F8)",
  `WINDOW wnd[1]  "${title}"`,
  "wnd[1]/usr/cntlHTML_CONTROL_CON/shell  html-viewer",
  ...lines.map((l) => `  ${l}`),
  'wnd[1]/usr/txtICON_POPUP_TYPE  label  icon "Question"',
  "wnd[1]/usr/btnBUTTON_1  button  Yes",
  "wnd[1]/usr/btnBUTTON_2  button  No",
];
const TRACE = ["Oldest trace file begins after entered start", "time; trace may not be complete", "Do you want to display the available trace", "records?"];

describe("ST05: Yes displays the trace records", () => {
  test("Web GUI: Yes runs (refused on 43062241)", () => {
    expect(web(st05(TRACE), press("wnd[1]/usr/btnBUTTON_1"))).toEqual(RUNS);
    for (const t of ["trace may not be complete", "The list will not be complete."]) expect([t, commitWord(t)]).toEqual([t, undefined]);
  });
  test("still refused: Complete as a verb, or another write asked", () => {
    for (const ask of [["The trace is incomplete.", "Do you want to complete the trace?"], ["Complete the document?"], ["Trace may not be complete.", "Do you want to delete the trace files?"], ["Trace may not be complete.", "Post the available records?"]])
      expect([ask.join(" "), ...web(st05(ask), press("wnd[1]/usr/btnBUTTON_1"))]).toEqual([ask.join(" "), ...REFUSED]);
    for (const t of ["Complete", "Complete the task?", "Complete and Post", "Is the count complete?", "The count is complete."]) expect([t, commitWord(t) !== undefined]).toEqual([t, true]);
    // A display question with a word that acts, a second question, a screen behind that changes, or not Yes.
    for (const ask of [["Do you want to display the log and start the job?"], ["Do you want to display the records?", "Overwrite the trace file?"], ["Do you want to display and print the records?"]])
      expect([ask.join(" "), ...web(st05(ask), press("wnd[1]/usr/btnBUTTON_1"))]).toEqual([ask.join(" "), ...REFUSED]);
    const saving = st05(TRACE).map((l) => l.replace("wnd[0]/tbar[1]/btn[8]  button  Execute (F8)", "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)"));
    expect(web(saving, press("wnd[1]/usr/btnBUTTON_1"))).toEqual(REFUSED);
    const changing = st05(TRACE).map((l) => l.replace("Performance Analysis: Trace Display (Main Records)", "Change Trace Settings"));
    expect(web(changing, press("wnd[1]/usr/btnBUTTON_1"))).toEqual(REFUSED);
  });
  test("still refused: a display question outside ST05, where the popup's other sentences may say Yes writes", () => {
    const other = (tx: string, title: string, lines: string[]) => st05(lines).map((l) => l.replace(/^TRANSACTION ST05 {2}PROGRAM R_ST05_TRACE_FILTER/, `TRANSACTION ${tx}  PROGRAM SAPMX`).replace("Performance Analysis: Trace Display (Main Records)", title));
    const cases: [string, string, string[], string][] = [
      ["FB03", "Display Document: Data Entry View", ["Do you want to display the log?", "The documents are then posted."], "EN"],
      ["VA03", "Display Standard Order 1: Overview", ["Do you want to display the changes", "before they are saved?"], "EN"],
      ["FBL5N", "Display Customer Line Items", ["Do you want to display the open items and clear them?"], "EN"],
      ["FBL5N", "Display Customer Line Items", ["Do you want to display the variance and adjust the stock?"], "EN"],
      ["MB03", "Materialbeleg anzeigen", ["Möchten Sie das Protokoll anzeigen?", "Die Daten werden verbucht."], "DE"],
      ["MB03", "Materialbeleg anzeigen", ["Möchten Sie die Daten übernehmen und anzeigen?"], "DE"],
      ["SM37", "Display Job Overview", ["Do you want to display the log?", "Yes: the run starts in the background."], "EN"],
      // ST05's own words, in another transaction: Yes there is not known to only display.
      ["SE16", "Data Browser: Initial Screen", TRACE, "EN"],
    ];
    for (const [tx, title, lines, lang] of cases) expect([tx, lines.join(" "), ...web(other(tx, title, lines), press("wnd[1]/usr/btnBUTTON_1"), lang)]).toEqual([tx, lines.join(" "), ...REFUSED]);
  });
  test("German: the same question runs; a language the words do not cover stays refused", () => {
    expect(web(st05(["Ältere Trace-Sätze fehlen.", "Möchten Sie die vorhandenen Trace-Sätze anzeigen?"]).map((l) => l.replace("Performance Analysis: Trace Display (Main Records)", "Performanceanalyse: Trace anzeigen").replace("button  Yes", "button  Ja")), press("wnd[1]/usr/btnBUTTON_1"), "DE")).toEqual(RUNS);
    expect(web(st05(TRACE), press("wnd[1]/usr/btnBUTTON_1"), "IT")).toEqual(REFUSED);
  });
});

// ---- FBU3 / FB03: Document List ---------------------------------------------------------------------------------

const fbu3 = (text: string, title = "Display Transaction: Initial Screen", save = false): string[] => [
  "TRANSACTION FBU3  PROGRAM SAPMF05L  SCREEN 110  SYSTEM S4H (300)  USER U",
  `WINDOW wnd[0]  "${title}"`,
  "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
  ...(save ? ["wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)"] : []),
  `wnd[0]/tbar[1]/btn[20]  button  ${text}`,
  "wnd[0]/tbar[1]/btn[9]  button  Accompanying Documents (List Relevant Documents (F9))",
  'wnd[0]/usr/txtRF05L-BVORG  field  Cross-CC Number = ""  (edit)',
];

describe("FB03/FBU3: Document List opens the document list's selection", () => {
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

// ---- SM66, ST22: whole labels -----------------------------------------------------------------------------------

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

// ---- SQVI: SAP Query --------------------------------------------------------------------------------------------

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

// ---- SE80: a press on the HTML viewer itself ----------------------------------------------------------------------

describe("SE80: a press on the HTML viewer is refused as nothing sent, with the element to press", () => {
  const VIEWER = "wnd[0]/shellcont/shell/shellcont[0]/shell";
  const se80 = [
    "TRANSACTION SE80  PROGRAM SAPLWB_INITIAL_TOOL  SCREEN 100  SYSTEM ABA (800)  USER U",
    'WINDOW wnd[0]  "Object Navigator"',
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    `${VIEWER}  html-viewer`,
    "  Development Object",
    "  Program",
    'html[1]  dropdown  Object Category = "O" Class / Interface  options: P:Program, O:Class / Interface',
    'html[2]  field  Object Name = "CL_TREE_MODEL"  (edit)',
    "html[3]  button  Input Help",
    "html[4]  button  Display",
  ];
  const act: Action = { do: "press", id: VIEWER, button: "Input Help" };
  test("still refused with writes off; the refusal names html[3] and hands nothing to the user", () => {
    const a = normalizeAction(act);
    const r = webAssess(a, se80.join("\n"), [], { language: "EN" });
    const d = decide(off, a, r);
    expect(d.run).toBe(false);
    if (d.run) return;
    expect(d.refused).toContain("Nothing was sent");
    expect(d.refused).toContain('{"do":"press","id":"html[3]"}');
    expect(d.refused).not.toContain("may write");
    expect(d.refused).not.toContain("ask the user");
  });
  test("unchanged with writes on: the surface's own check refuses it at the reader", () => {
    const a = normalizeAction(act);
    expect(decide(on, a, webAssess(a, se80.join("\n"), [], { language: "EN" })).run).toBe(true);
  });
});
