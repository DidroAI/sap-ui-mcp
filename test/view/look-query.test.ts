/**
 * sap_look with "query": the lines of the view that hold a text or a part of an id, with the lines that say where
 * they are (header, window or page, status bar, the containers above them), as Playwright CLI's agents grep their
 * snapshot files (bench 2026-12-08). On every surface: the view's own lines, searched. Synthetic views.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { queryView, searchView } from "../../src/view/query.js";
import { readArgsOf } from "../../src/core/reads.js";
import { ActionError } from "../../src/core/types.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";
import { UNCHANGED } from "../../src/mcp/look-tools.js";

const FIORI = [
  "FIORI  Synthetic-manage  system XYZ/100  user TESTER",
  "PAGE Customer 4711 (#Synthetic-manage&/C('4711'))",
  "Button #edit \"Edit\"",
  "uxap.ObjectPageSection #general \"General Information\"",
  "  uxap.ObjectPageSubSection #address \"Address\"",
  "    form.SmartForm #addressForm",
  '      Input #street "Street": "Main Street 1"',
  '      Input #city "City": "Springfield" (f4)',
  "uxap.ObjectPageSection #sales \"Sales Area\"",
  "  uxap.ObjectPageSubSection #terms \"Billing\"",
  '    Input #pterms "Payment Terms": "0001 (Pay immediately)" (f4)',
  '    Input #incoterms "Incoterms": "FOB"',
  'smarttable.SmartTable #contacts header="Contacts"',
  "  Table #contactsTable \"Contacts\": columns: Name | City",
  "    row: Jane Roe | Shelbyville",
  "    row: John Doe | Capital City",
].join("\n");

const GUI = [
  "TRANSACTION ZT05  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)",
  'WINDOW wnd[0]  "Synthetic List"',
  "okcd  command-field",
  'ctxtZHDR-ORG  field  Sales Organization = "1000"  (edit)  (f4)',
  'ctxtZHDR-CUST  field  Customer = "4711"  (edit)',
  "cntlGRID1/shell  grid  93 rows; columns: VBELN=Sales Document | KUNNR=Customer | NETWR=Net Value",
  "  row 0: 9001 | 4711 | 100,00",
  "  row 1: 9002 | 4712 | 200,00",
  "  row 2: 9003 | 4711 | 300,00",
  '  ... 90 more rows (shown: 0 to 2): sap_look {"id":"cntlGRID1/shell","rows":"3-92"} reads them',
  "btnSAVE  button  Save",
  "sbar  status  S: 93 documents selected",
].join("\n");

describe("queryView", () => {
  test("SAP-142: several words are a line that holds them all, in any order; a quoted text is one text", () => {
    expect(searchView(GUI, "4711 customer").found).toBe(1);
    expect(queryView(GUI, "customer 4711")).toContain('ctxtZHDR-CUST  field  Customer = "4711"  (edit)');
    expect(searchView(GUI, '"customer 4711"').found).toBe(0);
    expect(searchView(GUI, "4711 | organization").found).toBe(4);
  });
  test("SAP-142: words no one line holds together: the lines with any of them, and the answer says so", () => {
    // MM03 (field test 2026-12-15): "DISMM DISLS BESKZ" matched nothing.
    const r = searchView(GUI, "ZHDR-ORG ZHDR-CUST NOSUCH");
    expect(r.found).toBe(2);
    expect(r.text.split("\n")[0]).toBe('QUERY "ZHDR-ORG ZHDR-CUST NOSUCH": no line holds all of its words; the lines with any of them ("zhdr-org|zhdr-cust|nosuch"): 2 of 9 lines match, shown with their containers; without "query", the whole view.');
    expect(r.text).toContain("ctxtZHDR-ORG  field");
    expect(r.text).toContain("ctxtZHDR-CUST  field");
    // Not while another view is still to be searched (the full view, in the same call).
    expect(searchView(GUI, "ZHDR-ORG ZHDR-CUST", { anyWords: false }).found).toBe(0);
  });
  test("SAP-142: a table the view shows part of: nothing found says how to search all its rows", () => {
    // SE16N (field test 2026-12-15): "Sold-To" was row 30 of 328 fields, 16 on screen.
    const se16n = [
      "TRANSACTION SE16N  PROGRAM SAPLSE16N  SCREEN 120  SYSTEM XYZ (100)",
      'WINDOW wnd[0]  "General Table Display"',
      "tblSAPLSE16NSELFIELDS_TC  table  rows 328 (visible 16)  (cell id: <id>[col,row])",
      "  row 0: Fld Name=Client",
      "  row 1: Fld Name=Delivery",
    ].join("\n");
    const r = searchView(se16n, "Sold-To");
    expect(r.found).toBe(0);
    expect(r.text.split("\n")[0]).toContain(
      'Only the rows on screen were searched: tblSAPLSE16NSELFIELDS_TC shows 16 of its 328 rows: {"id":"tblSAPLSE16NSELFIELDS_TC","rows":"0-199","query":"Sold-To"} searches rows 0-199.',
    );
    // A match in it says so too; a table shown whole says nothing.
    expect(searchView(se16n, "Delivery").text.split("\n")[0]).toContain("Only the rows on screen were searched");
    expect(searchView(se16n.replace("rows 328 (visible 16)", "rows 2 (visible 16)"), "Sold-To").text).not.toContain("Only the rows");
    // A grid whose view ends in "... N more rows": that read, with the query (SU3's parameters, live 2026-12-15).
    expect(searchView(GUI, "nosuch").text.split("\n")[0]).toContain('Only the rows on screen were searched: cntlGRID1/shell has 90 more rows: {"id":"cntlGRID1/shell","rows":"3-92","query":"nosuch"} searches them.');
    // A call that reads 200 of the rows not shown names its range; one stub of two ranges, the one it names last.
    const big = GUI.replace('  ... 90 more rows (shown: 0 to 2): sap_look {"id":"cntlGRID1/shell","rows":"3-92"} reads them', '  ... 800 more rows (shown: 0 to 99): sap_look {"id":"cntlGRID1/shell","rows":"100-299"} reads them (200 at a time)');
    expect(searchView(big, "nosuch").text).toContain('{"id":"cntlGRID1/shell","rows":"100-299","query":"nosuch"} searches rows 100-299.');
    const two = GUI.replace('  ... 90 more rows (shown: 0 to 2): sap_look {"id":"cntlGRID1/shell","rows":"3-92"} reads them', '  ... 260 more rows (shown: 100 to 119): sap_look {"id":"cntlGRID1/shell","rows":"0-99"} or sap_look {"id":"cntlGRID1/shell","rows":"120-279"} reads them');
    expect(searchView(two, "nosuch").text).toContain('{"id":"cntlGRID1/shell","rows":"120-279","query":"nosuch"} searches rows 120-279.');
  });
  test("SAP-142: the rows read by id and rows (read): the table's line names no call; the next range is still named", () => {
    const read = [
      "tblSAPLSE16NSELFIELDS_TC  table  rows 328 (visible 16, first 0)  (cell id: <id>[col,row])",
      "  row 29: Fld Name=Sold-To Party",
      "  row 150: Fld Name=Field 150",
      '  ... 128 more rows (shown: 0 to 199): sap_look {"id":"tblSAPLSE16NSELFIELDS_TC","rows":"200-327"} reads them',
    ].join("\n");
    for (const q of ["Nope", "Sold-To", "Field 150"]) expect(searchView(read, q, { full: true, read: true }).text).not.toContain("shows 16 of its 328 rows");
    expect(searchView(read, "Nope", { full: true, read: true }).text).toContain('{"id":"tblSAPLSE16NSELFIELDS_TC","rows":"200-327","query":"Nope"} searches them.');
    expect(searchView(read, "Nope", { full: true }).text).toContain("shows 16 of its 328 rows");
  });
  test("Fiori: a field, with the page and every container above it, and nothing else", () => {
    const r = queryView(FIORI, "payment terms");
    expect(r.split("\n")).toEqual([
      'QUERY "payment terms": 1 of 14 lines match, shown with their containers; without "query", the whole view.',
      "FIORI  Synthetic-manage  system XYZ/100  user TESTER",
      "PAGE Customer 4711 (#Synthetic-manage&/C('4711'))",
      'uxap.ObjectPageSection #sales "Sales Area"',
      '  uxap.ObjectPageSubSection #terms "Billing"',
      '    Input #pterms "Payment Terms": "0001 (Pay immediately)" (f4)',
    ]);
  });
  test("a text that is in several places: each, with its own containers, in the view's order", () => {
    const r = queryView(FIORI, "City");
    expect(r).toStartWith('QUERY "City": 3 of 14 lines match');
    expect(r).toContain('      Input #city "City": "Springfield" (f4)');
    expect(r).toContain("    form.SmartForm #addressForm");
    expect(r).toContain("    row: John Doe | Capital City");
    expect(r).toContain('smarttable.SmartTable #contacts header="Contacts"');
    expect(r).not.toContain("Street");
    expect(r).not.toContain("Jane Roe");
    expect(r).not.toContain("Payment Terms");
    expect(r.indexOf("#city")).toBeLessThan(r.indexOf("John Doe"));
  });
  test("a part of an id, in any case; \"a|b\" finds either", () => {
    expect(queryView(FIORI, "#INCO")).toContain('Input #incoterms "Incoterms": "FOB"');
    const r = queryView(FIORI, "street | incoterms");
    expect(r).toStartWith('QUERY "street | incoterms": 2 of 14 lines match');
    expect(r).toContain("#street");
    expect(r).toContain("#incoterms");
  });
  test("SAP GUI: a grid's rows under the grid's line (its columns), the rows it did not read, the window and the status bar", () => {
    const r = queryView(GUI, "4711").split("\n");
    expect(r).toEqual([
      'QUERY "4711": 3 of 9 lines match, shown with their containers; without "query", the whole view.',
      "TRANSACTION ZT05  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)",
      'WINDOW wnd[0]  "Synthetic List"',
      'ctxtZHDR-CUST  field  Customer = "4711"  (edit)',
      "cntlGRID1/shell  grid  93 rows; columns: VBELN=Sales Document | KUNNR=Customer | NETWR=Net Value",
      "  row 0: 9001 | 4711 | 100,00",
      "  row 2: 9003 | 4711 | 300,00",
      '  ... 90 more rows (shown: 0 to 2): sap_look {"id":"cntlGRID1/shell","rows":"3-92"} reads them',
      "sbar  status  S: 93 documents selected",
    ]);
  });
  test("no match: says so, keeps where the session is, and says what to try", () => {
    const r = queryView(GUI, "Shipping Point");
    expect(r).toStartWith('QUERY "Shipping Point": no line of 9 matches. Try a shorter word or a part of an id, or {"full":true,"query":"Shipping Point"} (every id)');
    expect(r).toContain('WINDOW wnd[0]  "Synthetic List"');
    expect(r).toContain("sbar  status");
    // No line of the grid is kept (its first line names the read that searches its other rows).
    expect(r.split("\n").slice(1).join("\n")).not.toContain("cntlGRID1");
    // Already the full view: no hint to search it.
    expect(queryView(GUI, "Shipping Point", { full: true })).not.toContain('"full":true');
  });
  test("a Fiori full view: bindings are not searched nor shown on containers; of a deep chain, the two nearest and the titled", () => {
    const ctx = " {ctx:/C_Customer(Customer='4711',IsActiveEntity=true)}";
    const full = [
      "FIORI  Synthetic-manage  system XYZ/100  user TESTER",
      "PAGE Customer 4711 (#Synthetic-manage&/C('4711'))",
      `sap.uxap.ObjectPageLayout id=app--objectPage${ctx}`,
      `  sap.uxap.ObjectPageSection id=app--sales title="Sales Area"${ctx}`,
      `    sap.uxap.ObjectPageSubSection id=app--terms${ctx}`,
      `      sap.m.VBox id=__vbox1${ctx}`,
      `        sap.m.HBox id=__hbox7${ctx}`,
      `          sap.m.Input id=app--pterms "Payment Terms": value="0001" {value:PaymentTerms${ctx.slice(2)}`,
      `          sap.m.Input id=app--other "Other": value="x"${ctx}`,
      "SCROLL shown 0-385 of 5849 px, more below: {\"do\":\"scroll\",\"how\":\"down\"}",
    ].join("\n");
    // Every line holds "Customer" in its binding: only the frame's lines say it.
    expect(searchView(full, "C_Customer").found).toBe(0);
    const r = queryView(full, "payment terms", { full: true }).split("\n");
    expect(r).toEqual([
      'QUERY "payment terms": 1 of 7 lines match, shown with their containers; without "query", the whole view.',
      "FIORI  Synthetic-manage  system XYZ/100  user TESTER",
      "PAGE Customer 4711 (#Synthetic-manage&/C('4711'))",
      '  sap.uxap.ObjectPageSection id=app--sales title="Sales Area"',
      "      sap.m.VBox id=__vbox1",
      "        sap.m.HBox id=__hbox7",
      `          sap.m.Input id=app--pterms "Payment Terms": value="0001" {value:PaymentTerms${ctx.slice(2)}`,
      'SCROLL shown 0-385 of 5849 px, more below: {"do":"scroll","how":"down"}',
    ]);
  });
  test("no match on a Fiori object page: its sections, where else to look", () => {
    const page = `${FIORI}\nSECTIONS General Information (selected) | Sales Area  (select one by its title: {"do":"select","id":"Sales Area"})`;
    expect(queryView(page, "bank")).toContain("SECTIONS General Information (selected) | Sales Area");
    expect(queryView(page, "street")).not.toContain("SECTIONS");
  });
  test("a Fiori page searched whole: a match drawn off screen says where, and the one action that brings it into view", () => {
    const page = [
      "FIORI  Synthetic-manage  system XYZ/100  user TESTER",
      "PAGE Customer 4711 (#Synthetic-manage&/C('4711'))",
      'uxap.ObjectPageSection #general "General Information"',
      '  Input #street "Street": "Main Street 1"',
      'uxap.ObjectPageSection #sales "Sales Area" (off screen: below)',
      '  Input #AcctAssgmtGroup::Field-input "Account Assignment Group": (f4) {ctx:/C_X(\'1\')} (off screen: below)',
      '  Input #pterms "Payment Terms": "0001" (off screen: below)',
      'SCROLL shown 0-648 of 3226 px, more below: {"do":"scroll","how":"down"}',
    ].join("\n");
    const r = searchView(page, "account assignment");
    expect(r.found).toBe(1);
    expect(r.text.split("\n")).toEqual([
      'QUERY "account assignment": 1 of 5 lines match, shown with their containers; without "query", the whole view. It is off screen (below): actions take its id as shown; {"do":"scroll","id":"AcctAssgmtGroup::Field-input","how":"to"} brings it into view.',
      "FIORI  Synthetic-manage  system XYZ/100  user TESTER",
      "PAGE Customer 4711 (#Synthetic-manage&/C('4711'))",
      'uxap.ObjectPageSection #sales "Sales Area" (off screen: below)',
      '  Input #AcctAssgmtGroup::Field-input "Account Assignment Group": (f4) {ctx:/C_X(\'1\')} (off screen: below)',
      'SCROLL shown 0-648 of 3226 px, more below: {"do":"scroll","how":"down"}',
    ]);
    // Some on screen, some not: how many are off screen.
    expect(queryView(page, "street|terms")).toContain("1 is off screen (below)");
    // The mark is not text of the page: not searched.
    expect(searchView(page, "off screen").found).toBe(0);
    expect(searchView(page, "below").found).toBe(0);
    // All on screen: nothing said.
    expect(queryView(page, "street")).not.toContain("off screen");
  });
  test("no match on an object page whose sections have not loaded their tables: which, and the one call that loads one and searches", () => {
    const page = [
      "FIORI  Synthetic-manage  system XYZ/100  user TESTER",
      "PAGE Customer 4711 (#Synthetic-manage&/C('4711'))",
      'ObjectPageSection #general::Section "General" (selected)',
      '  Input #street "Street": "Main Street 1"',
      'ObjectPageSection #sales::Section "Sales Areas" (off screen: below)',
      '  ObjectPageSubSection #sales::SubSection "Sales Areas" (off screen: below)',
      '    Table #sales::responsiveTable "Sales Areas": columns: Sales Organization | Division (rows not loaded yet: select its section) (off screen: below)',
      'ObjectPageSection #cc::Section "Company Codes" (off screen: below)',
      '  ObjectPageSubSection #cc::SubSection "Company Codes" (off screen: below)',
      '    Table #cc::responsiveTable "Company Codes": columns: Company Code (rows not loaded yet: select its section) (off screen: below)',
    ].join("\n");
    const r = queryView(page, "9100", { full: true, both: true });
    expect(r.split("\n")[0]).toBe(
      'QUERY "9100": no line of the compact or the full view matches. Try a shorter word or a part of an id; without "query", the whole view. The tables of sections Sales Areas, Company Codes have not loaded their rows yet: sap_act {"actions":[{"do":"select","id":"Sales Areas"},{"do":"look","query":"9100"}]} loads one and searches again.',
    );
    // A match: nothing about them.
    expect(queryView(page, "street")).not.toContain("not loaded their rows");
  });
  test("an empty query is an error that says what to send", () => {
    expect(() => queryView(GUI, " | ")).toThrow(ActionError);
    expect(() => queryView(GUI, "")).toThrow('"query" is a text to find in the view');
  });
  test("readArgsOf: a look step with a query is a read", () => {
    expect(readArgsOf({ do: "look", query: " City " })).toEqual({ query: "City" });
    expect(readArgsOf({ do: "look", query: "" })).toBeUndefined();
  });
});

async function setup(surface: FakeSurface) {
  const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
  const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
}

describe("sap_look and sap_act with query", () => {
  test("sap_look query on a Fiori page: the matching lines, nothing acted, and the next look is counted from the last whole view", async () => {
    const fiori = new FakeSurface("fiori");
    fiori.add({ id: "chrome:1", system: "XYZ", transaction: "Synthetic-manage" }, { view: FIORI });
    const call = await setup(fiori);
    expect((await call("sap_look")).text).toContain("#street");
    const r = await call("sap_look", { query: "Payment Terms" });
    expect(r.error).toBe(false);
    expect(r.text).toContain('QUERY "Payment Terms": 1 of 14 lines match');
    expect(r.text).toContain("#pterms");
    expect(r.text).not.toContain("#street");
    expect(fiori.acts()).toEqual([]);
    // The query was not a view of the screen: a diff after it is still from the whole view, which did not change.
    expect((await call("sap_look", { diff: true })).text).toStartWith("NO CHANGE");
  });
  test("with id: that control's line and the rows that hold the query; with full: the full view searched", async () => {
    const gui = new FakeSurface("webgui");
    gui.add(
      { id: "chrome:1", system: "XYZ", transaction: "ZT05" },
      {
        view: GUI,
        // The rows asked for (a read of rows), or the first 50 (the control's view).
        lookId: (o) => {
          const from = o.rows?.from ?? 0;
          const to = Math.min(92, o.rows?.to ?? 49);
          const rows = Array.from({ length: Math.max(0, to - from + 1) }, (_, k) => from + k).map((i) => `  row ${i}: ${9000 + i} | ${i % 7 ? 4700 : 4711}`);
          return ["TRANSACTION ZT05  PROGRAM ZT05  SCREEN 100", "cntlGRID1/shell  grid  93 rows; columns: VBELN | KUNNR", ...rows, ...(o.rows ? [`  (rows ${from} to ${to} of 93; the control is now scrolled there.)`] : [])].join("\n");
        },
      },
    );
    const call = await setup(gui);
    const r = await call("sap_look", { id: "cntlGRID1/shell", query: "| 4711" });
    expect(r.text).toContain("cntlGRID1/shell  grid  93 rows");
    expect(r.text).toContain("  row 7: 9007 | 4711");
    expect(r.text).not.toContain("row 1:");
    // Every row of the grid, not only the 50 in its view: rows 0, 7, ..., 91.
    expect(r.text.match(/\| 4711$/gm)).toHaveLength(14);
    expect(r.text).toContain('(QUERY "| 4711": 14 rows match among rows 0 to 92 (all rows read)');
    // id and rows: the answer is that read searched, and does not name it again (SAP-142).
    const table = new FakeSurface("webgui");
    table.add(
      { id: "chrome:1", system: "XYZ", transaction: "SE16N" },
      { view: GUI, lookId: () => ["tblT  table  rows 328 (visible 16, first 0)", ...Array.from({ length: 200 }, (_, i) => `  row ${i}: Fld Name=Field ${i}`)].join("\n") },
    );
    const rows = await (await setup(table))("sap_look", { id: "tblT", rows: "0-199", query: "Nope" });
    expect(rows.text).toContain('QUERY "Nope": no line');
    expect(rows.text).not.toContain("Only the rows on screen");
    const full = await call("sap_look", { full: true, query: "zt05" });
    expect(full.text).toStartWith('QUERY "zt05"');
    expect(gui.log.some((l) => l.op === "look" && l.options?.compact === false)).toBe(true);
    expect(gui.acts()).toEqual([]);
  });
  test("not in the compact view: the full view is searched in the same call, and the answer says so", async () => {
    const fiori = new FakeSurface("fiori");
    const full = `${FIORI.split("\n").slice(0, 2).join("\n")}\nsap.m.Input id=app--hidden::Field "Search Term": value="FIT"`;
    fiori.add({ id: "chrome:1", system: "XYZ", transaction: "Synthetic-manage" }, { view: FIORI, fullView: full });
    const call = await setup(fiori);
    const r = await call("sap_look", { query: "search term" });
    expect(r.text).toContain("(not in the compact view: found in the full view)");
    expect(r.text).toContain('app--hidden::Field "Search Term"');
    // In neither: said once, with the compact view's frame, and without {"full":true}: the full view was searched.
    const none = await call("sap_look", { query: "nowhere" });
    expect(none.text).toContain('QUERY "nowhere": no line of the compact or the full view matches. Try a shorter word or a part of an id;');
    expect(none.text).not.toContain('"full":true');
    expect(none.text).not.toContain("not in the compact view");
    expect(none.text.match(/QUERY/g)).toHaveLength(1);
  });
  test("sap_look query on Fiori reads the whole page (also scrolled away), as sap_act's look step does", async () => {
    const fiori = new FakeSurface("fiori");
    const page = `${FIORI}\nInput #acct "Account Assignment Group": "01" (off screen: below)`;
    fiori.add({ id: "chrome:1", system: "XYZ", transaction: "Synthetic-manage" }, { view: FIORI, pageView: page });
    const call = await setup(fiori);
    const r = await call("sap_look", { query: "account assignment" });
    expect(r.text).toContain('Input #acct "Account Assignment Group": "01" (off screen: below)');
    expect(r.text).toContain('{"do":"scroll","id":"acct","how":"to"}');
    expect(r.text).not.toContain("not in the compact view");
    expect(fiori.log.some((l) => l.op === "look" && l.options?.page === true && l.options.compact === true)).toBe(true);
    const step = await call("sap_act", { actions: [{ do: "look", query: "account assignment" }] });
    expect(step.text).toContain("(off screen: below)");
    expect(fiori.acts()).toEqual([]);
  });
  test('a {"do":"look","query":...} step in sap_act reads as sap_look does, and the top-level look too', async () => {
    const gui = new FakeSurface("webgui");
    gui.add({ id: "chrome:1", system: "XYZ", transaction: "ZT05" }, { view: GUI });
    const call = await setup(gui);
    await call("sap_look");
    const r = await call("sap_act", { actions: [{ do: "key", key: "Enter" }, { do: "look", query: "Sales Organization" }] });
    expect(r.error).toBe(false);
    expect(r.text).toContain('sap_look {"query":"Sales Organization"}');
    expect(r.text).toContain('QUERY "Sales Organization": 1 of 9 lines match');
    const one = await call("sap_act", { do: "look", query: "Customer" });
    expect(one.text).toContain('QUERY "Customer"');
    expect(one.text).not.toContain(UNCHANGED);
    expect((await call("sap_look", { query: "  " })).text).toContain('"query" is a text to find');
  });
});

/**
 * A look query whose text is only on a line kept whatever the query (the status bar, the PAGE or WINDOW line): the
 * answer says so, not "no line matches" above the very line that holds it (bench 2026-12-09, P2P-01 r1: "sbar" after
 * a save in ME51N). Not counted as found: a field searched for goes on to the full view. Synthetic views.
 */
