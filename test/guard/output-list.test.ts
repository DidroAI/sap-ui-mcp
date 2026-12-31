/**
 * SAP-210 (GitHub #236): "Extras > Output > Header > Edit" ("Zusätze > Nachrichten > Kopf > Bearbeiten") and the item's
 * "Output > Item > Edit" of a sales document were refused with writes off. They open the output list (SAPDV70A 100,
 * "Create Quotation: Output"), which writes nothing: a change there is saved only with the document's own Save. Live
 * (2026-12-17, ECC, VA21, DE and EN) the entry opened that list; Save on it stayed refused.
 *
 * Now run, in create (VA21) and change (VA22) mode, Web GUI and SAP GUI scripting, German and English: the two Edit
 * entries below Output > Header and Output > Item.
 *
 * Still refused: an "Edit" entry below any other menu, an entry below Output > Header other than Edit, Output > Edit in a
 * language the words do not cover, and the buttons of the output list that save or send (Save, Repeat Output, Change
 * Output, Further Data, Delete, Processing Log): the same verdicts as before this change. New Entries (an empty row on
 * the screen) and Display Communication Method ran before and still do.
 *
 * DIAG: menu entries are judged there by the key they run with, not by their menu path; Output > Header > Edit has no
 * key, so it is not chosen on that method (unchanged).
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import type { Action } from "../../src/core/types.js";
import { outputListEdit } from "../../src/guard/words.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen, Transport } from "../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../src/surfaces/sapgui/index.js";
import { resolve } from "../../src/surfaces/sapgui/resolve.js";
import { assessAction as webAssess } from "../../src/surfaces/webgui/assess.js";
import type { MenuEntry } from "../../src/surfaces/webgui/page/menus.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const RUNS: [string, boolean] = ["navigate", true];
const REFUSED: [string, boolean] = ["commit", false];
const select = (id: string): Action => ({ do: "select", id });
const press = (id: string): Action => ({ do: "press", id });

const HEADER_EDIT = "wnd[0]/mbar/menu[3]/menu[13]/menu[0]/menu[0]";
const HEADER_PREVIEW = "wnd[0]/mbar/menu[3]/menu[13]/menu[0]/menu[1]";
const HEADER_OTHER = "wnd[0]/mbar/menu[3]/menu[13]/menu[0]/menu[2]";
const ITEM_EDIT = "wnd[0]/mbar/menu[3]/menu[13]/menu[1]/menu[0]";
const TEXTS_EDIT = "wnd[0]/mbar/menu[3]/menu[14]/menu[0]/menu[0]";
const OUTPUT_EDIT = "wnd[0]/mbar/menu[3]/menu[13]/menu[2]";

type Lang = "DE" | "EN";
const L = {
  DE: {
    create: "Angebot anlegen: Übersicht",
    change: "Angebot ändern: Übersicht",
    save: "Sichern (Strg+S)",
    back: "Zurück (F3)",
    tops: ["Verkaufsbeleg", "Bearbeiten", "Springen", "Zusätze", "Umfeld", "System", "Hilfe"],
    output: "Nachrichten",
    header: "Kopf",
    item: "Position",
    edit: "Bearbeiten",
    preview: "Druckansicht",
    other: "Nachricht wiederholen",
    texts: "Texte",
    list: "Angebot anlegen: Nachrichten",
    acts: [
      ["wnd[0]/tbar[1]/btn[18]", "Löschen (einmalig) (Umschalt+F6)"],
      ["wnd[0]/tbar[1]/btn[25]", "Findungsanalyse (Strg+F1)"],
      ["wnd[0]/tbar[1]/btn[26]", "Verarbeitungsprotokoll (Strg+F2)"],
      ["wnd[0]/tbar[1]/btn[5]", "Zusatzangaben (F5)"],
      ["wnd[0]/tbar[1]/btn[6]", "Nachricht wiederholen (F6)"],
      ["wnd[0]/tbar[1]/btn[7]", "Änderungsnachricht (F7)"],
    ],
    reads: [
      ["wnd[0]/tbar[1]/btn[8]", "Neue Einträge (F8)"],
      ["wnd[0]/tbar[1]/btn[2]", "Kommunikationsmittel anzeigen (F2)"],
    ],
  },
  EN: {
    create: "Create Quotation: Overview",
    change: "Change Quotation: Overview",
    save: "Save (Ctrl+S)",
    back: "Back (F3)",
    tops: ["Sales Document", "Edit", "Goto", "Extras", "Environment", "System", "Help"],
    output: "Output",
    header: "Header",
    item: "Item",
    edit: "Edit",
    preview: "Print Preview",
    other: "Repeat Output",
    texts: "Texts",
    list: "Create Quotation: Output",
    acts: [
      ["wnd[0]/tbar[1]/btn[18]", "Delete (Once) (Shift+F6)"],
      ["wnd[0]/tbar[1]/btn[25]", "Determination Analysis (Ctrl+F1)"],
      ["wnd[0]/tbar[1]/btn[26]", "Processing Log (Ctrl+F2)"],
      ["wnd[0]/tbar[1]/btn[5]", "Further Data (F5)"],
      ["wnd[0]/tbar[1]/btn[6]", "Repeat Output (F6)"],
      ["wnd[0]/tbar[1]/btn[7]", "Change Output (F7)"],
    ],
    reads: [
      ["wnd[0]/tbar[1]/btn[8]", "New Entries (F8)"],
      ["wnd[0]/tbar[1]/btn[2]", "Display Communication Method (F2)"],
    ],
  },
} as const;

/** The menus of VA21/VA22's overview below Extras: Output > Header/Item, a sibling with an Edit of its own, Output > Edit. */
function menuTree(l: Lang): [string, string][] {
  const t = L[l];
  return [
    ...t.tops.map((text, i): [string, string] => [`wnd[0]/mbar/menu[${i}]`, text]),
    ["wnd[0]/mbar/menu[3]/menu[13]", t.output],
    ["wnd[0]/mbar/menu[3]/menu[13]/menu[0]", t.header],
    [HEADER_EDIT, t.edit],
    [HEADER_PREVIEW, t.preview],
    [HEADER_OTHER, t.other],
    ["wnd[0]/mbar/menu[3]/menu[13]/menu[1]", t.item],
    [ITEM_EDIT, t.edit],
    [OUTPUT_EDIT, t.edit],
    ["wnd[0]/mbar/menu[3]/menu[14]", t.texts],
    ["wnd[0]/mbar/menu[3]/menu[14]/menu[0]", t.header],
    [TEXTS_EDIT, t.edit],
  ];
}

