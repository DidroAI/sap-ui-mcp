/**
 * Rows of a Fiori table read: a grid table's by range (scrolled to and back), a growing list's loaded page by page, a
 * responsive table's cells, rows bound to a named model, a cell that is an icon, columns the table hides, and the
 * order of the rows. Synthetic controls (test/helpers/fiori-fixtures.ts), some in the contract's fake Fiori tab, which
 * runs the in-page functions.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { openFiori } from "../../contract/methods/fiori.js";
import { ORDER_EN } from "../../contract/scenario.js";
import { FakeControl, FakeEl, installPage, namedModelTreeTable, removePage } from "../../helpers/fiori-fixtures.js";
import { withTexts } from "../../helpers/shown-text.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

afterEach(removePage);

const off = policyFromEnv({ SAP_WRITE: "off" });
const ID = "fin.ar.lineitems.display.TableItems";

// ---- Rows of a grid table (sap.ui.table, which draws only the rows on screen) read by range, as on the other
// surfaces (bench 2026-12-07, REP-06 r1: "(31 rows, 13 loaded; rows 0-30 here)" over 12 rows and the total row,
// then 2 scroll reads). The total row of an analytical table is not counted in the range; a range past the
// drawn rows is scrolled to, read, and the table scrolled back. A scroll to a row number shows that row first.
// Synthetic controls (test/helpers/fiori-fixtures.ts) in the contract's fake Fiori tab, which runs the in-page functions.

/** An analytical table of `n` data rows and a total row (index n), drawing `shown` data rows from firstVisibleRow. */
function analytical(n: number, shown: number) {
  let first = 0;
  const columns = ["Journal Entry", "Amount"].map((t) => ({ getVisible: () => true, getLabel: () => ({ getText: () => t }) }));
  const cell = (id: string, text: string) => ({ getDomRef: () => new FakeEl(id), getText: () => text });
  const rowsAt = (): FakeControl[] => {
    const out: FakeControl[] = [];
    for (let i = 0; i < shown && first + i < n; i++) {
      const k = first + i;
      out.push(new FakeControl({ type: "sap.ui.table.Row", id: `${ID}-rows-row${i}`, methods: { getIndex: () => k, getBindingContext: () => ({}), getCells: () => [cell(`c${k}a`, `94000${String(k).padStart(5, "0")}`), cell(`c${k}b`, `${k + 1}.00 USD`)] } }));
    }
    out.push(new FakeControl({ type: "sap.ui.table.Row", id: `${ID}-rows-row${shown}`, methods: { getIndex: () => n, getBindingContext: () => ({}), getCells: () => [cell("tA", ""), cell("tB", "999.00 USD")] } }));
    return out;
  };
  const table = new FakeControl({
    type: "sap.ui.table.AnalyticalTable",
    id: `application-x-display-component---${ID}`,
    isA: ["sap.ui.table.Table", "sap.ui.table.AnalyticalTable"],
    methods: {
      getColumns: () => columns,
      getRows: () => rowsAt(),
      getFirstVisibleRow: () => first,
      setFirstVisibleRow: ((v: number) => {
        first = Math.max(0, Math.min(v, n - shown));
      }) as never,
      getBinding: ((k: string) => (k === "rows" ? { getLength: () => n + 1 } : undefined)) as never,
    },
  });
  return { table, first: () => first };
}

/** A plain grid table of `n` rows whose last one is fixed at the bottom (fixedBottomRowCount 1), drawing `shown` others. */
function fixedBottom(n: number, shown: number) {
  let first = 0;
  const columns = ["Item"].map((t) => ({ getVisible: () => true, getLabel: () => ({ getText: () => t }) }));
  const cell = (id: string, text: string) => ({ getDomRef: () => new FakeEl(id), getText: () => text });
  const row = (slot: number, k: number) =>
    new FakeControl({ type: "sap.ui.table.Row", id: `${ID}-rows-row${slot}`, methods: { getIndex: () => k, getBindingContext: () => ({}), getCells: () => [cell(`c${k}`, `item ${k}`)] } });
  const table = new FakeControl({
    type: "sap.ui.table.Table",
    id: `application-x-display-component---${ID}`,
    isA: ["sap.ui.table.Table"],
    methods: {
      getColumns: () => columns,
      getRows: () => [...Array.from({ length: Math.min(shown, n - 1 - first) }, (_, i) => row(i, first + i)), row(shown, n - 1)],
      getFirstVisibleRow: () => first,
      setFirstVisibleRow: ((v: number) => {
        first = Math.max(0, Math.min(v, n - 1 - shown));
      }) as never,
      getFixedBottomRowCount: () => 1,
      getBinding: ((k: string) => (k === "rows" ? { getLength: () => n } : undefined)) as never,
    },
  });
  return { table, first: () => first };
}

async function open(n = 30, shown = 12) {
  const o = await openFiori(ORDER_EN, "display");
  const g = analytical(n, shown);
  o.world.controls = [g.table];
  o.world.draw = () => {};
  return { o, g };
}

