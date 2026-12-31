/**
 * SAP_MASK_FIELDS (SAP-43): the masker on the views each surface's reader writes. Synthetic screens only: the
 * SAP GUI fixtures, DIAG's built traffic, the Web Dynpro and Fiori fixture views, and a Web GUI view in the
 * shared full format. Each listed value must be gone from the view, and nothing else may change.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { compact } from "../../src/view/compact.js";
import { diffViews } from "../../src/view/diff.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asSource, MASKED, Masker, idNames, masker, maskResult, parseMaskFields, resetMasker, setMasker, useMasker } from "../../src/mask/mask.js";
import { DiagDecoder } from "../../src/surfaces/diag/decoder/decoder.js";
import type { DiagScreen } from "../../src/surfaces/diag/decoder/screen.js";
import { diagView } from "../../src/surfaces/diag/decoder/view.js";
import { exportTest, TARGET_NAMES } from "../../src/record/export/index.js";
import { FORMAT, inputsOf, maskTest, parseTest, type SapTest } from "../../src/view/format.js";
import { forAgent, fullView } from "../../src/surfaces/sapgui/format.js";
import { orderItems, purchaseOrder } from "../surfaces/diag/decoder/scenarios.js";
import { FakeSurface } from "../helpers/fakes.js";
import { poGeneral, soList } from "../fixtures/fiori-views.js";
import { screen } from "../surfaces/sapgui/fixtures.js";
import { editorLines } from "../../src/surfaces/webgui/reader.js";
import { WDA_OVP_VIEW } from "../helpers/webdynpro-fixtures.js";

afterEach(() => resetMasker());

const m = (...entries: string[]) => new Masker(entries.map((e) => e.toLowerCase()));

function diagScreen(chunks: { dir: 0 | 1; bytes: Buffer }[]): DiagScreen {
  const d = new DiagDecoder();
  let last: DiagScreen | undefined;
  d.onScreen = (s) => (last = structuredClone(s));
  for (const c of chunks) d.push(c.dir, c.bytes);
  return last as DiagScreen;
}

/** Only the lines that differ, before and after. */
const changed = (a: string, b: string) =>
  a
    .split("\n")
    .map((l, i) => [l, b.split("\n")[i]])
    .filter(([x, y]) => x !== y);

describe("SAP_MASK_FIELDS", () => {
  test("entries: commas, new lines, quotes; case and spaces do not count", () => {
    expect(parseMaskFields('PA0008-BETRG, bseg-wrbtr\n"Annual  Salary:", "Bank, Account"')).toEqual(["pa0008-betrg", "bseg-wrbtr", "annual salary", "bank, account"]);
    expect(parseMaskFields(undefined)).toEqual([]);
    expect(parseMaskFields(" , ")).toEqual([]);
  });

  test("an id names its field by DDIC name, handle, field alone and Fiori part", () => {
    expect(idNames("wnd[0]/usr/tblX/txtQ0008-BET01[2,0]")).toEqual(expect.arrayContaining(["txtq0008-bet01", "q0008-bet01", "bet01"]));
    expect(idNames("#PurchaseOrderNetAmount::Value")).toEqual(expect.arrayContaining(["purchaseordernetamount", "value"]));
    const k = m("PA0008-BETRG", "Q0008-BET*", "IBAN", "Annual Salary");
    expect(k.listedId("wnd[0]/usr/ctxtPA0008-BETRG")).toBe(true);
    expect(k.listedId("txtQ0008-BET12[1,3]")).toBe(true);
    expect(k.listedId("ctxtBNKA-IBAN")).toBe(true);
    expect(k.listedId("ctxtBSEG-WRBTR")).toBe(false);
    expect(k.listedLabel("annual  salary:")).toBe(true);
    expect(k.listedColumn("Amount", "BETRG")).toBe(true);
    expect(k.listedColumn("Amount", "WRBTR")).toBe(false);
  });

  test("without a list the masker gives back what it is given", () => {
    const k = new Masker([]);
    const v = fullView(forAgent(screen("va03")));
    expect(k.on).toBe(false);
    expect(k.text(v)).toBe(v);
    const a = { do: "set", id: "x", value: "1" };
    expect(k.action(a)).toBe(a);
  });

  test("the masker of the environment is the one every sink uses, and keeps what it learned for the same list", () => {
    const a = useMasker({ SAP_MASK_FIELDS: "BETRG" });
    expect(masker()).toBe(a);
    a.learn("4711.00");
    expect(useMasker({ SAP_MASK_FIELDS: "BETRG" })).toBe(a);
    expect(useMasker({ SAP_MASK_FIELDS: "WRBTR" })).not.toBe(a);
  });
});

describe("SAP GUI scripting views", () => {
  const full = fullView(forAgent(screen("va03")));
  const view = compact(full);

  test("a field by label: its value goes, in the compact view, the full view, the title and the status bar", () => {
    const k = m("Standard Order");
    const out = k.text(view);
    expect(out).not.toContain("4711");
    expect(out).toContain(`txtVBAK-VBELN  field  Standard Order = "${MASKED}"  (read-only)`);
    expect(out).toContain(`WINDOW wnd[0]  "Display Standard Order ${MASKED}: Overview"`);
    expect(out).toContain(`sbar  status  S: Standard Order ${MASKED} is displayed`);
    expect(k.text(full)).not.toContain("4711");
    // Nothing else moved.
    expect(changed(view, out).length).toBe(3);
  });

  test("a field by DDIC name, and an action on it", () => {
    const k = m("VBAK-VBELN");
    expect(k.text(full)).not.toContain("4711");
    expect(k.action({ do: "set", id: "wnd[0]/usr/subSUBSCREEN_HEADER:SAPMV45A:4021/txtVBAK-VBELN", value: "4712" })).toEqual({ do: "set", id: "wnd[0]/usr/subSUBSCREEN_HEADER:SAPMV45A:4021/txtVBAK-VBELN", value: MASKED });
    expect(k.text("Order 4712 saved")).toBe(`Order ${MASKED} saved`);
  });

  test("an id seen beside a listed label hides what is typed into it", () => {
    const k = m("Standard Order");
    k.learnView(view);
    expect(k.action({ do: "set", id: "txtVBAK-VBELN", value: "9999" }).value).toBe(MASKED);
    expect(k.action({ do: "set", id: "cmbVBAK-LIFSK", value: "01" }).value).toBe("01");
  });

  test("a listed field cleared: the empty value is said as it is, the field's line on the screen stays hidden (defect J)", () => {
    const k = m("VBAK-VBELN");
    const id = "wnd[0]/usr/subSUBSCREEN_HEADER:SAPMV45A:4021/txtVBAK-VBELN";
    const cleared = { do: "set", id, value: "" };
    expect(k.action(cleared)).toBe(cleared);
    expect(k.action({ do: "combo", id: "cmbVBAK-VBELN", key: "" })).toEqual({ do: "combo", id: "cmbVBAK-VBELN", key: "" });
    expect(k.text(`await sap.set("${id}", "");`)).toBe(`await sap.set("${id}", "");`);
    expect(k.text(`{"do":"set","id":"${id}","value":""}`)).toBe(`{"do":"set","id":"${id}","value":""}`);
    // A value typed is hidden, a blank one too: only nothing at all is said.
    for (const value of ["4712", " ", "0"]) expect(k.action({ do: "set", id, value }).value).toBe(MASKED);
    expect(k.action<Record<string, unknown>>({ do: "set", id, value: 0 }).value).toBe(MASKED);
    expect(k.text(`txtVBAK-VBELN  field  Order = ""  (edit)`)).toBe(`txtVBAK-VBELN  field  Order = "${MASKED}"  (edit)`);
  });

  test("a table control's column, by title: compact rows and full-view cells", () => {
    const k = m("Material");
    const out = k.text(view);
    expect(out).not.toMatch(/M-0[12]/);
    expect(out).toContain(`row 0: Item=10; Material=${MASKED}; Order Quantity=5; Rej [ ]`);
    expect(k.text(full)).not.toMatch(/M-0[12]/);
    expect(k.text(full)).toContain('txtVBAP-POSNR[0,0]  field   = "10"');
  });

  test("a grid's column, by title or by the field of a DDIC name", () => {
    const grid = compact(fullView(forAgent(screen("va05"))));
    for (const k of [m("Net value"), m("VBAK-NETWR")]) {
      const out = k.text(grid);
      expect(out).not.toContain("1100.00");
      expect(out).toContain(`row 10: 4710 | 01.02.2005 | ${MASKED}`);
    }
  });

  test("a dropdown: key, text and entries", () => {
    const out = m("Delivery block").text(view);
    expect(out).toContain(`cmbVBAK-LIFSK  dropdown  Delivery block = "${MASKED}"  (edit)`);
    expect(out).not.toContain("Political reasons");
  });

  test("diff answers keep their marks", () => {
    const k = m("Standard Order");
    expect(k.text('~ txtVBAK-VBELN  field  Standard Order = "4711"  (read-only)')).toBe(`~ txtVBAK-VBELN  field  Standard Order = "${MASKED}"  (read-only)`);
    expect(k.text('+ wnd[0]/usr/txtVBAK-VBELN  field  Standard Order = "4800"  (edit)')).toContain(`"${MASKED}"`);
  });

  test("a label control: its text", () => {
    const k = m("Company Code");
    expect(k.text("txtACGL_HEAD-BUKRS  label  Company Code: 1000")).toBe(`txtACGL_HEAD-BUKRS  label  Company Code: ${MASKED}`);
  });
});

