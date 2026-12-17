import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../src/core/action.js";
import { decide, policyFromEnv } from "../src/core/guard.js";
import type { Action, Assessment } from "../src/core/types.js";
import { addressSearch, ValueHelpTrail } from "../src/core/value-help.js";
import type { DiagKey, DiagScreen, DiagWindow } from "../src/diag/index.js";
import { assessDiag } from "../src/sapgui-diag/index.js";
import { assess } from "../src/sapgui/assess.js";
import type { Control, Screen, Transport } from "../src/sapgui/facts.js";
import { HostError } from "../src/sapgui/host.js";
import { sapguiSurface } from "../src/sapgui/index.js";
import { resolve } from "../src/sapgui/resolve.js";
import { assessAction } from "../src/webgui/assess.js";

// SAP-208 (GitHub #236): F4 on VA21's sold-to or ship-to party, with the search help "Customers by Address Attributes",
// opens a plain popup before the hit list: "Kunden nach Adreßattributen suchen" / "Cust. search using addr. attrib.",
// fields ADDR1_DATA-*, Enter named "Übernehmen (Eingabe)" / "Copy (Enter)". Its Enter only runs the search (live,
// ECC 800, 2026-12-17: the next screen is the hit list "Wertebereich einschränken", 103 entries). It runs with writes
// off where a value help opened the popup; the same name elsewhere (SE38's "Copy Program", an address maintenance
// popup) stays a write. Synthetic screens only.

const off = policyFromEnv({ SAP_WRITE: "off" });
const lines = (...l: string[]) => l.join("\n");

const TITLE = { DE: "Kunden nach Adreßattributen suchen", EN: "Cust. search using addr. attrib." } as const;
const ENTER = { DE: "Übernehmen (Eingabe)", EN: "Copy (Enter)" } as const;
const CANCEL = { DE: "Abbrechen (Escape)", EN: "Cancel (Escape)" } as const;
const MAIN = { DE: "Angebot anlegen: Übersicht", EN: "Create Quotation: Overview" } as const;
type Lang = keyof typeof TITLE;
const LANGS: Lang[] = ["DE", "EN"];
const FIELDS = ["NAME1", "NAME2", "SORT1", "SORT2", "STREET", "HOUSE_NUM1", "POST_CODE1", "CITY1", "COUNTRY", "REGION"].map((f) => `ADDR1_DATA-${f}`);

// ---- Web GUI ----------------------------------------------------------------------------------------

const va21 = (lang: Lang) =>
  lines(
    "TRANSACTION VA21  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM XYZ (800) host",
    `WINDOW wnd[0]  "${MAIN[lang]}"`,
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
    'wnd[0]/usr/subSUBSCREEN_HEADER:SAPMV45A:4021/subPART-SUB:SAPMV45A:4701/ctxtKUWEV-KUNNR  field  Ship-To Party = ""  (edit)  (f4)',
  );
const popupWeb = (lang: Lang, n = 1, title: string = TITLE[lang], fields: string[] = FIELDS, enter: string = ENTER[lang]) =>
  lines(
    `WINDOW wnd[${n}]  "${title}"`,
    ...fields.map((f) => `wnd[${n}]/usr/${/COUNTRY|REGION|LANGU/.test(f) ? "ctxt" : "txt"}${f}  field  ${f.slice(f.indexOf("-") + 1)} = ""  (edit)`),
    `wnd[${n}]/tbar[0]/btn[0]  button  ${enter}`,
    `wnd[${n}]/tbar[0]/btn[12]  button  ${CANCEL[lang]}`,
  );
/** Web GUI's value help with its restriction tabs, under the address popup (the live case that opened it as wnd[2]). */
const critcol = (lang: Lang) =>
  lines(
    `WINDOW wnd[1]  "${lang === "DE" ? "Wertebereich einschränken" : "Restrict Value Range"}"`,
    `wnd[1]/shell/critcol  tab  X: ${lang === "DE" ? "Debitoren nach Adreßattributen" : "Customers by Address Attributes"} (selected)`,
    'wnd[1]/shell/critcol/crit1800  field  Customer = ""  (edit)',
  );
