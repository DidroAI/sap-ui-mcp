/**
 * The word tables of guard/words.ts: the words that write (commit), that only move or show (safe), that act beyond the
 * screen, function codes and what an entry in the command field is, the logon screen, what a popup or a menu is about,
 * and an ISO date in the user's date format. Each surface reads its labels through these tables.
 */
import { describe, expect, test } from "bun:test";
import { actWord, commitBesides, commitCode, commitWord, discardsInput, displayTitle, endsLogon, isGotoMenu, isoDateAs, isLogonScreen, languageCode, languageCovered, listTitle, okcodeKind, okcodeStart, plainText, safeCode, safeWord } from "../../src/guard/words.js";

describe("words: commit", () => {
  test("verbs that write, in seven languages", () => {
    const cases: [string, string][] = [
      ["Save   (Ctrl+S)", "save"],
      ["Sichern", "save"],
      ["Enregistrer", "save"],
      ["Guardar", "save"],
      ["Gravar", "save"],
      ["Salva", "save"],
      ["Opslaan", "save"],
      ["Post", "post"],
      ["Buchen", "post"],
      ["Comptabiliser", "post"],
      ["Boeken", "post"],
      ["Delete   (Shift+F2)", "delete"],
      ["Löschen", "delete"],
      ["Supprimer", "delete"],
      ["Eliminar", "delete"],
      ["Verwijderen", "delete"],
      ["Set deletion flag", "delete"],
      ["Remove", "delete"],
      ["Release", "release"],
      ["Approve", "approve or reject"],
      ["Reverse", "reverse"],
      ["Estornar", "reverse"],
      ["Activate", "activate"],
      ["Create with Reference", "create"],
      ["Anlegen", "create"],
      ["Submit", "send"],
      ["Confirm", "confirm"],
      ["Log Off (Shift+F3)", "log off"],
      ["Sign Out", "log off"],
      ["Abmelden", "log off"],
      ["Cancel document", "cancel a document"],
      ["Annuler la facture", "cancel a document"],
      ["Cancel Order", "cancel a document"],
    ];
    for (const [text, means] of cases) expect([text, commitWord(text)]).toEqual([text, means]);
  });
  test("whole words only, and not after a negation", () => {
    for (const text of ["Cancel", "Cancel   (F12)", "Annuler", "Abbrechen", "Do not save", "Nicht sichern", "Sans enregistrer", "Postal code", "Posting date", "Unsaved", "Display <-> Change", "Execute   (F8)", "Copy   (Enter)", ""])
      expect([text, commitWord(text)]).toEqual([text, undefined]);
    expect(commitWord("Post without reference")).toBe("post");
    expect(commitWord("", "Delete   (Shift+F2)")).toBe("delete");
  });
});

