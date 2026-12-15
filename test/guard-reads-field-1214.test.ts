/**
 * Field test of 2026-12-14 (SAP-107): reads still refused under SAP_WRITE=off, each the run's only way forward.
 * Synthetic screens, built like the live ones. Decided on SAP GUI (scripting) and Web GUI; DIAG is on hold.
 *
 * Now run:
 * - "Execute (Enter)" on a selection screen in a popup: the Repository Info System's "Find" popup (SE11, SE24, SE80
 *   F4 when the personal value list is empty). Enter there runs the search, as F8 runs a report; a popup whose switches
 *   say it updates still refuses it (Web GUI's updateRun). SAP GUI ran it already.
 * - Enter's own names ("Copy (Enter)", "Übernehmen") on a popup whose title says it displays: SE09's "Display..."
 *   (Display Individually) takes the request to display.
 * - A button in the body of a display popup over a display screen: XD03's and VD03's "Customer's sales areas..." and
 *   "All sales areas...", which list sales areas to choose from.
 * - CJ20N's toolbar "Open" (SAPLCNPB_M OPEN): asks which project to open; on SAP GUI also when named by its text.
 *
 * Still refused: the same names elsewhere (SE38's "Copy Program", a change transaction's popup, another program's OPEN),
 * the popup's own Create, and any button whose words write or act.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../src/core/action.js";
import { decide, policyFromEnv } from "../src/core/guard.js";
import type { Action, Assessment } from "../src/core/types.js";
import { assess, toolbarButton } from "../src/sapgui/assess.js";
import type { Control, Screen } from "../src/sapgui/facts.js";
import { resolve } from "../src/sapgui/resolve.js";
import { assessAction as webAssess } from "../src/webgui/assess.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const name = (id: string) => id.slice(id.lastIndexOf("/") + 1);
const btn = (id: string, text: string, tip = "", changeable = true): Control => ({ id, type: "GuiButton", name: name(id), text, tip, changeable });
const field = (id: string, text = ""): Control => ({ id, type: "GuiCTextField", name: name(id), text, tip: "", changeable: true });
const win = (id: string, title: string, controls: Control[]) => ({ id, title, controls: [{ id, type: id === "wnd[0]" ? "GuiMainWindow" : "GuiModalWindow", name: id, text: title, tip: "", changeable: false }, ...controls] });

/** SAP GUI (scripting): the assessment and whether it runs with writes off. */
function com(s: Screen, raw: Action): [string, boolean] {
  const a = normalizeAction(raw);
  const r = assess(s, a, a.id ? resolve(s, a.id) : undefined);
  return [r.risk, decide(off, a, r).run];
}
/** Web GUI: the same, from a view's text. */
function web(view: string[], raw: Action, language = "EN"): [string, boolean] {
  const a = normalizeAction(raw);
  const r: Assessment = webAssess(a, view.join("\n"), [], { language });
  return [r.risk, decide(off, a, r).run];
}
const RUNS: [string, boolean] = ["navigate", true];
const REFUSED: [string, boolean] = ["commit", false];

// ---- the Repository Info System's Find popup ---------------------------------------------------------------------

const LANGS = [
  { lang: "EN", title: "Repository Info System: Find Tables", execute: "Execute", enter: "Enter", multi: "Multiple selection" },
  { lang: "DE", title: "Infosystem: Tabellen suchen", execute: "Ausführen", enter: "Enter", multi: "Mehrfachselektion" },
  { lang: "FR", title: "Système d'information du référentiel : rechercher tables", execute: "Exécuter", enter: "Entrée", multi: "Sélection multiple" },
  { lang: "ES", title: "Sistema info repository: buscar tablas", execute: "Ejecutar", enter: "Intro", multi: "Selección múltiple" },
];

function risWeb(l: (typeof LANGS)[number], opts: { selection?: boolean; enterText?: string; extra?: string[] } = {}): string[] {
  const sel = opts.selection ?? true;
  return [
    "TRANSACTION SE11  PROGRAM SAPLSD_ENTRY  SCREEN 1000  SYSTEM ABA (800) host",
    'WINDOW wnd[0]  "ABAP Dictionary: Initial Screen"',
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    `WINDOW wnd[1]  "${l.title}"`,
    `wnd[1]/usr/txt${sel ? "KEY1-LOW" : "TABNAME"}  field  Table Name = "T000"  (edit)`,
    ...(sel ? [`wnd[1]/usr/btn%_KEY1_%_APP_%-VALU_PUSH  button  ${l.multi}`] : []),
    'wnd[1]/usr/txtLOOPC  field  Maximum No. of Hits = "200"  (edit)',
    ...(opts.extra ?? []),
    `wnd[1]/tbar[0]/btn[0]  button  ${opts.enterText ?? `${l.execute} (${l.enter})`}`,
    "wnd[1]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
    "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
  ];
}

