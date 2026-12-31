/**
 * Web GUI: the forms of a call its answers name, taken as meant (bench M5, about 60 failed calls): a table's column by
 * its id with "row", a click or press on a grid, a tree, a list's cell or a field, a table's cell that takes no input, a
 * value help's Cancel as SAP GUI's btn[12], a button by its text (as a press, and as a key). Each mapping is judged as
 * the action it becomes (assess.ts meantAction, taken by assessAction and by the reader's act): both ways here, on text
 * fixtures; the browser tests (controls-late.test.ts) check what the page gets. Synthetic screens, no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { ActionError, type Action } from "../../../src/core/types.js";
import { type AssessContext, assessAction, meantAction } from "../../../src/surfaces/webgui/assess.js";
import { closestTo, resolveIn } from "../../../src/surfaces/webgui/screen.js";

const T = "wnd[0]/usr/subSUBSCREEN_TC:SAPMV45A:4900/tblSAPMV45ATCTRL_U_ERF_AUFTRAG";
const V = "wnd[1]/usr/tblSAPLMGMMTC_VIEW";
const G = "wnd[0]/usr/cntlGRID1/shellcont/shell";
const TREE = "wnd[0]/usr/cntlTREE/shellcont/shell";

const ITEMS = [
  "TRANSACTION VA01  PROGRAM SAPMV45A  SCREEN 4001",
  'WINDOW wnd[0]  "Create Standard Order: Overview"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[1]/btn[20]  button  Post Goods Issue (Shift+F8)",
  "wnd[0]/tbar[1]/btn[5]  button  Display Log (F5)",
  'wnd[0]/usr/ctxtVBAK-AUART  field  Order Type = "OR"  (edit)',
  'wnd[0]/usr/txtVBAK-NAME  field  Name = "Example"  (read-only)',
  `${T}  table  rows 10 (visible 2); rows can be selected; columns on screen: 0-2; columns: Item | Material | Order Quantity`,
  `${T}/txtVBAP-POSNR[0,0]  field   = "10"  (read-only)`,
  `${T}/ctxtRV45A-MABNR[1,0]  field   = "M-01"  (edit)`,
  `${T}/txtRV45A-KWMENG[2,0]  field   = "1"  (edit)`,
  `${T}/txtVBAP-POSNR[0,1]  field   = "20"  (read-only)`,
  `${T}/ctxtRV45A-MABNR[1,1]  field   = ""  (edit)`,
  `${T}/txtRV45A-KWMENG[2,1]  field   = ""  (edit)`,
  `${G}  grid  2 rows; rows can be selected; columns: VBELN=Document | WERKS=Plant`,
  "  row 0: 4711 | 1000",
  "  row 1: 4712 | 1010",
  `${TREE}  tree  3 nodes shown`,
  "  [-] Sales Documents  {node 5}",
  "    Detailed Analysis  {node 6}",
  "    Detailed Analysis (old)  {node 7}",
].join("\n");

/** The same screen where F2 posts: a double-click on a table control's cell is F2 to SAP. */
const F2_POSTS = ITEMS.replace("wnd[0]/tbar[1]/btn[5]  button  Display Log (F5)", "wnd[0]/tbar[1]/btn[2]  button  Post (F2)");

/** MM02's Select View(s): the views drawn as labels, the table scrolled to its row 7. */
const VIEWS = [
  "TRANSACTION MM02  PROGRAM SAPLMGMM  SCREEN 0060",
  'WINDOW wnd[0]  "Change Material (Initial Screen)"',
  "wnd[0]/tbar[0]/okcd  command-field",
  'WINDOW wnd[1]  "Select View(s)"',
  `${V}  table  rows 12 (visible 2, first 7); rows can be selected; columns on screen: 0; columns: View`,
  `${V}/txtMSICHTAUSW-DYTXT[0,0]  label  Accounting 1`,
  `${V}/txtMSICHTAUSW-DYTXT[0,1]  label  Accounting 2`,
  "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)",
].join("\n");

