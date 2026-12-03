/**
 * The words of core/words.ts as each surface reads them (round 2 of the outside review of v0.6.1, CW1-CW2):
 * a cancel word with an object reverses something, a "No" inside a text does not undo a commit word, SAP's
 * "&" mnemonic and decomposed Unicode do not hide a word, and the ways SAP says "log off" end the logon on
 * every surface. A bare Cancel still only leaves the screen.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../src/core/action.js";
import { decide, policyFromEnv } from "../src/core/guard.js";
import type { Assessment } from "../src/core/types.js";
import type { DiagScreen, DiagWindow } from "../src/diag/index.js";
import { assess } from "../src/sapgui/assess.js";
import type { Control } from "../src/sapgui/facts.js";
import { assessDiag, resolveTarget } from "../src/sapgui-diag/index.js";
import { assessAction as webAssess } from "../src/webgui/assess.js";
import { screen } from "./sapgui/fixtures.js";

const WEB = ["TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host", 'WINDOW wnd[0]  "Change Order"', "wnd[0]/tbar[0]/okcd  command-field"];
const diag = (text: string): DiagScreen =>
  ({
    mode: 0,
    step: 1,
    session: { language: "E", tcode: "VA02" },
    windows: [
      {
        index: 0, modal: false, title: "Change Sales Order", program: "SAPMV45A", dynpro: "4001", guiStatus: "", guiStatusProgram: "", size: { rows: 17, cols: 124 }, menus: [], toolbar: [], keys: [], tabstrips: [], tables: [], controls: [], containers: [],
        elements: [{ kind: "button", name: "BT_X", text, fcode: "ZX", row: 1, col: 1, width: 20, input: true, hidden: false, path: [], etype: 115 }],
      } as unknown as DiagWindow,
    ],
  }) as DiagScreen;

/** A button with this text on the body of a screen (not a new document's), as SAP GUI (COM), Web GUI and DIAG rate it. */
function ratings(text: string): [string, Assessment][] {
  const press = normalizeAction({ do: "press", id: "wnd[0]/usr/btnX" });
  const target: Control = { id: "wnd[0]/usr/btnX", type: "GuiButton", name: "btnX", text, tip: "", changeable: true };
  const d = diag(text);
  const dpress = normalizeAction({ do: "press", id: "{ZX}" });
  return [
    ["com", assess(screen("va03"), press, target)],
    ["web", webAssess(press, [...WEB, `wnd[0]/usr/btnX  button  ${text}`].join("\n"), [], { language: "EN" })],
    ["diag", assessDiag(d, dpress, resolveTarget(d, dpress))],
  ];
}

const off = policyFromEnv({ SAP_WRITE: "off" });
const defaults = policyFromEnv({});
const press = normalizeAction({ do: "press", id: "wnd[0]/usr/btnX" });

describe("words every surface reads alike", () => {
  test("a cancel word with an object, a commit word after an inner No, a mnemonic or NFD: a write, refused under off", () => {
    for (const text of ["Cancel: Billing Document", "Cancel 10 items", "Cancel (Billing Document)", "Annuler la facture", "Doc No Delete", "S&ave", "löschen"])
      for (const [surface, r] of ratings(text)) {
        expect([text, surface, r.risk, r.closes]).toEqual([text, surface, "commit", undefined]);
        expect([text, surface, decide(off, press, r).run]).toEqual([text, surface, false]);
      }
  });
  test("the ways SAP says log off end the logon: refused under the defaults", () => {
    for (const text of ["Log Off", "Sign off", "End Session", "Anmeldung beenden", "Sitzung beenden", "Vous déconnecter", "Finalizar la sesión", "Cerrar la sesión"])
      for (const [surface, r] of ratings(text)) {
        expect([text, surface, r.closes]).toEqual([text, surface, true]);
        expect([text, surface, decide(defaults, press, r).run]).toEqual([text, surface, false]);
      }
    // "Log &Off": SAP's mnemonic. DIAG reads its log-off words without it, so it refuses the press outright.
    expect(assess(screen("va03"), press, { id: "wnd[0]/usr/btnX", type: "GuiButton", name: "btnX", text: "Log &Off", tip: "", changeable: true }).closes).toBe(true);
    expect(webAssess(press, [...WEB, "wnd[0]/usr/btnX  button  Log &Off"].join("\n"), [], { language: "EN" }).closes).toBe(true);
    const d = diag("Log &Off");
    const dpress = normalizeAction({ do: "press", id: "{ZX}" });
    expect(() => assessDiag(d, dpress, resolveTarget(d, dpress))).toThrow("Nothing was done");
  });
  test("a bare Cancel, with its key, still leaves the screen", () => {
    for (const text of ["Cancel", "Cancel (F12)", "Cancel (Escape)", "Cancel...", "Ca&ncel"])
      for (const [surface, r] of ratings(text)) expect([text, surface, r.risk, decide(off, press, r).run]).toEqual([text, surface, "navigate", true]);
  });
});

describe("Web GUI: a word for assigning or distributing work outweighs a safe word", () => {
  test("refused under off", () => {
    for (const text of ["Show and Assign", "Next and Assign", "Check and Assign", "Assign Next", "Reassign to Other Agent", "Check and Distribute", "Exe. Check", "Ausf. Prüfung"]) {
      const r = webAssess(press, [...WEB, `wnd[0]/usr/btnX  button  ${text}`].join("\n"), [], { language: "EN" });
      expect([text, r.risk, decide(off, press, r).run]).toEqual([text, "commit", false]);
    }
  });
});
