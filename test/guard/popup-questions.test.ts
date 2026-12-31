/**
 * Yes on a popup's question, with writes off: where the question only leaves without saving ("Cancel Entry", "Exit
 * editing?") or only displays ("Locked Data", ST05's "Trace may be incomplete"), Yes runs, or is refused with the way
 * out where the question is not read. A question that names a document, saves, changes data or asks a second thing,
 * and a title that writes, keep it refused. Synthetic screens, built like the ones in the field tests' transcripts.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide } from "../../src/guard/guard.js";
import type { Action } from "../../src/core/types.js";
import { commitWord } from "../../src/guard/words.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen } from "../../src/surfaces/sapgui/facts.js";
import { resolve } from "../../src/surfaces/sapgui/resolve.js";
import { btn, com, label, name, off, on, press, REFUSED, RUNS, screen, web, win } from "../helpers/guard-screens.js";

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
