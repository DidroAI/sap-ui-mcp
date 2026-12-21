/**
 * Release check of 0.8.2, 2026-12-18, finding 2 (SAP-203's rest): reads still refused under SAP_WRITE=off. Synthetic
 * screens, built like the ones in the runs' transcripts. Each read is tested both ways: it runs, and a write next to it
 * is still refused.
 *
 * - Web GUI, ME23N's help viewer ("User Interface for the Purchase Order"): its link "Display Release Strategy" opens a
 *   page of the documentation. A link of an HTML viewer whose words only show something, on a screen that only displays.
 * - SAP GUI, the IMG's "Select Activity" popup (SAPLDSYH): its rows name IMG activities ("Release Groups", "Release
 *   Codes"); they ask nothing. Choose starts the activity of the row, judged by that row's name ("Release Strategies"
 *   names a setting of the release procedure). Web GUI ran it before (it reads the rows as fields, not as a question).
 * - Web GUI and SAP GUI, view maintenance's "Locked Data" popup: "can be displayed only. Do you want to display locked
 *   data?". Yes opens the data for display.
 * - Fiori, #SalesOrder-display?SalesOrder=<n>: the launchpad starts "*VA03 DYNP_NO1ST=1;DYNP_OKCODE=ENT2;VBAK-VBELN=<n>",
 *   VA03's Enter (ENT2) on its first screen, skipped.
 * - Web GUI on S/4, SE16's "Select Fields for Selection" opened from the table's selection screen (program
 *   /1BCDWB/DB<table>, Save as Variant in its toolbar): Execute (Enter) takes the ticked fields to the selection screen.
 *   SAP keeps that choice for the user (a new logon shows it), a personal setting, as with ECC's popup (SAPLSETB).
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action } from "../../src/core/types.js";
import { assessAction as fioriAssess, targetWrites } from "../../src/fiori/risk.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control, Screen } from "../../src/sapgui/facts.js";
import { resolve } from "../../src/sapgui/resolve.js";
import { assessAction as webAssess } from "../../src/webgui/assess.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const name = (id: string) => id.slice(id.lastIndexOf("/") + 1);
const btn = (id: string, text: string, tip = "", changeable = true): Control => ({ id, type: "GuiButton", name: name(id), text, tip, changeable });
const label = (id: string, text: string): Control => ({ id, type: "GuiLabel", name: name(id), text, tip: "", changeable: false });
const cell = (id: string, text: string): Control => ({ id, type: "GuiTextField", name: name(id).replace(/\[.*$/, ""), text, tip: "", changeable: false });
const viewer = (id: string, text = ""): Control => ({ id, type: "GuiShell", sub: "HTMLViewer", name: name(id), text, tip: "", changeable: false }) as Control;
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

// ---- (a) Web GUI: ME23N's help viewer -----------------------------------------------------------------------------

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

describe("Web GUI: a link of an HTML viewer that only shows something, on a screen that only displays", () => {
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

// ---- (a) the IMG's Select Activity popup ----------------------------------------------------------------------------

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

describe("The IMG's Select Activity popup: its rows name activities; Choose is judged by the chosen row's name", () => {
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

// ---- (b) the Locked Data popup ------------------------------------------------------------------------------------

/** SM30's "Locked Data" popup over OVAK (Web GUI ECC), as in the field test (OE-ecc-credit-col001, Fable). */
function lockedWeb(o: { lines?: string[]; title?: string; main?: string; tcode?: string } = {}): string[] {
  const lines = o.lines ?? ["The data is locked by user SOMEONE and can be", "displayed only.", "Do you want to display locked data?"];
  return [
    `TRANSACTION ${o.tcode ?? "OVAK"}  PROGRAM SAPMSVMA  SCREEN 101  SYSTEM XYZ (800)  USER U`,
    `WINDOW wnd[0]  "${o.main ?? "Edit Table Views: Initial Screen"}"`,
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    `WINDOW wnd[1]  "${o.title ?? "Locked Data"}"`,
    "wnd[1]/usr/cntlHTML_CONTROL_CON/shell  html-viewer",
    ...lines.map((l) => `  ${l}`),
    'wnd[1]/usr/txtICON_POPUP_TYPE  label  icon "Question"',
    "wnd[1]/usr/btnBUTTON_1  button  Yes",
    "wnd[1]/usr/btnBUTTON_2  button  No",
    "wnd[1]/usr/btnBUTTON_3  button  Info",
  ];
}
const LOCKED_DE = ["Die Daten sind durch Benutzer SOMEONE gesperrt und können nur", "angezeigt werden.", "Gesperrte Daten anzeigen?"];
const yes = press("wnd[1]/usr/btnBUTTON_1");