describe("words: round 2 of the review of v0.6.1 (CW2)", () => {
  test("a cancel word is safe only alone, with its key (F12, Esc) or the other answers of a popup", () => {
    for (const text of [
      "Cancel: Billing Document",
      "Cancel 10 items",
      "Cancel - Invoice",
      "Cancel (Billing Document)",
      "Annuler 3 factures",
      "Cancelar: Factura",
      // The object before the cancel word (round 2, verifier).
      "Invoice Cancel",
      "Billing Document Cancel",
      "Document: Cancel",
      "Order - Cancel",
      "10 Items Cancel",
      "Facture annuler",
      "Pedido cancelar",
      // A key other than F12 or Esc: an application function, not the dialog's Cancel.
      "Cancel (Shift+F2)",
      "Cancel (F2)",
    ])
      expect([text, commitWord(text), safeWord("EN", text)]).toEqual([text, "cancel a document", undefined]);
    for (const text of ["Cancel", "Cancel   (F12)", "Cancel (Escape)", "Cancel  (Cancel   (F12))", "Cancel [Esc]", "Cancel - F12", "Annuler (Échap)", "Cancel...", "Cancel?", "Ca&ncel"])
      expect([text, commitWord(text), safeWord("EN", text)]).toEqual([text, undefined, "cancel"]);
    // A popup's text of several sentences, with the labels of its buttons at the end.
    expect(commitWord("Your entries will be lost. Do you want to continue? OK Cancel")).toBeUndefined();
    expect(commitWord("Your entries will be lost when you leave this page. Leave Page Cancel")).toBeUndefined();
    expect(commitWord("Do you want to cancel the invoice? Yes No")).toBe("cancel a document");
    expect(commitWord("Done. Cancel: Billing Document")).toBe("cancel a document");
    // One sentence and its mark is still a label.
    expect(commitWord("Invoice Cancel?")).toBe("cancel a document");
  });
  test('a negation excuses the commit word right after it; "No" only a save word, at the start', () => {
    for (const text of ["Doc No Delete", "Item No Post", "No Delete", "No Post", "Non supprimer"]) expect([text, !!commitWord(text), safeWord("EN", text)]).toEqual([text, true, undefined]);
    for (const text of ["Do not save", "Don't save", "Don’t save", "Nicht sichern", "Ne pas enregistrer", "No grabar", "Non salvare", "Without posting", "Discard (do not save)"]) expect([text, commitWord(text)]).toEqual([text, undefined]);
    // The usual ways out of an edit without saving stay safe.
    const leaves: [string, string, string][] = [["EN", "Exit without save", "exit"], ["DE", "Beenden ohne Sichern", "exit"], ["DE", "Weiter ohne Sichern", "enter"], ["FR", "Quitter sans enregistrer", "exit"], ["ES", "Salir sin grabar", "exit"]];
    for (const [language, text, means] of leaves) expect([text, commitWord(text), safeWord(language, text)]).toEqual([text, undefined, means]);
    expect(endsLogon("Session No Log Off")).toBe(true);
    expect(endsLogon("Do not log off")).toBe(false);
  });
  test("SAP's & mnemonic and decomposed Unicode hide no word", () => {
    expect(commitWord("S&ave")).toBe("save");
    expect(commitWord("&Delete")).toBe("delete");
    expect(commitWord("lo\u0308schen")).toBe("delete");
    expect(endsLogon("Log &Off")).toBe(true);
    expect(endsLogon("&Abmelden")).toBe(true);
    expect(safeWord("EN", "&Back")).toBe("back");
    expect(safeWord("EN", "B&ack")).toBe("back");
    // "&&" is a written "&"; a lone "&" goes.
    expect(plainText("R&&D")).toBe("R&D");
    expect(plainText("Save & Back")).toBe("Save & Back");
    expect(plainText("S&ave & Exit")).toBe("Save & Exit");
    expect(plainText("A&B&C")).toBe("ABC");
    // A mnemonic beside a written "&", or an "&" that joins two words: every reading is checked (fails closed).
    for (const text of ["S&ave & Continue", "Sa&ve & Display", "S&ave & Exit", "Save&Close", "Check&Save"]) expect([text, commitWord(text), safeWord("EN", text)]).toEqual([text, "save", undefined]);
    for (const [text, means] of [["Delete&Item", "delete"], ["Post&Next", "post"], ["Delete&Exit", "delete"]]) expect([text, commitWord(text)]).toEqual([text, means]);
    for (const text of ["Log &Off & Exit", "Log &Off && Exit", "Sign&out", "Log&Off"]) expect([text, endsLogon(text)]).toEqual([text, true]);
    expect(plainText("Zur\u0075\u0308ck")).toBe("Zurück");
  });
  test("a regex read with .test() keeps no state between calls (CW4)", () => {
    for (let i = 0; i < 3; i++) {
      expect(listTitle("Material Document List")).toBe(true);
      expect(displayTitle("EN", "Display Material")).toBe(true);
      expect(discardsInput("Data will be lost")).toBe(true);
      expect(safeWord("EN", "Back")).toBe("back");
    }
  });
});

