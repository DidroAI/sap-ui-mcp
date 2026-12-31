/**
 * After an f4 that leaves its value help open on SAP GUI or Web GUI, the answer says how to go on: choose in it, or
 * close it with the call it names. Nothing is closed by the server (that would change the screen).
 *
 * 0.9.0 field test (2026-12-23): 13 of the 15 "behind a popup" failures came right after the agent's own f4 (9 of 14
 * on M5). The agent read the values, then sent its next step to the window behind the value help: a tab of MM03
 * behind "MRP Controller", a second f4 on BD87, a tab of Post Incoming Payments behind "Company Code". 9 of the 13
 * were on SAP GUI and Web GUI, where the answer said nothing of it: those answers carry the hint. The 4 on Fiori had
 * the answer's own line ("close the popup to work on it") and acted behind the dialog all the same: no second line
 * there. Nor on Web Dynpro, whose `popup1/btn[12]` is no F12 (review of #339).
 * Synthetic views in the shapes of those answers.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction } from "../../src/guard/action.js";
import { compact } from "../../src/view/compact.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import { valueHelpNote } from "../../src/core/reads.js";
import type { SurfaceName } from "../../src/core/types.js";
import { assess as sapguiAssess } from "../../src/surfaces/sapgui/assess.js";
import { resolve } from "../../src/surfaces/sapgui/resolve.js";
import { createServer } from "../../src/mcp/server.js";
import { assessWda } from "../../src/surfaces/webdynpro/assess.js";
import type { WdaFacts } from "../../src/surfaces/webdynpro/facts.js";
import type { WdaControl, WdaPage } from "../../src/surfaces/webdynpro/page.js";
import { wdaView } from "../../src/surfaces/webdynpro/view.js";
import { assessAction as webguiAssess } from "../../src/surfaces/webgui/assess.js";
import { FakeSurface } from "../helpers/fakes.js";
import { screen as sapguiScreen } from "../surfaces/sapgui/fixtures.js";

/** MM03, MRP 1 (SAP GUI): the screen, and the same with the hit list of ctxtMARC-DISPO in front. */
const MM03 = [
  "TRANSACTION MM03  PROGRAM SAPLMGMM  SCREEN 4000  SYSTEM XYZ (100)  USER TESTER",
  'WINDOW wnd[0]  "Display Material M-08 (Trading goods)"',
  "tabsTABSPR1  tabs  MRP 1 {tabpSP12} (selected), MRP 2 {tabpSP13}",
  'ctxtMARC-DISPO  field  MRP Controller = "001"  (read-only)  (f4)',
].join("\n");
const MM03_HELP = [
  MM03,
  'WINDOW wnd[1]  "MRP Controller 42 Entries"',
  "btn[0]  button  Cont. (Enter)",
  "btn[17]  button  Restrict Values (Shift+F5)",
  "btn[12]  button  Cancel (F12)",
  "usr  list  43 lines below its title rows (visible 32)",
  "  row 1: MRPC | Name",
  "  row 3: 001 | Person 1",
].join("\n");

/** BD87 (Web GUI): the value help of the IDoc status, a grid with its own toolbar. */
const BD87 = [
  "TRANSACTION BD87  PROGRAM RBDMON00  SCREEN 1100  SYSTEM XYZ (100)  USER TESTER",
  'WINDOW wnd[0]  "Select IDocs"',
  'ctxtSX_STATU-LOW  field  IDoc Status = ""  (edit)  (f4)',
  'ctxtSX_MESTY-LOW  field  Message Type = ""  (edit)  (f4)',
].join("\n");
const BD87_HELP = [
  BD87,
  'WINDOW wnd[1]  "Status of IDoc (1)"',
  'critcol  tab  Restrictions  (closed: "select" opens it and shows its fields)',
  "gridRESULT  grid  69 rows; rows can be selected; columns: STATUS=Status | DESCRP=Description",
  "  row 0 (selected): 00 | Not used",
  "  row 1: 01 | IDoc created",
  "btnCOPY  button  Copy",
  "shell  toolbar  Find {btnSEARCH}, Cancel {btnCLOSE}",
].join("\n");

