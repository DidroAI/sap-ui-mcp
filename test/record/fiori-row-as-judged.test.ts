/**
 * Defect K (SAP-47): with a recording on, a press on a Fiori table row was refused with "the screen changed after it
 * was judged", and ran when sent again. Lab, 2026-12-22 (S/4, Manage Purchase Orders, 21 rows, 20 loaded, writes
 * off): the sort before it was over (its request done, the table updated) 1.3 s before its answer. 0.2 s into the
 * press, the table started loading its 21st row ("Growing"). The recorder had asked for it: its read of the rows
 * around the row, between the guard's judgement and the act. Without a recording the same press ran; without the sort
 * it was refused the same way.
 *
 * Both ways: the recorder's read leaves the page as judged, and the press runs at once with its row named by its
 * cells; a page that does change between the judgement and the act (the app loads rows on its own) is still refused,
 * with nothing sent. The replay's search for a row still loads the rows past the loaded ones.
 * The Fiori driver on the contract's fake app, with a growing responsive table (synthetic values).
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readFileSync } from "node:fs";
import { policyFromEnv } from "../../src/guard/guard.js";
import { recorderOptionsFromEnv } from "../../src/record/recorder.js";
import { findRow } from "../../src/record/rows.js";
import { createServer } from "../../src/mcp/server.js";
import { surfaceOf } from "../contract/contract.js";
import { openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";
import { FakeControl, FakeEl } from "../helpers/fiori-fixtures.js";
import { tempDirs } from "../helpers/tmp.js";

const tmp = tempDirs();

/** A growing responsive table of `n` rows that has loaded `loaded`, and loads `page` more when asked (its "More"). */
function growing(n: number, loaded: number, page = 20) {
  const state = { count: loaded, asked: [] as number[] };
  const col = (key: string, title: string) => ({ getId: () => `app--${key}`, getVisible: () => true, getHeader: () => ({ getText: () => title }), data: (k: string) => (k === "p13nData" ? { columnKey: key } : undefined) });
  const columns = [col("PurchaseOrder", "Purchase Order"), col("Supplier", "Supplier")];
  const cache: FakeControl[] = [];
  const table = new FakeControl({
    type: "sap.m.Table",
    id: "app--responsiveTable",
    isA: ["sap.m.Table", "sap.m.ListBase"],
    methods: { getColumns: () => columns, getItems: () => items(), getGrowing: () => true, getBinding: ((k: string) => (k === "items" ? { getLength: () => n } : undefined)) as never },
  });
  table._oGrowingDelegate = {
    requestNewPage: () => {
      state.asked.push(state.count);
      state.count = Math.min(n, state.count + page);
    },
  };
  const items = (): FakeControl[] => {
    for (let i = cache.length; i < state.count; i++) {
      const cells = [`PO-${String(i).padStart(4, "0")}`, `Supplier ${String.fromCharCode(65 + (i % 3))}`].map((t, c) => ({ getDomRef: () => new FakeEl(`r${i}-${c}`), getText: () => t }));
      const it = new FakeControl({ type: "sap.m.ColumnListItem", id: `app--responsiveTable-__clone${i}`, isA: ["sap.m.ColumnListItem", "sap.m.ListItemBase"], parent: table, methods: { getCells: () => cells, getType: () => "Navigation" } });
      (it.dom as FakeEl).parentElement = table.dom;
      cache.push(it);
    }
    return cache.slice(0, state.count);
  };
  return { table, items, state };
}

/** The fake app showing the list, and a server with sap_record on it, writes off. */
async function setup(g: ReturnType<typeof growing>) {
  const o = await openFiori(ORDER_EN, "display");
  Object.defineProperty(o.world, "controls", { get: () => [g.table, ...g.items()], set: () => {}, configurable: true });
  o.world.draw = () => {};
  const dir = await tmp("fiori-row-");
  const { server } = createServer({ recordTools: true, policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surfaceOf("fiori", o)], record: recorderOptionsFromEnv({ SAP_RECORD_DIR: dir }, "test"), pollMs: 5 });
  const client = new Client({ name: "t", version: "0" });
  const [x, y] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(x), client.connect(y)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
  };
  const steps = () => (JSON.parse(readFileSync(`${dir}/k.saptest.json`, "utf8")) as { steps: { action?: Record<string, unknown>; row?: { key: Record<string, string> } }[] }).steps;
  return { o, call, steps };
}

