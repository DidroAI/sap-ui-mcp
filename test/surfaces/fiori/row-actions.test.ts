/**
 * Acting on a row of a Fiori table: the row a table's id with "row" (and "col") names, the element a click on it lands
 * on, the answer that names the row acted on, and the guard, which judges a row with what its table listens to.
 * Synthetic controls (test/helpers/fiori-fixtures.ts) and fake launchpad tabs (test/helpers/fiori-tabs.ts): no SAP data.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { assessAction } from "../../../src/surfaces/fiori/risk.js";
import { FakeControl, FakeEl, installPage, marked, namedModelTreeTable, removePage } from "../../helpers/fiori-fixtures.js";
import { Box, scriptedDriver as driver, launchpadWorld as world } from "../../helpers/fiori-tabs.js";
import { ui5RowOf as ui5RowOfReal, ui5RowOf } from "../../../src/surfaces/fiori/page/rows.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5InTopPopup } from "../../../src/surfaces/fiori/page/popups.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

afterEach(() => removePage());

// ---- A grid-table row that opens through its row action (the live test of 2026-11-23 on S/4 2025, F2)

/** A grid table (sap.ui.table) row with a row action whose item navigates. */
function gridWithRowAction() {
  const pressed: string[] = [];
  const nav = { getVisible: () => true, getType: () => "Navigation", getText: () => "Details", firePress: () => pressed.push("api") };
  const rows: FakeControl[] = [];
  const table = new FakeControl({
    type: "sap.ui.table.Table",
    id: "po::Details--ItemsFacet::gridTable",
    isA: ["sap.ui.table.Table"],
    methods: { getRows: () => rows, getColumns: () => [{ getVisible: () => true, getLabel: () => ({ getText: () => "Item" }) }], getSelectionMode: () => "MultiToggle", getSelectionBehavior: () => "RowSelector" },
  });
  const rowAction = new FakeControl({ type: "sap.ui.table.RowAction", id: "po::Details--ItemsFacet::rowAction-__clone1026", methods: { getItems: () => [nav] } });
  const icon = new FakeControl({ type: "sap.ui.core.Icon", id: "po::Details--ItemsFacet::rowAction-__clone1026-icon0" });
  const sel = new FakeControl({ type: "sap.m.Text", id: "po::Details--ItemsFacet::gridTable-rowsel0" });
  const row = new FakeControl({
    type: "sap.ui.table.Row",
    id: "po::Details--ItemsFacet::gridTable-rows-row0",
    isA: ["sap.ui.table.Row"],
    parent: table,
    methods: { getIndex: () => 0, getBindingContext: () => ({}), getAggregation: ((n: string) => (n === "_rowAction" ? rowAction : null)) as never, getCells: () => [{ getDomRef: () => new FakeEl("cell"), getText: () => "10" }] },
  });
  rows.push(row);
  return { controls: [table, row, rowAction, icon, sel], pressed };
}

describe("F2: a grid-table row opens through its row action", () => {
  test("press marks the row's navigation arrow, select still ticks the row, the view says so", () => {
    const { controls } = gridWithRowAction();
    installPage(controls);
    const r = ui5Control({ handle: "ItemsFacet::gridTable-rows-row0", op: "click" });
    expect(r.status).toBe("TARGET");
    expect(r.note).toContain('its navigation ("Details")');
    expect(marked(controls)).toBe("po::Details--ItemsFacet::rowAction-__clone1026-icon0");
    ui5Control({ handle: "ItemsFacet::gridTable-rows-row0", op: "select" });
    expect(marked(controls)).toBe("po::Details--ItemsFacet::gridTable-rowsel0");
    expect(ui5Control({ handle: "ItemsFacet::gridTable-rows-row0", op: "dblclick" }).single).toBe(true);
    expect(ui5Look({ compact: true })).toContain("row: [ ] 10  (press a row to open it; select ticks it)");
  });
  test("an arrow that is not drawn: the row action's own press", () => {
    const { controls, pressed } = gridWithRowAction();
    controls[3] = new FakeControl({ type: "sap.ui.core.Icon", id: "other", hidden: true });
    installPage(controls);
    expect(ui5Control({ handle: "ItemsFacet::gridTable-rows-row0", op: "click" }).status).toBe("DONE");
    expect(pressed).toEqual(["api"]);
  });
  test("a press on the row is a navigation for the guard", () => {
    expect(assessAction({ do: "press", id: "r" }, { type: "sap.ui.table.Row", id: "r", text: "" }).risk).toBe("navigate");
  });
});