describe("a grid table's rows by range", () => {
  test("the rows on screen: the total row is said as such and not counted in the range", async () => {
    const { o } = await open();
    const out = await o.driver.look({ compact: true, id: ID, rows: { from: 0, to: 5 } });
    const lines = out.split("\n");
    expect(lines.find((l) => l.startsWith("AnalyticalTable"))).toContain("(30 rows and a total row, 12 drawn; rows 0-5 here)");
    expect(lines.filter((l) => /^ {2}row \d+[: ]/.test(l)).length).toBe(6);
    expect(lines.some((l) => /^ {2}total #.*999\.00 USD/.test(l))).toBe(true);
    expect(out).not.toContain("row 30");
    expect(out).not.toContain("NOTE");
  });

  test("rows past the drawn ones are scrolled to and read, every one once, and the table goes back", async () => {
    const { o, g } = await open();
    const out = await o.driver.look({ compact: true, id: ID, rows: { from: 0, to: 29 } });
    const rows = out.split("\n").filter((l) => /^ {2}row \d+[: ]/.test(l));
    expect(rows.map((l) => Number(/row (\d+)/.exec(l)?.[1]))).toEqual(Array.from({ length: 30 }, (_, i) => i));
    // Rows on screen keep their ids; rows read after a scroll have none (their slot holds another row now).
    expect(out).toContain(`row 11 #${ID}-rows-row11: `);
    expect(out).toContain("  row 29: 9400000029 | 30.00 USD");
    expect(out).toContain("; rows 0-29 here)");
    expect(out).toContain(`NOTE rows without an id are not on screen: scroll to one first ({"do":"scroll","id":"${ID}","to":n}), then act on it as {"id":"${ID}","row":n}.`);
    expect(out.split("\n").filter((l) => l.startsWith("  total #")).length).toBe(1);
    expect(g.first()).toBe(0);
    // What the NOTE says works: scroll to row 20, then a select of row 20 is resolved to the slot that draws it.
    Object.defineProperty(o.world, "controls", { get: () => [g.table, ...((g.table as unknown as { getRows: () => FakeControl[] }).getRows())], configurable: true });
    const scroll = normalizeAction({ do: "scroll", id: ID, to: 20 });
    expect(decide(off, scroll, await o.driver.assess(scroll)).run).toBe(true);
    await o.driver.act(scroll);
    const select = normalizeAction({ do: "select", id: ID, row: 20 });
    const judged = await o.driver.assess(select);
    expect(judged.reason).toContain("row");
    expect(g.first()).toBe(18);
  });

  test("a plain grid table's row fixed at the bottom is a row of its data, not a total: counted and read", async () => {
    const o = await openFiori(ORDER_EN, "display");
    o.world.controls = [fixedBottom(30, 12).table];
    o.world.draw = () => {};
    const top = await o.driver.look({ compact: true, id: ID, rows: { from: 0, to: 5 } });
    expect(top).toContain("(30 rows, ");
    expect(top).not.toContain("total");
    expect(top).toContain("  row 29 (fixed at the bottom) #");
    const all = await o.driver.look({ compact: true, id: ID, rows: { from: 0, to: 40 } });
    expect(all.split("\n").filter((l) => /^ {2}row \d+[: ]/.test(l)).map((l) => Number(/row (\d+)/.exec(l)?.[1]))).toEqual(Array.from({ length: 30 }, (_, i) => i));
    expect(all).not.toContain("could not be read");
  });

  test("a range past the end reads to the last row; more than 120 rows say how to read on", async () => {
    const { o } = await open(200, 15);
    const out = await o.driver.look({ compact: true, id: ID, rows: { from: 0, to: 199 } });
    expect(out.split("\n").filter((l) => /^ {2}row \d+[: ]/.test(l)).length).toBe(120);
    expect(out).toContain(`NOTE 120 rows at most per read: {"id":"${ID}","rows":"120-199"} reads on.`);
    const end = await (await open(30, 12)).o.driver.look({ compact: true, id: ID, rows: { from: 25, to: 60 } });
    expect(end.split("\n").filter((l) => /^ {2}row \d+[: ]/.test(l)).map((l) => Number(/row (\d+)/.exec(l)?.[1]))).toEqual([25, 26, 27, 28, 29]);
  });

  test('a scroll "to" a row number shows that row first, and is a read under SAP_WRITE=off', async () => {
    const { o, g } = await open();
    const action = normalizeAction({ do: "scroll", id: ID, to: 15 });
    expect(decide(off, action, await o.driver.assess(action)).run).toBe(true);
    expect(await o.driver.act(action)).toContain("to row 15: row 15 is the first shown of 31");
    expect(g.first()).toBe(15);
  });

  test("select by row picks the row of that index, not the total row drawn after the others", async () => {
    const { o } = await open();
    const action = normalizeAction({ do: "select", id: ID, row: 12 });
    const e = await o.driver.assess(action).then(
      () => "",
      (x: Error) => x.message,
    );
    expect(e).toContain("row 12 of");
    expect(e).toContain("is not on screen");
  });
});

// ---- A growing list loads 20 rows at a time: a read past them answered "scroll, then read again" (open-ended field
// test of 2026-12-16, SAP-172: fio-so-incomplete, fio-stock-rm14).

/** A growing responsive table of `n` rows that has loaded `loaded`, and loads `page` more when asked (its "More"). */
function growing(n: number, loaded: number, sorters: { sPath: string; bDescending: boolean }[] = [], page = 20, delegate = true, late = 0) {
  let count = loaded;
  const asked: number[] = [];
  // A page that comes `late` ticks after it is asked for (a V4 model: idle does not see the request).
  let due: { at: number; to: number } | null = null;
  let ticks = 0;
  const tick = () => {
    ticks++;
    if (due && ticks >= due.at) {
      count = due.to;
      due = null;
    }
  };
  const col = (key: string, title: string) => ({ getId: () => `app--${key}`, getVisible: () => true, getHeader: () => ({ getText: () => title }), data: (k: string) => (k === "p13nData" ? { columnKey: key } : undefined) });
  const columns = [col("MaterialDocument", "Material Document"), col("PostingDate", "Posting Date")];
  const cache: FakeControl[] = [];
  const table = new FakeControl({
    type: "sap.m.Table",
    id: "app--responsiveTable",
    isA: ["sap.m.Table", "sap.m.ListBase"],
    methods: {
      getColumns: () => columns,
      getItems: () => itemsNow(),
      getGrowing: () => true,
      getBinding: ((k: string) => (k === "items" ? { getLength: () => n, aSorters: sorters } : undefined)) as never,
    },
  });
  if (delegate)
    table._oGrowingDelegate = {
      requestNewPage: () => {
        asked.push(count);
        if (late) due = { at: ticks + late, to: Math.min(n, count + page) };
        else count = Math.min(n, count + page);
      },
    };
  const itemsNow = (): FakeControl[] => {
    for (let i = cache.length; i < count; i++) {
      const cells = [`50000${String(i).padStart(5, "0")}`, `12/${String((i % 28) + 1).padStart(2, "0")}/2026`].map((t, c) => ({ getDomRef: () => new FakeEl(`g${i}-${c}`), getText: () => t }));
      const it = new FakeControl({ type: "sap.m.ColumnListItem", id: `app--responsiveTable-__clone${i}`, isA: ["sap.m.ColumnListItem", "sap.m.ListItemBase"], parent: table, methods: { getCells: () => cells, getType: () => "Navigation" } });
      (it.dom as FakeEl).parentElement = table.dom;
      cache.push(it);
    }
    return cache.slice(0, count);
  };
  return { table, items: itemsNow, asked, tick };
}

async function openGrowing(g: ReturnType<typeof growing>) {
  const o = await openFiori(ORDER_EN, "display");
  Object.defineProperty(o.world, "controls", { get: () => [g.table, ...g.items()], set: () => {}, configurable: true });
  o.world.draw = () => {};
  return o;
}

const rowNumbers = (out: string) => out.split("\n").flatMap((l) => (/^ {2}row (\d+) /.exec(l) ? [Number(/^ {2}row (\d+) /.exec(l)?.[1])] : []));

describe("a growing list: a read past its loaded rows loads them", () => {
  test("rows 0-60 of 74, 20 loaded: the next pages are asked for, then the rows are read, with no note to scroll", async () => {
    const g = growing(74, 20);
    const o = await openGrowing(g);
    const out = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 60 } });
    expect(rowNumbers(out)).toEqual(Array.from({ length: 61 }, (_, i) => i));
    expect(out).not.toContain("to load more");
    expect(g.asked).toEqual([20, 40, 60]);
    expect(out).toContain("(74 rows, 74 loaded; rows 0-60 here)");
  });
  test("a range past the end reads to the last row", async () => {
    const g = growing(24, 20);
    const o = await openGrowing(g);
    const out = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 20, to: 30 } });
    expect(rowNumbers(out)).toEqual([20, 21, 22, 23]);
    expect(out).not.toContain("NOTE");
  });
  test("more than 120 rows: 120 are loaded and read, and the answer says how to read on", async () => {
    const g = growing(300, 20);
    const o = await openGrowing(g);
    const out = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 299 } });
    expect(rowNumbers(out)).toHaveLength(120);
    expect(out).toContain('NOTE 120 rows at most per read: {"id":"responsiveTable","rows":"120-239"} loads and reads on.');
    expect(g.asked.length).toBe(5);
  });
  test("a list that loads 100 at a time: a read of 300 rows answers 120, never more", async () => {
    const g = growing(300, 100, [], 100);
    const o = await openGrowing(g);
    const out = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 299 } });
    expect(rowNumbers(out)).toEqual(Array.from({ length: 120 }, (_, i) => i));
    expect(out).toContain('NOTE 120 rows at most per read: {"id":"responsiveTable","rows":"120-239"} loads and reads on.');
    expect(g.asked).toEqual([100]);
  });
  test("a list that does not say how to load more keeps the note to scroll", async () => {
    const g = growing(74, 20, [], 20, false);
    const o = await openGrowing(g);
    const out = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 60 } });
    expect(out).toContain("NOTE rows 0-60: the page has loaded rows 0-19 of 74; to load more, scroll to the end of the list");
    expect(rowNumbers(out)).toHaveLength(20);
  });
  test("review of #228: a page that comes after idle (a V4 model) is waited for, and read", async () => {
    const g = growing(74, 20, [], 20, true, 3);
    const o = await openGrowing(g);
    (o.driver as unknown as { page: { waitForTimeout: () => Promise<void> } }).page.waitForTimeout = async () => g.tick();
    const out = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 60 } });
    expect(rowNumbers(out)).toEqual(Array.from({ length: 61 }, (_, i) => i));
    expect(out).not.toContain("to load more");
    expect(g.asked).toEqual([20, 40, 60]);
  });
  test("review of #228: a page that never comes: the wait ends, and the note to load more stays", async () => {
    const g = growing(74, 20, [], 20, true, 1000);
    const o = await openGrowing(g);
    let waits = 0;
    (o.driver as unknown as { page: { waitForTimeout: () => Promise<void> } }).page.waitForTimeout = async () => {
      waits++;
      g.tick();
    };
    const out = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 60 } });
    expect(rowNumbers(out)).toHaveLength(20);
    expect(out).toContain("NOTE rows 0-60: the page has loaded rows 0-19 of 74; to load more");
    expect(g.asked).toEqual([20]);
    expect(waits).toBeLessThanOrEqual(20);
  });
  test("a read within the loaded rows asks for nothing", async () => {
    const g = growing(74, 20);
    const o = await openGrowing(g);
    await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 10 } });
    expect(g.asked).toEqual([]);
  });
  test('"grow" is the look\'s own: no action of the agent names it', () => {
    expect(() => normalizeAction({ do: "grow", id: "responsiveTable" })).toThrow();
    const g = growing(74, 20);
    installPage([g.table, ...g.items()]);
    expect(ui5Control({ handle: "responsiveTable", op: "grow" }).status).toBe("DONE");
    expect(g.asked).toEqual([20]);
  });
});

