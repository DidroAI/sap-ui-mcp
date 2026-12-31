/**
 * SAP-194: the nodes of a UI5 tree (sap.m.Tree, sap.ui.table.TreeTable) are opened and closed with "tree" and
 * "how":"expand" or "collapse", by the node's id or by the tree's id and "row". The view says which nodes are open.
 * Opening and closing a node only shows or hides the nodes under it: a read, run with writes off, unless the tree's
 * toggleOpenState handler says it writes. Synthetic controls (test/helpers/fiori-fixtures.ts), no SAP data.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { assessAction } from "../../../src/surfaces/fiori/risk.js";
import { openFiori } from "../../contract/methods/fiori.js";
import { ORDER_EN } from "../../contract/scenario.js";
import { FakeControl, installPage, marked, namedModelTreeTable, removePage } from "../../helpers/fiori-fixtures.js";
import type { ControlFacts } from "../../../src/surfaces/fiori/page/types.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

const EN = { language: "en" };
const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });
afterAll(removePage);

/** A sap.m.Tree: two folders (the first open, with one leaf under it) and their items' expanders if `expanders`. */
function mTree(expanders = false) {
  const open = new Set<number>([0]);
  const calls: string[] = [];
  const items: FakeControl[] = [];
  const tree = new FakeControl({
    type: "sap.m.Tree",
    id: "app.demo::List--cats",
    isA: ["sap.m.ListBase", "sap.m.Tree"],
    methods: {
      getItems: () => items,
      indexOfItem: ((x: FakeControl) => items.indexOf(x)) as never,
      expand: ((i: number) => {
        calls.push(`expand ${i}`);
        open.add(i);
      }) as never,
      collapse: ((i: number) => {
        calls.push(`collapse ${i}`);
        open.delete(i);
      }) as never,
    },
  });
  const node = (k: number, text: string, level: number, leaf: boolean) =>
    new FakeControl({
      type: "sap.m.StandardTreeItem",
      id: `app.demo::List--cats-item${k}`,
      isA: ["sap.m.ListItemBase", "sap.m.TreeItemBase"],
      props: { title: text },
      parent: tree,
      ...(expanders && !leaf ? { parts: ["expander"] } : {}),
      methods: { getExpanded: () => open.has(k), isLeaf: () => leaf, getLevel: () => level, getTitle: () => text },
    });
  items.push(node(0, "Hardware", 0, false), node(1, "Monitors", 1, true), node(2, "Software", 0, false));
  return { tree, items, calls, open };
}

describe("sap.m.Tree", () => {
  test("the view says which nodes are open, and at what level", () => {
    const t = mTree();
    installPage([t.tree, ...t.items]);
    const view = ui5Look({ compact: true });
    expect(view).toContain(`StandardTreeItem #item0 "Hardware" (open, level 1)`);
    expect(view).toContain(`StandardTreeItem #item1 "Monitors" (level 2)`);
    expect(view).toContain(`StandardTreeItem #item2 "Software" (closed, level 1)`);
  });

  test("expand and collapse a node by its id; an open node is not opened again; a leaf has nothing to open", () => {
    const t = mTree();
    installPage([t.tree, ...t.items]);
    expect(ui5Control({ handle: "cats-item2", op: "expand" })).toMatchObject({ status: "DONE", note: expect.stringContaining("opened") });
    expect(t.calls).toEqual(["expand 2"]);
    expect(ui5Control({ handle: "cats-item2", op: "expand" })).toMatchObject({ status: "DONE", note: expect.stringContaining("already open") });
    expect(ui5Control({ handle: "cats-item0", op: "collapse" }).status).toBe("DONE");
    expect(t.calls).toEqual(["expand 2", "collapse 0"]);
    expect(ui5Control({ handle: "cats-item1", op: "expand" })).toMatchObject({ status: "NOTFIT", note: expect.stringContaining("no nodes under it") });
    expect(ui5Control({ handle: "cats", op: "expand" })).toMatchObject({ status: "NOTFIT", note: expect.stringContaining("no node of a tree") });
  });

  test("where the item draws its expander, the click goes there, as the user's would", () => {
    const t = mTree(true);
    installPage([t.tree, ...t.items]);
    expect(ui5Control({ handle: "cats-item2", op: "expand" }).status).toBe("TARGET");
    expect(marked(t.items)).toBe("app.demo::List--cats-item2-expander");
    expect(t.calls).toEqual([]);
  });

  test("the guard both ways: open and close run with writes off; a toggleOpenState handler that writes is refused", () => {
    const t = mTree();
    installPage([t.tree, ...t.items]);
    const facts = ui5Control({ handle: "cats-item2", op: "facts" }).facts as ControlFacts;
    expect(facts.node).toBe(true);
    for (const how of ["expand", "collapse"]) {
      const action = normalizeAction({ do: "tree", id: "cats-item2", how });
      const a = assessAction(action, facts, EN);
      expect([how, a.risk, decide(off, action, a).run]).toEqual([how, "read", true]);
    }
    t.tree.mEventRegistry.toggleOpenState = [{ fFunction: { name: "onSaveExpandState" } }];
    const writes = ui5Control({ handle: "cats-item2", op: "facts" }).facts as ControlFacts;
    expect(writes.toggleHandlers).toEqual(["onSaveExpandState"]);
    const action = normalizeAction({ do: "tree", id: "cats-item2", how: "expand" });
    const a = assessAction(action, writes, EN);
    expect([a.risk, decide(off, action, a).run, decide(on, action, a).run]).toEqual(["commit", false, true]);
    // A control inside the node (the item's own button) opens that node: judged with the same handler.
    const inside = new FakeControl({ type: "sap.m.Button", id: "app.demo::List--cats-item2-info", isA: ["sap.m.Button"], props: { text: "Info" }, parent: t.items[2] as FakeControl });
    installPage([t.tree, ...t.items, inside]);
    const viaInside = assessAction(normalizeAction({ do: "tree", id: "cats-item2-info", how: "expand" }), ui5Control({ handle: "cats-item2-info", op: "facts" }).facts as ControlFacts, EN);
    expect(viaInside.risk).toBe("commit");
    // A handler named for loading the nodes under it only reads.
    t.tree.mEventRegistry.toggleOpenState = [{ fFunction: { name: "onToggleOpenState" } }];
    expect(assessAction(action, ui5Control({ handle: "cats-item2", op: "facts" }).facts as ControlFacts, EN).risk).toBe("read");
  });
});