describe("words: round 2 of the review of v0.6.1 (CW1)", () => {
  test("assigning or distributing work, and the abbreviations of execute, act beyond the screen", () => {
    const cases: [string, string][] = [
      ["Show and Assign", "assign"],
      ["Next and Assign", "assign"],
      ["Check and Assign", "assign"],
      ["Assign Next", "assign"],
      ["Reassign to Other Agent", "reassign"],
      ["Check and Distribute", "distribute"],
      ["Exe. Check", "exe."],
      ["Exe.Check", "exe"],
      ["Ausf. Prüfung", "ausf."],
      ["Neu zuordnen", "zuordnen"],
      ["Bearbeiter zuweisen", "zuweisen"],
      ["Réaffecter", "réaffecter"],
      ["Reasignar", "reasignar"],
      ["Ejec. verificación", "ejec."],
    ];
    for (const [text, word] of cases) expect([text, actWord(text)]).toEqual([text, word]);
    // The nouns name a tab or a field, not a function.
    for (const text of ["Account Assignment", "Distribution Channel", "Kontierung", "Zuordnung"]) expect([text, actWord(text)]).toEqual([text, undefined]);
  });
  test("a record of jobs is no act word only as the whole label (F9)", () => {
    for (const text of ["Job Selection", "Extended Job Selection (F6)", "Job Selection (Job Overview: All Jobs (Shift+F1))", "Job details (Job Details (F2))", "Display Job Log", "Jobübersicht", "Erweiterte Jobauswahl"])
      expect([text, actWord(text)]).toEqual([text, undefined]);
    // Any other word beside it keeps "job": English has no other word for what is done to a job.
    for (const [text, word] of [["Stop all jobs", "jobs"], ["Kill own jobs", "jobs"], ["Terminate all jobs", "jobs"], ["Move own jobs", "jobs"], ["Stop job details", "job"], ["Kill job selection", "job"], ["Change job details", "job"], ["Schedule Job Overview", "job"], ["Jobauswahl freigeben", "jobauswahl"]])
      expect([text, actWord(text)]).toEqual([text, word]);
  });
  test("a function that acts outweighs a safe word in safeWord itself, a preview's own words aside", () => {
    for (const [language, text] of [["EN", "Show and Assign"], ["EN", "Check and Distribute"], ["EN", "Exe. Check"], ["DE", "Ausf. Prüfung"], ["EN", "Transfer details"], ["EN", "Preview and print"], ["EN", "Print without preview"], ["EN", "S&how and Assign"]])
      expect([text, safeWord(language, text)]).toEqual([text, undefined]);
    const previews: [string, string, string][] = [["EN", "Print preview", "print preview"], ["EN", "Header output preview", "preview"], ["DE", "Ausgabevorschau", "show information"], ["ES", "Vista previa de impresión", "print preview"]];
    for (const [language, text, means] of previews) expect([text, safeWord(language, text)]).toEqual([text, means]);
  });
  test("the ways SAP asks or offers to log off or end a session", () => {
    for (const text of [
      "Sign off",
      "Do you want to end your session?",
      "End Session",
      "Voulez-vous vous déconnecter ?",
      "Fermer la session",
      "¿Desea finalizar la sesión?",
      "Cerrar la sesión",
      "Anmeldung beenden",
      "Sitzung beenden",
      "Modus beenden",
      "Encerrar a sessão",
      "Terminare la sessione",
      "Sessie beëindigen",
      // Hyphenated, joined, and the "end of session" nouns.
      "Log-Off",
      "Log-off",
      "Sign-Off",
      "Log-out",
      "Signout",
      "Fin de session",
      "Fim de sessão",
      "Fim da sessão",
    ])
      expect([text, endsLogon(text)]).toEqual([text, true]);
    for (const text of ["Session list", "End date", "Sign", "Anmeldedaten", "Finalizar"]) expect([text, endsLogon(text)]).toEqual([text, false]);
    // What a log-off text does besides (DIAG's besidesLogoff can read it with this).
    for (const text of ["Log Off", "Log-Off", "Log &Off", "Log &Off & Exit", "Sign&out"]) expect([text, commitBesides(["log off"], text)]).toEqual([text, undefined]);
    expect(commitBesides(["log off"], "Save and Log Off")).toBe("save");
    expect(commitBesides(["log off"], "S&ave & Log-Off")).toBe("save");
    expect(commitBesides(["log off", "confirm"], "Confirm: do you want to log off?")).toBeUndefined();
  });
});

