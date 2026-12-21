/**
 * Field test of 2026-12-16 (SAP-154): reads still refused under SAP_WRITE=off, in the Haiku field test and the open
 * consultant tasks of Opus 5.5 and Fable 5.2. Synthetic screens, built like the ones in the runs' transcripts. Each
 * read is tested both ways: it runs, and a write next to it (another word, another program, a screen that changes,
 * Save on offer) is still refused.
 *
 * Now run:
 * - SE09 "Display request/task": two nouns joined by "/" after a display verb are one object shown.
 * - SM36 "Own jobs" (tooltip "A list of all your jobs"), STMS "Transport Routes", SM66 "Active Work Processes Only":
 *   whole labels. SM59 "Connection Test" stays refused (#179: it starts a program, sends a request or logs on).
 * - XD02 "Company Code Data" (SAP GUI): a data view of the customer master (Web GUI took it by its Goto menu twin).
 * - SM30 "Display View "Release Strategies": Details": a commit word in the quoted view name names the view.
 * - CR03's value help, "Selection of Input Help": its buttons choose a search help.
 * - FB03's "Document Header" popup: Enter named "Continue/Confirm" over a screen that only displays.
 * - OVA2 (SM30): Yes on "Cancel Entry" / "Exit editing?" leaves the entry without saving (Web GUI reads the question).
 * - SM37 (Web GUI): click or press on a line of a classic list, judged as F2 there.
 * - Fiori: an address that starts a display transaction with "*" alone (ME23N), Enter in a search field by its type,
 *   the delete icon of a token in a field (SAP-78).
 * - Web Dynpro: "Delete Condition", "Clear", "Reset" of a search's select options (SAP-152).
 *
 * Texts: F8 with no button says it executes only on a selection screen, and that Enter goes on from an initial screen.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { safeText } from "../../src/core/safe-text.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { actWord, displayTitle } from "../../src/core/words.js";
import { assessAction as fioriAssess, assessControl, targetWrites } from "../../src/fiori/risk.js";
import { type ControlFacts, ui5Control } from "../../src/fiori/ui5.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control, Screen } from "../../src/sapgui/facts.js";
import { resolve } from "../../src/sapgui/resolve.js";
import type { WdaControl, WdaPage, WdaWindow } from "../../src/webdynpro/page.js";
import { assessPress } from "../../src/webdynpro/risk.js";
import { assessAction as webAssess } from "../../src/webgui/assess.js";
import { FakeControl, installPage, removePage } from "../helpers/fiori-fixtures.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const name = (id: string) => id.slice(id.lastIndexOf("/") + 1);
const btn = (id: string, text: string, tip = "", changeable = true): Control => ({ id, type: "GuiButton", name: name(id), text, tip, changeable });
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

/** A Web GUI screen: its header, its system toolbar (Back, and Save when `save`), then the lines given. */
const webScreen = (tcode: string, program: string, title: string, lines: string[], save = false): string[] => [
  `TRANSACTION ${tcode}  PROGRAM ${program}  SCREEN 100  SYSTEM S4H (300)  USER U`,
  `WINDOW wnd[0]  "${title}"`,
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  ...(save ? ["wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)"] : []),
  ...lines,
];

// ---- Labels: SE09, SM36, STMS, SM66 ------------------------------------------------------------------------------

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

// ---- XD02: the customer master's data views (SAP GUI) ------------------------------------------------------------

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

// ---- SM30: a display view whose name holds a commit word ---------------------------------------------------------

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

// ---- CR03: the value help's choice of search help ----------------------------------------------------------------

