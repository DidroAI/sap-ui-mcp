/**
 * SAP-10: soft hyphens (U+00AD) and zero-width characters (U+200B-U+200D, U+2060, U+FEFF) in a button's text
 * split a commit word for the word tables ("Sa­ve" is no "save" to a regex), so a write could pass as an
 * unknown or safe text. They are taken out before any word is matched (core/words.ts visible), on every
 * surface: SAP GUI (scripting), Web GUI, DIAG and Fiori.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Assessment } from "../../src/core/types.js";
import { commitWord, safeWord } from "../../src/core/words.js";
import type { DiagScreen, DiagWindow } from "../../src/diag/index.js";
import { assessAction as fioriAssess } from "../../src/fiori/risk.js";
import type { ControlFacts } from "../../src/fiori/ui5.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control } from "../../src/sapgui/facts.js";
import { assessDiag, resolveTarget } from "../../src/sapgui-diag/index.js";
import { assessAction as webAssess } from "../../src/webgui/assess.js";
import { screen } from "../sapgui/fixtures.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const press = normalizeAction({ do: "press", id: "wnd[0]/usr/btnX" });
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

/** A body button with this text, as SAP GUI (scripting), Web GUI, DIAG and Fiori (a filter bar's button) rate it. */
function ratings(text: string): [string, Assessment][] {
  const target: Control = { id: "wnd[0]/usr/btnX", type: "GuiButton", name: "btnX", text, tip: "", changeable: true };
  const d = diag(text);
  const dpress = normalizeAction({ do: "press", id: "{ZX}" });
  const fiori: ControlFacts = { type: "sap.m.Button", id: "app--x", text, inFilterBar: true };
  return [
    ["com", assess(screen("va03"), press, target)],
    ["web", webAssess(press, [...WEB, `wnd[0]/usr/btnX  button  ${text}`].join("\n"), [], { language: "EN" })],
    ["diag", assessDiag(d, dpress, resolveTarget(d, dpress))],
    ["fiori", fioriAssess({ do: "press", id: "app--x" }, fiori, { language: "en-US" })],
  ];
}

describe("abbreviations stand for their words", () => {
  test("the word tables read them", () => {
    for (const [t, means] of [
      ["Inv. Cancel", "cancel a document"],
      ["Canc. Billing Doc.", "cancel a document"],
      ["Rev. Document", "reverse"],
      ["Del. Item", "delete"],
      ["Chg. Status", "change a status"],
      ["Rel. Order", "release"],
      ["Appr. Request", "approve or reject"],
      ["Pst. Document", "post"],
      ["Storn. Beleg", "reverse"],
      ["Lösch. Vormerkung", "delete"],
      ["Canc. Del. Item", "delete"],
      ["Inv.Cancel", "cancel a document"],
    ])
      expect([t, commitWord(t)]).toEqual([t, means]);
    // "Del." before what a delivery has is delivery; "Rel."/"Rev." before what a release or revision has.
    expect(commitWord("Del. date")).toBeUndefined();
    expect(commitWord("Rel. Notes")).toBeUndefined();
    expect(commitWord("Rev. Date")).toBeUndefined();
  });
  test("an abbreviation never makes a label safe: \"Canc.\", \"Disp.\" stay unknown", () => {
    for (const [lang, t] of [
      ["EN", "Canc."],
      ["EN", "Cncl."],
      ["EN", "Disp."],
      ["EN", "Displ."],
      ["EN", "Disp. Settle Order"],
      ["EN", "Disp. Shipment"],
      ["EN", "Disp. Goods"],
      ["EN", "Disp. del. schedule"],
      ["DE", "Disp.-Lauf"],
      ["DE", "Disp. Einzelplanung"],
      ["DE", "Disp. Gesamtplanung"],
    ])
      expect([t, safeWord(lang, t)]).toEqual([t, undefined]);
    for (const text of ["Canc.", "Disp.", "Disp. Goods", "Disp. Shipment"])
      for (const [surface, r] of ratings(text)) if (surface !== "fiori") expect([text, surface, decide(off, press, r).run]).toEqual([text, surface, false]);
  });
  test("an abbreviated write is a write on every surface: refused under off", () => {
    for (const text of ["Inv. Cancel", "Canc. Invoice", "Rev. Document", "Del. Item", "Rel. Order", "Appr.", "Pst. Doc.", "Storn.", "Lösch."])
      for (const [surface, r] of ratings(text)) {
        expect([text, surface, r.risk]).toEqual([text, surface, "commit"]);
        expect([text, surface, decide(off, press, r).run]).toEqual([text, surface, false]);
      }
  });
  test("a bare Cancel still leaves the screen", () => {
    for (const [surface, r] of ratings("Cancel")) if (surface !== "fiori") expect([surface, decide(off, press, r).run]).toEqual([surface, true]);
  });
});
