/**
 * The answer to a navigation step says where SAP went, and nothing it did not do.
 * Field test 2026-12-13: two answers that did not tell the truth.
 * - okcode "/nSMEN": SAP left the transaction, then answered "Cannot start transaction SMEN" in a popup (6 runs,
 *   SAP GUI and Web GUI). In a transaction the server sends "/n", which goes back to SAP Easy Access, and says so
 *   (only there: test/surfaces/sapgui/home-okcode.test.ts).
 * - A tab select answered "selected tabpPAYM" while SAP kept Basic data open after "E: Enter valid date" (FB70 in
 *   Web GUI, FB50 in SAP GUI). The answer says the tab did not change, and a batch stops before steps meant for it.
 * Synthetic views only.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseBatch, stopAfter } from "../../src/act/batch.js";
import { homeOkcode, normalizeAction, setAsOkcode } from "../../src/guard/action.js";
import { decide, listRefusal, policyFromEnv } from "../../src/guard/guard.js";
import { okcodePopup, tabReadBack } from "../../src/core/reads.js";
import { ActionError, AppsListed, type SurfaceName } from "../../src/core/types.js";
import type { ParsedScreen } from "../../src/view/screen.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";

const HEAD = 'TRANSACTION FB70  PROGRAM SAPMF05A  SCREEN 1200  SYSTEM XYZ (100)\nWINDOW wnd[0]  "Enter Customer Invoice: Company Code 1000"';
const strip = (open: string) =>
  `tabsTS  tabs  ${[
    ["Basic data", "tabpMAIN"],
    ["Payment", "tabpPAYM"],
    ["Details", "tabpMORE"],
  ]
    .map(([t, id]) => `${t} {${id}}${id === open ? " (selected)" : ""}`)
    .join(", ")}`;
const fb70 = (open: string, status = "") => `${HEAD}\n${strip(open)}\nctxtINVFO-BLDAT  field  Invoice date = ""  (edit)  (f4)${status ? `\nsbar  status  ${status}` : ""}`;

async function serve(name: SurfaceName, env: Record<string, string> = { SAP_WRITE: "off" }, structured = false) {
  const surface = new FakeSurface(name);
  const { server } = createServer({ policy: policyFromEnv(env), surfaces: [surface], pollMs: 5, structured });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[]; structuredContent?: { ran?: number; total?: number; stopped?: { why: string } } };
    return { ...r, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  return { surface, call };
}

describe("okcode /nSMEN", () => {
  test("SAP_BLOCK_TCODES=SMEN still refuses /nSMEN, in every form; a plain /n is judged as before", () => {
    const block = policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "SMEN" });
    const nav = { risk: "navigate", reason: "okcode" } as const;
    for (const raw of [{ do: "okcode", value: "/nSMEN" }, { do: "set", id: "wnd[0]/tbar[0]/okcd", value: "/nsmen" }]) {
      const a = normalizeAction(raw);
      expect(listRefusal(block, a)).toBe("transaction SMEN is blocked (SAP_BLOCK_TCODES)");
      expect(decide(block, a, nav)).toEqual({ run: false, refused: "transaction SMEN is blocked (SAP_BLOCK_TCODES)" });
    }
    expect(listRefusal(block, normalizeAction({ do: "okcode", value: "/n" }))).toBeUndefined();
    expect(listRefusal(policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "VA02" }), normalizeAction({ do: "okcode", value: "/nSMEN" }))).toBeUndefined();
  });

  test("SAP_BLOCK_TCODES=SMEN: the act is refused and nothing runs", async () => {
    const { surface, call } = await serve("webgui", { SAP_WRITE: "off", SAP_BLOCK_TCODES: "SMEN" });
    surface.add({ id: "s1", system: "XYZ", client: "100", transaction: "FB70" }, { view: fb70("tabpMAIN"), actNote: (a) => `okcode ${a.value}` });
    const r = await call({ do: "okcode", value: "/nSMEN" });
    expect(r.text).toContain("transaction SMEN is blocked (SAP_BLOCK_TCODES)");
    expect(surface.acts()).toEqual([]);
    const b = await call({ actions: [{ do: "okcode", value: "/nSMEN" }] });
    expect(b.text).toContain("transaction SMEN is blocked (SAP_BLOCK_TCODES)");
    expect(surface.acts()).toEqual([]);
  });

  test("other commands stay as written", () => {
    for (const v of ["/oSMEN", "/nSMENX", "/nSMEN X=1", "/nSMEN;=SAVE", "/n*SMEN", "SMEN", "/nS000", "/nVA03"]) expect([v, normalizeAction({ do: "okcode", value: v }).value]).toEqual([v, v]);
    expect(setAsOkcode(normalizeAction({ do: "okcode", value: "/nVA03" }))).toBe("");
  });

  for (const surface of ["sapgui", "webgui"] as const)
    for (const write of ["off", "on"] as const)
      test(`${surface}, SAP_WRITE=${write}: "/n" runs, judged as "/n"`, async () => {
        const { surface: s, call } = await serve(surface, { SAP_WRITE: write });
        s.add({ id: "s1", system: "XYZ", client: "100", transaction: "FB70" }, { view: fb70("tabpMAIN"), actNote: (a) => `okcode ${a.value}` });
        const r = await call({ do: "okcode", value: "/nSMEN" });
        expect(r.isError).toBeFalsy();
        expect(r.text).toContain('okcode /n (sent as /n, which goes from a transaction to SAP Easy Access)');
        expect(s.acts().map((a) => a.value)).toEqual(["/n"]);
        expect(s.log.filter((l) => l.op === "assess").map((l) => l.action?.value)).toEqual(["/n"]);
      });

  test('{"app":"SMEN"} from another transaction runs "/n" too', async () => {
    const { surface, call } = await serve("webgui");
    surface.add({ id: "s1", system: "XYZ", client: "100", transaction: "FB70" }, { view: fb70("tabpMAIN"), actNote: (a) => `okcode ${a.value}` });
    await call({ app: "SMEN" });
    expect(surface.acts().map((a) => a.value)).toEqual(["/n"]);
  });

  test("the guard: /n leaves under an allow list, as it did; a save code after SMEN is no /n and stays refused", () => {
    const allow = policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_TCODES: "VA03" });
    expect(decide(allow, normalizeAction({ do: "okcode", value: "/nSMEN" }), { risk: "navigate", reason: "okcode" })).toEqual(decide(allow, normalizeAction({ do: "okcode", value: "/n" }), { risk: "navigate", reason: "okcode" }));
    const off = policyFromEnv({ SAP_WRITE: "off" });
    const save = normalizeAction({ do: "okcode", value: "/nSMEN;=SAVE" });
    expect(save.value).toBe("/nSMEN;=SAVE");
    expect(decide(off, save, { risk: "commit", reason: "save" })).toHaveProperty("refused");
  });
});

/**
 * SAP-123 (field test 2026-12-14): on S/4, SAP Easy Access is SMEN on Web GUI and SESSION_MANAGER on SAP GUI. A batch
 * expects an okcode to land on the transaction it names, and compared the two literally: "/nSESSION_MANAGER" on Web GUI
 * answered "Action 1: expected transaction SESSION_MANAGER (it is SMEN)", and the agent sent it three times. The home
 * screens (SMEN, SESSION_MANAGER, S000) are one, as the guard already reads them (guard/guard.ts sameTransaction).
 * The note for "/nSMEN" sent as "/n" quoted SAP's "Cannot start transaction SMEN": three runs read it as an error.
 * The real server on a fake surface; synthetic screens.
 */
