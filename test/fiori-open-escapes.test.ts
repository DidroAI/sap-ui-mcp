/**
 * Fiori open: the launchpad decodes the address, so the guard reads it decoded too (G3 trust-boundary audit).
 * - A function code written with %-escapes ("DYNP_OKCOD%45=SICH") is a write, as the plain one is; an address
 *   that does not decode is one whose effect is unknown.
 * - The transaction Shell-startGUI starts (sap-ui2-tcode, decoded) meets SAP_BLOCK_TCODES and SAP_ALLOW_TCODES.
 * Not checked on a live launchpad.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../src/core/action.js";
import { decide, decodeIntent, leavesTransaction, listRefusal, policyFromEnv, startGuiTcodes } from "../src/core/guard.js";
import type { Action, Driver, SessionInfo } from "../src/core/types.js";
import { assessAction } from "../src/fiori/risk.js";
import { parseTest } from "../src/record/format.js";
import { replay } from "../src/record/replay.js";

/** `s` with every character %-escaped, `n` times over ("E" twice: "%2545"). */
function escaped(s: string, n: number): string {
  let t = [...s].map((c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`).join("");
  for (let i = 1; i < n; i++) t = encodeURIComponent(t);
  return t;
}
const open = (app: string): Action => normalizeAction({ do: "open", app });
const rate = (app: string) => assessAction(open(app), undefined);

describe("Fiori open: the address is read decoded", () => {
  test("decodeIntent: + is a space, escapes are undone until nothing changes, at most 4 times", () => {
    expect(decodeIntent("DYNP_OKCOD%45=SICH")).toBe("DYNP_OKCODE=SICH");
    expect(decodeIntent("%2545")).toBe("E");
    expect(decodeIntent("*VA02+VBAK-VBELN=1")).toBe("*VA02 VBAK-VBELN=1");
    expect(decodeIntent(escaped("DYNP_OKCODE=SICH;", 4))).toBe("DYNP_OKCODE=SICH;");
    expect(decodeIntent(escaped("DYNP_OKCODE=SICH;", 5))).toBeUndefined();
    expect(decodeIntent("x=%E0%A4%A")).toBeUndefined();
    expect(decodeIntent("x=100%")).toBeUndefined();
    expect(decodeIntent("#SalesOrder-manage")).toBe("#SalesOrder-manage");
  });

  test("a function code written with escapes is a write, as the plain one is", () => {
    for (const app of [
      "#Shell-startGUI?sap-ui2-tcode=VA02&DYNP_OKCODE=SICH",
      // An escaped name, an escaped "*", an escaped ";DYNP_OKCODE=", escaped twice, "+" for the space.
      "#Shell-startGUI?sap-ui2-tcode=VA02&DYNP_OKCOD%45=SICH",
      "#Shell-startGUI?sap-ui2-tcod%65=%2AVA02%20VBAK-VBELN%3D1%3BDYNP_OKCOD%45%3DSICH",
      "#Shell-startGUI?sap-ui2-tcode=%252AVA02%2520VBAK-VBELN=1",
      "#Shell-startGUI?sap-ui2-tcode=VA02%20VBAK-VBELN=1%3B%44%59%4E%50%5F%4F%4B%43%4F%44%45%3DSICH",
      `#Shell-startGUI?sap-ui2-tcode=VA02&${escaped("DYNP_OKCODE", 2)}=SICH`,
      "#Shell-startGUI?sap-ui2-tcode=VA02&~okcode+=SICH",
    ])
      expect([app, rate(app)]).toEqual([app, { risk: "commit", reason: expect.stringContaining("the address carries a function code") }]);
  });

  test("an address that does not decode is a write whose effect is unknown, and says so", () => {
    for (const app of ["#SalesOrder-display?SalesOrder=%E0%A4%A", `#Shell-startGUI?sap-ui2-tcode=VA02&${escaped("DYNP_OKCODE", 5)}=SICH`])
      expect([app, rate(app)]).toEqual([app, { risk: "commit", reason: expect.stringContaining("does not decode") }]);
  });

  test("plain navigation stays navigation, escaped or not", () => {
    for (const app of ["#Shell-startGUI?sap-ui2-tcode=VA03", "#Shell-startGUI?sap-ui2-tcode=VA03%20", "#SalesOrder-display?SalesOrder=4711&/Items/10", "#Material-display?Material=A%20B"])
      expect([app, rate(app).risk]).toEqual([app, "navigate"]);
  });

  test("with writes off, the escaped function code is refused", () => {
    const off = policyFromEnv({ SAP_WRITE: "off" });
    const a = open("#Shell-startGUI?sap-ui2-tcode=VA02&DYNP_OKCOD%45=SICH");
    expect(decide(off, a, assessAction(a, undefined), false, true)).toMatchObject({ run: false, refused: expect.stringContaining("writes are off") });
  });
});

