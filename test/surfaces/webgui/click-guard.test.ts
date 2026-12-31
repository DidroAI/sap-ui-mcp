/**
 * How the guard judges a click and a double-click in Web GUI: as the action the reader runs, so SAP_WRITE=off
 * refuses one exactly where it refuses that action. Synthetic screens in the reader's full format: no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { Action } from "../../../src/core/types.js";
import { assessAction } from "../../../src/surfaces/webgui/assess.js";

const EN = { language: "EN" };
const off = policyFromEnv({ SAP_WRITE: "off" });

// The reader turns "click" on a button into its press, on a tab or a radio button into its select, and on a
// read-only cell of a table control into the select of its row. The guard judges each click as the action the
// reader runs.
describe('SAP_WRITE=off: "click" is judged as what the reader runs', () => {
  const TABLE = "wnd[0]/usr/tblZVIEW";
  const SCREEN = [
    "TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host",
    'WINDOW wnd[0]  "Change Synthetic Order: Overview"',
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
    "wnd[0]/tbar[1]/btn[14]  button  Delete (Shift+F2)",
    "wnd[0]/usr/btnBT_DETAIL  button  Display item details",
    "wnd[0]/usr/btnBT_DEL  button  Delete item",
    "wnd[0]/usr/btnBT_POST  button  Post",
    "wnd[0]/usr/tabsTS/tabpT\\01  tab  Sales (selected)",
    "wnd[0]/usr/tabsTS/tabpT\\02  tab  Shipping",
    "wnd[0]/usr/radRB_A  radio  (x) All items",
    "wnd[0]/usr/radRB_O  radio  ( ) Open items",
    `${TABLE}  table  rows 2 (visible 2); columns: View`,
    `${TABLE}/txtZV-TEXT[0,0]  field  View = "Basic data"  (read-only)`,
    `${TABLE}/txtZV-TEXT[0,1]  field  View = "Sales"  (read-only)`,
    "wnd[0]/sbar  status  ",
  ].join("\n");

  const verdict = (a: Action) => decide(off, a, assessAction(a, SCREEN, [], EN));
  const risk = (a: Action) => assessAction(a, SCREEN, [], EN).risk;

  test("a click on a button that may write is refused, as its press is", () => {
    for (const id of ["btnBT_DEL", "btnBT_POST", "wnd[0]/tbar[0]/btn[11]", "wnd[0]/tbar[1]/btn[14]"]) {
      expect([id, verdict({ do: "click", id }).run]).toEqual([id, false]);
      expect([id, risk({ do: "click", id })]).toEqual([id, risk({ do: "press", id })]);
    }
  });

  test("a click on a tab or a radio button is judged as its select", () => {
    for (const id of ["tabpT\\02", "radRB_O"]) {
      expect([id, risk({ do: "click", id })]).toEqual([id, risk({ do: "select", id })]);
      expect([id, verdict({ do: "click", id }).run]).toEqual([id, verdict({ do: "select", id }).run]);
      expect([id, verdict({ do: "click", id }).run]).toEqual([id, true]);
    }
  });

  test("a click on a read-only cell of a table control is judged as the select of its row", () => {
    for (const row of [0, 1]) {
      const click: Action = { do: "click", id: `${TABLE}/txtZV-TEXT[0,${row}]` };
      expect(risk(click)).toBe(risk({ do: "select", id: TABLE, row }));
      expect(verdict(click).run).toBe(verdict({ do: "select", id: TABLE, row }).run);
      expect(verdict(click).run).toBe(true);
    }
  });
});

// SAP takes a double-click on a field, a button, a list line or a table control's cell as F2. Where F2 is bound to
// a function that writes ("Post (F2)"), the double-click is that write, as {"do":"key","key":2} is (G3
// trust-boundary audit).
const TABLE = "wnd[0]/usr/tblZPOST01TC_ITEMS";
const GRID = "wnd[0]/usr/cntlGRID/shellcont/shell";
const TREE = "wnd[0]/usr/cntlTREE/shellcont/shell";

/** A custom report's open items with F2 bound to `f2`, a table control, a grid, a tree and a classic list. */
const items = (f2: string | undefined) =>
  [
    "TRANSACTION ZPOST01  PROGRAM ZPOST01  SCREEN 0120  SYSTEM XYZ (100) host",
    'WINDOW wnd[0]  "Open items"',
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    ...(f2 ? [`wnd[0]/tbar[1]/btn[2]  button  ${f2}`] : []),
    "wnd[0]/tbar[1]/btn[5]  button  Display (F5)",
    'wnd[0]/usr/txtZITEM-BELNR  field  Document = "4711"  (read-only)',
    `${TABLE}  table  rows 1 (visible 1); columns: Item`,
    `${TABLE}/txtZITEM-POSNR[0,0]  field   = "10"  (read-only)`,
    `${GRID}  grid  1 rows; columns: BELNR=Document`,
    "  row 0: 4711",
    `${TREE}  tree  1 nodes shown`,
    "    Item 10  {node 1}",
    "wnd[0]/sbar  status  S: 2 items",
  ].join("\n");