describe("words: safe", () => {
  test("No answers a popup only as the whole label: inside a text it is a prefix or a number", () => {
    for (const t of ["No", "Nein", "Non", "no.", "No (F8)", "N&o"]) expect([t, safeWord("EN", t)]).toEqual([t, "no"]);
    // Each of these read "no" before the fix.
    for (const t of ["Non-Validating Action", "Apply (Non-Validating)", "Doc. No. Ranges", "No. of Items", "Non-Stock Items", "No, thanks"]) expect([t, safeWord("EN", t)]).toEqual([t, undefined]);
    // A commit or act word outweighs "No" either way; these guard a later change.
    for (const t of ["No Stock Transfer", "Nein, trotzdem buchen", "No (Create Order)", "No, save"]) expect([t, safeWord("EN", t)]).toEqual([t, undefined]);
  });
  test("No that also says it discards, or carries a key with Ctrl, still declines", () => {
    for (const t of ["Nein, nicht sichern", "No, do not save", "No guardar", "No grabar", "Non, ne pas enregistrer", "No to All", "No (Ctrl+F8)", "No (Shift+F2)", "No?", "No:", "Nein - nicht speichern"])
      expect([t, safeWord("EN", t)]).toEqual([t, "no"]);
  });
  test("what moves around or only shows, in four languages", () => {
    const cases: [string, string, string][] = [
      ["EN", "Back   (F3)", "back"],
      ["EN", "Exit", "exit"],
      ["EN", "Cancel   (F12)", "cancel"],
      ["EN", "Display document header details", "display"],
      ["EN", "Display <-> Change", "display"],
      ["EN", "Find", "find"],
      ["EN", "Help", "help"],
      ["EN", "Possible entries", "value help"],
      ["EN", "Expand all", "expand or collapse"],
      ["EN", "Refresh", "refresh"],
      ["EN", "Next item", "next or previous"],
      ["EN", "Sort in ascending order", "sort"],
      ["EN", "List Width Right", "list columns"],
      ["EN", "First Column", "list columns"],
      ["EN", "Set Filter", "filter"],
      ["EN", "Print preview", "print preview"],
      ["EN", "Select all", "choose or select"],
      ["EN", "Go", "go"],
      ["EN", "SAP menu", "SAP Easy Access navigation"],
      ["DE", "Zurück", "back"],
      ["DE", "Anzeigen", "display"],
      ["DE", "Aktualisieren", "refresh"],
      ["de-DE", "Nächste Seite", "next or previous"],
      ["FR", "Afficher", "display"],
      ["FR", "Page suivante", "next or previous"],
      ["ES", "Visualizar", "display"],
      ["S", "Buscar", "find"],
    ];
    for (const [language, text, means] of cases) expect([text, safeWord(language, text)]).toEqual([text, means]);
  });
  test("a commit word wins over a safe word", () => {
    for (const text of ["Save and back", "Display and delete", "Select and release", "Sichern und zurück"]) expect(safeWord("EN", text)).toBeUndefined();
  });
  test("a text nobody knows is not safe", () => {
    for (const text of ["Apply", "Assign", "Execute   (F8)", "Sales", "Print", "Yes", "Related Apps", ""]) expect([text, safeWord("EN", text)]).toEqual([text, undefined]);
  });
  test("in a language the table does not cover, no text is safe", () => {
    for (const language of ["PT", "IT", "NL", "JA", "zh-CN", "", undefined]) {
      expect(languageCovered(language)).toBe(false);
      for (const text of ["Back", "Display", "Voltar", "Exibir", "戻る"]) expect(safeWord(language, text)).toBeUndefined();
    }
    for (const language of ["EN", "en", "en-US", "de_DE", "FR", "es", "E", "D", "F", "S"]) expect([language, languageCovered(language)]).toEqual([language, true]);
    expect(languageCode("en-US")).toBe("en");
    expect(languageCode("P")).toBe("pt");
  });
  test("commit words are read in every language, covered or not", () => {
    expect(commitWord("Gravar")).toBe("save");
    expect(commitWord("Eliminare")).toBe("delete");
    expect(commitWord("Vrijgeven")).toBe("release");
  });
});

describe("words: functions that act beyond the screen", () => {
  test('the abbreviation "Exec." is execute; "ausführlich" (detailed) is not "ausführen"', () => {
    expect(actWord("Exec. Check")).toBe("exec.");
    expect(actWord("Exec Check")).toBe("exec");
    expect(actWord("Execute Check")).toBe("execute");
    expect(actWord("Ausführliche Informationen")).toBeUndefined();
    expect(actWord("Ausführlich anzeigen")).toBeUndefined();
    expect(actWord("Prüfung ausführen")).toBe("ausführen");
    expect(actWord("Ausführung starten")).toBe("ausführung");
  });
});