/** A classic list in a popup (Partner selection), and MM60's value help (no btn[12], its own Cancel). */
const LIST = [
  "TRANSACTION VA01  PROGRAM SAPMV45A  SCREEN 4001",
  'WINDOW wnd[0]  "Create Standard Order: Overview"',
  "wnd[0]/tbar[0]/btn[12]  button  Cancel (Escape)",
  'WINDOW wnd[1]  "Partner selection"',
  "wnd[1]/usr  list  all rows shown",
  "wnd[1]/usr/lbl[4,5]  label  1000 Example Trading",
  "wnd[1]/usr/lbl[4,6]  label  1010 Example Trading (Shipping)",
].join("\n");
const VALUE_HELP = [
  "TRANSACTION MM60  PROGRAM RMMVRZ00  SCREEN 1000",
  'WINDOW wnd[0]  "Materials List"',
  "wnd[0]/tbar[0]/btn[12]  button  Cancel (Escape)",
  "wnd[0]/tbar[0]/btn[0]  button  Other Document (Enter)",
  'WINDOW wnd[1]  "Material Number (1)"',
  "wnd[1]/shell/critcol  tab  Restrictions",
  "wnd[1]/shell/gridRESULT  grid  2 rows; columns: MATNR=Material",
  "  row 0: M-01",
  "wnd[1]/shell/btnSEARCH  button  Find",
  "wnd[1]/shell/tbar/btnCLOSE  button  Cancel",
].join("\n");

const EN: AssessContext = { language: "EN" };
const judged = (a: Record<string, unknown>, view = ITEMS) => assessAction(a as Action, view, [], EN);
const meant = (a: Record<string, unknown>, view = ITEMS) => meantAction(view, a as Action);

describe("a table's column by its id, with a row: that table's cell (F1)", () => {
  test("set, combo, check, focus, dblclick, press and click with the column's id and a row", () => {
    for (const verb of ["set", "combo", "check", "focus", "dblclick"])
      expect(meant({ do: verb, id: "ctxtRV45A-MABNR", row: 0, value: "M-02" }).action).toEqual({ do: verb, id: T, row: 0, col: "RV45A-MABNR", value: "M-02" });
    // A press or a click on the cell puts the cursor there, as SAP GUI does.
    for (const verb of ["press", "click"]) expect(meant({ do: verb, id: "txtRV45A-KWMENG", row: 1 }).action).toEqual({ do: "grid", id: T, row: 1, col: "RV45A-KWMENG", how: "cell" });
    // The column of another prefix (txt for ctxt) is the same field; a cell's own id, or a row missing, are left as written.
    expect(meant({ do: "set", id: "txtRV45A-MABNR", row: 0 }).action).toMatchObject({ id: T, col: "RV45A-MABNR" });
    expect(meant({ do: "set", id: "ctxtRV45A-MABNR[1,0]", row: 1 }).action).toEqual({ do: "set", id: "ctxtRV45A-MABNR[1,0]", row: 1 });
    expect(meant({ do: "set", id: "ctxtRV45A-MABNR" }).action).toEqual({ do: "set", id: "ctxtRV45A-MABNR" });
  });
  test("judged as the cell's action: set and check change input, a dblclick is F2 (refused where F2 posts)", () => {
    expect(judged({ do: "set", id: "ctxtRV45A-MABNR", row: 0, value: "M-02" }).risk).toBe("navigate");
    expect(judged({ do: "dblclick", id: "ctxtRV45A-MABNR", row: 0 }).risk).toBe("navigate");
    expect(judged({ do: "dblclick", id: "ctxtRV45A-MABNR", row: 0 }, F2_POSTS).risk).toBe("commit");
    expect(judged({ do: "dblclick", id: T, row: 0, col: "RV45A-MABNR" }, F2_POSTS).risk).toBe("commit");
  });
});

describe("press and click on a table control with a row (as SAP GUI)", () => {
  test("no column: the row selected; with one: the cursor on the cell; how double: the cell double-clicked", () => {
    expect(meant({ do: "click", id: T, row: 1 }).action).toEqual({ do: "select", id: T, row: 1 });
    expect(meant({ do: "press", id: T, row: 1, col: "Material" }).action).toEqual({ do: "grid", id: T, row: 1, col: "Material", how: "cell" });
    expect(meant({ do: "click", id: T, row: 1, col: "Material", how: "double" }).action).toEqual({ do: "grid", id: T, row: 1, col: "Material", how: "double" });
  });
  test("two ways: judged as that grid action, so a double-click stays F2", () => {
    expect(judged({ do: "click", id: T, row: 1, col: "Material" }, F2_POSTS)).toEqual(judged({ do: "grid", id: T, row: 1, col: "Material", how: "cell" }, F2_POSTS));
    expect(judged({ do: "click", id: T, row: 1, col: "Material" }, F2_POSTS).risk).toBe("navigate");
    expect(judged({ do: "click", id: T, row: 1, col: "Material", how: "double" }, F2_POSTS).risk).toBe("commit");
    expect(judged({ do: "click", id: T, row: 1, col: "Material", how: "double" }, F2_POSTS)).toEqual(judged({ do: "grid", id: T, row: 1, col: "Material", how: "double" }, F2_POSTS));
  });
});