/** Post Incoming Payments (Fiori): the value help dialog of the company code, over a page of ten lines. */
const PAY = [
  "FIORI  Customer-postPayment  system XYZ/100  user TESTER",
  "PAGE Post Incoming Payments (#Customer-postPayment)",
  '  Input #companyInput-input "Company Code": (f4)',
  '  IconTabFilter #tabOnAccount "Post on Account"',
  ...Array.from({ length: 8 }, (_, i) => `  Input #field${i} "Field ${i}":`),
].join("\n");
const PAY_HELP = [
  PAY,
  'POPUP ValueHelpDialog #valueHelpDialog "Company Code": "Company Code"',
  '  Title #valueHelpDialog-title "Company Code": "Select: Company Code"',
  '  Button #btnGo "Go"',
  '  SmartTable #table header="Items"',
  '    Table #ui5table "Items (2)": columns: Company Code | Company Name (2 rows)',
  "      Row #ui5table-rows-row0 row: [ ] 0001 | Company A",
  "      Row #ui5table-rows-row1 row: [ ] 1010 | Company B",
  '  AssociativeOverflowToolbar #valueHelpDialog-footer "Company Code":',
  '    Button #cancel "Company Code": "Cancel"',
].join("\n");

/** WE20 (Web GUI): the value help of a field that takes no input, as the compact view writes it. SAP greys its OK out. */
const WE20 = ["TRANSACTION WE20  PROGRAM SAPMSEDIPARTNER  SCREEN 100  SYSTEM XYZ (100)  USER TESTER", 'WINDOW wnd[0]  "Partner profiles"', 'ctxtVEDI_TDPP1-PARTYP  field  Partner Type = "LS"  (read-only)  (f4)'].join("\n");
const WE20_HELP = [
  WE20,
  'WINDOW wnd[1]  "Partner Type (1)"',
  'critcol  tab  Restrictions  (closed: "select" opens it and shows its fields)',
  "gridRESULT  grid  7 rows; rows can be selected; columns: RCVPRT=Partn.Type | DESCRP=Description",
  "  row 0 (selected): B | Bank",
  "  row 5: LS | Logical system",
  "btnADDFAV  button  Insert in Personal List",
  "greyed out (SAP does not offer these now): Personal Value List {btnFAVGLOB}, Copy {btnCOPY}",
  "shell  toolbar  Find {btnSEARCH}, Cancel {btnCLOSE}",
].join("\n");

const CLOSE = (close: string) => `close it before any step behind it: {"do":"press","id":"${close}"}`;
const HINT = (close: string) => `its popup stays open: choose a row in it, or ${CLOSE(close)}`;
/** For a hit list that takes no row. */
const SHOWS = (close: string) => `its popup stays open and only shows values (its OK is greyed out, SAP takes no row): ${CLOSE(close)}`;

/** A Web Dynpro app whose popup's buttons have no stable id: the view names each by its place (surfaces/webdynpro/view.ts wdaIds). */
const WDA_FACTS: WdaFacts = { wda: true, app: "/ZTEST/ORDER", config: "/ZTEST/ORDER", title: "Change Test Order 4711", language: "EN", client: "100", system: "", logon: false };
const wdaButton = (label: string): WdaControl => ({ sid: "", dom: `WD${label}`, kind: "button", label, states: [] });
const WDA_MAIN = { name: "main", title: "", controls: [{ sid: "f.v:form.inp_carrier", dom: "WD02", kind: "field", label: "Carrier", value: "", states: ["edit", "f4"] } as WdaControl] };
const wdaPage = (labels: string[]): WdaPage => ({ ms: 1, windows: [WDA_MAIN, { name: "popup1", title: "Carrier: Search", controls: labels.map(wdaButton) }] }) as WdaPage;
/** 15 buttons: the 13th, `popup1/btn[12]`, deletes; Cancel is `popup1/btn[14]`. */
const WDA_MANY = wdaPage(["Start Search", "Reset", "Settings", "Export", "Filter", "First", "Previous", "Next", "Last", "Select All", "Deselect All", "Sort", "Delete Entry", "OK", "Cancel"]);
const WDA_SCREEN = wdaView(WDA_FACTS, { ms: 1, windows: [WDA_MAIN] } as WdaPage);