// ---- A responsive table's rows (the live test of 2026-11-23 on S/4 2025, F4/F5): one line per row, rows and columns
// of a table read alone.

/** A responsive table: columns (one hidden), rows of cells with texts. */
function responsive(rowsN = 3) {
  const col = (title: string, visible = true) => ({ getVisible: () => visible, getHeader: () => ({ getText: () => title }) });
  const columns = [col("Sales Order"), col("Hidden", false), col("Net Value"), col("Status")];
  const items: FakeControl[] = [];
  const table = new FakeControl({
    type: "sap.m.Table",
    id: "so::List--LineItem-innerTable",
    isA: ["sap.m.Table"],
    methods: { getColumns: () => columns, getItems: () => items, getBinding: ((n: string) => (n === "items" ? { getLength: () => 7090 } : undefined)) as never },
  });
  for (let i = 0; i < rowsN; i++) {
    const cells = [`${7708 - i}`, "x", `${35 + i}.10 USD`, i ? "Completed" : "Open"].map((t) => ({ getDomRef: () => new FakeEl(`c${i}${t}`), getText: () => t }));
    items.push(new FakeControl({ type: "sap.m.ColumnListItem", id: `so::List--LineItem-innerTableRow-__clone${105 + i}`, isA: ["sap.m.ListItemBase"], parent: table, methods: { getCells: () => cells, getType: () => "Navigation" } }));
  }
  return { table, items };
}

