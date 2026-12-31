/**
 * SAP-209 (GitHub #236): Edit > Incompletion log ("Bearbeiten > Unvollständigkeitsprotokoll", Ctrl+F8) of a sales
 * document was refused with writes off. It lists the fields still missing and lets the user jump to them; it saves
 * nothing (live, ECC 800, VA21 create mode, 2026-12-17: on a complete quotation SAP only says "Der Beleg ist
 * vollständig"). The rule is the function's name, as for "Document flow": the same entry in VA01/VA02/VA21/VA22,
 * VA11 or VA41, on every surface. A delivery's "Incompleteness" (VL01N/VL02N) is another name and is not covered; a
 * test below keeps it refused. Synthetic screens built like the live VA21 overview, which
 * offers Save, so the rule for a screen that only displays does not carry it. Each read is tested both ways: it runs,
 * and a write next to it (Save, a commit word, an unknown entry of the same menu) is still refused.
 */
import { describe, expect, test } from "bun:test";
import type { DiagKey, DiagScreen, DiagWindow } from "../../src/surfaces/diag/decoder/index.js";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import type { Action } from "../../src/core/types.js";
import { safeWord } from "../../src/guard/words.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen } from "../../src/surfaces/sapgui/facts.js";
import { resolve } from "../../src/surfaces/sapgui/resolve.js";
import { assessDiag, resolveTarget } from "../../src/surfaces/diag/index.js";
import { assessAction as webAssess } from "../../src/surfaces/webgui/assess.js";
import type { MenuEntry } from "../../src/surfaces/webgui/page/menus.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const RUNS: [string, boolean] = ["navigate", true];
const REFUSED: [string, boolean] = ["commit", false];

/** The texts of the live screens, German and English logon. */
const T = {
  DE: {
    title: "Angebot anlegen: Übersicht",
    save: "Sichern (Strg+S)",
    back: "Zurück (F3)",
    tops: ["Verkaufsbeleg", "Bearbeiten", "Springen", "Zusätze", "Umfeld", "System", "Hilfe"],
    incomp: "Unvollständigkeitsprotokoll",
    pricing: "Neue Preisfindung",
    del: "Position löschen",
  },
  EN: {
    title: "Create Quotation: Overview",
    save: "Save (Ctrl+S)",
    back: "Back (F3)",
    tops: ["Sales Document", "Edit", "Goto", "Extras", "Environment", "System", "Help"],
    incomp: "Incompletion log",
    pricing: "New Pricing",
    del: "Delete Item",
  },
} as const;
type Lang = keyof typeof T;
const LANGS: Lang[] = ["DE", "EN"];

describe("words: the incompletion log is a named display function", () => {
  test("its names in English and German, also with the key Web GUI shows", () => {
    for (const t of ["Incompletion log", "Incompletion Log", "Incompletion log (Ctrl+F8)", "Unvollständigkeitsprotokoll", "Unvollständigkeitsprotokoll (CTRL+F8)", "Unvollständigkeitsprotokoll   (Strg+F8)"])
      for (const l of LANGS) expect([t, l, safeWord(l, t)]).toEqual([t, l, "show information"]);
  });
  test("a word that writes or acts beside it still wins", () => {
    for (const t of ["Delete incompletion log", "Print incompletion log", "Unvollständigkeitsprotokoll drucken", "Unvollständigkeitsprotokoll löschen"]) expect([t, safeWord("EN", t)]).toEqual([t, undefined]);
  });
  test("a delivery's Incompleteness (VL01N/VL02N) is another name and is not covered", () => {
    for (const [l, t] of [["EN", "Incompleteness"], ["DE", "Unvollständigkeit"]] as const) expect([l, t, safeWord(l, t)]).toEqual([l, t, undefined]);
  });
  test("in a language the words do not cover, the name proves nothing", () => {
    expect(safeWord("JA", "Incompletion log")).toBeUndefined();
  });
});

