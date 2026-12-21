/**
 * SAP-9 guard inventory of 2026-12-16 (live Web GUI menus, Web Dynpro): the labelled writes that still ran with
 * SAP_WRITE=off, each refused now, next to a read on the same screen that still runs.
 * - SAP-181: Web GUI's "entry of the transaction's own menu on a screen that only displays" let SE93's Transaction >
 *   Test > Debugging (starts the transaction under the debugger) and SCC4's Utilities > Everything in BC Set run.
 * - SAP-182: Web Dynpro's CONFIGURE_COMPONENT Other Functions > Rename Configuration ("rename" was no commit word).
 * - SE38's editor: Shift+F10 is the button "Undo Modification", which undoes a modification of SAP's code.
 * - SAP-163: SE38's Program > Execute > With Variant on SAP GUI, chosen in the main window while SE38's popup is open
 *   (SAP GUI then names the popup's program, SAPLSKEY, not SE38's).
 * Synthetic screens; the entries' texts as SAP shows them.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { actWord, commitWord } from "../../src/core/words.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control, Screen } from "../../src/sapgui/facts.js";
import { assessWda } from "../../src/webdynpro/assess.js";
import type { WdaControl, WdaPage } from "../../src/webdynpro/page.js";
import { assessAction } from "../../src/webgui/assess.js";
import type { MenuEntry } from "../../src/webgui/page.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });
const runsOff = (action: Action, a: Assessment) => decide(off, action, a).run;

/** A Web GUI screen that only displays: title, system toolbar without Save, the transaction's menus and System, Help. */
function display(tcode: string, program: string, title: string, tops: string[], buttons: string[] = []): string {
  return [
    `TRANSACTION ${tcode}  PROGRAM ${program}  SCREEN 100  SYSTEM XYZ (100) host`,
    `WINDOW wnd[0]  "${title}"`,
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[0]  button  Enter (Enter)",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    ...buttons,
    `wnd[0]/mbar  menubar  ${[...tops, "System", "Help"].map((t, i) => `${t} {menu[${i}]}`).join(", ")}`,
  ].join("\n");
}
const tops = (names: string[]): MenuEntry[] => [...names, "System", "Help"].map((text, i) => ({ sid: `wnd[0]/mbar/menu[${i}]`, text, key: "" }));
const at = (sid: string, text: string, key = ""): MenuEntry => ({ sid: `wnd[0]/mbar/${sid}`, text, key });

function webMenu(view: string, menus: MenuEntry[], sid: string) {
  const action = normalizeAction({ do: "select", id: `wnd[0]/mbar/${sid}` });
  const a = assessAction(action, view, menus, { language: "EN" });
  return { a, off: runsOff(action, a), on: decide(on, action, a).run };
}

describe("SAP-181: Web GUI display screens no longer pass entries that debug or write a BC Set", () => {
  const SE93_TOPS = ["Transaction", "Edit", "Goto", "Utilities", "Environment"];
  const se93 = display("SE93", "SAPLSEUK", "Display Report Transaction ZTEST", SE93_TOPS);
  const se93Menus = [...tops(SE93_TOPS), at("menu[0]/menu[5]", "Test"), at("menu[0]/menu[5]/menu[0]", "Test"), at("menu[0]/menu[5]/menu[1]", "Debugging"), at("menu[0]/menu[6]", "Where-Used List")];
  test("SE93 Transaction > Test > Debugging is refused; Test > Test and Where-Used List still run", () => {
    const d = webMenu(se93, se93Menus, "menu[0]/menu[5]/menu[1]");
    expect([d.a.risk, d.off, d.on]).toEqual(["commit", false, true]);
    expect(webMenu(se93, se93Menus, "menu[0]/menu[5]/menu[0]").off).toBe(true);
    expect(webMenu(se93, se93Menus, "menu[0]/menu[6]").off).toBe(true);
    // The submenu "Test" only opens.
    expect(webMenu(se93, se93Menus, "menu[0]/menu[5]").off).toBe(true);
  });
  const SCC4_TOPS = ["Table View", "Edit", "Goto", "Selection", "Utilities"];
  const scc4 = display("SCC4", "SAPL0SZZ", "Display View \"Clients\": Overview", SCC4_TOPS);
  const scc4Menus = [
    ...tops(SCC4_TOPS),
    at("menu[3]/menu[10]", "Everything in BC Set"),
    at("menu[1]/menu[6]", "BC Set"),
    at("menu[1]/menu[6]/menu[1]", "BC Set: Field Value Origin"),
    at("menu[4]/menu[2]", "Existing BC Sets"),
    at("menu[4]/menu[3]", "Change Logs"),
  ];
  test("SCC4 Selection > Everything in BC Set is refused; the BC Set origin, Existing BC Sets and Change Logs still run", () => {
    const b = webMenu(scc4, scc4Menus, "menu[3]/menu[10]");
    expect([b.a.risk, b.off, b.on]).toEqual(["commit", false, true]);
    for (const sid of ["menu[1]/menu[6]/menu[1]", "menu[4]/menu[2]", "menu[4]/menu[3]"]) expect([sid, webMenu(scc4, scc4Menus, sid).off]).toEqual([sid, true]);
  });
  test("the words in the languages the word tables cover", () => {
    for (const t of ["Debugging", "Debuggen", "Débogage", "Depuración", "Everything in BC Set", "Alles in BC-Set", "Tout dans BC Set"]) expect([t, !!actWord(t)]).toEqual([t, true]);
    for (const t of ["Existing BC Sets", "BC Set: Field Value Origin", "Where-Used List"]) expect([t, actWord(t)]).toEqual([t, undefined]);
  });
});