describe("Web GUI views (the shared full format)", () => {
  const full = [
    "TRANSACTION PA30  PROGRAM MP000800  SCREEN 2010  SYSTEM XYZ (100) host",
    'WINDOW wnd[0]  "Display Basic Pay"',
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    'wnd[0]/usr/ctxtP0008-TRFAR  field  Pay scale type = "01"  (read-only)',
    'wnd[0]/usr/txtQ0008-ANSAL  field  Annual salary = "61.234,56"  (read-only)',
    "wnd[0]/usr/tblMP000800TC0  table  rows 2 (visible 2); columns: Wage Type | Amount",
    'wnd[0]/usr/tblMP000800TC0/ctxtP0008-LGA01[0,0]  field   = "1000"  (read-only)',
    'wnd[0]/usr/tblMP000800TC0/txtQ0008-BET01[1,0]  field   = "5.102,88"  (read-only)',
    'wnd[0]/usr/tblMP000800TC0/ctxtP0008-LGA01[0,1]  field   = "1010"  (read-only)',
    'wnd[0]/usr/tblMP000800TC0/txtQ0008-BET01[1,1]  field   = "250,00"  (read-only)',
    "wnd[0]/sbar  status  S: Annual salary 61.234,56 is above the limit",
  ].join("\n");

  test("by label, by glob over the screen fields, by column title", () => {
    for (const k of [m("Annual salary", "Amount"), m("Q0008-*")]) {
      const out = k.text(full);
      expect(out).not.toMatch(/61\.234,56|5\.102,88|250,00/);
      expect(out).toContain('ctxtP0008-TRFAR  field  Pay scale type = "01"');
      expect(out).toContain('ctxtP0008-LGA01[0,1]  field   = "1010"');
      const short = k.text(compact(full));
      expect(short).not.toMatch(/61\.234,56|5\.102,88|250,00/);
    }
  });
});

describe("a text editor", () => {
  const E = "wnd[0]/usr/cntlREMARK/shellcont/shell";
  const LONG = ["Prefers calls before noon", "", "  Pays  by cheque only", "ab"];
  const HEAD = ["TRANSACTION ZT01  PROGRAM ZREMARK  SCREEN 100", 'WINDOW wnd[0]  "Remarks"'];
  const OTHER = 'wnd[0]/usr/txtZT-INFO  field  Info = "Pays by cheque only"  (edit)';
  const numbered = (lines: string[]) => lines.map((l, i) => `  line ${i + 1}: ${l}`);
  const long = (lines = LONG) => [...HEAD, "wnd[0]/usr/lblREMARK  label  Internal remark", `${E}  text-editor  ${lines.length} lines  (read-only)`, ...numbered(lines), OTHER].join("\n");
  const SHOWN = /calls before noon|cheque|line \d+: (?!\[masked\])/;

  test("the numbered lines go, by its id, its handle, its container or its label, in the full and the compact view; their text goes elsewhere too", () => {
    for (const entry of [E, "cntlREMARK/shell", "cntlREMARK", "REMARK", "rem*", "Internal remark"]) {
      for (const view of [long(), compact(long())]) {
        const k = m(entry);
        const out = k.text(view);
        expect({ entry, shown: SHOWN.exec(out)?.[0] }).toEqual({ entry, shown: undefined });
        expect(out).toContain("shell  text-editor  4 lines  (read-only)");
        expect(out).toContain(`Info = "${MASKED}"  (edit)`);
        expect(k.text("Note: Prefers calls before noon.")).toBe(`Note: ${MASKED}.`);
      }
    }
    expect(m("cntlOTHER/shell", "shell").text(long()).split("\n").length).toBe(long().split("\n").length);
    expect(m("cntlOTHER/shell", "Remarks").text(long())).toBe(long());
  });

  test("an editor seen under a listed label is known by its id again, and no other editor is", () => {
    const k = m("Internal remark");
    k.learnView(long());
    expect(k.action({ do: "set", id: "cntlREMARK/shell", value: "new" }).value).toBe(MASKED);
    expect(k.action({ do: "set", id: "cntlOTHER/shell", value: "new" }).value).toBe("new");
  });

  test("some of its lines: a read of rows, a diff, a cut view", () => {
    const block = [HEAD[0], HEAD[1], `${E}  text-editor  4 lines  (read-only)`, ...numbered(LONG)].join("\n");
    expect(m("REMARK").text(editorLines(block, long(), 3, 4))).not.toMatch(SHOWN);
    const lines = Array.from({ length: 12 }, (_, i) => `Remark no ${i + 1}`);
    const one = diffViews(long(lines), long(lines.with(4, "xy"))).text;
    expect(one).toContain("line 5: xy");
    expect(m("REMARK").text(one)).not.toMatch(/xy|Remark no/);
    const most = diffViews(long(lines), long(lines.map((l) => `${l} b`))).text;
    expect(most).toContain("    line 5: Remark no 5 b");
    expect(m("REMARK").text(most)).not.toMatch(/Remark no/);
    const many = Array.from({ length: 300 }, (_, i) => `Remark no ${i + 1}`);
    const cut = m("REMARK").text(compact(long(many)));
    expect(cut).not.toMatch(/Remark no/);
    expect(cut).toContain('"rows":"51-250"');
  });

  test("a short text on one line: each of its lines is hidden elsewhere, also in a text on one line", () => {
    const k = m("REMARK");
    expect(k.text(`cntlREMARK/shell  text-editor  "Prefers calls\\nPays "late""  (read-only)`)).toBe(`cntlREMARK/shell  text-editor  "${MASKED}"  (read-only)`);
    expect(k.text('cntlOTHER/shell  text-editor  "Mr. X\\nPays "late"\\nPrefers calls"')).toBe(`cntlOTHER/shell  text-editor  "Mr. X\\n${MASKED}\\n${MASKED}"`);
  });

  test("what the agent types into it is hidden line by line, however a view or a refusal writes it", () => {
    const k = m("REMARK");
    const value = "Prefers calls\nPays  by cheque only, never by card or transfer";
    expect(k.json({ action: { do: "set", id: "cntlREMARK/shell", value }, note: "SAP says: Prefers calls" })).toEqual({ action: { do: "set", id: "cntlREMARK/shell", value: MASKED }, note: `SAP says: ${MASKED}` });
    expect(k.text("Pays by cheque only, never by card or transfer")).toBe(MASKED);
    expect(k.text("A | Prefers calls Pays by cheque only, never by card or transfer | B")).toBe(`A | ${MASKED} | B`);
    // The guard's hand-over quotes the start of the value only.
    expect(k.text(`Ask the user to fill in "Remark" (cntlREMARK/shell) with ${JSON.stringify(value.slice(0, 40))} in their SAP tab`)).toBe(`Ask the user to fill in "Remark" (cntlREMARK/shell) with "${MASKED}" in their SAP tab`);
    expect(k.text('fill in "Info" (txtZT-INFO) with "abc"')).toBe('fill in "Info" (txtZT-INFO) with "abc"');
  });

  test("SAP GUI's text and ABAP editors, and DIAG's in both views", () => {
    for (const line of ['cntlREMARK/shell  text-editor  "Prefers calls"', 'r8  text-editor REMARK (shell 105) (read-only)  "Prefers \\"calls\\""', 'text-editor REMARK (shell 105)  "Prefers calls"']) {
      const out = m("REMARK").text(line);
      expect(out).not.toContain("Prefers");
      expect(out).toContain("text-editor");
    }
    expect(m("shell 8").text('shell 8  text-editor  "Prefers calls"  (read-only)')).toBe(`shell 8  text-editor  "${MASKED}"  (read-only)`);
    expect(m("Internal remark").text('r4  Internal remark\nr5  text-editor (shell 8)  "Prefers calls"')).toBe(`r4  Internal remark\nr5  text-editor (shell 8)  "${MASKED}"`);
    expect(m("REMARK").text("cntlREMARK/shell  abap-editor  40 lines, cursor 17:1; lines 17 to 18 of 40\n  line 17: DATA x.\n  line 18: y = 2.\n  ... 22 more lines (shown: 17 to 18; scroll for the others)")).toBe(
      `cntlREMARK/shell  abap-editor  40 lines, cursor 17:1; lines 17 to 18 of 40\n  line 17: ${MASKED}\n  line 18: ${MASKED}\n  ... 22 more lines (shown: 17 to 18; scroll for the others)`,
    );
  });

  test("only the lines under an editor's head are its lines: a line of code, a tree's node and an editor that is not listed keep their own rules", () => {
    expect(m("PA0008-BETRG").text('  error: no such field\n  line 5: await sap.set("ctxtPA0008-BETRG", "5120");')).toBe(`  error: no such field\n  line 5: await sap.set("ctxtPA0008-BETRG", "${MASKED}");`);
    expect(m("PA0008-BETRG").text('cntlCODE/shell  abap-editor  1 lines\n  line 1: sap.set("ctxtPA0008-BETRG", "5120");')).not.toContain("5120");
    const tree = "cntlT/shell  tree  3 nodes; columns: Text | Salary\n  line 5: x | 312000  {node 5}";
    for (const before of ["", "cntlOTHER/shell  text-editor  1 lines\n  line 1: x\n"]) expect(m("Salary").text(before + tree)).toBe(`${before}${tree.replace("312000", MASKED)}`);
  });

  test("a long text pushes out no field's value, and lines that start alike are masked fast", () => {
    const k = m("REMARK", "Salary");
    const lines = Array.from({ length: 6000 }, (_, i) => `Remark  number ${i + 1}`);
    const view = ['txtSALARY  field  Salary = "812345"  (edit)', `${E}  text-editor  ${lines.length} lines`, ...numbered(lines), "sbar  status  S: 812345 taken, Remark number 5999 kept"].join("\n");
    const from = performance.now();
    const out = [k.text(view), k.text(view)];
    expect(performance.now() - from).toBeLessThan(1500);
    for (const o of out) expect(o.split("\n").at(-1)).toBe(`sbar  status  S: ${MASKED} taken, ${MASKED} kept`);
    // A line that is a field's value too is kept as one.
    const both = m("REMARK", "Salary");
    both.text(`${E}  text-editor  1 lines\n  line 1: 712345\ntxtSALARY  field  Salary = "712345"`);
    both.text([`${E}  text-editor  ${lines.length} lines`, ...numbered(lines)].join("\n"));
    expect(both.text("712345")).toBe(MASKED);
  });

  test("an editor or a screen's header after a listed value cut short keeps its line", () => {
    for (const next of ['cntlX/shell  text-editor  "visible"', 'r8  text-editor X (shell 105)  "visible"', "TRANSACTION ZT01  PROGRAM ZREMARK  SCREEN 100"])
      expect(m("Remark").text(`wd01  field  Remark = "cut text...\n${next}`)).toBe(`wd01  field  Remark = "${MASKED}"\n${next}`);
  });

  test("a Web Dynpro text area whose value goes on over lines, as an earlier version wrote it", () => {
    expect(m("Remark").text('wd01  field  Remark = "Prefers calls\nab\nor mail"  (edit)\nwd02  field  Info = "ab"  (edit)')).toBe(`wd01  field  Remark = "${MASKED}"\n${MASKED}\n${MASKED}"  (edit)\nwd02  field  Info = "ab"  (edit)`);
  });
});