describe("click and press on an ALV grid, a tree, a list's cell, a field (F2)", () => {
  test("a grid with a row: the grid action, how as given, else cell with a column and select without", () => {
    expect(meant({ do: "click", id: "cntlGRID1/shellcont/shell", row: 1 }).action).toEqual({ do: "grid", id: G, row: 1, how: "select" });
    expect(meant({ do: "press", id: G, row: 0, col: "WERKS" }).action).toEqual({ do: "grid", id: G, row: 0, col: "WERKS", how: "cell" });
    expect(meant({ do: "click", id: G, row: 0, how: "select", col: "WERKS" }).action).toEqual({ do: "grid", id: G, row: 0, col: "WERKS", how: "select" });
    // Without a row it stays a click (the reader answers with the grid's call).
    expect(meant({ do: "click", id: G }).action).toEqual({ do: "click", id: G });
  });
  test("two ways: a click on a grid is judged as its grid action", () => {
    for (const how of [undefined, "select", "cell", "double"]) {
      const click = { do: "click", id: G, row: 0, col: "VBELN", ...(how ? { how } : {}) };
      expect(judged(click)).toEqual(judged({ do: "grid", id: G, row: 0, col: "VBELN", how: how ?? "cell" }));
      expect(judged(click, F2_POSTS)).toEqual(judged({ do: "grid", id: G, row: 0, col: "VBELN", how: how ?? "cell" }, F2_POSTS));
    }
  });
  test("a tree with a node, or a value that names one node by its key or its whole text: a tree select", () => {
    expect(meant({ do: "click", id: TREE, node: "6" }).action).toEqual({ do: "tree", id: TREE, node: "6", how: "select" });
    expect(meant({ do: "click", id: "cntlTREE/shellcont/shell", value: "Detailed Analysis" }).action).toEqual({ do: "tree", id: TREE, node: "6", how: "select" });
    expect(meant({ do: "press", id: TREE, value: "node 7" }).action).toEqual({ do: "tree", id: TREE, node: "7", how: "select" });
    // A text no node has, or a part of one, names none.
    expect(meant({ do: "click", id: TREE, value: "Detailed" }).action).toEqual({ do: "click", id: TREE, value: "Detailed" });
    expect(judged({ do: "click", id: TREE, value: "Detailed Analysis" })).toEqual(judged({ do: "tree", id: TREE, node: "6", how: "select" }));
  });
  test("a click on a cell of a classic list is the press the reader gives it, judged as F2 on a hotspot", () => {
    expect(meant({ do: "click", id: "wnd[1]/usr/lbl[4,6]" }, LIST).action).toEqual({ do: "press", id: "wnd[1]/usr/lbl[4,6]" });
    expect(judged({ do: "click", id: "wnd[1]/usr/lbl[4,6]" }, LIST)).toEqual(judged({ do: "press", id: "wnd[1]/usr/lbl[4,6]" }, LIST));
    // Where F2 posts, a press on a list's cell (a hotspot runs F2) is refused, as the list's line by its number is.
    const posts = `${LIST}\nwnd[1]/tbar[0]/btn[2]  button  Post (F2)`;
    expect(judged({ do: "press", id: "wnd[1]/usr/lbl[4,6]" }, posts).risk).toBe("commit");
    expect(judged({ do: "click", id: "wnd[1]/usr/lbl[4,6]" }, posts).risk).toBe("commit");
    expect(judged({ do: "select", id: "wnd[1]/usr/lbl[4,6]" }, posts).risk).toBe("commit");
  });
  test("a field that takes input gets the cursor; a read-only one stays a click (the reader refuses it)", () => {
    expect(meant({ do: "click", id: "ctxtVBAK-AUART" }).action).toEqual({ do: "focus", id: "wnd[0]/usr/ctxtVBAK-AUART" });
    expect(meant({ do: "press", id: "ctxtRV45A-MABNR[1,0]" }).action).toEqual({ do: "focus", id: `${T}/ctxtRV45A-MABNR[1,0]` });
    expect(meant({ do: "click", id: "txtVBAK-NAME" }).action).toEqual({ do: "click", id: "txtVBAK-NAME" });
    expect(judged({ do: "click", id: "ctxtVBAK-AUART" }).risk).toBe("read");
  });
});

