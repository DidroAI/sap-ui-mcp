/**
 * Fiori open: the launchpad decodes the address, so the guard reads it decoded too (G3 trust-boundary audit).
 * - A function code written with %-escapes ("DYNP_OKCOD%45=SICH") is a write, as the plain one is; an address
 *   that does not decode is one whose effect is unknown.
 * - The transaction Shell-startGUI starts (sap-ui2-tcode, decoded) meets SAP_BLOCK_TCODES and SAP_ALLOW_TCODES.
 * Not checked on a live launchpad.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, decodeIntent, leavesTransaction, listRefusal, policyFromEnv, startGuiTcodes, startWdaApps } from "../../src/core/guard.js";
import type { Action, Driver, SessionInfo } from "../../src/core/types.js";
import { assessAction } from "../../src/fiori/risk.js";
import { parseTest } from "../../src/record/format.js";
import { replay } from "../../src/record/replay.js";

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

  test("decodeIntent: an escaped literal % (%25) is a %, and decoding stops there", () => {
    expect(decodeIntent("#Product-search?q=100%25")).toBe("#Product-search?q=100%");
    expect(decodeIntent("Note=50%25%20off")).toBe("Note=50% off");
    expect(decodeIntent("Material=AB%25CD")).toBe("Material=AB%CD");
    // An escape a later round finds is undone; one that is no UTF-8 stays as written, its ASCII escapes undone.
    expect(decodeIntent("q=100%25&DYNP_OKCOD%2545=SICH")).toBe("q=100%&DYNP_OKCODE=SICH");
    expect(decodeIntent("x=%25E0%2545")).toBe("x=%E0E");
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
      // A literal "%" (%25) next to it ends no round early.
      "#Shell-startGUI?sap-ui2-tcode=VA02&DYNP_OKCOD%2545=SICH&x=100%25",
      // In a middle round only: the last one makes "&" of %26, which cuts the "*" off sap-ui2-tcode.
      "#Shell-startGUI?sap-ui2-tcode=%252526%252A",
    ])
      expect([app, rate(app)]).toEqual([app, { risk: "commit", reason: expect.stringContaining("the address carries a function code") }]);
  });

  test("an address that does not decode is a write whose effect is unknown, and says what to write instead", () => {
    for (const app of ["#SalesOrder-display?SalesOrder=%E0%A4%A", "#Product-search?q=100%", `#Shell-startGUI?sap-ui2-tcode=VA02&${escaped("DYNP_OKCODE", 5)}=SICH`]) {
      expect([app, rate(app)]).toEqual([app, { risk: "commit", reason: expect.stringContaining('does not decode (write a literal "%" as %25, and escape the address once)') }]);
      // With writes off: refused as an action the server cannot judge, not as a write to give up on.
      expect([app, decide(policyFromEnv({ SAP_WRITE: "off" }), open(app), rate(app), false, true)]).toEqual([app, { run: false, refused: expect.stringMatching(/^nothing was sent: /) }]);
    }
  });

  test("plain navigation stays navigation, escaped or not", () => {
    for (const app of [
      "#Shell-startGUI?sap-ui2-tcode=VA03",
      "#Shell-startGUI?sap-ui2-tcode=VA03%20",
      "#SalesOrder-display?SalesOrder=4711&/Items/10",
      "#Material-display?Material=A%20B",
      // A literal "%", escaped as it should be.
      "#Product-search?q=100%25",
      "#SalesOrder-manage?Note=50%25%20off",
      "#Material-display?Material=AB%25CD",
      "#Shell-startGUI?sap-ui2-tcode=VA03&x=100%25",
    ])
      expect([app, rate(app).risk]).toEqual([app, "navigate"]);
    const off = policyFromEnv({ SAP_WRITE: "off" });
    expect(decide(off, open("#Product-search?q=100%25"), rate("#Product-search?q=100%25"), false, true)).toEqual({ run: true });
    expect(decide(policyFromEnv({ SAP_BLOCK_TCODES: "SE38" }), open("#Shell-startGUI?sap-ui2-tcode=VA03&x=100%25"), rate("#Shell-startGUI?sap-ui2-tcode=VA03&x=100%25"), false, true)).toEqual({ run: true });
  });

  test("with writes off, the escaped function code is refused", () => {
    const off = policyFromEnv({ SAP_WRITE: "off" });
    const a = open("#Shell-startGUI?sap-ui2-tcode=VA02&DYNP_OKCOD%45=SICH");
    expect(decide(off, a, assessAction(a, undefined), false, true)).toMatchObject({ run: false, refused: expect.stringContaining("writes are off") });
  });
});

describe("Shell-startGUI: the transaction it starts meets the transaction lists", () => {
  test("startGuiTcodes: sap-ui2-tcode decoded and read as an okcode: without its *, /n or /o and the spaces after it, up to a space, ; or &", () => {
    const cases: [string, string[] | undefined][] = [
      ["#Shell-startGUI?sap-ui2-tcode=VA02", ["VA02"]],
      ["#Shell-startGUI?sap-ui2-tcode=*VA02%20VBAK-VBELN=1;DYNP_OKCODE=SICH", ["VA02"]],
      ["#Shell-startGUI?sap-ui2-tcod%65=%2Ase38", ["SE38"]],
      ["#Shell-startGUI?sap-ui2-tcode=VA02+VBAK-VBELN=1", ["VA02"]],
      ["#Shell-startGUI?sap-ui-tech-hint=GUI&sap-ui2-tcode=se16n&x=1", ["SE16N"]],
      ["#Shell-startGUI?sap-ui2-tcode=/nSE38", ["SE38"]],
      ["#Shell-startGUI?sap-ui2-tcode=/OSE38", ["SE38"]],
      ["#Shell-startGUI?sap-ui2-tcode=/*SE38", ["SE38"]],
      // The space after "*", "/n" or "/o", however it is written.
      ["#Shell-startGUI?sap-ui2-tcode=*%20SE38", ["SE38"]],
      ["#Shell-startGUI?sap-ui2-tcode=*+SE38", ["SE38"]],
      ["#Shell-startGUI?sap-ui2-tcode=/n%20SE38", ["SE38"]],
      ["#Shell-startGUI?sap-ui2-tcode=/N+se38;x", ["SE38"]],
      ["#Shell-startGUI?sap-ui2-tcode=/SAPAPO/SDP94", ["/SAPAPO/SDP94"]],
      ["#Shell-startGUI?sap-ui2-tcode=/n/SAPAPO/SDP94", ["/SAPAPO/SDP94"]],
      // A namespace that starts with O or N is not "/o" or "/n".
      ["#Shell-startGUI?sap-ui2-tcode=/OPT/VIM_WP", ["/OPT/VIM_WP"]],
      ["#Shell-startGUI?sap-ui2-tcode=/n%20/OPT/VIM_WP", ["/OPT/VIM_WP"]],
      ["#Shell-startGUI", []],
      ["#Shell-startGUI?sap-ui2-tcode=/n", []],
      ["#Shell-startGUI?sap-ui2-tcode=SE38&x=%E0%A4%A", undefined],
    ];
    for (const [app, want] of cases) expect([app, startGuiTcodes(app)]).toEqual([app, want]);
  });

  const block = policyFromEnv({ SAP_BLOCK_TCODES: "VA02" });
  const nav = { risk: "navigate" as const, reason: "open" };
  test("SAP_BLOCK_TCODES=VA02 refuses Shell-startGUI starting VA02, however it is written", () => {
    for (const app of [
      "#Shell-startGUI?sap-ui2-tcode=VA02",
      "#Shell-startGUI?sap-ui2-tcode=*va02%20VBAK-VBELN=1",
      "#Shell-startGUI?sap-ui2-tcod%65=%56A02",
      "Shell-startGUI?x=1&sap-ui2-tcode=VA02",
      "#Shell-startGUI?sap-ui2-tcode=*%20VA02",
      "#Shell-startGUI?sap-ui2-tcode=*+VA02",
      "#Shell-startGUI?sap-ui2-tcode=/n%20VA02",
      "#Shell-startGUI?sap-ui2-tcode=/oVA02",
    ])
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
    // The transaction is judged, not the "/n" or "*" before it: the list can name it.
    for (const app of ["#Shell-startGUI?sap-ui2-tcode=/nVA03", "#Shell-startGUI?sap-ui2-tcode=/n%20VA03", "#Shell-startGUI?sap-ui2-tcode=*+VA03"]) expect([app, decide(allow, open(app), nav, false, true)]).toEqual([app, { run: true }]);
    for (const app of ["#Shell-startGUI?sap-ui2-tcode=*%20SE38", "#Shell-startGUI?sap-ui2-tcode=*+SE38", "#Shell-startGUI?sap-ui2-tcode=/n%20SE38"])
      expect([app, decide(allow, open(app), nav, false, true)]).toEqual([app, { run: false, refused: "transaction SE38 is not in SAP_ALLOW_TCODES, and Shell-startGUI would start it" }]);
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

describe("Shell-startWDA: the Web Dynpro application it starts meets the lists before the launchpad opens it", () => {
  const nav = { risk: "navigate" as const, reason: "open" };
  const block = policyFromEnv({ SAP_BLOCK_TCODES: "/ZTEST/ORDER" });
  const allow = policyFromEnv({ SAP_ALLOW_TCODES: "Shell-startWDA,/ZTEST/DISPLAY" });

  test("startWdaApps: sap-ui2-wd-app-id decoded, as the lists spell it", () => {
    expect(startWdaApps("#Shell-startWDA?sap-ui2-wd-app-id=/ztest/order")).toEqual(["/ZTEST/ORDER"]);
    expect(startWdaApps("#Shell-startWDA?x=1&sap-ui2-wd-app-id=%2FZTEST%2FORDER")).toEqual(["/ZTEST/ORDER"]);
    expect(startWdaApps("#Shell-startWDA?sap-ui2-wd-app-i%64=%252FZTEST%252FORDER")).toEqual(["/ZTEST/ORDER"]);
    expect(startWdaApps("#Shell-startWDA?sap-ui2-wd-app-id=%ZZ")).toBeUndefined();
    expect(startWdaApps("#Shell-startWDA?sap-ui2-wd-app-id=%2Fztest%2Forder%2F")).toEqual(["/ZTEST/ORDER"]);
    expect(startWdaApps("#Shell-startWDA?sap-ui2-wd-app-id=ztest/order;x")).toEqual(["/ZTEST/ORDER"]);
    expect(startWdaApps("#Shell-startWDA?sap-ui2-wd-app-id=order")).toEqual(["ORDER"]);
    for (const odd of ["/ORDER", "/ZTEST/ORDER/MORE", "/ZTEST/ORD-ER", "/ZTEST/ORDER%2Fx", "/ZTEST//ORDER"]) expect([odd, startWdaApps(`#Shell-startWDA?sap-ui2-wd-app-id=${odd}`)]).toEqual([odd, undefined]);
  });

  test("a blocked application is refused, written plain or escaped, by open or okcode", () => {
    const ids = ["/ZTEST/ORDER", "%2Fztest%2Forder", "/ZTEST/ORDER/", "%2FZTEST%2FORDER%2F", "/ZTEST/ORDER;x", "/ZTEST/ORDER;a=1", "/ZTEST/ORDER?x", "/ZTEST/ORDER?x=1", "/ZTEST/ORDER%3Fx%3D1", "ZTEST/ORDER", " /ztest/order "];
    for (const app of [...ids.map((id) => `#Shell-startWDA?sap-ui2-wd-app-id=${id}`), "Shell-startWDA?sap-client=800&sap-ui2-wd-app-id=/ZTEST/ORDER"]) {
      expect([app, listRefusal(block, open(app))]).toEqual([app, "transaction /ZTEST/ORDER is blocked (SAP_BLOCK_TCODES), and Shell-startWDA would start it"]);
      expect([app, decide(block, open(app), nav, false, true).run]).toEqual([app, false]);
      expect([app, leavesTransaction(block, open(app))]).toEqual([app, false]);
    }
    const value = "/n#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER";
    expect(listRefusal(block, normalizeAction({ do: "okcode", value }))).toContain("Shell-startWDA would start it");
    expect(listRefusal(block, open("#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/DISPLAY"))).toBeUndefined();
  });

  test("SAP_ALLOW_TCODES must name Shell-startWDA and the application it starts", () => {
    expect(listRefusal(allow, open("#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/DISPLAY"))).toBeUndefined();
    expect(listRefusal(allow, open("#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER"))).toBe("transaction /ZTEST/ORDER is not in SAP_ALLOW_TCODES, and Shell-startWDA would start it");
  });

  test("an address that does not decode is refused while a list is set", () => {
    const broken = open("#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER&x=%E0%A4%A");
    expect(listRefusal(block, broken)).toContain("Shell-startWDA address does not decode");
    expect(listRefusal(allow, broken)).toContain("does not decode");
    expect(listRefusal(policyFromEnv({}), broken)).toBeUndefined();
  });

  test("an application id that is no Web Dynpro name is refused while a list is set (review)", () => {
    const odd = open("#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER/MORE");
    expect(listRefusal(block, odd)).toBe("the Shell-startWDA address names no Web Dynpro application, so what it starts cannot be checked against SAP_ALLOW_TCODES and SAP_BLOCK_TCODES. Give sap-ui2-wd-app-id as /NAMESPACE/NAME or NAME.");
    expect(decide(block, odd, nav, false, true).run).toBe(false);
    expect(listRefusal(allow, odd)).toContain("names no Web Dynpro application");
    expect(listRefusal(policyFromEnv({}), odd)).toBeUndefined();
  });

  test("an application id that is no Web Dynpro name is refused while a list is set (review)", () => {
    const odd = open("#Shell-startWDA?sap-ui2-wd-app-id=/ZTEST/ORDER/MORE");
    expect(listRefusal(block, odd)).toBe("the Shell-startWDA address names no Web Dynpro application, so what it starts cannot be checked against SAP_ALLOW_TCODES and SAP_BLOCK_TCODES. Give sap-ui2-wd-app-id as /NAMESPACE/NAME or NAME.");
    expect(decide(block, odd, nav, false, true).run).toBe(false);
    expect(listRefusal(allow, odd)).toContain("names no Web Dynpro application");
    expect(listRefusal(policyFromEnv({}), odd)).toBeUndefined();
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