describe("defect K: a recorded press on a row of a growing Fiori list", () => {
  test("runs at once: the recorder reads the rows as loaded and asks for none; the step names the row by its cells", async () => {
    const g = growing(21, 20);
    const { o, call, steps } = await setup(g);
    await call("sap_look", { id: "responsiveTable" });
    await call("sap_record", { op: "start", name: "k" });
    const r = await call("sap_act", { do: "press", id: "responsiveTable", row: 2 });
    // Before: "Not run: the screen changed after it was judged", the 21st row loaded by the recorder's read.
    expect(r.error).toBe(false);
    expect(r.text).toContain("press ColumnListItem #__clone2 (row 2: PO-0002 | Supplier C)");
    expect(g.state.asked).toEqual([]);
    expect(o.world.inputs.length).toBeGreaterThan(0);
    await call("sap_record", { op: "stop" });
    expect(steps()).toHaveLength(1);
    expect(steps()[0]?.row?.key).toEqual({ "Purchase Order": "PO-0002", Supplier: "Supplier C" });
  });

  test("the same by the row's own id: runs at once, and the step names the row by its cells", async () => {
    const g = growing(21, 20);
    const { call, steps } = await setup(g);
    await call("sap_look", { id: "responsiveTable" });
    await call("sap_record", { op: "start", name: "k" });
    const r = await call("sap_act", { do: "press", id: "__clone2" });
    expect(r.error).toBe(false);
    expect(g.state.asked).toEqual([]);
    await call("sap_record", { op: "stop" });
    expect(steps()[0]?.action).toMatchObject({ do: "press", row: 2 });
    expect(steps()[0]?.row?.key).toEqual({ "Purchase Order": "PO-0002", Supplier: "Supplier C" });
  });

  test("a page that changes between the judgement and the act is still refused: the app loads rows on its own then; nothing is sent", async () => {
    const g = growing(21, 20);
    const { o, call, steps } = await setup(g);
    await call("sap_look", { id: "responsiveTable" });
    await call("sap_record", { op: "start", name: "k" });
    // The recorder's read of the rows comes after the judgement: the app loads its next page at that moment.
    const run = o.world.run.bind(o.world);
    o.world.run = (fn, arg) => {
      if ((fn as { name?: string }).name === "ui5Look" && (arg as { rows?: unknown } | undefined)?.rows) g.state.count = 21;
      return run(fn, arg);
    };
    const r = await call("sap_act", { do: "press", id: "responsiveTable", row: 2 });
    expect(r.error).toBe(true);
    expect(r.text).toContain("Not run: the screen changed after it was judged");
    expect(o.world.inputs).toEqual([]);
    await call("sap_record", { op: "stop" });
    expect(steps()).toEqual([]);
  });
});

describe("the driver: a read of rows as loaded (asIs), and the replay's search", () => {
  test("asIs reads the loaded rows and asks for no more; without it, the next page is loaded and read", async () => {
    const g = growing(21, 20);
    const { o } = await setup(g);
    const asIs = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 27 }, keep: true, asIs: true });
    expect(g.state.asked).toEqual([]);
    expect(asIs).toContain("the page has loaded rows 0-19 of 21");
    const loaded = await o.driver.look({ compact: true, id: "responsiveTable", rows: { from: 0, to: 27 }, keep: true });
    expect(g.state.asked).toEqual([20]);
    expect(loaded).toContain("PO-0020");
  });

  test("a replay finds a row past the loaded ones: its search loads them (src/record/rows.ts findRow)", async () => {
    const g = growing(21, 20);
    const { o } = await setup(g);
    const n = await findRow((options) => o.driver.look(options), "responsiveTable", { "Purchase Order": "PO-0020", Supplier: "Supplier C" });
    expect(n).toBe(20);
    expect(g.state.asked).toEqual([20]);
  });
});