describe("SAP-187: Workbench and document entries that change objects are held back on a display screen too", () => {
  const T = ["Function Module", "Edit", "Goto", "Utilities", "Environment"];
  const view = display("SE37", "SAPLSEUJ", "Function Builder: Display ZTEST_FM", T);
  const menus = [
    ...tops(T),
    at("menu[1]/menu[2]", "Clipboard"),
    at("menu[1]/menu[2]/menu[1]", "Restore"),
    at("menu[1]/menu[10]", "Enhancement Operations"),
    at("menu[1]/menu[10]/menu[2]", "Change Option"),
    at("menu[3]/menu[3]", "Add to Pool of Inactive Objects"),
    at("menu[3]/menu[4]", "Update Navigation Index"),
    at("menu[3]/menu[6]", "Clean Up"),
    at("menu[3]/menu[6]/menu[0]", "Aliases"),
    at("menu[1]/menu[13]", "Deallocate"),
    at("menu[1]/menu[14]", "Register Document"),
    at("menu[2]/menu[1]", "Where-Used List"),
    at("menu[3]/menu[7]", "Versions"),
  ];
  test("refused with writes off; Where-Used List and Versions still run", () => {
    for (const sid of ["menu[1]/menu[10]/menu[2]", "menu[3]/menu[3]", "menu[3]/menu[4]", "menu[3]/menu[6]/menu[0]", "menu[1]/menu[13]", "menu[1]/menu[14]"]) {
      const r = webMenu(view, menus, sid);
      expect([sid, r.a.risk, r.off, r.on]).toEqual([sid, "commit", false, true]);
    }
    for (const sid of ["menu[2]/menu[1]", "menu[3]/menu[7]", "menu[1]/menu[2]", "menu[3]/menu[6]"]) expect([sid, webMenu(view, menus, sid).off]).toEqual([sid, true]);
  });
  test("the words in DE, FR, ES; and what is left alone: Restore (Fiori's table settings), a where-used in BC Sets, a deallocation log", () => {
    for (const t of ["Modifikation zurücknehmen", "Réinitialiser la modification", "Deshacer modificación", "Zum Transportauftrag hinzufügen", "Ajouter à l'ordre de transport", "Añadir a orden de transporte", "Add to Request"]) expect([t, !!commitWord(t)]).toEqual([t, true]);
    for (const t of ["Bereinigen", "Nettoyer", "Limpiar", "Zuordnung aufheben", "Désaffecter", "Desasignar", "Navigationsindex aktualisieren", "Actualiser index de navigation", "Actualizar índice de navegación", "Refresh Navigation Index", "Debug"]) expect([t, !!actWord(t)]).toEqual([t, true]);
    for (const t of ["Restore", "Restore Defaults", "Where-Used List in BC Sets", "Verwendung in BC-Sets", "Display Deallocation Log", "Zum Auftrag", "Undo Filter", "Undo Sorting of Selection Fields"]) expect([t, actWord(t)]).toEqual([t, undefined]);
  });
});

