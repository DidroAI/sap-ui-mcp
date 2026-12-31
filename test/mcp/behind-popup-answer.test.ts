/**
 * A step sent behind a popup: the answer lists the popup's buttons and says to answer or close it, and names no one of
 * them as the call to send (PR #352 review). Naming its Cancel would have pointed away from the call that worked:
 * campaign 090f REP-05/06 (Fiori), the batch's own set + Enter had put a date range in the "Journal Entry Date" value
 * help, and the next call answered it ([press valueHelpDialog-ok, press btnGo]); Cancel would have dropped the range and
 * Go would have read without it. MD-07 (Web GUI "Key Combination"): the next call chose an option and pressed Choose;
 * Cancel and the step again opens the same popup. Synthetic views, no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { behindPopup as webguiBehind } from "../../src/surfaces/webgui/popups.js";

describe("Web GUI: a step behind a popup that asks something", () => {
  // MD-07 shape: btn[17] opened "Key Combination"; the next step of the batch was sent behind it.
  const KEYS = [
    "TRANSACTION VK11  PROGRAM SAPMV13A  SCREEN 100  SYSTEM XYZ (100)",
    'WINDOW wnd[0]  "Create Condition Records"',
    'wnd[0]/usr/ctxtRV13A-KSCHL  field  Condition type = "PR00"  (edit)  (f4)',
    "wnd[0]/tbar[1]/btn[17]  button  Key Combination (Shift+F5)",
    'WINDOW wnd[1]  "Key Combination"',
    "wnd[1]/usr/radRV130-SELKZ[0,0]  radio  [x] Customer/material with release status",
    "wnd[1]/usr/radRV130-SELKZ[1,0]  radio  [ ] Material with release status",
    "wnd[1]/tbar[0]/btn[0]  button  Choose (Enter)",
    "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
  ].join("\n");
  test("lists Choose and Cancel, and names no call", () => {
    const said = webguiBehind(KEYS, "wnd[0]/tbar[1]/btn[17]", "press") ?? "";
    expect(said).toContain('btn[0] "Choose (Enter)"');
    expect(said).toContain('btn[12] "Cancel (F12)"');
    expect(said).toEndWith("Answer the popup first.");
    expect(said).not.toContain('"do":"press"');
  });
});

describe("Fiori, through the driver: a press behind a value help that holds the batch's own input", () => {
  test("REP-05 shape: the answer lists OK and Cancel, and names neither as the call", async () => {
    const { scriptedDriver } = await import("../helpers/fiori-tabs.js");
    const popup = [
      'POPUP ValueHelpDialog #valueHelpDialog "Journal Entry Date": "Journal Entry Date"',
      '  Title #valueHelpDialog-title "Journal Entry Date": "Define Conditions: Journal Entry Date"',
      '    DatePicker #__picker2 "Conditions Value": "01/01/2019" placeholder="from"',
      '    DatePicker #__picker3 "Conditions Value": "12/31/2019" placeholder="to"',
      '    Button #__button24 "Add Condition"',
      '  AssociativeOverflowToolbar #valueHelpDialog-footer "Journal Entry Date":',
      '    Button #valueHelpDialog-ok "OK"',
      '    Button #cancel "Cancel"',
    ].join("\n");
    const { d } = scriptedDriver((name, arg) => {
      if (name === "ui5Control" && (arg as { op?: string }).op === "click") return { status: "TARGET", note: "Button #btnGo" };
      if (name === "ui5PopupOpen") return true;
      if (name === "ui5Look") return `PAGE Manage Customer Line Items (#Customer-manageLineItems&/)\n${popup}`;
      return undefined;
    });
    const err = await d.act(normalizeAction({ do: "press", id: "btnGo" })).catch((e: Error) => e.message);
    expect(err).toContain('a popup covers it: ValueHelpDialog "Journal Entry Date" is open (its buttons: #__button24 "Add Condition", #valueHelpDialog-ok "OK", #cancel "Cancel"); answer or close it first.');
    expect(err).not.toContain('"do":"press"');
  });
});