const SE38 = (title: string) =>
  lines(
    "TRANSACTION SE38  PROGRAM SAPLWBABAP  SCREEN 100  SYSTEM XYZ (100) host",
    'WINDOW wnd[0]  "ABAP Editor: Initial Screen"',
    "wnd[0]/tbar[0]/okcd  command-field",
    `WINDOW wnd[1]  "${title}"`,
    'wnd[1]/usr/ctxtRS38L-NEW  field  Target program = "ZTEST2"  (edit)',
    "wnd[1]/tbar[0]/btn[0]  button  Copy (Enter)",
    "wnd[1]/tbar[0]/btn[12]  button  Cancel (Escape)",
  );

const web = (action: Action, view: string, language: string, fromF4: boolean): Assessment => assessAction(normalizeAction(action), view, [], { language, fromF4 });
const webRuns = (action: Action, view: string, language: string, fromF4: boolean): boolean => decide(off, normalizeAction(action), web(action, view, language, fromF4)).run;
const ENTERS = (n: number): Action[] => [{ do: "key", key: 0 }, { do: "key", key: "Enter" }, { do: "press", id: `wnd[${n}]/tbar[0]/btn[0]` }];

describe("Web GUI: Enter of the address search a value help opened (SAP-208)", () => {
  for (const lang of LANGS) {
    test(`${lang}: Enter and "${ENTER[lang]}" run where F4 opened the popup`, () => {
      const view = lines(va21(lang), popupWeb(lang));
      for (const a of ENTERS(1)) expect([lang, a, webRuns(a, view, lang, true)]).toEqual([lang, a, true]);
      // Save is still Save, Cancel still runs.
      expect(web({ do: "key", key: 11 }, view, lang, true).risk).toBe("commit");
      expect(webRuns({ do: "press", id: "wnd[1]/tbar[0]/btn[12]" }, view, lang, true)).toBe(true);
    });
    test(`${lang}: over Web GUI's value help (wnd[2] over its restriction tabs) it runs without the trail`, () => {
      const view = lines(va21(lang), critcol(lang), popupWeb(lang, 2));
      for (const a of ENTERS(2)) expect([lang, a, webRuns(a, view, lang, false)]).toEqual([lang, a, true]);
    });
    test(`${lang}: the same popup not opened by a value help stays a write`, () => {
      const view = lines(va21(lang), popupWeb(lang));
      for (const a of ENTERS(1)) expect([lang, a, web(a, view, lang, false).risk]).toEqual([lang, a, "commit"]);
    });
    test(`${lang}: after F4, a popup with other inputs or a title that does not search stays a write`, () => {
      // An address maintenance popup (a one-time customer's): ADDR1_DATA fields, and a language and a title of address.
      const maintain = lines(va21(lang), popupWeb(lang, 1, TITLE[lang], [...FIELDS, "ADDR1_DATA-LANGU", "ADDR1_DATA-TITLE_MEDI"]));
      const titled = lines(va21(lang), popupWeb(lang, 1, lang === "DE" ? "Adresse bearbeiten" : "Edit Address"));
      const other = lines(va21(lang), popupWeb(lang, 1, TITLE[lang], ["RS38L-NEW"]));
      const button = lines(va21(lang), popupWeb(lang), "wnd[1]/usr/btnCREATE  button  Create");
      for (const view of [maintain, titled, other])
        for (const a of ENTERS(1)) expect([view.slice(-200), a, web(a, view, lang, true).risk]).toEqual([view.slice(-200), a, "commit"]);
      expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, button, lang, true).risk).toBe("commit");
    });
  }
  test("SE38's Copy Program stays a write, also right after F4", () => {
    for (const fromF4 of [false, true]) {
      expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, SE38("Copy Program ZTEST"), "EN", fromF4).risk).toBe("commit");
      expect(web({ do: "key", key: 0 }, SE38("Copy Program ZTEST"), "EN", fromF4).risk).toBe("commit");
    }
  });
  test("an act word on Enter outweighs the popup: Delete (Enter) stays a write", () => {
    const view = lines(va21("EN"), popupWeb("EN", 1, TITLE.EN, FIELDS, "Delete (Enter)"));
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, view, "EN", true).risk).toBe("commit");
  });
  test("a logon language the words do not cover stays a write", () => {
    const view = lines(va21("EN"), popupWeb("EN"));
    expect(web({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, view, "JA", true).risk).toBe("commit");
  });
});