const at = (transaction: string, program = "SAPLSMTR_NAVIGATION", title = "SAP Easy Access"): ParsedScreen => ({ transaction, program, screen: "100", title, windows: [{ id: "wnd[0]", title }] }) as ParsedScreen;
const VA03 = at("VA03", "SAPMV45A", "Display Sales Order: Initial Screen");

describe("a batch's okcode to SAP Easy Access is met by any of its names", () => {
  test("/nSESSION_MANAGER and /nSMEN go on when the header names SMEN, SESSION_MANAGER or S000", () => {
    for (const okcode of ["/nSESSION_MANAGER", "/nSMEN", "/nsmen"])
      for (const there of ["SMEN", "SESSION_MANAGER", "S000"]) {
        const [step] = parseBatch([{ do: "okcode", value: okcode }, { do: "look" }]);
        expect([okcode, there, stopAfter(step!.action, VA03, at(there), step!.expect)]).toEqual([okcode, there, undefined]);
      }
  });
  test("another transaction still ends the batch, and an okcode to a transaction is not met by Easy Access", () => {
    const [home] = parseBatch([{ do: "okcode", value: "/nSESSION_MANAGER" }, { do: "look" }]);
    expect(stopAfter(home!.action, VA03, at("VA03", "SAPMV45A"), home!.expect)).toEqual({ why: "expect", text: "expected transaction SESSION_MANAGER (it is VA03)" });
    const [va03] = parseBatch([{ do: "okcode", value: "/nVA03" }, { do: "look" }]);
    expect(stopAfter(va03!.action, at("SMEN"), at("SESSION_MANAGER"), va03!.expect)).toEqual({ why: "expect", text: "expected transaction VA03 (it is SESSION_MANAGER)" });
    expect(stopAfter(va03!.action, at("SMEN"), at("VA03", "SAPMV45A"), va03!.expect)).toBeUndefined();
  });
});