describe("sap.ui.table.TreeTable, through the driver", () => {
  const ID = "application-x-display-component---tree";
  async function open() {
    const o = await openFiori(ORDER_EN, "display");
    const t = namedModelTreeTable(ID, 8, 5);
    const expanded = new Set<number>([0]);
    const calls: string[] = [];
    const binding = { getLength: () => 8, getNodeByIndex: (i: number) => ({ level: i === 1 ? 1 : 0, i }), nodeHasChildren: (n: { i: number }) => n.i !== 1 };
    Object.assign(t.table, {
      getBinding: (k: string) => (k === "rows" ? binding : undefined),
      isExpanded: (i: number) => expanded.has(i),
      expand: (i: number) => {
        calls.push(`expand ${i}`);
        expanded.add(i);
      },
      collapse: (i: number) => {
        calls.push(`collapse ${i}`);
        expanded.delete(i);
      },
    });
    Object.defineProperty(o.world, "controls", { get: () => [t.table, ...t.rows], configurable: true });
    o.world.draw = () => {};
    return { o, calls };
  }

  test("the table's rows say which nodes are open", async () => {
    const { o } = await open();
    const out = await o.driver.look({ compact: true, id: ID, rows: { from: 0, to: 4 } });
    expect(out).toContain("  row 0 #row0 (open, level 1): Node 0 | 1.00 EUR");
    expect(out).toContain("  row 1 #row1 (level 2): Node 1 | 2.00 EUR");
    expect(out).toContain("  row 2 #row2 (closed, level 1): Node 2 | 3.00 EUR");
  });

  test("tree by the table's id and a row, or by the row's id: judged a read, run with writes off, and the node opens", async () => {
    const { o, calls } = await open();
    for (const raw of [
      { do: "tree", id: ID, row: 2, how: "expand" },
      { do: "tree", id: "row3", how: "expand" },
      { do: "tree", id: ID, row: 0, how: "collapse" },
    ]) {
      const action = normalizeAction(raw);
      const a = await o.driver.assess(action);
      expect([raw.how, a.risk, decide(off, action, a).run]).toEqual([raw.how, "read", true]);
      expect(await o.driver.act(action)).toContain(raw.how === "expand" ? "opened" : "closed");
    }
    expect(calls).toEqual(["expand 2", "expand 3", "collapse 0"]);
  });

  test("tree with no expand or collapse says what it does on a Fiori tab", async () => {
    const { o } = await open();
    const e = await o.driver.act(normalizeAction({ do: "tree", id: "row2" })).then(
      () => "",
      (x: Error) => x.message,
    );
    expect(e).toContain('"how":"expand"');
  });
});
