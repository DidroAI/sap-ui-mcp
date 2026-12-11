/**
 * A grid table (sap.ui.table.TreeTable) bound to a model with a name: its rows answer getBindingContext("h") only, so
 * a row named by the table's id and its number was "not on screen" and the look said "0 drawn" (GitHub #137: a
 * TreeTable's row could be selected only by the row's own id). Synthetic controls (test/fiori-fixtures.ts) in the
 * contract's fake Fiori tab, which runs the in-page functions.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../src/core/action.js";
import { decide, policyFromEnv } from "../src/core/guard.js";
import { namedModelTreeTable } from "./fiori-fixtures.js";
import { openFiori } from "./contract/methods/fiori.js";
import { ORDER_EN } from "./contract/scenario.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const ID = "application-x-display-component---tree";

async function open() {
  const o = await openFiori(ORDER_EN, "display");
  const t = namedModelTreeTable(ID);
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
});
