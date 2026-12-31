/**
 * A value help (F4) and the popups it opens are a search, not a question: the address search's Enter runs where a value
 * help opened it, the "Restrict Value Range" popup's field names ask nothing, a choice of search help runs, and a value
 * picked from a Web Dynpro value help is data. The same popup reached otherwise, a question of its own, or a word
 * that writes keeps it refused.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import type { Action, Assessment, Risk } from "../../src/core/types.js";
import { addressSearch, ValueHelpTrail } from "../../src/guard/value-help.js";
import type { DiagKey, DiagScreen, DiagWindow } from "../../src/surfaces/diag/decoder/index.js";
import { assessDiag } from "../../src/surfaces/diag/index.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen, Transport } from "../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../src/surfaces/sapgui/index.js";
import { resolve } from "../../src/surfaces/sapgui/resolve.js";
import { assessWda, type WdaJudgeContext } from "../../src/surfaces/webdynpro/assess.js";
import type { WdaControl, WdaKind, WdaPage, WdaWindow } from "../../src/surfaces/webdynpro/page.js";
import { assessAction } from "../../src/surfaces/webgui/assess.js";
import { assess as webAssess } from "../../src/surfaces/webgui/reader.js";
import { WebGuiSession } from "../../src/surfaces/webgui/session.js";
import * as guardScreens from "../helpers/guard-screens.js";
import { fastWebGuiSession, openTestPage } from "../helpers/shared-chrome.js";
import { type Fake, fakeDriver, sent } from "../surfaces/diag/fake-driver.js";
import { act as webAct } from "../../src/surfaces/webgui/act.js";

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

// btn takes the tooltip, then the text; describes that take guard-screens' btn (the text, then the tooltip) say so.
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

// ---- the Web GUI driver: F4, the popup it opened, its fields, its Enter (a synthetic page, in a browser) ----------------

const exe = process.env.SAP_TEST_CHROME;
const wsid = (id: string, type: string, modal = 0) => `{ModalNo:${modal},SID:'${id}',Type:'${type}'}`;
const F4_EVENTS = "{Change:[{ClientAction:'none'},{rgv:[{1:'value',3:true}]}],FieldHelpPress:[{ClientAction:'none'},{rgv:[{1:'vkey/4',2:true,5:true}]}]}";
const esc = (t: string) => t.replace(/ /g, "\\x20");
/** The address search popup as Web GUI draws it: a layer over the main window, the popup, its fields and toolbar. */
const popupHtml = (lang: Lang) =>
  [
    '<div id="urPopupWindowBlockLayer" style="position:fixed;left:0;top:0;width:100%;height:100%;z-index:5"></div>',
    `<div ct="PW" id="P1" style="position:absolute;z-index:6;top:100px;left:20px;width:600px;background:#fff" lsdata="{0:'x',5:${wsid("wnd[1]", "GuiModalWindow", 1)}}"><span class="urPWTitleText" id="P1-ttltxt">${TITLE[lang]}</span>`,
    ...["NAME1", "CITY1"].flatMap((f) => [
      `<label id="L${f}" lsdata="{1:'I${f}',3:'${f}',19:${wsid(`wnd[1]/usr/lblADDR1_DATA-${f}`, "GuiLabel", 1)}}">${f}</label>`,
      `<input id="I${f}" value="" lsdata="{0:'x',20:${wsid(`wnd[1]/usr/txtADDR1_DATA-${f}`, "GuiTextField", 1)}}">`,
    ]),
    `<div tabindex="0" style="display:inline-block;width:20px;height:20px" title="${ENTER[lang]}" lsdata="{0:'',28:${wsid("wnd[1]/tbar[0]/btn[0]", "GuiButton", 1)}}"></div>`,
    `<div tabindex="0" style="display:inline-block;width:20px;height:20px" title="${CANCEL[lang]}" lsdata="{0:'',28:${wsid("wnd[1]/tbar[0]/btn[12]", "GuiButton", 1)}}"></div>`,
    "</div>",
  ].join("");