describe("the note for /nSMEN sent as /n says where it went, without SAP's error", () => {
  test("setAsOkcode", () => {
    const a = homeOkcode(normalizeAction({ do: "okcode", value: "/nSMEN" }), { surface: "webgui", transaction: "VA03" });
    expect(a.value).toBe("/n");
    expect(setAsOkcode(a)).toBe(" (sent as /n, which goes from a transaction to SAP Easy Access)");
    expect(setAsOkcode(a)).not.toContain("Cannot start");
  });
});

describe("Web GUI on S/4 (the server on a fake surface): /nSESSION_MANAGER from a transaction", () => {
  test("lands on Easy Access, which the header names SMEN: the batch goes on, no expectation is unmet", async () => {
    const surface = new FakeSurface("webgui");
    const s = surface.add({ id: "webgui:1", system: "S4H", client: "300", transaction: "VA03" });
    const draw = (tcode: string, program: string, title: string) => {
      s.info.transaction = tcode;
      s.view = [`TRANSACTION ${tcode}  PROGRAM ${program}  SCREEN 100  SYSTEM S4H (300)`, `WINDOW wnd[0]  "${title}"`, "wnd[0]/tbar[0]/okcd  command-field"].join("\n");
      s.fullView = s.view;
    };
    draw("VA03", "SAPMV45A", "Display Sales Order: Initial Screen");
    s.onAct = (a) => {
      if (a.do === "okcode" && /^\/n(SESSION_MANAGER|SMEN)?$/i.test(String(a.value))) draw("SMEN", "SAPLSMTR_NAVIGATION", "SAP Easy Access");
    };
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [x, y] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(x), client.connect(y)]);
    const call = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[]; structuredContent?: { ran?: number; total?: number; stopped?: { why: string } } };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    const r = await call({ actions: [{ do: "okcode", value: "/nSESSION_MANAGER" }, { do: "okcode", value: "/nSESSION_MANAGER" }] });
    expect(r.error).toBe(false);
    expect(r.text).not.toContain("expected transaction");
    expect(r.text.split("\n")[0]).toBe("Ran 2 actions.");
    await client.close();
  });
});