describe("a table's cell that takes no input: its row (F5, MM02 Select View(s))", () => {
  test("check and click on a label cell select its row, counted from the table's first row", () => {
    expect(meant({ do: "check", id: `${V}[0,1]` }, VIEWS)).toEqual({ action: { do: "select", id: V, row: 8 }, note: " (the row of txtMSICHTAUSW-DYTXT[0,1], which is no checkbox)" });
    expect(meant({ do: "check", id: "txtMSICHTAUSW-DYTXT[0,1]", value: false }, VIEWS).action).toEqual({ do: "select", id: V, row: 8, value: false });
    expect(meant({ do: "click", id: "txtMSICHTAUSW-DYTXT[0,1]" }, VIEWS).action).toEqual({ do: "select", id: V, row: 8 });
    expect(meant({ do: "click", id: `${T}/txtVBAP-POSNR[0,1]` }).action).toEqual({ do: "select", id: T, row: 1 });
    // A cell that takes input is no row: a click puts the cursor in it.
    expect(meant({ do: "click", id: `${T}/txtRV45A-KWMENG[2,1]` }).action).toEqual({ do: "focus", id: `${T}/txtRV45A-KWMENG[2,1]` });
  });
  test("a press on such a cell selects its row too where the table's rows can be selected (as SAP GUI); else it stays a press", () => {
    expect(meant({ do: "press", id: "txtMSICHTAUSW-DYTXT[0,1]" }, VIEWS)).toEqual({ action: { do: "select", id: V, row: 8 }, note: " (the press on its cell wnd[1]/usr/tblSAPLMGMMTC_VIEW/txtMSICHTAUSW-DYTXT[0,1])" });
    expect(judged({ do: "press", id: "txtMSICHTAUSW-DYTXT[0,1]" }, VIEWS)).toEqual(judged({ do: "select", id: V, row: 8 }, VIEWS));
    const noSelector = VIEWS.replace("; rows can be selected", "; no row selector");
    expect(meant({ do: "press", id: "txtMSICHTAUSW-DYTXT[0,1]" }, noSelector).action).toEqual({ do: "press", id: "txtMSICHTAUSW-DYTXT[0,1]" });
  });
  test("judged as that row select", () => {
    expect(judged({ do: "click", id: "txtMSICHTAUSW-DYTXT[0,1]" }, VIEWS)).toEqual(judged({ do: "select", id: V, row: 8 }, VIEWS));
    expect(judged({ do: "check", id: "txtMSICHTAUSW-DYTXT[0,1]" }, VIEWS).risk).toBe("navigate");
  });
});

describe("a value help: SAP GUI's btn[12] is its Cancel, a button by its text, closest in the window in front (F9)", () => {
  test("wnd[1]/tbar[0]/btn[12] on a value help without it: its btnCLOSE, judged as that press", () => {
    expect(meant({ do: "press", id: "wnd[1]/tbar[0]/btn[12]" }, VALUE_HELP)).toEqual({ action: { do: "press", id: "wnd[1]/shell/tbar/btnCLOSE" }, note: " (the value help's Cancel: it has no btn[12])" });
    expect(judged({ do: "press", id: "wnd[1]/tbar[0]/btn[12]" }, VALUE_HELP)).toEqual(judged({ do: "press", id: "wnd[1]/shell/tbar/btnCLOSE" }, VALUE_HELP));
    expect(judged({ do: "press", id: "wnd[1]/tbar[0]/btn[12]" }, VALUE_HELP).risk).toBe("navigate");
    // Not a value help in front (the list popup): nothing is read into it.
    expect(meant({ do: "press", id: "wnd[1]/tbar[0]/btn[12]" }, LIST).action).toEqual({ do: "press", id: "wnd[1]/tbar[0]/btn[12]" });
  });
  test("a press whose id is the text of one button of the window in front: that button", () => {
    expect(meant({ do: "press", id: "Find" }, VALUE_HELP).action).toEqual({ do: "press", id: "wnd[1]/shell/btnSEARCH" });
    // A text of a button behind the popup is not taken: the popup covers it.
    expect(meant({ do: "press", id: "Other Document" }, VALUE_HELP).action).toEqual({ do: "press", id: "Other Document" });
  });
});