describe("valueHelpNote: what an f4 answer adds when its value help stays open", () => {
  const f4 = { do: "f4" };
  test("SAP GUI hit list: the popup's Cancel, as the view names it", () => {
    expect(valueHelpNote(f4, MM03, MM03_HELP)).toBe(HINT("btn[12]"));
  });
  test("Web GUI value help: the Cancel of its toolbar, with the window when the view writes it", () => {
    expect(valueHelpNote(f4, BD87, BD87_HELP)).toBe(HINT("btnCLOSE"));
    const nested = `${BD87_HELP}\nWINDOW wnd[2]  "Restrict Value Range (1)"\ncrit1800  field  Status = ""  (edit)\nshell  toolbar  Find {wnd[2]/btnSEARCH}, Cancel {wnd[2]/btnCLOSE}`;
    // A search form has no rows yet.
    expect(valueHelpNote(f4, BD87_HELP, nested)).toBe('its popup stays open: choose in it, or close it before any step behind it: {"do":"press","id":"wnd[2]/btnCLOSE"}');
  });
  test("a Web GUI value help that takes no row (its OK greyed out) is not said to take one", () => {
    // WE20, FB03, SM59 and SE38's attributes in the field test: 5 answers. After two of them the agent chose a row:
    // one call failed ("key Enter was not sent ... btnCOPY, which is greyed out"), one did nothing ("SAP takes no
    // row from it").
    expect(valueHelpNote(f4, WE20, WE20_HELP)).toBe(SHOWS("btnCLOSE"));
    expect(valueHelpNote(f4, WE20, WE20_HELP.replace("Personal Value List {btnFAVGLOB}, Copy {btnCOPY}", "OK {btnCOPY}"))).toBe(SHOWS("btnCLOSE"));
    // The full view writes the OK on its own line.
    const full = [WE20, 'WINDOW wnd[1]  "Partner Type (1)"', "wnd[1]/shell/gridRESULT  grid  7 rows; columns: RCVPRT=Partn.Type", "  row 0: B", "wnd[1]/shell/gridRESULT/tbar/btnCOPY  button  Copy  (greyed out: SAP does not offer it now)", "wnd[1]/shell/tbar/btnCLOSE  button  Cancel"].join("\n");
    expect(valueHelpNote(f4, WE20, full)).toBe(SHOWS("wnd[1]/shell/tbar/btnCLOSE"));
    // An OK that SAP offers, and another button greyed out: a row can be chosen.
    expect(valueHelpNote(f4, WE20, WE20_HELP.replace(", Copy {btnCOPY}", "").replace("btnADDFAV  button  Insert in Personal List", "btnCOPY  button  Copy"))).toBe(HINT("btnCLOSE"));
    expect(valueHelpNote(f4, WE20, full.replace("  (greyed out: SAP does not offer it now)", ""))).toBe(HINT("wnd[1]/shell/tbar/btnCLOSE"));
    // Another button whose name only starts so (ME53N's "Copy Hierarchy") is not the hit list's OK.
    expect(valueHelpNote(f4, WE20, WE20_HELP.replace("{btnCOPY}", "{btnCOPYHIERARCHY}"))).toBe(HINT("btnCLOSE"));
  });
  test("Fiori: nothing, the answer has its own line for the page behind a dialog", () => {
    expect(valueHelpNote(f4, PAY, PAY_HELP)).toBe("");
    // A popover closes by itself when the agent acts elsewhere.
    expect(valueHelpNote(f4, PAY, `${PAY}\nPOPUP Popover #pop "Available Values":\n  Table #t "Items": columns: Value\n  Button #close "Close"`)).toBe("");
  });
  test("Web Dynpro: nothing, a popup's btn[12] is its 13th button without a stable id and no F12", () => {
    const many = wdaView(WDA_FACTS, WDA_MANY);
    expect(many).toContain('WINDOW popup1  "Carrier: Search"');
    expect(many).toContain("popup1/btn[12]  button  Delete Entry");
    expect(many).toContain("popup1/btn[14]  button  Cancel");
    expect(valueHelpNote(f4, WDA_SCREEN, many)).toBe("");
    // The usual value help of Web Dynpro (OK, Cancel), and one whose Cancel has a stable id.
    expect(valueHelpNote(f4, WDA_SCREEN, wdaView(WDA_FACTS, wdaPage(["OK", "Cancel"])))).toBe("");
    expect(valueHelpNote(f4, WDA_SCREEN, `${WDA_SCREEN}\nWINDOW popup1  "Carrier: Search"\nbtn_ok  button  OK\nbtnCLOSE  button  Cancel`)).toBe("");
  });
  test("only the window in front, and only its own F12 or btnCLOSE", () => {
    // A Web GUI message above the SAP screen is in front of the value help: nothing of the value help takes a press.
    expect(valueHelpNote(f4, MM03, `${MM03_HELP}\nWINDOW browser  "Message"  (a Web GUI message above the SAP screen; the SAP screen does not react until it is closed)`)).toBe("");
    // An id that only ends in those letters is another control.
    expect(valueHelpNote(f4, MM03, MM03_HELP.replace("btn[12]  button  Cancel (F12)", "usr/subbtn[12]  button  Delete"))).toBe("");
    expect(valueHelpNote(f4, BD87, BD87_HELP.replace("shell  toolbar  Find {btnSEARCH}, Cancel {btnCLOSE}", "usr/xbtnCLOSE  button  Close Period"))).toBe("");
  });
  test("the SAP GUI reader's own view of a hit list (the f4 fixture), compact and full", () => {
    const full = readFileSync(new URL("../surfaces/sapgui/fixtures/expected/f4.txt", import.meta.url), "utf8").replace(/\n$/, "");
    const lines = full.split("\n");
    const screen = lines.slice(0, lines.findIndex((l) => l.startsWith("WINDOW wnd[1]"))).join("\n");
    expect(valueHelpNote(f4, compact(screen), compact(full))).toBe(HINT("btn[12]"));
    // The full view writes the hit list as its labels, and the button by its whole id.
    expect(valueHelpNote(f4, screen, full)).toBe('its popup stays open: choose in it, or close it before any step behind it: {"do":"press","id":"wnd[1]/tbar[0]/btn[12]"}');
  });
  test("the full view's ids are taken as written", () => {
    const full = MM03_HELP.replace("btn[12]  button  Cancel (F12)", "wnd[1]/tbar[0]/btn[12]  button  Cancel   (F12)");
    expect(valueHelpNote(f4, MM03, full)).toBe(HINT("wnd[1]/tbar[0]/btn[12]"));
  });
  test("nothing to say: no popup, the popup from before, one without a Cancel, another action", () => {
    expect(valueHelpNote(f4, MM03, MM03)).toBe("");
    expect(valueHelpNote(f4, MM03_HELP, MM03_HELP)).toBe("");
    // SAP's answer to the f4 ("Information", Continue only): no value help, and its own text says what it is.
    expect(valueHelpNote(f4, MM03, `${MM03}\nWINDOW wnd[1]  "Information"\ntxtMESSTXT1  field   = "No values found"  (read-only)\nbtn[0]  button  Continue (Enter)`)).toBe("");
    expect(valueHelpNote({ do: "press" }, MM03, MM03_HELP)).toBe("");
    // A Cancel SAP shows greyed out is not offered.
    expect(valueHelpNote(f4, BD87, BD87_HELP.replace("Cancel {btnCLOSE}", "Cancel {btnCLOSE} (greyed out)"))).toBe("");
    expect(valueHelpNote(f4, MM03, MM03_HELP.replace("btn[12]  button  Cancel (F12)", "tbar[0]  toolbar  Copy {btn[0]} (Enter), Cancel {btn[12]} (F12) (greyed out)"))).toBe("");
    expect(valueHelpNote(f4, MM03, MM03_HELP.replace("btn[12]  button  Cancel (F12)", "tbar[0]  toolbar  Copy {btn[0]} (Enter), Cancel {btn[12]} (F12)"))).toBe(HINT("btn[12]"));
    expect(valueHelpNote(f4, MM03, MM03_HELP.replace("Cancel (F12)", "Cancel (F12)  (greyed out: SAP does not offer it now)"))).toBe("");
  });
});