describe("DIAG views", () => {
  test("compact and full: a field by label, a table column by title and by DDIC name", () => {
    const s = diagScreen(purchaseOrder());
    for (const v of [diagView(s, { compact: true }), diagView(s)]) {
      const out = m("Purch. Org.", "Net Price").text(v);
      expect(out).not.toContain("Sample Purchasing Org");
      expect(out).not.toContain("210,50");
      expect(out).toContain("GADGET-1");
      expect(m("MEPO1211-NETPR").text(v)).not.toContain("210,50");
    }
  });

  test("full view: a row scrolled out of view, fields that share a label, a label SAP writes in a text field", () => {
    const row = 'r16 (scrolled out of view)  Sales area  ZORD-VKORG@18="1000"  /  ZORD-VTWEG@25=[10]  Plant  ZORD-WERKS@40="2000"';
    expect(m("Sales area").text(row)).toBe(`r16 (scrolled out of view)  Sales area  ZORD-VKORG@18="${MASKED}"  /  ZORD-VTWEG@25=${MASKED}  Plant  ZORD-WERKS@40="2000"`);
    const text = 'r0  ZTAB-TXT_VBELN@0="Order"  ZORD-VBELN@21="50"  Net  ZORD-NETWR@40="30"';
    expect(m("Order").text(text)).toBe(`r0  ZTAB-TXT_VBELN@0="Order"  ZORD-VBELN@21="${MASKED}"  Net  ZORD-NETWR@40="30"`);
  });

  test("a value in the title and in a table both go once learned from the field", () => {
    const s = diagScreen(orderItems());
    const k = m("Net value");
    for (const v of [diagView(s, { compact: true }), diagView(s)]) {
      const out = k.text(v);
      expect(out).not.toMatch(/4\.596\.000,00|4\.500\.000,00|96\.000,00/);
      expect(out).toContain("WIDGET-A");
    }
  });
});

describe("Web Dynpro views", () => {
  test("a field by label and by id, a dropdown", () => {
    const view = WDA_OVP_VIEW.join("\n");
    const out = m("Weight", "ddlb_priority").text(view);
    expect(out).toContain(`fgl2_20aa4711  field  Weight = "${MASKED}"  (read-only)`);
    expect(out).toContain('fgl2_20ab4711  field  Weight Unit = "KG"');
    expect(out).toContain(`ddlb_priority  dropdown  Priority = "${MASKED}"  (edit)`);
    expect(out).not.toContain("Normal");
  });
});

describe("Fiori views", () => {
  test("a field by label: the field, its text and its value wherever it repeats", () => {
    const out = m("Net Value").text(poGeneral);
    expect(out).toContain(`smartfield.SmartField #PurchaseOrderNetAmount::Value "Net Value": "${MASKED}"`);
    expect(out).not.toContain("250.00");
    expect(out).toContain('Text #PurchaseOrderStatus::Value-text "Follow-On Documents"');
  });

  test("a field by a part of its id", () => {
    expect(m("PurchaseOrderNetAmount").text(poGeneral)).not.toContain("250.00");
  });

  test("a table column by title: every row's cell, not the others", () => {
    const out = m("Net Value").text(soList);
    expect(out).not.toContain("120.00 EUR");
    expect(out).toContain(`row: [ ] 1007 | Example Trading Ltd (CUST-01) | REF-0007 | Open | 03/15/2026 | ${MASKED} | 03/15/2026`);
  });

  test("a label entry of several words names the property Fiori writes without blanks: a chart's data, an open's address and key", () => {
    const k = new Masker(parseMaskFields('"Purchase Order","Net Value"'));
    const chart = 'VizFrame #chart1 "Spend": data: Supplier=ACME NetValue=71000; Supplier=Beta NetValue=120';
    expect(k.text(chart)).toBe(`VizFrame #chart1 "Spend": data: ${MASKED}`);
    expect(k.chart("chart1")).toBe(true);
    expect(k.action({ do: "open", app: "#PurchaseOrder-manage?PurchaseOrder=4500000001" }).app).toBe(`#PurchaseOrder-manage?PurchaseOrder=${MASKED}`);
    expect(k.action({ do: "open", app: "PurchaseOrder", key: { PurchaseOrder: "4500000002" } }).key).toEqual({ PurchaseOrder: MASKED });
    expect(k.json({ do: "open", app: "#PurchaseOrder-manage?PurchaseOrder=4500000001" }).app).not.toContain("4500000001");
    // Case does not count either; another word does.
    expect(k.listedId("NETVALUE")).toBe(true);
    expect(k.listedId("NetValueText")).toBe(false);
  });

  test("a blank next to a * stays: a pattern matches as written, not every Fiori Value or every word that starts so", () => {
    const k = (e: string) => new Masker(parseMaskFields(e));
    for (const [entry, yes, no] of [
      ['"* Value"', ["Net Value", "Gross Value"], ["PurchaseOrderNetAmount::Value", "Supplier::Value", "Value", "NetValue"]],
      ['"Net *"', ["Net Value", "Net Price"], ["Network", "Netherlands"]],
      ['"Tax *"', ["Tax Code"], ["Taxonomy", "TaxCode"]],
      // Blanks between two letters still go: "Net Val*" is "NetVal*" too.
      ['"Net Val*"', ["Net Value", "NetValue", "Net Valuation"], ["Network", "Net"]],
    ] as const) {
      const m = k(entry);
      expect({ entry, yes: yes.filter((n) => m.listedLabel(n) || m.listedId(n)) }).toEqual({ entry, yes: [...yes] });
      expect({ entry, no: no.filter((n) => m.listedLabel(n) || m.listedId(n)) }).toEqual({ entry, no: [] });
    }
  });
});