// ---- Web GUI ------------------------------------------------------------------------------------------------

function webView(l: Lang, tcode = "VA21"): string {
  return [
    `TRANSACTION ${tcode}  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM XYZ (100) host`,
    `WINDOW wnd[0]  "${T[l].title}"`,
    "wnd[0]/tbar[0]/okcd  command-field",
    `wnd[0]/tbar[0]/btn[11]  button  ${T[l].save}`,
    `wnd[0]/tbar[0]/btn[3]  button  ${T[l].back}`,
    'wnd[0]/usr/subSUBSCREEN_HEADER:SAPMV45A:4021/subPART-SUB:SAPMV45A:4701/ctxtKUAGV-KUNNR  field  Sold-To Party = "1033"  (edit)  (f4)',
    `wnd[0]/mbar  menubar  ${T[l].tops.map((t, i) => `${t} {menu[${i}]}`).join(", ")}`,
  ].join("\n");
}
const webMenus = (l: Lang): MenuEntry[] => [
  ...T[l].tops.map((text, i) => ({ sid: `wnd[0]/mbar/menu[${i}]`, text, key: "" })),
  { sid: "wnd[0]/mbar/menu[1]/menu[10]", text: T[l].pricing, key: "" },
  { sid: "wnd[0]/mbar/menu[1]/menu[11]", text: T[l].del, key: "" },
  { sid: "wnd[0]/mbar/menu[1]/menu[12]", text: T[l].incomp, key: "CTRL_F8" },
];
function web(l: Lang, raw: Action, tcode = "VA21"): [string, boolean] {
  const a = normalizeAction(raw);
  const r = webAssess(a, webView(l, tcode), webMenus(l), { language: l });
  return [r.risk, decide(off, a, r).run];
}

describe("Web GUI: Edit > Incompletion log runs with writes off", () => {
  for (const l of LANGS) {
    test(`${l}: the menu entry and its key Ctrl+F8, in create and change mode, quotation, order, inquiry`, () => {
      for (const tcode of ["VA21", "VA22", "VA01", "VA02", "VA11"]) {
        expect([tcode, web(l, { do: "select", id: "wnd[0]/mbar/menu[1]/menu[12]" }, tcode)]).toEqual([tcode, RUNS]);
        expect([tcode, web(l, { do: "key", key: "Control+F8" }, tcode)]).toEqual([tcode, RUNS]);
      }
    });
    test(`${l}: Save, a commit word and an unknown entry of the same menu are still refused`, () => {
      expect(web(l, { do: "press", id: "wnd[0]/tbar[0]/btn[11]" })).toEqual(REFUSED);
      expect(web(l, { do: "key", key: "Control+S" })).toEqual(REFUSED);
      expect(web(l, { do: "select", id: "wnd[0]/mbar/menu[1]/menu[11]" })).toEqual(REFUSED);
      expect(web(l, { do: "select", id: "wnd[0]/mbar/menu[1]/menu[10]" })).toEqual(REFUSED);
    });
  }
});

// ---- SAP GUI scripting ----------------------------------------------------------------------------------------

const name = (id: string) => id.slice(id.lastIndexOf("/") + 1);
const btn = (id: string, tip: string): Control => ({ id, type: "GuiButton", name: name(id), text: "", tip, changeable: true });
const menu = (id: string, text: string): Control => ({ id, type: "GuiMenu", name: name(id), text, tip: "", changeable: true });
function sapgui(l: Lang, tcode = "VA21"): Screen {
  const controls: Control[] = [
    { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: T[l].title, tip: "", changeable: false },
    { id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd" },
    btn("wnd[0]/tbar[0]/btn[11]", T[l].save.replace(" (", "   (")),
    btn("wnd[0]/tbar[0]/btn[3]", T[l].back.replace(" (", "   (")),
    ...T[l].tops.map((t, i) => menu(`wnd[0]/mbar/menu[${i}]`, t)),
    menu("wnd[0]/mbar/menu[1]/menu[10]", T[l].pricing),
    menu("wnd[0]/mbar/menu[1]/menu[11]", T[l].del),
    menu("wnd[0]/mbar/menu[1]/menu[12]", T[l].incomp),
  ];
  return { transaction: tcode, program: "SAPMV45A", screen: "4001", language: l, activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: T[l].title, controls }] };
}
function gui(l: Lang, raw: Action, tcode = "VA21"): [string, boolean] {
  const s = sapgui(l, tcode);
  const a = normalizeAction(raw);
  const r = assess(s, a, a.id ? resolve(s, a.id) : undefined);
  return [r.risk, decide(off, a, r).run];
}