describe("the call the hint names runs with writes off, and a write on the same screen does not (each surface's own judge)", () => {
  const off = policyFromEnv({ SAP_WRITE: "off" });
  test("SAP GUI: the hit list's btn[12] is the popup's Cancel; Save behind it stays refused", () => {
    const s = sapguiScreen("f4");
    const close = normalizeAction({ do: "press", id: "btn[12]" });
    const target = resolve(s, "btn[12]");
    expect(target?.id).toBe("wnd[1]/tbar[0]/btn[12]");
    const judged = sapguiAssess(s, close, target);
    expect(judged.risk).toBe("navigate");
    expect(decide(off, close, judged)).toEqual({ run: true });
    const save = normalizeAction({ do: "press", id: "wnd[0]/tbar[0]/btn[11]" });
    expect(decide(off, save, sapguiAssess(s, save, resolve(s, "wnd[0]/tbar[0]/btn[11]"))).run).toBe(false);
  });
  test("Web GUI: the value help's btnCLOSE; Save behind it stays refused", () => {
    const view = [
      "TRANSACTION MM02  PROGRAM SAPLMGMM  SCREEN 4004  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "Change Material M-08 (Trading goods)"',
      "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
      'wnd[0]/usr/ctxtMARA-MATKL  field  Material Group = "001"  (edit)',
      'WINDOW wnd[1]  "Material Group (1)"',
      "wnd[1]/shell/gridRESULT  grid  448 rows; columns: MATKL=Matl Group | WGBEZ=Material Group Desc.",
      "  row 0: 001 | Metal processing",
      "wnd[1]/shell/btnSEARCH  button  Find",
      "wnd[1]/shell/tbar/btnCLOSE  button  Cancel",
    ].join("\n");
    // The hint takes the id as this view writes it.
    expect(valueHelpNote({ do: "f4" }, view.split("\nWINDOW wnd[1]")[0] ?? "", view)).toBe(HINT("wnd[1]/shell/tbar/btnCLOSE"));
    const close = normalizeAction({ do: "press", id: "wnd[1]/shell/tbar/btnCLOSE" });
    const judged = webguiAssess(close, view, [], { language: "EN" });
    expect(judged.risk).not.toBe("commit");
    expect(decide(off, close, judged)).toEqual({ run: true });
    const save = normalizeAction({ do: "press", id: "wnd[0]/tbar[0]/btn[11]" });
    expect(decide(off, save, webguiAssess(save, view, [], { language: "EN" })).run).toBe(false);
  });
  test("Web Dynpro: the button the F12 rule would name is a write by its judge, so no hint names it", () => {
    // Review of #339: the hint named popup1/btn[12] ("Delete Entry"). With writes on that press runs; with writes off
    // it is refused, a failed call the hint caused.
    const press = normalizeAction({ do: "press", id: "popup1/btn[12]" });
    const judged = assessWda(press, WDA_MANY, {});
    expect(judged.risk).toBe("commit");
    expect(decide(off, press, judged, false, "webdynpro").run).toBe(false);
    expect(decide(policyFromEnv({ SAP_WRITE: "on" }), press, judged, false, "webdynpro")).toEqual({ run: true });
    expect(valueHelpNote({ do: "f4" }, WDA_SCREEN, wdaView(WDA_FACTS, WDA_MANY))).toBe("");
  });
});

