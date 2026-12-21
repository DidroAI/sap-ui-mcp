/**
 * SAP-10: fullwidth and compatibility letters ("Ｓａｖｅ", the ligature "ﬁ") show as the letters they stand for, but
 * a regex reads them as other characters: a commit word written so was no word for the tables, and a write could
 * pass as an unknown or safe text. Every text is folded (NFKC) before any word is matched (core/words.ts
 * visible), on every surface: SAP GUI (scripting), Web GUI, DIAG and Fiori.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, listRefusal, policyFromEnv } from "../../src/core/guard.js";
import type { Assessment } from "../../src/core/types.js";
import { actWord, commitCode, commitWord, okcodeKind, safeWord, visible } from "../../src/core/words.js";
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

describe("fullwidth and compatibility letters do not hide a word", () => {
  test("the word tables read them folded", () => {
    expect(visible("Ｓａｖｅ")).toBe("Save");
    expect(visible("Modiﬁcation")).toBe("Modification");
    for (const t of ["Ｓａｖｅ", "Ｐｏｓｔ", "Ｒｅｌｅａｓｅ", "Ｄｅｌｅｔｅ", "Ａｐｐｒｏｖｅ", "Ｌöｓｃｈｅｎ", "Ｃａｎｃｅｌ Ｉｎｖｏｉｃｅ"]) expect([t, commitWord(t)]).not.toEqual([t, undefined]);
    expect(actWord("Ｐｒｉｎｔ")).toBe("print");
    expect(safeWord("EN", "Ｄｉｓｐｌａｙ")).toBe("display");
    expect(commitCode("ＳＡＶＥ")).toBe(true);
    expect(okcodeKind("／ｎＳＥ３８")).toEqual({ kind: "transaction", tcode: "SE38" });
  });
  test("a commit word in fullwidth letters is a write on every surface: refused under off", () => {
    for (const text of ["Ｓａｖｅ", "Ｐｏｓｔ", "Ｒｅｌｅａｓｅ", "Ｄｅｌｅｔｅ", "Ａｐｐｒｏｖｅ", "Ｌöｓｃｈｅｎ", "Cancel Ｉｎｖｏｉｃｅ", "Display ａｎｄ Ｐｏｓｔ"])
      for (const [surface, r] of ratings(text)) {
        expect([text, surface, r.risk]).toEqual([text, surface, "commit"]);
        expect([text, surface, decide(off, press, r).run]).toEqual([text, surface, false]);
      }
  });
  test("a log-off word in fullwidth letters still ends the logon: refused under the defaults", () => {
    for (const [surface, r] of ratings("Ｌｏｇ Ｏｆｆ")) if (surface !== "fiori") expect([surface, r.closes, decide(defaults, press, r).run]).toEqual([surface, true, false]);
  });
  test("a safe word in fullwidth letters is still read as safe (a bare Cancel leaves the screen)", () => {
    for (const [surface, r] of ratings("Ｃａｎｃｅｌ")) if (surface !== "fiori") expect([surface, decide(off, press, r).run]).toEqual([surface, true]);
  });
  test("a blocked transaction written in fullwidth letters is still blocked", () => {
    const block = policyFromEnv({ SAP_BLOCK_TCODES: "SE38" });
    expect(listRefusal(block, normalizeAction({ do: "okcode", value: "／ｎＳＥ３８" }))).toContain("SE38");
  });
  test("DIAG: a toolbar key whose text is folded is still found by the text the agent copies", () => {
    const keys = [
      { vkey: 5, key: "F5", text: "明細（Ｆ５）", tooltip: "", icon: "", enabled: true },
      { vkey: 6, key: "F6", text: "Find…", tooltip: "", icon: "", enabled: true },
    ];
    const d = { ...diag("x"), windows: [{ ...diag("x").windows[0], toolbar: keys } as unknown as DiagWindow] } as DiagScreen;
    for (const [id, vkey] of [["明細（Ｆ５）", 5], ["明細(F5)", 5], ["Find…", 6], ["Find...", 6]] as const) {
      const t = resolveTarget(d, normalizeAction({ do: "press", id }));
      expect([id, t?.kind === "key" ? t.key.vkey : undefined]).toEqual([id, vkey]);
    }
  });
  test("Fiori: a question whose fullwidth mark is folded still asks, also run straight on into more text", () => {
    // NFKC folds "？" to "?" and "⁇" to "??": the question must still be read where the folded mark runs on into
    // Japanese or Chinese text with no space, as these languages write it.
    for (const text of ["伝票を転記しますか？転記後は変更できません。", "要过账凭证吗？过账后无法更改。", "Assign order 4711 to supplier 100⁇", "Assign it⁈ Then it is final."]) {
      const facts: ControlFacts = { type: "sap.m.Button", id: "__mbox-btn-0", text: "OK", buttonType: "Emphasized", dialog: { type: "sap.m.Dialog", title: "", text } };
      const r = fioriAssess({ do: "press", id: "__mbox-btn-0" }, facts, { language: "ja" });
      expect([text, r.risk, r.reason]).toEqual([text, "commit", expect.stringContaining("confirms a question")]);
      expect([text, decide(off, normalizeAction({ do: "press", id: "__mbox-btn-0" }), r).run]).toEqual([text, false]);
    }
  });
});
