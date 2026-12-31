/**
 * The words of guard/words.ts as each surface reads them (round 2 of the outside review of v0.6.1, CW1-CW2):
 * a cancel word with an object reverses something, a "No" inside a text does not undo a commit word, SAP's
 * "&" mnemonic and decomposed Unicode do not hide a word, and the ways SAP says "log off" end the logon on
 * every surface. A bare Cancel still only leaves the screen. The commit words of SAP-97 (Finalize, Commit, Sign,
 * Transfer, Generate, Convert) on every surface, and in titles and messages.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, merelyUnknown, policyFromEnv } from "../../src/guard/guard.js";
import type { Assessment } from "../../src/core/types.js";
import type { DiagScreen, DiagWindow } from "../../src/surfaces/diag/decoder/index.js";
import { safeTexts } from "../../src/guard/safe-text.js";
import { commitWord, displayTitle, draftEdit, safeWord } from "../../src/guard/words.js";
import { assessAction as fioriAssess } from "../../src/surfaces/fiori/risk.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control } from "../../src/surfaces/sapgui/facts.js";
import { assessDiag, resolveTarget } from "../../src/surfaces/diag/index.js";
import { assessAction as webAssess } from "../../src/surfaces/webgui/assess.js";
import { screen } from "../surfaces/sapgui/fixtures.js";
import type { ControlFacts } from "../../src/surfaces/fiori/page/types.js";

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

describe("a verb that changes what the safe word names outweighs it, on SAP GUI, Web GUI and DIAG", () => {
  test("a status, a history, details: refused", () => {
    for (const [language, texts] of [
      ["EN", ["Reset Status", "Undo Status", "Clear History", "Purge History", "Overwrite Details", "Maintain Status", "Maintain Details", "Pay Selection", "Pay Details", "Clear Other Items", "Undo Previous", "Display/Maintain Status", "Reset Filter Status", "Reset Status of Selection", "Reset Status for Selection", "Reset Status and Filter", "Clear History/Selection", "Restore Status", "Revert Status", "Roll Back Status", "Reopen Status", "Recall Status", "Wipe History", "Erase History", "Empty History", "Maintain Layout and Status"]],
      ["DE", ["Status zurücksetzen", "Historie leeren", "Details überschreiben", "Status pflegen", "Selektion bezahlen", "Statusübersicht zurücksetzen", "Status der Selektion zurücksetzen", "Status rücksetzen", "Selektion zahlen", "Status und Layout pflegen", "Status resetten", "Status initialisieren", "Status aufheben", "Rücksetzung des Status", "Selektion auszahlen"]],
      ["FR", ["Réinitialiser le statut", "Vider l'historique", "Écraser les détails", "Gérer le statut", "Payer la sélection", "Réinitialiser le statut de la sélection", "Rétablir le statut", "Remettre à zéro le statut", "Remettre le statut à zéro", "Remettre l'historique à zéro", "Remise à zéro du statut", "Réinitialisation du statut"]],
      ["ES", ["Restablecer estado", "Vaciar historial", "Sobrescribir detalles", "Mantener status", "Pagar selección", "Deshacer status", "Restablecer el estado de la selección", "Restablecer estado selección", "Restaurar estado"]],
    ] as const)
      for (const text of texts) {
        expect([text, typeof safeTexts(language, text)]).toEqual([text, "string"]);
        for (const [surface, r] of ratings(text)) expect([text, surface, r.risk, decide(off, press, r).run]).toEqual([text, surface, "commit", false]);
      }
  });
  test("a filter, a sort order, a selection, and what is only shown: safe as before", () => {
    for (const [language, texts] of [
      ["EN", ["Reset Selection", "Undo Sorting of Selection Fields", "Undo Filter", "Reset Filter", "Clear Selection", "Reset Layout", "Reset Status Filter", "Undo Sorting of Details", "Maintain Variants", "Maintain Selection Variants", "Maintain Display Variant", "Display Reset History", "Show Pay Details", "Pay Scale Details", "Clearing Status", "Maintenance History", "Payment Details", "Show/Hide Empty Columns", "Hide Empty Lines", "Restore Layout", "Restore Selection", "Maintain Layouts and Variants", "Sick Pay History", "Base Pay Overview", "Total Pay Details", "Pay Component Overview", "Pay Element Details"]],
      ["DE", ["Filter zurücksetzen", "Varianten pflegen", "Anzeigevariante pflegen", "Selektion zurücksetzen", "Selektion aufheben", "Filter aufheben", "Zahlungsdetails", "Übersicht Zahlen", "Zurückgesetzten Status anzeigen"]],
      ["FR", ["Réinitialiser le filtre", "Gérer les mises en forme", "Gérer les variantes", "Réinitialiser le filtre du statut", "Réinitialiser la sélection", "Remettre le filtre à zéro", "Remise à zéro du filtre", "Historique de réinitialisation"]],
      ["ES", ["Restablecer filtro", "Restablecer selección", "Mantener variantes", "Mantener layout", "Mantener disposición"]],
    ] as const)
      for (const text of texts) expect([text, safeTexts(language, text)]).toEqual([text, true]);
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

// ---- the commit words of SAP-97 --------------------------------------------------------------------------------------

// SAP-97: Finalize, Commit, Sign, Transfer, Generate and Convert are commit words, in every commit-word language.
// With writes off nothing changes for them (they were refused as "not known to be safe"); with writes on a batch now
// stops after them whatever SAP shows (#164 goes on past a button only not known to be safe). Labels that only name
// an object or a field keep their reading: "Display Transfer Order", "Stock Transfer", "+/- Sign", "Sign In". No SAP.

describe("SAP-97: the new commit words", () => {
  /** A button with this text, as SAP GUI (COM), Web GUI, DIAG and Fiori rate it. */
  function ratings(text: string): [string, Assessment][] {
    const press = normalizeAction({ do: "press", id: "wnd[0]/usr/btnX" });
    const target: Control = { id: "wnd[0]/usr/btnX", type: "GuiButton", name: "btnX", text, tip: "", changeable: true };
    const d = diag(text);
    const dpress = normalizeAction({ do: "press", id: "{ZX}" });
    return [
      ["com", assess(screen("va03"), press, target)],
      ["web", webAssess(press, [...WEB, `wnd[0]/usr/btnX  button  ${text}`].join("\n"), [], { language: "EN" })],
      ["diag", assessDiag(d, dpress, resolveTarget(d, dpress))],
      ["fiori", fioriAssess(normalizeAction({ do: "press", id: "x" }), { type: "sap.m.Button", id: "app--x", text }, { language: "en-US" })],
    ];
  }
  test("in every commit-word language", () => {
    const cases: [string, string][] = [
      ["Finalize", "finalize or commit"],
      ["Finalise", "finalize or commit"],
      ["Finalisieren", "finalize or commit"],
      ["Fertigstellen", "finalize or commit"],
      ["Finaliser", "finalize or commit"],
      ["Finalizzare", "finalize or commit"],
      ["Finaliseren", "finalize or commit"],
      ["Commit", "finalize or commit"],
      ["Commit Work", "finalize or commit"],
      ["Festschreiben", "finalize or commit"],
      ["Sign", "sign"],
      ["Sign Document", "sign"],
      ["Signieren", "sign"],
      ["Unterschreiben", "sign"],
      ["Signer", "sign"],
      ["Firmar", "sign"],
      ["Assinar", "sign"],
      ["Firmare", "sign"],
      ["Ondertekenen", "sign"],
      ["Transfer", "transfer"],
      ["Transfer Stock", "transfer"],
      ["Übertragen", "transfer"],
      ["Umbuchen", "transfer"],
      ["Transférer", "transfer"],
      ["Transferir", "transfer"],
      ["Trasferire", "transfer"],
      ["Overboeken", "transfer"],
      ["Generate", "generate or convert"],
      ["Generate Invoice", "generate or convert"],
      ["Generieren", "generate or convert"],
      ["Générer", "generate or convert"],
      ["Generar", "generate or convert"],
      ["Gerar", "generate or convert"],
      ["Generare", "generate or convert"],
      ["Genereren", "generate or convert"],
      ["Convert", "generate or convert"],
      ["Konvertieren", "generate or convert"],
      ["Convertir", "generate or convert"],
      ["Converter", "generate or convert"],
      ["Convertire", "generate or convert"],
      ["Converteren", "generate or convert"],
      // Camel case, as a Fiori handler or a function name shows it.
      ["onFinalizeDocument", "finalize or commit"],
      ["GenerateReport", "generate or convert"],
    ];
    for (const [text, means] of cases) expect([text, commitWord(text)]).toEqual([text, means]);
  });

  test("labels that only name an object or a field are no commit", () => {
    for (const text of [
      "Display Transfer Order 1234",
      "Transfer Order",
      "Transfer Orders for Material",
      "Transfer Requirement",
      "Stock Transfer",
      "Stock Transfer Overview",
      "Purchase Order",
      "+/- Sign",
      "Plus/Minus Sign",
      "Debit/Credit Sign",
      "Sign Indicator",
      "Sign In",
      "Generation Date",
      "Conversion Factor",
      "Commitment Item",
      "Signature",
      "Final",
    ])
      expect([text, commitWord(text)]).toEqual([text, undefined]);
    // An object noun does not excuse another commit word in the same text.
    expect(commitWord("Create Transfer Order")).toBe("create");
    expect(commitWord("Stock Transfer Posting")).toBe("post");
    // A display title that names a transfer order still says the screen only displays.
    expect(displayTitle("EN", "Display Transfer Order 1234: Overview")).toBe(true);
  });

  test("Spanish Finalizar stays the exit it is on a popup; Finalizar la sesión still logs off", () => {
    expect(commitWord("Finalizar")).toBeUndefined();
    expect(safeWord("ES", "Finalizar")).toBe("exit");
    expect(commitWord("Finalizar la sesión")).toBe("log off");
  });

  test("every surface: a named write (it stops a batch with writes on), refused with writes off; Back next to it still runs", () => {
    for (const text of ["Finalize", "Commit", "Sign", "Transfer", "Generate", "Convert", "Signieren", "Übertragen"])
      for (const [surface, r] of ratings(text)) {
        expect([text, surface, r.risk, merelyUnknown(r)]).toEqual([text, surface, "commit", false]);
        expect([text, surface, decide(off, press, r).run]).toEqual([text, surface, false]);
      }
    for (const text of ["Back", "Display"])
      for (const [surface, r] of ratings(text)) expect([text, surface, r.risk, decide(off, press, r).run]).toEqual([text, surface, "navigate", true]);
  });
});

