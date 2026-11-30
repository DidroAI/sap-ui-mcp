/**
 * A table cell named the way sap_act's description gives it, "id (the table), row, col", as on the other
 * surfaces: {"do":"set","id":"TABLE","row":0,"col":"G/L acct","value":"476000"}. The column by its SAP
 * name (with or without the table part), its title, or its place; the row is the table's own row number,
 * as the view prints it. Seen live in FB50 (2026-11-25): "No control TABLE on this screen", and the run
 * spent ten steps finding the FIELD[n] form.
 */
import { describe, expect, test } from "bun:test";
import type { DiagElement, DiagScreen, DiagTable, DiagWindow } from "../../src/diag/index.js";
import { assessDiag, resolveTarget, tableCell } from "../../src/sapgui-diag/index.js";

const cell = (column: number, text: string, kind: DiagElement["kind"] = "field") => ({ column, text, kind, input: true, hidden: false });

const TABLE: DiagTable = {
  name: "TABLE",
  program: "SAPLFSKB",
  title: "0 Items",
  row: 11,
  col: 1,
  width: 150,
  height: 5,
  columns: [
    { index: 0, position: 0, name: "ACGL_ITEM-HKONT", title: "G/L acct", width: 10, col: 4, visible: true },
    { index: 1, position: 1, name: "ACGL_ITEM-SHKZG", title: "D/C", width: 8, col: 16, visible: true },
    { index: 2, position: 2, name: "ACGL_ITEM-WRBTR", title: "Amount in doc.curr.", width: 16, col: 26, visible: true },
  ],
  rows: [0, 1].map((i) => ({ index: i, row: 12 + i, empty: true, cells: [cell(0, ""), { ...cell(1, "", "dropdown"), key: "" }, cell(2, "")] })),
  totalRows: 12,
  visibleRows: 5,
  path: [],
} as DiagTable;

const w = {
  index: 0,
  modal: false,
  title: "Enter G/L Account Document",
  program: "SAPMF05A",
  dynpro: "1001",
  guiStatus: "",
  guiStatusProgram: "",
  size: { rows: 20, cols: 156 },
  menus: [],
  toolbar: [],
  keys: [],
  elements: [],
  tabstrips: [],
  tables: [TABLE],
  controls: [],
  containers: [],
} as unknown as DiagWindow;
const s = { mode: 0, step: 1, session: { system: "ABA", client: "800", user: "U", language: "E" }, windows: [w] } as DiagScreen;

describe("a table cell by the table, row and col", () => {
  test("the column by title, SAP name, its last part or its place", () => {
    expect(tableCell(s, { do: "set", id: "TABLE", row: 0, col: "G/L acct", value: "476000" })).toEqual({ do: "set", id: "ACGL_ITEM-HKONT[0]", value: "476000" });
    expect(tableCell(s, { do: "set", id: "TABLE", row: 1, col: "ACGL_ITEM-WRBTR", value: "1" }).id).toBe("ACGL_ITEM-WRBTR[1]");
    expect(tableCell(s, { do: "set", id: "tblSAPLFSKBTABLE", row: 1, col: "wrbtr", value: "1" }).id).toBe("ACGL_ITEM-WRBTR[1]");
    expect(tableCell(s, { do: "combo", id: "TABLE", row: 0, col: "d/c", key: "Debit" }).id).toBe("ACGL_ITEM-SHKZG[0]");
    expect(tableCell(s, { do: "set", id: "TABLE", row: 0, col: "2", value: "1" }).id).toBe("ACGL_ITEM-WRBTR[0]");
    expect(resolveTarget(s, tableCell(s, { do: "set", id: "TABLE", row: 1, col: "G/L acct", value: "1" }))?.what).toBe("ACGL_ITEM-HKONT in row 1");
  });
  test("a column's field name with the row", () => {
    expect(tableCell(s, { do: "set", id: "ACGL_ITEM-HKONT", row: 0, value: "476000" })).toEqual({ do: "set", id: "ACGL_ITEM-HKONT[0]", value: "476000" });
    expect(tableCell(s, { do: "combo", id: "acgl_item-shkzg", row: 1, key: "H" }).id).toBe("ACGL_ITEM-SHKZG[1]");
  });
  test("an unknown column is refused with the table's columns", () => {
    expect(() => tableCell(s, { do: "set", id: "TABLE", row: 0, col: "Cost center", value: "1" })).toThrow('The table TABLE has no column "Cost center": G/L acct ACGL_ITEM-HKONT, D/C ACGL_ITEM-SHKZG, Amount in doc.curr. ACGL_ITEM-WRBTR');
  });
  test("other shapes are left as they are", () => {
    const select = { do: "select", id: "TABLE", row: 1 };
    expect(tableCell(s, select)).toBe(select);
    const field = { do: "set", id: "ACGL_ITEM-HKONT[0]", value: "1" };
    expect(tableCell(s, field)).toBe(field);
    const other = { do: "set", id: "NOT_A_TABLE", row: 0, col: "x", value: "1" };
    expect(tableCell(s, other)).toBe(other);
  });
});

