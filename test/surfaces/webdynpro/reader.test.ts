/**
 * The Web Dynpro reader (SAP-61 stage 2) in a real Chrome, on made-up screens in the shapes Web Dynpro draws
 * (test/helpers/webdynpro-fixtures.ts): the whole view of each, compared line by line.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/webdynpro/reader.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import { compact } from "../../../src/view/compact.js";
import { extractWdaFacts } from "../../../src/surfaces/webdynpro/facts.js";
import { extractWda } from "../../../src/surfaces/webdynpro/page.js";
import { wdaControlView, wdaView } from "../../../src/surfaces/webdynpro/view.js";
import { openTestPage } from "../../helpers/shared-chrome.js";
import { WDA_CONFIRM, WDA_GAF, WDA_MIN, WDA_OVP_VIEW, WDA_POPOVER, WDA_TREE, WDA_VH, wdaOvp } from "../../helpers/webdynpro-fixtures.js";
import { assessWda } from "../../../src/surfaces/webdynpro/assess.js";
import { ACT_ATTR, type MarkRequest, markWda } from "../../../src/surfaces/webdynpro/controls.js";

const exe = process.env.SAP_TEST_CHROME;

describe.skipIf(!exe)("the Web Dynpro reader in a real Chrome", () => {
  let context: BrowserContext;
  let page: Page;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
  });
  afterAll(async () => {
    await context?.close();
  });

  async function read(html: string, options: { compact?: boolean; system?: string } = {}) {
    await page.setContent(html);
    const facts = await page.evaluate(extractWdaFacts);
    const p = await page.evaluate(extractWda, { rows: 120 });
    return { view: wdaView(facts, p, options), page: p, facts };
  }

  test("an object page: toolbar with hotkeys and a menu, tabs, a form with labels, a unit and a field with none, required and value help, dropdown, checkbox, footer", async () => {
    const { view } = await read(wdaOvp("s4"), { system: "ZTS (100)" });
    expect(view.split("\n")).toEqual(WDA_OVP_VIEW);
    // Hidden: a tab not on show, a menu not open, hotkeys, separators, the busy indicator.
    expect(view).not.toContain("Hidden Button");
    expect(view).not.toContain("Consistency");
  });

  test("the same page as older releases draw it (JavaScript lsdata, stable ids as DOM ids, upper case) reads the same", async () => {
    const { view } = await read(wdaOvp("ecc"), { system: "ZTS (100)" });
    expect(view.split("\n")).toEqual(WDA_OVP_VIEW);
  });

  test("the full view: stable ids whole", async () => {
    const { view } = await read(wdaOvp("s4"), { compact: false });
    expect(view).toContain("fpm_ovp_component./ztest/order:page_header.fpm_ca_toolbar_element_id_2  button  Edit  (Ctrl+E)");
    expect(view).toContain('fpm_form_uibb_gl2./ztest/order.fpm_form_uibb_gl2_/ztest/wdcc_order_00_:v_form.fgl2_5e7a0c3d9b2f4e61a08c7d4220ac4711.1  field  Carrier = ""  (edit, required, f4)');
  });

  test("a tree: the fixed and the scrolling half make one row; levels, open and closed nodes, a selected row, a column empty in every row named once", async () => {
    const { view } = await read(WDA_TREE);
    expect(view.split("\n")).toEqual([
      "WEBDYNPRO /ZTEST/ORDER",
      'WINDOW main  "Display Test Order 4711"',
      'dynamic_table  tree  "All Items"  rows 3 (visible 5); columns: Item Hierarchy | Gross Weight | Unit | Hazardous; empty: Package ID',
      "  row 0: [-] Vehicle 0001 | 3,672 | KG | [ ]",
      "  row 1:   [+] Freight Unit 4711 | 1,890 | KG | [x]  (selected)",
      "  row 2:   Product 10 | 1,890 | KG | [ ]",
      "fpm_expand_all  button  Expand All",
    ]);
  });

  test("a popup of Web Dynpro's own: its buttons by their place; behind it, the main window keeps what it shows", async () => {
    const { view } = await read(WDA_CONFIRM);
    expect(view.split("\n")).toEqual([
      "WEBDYNPRO /ZTEST/ORDER",
      'WINDOW main  "Change Test Order 4711"',
      'inp_descr  field  Description = "Rush order"  (edit)',
      "  (2 more lines behind the popup: buttons, links, empty fields, tables; sap_look full=true shows them)",
      'WINDOW popup1  "Save Changes"',
      "text_view  text  Do you want to save your changes?",
      "popup1/btn[0]  button  Yes  (accept)",
      "popup1/btn[1]  button  No  (reject)",
      "popup1/btn[2]  button  Cancel",
    ]);
    // A confirmation popup is an alertdialog (live, S/4 WDR_TEST_POPUP_3_BUTTONS): read as a popup all the same, not
    // as lines of the main window, and the main window's controls are behind it.
    const alert = await read(WDA_CONFIRM.replace('ct="PW_standards" role="dialog"', 'ct="PW_standards" role="alertdialog"'));
    expect(alert.view).toBe(view);
    // The full view keeps the main window whole.
    const full = (await read(WDA_CONFIRM, { compact: false })).view;
    expect(full).toContain("ztest_order.main:v_main.btn_save  button  Save  (emphasized)");
    expect(full).toContain('ztest_order.main:v_main.inp_ref  field  Reference = ""  (edit)');
  });

  test("a popover (FPM's Restrict Results, a quick view) is a popup window: its title, its controls, judged as a popup's (SAP-139)", async () => {
    const { view, page: p } = await read(WDA_POPOVER);
    expect(view).toContain('WINDOW popup1  "Restrict Results"');
    expect(view.slice(view.indexOf("WINDOW popup1"))).toContain("btn_cancel  button  Cancel");
    expect(view.slice(0, view.indexOf("WINDOW popup1"))).not.toContain("btn_ok");
    // Cancel declines it; OK with input in the popup agrees to it (refused with writes off); Escape closes it.
    expect(assessWda({ do: "press", id: "btn_cancel" }, p, { language: "EN" })).toMatchObject({ risk: "navigate", reason: expect.stringContaining("declines the popup") });
    expect(assessWda({ do: "press", id: "btn_ok" }, p, { language: "EN" }).risk).toBe("commit");
    expect(assessWda({ do: "key", key: "Escape" }, p, { language: "EN" })).toMatchObject({ risk: "navigate", reason: expect.stringContaining("closes the popup") });
    expect(p.windows[1]?.kind).toBe("popover");
    // The act agrees with the view: a main-window control behind the popover is not clicked.
    for (const [dom, sid, label] of [["WD02", "ztest_order.main:v_search.btn_restrict", "Restrict Results"], ["WD03", "ztest_order.main:v_search.fiori_go", "Go"]] as const) {
      const req: MarkRequest = { dom, sid, kind: "button", label, part: "self", attr: ACT_ATTR };
      expect(await page.evaluate(markWda, req)).toBe('it is behind the popup "Restrict Results": close the popup first (or use a control in it)');
    }
    const inPopover: MarkRequest = { dom: "WDFE", sid: "ztest_order.max_hits:v_edit.btn_cancel", kind: "button", label: "Cancel", part: "self", attr: ACT_ATTR };
    expect(typeof (await page.evaluate(markWda, inPopover))).toBe("object");
  });

  test("a token field without an input of its own: its tokens, never its lsdata 0 (its DOM id)", async () => {
    // Live, S/4 S_EPM_FPM_PO 2026-12-06: the conditions popup's token list read as = "WD015C".
    const tk = (id: string, sid: string, tokens: string) =>
      `<label id="${id}-l" ct="L" lsdata='{"1":"${id}","3":"Included"}' for="${id}">Included</label><div id="${id}" ct="TOKENIZER" data-cust-sidztest.main&#x3a;v.${sid}="" lsdata='{"0":"${id}","1":"N"}' role="list" class="c2Tokenizer--noInput" style="display:inline-block;width:200px;height:20px">${tokens}</div>`;
    const html = WDA_MIN.replace("</body>", `${tk("WD15C", "tkn_none", "")}${tk("WD16C", "tkn_one", '<div ct="TOKEN" role="listitem">=4711</div>')}</body>`);
    const { view } = await read(html);
    expect(view).toContain('tkn_none  field  Included = ""  (edit)');
    expect(view).toContain('tkn_one  field  Included = "=4711"  (edit)');
    expect(view).not.toContain("WD15C");
  });

  test("a value help: token search fields with value help, Go, the result table without its blank rows, Cancel by its place", async () => {
    const { view, page: p } = await read(WDA_VH);
    expect(view.split("\n")).toEqual([
      "WEBDYNPRO /ZTEST/ORDER",
      'WINDOW main  "Display Test Order"',
      "  (1 more lines behind the popup: buttons, links, empty fields, tables; sap_look full=true shows them)",
      'WINDOW popup1  "Search: Carrier"',
      "fiori_go  button  Go  (emphasized)",
      'tk_attr_1  field  Carrier = "ZT*"  (edit, f4)',
      'tk_attr_2  field  City = ""  (edit, f4)',
      'c_table  table  "Items (3)"  rows 3 (visible 7); columns: Carrier | Name',
      "  row 0: ZT01 | Test Carrier One",
      "  row 1: ZT02 | Test Carrier Two",
      "  row 2: ZT03 | Test Carrier Three",
      "popup1/btn[0]  button  Cancel",
    ]);
    // sap_look with the table's id: its rows; with rows, those of them.
    expect(wdaControlView(p, "c_table", { from: 1, to: 1 }).split("\n")).toEqual(['c_table  table  "Items (3)"  rows 3 (visible 7); columns: Carrier | Name', "  row 1: ZT02 | Test Carrier Two"]);
    expect(wdaControlView(p, "popup1/btn[0]")).toBe("popup1/btn[0]  button  Cancel");
  });

  test("a wizard: its roadmap, Previous and Next, the messages on one line", async () => {
    const { view } = await read(WDA_GAF);
    expect(view.split("\n")).toEqual([
      "WEBDYNPRO ZTEST_WIZARD  CONFIG ZTEST_WIZARD_CFG",
      'WINDOW main  "Create Test Booking: Step 2 (Details)"',
      "roadmap  roadmap  Select > [Details] > Review",
      "previous_step_cp  button  Previous",
      "next_step_cp  button  Next",
      "MESSAGES  E: Enter a carrier; W: The date is in the past",
    ]);
  });

  test("the compact view of the whole server leaves these lines as they are", async () => {
    for (const html of [wdaOvp("s4"), WDA_TREE, WDA_CONFIRM, WDA_VH, WDA_GAF]) {
      const { view } = await read(html);
      expect(compact(view, { numbers: false })).toBe(view);
    }
  });

  test("the reader changes nothing in the page", async () => {
    await page.setContent(wdaOvp("ecc"));
    const before = await page.content();
    await page.evaluate(extractWda, { rows: 120 });
    expect(await page.content()).toBe(before);
  });

  test("lsdata cut short or malformed in an array is read as none, not looped on for ever", async () => {
    // Older releases' JavaScript lsdata: "[1" (cut short) and "[1}" (a wrong closer) once hung the page's read.
    const bad = (id: string, ls: string) => `<div id="${id}" ct="B" lsdata="${ls}" role="button">Odd ${id}</div>`;
    await page.setContent(WDA_MIN.replace("</body>", `${bad("WD90", "{0:'Cut',5:[1,2")}${bad("WD91", "{0:'Wrong',5:[1}")}</body>`));
    const read = page.evaluate(extractWda, { rows: 120 });
    const hung = new Promise<"hung">((r) => setTimeout(() => r("hung"), 5000).unref());
    expect(await Promise.race([read.then(() => "read"), hung])).toBe("read");
  });
});