describe("a popup an okcode raised", () => {
  const popup = (said: string) => `TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 101\nWINDOW wnd[0]  "SAP Easy Access"\nWINDOW wnd[1]  "Information"\ntxtMESSTXT1  ${said}\nbtn[0]  button  Continue (Enter)`;

  test("its message is read, as SAP GUI and Web GUI write it", () => {
    for (const said of ["label  I: Cannot start transaction FOO", 'field   = "Cannot start transaction FOO"  (read-only)'])
      expect(okcodePopup({ do: "okcode" }, "SCREEN", popup(said))).toBe('SAP answered in a popup "Information": "Cannot start transaction FOO"; close it before the next action');
  });

  test("a message SAP GUI split over MESSTXT1..n is read whole", () => {
    const v = `TRANSACTION MM03  PROGRAM SAPLMGMM  SCREEN 60\nWINDOW wnd[0]  "Display Material"\nWINDOW wnd[1]  "Information"\ntxtMESSTXT1  field   = "The data you require does not exist for material"\ntxtMESSTXT2  field   = "RM15 in plant 1720"\ntxtMESSTXT3  field   = ""\nbtn[0]  button  Continue (Enter)`;
    expect(okcodePopup({ do: "okcode" }, "SCREEN", v)).toBe('SAP answered in a popup "Information": "The data you require does not exist for material RM15 in plant 1720"; close it before the next action');
  });

  test("nothing when it was there before, or for another action, or with no popup", () => {
    const v = popup("label  I: Cannot start transaction FOO");
    expect(okcodePopup({ do: "okcode" }, v, v)).toBe("");
    expect(okcodePopup({ do: "press" }, "", v)).toBe("");
    expect(okcodePopup({ do: "okcode" }, "", fb70("tabpMAIN"))).toBe("");
  });

  test("the okcode's answer says it", async () => {
    const { surface, call } = await serve("webgui");
    surface.add({ id: "s1", system: "XYZ", client: "100", transaction: "FB70" }, {
      view: fb70("tabpMAIN"),
      actNote: (a) => `okcode ${a.value}`,
      onAct: (_a, s) => void (s.view = popup("label  I: Cannot start transaction FOO")),
    });
    const r = await call({ do: "okcode", value: "/nFOO" });
    expect(r.text).toContain('okcode /nFOO (SAP answered in a popup "Information": "Cannot start transaction FOO"; close it before the next action)');
  });
});