const va21Html = (lang: Lang) => `<!doctype html><html><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="{1:'${esc(MAIN[lang])}'}">${MAIN[lang]}</div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_TRANSACTION" lsdata="{13:'VA21'}"></div>
<div id="sysInfoAreaMenuItemSAPITS_MBAR_DYNPRO" lsdata="{13:'SAPMV45A/4001'}"></div>
<input id="ToolbarOkCode" lsdata="{0:'FREETEXT',20:${wsid("wnd[0]/tbar[0]/okcd", "GuiOKCodeField")}}">
<div title="Save (Ctrl+S)" onclick="window.saved=1" lsdata="{0:'Save',28:${wsid("wnd[0]/tbar[0]/btn[11]", "GuiButton")}}">Save</div>
<label id="LK" lsdata="{1:'FK',3:'Sold-To\\x20Party',19:${wsid("wnd[0]/usr/lblKUAGV-KUNNR", "GuiLabel")}}">Sold-To Party</label>
<input id="FK" value="" lsevents="${F4_EVENTS}" lsdata="{0:'x',20:${wsid("wnd[0]/usr/ctxtKUAGV-KUNNR", "GuiCTextField")}}">
<template id="POPUP">${popupHtml(lang)}</template>
<script>document.getElementById("FK").addEventListener("keydown", (e) => { if (e.key === "F4") document.body.append(document.getElementById("POPUP").content.cloneNode(true)); });</script>
</body></html>`;

describe.skipIf(!exe)("Web GUI driver: the popup F4 opened, through its fields, to its Enter", () => {
  let context: BrowserContext;
  let page: Page;
  beforeAll(async () => {
    ({ context, page } = await openTestPage({ viewport: { width: 1200, height: 900 } }));
  }, 60_000);
  afterAll(async () => {
    await context?.close();
  });
  for (const lang of LANGS) {
    test(`${lang}: after F4 on the sold-to party the address search's Enter runs; on a fresh session the same popup stays a write`, async () => {
      await page.unroute("**/*");
      await page.route("**/*", (r) => r.fulfill({ contentType: "text/html; charset=utf-8", body: va21Html(lang) }));
      await page.goto(`http://sap.test/sap/bc/gui/sap/its/webgui?sap-client=800&sap-language=${lang}`);
      const session = fastWebGuiSession(new WebGuiSession(page.mainFrame()));
      const step = async (a: Action) => {
        expect([a, decide(off, normalizeAction(a), await webAssess(session, normalizeAction(a))).run]).toEqual([a, true]);
        await webAct(session, normalizeAction(a));
      };
      // Before F4 there is no popup; F4 opens it.
      await step({ do: "f4", id: "wnd[0]/usr/ctxtKUAGV-KUNNR" });
      expect(await page.locator("#P1").count()).toBe(1);
      await step({ do: "set", id: "wnd[1]/usr/txtADDR1_DATA-NAME1", value: "Becker*" });
      for (const a of ENTERS(1)) expect([a, decide(off, normalizeAction(a), await webAssess(session, normalizeAction(a))).run]).toEqual([a, true]);
      // Save behind the popup is still refused.
      expect((await webAssess(session, normalizeAction({ do: "key", key: 11 }))).risk).toBe("commit");
      // A fresh session on the same popup, no F4 before it: Enter and its button stay writes.
      const fresh = fastWebGuiSession(new WebGuiSession(page.mainFrame()));
      for (const a of ENTERS(1)) expect([a, (await webAssess(fresh, normalizeAction(a))).risk]).toEqual([a, "commit"]);
    });
  }
});

// ---- the DIAG driver: F4, the popup it opened, its fields, its Enter -------------------------------------------------