describe("JSON and actions", () => {
  test("a ledger-like entry: the typed value of a listed field, then that value anywhere", () => {
    const k = m("BETRG");
    const e = k.json({ action: { do: "set", id: "ctxtPA0008-BETRG", value: "5000,00" }, note: "typed 5000,00", status: { text: "Saved 5000,00" } });
    expect(e).toEqual({ action: { do: "set", id: "ctxtPA0008-BETRG", value: MASKED }, note: `typed ${MASKED}`, status: { text: `Saved ${MASKED}` } });
  });

  test("a learned value that comes as a number is hidden, not one that counts or places something", () => {
    const k = m("BETRG");
    k.learnView('ctxtPA0008-BETRG  field  Amount = "5120"  (edit)');
    k.learn("812.4");
    k.learn("12");
    expect(k.json({ amount: 5120, more: [5120, -5120, 812.4, 51200, 12, Number.NaN], outputs: { total: 5120, order: { rows: 5120 } }, error: { expected: 5120 } })).toEqual({
      amount: MASKED,
      more: [MASKED, MASKED, MASKED, 51200, 12, Number.NaN],
      outputs: { total: MASKED, order: { rows: MASKED } },
      error: { expected: MASKED },
    } as never);
    const places = { ms: 5120, actMs: 5120, rows: [5120, 1], row: 5120, columns: 5120, steps: { passed: 5120, total: 5120 }, n: 5120, at: 5120, ports: [5120], action: { do: "scroll", id: "cntlG/shell", to: 5120 } };
    expect(k.json(places)).toEqual(places);
    // SAP's data names its own properties: a count there is a value.
    expect(k.data({ Amount: "x", rows: 5120, to: [{ at: 5120 }] })).toEqual({ Amount: "x", rows: MASKED, to: [{ at: MASKED }] } as never);
  });

  test("a grid cell typed by its column", () => {
    expect(m("BETRG").action({ do: "set", id: "grid", row: 0, col: "BETRG", value: "12" }).value).toBe(MASKED);
  });

  test("short values are hidden in their field, not everywhere", () => {
    const k = m("Pay scale type");
    expect(k.text('ctxtP0008-TRFAR  field  Pay scale type = "01"  (read-only)\nrow 01: x')).toBe(`ctxtP0008-TRFAR  field  Pay scale type = "${MASKED}"  (read-only)\nrow 01: x`);
  });

  test("a learned value is hidden as a whole word, not inside a longer number", () => {
    const k = m("X");
    k.learn("4711");
    expect(k.text("4711 47110 x4711 (4711)")).toBe(`${MASKED} 47110 x4711 (${MASKED})`);
  });
});

describe("table columns that share a title (defect A)", () => {
  const full = [
    "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM XYZ (100)",
    'WINDOW wnd[0]  "Display"',
    "wnd[0]/usr/tblTC  table  rows 3 (visible 3); columns: Item | Material | Description | Plant | Description",
    ...[0, 1, 2].flatMap((r) => [
      `wnd[0]/usr/tblTC/txtVBAP-POSNR[0,${r}]  field   = "${r + 1}0"  (read-only)`,
      `wnd[0]/usr/tblTC/txtVBAP-ARKTX[2,${r}]  field   = "Pump; type ${r}"  (read-only)`,
      `wnd[0]/usr/tblTC/ctxtVBAP-WERKS[3,${r}]  field   = "1000"  (read-only)`,
      `wnd[0]/usr/tblTC/txtTVAP-BEZEI[4,${r}]  field   = "Normal ${r}"  (read-only)`,
    ]),
  ].join("\n");
  const view = compact(full);

  test("by title both go, by DDIC name only its own, a value with '; ' whole", () => {
    expect(view).toContain("Description [col 2]=Pump; type 1");
    const byTitle = m("Description").text(view);
    expect(byTitle).not.toMatch(/Pump|type \d|Normal/);
    expect(byTitle).toContain(`row 1: Item=20; Description [col 2]=${MASKED}; Plant=1000; Description [col 4]=${MASKED}`);
    for (const k of [m("VBAP-ARKTX"), m("ARKTX")]) {
      const out = k.text(view);
      expect(out).not.toMatch(/Pump|type \d/);
      expect(out).toContain("Description [col 4]=Normal 1");
    }
  });

  test("a diff's rows and a search's rows, which have no legend", () => {
    const k = m("VBAP-ARKTX");
    k.learnView(full);
    k.text(view);
    const diff = "= tblTC  table  rows 3 (visible 3)\n~   row 1: Item=20; Description [col 2]=New pump; Plant=1000; Description [col 4]=Normal 1";
    expect(k.text(diff)).toContain(`Description [col 2]=${MASKED}; Plant=1000; Description [col 4]=Normal 1`);
    expect(k.text("  row 2: Item=30; Description [col 2]=Other")).toBe(`  row 2: Item=30; Description [col 2]=${MASKED}`);
    expect(m("Description").text("  row 2: Item=30; Description [col 2]=Other")).toBe(`  row 2: Item=30; Description [col 2]=${MASKED}`);
    // The driver's full view alone, never a legend.
    const l = m("VBAP-ARKTX");
    l.learnView(full);
    expect(l.text("= tblTC  table  rows 3 (visible 3)\n~   row 1: Item=20; Description [col 2]=New pump")).not.toContain("New pump");
  });

  test("DIAG names the twin by its field: Text(VBAP-ARKTX)", () => {
    const v = "tblSAPMV45ATC  table  rows 1 (1 with data on show), 3 columns: Item VBAP-POSNR | Text VBAP-ARKTX | Text TVAP-BEZEI\n  row 0 r8: Item=10; Text(VBAP-ARKTX)=[Pump one]; Text(TVAP-BEZEI)=Normal";
    expect(m("VBAP-ARKTX").text(v)).toContain(`Text(VBAP-ARKTX)=${MASKED}; Text(TVAP-BEZEI)=Normal`);
    expect(m("Text").text(v)).not.toMatch(/Pump|Normal/);
  });

  test("a grid whose head says 'as before', selected and total rows, a cell that holds ' | '", () => {
    const k = m("NETWR");
    k.text("cntlG/shell  grid  9 rows; columns: VBELN=Order | NETWR=Net value; empty in these rows: X=Y\n  row 0 (selected): 1 | 5,00\n  row 1 (selected) (total): 1 | 6,00");
    const out = k.text("= cntlG/shell  grid  9 rows; columns as before\n~   row 2 (selected) (total): 2 | 7,00\n~   row 3: a | b | 8,00");
    expect(out).not.toMatch(/7,00|8,00/);
    expect(out).toContain(`row 2 (selected) (total): 2 | ${MASKED}`);
    expect(k.text("cntlG/shell  grid  9 rows; columns: as listed before\n  row 4: 2 | 1")).toContain(`row 4: 2 | ${MASKED}`);
  });

  test("a grid whose line says its selected columns and their state first: the cells are masked under their own columns (SAP-248)", () => {
    // Web GUI and, since 0.9.1, SAP GUI say "selected columns: ..." before "; columns: ": taken for the columns, every
    // cell went under another column, and NETWR's cells were not masked.
    for (const line of ["cntlG/shell  grid  2 rows; selected columns: NETWR; columns: VBELN=Order | NETWR=Net value", "cntlG/shell  grid  2 rows; selected columns: VBELN, NETWR; NETWR totalled; columns: VBELN=Order | NETWR=Net value"]) {
      const out = m("NETWR").text(`${line}\n  row 0: 4711 | 5,00\n  row 1 (total): | 5,00`);
      expect(out).not.toContain("5,00");
      expect(out).toContain("row 0: 4711 | ");
      // The first column: its title was read as part of the selection.
      const first = m("VBELN").text(`${line}\n  row 0: 4711 | 5,00`);
      expect(first).not.toContain("4711");
      expect(first).toContain(" | 5,00");
    }
  });

  test("a diff of a grid whose line says its selected columns: 'columns as before' keeps the columns known (review of #354)", () => {
    // The diff's context line keeps the selection and has no "; columns: ": " columns: " was found in "selected
    // columns: ", "VBELN; columns as before" was kept as the grid's columns, and NETWR's changed cells went out.
    const k = m("NETWR");
    expect(k.text("cntlG/shell  grid  9 rows; selected columns: VBELN; columns: VBELN=Order | NETWR=Net value\n  row 0: 1 | 5,00")).not.toContain("5,00");
    const out = k.text("= cntlG/shell  grid  9 rows; selected columns: VBELN; columns as before\n~   row 2: 3 | 7,00\n~   row 3 (selected): 4 | 8,00");
    expect(out).not.toMatch(/7,00|8,00/);
    expect(out).toContain(`row 2: 3 | ${MASKED}`);
    expect(out).toContain("selected columns: VBELN; columns as before");
    // Nothing wrong was kept for the grid: a later diff without the selection is masked too.
    expect(k.text("= cntlG/shell  grid  9 rows; columns as before\n~   row 4: 5 | 9,00")).toContain(`row 4: 5 | ${MASKED}`);
    // The first column, masked under its own title.
    const v = m("VBELN");
    v.text("cntlG/shell  grid  9 rows; selected columns: NETWR; NETWR totalled; columns: VBELN=Order | NETWR=Net value\n  row 0: 4711 | 5,00");
    expect(v.text("= cntlG/shell  grid  9 rows; selected columns: NETWR; NETWR totalled; columns as before\n~   row 1: 4712 | 6,00")).toContain(`row 1: ${MASKED} | 6,00`);
  });

  test("a row whose first cell is empty (a total row, an order with no reference): only the listed column's cells go (0.9.1 check, F7)", () => {
    // SAP GUI and Web GUI write an empty first cell as nothing before its " | ": "row 35 (total):  |  | 59 | ...". The
    // space before it was taken for a mark of the row, the cells were one short of the columns, and all were masked.
    const head = "cntlG/shell  grid  3 rows; KWMENG totalled, NETWR totalled; columns: BSTKD=Customer Reference | VBELN=Order | KWMENG=Quantity | NETWR=Net value | WAERK=Currency";
    const k = m("NETWR");
    const out = k.text(`${head}\n  row 0:  | 4711 | 2 | 5,00 | EUR\n  row 1 (total):  |  | 2 | 5,00 | EUR`);
    expect(out).toContain(`row 0:  | 4711 | 2 | ${MASKED} | EUR`);
    expect(out).toContain(`row 1 (total):  |  | 2 | ${MASKED} | EUR`);
    // The live case: a diff that drops the total row, under the grid's line with its columns again.
    const diff = k.text(`~ ${head.replace("; KWMENG totalled, NETWR totalled", "")}\n-   row 1 (total):  |  | 59 | 82.352,20 | EUR`);
    expect(diff).toContain(`-   row 1 (total):  |  | 59 | ${MASKED} | EUR`);
    // Never less: the value hidden is learned (gone elsewhere too); an empty first column listed shows nothing to hide;
    // a row whose cells do not fit the columns still loses every value.
    expect(k.text("Net value 82.352,20 EUR")).toBe(`Net value ${MASKED} EUR`);
    expect(m("BSTKD").text(`${head}\n  row 0:  | 4711 | 2 | 5,00 | EUR\n  row 1: 9900 | 4712 | 3 | 6,00 | EUR`)).toContain(`row 0:  | 4711 | 2 | 5,00 | EUR\n  row 1: ${MASKED} | 4712 |`);
    const unfit = k.text(`${head}\n  row 2:  | a | b | 4712 | 2 | 7,00 | EUR`);
    expect(unfit).not.toMatch(/4712|7,00/);
    // A row with marks before its cells keeps them out of the cells, as before.
    expect(k.text(`${head}\n  row 3: [x] 9900 | 4713 | 4 | 8,00 | EUR`)).toContain(`row 3: [x] 9900 | 4713 | 4 | ${MASKED} | EUR`);
  });

  test("DIAG's and Fiori's lines still say their columns after ' columns: ' (no '; ' before it)", () => {
    expect(m("VBAP-ARKTX").text("tblSAPMV45ATC  table  rows 1 (1 with data on show), 2 columns: Item VBAP-POSNR | Text VBAP-ARKTX\n  row 0 r8: Item=10; Text=[Pump one]")).not.toContain("Pump one");
  });

  test("a tree with columns, by place and by name", () => {
    expect(m("Stock").text("cntlT/shell  tree  2 nodes shown; columns: Plant | Stock\n  [-] 1000 | 31\n    Full | 44 (selected)  {node 5}\n  [+] 2000 | 12  {node 6}")).not.toMatch(/ 44| 12/);
    expect(m("Reserved").text("cntlT/shell  tree  2 nodes shown; columns: Plant | Stock | Reserved\n  Full | Stock=3 | Reserved=100,5  {5}")).toContain(`Stock=3 | Reserved=${MASKED}  {5}`);
  });
});

