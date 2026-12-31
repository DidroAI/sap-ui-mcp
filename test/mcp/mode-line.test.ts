/**
 * SAP-141: a screen in change mode says so under the view's header, and with writes off that Save is left to the user
 * (the guard's handover) (field test 2026-12-15: "OVAK and OVA8 opened as 'Change View' although the tool is read-only", 22 of 64
 * runs). The guard is not touched: Save is refused as before.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { modeLine, withMode } from "../../src/guard/mode.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { recorderOptionsFromEnv } from "../../src/record/recorder.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSap } from "../helpers/record-fakes.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();
const HEAD = "TRANSACTION VOV4  PROGRAM SAPL080O  SCREEN 1002  SYSTEM ABA (800)  USER U";
/** The compact view of a customizing view in change mode (VOV4, synthetic). */
const CHANGE = [
  HEAD,
  'WINDOW wnd[0]  "Change View "Item Category Assignment": Overview"',
  "tbar[0]  toolbar  Save {btn[11]} (Ctrl+S), Back {btn[3]} (F3), Exit {btn[15]} (Shift+F3)",
  "btn[28]  button  Change -> Display (Ctrl+F4)",
  "tblSAPL080OTCTRL_V_T184  table  rows 3 (visible 10)",
].join("\n");
const OFF = "MODE change  (writes are off: Save is left for the user)";

describe("the mode line", () => {
  test("Save on offer in the system toolbar: change mode, in the compact and in the full view, in any language", () => {
    expect(modeLine(CHANGE, true)).toBe(OFF);
    expect(modeLine(CHANGE, false)).toBe("MODE change");
    expect(modeLine(CHANGE.replace("Save {btn[11]}", "Sichern {btn[11]}").replace("Change View", "Sicht"), true)).toBe(OFF);
    const full = [HEAD, 'WINDOW wnd[0]  "Change View"', "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)", "wnd[0]/tbar[0]/btn[3]  button  Back (F3)"].join("\n");
    expect(modeLine(full, true)).toBe(OFF);
  });
  test("a display screen, Save greyed out or not there: no line", () => {
    expect(modeLine(CHANGE.replace("Save {btn[11]} (Ctrl+S), ", ""), true)).toBeUndefined();
    const greyed = [HEAD, 'WINDOW wnd[0]  "Display View"', "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)  (greyed out: SAP does not offer it now)", "wnd[0]/tbar[0]/btn[3]  button  Back (F3)"].join("\n");
    expect(modeLine(greyed, true)).toBeUndefined();
  });
  test("a selection screen or a report (Save keeps a variant there): no line", () => {
    const report = [HEAD, 'WINDOW wnd[0]  "Data Browser: Table KNB1: Selection Screen"', "tbar[0]  toolbar  Save as Variant... {btn[11]} (Ctrl+S), Back {btn[3]} (F3)", "btn[8]  button  Execute (F8)"].join("\n");
    expect(modeLine(report, true)).toBeUndefined();
    const select = [HEAD, 'WINDOW wnd[0]  "Stock"', "tbar[0]  toolbar  Save as Variant... {btn[11]} (Ctrl+S)", "ctxtMS_MATNR-LOW  field  Material = \"\"  (edit)", "txt%_MS_MATNR_%_APP_%-TEXT  label  Material"].join("\n");
    expect(modeLine(select, true)).toBeUndefined();
    // SE16N: F8 is "Online", and Save keeps a variant.
    const se16n = [HEAD, 'WINDOW wnd[0]  "General Table Display"', "tbar[0]  toolbar  Back {btn[3]} (F3), Save: Save as Variant {btn[11]} (Ctrl+S)", "btn[8]  button  Online (F8)"].join("\n");
    expect(modeLine(se16n, true)).toBeUndefined();
    // ECC's SE16N: Save without "variant", F8 "Online".
    expect(modeLine(se16n.replace("Save: Save as Variant", "Save"), true)).toBeUndefined();
  });
  test('Execute behind the toolbar\'s "More" or ">>", or greyed out, in the compact view: a report, no line', () => {
    const narrow = (line: string) => [HEAD, 'WINDOW wnd[0]  "Customer Line Items"', "tbar[0]  toolbar  Save {btn[11]} (Ctrl+S), Back {btn[3]} (F3)", line, 'ctxtDD_KUNNR-LOW  field  Customer = ""  (edit)'].join("\n");
    expect(modeLine(narrow('behind "More": Get Variant {btn[17]} (Shift+F5), Execute {btn[8]} (F8)'), true)).toBeUndefined();
    expect(modeLine(narrow('behind ">>": Execute: Run the report {tbar[1]/btn[8]} (F8)'), true)).toBeUndefined();
    expect(modeLine(narrow('behind "More": Online {btn[8]} (F8)'), true)).toBeUndefined();
    expect(modeLine(narrow("greyed out (SAP does not offer these now): Execute {btn[8]}, Delete {btn[14]}"), true)).toBeUndefined();
    // Another button behind "More" is no report.
    expect(modeLine(narrow('behind "More": Other View {btn[17]} (Shift+F5), Print {btn[86]} (Ctrl+P)'), true)).toBe(OFF);
  });
  test("a classic list (a report's output): no line", () => {
    const list = ["TRANSACTION V.14  PROGRAM SAPMSSY0  SCREEN 120  SYSTEM ABA (800)", 'WINDOW wnd[0]  "Sales Orders Blocked for Delivery"', "tbar[0]  toolbar  Save {btn[11]} (Ctrl+S), Back {btn[3]} (F3)", "usr  list  3 rows"].join("\n");
    expect(modeLine(list, true)).toBeUndefined();
  });
  test("the system toolbar not read (behind a popup), or no SAP GUI screen (Fiori, Web Dynpro): no line", () => {
    expect(modeLine([HEAD, 'WINDOW wnd[0]  "Change View"', 'WINDOW wnd[1]  "Information"', "tbar[0]  toolbar  Save {btn[11]} (Ctrl+S)"].join("\n"), true)).toBeUndefined();
    expect(modeLine(`FIORI  PurchaseOrder-manage  system S4H/300\n${CHANGE.split("\n").slice(1).join("\n")}`, true)).toBeUndefined();
  });
  test("it goes under the header and the NUMBERS line, once", () => {
    const numbered = CHANGE.replace(HEAD, `${HEAD}\nNUMBERS 1.234,56  (decimal comma)`);
    const out = withMode(numbered, true).split("\n");
    expect(out.slice(0, 3)).toEqual([HEAD, "NUMBERS 1.234,56  (decimal comma)", OFF]);
    expect(withMode(withMode(CHANGE, true), true)).toBe(withMode(CHANGE, true));
  });
});

