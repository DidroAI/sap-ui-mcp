/**
 * A table cell named the way sap_act's description gives it, "id (the table), row, col", as on the other
 * surfaces: {"do":"set","id":"TABLE","row":0,"col":"G/L acct","value":"476000"}. The column by its SAP
 * name (with or without the table part), its title, or its place; the row is the table's own row number,
 * as the view prints it. Seen live in FB50 (2026-11-25): "No control TABLE on this screen", and the run
 * spent ten steps finding the FIELD[n] form. Then, FB50's items entered in one batch: dropdown cells, the caret on
 * the row, the fixed columns after a Tab (the last part of this file).
 */
import { describe, expect, test } from "bun:test";
import type { DiagElement, DiagScreen, DiagTable, DiagWindow } from "../../../src/surfaces/diag/decoder/index.js";
import { assessDiag, resolveTarget, tableCell } from "../../../src/surfaces/diag/index.js";
import { cell as fakeCell, fakeDriver, screen, sent, win } from "./fake-driver.js";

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

/**
 * Entering G/L items in FB50's table control, as an agent writes it in one batch (live 2026-11-25, FIN-01:
 * 19 steps on the DIAG method against 6 on scripting):
 * - "set" on the D/C dropdown was refused ("does not take text"), where scripting and Web GUI take it: it now
 *   chooses the entry, as "combo" does;
 * - after a cell right of the table's edge was reached with Tab (SAP GUI scrolled the table sideways), a set
 *   in the next row was refused until Enter, also in the columns that do not move: FB50 keeps G/L account,
 *   D/C and amount fixed at the left, and those stay where they were.
 */
