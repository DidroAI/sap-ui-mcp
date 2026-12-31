/**
 * A popup's list that names things asks nothing, so its Enter (or Choose) runs with writes off: SE16's field choice
 * ("Select Fields for Selection"), whose rows name table fields, and the IMG's "Select Activity", whose rows name IMG
 * activities. A line that asks, a row whose words write, a title that writes, Save behind the popup or another
 * program's list keeps it refused. Synthetic screens, built like the ones in the field tests' transcripts.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide } from "../../src/guard/guard.js";
import type { Action } from "../../src/core/types.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen } from "../../src/surfaces/sapgui/facts.js";
import { resolve } from "../../src/surfaces/sapgui/resolve.js";
import { btn, com, enter, field, label, name, off, press, REFUSED, RUNS, screen, web, win } from "../helpers/guard-screens.js";

// ---- SE16: the initial screen's Enter, and the field choice popup over it --------------------------------------------

// Field test of 2026-12-15 (SAP-134): Web GUI ran neither the system toolbar's Enter on a screen that only displays
// (SE16's "Table Contents (Enter)") nor the Enter of a popup over one, named Enter, Continue, OK or Execute (SE16's
// "Select Fields for Selection"). SAP GUI ran both. Both run now; Save on offer, a title that changes, a word that acts
// or another transaction keep them refused.

describe("SE16: Enter on the initial screen and Execute (Enter) of its field choice", () => {
  const SE16 = [
    { lang: "EN", title: "Data Browser: Initial Screen", enter: "Table Contents (Enter)", popup: "Select Fields for Selection", execute: "Execute (Enter)" },
    { lang: "DE", title: "Data Browser: Einstieg", enter: "Tabelleninhalt (Enter)", popup: "Felder für die Selektion auswählen", execute: "Ausführen (Enter)" },
    { lang: "FR", title: "Data Browser : écran initial", enter: "Contenu de table (Entrée)", popup: "Sélectionner zones pour sélection", execute: "Exécuter (Entrée)" },
    { lang: "ES", title: "Data Browser: Imagen inicial", enter: "Contenido de tabla (Intro)", popup: "Seleccionar campos para selección", execute: "Ejecutar (Intro)" },
  ];

  function se16Web(l: (typeof SE16)[number], o: { tcode?: string; title?: string; enter?: string; save?: boolean; popup?: { title?: string; execute?: string; save?: boolean } } = {}): string[] {
    return [
      `TRANSACTION ${o.tcode ?? "SE16"}  PROGRAM SAPLSETB  SCREEN 230  SYSTEM S4H (300) host`,
      `WINDOW wnd[0]  "${o.title ?? l.title}"`,
      "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
      "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
      ...(o.save ? ["wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)"] : []),
      `wnd[0]/tbar[0]/btn[0]  button  ${o.enter ?? l.enter}`,
      "wnd[0]/tbar[1]/btn[7]  button  Table Contents (F7)",
      "wnd[0]/tbar[1]/btn[5]  button  Create Entries (F5)",
      'wnd[0]/usr/ctxtDATABROWSE-TABLENAME  field  Table Name = "KNVV"  (edit)',
      ...(o.popup
        ? [
            `WINDOW wnd[1]  "${o.popup.title ?? l.popup}"`,
            "wnd[1]/usr/lbl[2,1]  label  Too many table fields for selection (maximum 40).",
            "wnd[1]/usr/chk[2,7]  checkbox  [x]",
            "wnd[1]/usr/lbl[4,7]  label  KUNNR",
            `wnd[1]/tbar[0]/btn[0]  button  ${o.popup.execute ?? l.execute}`,
            "wnd[1]/tbar[0]/btn[9]  button  Select All (F9)",
            ...(o.popup.save ? ["wnd[1]/tbar[0]/btn[11]  button  Save (Ctrl+S)"] : []),
            "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
          ]
        : []),
    ];
  }

  function se16Com(l: (typeof SE16)[number], popup: boolean): Screen {
    return {
      transaction: "SE16",
      program: "SAPLSETB",
      screen: "230",
      language: l.lang,
      activeWindow: popup ? "wnd[1]" : "wnd[0]",
      windows: [
        win("wnd[0]", l.title, [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)", false), btn("wnd[0]/tbar[0]/btn[0]", "", l.enter), field("wnd[0]/usr/ctxtDATABROWSE-TABLENAME", "KNVV")]),
        ...(popup ? [win("wnd[1]", l.popup, [btn("wnd[1]/tbar[0]/btn[0]", "", l.execute), btn("wnd[1]/tbar[0]/btn[12]", "", "Cancel   (F12)")])] : []),
      ],
    };
  }

  test("Web GUI: the initial screen's Enter runs, by key and by its button, in every covered language", () => {
    for (const l of SE16) {
      expect([l.lang, ...web(se16Web(l), { do: "key", key: "Enter" }, l.lang)]).toEqual([l.lang, ...RUNS]);
      expect([l.lang, ...web(se16Web(l), { do: "press", id: "wnd[0]/tbar[0]/btn[0]" }, l.lang)]).toEqual([l.lang, ...RUNS]);
    }
  });
  test("Web GUI: the popup's Execute (Enter) runs, by key and by its button", () => {
    for (const l of SE16) {
      expect([l.lang, ...web(se16Web(l, { popup: {} }), { do: "key", key: "Enter" }, l.lang)]).toEqual([l.lang, ...RUNS]);
      expect([l.lang, ...web(se16Web(l, { popup: {} }), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, l.lang)]).toEqual([l.lang, ...RUNS]);
    }
    // Continue and OK are Enter too.
    for (const execute of ["Continue (Enter)", "OK", ""]) expect([execute, ...web(se16Web(SE16[0]!, { popup: { execute } }), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })]).toEqual([execute, ...RUNS]);
  });
  test("SAP GUI: the same, as before", () => {
    for (const l of SE16) {
      expect([l.lang, ...com(se16Com(l, false), { do: "key", key: 0 })]).toEqual([l.lang, ...RUNS]);
      expect([l.lang, ...com(se16Com(l, true), { do: "key", key: 0 })]).toEqual([l.lang, ...RUNS]);
      expect([l.lang, ...com(se16Com(l, true), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })]).toEqual([l.lang, ...RUNS]);
    }
  });
  test("Web GUI: the initial screen's Enter stays refused where the screen does not only display, or its words act", () => {
    const en = SE16[0]!;
    const enter = { do: "key", key: "Enter" } as const;
    expect(web(se16Web(en, { save: true }), enter)).toEqual(REFUSED);
    expect(web(se16Web(en, { tcode: "SM30" }), enter)).toEqual(REFUSED);
    expect(web(se16Web(en, { title: "Change Table Entries: Initial Screen" }), enter)).toEqual(REFUSED);
    for (const text of ["Print (Enter)", "Execute and Print (Enter)", "Post (Enter)"]) expect([text, ...web(se16Web(en, { enter: text }), enter)]).toEqual([text, ...REFUSED]);
    // A language the word tables do not cover: nothing says the screen only displays.
    expect(web(se16Web(en), enter, "IT")).toEqual(REFUSED);
  });
  test("Web GUI: the popup's Enter stays refused where it may do more", () => {
    const en = SE16[0]!;
    const press = { do: "press", id: "wnd[1]/tbar[0]/btn[0]" } as const;
    expect(web(se16Web(en, { save: true, popup: {} }), press)).toEqual(REFUSED);
    expect(web(se16Web(en, { tcode: "SM30", popup: {} }), press)).toEqual(REFUSED);
    expect(web(se16Web(en, { popup: { save: true } }), press)).toEqual(REFUSED);
    for (const title of ["Delete Entries", "Print Table Contents", "Change Fields for Selection"]) expect([title, ...web(se16Web(en, { popup: { title } }), press)]).toEqual([title, ...REFUSED]);
    for (const execute of ["Execute and Print (Enter)", "Transport (Enter)", "Delete (Enter)", "Process (Enter)"])
      expect([execute, ...web(se16Web(en, { popup: { execute } }), press)]).toEqual([execute, ...REFUSED]);
  });
});

// Release check of 0.8.0, 2026-12-17 (SAP-203), a regression of #222: SE16's field choice ran in 0.7.5 and was refused
// when a field description in the popup's list held a word that writes (T691F, Opus: CRCRE, STSET). On SE16's popup
// (SAPLSETB) only, the rows of the list of table fields to choose (a checkbox, the field's SAP name, its description)
// name fields; any other line still counts, and on any other program's popup such rows count too.

describe("SE16: the field choice popup's Enter, whatever the table's fields are called", () => {
  const box = (id: string, checked = false): Control => ({ id, type: "GuiCheckBox", name: name(id), text: checked ? "X" : "", tip: "", changeable: true });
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

// Release check of 0.8.2, 2026-12-18 (SAP-203's rest): on S/4, Web GUI's SE16 opens "Select Fields for Selection" from
// the table's selection screen (program /1BCDWB/DB<table>, Save as Variant in its toolbar). Execute (Enter) takes the
// ticked fields to the selection screen. SAP keeps that choice for the user (a new logon shows it), a personal
// setting, as with ECC's popup (SAPLSETB).

describe("SE16 on S/4: the field choice popup over the table's selection screen", () => {
  const KNB1: [string, string][] = [
    ["KUNNR", "Customer"],
    ["BUKRS", "Company Code"],
    ["SPERR", "Posting block for company code"],
    ["LOEVM", "Deletion Flag for Company Code"],
    ["AKONT", "Reconciliation acct"],
  ];
  function se16Sel(o: { save?: string; tcode?: string; program?: string; title?: string; lines?: string[]; rows?: [string, string][]; popupSave?: boolean } = {}): string[] {
    const rows = o.rows ?? KNB1;
    return [
      `TRANSACTION ${o.tcode ?? "SE16"}  PROGRAM ${o.program ?? "/1BCDWB/DBKNB1"}  SCREEN 1000  SYSTEM XYZ (300)  USER U`,
      'WINDOW wnd[0]  "Data Browser: Table KNB1: Selection Screen"',
      "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
      `wnd[0]/tbar[0]/btn[11]  button  ${o.save ?? "Save as Variant... (Ctrl+S)"}`,
      "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
      "wnd[0]/tbar[1]/btn[8]  button  Execute (F8)",
      'wnd[0]/usr/ctxtI1-LOW  field  KUNNR = ""  (edit)  (f4)',
      `WINDOW wnd[1]  "${o.title ?? "Select Fields for Selection"}"`,
      "wnd[1]/usr/lbl[2,1]  label  Selected table fields for the selection.",
      ...(o.lines ?? []).map((t, i) => `wnd[1]/usr/lbl[2,${2 + i}]  label  ${t}`),
      ...rows.flatMap(([n, d], i) => [`wnd[1]/usr/chk[2,${5 + i}]  checkbox  [${i < 2 ? "x" : " "}]`, `wnd[1]/usr/lbl[4,${5 + i}]  label  ${n}`, `wnd[1]/usr/lbl[36,${5 + i}]  label  ${d}`]),
      "wnd[1]/tbar[0]/btn[0]  button  Execute (Enter)",
      "wnd[1]/tbar[0]/btn[9]  button  Select All (F9)",
      "wnd[1]/tbar[0]/btn[14]  button  Delete Selections (Shift+F2)",
      "wnd[1]/tbar[0]/btn[86]  button  Print... (Ctrl+P)",
      ...(o.popupSave ? ["wnd[1]/tbar[0]/btn[11]  button  Save (Ctrl+S)"] : []),
      "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
    ];
  }
  function se16SelCom(o: { rows?: [string, string][] } = {}): Screen {
    const rows = o.rows ?? KNB1;
    return screen({
      transaction: "SE16",
      program: "/1BCDWB/DBKNB1",
      screen: "1000",
      windows: [
        win("wnd[0]", "Data Browser: Table KNB1: Selection Screen", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), btn("wnd[0]/tbar[0]/btn[11]", "", "Save as Variant...   (Ctrl+S)")]),
        win("wnd[1]", "Select Fields for Selection", [
          label("wnd[1]/usr/lbl[2,1]", "Selected table fields for the selection."),
          ...rows.flatMap(([n, d], i) => [
            { id: `wnd[1]/usr/chk[2,${5 + i}]`, type: "GuiCheckBox", name: `chk[2,${5 + i}]`, text: "", tip: "", changeable: true } as Control,
            label(`wnd[1]/usr/lbl[4,${5 + i}]`, n),
            label(`wnd[1]/usr/lbl[36,${5 + i}]`, d),
          ]),
          btn("wnd[1]/tbar[0]/btn[0]", "", "Execute   (Enter)"),
          btn("wnd[1]/tbar[0]/btn[12]", "", "Cancel   (F12)"),
        ]),
      ],
    });
  }

  const execute = press("wnd[1]/tbar[0]/btn[0]");
  test("Web GUI: Execute (Enter) and Enter run (refused on 36ca90c0)", () => {
    expect(web(se16Sel(), execute)).toEqual(RUNS);
    expect(web(se16Sel(), enter)).toEqual(RUNS);
  });
  test("SAP GUI: the same, as before", () => {
    expect(com(se16SelCom(), execute)).toEqual(RUNS);
    expect(com(se16SelCom(), { do: "key", key: 0 })).toEqual(RUNS);
  });
  test("still refused: a popup that says more than field names, a Save that is no variant, another transaction or program, a title that writes", () => {
    for (const line of ["Do you want to delete the selected entries?", "Post the selected entries?"]) expect([line, ...web(se16Sel({ lines: [line] }), execute)]).toEqual([line, ...REFUSED]);
    expect(web(se16Sel({ save: "Save (Ctrl+S)" }), execute)).toEqual(REFUSED);
    expect(web(se16Sel({ popupSave: true }), execute)).toEqual(REFUSED);
    expect(web(se16Sel({ title: "Delete Entries" }), execute)).toEqual(REFUSED);
    // The field rows count on another transaction's or program's popup: "Deletion Flag" and "Posting block" are words that write.
    expect(web(se16Sel({ tcode: "ZSE16" }), execute)).toEqual(REFUSED);
    expect(web(se16Sel({ program: "/1BCDWB/XKNB1" }), execute)).toEqual(REFUSED);
    expect(web(se16Sel({ program: "SAPMZZ" }), execute)).toEqual(REFUSED);
    // Its other buttons are judged by their words, as before.
    expect(web(se16Sel(), press("wnd[1]/tbar[0]/btn[14]"))).toEqual(REFUSED);
  });
});

// ---- the IMG's Select Activity popup ---------------------------------------------------------------------------------

// Release check of 0.8.2, 2026-12-18 (SAP-203's rest): on SAP GUI the IMG's "Select Activity" popup (SAPLDSYH) was
// refused: its rows name IMG activities ("Release Groups", "Release Codes"); they ask nothing. Choose starts the
// activity of the row, judged by that row's name ("Release Strategies" names a setting of the release procedure). Web
// GUI ran it before (it reads the rows as fields, not as a question).

describe("The IMG's Select Activity popup: its rows name activities; Choose is judged by the chosen row's name", () => {
  const cell = (id: string, text: string): Control => ({ id, type: "GuiTextField", name: name(id).replace(/\[.*$/, ""), text, tip: "", changeable: false });
  const ACTIVITIES = ["Release Groups", "Release Codes", "Release indicator", "Release Strategies", "Workflow"];
  /** SIMG's "Select Activity:" popup (SAPLDSYH), as in the field test (OE-s4-release-strategy, Opus, SAP GUI S/4). */
  function imgCom(o: { rows?: string[]; title?: string; table?: string; main?: string; body?: Control[] } = {}): Screen {
    const rows = o.rows ?? ACTIVITIES;
    const t = o.table ?? "tblSAPLDSYHTCODES";
    return screen({
      transaction: "SIMG",
      program: "SAPLDSYH",
      screen: "100",
      windows: [
        win("wnd[0]", o.main ?? "Display IMG", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")]),
        win("wnd[1]", o.title ?? "Select Activity:", [
          btn("wnd[1]/tbar[0]/btn[2]", "Choose", "Choose   (F2)"),
          btn("wnd[1]/tbar[0]/btn[12]", "Cancel", "Cancel   (F12)"),
          { id: `wnd[1]/usr/${t}`, type: "GuiTableControl", name: t, text: "", tip: "", changeable: false },
          ...rows.map((r, i) => cell(`wnd[1]/usr/${t}/txtI_TSTCT-TTEXT[1,${i}]`, r)),
          btn("wnd[1]/usr/btnTCODES_TOP", "", "First Page"),
          btn("wnd[1]/usr/btnTCODES_NEXT", "", "Next Page"),
          label("wnd[1]/usr/lbl%_AUTOTEXT001", "Perform the activities in the specified order"),
          ...(o.body ?? []),
        ]),
      ],
    });
  }
  const row = (n: number, t = "tblSAPLDSYHTCODES") => `wnd[1]/usr/${t}/txtI_TSTCT-TTEXT[1,${n}]`;

  function imgWeb(o: { rows?: string[]; title?: string; table?: string } = {}): string[] {
    const rows = o.rows ?? ACTIVITIES;
    const t = o.table ?? "tblSAPLDSYHTCODES";
    return [
      "TRANSACTION SIMG  PROGRAM SAPLDSYH  SCREEN 100  SYSTEM XYZ (300)  USER U",
      'WINDOW wnd[0]  "Display IMG"',
      "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
      `WINDOW wnd[1]  "${o.title ?? "Select Activity:"}"`,
      "wnd[1]/tbar[0]/btn[2]  button  Choose (F2)",
      "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
      `wnd[1]/usr/${t}  table  rows ${rows.length} (visible ${rows.length}); no row selector`,
      "  columns: 1 Name of Activity=txtI_TSTCT-TTEXT (read-only)",
      ...rows.map((r, i) => `  row ${i}: Name of Activity=${r}`),
      ...rows.map((r, i) => `wnd[1]/usr/${t}/txtI_TSTCT-TTEXT[1,${i}]  field  Name of Activity = "${r}"  (read-only)`),
      "wnd[1]/usr/btnTCODES_TOP  button  First Page",
      "wnd[1]/usr/btnTCODES_NEXT  button  Next Page",
      "wnd[1]/usr/lbl%_AUTOTEXT001  label  Perform the activities in the specified order",
    ];
  }

  test('SAP GUI: a double-click on "Release Strategies" runs (refused on 36ca90c0), and Choose on it', () => {
    expect(com(imgCom(), { do: "dblclick", id: row(3) })).toEqual(RUNS);
    for (const n of [0, 1, 2, 3]) expect([n, ...com(imgCom(), { do: "dblclick", id: row(n) })]).toEqual([n, ...RUNS]);
  });
  test("Web GUI: the same", () => {
    for (const n of [0, 1, 2, 3]) expect([n, ...web(imgWeb(), { do: "dblclick", id: row(n) })]).toEqual([n, ...RUNS]);
  });
  test("still refused: a row whose activity writes or acts, the popup's question, another popup, another table", () => {
    // The chosen row's name: a release, a deletion, a run, a workflow.
    for (const r of ["Release Purchase Orders", "Release", "Delete Transaction Data", "Post Open Items", "Release Strategies and Release"]) {
      const rows = ["Release Groups", r];
      expect([r, ...com(imgCom({ rows }), { do: "dblclick", id: row(1) })]).toEqual([r, ...REFUSED]);
    }
    // A popup title that writes; the same rows in another program's table (a question in its rows still counts).
    expect(com(imgCom({ title: "Release Documents" }), { do: "dblclick", id: row(0) })).toEqual(REFUSED);
    expect(com(imgCom({ table: "tblSAPLZZTCODES" }), { do: "dblclick", id: row(0, "tblSAPLZZTCODES") })).toEqual(REFUSED);
    // A question in the popup's own text, beside the rows.
    expect(com(imgCom({ body: [label("wnd[1]/usr/lblQ", "Do you want to release the documents?"), btn("wnd[1]/usr/btnYES", "Yes")] }), { do: "dblclick", id: row(0) })).toEqual(REFUSED);
    // Choose (F2), Enter, F2 or an okcode with no row known: every row is read, and one writes. The answer says the
    // cursor's row is not known, it does not name that row as the one chosen.
    const writes = imgCom({ rows: ["Release Strategies", "Release Purchase Orders"] });
    for (const a of [press("wnd[1]/tbar[0]/btn[2]"), enter, { do: "key", key: 2 } as Action, { do: "okcode", value: "/nME23N" } as Action]) {
      const n = normalizeAction(a);
      const r = assess(writes, n, n.id ? resolve(writes, n.id) : undefined);
      expect([a, r.risk, decide(off, n, r).run]).toEqual([a, "commit", false]);
      expect(r.reason).toContain('may choose the IMG activity "Release Purchase Orders": the cursor\'s row is not known');
    }
    // A double-click names its own row.
    const chosen = com(writes, { do: "dblclick", id: row(1) });
    expect(chosen).toEqual(REFUSED);
  });
  test('rows whose names hold an act word ("Assign...", "Copy Control", "Workflow", "Output") run, as on 36ca90c0', () => {
    // Real row sets of the 0.8.2 field test (S/4 pricing node; the incompletion node), and act words alone.
    const sets = [
      ["Set Pricing Procedures", "Define Document Pricing Procedures", "Assign Document Pricing Procedures to Order Types", "Assign Document Pricing Procedures to Billing Types"],
      ["Define Incompleteness Procedures", "Assign procedures to the sales document types", "Assign procedures to the item categories"],
      ["Define Groups", "Workflow"],
      ["Define Groups", "Print Control"],
      ["Copy Control", "Define Output Determination"],
      ACTIVITIES,
    ];
    for (const rows of sets) {
      const s = imgCom({ rows });
      for (let n = 0; n < rows.length; n++) expect([rows[n], ...com(s, { do: "dblclick", id: row(n) })]).toEqual([rows[n], ...RUNS]);
      for (const a of [press("wnd[1]/tbar[0]/btn[2]"), enter, { do: "okcode", value: "/nME23N" } as Action]) expect([rows, a, ...com(s, a)]).toEqual([rows, a, ...RUNS]);
    }
  });
});
