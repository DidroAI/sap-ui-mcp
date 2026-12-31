/**
 * Yes on a popup's question, with writes off: where the question only leaves without saving ("Cancel Entry", "Exit
 * editing?") or only displays ("Locked Data", ST05's "Trace may be incomplete"), Yes runs, or is refused with the way
 * out where the question is not read. A question that names a document, saves, changes data or asks a second thing,
 * and a title that writes, keep it refused. Last, the shared rules (src/guard/popup-questions.ts) on every surface
 * that uses them, each both ways: the answer that reads runs, the one that writes is refused. Synthetic screens, built like the ones in the field tests' transcripts.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide } from "../../src/guard/guard.js";
import type { Action } from "../../src/core/types.js";
import { commitWord } from "../../src/guard/words.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen } from "../../src/surfaces/sapgui/facts.js";
import { resolve } from "../../src/surfaces/sapgui/resolve.js";
import { commitQuestion, declines, discardQuestion, logoffAnswer, logoffQuestion, opensLockedData, type PopupFacts, type PopupLine } from "../../src/guard/popup-questions.js";
import type { DiagElement, DiagScreen, DiagWindow } from "../../src/surfaces/diag/decoder/index.js";
import { assessDiag, resolveTarget } from "../../src/surfaces/diag/index.js";
import { btn, com, field, label, name, off, on, press, REFUSED, RUNS, screen, web, win } from "../helpers/guard-screens.js";

// ---- Cancel Entry: Yes leaves the entry without saving ---------------------------------------------------------------

// Field test of 2026-12-16 (SAP-154): OVA2 (SM30), Yes on "Cancel Entry" / "Exit editing?" leaves the entry without
// saving; Web GUI reads the question. The review of #222 keeps "exit editing" to itself, and only where the popup
// names no document.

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

// 0.8.2 (SAP-191): Yes on SAP GUI's "Cancel Entry" popup, whose question SAP GUI scripting cannot read, stays refused;
// the refusal says Yes leaves without saving and names No and /n<tcode>.

describe('SAP-191: Yes on SAP GUI\'s "Cancel Entry" popup, whose question is not read', () => {
  const viewer = (text = ""): Control => ({ id: "wnd[1]/usr/cntlHTML_CONTROL_CON/shell", type: "GuiShell", name: "shell", text, tip: "", sub: "HTMLViewer" });
  const cancelEntry = (o: { title?: string; extra?: Control[]; text?: string } = {}) =>
    screen({
      transaction: "OVA2",
      program: "SAPLSVIM",
      windows: [
        win("wnd[0]", "Change View \"Sales Document Types\": Details", [btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)"), btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")]),
        win("wnd[1]", o.title ?? "Cancel Entry", [viewer(o.text), ...(o.extra ?? []), btn("wnd[1]/usr/btnBUTTON_1", "Yes"), btn("wnd[1]/usr/btnBUTTON_2", "No"), btn("wnd[1]/usr/btnSPOP-OPTION_CAN", "Cancel")]),
      ],
    });
  const verdict = (s: Screen, raw: Action, policy = off) => {
    const a = normalizeAction(raw);
    const r = assess(s, a, a.id ? resolve(s, a.id) : undefined);
    return { r, v: decide(policy, a, r) };
  };
  test("Yes is refused; the refusal says Yes leaves without saving, and names No and /n<tcode>", () => {
    const { r, v } = verdict(cancelEntry(), { do: "press", id: "wnd[1]/usr/btnBUTTON_1" });
    expect(r.risk).toBe("commit");
    expect(v.run).toBe(false);
    const said = v.run ? "" : v.refused;
    expect(said).toContain("leaves the entry without saving");
    expect(said).toContain('"/nOVA2"');
    expect(said).toContain("No (or F12)");
    expect(said).not.toContain("tell the user");
    // Enter on it too.
    const enter = verdict(cancelEntry(), { do: "key", key: 0 });
    expect(enter.v.run).toBe(false);
    if (!enter.v.run) expect(enter.v.refused).toContain('"/nOVA2"');
  });
  test("No and Cancel run; with writes on, Yes runs", () => {
    expect(verdict(cancelEntry(), { do: "press", id: "wnd[1]/usr/btnBUTTON_2" }).v.run).toBe(true);
    expect(verdict(cancelEntry(), { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION_CAN" }).v.run).toBe(true);
    expect(verdict(cancelEntry(), { do: "press", id: "wnd[1]/usr/btnBUTTON_1" }, on).v.run).toBe(true);
  });
  test("the usual hand-off where the popup says more: another title, a document number, a word that writes, a read viewer", () => {
    const cases: [string, Screen][] = [
      ["Cancel Document", cancelEntry({ title: "Cancel Document" })],
      ["a number", cancelEntry({ extra: [{ id: "wnd[1]/usr/txtTEXT1", type: "GuiTextField", name: "TEXT1", text: "Billing document 90000001", tip: "", changeable: false }] })],
      ["a write", cancelEntry({ extra: [{ id: "wnd[1]/usr/txtTEXT1", type: "GuiTextField", name: "TEXT1", text: "Save the changes?", tip: "", changeable: false }] })],
      ["a read viewer", cancelEntry({ text: "Cancel billing document 90000001?" })],
    ];
    for (const [what, s] of cases) {
      const { r, v } = verdict(s, { do: "press", id: "wnd[1]/usr/btnBUTTON_1" });
      expect([what, r.risk, v.run, r.refusal]).toEqual([what, "commit", false, undefined]);
    }
  });
});

// ---- Locked Data: Yes opens it for display ---------------------------------------------------------------------------

// Release check of 0.8.2, 2026-12-18 (SAP-203's rest): view maintenance's "Locked Data" popup on Web GUI and SAP GUI,
// "can be displayed only. Do you want to display locked data?". Yes opens the data for display.

describe('"Locked Data": Yes to "can be displayed only. Do you want to display locked data?" opens it for display', () => {
  const viewer = (id: string, text = ""): Control => ({ id, type: "GuiShell", sub: "HTMLViewer", name: name(id), text, tip: "", changeable: false }) as Control;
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

// ---- ST05: Yes displays the trace records ----------------------------------------------------------------------------

// Release check of 0.8.0, 2026-12-17 (SAP-203): ST05's popup "Trace may be incomplete". "trace may not be complete"
// says what is missing, and the only question asks to display the records: Yes runs over a screen that only displays,
// in ST05 only.

describe("ST05: Yes displays the trace records", () => {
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

// ---- one rule on every surface ---------------------------------------------------------------------------------------

/** A popup over a screen that changes a document: its lines, a field to fill in, a checkbox, the answers in its body. */
interface Popup {
  title: string;
  lines: string[];
  field?: [label: string, value: string];
  /** The field stands before the lines, not after them. */
  fieldFirst?: boolean;
  box?: string;
  answers?: string[];
}
type Answered = (p: Popup, answer: string) => [string, boolean];

