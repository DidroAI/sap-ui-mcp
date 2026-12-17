/**
 * SAP-211 (GitHub #236): {"do":"okcode","value":"UER1"} inside a transaction. SAP runs a code sent without /n as a
 * function code of the screen there; only on SAP Easy Access (and the older start menus) does it start a
 * transaction. So inside a transaction SAP_ALLOW_TCODES does not judge it ("transaction UER1 is not in
 * SAP_ALLOW_TCODES" was the wrong reason); with writes off a code the server cannot classify stays refused, and the
 * answer says it is a function code of the screen. On Easy Access a code alone stays a transaction for the lists.
 * SAP_BLOCK_TCODES still judges a code alone everywhere, and anything with a start (/n, /o, *) or a parameter is
 * judged as a transaction as before.
 *
 * UER1 is Edit > Incompletion log of a sales document (SAPMV45A): sent there, it is judged as that menu entry, in
 * the logon language (SAP-209 decides that entry).
 */
import { describe, expect, test } from "bun:test";
import { type BatchContext, batchRefusal } from "../src/batch-runner.js";
import { normalizeAction } from "../src/core/action.js";
import { decide, listRefusal, policyFromEnv } from "../src/core/guard.js";
import type { Action, Assessment } from "../src/core/types.js";
import type { DiagScreen, DiagWindow } from "../src/diag/index.js";
import type { Control, Screen } from "../src/sapgui/facts.js";
import { assess } from "../src/sapgui/assess.js";
import { assessDiag } from "../src/sapgui-diag/index.js";
import { assessAction as webAssess } from "../src/webgui/assess.js";
import type { MenuEntry } from "../src/webgui/page.js";
import { screen } from "./sapgui/fixtures.js";

const okcode = (value: string): Action => normalizeAction({ do: "okcode", value });

const LOG = { EN: "Incompletion log", DE: "Unvollständigkeitsprotokoll" } as const;
const TITLE = { EN: "Create Quotation: Overview", DE: "Angebot anlegen: Übersicht" } as const;
const SAVE = { EN: "Save (Ctrl+S)", DE: "Sichern (Strg+S)" } as const;
type Lang = keyof typeof LOG;

const webView = (program: string, tcode: string, title: string, save: string) =>
  `TRANSACTION ${tcode}  PROGRAM ${program}  SCREEN 4001  SYSTEM XYZ (800) host\nWINDOW wnd[0]  "${title}"\nwnd[0]/tbar[0]/okcd  command-field\nwnd[0]/tbar[0]/btn[11]  button  ${save}`;
const EASY_WEB = 'TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 101  SYSTEM XYZ (800)\nWINDOW wnd[0]  "SAP Easy Access"\nwnd[0]/tbar[0]/okcd  command-field';
const MENU_SID = "wnd[0]/mbar/menu[1]/menu[12]";
const webMenus = (lang: Lang): MenuEntry[] => [
  { sid: "wnd[0]/mbar/menu[1]", text: lang === "DE" ? "Bearbeiten" : "Edit", key: "" },
  { sid: MENU_SID, text: LOG[lang], key: "CTRL_F8" },
];

const guiScreen = (program: string, tcode: string, lang: Lang): Screen => ({ ...screen("va03"), program, transaction: tcode, language: lang });
const guiMenu = (lang: Lang): Control => ({ id: MENU_SID, type: "GuiMenu", name: "menu[12]", text: LOG[lang], tip: "" }) as Control;

const diag = (program: string, lang: Lang): DiagScreen =>
  ({
    mode: 0,
    step: 1,
    session: { language: lang === "DE" ? "D" : "E", tcode: "VA21" },
    windows: [{ index: 0, modal: false, title: TITLE[lang], program, dynpro: "4001", guiStatus: "", guiStatusProgram: "", size: { rows: 17, cols: 124 }, menus: [], toolbar: [], keys: [], elements: [], tabstrips: [], tables: [], controls: [], containers: [] } as unknown as DiagWindow],
  }) as DiagScreen;

/** An okcode as each surface rates it on a transaction's screen of `program` (VA21's, or a program of no sales document). */
const inTransaction = (value: string, program: string, lang: Lang): [string, Assessment][] => {
  const a = okcode(value);
  return [
    ["webgui", webAssess(a, webView(program, "VA21", TITLE[lang], SAVE[lang]), webMenus(lang), { language: lang })],
    ["sapgui", assess(guiScreen(program, "VA21", lang), a)],
    ["diag", assessDiag(diag(program, lang), a)],
  ];
};
/** An okcode as each surface rates it on SAP Easy Access. */
const onEasyAccess = (value: string): [string, Assessment][] => {
  const a = okcode(value);
  return [
    ["webgui", webAssess(a, EASY_WEB, [], { language: "EN" })],
    ["sapgui", assess(screen("easy"), a)],
    ["diag", assessDiag(diag("SAPLSMTR_NAVIGATION", "EN"), a)],
  ];
};