function risCom(l: (typeof LANGS)[number]): Screen {
  return {
    transaction: "SE11",
    program: "SAPLSD_ENTRY",
    screen: "1000",
    language: l.lang,
    activeWindow: "wnd[1]",
    windows: [
      win("wnd[0]", "ABAP Dictionary: Initial Screen", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")]),
      win("wnd[1]", l.title, [
        field("wnd[1]/usr/txtKEY1-LOW", "T000"),
        btn("wnd[1]/usr/btn%_KEY1_%_APP_%-VALU_PUSH", "", l.multi),
        btn("wnd[1]/tbar[0]/btn[0]", "", `${l.execute}   (${l.enter})`),
        btn("wnd[1]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)"),
        btn("wnd[1]/tbar[0]/btn[12]", "", "Cancel   (F12)"),
      ]),
    ],
  };
}

describe("Execute (Enter) on a selection screen in a popup: the Repository Info System's Find", () => {
  test("Web GUI: the button and the key Enter run with writes off, in every covered language", () => {
    for (const l of LANGS) {
      expect([l.lang, ...web(risWeb(l), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, l.lang)]).toEqual([l.lang, ...RUNS]);
      expect([l.lang, ...web(risWeb(l), { do: "key", key: "Enter" }, l.lang)]).toEqual([l.lang, ...RUNS]);
    }
  });
  test("SAP GUI: the same, as before", () => {
    for (const l of LANGS) {
      expect([l.lang, ...com(risCom(l), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })]).toEqual([l.lang, ...RUNS]);
      expect([l.lang, ...com(risCom(l), { do: "key", key: 0 })]).toEqual([l.lang, ...RUNS]);
    }
  });
  test("Web GUI: stays refused on a popup that is no selection screen, with another word, and where the selection updates", () => {
    const en = LANGS[0]!;
    const press = { do: "press", id: "wnd[1]/tbar[0]/btn[0]" } as const;
    expect(web(risWeb(en, { selection: false }), press)).toEqual(REFUSED);
    for (const enterText of ["Execute and Print (Enter)", "Execute Transport (Enter)", "Process (Enter)", "Start (Enter)", "Delete (Enter)"])
      expect([enterText, ...web(risWeb(en, { enterText }), press)]).toEqual([enterText, ...REFUSED]);
    // A test-run switch not ticked, or an update run chosen, in the popup's selection: Execute updates.
    expect(web(risWeb(en, { extra: ["wnd[1]/usr/chkP_TEST  checkbox  [ ] Test Run"] }), press)).toEqual(REFUSED);
    expect(web(risWeb(en, { extra: ["wnd[1]/usr/radP_UPDATE  radio  [x] Update Run"] }), press)).toEqual(REFUSED);
    expect(web(risWeb(en, { extra: ["wnd[1]/usr/chkP_TEST  checkbox  [x] Test Run"] }), press)).toEqual(RUNS);
  });
});

// ---- SE09's Display... popup -------------------------------------------------------------------------------------

const DISPLAY = [
  { lang: "EN", title: "Display...", copy: "Copy", enter: "Enter" },
  { lang: "DE", title: "Anzeigen...", copy: "Übernehmen", enter: "Enter" },
  { lang: "FR", title: "Afficher...", copy: "Copier", enter: "Entrée" },
  { lang: "ES", title: "Visualizar...", copy: "Copiar", enter: "Intro" },
];