describe("a tab SAP did not open", () => {
  test("read from the view after the step: by the tab's id, a whole id, or the strip with the tab in value", () => {
    const kept = fb70("tabpMAIN", "E: Enter valid date");
    const said = "the tab did not change: Basic data {tabpMAIN} is still open, until the error below is corrected";
    expect(tabReadBack({ do: "select", id: "tabpPAYM" }, kept)).toBe(said);
    expect(tabReadBack({ do: "click", id: "wnd[0]/usr/tabsTS/tabpPAYM" }, kept)).toBe(said);
    expect(tabReadBack({ do: "select", id: "tabsTS", value: "tabpPAYM" }, kept)).toBe(said);
    expect(tabReadBack({ do: "select", id: "tabsTS", value: "payment" }, kept)).toBe(said);
    expect(tabReadBack({ do: "select", id: "tabpPAYM" }, fb70("tabpMAIN"))).toBe("the tab did not change: Basic data {tabpMAIN} is still open");
  });

  test("two strips that share tab names: the strip the id names is read", () => {
    const nested = `${HEAD}\ntabsOUTER  tabs  Header {tabsOUTER/tabpTAB1} (selected), Items {tabsOUTER/tabpTAB2}\ntabsINNER  tabs  General {tabsINNER/tabpTAB1}, Details {tabsINNER/tabpTAB2} (selected)`;
    expect(tabReadBack({ do: "select", id: "wnd[0]/usr/tabsOUTER/tabpTAB1/ssubS:P:0100/tabsINNER/tabpTAB2" }, nested)).toBe("");
    expect(tabReadBack({ do: "select", id: "wnd[0]/usr/tabsOUTER/tabpTAB1/ssubS:P:0100/tabsINNER/tabpTAB1" }, nested)).toBe("the tab did not change: Details {tabsINNER/tabpTAB2} is still open");
    expect(tabReadBack({ do: "select", id: "wnd[0]/usr/tabsOUTER/tabpTAB2" }, nested)).toBe("the tab did not change: Header {tabsOUTER/tabpTAB1} is still open");
    const generated = `${HEAD}\ntabsHEAD  tabs  A {tabpT\\01} (selected), B {tabpT\\02}\ntabsITEM  tabs  C {tabpT\\01}, D {tabpT\\02} (selected)`;
    expect(tabReadBack({ do: "select", id: "wnd[0]/usr/tabsITEM/tabpT\\02" }, generated)).toBe("");
    expect(tabReadBack({ do: "select", id: "wnd[0]/usr/tabsITEM/tabpT\\01" }, generated)).toBe("the tab did not change: D {tabpT\\02} is still open");
    // A bare tab id two strips hold: the view does not tell which.
    expect(tabReadBack({ do: "select", id: "tabpT\\01" }, generated)).toBe("");
  });

  test("nothing when it opened, or the view does not tell", () => {
    expect(tabReadBack({ do: "select", id: "tabpPAYM" }, fb70("tabpPAYM"))).toBe("");
    expect(tabReadBack({ do: "select", id: "tabpOTHER" }, fb70("tabpMAIN"))).toBe("");
    expect(tabReadBack({ do: "set", id: "tabpPAYM" }, fb70("tabpMAIN"))).toBe("");
    expect(tabReadBack({ do: "select", id: "tabpPAYM" }, `${HEAD}\nctxtA  field  A = ""`)).toBe("");
  });

  for (const name of ["sapgui", "webgui"] as const) {
    test(`${name}: the answer says the tab did not change, under SAP's error`, async () => {
      const { surface, call } = await serve(name);
      surface.add({ id: "s1", system: "XYZ", client: "100", transaction: "FB70" }, {
        view: fb70("tabpMAIN"),
        actNote: (a) => `selected ${a.id}`,
        onAct: (_a, s) => void (s.view = fb70("tabpMAIN", "E: Enter valid date")),
      });
      const r = await call({ do: "select", id: "tabpPAYM" });
      expect(r.text).toContain("selected tabpPAYM (the tab did not change: Basic data {tabpMAIN} is still open, until the error below is corrected)");
      expect(r.text).toContain("STATUS E: Enter valid date");
    });

    test(`${name}: a tab that opened is answered as before`, async () => {
      const { surface, call } = await serve(name);
      surface.add({ id: "s1", system: "XYZ", client: "100", transaction: "FB70" }, {
        view: fb70("tabpMAIN"),
        actNote: (a) => `selected ${a.id}`,
        onAct: (_a, s) => void (s.view = fb70("tabpPAYM")),
      });
      const r = await call({ do: "select", id: "tabpPAYM" });
      expect(r.text).not.toContain("did not change");
    });

    test(`${name}: a batch stops after a tab that did not open, before the steps meant for it`, async () => {
      const { surface, call } = await serve(name);
      surface.add({ id: "s1", system: "XYZ", client: "100", transaction: "FB70" }, {
        view: fb70("tabpMAIN"),
        actNote: (a) => `${a.do} ${a.id}`,
        onAct: (a, s) => void (a.do === "select" && (s.view = fb70("tabpMAIN"))),
      });
      const r = await call({ actions: [{ do: "select", id: "tabpPAYM" }, { do: "set", id: "ctxtINVFO-BLDAT", value: "01.12.2026" }] });
      expect(r.text).toContain("Ran 1 of 2 actions. Stopped: after action 1, the tab did not change: Basic data {tabpMAIN} is still open.");
      expect(r.text).toContain("1. select tabpPAYM (the tab did not change: Basic data {tabpMAIN} is still open)");
      expect(surface.acts().map((a) => a.do)).toEqual(["select"]);
    });
  }
});

