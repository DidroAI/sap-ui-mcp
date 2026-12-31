/**
 * Addresses the server opens on the launchpad, with writes off: a target that starts a transaction runs when it starts
 * a display transaction with "*" and plain screen fields, and is refused when a function code (DYNP_OKCODE, an OK-code
 * field by another name) or a transaction that changes would run, saying the part of the address that decided. An
 * address that does not decode is compared as it is; leaving an app the lists do not allow opens the launchpad home.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import { assessAction as fioriAssess, targetWrites } from "../../src/surfaces/fiori/risk.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";
import { installPage, removePage } from "../helpers/fiori-fixtures.js";
import { off } from "../helpers/guard-screens.js";
import { ui5Open } from "../../src/surfaces/fiori/page/shell.js";

/** The launchpad opens an address in its tab: the risk, and whether it runs with writes off. */
const open = (app: string): [string, boolean] => {
  const a = normalizeAction({ do: "open", app });
  const r = fioriAssess(a, undefined);
  return [r.risk, decide(off, a, r, false, "fiori", "tab").run];
};

// ---- a display transaction started with * ----------------------------------------------------------------------------

// 0.8.2 (SAP-200): the launchpad's "Display Purchase Order - Advanced" starts "*ME23N UITYPE=advancedNoPar;", a display
// transaction with a screen field and no function code: it runs. A refused long address says the part that decided.

describe("SAP-200: a display transaction started with * and screen fields, no function code", () => {
  test("the launchpad's target for #PurchaseOrder-display?uitype=advancedNoPar runs", () => {
    for (const url of [
      "/sap/bc/gui/sap/its/webgui?~transaction=*ME23N UITYPE=advancedNoPar;",
      "/sap/bc/gui/sap/its/webgui?%7etransaction=*ME23N%20UITYPE%3dadvancedNoPar%3b&sap-client=300&sap-language=EN",
      "/sap/bc/gui/sap/its/webgui?~transaction=%2aME23N%2520UITYPE%253dadvancedNoPar%253b&sap-client=300",
      "/sap/bc/gui/sap/its/webgui?~transaction=*ME23N+UITYPE=advancedNoPar;MEPO_TOPLINE-EBELN=4500000001;",
    ])
      expect([url, targetWrites(url)]).toEqual([url, undefined]);
    expect(open("#Shell-startGUI?sap-ui2-tcode=*ME23N%20UITYPE=advancedNoPar;")).toEqual(["navigate", true]);
  });
  test("still refused: a function code after the fields, a field that is one, another transaction, a value that is not plain", () => {
    for (const app of [
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%20UITYPE=x;DYNP_OKCODE=SICH",
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%20UITYPE=x;BDC_OKCODE=SAVE",
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%20DYNP_NO1ST=1;DYNP_OKCODE=SICH",
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%20UITYPE=x;%26DYNP_OKCODE=SICH",
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%20UITYPE=a*b;",
      "#Shell-startGUI?sap-ui2-tcode=*ME22N%20UITYPE=advancedNoPar;",
      "#Shell-startGUI?sap-ui2-tcode=*VA02%20VBAK-VBELN=1",
      // An OK-code field by another name than *OKCODE (review of #248): not on the allow-list.
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%20OK_CODE=SAVE;",
      "#Shell-startGUI?sap-ui2-tcode=*VA03%20FCODE=SICH;",
      "#Shell-startGUI?sap-ui2-tcode=*VA03%20SY-UCOMM=SICH;",
      "#Shell-startGUI?sap-ui2-tcode=*VA03%20SYST-UCOMM=SICH;",
      "#Shell-startGUI?sap-ui2-tcode=*VA03%20UITYPE=x;GV_OKCODE=SICH;",
      "#Shell-startGUI?sap-ui2-tcode=*VA03%20VBAK-VBELN=1;FUNCT=SICH;",
    ])
      expect([app, ...open(app)]).toEqual([app, "commit", false]);
    expect(targetWrites("/sap/bc/gui/sap/its/webgui?~transaction=*ME23N UITYPE=x;DYNP_OKCODE=SICH")).toContain("function code");
    for (const url of ["/x?~transaction=*ME23N OK_CODE=SAVE;", "/x?~transaction=*VA03 FCODE=SICH;", "/x?~transaction=*VA03 SY-UCOMM=SICH;"])
      expect([url, targetWrites(url)]).toEqual([url, expect.stringContaining("function code")]);
    // The allow-list both ways: a document key of a screen structure runs.
    expect(open("#Shell-startGUI?sap-ui2-tcode=*VA03%20VBAK-VBELN=1;")).toEqual(["navigate", true]);
  });
  test("a long refused address says the part that decided, decoded", () => {
    const pad = "&sap-client=300&sap-language=EN&sap-theme=sap_horizon&sap-ie=edge&sap-ui2-flp-version=1.120&sap-shell=FLP";
    const url = `https://flp.example.invalid/sap/bc/gui/sap/its/webgui;~sysid=XYZ;~service=3200?sap-keepclientsession=1${pad}&%7etransaction=*MMPURPAMEPO%20DYNP_NO1ST%3d1%3bDYNP_OKCODE%3dONLI%3bUITYPE%3dadvanced%3b`;
    expect(url.length).toBeGreaterThan(160);
    const why = targetWrites(url) ?? "";
    expect(why).toContain("DYNP_OKCODE=ONLI");
    expect(why).toContain("function code");
    // A short one is said whole, as before.
    expect(targetWrites("/sap/bc/gui/sap/its/webgui?~transaction=*ME23N%20DYNP_OKCODE=SICH")).toContain("~transaction=*ME23N%20DYNP_OKCODE=SICH");
  });
});