const POST = items("Post (F2)");
const CHOOSE = items("Choose (F2)");
const NO_F2 = items(undefined);
const LIST = [
  "TRANSACTION ZPOST02  PROGRAM ZPOST02  SCREEN 0120  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Open items"',
  "wnd[0]/tbar[1]/btn[2]  button  Post (F2)",
  "wnd[0]/usr  list  2 rows (visible 2)",
  "wnd[0]/usr/lbl[1,0]  label  4711",
  "wnd[0]/usr/lbl[1,1]  label  4712",
].join("\n");

const rate = (action: Action, view = POST) => assessAction(action, view, [], EN);

const SENDS_F2: [string, Action, string][] = [
  ["a double-click on a read-only field", { do: "dblclick", id: "wnd[0]/usr/txtZITEM-BELNR" }, POST],
  ['a double-click on the "Display" button', { do: "dblclick", id: "wnd[0]/tbar[1]/btn[5]" }, POST],
  ["a double-click on a table control's cell, by its id", { do: "dblclick", id: `${TABLE}/txtZITEM-POSNR[0,0]` }, POST],
  ["a double-click on a table control's cell, by row and column", { do: "dblclick", id: TABLE, row: 0, col: "Item" }, POST],
  ['"grid" on a table control\'s cell', { do: "grid", id: TABLE, row: 0, col: "Item" }, POST],
  // actions/cells.ts rowCellAction double-clicks a table control's cell for every "how" but select and cell.
  ['"grid" with how expand on a table control\'s cell', { do: "grid", id: TABLE, row: 0, col: "Item", how: "expand" }, POST],
  ['"grid" with how collapse on a table control\'s cell', { do: "grid", id: TABLE, row: 0, col: "Item", how: "collapse" }, POST],
  ["a double-click on a list line", { do: "dblclick", id: "wnd[0]/usr/lbl[1,1]" }, LIST],
  ["a double-click on a list's row", { do: "dblclick", id: "usr", row: 1 }, LIST],
  ['"grid" on a list\'s row', { do: "grid", id: "usr", row: 1 }, LIST],
];

describe("webgui: a double-click is F2", () => {
  for (const [what, action, view] of SENDS_F2)
    test(`${what}, where F2 posts, is a commit that writes off refuses`, () => {
      const a = rate(action, view);
      expect(a).toMatchObject({ risk: "commit", reason: 'double-click (F2) is the button "Post (F2)"' });
      expect(decide(off, action, a)).toMatchObject({ run: false, refused: expect.stringContaining("writes are off") });
    });

  test("F2 itself is the same commit", () => {
    expect(rate({ do: "key", key: 2 }).risk).toBe("commit");
  });

  test('where F2 is "Choose", or no button has it, every double-click navigates', () => {
    for (const view of [CHOOSE, NO_F2])
      for (const [what, action] of SENDS_F2.filter(([, , v]) => v === POST)) {
        expect([what, rate(action, view).risk]).toEqual([what, "navigate"]);
        expect(decide(off, action, rate(action, view))).toEqual({ run: true });
      }
  });

  test("an ALV grid's cell and a tree's node have their own double-click: F2 is not asked", () => {
    expect(rate({ do: "dblclick", id: GRID, row: 0, col: "BELNR" }).risk).toBe("navigate");
    expect(rate({ do: "grid", id: GRID, row: 0, col: "BELNR" }).risk).toBe("navigate");
    expect(rate({ do: "dblclick", id: TREE, node: "1" }).risk).toBe("navigate");
    expect(rate({ do: "tree", id: TREE, node: "1", how: "double" }).risk).toBe("navigate");
  });

  test("a table control's row selected or its cell given the cursor sends no F2", () => {
    expect(rate({ do: "grid", id: TABLE, row: 0, col: "Item", how: "cell" }).risk).toBe("navigate");
    expect(rate({ do: "grid", id: TABLE, row: 0, how: "select" }).risk).toBe("navigate");
    expect(rate({ do: "grid", id: "usr", row: 1, how: "cell" }, LIST).risk).toBe("navigate");
    expect(rate({ do: "select", id: TABLE, row: 0 }).risk).toBe("navigate");
    expect(rate({ do: "focus", id: "wnd[0]/usr/txtZITEM-BELNR" }).risk).toBe("read");
  });

  test("on a popup, F2 is the popup's: one without F2 over the screen navigates", () => {
    const popup = [...POST.split("\n"), 'WINDOW wnd[1]  "Choose an item"', "wnd[1]/usr/lbl[1,3]  label  10", "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)"].join("\n");
    expect(rate({ do: "dblclick", id: "wnd[1]/usr/lbl[1,3]" }, popup).risk).toBe("navigate");
  });
});