async function server(write: "on" | "off") {
  const sap = new FakeSap();
  const dir = await tmp("sapmode-");
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [sap], record: recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test") });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  return { sap, call };
}

describe("the answers say it", () => {
  test("writes off: the overview with Save says change mode and that Save is left for the user; Save is still refused and handed over", async () => {
    const { sap, call } = await server("off");
    const r = await call("sap_act", { actions: [{ do: "okcode", value: "/nZA01" }, { do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, { do: "key", key: 0, expect: { screen: "200" } }] });
    expect(r.text).toContain(`SYSTEM ABA (800)\n${OFF}\n`);
    const look = await call("sap_look", {});
    expect(look.text).toContain(OFF);
    const full = await call("sap_look", { full: true });
    expect(full.text).toContain(OFF);
    const save = await call("sap_act", { action: { do: "key", key: 11 } });
    expect(save.error).toBe(true);
    expect(save.text).toContain("writes are off");
    expect(save.text).toContain("is left for the user");
    expect(sap.orders.size).toBe(1);
  });
  test("writes on: the line says the mode only; display and initial screens have none", async () => {
    const { call } = await server("on");
    const first = await call("sap_act", { action: { do: "okcode", value: "/nZA01" } });
    expect(first.text).not.toContain("MODE change");
    const r = await call("sap_act", { actions: [{ do: "set", id: "ctxtZORD-KUNNR", value: "2200" }, { do: "key", key: 0, expect: { screen: "200" } }] });
    expect(r.text).toContain("SYSTEM ABA (800)\nMODE change\n");
    expect(r.text).not.toContain("writes are off");
  });
});
