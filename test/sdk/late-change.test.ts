/**
 * SAP-207, lab 2026-12-18: the Fiori reference solution of MD-01 (Manage Customer Master, Create Organization) was
 * refused with "The screen changed after {"do":"set","id":"Country-input",...} was judged" in 1 run of 4 on 0.8.1,
 * and before #243 at the step after Enter on the object page in most runs. The page answered the step before late:
 * the app sent one more OData request 30-450 ms after the wait had ended (recorder), and its answer redrew a field of
 * the same dialog ("Business Partner" turned from an input to a display). The step was judged on the page before that
 * change, and the act's read saw it.
 *
 * Now a change on the same page (the same app page, the same popups) is judged again, once, on a read that holds
 * still: the action runs only if the guard lets it run there as well, with no more risk than at first. Another page,
 * another popup, more risk, or a page that keeps changing: refused, as before. Fake Fiori tab: no SAP, no browser.
 */
import { describe, expect, test } from "bun:test";
import type { Action, Assessment, Driver, SessionInfo, Surface } from "../../src/core/types.js";
import { connect } from "../../src/sdk/index.js";
import { withPollMs } from "../../src/sdk/session.js";

const HEAD = "FIORI  Customer-manage  system S4H/300  user TESTER";
const PAGE = "PAGE Manage Customer Master (#Customer-manage&/)";
const dialog = (bp: string, extra: string[] = []) =>
  [
    HEAD,
    PAGE,
    'POPUP Dialog #__dialog1 "Create Organization": "Create Organization"',
    bp,
    '  Input #PostalCode-input "Postal Code": "94043"',
    '  Input #Country-input "Country/Region": (f4)',
    ...extra,
    '  Button #__button19 "OK"',
  ].join("\n");
const BEFORE = dialog('  Input #BusinessPartnerForEdit-input "Business Partner": (f4)');
/** The late answer to the step before: the same dialog, its "Business Partner" field drawn as a display. */
const LATE = dialog('  SmartField #BusinessPartnerForEdit "Business Partner": "–"');

/** A launchpad tab. `after(n)`: the view after the n-th read (the late change comes after the judgement's read). */
class LateTab implements Surface {
  readonly name = "fiori" as const;
  info: SessionInfo = { id: "fake:1", surface: "fiori", system: "S4H", client: "300", where: "fake", transaction: "Customer-manage", title: "Manage Customer Master" };
  reads = 0;
  view = BEFORE;
  acted: Action[] = [];
  assessed = 0;
  /** The view from read n on (1-based). */
  changes: [number, string][] = [];
  /** The risk of the action, by the view it is judged on. */
  risk: (view: string, a: Action) => Assessment = (_v, a) => ({ risk: "navigate", reason: a.do });
  driver(): Driver {
    const self = this;
    return {
      get info() {
        return self.info;
      },
      refresh: async () => ({ ...self.info }),
      valid: async () => true,
      look: async () => {
        self.reads++;
        for (const [n, v] of self.changes) if (self.reads === n) self.view = v;
        return self.view;
      },
      assess: async (a: Action) => {
        self.assessed++;
        return self.risk(self.view, a);
      },
      act: async (a: Action) => {
        self.acted.push(a);
        return `set ${String(a.id)}`;
      },
      screenshot: async () => Buffer.from(""),
      close: async () => {},
    };
  }
  async discover() {
    return [{ ...this.info }];
  }
  async open() {
    return this.driver();
  }
  async doctor() {
    return [];
  }
}

const sapOn = (tab: LateTab) => connect(withPollMs({ surfaces: [tab], write: "off" }, 5));