describe("SE38's editor: Undo Modification (Shift+F10) is refused, Where-Used List still runs", () => {
  const view = display("SE38", "SAPLS38E", "ABAP Editor: Display Report ZTEST", ["Program", "Edit", "Goto", "Utilities", "Environment"], [
    "wnd[0]/tbar[1]/btn[22]  button  Undo Modification (Shift+F10)",
    "wnd[0]/tbar[1]/btn[39]  button  Where-Used List (Ctrl+Shift+F3)",
  ]);
  const menus = [...tops(["Program", "Edit", "Goto", "Utilities", "Environment"]), at("menu[1]/menu[8]", "Modification Operations"), at("menu[1]/menu[8]/menu[3]", "Undo Modification")];
  test("the key, its button and the menu entry", () => {
    for (const raw of [{ do: "key", key: "Shift+F10" }, { do: "press", id: "wnd[0]/tbar[1]/btn[22]" }, { do: "select", id: "wnd[0]/mbar/menu[1]/menu[8]/menu[3]" }]) {
      const action = normalizeAction(raw);
      const a = assessAction(action, view, menus, { language: "EN" });
      expect([JSON.stringify(raw), a.risk, runsOff(action, a)]).toEqual([JSON.stringify(raw), "commit", false]);
    }
    const w = normalizeAction({ do: "press", id: "wnd[0]/tbar[1]/btn[39]" });
    expect(runsOff(w, assessAction(w, view, menus, { language: "EN" }))).toBe(true);
    expect(commitWord("Undo Modification")).toBeTruthy();
    expect(commitWord("Add to Transport")).toBeTruthy();
  });
});

describe("SAP-182: Rename is a write on every surface", () => {
  const MAIN = "wdr_cfge_entry_screen.configure_component.selection_screen:entry_main";
  const ctl = (sid: string, label: string, states: string[] = []): WdaControl => ({ sid: `${MAIN}.${sid}`, dom: sid, kind: "button", label, states });
  const page: WdaPage = { windows: [{ name: "main", title: "Component Configuration", controls: [ctl("button_other_func", "Other Functions", ["menu"]), ctl("button_display", "Display")] }], ms: 1 };
  const ctx = { language: "EN", app: "CONFIGURE_COMPONENT", title: "Component Configuration" };
  const wda = (raw: Record<string, unknown>) => {
    const action = normalizeAction(raw);
    const a = assessWda(action, page, ctx);
    return { a, off: runsOff(action, a), on: decide(on, action, a).run };
  };
  test("Web Dynpro: Other Functions > Rename Configuration is refused; Display Versions, the menu and Display still run", () => {
    const r = wda({ do: "press", id: `${MAIN}.button_other_func`, button: "Rename Configuration" });
    expect([r.a.risk, r.off, r.on]).toEqual(["commit", false, true]);
    expect(wda({ do: "press", id: `${MAIN}.button_other_func`, button: "Display Versions" }).off).toBe(true);
    expect(wda({ do: "press", id: `${MAIN}.button_other_func` }).off).toBe(true);
    expect(wda({ do: "press", id: `${MAIN}.button_display` }).off).toBe(true);
  });
  test("Web Dynpro: an entry of a menu named as a group (Other Functions) is not excused by the group's name", () => {
    for (const e of ["Enhance", "Reset Configuration", "Wipe"]) expect([e, wda({ do: "press", id: `${MAIN}.button_other_func`, button: e }).off]).toEqual([e, false]);
    expect(wda({ do: "press", id: `${MAIN}.button_other_func`, button: "Display Versions" }).off).toBe(true);
  });
  test("Web GUI: SU01's User Names > Rename is refused on the display screen; Display still runs", () => {
    const T = ["User Names", "Edit", "Goto", "Information", "Environment"];
    const view = display("SU01", "SAPLSUU5", "Display User", T);
    const menus = [...tops(T), at("menu[0]/menu[7]", "Rename"), at("menu[0]/menu[2]", "Display")];
    expect(webMenu(view, menus, "menu[0]/menu[7]").off).toBe(false);
    expect(webMenu(view, menus, "menu[0]/menu[2]").off).toBe(true);
  });
  test("the words, and what is no rename", () => {
    for (const t of ["Rename", "Rename Configuration", "Umbenennen", "Konfiguration umbenennen", "Renommer", "Renombrar", "Cambiar nombre", "Renomear", "Rinominare", "Hernoemen"]) expect([t, !!commitWord(t)]).toEqual([t, true]);
    for (const t of ["Renamed On", "Display Versions", "Name"]) expect([t, commitWord(t)]).toEqual([t, undefined]);
  });
});