describe("entering G/L items in FB50's table control", () => {
  // The fake driver's cell: a dropdown cell carries its key and value list.
  const cell = fakeCell;
  const col = (index: number, name: string, title: string, width: number, at: number, visible = true) => ({ index, position: index, name, title, width, col: at, visible });

  const TABLE: DiagTable = {
    name: "TABLE",
    program: "SAPLFSKB",
    title: "0 Items",
    row: 11,
    col: 1,
    width: 60,
    height: 5,
    columns: [
      col(0, "ACGL_ITEM-HKONT", "G/L acct", 10, 3),
      col(1, "ACGL_ITEM-SHKZG", "D/C", 8, 14),
      col(2, "ACGL_ITEM-WRBTR", "Amount in doc.curr.", 16, 23),
      col(3, "ACGL_ITEM-ZUONR", "Assignment", 18, 40),
      col(4, "ACGL_ITEM-SGTXT", "Text", 30, 59, false),
      col(5, "ACGL_ITEM-KOSTL", "Cost center", 10, 90, false),
    ],
    rows: [0, 1].map((i) => ({ index: i, row: 12 + i, empty: true, cells: [cell(0, ""), cell(1, "", "dropdown"), cell(2, ""), cell(3, ""), cell(4, ""), cell(5, "")] })),
    totalRows: 12,
    visibleRows: 5,
    fixedColumns: 3,
    path: [],
  } as unknown as DiagTable;

  const s = screen([win({ title: "Enter G/L Account Document", tables: [TABLE] })]);
  const ENTRIES = [
    { key: "S", value: "Debit" },
    { key: "H", value: "Credit" },
  ];

  describe("set on a dropdown chooses its entry", () => {
    test("a dropdown cell of a table: navigate for the guard, one choice for SAP GUI", async () => {
      const f = fakeDriver(s, ENTRIES);
      const a = { do: "set", id: "TABLE", row: 0, col: "D/C", value: "S" };
      expect((await f.d.assess(a)).risk).toBe("navigate");
      const said = await f.d.act(a);
      expect(sent(f)).toEqual(["combo"]);
      expect(said).toContain('chose S "Debit" in ACGL_ITEM-SHKZG[0]');
    });
    test("by the entry's text too, and a dropdown field of the screen", async () => {
      const field = screen([win({ elements: [{ kind: "dropdown", name: "ZHDR-SIDE", text: "", key: "", valueList: "LIST1", row: 2, col: 20, width: 10, input: true, hidden: false, path: [], etype: 0 }] })]);
      const f = fakeDriver(field, ENTRIES);
      expect((await f.d.assess({ do: "set", id: "ZHDR-SIDE", value: "Credit" })).risk).toBe("navigate");
      expect(await f.d.act({ do: "set", id: "ZHDR-SIDE", value: "Credit" })).toContain('chose H "Credit"');
      expect(sent(f)).toEqual(["combo"]);
    });
    test("an entry the dropdown does not have is refused with its entries, nothing sent", async () => {
      const f = fakeDriver(s, ENTRIES);
      await expect(f.d.act({ do: "set", id: "ACGL_ITEM-SHKZG[0]", value: "X" })).rejects.toThrow('has no entry "X"');
      expect(sent(f)).toEqual([]);
    });
  });

  describe("a dropdown's entry by its place in the list; the blank entry", () => {
    // Live 2026-11-26 (VA01, FB50): the click leaves the list closed; Home and Down change the entry at once, then Tab.
    test("by default the entry's place in the cached list, no Enter", async () => {
      const f = fakeDriver(s, ENTRIES);
      await f.d.act({ do: "set", id: "TABLE", row: 1, col: "D/C", value: "Credit" });
      expect(f.log.find((x) => x.op === "act")?.action).toMatchObject({ do: "combo", how: "arrows", index: 1 });
    });
    test("an empty key chooses the blank entry; no key lists the entries", async () => {
      const set = { ...s, windows: [{ ...s.windows[0], tables: [{ ...TABLE, rows: TABLE.rows.map((r) => ({ ...r, cells: r.cells.map((c, i) => (i === 1 ? { ...c, text: "S", key: "S" } : c)) })) }] }] } as typeof s;
      const f = fakeDriver(set, ENTRIES);
      expect(await f.d.act({ do: "combo", id: "ACGL_ITEM-SHKZG[0]", key: "" })).toContain("chose the blank entry in ACGL_ITEM-SHKZG[0]");
      expect(f.log.find((x) => x.op === "act")?.action).toMatchObject({ do: "combo", how: "clear" });
      expect(await f.d.act({ do: "combo", id: "ACGL_ITEM-SHKZG[1]" })).toContain('Its entries (key "text"): S "Debit", H "Credit"');
    });
  });

  describe("a set after a choice on the same row", () => {
    // Live 2026-11-26: the caret was still in the D/C dropdown on the row, so the check "the caret is on the row" passed,
    // and the amount was typed into the dropdown (blank). The input host now wants the caret between the field's edges.
    test("on a row with a dropdown, carries the field's edges in pixels", async () => {
      const f = fakeDriver(s, ENTRIES);
      await f.d.act({ do: "set", id: "ACGL_ITEM-WRBTR[0]", value: "10,00" });
      const step = f.log.find((x) => x.op === "act")?.action as { x: number; left: number; right: number };
      expect(step.left).toBeLessThan(step.x);
      expect(step.right).toBeGreaterThan(step.x);
    });
    test("on a row without one, only the row is checked (VA01's quantity: SAP GUI's caret x is no proof)", async () => {
      const plain = { ...s, windows: [{ ...s.windows[0], tables: [{ ...TABLE, rows: TABLE.rows.map((r) => ({ ...r, cells: r.cells.map((c, i) => (i === 1 ? { ...c, kind: "field" } : c)) })) }] }] } as typeof s;
      const f = fakeDriver(plain, ENTRIES);
      await f.d.act({ do: "set", id: "ACGL_ITEM-WRBTR[0]", value: "10,00" });
      expect(f.log.find((x) => x.op === "act")?.action).not.toHaveProperty("left");
    });
  });

  describe("after a cell reached with Tab, the fixed columns of the table stay in reach", () => {
    test("cost center by Tab, then G/L account, D/C and amount of the next row; a column that moved is refused", async () => {
      const f = fakeDriver(s, ENTRIES);
      await f.d.act({ do: "set", id: "ACGL_ITEM-KOSTL[0]", value: "1000" });
      expect(sent(f)).toEqual(["click", "vk", "caret", "vk", "vk", "vk", "type"]);
      await f.d.act({ do: "set", id: "ACGL_ITEM-HKONT[1]", value: "113100" });
      await f.d.act({ do: "set", id: "TABLE", row: 1, col: "D/C", value: "H" });
      await f.d.act({ do: "set", id: "ACGL_ITEM-WRBTR[1]", value: "125,40" });
      expect(sent(f).slice(7)).toEqual(["set", "combo", "set"]);
      // Assignment is right of the fixed columns: SAP GUI moved it, so where it is is not known until SAP's next screen.
      await expect(f.d.act({ do: "set", id: "ACGL_ITEM-ZUONR[1]", value: "A" })).rejects.toThrow("scrolled the table TABLE sideways");
    });
  });
});