describe("CR03: Selection of Input Help chooses a search help", () => {
  const cr03 = (text: string, id = "wnd[1]/usr/btnG_SELONE_STATE-BUTTON_TEXT[3,0]"): Screen =>
    screen({
      transaction: "CR03",
      program: "SAPLCRA0",
      windows: [
        win("wnd[0]", "Display Work Center: Initial Screen", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), field("wnd[0]/usr/ctxtRC68A-WERKS", "1000")]),
        win("wnd[1]", "Selection of Input Help", [btn("wnd[1]/usr/btnG_SELONE_STATE-BUTTON_TEXT[0,0]", "Planning nodes: work center", "Search help last chosen"), btn(id, text), btn("wnd[1]/tbar[0]/btn[12]", "", "Cancel   (F12)")]),
      ],
    });
  const cr03Web = (text: string) => [
    "TRANSACTION CR03  PROGRAM SAPLCRA0  SCREEN 100  SYSTEM ABA (800)  USER U",
    'WINDOW wnd[0]  "Display Work Center: Initial Screen"',
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    'WINDOW wnd[1]  "Selection of Input Help"',
    "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
    `wnd[1]/usr/btnG_SELONE_STATE-BUTTON_TEXT[3,0]  button  ${text}`,
  ];
  test("Web GUI: the same", () => {
    expect(web(cr03Web("Name of work center"), press("btnG_SELONE_STATE-BUTTON_TEXT[3,0]"))).toEqual(RUNS);
    expect(web(cr03Web("Delete personal list"), press("btnG_SELONE_STATE-BUTTON_TEXT[3,0]"))).toEqual(REFUSED);
    expect(web(cr03Web("Print work centers"), press("btnG_SELONE_STATE-BUTTON_TEXT[3,0]"))).toEqual(REFUSED);
  });
  test("each search help's button runs", () => {
    for (const text of ["Name of work center", "Work Center Category", "OrgStructure at Work Center"]) expect([text, ...com(cr03(text), press("wnd[1]/usr/btnG_SELONE_STATE-BUTTON_TEXT[3,0]"))]).toEqual([text, ...RUNS]);
    expect(com(cr03("Name of work center"), press("wnd[1]/usr/btnG_SELONE_STATE-BUTTON_TEXT[0,0]"))).toEqual(RUNS);
  });
  test("still refused: a word that writes or acts, another button of the popup, the same name on the main window", () => {
    expect(com(cr03("Delete personal list"), press("wnd[1]/usr/btnG_SELONE_STATE-BUTTON_TEXT[3,0]"))).toEqual(REFUSED);
    expect(com(cr03("Print work centers"), press("wnd[1]/usr/btnG_SELONE_STATE-BUTTON_TEXT[3,0]"))).toEqual(REFUSED);
    expect(com(cr03("Name of work center", "wnd[1]/usr/btnOTHER"), press("wnd[1]/usr/btnOTHER"))).toEqual(REFUSED);
    const main = screen({ transaction: "ZX01", program: "SAPMZX01", windows: [win("wnd[0]", "Maintain Things", [btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)"), btn("wnd[0]/usr/btnG_SELONE_STATE-BUTTON_TEXT[0,0]", "Name of work center")])] });
    expect(com(main, press("wnd[0]/usr/btnG_SELONE_STATE-BUTTON_TEXT[0,0]"))).toEqual(REFUSED);
  });
});

// ---- FB03: Continue/Confirm of the Document Header popup ---------------------------------------------------------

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

// ---- OVA2 (SM30): Yes on "Cancel Entry" / "Exit editing?" --------------------------------------------------------

describe('OVA2: Yes on "Cancel Entry" leaves the entry without saving (Web GUI)', () => {
  const cancelEntry = (lines = ["Restrictions are obligatory.", "Exit editing?"], title = "Cancel Entry") => [
    "TRANSACTION SM30  PROGRAM SAPMSVMA  SCREEN 100  SYSTEM S4H (300)  USER U",
    'WINDOW wnd[0]  "Table View Maintenance: Initial Screen"',
    'wnd[0]/usr/ctxtVIEWNAME  field  Table/View = "V_TVUVF"  (read-only)  (f4)',
    `WINDOW wnd[1]  "${title}"`,
    "wnd[1]/usr/cntlHTML_CONTROL_CON/shell  html-viewer",
    ...lines.map((l) => `  ${l}`),
    "wnd[1]/usr/txtICON_POPUP_TYPE  label  Question",
    "wnd[1]/usr/btnBUTTON_1  button  Yes",
    "wnd[1]/usr/btnBUTTON_2  button  No",
  ];
  test("Yes and No run", () => {
    expect(web(cancelEntry(), press("btnBUTTON_1"))).toEqual(RUNS);
    expect(web(cancelEntry(), press("btnBUTTON_2"))).toEqual(RUNS);
    expect(web(cancelEntry(["Bearbeitung abbrechen?"], "Erfassung abbrechen"), press("btnBUTTON_1"), "DE")).toEqual(RUNS);
  });
  test("still refused: a question that saves or cancels a document, a viewer with no question", () => {
    expect(web(cancelEntry(["Save the changes and exit editing?"]), press("btnBUTTON_1"))).toEqual(REFUSED);
    expect(web(cancelEntry(["Cancel billing document 90000001?"]), press("btnBUTTON_1"))).toEqual(REFUSED);
    expect(web(cancelEntry([]), press("btnBUTTON_1"))).toEqual(REFUSED);
    expect(web(cancelEntry(["Exit editing?"], "Post Entry"), press("btnBUTTON_1"))).toEqual(REFUSED);
  });
});

// ---- F8 with no button: the refusal says what goes on instead ----------------------------------------------------

describe("F8 with no button (ME13, VF05): nothing was sent, and the answer says what goes on instead", () => {
  test("SAP GUI and Web GUI", () => {
    const me13 = screen({ transaction: "ME13", program: "SAPMM06I", windows: [win("wnd[0]", "Display Info Record: Initial Screen", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), field("wnd[0]/usr/ctxtEINA-INFNR", "5300000558")])] });
    const k = normalizeAction({ do: "key", key: "F8" });
    const a: Assessment = assess(me13, k, undefined);
    expect(a.reason).toContain("Enter goes on");
    const v = decide(off, k, a);
    expect(v.run).toBe(false);
    if (!v.run) expect(v.refused).toStartWith("nothing was sent:");
    const vf05 = webScreen("VF05", "SAPMV65A", "List of Billing Documents", ['wnd[0]/usr/ctxtFACOM-KUNDE  field  Payer = "484"  (edit)  (f4)']);
    const w = webAssess(k, vf05.join("\n"), [], { language: "EN" });
    expect(w.risk).toBe("commit");
    expect(w.reason).toContain('sap_look {"id":"mbar"}');
    expect(decide(off, k, w).run).toBe(false);
  });
});