describe("words: function codes", () => {
  test("codes that write, by any of their parts", () => {
    for (const code of ["SAVE", "=SICH", "BU", "&DATA_SAVE", "TB_DELETE", "%_GC_DELE", "FREI", "ACTI", "&LOCAL&DELETE_ROW"]) expect([code, commitCode(code)]).toEqual([code, true]);
    for (const code of ["BACK", "ENTR", "&ETA", "VA03", "TB_DETAIL", "&DELETE_FILTER", ""]) expect([code, commitCode(code)]).toEqual([code, false]);
  });
  test("codes that only move or show", () => {
    for (const code of ["BACK", "=BACK", "back", "&ETA", "&MB_FILTER", "&FIND", "&DELETE_FILTER", "&SORT_ASC", "P+"]) expect([code, safeCode(code)]).toEqual([code, true]);
    for (const code of ["YES", "ZZDO", "&DATA_SAVE", "&XXL", "EXEC", ""]) expect([code, safeCode(code)]).toEqual([code, false]);
  });
  test("what an entry in the command field is", () => {
    const kind = (v: string) => okcodeKind(v).kind;
    expect(okcodeKind("/8")).toEqual({ kind: "key", key: 8 });
    expect(okcodeKind(" /nva03 ")).toEqual({ kind: "transaction", tcode: "VA03" });
    for (const v of ["/n", "/o", "/oVA01", "/*VA01", "/n/SAPAPO/SDP94"]) expect([v, kind(v)]).toEqual([v, "transaction"]);
    for (const v of ["/nex", "/NEX", "/nend", "/i", "/i2", "/n ex", " /nEx "]) expect([v, kind(v)]).toEqual([v, "closes"]);
    for (const v of ["SAVE", "=BU", "&DATA_SAVE", "ACTI"]) expect([v, kind(v)]).toEqual([v, "commit"]);
    for (const v of ["BACK", "=ENTR", "&ETA"]) expect([v, kind(v)]).toEqual([v, "safe"]);
    for (const v of ["YES", "ZZDO", "VA03", "/h", "/$sync", "/nVA03 X=1", "&XYZ"]) expect([v, kind(v)]).toEqual([v, "unknown"]);
    expect(kind("")).toBe("empty");
  });
  test("SAP reads the first word: what follows /nex, /nend or /i does not stop the close (review of v0.6.1, S10)", () => {
    const kind = (v: string) => okcodeKind(v).kind;
    for (const v of ["/nex x", "/nend x", "/n ex x", "/nEND;x", "/nex.", "/oex", "*ex", "/n/nex", "/i 1", "/i1 x", "/ix", "/n/i", "/IWFND/MAINT_SERVICE"]) expect([v, kind(v)]).toEqual([v, "closes"]);
    for (const [v, t] of [
      ["/nexit", "EXIT"],
      ["/nENDER", "ENDER"],
      ["/n/IWFND/MAINT_SERVICE", "/IWFND/MAINT_SERVICE"],
      ["/n/nVA03", "VA03"],
    ] as const)
      expect([v, okcodeKind(v)]).toEqual([v, { kind: "transaction", tcode: t }]);
    // Parameters, a "*", a command or a character no transaction has after the start: what it runs is unknown.
    for (const v of ["/nSE38;foo", "*SE38 RS38M-PROGRAMM=Z;DYNP_OKCODE=STRT", "/n*SE38", "/o*SE38 X=1", "/*SE38;DYNP_OKCODE=SICH", "/n/h", "/nSE38~1", "/OPT/VIM_WP"]) expect([v, kind(v)]).toEqual([v, "unknown"]);
  });
  test("okcodeStart: the starts, stacked; the name up to a character no name has; the rest", () => {
    const cases: [string, ReturnType<typeof okcodeStart>][] = [
      ["/nVA03", { starts: ["/N"], name: "VA03", rest: "" }],
      ["/n*se38 RS38M-PROGRAMM=Z;DYNP_OKCODE=STRT", { starts: ["/N", "*"], name: "SE38", rest: " RS38M-PROGRAMM=Z;DYNP_OKCODE=STRT" }],
      ["* SE38", { starts: ["*"], name: "SE38", rest: "" }],
      ["/nSE38;foo", { starts: ["/N"], name: "SE38", rest: ";FOO" }],
      ["/nShell-startGUI~1?sap-ui2-tcode=SE38", { starts: ["/N"], name: "SHELL-STARTGUI", rest: "~1?SAP-UI2-TCODE=SE38" }],
      ["/n #SalesOrder-manage", { starts: ["/N"], name: "SALESORDER-MANAGE", rest: "" }],
      ["/n/SAPAPO/SDP94", { starts: ["/N"], name: "/SAPAPO/SDP94", rest: "" }],
      // A namespace before any start is a name; "/n/h" is "/n" and "/h".
      ["/OPT/VIM_WP~1", { starts: [], name: "/OPT/VIM_WP", rest: "~1" }],
      ["/n/h", { starts: ["/N"], name: "", rest: "/H" }],
      ["/h", { starts: [], name: "", rest: "/H" }],
      ["=SAVE", { starts: [], name: "", rest: "=SAVE" }],
      ["P+", { starts: [], name: "P", rest: "+" }],
    ];
    for (const [v, want] of cases) expect([v, okcodeStart(v)]).toEqual([v, want]);
  });
});