describe("SAP-207: a late change on the same Fiori page is judged again, once", () => {
  test("MD-01 live: the dialog redraws a field between the judgement and the act: judged again on it, and run", async () => {
    const tab = new LateTab();
    // Read 1: the judgement's; read 2: the act's, after the late answer.
    tab.changes = [[2, LATE]];
    const sap = await sapOn(tab);
    // Before: "The screen changed after {"do":"set","id":"Country-input","value":"US"} was judged, so nothing was done".
    await sap.set("Country-input", "US");
    expect(tab.acted).toEqual([{ do: "set", id: "Country-input", value: "US" }]);
    expect(tab.assessed).toBe(2);
    await sap.close();
  });

  test("a page that keeps changing (the late change, then another): refused after the one more judgement, nothing done", async () => {
    const tab = new LateTab();
    let n = 0;
    // Each read draws the field anew: the page never holds still.
    tab.changes = Array.from({ length: 60 }, (_, i) => [i + 2, dialog(`  SmartField #BusinessPartnerForEdit "Business Partner": "${n++}${i}"`)] as [number, string]);
    const sap = await sapOn(tab);
    await expect(sap.set("Country-input", "US")).rejects.toThrow('The screen changed after {"do":"set","id":"Country-input","value":"US"} was judged, so nothing was done');
    expect(tab.acted).toEqual([]);
    await sap.close();
  });

  test("guard, both ways: a late change that makes the action riskier (a press that now saves): refused, nothing done", async () => {
    const tab = new LateTab();
    const SAVE = dialog('  Input #BusinessPartnerForEdit-input "Business Partner": (f4)', ['  Button #activate "Save"']);
    tab.view = dialog('  Input #BusinessPartnerForEdit-input "Business Partner": (f4)', ['  Button #activate "Check"']);
    tab.changes = [[2, SAVE]];
    tab.risk = (v, a) => (a.do === "press" && v.includes('"Save"') ? { risk: "commit", reason: "Save" } : { risk: "navigate", reason: String(a.do) });
    const sap = await sapOn(tab);
    await expect(sap.press("activate")).rejects.toThrow();
    expect(tab.acted).toEqual([]);
    await sap.close();
  });

  test("a late change to another popup (a confirmation opened): refused as before, judged once, nothing done", async () => {
    const tab = new LateTab();
    tab.changes = [[2, `${LATE}\nPOPUP Dialog #__dialog2 "Save Changes?": "Save Changes?"\n  Button #__mbox-btn-0 "Yes"`]];
    const sap = await sapOn(tab);
    await expect(sap.set("Country-input", "US")).rejects.toThrow('The screen changed after {"do":"set","id":"Country-input","value":"US"} was judged, so nothing was done');
    expect(tab.acted).toEqual([]);
    expect(tab.assessed).toBe(1);
    await sap.close();
  });

  test("a late change that leaves for another app page: refused as before, judged once, nothing done", async () => {
    const tab = new LateTab();
    tab.changes = [[2, [HEAD, "PAGE New Customer - Customer (#Customer-manage&/C_BusinessPartnerCustomer(...))", '  Input #SearchTerm1::Field-input "Search Term 1":'].join("\n")]];
    const sap = await sapOn(tab);
    await expect(sap.set("Country-input", "US")).rejects.toThrow("The screen changed after");
    expect(tab.acted).toEqual([]);
    expect(tab.assessed).toBe(1);
    await sap.close();
  });

  test("the guard refuses the action on the changed page: refused, nothing done", async () => {
    const tab = new LateTab();
    tab.changes = [[2, LATE]];
    tab.risk = (v, a) => (v === LATE ? { risk: "commit", reason: "now a write" } : { risk: "navigate", reason: String(a.do) });
    const sap = await sapOn(tab);
    await expect(sap.set("Country-input", "US")).rejects.toThrow();
    expect(tab.acted).toEqual([]);
    await sap.close();
  });

  test("Web GUI: a change after the judgement on the same dynpro is still refused, not judged again (F8 can become Post)", async () => {
    const tab = new LateTab();
    tab.info = { ...tab.info, surface: "webgui" };
    (tab as { name: string }).name = "webgui";
    const head = "TRANSACTION ZA02  PROGRAM SAPMZA02  SCREEN 200  SYSTEM ABA (800)";
    tab.view = [head, 'WINDOW wnd[0]  "Change Order: Overview"', "wnd[0]/tbar[1]/btn[8]  button  Execute (F8)"].join("\n");
    tab.changes = [[2, [head, 'WINDOW wnd[0]  "Change Order: Overview"', "wnd[0]/tbar[1]/btn[8]  button  Post (F8)"].join("\n")]];
    const sap = await sapOn(tab);
    await expect(sap.key(8)).rejects.toThrow('The screen changed after {"do":"key","key":8} was judged');
    expect(tab.acted).toEqual([]);
    expect(tab.assessed).toBe(1);
    await sap.close();
  });

  test("a Web GUI app in the launchpad (Shell-startGUI): a change after the judgement in its frame is still refused, not judged again", async () => {
    // The PAGE line stays while the frame's dynpro changes: VA02 0102 -> 4001, and a popup in the frame (WINDOW wnd[1]).
    const tab = new LateTab();
    const frame = (rest: string[]) =>
      [
        "FIORI  Shell-startGUI  system S4H/300  user TESTER",
        "PAGE Change Sales Order (#Shell-startGUI)",
        "WEBGUI FRAME (SAP GUI for HTML inside the launchpad; its ids are SAP GUI scripting ids, its actions those of Web GUI)",
        ...rest,
      ].join("\n");
    const s0102 = ["TRANSACTION VA02  PROGRAM SAPMV45A  SCREEN 102  SYSTEM S4H (300)", 'WINDOW wnd[0]  "Change Sales Order"', "wnd[0]/tbar[1]/btn[8]  button  Execute (F8)"];
    const s4001 = ["TRANSACTION VA02  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM S4H (300)", 'WINDOW wnd[0]  "Change Standard Order: Overview"', "wnd[0]/tbar[1]/btn[8]  button  Post (F8)"];
    for (const after of [frame(s4001), frame([...s0102, 'WINDOW wnd[1]  "Save Document"', "wnd[1]/usr/btnSPOP-OPTION1  button  Yes"])]) {
      tab.view = frame(s0102);
      tab.reads = 0;
      tab.assessed = 0;
      tab.changes = [[2, after]];
      const sap = await sapOn(tab);
      await expect(sap.key(8)).rejects.toThrow('The screen changed after {"do":"key","key":8} was judged');
      expect(tab.acted).toEqual([]);
      expect(tab.assessed).toBe(1);
      await sap.close();
    }
  });

  test("a Web Dynpro app in the launchpad: a change in its frame is still refused, not judged again", async () => {
    const tab = new LateTab();
    const wda = (field: string) => [HEAD, "PAGE Change Order (#Order-change)", "WEBDYNPRO FRAME (Web Dynpro inside the launchpad)", field].join("\n");
    tab.view = wda('  Input #WD12 "Order": "1"');
    tab.changes = [[2, wda('  Input #WD12 "Order": "2"')]];
    const sap = await sapOn(tab);
    await expect(sap.set("WD12", "3")).rejects.toThrow("The screen changed after");
    expect(tab.acted).toEqual([]);
    expect(tab.assessed).toBe(1);
    await sap.close();
  });
});