describe("F4/F5: table rows", () => {
  test("a row has one cell per column the header shows: a hidden column's cell is not one (live: 11 cells under 10 titles)", () => {
    const { table, items } = responsive();
    installPage([table, ...items]);
    const view = ui5Look({ compact: true });
    expect(view).toContain("columns: Sales Order | Net Value | Status");
    expect(view).toContain("row: 7708 | 35.10 USD | Open  (press a row to open it; its links: sap_look with the row's id)");
    expect(view).toContain("row: 7707 | 36.10 USD | Completed");
  });
  test("a pop-in's label and text and a row's links have no line of their own; read alone, the row lists its links", () => {
    const { table, items } = responsive(1);
    const row = items[0] as FakeControl;
    const rowEl = row.dom as FakeEl;
    rowEl.closest = ((sel: string) => (sel.includes("sapMListTblRow") ? rowEl : null)) as never;
    const link = new FakeControl({ type: "sap.m.Link", id: "__identifier1-__clone98-__clone105-link", isA: ["sap.m.Link"], props: { text: "7708" } });
    const sub = new FakeEl("sub");
    sub.closest = ((sel: string) => (sel.includes("sapMListTblSubRow") ? sub : null)) as never;
    const popLabel = new FakeControl({ type: "sap.m.Label", id: "__label29-__clone135", isA: ["sap.m.Label"], props: { text: "Document Date" } });
    const popText = new FakeControl({ type: "sap.m.Text", id: "__text126-__clone104-__clone105", props: { text: "11/23/2026" } });
    (link.dom as FakeEl).parentElement = rowEl;
    (popLabel.dom as FakeEl).parentElement = sub;
    (popText.dom as FakeEl).parentElement = sub;
    installPage([table, row, link, popLabel, popText]);
    const view = ui5Look({ compact: true });
    expect(view).not.toContain("__identifier1");
    expect(view).not.toContain("Document Date");
    expect(view).not.toContain('"11/23/2026"');
    // Read alone (its id): the link has a line.
    (globalThis as unknown as { document: { querySelectorAll: unknown } }).document.querySelectorAll = (sel: string) => (sel === "[data-sap-ui]" ? [rowEl, link.dom] : []);
    rowEl.querySelectorAll = (() => [link.dom]) as never;
    expect(ui5Look({ compact: true, id: "LineItem-innerTableRow-__clone105" })).toContain('Link #link "7708"');
  });
  test("a checkbox cell says whether it is ticked, not its input's value \"on\" (P2P-04, 0.8.3 release check)", () => {
    const col = (title: string) => ({ getVisible: () => true, getHeader: () => ({ getText: () => title }) });
    const items: FakeControl[] = [];
    const table = new FakeControl({
      type: "sap.m.Table",
      id: "si::CETablePOItems",
      isA: ["sap.m.Table"],
      methods: { getColumns: () => [col("Item"), col("Subsequent Debit/Credit"), col("Final Invoice"), col("Options")], getItems: () => items },
    });
    /** A cell's DOM with inputs whose value is "on" ticked or not, as in the browser, and the cell's shown text. */
    const dom = (type: string, checked: boolean[], shown: string[] = []) => {
      const inputs = checked.map((c) => Object.assign(new FakeEl("input"), { type, value: "on", checked: c }));
      const d = Object.assign(new FakeEl("div"), { texts: shown });
      d.querySelector = ((sel?: string) => (sel === "input" ? (inputs[0] ?? null) : null)) as never;
      d.querySelectorAll = ((sel?: string) => (sel === "input" ? inputs : [])) as never;
      return d;
    };
    /** A CheckBox cell (getSelected), or a smart field showing one (the input's state only). */
    const box = (selected: boolean | undefined, checked: boolean) =>
      selected === undefined ? { getDomRef: () => dom("checkbox", [checked]) } : { getDomRef: () => dom("checkbox", [checked]), isA: (t: string) => t === "sap.m.CheckBox", getSelected: () => selected };
    const text = (t: string) => ({ getDomRef: () => new FakeEl(`c${t}`), getText: () => t });
    const boxAndText = { getDomRef: () => dom("checkbox", [true], ["Partial delivery"]) };
    const radios = { getDomRef: () => dom("radio", [false, true], ["Gross", "Net"]), getSelectedButton: () => ({ getText: () => "Net" }) };
    const cells = [
      [text("1"), box(false, false), box(false, false), boxAndText],
      [text("2"), box(undefined, false), box(true, true), radios],
    ];
    cells.forEach((c, i) => items.push(new FakeControl({ type: "sap.m.ColumnListItem", id: `si::row-__clone26${4 + i}`, isA: ["sap.m.ListItemBase"], parent: table, methods: { getCells: () => c } })));
    installPage([table, ...items]);
    withTexts();
    const view = ui5Look({ compact: true });
    expect(view).toContain("row: 1 | [ ] | [ ] | [x] Partial delivery");
    expect(view).toContain("row: 2 | [ ] | [x] | Net");
    expect(view).not.toMatch(/row: \d \|.*\bon\b/);
  });
  test("read alone with rows and cols: the rows asked for, the columns by title, one line each (live #41: 16.6 KB, rows ignored)", () => {
    const { table, items } = responsive(30);
    installPage([table, ...items]);
    const out = ui5Look({ compact: true, id: "LineItem-innerTable", rows: { from: 25, to: 27 }, cols: ["Sales Order", "net value"] });
    const lines = out.split("\n");
    expect(lines[1]).toBe("Table #innerTable columns: Sales Order | Net Value (7090 rows, 30 loaded; rows 25-27 here)");
    expect(lines.slice(2)).toEqual(["  row 25 #__clone130: 7683 | 60.10 USD", "  row 26 #__clone131: 7682 | 61.10 USD", "  row 27 #__clone132: 7681 | 62.10 USD"]);
    expect(out.length).toBeLessThan(400);
  });
  test("rows beyond the loaded ones and an unknown column: said first, with how to load more", () => {
    const { table, items } = responsive(30);
    installPage([table, ...items]);
    const out = ui5Look({ compact: true, id: "LineItem-innerTable", rows: { from: 28, to: 40 }, cols: ["Sales Order", "Customer"] });
    const lines = out.split("\n");
    expect(lines[1]).toStartWith('NOTE no column "customer"; the columns are: Sales Order | Net Value | Status.');
    expect(lines[2]).toStartWith("NOTE rows 28-40: the page has loaded rows 0-29 of 7090; to load more, scroll to the end of the list");
    expect(lines.filter((l) => l.startsWith("  row "))).toHaveLength(2);
  });
});

