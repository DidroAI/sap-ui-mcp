/**
 * A table cell that shows only an icon (gate 2026-12-07 P5): Manage Customer Line Items' "Due Net (Symbol)" is an
 * icon whose tooltip is "Overdue", "Clearing Status" one whose tooltip is "Open". The compact row showed those
 * cells blank, so an agent could not tell which items were overdue. The row now says what the icon says. Synthetic
 * controls (test/helpers/fiori-fixtures.ts) in the contract's fake Fiori tab.
 */
import { describe, expect, test } from "bun:test";
import { FakeControl, FakeEl } from "../helpers/fiori-fixtures.js";
import { openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";

const ID = "fin.ar.lineitems.display.TableItems";

function table() {
  const columns = ["Journal Entry", "Clearing Status", "Due Net (Symbol)", "Action", "Amount"].map((t) => ({ getVisible: () => true, getLabel: () => ({ getText: () => t }) }));
  const text = (id: string, t: string) => ({ getDomRef: () => new FakeEl(id), getText: () => t });
  const icon = (id: string, tooltip: string, pressable = false) =>
    new FakeControl({ type: "sap.ui.core.Icon", id, tooltip, methods: { hasListeners: ((e: string) => pressable && e === "press") as never, getText: () => undefined } });
  const box = (id: string, inner: FakeControl[]) =>
    new FakeControl({ type: "sap.m.HBox", id, methods: { getText: () => undefined, findAggregatedObjects: ((_deep: boolean, f: (c: FakeControl) => boolean) => inner.filter(f)) as never } });
  const rows = [
    [text("a0", "1800000005"), icon("cs0", "Open"), icon("dn0", "Overdue"), icon("ac0", "Delete", true), text("m0", "210.00 USD")],
    [text("a1", "1800000004"), box("cs1", [icon("cs1i", "Open")]), text("dn1", ""), box("ac1", [icon("ac1i", "Show Details", true)]), text("m1", "250.00 USD")],
  ].map((cells, i) => new FakeControl({ type: "sap.ui.table.Row", id: `${ID}-rows-row${i}`, methods: { getIndex: () => i, getBindingContext: () => ({}), getCells: () => cells } }));
  return new FakeControl({
    type: "sap.ui.table.AnalyticalTable",
    id: `application-x-display-component---${ID}`,
    isA: ["sap.ui.table.Table", "sap.ui.table.AnalyticalTable"],
    methods: {
      getColumns: () => columns,
      getRows: () => rows,
      getFirstVisibleRow: () => 0,
      getBinding: ((k: string) => (k === "rows" ? { getLength: () => 2 } : undefined)) as never,
    },
  });
}

describe("Fiori: a cell that shows only an icon", () => {
  test("the compact row says the icon's tooltip; a pressable icon is not read as the cell's value", async () => {
    const o = await openFiori(ORDER_EN, "display");
    o.world.controls = [table()];
    o.world.draw = () => {};
    const out = await o.driver.look({ compact: true, id: ID, rows: { from: 0, to: 1 } });
    const rows = out.split("\n").filter((l) => /^ {2}row \d/.test(l));
    expect(rows[0]).toContain("1800000005 | Open | Overdue |  | 210.00 USD");
    expect(rows[1]).toContain("1800000004 | Open |  |  | 250.00 USD");
  });
});
