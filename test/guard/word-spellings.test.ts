/**
 * Text that shows a word a regex does not read, on every surface: SAP GUI (scripting), Web GUI, DIAG and Fiori.
 * Characters that show nothing split a word, fullwidth letters are other characters to a regex, and an abbreviation
 * stands for its word: a write so written could pass as an unknown or safe text. Each is read as the word it shows.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, listRefusal, policyFromEnv } from "../../src/guard/guard.js";
import type { Assessment } from "../../src/core/types.js";
import { actWord, commitCode, commitWord, okcodeKind, safeWord, visible } from "../../src/guard/words.js";
import type { DiagScreen, DiagWindow } from "../../src/surfaces/diag/decoder/index.js";
import { assessAction as fioriAssess } from "../../src/surfaces/fiori/risk.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control } from "../../src/surfaces/sapgui/facts.js";
import { assessDiag, resolveTarget } from "../../src/surfaces/diag/index.js";
import { assessAction as webAssess } from "../../src/surfaces/webgui/assess.js";
import { screen } from "../surfaces/sapgui/fixtures.js";
import type { ControlFacts } from "../../src/surfaces/fiori/page/types.js";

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

// ---- characters that show nothing ------------------------------------------------------------------------------------

// SAP-10: soft hyphens (U+00AD) and zero-width characters (U+200B-U+200D, U+2060, U+FEFF) in a button's text split a
// commit word for the word tables ("Sa­ve" is no "save" to a regex), so a write could pass as an unknown or safe text.
// They are taken out before any word is matched (guard/words.ts visible), on every surface.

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

// ---- fullwidth and compatibility letters -----------------------------------------------------------------------------

// SAP-10: fullwidth and compatibility letters ("Ｓａｖｅ", the ligature "ﬁ") show as the letters they stand for, but a
// regex reads them as other characters: a commit word written so was no word for the tables, and a write could pass
// as an unknown or safe text. Every text is folded (NFKC) before any word is matched (guard/words.ts visible), on
// every surface.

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

// ---- abbreviations ---------------------------------------------------------------------------------------------------

// SAP-10: an abbreviation stands for its word ("Canc. Billing Doc." cancels a document, "Rel. Order" releases): the
// word tables read SAP's abbreviations, so an abbreviated write is a write on every surface. An abbreviation never
// makes a label safe.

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