// ---- A grid table (sap.ui.table.TreeTable) bound to a model with a name: its rows answer getBindingContext("h") only, so
// a row named by the table's id and its number was "not on screen" and the look said "0 drawn" (GitHub #137: a
// TreeTable's row could be selected only by the row's own id). Synthetic controls (test/helpers/fiori-fixtures.ts) in the
// contract's fake Fiori tab, which runs the in-page functions.

describe("rows bound to a named model", () => {
  const ID = "application-x-display-component---tree";

  async function open(via: "getBindingContext" | "getRowBindingContext" = "getBindingContext") {
    const o = await openFiori(ORDER_EN, "display");
    const t = namedModelTreeTable(ID, 8, 5, via);
    Object.defineProperty(o.world, "controls", { get: () => [t.table, ...t.rows], configurable: true });
    o.world.draw = () => {};
    return { o, t };
  }

  describe("a TreeTable bound to a named model", () => {
    test("the look reads its rows", async () => {
      const { o } = await open();
      const out = await o.driver.look({ compact: true, id: ID, rows: { from: 0, to: 4 } });
      expect(out).toContain("5 drawn");
      expect(out).toContain("  row 1 #row1: Node 1 | 2.00 EUR");
    });

    test("select, press and grid by the table's id and a row number find that row", async () => {
      const { o } = await open();
      for (const raw of [
        { do: "select", id: ID, row: 2 },
        { do: "press", id: ID, row: 2 },
        { do: "grid", id: ID, row: 2, how: "select" },
      ]) {
        const action = normalizeAction(raw);
        const a = await o.driver.assess(action).catch((e: Error) => ({ risk: "error", reason: e.message }));
        expect([raw.do, a.reason]).not.toEqual([raw.do, expect.stringContaining("not on screen")]);
        expect(a.risk).not.toBe("error");
        if (raw.do !== "press") expect(decide(off, action, a as never).run).toBe(true);
      }
    });

    test("a row past the drawn ones is still said to be off screen, with the way to reach it", async () => {
      const { o } = await open();
      const e = await o.driver.assess(normalizeAction({ do: "select", id: ID, row: 7 })).then(
        () => "",
        (x: Error) => x.message,
      );
      expect(e).toContain(`row 7 of`);
      expect(e).toContain("is not on screen");
    });

    test("UI5's own Row.getRowBindingContext() is read first: rows and a row by number", async () => {
      const { o } = await open("getRowBindingContext");
      expect(await o.driver.look({ compact: true, id: ID, rows: { from: 0, to: 4 } })).toContain("  row 1 #row1: Node 1 | 2.00 EUR");
      const a = await o.driver.assess(normalizeAction({ do: "select", id: ID, row: 3 }));
      expect(a.reason).not.toContain("not on screen");
    });
  });

  test("a list (sap.m) bound to a named model: its rows are remembered by the object they show", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const list = new FakeControl({ type: "sap.m.Table", id: "application-x-display-component---lines", isA: ["sap.m.ListBase"], methods: { getBindingInfo: ((k: string) => (k === "items" ? { model: "h", path: "/lines" } : undefined)) as never } });
    const items = [0, 1].map(
      (k) =>
        new FakeControl({
          type: "sap.m.ColumnListItem",
          id: `application-x-display-component---lines-row-${k}`,
          isA: ["sap.m.ListItemBase"],
          parent: list,
          methods: { getBindingContext: ((m?: string) => (m === "h" ? { getPath: () => `/lines(${k})` } : undefined)) as never, getCells: () => [] },
        }),
    );
    (list as unknown as { getItems: () => FakeControl[] }).getItems = () => items;
    o.world.controls = [list, ...items];
    o.world.draw = () => {};
    await o.driver.look({ compact: true });
    const rows = (globalThis as unknown as { __sapMcpRows?: Record<string, [string, string]> }).__sapMcpRows ?? {};
    expect(rows["application-x-display-component---lines-row-1"]).toEqual(["application-x-display-component---lines", "/lines(1)"]);
  });
});