// ---- Field test 2026-12-12 (synthetic: no SAP data).
// - F6: a click on a table with "row" and "col" clicked the table, and opened whatever row was in its middle; a grid
//   table's "rows-row0" after a scroll is another row than row 0, and no answer said which row was acted on.
// - F7: select and dblclick on a row of a value help's grid table waited for a click that never landed, then said
//   "a popup covers it": the row is in that popup.

/** A cell of plain text, as a responsive table draws one: its text in a cell of the row. */
const textCell = (id: string, text: string) => {
  const el = new Box(id, "span");
  el.innerText = text;
  const td = new Box(`${id}-td`, "td", [el]);
  return { getId: () => id, getDomRef: () => el, getText: () => text, td };
};

/** A list report's responsive table (sap.m.Table): a key column of text, and a column whose cell is a link. */
function materialDocuments() {
  const cols = ["Material Document", "Year", "Supplier"].map((t, i) => ({ getId: () => `app::List--table-col${i}`, getVisible: () => true, getHeader: () => ({ getText: () => t }) }));
  const items: FakeControl[] = [];
  const table = new FakeControl({ type: "sap.m.Table", id: "app::List--responsiveTable", isA: ["sap.m.Table", "sap.m.ListBase"], methods: { getColumns: () => cols, getItems: () => items } });
  const links: FakeControl[] = [];
  for (const [i, doc] of ["4900000001", "4900000002", "4900000003"].entries()) {
    const link = new FakeControl({ type: "sap.m.Link", id: `app::List--supplierLink-__clone${10 + i}`, isA: ["sap.m.Link"], props: { text: `Supplier ${i}` }, handlers: { press: ["onSupplier"] } });
    const linkCell = new Box(`supplierCell${i}`, "div", [Object.assign(new Box(`a${i}`, "a"), { id: link.getId() })]);
    linkCell.kids[0]?.setAttribute("data-sap-ui", link.getId());
    links.push(link);
    const texts = [textCell(`__text${i}`, doc), textCell(`__year${i}`, "2026")];
    const cells = [...texts, { getId: () => `cell-${i}`, getDomRef: () => linkCell, getText: () => `Supplier ${i}` }];
    const item = new FakeControl({ type: "sap.m.ColumnListItem", id: `app::List--responsiveTable-__clone${i}`, isA: ["sap.m.ListItemBase", "sap.m.ColumnListItem"], parent: table, methods: { getCells: () => cells, getType: () => "Navigation" } });
    // The row's element holds its cells, as UI5 draws it.
    item.dom = new Box(item.getId(), "tr", [...texts.map((t) => t.td), new Box(`linkTd${i}`, "td", [linkCell])]);
    item.dom.setAttribute("data-sap-ui", item.getId());
    items.push(item);
  }
  for (const [i, l] of links.entries()) l.spec.parent = items[i] as FakeControl;
  return { table, items, links, controls: [table, ...items, ...links] };
}