describe("SAP GUI scripting: Edit > Incompletion log runs with writes off", () => {
  for (const l of LANGS) {
    test(`${l}: the menu entry, in create and change mode`, () => {
      for (const tcode of ["VA21", "VA22", "VA01", "VA02"]) expect([tcode, gui(l, { do: "select", id: "wnd[0]/mbar/menu[1]/menu[12]" }, tcode)]).toEqual([tcode, RUNS]);
    });
    test(`${l}: Save, a commit word and an unknown entry of the same menu are still refused`, () => {
      expect(gui(l, { do: "press", id: "wnd[0]/tbar[0]/btn[11]" })).toEqual(REFUSED);
      expect(gui(l, { do: "select", id: "wnd[0]/mbar/menu[1]/menu[11]" })).toEqual(REFUSED);
      expect(gui(l, { do: "select", id: "wnd[0]/mbar/menu[1]/menu[10]" })).toEqual(REFUSED);
    });
  }
});

// ---- SAP GUI over DIAG: a menu entry runs with its key -------------------------------------------------------

const key = (vkey: number, k: string, text: string): DiagKey => ({ vkey, key: k, text, tooltip: "", icon: "", enabled: true });
function diag(l: Lang, tcode = "VA21"): DiagScreen {
  const w = {
    index: 0,
    modal: false,
    title: T[l].title,
    program: "SAPMV45A",
    dynpro: "4001",
    guiStatus: "",
    guiStatusProgram: "",
    size: { rows: 30, cols: 120 },
    menus: [],
    toolbar: [],
    keys: [key(11, "Ctrl+S", T[l].save.replace(/ \(.*/, "")), key(3, "F3", T[l].back.replace(/ \(.*/, "")), key(32, "Ctrl+F8", T[l].incomp), key(31, "Ctrl+F7", T[l].pricing)],
    keysRead: true,
    elements: [],
    tabstrips: [],
    tables: [],
    controls: [],
    containers: [],
  };
  return { mode: 0, step: 1, session: { language: l === "DE" ? "D" : "E", tcode }, windows: [w as unknown as DiagWindow] } as DiagScreen;
}
function viaDiag(l: Lang, raw: Action, tcode = "VA21"): [string, boolean] {
  const s = diag(l, tcode);
  const a = normalizeAction(raw);
  const r = assessDiag(s, a, resolveTarget(s, a));
  return [r.risk, decide(off, a, r).run];
}

describe("DIAG: the incompletion log's key runs with writes off", () => {
  for (const l of LANGS) {
    test(`${l}: Ctrl+F8, in create and change mode`, () => {
      for (const tcode of ["VA21", "VA22", "VA01", "VA02"]) expect([tcode, viaDiag(l, { do: "key", key: "Ctrl+F8" }, tcode)]).toEqual([tcode, RUNS]);
    });
    test(`${l}: Save and an unknown key of the same screen are still refused`, () => {
      expect(viaDiag(l, { do: "key", key: "Ctrl+S" })).toEqual(REFUSED);
      expect(viaDiag(l, { do: "key", key: "Ctrl+F7" })).toEqual(REFUSED);
    });
  }
});
