/**
 * The DIAG method: SAP GUI takes a double-click on a field, a button, a table cell or a list line as F2, and a
 * grid's row is opened with F2 (plan.ts planGrid). Where F2 is bound to a function that writes ("Post (F2)"),
 * the double-click is that write, as {"do":"key","key":2} is (G3 trust-boundary audit). Synthetic screens: no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { Action } from "../../../src/core/types.js";
import type { DiagControl, DiagElement, DiagKey, DiagScreen, DiagTable, DiagWindow } from "../../../src/surfaces/diag/decoder/index.js";
import { parseTest } from "../../../src/view/format.js";
import { replay } from "../../../src/record/replay.js";
import { assessDiag, resolveTarget, tableCell } from "../../../src/surfaces/diag/index.js";
import { type Geometry, planPlain } from "../../../src/surfaces/diag/plan.js";
import { FakeDiagSap } from "../../helpers/diag-record-fakes.js";
import { DiagDecoder } from "../../../src/surfaces/diag/decoder/decoder.js";
import { END, message, Queue, rfcItem, screenHead } from "./decoder/build.js";

const key = (vkey: number, k: string, text: string): DiagKey => ({ vkey, key: k, text, tooltip: "", icon: "", enabled: true });
const el = (e: Partial<DiagElement> & { name: string; row: number; col: number }): DiagElement => ({ kind: "field", text: "", width: 10, input: false, hidden: false, path: [], etype: 130, ...e });
const win = (over: Partial<DiagWindow>): DiagWindow =>
  ({ index: 0, modal: false, title: "Open items", program: "ZPOST01", dynpro: "0120", guiStatus: "A", guiStatusProgram: "ZPOST01", size: { rows: 30, cols: 120 }, menus: [], toolbar: [], keys: [], elements: [], tabstrips: [], tables: [], controls: [], containers: [], ...over }) as DiagWindow;

const ITEMS: DiagTable = {
  name: "TC_ITEMS",
  program: "ZPOST01",
  title: "Items",
  row: 3,
  col: 0,
  width: 40,
  height: 3,
  path: [],
  totalRows: 1,
  columns: [{ index: 0, position: 0, name: "ZITEM-POSNR", title: "Item", width: 6, col: 1, visible: true }],
  rows: [{ index: 0, row: 4, empty: false, cells: [{ column: 0, text: "10", kind: "field", input: false, hidden: false }] }],
} as DiagTable;
const grid = (id: number, container: string | undefined): DiagControl => ({
  id,
  kind: "grid",
  type: "SAPGUI.GridViewCtrl.1",
  // A hit list has no container: the control draws its whole popup itself.
  ...(container ? { container, area: { row: 8, col: 0, width: 60, height: 5 } } : { dynpro: { program: "SAPLSDH4", number: 100 } }),
  grid: { columns: [{ name: "BELNR", title: "Document", titles: ["Document"], tooltip: "", width: 10, position: 0 }], rows: [{ index: 0, cells: ["4711"] }], totalRows: 1 },
});
const TREE: DiagControl = {
  id: 3,
  kind: "tree",
  type: "SAPGUI.TreeCtrl.1",
  container: "TREE",
  area: { row: 14, col: 0, width: 40, height: 4 },
  tree: { headers: ["Items"], nodes: [{ key: "1", parent: "", depth: 0, text: "Item 10", items: {}, folder: false, expanded: false, hidden: false, disabled: false }] },
};

/** A custom report's open items: F2 is bound to `f2`, an application toolbar button. */
function items(f2: DiagKey | undefined, language = "E"): DiagScreen {
  const main = win({
    toolbar: [...(f2 ? [f2] : []), key(5, "F5", "Display")],
    keys: [key(3, "F3", "Back"), key(12, "F12", "Cancel")],
    elements: [el({ kind: "label", name: "TXT_DOC", text: "Document", row: 1, col: 0, width: 12 }), el({ name: "ZITEM-BELNR", text: "4711", row: 1, col: 14 }), el({ kind: "button", name: "BT_DISP", text: "Show", fcode: "SHOW", row: 1, col: 30, width: 8 })],
    tables: [ITEMS],
    controls: [grid(2, "GRID"), TREE],
    list: { rows: [{ row: 20, cells: [{ col: 1, width: 10, text: "4712" }] }] },
  });
  return { mode: 0, step: 1, session: { system: "XYZ", client: "100", user: "U", language, tcode: "ZPOST01" }, windows: [main] } as DiagScreen;
}
const POST = items(key(2, "F2", "Post"));
const CHOOSE = items(key(2, "F2", "Choose"));
const NO_F2 = items(undefined);

/** As the driver judges it: a table cell named by row and column first becomes that cell's id (DiagDriver.assess). */
const rate = (s: DiagScreen, given: Action) => {
  const a = tableCell(s, given);
  return assessDiag(s, a, resolveTarget(s, a));
};
const off = policyFromEnv({ SAP_WRITE: "off" });

