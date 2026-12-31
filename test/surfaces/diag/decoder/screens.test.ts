/**
 * Whole screens through the decoder, from synthetic traffic (scenarios.ts):
 * table controls, updates that send only what changed, trees, radio buttons
 * and dropdowns with function codes, as SAP sends them.
 */
import { describe, expect, test } from "bun:test";
import { ClassicState } from "../../../../src/surfaces/diag/decoder/classic.js";
import { DiagDecoder } from "../../../../src/surfaces/diag/decoder/decoder.js";
import type { DiagScreen } from "../../../../src/surfaces/diag/decoder/screen.js";
import { diagView } from "../../../../src/surfaces/diag/decoder/view.js";
import type { Geometry } from "../../../../src/surfaces/diag/plan.js";
import { planTree } from "../../../../src/surfaces/diag/plan.js";
import { findTarget } from "../../../../src/surfaces/diag/index.js";
import { type Chunk, orderChange, orderItems, orderSearch, purchaseOrder, startMenu, stockSelection, stockTree } from "./scenarios.js";

function replay(chunks: Chunk[]): DiagScreen[] {
  const d = new DiagDecoder();
  const screens: DiagScreen[] = [];
  d.onScreen = (s) => screens.push(s);
  for (const c of chunks) d.push(c.dir, c.bytes);
  return screens;
}

const cell = (s: DiagScreen, table: string, index: number, column: string): string | undefined => {
  const t = s.windows[0]?.tables.find((x) => x.name === table);
  const c = t?.columns.find((x) => x.name === column);
  return t?.rows.find((r) => r.index === index)?.cells[c?.index ?? -1]?.text;
};

describe("table controls", () => {
  test("VA03: every item row reads right, also those that reuse the cell description of the row before", () => {
    const [s] = replay(orderItems());
    expect(s?.unread ?? []).toEqual([]);
    expect([0, 1].map((i) => ["VBAP-POSNR", "RV45A-MABNR", "RV45A-KWMENG", "VBAP-NETWR"].map((c) => cell(s as DiagScreen, "TCTRL_U_ERF_AUFTRAG", i, c)))).toEqual([
      ["10", "WIDGET-A", "300", "4.500.000,00"],
      ["20", "WIDGET-B", "12", "96.000,00"],
    ]);
    const t = s?.windows[0]?.tables[0];
    expect(t?.rows.map((r) => [r.index, r.row, r.empty])).toEqual([
      [0, 18, false],
      [1, 19, false],
      [2, 20, true],
      [3, 21, true],
    ]);
    expect(t).toMatchObject({ totalRows: 2, visibleRows: 4 });
    // The empty entry lines are hidden templates ("______"): never shown as values.
    const v = diagView(s as DiagScreen);
    expect(v).not.toContain("___");
    // The head lists the columns that hold something in the rows on show, not all 40.
    expect(v).toContain("Item VBAP-POSNR | Material RV45A-MABNR");
    expect(v).not.toContain("Extra 1 VBAP-ZZ01");
    expect(v).toMatch(/40 columns: .* \| \(33 more, empty and read-only in the rows on show\)/);
  });

  test("VA02 scrolled to its second item: the first line on show is item 20, line 1 of the table", () => {
    const [s] = replay(orderChange());
    const t = s?.windows[0]?.tables[0];
    expect(t?.rows[0]).toMatchObject({ index: 1, row: 18 });
    expect(cell(s as DiagScreen, "TCTRL_U_ERF_AUFTRAG", 1, "RV45A-MABNR")).toBe("WIDGET-B");
  });

  test("ME23N: a table with no title, a push button in each row, a dropdown with a function code", () => {
    const [s] = replay(purchaseOrder());
    expect(s?.unread ?? []).toEqual([]);
    const t = s?.windows[0]?.tables.find((x) => x.name === "TC_1211");
    expect(t?.title).toBe("");
    expect(t?.rows[0]?.row).toBe(12);
    expect(t?.columns.find((c) => c.name === "MEPO1211-EBELP")?.title).toBe("Itm");
    expect(["MEPO1211-EBELP", "MEPO1211-EMATN", "MEPO1211-TXZ01", "MEPO1211-MENGE", "MEPO1211-MEINS"].map((c) => cell(s as DiagScreen, "TC_1211", 0, c))).toEqual(["10", "GADGET-1", "Synthetic gadget", "5", "PC"]);
    expect(t?.rows[0]?.cells[0]).toMatchObject({ kind: "button", fcode: "MSG" });
    // A button's or a tab's function code is taken without its braces, as agents write it.
    for (const [id, what] of [["MEV4000BUTTON", 'button "Collapse Header Ctrl+F5"'], ["{MEV4000BUTTON}", 'button "Collapse Header Ctrl+F5"'], ["TABHDT10", 'tab "Org. Data"']] as const) {
      const f = findTarget(s as DiagScreen, { do: "press", id });
      expect("target" in f && f.target.what).toBe(what);
    }
    const bsart = s?.windows[0]?.elements.find((e) => e.name === "MEPO_TOPLINE-BSART");
    expect(bsart).toMatchObject({ kind: "dropdown", key: "NB", fcode: "MEDOCTYPE" });
  });
});

