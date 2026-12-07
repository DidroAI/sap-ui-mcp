/**
 * SAP-10: F8 decided for a button whose words are unknown. F8 is counted safe because on a selection screen
 * it is Execute and a report reads; but F8 is the program's own key, and a program may bind any function to
 * it. The rule, on every surface (core/safe-text.ts f8Decides): F8 decides only where the words say no more
 * than its own name (none, "Execute", "Execute Report", "Programm ausführen"); any other words decide by
 * themselves, and words that are not known to be safe are a write. SM35's "Process (F8)" ran under
 * SAP_WRITE=off on DIAG (SAP-9 guard inventory).
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../src/core/action.js";
import { decide, policyFromEnv } from "../src/core/guard.js";
import type { Action, Assessment } from "../src/core/types.js";
import type { DiagKey, DiagScreen, DiagWindow } from "../src/diag/index.js";
import { assess } from "../src/sapgui/assess.js";
import type { Control, Screen } from "../src/sapgui/facts.js";
import { assessDiag, resolveTarget } from "../src/sapgui-diag/index.js";
import { assessAction as webAssess } from "../src/webgui/assess.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const F8 = normalizeAction({ do: "key", key: 8 });
const btn = (id: string, text: string, tip = ""): Control => ({ id, type: "GuiButton", name: id.slice(id.lastIndexOf("/") + 1), text, tip, changeable: true });

/** A report's selection screen in SAP GUI (scripting), with this button on F8 of the application toolbar (or none). */
function com(f8?: { text: string; tip: string }): Screen {
  const controls: Control[] = [{ id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Customer Line Items", tip: "", changeable: false }, btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")];
  if (f8) controls.push(btn("wnd[0]/tbar[1]/btn[8]", f8.text, f8.tip));
  return { transaction: "ZPAY", program: "ZPAYRUN", screen: "1000", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Customer Line Items", controls }] };
}

/** The same screen as DIAG reads it: F8 among its keys (or not). */
function diag(f8?: { text: string; tip: string }): DiagScreen {
  const keys: DiagKey[] = [{ vkey: 3, key: "F3", text: "Back", tooltip: "Back (F3)", icon: "", enabled: true }];
  if (f8) keys.push({ vkey: 8, key: "F8", text: f8.text, tooltip: f8.tip, icon: "", enabled: true });
  return {
    mode: 0,
    step: 1,
    session: { language: "E", tcode: "ZPAY" },
    windows: [
      {
        index: 0, modal: false, title: "Customer Line Items", program: "ZPAYRUN", dynpro: "1000", guiStatus: "", guiStatusProgram: "", size: { rows: 17, cols: 124 }, menus: [], toolbar: keys, keys: [], tabstrips: [], tables: [], controls: [], containers: [], elements: [],
      } as unknown as DiagWindow,
    ],
  } as DiagScreen;
}

const WEB = (text: string) => ["TRANSACTION ZPAY  PROGRAM ZPAYRUN  SCREEN 1000  SYSTEM XYZ (100) host", 'WINDOW wnd[0]  "Customer Line Items"', "wnd[0]/tbar[0]/okcd  command-field", `wnd[0]/tbar[1]/btn[8]  button  ${text}`].join("\n");

/** F8 pressed, and the F8 button pressed, as SAP GUI (scripting), DIAG and Web GUI rate them. */
function ratings(text: string, tip: string): [string, Action, Assessment][] {
  const s = com({ text, tip });
  const d = diag({ text, tip });
  const press = normalizeAction({ do: "press", id: "wnd[0]/tbar[1]/btn[8]" });
  const dpress = normalizeAction({ do: "press", id: "btn[8]" });
  return [
    ["com key", F8, assess(s, F8)],
    ["com press", press, assess(s, press, s.windows[0]?.controls.find((c) => c.id === "wnd[0]/tbar[1]/btn[8]"))],
    ["diag key", F8, assessDiag(d, F8)],
    ["diag press", dpress, assessDiag(d, dpress, resolveTarget(d, dpress))],
    ["web key", F8, webAssess(F8, WEB(tip || `${text}   (F8)`), [], { language: "EN" })],
    ["web press", press, webAssess(press, WEB(tip || `${text}   (F8)`), [], { language: "EN" })],
  ];
}

describe("F8 decides only where the words say no more than Execute", () => {
  test("a button on F8 whose words are unknown is a write: refused under SAP_WRITE=off on every surface", () => {
    for (const [text, tip] of [
      ["Settle", "Settle   (F8)"],
      ["Run Payment", "Run Payment   (F8)"],
      ["Execute Payment Run", "Execute Payment Run   (F8)"],
      ["Konto ausgleichen", "Konto ausgleichen   (F8)"],
      ["", "Settle   (F8)"],
      ["Print", "Print   (F8)"],
      ["Process", "Process session"],
      ["Mass Processing", "Mass Processing   (F8)"],
    ] as [string, string][])
      for (const [surface, action, r] of ratings(text, tip)) {
        expect([text, surface, r.risk]).toEqual([text, surface, "commit"]);
        expect([text, surface, decide(off, action, r).run]).toEqual([text, surface, false]);
      }
  });
  test("Execute on a selection screen still runs with writes off (a report reads)", () => {
    for (const [text, tip] of [
      ["", "Execute   (F8)"],
      ["Execute", "Execute   (F8)"],
      ["Execute Report", "Execute Report   (F8)"],
      ["Programm ausführen", "Programm ausführen   (F8)"],
      ["", ""],
      // F8's other names in SAP's tools (SAP-9 inventory, labelled read or navigate): SE16N, SM12, SE37, SE51,
      // and a switch to change mode (MD04, FS00).
      ["", "Online   (F8)"],
      ["List", "List"],
      ["", "Test/Execute   (F8)"],
      ["", "Test   (F8)"],
      ["Change Element", "Change Element"],
      ["Edit cost element", "Edit cost element"],
    ] as [string, string][])
      for (const [surface, action, r] of ratings(text, tip)) expect([text, surface, r.risk, decide(off, action, r).run]).toEqual([text, surface, "navigate", true]);
  });
  test("a safe word on F8 still decides by itself", () => {
    for (const [surface, action, r] of ratings("Display Material", "Display Material   (F8)")) expect([surface, decide(off, action, r).run]).toEqual([surface, true]);
  });
  test("Change or Edit with a word that acts, or a commit word, is not F8's name", () => {
    for (const [text, tip] of [
      ["Change and Print", "Change and Print   (F8)"],
      ["Change Status", "Change Status   (F8)"],
    ] as [string, string][])
      for (const [surface, action, r] of ratings(text, tip)) expect([text, surface, decide(off, action, r).run]).toEqual([text, surface, false]);
  });
  test("Change or Edit with any other object is not F8's name: a write, refused under off (Web GUI too)", () => {
    for (const text of ["Change Prices", "Change Price", "Change Password", "Change Approver", "Price Change", "Edit Conditions", "Change User", "Edit Approval"])
      for (const [surface, action, r] of ratings(text, `${text}   (F8)`)) {
        expect([text, surface, r.risk]).toEqual([text, surface, "commit"]);
        expect([text, surface, decide(off, action, r).run]).toEqual([text, surface, false]);
      }
  });
  test("Execute in other logon languages SAP ships still runs; F8 words in none of the tables are a write", () => {
    for (const tip of ["Esegui   (F8)", "Uitvoeren   (F8)", "実行   (F8)"])
      for (const [surface, action, r] of ratings("", tip)) if (!surface.startsWith("web")) expect([tip, surface, decide(off, action, r).run]).toEqual([tip, surface, true]);
    for (const [surface, action, r] of ratings("", "Izvrši   (F8)")) if (!surface.startsWith("web")) expect([surface, decide(off, action, r).run]).toEqual([surface, false]);
    // Web GUI judges a language it does not cover by Back, Exit and Cancel only, as on main: "実行" stays a write there.
    expect(webAssess(F8, WEB("実行   (F8)"), [], { language: "JA" }).risk).toBe("commit");
  });
  test("the system toolbar's keys still decide by the key (Back with no words)", () => {
    const s = com();
    expect(decide(off, normalizeAction({ do: "key", key: 3 }), assess(s, normalizeAction({ do: "key", key: 3 }))).run).toBe(true);
  });
});