describe("Fiori columns under each row (defect B)", () => {
  const table = [
    "FIORI  PurchaseOrder-manage  system XYZ/100",
    '  Table #ItemsFacet::t "Orders (2)": columns: Order | Supplier; under each row: Net Order Value | Date (2 rows; sorted by Date descending)',
    '  Button #settings "Settings"',
    "  ColumnListItem #t-row-0 row: [ ] 4500 | Alpha Ltd | 7 | 03/15/2026  (press a row to open it) {ctx:/X('4500')}",
    '    Label #l1 "Net Order Value"',
    '    Text #x1 "7"',
    "  ColumnListItem #t-row-1 row: [x] 4501 | Beta Ltd | 812.40 EUR | 03/16/2026",
  ].join("\n");

  test("hidden in the row, in the row's own controls, and in a row a diff gives alone", () => {
    const k = m("Net Order Value");
    const out = k.text(table);
    expect(out).toContain(`row: [ ] 4500 | Alpha Ltd | ${MASKED} | 03/15/2026  (press`);
    expect(out).toContain(`row: [x] 4501 | Beta Ltd | ${MASKED} | 03/16/2026`);
    expect(out).toContain('Label #l1 "Net Order Value"');
    expect(out).toContain(`Text #x1 "${MASKED}"`);
    expect(k.text("~   ColumnListItem #t-row-1 row: [x] 4501 | Beta Ltd | 9 | 03/16/2026")).toContain(`Beta Ltd | ${MASKED} |`);
    // The columns on the row's first line still work.
    expect(m("Supplier").text(table)).not.toMatch(/Alpha|Beta/);
  });

  test("a table read with rows and columns", () => {
    const v = "PAGE Orders\nTable #ItemsFacet::t columns: Order | Net Order Value (2 rows, 2 loaded; rows 0-1 here)\n  row 0 #ItemsFacet::t-rows-row0: 4500 | 7\n  row 1 #ItemsFacet::t-rows-row1 (open, level 1): 4501 | 8\n  total #ItemsFacet::t-rows-row2:  | 15";
    expect(m("Net Order Value").text(v)).not.toMatch(/\| (?:7|8|15)/);
  });

  test("columns hidden for width are no columns of the row's line; a row kept out of the viewport is masked as the others", () => {
    const v = [
      "FIORI  BillingDocument-manage  system XYZ/100",
      'Table #t "Billing Documents (2)": columns: Document | Customer | Date (2 rows) (hidden for width: Net Value; sap_look {"id":"t","rows":"0-1"} reads their cells)',
      "  ColumnListItem #r0 row: [ ] 9000 | Alpha Ltd | 03/15/2026",
      "  ColumnListItem #r1 row: [ ] 9001 | Beta Ltd | 03/16/2026 (off screen: below)",
    ].join("\n");
    const out = m("Customer").text(v);
    expect(out).toContain(`row: [ ] 9000 | ${MASKED} | 03/15/2026`);
    expect(out).toContain(`row: [ ] 9001 | ${MASKED} | 03/16/2026`);
    expect(m("Date").text(v)).not.toMatch(/03\/1[56]\/2026/);
  });

  test("a table line with columns hidden for width and no row count (static items): the last column is still masked", () => {
    // Review of #325: "(hidden for width: ...)" was read as part of the last column's title, and its cells leaked.
    const v = [
      "FIORI  BusinessPartner-manage  system XYZ/100",
      'Table #table columns: Business Partner | City; under each row: Street (hidden for width: Role; sap_look {"id":"table","rows":"0-0"} reads their cells)',
      "  ColumnListItem #r0 row: 1000 | Berlin | Main St 1",
    ].join("\n");
    expect(m("Street").text(v)).toContain(`row: 1000 | Berlin | ${MASKED}`);
    expect(m("City").text(v)).toContain(`row: 1000 | ${MASKED} | Main St 1`);
    const flat = 'Table #table columns: Business Partner | City (hidden for width: Role)\n  ColumnListItem #r0 row: 1000 | Berlin';
    expect(m("City").text(`FIORI  BusinessPartner-manage  system XYZ/100\n${flat}`)).toContain(`row: 1000 | ${MASKED}`);
  });
});