// Field test of 2026-12-16 (SAP-154): an address that starts a display transaction with "*" alone (ME23N). The review
// of #222: a refused launchpad target names the address it resolved to.

describe("Fiori: a display transaction started with * alone (Display Purchase Order Advanced, ME23N)", () => {
  test("the address and the launchpad's target run", () => {
    expect(open("#Shell-startGUI?sap-ui2-tcode=*ME23N")).toEqual(["navigate", true]);
    expect(open("#Shell-startGUI?sap-ui2-tcode=%2AME23N&sap-system=LOCAL")).toEqual(["navigate", true]);
    for (const url of ["/sap/bc/gui/sap/its/webgui?~transaction=*ME23N&sap-client=300", "#Shell-startGUI?sap-ui2-tcode=*VA03", "#Shell-startGUI?sap-ui2-tcode=*ME23N&uitype=advanced"]) expect([url, targetWrites(url)]).toEqual([url, undefined]);
  });
  test("still refused: a function code or a field after it, another transaction, an escaped join", () => {
    for (const app of [
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%20DYNP_OKCODE=SICH",
      "#Shell-startGUI?sap-ui2-tcode=*ME22N",
      "#Shell-startGUI?sap-ui2-tcode=*VA02%20VBAK-VBELN=1",
      "#Shell-startGUI?sap-ui2-tcode=*SA38",
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%26DYNP_OKCODE=SICH",
      "#Shell-startGUI?sap-ui2-tcode=*ME23N%2526DYNP_OKCODE%253DSICH",
    ])
      expect([app, ...open(app)]).toEqual([app, "commit", false]);
    expect(targetWrites("/sap/bc/gui/sap/its/webgui?~transaction=*ME22N")).toContain("function code");
  });
});

describe("review: a refused launchpad target names the address it resolved to", () => {
  test("targetWrites says the address", () => {
    expect(targetWrites("/sap/bc/gui/sap/its/webgui?~transaction=*ME23N%20DYNP_OKCODE=SICH")).toContain("~transaction=*ME23N%20DYNP_OKCODE=SICH");
  });
});

