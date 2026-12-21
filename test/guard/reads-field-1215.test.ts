/**
 * Field test of 2026-12-15 (SAP-134): reads refused under SAP_WRITE=off in display transactions, during the open-ended
 * consultant tasks of Opus 5.5 and Fable 5.2. Synthetic screens, built like the live ones (checked live on ECC and S/4
 * Web GUI and S/4 Fiori, writes off). Decided on SAP GUI (scripting), Web GUI, Fiori and Web Dynpro; DIAG is on hold.
 *
 * Now run:
 * - Web GUI: the system toolbar's Enter on a screen that only displays (SE16's "Table Contents (Enter)"), and the Enter
 *   of a popup over one, named Enter, Continue, OK or Execute (SE16's "Select Fields for Selection"). SAP GUI ran both.
 * - Every surface: "Number of Entries" as the whole label (SE16N F7, SE16's selection screen), which only counts.
 * - VL06O's selection-type buttons (WS_DELIVERY_MONITOR BUTTON1-6, 12, 13): each opens the monitor's selection screen.
 * - A transaction code with a slash ("/nV/08", "/oV/LD", "V/08" on SAP Easy Access) is a transaction; the lists take it.
 * - "Cancel Search" cancels no document (FPM's list search).
 * - Web Dynpro: OK of a search's select options (Maximum Number of Results, the Define Conditions popup).
 * - Fiori: a custom action named for showing by its id and handlers, with a text that shows (PO "Status Details").
 *
 * The refusal of an okcode the server cannot classify says nothing was sent, not that a document stays locked; a Save
 * that only keeps a variant (S/4 SE16N) is no document open for change.
 *
 * Still refused: the same labels where something says they write (Save on offer, a title that changes, a word that acts),
 * another program's buttons, a command after a slash ("/nVA02/h"), a transaction with parameters, a namespace without
 * its first slash ("SAPAPO/SDP94": the lists refuse it at startup), a select options popup with a question that writes,
 * a dialog the FPM search opens outside its select options (Organize Saved Searches), an action with an unnamed or minified handler, and the supplier invoice's "Blocked for
 * Payment" link (its handler saves pending changes before it opens the reasons: checked live).
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { commitWord, okcodeKind } from "../../src/core/words.js";
import { assessControl } from "../../src/fiori/risk.js";
import type { ControlFacts } from "../../src/fiori/ui5.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control, Screen } from "../../src/sapgui/facts.js";
import { resolve } from "../../src/sapgui/resolve.js";
import type { WdaControl, WdaPage, WdaWindow } from "../../src/webdynpro/page.js";
import { assessPress } from "../../src/webdynpro/risk.js";
import { assessAction as webAssess } from "../../src/webgui/assess.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const name = (id: string) => id.slice(id.lastIndexOf("/") + 1);
const btn = (id: string, text: string, tip = "", changeable = true): Control => ({ id, type: "GuiButton", name: name(id), text, tip, changeable });
const field = (id: string, text = ""): Control => ({ id, type: "GuiCTextField", name: name(id), text, tip: "", changeable: true });
const win = (id: string, title: string, controls: Control[]) => ({ id, title, controls: [{ id, type: id === "wnd[0]" ? "GuiMainWindow" : "GuiModalWindow", name: id, text: title, tip: "", changeable: false }, ...controls] });

function com(s: Screen, raw: Action): [string, boolean] {
  const a = normalizeAction(raw);
  const r = assess(s, a, a.id ? resolve(s, a.id) : undefined);
  return [r.risk, decide(off, a, r).run];
}
function webRated(view: string[], raw: Action, language = "EN"): Assessment {
  return webAssess(normalizeAction(raw), view.join("\n"), [], { language });
}
function web(view: string[], raw: Action, language = "EN"): [string, boolean] {
  const a = normalizeAction(raw);
  const r = webRated(view, raw, language);
  return [r.risk, decide(off, a, r).run];
}
const RUNS: [string, boolean] = ["navigate", true];
const REFUSED: [string, boolean] = ["commit", false];

// ---- SE16: the initial screen's Enter, and the field choice popup over it ----------------------------------------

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

describe("SE16: Enter on the initial screen and Execute (Enter) of its field choice", () => {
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

// ---- SE16N: Number of Entries -------------------------------------------------------------------------------------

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

describe("SE16N: Number of Entries", () => {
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

// ---- VL06O: the selection types ----------------------------------------------------------------------------------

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

describe("VL06O: the buttons of the delivery monitor open its selection screens", () => {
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

// ---- transaction codes with a slash ------------------------------------------------------------------------------

const OVKK_WEB = [
  "TRANSACTION OVKK  PROGRAM SAPL080Z  SCREEN 100  SYSTEM ABA (800) host",
  'WINDOW wnd[0]  "Change View "Pricing Procedures: Determination in Sales Docs.": Overview"',
  "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[1]/btn[5]  button  New Entries (F5)",
];
const MENU_WEB = ["TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 101  SYSTEM ABA (800) host", 'WINDOW wnd[0]  "SAP Easy Access"', "wnd[0]/tbar[0]/btn[3]  button  Back (F3)"];
const screenOf = (transaction: string, program: string, title: string, controls: Control[]): Screen => ({ transaction, program, screen: "100", language: "EN", activeWindow: "wnd[0]", windows: [win("wnd[0]", title, controls)] });
const OVKK_COM = screenOf("OVKK", "SAPL080Z", 'Change View "Pricing Procedures": Overview', [btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)"), btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")]);
const MENU_COM = screenOf("SMEN", "SAPLSMTR_NAVIGATION", "SAP Easy Access", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")]);

describe("A transaction code with a slash (V/08, V/10) is a transaction", () => {
  test("read as one: /nV/08, /oV/LD, /*V/08; a command after a slash or parameters are not", () => {
    expect(okcodeKind("/nV/08")).toEqual({ kind: "transaction", tcode: "V/08" });
    expect(okcodeKind("/oV/LD")).toEqual({ kind: "transaction", tcode: "V/LD" });
    expect(okcodeKind("/*V/08")).toEqual({ kind: "transaction", tcode: "V/08" });
    for (const v of ["/nV/08 X=1", "/nV/08/x", "/nV/h", "/nV/hs", "/nV/i3", "/nV/08;x"]) expect([v, okcodeKind(v).kind]).toEqual([v, "unknown"]);
  });
  test("Web GUI and SAP GUI: /nV/08 and /nV/10 run from a view in change mode, and V/08 alone on SAP Easy Access", () => {
    for (const value of ["/nV/08", "/nV/10", "/oV/LD"]) {
      expect([value, ...web(OVKK_WEB, { do: "okcode", value })]).toEqual([value, ...RUNS]);
      expect([value, ...com(OVKK_COM, { do: "okcode", value })]).toEqual([value, ...RUNS]);
    }
    expect(web(MENU_WEB, { do: "okcode", value: "V/08" })).toEqual(RUNS);
    expect(com(MENU_COM, { do: "okcode", value: "V/08" })).toEqual(RUNS);
  });
  test("still refused: V/08 alone where it is a function code, parameters, a command after the slash", () => {
    for (const value of ["V/08", "/nV/08 X=1", "/nV/h", "VA02/h"]) {
      expect([value, ...web(OVKK_WEB, { do: "okcode", value })]).toEqual([value, ...REFUSED]);
      expect([value, ...com(OVKK_COM, { do: "okcode", value })]).toEqual([value, ...REFUSED]);
    }
    expect(web(MENU_WEB, { do: "okcode", value: "VA02/h" })).toEqual(REFUSED);
  });
  test("the lists take it: SAP_BLOCK_TCODES=V/08 is a valid entry and blocks it; an allow list without it refuses it", () => {
    const blocked = policyFromEnv({ SAP_WRITE: "on", SAP_BLOCK_TCODES: "V/08" });
    const a = normalizeAction({ do: "okcode", value: "/nV/08" });
    const r = webRated(OVKK_WEB, { do: "okcode", value: "/nV/08" });
    const v = decide(blocked, a, r);
    expect(v.run ? "" : v.refused).toContain("transaction V/08 is blocked");
    const allowed = decide(policyFromEnv({ SAP_WRITE: "on", SAP_ALLOW_TCODES: "VA03" }), a, r);
    expect(allowed.run ? "" : allowed.refused).toContain("transaction V/08 is not in SAP_ALLOW_TCODES");
    expect(decide(policyFromEnv({ SAP_WRITE: "on", SAP_ALLOW_TCODES: "V/08" }), a, r).run).toBe(true);
  });
  test("a namespace without its first slash is no transaction: the lists refuse it at startup, the okcode is not read as one", () => {
    for (const entry of ["SAPAPO/SDP94", "ZABC/X1"])
      for (const name of ["SAP_BLOCK_TCODES", "SAP_ALLOW_TCODES"])
        expect(() => policyFromEnv({ SAP_WRITE: "on", [name]: entry })).toThrow(/is not a transaction code \(VA03, V\/08, \/SAPAPO\/SDP94; a namespace starts with \/\)/);
    for (const entry of ["V/08", "VL/1", "/SAPAPO/SDP94"]) expect(policyFromEnv({ SAP_WRITE: "on", SAP_BLOCK_TCODES: entry }).blockTcodes).toEqual([entry]);
    expect(okcodeKind("/nSAPAPO/SDP94").kind).toBe("unknown");
    expect(okcodeKind("/n/SAPAPO/SDP94")).toEqual({ kind: "transaction", tcode: "/SAPAPO/SDP94" });
    const blocked = policyFromEnv({ SAP_WRITE: "on", SAP_BLOCK_TCODES: "/SAPAPO/SDP94" });
    const a = normalizeAction({ do: "okcode", value: "/n/SAPAPO/SDP94" });
    const v = decide(blocked, a, webRated(MENU_WEB, { do: "okcode", value: "/n/SAPAPO/SDP94" }));
    expect(v.run ? "" : v.refused).toContain("transaction /SAPAPO/SDP94 is blocked");
  });
  test("an okcode the server cannot classify: nothing was sent, no lock and no hand-over, also on a view in change mode", () => {
    for (const value of ["/nV/08 X=1", "=ZZFOO"]) {
      const a = normalizeAction({ do: "okcode", value });
      for (const visible of [undefined, "tab", "window"] as const)
        for (const again of [false, true]) {
          const v = decide(off, a, webRated(OVKK_WEB, { do: "okcode", value }), again, false, visible);
          const text = v.run ? "" : v.refused;
          expect(text).toStartWith("nothing was sent:");
          expect(text).toContain("cannot classify");
          expect(text).not.toContain("locked");
          expect(text).not.toContain("releases the lock");
          expect(text).not.toContain("Stay on");
          const c = decide(off, a, assess(OVKK_COM, a, undefined), again, false, visible);
          expect(c.run ? "" : c.refused).toStartWith("nothing was sent:");
        }
    }
  });
  test("an okcode that saves is still a write, and its refusal still names the lock", () => {
    const a = normalizeAction({ do: "okcode", value: "=SAVE" });
    const v = decide(off, a, webRated(OVKK_WEB, { do: "okcode", value: "=SAVE" }), false, false, "tab");
    expect(v.run).toBe(false);
    expect(v.run ? "" : v.refused).toContain("stays locked");
  });
});

// ---- Cancel Search -----------------------------------------------------------------------------------------------

const wda = (c: Partial<WdaControl>, w: Partial<WdaWindow> = {}): [WdaControl, WdaWindow, WdaPage] => {
  const control = { kind: "button", sid: "", label: "", states: [], dom: "x", ...c } as WdaControl;
  const window = { name: "main", title: "Search: Purchase Orders", ...w, controls: [...(w.controls ?? []), control] } as WdaWindow;
  const page = { windows: window.name === "main" ? [window] : [{ name: "main", title: "Search: Purchase Orders", controls: [] }, window], ms: 0 } as WdaPage;
  return [control, window, page];
};
const wdaRisk = (c: Partial<WdaControl>, w: Partial<WdaWindow> = {}, language = "EN") => {
  const [control, window, page] = wda(c, w);
  return assessPress(control, window, page, { language }).risk;
};

describe("Cancel Search cancels no document", () => {
  test("in every covered language; Cancel with a document after it still cancels one", () => {
    for (const t of ["Cancel Search", "Cancel search", "Annuler la recherche", "Cancelar búsqueda", "Suche abbrechen"]) expect([t, commitWord(t)]).toEqual([t, undefined]);
    for (const t of ["Cancel Order", "Cancel search order", "Cancel Invoice", "Cancel 10 items"]) expect([t, commitWord(t)]).toEqual([t, "cancel a document"]);
  });
  test("Web Dynpro: FPM's Cancel Search link runs", () => {
    const sid = "fpm_list_uibb_ats.s_epm_fpm_po.fpm_list_uibb_ats_epm_po_ovp_search_list_cfg_00_:list_view.fpm_search_close";
    for (const [lang, label] of [["EN", "Cancel Search"], ["FR", "Annuler la recherche"], ["ES", "Cancelar búsqueda"], ["DE", "Suche abbrechen"]] as const)
      expect([label, wdaRisk({ kind: "link", sid, label }, {}, lang)]).toEqual([label, "navigate"]);
    expect(wdaRisk({ kind: "link", sid, label: "Cancel Purchase Order" })).toBe("commit");
  });
});

// ---- Web Dynpro: a search's select options ----------------------------------------------------------------------

const MAX_OK = "wd_select_options_20.s_epm_fpm_po.fpm_search_uibb_epm_po_ovp_search_cfg_00_.sel_opts:v_edit_max_result_po.btn_ok";
const SELOPT = "wd_select_options_20.s_epm_fpm_po.fpm_search_uibb_epm_po_ovp_search_cfg_00_.sel_opts.fiori_help_0000000001.selopt_only:v_select_options";
const VH = "wdr_selopt_20_vh_fiori.s_epm_fpm_po.fpm_search_uibb_epm_po_ovp_search_cfg_00_.sel_opts.fiori_help_0000000001:v_main_pnl";
const conditions = (extra: WdaControl[] = [], title = "Define Conditions: Purchase Order ID"): Partial<WdaWindow> => ({
  name: "popup1",
  title,
  controls: [
    { kind: "dropdown", sid: `${SELOPT}.operator_ddwn_single_1`, label: "Operator - Purchase Order ID", value: "equal to", states: ["edit"], dom: "a" },
    { kind: "field", sid: `${SELOPT}.inp_low_single_1.1`, label: "Purchase Order ID", value: "*", states: ["edit"], dom: "b" },
    { kind: "link", sid: `${SELOPT}.lnk_add_single_1`, label: "Insert New Condition", states: [], dom: "c" },
    { kind: "field", sid: `${VH}.tkn_include`, label: "Selected Items and Conditions (1)", value: "*", states: ["edit"], dom: "d" },
    { kind: "button", sid: "", label: "Cancel", states: [], dom: "e" },
    ...extra,
  ],
});

describe("Web Dynpro: OK of a search's select options takes the conditions into the search", () => {
  test("Maximum Number of Results' OK and the Define Conditions popup's OK run", () => {
    expect(wdaRisk({ sid: MAX_OK, label: "OK", states: ["emphasized"] })).toBe("navigate");
    expect(wdaRisk({ sid: "", label: "OK", states: ["emphasized"] }, conditions())).toBe("navigate");
    expect(wdaRisk({ sid: "", label: "Weiter", states: ["emphasized"] }, conditions(), "DE")).toBe("navigate");
  });
  test("still refused: another word, a control of the popup outside the select options, a question that writes, a POWL's OK", () => {
    expect(wdaRisk({ sid: MAX_OK.replace("btn_ok", "btn_save"), label: "Save", states: ["emphasized"] })).toBe("commit");
    expect(wdaRisk({ sid: MAX_OK.replace("btn_ok", "btn_apply"), label: "Apply", states: ["emphasized"] })).toBe("commit");
    const outside: WdaControl = { kind: "field", sid: "fpm_form_uibb.s_epm_fpm_po.po_form:main.note", label: "Note", states: ["edit"], dom: "z" };
    expect(wdaRisk({ sid: "", label: "OK", states: ["emphasized"] }, conditions([outside]))).toBe("commit");
    const question: WdaControl = { kind: "text", sid: `${SELOPT}.txt_question`, label: "", value: "Delete the saved search?", states: [], dom: "q" };
    expect(wdaRisk({ sid: "", label: "OK", states: ["emphasized"] }, conditions([question]))).toBe("commit");
    expect(wdaRisk({ sid: "", label: "OK", states: ["emphasized"] }, conditions([], "Delete View"))).toBe("commit");
    expect(wdaRisk({ sid: "", label: "OK", states: ["emphasized"] }, { name: "popup1", title: "Confirm", controls: [] })).toBe("commit");
    expect(wdaRisk({ sid: "powl_ui_comp.ibo_wda_inbox.powl:master_content.btn_ok", label: "OK", states: ["emphasized"] })).toBe("commit");
  });
  test("still refused: a dialog the FPM search opens outside its select options (Organize Saved Searches, Personalize)", () => {
    const ORG = "fpm_search_uibb_x.s_epm_fpm_po.fpm_search_uibb_epm_po_ovp_search_cfg_00_:v_organize";
    const organize = (title: string): Partial<WdaWindow> => ({
      name: "popup1",
      title,
      controls: [
        { kind: "table", sid: `${ORG}.tbl_saved_searches`, label: "Saved Searches", states: [], dom: "a" },
        { kind: "field", sid: `${ORG}.inp_name`, label: "Name", value: "My open orders", states: ["edit"], dom: "b" },
        { kind: "checkbox", sid: `${ORG}.cb_default`, label: "Default", value: "true", states: ["edit"], dom: "c" },
        { kind: "button", sid: `${ORG}.btn_delete`, label: "Delete", states: [], dom: "d" },
        { kind: "button", sid: "", label: "Cancel", states: [], dom: "e" },
      ],
    });
    for (const [lang, title, ok] of [["EN", "Organize Saved Searches", "OK"], ["EN", "Personalize Search", "OK"], ["DE", "Gespeicherte Suchen verwalten", "OK"], ["DE", "Gespeicherte Suchen verwalten", "Weiter"]] as const)
      expect([title, ok, wdaRisk({ sid: "", label: ok, states: ["emphasized"] }, organize(title), lang)]).toEqual([title, ok, "commit"]);
    expect(wdaRisk({ sid: `${ORG}.btn_ok`, label: "OK", states: ["emphasized"] }, organize("Organize Saved Searches"))).toBe("commit");
  });
});

// ---- Fiori: a custom action that only shows ----------------------------------------------------------------------

const STATUS_ID = "ui.ssuite.s2p.mm.pur.po.manage.st.s1::sap.suite.ui.generic.template.ObjectPage.view.Details::C_PurchaseOrderTP--action::NavToHeaderStatusDetails";
const action = (o: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.uxap.ObjectPageHeaderActionButton", id: STATUS_ID, text: "Status Details", buttonType: "Ghost", handlers: ["onCustomActionNavToHeaderStatus"], ...o });
const fiori = (f: ControlFacts, language = "EN"): [string, boolean] => {
  const r = assessControl(f, { language });
  return [r.risk, decide(off, normalizeAction({ do: "press", id: f.id } as Action), r, false, "fiori", "tab").run];
};

describe("Fiori: Manage Purchase Orders' Status Details opens the status popover", () => {
  test("it runs, in every covered language", () => {
    for (const [language, text] of [["EN", "Status Details"], ["DE", "Statusdetails"], ["FR", "Détails du statut"], ["ES", "Detalles de estado"]] as const)
      expect([language, ...fiori(action({ text }), language)]).toEqual([language, ...RUNS]);
  });
  test("still refused: a handler with no name or a minified one, a handler or an action named for a write, another text, an OData action", () => {
    const cases: ControlFacts[] = [
      action({ handlers: ["e"] }),
      action({ handlers: ["(anonymous)"] }),
      action({ handlers: [] }),
      action({ handlers: ["onCustomActionNavToHeaderStatus", "onApprove"] }),
      action({ handlers: ["onShowAndReleaseStatus"] }),
      action({ id: STATUS_ID.replace("NavToHeaderStatusDetails", "ReleaseHeaderStatus") }),
      action({ id: STATUS_ID.replace("NavToHeaderStatusDetails", "HeaderStatusDetails") }),
      action({ text: "Release" }),
      action({ text: "Process Status" }),
      action({ id: STATUS_ID.replace("--action::NavToHeaderStatusDetails", "--action::C_PurchaseOrderTP.C_PurchaseOrderTP_Entities::NavToHeaderStatusDetails") }),
      action({ id: "fe::ObjectPage::DataFieldForAction::C_PurchaseOrderTP.NavToStatus", handlers: ["onCallAction"] }),
    ];
    for (const f of cases) expect([f.id.slice(-50), f.text, f.handlers, ...fiori(f)]).toEqual([f.id.slice(-50), f.text, f.handlers, ...REFUSED]);
  });
  test("the supplier invoice's Blocked for Payment link stays refused: its handler saves pending changes first", () => {
    const f: ControlFacts = { type: "sap.m.Link", id: "application-SupplierInvoice-process-component---MMIV_HEADER_ID_S1--idS2P.MM.MSI.LinkPaymentBlockingReason", text: "Blocked for Payment", href: "", handlers: ["e"] };
    expect(fiori(f)).toEqual(REFUSED);
  });
});