describe("F6: a table's row and column are the ones acted on, and the answer names the row", () => {
  test("row and col: a cell of text is the row's press; a cell with a link is the link; an unknown column is named", () => {
    const { controls } = materialDocuments();
    installPage(controls);
    expect(ui5RowOf({ handle: "responsiveTable", row: 1, col: "Material Document" })).toEqual({ id: "app::List--responsiveTable-__clone1", table: "app::List--responsiveTable" });
    expect(ui5RowOf({ handle: "responsiveTable", row: 2, col: "supplier" })).toEqual({ id: "app::List--supplierLink-__clone12", table: "app::List--responsiveTable" });
    // A column by its id's tail, as sap_look's "cols" takes it.
    expect(ui5RowOf({ handle: "responsiveTable", row: 0, col: "col1" })).toEqual({ id: "app::List--responsiveTable-__clone0", table: "app::List--responsiveTable" });
    expect(ui5RowOf({ handle: "responsiveTable", row: 0, col: "Plant" })).toEqual({ why: 'responsiveTable has no column "Plant"; its columns are: Material Document | Year | Supplier' });
  });

  test("a grid table scrolled: row N is the row the view numbered N, by its column too", () => {
    const { table, rows } = namedModelTreeTable("app::Obj--ItemsFacet::gridTable", 9, 4);
    installPage([table, ...rows]);
    (table.setFirstVisibleRow as (n: number) => void)(3);
    // rows-row0 shows row 3 now; row 4 is rows-row1.
    expect(ui5RowOf({ handle: "gridTable", row: 4 })).toEqual({ id: "app::Obj--ItemsFacet::gridTable-rows-row1", table: "app::Obj--ItemsFacet::gridTable" });
    expect(ui5RowOf({ handle: "gridTable", row: 4, col: "Amount" })).toEqual({ id: "app::Obj--ItemsFacet::gridTable-rows-row1", table: "app::Obj--ItemsFacet::gridTable" });
    // The view says which row each place shows; the answer of an action on it says so too.
    const view = ui5Look({ compact: true });
    expect(view).toContain("Row #row0 row 3: [ ] Node 3 | 4.00 EUR");
    expect(ui5Control({ handle: "rows-row0", op: "click" }).note).toContain("Row #row0 (row 3: Node 3 | 4.00 EUR)");
    (table.setFirstVisibleRow as (n: number) => void)(0);
    expect(ui5Look({ compact: true })).toContain("Row #row0 row: [ ] Node 0 | 1.00 EUR");
  });

  test("the answer of a press on a row of a responsive table names that row", () => {
    const { controls } = materialDocuments();
    installPage(controls);
    expect(ui5Control({ handle: "__clone1", op: "click" }).note).toContain("(row 1: 4900000002 | 2026 | Supplier 1)");
  });

  test("a password cell in the row is *** in the answer, never its value", () => {
    const items: FakeControl[] = [];
    const table = new FakeControl({ type: "sap.m.Table", id: "app::Users--table", isA: ["sap.m.Table", "sap.m.ListBase"], methods: { getItems: () => items } });
    const pw = new FakeControl({ type: "sap.m.Input", id: "app::Users--pw-__clone0", isA: ["sap.m.Input", "sap.m.InputBase"], props: { type: "Password", value: "s3cret" }, methods: { getValue: () => "s3cret" } });
    const cells = [textCell("__user0", "alice"), pw];
    const item = new FakeControl({ type: "sap.m.ColumnListItem", id: "app::Users--table-__clone0", isA: ["sap.m.ListItemBase", "sap.m.ColumnListItem"], parent: table, methods: { getCells: () => cells, getType: () => "Navigation" } });
    pw.spec.parent = item;
    items.push(item);
    installPage([table, item, pw]);
    const note = String(ui5Control({ handle: "Users--table-__clone0", op: "click" }).note);
    expect(note).toContain("(row 0: alice | ***)");
    expect(note).not.toContain("s3cret");
  });

  // PR #352 review: a cell cut at 40 characters let the start of a masked value out (the masker hides a learned value
  // only where it stands whole). A long cell is left out of the row's tag; the others name the row. Synthetic values.
  test("a cell longer than 40 characters is left out of the row in the answer, not cut", () => {
    const items: FakeControl[] = [];
    const table = new FakeControl({ type: "sap.m.Table", id: "app::Customers--table", isA: ["sap.m.Table", "sap.m.ListBase"], methods: { getItems: () => items } });
    const cells = [textCell("__id0", "100042"), textCell("__name0", "Becker Berlin Distribution Center Ltd, Berlin-Mitte"), textCell("__city0", "Berlin")];
    items.push(new FakeControl({ type: "sap.m.ColumnListItem", id: "app::Customers--table-__clone0", isA: ["sap.m.ListItemBase", "sap.m.ColumnListItem"], parent: table, methods: { getCells: () => cells, getType: () => "Navigation" } }));
    installPage([table, ...items]);
    const note = String(ui5Control({ handle: "Customers--table-__clone0", op: "click" }).note);
    expect(note).toContain("(row 0: 100042 | Berlin)");
    expect(note).not.toContain("Becker");
  });

  test("a click on a table as a whole is refused with the row to name: it would open whatever row is in its middle", () => {
    const { controls } = materialDocuments();
    installPage(controls);
    const r = ui5Control({ handle: "responsiveTable", op: "click" });
    expect(r.status).toBe("NOTFIT");
    expect(r.note).toContain('is a table: a click on it lands on whichever row is in its middle, and nothing was done. Name the row: {"do":"press","id":"responsiveTable","row":0}');
  });

  test("through the driver: click with row and col acts on that row, not on the table", async () => {
    const w = world(materialDocuments().controls);
    const said = await w.driver.act(normalizeAction({ do: "click", id: "responsiveTable", row: 0, col: "Material Document" }));
    expect(w.clicked).toEqual(["app::List--responsiveTable-__clone0"]);
    expect(said).toContain("(row 0: 4900000001 | 2026 | Supplier 0)");
    // Judged as the same row: the action the guard sees is the row's press.
    const judged = await w.driver.assess(normalizeAction({ do: "click", id: "responsiveTable", row: 0, col: "Supplier" }));
    expect(judged.resolved).toBe("app::List--responsiveTable");
    expect(w.ran).toContainEqual({ fn: "ui5Control", arg: expect.objectContaining({ handle: "app::List--supplierLink-__clone10", op: "facts" }) });
  });
});

