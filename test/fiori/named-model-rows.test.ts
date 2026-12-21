/**
 * A grid table (sap.ui.table.TreeTable) bound to a model with a name: its rows answer getBindingContext("h") only, so
 * a row named by the table's id and its number was "not on screen" and the look said "0 drawn" (GitHub #137: a
 * TreeTable's row could be selected only by the row's own id). Synthetic controls (test/helpers/fiori-fixtures.ts) in the
 * contract's fake Fiori tab, which runs the in-page functions.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { FakeControl, namedModelTreeTable } from "../helpers/fiori-fixtures.js";
import { openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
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
