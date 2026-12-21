/**
 * The words of core/words.ts as each surface reads them (round 2 of the outside review of v0.6.1, CW1-CW2):
 * a cancel word with an object reverses something, a "No" inside a text does not undo a commit word, SAP's
 * "&" mnemonic and decomposed Unicode do not hide a word, and the ways SAP says "log off" end the logon on
 * every surface. A bare Cancel still only leaves the screen.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Assessment } from "../../src/core/types.js";
import type { DiagScreen, DiagWindow } from "../../src/diag/index.js";
import { safeTexts } from "../../src/core/safe-text.js";
import { commitWord, safeWord } from "../../src/core/words.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control } from "../../src/sapgui/facts.js";
import { assessDiag, resolveTarget } from "../../src/sapgui-diag/index.js";
import { assessAction as webAssess } from "../../src/webgui/assess.js";
import { screen } from "../sapgui/fixtures.js";

const WEB = ["TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host", 'WINDOW wnd[0]  "Change Order"', "wnd[0]/tbar[0]/okcd  command-field"];
const diag = (text: string): DiagScreen =>
  ({
    mode: 0,
    step: 1,
    session: { language: "E", tcode: "VA02" },
    windows: [
      {
        index: 0, modal: false, title: "Change Sales Order", program: "SAPMV45A", dynpro: "4001", guiStatus: "", guiStatusProgram: "", size: { rows: 17, cols: 124 }, menus: [], toolbar: [], keys: [], tabstrips: [], tables: [], controls: [], containers: [],
        elements: [{ kind: "button", name: "BT_X", text, fcode: "ZX", row: 1, col: 1, width: 20, input: true, hidden: false, path: [], etype: 115 }],
      } as unknown as DiagWindow,
    ],
  }) as DiagScreen;

/** A button with this text on the body of a screen (not a new document's), as SAP GUI (COM), Web GUI and DIAG rate it. */
function ratings(text: string): [string, Assessment][] {
  const press = normalizeAction({ do: "press", id: "wnd[0]/usr/btnX" });
  const target: Control = { id: "wnd[0]/usr/btnX", type: "GuiButton", name: "btnX", text, tip: "", changeable: true };
  const d = diag(text);
  const dpress = normalizeAction({ do: "press", id: "{ZX}" });
  return [
    ["com", assess(screen("va03"), press, target)],
    ["web", webAssess(press, [...WEB, `wnd[0]/usr/btnX  button  ${text}`].join("\n"), [], { language: "EN" })],
    ["diag", assessDiag(d, dpress, resolveTarget(d, dpress))],
  ];
}

/** As ratings, a throw (the surface refuses outright) read as undefined. */
function ratingsOrRefused(text: string): [string, Assessment | undefined][] {
  const press = normalizeAction({ do: "press", id: "wnd[0]/usr/btnX" });
  const target: Control = { id: "wnd[0]/usr/btnX", type: "GuiButton", name: "btnX", text, tip: "", changeable: true };
  const d = diag(text);
  const dpress = normalizeAction({ do: "press", id: "{ZX}" });
  const tryIt = (f: () => Assessment) => {
    try {
      return f();
    } catch (e) {
      expect(String(e)).toContain("Nothing was done");
      return undefined;
    }
  };
  return [
    ["com", tryIt(() => assess(screen("va03"), press, target))],
    ["web", tryIt(() => webAssess(press, [...WEB, `wnd[0]/usr/btnX  button  ${text}`].join("\n"), [], { language: "EN" }))],
    ["diag", tryIt(() => assessDiag(d, dpress, resolveTarget(d, dpress)))],
  ];
}

const off = policyFromEnv({ SAP_WRITE: "off" });
const defaults = policyFromEnv({});
const press = normalizeAction({ do: "press", id: "wnd[0]/usr/btnX" });