/** A value help dialog with a grid table whose rows select by a click on the row: no row selector is drawn. */
function valueHelp(selector: "none" | "hidden") {
  const dialog = new FakeControl({ type: "sap.m.Dialog", id: "valueHelpDialog", isA: ["sap.m.Dialog"] });
  const dlgEl = new Box("valueHelpDialog");
  dialog.dom = dlgEl;
  const rows: FakeControl[] = [];
  const cols = ["Plant", "Name"].map((t) => ({ getVisible: () => true, getLabel: () => ({ getText: () => t }) }));
  const table = new FakeControl({
    type: "sap.ui.table.Table",
    id: "valueHelpDialog-table-ui5table",
    isA: ["sap.ui.table.Table"],
    parent: dialog,
    methods: { getRows: () => rows, getColumns: () => cols, getSelectionMode: () => "Single", getSelectionBehavior: () => "RowOnly", isIndexSelected: () => false },
  });
  const extra: FakeEl[] = [];
  for (const [i, plant] of ["1010", "1710"].entries()) {
    const cells = [plant, `Plant ${i}`].map((t, k) => {
      const el = new Box(`ui5table-rows-row${i}-col${k}`, "td");
      el.innerText = t;
      return { el, c: { getDomRef: () => el, getText: () => t } };
    });
    // The row's own element spans all columns, most of them scrolled out of the table: its middle is outside it.
    const rowEl = new Box(`valueHelpDialog-table-ui5table-rows-row${i}`, "tr", cells.map((x) => x.el));
    rowEl.rect = { width: 3000, height: 20, top: 100, left: -200, bottom: 120, right: 2800 };
    dlgEl.add(rowEl);
    const row = new FakeControl({ type: "sap.ui.table.Row", id: `valueHelpDialog-table-ui5table-rows-row${i}`, isA: ["sap.ui.table.Row"], parent: table, methods: { getIndex: () => i, getBindingContext: () => ({}), getCells: () => cells.map((x) => x.c) } });
    row.dom = rowEl;
    rowEl.setAttribute("data-sap-ui", row.getId());
    rows.push(row);
    if (selector === "hidden") {
      const sel = new Box(`valueHelpDialog-table-ui5table-rowsel${i}`);
      sel.rect = { width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 };
      extra.push(sel);
    }
  }
  return { controls: [dialog, table, ...rows], dialog, extra };
}