// ---- A table cell that shows only an icon (gate 2026-12-07 P5): Manage Customer Line Items' "Due Net (Symbol)" is an
// icon whose tooltip is "Overdue", "Clearing Status" one whose tooltip is "Open". The compact row showed those
// cells blank, so an agent could not tell which items were overdue. The row now says what the icon says. Synthetic
// controls (test/helpers/fiori-fixtures.ts) in the contract's fake Fiori tab.

describe("Fiori: a cell that shows only an icon", () => {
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

// ---- "cols" naming a column the smart table hides was dropped with no word (open-ended field test of 2026-12-16,
// SAP-173: fio-payment-blocks).

const SMART = "app--fin.ap.lineitems.display.SmartTableItems";
const INNER = "app--fin.ap.lineitems.display.TableItems";

/** A smart table around an analytical table of `n` rows drawing `shown` from firstVisibleRow; one column hidden. */
function smartGrid(n = 3, shown = 3, sorters: { sPath: string; bDescending: boolean }[] = []) {
  let first = 0;
  const col = (key: string, title: string, visible = true) => ({
    getId: () => `${SMART}-${key}`,
    getVisible: () => visible,
    getLabel: () => ({ getText: () => title }),
    getSortProperty: () => key,
    data: (k: string) => (k === "p13nData" ? { columnKey: key, leadingProperty: key } : undefined),
  });
  const columns = [col("Supplier", "Supplier"), col("AccountingDocument", "Journal Entry"), col("PaymentBlockingReason", "Item Payment Block", false), col("AmountInCompanyCodeCurrency", "Amount (CoCode Crcy)")];
  // The live app keeps the table's settings in the page's view (variant management), which the user saves.
  const smart = new FakeControl({ type: "sap.ui.comp.smarttable.SmartTable", id: SMART, isA: ["sap.ui.comp.smarttable.SmartTable"], methods: { getTable: () => table, getUseVariantManagement: () => true, getPersistencyKey: () => "lineitems" } as never });
  const settings = new FakeControl({ type: "sap.m.OverflowToolbarButton", id: `${SMART}-btnPersonalisation`, isA: ["sap.m.Button"], props: { text: "Settings" }, parent: smart });
  const cell = (id: string, text: string) => ({ getDomRef: () => new FakeEl(id), getText: () => text });
  const rowsAt = (): FakeControl[] =>
    Array.from({ length: Math.min(shown, n - first) }, (_, i) => {
      const k = first + i;
      return new FakeControl({ type: "sap.ui.table.Row", id: `${INNER}-rows-row${i}`, methods: { getIndex: () => k, getBindingContext: () => ({}), getCells: () => [cell(`a${k}`, "17300001"), cell(`b${k}`, `51000001${String(k).padStart(2, "0")}`), cell(`c${k}`, `-${k + 1}.00 USD`)] } });
    });
  const table: FakeControl = new FakeControl({
    type: "sap.ui.table.AnalyticalTable",
    id: INNER,
    isA: ["sap.ui.table.Table", "sap.ui.table.AnalyticalTable"],
    parent: smart,
    methods: {
      getColumns: () => columns,
      getRows: () => rowsAt(),
      getFirstVisibleRow: () => first,
      setFirstVisibleRow: ((v: number) => {
        first = Math.max(0, Math.min(v, n - shown));
      }) as never,
      getBinding: ((k: string) => (k === "rows" ? { getLength: () => n, aSorter: sorters } : undefined)) as never,
    },
  });
  return { smart, settings, table };
}

describe("SAP-173: cols naming a column the table hides", () => {
  test("said by its title, with the settings that show it; the displayed columns asked for are read", () => {
    const g = smartGrid();
    installPage([g.smart, g.settings, g.table]);
    const out = ui5Look({ compact: true, id: "TableItems", cols: ["Supplier", "Journal Entry", "Item Payment Block", "PaymentBlockingReason"] });
    expect(out).toContain('NOTE not displayed: "Item Payment Block": columns the table hides, so their cells are not read; {"do":"select","id":"TableItems","col":"Item Payment Block"} shows them, then read again.');
    expect(out).not.toContain("NOTE no column");
    expect(out).toContain("AnalyticalTable #TableItems columns: Supplier | Journal Entry (3 rows");
    expect(out).toContain("-rows-row0: 17300001 | 5100000100");
  });
  test("a name no built column has, displayed or hidden: 'no column', with the columns there are and the settings", () => {
    const g = smartGrid();
    installPage([g.smart, g.settings, g.table]);
    const out = ui5Look({ compact: true, id: "TableItems", cols: ["Supplier", "Dunning Level"] });
    expect(out).toContain('NOTE no column "dunning level"; the columns are: Supplier | Journal Entry | Amount (CoCode Crcy); its settings may have them: {"do":"select","id":"TableItems","col":"Dunning Level"} shows columns by title.');
    expect(out).not.toContain("not displayed");
  });
  test("review of #228: some hidden columns built, not the one asked for: the settings are still named", () => {
    const g = smartGrid();
    const all = (g.table as unknown as { getColumns: () => { getId: () => string }[] }).getColumns();
    const other = { ...all[2], getId: () => `${SMART}-OtherHidden`, getLabel: () => ({ getText: () => "Other Hidden" }), getSortProperty: () => "OtherHidden", data: () => undefined };
    (g.table as unknown as { getColumns: () => unknown[] }).getColumns = () => [all[0], all[1], other, all[3]];
    installPage([g.smart, g.settings, g.table]);
    const out = ui5Look({ compact: true, id: "TableItems", cols: ["Supplier", "Item Payment Block"] });
    expect(out).toContain('NOTE no column "item payment block"; the columns are: Supplier | Journal Entry | Amount (CoCode Crcy); its settings may have them: {"do":"select","id":"TableItems","col":"Item Payment Block"} shows columns by title.');
  });
  test("a table with no settings button: 'no column' with the columns there are, nothing more", () => {
    const g = smartGrid();
    installPage([g.smart, g.table]);
    const out = ui5Look({ compact: true, id: "TableItems", cols: ["Dunning Level"] });
    expect(out).toContain('NOTE no column "dunning level"; the columns are: Supplier | Journal Entry | Amount (CoCode Crcy).');
  });
  test("a smart table whose hidden columns are not built yet: the settings are named for them", () => {
    const g = smartGrid();
    const shown = (g.table as unknown as { getColumns: () => { getVisible: () => boolean }[] }).getColumns().filter((c) => c.getVisible());
    (g.table as unknown as { getColumns: () => unknown[] }).getColumns = () => shown;
    installPage([g.smart, g.settings, g.table]);
    const out = ui5Look({ compact: true, id: "TableItems", cols: ["Item Payment Block"] });
    expect(out).toContain('NOTE no column "item payment block"; the columns are: Supplier | Journal Entry | Amount (CoCode Crcy); its settings may have them: {"do":"select","id":"TableItems","col":"Item Payment Block"} shows columns by title.');
  });
  test("the driver: rows past the drawn ones are scrolled to and read, and the note on the hidden column stays", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const g = smartGrid(30, 10);
    o.world.controls = [g.smart, g.settings, g.table];
    o.world.draw = () => {};
    const out = await o.driver.look({ compact: true, id: "TableItems", rows: { from: 0, to: 29 }, cols: ["Journal Entry", "Item Payment Block"] });
    expect(out).toContain('NOTE not displayed: "Item Payment Block"');
    expect(out.split("\n").filter((l) => /^ {2}row \d+[: ]/.test(l))).toHaveLength(30);
    expect(out).not.toContain("NOTE rows 0-29");
  });
});

// ---- The order of a list's rows was not said (open-ended field test of 2026-12-16, SAP-172: fio-overdue,
// fio-stock-rm14).

describe("a table says the order of its rows", () => {
  test("from its binding's sorters, by the column's title; in the page view and in a read by rows", () => {
    const g = smartGrid(3, 3, [{ sPath: "AccountingDocument", bDescending: true }]);
    installPage([g.smart, g.settings, g.table]);
    expect(ui5Look({ compact: true })).toContain("(3 rows; sorted by Journal Entry descending)");
    expect(ui5Look({ compact: true, id: "TableItems", rows: { from: 0, to: 1 } })).toContain("(3 rows, 3 drawn; sorted by Journal Entry descending; rows 0-1 here)");
  });
  test("a sorter of a property no column shows is named by the property; no sorter, nothing said", () => {
    const g = smartGrid(3, 3, [{ sPath: "PostingDate", bDescending: false }]);
    installPage([g.smart, g.settings, g.table]);
    expect(ui5Look({ compact: true })).toContain("(3 rows; sorted by PostingDate ascending)");
    removePage();
    const h = smartGrid(3, 3);
    installPage([h.smart, h.settings, h.table]);
    expect(ui5Look({ compact: true })).not.toContain("sorted by");
  });
  test("a responsive table: its ODataListBinding's aSorters, the column found by its p13n data", () => {
    const { table, items } = growing(5, 5, [{ sPath: "PostingDate", bDescending: true }]);
    installPage([table, ...items()]);
    expect(ui5Look({ compact: true })).toContain("(5 rows; sorted by Posting Date descending)");
  });
});

// ---- SAP-206: a Fiori elements V4 table (sap.ui.mdc.Table) said the order of its rows by property names
// ("sorted by SalesOrderDate descending, SalesOrder descending", Manage Sales Orders - Version 2, live 2026-12-17):
// its inner table's columns ("<id>-innerColumn") say no property, the mdc column does, by a key
// ("DataField::SalesOrder") that its property helper turns into a path. A sorter on a property with a column is
// named by the column's title; one without a column (SalesOrderDate, DraftUUID) keeps its property name.
// Synthetic controls in the shape of the V4 list report (test/helpers/fiori-fixtures.ts).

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