describe("Shell-startGUI: the transaction it starts meets the transaction lists", () => {
  test("startGuiTcodes: sap-ui2-tcode decoded, without its *, up to a space, ; or &", () => {
    const cases: [string, string[] | undefined][] = [
      ["#Shell-startGUI?sap-ui2-tcode=VA02", ["VA02"]],
      ["#Shell-startGUI?sap-ui2-tcode=*VA02%20VBAK-VBELN=1;DYNP_OKCODE=SICH", ["VA02"]],
      ["#Shell-startGUI?sap-ui2-tcod%65=%2Ase38", ["SE38"]],
      ["#Shell-startGUI?sap-ui2-tcode=VA02+VBAK-VBELN=1", ["VA02"]],
      ["#Shell-startGUI?sap-ui-tech-hint=GUI&sap-ui2-tcode=se16n&x=1", ["SE16N"]],
      ["#Shell-startGUI?sap-ui2-tcode=/nSE38", ["/NSE38", "SE38"]],
      ["#Shell-startGUI?sap-ui2-tcode=/SAPAPO/SDP94", ["/SAPAPO/SDP94"]],
      ["#Shell-startGUI", []],
      ["#Shell-startGUI?sap-ui2-tcode=SE38&x=%E0%A4%A", undefined],
    ];
    for (const [app, want] of cases) expect([app, startGuiTcodes(app)]).toEqual([app, want]);
  });

  const block = policyFromEnv({ SAP_BLOCK_TCODES: "VA02" });
  const nav = { risk: "navigate" as const, reason: "open" };
  test("SAP_BLOCK_TCODES=VA02 refuses Shell-startGUI starting VA02, however it is written", () => {
    for (const app of ["#Shell-startGUI?sap-ui2-tcode=VA02", "#Shell-startGUI?sap-ui2-tcode=*va02%20VBAK-VBELN=1", "#Shell-startGUI?sap-ui2-tcod%65=%56A02", "Shell-startGUI?x=1&sap-ui2-tcode=VA02"])
      expect([app, decide(block, open(app), nav, false, true)]).toEqual([app, { run: false, refused: "transaction VA02 is blocked (SAP_BLOCK_TCODES), and Shell-startGUI would start it" }]);
    // As an okcode in a Fiori tab, too.
    for (const value of ["#Shell-startGUI?sap-ui2-tcode=VA02", "/n#Shell-startGUI?sap-ui2-tcode=VA02", "/nShell-startGUI?sap-ui2-tcode=VA02"])
      expect([value, decide(block, normalizeAction({ do: "okcode", value }), nav).run]).toEqual([value, false]);
    expect(decide(block, open("#Shell-startGUI?sap-ui2-tcode=VA03"), nav, false, true)).toEqual({ run: true });
    expect(leavesTransaction(block, open("#Shell-startGUI?sap-ui2-tcode=VA02"))).toBe(false);
    expect(leavesTransaction(block, open("#Shell-startGUI?sap-ui2-tcode=VA03"))).toBe(true);
  });

  test("SAP_ALLOW_TCODES must name Shell-startGUI and the transaction it starts", () => {
    const allow = policyFromEnv({ SAP_ALLOW_TCODES: "Shell-startGUI,VA03" });
    expect(decide(allow, open("#Shell-startGUI?sap-ui2-tcode=VA03"), nav, false, true)).toEqual({ run: true });
    expect(decide(allow, open("#Shell-startGUI?sap-ui2-tcode=SE38"), nav, false, true)).toEqual({ run: false, refused: "transaction SE38 is not in SAP_ALLOW_TCODES, and Shell-startGUI would start it" });
    expect(decide(policyFromEnv({ SAP_ALLOW_TCODES: "VA03" }), open("#Shell-startGUI?sap-ui2-tcode=VA03"), nav, false, true)).toMatchObject({ run: false, refused: "transaction SHELL-STARTGUI is not in SAP_ALLOW_TCODES" });
  });

  test("an address that does not decode cannot be checked: refused while a list is set", () => {
    const broken = open("#Shell-startGUI?sap-ui2-tcode=SE38&x=%E0%A4%A");
    expect(listRefusal(policyFromEnv({ SAP_BLOCK_TCODES: "SE38" }), broken)).toContain("does not decode");
    expect(listRefusal(policyFromEnv({ SAP_ALLOW_TCODES: "Shell-startGUI,SE38" }), broken)).toContain("does not decode");
    expect(listRefusal(policyFromEnv({}), broken)).toBeUndefined();
  });

  test("other apps keep their own name on the lists", () => {
    expect(listRefusal(block, open("#SalesOrder-manage?x=1"))).toBeUndefined();
    expect(listRefusal(policyFromEnv({ SAP_BLOCK_TCODES: "SalesOrder-manage" }), open("#SalesOrder-manage?x=1"))).toContain("SALESORDER-MANAGE is blocked");
  });
});

describe("a replayed Fiori open with an escaped function code", () => {
  test("is refused with writes off, and the launchpad is sent nothing", async () => {
    const acts: Action[] = [];
    const info: SessionInfo = { id: "fiori:1", surface: "fiori", system: "ABA", client: "800", where: "fake launchpad", transaction: "SHELL-HOME" };
    const driver: Driver = {
      info,
      refresh: async () => ({ ...info }),
      look: async () => "FIORI  Shell-home  system ABA",
      assess: async (a) => assessAction(a, undefined),
      act: async (a) => {
        acts.push(a);
        return `open ${String(a.app)}`;
      },
      screenshot: async () => Buffer.from(""),
      close: async () => {},
    };
    const recording = parseTest(
      JSON.stringify({
        format: "sap-gui-test/1",
        name: "open the order",
        recorded: { at: "2026-11-29T00:00:00Z", surface: "fiori" },
        start: {},
        variables: {},
        steps: [{ action: { do: "open", app: "#Shell-startGUI?sap-ui2-tcod%65=%2AVA02%20VBAK-VBELN%3D1%3BDYNP_OKCOD%45%3DSICH" }, risk: "navigate", note: "open the order" }],
      }),
    );
    const r = await replay(driver, policyFromEnv({ SAP_WRITE: "off" }), recording);
    expect(r.steps[0]).toMatchObject({ outcome: "fail", phase: "refused" });
    expect(r.steps[0]?.failures[0]).toContain("the address carries a function code");
    expect(acts).toEqual([]);
  });
});