// Release check of 0.8.2, 2026-12-18 (SAP-203's rest): #SalesOrder-display?SalesOrder=<n>: the launchpad starts
// "*VA03 DYNP_NO1ST=1;DYNP_OKCODE=ENT2;VBAK-VBELN=<n>", VA03's Enter (ENT2) on its first screen, skipped.

describe("Fiori: the launchpad's start of VA03 with Enter on its skipped first screen", () => {
  test("the target of #SalesOrder-display?SalesOrder=5636 runs (refused on 36ca90c0)", () => {
    for (const url of [
      "/sap/bc/gui/sap/its/webgui;~sysid=XYZ;~service=3200?~transaction=*VA03 DYNP_NO1ST=1;DYNP_OKCODE=ENT2;VBAK-VBELN=5636",
      "/sap/bc/gui/sap/its/webgui?%7etransaction=*VA03%20DYNP_NO1ST%3d1%3bDYNP_OKCODE%3dENT2%3bVBAK-VBELN%3d5636&sap-client=300",
      "/sap/bc/gui/sap/its/webgui?~transaction=%2aVA03%2520DYNP_NO1ST%253d1%253bDYNP_OKCODE%253dENT2%253bVBAK-VBELN%253d5636%253b",
      "/sap/bc/gui/sap/its/webgui?~transaction=*VA03 VBAK-VBELN=5636;DYNP_OKCODE=ENT2;",
      "/sap/bc/gui/sap/its/webgui?~transaction=*VA23 DYNP_NO1ST=1;DYNP_OKCODE=ENT2;VBAK-VBELN=20000001",
    ])
      expect([url, targetWrites(url)]).toEqual([url, undefined]);
    expect(open("#Shell-startGUI?sap-ui2-tcode=*VA03%20DYNP_NO1ST=1;DYNP_OKCODE=ENT2;VBAK-VBELN=5636")).toEqual(["navigate", true]);
  });
  test("still refused: another function code, a transaction that changes, two codes, ENT2 on another display transaction", () => {
    for (const t of [
      "*VA03 DYNP_NO1ST=1;DYNP_OKCODE=SICH;VBAK-VBELN=5636",
      "*VA03 DYNP_NO1ST=1;DYNP_OKCODE=AEND;VBAK-VBELN=5636",
      "*VA03 DYNP_OKCODE=ENT2;DYNP_OKCODE=SICH;VBAK-VBELN=5636",
      "*VA03 DYNP_OKCODE=ENT2;BDC_OKCODE=SICH",
      "*VA03 DYNP_NO1ST=1;DYNP_OKCODE=ENT2X",
      "*VA03 DYNP_NO1ST=2;DYNP_OKCODE=ENT2",
      "*VA02 DYNP_NO1ST=1;DYNP_OKCODE=ENT2;VBAK-VBELN=5636",
      "*VA01 DYNP_NO1ST=1;DYNP_OKCODE=ENT2",
      "*ME23N DYNP_NO1ST=1;DYNP_OKCODE=ENT2",
      "*MMPURPAMEPO DYNP_NO1ST=1;DYNP_OKCODE=ONLI;UITYPE=advanced;",
      "*VA03 DYNP_NO1ST=1;DYNP_OKCODE=/00;",
    ]) {
      const url = `/sap/bc/gui/sap/its/webgui?~transaction=${t}`;
      expect([t, targetWrites(url)]).toEqual([t, expect.stringContaining("function code")]);
    }
    expect(open("#Shell-startGUI?sap-ui2-tcode=*VA02%20DYNP_NO1ST=1;DYNP_OKCODE=ENT2;VBAK-VBELN=5636")).toEqual(["commit", false]);
  });
});