describe("an open by words of an app's title that names several apps (fiori-guessed-intents)", () => {
  // M5 field test: 3 deliberate word searches ("credit", "fulfillment issues", "Prices Sales") listed the right apps,
  // answered as errors.
  const FIORI = "FIORI  Shell-home  system S4H/100  user U\nPAGE Home (#Shell-home)\nTile #t1 \"Manage Sales Orders\"";
  const listed = () =>
    new AppsListed('Apps with the words "credit"; nothing was opened: Manage Credit Accounts: {"do":"open","app":"#BusinessPartner-manageCreditAccounts"}; Display Credit Memo Requests: {"do":"open","app":"#CreditMemoRequest-display"}.');

  test("the list is a plain answer, not an error; nothing is acted on", async () => {
    const { surface, call } = await serve("fiori");
    surface.add({ id: "f1", system: "S4H", client: "100", transaction: "Shell-home" }, { view: FIORI, assess: () => { throw listed(); } });
    const r = await call({ do: "open", app: "credit" });
    expect(r.isError).toBeFalsy();
    expect(r.text).toContain('Apps with the words "credit"; nothing was opened');
    expect(r.text).toContain('{"do":"open","app":"#CreditMemoRequest-display"}');
    expect(surface.acts()).toEqual([]);
  });

  test("in a batch: the batch stops there, and the answer is not an error either", async () => {
    const { surface, call } = await serve("fiori", { SAP_WRITE: "off" }, true);
    surface.add({ id: "f1", system: "S4H", client: "100", transaction: "Shell-home" }, { view: FIORI, assess: (a) => (a.do === "open" ? (() => { throw listed(); })() : { risk: "read", reason: a.do }) });
    // The list with a look after it (hunt check 38, live 2026-12-23: the list came with no word that nothing ran): the
    // same stop, so the answer says "Ran 0 of 2", why, and that the look did not run.
    const first = await call({ actions: [{ do: "open", app: "credit" }, { do: "look" }] });
    expect(first.isError).toBeFalsy();
    expect(first.text).toStartWith('Ran 0 of 2 actions. Stopped: action 1 ({"do":"open","app":"credit"}) ran nothing: Apps with the words "credit"');
    expect(first.text).toContain("Action 2 did not run.");
    expect(first.text).toContain('Tile #t1 "Manage Sales Orders"');
    expect(first.structuredContent).toMatchObject({ ran: 0, total: 2, stopped: { why: "listed" } });
    expect(surface.acts()).toEqual([]);
    // The first step of a batch with more after it: a stop, which says the others did not run (review of #325).
    const opened = await call({ actions: [{ do: "open", app: "credit" }, { do: "press", id: "t1" }] });
    expect(opened.isError).toBeFalsy();
    expect(opened.text).toStartWith('Ran 0 of 2 actions. Stopped: action 1 ({"do":"open","app":"credit"}) ran nothing: Apps with the words "credit"');
    expect(opened.text).toContain("Action 2 did not run.");
    expect(opened.text).toContain('Tile #t1 "Manage Sales Orders"');
    expect(opened.structuredContent).toMatchObject({ ran: 0, total: 2, stopped: { why: "listed" } });
    // Alone in its batch: the answer of a single open.
    const alone = await call({ actions: [{ do: "open", app: "credit" }] });
    expect(alone.isError).toBeFalsy();
    expect(alone.text).toStartWith('Apps with the words "credit"');
    const later = await call({ actions: [{ do: "key", key: "Escape" }, { do: "open", app: "credit" }, { do: "press", id: "t1" }] });
    expect(later.isError).toBeFalsy();
    expect(later.text).toContain('Apps with the words "credit"');
    expect(surface.acts().map((a) => a.do)).toEqual(["key"]);
  });

  test("any other failed open stays an error", async () => {
    const { surface, call } = await serve("fiori");
    surface.add({ id: "f1", system: "S4H", client: "100", transaction: "Shell-home" }, { view: FIORI, assess: () => { throw new ActionError("This launchpad has no app #Credit-manage (not in the user's catalogs); nothing was opened."); } });
    expect((await call({ do: "open", app: "#Credit-manage" })).isError).toBe(true);
  });
});