function se09Web(title: string, enterText: string): string[] {
  return [
    "TRANSACTION SE09  PROGRAM RDDM0001  SCREEN 100  SYSTEM ABA (800) host",
    'WINDOW wnd[0]  "Transport Organizer"',
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[1]/btn[5]  button  Display Individually (F5)",
    `WINDOW wnd[1]  "${title}"`,
    'wnd[1]/usr/ctxtGV_1200_TRKORR  field  Request/Task = "ABAK900018"  (edit)  (f4)',
    `wnd[1]/tbar[0]/btn[0]  button  ${enterText}`,
    "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
  ];
}
function se09Com(lang: string, title: string, enterTip: string, tcode = "SE09", main = "Transport Organizer"): Screen {
  return {
    transaction: tcode,
    program: "RDDM0001",
    screen: "1200",
    language: lang,
    activeWindow: "wnd[1]",
    windows: [
      win("wnd[0]", main, [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)"), btn("wnd[0]/tbar[1]/btn[5]", "", "Display Individually   (F5)")]),
      win("wnd[1]", title, [field("wnd[1]/usr/ctxtGV_1200_TRKORR", "ABAK900018"), btn("wnd[1]/tbar[0]/btn[0]", "", enterTip), btn("wnd[1]/tbar[0]/btn[12]", "", "Cancel   (F12)")]),
    ],
  };
}

describe("Enter's own names on a popup whose title says it displays: SE09's Display...", () => {
  test("Copy (Enter) and its key run with writes off on SAP GUI and Web GUI, in every covered language", () => {
    for (const d of DISPLAY) {
      const label = `${d.copy} (${d.enter})`;
      expect([d.lang, ...web(se09Web(d.title, label), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, d.lang)]).toEqual([d.lang, ...RUNS]);
      expect([d.lang, ...web(se09Web(d.title, label), { do: "key", key: "Enter" }, d.lang)]).toEqual([d.lang, ...RUNS]);
      const s = se09Com(d.lang, d.title, `${d.copy}   (${d.enter})`);
      expect([d.lang, ...com(s, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })]).toEqual([d.lang, ...RUNS]);
      expect([d.lang, ...com(s, { do: "key", key: 0 })]).toEqual([d.lang, ...RUNS]);
    }
  });
  test("elsewhere Copy (Enter) still copies: SE38's Copy Program, a title that acts or changes, a language not covered", () => {
    for (const title of ["Copy Program", "Display and Copy Request", "Change...", "Create Request", "Transport Organizer"]) {
      expect([title, ...web(se09Web(title, "Copy (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })]).toEqual([title, ...REFUSED]);
      expect([title, ...com(se09Com("EN", title, "Copy   (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })]).toEqual([title, ...REFUSED]);
    }
    expect(web(se09Web("Display...", "Copy (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, "IT")).toEqual(REFUSED);
    expect(com(se09Com("IT", "Display...", "Copy   (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toEqual(REFUSED);
    // A word that acts besides Enter's names, on the display popup.
    expect(web(se09Web("Display...", "Copy and Release (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toEqual(REFUSED);
    expect(com(se09Com("EN", "Display...", "Release   (Enter)"), { do: "press", id: "wnd[1]/tbar[0]/btn[0]" })).toEqual(REFUSED);
  });
});

// ---- XD03 / VD03's initial popup ---------------------------------------------------------------------------------

const AREAS = [
  { lang: "EN", main: "Customer Display: Initial Screen", all: "All sales areas...", own: "Customer's sales areas..." },
  { lang: "DE", main: "Debitor anzeigen: Einstieg", all: "Alle Vertriebsbereiche...", own: "Vertriebsbereiche des Debitors..." },
  { lang: "FR", main: "Afficher client : écran initial", all: "Toutes les organisations commerciales...", own: "Domaines commerciaux du client..." },
  { lang: "ES", main: "Visualizar deudor: Imagen inicial", all: "Todas las áreas de ventas...", own: "Áreas de ventas del cliente..." },
];

function vd03Web(a: (typeof AREAS)[number], opts: { main?: string; popup?: string; tcode?: string; body?: string[]; save?: boolean } = {}): string[] {
  return [
    `TRANSACTION ${opts.tcode ?? "VD03"}  PROGRAM SAPMF02D  SCREEN 108  SYSTEM S4H (300) host`,
    `WINDOW wnd[0]  "${opts.main ?? a.main}"`,
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    ...(opts.save ? ["wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)"] : []),
    `WINDOW wnd[1]  "${opts.popup ?? opts.main ?? a.main}"`,
    "wnd[1]/usr/btnSEARCH_CUSTOMER  button  Find",
    'wnd[1]/usr/ctxtRF02D-KUNNR  field  Customer = "17100001"  (edit)  (f4)',
    'wnd[1]/usr/ctxtRF02D-VKORG  field  Sales Organization = "1710"  (edit)  (f4)',
    `wnd[1]/usr/btnBUTTON1  button  ${a.all}`,
    `wnd[1]/usr/btnBUTTON2  button  ${a.own}`,
    ...(opts.body ?? []),
    "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)",
    "wnd[1]/tbar[0]/btn[7]  button  Create (F7)",
    "wnd[1]/tbar[0]/btn[8]  button  Change (F8)",
    "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
  ];
}
function vd03Com(a: (typeof AREAS)[number], opts: { main?: string; tcode?: string; body?: Control[]; save?: boolean } = {}): Screen {
  const title = opts.main ?? a.main;
  return {
    transaction: opts.tcode ?? "XD03",
    program: "SAPMF02D",
    screen: "0101",
    language: a.lang,
    activeWindow: "wnd[1]",
    windows: [
      // Under a popup SAP GUI often gives the main window's command field only: the titles decide.
      win("wnd[0]", title, opts.save ? [btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)")] : []),
      win("wnd[1]", title, [
        btn("wnd[1]/usr/btnSEARCH_CUSTOMER", "Find"),
        field("wnd[1]/usr/ctxtRF02D-KUNNR", "1033"),
        btn("wnd[1]/usr/btnBUTTON1", a.all),
        btn("wnd[1]/usr/btnBUTTON2", a.own),
        ...(opts.body ?? []),
        btn("wnd[1]/tbar[0]/btn[0]", "", "Continue   (Enter)"),
        btn("wnd[1]/tbar[0]/btn[7]", "", "Create   (F7)"),
        btn("wnd[1]/tbar[0]/btn[8]", "", "Change   (F8)"),
        btn("wnd[1]/tbar[0]/btn[12]", "", "Cancel   (F12)"),
      ]),
    ],
  };
}

describe("a button in the body of a display popup over a display screen: XD03 / VD03's sales areas", () => {
  test("All sales areas... and Customer's sales areas... run with writes off on SAP GUI and Web GUI, in every covered language", () => {
    for (const a of AREAS)
      for (const id of ["wnd[1]/usr/btnBUTTON1", "wnd[1]/usr/btnBUTTON2"]) {
        expect([a.lang, id, ...web(vd03Web(a), { do: "press", id }, a.lang)]).toEqual([a.lang, id, ...RUNS]);
        expect([a.lang, id, ...com(vd03Com(a), { do: "press", id })]).toEqual([a.lang, id, ...RUNS]);
      }
  });
  test("still refused: the popup's Create, a body button that writes or acts, a change transaction, Save on offer, a language not covered", () => {
    const en = AREAS[0]!;
    expect(web(vd03Web(en), { do: "press", id: "wnd[1]/tbar[0]/btn[7]" })).toEqual(REFUSED);
    expect(com(vd03Com(en), { do: "press", id: "wnd[1]/tbar[0]/btn[7]" })).toEqual(REFUSED);
    for (const text of ["Delete sales area", "Print sales areas", "Copy sales areas", "Assign sales area"]) {
      expect([text, ...web(vd03Web(en, { body: [`wnd[1]/usr/btnBUTTON3  button  ${text}`] }), { do: "press", id: "wnd[1]/usr/btnBUTTON3" })]).toEqual([text, ...REFUSED]);
      expect([text, ...com(vd03Com(en, { body: [btn("wnd[1]/usr/btnBUTTON3", text)] }), { do: "press", id: "wnd[1]/usr/btnBUTTON3" })]).toEqual([text, ...REFUSED]);
    }
    // XD02: the same popup over a change transaction.
    expect(web(vd03Web(en, { main: "Customer Change: Initial Screen", tcode: "XD02" }), { do: "press", id: "wnd[1]/usr/btnBUTTON2" })).toEqual(REFUSED);
    expect(com(vd03Com(en, { main: "Customer Change: Initial Screen", tcode: "XD02" }), { do: "press", id: "wnd[1]/usr/btnBUTTON2" })).toEqual(REFUSED);
    // A display popup over a screen whose own title does not say display (and no display transaction).
    expect(web(vd03Web(en, { main: "Customer Master", popup: "Display Customer", tcode: "ZCUST" }), { do: "press", id: "wnd[1]/usr/btnBUTTON2" })).toEqual(REFUSED);
    // Save on offer in the main window.
    expect(web(vd03Web(en, { save: true }), { do: "press", id: "wnd[1]/usr/btnBUTTON2" })).toEqual(REFUSED);
    expect(com(vd03Com(en, { save: true }), { do: "press", id: "wnd[1]/usr/btnBUTTON2" })).toEqual(REFUSED);
    expect(web(vd03Web(en), { do: "press", id: "wnd[1]/usr/btnBUTTON2" }, "IT")).toEqual(REFUSED);
  });
});

// ---- CJ20N's toolbar Open ----------------------------------------------------------------------------------------

const TB = "wnd[0]/shellcont/shellcont/shell/shellcont[0]/shell/shellcont[0]/shell";
const CJ_BUTTONS = [
  { id: "OPEN", text: "Open", tip: "Open", type: "Button" },
  { id: "CREA_TB", text: "Create", tip: "Create", type: "Menu" },
  { id: "DELE", text: "Delete", tip: "Delete", type: "Button" },
  { id: "PCPY", text: "Copy", tip: "Copy", type: "Button" },
];
function cj20nCom(program = "SAPLCNPB_M", buttons = CJ_BUTTONS): Screen {
  return {
    transaction: "CJ20N",
    program,
    screen: "1000",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [win("wnd[0]", "Project Builder", [{ id: TB, type: "GuiShell", sub: "Toolbar", name: "shell", text: "", tip: "", changeable: true, buttons }])],
  };
}
function cj20nWeb(program = "SAPLCNPB_M"): string[] {
  return [
    `TRANSACTION CJ20N  PROGRAM ${program}  SCREEN 1000  SYSTEM ABA (800) host`,
    'WINDOW wnd[0]  "Project Builder"',
    "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
    `${TB}/btnOPEN  button  Open`,
    `${TB}/btnDELE  button  Delete`,
    `${TB}/btnPCPY  button  Copy`,
  ];
}

describe("CJ20N's toolbar Open (SAPLCNPB_M OPEN)", () => {
  test("SAP GUI: by its code and by its text it runs with writes off; the button pressed is OPEN", () => {
    for (const button of ["OPEN", "Open", "open"]) expect([button, ...com(cj20nCom(), { do: "toolbar", id: TB, button })]).toEqual([button, ...RUNS]);
    expect(toolbarButton(cj20nCom().windows[0]!.controls[1], "Open")?.id).toBe("OPEN");
    expect(toolbarButton(cj20nCom().windows[0]!.controls[1], "OPEN")?.id).toBe("OPEN");
  });
  test("Web GUI: pressed or named in a toolbar action, it runs with writes off", () => {
    expect(web(cj20nWeb(), { do: "press", id: `${TB}/btnOPEN` })).toEqual(RUNS);
    expect(web(cj20nWeb(), { do: "toolbar", id: TB, button: "OPEN" })).toEqual(RUNS);
  });
  test("still refused: OPEN of another program, the other buttons by code or text, a text that names two buttons", () => {
    expect(com(cj20nCom("ZPROJECT"), { do: "toolbar", id: TB, button: "OPEN" })).toEqual(REFUSED);
    expect(web(cj20nWeb("ZPROJECT"), { do: "press", id: `${TB}/btnOPEN` })).toEqual(REFUSED);
    for (const button of ["DELE", "Delete", "PCPY", "Copy"]) expect([button, ...com(cj20nCom(), { do: "toolbar", id: TB, button })]).toEqual([button, ...REFUSED]);
    expect(web(cj20nWeb(), { do: "press", id: `${TB}/btnDELE` })).toEqual(REFUSED);
    // OPEN with a text that writes is not CJ20N's Open.
    const odd = [{ id: "OPEN", text: "Open and Release", tip: "", type: "Button" }];
    expect(com(cj20nCom("SAPLCNPB_M", odd), { do: "toolbar", id: TB, button: "OPEN" })).toEqual(REFUSED);
    // Two buttons with the text: neither is taken for it.
    const twice = [...CJ_BUTTONS, { id: "OPEN2", text: "Open", tip: "", type: "Button" }];
    expect(toolbarButton(cj20nCom("SAPLCNPB_M", twice).windows[0]!.controls[1], "Open")).toBeUndefined();
    expect(com(cj20nCom("SAPLCNPB_M", twice), { do: "toolbar", id: TB, button: "Open" })).toEqual(REFUSED);
  });
});