// ---- Web GUI ---------------------------------------------------------------------------------------------------

const webMenus = (l: Lang): MenuEntry[] => menuTree(l).map(([sid, text]) => ({ sid, text, key: sid === HEADER_PREVIEW ? "CTRL_SHIFT_F1" : "" }));
const overview = (tcode: string, title: string, l: Lang): string[] => [
  `TRANSACTION ${tcode}  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM XYZ (100) host`,
  `WINDOW wnd[0]  "${title}"`,
  "wnd[0]/tbar[0]/okcd  command-field",
  `wnd[0]/tbar[0]/btn[11]  button  ${L[l].save}`,
  `wnd[0]/tbar[0]/btn[3]  button  ${L[l].back}`,
  'wnd[0]/usr/subSUBSCREEN_HEADER:SAPMV45A:4021/subPART-SUB:SAPMV45A:4701/ctxtKUAGV-KUNNR  field  Sold-To Party = "1033"  (edit)  (f4)',
];
function web(view: string[], raw: Action, l: string, menus: MenuEntry[]): [string, boolean] {
  const a = normalizeAction(raw);
  const r = webAssess(a, view.join("\n"), menus, { language: l });
  return [r.risk, decide(off, a, r).run];
}

describe("Web GUI: Extras > Output > Header/Item > Edit", () => {
  for (const l of ["DE", "EN"] as const) {
    for (const [tcode, title] of [["VA21", L[l].create], ["VA22", L[l].change]] as const) {
      const view = overview(tcode, title, l);
      test(`${l} ${tcode}: Header > Edit and Item > Edit run`, () => {
        expect(web(view, select(HEADER_EDIT), l, webMenus(l))).toEqual(RUNS);
        expect(web(view, select(ITEM_EDIT), l, webMenus(l))).toEqual(RUNS);
        // Print Preview next to it ran before and still does.
        expect(web(view, select(HEADER_PREVIEW), l, webMenus(l))).toEqual(RUNS);
      });
      test(`${l} ${tcode}: Save, an Edit below another menu, Output > Edit, Repeat Output are still refused`, () => {
        expect(web(view, { do: "key", key: 11 }, l, webMenus(l))).toEqual(REFUSED);
        expect(web(view, select(TEXTS_EDIT), l, webMenus(l))).toEqual(REFUSED);
        expect(web(view, select(OUTPUT_EDIT), l, webMenus(l))).toEqual(REFUSED);
        expect(web(view, select(HEADER_OTHER), l, webMenus(l))).toEqual(REFUSED);
      });
    }
  }
  test("in a language the words do not cover, Header > Edit is still refused", () => {
    expect(web(overview("VA21", "見積登録", "EN"), select(HEADER_EDIT), "JA", webMenus("EN"))).toEqual(REFUSED);
  });
});