describe("words every surface reads alike", () => {
  test("a cancel word with an object, a commit word after an inner No, a mnemonic or NFD: a write, refused under off", () => {
    for (const text of [
      "Cancel: Billing Document",
      "Cancel 10 items",
      "Cancel (Billing Document)",
      "Annuler la facture",
      "Doc No Delete",
      "S&ave",
      "löschen",
      // Round 2, verifier: a mnemonic beside a written "&", an "&" that joins words, the object before the
      // cancel word, a cancel on another key, a bare "No" before a commit word other than save.
      "S&ave & Continue",
      "Sa&ve & Display",
      "S&ave & Exit",
      "Save&Close",
      "Delete&Exit",
      "Post&Next",
      "Invoice Cancel",
      "Document: Cancel",
      "Order - Cancel",
      "Facture annuler",
      "Cancel (Shift+F2)",
      "No Delete",
    ])
      for (const [surface, r] of ratings(text)) {
        expect([text, surface, r.risk, r.closes]).toEqual([text, surface, "commit", undefined]);
        expect([text, surface, decide(off, press, r).run]).toEqual([text, surface, false]);
      }
  });
  test("the ways SAP says log off end the logon: refused under the defaults", () => {
    for (const text of ["Log Off", "Sign off", "End Session", "Anmeldung beenden", "Sitzung beenden", "Vous déconnecter", "Finalizar la sesión", "Cerrar la sesión"])
      for (const [surface, r] of ratings(text)) {
        expect([text, surface, r.closes]).toEqual([text, surface, true]);
        expect([text, surface, decide(defaults, press, r).run]).toEqual([text, surface, false]);
      }
    // Hyphenated or joined: SAP GUI (COM) and Web GUI end the logon. DIAG takes its own log-off words out
    // before it reads the rest (besidesLogoff) and may refuse the press outright; either way nothing runs.
    for (const text of ["Log-Off", "Sign-Off", "Signout", "Fin de session"])
      for (const [surface, r] of ratingsOrRefused(text)) {
        if (surface !== "diag") expect([text, surface, r === undefined]).toEqual([text, surface, false]);
        if (r) expect([text, surface, r.closes, decide(defaults, press, r).run]).toEqual([text, surface, true, false]);
      }
    // SAP's mnemonic, also beside a written "&": still a log-off. DIAG (until it reads texts with plainText)
    // keeps the "&" when it takes its log-off words out, and refuses the press outright.
    for (const text of ["Log &Off", "Log &Off & Exit", "Log &Off && Exit", "Sign&out"])
      for (const [surface, r] of ratingsOrRefused(text)) {
        if (surface !== "diag") expect([text, surface, r === undefined]).toEqual([text, surface, false]);
        if (r) expect([text, surface, r.closes, decide(defaults, press, r).run]).toEqual([text, surface, true, false]);
      }
  });
  test("a bare Cancel, with its key, still leaves the screen", () => {
    for (const text of ["Cancel", "Cancel (F12)", "Cancel (Escape)", "Cancel...", "Ca&ncel", "Cancel [Esc]"])
      for (const [surface, r] of ratings(text)) expect([text, surface, r.risk, decide(off, press, r).run]).toEqual([text, surface, "navigate", true]);
  });
});

describe("a word for assigning or distributing work outweighs a safe word, on every surface", () => {
  test("refused under off: safeWord itself gives no safe meaning", () => {
    for (const text of ["Show and Assign", "Next and Assign", "Check and Assign", "Assign Next", "Reassign to Other Agent", "Check and Distribute", "Exe. Check", "Ausf. Prüfung"])
      for (const [surface, r] of ratings(text)) expect([text, surface, r.risk, decide(off, press, r).run]).toEqual([text, surface, "commit", false]);
  });
  test("a print preview still only shows", () => {
    for (const text of ["Print preview", "Header output preview", "Druckvorschau", "Vista previa de impresión"])
      for (const [surface, r] of ratings(text)) expect([text, surface, decide(off, press, r).run]).toEqual([text, surface, true]);
  });
  test("a preview strips only its print or output words: any other act word stays (review P0 #2)", () => {
    for (const text of ["Email Preview", "Trigger Preview", "Execute Print Preview", "Preview of Email", "Preview for Execution", "Mailvorschau", "Fax Preview"]) {
      expect([text, safeWord("EN", text)]).toEqual([text, undefined]);
      expect([text, typeof safeTexts("EN", text)]).toEqual([text, "string"]);
      for (const [surface, r] of ratings(text)) expect([text, surface, r.risk, decide(off, press, r).run]).toEqual([text, surface, "commit", false]);
    }
  });
});