// ---- SM37: click on a line of a classic list (Web GUI) -----------------------------------------------------------

describe("SM37: click or press on a line of a classic list (Web GUI)", () => {
  const list = (f2 = "Job Details (F2)") =>
    webScreen("SM37", "SAPLBTCH", "Job Overview", [
      `wnd[0]/tbar[1]/btn[2]  button  ${f2}`,
      "wnd[0]/tbar[1]/btn[14]  button  Delete (Shift+F2)",
      "wnd[0]/usr  list  7 rows (visible 6, below 13 title rows; scroll for the others)",
      "  row 0: Job Name {1} | Spool {2}",
      "  row 1: SAP_REORG_JOBS {1} | {2}",
    ]);
  test("it runs, judged as F2 on that line", () => {
    expect(web(list(), { do: "click", id: "usr", row: 1, col: "1" })).toEqual(RUNS);
    expect(web(list(), { do: "press", id: "usr", row: 1 })).toEqual(RUNS);
  });
  test("still refused: F2 that writes there, and a click on the list with no line", () => {
    expect(web(list("Release (F2)"), { do: "click", id: "usr", row: 1, col: "1" })).toEqual(REFUSED);
    expect(web(list(), { do: "click", id: "usr" })).toEqual(REFUSED);
  });
});

// ---- Fiori: ME23N's address, a search field, a token's delete icon ----------------------------------------------

