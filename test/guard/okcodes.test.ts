/**
 * The command field read as SAP reads it, the same way by the guard and the surfaces (outside review of v0.6.1):
 * - S10: what follows "/nex", "/nend" or "/i" does not make them something else: "/nex x", "/n ex x", "/i 1"
 *   end the logon or a session on every surface, and are refused under the defaults (SAP_ALLOW_LOGOFF=off).
 * - S3: the lists judge a transaction up to the first character no transaction has ("/nSE38;x"), and the
 *   transaction Shell-startGUI starts whatever follows the app's name ("/nShell-startGUI~1?sap-ui2-tcode=SE38").
 * - SAP's start with parameters ("*SE38 RS38M-PROGRAMM=Z;DYNP_OKCODE=STRT") and stacked starts ("/n*SE38",
 *   "/o*SE38") meet the lists; with writes off they stay refused as before.
 */
import { describe, expect, test } from "bun:test";
import { type BatchContext, batchRefusal } from "../../src/mcp/batch-runner.js";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, leavesTransaction, listRefusal, okcodeKind, policyFromEnv, tcodeOf } from "../../src/guard/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { okcodeKind as entryKind } from "../../src/guard/words.js";
import type { DiagScreen, DiagWindow } from "../../src/surfaces/diag/decoder/index.js";
import { assess } from "../../src/surfaces/sapgui/assess.js";
import type { Control, Screen } from "../../src/surfaces/sapgui/facts.js";
import { assessDiag } from "../../src/surfaces/diag/index.js";
import { assessAction as webAssess } from "../../src/surfaces/webgui/assess.js";
import { btn, com, REFUSED, RUNS, web, webRated, win } from "../helpers/guard-screens.js";
import { screen } from "../surfaces/sapgui/fixtures.js";
import { fioriIntentOfOkcode } from "../../src/surfaces/fiori/open.js";
import type { MenuEntry } from "../../src/surfaces/webgui/page/menus.js";

const WEB = 'TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host\nWINDOW wnd[0]  "Change Synthetic Order: Overview"\nwnd[0]/tbar[0]/okcd  command-field';
const EASY_WEB = 'TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 101  SYSTEM XYZ (100)\nWINDOW wnd[0]  "SAP Easy Access"';
const diag = (program: string): DiagScreen =>
  ({ mode: 0, step: 1, session: { language: "E", tcode: "VA02" }, windows: [{ index: 0, modal: false, title: "Change Sales Order", program, dynpro: "4001", guiStatus: "", guiStatusProgram: "", size: { rows: 17, cols: 124 }, menus: [], toolbar: [], keys: [], elements: [], tabstrips: [], tables: [], controls: [], containers: [] } as unknown as DiagWindow] }) as DiagScreen;

const okcode = (value: string): Action => normalizeAction({ do: "okcode", value });
/** What each surface rates an okcode, on a transaction's screen and on SAP Easy Access. */
const ratings = (value: string): Assessment[] => {
  const a = okcode(value);
  return [
    assess(screen("va03"), a),
    assess(screen("easy"), a),
    webAssess(a, WEB, [], { language: "EN" }),
    webAssess(a, EASY_WEB, [], { language: "EN" }),
    assessDiag(diag("SAPMV45A"), a),
    assessDiag(diag("SAPLSMTR_NAVIGATION"), a),
  ];
};

const defaults = policyFromEnv({});
const off = policyFromEnv({ SAP_WRITE: "off" });
const block = policyFromEnv({ SAP_BLOCK_TCODES: "SE38" });
const allow = policyFromEnv({ SAP_ALLOW_TCODES: "VA03" });