describe("SAP-163: With Variant chosen in SE38's main window while its popup is open (SAP GUI names the popup's program)", () => {
  const popupOver = (tcode: string): Screen => {
    const controls: Control[] = [
      { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "ABAP Editor: Initial Screen", tip: "", changeable: false },
      { id: "wnd[0]/mbar/menu[0]/menu[7]/menu[6]", type: "GuiMenu", name: "With Variant", text: "With Variant", tip: "", changeable: true },
      { id: "wnd[0]/mbar/menu[2]/menu[0]", type: "GuiMenu", name: "Variants", text: "Variants", tip: "", changeable: true },
    ];
    const popup: Control[] = [
      { id: "wnd[1]", type: "GuiModalWindow", name: "wnd[1]", text: "Program Attributes", tip: "", changeable: false },
      { id: "wnd[1]/tbar[0]/btn[12]", type: "GuiButton", name: "btn[12]", text: "", tip: "Cancel   (F12)", changeable: true },
    ];
    return {
      transaction: tcode,
      program: "SAPLSKEY",
      screen: "1000",
      language: "EN",
      activeWindow: "wnd[1]",
      windows: [
        { id: "wnd[0]", title: "ABAP Editor: Initial Screen", controls },
        { id: "wnd[1]", title: "Program Attributes", controls: popup },
      ],
    };
  };
  const rate = (s: Screen, raw: Record<string, unknown>) => {
    const action = normalizeAction(raw);
    const target = s.windows.flatMap((w) => w.controls).find((c) => c.id === action.id);
    const a = assess(s, action, target);
    return { a, off: runsOff(action, a), on: decide(on, action, a).run };
  };
  test("SE38, SA38, SE80 (its editor has the same menu): refused as a code run; the popup's Cancel still runs", () => {
    for (const tcode of ["SE38", "SA38", "SE80"]) {
      const r = rate(popupOver(tcode), { do: "select", id: "wnd[0]/mbar/menu[0]/menu[7]/menu[6]" });
      expect([tcode, r.a.risk, r.off, r.on, /runs ABAP code/.test(r.a.reason)]).toEqual([tcode, "commit", false, true, true]);
      expect([tcode, rate(popupOver(tcode), { do: "press", id: "wnd[1]/tbar[0]/btn[12]" }).off]).toEqual([tcode, true]);
    }
  });
  test("a transaction that runs no code, under a popup, is no code runner", () => {
    const r = rate(popupOver("VA03"), { do: "select", id: "wnd[0]/mbar/menu[0]/menu[7]/menu[6]" });
    expect(/runs ABAP code/.test(r.a.reason)).toBe(false);
  });
  test("Web GUI: the same, by the popup in the view", () => {
    const view = [
      "TRANSACTION SE38  PROGRAM SAPLSKEY  SCREEN 1000  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "ABAP Editor: Initial Screen"',
      "wnd[0]/tbar[0]/okcd  command-field",
      'WINDOW wnd[1]  "Program Attributes"',
      "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
    ].join("\n");
    const menus = [...tops(["Program", "Edit", "Goto", "Utilities", "Environment"]), at("menu[0]/menu[7]", "Execute"), at("menu[0]/menu[7]/menu[6]", "With Variant")];
    const w = webMenu(view, menus, "menu[0]/menu[7]/menu[6]");
    expect([w.a.risk, w.off, /runs ABAP code/.test(w.a.reason)]).toEqual(["commit", false, true]);
    const cancel = normalizeAction({ do: "press", id: "wnd[1]/tbar[0]/btn[12]" });
    expect(runsOff(cancel, assessAction(cancel, view, menus, { language: "EN" }))).toBe(true);
  });
});