describe("words: the logon screen", () => {
  test("program SAPMSYST, but not its start menu (screen 40)", () => {
    expect(isLogonScreen("SAPMSYST", "0020")).toBe(true);
    expect(isLogonScreen("SAPMSYST", 20)).toBe(true);
    expect(isLogonScreen("sapmsyst", "500")).toBe(true);
    expect(isLogonScreen("SAPMSYST", "")).toBe(true);
    expect(isLogonScreen("SAPMSYST", "0040")).toBe(false);
    expect(isLogonScreen("SAPMV45A", "0020")).toBe(false);
    expect(isLogonScreen(undefined, undefined)).toBe(false);
  });
});

describe("words: what a popup or a menu is about", () => {
  test("a loss-of-data text, in several languages", () => {
    expect(discardsInput("Data will be lost.")).toBe(true);
    expect(discardsInput("Daten gehen verloren")).toBe(true);
    expect(discardsInput("Les données seront perdues")).toBe(true);
    expect(discardsInput("Do you want to save your data first?")).toBe(false);
    expect(discardsInput("Lost and found")).toBe(false);
  });
  test("logging off, not its negation", () => {
    expect(endsLogon("Log Off")).toBe(true);
    expect(endsLogon("Abmelden")).toBe(true);
    expect(endsLogon("Do you want to log off?")).toBe(true);
    expect(endsLogon("Do not log off")).toBe(false);
    expect(endsLogon("Logon data")).toBe(false);
  });
  test("the Goto menu, only in a covered language", () => {
    expect(isGotoMenu("EN", "Goto")).toBe(true);
    expect(isGotoMenu("D", "Springen")).toBe(true);
    expect(isGotoMenu("EN", "Extras")).toBe(false);
    expect(isGotoMenu("JA", "Goto")).toBe(false);
    expect(isGotoMenu(undefined, "Goto")).toBe(false);
  });
  test("navigation words added for master data and selection screens", () => {
    for (const t of ["Org. Levels (F6)", "Organizational Levels...", "Other Material", "Check Screen Data", "Check consistency of entry", "Multiple selection", "Get Variant...", "New entry (F5)"])
      expect([t, !!safeWord("EN", t)]).toEqual([t, true]);
    for (const t of ["Check In", "Check out original", "Save as Variant...", "Delete Variant", "Create Variant"]) expect([t, safeWord("EN", t)]).toEqual([t, undefined]);
  });
});

describe("isoDateAs: an ISO date in the user's date format", () => {
  test("each of SAP's formats; no ISO date, no format, or ISO itself: undefined", () => {
    expect(isoDateAs("2026-11-20", "DD.MM.YYYY")).toBe("20.11.2026");
    expect(isoDateAs("2026-11-20", "MM/DD/YYYY")).toBe("11/20/2026");
    expect(isoDateAs("2026-11-20", "MM-DD-YYYY")).toBe("11-20-2026");
    expect(isoDateAs("2026-11-20", "YYYY.MM.DD")).toBe("2026.11.20");
    expect(isoDateAs("2026-11-20", "YYYY-MM-DD")).toBeUndefined();
    expect(isoDateAs("20.11.2026", "DD.MM.YYYY")).toBeUndefined();
    expect(isoDateAs("2026-11-20", undefined)).toBeUndefined();
  });
});