describe("F7: select and dblclick on a row of a value help's grid table", () => {
  for (const selector of ["none", "hidden"] as const)
    test(`act on a cell of the row, not on the row's whole element (row selector ${selector})`, () => {
      const { controls, extra } = valueHelp(selector);
      installPage(controls);
      const doc = (globalThis as unknown as { document: { getElementById: (id: string) => unknown } }).document;
      const base = doc.getElementById;
      doc.getElementById = (id: string) => extra.find((e) => e.id === id) ?? base(id);
      for (const op of ["select", "dblclick"] as const) {
        const r = ui5Control({ handle: "ui5table-rows-row1", op });
        expect([op, r.status]).toEqual([op, "TARGET"]);
        const row = controls.find((c) => c.getId().endsWith("rows-row1")) as FakeControl;
        const cell = (row.dom as Box).kids[0] as FakeEl;
        expect([op, cell.hasAttribute("data-sap-mcp-target"), row.dom?.hasAttribute("data-sap-mcp-target")]).toEqual([op, true, false]);
        cell.removeAttribute("data-sap-mcp-target");
      }
    });

  test("ui5InTopPopup: inside the popup on top, not inside a popup below it, nothing when none is open", () => {
    const below = new Box("dlg1");
    const top = new Box("dlg2");
    const inBelow = new Box("x1");
    const inTop = new Box("x2");
    below.add(inBelow);
    top.add(inTop);
    const open: { getDomRef: () => FakeEl }[] = [];
    const g = globalThis as Record<string, unknown>;
    installPage([]);
    (g.sap as { ui: { require: unknown } }).ui.require = (n: string) => (n === "sap/m/InstanceManager" ? { getOpenDialogs: () => open, getOpenPopovers: () => [] } : undefined);
    g.getComputedStyle = (e: FakeEl) => ({ zIndex: e === top ? "70" : "60" });
    expect(ui5InTopPopup(inTop as unknown as Element)).toBe(false);
    open.push({ getDomRef: () => top }, { getDomRef: () => below });
    expect(ui5InTopPopup(inTop as unknown as Element)).toBe(true);
    expect(ui5InTopPopup(inBelow as unknown as Element)).toBe(false);
  });

  test('through the driver: a click inside the value help that does not land is not said to be covered by "a popup"', async () => {
    const { controls, dialog } = valueHelp("none");
    const w = world(controls, { timeout: true, popups: [dialog] });
    const err = await w.driver.act(normalizeAction({ do: "dblclick", id: "ui5table-rows-row1" })).catch((e: Error) => e.message);
    expect(err).toContain("it is in the popup on top, but hidden or not ready");
    expect(err).not.toContain("a popup covers it");
    // A control outside the popup on top is covered by it.
    const page = new FakeControl({ type: "sap.m.Button", id: "app--btnGo", isA: ["sap.m.Button"], props: { text: "Go", enabled: true }, handlers: { press: ["onGo"] } });
    const w2 = world([...controls, page], { timeout: true, popups: [dialog] });
    expect(await w2.driver.act(normalizeAction({ do: "press", id: "btnGo" })).catch((e: Error) => e.message)).toContain("a popup covers it: Dialog is open; answer or close it first");
  });
});

// ---- From the bench of 2026-12-06: select with a table's id and "row" acts on that row (FIN-04: "a popup may be open"
// with none open).

