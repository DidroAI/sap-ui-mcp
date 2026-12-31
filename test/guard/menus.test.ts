/**
 * Menu entries with writes off: an entry whose words write is refused, on a screen that only displays too; a submenu
 * is judged by what its entries do; other submenus and display entries still only open or move. A stored query's name
 * on SAP GUI's query menu is data. Synthetic screens; the entries' texts as SAP shows them.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide } from "../../src/guard/guard.js";
import type { Action } from "../../src/core/types.js";
import { actWord, commitWord } from "../../src/guard/words.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control } from "../../src/surfaces/sapgui/facts.js";
import { assessWda } from "../../src/surfaces/webdynpro/assess.js";
import type { WdaControl, WdaPage } from "../../src/surfaces/webdynpro/page.js";
import { assessAction } from "../../src/surfaces/webgui/assess.js";
import { btn, displayView as display, judgeMenu as webMenu, menuAt as at, off, on, runsOff, screen, topMenus as tops, win } from "../helpers/guard-screens.js";
import type { MenuEntry } from "../../src/surfaces/webgui/page/menus.js";

// ---- Web GUI: entries that write, on a screen that only displays (SAP-10, SAP-9) -------------------------------------

// SAP-10 / SAP-9 guard inventory: Web GUI menu entries that write and ran under SAP_WRITE=off. The rule "an entry of
// the transaction's own menus on a screen that only displays navigates" let VF03's "ReleaseToAccounting" (camel case
// hid "release"), SE24's "Regenerate sections", SCC4's "Include in Request" and SE37's "Reset Modification" run; a
// submenu was always "only opens", also "Issue Output To" (VF03, VK13), "Background" (SM35), "Generate Version"
// (SE24), "Delete" (SE41), "Log Off User" (SM04), "Restart After Error" (SM50).

const DISPLAY = [
  "TRANSACTION ZT03  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Display Synthetic Invoice 1: Overview"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
].join("\n");
const TOPS: MenuEntry[] = ["Invoice", "Edit", "Goto", "Environment", "System", "Help"].map((text, i) => ({ sid: `wnd[0]/mbar/menu[${i}]`, text, key: "" }));
const entry = (text: string, sid = "wnd[0]/mbar/menu[0]/menu[9]"): MenuEntry => ({ sid, text, key: "" });
/** The entry chosen on the display screen; `children`: it opens a submenu with these entries. */
function judged(text: string, children: string[] = []) {
  const e = entry(text);
  const menus = [...TOPS, e, ...children.map((c, i) => entry(c, `${e.sid}/menu[${i}]`))];
  const action = normalizeAction({ do: "select", id: e.sid });
  const a = assessAction(action, DISPLAY, menus, { language: "EN" });
  return { a, run: decide(off, action, a).run };
}

describe("Web GUI menus: what writes is refused, on a screen that only displays too", () => {
  test("entries whose words write are not excused by the display screen", () => {
    for (const text of ["ReleaseToAccounting", "Regenerate sections", "Include in Request", "Reset Modification", "Restart After Error"]) {
      const { a, run } = judged(text);
      expect([text, a.risk, run]).toEqual([text, "commit", false]);
    }
  });
  test("a submenu named for what each entry does is judged as they are", () => {
    for (const text of ["Issue Output To", "Background", "Generate Version", "Delete", "Restart After Error"]) {
      const { a, run } = judged(text, ["Printer", "Screen"]);
      expect([text, a.risk, run]).toEqual([text, "commit", false]);
    }
    // "Log Off User" ends sessions: refused even with writes on, unless SAP_ALLOW_LOGOFF.
    const { a, run } = judged("Log Off User", ["Local", "Global"]);
    expect([a.closes, run]).toEqual([true, false]);
  });
  test("other submenus and display entries still only open or move (no friction added)", () => {
    for (const text of ["Assign contract", "Jobs", "Block/Delete", "Create (special)", "Header", "Delivery Output"]) expect([text, judged(text, ["A", "B"]).run]).toEqual([text, true]);
    for (const text of ["Header", "Partners", "Accounting Overview"]) expect([text, judged(text).run]).toEqual([text, true]);
  });
});

// ---- the guard inventory of 2026-12-16 (SAP-9) -----------------------------------------------------------------------

// SAP-9 guard inventory of 2026-12-16 (live Web GUI menus, Web Dynpro): the labelled writes that still ran with
// SAP_WRITE=off, each refused now, next to a read on the same screen that still runs.
// - SAP-181: Web GUI's "entry of the transaction's own menu on a screen that only displays" let SE93's Transaction >
//   Test > Debugging (starts the transaction under the debugger) and SCC4's Utilities > Everything in BC Set run.
// - SAP-182: Web Dynpro's CONFIGURE_COMPONENT Other Functions > Rename Configuration ("rename" was no commit word).
// - SE38's editor: Shift+F10 is the button "Undo Modification", which undoes a modification of SAP's code.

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

// ---- SAP GUI's query menu (SAP-192) ----------------------------------------------------------------------------------

// 0.8.2 (SAP-192): a stored query's name on SAP GUI's query menu is data: the words its parts spell do not refuse it.
// The reason names the word that did.

describe("SAP-192: a stored query's name on SAP GUI's query menu is data", () => {
  const TB = "wnd[0]/shellcont[1]/shell/shellcont[1]/shell[0]";
  const bar = (tip: string): Control => ({ id: TB, type: "GuiShell", name: "shell", text: "", tip: "", sub: "Toolbar", buttons: [{ id: "SELECT", text: "", tip, type: "Menu" }] });
  const s = screen({ transaction: "ME23N", program: "SAPLMEGUI", windows: [win("wnd[0]", "Standard PO 4500000001", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")])] });
  const pick = (t: Control, value: string): [string, boolean] => {
    const a: Action = { do: "toolbar", id: TB, button: "SELECT", value };
    const r = assess(s, a, t);
    return [r.risk, decide(off, a, r).run];
  };
  test("a name holding a word that acts runs", () => {
    for (const q of ["Orders to Clean Up", "Debugging Cases", "Purchase orders"]) expect([q, ...pick(bar("Selection variant"), q)]).toEqual([q, "navigate", true]);
  });
  test("still refused: a bare act word, one on a query or list, a word that edits or writes, another menu", () => {
    for (const q of ["Copy", "Print", "Copy Query", "Print List", "Change Query", "Orders to Release", "Delete Query"]) expect([q, ...pick(bar("Selection variant"), q)]).toEqual([q, "commit", false]);
    // Any word that acts besides the data-safe ones (clean up, debug) keeps a name of several words refused (review of #248).
    for (const q of ["Execute in Background", "Schedule Job", "Run Payment Program", "Start Workflow", "Print Orders", "Issue Output", "Archive Old Orders", "Reassign Orders", "Distribute Orders", "Mass Processing", "Im Hintergrund ausführen", "Clean Up and Print Orders", "Debug and Run"])
      expect([q, ...pick(bar("Selection variant"), q)]).toEqual([q, "commit", false]);
    expect(pick(bar("Actions"), "Orders to Clean Up")).toEqual(["commit", false]);
    expect(assess(s, { do: "toolbar", id: TB, button: "SELECT", value: "Copy Query" }, bar("Selection variant")).reason).toContain('"copy"');
  });
});