/**
 * Review of #212: the new words are read on what a control is labelled, not as nouns in what a screen says. A message
 * popup that names a transfer or a sign is still only a message (its Enter acknowledges it), a display title that
 * names one still displays; a question that asks for one, a button that does one and a line edit beside one stay writes.
 */

describe("SAP-97: the new words in titles and messages", () => {
  const button = (text: string, more: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.Button", id: "app--ok", text, buttonType: "Default", ...more });
  const MESSAGES: [string, string][] = [
    ["Error", "Sign must be + or -"],
    ["Information", "Transfer not possible: bin 01 is locked"],
    ["Error", "Generate the program first"],
    ["Information", "Convert the document before you continue"],
    ["Error", "Commit work failed"],
    ["Information", "Data transfer completed"],
    ["Transfer Data", "Specify a plant"],
  ];
  const ctl = (id: string, type: string, text: string, more: Partial<Control> = {}): Control => ({ id, type, name: id.split("/").pop() ?? id, text, tip: "", ...more });
  const comPopup = (title: string, line: string, body: Control[] = []) => ({
    transaction: "VA02",
    program: "SAPMV45A",
    screen: "4001",
    language: "EN",
    activeWindow: "wnd[1]",
    windows: [
      { id: "wnd[0]", title: "Change Sales Order", controls: [ctl("wnd[0]", "GuiMainWindow", "")] },
      {
        id: "wnd[1]",
        title,
        controls: [
          ctl("wnd[1]", "GuiModalWindow", title),
          ctl("wnd[1]/usr/txtMESSTXT1", "GuiTextField", line, { changeable: false }),
          ...body,
          ctl("wnd[1]/tbar[0]/btn[0]", "GuiButton", "", { tip: "Confirm   (Enter)" }),
        ],
      },
    ],
  });
  const webPopup = (title: string, line: string, body: string[] = []) =>
    [...WEB, `WINDOW wnd[1]  "${title}"`, `wnd[1]/usr/txtMESSTXT1  label  ${line}`, ...body, "wnd[1]/tbar[0]/btn[0]  button  Confirm (Enter)"].join("\n");
  const diagPopup = (title: string, line: string): DiagScreen => {
    const s = diag("Back");
    const popup = {
      ...s.windows[0],
      index: 1,
      modal: true,
      title,
      program: "SAPMSDYP",
      dynpro: "0010",
      toolbar: [{ vkey: 0, key: "Enter", text: "Confirm", tooltip: "", icon: "", enabled: true }],
      keys: [{ vkey: 12, key: "F12", text: "Cancel", tooltip: "", icon: "", enabled: true }],
      elements: [{ kind: "field", name: "MESSTXT1", text: line, row: 0, col: 5, width: 50, input: false, hidden: false, path: [], etype: 130 }],
    } as unknown as DiagWindow;
    return { ...s, windows: [s.windows[0] as DiagWindow, popup] } as DiagScreen;
  };
  const enter = normalizeAction({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" });
  const key0 = normalizeAction({ do: "key", key: 0 });

  test("Confirm on a message popup that names one acknowledges the message, on SAP GUI, Web GUI and DIAG", () => {
    for (const [title, line] of MESSAGES) {
      const com = comPopup(title, line);
      const target = com.windows[1]?.controls.find((c) => c.id === "wnd[1]/tbar[0]/btn[0]");
      const rated: [string, Assessment][] = [
        ["com", assess(com, enter, target)],
        ["web", webAssess(enter, webPopup(title, line), [], { language: "EN" })],
        ["diag", assessDiag(diagPopup(title, line), key0)],
      ];
      for (const [surface, r] of rated) expect([line, surface, r.reason.includes("acknowledges the message"), decide(off, enter, r).run]).toEqual([line, surface, true, true]);
    }
  });

  test("a popup that asks for one is still a write: its question, and a Yes in its body", () => {
    for (const line of ["Transfer the stock?", "Do you want to sign the document?"]) {
      const com = comPopup("Question", line);
      const target = com.windows[1]?.controls.find((c) => c.id === "wnd[1]/tbar[0]/btn[0]");
      expect([line, decide(off, enter, assess(com, enter, target)).run]).toEqual([line, false]);
      expect([line, decide(off, enter, webAssess(enter, webPopup("Question", line), [], { language: "EN" })).run]).toEqual([line, false]);
      expect([line, decide(off, key0, assessDiag(diagPopup("Question", line), key0)).run]).toEqual([line, false]);
      const yes = normalizeAction({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" });
      const withYes = comPopup("Transfer Stock", line, [ctl("wnd[1]/usr/btnSPOP-OPTION1", "GuiButton", "Yes")]);
      expect([line, decide(off, yes, assess(withYes, yes, withYes.windows[1]?.controls.find((c) => c.id === "wnd[1]/usr/btnSPOP-OPTION1"))).run]).toEqual([line, false]);
    }
  });

  test("a display title that names one still displays; a button that does one there is still refused", () => {
    for (const title of ["Display Data Transfer", "Display Bank Transfer 100", "Display Archive Files: Generate", "Display Sign Logic", "Display Commit Log", 'Display View "Data Transfer Settings": Details'])
      expect([title, displayTitle("EN", title)]).toEqual([title, true]);
    const view = (title: string, button: string) => ["TRANSACTION SM30  PROGRAM SAPLSVIM  SCREEN 0101  SYSTEM XYZ (100) host", `WINDOW wnd[0]  "${title}"`, "wnd[0]/tbar[0]/okcd  command-field", "wnd[0]/tbar[0]/btn[3]  button  Back (F3)", `wnd[0]/usr/btnX  button  ${button}`].join("\n");
    for (const title of ['Display View "Data Transfer Settings": Details', "Display Bank Transfer 100", "Display Standard Order 100"]) {
      const partner = webAssess(press, view(title, "Partner"), [], { language: "EN" });
      expect([title, partner.reason, decide(off, press, partner).run]).toEqual([title, 'button "Partner" on a screen that only displays', true]);
      for (const write of ["Transfer", "Generate", "Sign"]) expect([title, write, decide(off, press, webAssess(press, view(title, write), [], { language: "EN" })).run]).toEqual([title, write, false]);
    }
  });

  test("on an unsaved new document, a line edit beside one of them is that write", () => {
    for (const t of ["Delete and Sign", "Create and Finalize", "Delete and Commit", "Delete and Transfer", "Lock and Generate"]) expect([t, draftEdit(t)]).toEqual([t, false]);
    for (const t of ["Delete", "Create item", "Delete item"]) expect([t, draftEdit(t)]).toEqual([t, true]);
  });

  test("Fiori: OK of an error that names one is refused with the way out", () => {
    const ok = button("OK", { dialog: { type: "sap.m.MessageBox", title: "Error", text: "Transfer failed: plant 1010 is blocked" } });
    const r = fioriAssess(normalizeAction({ do: "press", id: "x" }), ok, { language: "en-US" });
    expect([r.risk, r.reason.includes("press its Cancel or Close, or key Escape")]).toEqual(["commit", true]);
  });
});
