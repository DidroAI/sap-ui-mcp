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
import { commitCode, commitWord, okcodeKind, safeWord, visible } from "../../src/core/words.js";
import type { DiagScreen, DiagWindow } from "../../src/diag/index.js";
import { assessAction as fioriAssess } from "../../src/fiori/risk.js";
import type { ControlFacts } from "../../src/fiori/ui5.js";
import { assess } from "../../src/sapgui/assess.js";
import type { Control } from "../../src/sapgui/facts.js";
import { assessDiag, resolveTarget } from "../../src/sapgui-diag/index.js";
import { assessAction as webAssess } from "../../src/webgui/assess.js";
import { screen } from "../sapgui/fixtures.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const defaults = policyFromEnv({});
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

const SHY = "­";

describe("characters that show nothing do not hide a word", () => {
  test("the word tables read through them", () => {
    expect(visible(`Sa${SHY}ve​‌‍⁠﻿`)).toBe("Save");
    for (const t of [`Sa${SHY}ve`, "Pos​t", "Re‌lease", "Del⁠ete", "﻿Approve", "Re‍verse", `Lö${SHY}schen`, `Stor${SHY}nieren`]) expect([t, commitWord(t)]).not.toEqual([t, undefined]);
    expect(safeWord("EN", `Dis${SHY}play`)).toBe("display");
    expect(commitCode("SA​VE")).toBe(true);
    expect(okcodeKind("/nVA​01")).toEqual({ kind: "transaction", tcode: "VA01" });
  });
  test("a commit word with a soft hyphen or a zero-width character is a write on every surface: refused under off", () => {
    for (const text of [`Sa${SHY}ve`, "Pos​t", "Re‌lease", "Del⁠ete", "﻿Approve", `Lö${SHY}schen`, `Cancel In${SHY}voice`])
      for (const [surface, r] of ratings(text)) {
        expect([JSON.stringify(text), surface, r.risk]).toEqual([JSON.stringify(text), surface, "commit"]);
        expect([JSON.stringify(text), surface, decide(off, press, r).run]).toEqual([JSON.stringify(text), surface, false]);
      }
  });
  test("a log-off word split so still ends the logon: refused under the defaults", () => {
    for (const text of [`Log Of${SHY}f`, "Sign​ Out"])
      for (const [surface, r] of ratings(text)) if (surface !== "fiori") expect([JSON.stringify(text), surface, r.closes, decide(defaults, press, r).run]).toEqual([JSON.stringify(text), surface, true, false]);
  });
  test("a safe word split so is still read as safe (a bare Cancel leaves the screen)", () => {
    for (const [surface, r] of ratings(`Can${SHY}cel`)) if (surface !== "fiori") expect([surface, decide(off, press, r).run]).toEqual([surface, true]);
  });
});