describe("a safe word joined to a commit word is a write on every surface (review of the guard-words PR, #2)", () => {
  test('"Refresh and Settle", "Display and Settle": refused under off on SAP GUI (COM), Web GUI and DIAG', () => {
    for (const text of ["Refresh and Settle", "Display and Settle", "Refresh and Settle (F5)", "Refresh/Settle"])
      for (const [surface, r] of ratings(text)) expect([text, surface, r.risk, decide(off, press, r).run]).toEqual([text, surface, "commit", false]);
  });
  test("a safe word alone, or beside a part of the screen, still runs", () => {
    for (const text of ["Refresh", "Refresh (F5)", "Display Details"])
      for (const [surface, r] of ratings(text)) expect([text, surface, decide(off, press, r).run]).toEqual([text, surface, true]);
  });
});

describe("posting labels are writes on every surface (follow-up of #126)", () => {
  test('"Refresh with Posting" and the posting nouns of every language: refused under off on SAP GUI (COM), Web GUI and DIAG', () => {
    for (const text of ["Refresh with Posting", "Refresh Posting", "Display with Postings", "Refresh with Booking", "Refresh with Bookings", "Aktualisieren mit Buchung", "Aktualisieren mit Buchungen", "Actualiser la comptabilisation", "Actualizar con contabilización", "Posting Run"])
      for (const [surface, r] of ratings(text)) expect([text, surface, r.risk, decide(off, press, r).run]).toEqual([text, surface, "commit", false]);
  });
  test("a posting noun that names a field or the record shown is no commit word; the verb still is", () => {
    for (const text of ["Posting Date", "Posting Key", "Display Posting Details", "Posting Log", "Fecha de contabilización", "Date de comptabilisation"]) expect([text, commitWord(text)]).toEqual([text, undefined]);
    for (const text of ["Post Date", "Posting Run", "Posting", "Refresh with Posting", "Buchung", "Set Posting Status"]) expect([text, commitWord(text)]).toEqual([text, "post"]);
  });
});

describe('a "/" or "+" inside a term joins nothing; a join still does (follow-up of #126)', () => {
  test('"Other G/L account", "Display A/R Items", "Transaction Code Display On/Off": run under off on SAP GUI (COM), Web GUI and DIAG', () => {
    for (const text of ["Other G/L account", "Display A/R Items", "Display P/L Statement", "Transaction Code Display On/Off", "Full Screen On/Off (Full Screen: Hide/Show Tree)"]) {
      expect([text, safeTexts("EN", text)]).toEqual([text, true]);
      for (const [surface, r] of ratings(text)) expect([text, surface, decide(off, press, r).run]).toEqual([text, surface, true]);
    }
  });
  test("two functions joined, a commit word beside a term, a save key: still refused", () => {
    // ("Display/Change" as a button is the display/change switch, judged on its own: switchesMode.)
    expect(typeof safeTexts("EN", "Display/Change")).toBe("string");
    // A key is no safe word of the label's own (review): "Enter" in "Ctrl+Enter" does not make "Settle" safe.
    for (const text of ["Settle Ctrl+Enter Order", "Abrechnen Strg+Enter Auftrag", "Settle (Shift+Enter) Item"]) {
      expect([text, safeTexts("EN", text) === true]).toEqual([text, false]);
      for (const [surface, r] of ratings(text)) expect([text, surface, decide(off, press, r).run]).toEqual([text, surface, false]);
    }
    for (const text of ["Find/Replace", "Select/Deselect", "Display G/L and Settle", "Display G/L/Settle", "Delete G/L account", "G/L Posting", "Display On/Off/Settle", "Display (Ctrl+S)", "Refresh/Settle"]) {
      expect([text, safeTexts("EN", text) === true]).toEqual([text, false]);
      for (const [surface, r] of ratings(text)) expect([text, surface, r.risk, decide(off, press, r).run]).toEqual([text, surface, "commit", false]);
    }
    // Only one capital letter on each side is a term: "AB/CD", "Gl/Ac" and "x/z" join.
    for (const text of ["Display AB/CD", "Display Gl/Ac", "Display x/z"]) expect([text, typeof safeTexts("EN", text)]).toEqual([text, "string"]);
  });
});