describe("fiori: a table's id with a row is that row, judged and acted on (FIN-04)", () => {
  const TABLE = "fin.ap.lineitems.display.TableItems";
  const ROW = `${TABLE}-rows-row0`;
  const row = (name: string, arg: unknown) => {
    const a = arg as { handle?: string; op?: string; row?: number } | undefined;
    if (name === "ui5RowOf") return a?.handle === TABLE ? { id: ROW } : null;
    if (name === "ui5Control" && a?.op === "facts" && a.handle === ROW)
      return { status: "FACTS", note: "", facts: { type: "sap.ui.table.Row", id: ROW, text: "17300001", handlers: ["onPostSelected"] } };
    if (name === "ui5Control" && a?.op === "facts" && a.handle === TABLE) return { status: "FACTS", note: "", facts: { type: "sap.ui.table.AnalyticalTable", id: TABLE, text: "" } };
    if (name === "ui5Control" && a?.op === "select") return { status: "DONE", note: `sap.ui.table.Row #${a.handle} selected` };
    if (name === "ui5Control" && a?.op === "facts") return { status: "FACTS", note: "" };
    return undefined;
  };
  test("select row 0 of the table selects its first row, not the table", async () => {
    const { d, ran } = driver(row);
    expect(await d.act(normalizeAction({ do: "select", id: TABLE, row: 0 }))).toStartWith(`select sap.ui.table.Row #${ROW} selected`);
    expect(ran.filter((r) => r.fn === "ui5Control").map((r) => (r.arg as { handle: string }).handle)).toEqual([ROW]);
  });
  test("a select on the table that cannot be clicked says no popup is open and how to name a row", async () => {
    const { d } = driver((name, arg) => {
      if (name === "ui5Control" && (arg as { op?: string }).op === "select") return { status: "TARGET", note: `AnalyticalTable #${TABLE}` };
      if (name === "ui5PopupOpen") return false;
      return undefined;
    });
    await expect(d.act(normalizeAction({ do: "select", id: TABLE }))).rejects.toThrow(`no popup is open; name a row: {"do":"select","id":"${TABLE}","row":0}`);
    const covered = driver((name, arg) => {
      if (name === "ui5Control" && (arg as { op?: string }).op === "click") return { status: "TARGET", note: "Button #b" };
      if (name === "ui5PopupOpen") return true;
      return undefined;
    });
    await expect(covered.d.act(normalizeAction({ do: "press", id: "b" }))).rejects.toThrow("a popup covers it; answer or close the popup first");
  });
});