/**
 * The table named by its columns' field names, as agents wrote it in FB50 (live 2026-11-26, FIN-01 and FIN-07):
 * the batch stopped at the first item ("No control ACGL_ITEM-HKONT"), and two looks went into finding "TABLE".
 */
describe("a table cell by its columns' field names", () => {
  test("their common part with col, or one column's name with col naming it again: that cell", () => {
    expect(tableCell(s, { do: "set", id: "ACGL_ITEM", row: 0, col: "HKONT", value: "476000" })).toEqual({ do: "set", id: "ACGL_ITEM-HKONT[0]", value: "476000" });
    expect(tableCell(s, { do: "set", id: "acgl_item", row: 1, col: "Amount in doc.curr.", value: "1" }).id).toBe("ACGL_ITEM-WRBTR[1]");
    expect(tableCell(s, { do: "set", id: "ACGL_ITEM-HKONT", row: 0, col: "G/L acct", value: "476000" })).toEqual({ do: "set", id: "ACGL_ITEM-HKONT[0]", value: "476000" });
    expect(tableCell(s, { do: "combo", id: "ACGL_ITEM-SHKZG", row: 1, col: "SHKZG", key: "H" }).id).toBe("ACGL_ITEM-SHKZG[1]");
    expect(resolveTarget(s, tableCell(s, { do: "set", id: "ACGL_ITEM", row: 1, col: "G/L acct", value: "1" }))?.what).toBe("ACGL_ITEM-HKONT in row 1");
  });
  test("a column's name with col naming another column is refused, with both forms that work", () => {
    expect(() => tableCell(s, { do: "set", id: "ACGL_ITEM-HKONT", row: 0, col: "D/C", value: "S" })).toThrow(
      '"ACGL_ITEM-HKONT" is a column of the table TABLE, and "col" names another one ("D/C"). Send the table\'s id with row and col ({"id":"TABLE","row":0,"col":"D/C"}), or the column\'s own name with row alone ({"id":"ACGL_ITEM-HKONT","row":0}).',
    );
    expect(() => tableCell(s, { do: "set", id: "ACGL_ITEM", row: 0, col: "Cost center", value: "1" })).toThrow('The table TABLE has no column "Cost center"');
  });
  test("a common part two tables share names neither: nothing is guessed", () => {
    const other = { ...TABLE, name: "TABLE2", columns: TABLE.columns.map((c) => ({ ...c })) } as DiagTable;
    const two = { ...s, windows: [{ ...w, tables: [TABLE, other] }] } as DiagScreen;
    const a = { do: "set", id: "ACGL_ITEM", row: 0, col: "HKONT", value: "1" };
    expect(tableCell(two, a)).toBe(a);
    expect(resolveTarget(two, tableCell(two, a))).toBeUndefined();
  });
  test("the guard rates the cell it reaches: a push button in a row named this way is a write", () => {
    const buttons = {
      ...TABLE,
      name: "TC_ITEMS",
      columns: [...TABLE.columns, { index: 3, position: 3, name: "ZITEM-DELETE", title: "Delete", width: 4, col: 50, visible: true }].map((c) => ({ ...c, name: c.name.replace("ACGL_ITEM", "ZITEM") })),
      rows: TABLE.rows.map((r) => ({ ...r, empty: false, cells: [...r.cells, { column: 3, text: "Delete", kind: "button" as const, input: true, hidden: false }] })),
    } as DiagTable;
    const b = { ...s, windows: [{ ...w, tables: [buttons] }] } as DiagScreen;
    const press = tableCell(b, { do: "press", id: "ZITEM", row: 1, col: "Delete" });
    expect(press.id).toBe("ZITEM-DELETE[1]");
    expect(assessDiag(b, press, resolveTarget(b, press)).risk).toBe("commit");
    const again = tableCell(b, { do: "click", id: "ZITEM-DELETE", row: 0, col: "Delete" });
    expect(again.id).toBe("ZITEM-DELETE[0]");
    expect(resolveTarget(b, again)).toMatchObject({ kind: "cell", table: "TC_ITEMS", index: 0, cellKind: "button" });
    expect(assessDiag(b, again, resolveTarget(b, again)).risk).toBe("commit");
    // A field cell reached the same way is input, not a write: the commit above comes from the button it reached.
    const field = tableCell(b, { do: "set", id: "ZITEM-HKONT", row: 0, col: "G/L acct", value: "1" });
    expect(resolveTarget(b, field)).toMatchObject({ kind: "cell", cellKind: "field" });
    expect(assessDiag(b, field, resolveTarget(b, field)).risk).toBe("navigate");
  });
  test("two structures with the same field name: the cell of the structure named", () => {
    const col = (index: number, name: string, title: string) => ({ index, position: index, name, title, width: 10, col: 4 + 12 * index, visible: true });
    const items = {
      ...TABLE,
      name: "TCTRL_ITEMS",
      columns: [col(0, "RV45A-KWMENG", "Order Quantity"), col(1, "VBAP-KWMENG", "Cum qty"), col(2, "VBAP-MATNR", "Material")],
      rows: TABLE.rows.map((r) => ({ ...r, cells: [cell(0, ""), cell(1, ""), cell(2, "")] })),
    } as DiagTable;
    const v = { ...s, windows: [{ ...w, tables: [items] }] } as DiagScreen;
    const id = (a: Record<string, unknown>) => tableCell(v, { do: "set", row: 0, value: "5", ...a }).id;
    expect(id({ id: "VBAP", col: "KWMENG" })).toBe("VBAP-KWMENG[0]");
    expect(id({ id: "RV45A", col: "KWMENG" })).toBe("RV45A-KWMENG[0]");
    expect(id({ id: "VBAP", col: "Cum qty" })).toBe("VBAP-KWMENG[0]");
    expect(id({ id: "VBAP-KWMENG", col: "KWMENG" })).toBe("VBAP-KWMENG[0]");
    expect(id({ id: "VBAP-KWMENG", col: "Cum qty" })).toBe("VBAP-KWMENG[0]");
    expect(() => id({ id: "VBAP-KWMENG", col: "Order Quantity" })).toThrow('"VBAP-KWMENG" is a column of the table TCTRL_ITEMS, and "col" names another one ("Order Quantity")');
    // A place counts among the structure's own columns; a whole name in "col" is that column.
    expect(id({ id: "VBAP", col: "0" })).toBe("VBAP-KWMENG[0]");
    expect(id({ id: "VBAP", col: "RV45A-KWMENG" })).toBe("RV45A-KWMENG[0]");
    // Another structure's column by its last part or title is not this structure's: refused, with its columns.
    expect(() => id({ id: "VBAP", col: "Order Quantity" })).toThrow('The table TCTRL_ITEMS has no column "Order Quantity" of VBAP: Cum qty VBAP-KWMENG, Material VBAP-MATNR');
    const other = { ...items, columns: [col(0, "RV45A-MENGE", "Qty"), col(1, "VBEP-MENGE", "Confirmed"), col(2, "VBAP-MATNR", "Material")] } as DiagTable;
    const u = { ...s, windows: [{ ...w, tables: [other] }] } as DiagScreen;
    expect(() => tableCell(u, { do: "set", id: "VBAP", row: 0, col: "MENGE", value: "5" })).toThrow('no column "MENGE" of VBAP');
    const two = { ...items, columns: [col(0, "VBAP-MENGE", "Qty"), col(1, "VBAP-X-MENGE", "Other"), col(2, "VBAP-MATNR", "Material")] } as DiagTable;
    const t2 = { ...s, windows: [{ ...w, tables: [two] }] } as DiagScreen;
    expect(() => tableCell(t2, { do: "set", id: "VBAP", row: 0, col: "MENGE", value: "5" })).toThrow('"MENGE" is the last part of 2 columns of the table TCTRL_ITEMS: VBAP-MENGE, VBAP-X-MENGE');
  });
  test("a checkbox and a push button with the same field name: the checkbox the agent named", () => {
    const col = (index: number, name: string, title: string) => ({ index, position: index, name, title, width: 4, col: 4 + 6 * index, visible: true });
    const t = {
      ...TABLE,
      name: "TC_ITEMS",
      columns: [col(0, "RV45A-DELETE", "Delete"), col(1, "ZITEM-DELETE", "Mark")],
      rows: TABLE.rows.map((r) => ({ ...r, empty: false, cells: [{ column: 0, text: "Delete", kind: "button" as const, input: true, hidden: false }, { column: 1, text: "", kind: "checkbox" as const, input: true, hidden: false, checked: false }] })),
    } as DiagTable;
    const v = { ...s, windows: [{ ...w, tables: [t] }] } as DiagScreen;
    for (const a of [{ do: "check", id: "ZITEM", row: 0, col: "DELETE", value: true }, { do: "check", id: "ZITEM-DELETE", row: 0, col: "DELETE", value: true }]) {
      const c = tableCell(v, a);
      expect(c.id).toBe("ZITEM-DELETE[0]");
      expect(resolveTarget(v, c)).toMatchObject({ kind: "cell", cellKind: "checkbox" });
    }
  });
});