const allowOn = policyFromEnv({ SAP_ALLOW_TCODES: "VA21", SAP_WRITE: "on" });
const allowOff = policyFromEnv({ SAP_ALLOW_TCODES: "VA21", SAP_WRITE: "off" });
const off = policyFromEnv({ SAP_WRITE: "off" });
const blockOn = policyFromEnv({ SAP_BLOCK_TCODES: "SE38", SAP_WRITE: "on" });

describe("SAP-211: a code alone inside a transaction is a function code of the screen", () => {
  for (const lang of ["EN", "DE"] as const)
    test(`SAP_ALLOW_TCODES does not judge it, writes on (${lang})`, () => {
      for (const v of ["UER1", "ZZ01"])
        for (const [surface, r] of inTransaction(v, "ZPROG", lang)) expect([v, surface, decide(allowOn, okcode(v), r)]).toEqual([v, surface, { run: true }]);
    });

  for (const lang of ["EN", "DE"] as const)
    test(`with writes off a code the server cannot classify stays refused, and the answer says it is a function code (${lang})`, () => {
      for (const policy of [off, allowOff])
        for (const [surface, r] of inTransaction("ZZ01", "ZPROG", lang)) {
          const v = decide(policy, okcode("ZZ01"), r);
          expect([surface, v.run]).toEqual([surface, false]);
          const said = "refused" in v ? v.refused : "";
          expect([surface, said]).toEqual([surface, expect.stringContaining("nothing was sent: okcode ZZ01 is a function code of this screen")]);
          expect([surface, said]).toEqual([surface, expect.not.stringContaining("SAP_ALLOW_TCODES")]);
          expect([surface, said]).toEqual([surface, expect.not.stringContaining("transaction ZZ01")]);
        }
    });

  test("a function code known to only move (BACK) runs with writes off under SAP_ALLOW_TCODES; on Easy Access the list judges it", () => {
    for (const lang of ["EN", "DE"] as const) for (const [surface, r] of inTransaction("BACK", "ZPROG", lang)) expect([lang, surface, decide(allowOff, okcode("BACK"), r)]).toEqual([lang, surface, { run: true }]);
    for (const [surface, r] of onEasyAccess("BACK")) expect([surface, decide(allowOff, okcode("BACK"), r)]).toEqual([surface, { run: false, refused: "transaction BACK is not in SAP_ALLOW_TCODES" }]);
  });

  test("a write next to it is still refused with writes off: a function code that saves, Save", () => {
    for (const lang of ["EN", "DE"] as const)
      for (const v of ["SICH", "SAVE", "=SICH", "/11"])
        for (const [surface, r] of inTransaction(v, "ZPROG", lang)) expect([v, lang, surface, decide(allowOff, okcode(v), r).run]).toEqual([v, lang, surface, false]);
  });

  test("a transaction named with a start, or with a parameter, is judged by the lists as before", () => {
    for (const v of ["/nSE38", "/oSE38", "*SE38", "/n*SE38 RS38M-PROGRAMM=Z", "SE38;X", "SE38 X"])
      for (const [surface, r] of inTransaction(v, "ZPROG", "EN")) {
        expect([v, surface, decide(allowOn, okcode(v), r)]).toEqual([v, surface, { run: false, refused: "transaction SE38 is not in SAP_ALLOW_TCODES" }]);
        expect([v, surface, decide(blockOn, okcode(v), r)]).toEqual([v, surface, { run: false, refused: "transaction SE38 is blocked (SAP_BLOCK_TCODES)" }]);
      }
  });

  test("SAP_BLOCK_TCODES still judges a code alone inside a transaction", () => {
    for (const [surface, r] of inTransaction("SE38", "ZPROG", "EN")) expect([surface, decide(blockOn, okcode("SE38"), r)]).toEqual([surface, { run: false, refused: "transaction SE38 is blocked (SAP_BLOCK_TCODES)" }]);
  });

  test("on SAP Easy Access a code alone is a transaction: the lists judge it", () => {
    for (const v of ["UER1", "SE38"])
      for (const [surface, r] of onEasyAccess(v)) {
        expect([v, surface, decide(allowOn, okcode(v), r)]).toEqual([v, surface, { run: false, refused: `transaction ${v} is not in SAP_ALLOW_TCODES` }]);
        expect([v, surface, decide(allowOff, okcode(v), r)]).toEqual([v, surface, { run: false, refused: `transaction ${v} is not in SAP_ALLOW_TCODES` }]);
      }
    for (const [surface, r] of onEasyAccess("VA21")) expect([surface, decide(allowOn, okcode("VA21"), r)]).toEqual([surface, { run: true }]);
    for (const [surface, r] of onEasyAccess("SE38")) expect([surface, decide(blockOn, okcode("SE38"), r).run]).toEqual([surface, false]);
  });

  test("a surface's word alone does not lift the lists from an action with a start", () => {
    // Even if a surface said so, /nSE38 is a transaction: the guard looks at the action too.
    const r: Assessment = { risk: "navigate", reason: "okcode /nSE38", functionCode: true };
    expect(decide(allowOn, okcode("/nSE38"), r)).toEqual({ run: false, refused: "transaction SE38 is not in SAP_ALLOW_TCODES" });
    expect(decide(allowOn, okcode("SE38;X"), { ...r, reason: "okcode SE38;X" })).toEqual({ run: false, refused: "transaction SE38 is not in SAP_ALLOW_TCODES" });
  });

  test("without a screen (a batch checked before it runs) a code alone meets SAP_BLOCK_TCODES only; its step is judged on its screen", async () => {
    const ctx = (policy: ReturnType<typeof policyFromEnv>) => ({ policy, refusedBefore: async () => {} }) as unknown as BatchContext;
    expect(await batchRefusal(ctx(allowOn), undefined, [{ do: "okcode", value: "UER1" }])).toBeUndefined();
    expect(await batchRefusal(ctx(allowOn), undefined, [{ do: "okcode", value: "/nSE38" }])).toStartWith("Refused: action 1 of 1: transaction SE38 is not in SAP_ALLOW_TCODES");
    expect(await batchRefusal(ctx(allowOn), undefined, [{ do: "okcode", value: "SE38;X" }])).toStartWith("Refused: action 1 of 1: transaction SE38 is not in SAP_ALLOW_TCODES");
    expect(await batchRefusal(ctx(blockOn), undefined, [{ do: "okcode", value: "SE38" }])).toStartWith("Refused: action 1 of 1: transaction SE38 is blocked");
    // listRefusal itself, with no screen, still reads a code alone as a transaction.
    expect(listRefusal(allowOn, okcode("UER1"))).toBe("transaction UER1 is not in SAP_ALLOW_TCODES");
  });
});