describe("S10: the first word decides whether an okcode closes sessions", () => {
  // "/nende" and the function code "%ex" ask whether to log off (round 2 of the review, CW3).
  const closing = ["/nex x", "/nend x", "/n ex x", "/nEND;x", "/nex.", "/oex", "*ex", "/n/nex", "/i 1", "/i1 x", "/ix", "/n/i", "/IWFND/MAINT_SERVICE", "/nENDE", "/n ende x", "%EX", "/n%EX", "%ex x"];

  test("every surface says it closes sessions", () => {
    for (const v of closing) for (const r of ratings(v)) expect([v, r.closes]).toEqual([v, true]);
  });

  test("refused under the defaults and with writes off; SAP_ALLOW_LOGOFF=on lets it run, as /nex", () => {
    const logoff = policyFromEnv({ SAP_ALLOW_LOGOFF: "on" });
    for (const v of closing)
      for (const r of ratings(v)) {
        expect([v, decide(defaults, okcode(v), r)]).toEqual([v, { run: false, refused: expect.stringContaining("ends SAP sessions or the logon") }]);
        expect([v, decide(off, okcode(v), r).run]).toEqual([v, false]);
        expect([v, decide(logoff, okcode(v), r).run]).toEqual([v, true]);
      }
  });

  test("the guard and the surfaces read it alike", () => {
    for (const v of closing.filter((v) => v !== "/IWFND/MAINT_SERVICE")) {
      expect([v, okcodeKind(v)]).toEqual([v, { kind: "close" }]);
      expect([v, tcodeOf(okcode(v))]).toEqual([v, undefined]);
      expect(leavesTransaction(allow, okcode(v))).toBe(true);
    }
  });

  test("a transaction that starts with EX, END or a namespace that starts with I is no close", () => {
    for (const [v, t] of [
      ["/nexit", "EXIT"],
      ["/nENDER", "ENDER"],
      ["/n ex_1", "EX_1"],
      ["/n/IWFND/MAINT_SERVICE", "/IWFND/MAINT_SERVICE"],
    ] as const) {
      expect([v, entryKind(v)]).toEqual([v, { kind: "transaction", tcode: t }]);
      expect([v, okcodeKind(v)]).toEqual([v, { kind: "transaction", tcode: t }]);
      for (const r of ratings(v)) expect([v, r.risk, r.closes]).toEqual([v, "navigate", undefined]);
    }
  });

  test("a namespace written without /n: the lists judge it, and the refusal says to write /n", () => {
    const v = "/IWFND/MAINT_SERVICE";
    const [r] = ratings(v);
    expect(decide(defaults, okcode(v), r as Assessment)).toMatchObject({ run: false, refused: expect.stringContaining('To open transaction /IWFND/MAINT_SERVICE, write /n before it: {"do":"okcode","value":"/n/IWFND/MAINT_SERVICE"}') });
    expect(listRefusal(allow, okcode(v))).toBe("transaction /IWFND/MAINT_SERVICE is not in SAP_ALLOW_TCODES");
    expect(listRefusal(policyFromEnv({ SAP_BLOCK_TCODES: "/IWFND/MAINT_SERVICE" }), okcode(v))).toContain("is blocked");
  });
});

