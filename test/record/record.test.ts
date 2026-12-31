import { describe, expect, test } from "bun:test";
import { lstat, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { Registry } from "../../src/session/registry.js";
import { Ledger, stateHome } from "../../src/act/ledger.js";
import { checksCommand, exportCommand, importCommand, replayCommand } from "../../src/cli/record.js";
import { registerCodeTools } from "../../src/mcp/code-tools.js";
import { exportSapTs, exportTest, TARGET_NAMES, toCalm } from "../../src/record/export/index.js";
import { tsString } from "../../src/record/export/playwright.js";
import { vbsString, vkeyNumber } from "../../src/record/export/vbs.js";
import { fill, FORMAT, inputsOf, parseTest, type SapTest, sameControl, serializeTest, slug, withVariable } from "../../src/view/format.js";
import { readReceipt as readReceiptOf } from "../../src/record/receipts.js";
import { hints, Recorder, recorderOptionsFromEnv, stepLine } from "../../src/record/recorder.js";
import { detour, junit, replay, replayAll, resultText, slowerNote, type StepResult } from "../../src/record/replay.js";
import { locate, parseScreen, withoutUser } from "../../src/view/screen.js";
import { tidy } from "../../src/record/tidy.js";
import { registerRecordTools } from "../../src/mcp/record-tools.js";
import { connect } from "../../src/sdk/index.js";
import { createServer } from "../../src/mcp/server.js";
import { onFakeClock } from "../helpers/advancing-fake-clock.js";
import { DETAILS, FAKE_PNG, FakeSap } from "../helpers/record-fakes.js";
import { messyRun } from "../helpers/tidy-fixtures.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();

/** Makes a link; false on Windows without the right to make one (EPERM): the test then has nothing to check. */
async function linked(target: string, path: string, type?: "dir"): Promise<boolean> {
  try {
    await symlink(target, path, type);
    return true;
  } catch (e) {
    if (process.platform === "win32" && (e as NodeJS.ErrnoException).code === "EPERM") return false;
    throw e;
  }
}

const SCREEN = [
  "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM ABA (800) host",
  'WINDOW wnd[0]  "Display Standard Order 19097: Overview"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[1]/btn[5]  button  Display document flow (F5)",
  'wnd[0]/usr/subHEAD:SAPMV45A:4021/ctxtVBAK-VBELN  field  Standard Order = "19097"  (read-only)',
  'wnd[0]/usr/subHEAD:SAPMV45A:4021/txtVBAK-NETWR  field  Net value = "2.500,00"  (read-only)',
  "wnd[0]/usr/subHEAD:SAPMV45A:4021/chkVBAK-AUTLF  checkbox  [x] Complete dlv.",
  "wnd[0]/usr/tabsTAXI/tabpT\\01  tab  Sales (selected)",
  "wnd[0]/usr/tabsTAXI/tabpT\\02  tab  Item overview",
  'wnd[0]/usr/tabsTAXI/tabpT\\01/cmbVBAK-LIFSK  dropdown  Delivery block = "01" Credit limit  options: 01:Credit limit',
  'wnd[0]/usr/tabsTAXI/tabpT\\01/tblITEMS  table  rows 5 (visible 5) "All items"; columns: Item | Material | Order Quantity',
  'wnd[0]/usr/tabsTAXI/tabpT\\01/tblITEMS/ctxtRV45A-MABNR[1,0]  field   = "M-08"  (read-only)',
  "wnd[0]/sbar  status  S: Order 19097 has been saved",
  "mbar  menubar  Sales document {menu[0]}",
].join("\n");

describe("reading a screen from its text view", () => {
  const s = parseScreen(SCREEN);
  test("header, top window title and status bar", () => {
    expect([s.transaction, s.program, s.screen, s.system, s.title]).toEqual(["VA03", "SAPMV45A", "4001", "ABA (800) host", "Display Standard Order 19097: Overview"]);
    expect(s.status).toEqual({ type: "S", text: "Order 19097 has been saved" });
  });
  test("a control's label and value, by kind", () => {
    const of = (id: string) => {
      const c = locate(s, id)?.control;
      return [c?.type, c?.label, c?.value];
    };
    expect(of("txtVBAK-NETWR")).toEqual(["field", "Net value", "2.500,00"]);
    expect(of("chkVBAK-AUTLF")).toEqual(["checkbox", "Complete dlv.", "true"]);
    expect(of("tabpT\\01")).toEqual(["tab", "Sales", "selected"]);
    expect(of("tabpT\\02")).toEqual(["tab", "Item overview", ""]);
    expect(of("cmbVBAK-LIFSK")).toEqual(["dropdown", "Delivery block", "01"]);
    // A table cell takes its column's title.
    expect(of("ctxtRV45A-MABNR[1,0]")).toEqual(["field", "Material, row 1", "M-08"]);
  });
  test("a compact view's header: the system without the user", () => {
    const c = parseScreen('TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM ABA (800)  USER JDOE\nWINDOW wnd[0]  "Display"');
    expect([c.transaction, c.program, c.screen, c.system]).toEqual(["VA03", "SAPMV45A", "4001", "ABA (800)"]);
  });
  test("a stored view names no logon user: recordings and run reports are shared", () => {
    expect(withoutUser('TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM ABA (800)  USER JDOE\nWINDOW wnd[0]  "Display"')).toBe('TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM ABA (800)\nWINDOW wnd[0]  "Display"');
    // DIAG's header goes on with MODE.
    expect(withoutUser("TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM ABA (800)  USER JDOE  MODE 0")).toBe("TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM ABA (800)  MODE 0");
    // A field that says USER is not the header.
    const body = 'TRANSACTION SU01  PROGRAM SAPLSUU5  SCREEN 50  SYSTEM ABA (800)\nwnd[0]/usr/ctxtSUID_ST_BNAME-BNAME  field  User = "X  USER Y"';
    expect(withoutUser(body)).toBe(body);
  });
  test("the title is the popup's while one is open", () => {
    const p = parseScreen(`${SCREEN}\nWINDOW wnd[1]  "Information"\nwnd[1]/usr/txtMESSTXT1  label  No data`);
    expect(p.title).toBe("Information");
  });
  test("the logon screen is recognised", () => {
    expect(parseScreen('TRANSACTION   PROGRAM SAPMSYST  SCREEN \nWINDOW wnd[0]  "SAP"\nNOTE this is the SAP logon screen. Log on yourself.').logon).toBe(true);
  });
  test("Fiori: the intent, and toasts as the status", () => {
    const f = parseScreen('FIORI  SalesOrder-display  system S4H/100  user X\n  Button "Go" id=btnGo\nTOAST "Sales order 12 saved"');
    expect([f.transaction, f.system, f.status?.text]).toEqual(["SalesOrder-display", "S4H/100", "Sales order 12 saved"]);
  });
});

describe("the views' newer notes, each read as what it is", () => {
  const head = 'TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100)\nWINDOW wnd[0]  "Change Synthetic Order"';
  const of = (p: ReturnType<typeof parseScreen>, id: string) => {
    const c = locate(p, id)?.control;
    return [c?.type, c?.label, c?.value];
  };

  test("scripting: greyed out, required, selected, an icon, a dropdown's entries, columns off screen, ABAP editor lines", () => {
    const p = parseScreen(
      [
        head,
        "wnd[0]/usr/btnBT_POST  button  Post  (greyed out: SAP does not offer it now)",
        'wnd[0]/usr/ctxtZHDR-KUNNR  field  Sold-to = ""  (edit)  required',
        'wnd[0]/usr/cmbZHDR-TYPE  dropdown  Type = "B" Bulk  (edit)  required  2 options: A:Single, B:Bulk',
        "wnd[0]/usr/tabsTS/tabpT\\01  tab  Sales (selected)",
        'wnd[0]/usr/lblICON_STATUS  label  icon "Processed"',
        "wnd[0]/usr/tblZITEMS  table  rows 3 (visible 3); off screen: columns 2-3; columns: Item | Material | Plant | Batch",
        'wnd[0]/usr/tblZITEMS/txtZPOS-CHARG[3,0]  field   = "B1"  (read-only)',
        "wnd[0]/usr/cntlEDIT/shellcont/shell  abap-editor  2 lines, cursor 1:1; lines 1 to 2",
        "  line 1: REPORT zdemo.",
        "  line 2: WRITE 'x'.",
      ].join("\n"),
    );
    expect(of(p, "btnBT_POST")).toEqual(["button", "Post", "Post  (greyed out: SAP does not offer it now)"]);
    expect(of(p, "ctxtZHDR-KUNNR")).toEqual(["field", "Sold-to", ""]);
    expect(of(p, "cmbZHDR-TYPE")).toEqual(["dropdown", "Type", "B"]);
    expect(of(p, "tabpT\\01")).toEqual(["tab", "Sales", "selected"]);
    // An icon says what its tooltip says, and is not a label of anything.
    expect(of(p, "lblICON_STATUS")).toEqual(["icon", "", "Processed"]);
    expect(of(p, "txtZPOS-CHARG[3,0]")).toEqual(["field", "Batch, row 1", "B1"]);
    // The editor's lines are its content, not controls.
    expect(p.controls.map((c) => c.type)).toEqual(["button", "field", "dropdown", "tab", "icon", "table", "field", "abap-editor"]);
  });

  test("scripting: a bare name means the field, not the icon beside it", () => {
    const p = parseScreen([head, 'wnd[0]/usr/lblICON_STATUS  label  icon "Released"', 'wnd[0]/usr/txtICON_STATUS  field  Status = "R"  (read-only)'].join("\n"));
    expect(locate(p, "ICON_STATUS")?.control.type).toBe("field");
  });

  test("Web GUI: columns on screen, a tab's notes, a dropdown's entries, a text editor's lines, the cursor", () => {
    const p = parseScreen(
      [
        head,
        'wnd[0]/usr/tblZITEMS  table  rows 3 (visible 3) "All items"; columns on screen: 1-2; columns: Item | Material | Plant',
        'wnd[0]/usr/tblZITEMS/ctxtZPOS-WERKS[2,1]  field   = "1000"  (read-only)',
        'wnd[1]/usr/tabsG_SELONETABSTRIP/tabpTAB001  tab  Material by description  (closed: "select" opens it and shows its fields)  (1 of 3 search helps: "combo" on this id lists them, with "key" chooses one)',
        'wnd[1]/usr/tabsG_SELONETABSTRIP/tabpTAB002  tab  Material by plant (selected)  (1 of 3 search helps: "combo" on this id lists them, with "key" chooses one)',
        'wnd[0]/usr/cmbZHDR-TYPE  dropdown  Type = "A" Single  (edit)  2 options: A:Single, B:Bulk',
        'wnd[0]/usr/ctxtZHDR-KUNNR  field  Sold-to = "2200"  (edit)  required  (cursor here)',
        "wnd[0]/usr/cntlTEXT/shellcont/shell  text-editor  2 lines",
        "  line 1: Deliver to gate 1",
        "  line 2: before noon",
      ].join("\n"),
    );
    expect(of(p, "ctxtZPOS-WERKS[2,1]")).toEqual(["field", "Plant, row 2", "1000"]);
    expect(of(p, "tabpTAB001")).toEqual(["tab", "Material by description", ""]);
    expect(of(p, "tabpTAB002")).toEqual(["tab", "Material by plant", "selected"]);
    expect(of(p, "cmbZHDR-TYPE")).toEqual(["dropdown", "Type", "A"]);
    expect(of(p, "ctxtZHDR-KUNNR")).toEqual(["field", "Sold-to", "2200"]);
    expect(p.controls.map((c) => c.type)).toEqual(["table", "field", "tab", "tab", "dropdown", "field", "text-editor"]);
  });

  test("Fiori: the SHELL line, (f4), ~ handles and a Web Dynpro frame give no controls; the header and toasts are read", () => {
    const f = parseScreen(
      [
        "FIORI  SalesOrder-create  system S4H/100  user X",
        "SHELL #backBtn Back | #homeBtn Home | #meAreaHeaderButton Profile",
        '  Input #~soldTo "Sold-To Party": "" (required) (f4)',
        '  Button #~save "Save"',
        "FRAME Web Dynpro app ZAPP: not read (this server reads UI5 and SAP GUI for HTML, not Web Dynpro); nothing in it can be acted on. sap_screenshot shows it.",
        'TOAST "Draft saved"',
      ].join("\n"),
    );
    expect([f.transaction, f.system, f.status?.text, f.controls.length, f.method]).toEqual(["SalesOrder-create", "S4H/100", "Draft saved", 0, undefined]);
  });
});

describe("finding a control again", () => {
  const s = parseScreen(SCREEN);
  test("by its recorded id, or by a short id", () => {
    expect(locate(s, "wnd[0]/usr/subHEAD:SAPMV45A:4021/txtVBAK-NETWR")?.by).toBe("exact");
    expect(locate(s, "txtVBAK-NETWR")?.by).toBe("exact");
  });
  test("by its last segment when the subscreen around it changed", () => {
    const l = locate(s, "wnd[0]/usr/subOTHER:SAPMV45A:9999/txtVBAK-NETWR");
    expect([l?.by, l?.control.id]).toEqual(["segment", "wnd[0]/usr/subHEAD:SAPMV45A:4021/txtVBAK-NETWR"]);
  });
  test("by its field name when the control type changed (txt to ctxt)", () => {
    expect(locate(s, "wnd[0]/usr/ctxtVBAK-NETWR")?.by).toBe("name");
  });
  test("a numbered button elsewhere is another button, not a moved one", () => {
    expect(locate(s, "wnd[0]/tbar[1]/btn[3]")).toBeUndefined();
    expect(locate(s, "wnd[1]/tbar[0]/btn[5]")).toBeUndefined();
  });
  test("an unknown control is not found", () => {
    expect(locate(s, "wnd[0]/usr/ctxtVBAK-XXXXX")).toBeUndefined();
  });
  test("a bare field name finds the field, not its label (SAP GUI for Windows lists both)", () => {
    const g = parseScreen(
      [
        "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001",
        'WINDOW wnd[0]  "Display Standard Order 4969: Overview"',
        "wnd[0]/usr/subSUBSCREEN_HEADER:SAPMV45A:4021/lblVBAK-NETWR  label  Net value",
        'wnd[0]/usr/subSUBSCREEN_HEADER:SAPMV45A:4021/txtVBAK-NETWR  field  Net value = "5.500,00"  (read-only)',
      ].join("\n"),
    );
    expect(locate(g, "VBAK-NETWR")?.control.value).toBe("5.500,00");
    expect(locate(g, "lblVBAK-NETWR")?.control.type).toBe("label");
  });
});

describe("variables", () => {
  test("a value becomes a variable only where it stands alone", () => {
    expect(withVariable("Order 19097 saved, not 219097 or 19097X", "order", "19097")).toBe("Order ${order} saved, not 219097 or 19097X");
    expect(withVariable("2.500,00", "v", "2.500,00")).toBe("${v}");
  });
  test("an unknown variable is an error, never an empty string", () => {
    expect(fill("a ${x} b", { x: "1" })).toBe("a 1 b");
    expect(() => fill("${y}", {})).toThrow("variable ${y} has no value");
  });
  test("a file name cannot leave the directory", () => {
    expect(slug("../../etc/passwd")).toBe("etc-passwd");
    expect(() => slug("../..")).toThrow();
  });
  test("a file with an action the server would refuse is refused", () => {
    const t = { format: FORMAT, name: "x", recorded: { at: "now", surface: "webgui" }, start: {}, variables: {}, steps: [{ action: { do: "eval", id: "x" } }] };
    expect(() => parseTest(JSON.stringify(t))).toThrow("step 1");
    expect(() => parseTest("{}")).toThrow(`not a ${FORMAT} file`);
  });
});

describe("a step's target", () => {
  const file = (...steps: unknown[]) => JSON.stringify({ format: FORMAT, name: "x", recorded: { at: "now", surface: "webgui" }, start: {}, variables: {}, steps });
  test("must be the control the action acts on: a target that says Back on a press of Save is refused", () => {
    const save = { do: "press", id: "wnd[0]/tbar[0]/btn[11]" };
    const back = { id: "wnd[0]/tbar[0]/btn[3]", type: "button", label: "Back (F3)" };
    expect(() => parseTest(file({ action: { do: "okcode", value: "/nZA01" } }, { action: save, target: back }))).toThrow(
      'step 2: target "wnd[0]/tbar[0]/btn[3]" is not the control the action acts on ("wnd[0]/tbar[0]/btn[11]"). Correct target.id or remove target.',
    );
    expect(() => parseTest(file({ action: { do: "press", id: "btn[11]" }, target: back }))).toThrow('target "wnd[0]/tbar[0]/btn[3]" is not the control the action acts on ("btn[11]")');
    expect(() => parseTest(file({ action: { do: "key", key: 11 }, target: back }))).toThrow('step 1: target "wnd[0]/tbar[0]/btn[3]" names a control, and the step\'s action names none. Remove target.');
    expect(() => parseTest(file({ target: back }))).toThrow("names a control");
    expect(parseTest(file({ action: save, label: "x" })).steps[0]?.target).toBeUndefined();
  });
  test("by the rules a replay finds a control by: the same id, a tail, the same named segment or field name; a numbered control by its id or a tail only", () => {
    const same: [string, string][] = [
      ["wnd[0]/usr/ctxtZORD-VBELN", "wnd[0]/usr/ctxtZORD-VBELN"],
      ["wnd[0]/usr/subHEAD:SAPMZA03:0301/ctxtZORD-VBELN", "ctxtZORD-VBELN"], // the recorder: a short id typed, the full id found
      ["wnd[0]/usr/subA:P:1/ctxtX", "wnd[0]/usr/subB:P:2/ctxtX"], // the same last segment
      ["wnd[0]/usr/ctxtZORD-VBELN", "txtZORD-VBELN"], // the same field name
      ["wnd[0]/usr/ctxtZORD-VBELN", "ZORD-VBELN"],
      ["wnd[0]/tbar[1]/btn[8]", "btn[8]"],
      ["btn[8]", "wnd[0]/tbar[1]/btn[8]"],
      ["{SPOP1}", "{SPOP1}"],
    ];
    for (const [target, id] of same) expect([target, id, sameControl(target, id)]).toEqual([target, id, true]);
    const other: [string, string][] = [
      ["wnd[0]/tbar[0]/btn[3]", "wnd[0]/tbar[0]/btn[11]"],
      ["wnd[0]/tbar[0]/btn[0]", "wnd[1]/tbar[0]/btn[0]"], // the same number in another window
      ["wnd[0]/usr/ctxtZORD-VBELN", "ctxtZORD-KUNNR"],
      ["wnd[0]/usr/ctxtX", "ctxtXY"],
    ];
    for (const [target, id] of other) expect([target, id, sameControl(target, id)]).toEqual([target, id, false]);
    const step = (target: string, id: string) => ({ action: { do: "set", id, value: "1" }, target: { id: target } });
    expect(parseTest(file(step("wnd[0]/usr/subA:P:1/ctxtX", "ctxtX"), step("wnd[0]/usr/ctxtZORD-VBELN", "txtZORD-VBELN"))).steps.length).toBe(2);
  });
  test("recordings as the recorder, tidy and the example write them parse as they are, so every export stays the same", async () => {
    const example = await readFile(join(import.meta.dir, "../..", "examples", "recorded-test", "va03-display-order.saptest.json"), "utf8");
    const { test: made } = await recordCreateAndDisplay();
    const messy = await messyRun();
    for (const json of [example, serializeTest(made), serializeTest(messy), serializeTest(tidy(messy).test)]) {
      const raw = JSON.parse(json) as SapTest;
      const parsed = parseTest(json);
      expect(parsed).toEqual(raw);
      for (const to of TARGET_NAMES) expect(exportTest(parsed, to).text).toBe(exportTest(raw, to).text);
    }
  });
});

// ---- recording through the MCP server ---------------------------------------

async function setup(env: Record<string, string> = {}, sap = new FakeSap(), state?: string) {
  const dir = await tmp("saprec-");
  const record = recorderOptionsFromEnv({ SAP_RECORD_DIR: dir, ...env }, "test");
  record.now = () => new Date("2026-01-02T03:04:05Z");
  const policy = policyFromEnv({ SAP_WRITE: "off", ...env });
  const { server } = createServer({ recordTools: true, policy, surfaces: [sap], record, pollMs: 5, state });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const act = (action: Record<string, unknown>) => call("sap_act", { action });
  const rec = (op: string, more: Record<string, unknown> = {}) => call("sap_record", { op, ...more });
  const file = async (name: string) => parseTest(await readFile(join(dir, name), "utf8"));
  return { sap, dir, policy, call, act, rec, file };
}

/** Records "create an order, then display it" and returns the test. */
/** The receipt of the recording as it is in the file now. */
const readReceipt = async (state: string, path: string) => readReceiptOf(state, path, parseTest(await readFile(path, "utf8")));

async function recordCreateAndDisplay(env: Record<string, string> = { SAP_WRITE: "on" }, state?: string) {
  const s = await setup(env, new FakeSap(), state);
  await s.rec("start", { name: "Create and display" });
  await s.act({ do: "okcode", value: "/nZA01" });
  await s.act({ do: "set", id: "ctxtZORD-KUNNR", value: "2200" });
  await s.act({ do: "set", id: "txtZORD-MENGE", value: "7" });
  await s.act({ do: "key", key: 0 });
  await s.act({ do: "key", key: 11 });
  await s.rec("assert", { check: "status", contains: "has been saved" });
  await s.rec("capture", { name: "order", from: "status", pattern: "Order (\\d+)" });
  await s.act({ do: "okcode", value: "/nZA03" });
  await s.act({ do: "set", id: "ctxtZORD-VBELN", value: "5001" });
  await s.act({ do: "key", key: 0 });
  await s.rec("assert", { check: "field", id: "ctxtZORD-KUNNR", equals: "2200" });
  await s.act({ do: "select", id: "tabpT\\02" });
  await s.rec("assert", { check: "field", id: "txtZPOS-MENGE[2,0]" });
  await s.rec("variable", { name: "customer", value: "2200", description: "a customer of sales area 1000" });
  const stop = await s.rec("stop");
  return { ...s, stop, test: await s.file("create-and-display.saptest.json") };
}

describe("sap_record", () => {
  test("nothing is recorded before start, and the tool says so", async () => {
    const { act, rec, dir } = await setup();
    await act({ do: "okcode", value: "/nZA03" });
    expect((await rec("status")).text).toContain("No recording is on");
    expect((await rec("assert", { check: "title", contains: "x" })).error).toBe(true);
    expect(await readdir(dir)).toEqual([]);
  });

  test("each action that works is a step, with the control, the screens and the status bar", async () => {
    const { test: t, stop } = await recordCreateAndDisplay();
    expect(t.recorded).toEqual({ at: "2026-01-02T03:04:05.000Z", by: "test", surface: "webgui", system: "ABA", client: "800", actor: "agent" });
    expect(t.steps.length).toBe(9);
    expect(t.steps[1]).toMatchObject({
      action: { do: "set", id: "ctxtZORD-KUNNR", value: "${customer}" },
      target: { id: "wnd[0]/usr/ctxtZORD-KUNNR", type: "field", label: "Customer" },
      risk: "navigate",
      on: { transaction: "ZA01", program: "SAPMZA01", screen: "100" },
    });
    expect(t.steps[4]).toMatchObject({ action: { do: "key", key: 11 }, risk: "commit", after: { screen: "100", status: { type: "S", text: "Order ${order} has been saved" } } });
    expect(stop.text).toContain("Recorded");
  });

  test("a screen read while SAP is still working on the step is not what the step led to (NEW-4)", async () => {
    const sap = new FakeSap();
    const { act, rec, file, policy } = await setup({}, sap);
    await rec("start", { name: "late" });
    sap.lag = 2;
    await act({ do: "okcode", value: "/nZA03" });
    await act({ do: "set", id: "ctxtZORD-VBELN", value: "5000" });
    await act({ do: "key", key: 0 });
    sap.lag = 0;
    await rec("stop");
    const t = await file("late.saptest.json");
    // Not SMEN, the screen the okcode was typed on.
    expect(t.steps.map((s) => `${s.after?.transaction} ${s.after?.program}/${s.after?.screen}`)).toEqual(["ZA03 SAPMZA03/100", "ZA03 SAPMZA03/100", "ZA03 SAPMZA03/300"]);
    // And the replay waits the same way before it compares.
    sap.lag = 2;
    const r = await replay(sap.driver(), policy, t, { pollMs: 5 });
    expect(resultText(r).split("\n")[0]).toStartWith("PASS  late");
  });

  test("SAP still working when the wait is over: the step fails, may have written, and nothing is sent after it", async () => {
    const { sap, test: t, policy } = await recordCreateAndDisplay();
    // The save's own checks would hold on any screen: only SAP's answer is missing.
    const bare = structuredClone(t);
    delete bare.steps[4]!.expect;
    delete bare.steps[4]!.capture;
    const busyFrom = (at: (a: { do: string; key?: unknown }) => boolean) => {
      const d = sap.driver();
      const act = d.act;
      d.act = (a) => {
        sap.lag = at(a) ? Number.POSITIVE_INFINITY : 0;
        return act(a);
      };
      return d;
    };
    sap.acts = [];
    const save = await onFakeClock(() => replay(busyFrom((a) => a.do === "key" && a.key === 11), policy, bare));
    expect(save.passed).toBe(false);
    expect(save.steps[4]).toMatchObject({ outcome: "fail", phase: "landing", mayHaveWritten: true });
    expect(save.steps[4]?.failures[0]).toStartWith("SAP is still working on step 5 (waited 15 s): whether it saved is not known");
    expect(save.steps[5]?.outcome).toBe("skipped");
    // The save is the last thing sent: no step after it, no /n.
    expect(sap.acts.at(-1)).toMatchObject({ do: "key", key: 11 });
    // A run on a screen SAP still works on sends nothing at all.
    const sent = sap.acts.length;
    const again = await onFakeClock(() => replay(sap.driver(), policy, bare));
    expect(again.aborted).toStartWith("SAP is still working on a step sent before (waited 15 s)");
    expect(sap.acts.length).toBe(sent);
  });

  test("SAP's answer lost on the connection (DIAG method): the step fails, may have written, and nothing is sent after it", async () => {
    const { sap, test: t, policy } = await recordCreateAndDisplay();
    const bare = structuredClone(t);
    delete bare.steps[4]!.expect;
    delete bare.steps[4]!.capture;
    delete bare.steps[4]!.after;
    const d = sap.driver();
    const { act, look } = d;
    // The screen from before the save, with the NOTE only the first look gives.
    let old: string | undefined;
    let told = false;
    d.act = async (a) => {
      if (a.do === "key" && a.key === 11) old = sap.view();
      return act(a);
    };
    d.look = async (o) => {
      if (old === undefined) return look(o);
      const note = told ? "" : "\nNOTE SAP's answer to the last step was lost or could not be read on the connection: this is the last screen read whole.";
      told = true;
      return old + note;
    };
    sap.acts = [];
    const r = await replay(d, policy, bare, { pollMs: 5 });
    expect(r.steps[4]).toMatchObject({ outcome: "fail", phase: "landing", mayHaveWritten: true });
    expect(r.steps[4]?.failures[0]).toStartWith("SAP's answer to step 5 was lost on the connection: whether it saved is not known");
    expect(sap.acts.at(-1)).toMatchObject({ do: "key", key: 11 });
  });

  test("a captured value is the variable in the steps after it, and not in the step that made it", async () => {
    const { test: t } = await recordCreateAndDisplay();
    expect(t.variables.order?.value).toBe("5001");
    expect(t.steps[4]?.capture).toEqual([{ var: "order", from: "status", pattern: "Order (\\d+)" }]);
    expect(t.steps[6]?.action).toMatchObject({ do: "set", value: "${order}" });
    // A declared variable is written everywhere, also in steps recorded before it.
    expect(t.steps[8]?.expect ?? t.steps[7]?.expect).toBeDefined();
    expect(t.steps[7]?.expect?.[0]).toMatchObject({ check: "field", id: "wnd[0]/usr/subHEAD:SAPMZA03:0301/ctxtZORD-KUNNR", label: "Customer", op: "equals", value: "${customer}" });
    // "This field, as it is now."
    expect(t.steps[8]?.expect?.[0]).toMatchObject({ label: "Quantity, row 1", op: "equals", value: "7" });
    // The test needs only the customer from outside: the order is made by step 5.
    expect(inputsOf(t)).toEqual(["customer"]);
  });

  test("a check that does not hold now is refused, with what is there", async () => {
    const { act, rec, file } = await setup();
    await rec("start", { name: "t" });
    await act({ do: "okcode", value: "/nZA03" });
    const r = await rec("assert", { check: "title", equals: "Something else" });
    expect(r.error).toBe(true);
    expect(r.text).toContain('it is "Display Order: Initial Screen"');
    expect((await rec("assert", { check: "field", id: "ctxtNOPE" })).text).toContain("No control ctxtNOPE");
    expect((await file("t.saptest.json")).steps[0]?.expect).toBeUndefined();
  });

  test("an action that fails or is refused is not a step", async () => {
    const { act, rec, file } = await setup(); // SAP_WRITE off
    await rec("start", { name: "t" });
    await act({ do: "okcode", value: "/nZA01" });
    expect((await act({ do: "press", id: "btnNOPE" })).error).toBe(true);
    expect((await act({ do: "key", key: 11 })).text).toContain("writes are off");
    expect((await file("t.saptest.json")).steps.map((s) => s.action?.do)).toEqual(["okcode"]);
  });

  test('{"op":"code"} is the recording so far as a *.sap.ts test', async () => {
    const { act, rec } = await setup();
    await rec("start", { name: "Draft so far" });
    await act({ do: "okcode", value: "/nZA03" });
    await act({ do: "set", id: "ctxtZORD-VBELN", value: "5000" });
    await rec("variable", { name: "order", value: "5000" });
    const r = await rec("code");
    expect(r.error).toBe(false);
    expect(r.text).toContain('test("Draft so far", async ({ sap }) => {');
    expect(r.text).toContain('  await sap.set("ctxtZORD-VBELN", vars.order);');
  });

  test("undo drops the last step and the variable it captured", async () => {
    const { act, rec, file } = await setup({ SAP_WRITE: "on" });
    await rec("start", { name: "t" });
    await act({ do: "okcode", value: "/nZA03" });
    await act({ do: "set", id: "ctxtZORD-VBELN", value: "5000" });
    await rec("capture", { name: "typed", from: "field", id: "ctxtZORD-VBELN" });
    expect((await rec("undo")).text).toContain("SAP was not touched");
    const t = await file("t.saptest.json");
    expect([t.steps.length, Object.keys(t.variables)]).toEqual([1, []]);
  });

  test("the file is written after every step, and a second recording of the name needs replace", async () => {
    const { act, rec, file } = await setup();
    await rec("start", { name: "Same name" });
    await act({ do: "okcode", value: "/nZA03" });
    expect((await file("same-name.saptest.json")).steps.length).toBe(1);
    expect((await rec("start", { name: "other" })).text).toContain("already on");
    await rec("stop");
    expect((await rec("start", { name: "Same name" })).text).toContain("exists");
    expect((await rec("start", { name: "Same name", replace: true })).error).toBe(false);
  });

  test("SAP_RECORD=on records from the first action, without start", async () => {
    const { act, dir } = await setup({ SAP_RECORD: "on" });
    await act({ do: "okcode", value: "/nZA03" });
    const files = await readdir(dir);
    expect(files).toEqual(["session-20260102t030405.saptest.json"]);
  });

  test("hints at the end: fixed typed values, and no check", async () => {
    const { act, rec } = await setup();
    await rec("start", { name: "t" });
    await act({ do: "okcode", value: "/nZA03" });
    await act({ do: "set", id: "ctxtZORD-VBELN", value: "5000" });
    const r = await rec("stop");
    expect(r.text).toContain('"5000" (Order)');
    expect(r.text).toContain("No check was marked");
  });

  test("a document number in the status bar that later steps use is pointed out", () => {
    const t: SapTest = {
      format: FORMAT,
      name: "x",
      recorded: { at: "", surface: "webgui" },
      start: {},
      variables: {},
      steps: [{ action: { do: "key", key: 11 }, after: { status: { type: "S", text: "Order 50017 saved" } } }, { action: { do: "set", id: "a", value: "50017" } }],
    };
    expect(hints(t).join("\n")).toContain("Step 1's status bar holds 50017");
  });
});

// ---- replay -------------------------------------------------------------------

describe("replay", () => {
  test("runs the same actions with no model and passes; a created document flows to the later steps", async () => {
    const { test: t, sap, policy } = await recordCreateAndDisplay();
    sap.acts = [];
    const r = await replay(sap.driver(), policy, t, { pollMs: 5 });
    expect(resultText(r)).toContain("PASS");
    expect(r.passed).toBe(true);
    // The replay created order 5002 and displayed that one, not the recorded 5001.
    expect(r.variables.order).toBe("5002");
    expect(sap.acts.find((a) => a.id === "ctxtZORD-VBELN")?.value).toBe("5002");
    expect(r.steps.every((s) => s.outcome === "pass")).toBe(true);
  });

  test("other data through variables; the check follows the variable", async () => {
    const { test: t, sap, policy } = await recordCreateAndDisplay();
    const r = await replay(sap.driver(), policy, t, { variables: { customer: "3300" } });
    expect(r.passed).toBe(true);
    expect(r.steps[7]?.passed[0]).toContain('"Customer" (wnd[0]/usr/subHEAD:SAPMZA03:0301/ctxtZORD-KUNNR) is "3300"');
    const bad = await replay(sap.driver(), policy, t, { variables: { nope: "1" } });
    expect(bad.aborted).toContain("no variable ${nope}");
  });

  test("an SAP error fails the step, skips the rest, and gives the screen there", async () => {
    const { rec, act, file, sap, policy } = await setup();
    await rec("start", { name: "d" });
    await act({ do: "okcode", value: "/nZA03" });
    await act({ do: "set", id: "ctxtZORD-VBELN", value: "5000" });
    await rec("variable", { name: "order", value: "5000" });
    await act({ do: "key", key: 0 });
    await rec("assert", { check: "field", id: "chkZORD-RUSH", equals: "true" });
    await act({ do: "key", key: 3 });
    await rec("stop");
    const t = await file("d.saptest.json");
    const r = await replay(sap.driver(), policy, t, { variables: { order: "999" } });
    expect(r.passed).toBe(false);
    expect(r.steps.map((s) => s.outcome)).toEqual(["pass", "pass", "fail", "skipped"]);
    expect(r.steps[2]?.failures[0]).toBe("SAP reported an error in the status bar: Order 999 does not exist");
    expect(r.steps[2]?.failures[1]).toContain("landed on another screen: ZA03 SAPMZA03/100");
    // The marked checks are not run on the wrong screen: they would only repeat the failure.
    expect(r.steps[2]?.failures.length).toBe(2);
    expect(r.screen).toContain("status  E: Order 999 does not exist");
    // After a failure the replay leaves the transaction.
    expect(sap.transaction).toBe("SMEN");
    expect(junit([r])).toContain('<testsuite name="d" tests="4" failures="1" errors="0" skipped="1"');
    expect(resultText(r)).toContain("Screen at the failure:");
  });

  test("a failed check fails the step", async () => {
    const { test: t, sap, policy } = await recordCreateAndDisplay();
    t.steps[7]!.expect![0]!.value = "9999";
    const r = await replay(sap.driver(), policy, t, { pollMs: 5 });
    expect(r.steps[7]?.outcome).toBe("fail");
    expect(r.steps[7]?.failures[0]).toContain('is not "9999" (it is "2200")');
  });

  test("a field that moved to another subscreen is found by its name, and the step says so", async () => {
    const { test: t, sap, policy } = await recordCreateAndDisplay();
    sap.moved = true;
    const r = await replay(sap.driver(), policy, t, { pollMs: 5 });
    expect(r.passed).toBe(true);
    expect(r.steps[7]?.warnings[0]).toContain("was found as wnd[0]/usr/subNEW:SAPMZA03:0310/ctxtZORD-KUNNR");
  });

  test("a step that may write is refused unless writes are on: the run is PREPARED there, never passed", async () => {
    const { test: t, sap } = await recordCreateAndDisplay();
    const before = sap.orders.size;
    const r = await replay(sap.driver(), policyFromEnv({ SAP_WRITE: "off" }), t);
    expect(r.steps[4]?.outcome).toBe("prepared");
    expect(r.passed).toBe(false);
    expect(sap.orders.size).toBe(before);
    // SAP_WRITE=confirm is read as off: the same.
    const c = await replay(sap.driver(), policyFromEnv({ SAP_WRITE: "confirm" }), t);
    expect(c.steps[4]?.outcome).toBe("prepared");
    expect(c.passed).toBe(false);
    expect(sap.orders.size).toBe(before);
  });

  test("the transaction lists apply to a replay", async () => {
    const { test: t, sap } = await recordCreateAndDisplay();
    const r = await replay(sap.driver(), policyFromEnv({ SAP_WRITE: "on", SAP_BLOCK_TCODES: "ZA01" }), t);
    expect(r.steps[0]?.failures[0]).toContain("transaction ZA01 is blocked");
  });

  test("another screen than recorded fails in strict mode and is a note in loose mode", async () => {
    const { test: t, sap, policy } = await recordCreateAndDisplay();
    t.steps[3]!.after!.screen = "250";
    expect((await replay(sap.driver(), policy, t)).steps[3]?.outcome).toBe("fail");
    const loose = await replay(sap.driver(), policy, t, { screens: "loose" });
    expect(loose.passed).toBe(true);
    expect(loose.steps[3]?.warnings[0]).toContain("landed on another screen");
  });

  test("a recording that does not start with an okcode is started from its transaction", async () => {
    const { act, rec, file, sap, policy } = await setup();
    await act({ do: "okcode", value: "/nZA03" });
    await rec("start", { name: "mid" });
    await act({ do: "set", id: "ctxtZORD-VBELN", value: "5000" });
    await act({ do: "key", key: 0 });
    await rec("stop");
    sap.acts = [];
    const r = await replay(sap.driver(), policy, await file("mid.saptest.json"));
    expect(r.passed).toBe(true);
    expect(sap.acts[0]).toEqual({ do: "okcode", value: "/nZA03" });
  });

  test("a recording of another surface is not run", async () => {
    const { test: t, policy } = await recordCreateAndDisplay();
    const r = await replay(new FakeSap("fiori").driver(), policy, t);
    expect(r.aborted).toContain("recorded on webgui");
  });

  test("SAP GUI and Web GUI share ids: a recording of one runs on the other, unless it was read through DIAG", async () => {
    const { test: t, policy } = await recordCreateAndDisplay();
    const asSapgui: SapTest = { ...t, recorded: { ...t.recorded, surface: "sapgui" } };
    const r = await replay(new FakeSap("webgui").driver(), policy, asSapgui);
    expect(r.aborted ?? "").not.toContain("recorded on");
    const diag: SapTest = { ...t, recorded: { ...t.recorded, surface: "sapgui", method: "diag" } };
    const d = await replay(new FakeSap("webgui").driver(), policy, diag);
    expect(d.aborted).toContain("recorded on sapgui through DIAG");
    expect(d.aborted).toContain("Replay it on a SAP GUI (DIAG) session");
  });

  test("two tests in a row: what the first captures, the second uses", async () => {
    const { test: t, sap, policy } = await recordCreateAndDisplay();
    const create: SapTest = { ...t, name: "create", steps: t.steps.slice(0, 5) };
    const display: SapTest = { ...t, name: "display", steps: t.steps.slice(5), variables: { order: { value: "5000" }, customer: { value: "2200" } } };
    const rs = await replayAll(sap.driver(), policy, [create, display], { variables: { customer: "4400" } });
    expect(rs.map((r) => r.passed)).toEqual([true, true]);
    expect(rs[1]?.variables.order).toBe(rs[0]?.variables.order as string);
    expect(rs[1]?.variables.order).not.toBe("5000");
  });

  test("sap_replay: by name, with variables, and the failure as an error result", async () => {
    const { call, test: t } = await recordCreateAndDisplay();
    expect(t.name).toBe("Create and display");
    const ok = await call("sap_replay", {});
    expect([ok.error, ok.text.split("\n")[0]]).toEqual([false, expect.stringContaining("PASS  Create and display  on webgui ABA/800  (9/9 steps")]);
    const missing = await call("sap_replay", { name: "nope" });
    expect(missing.text).toContain('No recording "nope"');
    const escape = await call("sap_replay", { name: "../../etc/passwd" });
    expect(escape.text).toContain("etc-passwd.saptest.json");
  });
});

// ---- windows the recording does not have ---------------------------------------

/** Records "display order 5000" (no popup) and returns the test, with order as a variable. */
async function recordDisplay() {
  const s = await setup();
  await s.rec("start", { name: "display" });
  await s.act({ do: "okcode", value: "/nZA03" });
  await s.act({ do: "set", id: "ctxtZORD-VBELN", value: "5000" });
  await s.act({ do: "key", key: 0 });
  await s.rec("variable", { name: "order", value: "5000" });
  await s.act({ do: "key", key: 3 });
  await s.rec("stop");
  return { ...s, test: await s.file("display.saptest.json") };
}

describe("the options of replay, export, import and checks", () => {
  test("an option replay does not have is refused with the closest one, before a session is looked for", async () => {
    const { dir, policy } = await recordCreateAndDisplay();
    const file = join(dir, "create-and-display.saptest.json");
    const none = () => {
      throw new Error("a surface was asked for");
    };
    const run = (...args: string[]) => replayCommand([file, ...args], none, policy, () => {});
    await expect(run("--verfy")).rejects.toThrow("Unknown option --verfy: did you mean --verify?");
    await expect(run("--until-writes")).rejects.toThrow("Unknown option --until-writes: did you mean --until-write?");
    await expect(run("--dry-run")).rejects.toThrow(/^Unknown option --dry-run\.\nUsage: sap-ui-automation replay <file>.*\[--verify\]/);
    await expect(run("-s", "2")).rejects.toThrow("Unknown option -s.");
    await expect(run("--verify=5")).rejects.toThrow('--verify takes no value (got "--verify=5")');
    for (const args of [["--junit"], ["--junit="], ["--junit", "--json"]]) await expect(run(...args)).rejects.toThrow("--junit needs a value: --junit <value> or --junit=<value>");
    // Right options: only then the surfaces.
    await expect(run("--verify", "--from=5")).rejects.toThrow("a surface was asked for");
  });

  test("--flag=value is --flag value", async () => {
    const { dir, sap, policy } = await recordCreateAndDisplay();
    const file = join(dir, "create-and-display.saptest.json");
    const report = join(dir, "r.xml");
    sap.acts = [];
    expect(await replayCommand([file, "--var=customer=3300", `--junit=${report}`], [sap], policy, () => {})).toBe(0);
    expect(sap.acts.find((a) => a.id === "ctxtZORD-KUNNR")?.value).toBe("3300");
    expect(await readFile(report, "utf8")).toContain("<testsuite");
    const out: string[] = [];
    expect(await exportCommand([file, "--to=gherkin", "--out=-"], (l) => out.push(l))).toBe(0);
    expect(out.join("\n")).toContain("Feature:");
  });

  test("export, import and checks refuse one too, and write nothing", async () => {
    const { dir } = await recordCreateAndDisplay();
    const file = join(dir, "create-and-display.saptest.json");
    const before = await readdir(dir);
    await expect(exportCommand([file, "--to", "vbs", "--ouput", "x.vbs"], () => {})).rejects.toThrow("Unknown option --ouput: did you mean --out?");
    await expect(exportCommand([file, "--to", "vbs", "--overwrite"], () => {})).rejects.toThrow("Unknown option --overwrite.");
    await expect(importCommand([join(dir, "a.vbs"), "--nmae=x"], () => {})).rejects.toThrow("Unknown option --nmae: did you mean --name?");
    await expect(checksCommand([file, "--acept", "all"], () => {})).rejects.toThrow("Unknown option --acept: did you mean --accept?");
    expect(await readdir(dir)).toEqual(before);
  });
});

describe("replay: the screen is read again right before each action", () => {
  /** SAP changes the screen once the guard has judged `on`: what the look right before the act shows then. */
  const changing = (sap: FakeSap, on: (a: { do: string; key?: unknown }) => boolean, change: (view: string) => string) => {
    const d = sap.driver();
    const { look, assess } = d;
    const looks: { fresh: boolean }[] = [];
    let changed = false;
    d.assess = async (a, o) => {
      const rated = await assess(a, o);
      if (on(a)) changed = true;
      return rated;
    };
    d.look = async (o) => {
      looks.push({ fresh: o?.fresh === true });
      const view = await look(o);
      return changed ? change(view) : view;
    };
    return { d, looks };
  };
  const isSave = (a: { do: string; key?: unknown }) => a.do === "key" && a.key === 11;

  test("a popup that opens after Save was judged: Save is not sent, and the step did not write", async () => {
    const { test: t, sap, policy } = await recordCreateAndDisplay();
    const orders = sap.orders.size;
    const { d } = changing(sap, isSave, (v) => `${v}\nWINDOW wnd[1]  "Post document?"\nwnd[1]/usr/btnSPOP-OPTION1  button  Yes`);
    sap.acts = [];
    const r = await replay(d, policy, t, { pollMs: 5 });
    expect(r.passed).toBe(false);
    expect(r.steps[4]).toMatchObject({ outcome: "fail", phase: "act" });
    expect(r.steps[4]?.mayHaveWritten).toBeUndefined();
    expect(r.steps[4]?.failures.join()).toContain("the screen changed after");
    expect(r.steps[4]?.failures.join()).toContain("Nothing was sent");
    expect(sap.acts.some(isSave)).toBe(false);
    expect(sap.orders.size).toBe(orders);
  });

  test("a message that comes late on the same screen: the action is judged again and sent; Save not after a warning, an error or a message that says it saved", async () => {
    const saying = (m: string) => (v: string) => `${v}\nwnd[0]/sbar  status  ${m}`;
    const late = saying("S: Data was read");
    const one = await recordCreateAndDisplay();
    let once = true;
    const enter = changing(one.sap, (a) => a.do === "key" && a.key === 0 && once && !(once = false), late);
    one.sap.acts = [];
    const r = await replay(enter.d, one.policy, { ...one.test, steps: one.test.steps.slice(0, 4) }, { pollMs: 5 });
    expect(one.sap.acts.some((a) => a.do === "key" && a.key === 0)).toBe(true);
    expect(r.steps[3]?.phase).not.toBe("act");
    for (const [message, goes] of [["S: Data was read", true], ["W: Check the date", false], ["E: Enter a date", false], ["S: Order 5001 has been saved", false]] as const) {
      const two = await recordCreateAndDisplay();
      const save = changing(two.sap, isSave, saying(message));
      two.sap.acts = [];
      const w = await replay(save.d, two.policy, two.test, { pollMs: 5 });
      expect([message, two.sap.acts.some(isSave)]).toEqual([message, goes]);
      if (!goes) expect(w.steps[4]?.failures.join()).toContain("the screen changed after");
    }
  });

  test("it costs one look per action, read without waiting", async () => {
    const { test: t, sap, policy } = await recordCreateAndDisplay();
    const { d, looks } = changing(sap, () => false, (v) => v);
    sap.acts = [];
    expect((await replay(d, policy, t, { pollMs: 5 })).passed).toBe(true);
    expect(looks.filter((l) => l.fresh).length).toBe(sap.acts.length);
  });
});

describe("replay: windows the recording does not have", () => {
  const info = { title: "Information", text: "Consider the subsequent documents" };
  const question = { title: "Exit display", text: "Do you wish to save your data first?", question: true };

  test("Information popups SAP shows for other data are confirmed and noted", async () => {
    const { test: t, sap, policy } = await recordDisplay();
    sap.orders.set("4990", { customer: "1000", quantity: "1", rush: false });
    sap.popupsFor.set("4990", [info, { ...info, text: "Order is blocked for delivery" }]);
    sap.acts = [];
    const r = await replay(sap.driver(), policy, t, { variables: { order: "4990" } });
    expect(resultText(r)).toContain("PASS");
    expect(r.steps[2]?.warnings).toEqual([
      'SAP showed a popup "Information" (Consider the subsequent documents) that the recording does not have: the replay pressed Continue (Enter)',
      'SAP showed a popup "Information" (Order is blocked for delivery) that the recording does not have: the replay pressed Continue (Enter)',
    ]);
    expect(sap.acts.filter((a) => a.id === "wnd[1]/tbar[0]/btn[0]").length).toBe(2);
  });

  test("a popup that asks a question is not answered: the step fails and says why", async () => {
    const { test: t, sap, policy } = await recordDisplay();
    sap.orders.set("4990", { customer: "1000", quantity: "1", rush: false });
    sap.popupsFor.set("4990", [question]);
    sap.acts = [];
    const r = await replay(sap.driver(), policy, t, { variables: { order: "4990" }, leaveOnFailure: false });
    expect(r.passed).toBe(false);
    expect(r.steps[2]?.failures[0]).toStartWith('SAP showed a popup "Exit display" (Do you wish to save your data first?) that the recording does not have here.');
    expect(sap.acts.some((a) => /SPOP-OPTION/.test(String(a.id)))).toBe(false);
  });

  test("detour: an Information popup passes; a question, a choice or an input stops", () => {
    const pop = (lines: string[]) =>
      parseScreen(["TRANSACTION VA02  PROGRAM SAPMV45A  SCREEN 102", 'WINDOW wnd[0]  "Change Order"', 'WINDOW wnd[1]  "Information"', ...lines].join("\n"));
    const go = "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)";
    expect(detour(pop(["wnd[1]/usr/txtMESSTXT1  label  Consider the subsequent documents", go]))?.kind).toBe("pass");
    expect(detour(pop(["wnd[1]/usr/txtMESSTXT1  label  Save first?", go]))?.kind).toBe("stop");
    expect(detour(pop(["wnd[1]/usr/btnSPOP-OPTION1  button  Yes", go]))?.kind).toBe("stop");
    expect(detour(pop(['wnd[1]/usr/ctxtX-PLANT  field  Plant = ""  (edit)', go]))?.kind).toBe("stop");
    expect(detour(pop(["wnd[1]/usr/tblX  table  rows 3 (visible 3)", go]))?.kind).toBe("stop");
    expect(detour(pop(["wnd[1]/usr/txtMESSTXT1  label  No Continue button"]))?.kind).toBe("stop");
    expect(detour(parseScreen('TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001\nWINDOW wnd[0]  "Display Order"'))).toBeUndefined();
  });

  test("the availability control screen is a choice: the replay stops unless asked to continue", async () => {
    const s = await setup({ SAP_WRITE: "on" });
    await s.rec("start", { name: "create" });
    await s.act({ do: "okcode", value: "/nZA01" });
    await s.act({ do: "set", id: "ctxtZORD-KUNNR", value: "2200" });
    await s.act({ do: "set", id: "txtZORD-MENGE", value: "7" });
    await s.rec("variable", { name: "qty", value: "7" });
    await s.act({ do: "key", key: 0 });
    await s.act({ do: "key", key: 11 });
    await s.rec("assert", { check: "status", contains: "has been saved" });
    await s.rec("stop");
    const t = await s.file("create.saptest.json");
    s.sap.available = 100;
    // By default the replay does not choose: the step fails, names the ways on, and nothing is pressed or saved.
    s.sap.acts = [];
    const stop = await replay(s.sap.driver(), s.policy, t, { variables: { qty: "500" }, leaveOnFailure: false });
    expect(stop.passed).toBe(false);
    expect(stop.steps[3]?.outcome).toBe("fail");
    expect(stop.steps[3]?.failures[0]).toStartWith('SAP showed an availability control screen "Create Order: Availability Control" that the recording does not have here. It offers a choice (');
    expect(stop.steps[3]?.failures[0]).toContain('so the replay pressed nothing');
    expect(stop.steps[3]?.failures[0]).toContain('"choices":"continue"');
    expect(stop.steps[4]?.outcome).toBe("skipped");
    expect(s.sap.acts.filter((x) => x.do === "press").length).toBe(0);
    expect(resultText(stop)).toStartWith("FAIL");
    // Asked to continue, it presses the neutral way on and the first line says the run differed.
    const r = await replay(s.sap.driver(), s.policy, t, { variables: { qty: "500" }, choices: "continue" });
    expect(r.passed).toBe(true);
    expect(r.steps[3]?.warnings[0]).toBe(
      'SAP showed an availability control screen "Create Order: Availability Control" that the recording does not have: the replay pressed Continue (Enter), as "choices":"continue" asked; what was saved may differ from the recording',
    );
    expect(resultText(r).split("\n")[0]).toContain('WITH NOTES: this run differed from the recording at step 4 (see "note:" below)');
  });

  test("a run like the recording has a plain first line", async () => {
    const { test: t, sap, policy } = await recordDisplay();
    const r = await replay(sap.driver(), policy, t, { pollMs: 5 });
    expect(r.passed).toBe(true);
    expect(resultText(r).split("\n")[0]).not.toContain("WITH NOTES");
  });

  test("a recording started with a popup open says that the popup is not part of it", async () => {
    const s = await setup();
    s.sap.popupsFor.set("5000", [info]);
    await s.act({ do: "okcode", value: "/nZA03" });
    await s.act({ do: "set", id: "ctxtZORD-VBELN", value: "5000" });
    await s.act({ do: "key", key: 0 });
    expect((await s.rec("start", { name: "late" })).text).toContain('A popup is open ("Information"): a replay closes any popup before its first step');
    await s.rec("stop");
    await s.act({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" });
    expect((await s.rec("start", { name: "clean" })).text).not.toContain("A popup is open");
  });

  test("a popup the recording confirmed but SAP does not show this time: the step is skipped", async () => {
    const s = await setup();
    s.sap.popupsFor.set("5000", [info]);
    await s.rec("start", { name: "with popup" });
    await s.act({ do: "okcode", value: "/nZA03" });
    await s.act({ do: "set", id: "ctxtZORD-VBELN", value: "5000" });
    await s.act({ do: "key", key: 0 });
    await s.act({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" });
    await s.rec("stop");
    const t = await s.file("with-popup.saptest.json");
    s.sap.popupsFor.clear();
    const r = await replay(s.sap.driver(), s.policy, t);
    expect(r.passed).toBe(true);
    expect(r.steps[3]?.warnings[0]).toContain("that SAP did not show this time: its answer was not sent");
  });

  test("a replay can start with a popup open: an Information popup is confirmed, a question cancelled", async () => {
    const { test: t, sap, policy } = await recordDisplay();
    sap.popups = [info];
    const a = await replay(sap.driver(), policy, t);
    expect(a.passed).toBe(true);
    expect(resultText(a)).toContain('Before step 1: popup "Information" (Consider the subsequent documents) was open: pressed Continue (Enter).');
    sap.popups = [question];
    sap.acts = [];
    const b = await replay(sap.driver(), policy, t);
    expect(b.passed).toBe(true);
    expect(sap.acts[0]).toEqual({ do: "key", key: 12 });
    expect(b.before?.[0]).toContain("cancelled it (key 12)");
  });

  // SAP-47 O (live, ECC VA05, 2026-12-21): the ALV "Details" popup has F12 off, so SAP GUI refused the replay's key 12
  // ("The virtual key is not enabled") and the run said "could not start" without the popup.
  test("a replay started on a popup with F12 off (ALV Details) closes it with its Close window button", async () => {
    const { test: t, sap, policy } = await recordDisplay();
    sap.popups = [DETAILS];
    sap.acts = [];
    const r = await replay(sap.driver(), policy, t);
    expect(r.aborted).toBeUndefined();
    expect(r.passed).toBe(true);
    expect(sap.acts.slice(0, 2)).toEqual([{ do: "key", key: 12 }, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }]);
    expect(resultText(r)).toContain('Before step 1: popup "Details" was open: key 12 is off there: pressed Close window.');
  });

  for (const buttons of [{ 0: "Continue (Enter)", 71: "Find (Ctrl+F)" }, { 0: "Close Period (Enter)" }])
    test(`F12 off and no button that only closes (${Object.values(buttons).join(", ")}): not run, the popup named with what to do; nothing confirms`, async () => {
      const { test: t, sap, policy } = await recordDisplay();
      sap.popups = [{ ...DETAILS, buttons }];
      sap.acts = [];
      const r = await replay(sap.driver(), policy, t);
      expect(r.passed).toBe(false);
      const names = Object.values(buttons).map((b) => b.replace(/ \(.*\)$/, "")).join(", ");
      expect(r.aborted).toBe(`popup "Details" is open, and the replay could not close it: key 12 is off there, and it has no Cancel, Close or Close window button (its buttons: ${names}). Close it in SAP, then run the replay again`);
      expect(sap.acts).toEqual([{ do: "key", key: 12 }]);
      expect(sap.popups).toHaveLength(1);
    });

  // Review of #308: with writes on too, the replay start sends no action the guard rates a write with writes off. It would
  // run before step 1, unrecorded (no mayHaveWritten). Two ways: rated a write, refused; rated navigate, pressed.
  for (const writes of [true, false])
    test(`writes on, a Close window the guard rates ${writes ? "a write (with writes off): refused, nothing pressed (guard)" : "navigate: pressed, the replay runs"}`, async () => {
      const { test: t, sap } = await recordDisplay();
      const d = sap.driver();
      const assess = d.assess.bind(d);
      const asked: string[] = [];
      d.assess = async (a, o) => {
        asked.push(o?.writes ?? "");
        return writes && a.do === "press" && o?.writes === "off" ? { risk: "commit", reason: "closes the period" } : assess(a, o);
      };
      sap.popups = [DETAILS];
      sap.acts = [];
      const r = await replay(d, policyFromEnv({ SAP_WRITE: "on" }), t);
      expect(asked).toContain("off");
      if (writes) {
        expect(r.passed).toBe(false);
        expect(r.aborted).toBe('popup "Details" is open, and the replay could not close it: refused: {"do":"press","id":"wnd[1]/tbar[0]/btn[0]"}: it may write (closes the period), and the replay start never sends such an action. Close it in SAP, then run the replay again');
        expect(sap.acts).toEqual([{ do: "key", key: 12 }]);
        expect(sap.popups).toHaveLength(1);
      } else {
        expect(r.passed).toBe(true);
        expect(sap.acts.slice(0, 2)).toEqual([{ do: "key", key: 12 }, { do: "press", id: "wnd[1]/tbar[0]/btn[0]" }]);
      }
    });

  // Review of 0.9.0: the Information popup's Continue is the same rule. Its Enter over an edit screen can carry a save on.
  for (const writes of [true, false])
    test(`writes on, an Information popup's Continue the guard rates ${writes ? "a write (with writes off): refused, nothing sent before step 1 (guard)" : "navigate: pressed, the replay runs"}`, async () => {
      const { test: t, sap } = await recordDisplay();
      const d = sap.driver();
      const assess = d.assess.bind(d);
      const asked: string[] = [];
      d.assess = async (a, o) => {
        if (a.do === "press" && a.id === "wnd[1]/tbar[0]/btn[0]") asked.push(o?.writes ?? "");
        return writes && a.do === "press" && o?.writes === "off" ? { risk: "commit", reason: "continues the save" } : assess(a, o);
      };
      sap.popups = [info];
      sap.acts = [];
      const r = await replay(d, policyFromEnv({ SAP_WRITE: "on" }), t);
      expect(asked).toContain("off");
      if (writes) {
        expect(r.passed).toBe(false);
        expect(r.aborted).toBe(
          'popup "Information" (Consider the subsequent documents) is open, and the replay could not close it: refused: {"do":"press","id":"wnd[1]/tbar[0]/btn[0]"}: it may write (continues the save), and the replay start never sends such an action. Close it in SAP, then run the replay again',
        );
        expect(sap.acts).toEqual([]);
        expect(sap.popups).toHaveLength(1);
      } else {
        expect(r.passed).toBe(true);
        expect(sap.acts[0]).toEqual({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" });
        expect(r.before).toEqual(['popup "Information" (Consider the subsequent documents) was open: pressed Continue (Enter)']);
      }
    });

  // Review of #308: key 12 taken, and SAP shows a second popup with the same title: key 12 again, as before.
  test("a replay start on two popups with the same title, key 12 taking one at a time: both cancelled, the replay runs", async () => {
    const { test: t, sap, policy } = await recordDisplay();
    const grid = { title: "Details", text: "", grid: true, buttons: { 0: "Continue (Enter)", 71: "Find (Ctrl+F)" } };
    sap.cancelsOne = true;
    sap.popups = [grid, { ...grid, text: "Second" }];
    sap.acts = [];
    const r = await replay(sap.driver(), policy, t);
    expect(r.aborted).toBeUndefined();
    expect(r.passed).toBe(true);
    expect(r.before).toEqual(['popup "Details" was open: cancelled it (key 12)', 'popup "Details" (Second) was open: cancelled it (key 12)']);
    expect(sap.acts.slice(0, 2)).toEqual([{ do: "key", key: 12 }, { do: "key", key: 12 }]);
  });

  test("a popup whose Cancel the guard refuses (writes off): not run, the popup named, nothing sent and no other button tried (guard)", async () => {
    const { test: t, sap } = await recordDisplay();
    const d = sap.driver();
    const assess = d.assess.bind(d);
    d.assess = async (a, o) => (a.do === "key" && a.key === 12 ? { risk: "commit", reason: "key 12: posts" } : assess(a, o));
    sap.popups = [{ ...DETAILS, f12Off: false }];
    sap.acts = [];
    const r = await replay(d, policyFromEnv({ SAP_WRITE: "off" }), t);
    expect(r.passed).toBe(false);
    expect(r.aborted).toStartWith('popup "Details" is open, and the replay could not close it: refused: ');
    expect(r.aborted).toEndWith(". Close it in SAP, then run the replay again");
    expect(sap.acts).toEqual([]);
  });

  test("an error after Enter fails the step, also when the recording ended on another error", async () => {
    const { test: t, sap, policy } = await recordDisplay();
    const r = await replay(sap.driver(), policy, t, { variables: { order: "999" }, leaveOnFailure: false });
    expect(r.steps[2]?.failures[0]).toBe("SAP reported an error in the status bar: Order 999 does not exist");
    // Recorded on an error: the same error (variables filled in) passes, another one fails.
    t.steps[2]!.after!.status = { type: "E", text: "Order ${order} does not exist" };
    t.steps[2]!.after!.screen = "100";
    t.steps[2]!.after!.title = "Display Order: Initial Screen";
    const same = await replay(sap.driver(), policy, { ...t, steps: t.steps.slice(0, 3) }, { variables: { order: "998" } });
    expect(same.passed).toBe(true);
    t.steps[2]!.after!.status = { type: "E", text: "Enter an order number" };
    const other = await replay(sap.driver(), policy, { ...t, steps: t.steps.slice(0, 3) }, { variables: { order: "998" } });
    expect(other.steps[2]?.failures[0]).toBe("SAP reported an error in the status bar: Order 998 does not exist");
  });

  test("each step's time, and the recorded one; a step much slower than recorded is said, never failed", async () => {
    const { test: t, sap, policy, rec } = await recordDisplay();
    expect(t.steps.every((s) => typeof s.ms === "number")).toBe(true);
    expect(stepLine({ action: { do: "key", key: 0 }, ms: 812 }, 2)).toBe('3. {"do":"key","key":0}  (812 ms)');
    expect(stepLine({ action: { do: "key", key: 0 }, ms: 2400 }, 2)).toBe('3. {"do":"key","key":0}  (2.4 s)');
    expect((await rec("status")).text).toContain("No recording");
    const r = await replay(sap.driver(), policy, t, { pollMs: 5 });
    expect(r.passed).toBe(true);
    expect(r.steps.every((s) => s.recordedMs !== undefined && s.actMs !== undefined && !s.slower)).toBe(true);
    expect(resultText(r)).toMatch(/^ok {3}1\. \{"do":"okcode","value":"\/nZA03"\} {2}\(\d+ ms; recorded \d+ ms\)$/m);
    // Over twice and over a second more than recorded.
    expect(slowerNote(3100, 800)).toBe("the action took 3.1 s, 3.9x the 800 ms recorded");
    expect(slowerNote(1300, 400)).toBeUndefined();
    expect(slowerNote(9000, 5000)).toBeUndefined();
    expect(slowerNote(3100, undefined)).toBeUndefined();
    const slow = { ...r, steps: [{ ...(r.steps[0] as StepResult), ms: 3300, actMs: 3100, recordedMs: 800, slower: slowerNote(3100, 800) as string }] };
    expect(resultText(slow)).toContain('ok   1. {"do":"okcode","value":"/nZA03"}  (3.3 s; recorded 800 ms)\n       slower: the action took 3.1 s, 3.9x the 800 ms recorded');
    expect(resultText(slow).split("\n")[0]).not.toContain("NOTES");
    expect(junit([slow])).toContain('time="3.300"><system-out>recorded 0.800 s\nslower: the action took 3.1 s, 3.9x the 800 ms recorded</system-out></testcase>');
  });

  test("the report: values not captured in this run, unknown variables, an empty recording", async () => {
    const { test: t, sap, policy } = await recordCreateAndDisplay();
    const r = await replay(sap.driver(), policy, t, { variables: { customer: "" } });
    expect(r.passed).toBe(false);
    expect(resultText(r)).toContain('${order} not captured in this run (recorded "5001")');
    const bad = await replay(sap.driver(), policy, t, { variables: { foo: "1" } });
    expect(bad.variables.foo).toBeUndefined();
    expect(resultText(bad)).not.toContain("${foo} =");
    const empty = await replay(sap.driver(), policy, { ...t, steps: [] });
    expect([empty.passed, empty.aborted]).toEqual([false, "the recording has no steps"]);
  });
});

// ---- exports ------------------------------------------------------------------

describe("exports", () => {
  test("Cloud ALM: the input of calm_create_test_case, within its limits", async () => {
    const { test: t } = await recordCreateAndDisplay();
    const c = toCalm(t);
    expect(c.title).toBe("Create and display");
    expect(c.activities.map((a) => a.title)).toEqual(["Preparation", "ZA01: Create Order: Initial Screen", "ZA01: Create Order: Overview", "ZA03: Display Order: Initial Screen", "ZA03: Display Order <order>: Overview"]);
    const save = c.activities[2]?.steps[0];
    expect(save).toEqual({
      title: "Press Ctrl+S (Save)",
      description: "Press Ctrl+S (Save).",
      expected: 'The screen "Create Order: Initial Screen" appears.\nThe status bar contains "has been saved".\nNote the value of the status bar as ${order}.'.replace("${order}", "<order>"),
      evidence: true,
    });
    expect(c.activities[0]?.steps[0]?.description).toContain("- <customer> = 2200 (a customer of sales area 1000)");
    // The shape and limits of a Cloud ALM MCP server's calm_create_test_case tool: title 250, step title 500, texts 1 to 4000, 1 to 50 steps, 1 to 30 activities.
    expect(c.activities.length).toBeLessThanOrEqual(30);
    for (const a of c.activities) {
      expect(a.title.length).toBeGreaterThan(0);
      expect(a.title.length).toBeLessThanOrEqual(250);
      expect(a.steps.length).toBeGreaterThan(0);
      expect(a.steps.length).toBeLessThanOrEqual(50);
      for (const s of a.steps) for (const x of [s.title, s.description, s.expected]) expect(x.length > 0 && x.length <= 4000).toBe(true);
    }
    expect(JSON.parse(exportTest(t, "calm").text).tool).toBe("calm_create_test_case");
  });

  test("SAP GUI scripting: findById on full ids, variables as arguments, the checks", async () => {
    const { test: t } = await recordCreateAndDisplay();
    const v = exportTest(t, "vbs").text;
    expect(v).toContain('v_customer = Var("customer", "2200")');
    expect(v).toContain('session.findById("wnd[0]/tbar[0]/okcd").text = "/nZA01"');
    expect(v).toContain('session.findById("wnd[0]/usr/ctxtZORD-KUNNR").text = v_customer');
    expect(v).toContain("session.ActiveWindow.sendVKey 11");
    expect(v).toContain('v_order = Capture(5, session.findById("wnd[0]/sbar").Text, "Order (\\d+)")');
    expect(v).toContain('session.findById("wnd[0]/usr/ctxtZORD-VBELN").text = v_order');
    expect(v).toContain('session.findById("wnd[0]/usr/tabsTS/tabpT\\02").select');
    expect(v).toContain('Landed 4, "SAPMZA01", "200"');
    expect(v).toContain('Expect 8, "Customer", session.findById("wnd[0]/usr/subHEAD:SAPMZA03:0301/ctxtZORD-KUNNR").Text, "equals", v_customer');
    expect(v.split("\r\n").length).toBeGreaterThan(50);
    expect(vbsString('say "hi" to ${a}!', new Set(["a"]))).toBe('"say ""hi"" to " & v_a & "!"');
    expect([vkeyNumber("Enter"), vkeyNumber("Shift+F3"), vkeyNumber("Control+s"), vkeyNumber("Tab")]).toEqual([0, 15, 11, undefined]);
    expect(() => exportTest({ ...t, recorded: { ...t.recorded, surface: "fiori" } }, "vbs")).toThrow("Fiori");
  });

  test("SAP GUI scripting: the export leaves the window as it is (SAP GUI keeps a maximized window so at later logons)", async () => {
    const { test: t } = await recordCreateAndDisplay();
    const v = exportTest(t, "vbs").text;
    for (const state of ["maximize", "restore", "iconify", "resizeWorkingPane"]) expect(v).not.toMatch(new RegExp(`\\.${state}\\b`, "i"));
    expect(v).toContain("Set session    = connection.Children(0)");
  });

  test("Playwright: controls by SAP id, variables from the environment, checks as expect", async () => {
    const { test: t } = await recordCreateAndDisplay();
    const p = exportTest(t, "playwright").text;
    expect(p).toContain('import { expect, type Locator, type Page, test } from "@playwright/test";');
    expect(p).toContain('customer: process.env.SAP_VAR_CUSTOMER ?? "2200",');
    expect(p).toContain('await okcode(page, "/nZA01");');
    expect(p).toContain('await type(page, sid(page, "wnd[0]/usr/ctxtZORD-KUNNR"), `${vars.customer}`);');
    expect(p).toContain('await page.keyboard.press("Control+s");');
    expect(p).toContain('const m = new RegExp("Order (\\\\d+)").exec((await statusBar(page).innerText()).trim());');
    expect(p).toContain('await sid(page, "wnd[0]/usr/tabsTS/tabpT\\\\02").click();');
    expect(p).toContain("vars.order = m![1] ?? m![0];");
    const s = exportTest(t, "playwright-sap").text;
    expect(s).toContain('from "playwright-sap";');
    expect(s).toContain("page.locateSID(id)");
    expect(tsString("a `b` ${x} $ {y}", new Set(["x"]))).toBe("`a \\`b\\` ${vars.x} $ {y}`");
    expect(tsString("plain", new Set())).toBe('"plain"');
  });

  test("Playwright: what has no id of its own in the page is a fixme, not a wrong click", () => {
    const t: SapTest = {
      format: FORMAT,
      name: "grid",
      recorded: { at: "", surface: "webgui" },
      start: {},
      variables: {},
      steps: [{ action: { do: "grid", id: "wnd[0]/usr/cntlGRID1/shellcont/shell", row: 0, col: "VBELN" }, target: { id: "wnd[0]/usr/cntlGRID1/shellcont/shell" } }],
    };
    expect(exportTest(t, "playwright").text).toContain("test.fixme(true,");
    expect(exportTest(t, "vbs").text).toContain('.setCurrentCell 0, "VBELN"');
  });

  test("Gherkin: a scenario outline with the variables as examples", async () => {
    const { test: t } = await recordCreateAndDisplay();
    const g = exportTest(t, "gherkin").text;
    expect(g).toContain("Scenario Outline: Create and display");
    expect(g).toContain('When I enter "<customer>" in the field "Customer" (ZORD-KUNNR)');
    expect(g).toContain('Then the screen "Create Order: Initial Screen" appears');
    expect(g).toContain("| order | customer |");
    expect(() => exportTest(t, "tosca")).toThrow("Unknown export target");
  });

  test("sap-ts: SDK lines, variables in vars, captures as consts, checks as expect", async () => {
    const { test: t } = await recordCreateAndDisplay();
    const s = exportTest(t, "sap-ts");
    expect(s.suffix).toBe(".sap.ts");
    expect(s.text).toContain('import { expect, test } from "sap-ui-automation/test";');
    expect(s.text).toContain('test("Create and display", async ({ sap }) => {');
    expect(s.text).toContain('    // a customer of sales area 1000\n    customer: "2200",');
    expect(s.text).toContain('  await sap.set("ctxtZORD-KUNNR", vars.customer);');
    expect(s.text).toContain('  const order = /Order (\\d+)/.exec(await sap.status().text())?.[1] ?? "";\n  expect(order).toBeTruthy();');
    expect(s.text).toContain('  await expect(sap.status()).toContainText("has been saved");');
    expect(s.text).toContain('  await sap.set("ctxtZORD-VBELN", order);');
    expect(s.text).toContain('  await expect(sap.field("wnd[0]/usr/subHEAD:SAPMZA03:0301/ctxtZORD-KUNNR")).toHaveValue(vars.customer);');
    expect(s.text).not.toContain("order:");
  });

  test("sap-ts: the generated tests type-check against the SDK and pass on the fake SAP", async () => {
    const { test: created } = await recordCreateAndDisplay();
    // An Information popup confirmed while recording, that SAP does not show at the next run.
    const p = await setup();
    p.sap.popupsFor.set("5000", [{ title: "Information", text: "Consider the subsequent documents" }]);
    await p.rec("start", { name: "with popup" });
    await p.act({ do: "okcode", value: "/nZA03" });
    await p.act({ do: "set", id: "ctxtZORD-VBELN", value: "5000" });
    await p.act({ do: "key", key: 0 });
    await p.act({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" });
    await p.rec("stop");
    const popup = await p.file("with-popup.saptest.json");
    // Every kind of check and capture, a capture under a reserved word, a note on two lines.
    const kinds: SapTest = {
      format: FORMAT,
      name: 'kinds "of" `checks`',
      description: "every check",
      recorded: { at: "2026-01-02T03:04:05Z", surface: "webgui", system: "ABA", client: "800" },
      start: { transaction: "SMEN" },
      variables: { order: { value: "5000" }, class: { value: "5000" }, cust: { value: "2200" } },
      steps: [
        { action: { do: "okcode", value: "/nZA03" }, note: "open\nthe order" },
        { action: { do: "set", id: "ctxtZORD-VBELN", value: "${order}" } },
        {
          action: { do: "key", key: 0 },
          capture: [
            { var: "class", from: "title", pattern: "Order (\\d+)" },
            { var: "cust", from: "field", id: "ctxtZORD-KUNNR" },
          ],
          expect: [
            { check: "title", op: "contains", value: "Order ${order}" },
            { check: "title", op: "matches", value: "Order \\d+|a/b" },
            { check: "title", op: "equals", value: "Display Order ${class}: Overview" },
            { check: "transaction", op: "equals", value: "ZA03" },
            { check: "transaction", op: "matches", value: "^ZA0\\d$" },
            { check: "transaction", op: "contains", value: "A0" },
            { check: "text", op: "contains", value: "${cust}" },
            { check: "text", op: "matches", value: "Customer" },
            { check: "field", id: "ctxtZORD-KUNNR", op: "contains", value: "22" },
            { check: "field", id: "ctxtZORD-KUNNR", op: "matches", value: "^\\d{4}$" },
            { check: "status", op: "equals", value: "" },
          ],
        },
      ],
    };
    const gen = join(import.meta.dir, "..", `.sap-ts-${process.pid}`);
    await mkdir(gen, { recursive: true });
    try {
      const files: string[] = [];
      for (const [i, t] of [created, popup, kinds].entries()) {
        const f = `t${i}.sap.ts`;
        await writeFile(join(gen, f), exportTest(t, "sap-ts").text.replace('"sap-ui-automation/test"', '"../../src/runner/index.js"'));
        files.push(f);
      }
      expect(await readFile(join(gen, "t1.sap.ts"), "utf8")).toContain('  if (await sap.control("wnd[1]/tbar[0]/btn[0]").exists()) await sap.press("wnd[1]/tbar[0]/btn[0]");');
      const k = await readFile(join(gen, "t2.sap.ts"), "utf8");
      expect(k).toContain("  // open\n  // the order\n");
      expect(k).toContain("vars.class = /Order (\\d+)/.exec");
      expect(k).toContain("  const cust = await sap.field(\"ctxtZORD-KUNNR\").value();");
      expect(k).toContain("toHaveTitle(/Order \\d+|a\\/b/)");
      expect(k).toContain('expect((await sap.screen()).title ?? "").toContain(`Order ${vars.order}`);');
      expect(k).toContain("await expect(sap).toContainText(cust);");
      // Type-checked as the repository is, against the SDK's own types.
      // A test that checks nothing still imports expect: an unused import, which the repository's own code may not have.
      await writeFile(join(gen, "tsconfig.json"), JSON.stringify({ extends: "../../tsconfig.json", compilerOptions: { noUnusedLocals: false }, include: [], files }));
      const tsc = Bun.spawnSync(["node", join(import.meta.dir, "../../node_modules/typescript-build/bin/tsc"), "-p", join(gen, "tsconfig.json")], { stdout: "pipe", stderr: "pipe" });
      expect(`${tsc.stdout.toString()}${tsc.stderr.toString()}`).toBe("");
      expect(tsc.exitCode).toBe(0);
      // Run by the test runner itself, on a fake SAP with writes on: the popup does not come again, the order is created anew.
      const { resolveConfig, runTests } = await import("../../src/runner/index.js");
      const config = resolveConfig({ use: { write: "on" }, expectTimeout: 300, outputDir: "out" }, gen);
      const run = await runTests({ config, files: files.map((f) => join(gen, f)), surfaces: [new FakeSap()], retries: 0 });
      expect(run.tests.map((t) => [t.title, t.status, t.error?.message])).toEqual([
        ["Create and display", "passed", undefined],
        ["with popup", "passed", undefined],
        ['kinds "of" `checks`', "passed", undefined],
      ]);
    } finally {
      await rm(gen, { recursive: true, force: true });
    }
  }, 30_000); // compiles the generated files in one go (TypeScript start included)
});

// ---- files in a shared recordings folder ---------------------------------------

describe("links in the recordings folder", () => {
  test("a link at the recording, its temp file or an export is replaced or refused, and its target stays as it was", async () => {
    const s = await setup({ SAP_WRITE: "on" });
    const away = await tmp("saprec-away-");
    const before = "the person's own file\n";
    for (const n of ["tmp", "vbs", "json"]) await writeFile(join(away, n), before);
    if (!(await linked(join(away, "tmp"), join(s.dir, "linked.saptest.json.tmp")))) return;
    await s.rec("start", { name: "linked" });
    await s.act({ do: "okcode", value: "/nZA03" });
    await s.rec("stop");
    expect((await s.file("linked.saptest.json")).steps.length).toBe(1);
    // An export over a link: refused unasked; with replace the link is replaced, not followed.
    await linked(join(away, "vbs"), join(s.dir, "linked.vbs"));
    const refused = await s.rec("export", { name: "linked", to: "vbs" });
    expect([refused.error, refused.text]).toEqual([true, `${join(s.dir, "linked.vbs")} exists and may hold edits. Pass "replace": true to write over it.`]);
    expect((await s.rec("export", { name: "linked", to: "vbs", replace: true })).error).toBe(false);
    expect((await lstat(join(s.dir, "linked.vbs"))).isFile()).toBe(true);
    // A recording over a link at its name.
    await linked(join(away, "json"), join(s.dir, "other.saptest.json"));
    expect((await s.rec("start", { name: "other" })).text).toContain("exists");
    await s.rec("start", { name: "other", replace: true });
    await s.act({ do: "okcode", value: "/nZA03" });
    await s.rec("stop");
    expect((await lstat(join(s.dir, "other.saptest.json"))).isFile()).toBe(true);
    for (const n of ["tmp", "vbs", "json"]) expect([n, await readFile(join(away, n), "utf8")]).toEqual([n, before]);
    expect((await readdir(away)).sort()).toEqual(["json", "tmp", "vbs"]);
    expect((await readdir(s.dir)).filter((f) => f.endsWith(".tmp") && f !== "linked.saptest.json.tmp")).toEqual([]);
  });

  test("sap_replay of a linked recording is refused, and the answer does not name the target", async () => {
    const { call, dir, sap, test: t } = await recordCreateAndDisplay();
    const away = await tmp("saprec-away-");
    const path = join(dir, "create-and-display.saptest.json");
    await writeFile(join(away, "elsewhere.saptest.json"), serializeTest(t));
    await rm(path);
    if (!(await linked(join(away, "elsewhere.saptest.json"), path))) return;
    sap.acts = [];
    const r = await call("sap_replay", { name: "Create and display" });
    expect([r.error, r.text]).toEqual([true, `${path} is a link or not a regular file: recordings are read from regular files only. Put the recording itself there.`]);
    expect(r.text).not.toContain(away);
    expect(sap.acts).toEqual([]);
  });

  test("a trace whose .trace folder is a link gets no screenshots there", async () => {
    const dir = await tmp("saprec-trace-");
    const away = await tmp("saprec-away-");
    if (!(await linked(away, join(dir, "linked.trace"), "dir"))) return;
    const sap = await connect({ surfaces: [new FakeSap()], trace: { dir, name: "linked", screenshots: true } });
    await sap.okcode("/nZA03");
    const { trace } = await sap.close();
    const t = parseTest(await readFile(trace as string, "utf8"));
    expect(t.steps[0]?.screen).toContain("ZA03");
    expect(t.steps[0]?.shot).toBeUndefined();
    expect(await readdir(away)).toEqual([]);
    // A real folder gets them.
    const own = await connect({ surfaces: [new FakeSap()], trace: { dir, name: "own", screenshots: true } });
    await own.okcode("/nZA03");
    await own.close();
    expect(await readFile(join(dir, "own.trace", "step-1.png"))).toEqual(FAKE_PNG);
  });
});

describe("an export does not replace a file unasked", () => {
  const recording: SapTest = {
    format: FORMAT,
    name: "display order",
    recorded: { at: "2026-01-02T03:04:05.000Z", surface: "webgui", system: "ABA", client: "800" },
    start: { transaction: "ZA03", program: "SAPMZA03", screen: "100" },
    variables: {},
    steps: [
      { action: { do: "okcode", value: "/nZA03" }, risk: "navigate" },
      { action: { do: "set", id: "ctxtZORD-VBELN", value: "5000" }, target: { id: "wnd[0]/usr/ctxtZORD-VBELN", type: "field", label: "Order" }, risk: "navigate" },
      { action: { do: "key", key: 0 }, risk: "navigate" },
    ],
  };

  test("sap-ts: a workflow saved in the library keeps its header; replace:true writes over it", async () => {
    const dir = await tmp("saprec-lib-");
    await writeFile(join(dir, "display-order.saptest.json"), serializeTest(recording));
    const fake = new FakeSap();
    const policy = policyFromEnv({ SAP_WRITE: "off" });
    const registry = new Registry([fake], policy);
    await registry.discover();
    const recorder = new Recorder({ dir, auto: false, by: "test" });
    const server = new McpServer({ name: "t", version: "0" });
    registerRecordTools(server, registry, policy, recorder);
    expect(registerCodeTools(server, registry, policy, recorder, undefined, { SAP_CODE_TOOLS: "on" })).toBe(true);
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    const workflow = { description: "Display an order", inputs: {}, verifies: "the order opens" };
    const saved = await call("sap_workflow_save", { name: "display order", workflow, code: exportSapTs(recording) });
    expect(saved.error).toBe(false);
    const path = join(dir, "display-order.sap.ts");
    const kept = await readFile(path, "utf8");
    expect(kept).toStartWith("// @sap-workflow ");
    const refused = await call("sap_record", { op: "export", name: "display order", to: "sap-ts" });
    expect([refused.error, refused.text]).toEqual([true, `${path} exists: a workflow in the library. Update it with sap_workflow_save, or pass "replace": true to write over it.`]);
    expect(await readFile(path, "utf8")).toBe(kept);
    const replaced = await call("sap_record", { op: "export", name: "display order", to: "sap-ts", replace: true });
    expect(replaced.error).toBe(false);
    expect(await readFile(path, "utf8")).toBe(exportSapTs(recording));
  }, 30_000);

  test("vbs: an edited export is kept; the command line writes over it only with --force", async () => {
    const s = await setup();
    await writeFile(join(s.dir, "display-order.saptest.json"), serializeTest(recording));
    expect((await s.rec("export", { name: "display order", to: "vbs" })).error).toBe(false);
    const path = join(s.dir, "display-order.vbs");
    const edited = `${await readFile(path, "utf8")}' my edit\r\n`;
    await writeFile(path, edited);
    expect((await s.rec("export", { name: "display order", to: "vbs" })).error).toBe(true);
    expect(await readFile(path, "utf8")).toBe(edited);
    const file = join(s.dir, "display-order.saptest.json");
    await expect(exportCommand([file, "--to", "vbs"], () => {})).rejects.toThrow(`${path} exists. Pass --force to write over it, or --out <file> for another file.`);
    expect(await readFile(path, "utf8")).toBe(edited);
    expect(await exportCommand([file, "--to", "vbs", "--force"], () => {})).toBe(0);
    expect(await readFile(path, "utf8")).toBe(exportTest(recording, "vbs").text);
    // --out to a link: refused, and with --force the link is replaced.
    const away = await tmp("saprec-away-");
    await writeFile(join(away, "mine.txt"), "mine\n");
    if (!(await linked(join(away, "mine.txt"), join(s.dir, "out.vbs")))) return;
    await expect(exportCommand([file, "--to", "vbs", "--out", join(s.dir, "out.vbs")], () => {})).rejects.toThrow("exists");
    expect(await exportCommand([file, "--to", "vbs", "--out", join(s.dir, "out.vbs"), "--force"], () => {})).toBe(0);
    expect(await readFile(join(away, "mine.txt"), "utf8")).toBe("mine\n");
  });
});

// ---- command line ---------------------------------------------------------------

describe("command line", () => {
  test("replay: exit code 0 on a pass, 1 on a failure, with a JUnit report", async () => {
    const { test: t, sap, dir, policy } = await recordCreateAndDisplay();
    const path = join(dir, "create-and-display.saptest.json");
    const out: string[] = [];
    expect(await replayCommand([path, "--var", "customer=3300", "--junit", join(dir, "r.xml")], [sap], policy, (s) => out.push(s))).toBe(0);
    expect(out.join("\n")).toContain("PASS  Create and display");
    expect(await readFile(join(dir, "r.xml"), "utf8")).toContain('failures="0"');
    // A link at the report's path is replaced, never written through.
    await writeFile(join(dir, "victim.txt"), "keep");
    await rm(join(dir, "r.xml"));
    await symlink(join(dir, "victim.txt"), join(dir, "r.xml"));
    expect(await replayCommand([path, "--var", "customer=3300", "--junit", join(dir, "r.xml")], [sap], policy, () => {})).toBe(0);
    expect(await readFile(join(dir, "victim.txt"), "utf8")).toBe("keep");
    expect((await lstat(join(dir, "r.xml"))).isFile()).toBe(true);
    t.steps[7]!.expect![0]!.value = "nope";
    await writeFile(path, JSON.stringify(t));
    expect(await replayCommand([path, "--json"], [sap], policy, (s) => out.push(s))).toBe(1);
    expect(JSON.parse(out.at(-1) as string)[0].passed).toBe(false);
    await expect(replayCommand([path, "--var", "nope=1"], [sap], policy)).rejects.toThrow("no test has a variable nope");
  });

  test("replay with a ledger: each step is a line from replay, and a save refused with writes off is one too", async () => {
    const { sap, dir } = await recordCreateAndDisplay();
    const path = join(dir, "create-and-display.saptest.json");
    const ledgerDir = join(dir, "ledger");
    const ledger = new Ledger(ledgerDir, "replay", () => new Date("2026-12-05T10:00:00Z"));
    expect(await replayCommand([path], [sap], policyFromEnv({ SAP_WRITE: "off" }), () => {}, ledger)).toBe(1);
    const lines = (await readFile(join(ledgerDir, "2026-12-05.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.every((l) => l.via === "replay")).toBe(true);
    // The refused save is the last line: a PREPARED run stays on the screen, it sends no /n (SAP-224).
    expect(lines.at(-1)).toMatchObject({ outcome: "refused", action: { do: "key", key: 11 }, risk: "commit" });
    expect(lines.at(-1).note).toContain("writes are off");
    expect(lines.filter((l) => l.outcome === "ran").length).toBeGreaterThan(0);
  });

  test("replay with a ledger: a secret-named variable is *** in it, from --var and from the recording", async () => {
    const { sap, dir } = await recordCreateAndDisplay();
    const path = join(dir, "create-and-display.saptest.json");
    await writeFile(path, (await readFile(path, "utf8")).replaceAll("customer", "api_token"));
    for (const [args, typed] of [[["--var", "api_token=3300"], "3300"], [[], "2200"]] as const) {
      const ledgerDir = await tmp("saprec-ledger-");
      const ledger = new Ledger(ledgerDir, "replay", () => new Date("2026-12-05T10:00:00Z"), {});
      expect(await replayCommand([path, ...args], [sap], policyFromEnv({ SAP_WRITE: "on" }), () => {}, ledger)).toBe(0);
      const text = await readFile(join(ledgerDir, "2026-12-05.jsonl"), "utf8");
      const lines = text.trim().split("\n").map((l) => JSON.parse(l));
      expect(lines.find((l) => l.action.id === "ctxtZORD-KUNNR")?.action.value).toBe("***");
      expect(text).not.toContain(typed);
    }
  });

  test("replay saves a receipt per recording in the state folder: a failure keeps the last pass; an edit drops it; no state folder, no receipt", async () => {
    const { test: t, sap, dir, policy } = await recordCreateAndDisplay();
    const path = join(dir, "create-and-display.saptest.json");
    const state = join(dir, "state");
    // No state folder given: no receipt anywhere, not in the user's default state folder either.
    const home = await tmp("saprec-home-");
    const saved = { HOME: process.env.HOME, XDG_STATE_HOME: process.env.XDG_STATE_HOME, LOCALAPPDATA: process.env.LOCALAPPDATA, USERPROFILE: process.env.USERPROFILE };
    Object.assign(process.env, { HOME: home, XDG_STATE_HOME: join(home, "xdg"), LOCALAPPDATA: join(home, "local"), USERPROFILE: home });
    try {
      // Bun on macOS may take the home folder from the system, not HOME: there the check below proves less.
      if (process.platform !== "darwin") expect(stateHome().startsWith(home)).toBe(true);
      expect(await replayCommand([path], [sap], policy, () => {})).toBe(0);
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    expect(await readdir(home)).toEqual([]);
    expect(await replayCommand([path], [sap], policy, () => {}, undefined, state)).toBe(0);
    const pass = await readReceipt(state, path);
    expect(pass).toMatchObject({ name: "Create and display", latest: { status: "passed", system: "ABA/800", surface: "webgui", write: "on", steps: { passed: 9, total: 9 } } });
    expect(pass?.lastPass?.at).toBe(pass?.latest.at as string);
    // Only how the run ended: no typed value, no status bar text.
    const [file] = await readdir(join(state, "replays"));
    const raw = await readFile(join(state, "replays", file as string), "utf8");
    expect(raw).not.toContain("2200");
    expect(raw).not.toContain("saved");
    if (process.platform !== "win32") expect((await lstat(join(state, "replays"))).mode & 0o077).toBe(0);
    // The same file with writes off stops before the save, PREPARED: not a pass, and the last pass stays.
    expect(await replayCommand([path], [sap], policyFromEnv({ SAP_WRITE: "off" }), () => {}, undefined, state)).toBe(1);
    const fail = await readReceipt(state, path);
    expect(fail).toMatchObject({ latest: { status: "prepared", prepared: 5, steps: { total: 9 } }, lastPass: pass?.lastPass });
    expect(fail?.latest.steps.passed).toBeLessThan(9);
    // The file changed: the old receipt is not for it, and a failure of the new content has no last pass.
    t.steps[7]!.expect![0]!.value = "nope";
    await writeFile(path, JSON.stringify(t));
    expect(await readReceipt(state, path)).toBeUndefined();
    expect(await replayCommand([path], [sap], policy, () => {}, undefined, state)).toBe(1);
    const edited = await readReceipt(state, path);
    expect(edited).toMatchObject({ latest: { status: "failed", steps: { total: 9 } } });
    expect(edited?.lastPass).toBeUndefined();
  });

  test("replay with writes off: the refused save is a PREPARED receipt, with SAP_WRITE=off in it and no pass", async () => {
    const { sap, dir } = await recordCreateAndDisplay();
    const path = join(dir, "create-and-display.saptest.json");
    const state = join(dir, "state");
    expect(await replayCommand([path], [sap], policyFromEnv({ SAP_WRITE: "off" }), () => {}, undefined, state)).toBe(1);
    expect(await readReceipt(state, path)).toMatchObject({ latest: { status: "prepared", prepared: 5, write: "off", steps: { passed: 4, total: 9 } } });
    expect((await readReceipt(state, path))?.lastPass).toBeUndefined();
  });

  test("sap_replay saves the recording's receipt in the server's state folder", async () => {
    const state = await tmp("saprec-state-");
    const { call, dir } = await recordCreateAndDisplay({ SAP_WRITE: "on" }, state);
    expect((await call("sap_replay", { name: "Create and display" })).error).toBe(false);
    expect(await readReceipt(state, join(dir, "create-and-display.saptest.json"))).toMatchObject({ latest: { status: "passed", steps: { passed: 9, total: 9 } } });
  });

  test("sap_replay: a resumed run (from) writes no receipt, the last full run's stays", async () => {
    const state = await tmp("saprec-state-");
    const { call, dir } = await recordCreateAndDisplay({ SAP_WRITE: "on" }, state);
    const path = join(dir, "create-and-display.saptest.json");
    await call("sap_replay", { name: "Create and display", from: 6 });
    expect(await readReceipt(state, path)).toBeUndefined();
    expect((await call("sap_replay", { name: "Create and display" })).error).toBe(false);
    const full = await readReceipt(state, path);
    expect(full).toMatchObject({ latest: { status: "passed", steps: { passed: 9, total: 9 } } });
    await call("sap_replay", { name: "Create and display", from: 6 });
    expect(await readReceipt(state, path)).toEqual(full);    // Resumed or repaired, and stopped by the checks before any step ran: still no receipt.
    for (const a of [{ from: 99 }, { repair: { why: "a popup", actions: [{ do: "key", key: 0 }] } }, { from: 6, variables: { nope: "1" } }]) {
      await call("sap_replay", { name: "Create and display", ...a });
      expect(await readReceipt(state, path)).toEqual(full);
    }
  });

  test("export: writes the file next to the recording", async () => {
    const { dir } = await recordCreateAndDisplay();
    const out: string[] = [];
    expect(await exportCommand([join(dir, "create-and-display.saptest.json"), "--to", "gherkin"], (s) => out.push(s))).toBe(0);
    expect(out[0]).toBe(join(dir, "create-and-display.feature"));
    expect(await readFile(out[0] as string, "utf8")).toContain("Feature: Create and display");
    expect(await exportCommand([join(dir, "create-and-display.saptest.json"), "--to", "sap-ts"], (s) => out.push(s))).toBe(0);
    expect(out[1]).toBe(join(dir, "create-and-display.sap.ts"));
    expect(await readFile(out[1] as string, "utf8")).toContain('await sap.okcode("/nZA01");');
  });
});
