/**
 * A responsive table's columns that UI5 hides for width, and a table's rows the agent holds that leave the viewport.
 * M5 open-ended field test, Manage Billing Documents (OE-fio-billing, 8 of 8 runs over four campaigns): with "Show
 * Less per Row" Net Value is neither drawn nor under each row, the view left it out, a read by column said "no column
 * net value ... other columns it can show are in its settings", and every run looked again and pressed "Show More per
 * Row" (2 turns). After that press the rows grew, and the diff said "4 lines left the view" of a table of 10 loaded
 * rows: the agent read rows 6-9 again. Synthetic controls (test/helpers/fiori-fixtures.ts).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { diffViews } from "../../../src/view/diff.js";
import { FakeControl, FakeEl, installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { openFiori } from "../../contract/methods/fiori.js";
import { ORDER_EN } from "../../contract/scenario.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

afterEach(removePage);

const TABLE = "billing::ListReport--customerInvoicesTable";
const ROWS = [
  ["90000001", "Invoice (F2)", "Customer A (1000001)", "Completed", "11/06/2018", "380.00"],
  ["90000002", "Credit Memo (G2)", "Customer A (1000001)", "Completed", "10/31/2018", "17.55"],
  ["90000003", "Invoice Cancellation (S1)", "Customer A (1000001)", "Completed", "10/23/2018", "0.00"],
];

/** Undrawn controls of a hidden cell, as UI5 has them: no element; `types` for isA (a subclass names its parents). */
const control = (types: string[], methods: Record<string, unknown> = {}, visible = true) => ({ getDomRef: () => null, getVisible: () => visible, isA: (t: string) => types.includes(t), ...methods });
const text = (t: string, visible = true) => control(["sap.m.Text"], { getText: () => t }, visible);
const box = (items: unknown[], visible = true, more: Record<string, unknown> = {}) => control(["sap.m.HBox", "sap.m.FlexBox"], { getItems: () => items, ...more }, visible);

/**
 * The list report's responsive table: five columns drawn, Net Value hidden for width (importance Low, in the
 * table's hiddenInPopin: UI5's isHidden() true, isPopin() false). Its cells are not drawn: an ObjectNumber each,
 * with no element. `rows` rows, each `rowAt(i)` px from the top of the page (900 px high).
 */
function billing(n = ROWS.length, rowAt: (i: number) => number = (i) => 300 + i * 40, hidden?: (i: number, value: string) => unknown) {
  const col = (id: string, title: string, how: "shown" | "hidden" = "shown") => ({
    getId: () => `${TABLE}-${id}`,
    getVisible: () => true,
    getHeader: () => ({ getText: () => title }),
    getDemandPopin: () => how === "hidden",
    getImportance: () => (how === "hidden" ? "Low" : "None"),
    isHidden: () => how === "hidden",
    isPopin: () => false,
  });
  const cols = [col("BillingDocument", "Billing Document"), col("BillingDocumentType", "Billing Type"), col("SoldToParty", "Sold-to Party"), col("OverallBillingStatus", "Billing Document Status"), col("BillingDocumentDate", "Billing Date"), col("TotalNetAmount", "Net Value", "hidden")];
  const items: FakeControl[] = [];
  const table = new FakeControl({
    type: "sap.m.Table",
    id: TABLE,
    isA: ["sap.m.Table", "sap.m.ListBase"],
    props: { text: "" },
    methods: { getColumns: () => cols, getItems: () => items, getMode: () => "MultiSelect", getHiddenInPopin: () => ["Low"], getBinding: ((k: string) => (k === "items" ? { getLength: () => n } : undefined)) as never },
  });
  for (let i = 0; i < n; i++) {
    const r = ROWS[i % ROWS.length] as string[];
    const cells: unknown[] = r.slice(0, 5).map((t, c) => ({ getDomRef: () => new FakeEl(`c${i}-${c}`), getText: () => (c === 0 ? String(90000600 + i) : t) }));
    cells.push(hidden ? hidden(i, r[5] as string) : { getDomRef: () => null, getNumber: () => r[5], getUnit: () => "USD" });
    const item = new FakeControl({ type: "sap.m.ColumnListItem", id: `__clone${19 + i}`, isA: ["sap.m.ColumnListItem", "sap.m.ListItemBase"], parent: table, methods: { getCells: () => cells, getType: () => "Navigation", getSelected: () => false } as never });
    const el = item.dom as FakeEl;
    el.parentElement = table.dom;
    el.getBoundingClientRect = () => {
      const top = rowAt(i);
      return { width: 1200, height: 36, top, left: 10, bottom: top + 36, right: 1210 };
    };
    items.push(item);
  }
  const tel = table.dom as FakeEl;
  tel.getBoundingClientRect = () => ({ width: 1200, height: 40 * n + 60, top: 240, left: 10, bottom: 300 + 40 * n, right: 1210 });
  return [table, ...items];
}