describe("S3: the lists judge the transaction an okcode opens, whatever follows it", () => {
  const se38 = [
    // Separators no transaction has.
    "/nSE38;foo",
    "/nSE38~1",
    "/nSE38,x",
    "/nSE38+x",
    "SE38;X",
    "SE38 X",
    // SAP's start with parameters, and starts stacked as SAP takes them.
    "*SE38 RS38M-PROGRAMM=Z;DYNP_OKCODE=STRT",
    "* se38",
    "/n*SE38",
    "/n*SE38 RS38M-PROGRAMM=Z;DYNP_OKCODE=STRT",
    "/o*SE38 RS38M-PROGRAMM=Z",
    "/*SE38;DYNP_OKCODE=SICH",
    "/n /oSE38",
    "/n/nSE38",
  ];

  test("read as SE38", () => {
    for (const v of se38) expect([v, tcodeOf(okcode(v))]).toEqual([v, "SE38"]);
  });

  test("SAP_BLOCK_TCODES and SAP_ALLOW_TCODES refuse it on every surface, writes on", () => {
    for (const v of se38)
      for (const r of ratings(v)) {
        expect([v, decide(block, okcode(v), r)]).toEqual([v, { run: false, refused: "transaction SE38 is blocked (SAP_BLOCK_TCODES)" }]);
        expect([v, decide(allow, okcode(v), r)]).toEqual([v, { run: false, refused: "transaction SE38 is not in SAP_ALLOW_TCODES" }]);
      }
  });

  test("with writes off, a start with parameters is still refused as an action that may write", () => {
    for (const v of ["*SE38 RS38M-PROGRAMM=Z;DYNP_OKCODE=STRT", "/n*SE38 RS38M-PROGRAMM=Z;DYNP_OKCODE=STRT", "/o*SE38 RS38M-PROGRAMM=Z", "/*SE38;DYNP_OKCODE=SICH", "/nSE38;foo", "/n*SE38"])
      for (const r of ratings(v)) {
        expect([v, r.risk]).toEqual([v, "commit"]);
        expect([v, decide(off, okcode(v), r).run]).toEqual([v, false]);
      }
  });

  test("a transaction the lists allow opens, written either way", () => {
    const nav = { risk: "navigate" as const, reason: "" };
    for (const v of ["/nVA03", "/nVA03;x", "*VA03 VBAK-VBELN=1", "/n*VA03", "/n/nVA03"]) expect([v, decide(allow, okcode(v), nav)]).toEqual([v, { run: true }]);
    // A code that only moves is no transaction ("P+" is not "P"), and runs under an allow list.
    for (const v of ["P+", "P--", "&ETA", "=ENTR"]) expect([v, decide(allow, okcode(v), nav)]).toEqual([v, { run: true }]);
  });

  test("Shell-startGUI with a ~ or / after its name starts the transaction it names: the lists judge that one", () => {
    const nav = { risk: "navigate" as const, reason: "" };
    const values = ["/nShell-startGUI~1?sap-ui2-tcode=SE38", "/n#Shell-startGUI~1?sap-ui2-tcode=SE38", "#Shell-startGUI~x?sap-ui2-tcode=se38", "/nShell-startGUI/x?sap-ui2-tcode=SE38", "/nShell-startGUI~1?sap-ui2-tcode=*SE38%20RS38M-PROGRAMM=Z"];
    for (const v of values) {
      expect([v, tcodeOf(okcode(v))]).toEqual([v, "SHELL-STARTGUI"]);
      expect([v, decide(block, okcode(v), nav)]).toEqual([v, { run: false, refused: "transaction SE38 is blocked (SAP_BLOCK_TCODES), and Shell-startGUI would start it" }]);
      // The app a Fiori tab opens for it is refused too.
      const app = fioriIntentOfOkcode(v);
      if (app) expect([v, decide(block, { do: "open", app }, nav, false, true).run]).toEqual([v, false]);
    }
    expect(fioriIntentOfOkcode("/nShell-startGUI~1?sap-ui2-tcode=SE38")).toBe("#Shell-startGUI~1?sap-ui2-tcode=SE38");
    const both = policyFromEnv({ SAP_ALLOW_TCODES: "Shell-startGUI,VA03" });
    expect(decide(both, okcode("/nShell-startGUI~1?sap-ui2-tcode=VA03"), nav)).toEqual({ run: true });
    expect(decide(both, okcode("/nShell-startGUI~1?sap-ui2-tcode=SE38"), nav)).toEqual({ run: false, refused: "transaction SE38 is not in SAP_ALLOW_TCODES, and Shell-startGUI would start it" });
    expect(leavesTransaction(block, okcode("/nShell-startGUI~1?sap-ui2-tcode=SE38"))).toBe(false);
  });
});

describe("an okcode's command sent as \"key\" or \"id\" (taken as \"value\", bench 2026-12-09) is judged as the same okcode", () => {
  test("the lists and writes off refuse it as they refuse the okcode with value", () => {
    for (const v of ["/nSE38", "/n*SE38 RS38M-PROGRAMM=Z", "/nex", "/i1"])
      for (const sent of [{ key: v }, { id: v }, { id: "", key: v }]) {
        const a = normalizeAction({ do: "okcode", ...sent });
        expect([v, a.value]).toEqual([v, v]);
        for (const r of ratings(v)) {
          expect([v, sent, decide(block, a, r)]).toEqual([v, sent, decide(block, okcode(v), r)]);
          expect([v, sent, decide(off, a, r)]).toEqual([v, sent, decide(off, okcode(v), r)]);
          expect([v, sent, decide(defaults, a, r)]).toEqual([v, sent, decide(defaults, okcode(v), r)]);
        }
        expect(listRefusal(block, a)).toEqual(listRefusal(block, okcode(v)));
      }
  });
});

describe('"select" with a value on a dropdown is "combo" (bench 2026-12-09): judged as a combo, on Web GUI and SAP GUI', () => {
  const VIEW = `${WEB}\nwnd[0]/usr/cmbVBAK-AUGRU  dropdown  Order Reason = ""  (edit)  (31 options)`;
  test("the same verdict as the combo it stands for, writes off and on", () => {
    const sel = normalizeAction({ do: "select", id: "cmbVBAK-AUGRU", value: "102" });
    const combo = normalizeAction({ do: "combo", id: "cmbVBAK-AUGRU", value: "102" });
    expect(sel).toEqual(combo);
    const r = webAssess(sel, VIEW, [], { language: "EN" });
    expect(r.risk).toBe(webAssess(combo, VIEW, [], { language: "EN" }).risk);
    expect(r.risk).not.toBe("commit");
    expect(decide(off, sel, r)).toEqual(decide(off, combo, webAssess(combo, VIEW, [], { language: "EN" })));
  });
});

