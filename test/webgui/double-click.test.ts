/**
 * Web GUI: SAP takes a double-click on a field, a button, a list line or a table control's cell as F2. Where F2
 * is bound to a function that writes ("Post (F2)"), the double-click is that write, as {"do":"key","key":2} is
 * (G3 trust-boundary audit). Synthetic screens in the reader's full format: no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action } from "../../src/core/types.js";
import { assessAction } from "../../src/webgui/assess.js";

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

const EN = { language: "EN" };
const rate = (action: Action, view = POST) => assessAction(action, view, [], EN);
const off = policyFromEnv({ SAP_WRITE: "off" });

const SENDS_F2: [string, Action, string][] = [
  ["a double-click on a read-only field", { do: "dblclick", id: "wnd[0]/usr/txtZITEM-BELNR" }, POST],
  ['a double-click on the "Display" button', { do: "dblclick", id: "wnd[0]/tbar[1]/btn[5]" }, POST],
  ["a double-click on a table control's cell, by its id", { do: "dblclick", id: `${TABLE}/txtZITEM-POSNR[0,0]` }, POST],
  ["a double-click on a table control's cell, by row and column", { do: "dblclick", id: TABLE, row: 0, col: "Item" }, POST],
  ['"grid" on a table control\'s cell', { do: "grid", id: TABLE, row: 0, col: "Item" }, POST],
  // reader.ts rowCellAction double-clicks a table control's cell for every "how" but select and cell.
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
