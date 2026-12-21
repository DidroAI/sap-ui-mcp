/**
 * SAP-206: a Fiori elements V4 table (sap.ui.mdc.Table) said the order of its rows by property names
 * ("sorted by SalesOrderDate descending, SalesOrder descending", Manage Sales Orders - Version 2, live 2026-12-17):
 * its inner table's columns ("<id>-innerColumn") say no property, the mdc column does, by a key
 * ("DataField::SalesOrder") that its property helper turns into a path. A sorter on a property with a column is
 * named by the column's title; one without a column (SalesOrderDate, DraftUUID) keeps its property name.
 * Synthetic controls in the shape of the V4 list report (test/helpers/fiori-fixtures.ts).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { ui5Look } from "../../src/fiori/ui5.js";
import { FakeControl, installPage, removePage } from "../helpers/fiori-fixtures.js";

afterEach(removePage);

// biome-ignore lint/suspicious/noExplicitAny: a fake column
type C = any;

const MDC = "app--fe::table::SalesOrderManage::LineItem";

/**
 * A V4 list report table: an mdc table around a responsive table. `helper`: the mdc table has a property helper
 * (the key's path comes from it); else the key alone. `ids`: the mdc columns' ids hold no property.
 */
function v4(sorters: { sPath: string; bDescending: boolean }[], opts: { helper?: boolean; grid?: boolean; ids?: boolean } = {}) {
  const { helper = true, grid = false, ids = true } = opts;
  const defs: { prop: string; title: string; infos?: string[] }[] = [
    { prop: "SalesOrder", title: "Sales Order" },
    { prop: "SoldTo", title: "Sold-To Party", infos: ["SoldToParty", "SoldToPartyName"] },
    { prop: "TotalNetAmount", title: "Net Value" },
  ];
  const mdc = new FakeControl({ type: "sap.ui.mdc.Table", id: MDC, isA: ["sap.ui.mdc.Table"], methods: {} });
  const inner: C[] = [];
  const outer = defs.map((d, i) => {
    const key = d.infos ? `DataFieldForAnnotation::FieldGroup::${d.prop}` : `DataField::${d.prop}`;
    const id = ids ? `${MDC}::C::${d.infos ? `FieldGroup::${d.prop}` : d.prop}` : `${MDC}-col${i}`;
    const col = grid
      ? { getId: () => `${id}-innerColumn`, getVisible: () => true, getLabel: () => ({ getText: () => d.title }) }
      : { getId: () => `${id}-innerColumn`, getVisible: () => true, getHeader: () => ({ getText: () => d.title }) };
    inner.push(col);
    return new FakeControl({ type: "sap.ui.mdc.table.Column", id, isA: ["sap.ui.mdc.table.Column"], parent: mdc, hidden: true, methods: { getPropertyKey: () => key, getInnerColumn: () => col } });
  });
  const props: Record<string, { path?: string; propertyInfos?: string[] }> = Object.fromEntries([
    ...defs.map((d) => [d.infos ? `DataFieldForAnnotation::FieldGroup::${d.prop}` : `DataField::${d.prop}`, d.infos ? { propertyInfos: d.infos.map((x) => `P::${x}`) } : { path: d.prop }]),
    ...defs.flatMap((d) => (d.infos ?? []).map((x) => [`P::${x}`, { path: x }])),
  ]);
  mdc.getColumns = () => outer;
  if (helper) mdc.getPropertyHelper = () => ({ getProperty: (k: string) => props[k] ?? null });
  const table = new FakeControl({
    type: grid ? "sap.ui.table.Table" : "sap.m.Table",
    id: `${MDC}-innerTable`,
    isA: grid ? ["sap.ui.table.Table"] : ["sap.m.Table", "sap.m.ListBase"],
    parent: mdc,
    methods: {
      getColumns: () => inner,
      getItems: () => [],
      getRows: () => [],
      getBinding: ((k: string) => (k === (grid ? "rows" : "items") ? { getLength: () => 12, aSorters: sorters } : undefined)) as never,
    },
  });
  return [mdc, ...outer, table];
}

describe("SAP-206: a V4 table names a sorter by its column's title", () => {
  test("Manage Sales Orders - Version 2: SalesOrder is the Sales Order column; SalesOrderDate has none", () => {
    installPage(v4([{ sPath: "SalesOrderDate", bDescending: true }, { sPath: "SalesOrder", bDescending: true }]));
    // Before: "sorted by SalesOrderDate descending, SalesOrder descending".
    expect(ui5Look({ compact: true })).toContain("(12 rows; sorted by SalesOrderDate descending, Sales Order descending)");
  });

  test("a grid table, and a read by rows, say it the same way", () => {
    installPage(v4([{ sPath: "TotalNetAmount", bDescending: false }], { grid: true }));
    expect(ui5Look({ compact: true })).toContain("(12 rows; sorted by Net Value ascending)");
    expect(ui5Look({ compact: true, id: "innerTable", rows: { from: 0, to: 1 } })).toContain("sorted by Net Value ascending");
  });

  test("a column of several properties (a field group) names a sorter on one of them", () => {
    installPage(v4([{ sPath: "SoldToParty", bDescending: false }]));
    expect(ui5Look({ compact: true })).toContain("sorted by Sold-To Party ascending");
  });

  test("no property helper: the column's key (DataField::SalesOrder) names its property", () => {
    installPage(v4([{ sPath: "SalesOrder", bDescending: true }], { helper: false, ids: false }));
    expect(ui5Look({ compact: true })).toContain("sorted by Sales Order descending");
  });

  test("a sorter on a property no column has keeps the property's name (V2 Manage Purchase Orders: DraftUUID)", () => {
    installPage(v4([{ sPath: "DraftUUID", bDescending: true }]));
    expect(ui5Look({ compact: true })).toContain("sorted by DraftUUID descending");
  });
});