// ---- a code alone inside a transaction is a function code of the screen (SAP-211) ------------------------------------

// SAP-211 (GitHub #236): {"do":"okcode","value":"UER1"} inside a transaction. SAP runs a code sent without /n as a
// function code of the screen there; only on SAP Easy Access (and the older start menus) does it start a transaction.
// So inside a transaction SAP_ALLOW_TCODES does not judge it ("transaction UER1 is not in SAP_ALLOW_TCODES" was the
// wrong reason); with writes off a code the server cannot classify stays refused, and the answer says it is a function
// code of the screen. On Easy Access a code alone stays a transaction for the lists. SAP_BLOCK_TCODES still judges a
// code alone everywhere, and anything with a start (/n, /o, *) or a parameter is judged as a transaction as before.
//
// What UER1 is in a sales document is no longer assumed (GitHub #236: it is the tab "Sales" of VA21's overview, not its
// incompletion log): the Web GUI tests of #236 in test/surfaces/webgui.

describe("SAP-211: a code alone inside a transaction is a function code of the screen", () => {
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
  const blockOn = policyFromEnv({ SAP_BLOCK_TCODES: "SE38", SAP_WRITE: "on" });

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

// ---- a transaction code with a slash (field test of 2026-12-15) ------------------------------------------------------

// Field test of 2026-12-15 (SAP-134): a transaction code with a slash ("/nV/08", "/oV/LD", "V/08" on SAP Easy Access)
// is a transaction; the lists take it. Still refused: a command after a slash ("/nVA02/h"), a transaction with
// parameters, a namespace without its first slash ("SAPAPO/SDP94": the lists refuse it at startup). The refusal of an
// okcode the server cannot classify says nothing was sent, not that a document stays locked.

describe("A transaction code with a slash (V/08, V/10) is a transaction", () => {
  // An entry as guard/words.ts reads it: the guard's okcodeKind (above) has no "unknown".
  const okcodeKind = entryKind;
  const OVKK_WEB = [
    "TRANSACTION OVKK  PROGRAM SAPL080Z  SCREEN 100  SYSTEM ABA (800) host",
    'WINDOW wnd[0]  "Change View "Pricing Procedures: Determination in Sales Docs.": Overview"',
    "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[1]/btn[5]  button  New Entries (F5)",
  ];
  const MENU_WEB = ["TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 101  SYSTEM ABA (800) host", 'WINDOW wnd[0]  "SAP Easy Access"', "wnd[0]/tbar[0]/btn[3]  button  Back (F3)"];
  const screenOf = (transaction: string, program: string, title: string, controls: Control[]): Screen => ({ transaction, program, screen: "100", language: "EN", activeWindow: "wnd[0]", windows: [win("wnd[0]", title, controls)] });
  const OVKK_COM = screenOf("OVKK", "SAPL080Z", 'Change View "Pricing Procedures": Overview', [btn("wnd[0]/tbar[0]/btn[11]", "", "Save   (Ctrl+S)"), btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")]);
  const MENU_COM = screenOf("SMEN", "SAPLSMTR_NAVIGATION", "SAP Easy Access", [btn("wnd[0]/tbar[0]/btn[3]", "", "Back   (F3)")]);

  test("read as one: /nV/08, /oV/LD, /*V/08; a command after a slash or parameters are not", () => {
    expect(okcodeKind("/nV/08")).toEqual({ kind: "transaction", tcode: "V/08" });
    expect(okcodeKind("/oV/LD")).toEqual({ kind: "transaction", tcode: "V/LD" });
    expect(okcodeKind("/*V/08")).toEqual({ kind: "transaction", tcode: "V/08" });
    for (const v of ["/nV/08 X=1", "/nV/08/x", "/nV/h", "/nV/hs", "/nV/i3", "/nV/08;x"]) expect([v, okcodeKind(v).kind]).toEqual([v, "unknown"]);
  });
  test("Web GUI and SAP GUI: /nV/08 and /nV/10 run from a view in change mode, and V/08 alone on SAP Easy Access", () => {
    for (const value of ["/nV/08", "/nV/10", "/oV/LD"]) {
      expect([value, ...web(OVKK_WEB, { do: "okcode", value })]).toEqual([value, ...RUNS]);
      expect([value, ...com(OVKK_COM, { do: "okcode", value })]).toEqual([value, ...RUNS]);
    }
    expect(web(MENU_WEB, { do: "okcode", value: "V/08" })).toEqual(RUNS);
    expect(com(MENU_COM, { do: "okcode", value: "V/08" })).toEqual(RUNS);
  });
  test("still refused: V/08 alone where it is a function code, parameters, a command after the slash", () => {
    for (const value of ["V/08", "/nV/08 X=1", "/nV/h", "VA02/h"]) {
      expect([value, ...web(OVKK_WEB, { do: "okcode", value })]).toEqual([value, ...REFUSED]);
      expect([value, ...com(OVKK_COM, { do: "okcode", value })]).toEqual([value, ...REFUSED]);
    }
    expect(web(MENU_WEB, { do: "okcode", value: "VA02/h" })).toEqual(REFUSED);
  });
  test("the lists take it: SAP_BLOCK_TCODES=V/08 is a valid entry and blocks it; an allow list without it refuses it", () => {
    const blocked = policyFromEnv({ SAP_WRITE: "on", SAP_BLOCK_TCODES: "V/08" });
    const a = normalizeAction({ do: "okcode", value: "/nV/08" });
    const r = webRated(OVKK_WEB, { do: "okcode", value: "/nV/08" });
    const v = decide(blocked, a, r);
    expect(v.run ? "" : v.refused).toContain("transaction V/08 is blocked");
    const allowed = decide(policyFromEnv({ SAP_WRITE: "on", SAP_ALLOW_TCODES: "VA03" }), a, r);
    expect(allowed.run ? "" : allowed.refused).toContain("transaction V/08 is not in SAP_ALLOW_TCODES");
    expect(decide(policyFromEnv({ SAP_WRITE: "on", SAP_ALLOW_TCODES: "V/08" }), a, r).run).toBe(true);
  });
  test("a namespace without its first slash is no transaction: the lists refuse it at startup, the okcode is not read as one", () => {
    for (const entry of ["SAPAPO/SDP94", "ZABC/X1"])
      for (const name of ["SAP_BLOCK_TCODES", "SAP_ALLOW_TCODES"])
        expect(() => policyFromEnv({ SAP_WRITE: "on", [name]: entry })).toThrow(/is not a transaction code \(VA03, V\/08, \/SAPAPO\/SDP94; a namespace starts with \/\)/);
    for (const entry of ["V/08", "VL/1", "/SAPAPO/SDP94"]) expect(policyFromEnv({ SAP_WRITE: "on", SAP_BLOCK_TCODES: entry }).blockTcodes).toEqual([entry]);
    expect(okcodeKind("/nSAPAPO/SDP94").kind).toBe("unknown");
    expect(okcodeKind("/n/SAPAPO/SDP94")).toEqual({ kind: "transaction", tcode: "/SAPAPO/SDP94" });
    const blocked = policyFromEnv({ SAP_WRITE: "on", SAP_BLOCK_TCODES: "/SAPAPO/SDP94" });
    const a = normalizeAction({ do: "okcode", value: "/n/SAPAPO/SDP94" });
    const v = decide(blocked, a, webRated(MENU_WEB, { do: "okcode", value: "/n/SAPAPO/SDP94" }));
    expect(v.run ? "" : v.refused).toContain("transaction /SAPAPO/SDP94 is blocked");
  });
  test("an okcode the server cannot classify: nothing was sent, no lock and no hand-over, also on a view in change mode", () => {
    for (const value of ["/nV/08 X=1", "=ZZFOO"]) {
      const a = normalizeAction({ do: "okcode", value });
      for (const visible of [undefined, "tab", "window"] as const)
        for (const again of [false, true]) {
          const v = decide(off, a, webRated(OVKK_WEB, { do: "okcode", value }), again, false, visible);
          const text = v.run ? "" : v.refused;
          expect(text).toStartWith("nothing was sent:");
          expect(text).toContain("cannot classify");
          expect(text).not.toContain("locked");
          expect(text).not.toContain("releases the lock");
          expect(text).not.toContain("Stay on");
          const c = decide(off, a, assess(OVKK_COM, a, undefined), again, false, visible);
          expect(c.run ? "" : c.refused).toStartWith("nothing was sent:");
        }
    }
  });
  test("an okcode that saves is still a write, and its refusal still names the lock", () => {
    const a = normalizeAction({ do: "okcode", value: "=SAVE" });
    const v = decide(off, a, webRated(OVKK_WEB, { do: "okcode", value: "=SAVE" }), false, false, "tab");
    expect(v.run).toBe(false);
    expect(v.run ? "" : v.refused).toContain("stays locked");
  });
});