describe("captions are no values (defect D)", () => {
  const view = [
    "lblVBAK-NETWR  label  Net value",
    'txtVBAK-NETWR  field  Net value = "1.234,00"  (read-only)',
    'txtVBAP-NETWR  field  Net value = "77,00"  (read-only)',
    'cmbVBAK-STAT  dropdown  Status = "C" Complete  (edit)',
    "chkVBAK-AUTLF  checkbox  [ ] Complete dlv.",
    "btn[8]  button  Complete",
    "sbar  status  S: Order is Complete for 1.234,00",
  ].join("\n");

  test("a field's caption stays, here and as the title of another field", () => {
    const out = m("VBAK-NETWR").text(view);
    expect(out).toContain("lblVBAK-NETWR  label  Net value");
    expect(out).toContain('txtVBAP-NETWR  field  Net value = "77,00"');
    expect(out).not.toContain("1.234,00");
  });

  test("a learned word is not hidden inside captions, and is in a message", () => {
    const out = m("VBAK-STAT").text(view);
    expect(out).toContain("[ ] Complete dlv.");
    expect(out).toContain("btn[8]  button  Complete");
    expect(out).toContain(`Order is ${MASKED} for`);
  });

  test("a text drawn in a table's cell is a value; Fiori's label is a caption", () => {
    expect(m("X-NAME").text("tblT/lblX-NAME[0,1]  label  Miller")).toContain(MASKED);
    const out = m("PurchaseOrderNetAmount").text(poGeneral);
    expect(out).toContain('Title #PurchaseOrderNetAmount::Label "Net Value"');
    expect(out).toContain(`"Net Value": "${MASKED}"`);
  });

  test("a cell of a classic list or a hit list in the full view is a value: a learned word goes there as in the compact view", () => {
    const k = m("Description");
    k.learnView('wnd[0]/usr/txtTVAKT-BEZEI  field  Description = "Returns"  (read-only)');
    const full = fullView(forAgent(screen("f4")));
    expect(full).toContain("wnd[1]/usr/lbl[6,5]  label  Returns");
    const out = k.text(full);
    expect(out).toContain(`wnd[1]/usr/lbl[6,5]  label  ${MASKED}`);
    expect(out).not.toContain("Returns");
    expect(k.text(compact(full))).not.toContain("Returns");
    // A column heading stays, and a field's own label too.
    expect(out).toContain("wnd[1]/usr/lbl[6,1]  label  Description");
    expect(k.text("wnd[0]/usr/lblVBAK-AUGRU  label  Returns")).toBe("wnd[0]/usr/lblVBAK-AUGRU  label  Returns");
  });

  test("a recording whose pressed target is a list cell or a link: its label is a value", () => {
    useMasker({ SAP_MASK_FIELDS: "Sold-to Party" });
    masker().learnView(
      [
        'Table #LineItem-innerTable "Sales Orders (2)": columns: Sales Order | Sold-to Party | Net Value (2 rows)',
        "  ColumnListItem #LineItem-innerTableRow-__clone700 row: [ ] 1007 | Becker | 120.00 EUR {ctx:/SalesOrderManage('1007')}",
      ].join("\n"),
    );
    const on = { transaction: "SalesOrder-manageV2", title: "Manage Sales Orders" };
    const t = maskTest({
      format: FORMAT,
      name: "open customer",
      recorded: { at: "2026-12-01T10:00:00.000Z", surface: "fiori", system: "XYZ", client: "100", actor: "person" },
      start: on,
      variables: {},
      steps: [
        { action: { do: "press", id: "__link7-__clone700" }, target: { id: "__link7-__clone700", type: "Link", label: "Becker", ui5: "sap.m.Link" }, on, after: on },
        { action: { do: "press", id: "wnd[1]/usr/lbl[6,5]" }, target: { id: "wnd[1]/usr/lbl[6,5]", type: "label", label: "Becker" }, on, after: on },
        { action: { do: "press", id: "wnd[0]/usr/btnBECK" }, target: { id: "wnd[0]/usr/btnBECK", type: "button", label: "Becker" }, on, after: on },
      ],
    } as SapTest);
    expect(t.steps.map((s) => s.target?.label)).toEqual([MASKED, MASKED, "Becker"]);
  });

  test("a number in a button or a group is hidden; ids and places in data stay", () => {
    const k = m("VBAK-VBELN");
    k.learn("4711");
    expect(k.text("btnX  button  Order 4711")).toBe(`btnX  button  Order ${MASKED}`);
    const e = { client: "4711", id: "wnd[0]/usr/ssubS:SAPMV45A:4711/txtA-B", label: "Order 4711", note: "4711" };
    expect(k.json(e)).toEqual({ ...e, label: `Order ${MASKED}`, note: MASKED });
  });
});

describe("a currency or a unit is no secret of its own", () => {
  const view = (value: string) => ["PAGE Order", `  sap.m.ObjectNumber #a::NetValue "Net Value": "${value}"`].join("\n");

  test("an amount with its currency's name and code: the amount goes everywhere, the currency stays", () => {
    const k = m("Net Value");
    expect(k.text(view("71.00 United States Dollar (USD)"))).toContain(`"Net Value": "${MASKED}"`);
    expect(k.text('SmartField #c::Field "Currency": "United States Dollar (USD)"')).toBe('SmartField #c::Field "Currency": "United States Dollar (USD)"');
    expect(k.text("Tax 0.71 USD, United States Dollar (USD)")).toBe("Tax 0.71 USD, United States Dollar (USD)");
    // The amount alone, or written with the code only, is hidden too.
    expect(k.text("Total 71.00 USD of 71.00")).toBe(`Total ${MASKED} USD of ${MASKED}`);
    expect(k.text("Total 71.00 United States Dollar (USD)")).toBe(`Total ${MASKED}`);
  });

  test("other ways to write it", () => {
    for (const [value, amount, unit] of [
      ["1,234.50 USD", "1,234.50", "USD"],
      ["1.234,50- EUR", "1.234,50-", "EUR"],
      ["1 234,50 Schweizer Franken (CHF)", "1 234,50", "Schweizer Franken (CHF)"],
      ["JPY 5,000", "5,000", "JPY"],
      ["1,250 Kilogram (KG)", "1,250", "Kilogram (KG)"],
      ["125 Box (BOX)", "125", "BOX"],
      ['71.00" "United States Dollar (USD)', "71.00", "United States Dollar"],
      ['71.00" "USD', "71.00", "USD"],
      ['71.00" "United States Dollar', "71.00", "United States Dollar"],
    ] as const) {
      const k = m("Net Value");
      expect(k.text(view(value))).not.toContain(amount);
      expect({ value, note: k.text(`x ${amount} y ${unit}`) }).toEqual({ value, note: `x ${MASKED} y ${unit}` });
    }
  });

  test("a listed currency field is hidden in its place, and typed into it too", () => {
    const k = m("VBAK-WAERK");
    expect(k.text('ctxtVBAK-WAERK  field  Currency = "USD"  (edit)\ntxtA-B  field  Tax = "0.71 USD"')).toBe(`ctxtVBAK-WAERK  field  Currency = "${MASKED}"  (edit)\ntxtA-B  field  Tax = "0.71 USD"`);
    expect(k.action({ do: "set", id: "ctxtVBAK-WAERK", value: "EUR" })).toEqual({ do: "set", id: "ctxtVBAK-WAERK", value: MASKED });
    expect(k.text("Rate for EUR")).toBe("Rate for EUR");
  });

  test("a filter's token: without its operator, and with its own bracket", () => {
    for (const [token, value] of [["!(=4711)", "4711"], ["!(10.00...20.00)", "20.00"], ["Alpha*", "Alpha"], ["=Example Supplies Ltd (SUPP-01)", "SUPP-01"], ["!(=Example Supplies Ltd (SUPP-01))", "Example Supplies Ltd"]] as const) {
      const k = m("Net Value");
      k.text(view(token));
      expect({ token, out: k.text(`by ${value} today`) }).toEqual({ token, out: `by ${MASKED} today` });
    }
    const k = m("Net Value");
    k.text(view("=United States Dollar (USD)"));
    expect(k.text('Field "United States Dollar (USD)"')).toBe('Field "United States Dollar (USD)"');
  });

  test("a value in brackets is hidden without them too: a negative amount, a filter's token", () => {
    for (const [value, bare] of [["(1,234.50)", "1,234.50"], ["(71.00 USD)", "71.00"], ["(4711)", "4711"], ["(Miller)", "Miller"], ["=(4711)", "4711"], ["!(=(4711))", "4711"], ["!(=*Alpha*)", "Alpha"], ["(Alpha)*", "Alpha"], ["!(=a) Alpha (B-01))", "a) Alpha (B-01)"]] as const) {
      const k = m("Net Value");
      k.text(view(value));
      expect({ value, out: k.text(`by ${bare} x`) }).toEqual({ value, out: `by ${MASKED} x` });
    }
  });

  test("a text with its key is learned whole and by its name; the key alone too, unless it is a currency's or unit's code", () => {
    for (const [text, key] of [["Example Supplies Ltd", "SUPP-01"], ["Smith Holdings", "ALL"], ["Swiss Trading", "CHF"], ["12 Main Street", "NYC"], ["Miller", "BOX"]] as const) {
      const k = m("Net Value");
      k.text(view(`${text} (${key})`));
      expect(k.text(`by ${text} today`)).toBe(`by ${MASKED} today`);
      expect(k.text(`by ${text} (${key})`)).toBe(`by ${MASKED}`);
    }
    const k = m("Net Value");
    k.text(view("12 Main Street (NYC)"));
    expect(k.text("in NYC")).toBe(`in ${MASKED}`);
    // The documented limit (docs/security.md): such a code is hidden in the listed field only.
    k.text(view("Miller (BOX)"));
    k.text(view("TOP"));
    expect(k.text("Plant BOX, user TOP")).toBe("Plant BOX, user TOP");
  });
});