describe("searchView: a match only on a frame line", () => {
  // A screen of its own, with an error in the status bar (not the GUI view above).
  const GUI = [
    "TRANSACTION ZT05  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100)",
    'WINDOW wnd[0]  "Synthetic Delivery"',
    "okcd  command-field",
    'ctxtLIKP-VBELN  field  Delivery = "99999999"  (edit)',
    "btnENTER  button  Continue",
    "sbar  status  E: Delivery 99999999 does not exist",
  ].join("\n");

  test("the status bar: said, with the line; found stays 0", () => {
    for (const q of ["sbar", "status", "does not exist"]) {
      const r = searchView(GUI, q);
      expect(r.found).toBe(0);
      expect(r.text).toStartWith(`QUERY "${q}": only the status bar matches (below); no other line of 3 does; without "query", the whole view.`);
      expect(r.text).toEndWith("sbar  status  E: Delivery 99999999 does not exist");
    }
  });

  test("the WINDOW line, and both views searched", () => {
    expect(searchView(GUI, "Synthetic", { full: true, both: true }).text).toStartWith('QUERY "Synthetic": only the WINDOW line matches (below); no other line of the compact or the full view does;');
  });

  test("a match on a control's line is counted as before; none at all is still no line", () => {
    expect(searchView(GUI, "99999999").text).toStartWith('QUERY "99999999": 1 of 3 lines match');
    expect(searchView(GUI, "nowhere").text).toStartWith('QUERY "nowhere": no line of 3 matches. Try a shorter word');
  });

  test("sap_look query: a word only in the status bar is said to be there", async () => {
    const gui = new FakeSurface("webgui");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [gui], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    gui.add({ id: "chrome:1", system: "XYZ", transaction: "ZT05" }, { view: GUI, fullView: GUI });
    const r = (await client.callTool({ name: "sap_look", arguments: { query: "sbar" } })) as { isError?: boolean; content: { text?: string }[] };
    const text = r.content.map((c) => c.text ?? "").join("\n");
    expect(text).toContain('QUERY "sbar": only the status bar matches (below); no other line of the compact or the full view does;');
    expect(text).not.toContain("no line of");
    expect(text).toContain("sbar  status  E: Delivery 99999999 does not exist");
  });
});