const YES_NO = ["Yes", "No", "Cancel"];
const at = (p: Popup, answer: string) => (p.answers ?? YES_NO).indexOf(answer) + 1;
const MAIN = "Change Standard Order 1: Overview";
const ordered = <T>(p: Popup, lines: T[], field: T[]): T[] => (p.fieldFirst ? [...field, ...lines] : [...lines, ...field]);

const sapGui: Answered = (p, answer) =>
  com(
    screen({
      transaction: "VA02",
      program: "SAPLSPO1",
      windows: [
        win("wnd[0]", MAIN, [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")]),
        win("wnd[1]", p.title, [
          ...ordered(p, p.lines.map((l, i) => label(`wnd[1]/usr/txtLINE${i}`, l)), p.field ? [label("wnd[1]/usr/lblFIELD", p.field[0]), field("wnd[1]/usr/ctxtFIELD", p.field[1])] : []),
          ...(p.box ? [{ id: "wnd[1]/usr/chkBOX", type: "GuiCheckBox", name: "BOX", text: p.box, tip: "" } as Control] : []),
          ...(p.answers ?? YES_NO).map((a, i) => btn(`wnd[1]/usr/btnANSWER${i + 1}`, a)),
        ]),
      ],
    }),
    press(`wnd[1]/usr/btnANSWER${at(p, answer)}`),
  );

const webGui =
  (viewer: boolean): Answered =>
  (p, answer) =>
    web(
      [
        "TRANSACTION VA02  PROGRAM SAPLSPO1  SCREEN 100  SYSTEM XYZ (100)  USER U",
        `WINDOW wnd[0]  "${MAIN}"`,
        "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
        `WINDOW wnd[1]  "${p.title}"`,
        ...ordered(p, viewer ? ["wnd[1]/usr/cntlHTML/shell  html-viewer", ...p.lines.map((l) => `  ${l}`)] : p.lines.map((l, i) => `wnd[1]/usr/txtLINE${i}  label  ${l}`), p.field ? [`wnd[1]/usr/ctxtFIELD  field  ${p.field[0]} = "${p.field[1]}"`] : []),
        ...(p.box ? [`wnd[1]/usr/chkBOX  checkbox  [ ] ${p.box}`] : []),
        ...(p.answers ?? YES_NO).map((a, i) => `wnd[1]/usr/btnANSWER${i + 1}  button  ${a}`),
      ],
      press(`wnd[1]/usr/btnANSWER${at(p, answer)}`),
    );

const diag: Answered = (p, answer) => {
  let row = 0;
  const el = (e: Partial<DiagElement>): DiagElement => ({ kind: "field", name: `E${row}`, text: "", row: ++row, col: 2, width: 40, input: false, hidden: false, path: [], etype: 130, ...e }) as DiagElement;
  const window = (over: Partial<DiagWindow>): DiagWindow =>
    ({ index: 0, modal: false, title: MAIN, program: "SAPMV45A", dynpro: "0200", guiStatus: "", guiStatusProgram: "", size: { rows: 20, cols: 156 }, menus: [], toolbar: [], keys: [], elements: [], tabstrips: [], tables: [], controls: [], containers: [], ...over }) as DiagWindow;
  const elements = [
    ...ordered(p, p.lines.map((text) => el({ text })), p.field ? [el({ kind: "label", text: p.field[0] }), el({ text: p.field[1], input: true })] : []),
    ...(p.box ? [el({ kind: "checkbox", text: p.box, input: true })] : []),
    ...(p.answers ?? YES_NO).map((text, i) => el({ kind: "button", name: `ANSWER${i + 1}`, text, fcode: `OPT${i + 1}`, input: true })),
  ];
  const s = { mode: 0, step: 1, session: { system: "XYZ", client: "100", user: "U", language: "EN" }, windows: [window({}), window({ index: 1, modal: true, title: p.title, program: "SAPLSPO1", dynpro: "0100", elements })] } as DiagScreen;
  const a = normalizeAction({ do: "press", id: `{OPT${at(p, answer)}}` });
  const r = assessDiag(s, a, resolveTarget(s, a));
  return [r.risk, decide(off, a, r).run];
};

const SURFACES: [string, Answered][] = [
  ["SAP GUI", sapGui],
  ["Web GUI", webGui(false)],
  ["Web GUI, the question in an HTML viewer", webGui(true)],
  ["DIAG", diag],
];

describe.each(SURFACES)("one rule for a popup's question: %s", (surface, answered) => {
  const runs = (p: Popup, ...answers: string[]) => {
    for (const a of answers) expect([p.title, p.lines, a, ...answered(p, a)]).toEqual([p.title, p.lines, a, ...RUNS]);
  };
  const refused = (p: Popup, ...answers: string[]) => {
    for (const a of answers) expect([p.title, p.lines, a, ...answered(p, a)]).toEqual([p.title, p.lines, a, ...REFUSED]);
  };

  test("a question that saves, posts or deletes: No and Cancel run, every other answer is refused", () => {
    for (const p of [
      { title: "Exit", lines: ["Do you want to save the document?"] },
      { title: "Exit", lines: ["Do you want to save", "the document?"] },
      { title: "Save Data", lines: ["Is the entry complete?"] },
      { title: "Information", lines: ["Delete the item?"] },
    ]) {
      const more = { ...p, answers: [...YES_NO, "Continue", "OK", "Save"] };
      runs(more, "No", "Cancel");
      refused(more, "Yes", "Continue", "OK", "Save");
    }
  });
  // Web GUI's view tells a field's name and value from a line of text; the other surfaces' texts do not say which they are.
  const named = surface.startsWith("Web GUI");
  test("a checkbox asks nothing; a field's name does, but where it is known to be one", () => {
    const views = { title: "Select View(s)", lines: ["Choose the views."], answers: ["Continue", "Cancel"] };
    runs({ ...views, box: "Create views selected" }, "Continue", "Cancel");
    runs({ ...views, field: ["Plant", "1000"] }, "Continue", "Cancel");
    (named ? runs : refused)({ ...views, field: ["Deletion flag", "X"] }, "Continue");
    refused({ ...views, field: ["Delete the views?", ""] }, "Continue");
    runs({ ...views, field: ["Delete the views?", ""] }, "Cancel");
    runs({ ...views, field: ["Deletion flag", "X"] }, "Cancel");
  });
  test('a line or a field that ends in "not" takes no write away from the other', () => {
    const answers = ["Continue", "OK", "Cancel"];
    for (const fieldFirst of [true, false]) {
      const value = { title: "Information", lines: ["Status: not"], field: ["Action", "Post"] as [string, string], fieldFirst, answers };
      (named ? runs : refused)(value, "Continue", "OK");
      if (named) refused({ ...value, field: ["Post the document?", ""] }, "Continue", "OK");
      const line = { ...value, lines: ["Post the document?"], field: ["Status", "not"] as [string, string] };
      refused(line, "Continue", "OK");
      for (const p of [value, line]) runs(p, "Cancel");
      runs({ ...value, field: ["Action", "4711"] }, "Continue", "OK", "Cancel");
    }
  });
  test("a button declines only when nothing in its words does more", () => {
    const p = { title: "Exit", lines: ["Do you want to save the document?"], answers: ["No", "No, do not save", "Close", "Display", "Close Period", "Print Details", "Back to Settle"] };
    runs(p, "No", "No, do not save", "Close", "Display");
    refused(p, "Close Period", "Print Details", "Back to Settle");
  });
  test("unsaved input that is lost: every answer runs, unless the popup also saves or only a field says so", () => {
    runs({ title: "Exit Editing", lines: ["Data will be lost."] }, "Yes", "No", "Cancel");
    refused({ title: "Exit Editing", lines: ["Data will be lost.", "Save the document first?"] }, "Yes");
    runs({ title: "Exit Editing", lines: ["Data will be lost.", "Save the document first?"] }, "No", "Cancel");
    // A sentence wrapped over two lines: read as one where a line is known to be no field.
    (named ? runs : refused)({ title: "Exit", lines: ["Unsaved data will be", "lost."] }, "Yes");
    refused({ title: "Exit", lines: ["Unsaved data will be", "lost.", "Save the document first?"] }, "Yes");
    refused({ title: "Information", lines: ["Continue?"], field: ["Reason", "data will be lost"] }, "Yes");
  });
  test("a question to log off: No and Cancel run, Yes is refused; No to one that also saves logs off", () => {
    runs({ title: "Confirm", lines: ["Do you want to exit the system?"] }, "No", "Cancel");
    refused({ title: "Confirm", lines: ["Do you want to exit the system?"] }, "Yes");
    refused({ title: "Confirm", lines: ["Save the changes before you exit the system?"] }, "No");
    runs({ title: "Confirm", lines: ["Save the changes before you exit the system?"] }, "Cancel");
    refused({ title: "Confirm", lines: ["Do you want to exit the system?"], answers: ["Discard", "Cancel"] }, "Discard");
  });
  test('"Cancel ... Data will be lost" discards, where the surface reads the whole popup; a reversal never does', () => {
    const p = { title: "Cancel Customer", lines: ["Data will be lost."] };
    // DIAG does not read an HTML viewer, so what else the popup asks is not known there.
    (surface === "DIAG" ? refused : runs)(p, "Yes");
    runs(p, "No");
    refused({ title: "Cancel Document", lines: ["Cancel document 4711?"] }, "Yes");
  });
  test("locked data opens for display where the surface has the rule; a deletion beside it is refused", () => {
    const locked = "The data is locked by user X and can be displayed only.";
    const p = { title: "Locked Data", lines: [locked, "Do you want to display locked data?"] };
    (surface === "DIAG" ? refused : runs)(p, "Yes");
    runs(p, "No");
    refused({ ...p, lines: [locked, "Do you want to delete the locked data?"] }, "Yes");
    refused({ ...p, box: "Save my changes first" }, "Yes");
  });
});

describe("the shared rules on plain facts", () => {
  const lines = (is: PopupLine["is"], ...texts: string[]): PopupLine[] => texts.map((text) => ({ text, is }));
  const facts = (more: Partial<PopupFacts>): PopupFacts => ({ title: "Exit", screenTitle: "Change Order", body: [], answers: true, ...more });
  const pressed = (text: string, key?: number) => ({ language: "EN", texts: [text], key });

  test("the title: one like the main window's and a hit list's ask nothing, but where every title asks", () => {
    const create = facts({ title: "Create Customer", screenTitle: "Create Customer", body: lines("text", "Company code") });
    const hits = facts({ title: "Billing block (1)", body: lines("text", "Release"), list: true, answers: false });
    expect(commitQuestion({ ...create, title: "Post Document" })).toBe("Post Document");
    expect(commitQuestion(facts({ title: "Post Document", screenTitle: "Post Document" }))).toBeUndefined();
    expect(commitQuestion(facts({ title: "Post Document", screenTitle: "Post Document", titleAsks: true }))).toBe("Post Document");
    expect(commitQuestion(hits)).toBeUndefined();
    expect(commitQuestion({ ...hits, title: "Items (1)", answers: true })).toContain("Release");
    expect(commitQuestion({ ...hits, title: "Delete blocks", titleAsks: true })).toBe("Delete blocks");
  });
  test("a value help's search criteria ask nothing; the same texts in another popup do", () => {
    const body = lines("text", "Deletion flag", "Plant");
    expect(commitQuestion(facts({ body, criteria: true }))).toBeUndefined();
    expect(commitQuestion(facts({ body }))).toBeDefined();
  });
  test("a German line that ends in nicht takes no write away from a field, nor a field from a line", () => {
    const not = "Eine Lieferung zur Position existiert nicht";
    for (const is of ["other", "text"] as const) {
      expect(commitQuestion(facts({ title: "Information", body: [...lines(is, "Löschen"), ...lines("text", not)] }))).toBeDefined();
      expect(commitQuestion(facts({ title: "Information", body: [...lines("text", not), ...lines("other", "Löschen")] }))).toBeDefined();
      expect(commitQuestion(facts({ title: "Information", body: [...lines("other", not), ...lines("text", "Löschen")] }))).toBeDefined();
      expect(commitQuestion(facts({ title: "Information", body: [...lines(is, "Position 10"), ...lines("text", not)] }))).toBeUndefined();
    }
    // One sentence over two lines keeps its "not".
    expect(commitQuestion(facts({ title: "Information", body: lines("text", "Continue without", "saving") }))).toBeUndefined();
  });
  test("a question that runs from a line into a field is read in the screen's order", () => {
    const body = [...lines("text", "Do you want to log"), ...lines("other", "off?"), ...lines("text", "Plant")];
    expect(logoffQuestion(facts({ title: "Confirm", body }))).toBeDefined();
    expect(logoffQuestion(facts({ title: "Confirm", body: [body[0]!, body[2]!] }))).toBeUndefined();
  });
  test("a field's name asks to write only as a question, its value never; neither makes a question harmless", () => {
    expect(commitQuestion(facts({ body: lines("name", "Billing block", "Release status") }))).toBeUndefined();
    expect(commitQuestion(facts({ body: lines("name", "Release the order?") }))).toBeDefined();
    expect(commitQuestion(facts({ body: lines("value", "Release the order?") }))).toBeUndefined();
    expect(logoffQuestion(facts({ body: lines("name", "Do you want to log off?") }))).toBeDefined();
    expect(logoffQuestion(facts({ body: lines("value", "Do you want to log off?") }))).toBeUndefined();
    for (const is of ["name", "value"] as const) expect(discardQuestion(facts({ body: lines(is, "Exit editing?") }))).toBe(false);
  });
  test("a question is quoted without the values of its fields", () => {
    expect(commitQuestion(facts({ body: [...lines("text", "Post the document?"), ...lines("other", "4711")] }))).toBe("Exit Post the document?");
  });
  test("a list, or a text only a field holds, makes nothing a discard", () => {
    const lost = facts({ body: lines("text", "Data will be lost.") });
    expect(discardQuestion(lost)).toBe(true);
    expect(discardQuestion({ ...lost, list: true })).toBe(false);
    expect(discardQuestion({ ...lost, answers: false })).toBe(false);
    expect(discardQuestion(facts({ body: lines("other", "Data will be lost.") }))).toBe(false);
    expect(discardQuestion(facts({ body: lines("text", "Exit editing?") }))).toBe(true);
    expect(discardQuestion(facts({ body: lines("text", "Exit editing?"), lossOnly: true }))).toBe(false);
    expect(discardQuestion(facts({ body: lines("other", "Exit editing?") }))).toBe(false);
  });
  test("how a button declines: No, a way out by its key or its words, a look; anything else does not", () => {
    for (const [text, key, how] of [["No", undefined, "no"], ["No", 12, "no"], ["Cancel", undefined, "leaves"], ["", 12, "leaves"], ["", 3, "leaves"], ["", 15, "leaves"], ["Help", undefined, "shows"]] as const)
      expect([text, key, declines(pressed(text, key))]).toEqual([text, key, how]);
    for (const [text, key] of [["Yes", undefined], ["", 0], ["", 8], ["Close Period", undefined], ["Weiß nicht", undefined]] as const) expect([text, key, declines(pressed(text, key))]).toEqual([text, key, undefined]);
  });
  test("locked data: Yes alone, no Save on offer, a title that does nothing", () => {
    const p = facts({ title: "Locked Data", body: lines("text", "The data is locked by user X and can be displayed only.", "Do you want to display locked data?") });
    expect(opensLockedData(p, pressed("Yes"))).toBe(true);
    expect(opensLockedData(p, { ...pressed("Yes"), texts: ["Yes", "Yes, and save"] })).toBe(false);
    expect(opensLockedData({ ...p, saves: true }, pressed("Yes"))).toBe(false);
    expect(opensLockedData({ ...p, title: "Delete Data" }, pressed("Yes"))).toBe(false);
    expect(opensLockedData(facts({ title: "Locked Data", body: lines("other", ...p.body.map((l) => l.text)) }), pressed("Yes"))).toBe(false);
  });
  test("an answer to a log-off question: what it ends, and what it writes besides", () => {
    const plain = logoffQuestion(facts({ title: "Confirm", body: lines("text", "Do you want to", "log off?") }))!;
    const saves = logoffQuestion(facts({ title: "Confirm", body: lines("text", "Save the changes before you log off?") }))!;
    expect([plain.also, saves.also]).toEqual([undefined, "save"]);
    expect(logoffQuestion(facts({ body: lines("text", "Do you want to save the document?") }))).toBeUndefined();
    for (const how of ["no", "leaves", "shows"] as const) expect(logoffAnswer(plain, pressed("No"), how)).toBeUndefined();
    expect(logoffAnswer(plain, pressed("Yes"), undefined)).toEqual({});
    expect(logoffAnswer(plain, pressed("Confirm"), undefined)).toEqual({});
    expect(logoffAnswer(saves, pressed("Yes"), undefined)).toEqual({ writes: "save" });
    expect(logoffAnswer(saves, pressed("Cancel"), "leaves")).toBeUndefined();
    expect(logoffAnswer(saves, pressed("No"), "no")).toEqual({});
    expect(logoffAnswer(saves, pressed("Don't Save"), undefined)).toEqual({});
    expect(logoffAnswer(saves, pressed("Don't Save"), undefined, "save")).toEqual({ writes: "save" });
    expect(logoffAnswer(plain, pressed("Discard and Post"), undefined)).toEqual({ writes: "post" });
    // An answer that names more than a way out may write; "Don't Save" drops only a save.
    expect(logoffAnswer(plain, pressed("Close Period"), undefined)).toEqual({ writes: "do more than answer" });
    const posts = logoffQuestion(facts({ title: "Confirm", body: lines("text", "Post the document before you log off?") }))!;
    expect(logoffAnswer(posts, pressed("Don't Save"), undefined)).toEqual({ writes: "post" });
    expect(logoffAnswer(posts, pressed("No"), "no")).toEqual({});
  });
  test("an answer that names SAP or the session as what it leaves only logs off, also on the key of Exit", () => {
    const plain = logoffQuestion(facts({ title: "Log Off", body: lines("text", "Do you want to log off?") }))!;
    const saves = logoffQuestion(facts({ title: "Log Off", body: lines("text", "Save the changes before you log off?") }))!;
    expect(logoffAnswer(plain, pressed("Exit SAP"), "leaves")).toEqual({});
    expect(logoffAnswer(saves, pressed("Exit SAP"), undefined)).toEqual({ writes: "save" });
    expect(logoffAnswer(plain, { ...pressed("Exit SAP"), texts: ["Exit SAP", "Close Period"] }, undefined)).toEqual({ writes: "do more than answer" });
    expect(logoffAnswer(plain, pressed("Exit SAP   (Ctrl+S)"), undefined)).toEqual({ writes: "do more than answer" });
  });
});