describe("Fiori: a display transaction started with * alone (Display Purchase Order Advanced, ME23N)", () => {
  const open = (app: string): [string, boolean] => {
    const a = normalizeAction({ do: "open", app });
    const r = fioriAssess(a, undefined);
    return [r.risk, decide(off, a, r, false, "fiori", "tab").run];
  };
  test("the address and the launchpad's target run", () => {
    expect(open("#Shell-startGUI?sap-ui2-tcode=*ME23N")).toEqual(["navigate", true]);
    expect(open("#Shell-startGUI?sap-ui2-tcode=%2AME23N&sap-system=LOCAL")).toEqual(["navigate", true]);
    for (const url of ["/sap/bc/gui/sap/its/webgui?~transaction=*ME23N&sap-client=300", "#Shell-startGUI?sap-ui2-tcode=*VA03", "#Shell-startGUI?sap-ui2-tcode=*ME23N&uitype=advanced"]) expect([url, targetWrites(url)]).toEqual([url, undefined]);
  });
  test("still refused: a function code or a field after it, another transaction, an escaped join", () => {
    for (const app of [
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%20DYNP_OKCODE=SICH",
      "#Shell-startGUI?sap-ui2-tcode=*ME22N",
      "#Shell-startGUI?sap-ui2-tcode=*VA02%20VBAK-VBELN=1",
      "#Shell-startGUI?sap-ui2-tcode=*SA38",
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%26DYNP_OKCODE=SICH",
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%2526DYNP_OKCODE%253DSICH",
    ])
      expect([app, ...open(app)]).toEqual([app, "commit", false]);
    expect(targetWrites("/sap/bc/gui/sap/its/webgui?~transaction=*ME22N")).toContain("function code");
  });
});

