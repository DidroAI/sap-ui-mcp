/**
 * Web GUI: the reader turns "click" on a button into its press, on a tab or a radio button into its select,
 * and on a read-only cell of a table control into the select of its row. The guard judges each click as the
 * action the reader runs, so SAP_WRITE=off refuses a click exactly where it refuses that action.
 * Synthetic screens in the reader's full format: no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action } from "../../src/core/types.js";
import { assessAction } from "../../src/webgui/assess.js";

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

const EN = { language: "EN" };
const off = policyFromEnv({ SAP_WRITE: "off" });
const verdict = (a: Action) => decide(off, a, assessAction(a, SCREEN, [], EN));
const risk = (a: Action) => assessAction(a, SCREEN, [], EN).risk;

describe('SAP_WRITE=off: "click" is judged as what the reader runs', () => {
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