describe("other screens", () => {
  test("VA03 after an error: SAP sends only what changed, and the labels and buttons stay", () => {
    const screens = replay(orderSearch());
    expect(screens.length).toBe(3);
    for (const s of screens.slice(1)) {
      const v = diagView(s);
      expect(v).toContain('RV45A-TXT_VBELN@1="Order"');
      expect(v).toContain("r5  Purchase Order No.  RV45S-BSTNK@22=[]");
      expect(v).toContain("r6  Sold-To Party  RV45S-KUNNR@22=[]");
      expect(v).toContain("<Search>{SUCH}@1");
    }
    expect(screens[1]?.message).toMatchObject({ type: "E", text: "Sales document 98765432 is not in the database or has been archived" });
    expect(screens[1]?.windows[0]?.elements.find((e) => e.name === "VBAK-VBELN")?.text).toBe("98765432");
  });

  test("the start menu, a large tree, is shown as it is on show, not with its closed folders", () => {
    const [s] = replay(startMenu());
    const v = diagView(s as DiagScreen);
    expect(v).toContain("12 nodes on show");
    expect(v).toContain("(64 more nodes in closed folders)");
    expect(v).not.toContain("(in a closed folder)");
  });

  test("MB52: a radio button with a function code reads its text without the code", () => {
    const [s] = replay(stockSelection());
    expect(s?.windows[0]?.elements.find((e) => e.name === "PA_HSQ")).toMatchObject({ kind: "radio", checked: true, text: "Hierarchical Representation", fcode: "ALVV" });
    expect(s?.windows[0]?.elements.find((e) => e.name === "PA_FLT")).toMatchObject({ kind: "radio", checked: false, text: "Non-Hierarchical Representation" });
  });

  test("MB52: a box's text length does not count its function code: the text read ends where the next element starts", () => {
    // The texts read from the elements' bodies: "=ALVV" and 40 characters, the width shown and the length SAP sends.
    // Read with the code counted in, the text was 40 bytes ("=ALVV" and 35), 5 short of the element's end.
    const proto = ClassicState.prototype as unknown as { text(b: Uint8Array): string };
    const text = proto.text;
    const read: { text: string; after: number[] }[] = [];
    proto.text = function (b: Uint8Array) {
      const t = text.call(this, b);
      if (t.startsWith("=ALVV")) read.push({ text: t, after: [...new Uint8Array(b.buffer, b.byteOffset + b.length, 2)] });
      return t;
    };
    try {
      replay(stockSelection());
    } finally {
      proto.text = text;
    }
    expect(read.map((r) => r.text.trimEnd())).toEqual(["=ALVVHierarchical Representation", "=ALVVNon-Hierarchical Representation"]);
    for (const r of read) {
      expect(r.text.length).toBe(5 + 40);
      // The next element's header (00 13, the field name that follows), not the box's blanks.
      expect(r.after).toEqual([0x00, 0x13]);
    }
  });

  test("MMBE: the stock tree shows its closed levels, and a key is taken without SAP's leading blanks", () => {
    const [s] = replay(stockTree());
    const v = diagView(s as DiagScreen);
    // Each value with its column's heading: "Unrestricted use", not a bare number among the columns.
    expect(v).toContain("  [+] Full | Unrestricted use=120,000 | Reserved=0,000 (selected)  {1}");
    expect(v).toContain("        0001 Main Store | Unrestricted use=120,000 | Reserved=0,000 (in a closed folder)  {4}");
    const tree = s?.windows[0]?.controls.find((c) => c.tree);
    expect(tree?.tree?.nodes[0]?.key).toBe("          1");
    const geo: Geometry = { at: () => [100, 100], cells: { cw: 8, ch: 20, x0: 0, y0: 0 } as never, controls: [{ cls: "SAPTreeList", rect: [100, 100, 400, 300] }] };
    for (const node of ["1", "          1", " 1 "]) {
      const p = planTree(s as DiagScreen, { do: "tree", id: "CC_CONTAINER", node, how: "expand" }, geo);
      expect(p.note).toBe('expanded node "Full" {1} of CC_CONTAINER');
    }
  });
});