async function serve(name: SurfaceName, env: Record<string, string> = { SAP_WRITE: "off" }) {
  const surface = new FakeSurface(name);
  const { server } = createServer({ policy: policyFromEnv(env), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (args: Record<string, unknown>) => {
    const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { ...r, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  return { surface, call };
}

describe("sap_act f4: the answer names how to close the value help it left open", () => {
  /** A session whose f4 opens `help` over `screen`, and whose press of `close` (or a row) closes it. */
  const session = (surface: FakeSurface, info: { id: string; transaction: string }, screen: string, help: string, close: string) =>
    surface.add({ ...info, system: "XYZ", client: "100" }, {
      view: screen,
      actNote: (a) => (a.do === "f4" ? `f4 ${String(a.id)}` : `${a.do} ${String(a.id ?? "")}`.trim()),
      onAct: (a, s) => {
        if (a.do === "f4") s.view = help;
        else if (a.do === "press" && String(a.id).endsWith(close)) s.view = screen;
        else if (a.do === "dblclick") s.view = screen;
      },
    });

  test("SAP GUI, the MM03 call of the field test: the hint, then the batch it makes possible", async () => {
    const { surface, call } = await serve("sapgui");
    session(surface, { id: "s1", transaction: "MM03" }, MM03, MM03_HELP, "btn[12]");
    const r = await call({ actions: [{ do: "f4", id: "ctxtMARC-DISPO" }, { do: "look" }] });
    expect(r.isError).toBeFalsy();
    expect(r.text).toContain(`1. f4 ctxtMARC-DISPO (${HINT("btn[12]")})`);
    // Nothing was closed for the agent: the value help is on the screen of the answer.
    expect(r.text).toContain('WINDOW wnd[1]  "MRP Controller 42 Entries"');
    expect(surface.acts().map((a) => a.do)).toEqual(["f4"]);
    // The call the field test's agent sent after its failed one: close, then the tab.
    const next = await call({ actions: [{ do: "press", id: "btn[12]" }, { do: "select", id: "tabpSP13" }] });
    expect(next.isError).toBeFalsy();
    expect(next.text).toStartWith("Ran 2 actions.");
  });

  test("one action, not a batch: the same hint", async () => {
    const { surface, call } = await serve("webgui");
    session(surface, { id: "w1", transaction: "BD87" }, BD87, BD87_HELP, "btnCLOSE");
    const r = await call({ do: "f4", id: "ctxtSX_STATU-LOW" });
    expect(r.isError).toBeFalsy();
    expect(r.text).toContain(`f4 ctxtSX_STATU-LOW (${HINT("btnCLOSE")})`);
  });

  test("a value help that takes no row: the hint does not say to choose one", async () => {
    const { surface, call } = await serve("webgui");
    session(surface, { id: "w1", transaction: "WE20" }, WE20, WE20_HELP, "btnCLOSE");
    const r = await call({ actions: [{ do: "f4", id: "ctxtVEDI_TDPP1-PARTYP" }] });
    expect(r.isError).toBeFalsy();
    expect(r.text).toContain(`1. f4 ctxtVEDI_TDPP1-PARTYP (${SHOWS("btnCLOSE")})`);
    expect(r.text).not.toContain("choose");
  });

  test("Fiori: the answer says once that the page waits for the dialog, in its own line", async () => {
    const { surface, call } = await serve("fiori");
    session(surface, { id: "f1", transaction: "Customer-postPayment" }, PAY, PAY_HELP, "cancel");
    for (const args of [{ actions: [{ do: "f4", id: "companyInput-input" }] }, { do: "f4", id: "companyInput-input" }]) {
      const r = await call(args);
      expect(r.isError).toBeFalsy();
      expect(r.text).toContain("f4 companyInput-input\n");
      expect(r.text).toContain("(the page behind the popup: 10 lines, not repeated here; close the popup to work on it)");
      expect(r.text.match(/close/g)).toHaveLength(1);
      expect(r.text).not.toContain("stays open");
      await call({ do: "press", id: "cancel" });
    }
  });

  test("Web Dynpro: no hint, whatever the popup's buttons are numbered", async () => {
    const { surface, call } = await serve("webdynpro", { SAP_WRITE: "on" });
    session(surface, { id: "d1", transaction: "/ZTEST/ORDER" }, WDA_SCREEN, wdaView(WDA_FACTS, WDA_MANY), "btn[14]");
    const r = await call({ actions: [{ do: "f4", id: "inp_carrier" }] });
    expect(r.isError).toBeFalsy();
    expect(r.text).toContain("popup1/btn[12]  button  Delete Entry");
    expect(r.text).toContain("1. f4 inp_carrier\n");
    expect(r.text).not.toContain("stays open");
    expect(r.text).not.toContain('"id":"popup1/btn[12]"');
  });

  test("a batch that chose a row, closed the value help, or went on in it, gets no hint", async () => {
    const { surface, call } = await serve("sapgui");
    session(surface, { id: "s1", transaction: "MM03" }, MM03, MM03_HELP, "btn[12]");
    const chose = await call({ actions: [{ do: "f4", id: "ctxtMARC-DISPO" }, { do: "dblclick", id: "usr", row: 3 }] });
    expect(chose.text).toStartWith("Ran 2 actions.");
    expect(chose.text).not.toContain("stays open");
    const closed = await call({ actions: [{ do: "f4", id: "ctxtMARC-DISPO" }, { do: "press", id: "btn[12]" }] });
    expect(closed.text).toStartWith("Ran 2 actions.");
    expect(closed.text).not.toContain("stays open");
    // A step in the value help after the f4 (Restrict Values): the agent works in it, and the hint is not for it.
    const within = await call({ actions: [{ do: "f4", id: "ctxtMARC-DISPO" }, { do: "press", id: "btn[17]" }] });
    expect(within.text).toStartWith("Ran 2 actions.");
    expect(within.text).toContain('WINDOW wnd[1]  "MRP Controller 42 Entries"');
    expect(within.text).not.toContain("stays open");
  });

  test("the BD87 call of the field test, f4 then a step behind the value help: the batch stops, and the f4's line says how to go on", async () => {
    const { surface, call } = await serve("webgui");
    session(surface, { id: "w1", transaction: "BD87" }, BD87, BD87_HELP, "btnCLOSE");
    const r = await call({ actions: [{ do: "f4", id: "ctxtSX_STATU-LOW" }, { do: "f4", id: "ctxtSX_MESTY-LOW" }] });
    expect(r.isError).toBeFalsy();
    expect(r.text).toStartWith('Ran 1 of 2 actions. Stopped: after action 1, a popup opened ("Status of IDoc (1)"). Action 2 did not run.');
    expect(r.text).toContain(`1. f4 ctxtSX_STATU-LOW (${HINT("btnCLOSE")})`);
    expect(surface.acts()).toHaveLength(1);
  });

  test("an f4 that opens nothing says nothing more", async () => {
    const { surface, call } = await serve("webgui");
    surface.add({ id: "w1", system: "XYZ", client: "100", transaction: "BD87" }, { view: BD87, actNote: (a) => `value help on ${String(a.id)}` });
    const r = await call({ actions: [{ do: "f4", id: "ctxtSX_STATU-LOW" }] });
    expect(r.text).toContain("1. value help on ctxtSX_STATU-LOW");
    expect(r.text).not.toContain("stays open");
  });
});