const SENDS_F2: [string, Action][] = [
  ["a double-click on a read-only field", { do: "dblclick", id: "ZITEM-BELNR" }],
  ["a double-click on a push button", { do: "dblclick", id: "{SHOW}" }],
  ["a double-click on a table cell", { do: "dblclick", id: "ZITEM-POSNR[0]" }],
  ["a double-click on a table cell, by row and column", { do: "dblclick", id: "TC_ITEMS", row: 0, col: "ZITEM-POSNR" }],
  ["a double-click on a list line", { do: "dblclick", id: "@20,2" }],
  ["a double-click on a grid's row", { do: "dblclick", id: "GRID[0]" }],
  ["a double-click on a grid's row, by row", { do: "dblclick", id: "GRID", row: 0 }],
  // The driver reads "node" on a tree only: on a grid it opens the row (planGrid, F2), "node" or not.
  ["a double-click on a grid's row that also names a node", { do: "dblclick", id: "GRID", row: 0, node: "1" }],
  ["a double-click on a grid's cell that also names a node", { do: "dblclick", id: "GRID", row: 0, col: "BELNR", node: "" }],
  // planPlain opens a grid's row on "press" as on "dblclick": planGrid with how double, F2.
  ["a press on a grid's row", { do: "press", id: "GRID[0]" }],
  ['"grid" on a grid\'s row', { do: "grid", id: "GRID", row: 0, col: "BELNR" }],
];

describe("DIAG: a double-click is F2", () => {
  for (const [what, action] of SENDS_F2)
    test(`${what}, where F2 posts, is a commit that writes off refuses`, () => {
      const a = rate(POST, action);
      expect(a).toEqual({ risk: "commit", reason: 'double-click (F2) "Post"' });
      expect(decide(off, action, a)).toMatchObject({ run: false, refused: expect.stringContaining("writes are off") });
    });

  test("F2 itself is the same commit", () => {
    expect(rate(POST, { do: "key", key: 2 }).risk).toBe("commit");
  });

  test('where F2 is "Choose", or no button has it, every double-click navigates', () => {
    for (const s of [CHOOSE, NO_F2])
      for (const [what, action] of SENDS_F2) {
        expect([what, rate(s, action).risk]).toEqual([what, "navigate"]);
        expect(decide(off, action, rate(s, action))).toEqual({ run: true });
      }
  });

  test('"node" names a tree node on a tree only: elsewhere the reason says row', () => {
    expect(rate(CHOOSE, { do: "dblclick", id: "GRID", row: 0, node: "1" })).toEqual({ risk: "navigate", reason: "dblclick on a row" });
    expect(rate(CHOOSE, { do: "dblclick", id: "TREE", node: "1" })).toEqual({ risk: "navigate", reason: "dblclick on a tree node" });
  });

  test("a tree node (Enter in its tree), a table row (its selector) and a toolbar key (pressed) send no F2", () => {
    expect(rate(POST, { do: "dblclick", id: "TREE", node: "1" }).risk).toBe("navigate");
    expect(rate(POST, { do: "tree", id: "TREE", node: "1", how: "double" }).risk).toBe("navigate");
    expect(rate(POST, { do: "dblclick", id: "TC_ITEMS", row: 0 }).risk).toBe("navigate");
    expect(rate(POST, { do: "dblclick", id: "Display" })).toMatchObject({ risk: "navigate" });
    expect(rate(POST, { do: "grid", id: "GRID", row: 0, how: "select" }).risk).toBe("navigate");
    expect(rate(POST, { do: "grid", id: "GRID", row: 0, how: "cell" }).risk).toBe("navigate");
  });

  test("every plain verb whose plan on a grid's row sends F2 is rated as F2", () => {
    const geo: Geometry = { at: (_w, row, col) => [col * 8, row * 16], cells: { cw: 8, ch: 16, x0: 0, y0: 0, source: "env" }, controls: [{ cls: "SAPALVGrid", rect: [0, 128, 480, 80] }] };
    for (const verb of ["dblclick", "press", "click", "select", "focus"]) {
      const action = { do: verb, id: "GRID[0]" } as Action;
      const f2 = planPlain(POST, action, resolveTarget(POST, action), geo).steps.some((x) => x.do === "key" && x.key === 2);
      expect([verb, rate(POST, action).risk === "commit"]).toEqual([verb, f2]);
    }
  });

  test("a value help's hit list takes its own Enter: no F2 is asked, not even one that posts", () => {
    const s = items(key(2, "F2", "Post"));
    // F2 "Post" on the popup itself: were the hit list's double-click rated as F2, it would be a commit.
    s.windows.push(win({ index: 1, modal: true, title: "Document (1) 1 Entry found", program: "SAPLSDH4", dynpro: "0100", toolbar: [key(0, "Enter", "Copy"), key(2, "F2", "Post")], keys: [key(12, "F12", "Cancel")], controls: [grid(9, undefined)] }));
    expect(rate(s, { do: "key", key: 2 }).risk).toBe("commit");
    for (const action of [
      { do: "dblclick", id: "value-help[0]" },
      { do: "press", id: "value-help[0]" },
      { do: "grid", id: "value-help", row: 0 },
      { do: "dblclick", id: "value-help", row: 0 },
      { do: "dblclick", id: "value-help", row: 0, node: "1" },
    ] as Action[])
      expect([action, rate(s, action).risk]).toEqual([action, "navigate"]);
  });
});

