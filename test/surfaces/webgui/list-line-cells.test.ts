/**
 * SAP-247: after an f4 that left its value help open ("choose a row in it"), the agent chose the row by a cell the
 * line does not have (field test 090f, SE38's personal value list, ECC and S/4: `usr/lbl[0,4]`, `usr/lbl[1,8]`, where
 * the lines have cells in columns 2 and 35). The refusal said the cell is not on the screen and to look again; both runs
 * looked again, then chose `usr/lbl[2,4]` / `usr/lbl[2,8]`, which ran. Now the refusal names the line's cells. The
 * refusal itself stays: the server cannot judge a cell it did not read. Synthetic view, no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { Action } from "../../../src/core/types.js";
import { assessAction } from "../../../src/surfaces/webgui/assess.js";

const off = policyFromEnv({ SAP_WRITE: "off" });

const VIEW = [
  "TRANSACTION SE38  PROGRAM SAPLWBABAP  SCREEN 100  SYSTEM XYZ (100)",
  'WINDOW wnd[0]  "ABAP Editor: Initial Screen"',
  "wnd[0]/tbar[0]/okcd  command-field",
  'wnd[0]/usr/ctxtRS38M-PROGRAMM  field  Program = ""  (edit)  (f4)',
  "wnd[0]/usr/radRS38M-FUNC_EDIT  radio  [x] Source Code",
  'WINDOW wnd[1]  "Input Help Personal Value List"',
  "wnd[1]/usr  list  6 rows (visible 6)",
  "wnd[1]/usr/lbl[0,0]  label  Last Object Selected",
  "wnd[1]/usr/lbl[2,2]  label  Program",
  "wnd[1]/usr/lbl[35,2]  label  Short description",
  "wnd[1]/usr/lbl[2,4]  label  ZREPORT01",
  "wnd[1]/usr/lbl[35,4]  label  Inbound Processing of Test Documents Ready for Passing",
  "wnd[1]/usr/lbl[2,5]  label  ZREPORT02",
  "wnd[1]/usr/lbl[35,5]  label  Display Test Parameters",
  "wnd[1]/tbar[0]/btn[0]  button  Accept (Enter)",
  "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
].join("\n");

const rate = (a: Action) => assessAction(a, VIEW, [], { language: "EN" });

describe("SAP-247: a list cell the line does not have names the line's cells", () => {
  test("select usr/lbl[0,4]: still refused, and the refusal names usr/lbl[2,4] and usr/lbl[35,4]", () => {
    const a: Action = { do: "select", id: "usr/lbl[0,4]" };
    const v = rate(a);
    expect(v.risk).toBe("commit");
    expect(v.reason).toContain("not on the screen the server read");
    // A text longer than 30 characters: the id alone, never a cut text (a masked value would let its start out).
    expect(v.reason).toContain('row 4 has usr/lbl[2,4] "ZREPORT01", usr/lbl[35,4])');
    expect(decide(off, a, v).run).toBe(false);
  });
  test("the id as it was written: a full id gets full ids", () => {
    expect(rate({ do: "select", id: "wnd[1]/usr/lbl[1,5]" }).reason).toContain('row 5 has wnd[1]/usr/lbl[2,5] "ZREPORT02"');
  });
  test("two-way: the cells it names run with writes off, the double-click that chooses the line too", () => {
    for (const a of [
      { do: "select", id: "usr/lbl[2,4]" },
      { do: "dblclick", id: "usr/lbl[2,4]" },
      { do: "press", id: "wnd[1]/tbar[0]/btn[0]" },
    ] as Action[])
      expect([a, decide(off, a, rate(a))]).toEqual([a, { run: true }]);
  });
  test("a line with no cells, or an id that is no list cell: the refusal as before", () => {
    const none = rate({ do: "select", id: "usr/lbl[0,3]" });
    expect(none.reason).toContain("not on the screen the server read");
    expect(none.reason).not.toContain("row 3 has");
    expect(rate({ do: "press", id: "btnGHOST" }).reason).not.toContain(" has ");
  });
});