// Release checks of 0.8.4 and 0.9.0 (SAP-219): #AccountingDocument-displayDocument?AccountingDocument=<n>&CompanyCode=<c>
// &FiscalYear=<y> (Fable, a journal entry's display): the launchpad starts "*FB03 DYNP_NO1ST=1;RF05L-BELNR=<n>;
// RF05L-BUKRS=<c>;RF05L-GJAHR=<y>". DYNP_NO1ST=1 only skips the first screen, as "*" does: with no function code it is
// skipped with its Enter, which in a display transaction opens the document for display ("*FB03 RF05L-BELNR=<n>" ran).

describe("SAP-219: a display transaction with its first screen skipped (DYNP_NO1ST=1) and no function code", () => {
  test("the launchpad's target for #AccountingDocument-displayDocument runs (refused on 0.8.4 and 0.9.0)", () => {
    for (const url of [
      "/sap/bc/gui/sap/its/webgui;~sysid=XYZ;~service=3200?~transaction=*FB03 DYNP_NO1ST=1;RF05L-BELNR=9400000018;RF05L-BUKRS=1710;RF05L-GJAHR=2024",
      "/sap/bc/gui/sap/its/webgui?%7etransaction=*FB03%20DYNP_NO1ST%3d1%3bRF05L-BELNR%3d9400000018%3bRF05L-BUKRS%3d1710%3bRF05L-GJAHR%3d2024&sap-client=300",
      "/sap/bc/gui/sap/its/webgui?~transaction=%2aFB03%2520DYNP_NO1ST%253d1%253bRF05L-BELNR%253d9400000018%253bRF05L-BUKRS%253d1710%253b",
      "/sap/bc/gui/sap/its/webgui?~transaction=*FB03 RF05L-BELNR=9400000018;RF05L-BUKRS=1710;DYNP_NO1ST=1;",
      // The same for any display transaction: VA03 with its key, ME23N alone (pinned refused before SAP-219).
      "/sap/bc/gui/sap/its/webgui?~transaction=*VA03 DYNP_NO1ST=1;VBAK-VBELN=5636",
      "/sap/bc/gui/sap/its/webgui?~transaction=*ME23N DYNP_NO1ST=1;",
    ])
      expect([url, targetWrites(url)]).toEqual([url, undefined]);
    expect(open("#Shell-startGUI?sap-ui2-tcode=*FB03%20DYNP_NO1ST=1;RF05L-BELNR=9400000018;RF05L-BUKRS=1710;RF05L-GJAHR=2024")).toEqual(["navigate", true]);
    expect(open("#Shell-startGUI?sap-ui2-tcode=*ME23N%20DYNP_NO1ST=1;")).toEqual(["navigate", true]);
  });
  test("still refused: a function code, a transaction that changes or reverses, an OK-code field, DYNP_NO1ST other than 1, a report", () => {
    for (const t of [
      "*FB03 DYNP_NO1ST=1;RF05L-BELNR=9400000018;DYNP_OKCODE=SICH",
      "*FB03 DYNP_NO1ST=1;DYNP_OKCODE=AEND;RF05L-BELNR=9400000018",
      "*FB03 DYNP_NO1ST=1;DYNP_OKCODE=/00;RF05L-BELNR=9400000018",
      "*FB03 DYNP_NO1ST=1;RF05L-BELNR=9400000018;BDC_OKCODE=SICH",
      "*FB03 DYNP_NO1ST=1;OK_CODE=SICH;",
      "*FB03 DYNP_NO1ST=1;SY-UCOMM=SICH;",
      "*FB03 DYNP_NO1ST=2;RF05L-BELNR=9400000018",
      "*FB03 DYNP_NO1ST=10;RF05L-BELNR=9400000018",
      "*FB03 DYNP_NO1ST=1;RF05L-BELNR=94*18",
      "*FB03 DYNP_NO1ST=1;RF05L-BELNR=9400000018%26DYNP_OKCODE=SICH",
      "*FB03 DYNP_NO1ST=1;RF05L-BELNR=9400000018&DYNP_OKCODE=SICH",
      "*FB02 DYNP_NO1ST=1;RF05L-BELNR=9400000018;RF05L-BUKRS=1710",
      "*FB08 DYNP_NO1ST=1;RF05L-BELNR=9400000018;RF05L-BUKRS=1710",
      "*VA02 DYNP_NO1ST=1;VBAK-VBELN=5636",
      "*SE38 DYNP_NO1ST=1;RS38M-PROGRAMM=ZREPORT",
      "*MMPURPAMEPO DYNP_NO1ST=1;UITYPE=advanced;",
    ]) {
      const url = `/sap/bc/gui/sap/its/webgui?~transaction=${t}`;
      expect([t, targetWrites(url)]).toEqual([t, expect.stringContaining("function code")]);
    }
    for (const app of ["#Shell-startGUI?sap-ui2-tcode=*FB02%20DYNP_NO1ST=1;RF05L-BELNR=9400000018", "#Shell-startGUI?sap-ui2-tcode=*FB03%20DYNP_NO1ST=1;DYNP_OKCODE=SICH"])
      expect([app, ...open(app)]).toEqual([app, "commit", false]);
  });
});