describe("fiori: a row is judged with what its table listens to (an item's press fires the list's itemPress)", () => {
  afterEach(removePage);
  const off = policyFromEnv({ SAP_WRITE: "off" });
  /** A sap.m.Table that approves the item pressed, and its rows, which listen to nothing of their own. */
  function mTable() {
    const table = new FakeControl({ type: "sap.m.Table", id: "app--itemsTable", isA: ["sap.m.ListBase"], handlers: { itemPress: ["onApproveItem"] } });
    const rows = [0, 1].map((i) => new FakeControl({ type: "sap.m.ColumnListItem", id: `app--itemsTable-${i}`, isA: ["sap.m.ListItemBase"], parent: table, aggregation: "items", props: { type: "Active" } }));
    table.getItems = () => rows;
    return [table, ...rows];
  }
  /** A sap.ui.table.AnalyticalTable that posts the rows selected; its rows listen to nothing of their own. */
  function uiTable(handlers: Record<string, string[]>, rowAction?: string) {
    const table = new FakeControl({ type: "sap.ui.table.AnalyticalTable", id: "fin--TableItems", isA: ["sap.ui.table.Table"], handlers });
    const row = new FakeControl({ type: "sap.ui.table.Row", id: "fin--TableItems-rows-row0", parent: table, aggregation: "rows" });
    if (rowAction) {
      // The row's Navigation item: the one a click on the row presses (main's rule since #98).
      const item = new FakeControl({ type: "sap.ui.table.RowActionItem", id: "fin--TableItems-ra", handlers: { press: [rowAction] } });
      Object.assign(item, { getType: () => "Navigation" });
      table.getRowActionTemplate = () => ({ getItems: () => [item] });
    }
    table.getRows = () => [row];
    table.getFirstVisibleRow = () => 0;
    row.getBindingContext = () => ({});
    return [table, row];
  }
  const factsOf = (handle: string) => ui5Control({ handle, op: "facts" }).facts;

  test("an item of a sap.m.Table whose itemPress approves: commit, refused with writes off", () => {
    installPage(mTable());
    const press = normalizeAction({ do: "press", id: "app--itemsTable-0" });
    const a = assessAction(press, factsOf("app--itemsTable-0"));
    expect([a.risk, decide(off, press, a).run]).toEqual(["commit", false]);
  });
  test("a row of a sap.ui.table.Table whose cellClick, rowSelectionChange or row action posts: commit", () => {
    for (const [handlers, action] of [[{ cellClick: ["onPostItem"] }], [{ rowSelectionChange: ["onPostSelected"] }], [{}, "onReleaseItem"]] as [Record<string, string[]>, string?][]) {
      installPage(uiTable(handlers, action));
      const a = assessAction(normalizeAction({ do: "select", id: "fin--TableItems-rows-row0" }), factsOf("fin--TableItems-rows-row0"));
      expect([handlers, action, a.risk]).toEqual([handlers, action, "commit"]);
    }
  });
  test("a table that only opens or selects its rows: a press on a row still navigates", () => {
    installPage(uiTable({ cellClick: ["onCellClick"], rowSelectionChange: ["onRowSelectionChange"] }, "onNavigate"));
    expect(assessAction(normalizeAction({ do: "press", id: "fin--TableItems-rows-row0" }), factsOf("fin--TableItems-rows-row0")).risk).toBe("navigate");
    installPage(mTable().map((c) => (c.isA("sap.m.Table") ? Object.assign(c, { mEventRegistry: { itemPress: [{ fFunction: { name: "onItemPress" } }] } }) : c)));
    expect(assessAction(normalizeAction({ do: "press", id: "app--itemsTable-1" }), factsOf("app--itemsTable-1")).risk).toBe("navigate");
  });
  test("press with the table's id and row 0: judged as the row, with the table's itemPress, and refused with writes off", async () => {
    installPage(mTable());
    // The tab runs the in-page functions on the fake page; the click never comes (the guard refuses first).
    const { d } = driver((name, arg) => (name === "ui5RowOf" || name === "ui5Control" ? (name === "ui5RowOf" ? ui5RowOfReal(arg as { handle: string; row: number }) : ui5Control(arg as never)) : undefined));
    const press = normalizeAction({ do: "press", id: "app--itemsTable", row: 0 });
    const a = await d.assess(press);
    expect([a.risk, decide(off, press, a).run]).toEqual(["commit", false]);
  });
});

// ---- F14: answers of a row and a column that were untrue (M5 field tests)