describe("a Fiori column's title and tooltip stay", () => {
  const view = [
    "FIORI  PurchaseOrder-manage  system XYZ/100",
    '  sap.m.Table id=app--orders "Orders": columns: Order | Supplier (1 rows)',
    '    sap.m.Column id=app--listReport-Supplier tooltip="Supplier"',
    '      sap.m.Label id=app--listReport-Supplier-header text="Supplier" tooltip="Supplier"',
    '    sap.ui.table.Column id=app::C::Supplier tooltip="Name of the supplier"',
    '    sap.m.ColumnListItem id=app--row0 row: 4500 | Alpha Supplies (SUPP-01)',
    '      sap.m.Text id=app--Supplier-text text="Alpha Supplies (SUPP-01)" tooltip="Alpha Supplies"',
  ].join("\n");

  test("listed by title or by id: the column's lines are as they were, its values are not", () => {
    for (const entry of ["Supplier", "app--listReport-Supplier", "*Supplier"]) {
      const out = m(entry).text(view).split("\n");
      expect(out.slice(2, 5)).toEqual(view.split("\n").slice(2, 5));
    }
    const out = m("Supplier").text(view);
    expect(out).toContain(`row: 4500 | ${MASKED}`);
    expect(out).not.toMatch(/Alpha|SUPP-01/);
  });

  test("a learned value in a column's tooltip is hidden", () => {
    const k = m("Supplier");
    k.learn("Alpha Supplies");
    expect(k.text('sap.m.Column id=app--c1 tooltip="Filter: Alpha Supplies"')).toBe(`sap.m.Column id=app--c1 tooltip="Filter: ${MASKED}"`);
  });
});