describe("DIAG driver: the popup F4 opened, through its fields, to its Enter", () => {
  const el = (name: string, row: number, input: boolean, kind = "field") => ({ kind, ...(input ? { name } : {}), text: input ? "" : name, row, col: input ? 25 : 1, width: 10, input, hidden: false, path: [], etype: 130 });
  /** The screen as SAP sends it: the popup's elements in full (width, path), the main window with the sold-to party. */
  const full = (lang: Lang, popup: boolean): DiagScreen => {
    const s = diagPopup(lang);
    const [w0, w1] = s.windows as [DiagWindow, DiagWindow];
    const main = { ...w0, elements: [el("KUAGV-KUNNR", 3, false, "text"), el("KUAGV-KUNNR", 3, true)] } as unknown as DiagWindow;
    const pop = { ...w1, elements: FIELDS.flatMap((f, i) => [el(f, i + 1, false, "text"), el(f, i + 1, true)]) } as unknown as DiagWindow;
    return { ...s, windows: popup ? [main, pop] : [main] } as DiagScreen;
  };
  for (const lang of LANGS) {
    test(`${lang}: after F4 the address search's Enter runs; on a fresh driver the same popup stays a write`, async () => {
      const f: Fake = fakeDriver(full(lang, false), [], undefined, {
        act: (a) => {
          // SAP answers F4 with the address search popup: its next screen.
          if (a.do === "f4") {
            f.show(full(lang, true));
            f.steps.set(0, (f.steps.get(0) ?? 0) + 1);
          }
        },
      });
      const step = async (a: Action) => {
        expect([a, decide(off, normalizeAction(a), await f.d.assess(normalizeAction(a))).run]).toEqual([a, true]);
        await f.d.act(normalizeAction(a));
      };
      await step({ do: "f4", id: "KUAGV-KUNNR" });
      expect(sent(f)).toContain("f4");
      await step({ do: "set", id: "ADDR1_DATA-NAME1", value: "Becker*" });
      for (const a of [{ do: "key", key: 0 }, { do: "key", key: "Enter" }] as Action[]) expect([a, decide(off, normalizeAction(a), await f.d.assess(normalizeAction(a))).run]).toEqual([a, true]);
      expect((await f.d.assess(normalizeAction({ do: "key", key: 11 }))).risk).toBe("commit");
      // A fresh driver on the same popup, no F4 before it: Enter stays a write.
      const fresh = fakeDriver(full(lang, true));
      expect((await fresh.d.assess(normalizeAction({ do: "key", key: 0 }))).risk).toBe("commit");
    });
  }
});

// ---- SAP GUI: the value help's Restrict Value Range ------------------------------------------------------------------

// Field test of 2026-12-12 (F1): F4 on XD03's Customer opens the value help's "Restrict Value Range" popup. Its search
// fields are a step loop: a read-only name cell ("Deletion flag") then an input, and a "Multiple selection" button per
// row in the popup body. The names of its fields and tabs were read as a question, "Deletion flag" as "delete", and
// Continue (Enter) was refused with SAP_WRITE=off. In that popup a field's or a tab's name asks nothing; a popup's own
// question still does. Synthetic screens, built like the live one.