// ---- SAP GUI scripting --------------------------------------------------------------------------------

const btn = (id: string, tip: string, text = ""): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip, changeable: true });
const field = (id: string, name: string, type = "GuiTextField"): Control => ({ id, type, name, text: "", tip: "", changeable: true });
const label = (id: string, text: string): Control => ({ id, type: "GuiLabel", name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", changeable: false });
const GUI_ENTER = { DE: "Übernehmen   (Enter)", EN: "Copy   (Enter)" } as const;

function sapPopup(lang: Lang, fromValueHelp: boolean, title: string = TITLE[lang], fields: string[] = FIELDS, enter: string = GUI_ENTER[lang]): Screen {
  const main: Control[] = [
    { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: MAIN[lang], tip: "", changeable: false },
    btn("wnd[0]/tbar[0]/btn[3]", "Back   (F3)"),
    btn("wnd[0]/tbar[0]/btn[11]", "Save   (Ctrl+S)"),
  ];
  const popup: Control[] = [
    { id: "wnd[1]", type: "GuiModalWindow", name: "wnd[1]", text: title, tip: "", changeable: false },
    ...fields.flatMap((f) => [label(`wnd[1]/usr/lbl${f}`, f), field(`wnd[1]/usr/${/COUNTRY|REGION|LANGU/.test(f) ? "ctxt" : "txt"}${f}`, f, /COUNTRY|REGION|LANGU/.test(f) ? "GuiCTextField" : "GuiTextField")]),
    btn("wnd[1]/tbar[0]/btn[0]", enter),
    btn("wnd[1]/tbar[0]/btn[12]", "Cancel   (Escape)"),
  ];
  return {
    transaction: "VA21", program: "SAPMV45A", screen: "4001", language: lang, activeWindow: "wnd[1]",
    windows: [{ id: "wnd[0]", title: MAIN[lang], controls: main }, { id: "wnd[1]", title, controls: popup }],
    ...(fromValueHelp ? { valueHelpPopup: true } : {}),
  };
}
const gui = (s: Screen, action: Action): Assessment => {
  const a = normalizeAction(action);
  return assess(s, a, a.id ? resolve(s, a.id) : undefined);
};
const guiRuns = (s: Screen, action: Action): boolean => decide(off, normalizeAction(action), gui(s, action)).run;

describe("SAP GUI: Enter of the address search a value help opened (SAP-208)", () => {
  for (const lang of LANGS) {
    test(`${lang}: Enter and "${GUI_ENTER[lang].replace(/\s+/g, " ")}" run where F4 opened the popup`, () => {
      for (const a of ENTERS(1)) expect([lang, a, guiRuns(sapPopup(lang, true), a)]).toEqual([lang, a, true]);
    });
    test(`${lang}: not opened by a value help, or with other inputs or another title, pressing it stays a write`, () => {
      const press: Action = { do: "press", id: "wnd[1]/tbar[0]/btn[0]" };
      expect(gui(sapPopup(lang, false), press).risk).toBe("commit");
      expect(gui(sapPopup(lang, true, TITLE[lang], [...FIELDS, "ADDR1_DATA-LANGU"]), press).risk).toBe("commit");
      expect(gui(sapPopup(lang, true, lang === "DE" ? "Adresse bearbeiten" : "Edit Address"), press).risk).toBe("commit");
      expect(gui(sapPopup(lang, true, "Copy Program ZTEST", ["RS38L-NEW"]), press).risk).toBe("commit");
    });
  }
});

describe("SAP GUI driver: the popup F4 opened, through its fields, to its Enter", () => {
  function open(first: Screen) {
    let screen = first;
    const acts: Action[] = [];
    const transport: Transport = {
      async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
        if (op === "screen") return screen as T;
        if (op === "describe") return { found: false } as T;
        if (op === "act") {
          const a = params.action as Action;
          acts.push(a);
          if (a.do === "f4") screen = sapPopup("DE", false);
          return { done: true } as T;
        }
        throw new HostError(`UNKNOWN_OP: ${op}`);
      },
      close() {},
    };
    const set = (s: Screen) => (screen = s);
    return { acts, set, driver: sapguiSurface({}, { platform: "win32", transport }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" }) };
  }
  const main = (): Screen => {
    const s = sapPopup("DE", false);
    const w0 = s.windows[0]!;
    w0.controls = [...w0.controls, field("wnd[0]/usr/ctxtKUWEV-KUNNR", "KUWEV-KUNNR", "GuiCTextField")];
    return { ...s, activeWindow: "wnd[0]", windows: [w0] };
  };
  const press: Action = { do: "press", id: "wnd[1]/tbar[0]/btn[0]" };
  test("after F4 the address search's Enter runs; the same popup reached otherwise stays a write", async () => {
    const { driver } = open(main());
    const d = await driver;
    const f4: Action = { do: "f4", id: "wnd[0]/usr/ctxtKUWEV-KUNNR" };
    expect(decide(off, f4, await d.assess(f4)).run).toBe(true);
    await d.act(f4);
    const set: Action = { do: "set", id: "wnd[1]/usr/txtADDR1_DATA-NAME1", value: "Becker*" };
    expect(decide(off, set, await d.assess(set)).run).toBe(true);
    await d.act(set);
    expect(decide(off, press, await d.assess(press)).run).toBe(true);
    // Another driver, on the same popup with no F4 before it: refused.
    const other = await open(sapPopup("DE", false)).driver;
    expect((await other.assess(press)).risk).toBe("commit");
  });
});

// ---- DIAG -----------------------------------------------------------------------------------------------

function diagPopup(lang: Lang, title: string = TITLE[lang], fields: string[] = FIELDS, enter = lang === "DE" ? "Übernehmen" : "Copy"): DiagScreen {
  const key = (vkey: number, text: string, k: string): DiagKey => ({ vkey, key: k, text, tooltip: `${text} (${k})`, icon: "", enabled: true });
  const base = { menus: [], tabstrips: [], tables: [], controls: [], containers: [], size: { rows: 12, cols: 70 } };
  return {
    mode: 0,
    step: 1,
    session: { language: lang === "DE" ? "D" : "E", tcode: "VA21" },
    windows: [
      { ...base, index: 0, modal: false, title: MAIN[lang], program: "SAPMV45A", dynpro: "4001", guiStatus: "AZK", guiStatusProgram: "SAPMV45A", toolbar: [key(3, "Back", "F3"), key(11, "Save", "Ctrl+S")], keys: [], elements: [] } as unknown as DiagWindow,
      {
        ...base, index: 1, modal: true, title, program: "SAPLSZAS", dynpro: "0100", guiStatus: "POPUP", guiStatusProgram: "SAPLSZAS", toolbar: [], keys: [key(0, enter, "Enter"), key(12, "Cancel", "Escape")],
        elements: fields.flatMap((f, i) => [{ kind: "text", name: f, text: f, row: i + 1, col: 1 }, { kind: "field", name: f, text: "", input: true, row: i + 1, col: 25 }]),
      } as unknown as DiagWindow,
    ],
  } as DiagScreen;
}
const diag = (s: DiagScreen, fromF4: boolean) => assessDiag(s, normalizeAction({ do: "key", key: 0 }), undefined, { fromF4 });

describe("DIAG: Enter of the address search a value help opened (SAP-208)", () => {
  for (const lang of LANGS) {
    test(`${lang}: Enter runs where F4 opened the popup; elsewhere, with other inputs or another title it stays a write`, () => {
      expect(decide(off, normalizeAction({ do: "key", key: 0 }), diag(diagPopup(lang), true)).run).toBe(true);
      expect(diag(diagPopup(lang), false).risk).toBe("commit");
      expect(diag(diagPopup(lang, TITLE[lang], [...FIELDS, "ADDR1_DATA-LANGU"]), true).risk).toBe("commit");
      expect(diag(diagPopup(lang, lang === "DE" ? "Adresse bearbeiten" : "Edit Address"), true).risk).toBe("commit");
      expect(diag(diagPopup(lang, "Copy Program ZTEST", ["RS38L-NEW"]), true).risk).toBe("commit");
    });
  }
});

// ---- the trail: which popup a value help opened -----------------------------------------------------------

describe("ValueHelpTrail", () => {
  const f4 = normalizeAction({ do: "f4", id: "wnd[0]/usr/ctxtKUWEV-KUNNR" });
  const set = normalizeAction({ do: "set", id: "wnd[1]/usr/txtADDR1_DATA-NAME1", value: "Becker*" });
  const enter = normalizeAction({ do: "key", key: 0 });
  const p = (window: number, title: string) => ({ window, title });
  test("the popup on top after F4 counts while it stays open, through the fields typed into it", () => {
    const t = new ValueHelpTrail();
    expect(t.look(undefined)).toBe(false);
    t.ran(f4, true);
    expect(t.look(p(1, TITLE.DE))).toBe(true);
    t.ran(set, true);
    expect(t.look(p(1, TITLE.DE))).toBe(true);
    // Closed, then another popup at its place: no longer.
    expect(t.look(undefined)).toBe(false);
    expect(t.look(p(1, TITLE.DE))).toBe(false);
  });
  test("the key F4 opens a value help too; a step that failed, or any other step, opens none", () => {
    const t = new ValueHelpTrail();
    t.look(undefined);
    t.ran(normalizeAction({ do: "key", key: "F4" }), true);
    expect(t.look(p(1, TITLE.EN))).toBe(true);
    const u = new ValueHelpTrail();
    u.look(undefined);
    u.ran(f4, false);
    expect(u.look(p(1, TITLE.EN))).toBe(false);
    const v = new ValueHelpTrail();
    v.look(undefined);
    v.ran(normalizeAction({ do: "press", id: "wnd[0]/usr/btnADDRESS" }), true);
    expect(v.look(p(1, TITLE.EN))).toBe(false);
    // An F4 with no judgement before it (no look) proves nothing.
    const w = new ValueHelpTrail();
    w.ran(f4, true);
    expect(w.look(p(1, TITLE.EN))).toBe(false);
  });
  test("a step on a value help's popup goes on in it (its choice of search help); F4 in a popup marks only the popup over it", () => {
    const t = new ValueHelpTrail();
    t.look(undefined);
    t.ran(f4, true);
    expect(t.look(p(1, "Selection of Input Help"))).toBe(true);
    t.ran(normalizeAction({ do: "press", id: "wnd[1]/usr/btnG_SELONE_STATE-BUTTON_TEXT[0,0]" }), true);
    expect(t.look(p(1, TITLE.EN))).toBe(true);
    // F4 on the popup's Country: its list counts, and the address popup under it still does once the list is closed.
    t.ran(normalizeAction({ do: "f4", id: "wnd[1]/usr/ctxtADDR1_DATA-COUNTRY" }), true);
    expect(t.look(p(2, "Country (1)"))).toBe(true);
    t.ran(enter, true);
    expect(t.look(p(1, TITLE.EN))).toBe(true);
    // F4 inside a popup no value help opened marks only what it opens.
    const u = new ValueHelpTrail();
    u.look(p(1, "Edit Address"));
    u.ran(normalizeAction({ do: "f4", id: "wnd[1]/usr/ctxtADDR1_DATA-COUNTRY" }), true);
    expect(u.look(p(2, "Country (1)"))).toBe(true);
    u.ran(enter, true);
    expect(u.look(p(1, "Edit Address"))).toBe(false);
  });
  test("a screen read before the popup is drawn keeps the F4 pending until the next step", () => {
    const t = new ValueHelpTrail();
    t.look(undefined);
    t.ran(f4, true);
    expect(t.look(undefined)).toBe(false);
    expect(t.look(p(1, TITLE.DE))).toBe(true);
  });
  test("addressSearch: a title that searches, a covered language, only search fields", () => {
    expect(addressSearch("DE", TITLE.DE, FIELDS)).toBe(true);
    expect(addressSearch("EN", TITLE.EN, ["ADDR1_DATA-NAME1"])).toBe(true);
    expect(addressSearch("EN", TITLE.EN, [])).toBe(false);
    expect(addressSearch("EN", "Edit Address", FIELDS)).toBe(false);
    expect(addressSearch("JA", TITLE.EN, FIELDS)).toBe(false);
    expect(addressSearch("EN", TITLE.EN, [...FIELDS, "ADDR1_DATA-TEL_NUMBER"])).toBe(false);
  });
});