describe("F14: the row and the column of a table, said as they are", () => {
  /** A grid table that draws `drawn` rows, of which `data` hold data (its binding has `data` rows). */
  function sparseGrid(drawn: number, data: number) {
    const columns = [{ getVisible: () => true, getLabel: () => ({ getText: () => "Item" }) }];
    const rows: FakeControl[] = Array.from(
      { length: drawn },
      (_, i) => new FakeControl({ type: "sap.ui.table.Row", id: `gr::Obj--ItemsFacet::gridTable-rows-row${i}`, isA: ["sap.ui.table.Row"], methods: { getIndex: () => i, getBindingContext: () => (i < data ? {} : null), getCells: () => [{ getDomRef: () => new FakeEl(`c${i}`), getText: () => (i < data ? `Item ${i + 1}` : "") }] } as never }),
    );
    const table = new FakeControl({
      type: "sap.ui.table.Table",
      id: "gr::Obj--ItemsFacet::gridTable",
      isA: ["sap.ui.table.Table"],
      methods: { getRows: () => rows, getColumns: () => columns, getFirstVisibleRow: () => 0, getBinding: ((k: string) => (k === "rows" ? { getLength: () => data } : undefined)) as never },
    });
    return [table, ...rows];
  }

  test("a row past the data: the table's rows are said, not that the row is off screen (fs-create-gr, a table of 1 row)", () => {
    installPage(sparseGrid(10, 1));
    expect(ui5RowOf({ handle: "gridTable", row: 2 })).toEqual({ why: "row 2 of gridTable: the table has 1 row (row 0)" });
    installPage(sparseGrid(10, 4));
    expect(ui5RowOf({ handle: "gridTable", row: 7 })).toEqual({ why: "row 7 of gridTable: the table has 4 rows (rows 0 to 3)" });
    installPage(sparseGrid(10, 0));
    expect(ui5RowOf({ handle: "gridTable", row: 0 })).toEqual({ why: "row 0 of gridTable: the table has no rows" });
    // A row of the data that is not drawn: still the scroll to it, with the rows that hold data on screen.
    installPage(sparseGrid(5, 5).map((c) => (c.isA("sap.ui.table.Table") ? Object.assign(c, { getBinding: (k: string) => (k === "rows" ? { getLength: () => 40 } : undefined) }) : c)));
    expect(ui5RowOf({ handle: "gridTable", row: 30 })).toEqual({ why: 'row 30 of gridTable is not on screen (rows 0 to 4 are): scroll to it first ({"do":"scroll","id":"gridTable","to":30})' });
  });

  /** A Fiori elements V4 responsive table: its columns' headers are no controls with getText (an mdc column's label). */
  function v4Table(header: "label" | "dom" | "none") {
    const titles = ["Item", "Material", "Quantity"];
    const columns = titles.map((t, i) => ({
      getId: () => `po::Obj--ItemsFacet::Table-innerColumn${i}`,
      getVisible: () => true,
      getHeader: () => (header === "label" ? { getLabel: () => ({ getText: () => t }) } : header === "dom" ? { getDomRef: () => Object.assign(new FakeEl(`h${i}`), { innerText: `${t}\n` }) } : {}),
    }));
    const items: FakeControl[] = [];
    const table = new FakeControl({ type: "sap.m.Table", id: "po::Obj--ItemsFacet::Table-innerTable", isA: ["sap.m.Table"], methods: { getColumns: () => columns, getItems: () => items } });
    for (let r = 0; r < 2; r++) {
      const cells = titles.map((t, c) => ({ getId: () => `cell-${r}-${c}`, getDomRef: () => new FakeEl(`cell-${r}-${c}`), getText: () => `${t} ${r}` }));
      items.push(new FakeControl({ type: "sap.m.ColumnListItem", id: `po::Obj--ItemsFacet::Table-innerTable-row${r}`, isA: ["sap.m.ColumnListItem", "sap.m.ListItemBase"], parent: table, methods: { getCells: () => cells, getType: () => "Navigation" } as never }));
    }
    return [table, ...items];
  }

  test("a column's title from its header's label, else from what the header shows (MD-01, P2P-06: 'its columns are: ' with none)", () => {
    for (const how of ["label", "dom"] as const) {
      installPage(v4Table(how));
      expect([how, ui5RowOf({ handle: "innerTable", row: 1, col: "Material" })]).toEqual([how, { id: "po::Obj--ItemsFacet::Table-innerTable-row1", table: "po::Obj--ItemsFacet::Table-innerTable" }]);
      expect([how, ui5RowOf({ handle: "innerTable", row: 0, col: "Plant" })]).toEqual([how, { why: 'innerTable has no column "Plant"; its columns are: Item | Material | Quantity' }]);
      // The view names them the same way.
      expect([how, ui5Look({ compact: true }).includes("columns: Item | Material | Quantity")]).toEqual([how, true]);
    }
  });

  test("no column has a title: the action goes to the row", () => {
    installPage(v4Table("none"));
    expect(ui5RowOf({ handle: "innerTable", row: 1, col: "Item" })).toEqual({ id: "po::Obj--ItemsFacet::Table-innerTable-row1", table: "po::Obj--ItemsFacet::Table-innerTable" });
  });
});