describe("Fiori: Enter in a search field searches, by its type", () => {
  const search = (handlers: string[], o: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.SearchField", id: "ItemsFacet::Table::Toolbar::SearchField", text: "", search: true, enterHandlers: handlers, ...o });
  const run = (f: ControlFacts, raw: Action): [string, boolean] => {
    const a = normalizeAction(raw);
    const r = raw.do === "key" ? fioriAssess(a, undefined, { language: "EN", focused: f }) : fioriAssess(a, f, { language: "EN" });
    return [r.risk, decide(off, a, r, false, "fiori", "tab").run];
  };
  test("a minified or unnamed handler searches (Fiori elements' table search)", () => {
    for (const h of ["et", "(anonymous)", "onSubmit"]) {
      expect([h, ...run(search([h]), { do: "set", id: "SearchField", value: "Seat" })]).toEqual([h, ...RUNS]);
      expect([h, ...run(search([h]), { do: "key", key: "Enter" })]).toEqual([h, ...RUNS]);
    }
  });
  test("still refused: a handler named for a write, and an input that is no search field", () => {
    expect(run(search(["onPostItems"]), { do: "key", key: "Enter" })).toEqual(REFUSED);
    expect(run(search(["onSearchAndRelease"]), { do: "set", id: "SearchField", value: "x" })).toEqual(REFUSED);
    expect(run({ type: "sap.m.Input", id: "scan", text: "", field: true, enterHandlers: ["et"] }, { do: "key", key: "Enter" })).toEqual(REFUSED);
  });
});

describe("Fiori: the delete icon of a token in a field (SAP-78)", () => {
  const icon = (o: Partial<ControlFacts> = {}): ControlFacts => ({
    type: "sap.ui.core.Icon",
    id: "app::List--fe::FilterBar::SalesOrderManage::FilterField::OverallDeliveryStatus-inner-token-__clone233-__tokenizer68-0-icon",
    text: "Remove",
    handlers: ["_tokenIconPress"],
    inFilterBar: true,
    tokenOfField: true,
    ...o,
  });
  const fiori = (f: ControlFacts): [string, boolean] => {
    const r = assessControl(f, { language: "EN" });
    return [r.risk, decide(off, normalizeAction({ do: "press", id: f.id } as Action), r, false, "fiori", "tab").run];
  };
  test("it runs, in a filter bar and in a field of a form", () => {
    expect(fiori(icon())).toEqual(RUNS);
    expect(fiori(icon({ inFilterBar: false, handlers: ["(anonymous)"] }))).toEqual(RUNS);
  });
  describe("the reader says which icon is a token's in a field", () => {
    afterEach(removePage);
    const page = (outer: FakeControl | null) => {
      const tokenizer = new FakeControl({ type: "sap.m.Tokenizer", id: "__tokenizer68", isA: ["sap.m.Tokenizer"], ...(outer ? { parent: outer } : {}) });
      const token = new FakeControl({ type: "sap.m.Token", id: "__tokenizer68-0", isA: ["sap.m.Token"], parent: tokenizer, props: { text: "Not Delivered" } });
      const del = new FakeControl({ type: "sap.ui.core.Icon", id: "__tokenizer68-0-icon", isA: ["sap.ui.core.Icon"], parent: token, props: { src: "sap-icon://decline" }, methods: { getTooltip_AsString: () => "Remove" } });
      installPage([...(outer ? [outer] : []), tokenizer, token, del]);
      return ui5Control({ handle: "__tokenizer68-0-icon", op: "facts" }).facts;
    };
    test("in a MultiInput: tokenOfField", () => {
      const input = new FakeControl({ type: "sap.ui.mdc.field.FieldMultiInput", id: "OverallDeliveryStatus-inner", isA: ["sap.m.MultiInput", "sap.m.InputBase"] });
      expect(page(input)?.tokenOfField).toBe(true);
    });
    test("a tokenizer alone, or in a list: not", () => {
      expect(page(null)?.tokenOfField).toBeUndefined();
      expect(page(new FakeControl({ type: "sap.m.CustomListItem", id: "item", isA: ["sap.m.ListItemBase"] }))?.tokenOfField).toBeUndefined();
    });
  });
  test("still refused: Remove anywhere else (a token not in a field, a list item's icon, a button)", () => {
    expect(fiori(icon({ tokenOfField: false }))).toEqual(REFUSED);
    const { tokenOfField: _t, ...noToken } = icon({ inFilterBar: false });
    expect(fiori(noToken)).toEqual(REFUSED);
    expect(fiori({ type: "sap.m.Button", id: "app::Object--items-remove", text: "Remove", buttonType: "Default" })).toEqual(REFUSED);
    expect(fiori({ type: "sap.m.Button", id: "app::Object--tokenRemove", text: "Remove", tokenOfField: true })).toEqual(REFUSED);
  });
});

// ---- Web Dynpro: a search's select options change their conditions (SAP-152) -------------------------------------

const SELOPT = "wd_select_options_20.s_epm_fpm_po.fpm_search_uibb_epm_po_ovp_search_cfg_00_.sel_opts";
const wdaRisk = (c: Partial<WdaControl>, w: Partial<WdaWindow> = {}, language = "EN"): [string, boolean] => {
  const control = { kind: "button", sid: "", label: "", states: [], dom: "x", ...c } as WdaControl;
  const window = { name: "main", title: "Search: Purchase Orders", ...w, controls: [...(w.controls ?? []), control] } as WdaWindow;
  const page = { windows: window.name === "main" ? [window] : [{ name: "main", title: "Search: Purchase Orders", controls: [] }, window], ms: 0 } as WdaPage;
  const r = assessPress(control, window, page, { language });
  return [r.risk, decide(off, normalizeAction({ do: "press", id: control.sid || "x" }), r, false, "webdynpro", "tab").run];
};
const adapt: Partial<WdaWindow> = { name: "popup1", title: "Adapt Filters" };

describe("Web Dynpro: Delete Condition, Clear and Reset of a search's select options", () => {
  test("they run", () => {
    expect(wdaRisk({ kind: "link", sid: `${SELOPT}:v_select_options.lnk_remove_single_2`, label: "Delete Condition" })).toEqual(RUNS);
    expect(wdaRisk({ sid: `${SELOPT}:v_filter_fiori3.btn_clear`, label: "Clear" }, adapt)).toEqual(RUNS);
    expect(wdaRisk({ sid: `${SELOPT}:v_filter_fiori3.btn_reset`, label: "Reset" }, adapt)).toEqual(RUNS);
    expect(wdaRisk({ kind: "link", sid: `${SELOPT}:v_select_options.lnk_remove_single_2`, label: "Bedingung löschen" }, {}, "DE")).toEqual(RUNS);
  });
  test("still refused: outside the select options, a saved search, another word, the same words in a language not covered", () => {
    expect(wdaRisk({ sid: "fpm_search_uibb_x.s_epm_fpm_po.fpm_search_uibb_epm_po_ovp_search_cfg_00_:v_organize.btn_clear", label: "Clear" }, adapt)).toEqual(REFUSED);
    expect(wdaRisk({ kind: "link", sid: "fpm_list_uibb.s_epm_fpm_po:list.lnk_remove", label: "Delete Condition" })).toEqual(REFUSED);
    expect(wdaRisk({ sid: `${SELOPT}:v_filter_fiori3.btn_delete`, label: "Delete Saved Search" }, adapt)).toEqual(REFUSED);
    expect(wdaRisk({ sid: `${SELOPT}:v_filter_fiori3.btn_clear`, label: "Clear and Save" }, adapt)).toEqual(REFUSED);
    expect(wdaRisk({ sid: `${SELOPT}:v_filter_fiori3.btn_clear`, label: "Clear Purchase Orders" }, adapt)).toEqual(REFUSED);
    expect(wdaRisk({ kind: "link", sid: `${SELOPT}:v_select_options.lnk_remove_single_2`, label: "Delete Condition" }, {}, "IT")).toEqual(REFUSED);
  });
});

// ---- Review of #222: what the second pass must still refuse -------------------------------------------------------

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

describe('review: "exit editing" only, and only when the popup names no document', () => {
  const REVERSALS: [string, string[]][] = [
    ["Cancel Billing Document", ["Billing document 90000001 will be cancelled.", "Stop processing?"]],
    ["Cancel Document", ["Cancel document 90000001 and exit processing?"]],
    ["Cancel Invoice", ["Cancel invoice 5105600101? Leave processing?"]],
    ["Cancel Document", ["Cancel document 4711? Exit processing?"]],
    ["Cancel Invoice", ["Do you want to cancel processing?"]],
    ["Cancel Document", ["Cancel document 4711? Exit editing?"]],
    ["Cancel Billing Document", ["Cancel billing document? Exit editing?"]],
  ];
  const webPopup = (title: string, lines: string[], viewer: boolean) => [
    "TRANSACTION VF11  PROGRAM SAPMV60A  SCREEN 100  SYSTEM S4H (300)  USER U",
    'WINDOW wnd[0]  "Cancel Billing Document"',
    `WINDOW wnd[1]  "${title}"`,
    ...(viewer ? ["wnd[1]/usr/cntlHTML_CONTROL_CON/shell  html-viewer", ...lines.map((l) => `  ${l}`)] : lines.map((l, i) => `wnd[1]/usr/lblTEXT${i}  label  ${l}`)),
    "wnd[1]/usr/btnBUTTON_1  button  Yes",
    "wnd[1]/usr/btnBUTTON_2  button  No",
  ];
  const sapPopup = (title: string, lines: string[]): Screen =>
    screen({
      transaction: "VF11",
      program: "SAPMV60A",
      windows: [
        win("wnd[0]", "Cancel Billing Document", [btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)")]),
        win("wnd[1]", title, [
          ...lines.map((l, i): Control => ({ id: `wnd[1]/usr/txtSPOP-TEXTLINE${i + 1}`, type: "GuiTextField", name: `SPOP-TEXTLINE${i + 1}`, text: l, tip: "", changeable: false })),
          btn("wnd[1]/usr/btnSPOP-OPTION1", "Yes"),
          btn("wnd[1]/usr/btnSPOP-OPTION2", "No"),
        ]),
      ],
    });
  test("Yes on a reversal question with an exit phrase is refused (SAP GUI, Web GUI labels and HTML viewer)", () => {
    for (const [title, lines] of REVERSALS) {
      expect([title, lines, ...com(sapPopup(title, lines), press("wnd[1]/usr/btnSPOP-OPTION1"))]).toEqual([title, lines, ...REFUSED]);
      for (const viewer of [true, false]) expect([title, lines, viewer, ...web(webPopup(title, lines, viewer), press("btnBUTTON_1"))]).toEqual([title, lines, viewer, ...REFUSED]);
    }
  });
  test("OVA2's Cancel Entry / Exit editing? still runs on Web GUI", () => {
    expect(web(webPopup("Cancel Entry", ["Restrictions are obligatory.", "Exit editing?"], true), press("btnBUTTON_1"))).toEqual(RUNS);
  });
});

describe("review: Web Dynpro select options, whole labels only", () => {
  test("a label with another word is refused", () => {
    for (const label of ["Delete Condition and Release", "Delete Conditions, Send", "Delete Saved Search Condition", "Delete Pricing Condition", "Clear Draft", "Clear Conditions and Save", "Delete Condition and Post"])
      expect([label, ...wdaRisk({ kind: "link", sid: `${SELOPT}:v_x.btn_x`, label })]).toEqual([label, ...REFUSED]);
  });
  test("the whole labels still run", () => {
    for (const label of ["Delete Condition", "Remove Conditions", "Clear All", "Reset"]) expect([label, ...wdaRisk({ kind: "link", sid: `${SELOPT}:v_x.btn_x`, label })]).toEqual([label, ...RUNS]);
  });
});

describe("review: F8 with a popup open names the popup", () => {
  test("SAP GUI and Web GUI: the answer says to answer or close the popup first", () => {
    const s = screen({
      transaction: "MMBE",
      program: "RMMMBESTN",
      screen: "1000",
      windows: [
        win("wnd[0]", "Stock Overview: Company Code/Plant/Storage Location/Batch", [btn("wnd[0]/tbar[1]/btn[8]", "", "Execute   (F8)")]),
        win("wnd[1]", "Storage Location 500 Entries", [btn("wnd[1]/tbar[0]/btn[12]", "", "Cancel   (F12)")]),
      ],
    });
    const k = normalizeAction({ do: "key", key: "F8" });
    const a = assess(s, k, undefined);
    expect(a.risk).toBe("commit");
    expect(a.reason).toContain('open popup "Storage Location 500 Entries"');
    expect(a.reason).not.toContain("initial screen");
    const v = [
      "TRANSACTION MMBE  PROGRAM RMMMBESTN  SCREEN 1000  SYSTEM S4H (300)  USER U",
      'WINDOW wnd[0]  "Stock Overview"',
      "wnd[0]/tbar[1]/btn[8]  button  Execute (F8)",
      'WINDOW wnd[1]  "Storage Location 500 Entries"',
      "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
    ];
    const w = webAssess(k, v.join("\n"), [], { language: "EN" });
    expect(w.risk).toBe("commit");
    expect(w.reason).toContain('open popup "Storage Location 500 Entries"');
    expect(w.reason).not.toContain("initial screen");
  });
});

describe("review: select, click and press on a line of a classic list get one answer (SM37)", () => {
  const list = (f2: string) =>
    webScreen("SM37", "SAPLBTCH", "Job Overview", [`wnd[0]/tbar[1]/btn[2]  button  ${f2}`, "wnd[0]/usr  list  2 rows", "  row 0: Job Name {1}", "  row 1: SAP_REORG_JOBS {1}"]);
  test("each is judged as F2", () => {
    for (const d of ["select", "click", "press"] as const) {
      expect([d, ...web(list("Choose (F2)"), { do: d, id: "usr", row: 1, col: "1" })]).toEqual([d, ...RUNS]);
      expect([d, ...web(list("Release (F2)"), { do: d, id: "usr", row: 1, col: "1" })]).toEqual([d, ...REFUSED]);
      expect([d, ...web(list("Spool (F2)"), { do: d, id: "usr", row: 1, col: "1" })]).toEqual([d, ...REFUSED]);
    }
  });
});

describe("review: a refused launchpad target names the address it resolved to", () => {
  test("targetWrites says the address", () => {
    expect(targetWrites("/sap/bc/gui/sap/its/webgui?~transaction=*ME23N%20DYNP_OKCODE=SICH")).toContain("~transaction=*ME23N%20DYNP_OKCODE=SICH");
  });
});
