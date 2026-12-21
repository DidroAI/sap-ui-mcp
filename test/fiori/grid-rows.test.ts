/**
 * Rows of a grid table (sap.ui.table, which draws only the rows on screen) read by range, as on the other
 * surfaces (bench 2026-12-07, REP-06 r1: "(31 rows, 13 loaded; rows 0-30 here)" over 12 rows and the total row,
 * then 2 scroll reads). The total row of an analytical table is not counted in the range; a range past the
 * drawn rows is scrolled to, read, and the table scrolled back. A scroll to a row number shows that row first.
 * Synthetic controls (test/helpers/fiori-fixtures.ts) in the contract's fake Fiori tab, which runs the in-page functions.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { FakeControl, FakeEl } from "../helpers/fiori-fixtures.js";
import { openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const ID = "fin.ar.lineitems.display.TableItems";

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