/** SAPDV70A 100, the output list as the live view showed it (de-22.log), with its toolbar. */
const outputList = (l: Lang): string[] => [
  "TRANSACTION VA21  PROGRAM SAPDV70A  SCREEN 100  SYSTEM XYZ (100) host",
  `WINDOW wnd[0]  "${L[l].list}"`,
  "wnd[0]/tbar[0]/okcd  command-field",
  `wnd[0]/tbar[0]/btn[11]  button  ${L[l].save}`,
  `wnd[0]/tbar[0]/btn[3]  button  ${L[l].back}`,
  ...[...L[l].acts, ...L[l].reads].map(([id, text]) => `${id}  button  ${text}`),
  "wnd[0]/usr/tblSAPDV70ATC_NAST3  table  rows 3 (visible 3); rows can be selected; columns: Status | Output Type | Description | Medium | Function | Partner | Language",
  'wnd[0]/usr/tblSAPDV70ATC_NAST3/ctxtDNAST-KSCHL[1,0]  field  Output Type = "AN00"  (edit)',
];

describe("Web GUI: the output list's own buttons are judged as before", () => {
  for (const l of ["DE", "EN"] as const) {
    test(`${l}: Save, Delete, Further Data, Repeat Output, Change Output, Processing Log are refused`, () => {
      const view = outputList(l);
      expect(web(view, { do: "key", key: 11 }, l, [])).toEqual(REFUSED);
      expect(web(view, press("wnd[0]/tbar[0]/btn[11]"), l, [])).toEqual(REFUSED);
      for (const [id] of L[l].acts) expect([id, ...web(view, press(id), l, [])]).toEqual([id, ...REFUSED]);
    });
    test(`${l}: Back, New Entries (an empty row on the screen) and Display Communication Method run, as before`, () => {
      const view = outputList(l);
      expect(web(view, press("wnd[0]/tbar[0]/btn[3]"), l, [])).toEqual(RUNS);
      for (const [id] of L[l].reads) expect([id, ...web(view, press(id), l, [])]).toEqual([id, ...RUNS]);
    });
  }
});

// ---- SAP GUI scripting -----------------------------------------------------------------------------------------

const name = (id: string) => id.slice(id.lastIndexOf("/") + 1);
const btn = (id: string, text: string): Control => ({ id, type: "GuiButton", name: name(id), text, tip: text, changeable: true });
const menu = (id: string, text: string): Control => ({ id, type: "GuiMenu", name: name(id), text, tip: "", changeable: true });

function guiScreen(tcode: string, program: string, title: string, l: Lang, extra: Control[]): Screen {
  const controls: Control[] = [
    { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: title, tip: "", changeable: false },
    { id: "wnd[0]/tbar[0]/okcd", type: "GuiOkCodeField", name: "okcd" },
    btn("wnd[0]/tbar[0]/btn[11]", L[l].save),
    btn("wnd[0]/tbar[0]/btn[3]", L[l].back),
    ...extra,
  ];
  return { transaction: tcode, program, screen: program === "SAPMV45A" ? "4001" : "0100", language: l, activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title, controls }] };
}
function gui(s: Screen, raw: Action, target?: Control): [string, boolean] {
  const a = normalizeAction(raw);
  const r = assess(s, a, target ?? (a.id ? resolve(s, a.id) : undefined));
  return [r.risk, decide(off, a, r).run];
}

/**
 * The driver as it runs live: the screen read holds no menu entries, so the driver asks SAP GUI for the entry (describe)
 * and for the menus above it. `menus`: what describe finds; `language`: the session's.
 */