describe("a column hidden for width", () => {
  test("the table's line names it, with the read that shows its cells; the row lines stay as drawn", () => {
    installPage(billing());
    const view = ui5Look({ compact: true });
    const line = view.split("\n").find((l) => l.startsWith("Table #customerInvoicesTable")) ?? "";
    expect(line).toContain("columns: Billing Document | Billing Type | Sold-to Party | Billing Document Status | Billing Date (3 rows)");
    expect(line).toContain('(hidden for width: Net Value; sap_look {"id":"customerInvoicesTable","rows":"0-2"} reads their cells)');
    expect(view).toContain("ColumnListItem #__clone19 row: [ ] 90000600 | Invoice (F2) | Customer A (1000001) | Completed | 11/06/2018  (press a row");
    expect(view).not.toContain("380.00");
  });

  test("a read of its rows gives it as a column, with the value of each cell", () => {
    installPage(billing());
    const read = ui5Look({ compact: true, id: "customerInvoicesTable", rows: { from: 0, to: 2 } });
    expect(read).toContain("Table #customerInvoicesTable columns: Billing Document | Billing Type | Sold-to Party | Billing Document Status | Billing Date | Net Value (3 rows, 3 loaded; rows 0-2 here)");
    expect(read).toContain("row 0 #__clone19: 90000600 | Invoice (F2) | Customer A (1000001) | Completed | 11/06/2018 | 380.00 USD");
    expect(read).toContain("row 1 #__clone20: 90000601 | Credit Memo (G2) | Customer A (1000001) | Completed | 10/31/2018 | 17.55 USD");
  });

  test("a cell that is a box of texts (amount, currency) reads as their texts, not as an empty cell", () => {
    // Live (0.9.0 check, 2026-12-23): Manage Billing Documents draws Net Value as an HBox of two Texts, amount and
    // currency, neither drawn while the column is hidden; the box itself has no text, number or value.
    installPage(billing(ROWS.length, undefined, (_, v) => box([text(`${v}   `), text("USD")])));
    const read = ui5Look({ compact: true, id: "customerInvoicesTable", rows: { from: 0, to: 2 } });
    expect(read).toContain("row 0 #__clone19: 90000600 | Invoice (F2) | Customer A (1000001) | Completed | 11/06/2018 | 380.00 USD");
    expect(read).toContain("row 2 #__clone21: 90000602 | Invoice Cancellation (S1) | Customer A (1000001) | Completed | 10/23/2018 | 0.00 USD");
    const byCol = ui5Look({ compact: true, id: "customerInvoicesTable", cols: ["Billing Document", "Net Value"], rows: { from: 0, to: 2 } });
    expect(byCol).toContain("row 1 #__clone20: 90000601 | 17.55 USD");
  });

  test("a box's cell text is what the cell shows: no hidden subtree, item list, dependent, button or password; checkbox state kept", () => {
    const cells: Record<number, unknown> = {
      // A hidden inner box, and a dependent (a popover) and custom data the box carries: none of them is read.
      0: box([box([text("999.00"), text("EUR")], false), text("380.00"), text("USD")], true, { findAggregatedObjects: () => [text("DE89 3704 0044 0532 0130 00")] }),
      // A button names what it does; a select gives its chosen entry, never its list.
      1: box([text("17.55"), text("USD"), control(["sap.m.Button"], { getText: () => "Details" }), control(["sap.m.Select"], { getItems: () => [text("Open"), text("Completed")], getSelectedItem: () => text("Completed") })]),
      // A password field gives "***"; a checkbox its state; a composite its own title, once.
      2: box([control(["sap.m.Input"], { getType: () => "Password", getValue: () => "s3cret" }), control(["sap.m.CheckBox"], { getText: () => "Final Invoice", getSelected: () => false }), control(["sap.m.ObjectIdentifier"], { getTitle: () => "Customer A", getText: () => "Customer A" })]),
    };
    installPage(billing(ROWS.length, undefined, (i) => cells[i]));
    const read = ui5Look({ compact: true, id: "customerInvoicesTable", rows: { from: 0, to: 2 } });
    expect(read).toContain("| 11/06/2018 | 380.00 USD\n");
    expect(read).toContain("| 10/31/2018 | 17.55 USD Completed\n");
    expect(read).toContain("| 10/23/2018 | *** [ ] Final Invoice Customer A");
    for (const never of ["999.00", "EUR", "DE89", "Details", "Open", "s3cret"]) expect(read).not.toContain(never);
  });

  test("a cell hidden on its row reads as empty", () => {
    installPage(billing(ROWS.length, undefined, (i, v) => box([text(v), text("USD")], i !== 1)));
    const read = ui5Look({ compact: true, id: "customerInvoicesTable", rows: { from: 0, to: 2 } });
    expect(read).toContain("row 1 #__clone20: 90000601 | Credit Memo (G2) | Customer A (1000001) | Completed | 10/31/2018 | \n");
    expect(read).toContain("| 0.00 USD");
  });

  test("a read by column finds it; the note for a column the table does not have tells the two apart", () => {
    installPage(billing());
    const byCol = ui5Look({ compact: true, id: "customerInvoicesTable", cols: ["Billing Document", "Net Value"], rows: { from: 0, to: 2 } });
    expect(byCol).not.toContain("NOTE");
    expect(byCol).toContain("row 2 #__clone21: 90000602 | 0.00 USD");
    const none = ui5Look({ compact: true, id: "customerInvoicesTable", cols: ["Gross Amount"], rows: { from: 0, to: 2 } });
    expect(none).toContain('NOTE no column "gross amount"; the columns are: Billing Document | Billing Type | Sold-to Party | Billing Document Status | Billing Date | Net Value (hidden for width on screen).');
  });
});

