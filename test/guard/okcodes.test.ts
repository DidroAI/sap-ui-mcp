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
import { normalizeAction } from "../../src/core/action.js";
import { decide, leavesTransaction, listRefusal, okcodeKind, policyFromEnv, tcodeOf } from "../../src/core/guard.js";
import type { Action, Assessment } from "../../src/core/types.js";
import { okcodeKind as entryKind } from "../../src/core/words.js";
import type { DiagScreen, DiagWindow } from "../../src/diag/index.js";
import { fioriIntentOfOkcode } from "../../src/fiori/driver.js";
import { assess } from "../../src/sapgui/assess.js";
import { assessDiag } from "../../src/sapgui-diag/index.js";
import { assessAction as webAssess } from "../../src/webgui/assess.js";
import { screen } from "../sapgui/fixtures.js";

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