async function guiDriver(tcode: string, title: string, l: Lang, language: string = l) {
  const s = { ...guiScreen(tcode, "SAPMV45A", title, l, []), language };
  const byId = new Map(menuTree(l).map(([id, text]) => [id, menu(id, text)]));
  const described: string[] = [];
  const transport: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "screen") return s as T;
      if (op === "describe") {
        described.push(String(params.control));
        const c = byId.get(String(params.control));
        return (c ? { found: true, control: c } : { found: false }) as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const d = await sapguiSurface({}, { platform: "win32", transport }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
  const judge = async (raw: Action): Promise<[string, boolean]> => {
    const a = normalizeAction(raw);
    const r = await d.assess(a);
    return [r.risk, decide(off, a, r).run];
  };
  return { judge, described };
}

describe("SAP GUI scripting: Extras > Output > Header/Item > Edit", () => {
  for (const l of ["DE", "EN"] as const) {
    for (const [tcode, title] of [["VA21", L[l].create], ["VA22", L[l].change]] as const) {
      test(`${l} ${tcode}: Header > Edit and Item > Edit run`, async () => {
        const { judge, described } = await guiDriver(tcode, title, l);
        expect(await judge(select(HEADER_EDIT))).toEqual(RUNS);
        // The entry, then each menu above it up to the menu bar's.
        expect(described).toEqual([HEADER_EDIT, "wnd[0]/mbar/menu[3]/menu[13]/menu[0]", "wnd[0]/mbar/menu[3]/menu[13]", "wnd[0]/mbar/menu[3]"]);
        expect(await judge(select(ITEM_EDIT))).toEqual(RUNS);
        expect(await judge(select(HEADER_PREVIEW))).toEqual(RUNS);
      });
      test(`${l} ${tcode}: Save, an Edit below another menu, Output > Edit, Repeat Output are still refused`, async () => {
        const { judge } = await guiDriver(tcode, title, l);
        expect(await judge({ do: "key", key: 11 })).toEqual(REFUSED);
        expect(await judge(select(TEXTS_EDIT))).toEqual(REFUSED);
        expect(await judge(select(OUTPUT_EDIT))).toEqual(REFUSED);
        expect(await judge(select(HEADER_OTHER))).toEqual(REFUSED);
      });
    }
  }
  test("in a language the words do not cover, Header > Edit is still refused", async () => {
    const { judge } = await guiDriver("VA21", "見積登録", "EN", "JA");
    expect(await judge(select(HEADER_EDIT))).toEqual(REFUSED);
  });
  test("assess alone: the menus above come from the entry as described, else from the screen read", () => {
    const bare = guiScreen("VA21", "SAPMV45A", L.EN.create, "EN", []);
    const entry = { ...menu(HEADER_EDIT, "Edit"), above: ["Header", "Output", "Extras"] };
    expect(gui(bare, select(HEADER_EDIT), entry)).toEqual(RUNS);
    expect(gui(bare, select(TEXTS_EDIT), { ...menu(TEXTS_EDIT, "Edit"), above: ["Header", "Texts", "Extras"] })).toEqual(REFUSED);
    // No menus above it known: refused, as before.
    expect(gui(bare, select(HEADER_EDIT), menu(HEADER_EDIT, "Edit"))).toEqual(REFUSED);
    const read = guiScreen("VA21", "SAPMV45A", L.EN.create, "EN", menuTree("EN").map(([id, text]) => menu(id, text)));
    expect(gui(read, select(HEADER_EDIT))).toEqual(RUNS);
  });
  for (const l of ["DE", "EN"] as const) {
    test(`${l}: the output list's buttons are judged as before`, () => {
      const s = guiScreen("VA21", "SAPDV70A", L[l].list, l, [...L[l].acts, ...L[l].reads].map(([id, text]) => btn(id, text)));
      expect(gui(s, { do: "key", key: 11 })).toEqual(REFUSED);
      for (const [id] of L[l].acts) expect([id, ...gui(s, press(id))]).toEqual([id, ...REFUSED]);
      for (const [id] of L[l].reads) expect([id, ...gui(s, press(id))]).toEqual([id, ...RUNS]);
      expect(gui(s, press("wnd[0]/tbar[0]/btn[3]"))).toEqual(RUNS);
    });
  }
});

// ---- The rule --------------------------------------------------------------------------------------------------

describe("outputListEdit", () => {
  test("Edit right below Output > Header or Output > Item, in German and English", () => {
    expect(outputListEdit("EN", "Edit", "Header", "Output", "Extras")).toBe(true);
    expect(outputListEdit("EN", "Edit", "Item", "Output")).toBe(true);
    expect(outputListEdit("DE", "Bearbeiten", "Kopf", "Nachrichten", "Zusätze")).toBe(true);
    expect(outputListEdit("DE", "&Bearbeiten", "Position", "Nachrichten")).toBe(true);
  });
  test("anything else is not", () => {
    expect(outputListEdit("EN", "Edit", "Header", "Texts")).toBe(false);
    expect(outputListEdit("EN", "Edit", "Output")).toBe(false);
    expect(outputListEdit("EN", "Repeat Output", "Header", "Output")).toBe(false);
    expect(outputListEdit("EN", "Edit and Send", "Header", "Output")).toBe(false);
    expect(outputListEdit("EN", "Edit", "Partner", "Output")).toBe(false);
    expect(outputListEdit("JA", "Edit", "Header", "Output")).toBe(false);
    expect(outputListEdit("DE", "Edit", "Header", "Output")).toBe(false);
  });
});