describe("SAP-211: UER1 in a sales document is Edit > Incompletion log", () => {
  for (const lang of ["EN", "DE"] as const) {
    test(`Web GUI: judged as the menu entry "${LOG[lang]}", with the lists or without`, () => {
      const view = webView("SAPMV45A", "VA21", TITLE[lang], SAVE[lang]);
      const code = webAssess(okcode("UER1"), view, webMenus(lang), { language: lang });
      const entry = webAssess(normalizeAction({ do: "select", id: MENU_SID }), view, webMenus(lang), { language: lang });
      expect(code.reason).toContain(LOG[lang]);
      expect(code.risk).toBe(entry.risk);
      for (const policy of [off, allowOff, allowOn]) {
        const v = decide(policy, okcode("UER1"), code);
        expect(v.run).toBe(decide(policy, normalizeAction({ do: "select", id: MENU_SID }), entry).run);
        expect("refused" in v ? v.refused : "").not.toContain("SAP_ALLOW_TCODES");
      }
    });

    test(`SAP GUI: judged as the menu entry "${LOG[lang]}"`, () => {
      const s = guiScreen("SAPMV45A", "VA21", lang);
      const code = assess(s, okcode("UER1"));
      const entry = assess(s, normalizeAction({ do: "select", id: MENU_SID }), guiMenu(lang));
      expect(code.reason).toContain(LOG[lang]);
      expect(code.risk).toBe(entry.risk);
      expect(decide(allowOn, okcode("UER1"), code)).toEqual({ run: true });
    });
  }

  test("the same code in another program is not that entry: unknown, refused with writes off", () => {
    for (const [surface, r] of inTransaction("UER1", "ZPROG", "DE")) {
      expect([surface, r.reason]).toEqual([surface, expect.not.stringContaining(LOG.DE)]);
      expect([surface, decide(off, okcode("UER1"), r).run]).toEqual([surface, false]);
    }
  });

  test("on SAP Easy Access UER1 stays a transaction", () => {
    for (const [surface, r] of onEasyAccess("UER1")) expect([surface, decide(allowOff, okcode("UER1"), r)]).toEqual([surface, { run: false, refused: "transaction UER1 is not in SAP_ALLOW_TCODES" }]);
  });
});