describe("the value help's Restrict Value Range (field test of 2026-12-12)", () => {
  const name = (id: string) => id.slice(id.lastIndexOf("/") + 1);
  const ro = (id: string, text: string, type = "GuiTextField"): Control => ({ id, type, name: name(id), text, tip: "", changeable: false });
  const input = (id: string, text = "", label?: string, type = "GuiTextField"): Control => ({ id, type, name: name(id), text, tip: "", changeable: true, ...(label ? { label } : {}) });

  const TAB = "wnd[2]/usr/tabsG_SELONETABSTRIP/tabpTAB001";
  const FIELDS = ["Search term", "Country", "Postal Code", "City", "Name", "Customer", "Deletion flag"];
  /** The step loop of search fields: SAPLSDH4's subscreen in a value help, another program's in any other popup. */
  const loop = (f4: boolean) => `${TAB}/ssubSUBSCR_PRESEL:${f4 ? "SAPLSDH4:0220" : "ZPOPUP:0100"}/sub:${f4 ? "SAPLSDH4:0220" : "ZPOPUP:0100"}`;
  const LOOP = loop(true);
  const criteria = (f4 = true, typed = "") =>
    FIELDS.map((f, i) => [ro(`${loop(f4)}/txtG_SELFLD_TAB-KEYWORD[${i},0]`, f), input(`${loop(f4)}/ctxtG_SELFLD_TAB-LOW[${i},24]`, i === 4 ? typed : "", undefined, "GuiCTextField"), btn(`${loop(f4)}/btnG_SELFLD_TAB-MORE[${i},56]`, "Multiple selection")]);

  function xd03(rows: Control[][] = criteria(), extra: Control[] = [], f4 = true): Screen {
    const main: Control[] = [
      { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Customer Display: Initial Screen", tip: "", changeable: false },
      btn("wnd[0]/tbar[0]/btn[3]", "Back   (F3)"),
    ];
    const initial: Control[] = [
      { id: "wnd[1]", type: "GuiModalWindow", name: "wnd[1]", text: "Customer Display: Initial Screen", tip: "", changeable: false },
      input("wnd[1]/usr/ctxtRF02D-KUNNR", "", "Customer", "GuiCTextField"),
      btn("wnd[1]/usr/btnSEARCH_CUSTOMER", "Find", "Find"),
    ];
    const popup: Control[] = [
      { id: "wnd[2]", type: "GuiModalWindow", name: "wnd[2]", text: "Restrict Value Range", tip: "", changeable: false },
      btn("wnd[2]/tbar[0]/btn[0]", "Continue   (Enter)"),
      btn("wnd[2]/tbar[0]/btn[2]", "Selection options   (F2)"),
      btn("wnd[2]/tbar[0]/btn[12]", "Cancel   (F12)"),
      { id: "wnd[2]/usr/tabsG_SELONETABSTRIP", type: "GuiTabStrip", name: "G_SELONETABSTRIP", text: "", tip: "", changeable: true },
      { ...ro(TAB, "A: Customers (general)", "GuiTab"), changeable: true },
      { ...ro("wnd[2]/usr/tabsG_SELONETABSTRIP/tabpTAB002", "D: Customers (by company code)", "GuiTab"), changeable: true },
      { ...ro("wnd[2]/usr/tabsG_SELONETABSTRIP/tabpTAB003", f4 ? "Deletion flag set" : "C: Customers (by class)", "GuiTab"), changeable: true },
      ...(f4 ? [ro("wnd[2]/usr/lblDDSHF4CTRL-MAXRECORDS", "Restrict number to", "GuiLabel"), input("wnd[2]/usr/txtDDSHF4CTRL-MAXRECORDS", "500", "Restrict number to")] : []),
      { id: "wnd[2]/usr/chkG_SELPOP_STATE-BUTTON", type: "GuiCheckBox", name: "G_SELPOP_STATE-BUTTON", text: "No restriction", tip: "", changeable: true },
      ...rows.flat(),
      ...extra,
    ];
    return {
      transaction: "XD03",
      program: f4 ? "SAPLSDH4" : "ZPOPUP",
      screen: "0200",
      language: "EN",
      activeWindow: "wnd[2]",
      windows: [
        { id: "wnd[0]", title: "Customer Display: Initial Screen", controls: main },
        { id: "wnd[1]", title: "Customer Display: Initial Screen", controls: initial },
        { id: "wnd[2]", title: "Restrict Value Range", controls: popup },
      ],
    };
  }

  const risk = (s: Screen, action: Action): Risk => {
    const a = normalizeAction(action);
    return assess(s, a, a.id ? resolve(s, a.id) : undefined).risk;
  };
  const runs = (s: Screen, action: Action): boolean => {
    const a = normalizeAction(action);
    return decide(off, a, assess(s, a, a.id ? resolve(s, a.id) : undefined)).run;
  };

  describe("SAP GUI: a value help's Restrict Value Range popup is a search, not a question", () => {
    test("Continue (Enter), its key and Selection options run with writes off", () => {
      // By the active program alone, or by the popup's own fields under another one.
      expect(runs({ ...xd03(criteria(false), [], false), program: "SAPLSDH4" }, { do: "key", key: 0 })).toBe(true);
      expect(runs({ ...xd03(), program: "SAPMF02D" }, { do: "key", key: 0 })).toBe(true);
      const s = xd03();
      expect(risk(s, { do: "press", id: "wnd[2]/tbar[0]/btn[0]" })).not.toBe("commit");
      expect(runs(s, { do: "press", id: "wnd[2]/tbar[0]/btn[0]" })).toBe(true);
      expect(runs(s, { do: "key", key: 0 })).toBe(true);
      expect(runs(s, { do: "press", id: "wnd[2]/tbar[0]/btn[2]" })).toBe(true);
      expect(runs(s, { do: "press", id: `${LOOP}/btnG_SELFLD_TAB-MORE[6,56]` })).toBe(true);
    });

    test("its own buttons are still judged by their words", () => {
      const s = xd03(undefined, [btn("wnd[2]/usr/btnDELETE_ENTRY", "Delete entry", "Delete entry")]);
      expect(risk(s, { do: "press", id: "wnd[2]/usr/btnDELETE_ENTRY" })).toBe("commit");
    });
  });

  describe("SAP GUI: the same layout in any other popup", () => {
    test("its field names still read as its question: Continue stays a write", () => {
      // Recognised by the value help's own program and fields, not by its layout: elsewhere "Deletion flag" may be what Continue sets.
      const s = xd03(criteria(false), [], false);
      expect(risk(s, { do: "press", id: "wnd[2]/tbar[0]/btn[0]" })).toBe("commit");
      expect(runs(s, { do: "key", key: 0 })).toBe(false);
    });

    test("a value in a field or combo box of any other popup is still read: Continue stays a write", () => {
      // Only the value help's own popup is exempt: elsewhere a field or combo box may pick what Continue does.
      // (A popup asks with buttons in its body: here OK.)
      const pick = (title: string, value: Control, ...buttons: Control[]): Screen => ({
        transaction: "ZPOP",
        program: "ZPOP",
        screen: "0100",
        language: "EN",
        activeWindow: "wnd[1]",
        windows: [
          { id: "wnd[0]", title: "Popup Test", controls: [{ id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Popup Test", tip: "", changeable: false }] },
          { id: "wnd[1]", title, controls: [{ id: "wnd[1]", type: "GuiModalWindow", name: "wnd[1]", text: title, tip: "", changeable: false }, ro("wnd[1]/usr/lblACTION", "Action", "GuiLabel"), value, ...buttons] },
        ],
      });
      const continueBtn = btn("wnd[1]/tbar[0]/btn[0]", "Continue   (Enter)");
      const okBtn = btn("wnd[1]/usr/btnOK", "OK", "OK");
      for (const value of [
        input("wnd[1]/usr/cmbACTION", "Delete all items", "Action", "GuiComboBox"),
        input("wnd[1]/usr/cmbACTION", "Post documents", "Action", "GuiComboBox"),
        input("wnd[1]/usr/ctxtACTION", "Delete all items", "Action", "GuiCTextField"),
        input("wnd[1]/usr/txtACTION", "Post documents", "Action"),
      ]) {
        const s = pick("Choose Action", value, continueBtn, okBtn);
        expect(risk(s, { do: "key", key: 0 })).toBe("commit");
        expect(runs(s, { do: "key", key: 0 })).toBe(false);
        expect(runs(pick("Processing", value, okBtn), { do: "key", key: 0 })).toBe(false);
      }
    });
  });
});

// ---- SAP GUI: the choice of search help ------------------------------------------------------------------------------

// Field test of 2026-12-16 (SAP-154): CR03's value help, "Selection of Input Help": its buttons choose a search help.

describe("CR03: Selection of Input Help chooses a search help", () => {
  // btn here takes the text, then the tooltip (guard-screens' btn), unlike this file's own btn (tooltip, then text).
  const { btn, com, field, press, screen, web, win, RUNS, REFUSED } = guardScreens;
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

// ---- Web Dynpro: a value picked from a value help --------------------------------------------------------------------

// 0.8.2 (SAP-192): a value-help value (Web Dynpro) is data: the words its parts spell do not refuse it. The reasons
// name the word that did.

describe("SAP-192: a value of a Web Dynpro value help is data", () => {
  let n = 0;
  const ctl = (kind: WdaKind, sid: string, label: string, states: string[] = [], more: Partial<WdaControl> = {}): WdaControl => ({ sid, dom: `WX${(++n).toString(16)}`, kind, label, states, ...more });
  const wwin = (name: string, title: string, ...controls: WdaControl[]): WdaWindow => ({ name, title, controls });
  const pageOf = (...windows: WdaWindow[]): WdaPage => ({ windows, ms: 1 });
  const FORM = "fpm_form_uibb_gl2./ztest/job.fpm_form_uibb_gl2_/ztest/wdcc_job_00_:v_form";
  const FOOT = "fpm_ovp_component./ztest/job:page_footer";
  const OVS = "wdr_f4_elementary.wdr_f4_elementary_/ztest/sh_prog:v_value_list";
  const field = ctl("field", `${FORM}.inp_prog`, "Program", ["edit", "f4"]);
  const valueLink = (text: string) => ctl("link", `${OVS}.lnk_value`, text);
  const vh = (link: WdaControl, ...main: WdaControl[]) => pageOf(wwin("main", "", field, ...main), wwin("popup1", "Select: Program", ctl("table", `${OVS}.c_table`, "", []), link, ctl("button", `${OVS}.btn_cancel`, "Cancel")));
  const display: WdaJudgeContext = { language: "EN", app: "/ZTEST/JOB", title: "Display Job" };
  const change: WdaJudgeContext = { language: "EN", app: "/ZTEST/JOB", title: "Change Job" };
  const run = (page: WdaPage, raw: Record<string, unknown>, ctx: WdaJudgeContext) => {
    const a = normalizeAction(raw);
    const r = assessWda(a, page, ctx);
    return [r.risk, decide(off, a, r).run] as const;
  };
  test("a value link whose parts spell a word that writes or acts runs: it fills the field", () => {
    for (const v of ["Z_RENAME_USERS", "Z_POST_GR", "Z_COPY_ORDERS", "/ZTEST/DELETE_LOG", "ZT01"]) {
      const l = valueLink(v);
      expect([v, ...run(vh(l), { do: "press", id: l.sid }, change)]).toEqual([v, "read", true]);
    }
  });
  test("still refused: a word alone or text with spaces, a button, a link on the main page, a pick on an initial screen not for display", () => {
    for (const v of ["Delete", "RELEASE", "Copy Orders", "Rename Users"]) {
      const l = valueLink(v);
      expect([v, ...run(vh(l), { do: "press", id: l.sid }, change)]).toEqual([v, "commit", false]);
    }
    const saveSearch = ctl("button", `${OVS}.btn_save_search`, "Z_SAVE_1");
    const withButton = pageOf(wwin("main", "", field), wwin("popup1", "Select: Program", ctl("table", `${OVS}.c_table`, "", []), saveSearch));
    expect(run(withButton, { do: "press", id: saveSearch.sid }, change)).toEqual(["commit", false]);
    const mainLink = ctl("link", `${FORM}.lnk_prog`, "Z_RENAME_USERS");
    expect(run(pageOf(wwin("main", "", field, mainLink)), { do: "press", id: mainLink.sid }, display)).toEqual(["commit", false]);
    const cont = ctl("button", `${FOOT}.fpm_ca_footer_toolbar_init_fpm_leave_initial_screen_1`, "Continue");
    const l = valueLink("ZT01");
    expect(run(vh(l, cont), { do: "press", id: l.sid }, change)).toEqual(["commit", false]);
    // On a display app's initial screen the pick opens the object for display.
    expect(run(vh(l, cont), { do: "press", id: l.sid }, display)).toEqual(["read", true]);
  });
  test("a word rule's reason names the word", () => {
    const l = valueLink("Rename Users");
    expect(assessWda(normalizeAction({ do: "press", id: l.sid }), vh(l), change).reason).toContain("text says it writes (rename)");
    const c = valueLink("Copy Orders");
    expect(assessWda(normalizeAction({ do: "press", id: c.sid }), vh(c), change).reason).toContain('("copy")');
  });
});