describe("DIAG: a replayed double-click where F2 posts", () => {
  /** The fake's order overview with "Post" on F2. */
  const posting = () => {
    const sap = new FakeDiagSap();
    const screen = sap.screen.bind(sap);
    sap.screen = () => {
      const s = screen();
      if (s.windows[0]?.dynpro === "0300") s.windows[0].toolbar.push(key(2, "F2", "Post"));
      return s;
    };
    return sap;
  };
  const recording = parseTest(
    JSON.stringify({
      format: "sap-gui-test/1",
      name: "look at the customer",
      recorded: { at: "2026-11-29T00:00:00Z", surface: "sapgui", method: "diag" },
      start: { transaction: "ZA03" },
      variables: {},
      steps: [
        { action: { do: "okcode", value: "/nZA03" } },
        { action: { do: "set", id: "ZORD-VBELN", value: "5000" } },
        { action: { do: "key", key: 0 } },
        { action: { do: "dblclick", id: "ZORD-KUNNR" }, risk: "navigate", note: "open the customer" },
      ],
    }),
  );
  test("is refused with writes off, and SAP GUI is sent no double-click", async () => {
    const sap = posting();
    const r = await replay(sap.driver(), off, recording);
    expect(r.steps.slice(0, 3).map((s) => s.outcome)).toEqual(["pass", "pass", "pass"]);
    expect(r.steps[3]).toMatchObject({ outcome: "fail", phase: "refused" });
    expect(r.steps[3]?.failures[0]).toContain('double-click (F2) "Post"');
    expect(sap.acts.map((a) => a.do)).not.toContain("dblclick");
  });
});

describe("DIAG: a tree docked to the screen, now shown (VA03's document flow), is judged as any tree", () => {
  // The decoder now puts a grid or tree of a docking container of the main window's dynpro on that window, filled or
  // not (O2C-08, 2026-12-06). Its actions are rated by the window's keys as before: where F2 posts, F2 is refused.
  function docked(): DiagScreen {
    const q = new Queue();
    const gui = q.object("2-");
    q.verb(gui, "CreateControl", "C", [101, "SAPGUI.DOCKINGCTRL.1", 0, 0], true);
    q.verb(gui, "LinkControl", "C", [101, "ZPROG", 100]);
    const tree = q.verb(gui, "CreateControl", "C", [106, "SAP.TableTreeControl.1", 0, 101], true);
    q.table("SAPR3://NODES", [{ name: "NODE_KEY", length: 12, type: "C" }, { name: "RELATKEY", length: 12, type: "C" }, { name: "RELATSHIP", length: 4, type: "I" }, { name: "ISFOLDER", length: 1, type: "C" }, { name: "TEXT", length: 30, type: "C" }], [["          1", "", 0, "", "Item 10"]]);
    q.verb(q.object("2-"), "SetDataFromUrl", "C", ["A", "B", "SAPR3://NODES"]);
    q.verb(tree, "AddR3Table", "C", [{ at: q.object("") }]);
    const d = new DiagDecoder();
    d.push(1, message([rfcItem(6, q.build())], { info: 2 }));
    d.push(1, message([...screenHead(), END]));
    const s = d.screen() as DiagScreen;
    const w = s.windows[0] as DiagWindow;
    return { ...s, windows: [{ ...w, toolbar: [key(2, "F2", "Post")] }] };
  }
  test("the tree is on the window, and F2 there is still a commit that writes off refuses", () => {
    const s = docked();
    expect(s.windows[0]?.controls.some((c) => c.id === 106 && c.tree?.nodes.length === 1)).toBe(true);
    const f2 = rate(s, { do: "key", key: 2 });
    expect(f2.risk).toBe("commit");
    expect(decide(off, { do: "key", key: 2 }, f2)).toMatchObject({ run: false });
    // A node opened in its tree sends Enter there, no F2: rated as in a container (navigate), on this window too.
    expect(rate(s, { do: "tree", id: "106", node: "1", how: "double" }).risk).toBe(rate(POST, { do: "tree", id: "TREE", node: "1", how: "double" }).risk);
  });
});