describe("rows the agent holds, out of the viewport now", () => {
  /** Rows 0-9: 0-5 in the viewport (900 px), 6-9 below it, as after "Show More per Row" made each row taller. */
  const tall = () => billing(10, (i) => 300 + i * 100);

  test("kept in the view, marked off screen, while their table is in the viewport", () => {
    installPage(tall());
    const held = Array.from({ length: 10 }, (_, i) => `__clone${19 + i}`);
    const view = ui5Look({ compact: true, held });
    expect(view).toContain("ColumnListItem #__clone24 row: [ ] 90000605 | Invoice Cancellation (S1) | Customer A (1000001) | Completed | 10/23/2018\n");
    expect(view).toContain("ColumnListItem #__clone25 row: [ ] 90000606 | Invoice (F2) | Customer A (1000001) | Completed | 11/06/2018 (off screen: below)");
    expect(view).toContain("#__clone28 row: [ ] 90000609 | Invoice (F2) | Customer A (1000001) | Completed | 11/06/2018 (off screen: below)");
    // Rows the agent was never shown are not added; without held rows, the view is the viewport's.
    expect(ui5Look({ compact: true, held: held.slice(0, 7) })).not.toContain("#__clone26 ");
    expect(ui5Look({ compact: true })).not.toContain("#__clone25 ");
  });

  test("not when the table itself is out of the viewport", () => {
    const controls = tall();
    const tel = (controls[0] as FakeControl).dom as FakeEl;
    tel.getBoundingClientRect = () => ({ width: 1200, height: 1000, top: 1000, left: 10, bottom: 2000, right: 1210 });
    installPage(controls);
    expect(ui5Look({ compact: true, held: ["__clone25"] })).not.toContain("#__clone25 ");
  });

  test("the driver holds the rows of its last view of the page: rows grown taller stay in the next one", async () => {
    const o = await openFiori(ORDER_EN, "display");
    let step = 40;
    o.world.controls = billing(10, (i) => 300 + i * step);
    o.world.draw = () => {};
    const first = await o.driver.look({ compact: true });
    expect(first).toContain("#__clone28 row: [ ] 90000609");
    expect(first).not.toContain("off screen");
    // "Show More per Row": each row is taller, rows 6-9 are below the viewport now.
    step = 100;
    const next = await o.driver.look({ compact: true });
    expect(next).toContain("#__clone25 row: [ ] 90000606 | Invoice (F2) | Customer A (1000001) | Completed | 11/06/2018 (off screen: below)");
    expect(next).toContain("#__clone28 row: [ ] 90000609 | Invoice (F2) | Customer A (1000001) | Completed | 11/06/2018 (off screen: below)");
    // A read for the server's own bookkeeping (the recorder's) is the viewport's, and changes nothing the driver holds;
    // nor does a read of one control.
    expect(await o.driver.look({ compact: true, keep: true })).not.toContain("off screen");
    await o.driver.look({ compact: true, id: "customerInvoicesTable" });
    expect(await o.driver.look({ compact: true })).toContain("#__clone28 row:");
    expect(diffViews(first, next).text).not.toContain("left the view");
  });

  test("the diff of a view where they only left the viewport says nothing of them", () => {
    const before = ["FIORI  BillingDocument-manage", "PAGE Manage Billing Documents (#BillingDocument-manage&/)", "Table #customerInvoicesTable columns: A | B (10 rows)", "  ColumnListItem #__clone24 row: [ ] 1 | x", "  ColumnListItem #__clone25 row: [ ] 2 | y", "  ColumnListItem #__clone26 row: [ ] 3 | z"].join("\n");
    const scrolled = before.replace("2 | y", "2 | y (off screen: below)").replace("3 | z", "3 | z (off screen: below)");
    expect(diffViews(before, scrolled).text).toStartWith("NO CHANGE");
    // A row that changed is given as it is now, with its mark; the others are not said to have left.
    const changed = diffViews(before, scrolled.replace("3 | z", "3 | z | 17.55 USD")).text;
    expect(changed).toContain("~   ColumnListItem #__clone26 row: [ ] 3 | z | 17.55 USD (off screen: below)");
    expect(changed).not.toContain("left the view");
    expect(changed).not.toContain("__clone25");
  });
});