describe("the placeholder is never a value (defect C)", () => {
  test("no action that holds it is taken, with a list or without", () => {
    for (const a of [
      { do: "set", id: "txtA-B", value: MASKED },
      { do: "set", id: "txtA-B", value: `x ${MASKED} y` },
      { do: "combo", id: "cmbA-B", key: MASKED },
      { do: "okcode", value: `/nVA03 ${MASKED}` },
      { do: "set", id: "okcd", value: `/n${MASKED}` },
      { do: "open", app: "#Supplier-manage", key: { Supplier: MASKED } },
    ])
      expect(() => normalizeAction(a)).toThrow(/not the value/);
  });

  test("a driver refuses it too, whoever calls it", async () => {
    for (const name of ["sapgui", "webgui", "webdynpro", "fiori"] as const)
      for (const k of [new Masker([]), m("A-B")]) {
        const s = new FakeSurface(name);
        s.add({ id: "s1", system: "XYZ", client: "100" }, { view: "x" });
        const d = k.watch(await s.open((await s.discover())[0] as never));
        await expect((async () => d.act({ do: "set", id: "txtA-B", value: MASKED }))()).rejects.toThrow(/not the value/);
        expect(s.log.filter((l) => l.op === "act")).toEqual([]);
      }
  });

  test("a variable reference is no value", () => {
    const a = { do: "set", id: "txtA-B", value: "${masked}" };
    expect(m("A-B").action(a)).toBe(a);
  });

  const old = (value: string, more: Record<string, unknown> = {}): SapTest => ({
    format: FORMAT,
    name: "old",
    recorded: { at: "2026-12-01T00:00:00Z", surface: "sapgui" },
    start: {},
    variables: { net: { value: "812,40" }, other: { value: "x" } },
    steps: [
      { action: { do: "set", id: "ctxtA-B", value }, target: { id: "wnd[0]/usr/ctxtA-B", type: "field" }, ...more },
      { action: { do: "set", id: "txtNOTE", value: "812,40" } },
      { action: { do: "combo", id: "cmbA-B", key: "7" } },
    ],
  });

  test("a recording that held the value or the placeholder gets a variable the replay asks for", () => {
    for (const value of ["812,40", MASKED]) {
      useMasker({ SAP_MASK_FIELDS: value === MASKED ? "" : "A-B" });
      const t = maskTest(old(value, { expect: [{ check: "text", op: "contains", value: `Saved ${value}` }, { check: "text", op: "matches", value }] }));
      expect(t.steps[0]?.action?.value).toBe("${masked}");
      expect(t.variables.masked).toMatchObject({ value: "", secret: true });
      expect(t.steps[0]?.expect?.map((c) => c.op)).toEqual(["contains"]);
      expect(inputsOf(t)).toContain("masked");
      expect(JSON.stringify(t)).not.toContain(MASKED);
      if (value !== MASKED) {
        expect(JSON.stringify(t)).not.toContain("812,40");
        expect(t.variables.net).toMatchObject({ value: "", secret: true });
        expect(t.variables.other).toEqual({ value: "x" });
        expect(t.steps[1]?.action?.value).toMatch(/^\$\{masked/);
        expect(t.steps[2]?.action?.key).toMatch(/^\$\{masked/);
      }
    }
  });

  test("no export types the placeholder", () => {
    useMasker({ SAP_MASK_FIELDS: "A-B" });
    for (const to of TARGET_NAMES) {
      const { text } = exportTest(old("812,40"), to);
      expect({ to, held: /812,40|\[masked\]/.test(text) }).toEqual({ to, held: false });
    }
  });
});

describe("generated code (maskCode)", () => {
  const file = join(import.meta.dir, "../../examples/recorded-test/va03-display-order.saptest.json");

  test("an export differs from the unmasked one only where the recording's own values stand; the sap-ts export type-checks", async () => {
    const recorded = readFileSync(file, "utf8");
    const t = parseTest(recorded);
    setMasker(new Masker([]));
    const plain = Object.fromEntries(TARGET_NAMES.map((to) => [to, exportTest(structuredClone(t), to).text]));
    const learned = ["300", "test", "Error", "100"];
    // A list that names no field of the recording: the values are learned from other screens.
    const k = new Masker(parseMaskFields("PA0008-BETRG"));
    for (const v of learned) k.learn(v);
    setMasker(k);
    // The recording's own values: what it holds, not the name of its format.
    const word = (v: string) => new RegExp(`(?<![\\p{L}\\p{N}])${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "gu");
    const own = learned.filter((v) => word(v).test(JSON.stringify({ ...JSON.parse(recorded), format: "" })));
    expect(own).toEqual(["100"]);
    for (const to of TARGET_NAMES) {
      const out = exportTest(structuredClone(t), to).text.split("\n");
      const was = (plain[to] as string).split("\n");
      expect({ to, lines: out.length }).toEqual({ to, lines: was.length });
      for (const [i, line] of out.entries()) {
        const before = was[i] as string;
        if (line !== before) expect({ to, line }).toEqual({ to, line: own.reduce((s, v) => s.replace(word(v), MASKED), before) });
      }
    }
    const { workflowTypeProblems } = await import("../../src/record/workflow-types.js");
    expect(await workflowTypeProblems(exportTest(structuredClone(t), "sap-ts").text)).toEqual([]);
  }, 30_000);

  test("learned values go in strings, comments and regular expressions, never in names or import paths; a value typed into a listed field goes", () => {
    const k = m("Pay scale type");
    k.learnView('ctxtP0008-TRFAR  field  Pay scale type = "01"  (read-only)');
    for (const v of ["test", "300", "Becker"]) k.learn(v);
    const src = [
      'import { expect, test } from "sap-ui-automation/test";',
      "// a note on Becker",
      'test("Becker 300", async ({ sap }) => {',
      "  await page.waitForTimeout(300);",
      '  await sap.set("ctxtP0008-TRFAR", "01");',
      "  const re = /['\"]test['\"]/;",
      "  await sap.set(\"txtNAME\", `${vars.test} Becker`); /* test */",
      "  const test_case = 'calm_create_test_case';",
      "  const n = 300 / 3, m = 300.5;",
      "});",
    ].join("\n");
    // Code a person or the agent wrote (a saved workflow, a code draft): a number may be a value too.
    expect(k.maskCode(src).split("\n")).toEqual([
      'import { expect, test } from "sap-ui-automation/test";',
      `// a note on ${MASKED}`,
      `test("${MASKED} ${MASKED}", async ({ sap }) => {`,
      `  await page.waitForTimeout(${MASKED});`,
      `  await sap.set("ctxtP0008-TRFAR", "${MASKED}");`,
      `  const re = /['"]${MASKED}['"]/;`,
      `  await sap.set("txtNAME", \`\${vars.test} ${MASKED}\`); /* ${MASKED} */`,
      "  const test_case = 'calm_create_test_case';",
      `  const n = ${MASKED} / 3, m = ${MASKED}.5;`,
      "});",
    ]);
    // Code generated from a recording maskTest masked: its numbers are its own (a timeout), and a one-word value is
    // a word of its template.
    const generated = k.maskCode(src, "ts", true).split("\n");
    expect(generated[3]).toBe("  await page.waitForTimeout(300);");
    expect(generated[2]).toBe(`test("Becker ${MASKED}", async ({ sap }) => {`);
    // VBScript and JSON: their own strings and comments.
    expect(k.maskCode('\' Becker\nsession.findById("wnd[0]").text = "say ""Becker"""\nIf x = 300 Then', "vbs")).toBe(`' ${MASKED}\nsession.findById("wnd[0]").text = "say ""${MASKED}"""\nIf x = ${MASKED} Then`);
    expect(k.maskCode('\' Becker\nIf x = 300 Then', "vbs", true)).toBe("' Becker\nIf x = 300 Then");
    expect(k.maskCode('{ "test": 300, "title": "Becker \\"300\\"" }', "json", true)).toBe(`{ "test": 300, "title": "Becker \\"${MASKED}\\"" }`);
  });

  test("a value with a digit or a blank is a word of its own next to _ in a string; a one-word value is not", () => {
    const k = m("ZORD-KUNNR");
    for (const v of ["CUST-7781-X", "4711", "61234", "test"]) k.learn(v);
    const src = [
      'await expect(sap.field("ctxtZORD-KUNNR")).toHaveValue(/^CUST-7781-X$/);',
      'test("order_4711 check", async () => {});',
      'await sap.download("report_4711.pdf");',
      "const s = `id_CUST-7781-X`; // ticket_4711",
      "expect(v).toBe(61234);",
      "expect(v).toMatch(/^61234$/i);",
      "const order_4711 = 'calm_create_test_case';",
      'await expect(sap).toHaveTitle(/Display Standard Order 4711/);',
    ].join("\n");
    for (const generated of [false, true])
      expect({ generated, out: k.maskCode(src, "ts", generated).split("\n") }).toEqual({
        generated,
        out: [
          `await expect(sap.field("ctxtZORD-KUNNR")).toHaveValue(/^${MASKED}$/);`,
          `test("order_${MASKED} check", async () => {});`,
          `await sap.download("report_${MASKED}.pdf");`,
          `const s = \`id_${MASKED}\`; // ticket_${MASKED}`,
          `expect(v).toBe(${generated ? "61234" : MASKED});`,
          `expect(v).toMatch(/^${MASKED}$/i);`,
          "const order_4711 = 'calm_create_test_case';",
          `await expect(sap).toHaveTitle(/Display Standard Order ${MASKED}/);`,
        ],
      });
    // A regular expression still compiles with the placeholder in it.
    expect(new RegExp(`^${MASKED}$`).test("m")).toBe(true);
    // A division is no regular expression: what follows is code.
    expect(k.maskCode("const x = a / 4711 / b;")).toBe(`const x = a / ${MASKED} / b;`);
    expect(k.maskCode("const x = a / 4711 / b;", "ts", true)).toBe("const x = a / 4711 / b;");
  });

  test("a hidden value typed as a number is a variable too: an export keeps its numbers, so it is not one of them", () => {
    const k = new Masker(parseMaskFields("PA0008-BETRG"));
    k.learn("61234");
    setMasker(k);
    const on = { transaction: "PA30", title: "Maintain HR Master Data" };
    const t = maskTest({
      format: FORMAT,
      name: "pay",
      recorded: { at: "2026-12-01T10:00:00.000Z", surface: "sapgui", system: "XYZ", client: "100", actor: "agent" },
      start: on,
      variables: {},
      steps: [{ action: { do: "set", id: "wnd[0]/usr/txtQ0008-QTY", value: 61234 }, on, after: on }],
    } as SapTest);
    expect(t.steps[0]?.action?.value).toBe("${masked}");
    for (const to of TARGET_NAMES) expect({ to, leaks: exportTest(structuredClone(t), to).text.includes("61234") }).toEqual({ to, leaks: false });
  });

  test("a tool's answer marked as source is masked as code of its language, any other text as text", () => {
    const k = m("X");
    k.learn("test");
    k.learn("4711");
    const src = 'import { test } from "sap-ui-automation/test";\ntest("test", async () => {});';
    const r = maskResult(k, { content: [asSource({ type: "text", text: src }), { type: "text", text: src }] });
    expect((r.content as { text: string }[]).map((c) => c.text)).toEqual([`import { test } from "sap-ui-automation/test";\ntest("${MASKED}", async () => {});`, k.text(src)]);
    // VBScript: ' is a comment, not a string; generated: its numbers stay.
    const vbs = "' a test of 4711\nsession.findById(\"wnd[0]\").sendVKey 4711";
    const v = maskResult(k, { content: [asSource({ type: "text", text: vbs }, "vbs", true)] });
    expect((v.content as { text: string }[])[0]?.text).toBe(`' a test of ${MASKED}\nsession.findById("wnd[0]").sendVKey 4711`);
  });
});

describe("speed", () => {
  test("no line makes it slow: long runs of blanks, brackets, quotes and equal signs", () => {
    const k = m("A-B", "Net");
    for (const run of ["\t", " ", "[", "] (", " ()", "=", "=!", "A", "-", '"  (', "; empty: ", " | ", "; "])
      for (const start of ["", "x", "Table #t columns: ", "a  grid  1 rows; columns: ", "  columns: 0 ", "r1  A-B@0=[", "a  label  Net: ", "Text #A-B ", "  row 0: Net="]) {
        const line = start + run.repeat(20_000);
        const t0 = performance.now();
        k.text(`${line}\n${line}`);
        k.action({ do: "okcode", value: line });
        k.listedLabel(line);
        expect({ start, run, slow: performance.now() - t0 > 1000 }).toEqual({ start, run, slow: false });
      }
  });

  test("a long answer with many learned values stays fast", () => {
    const k = m("X");
    for (let i = 0; i < 5000; i++) k.learn(`${100000 + i}`);
    const v = Array.from({ length: 2000 }, (_, i) => `  row ${i}: ${200000 + i} | some text | ${100000 + i}`).join("\n");
    const t0 = performance.now();
    expect(k.text(v)).not.toContain("| 100001\n");
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

describe("an OData address (SAP-49, act/odata.ts)", () => {
  const m = () => new Masker(parseMaskFields('"Annual Salary",PA0008-BETRG'));
  test("every value of a part that names a listed property is hidden; a value compared with it is learned", () => {
    const k = m();
    expect(k.odataPath("/s/Employees(PersonnelNumber='1001',AnnualSalary=77000)?$filter=AnnualSalary%20gt%2099000&$top=5&sap-client=100")).toBe("/s/Employees(PersonnelNumber=[masked],AnnualSalary=[masked])?$filter=AnnualSalary gt [masked]&$top=5&sap-client=100");
    expect(k.odataPath("/s/E?$filter=91000 lt Betrg or substringof('9''2', AnnualSalary) or AnnualSalary in (93000,-4.5e2) and Name eq 'x'")).toBe("/s/E?$filter=[masked] lt Betrg or substringof([masked], AnnualSalary) or AnnualSalary in ([masked],[masked]) and Name eq [masked]");
    // Learned: hidden wherever it comes again, also in a part that names nothing listed.
    expect(k.odataPath("/s/Other('77000')/X?$filter=Note eq 'raised to 91000'")).toBe("/s/Other('[masked]')/X?$filter=Note eq 'raised to [masked]'");
  });
  test("a part that names nothing listed stays as written; the digits of a name are no value", () => {
    expect(m().odataPath("/s/Field2s('A1')?$filter=Field2 eq 3&$skip=10")).toBe("/s/Field2s('A1')?$filter=Field2 eq 3&$skip=10");
    expect(m().odataPath("/s/E?$filter=AnnualSalary2 eq 5 and X12 eq 7")).toBe("/s/E?$filter=AnnualSalary2 eq 5 and X12 eq 7");
  });
  test("a query option named as a listed property: its value hidden whole, and learned", () => {
    const k = m();
    expect(k.odataPath("/s/Employees?AnnualSalary=99000&Betrg=x%20y&$top=5&sap-client=100")).toBe("/s/Employees?AnnualSalary=[masked]&Betrg=[masked]&$top=5&sap-client=100");
    expect(k.odataPath("/s/Other('99000')")).toBe("/s/Other('[masked]')");
  });
  test("keys: every value of the path is hidden, also a key written without its name; the query stays", () => {
    expect(m().odataPath("/sap/opu/odata4/n/g/srvd/n/s/0001/Employees('1001')/Items(7)?$top=5&sap-client=100", "/sap/opu/odata4/n/g/srvd/n/s/0001")).toBe("/sap/opu/odata4/n/g/srvd/n/s/0001/Employees([masked])/Items([masked])?$top=5&sap-client=100");
    expect(m().odataPath("/s/Employees('1001')?$top=5")).toBe("/s/Employees('1001')?$top=5");
  });
  test("a $apply or $compute that names a listed property could give its value under another name", () => {
    expect(m().odataRenames([["$apply", "groupby((PersonnelNumber),aggregate(AnnualSalary with max as Pay))"]])).toMatch(/^\$apply names AnnualSalary, which SAP_MASK_FIELDS lists/);
    expect(m().odataRenames([["$expand", "Items($select=Name;$compute=Betrg mul 2 as X)"]])).toMatch(/^\$expand names Betrg/);
    expect(m().odataRenames([["$apply", "groupby((Name))"], ["$expand", "Items($select=AnnualSalary)"], ["$filter", "AnnualSalary gt 5"]])).toBeUndefined();
    expect(new Masker(parseMaskFields("")).odataRenames([["$apply", "aggregate(AnnualSalary with max as Pay)"]])).toBeUndefined();
  });
  test("a long hostile text takes one scan, not a slow pattern", () => {
    for (const text of ["'".repeat(50_000), "!".repeat(50_000), "AnnualSalary ".repeat(10_000), `AnnualSalary eq '${"''".repeat(25_000)}`]) {
      const t0 = performance.now();
      m().odataPath(`/s/E?$filter=${text}`);
      expect(performance.now() - t0).toBeLessThan(1500);
    }
  });
});