// ---- an address that does not decode, and leaving an app (0.7.0 review) ----------------------------------------------

// Fiori findings of the 0.7.0 review: an address that does not decode, and leaving an app the agent may not work in.

describe("ui5Open: an address that does not decode", () => {
  afterAll(removePage);
  test("is compared as it is, not thrown", () => {
    installPage([], { hash: "#Shell-home?q=100%" });
    (globalThis as Record<string, unknown>).sap = { ushell: { Container: {} }, ui: { require: () => undefined } };
    expect(ui5Open("#Shell-home?q=100%")).toBe("SAME");
    expect(ui5Open("#SalesOrder-display?x=%E0%A4%A")).toBe("OK");
    expect((globalThis as { location: { hash: string } }).location.hash).toBe("#SalesOrder-display?x=%E0%A4%A");
  });
});

describe("leaving a Fiori app the agent may not work in", () => {
  test("the server opens the launchpad home, not /n", async () => {
    const surface = new FakeSurface("fiori");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "SalesOrder-change" }), surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    surface.add(
      { id: "chrome:1", system: "S4H", transaction: "SalesOrder-manage" },
      {
        onAct: (x, s) => {
          if (x.do === "press") s.info = { ...s.info, transaction: "SalesOrder-change" };
          if (x.do === "open" && x.app === "#Shell-home") s.info = { ...s.info, transaction: "Shell-home" };
        },
      },
    );
    const r = (await client.callTool({ name: "sap_act", arguments: { action: { do: "press", id: "chg" } } })) as { isError?: boolean; content: { text?: string }[] };
    const text = r.content.map((c) => c.text ?? "").join("\n");
    expect(r.isError).toBe(true);
    expect(text).toContain("opened the launchpad home (#Shell-home)");
    expect(text).not.toContain("/n");
    expect(surface.acts()).toEqual([{ do: "press", id: "chg" }, { do: "open", app: "#Shell-home" }]);
  });
  test("an app that keeps the tab (its data-loss question) is said to have stayed", async () => {
    const surface = new FakeSurface("fiori");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "SalesOrder-change" }), surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    surface.add(
      { id: "chrome:1", system: "S4H", transaction: "SalesOrder-manage" },
      {
        onAct: (x, s) => {
          if (x.do === "press") s.info = { ...s.info, transaction: "SalesOrder-change" };
        },
      },
    );
    const r = (await client.callTool({ name: "sap_act", arguments: { action: { do: "press", id: "chg" } } })) as { isError?: boolean; content: { text?: string }[] };
    const text = r.content.map((c) => c.text ?? "").join("\n");
    expect(r.isError).toBe(true);
    expect(text).toContain("could not leave it: the app stayed open");
    expect(text).not.toContain("opened the launchpad home");
    expect(surface.acts()).toEqual([{ do: "press", id: "chg" }, { do: "open", app: "#Shell-home" }]);
  });
});