describe('"Locked Data": Yes to "can be displayed only. Do you want to display locked data?" opens it for display', () => {
  test("Web GUI: Yes runs, in English and German (refused on 36ca90c0)", () => {
    expect(web(lockedWeb(), yes)).toEqual(RUNS);
    expect(web(lockedWeb({ lines: LOCKED_DE, title: "Gesperrte Daten", main: "Tabellensichten pflegen: Einstiegsbild" }), yes, "DE")).toEqual(RUNS);
    // No and Info, as before.
    expect(web(lockedWeb(), press("wnd[1]/usr/btnBUTTON_2"))).toEqual(RUNS);
  });
  test("SAP GUI: Yes runs where the question is read; refused where the viewer is not read (by design)", () => {
    const s = (texts: string[], viewerText?: string) =>
      screen({
        transaction: "OVAK",
        program: "SAPLSPO1",
        windows: [
          win("wnd[0]", "Edit Table Views: Initial Screen", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")]),
          win("wnd[1]", "Locked Data", [
            ...(viewerText !== undefined ? [viewer("wnd[1]/usr/cntlHTML_CONTROL_CON/shell", viewerText)] : texts.map((t, i) => label(`wnd[1]/usr/txtSPOP-TEXTLINE${i + 1}`, t))),
            btn("wnd[1]/usr/btnBUTTON_1", "Yes"),
            btn("wnd[1]/usr/btnBUTTON_2", "No"),
          ]),
        ],
      });
    expect(com(s(["The data is locked by user SOMEONE and can be displayed only.", "Do you want to display locked data?"]), yes)).toEqual(RUNS);
    expect(com(s([], ""), yes)[1]).toBe(false);
  });
  test("still refused: Yes to a question that changes data, a second question, a popup that does not say display only", () => {
    for (const lines of [
      ["The data is locked by user SOMEONE and can be displayed only.", "Do you want to delete the locked data?"],
      ["The data is locked by user SOMEONE.", "Do you want to unlock the data?"],
      ["The data is locked by user SOMEONE and can be displayed only.", "Do you want to display locked data?", "Save your changes first?"],
      ["The data is locked by user SOMEONE and can be displayed only.", "Do you want to display and change locked data?"],
      ["The data is locked by user SOMEONE and can be displayed only.", "Do you want to display locked data and post?"],
      ["Data was changed.", "Do you want to save the data?"],
      ["Do you want to display the locked data?"],
      ["The data is locked by user SOMEONE.", "Do you want to display locked data?", "Release the lock?"],
    ])
      expect([lines.join(" "), ...web(lockedWeb({ lines }), yes)]).toEqual([lines.join(" "), ...REFUSED]);
    // A title that writes.
    expect(web(lockedWeb({ title: "Release Locked Data" }), yes)).toEqual(REFUSED);
    // German: a question that changes the data.
    expect(web(lockedWeb({ lines: ["Die Daten sind durch Benutzer SOMEONE gesperrt und können nur angezeigt werden.", "Gesperrte Daten löschen?"], title: "Gesperrte Daten" }), yes, "DE")).toEqual(REFUSED);
    // A language the tables do not cover.
    expect(web(lockedWeb(), yes, "JA")).toEqual(REFUSED);
  });
});

// ---- (c) Fiori: #SalesOrder-display ---------------------------------------------------------------------------------

describe("Fiori: the launchpad's start of VA03 with Enter on its skipped first screen", () => {
  const open = (app: string): [string, boolean] => {
    const a = normalizeAction({ do: "open", app });
    const r = fioriAssess(a, undefined);
    return [r.risk, decide(off, a, r, false, "fiori", "tab").run];
  };
  test("the target of #SalesOrder-display?SalesOrder=5636 runs (refused on 36ca90c0)", () => {
    for (const url of [
      "/sap/bc/gui/sap/its/webgui;~sysid=XYZ;~service=3200?~transaction=*VA03 DYNP_NO1ST=1;DYNP_OKCODE=ENT2;VBAK-VBELN=5636",
      "/sap/bc/gui/sap/its/webgui?%7etransaction=*VA03%20DYNP_NO1ST%3d1%3bDYNP_OKCODE%3dENT2%3bVBAK-VBELN%3d5636&sap-client=300",
      "/sap/bc/gui/sap/its/webgui?~transaction=%2aVA03%2520DYNP_NO1ST%253d1%253bDYNP_OKCODE%253dENT2%253bVBAK-VBELN%253d5636%253b",
      "/sap/bc/gui/sap/its/webgui?~transaction=*VA03 VBAK-VBELN=5636;DYNP_OKCODE=ENT2;",
      "/sap/bc/gui/sap/its/webgui?~transaction=*VA23 DYNP_NO1ST=1;DYNP_OKCODE=ENT2;VBAK-VBELN=20000001",
    ])
      expect([url, targetWrites(url)]).toEqual([url, undefined]);
    expect(open("#Shell-startGUI?sap-ui2-tcode=*VA03%20DYNP_NO1ST=1;DYNP_OKCODE=ENT2;VBAK-VBELN=5636")).toEqual(["navigate", true]);
  });
  test("still refused: another function code, a transaction that changes, two codes, ENT2 on another display transaction", () => {
    for (const t of [
      "*VA03 DYNP_NO1ST=1;DYNP_OKCODE=SICH;VBAK-VBELN=5636",
      "*VA03 DYNP_NO1ST=1;DYNP_OKCODE=AEND;VBAK-VBELN=5636",
      "*VA03 DYNP_OKCODE=ENT2;DYNP_OKCODE=SICH;VBAK-VBELN=5636",
      "*VA03 DYNP_OKCODE=ENT2;BDC_OKCODE=SICH",
      "*VA03 DYNP_NO1ST=1;DYNP_OKCODE=ENT2X",
      "*VA03 DYNP_NO1ST=2;DYNP_OKCODE=ENT2",
      "*VA02 DYNP_NO1ST=1;DYNP_OKCODE=ENT2;VBAK-VBELN=5636",
      "*VA01 DYNP_NO1ST=1;DYNP_OKCODE=ENT2",
      "*ME23N DYNP_NO1ST=1;DYNP_OKCODE=ENT2",
      "*MMPURPAMEPO DYNP_NO1ST=1;DYNP_OKCODE=ONLI;UITYPE=advanced;",
      "*VA03 DYNP_NO1ST=1;",
    ]) {
      const url = `/sap/bc/gui/sap/its/webgui?~transaction=${t}`;
      expect([t, targetWrites(url)]).toEqual([t, expect.stringContaining("function code")]);
    }
    expect(open("#Shell-startGUI?sap-ui2-tcode=*VA02%20DYNP_NO1ST=1;DYNP_OKCODE=ENT2;VBAK-VBELN=5636")).toEqual(["commit", false]);
  });
});

// ---- (d) Web GUI on S/4: SE16's field choice over the selection screen ---------------------------------------------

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

describe("SE16 on S/4: the field choice popup over the table's selection screen", () => {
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