describe("the closest ids of an answer: in the window in front only, never one a popup covers (F9)", () => {
  test("a numbered button of a popup that has none: the popup's buttons, not the main window's", () => {
    expect(closestTo(VALUE_HELP, "wnd[1]/tbar[0]/btn[0]")).toEqual(["btnSEARCH (Find)", "btnCLOSE (Cancel)"]);
    expect(closestTo(VALUE_HELP, "btn[12]").join(" ")).not.toContain("Escape");
    // Without a popup, the main window's as before.
    expect(closestTo(ITEMS, "ctxtRV45A-MABNRX")[0]).toBe("ctxtRV45A-MABNR[1,0]");
  });
});

describe("a tab as its strip and a tail; a grid's toolbar button by a container path (F10)", () => {
  const TABS = [
    "TRANSACTION VA01  PROGRAM SAPMV45A  SCREEN 4001",
    'WINDOW wnd[0]  "Create Standard Order: Overview"',
    "wnd[0]/usr/tabsTAXI_TABSTRIP_OVERVIEW/tabpT\\01  tab  Sales (selected)",
    "wnd[0]/usr/tabsTAXI_TABSTRIP_OVERVIEW/tabpT\\02  tab  Item Overview",
    "wnd[0]/usr/cntlSORT/shell  grid  1 rows; columns: A=Col A",
    "  row 0: a",
    "wnd[0]/usr/cntlSORT/shell/tbar/btn&DETAIL  button  Details",
  ].join("\n");
  test("resolved as the reader resolves it, and judged as that tab or button", () => {
    expect(resolveIn(TABS, "tabsTAXI_TABSTRIP_OVERVIEW\\02")).toBe("wnd[0]/usr/tabsTAXI_TABSTRIP_OVERVIEW/tabpT\\02");
    expect(resolveIn(TABS, "cntlSORT/shell/toolbar/btn&DETAIL")).toBe("wnd[0]/usr/cntlSORT/shell/tbar/btn&DETAIL");
    expect(judged({ do: "select", id: "tabsTAXI_TABSTRIP_OVERVIEW\\02" }, TABS)).toEqual(judged({ do: "select", id: "wnd[0]/usr/tabsTAXI_TABSTRIP_OVERVIEW/tabpT\\02" }, TABS));
    expect(judged({ do: "press", id: "cntlSORT/shell/toolbar/btn&DETAIL" }, TABS)).toEqual(judged({ do: "press", id: "wnd[0]/usr/cntlSORT/shell/tbar/btn&DETAIL" }, TABS));
  });
  test("a tail that fits no tab: the strip's tabs as the closest", () => {
    expect(closestTo(TABS, "tabsTAXI_TABSTRIP_OVERVIEW\\09")).toEqual(["tabpT\\01 (Sales)", "tabpT\\02 (Item Overview)"]);
  });
});

describe("a key written as a button's text: a press of that button, judged as the press (F12)", () => {
  test("the one button of the window in front with that text", () => {
    expect(meant({ do: "key", key: "Post Goods Issue" })).toEqual({ action: { do: "press", id: "wnd[0]/tbar[1]/btn[20]" }, note: ' (the button "Post Goods Issue")' });
    expect(judged({ do: "key", key: "Post Goods Issue" })).toEqual(judged({ do: "press", id: "wnd[0]/tbar[1]/btn[20]" }));
    expect(judged({ do: "key", key: "Post Goods Issue" }).risk).toBe("commit");
    expect(judged({ do: "key", key: "Display Log" }).risk).toBe("navigate");
    // A key's name stays a key.
    expect(meant({ do: "key", key: "F5" }).action).toEqual({ do: "key", key: "F5" });
  });
  test("a text no button has: refused with what to send instead, nothing judged as a key", () => {
    expect(() => judged({ do: "key", key: "Release Order" })).toThrow(ActionError);
    expect(() => judged({ do: "key", key: "Release Order" })).toThrow('"Release Order" is no key, and no one button of the window in front has that text');
  });
});