describe("Web GUI: on a screen that only displays", () => {
  test('"Save&Close", "Delete&Item", "Post&Next" stay writes (an "&" that joins words hides no word)', () => {
    const view = ["TRANSACTION ZT03  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host", 'WINDOW wnd[0]  "Display Synthetic Order 1: Overview"', "wnd[0]/tbar[0]/okcd  command-field", "wnd[0]/tbar[0]/btn[3]  button  Back"];
    const p = normalizeAction({ do: "press", id: "wnd[0]/usr/btnBT_X" });
    // The same view with a harmless button runs: the screen is read as one that only displays.
    const shown = webAssess(p, [...view, "wnd[0]/usr/btnBT_X  button  Header Data"].join("\n"), [], { language: "EN" });
    expect(decide(off, p, shown).run).toBe(true);
    for (const text of ["Save&Close", "Delete&Item", "Post&Next"]) {
      const r = webAssess(p, [...view, `wnd[0]/usr/btnBT_X  button  ${text}`].join("\n"), [], { language: "EN" });
      expect([text, r.risk, decide(off, p, r).run]).toEqual([text, "commit", false]);
    }
  });
});

describe("the shared safe-word rule holds on DIAG as on SAP GUI (COM)", () => {
  test("Close with an object, a joined verb that acts, an act word: a write, refused under off", () => {
    for (const text of ["Close Order", "Close and Next", "Close Period", "Refresh and Settle", "Email Preview", "Close Task and Show Next"]) {
      const [, r] = ratings(text).find(([s]) => s === "diag")!;
      expect([text, r.risk, decide(off, press, r).run]).toEqual([text, "commit", false]);
    }
  });
  test("Close alone, a part of the screen, a print preview: still navigate", () => {
    for (const text of ["Close", "Close Tree", "Close Window", "Print Preview", "Exit Without Saving"]) {
      const [, r] = ratings(text).find(([s]) => s === "diag")!;
      expect([text, r.risk]).toEqual([text, "navigate"]);
    }
  });
});

/**
 * Field test 2026-12-12, F9: reads refused as writes by their labels. Each is a read in every language the guard
 * reads, and runs under SAP_WRITE=off on every surface; the labels beside them that write stay refused.
 */
describe("labels that only read run under writes off; the like that write stay refused (F9)", () => {
  test("Cancel naming the dialog, Import Overview, Position, a view switch, organizational data, a job selection: run", () => {
    for (const text of [
      "Cancel dialog (Escape)",
      "Cancel dialog",
      "Cancel Window (F12)",
      "Annuler la fenêtre",
      "Import Overview (F5)",
      "Import History",
      "Position...",
      "Position cursor",
      "Positionieren...",
      "Text View",
      "Chart View",
      "Textansicht",
      "Organizational data (Ctrl+F9)",
      "Job Selection",
      "Extended Job Selection (F6)",
      "Job Selection (Job Overview: All Jobs (Shift+F1))",
      "Job details (Job Details (F2))",
      "Jobübersicht",
    ])
      for (const [surface, r] of ratings(text)) expect([text, surface, r.risk, decide(off, press, r).run]).toEqual([text, surface, "navigate", true]);
  });
  test("a cancel word with an object, Import with anything else, Position or View with an act word, a job function: refused", () => {
    for (const text of [
      "Cancel document",
      "Cancel dialog document",
      "Cancel Order",
      "Import",
      "Import Request",
      "Import Queue",
      "Import All Requests",
      "Position Transfer",
      "Copy Text View",
      "Delete Chart View",
      "Copy organizational data",
      "Job",
      "Jobs",
      "Job Wizard",
      "Job Status",
      "Change Job Status",
      "Schedule Job Overview",
      "Copy Job details",
      "Release Job Selection",
      "Start all jobs",
      // A verb that is neither a commit nor an act word beside a record of jobs: "job" stays the act word (F9 review).
      "Stop job details",
      "Kill job selection",
      "Terminate jobs overview",
      "Free job details",
      "Abort own jobs",
    ])
      for (const [surface, r] of ratings(text)) expect([text, surface, r.risk, decide(off, press, r).run]).toEqual([text, surface, "commit", false]);
  });
  test("the words themselves: a booking query names no posting; Booking, Book and Post Query still post", () => {
    for (const text of ["C_AcademicEventBookingQry", "Booking Query", "Posting Cube", "Import Overview", "Cancel dialog (Escape)"]) expect([text, commitWord(text)]).toEqual([text, undefined]);
    for (const text of ["Booking", "Book Query", "Post Query", "BookingRun", "Import", "ImportOverviewNow Import", "Cancel dialog document"]) expect([text, commitWord(text) !== undefined]).toEqual([text, true]);
  });
});
