import { describe, expect, test } from "bun:test";
import { compact } from "../../../src/view/compact.js";
import { asJudged, decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { Action } from "../../../src/core/types.js";
import { type AssessContext, assessAction, findControl, keyName, parseView, popupButton, toolbarButtonIn } from "../../../src/surfaces/webgui/assess.js";
import { resolveIn } from "../../../src/surfaces/webgui/screen.js";
import type { MenuEntry } from "../../../src/surfaces/webgui/page/menus.js";

// Synthetic screens in the reader's full format: no SAP data.
const EDIT = [
  "TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Change Synthetic Order: Overview"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
  "wnd[0]/tbar[1]/btn[8]  button  Execute (F8)",
  "wnd[0]/tbar[1]/btn[13]  button  Adjust (Shift+F1)",
  "wnd[0]/tbar[1]/btn[14]  button  Delete (Shift+F2)",
  "wnd[0]/tbar[1]/btn[20]  button  Release  (Release order (Shift+F8))",
  'wnd[0]/usr/ctxtZHDR-TYPE  field  Order Type = "AB"  (edit)',
  "wnd[0]/usr/chkZHDR-DONE  checkbox  [ ] Complete",
  'wnd[0]/usr/cmbZHDR-BLOCK  dropdown  Block = "" ',
  "wnd[0]/usr/tabsTS/tabpT\\01  tab  Sales (selected)",
  "wnd[0]/usr/tabsTS/tabpT\\02  tab  Shipping",
  "wnd[0]/usr/btnBT_DETAIL  button  Display item details",
  "wnd[0]/usr/btnBT_DEL  button  Delete item",
  "wnd[0]/usr/btnBT_POST  button  Post",
  "wnd[0]/usr/btnBT_CANC  button  Cancel document",
  "wnd[0]/usr/btnBT_STAT  button  Change status",
  "wnd[0]/usr/btnBT_SICH  button  Sichern",
  "wnd[0]/usr/cntlGRID/shellcont/shell  grid  1 rows; columns: A=Col A",
  "  row 0: a",
  "wnd[0]/usr/cntlGRID/shellcont/shell/&MB_FILTER  button  Set Filter",
  "wnd[0]/usr/cntlHTML/shellcont/shell  html-viewer",
  "wnd[0]/usr/cntlHTML/shellcont/shell/html[1]  link  Approve request",
  "wnd[0]/usr/cntlHTML/shellcont/shell/html[2]  link  Show details",
  "wnd[0]/sbar  status  S: Document was saved",
  "wnd[0]/mbar  menubar  Order {menu[0]}, Edit {menu[1]}",
].join("\n");

const MENUS: MenuEntry[] = [
  { sid: "wnd[0]/mbar/menu[0]/menu[0]", text: "Display", key: "" },
  { sid: "wnd[0]/mbar/menu[0]/menu[1]", text: "Save", key: "CTRL_S" },
  { sid: "wnd[0]/mbar/menu[0]/menu[2]", text: "Delete", key: "" },
  { sid: "wnd[0]/mbar/menu[1]/menu[0]", text: "Reverse document", key: "CTRL_F9" },
  { sid: "wnd[0]/mbar/menu[1]/menu[1]", text: "Incompletion log", key: "CTRL_F8" },
];

const SAVE_POPUP = [
  ...EDIT.split("\n"),
  'WINDOW wnd[1]  "Exit Order Processing"',
  "wnd[1]/usr/txtSPOP-TEXTLINE1  label  Do you wish to save your data",
  "wnd[1]/usr/txtSPOP-TEXTLINE2  label  first?",
  "wnd[1]/usr/btnSPOP-OPTION1  button  Yes",
  "wnd[1]/usr/btnSPOP-OPTION2  button  No",
  "wnd[1]/usr/btnSPOP-OPTION_CAN  button  Cancel",
].join("\n");

const INFO_POPUP = [
  ...EDIT.split("\n"),
  'WINDOW wnd[1]  "Information"',
  "wnd[1]/usr/txtMESSTXT1  label  The document was saved and posted",
  "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)",
].join("\n");

const EN = { language: "EN" };
const risk = (action: Action, view = EDIT, menus = MENUS, ctx: AssessContext = EN) => assessAction(action, view, menus, ctx).risk;
const reason = (action: Action, view = EDIT, menus = MENUS, ctx: AssessContext = EN) => assessAction(action, view, menus, ctx).reason;

// The screens of the reading probe, synthetic: an entry screen, a tree, an ALV list with its toolbar, a value help.
const ENTRY = [
  "TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 101  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Create Synthetic Order: Initial Screen"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[0]  button  Enter (Enter)",
  "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  'wnd[0]/usr/ctxtZHDR-TYPE  field  Order Type = ""  (edit)',
  'wnd[0]/usr/cmbZHDR-BLOCK  dropdown  Block = ""   options: 01:Credit, 02:Other',
  "wnd[0]/usr/tabsTS/tabpT\\01  tab  Sales (selected)",
  "wnd[0]/usr/tabsTS/tabpT\\02  tab  Shipping",
  "wnd[0]/usr/cntlTREE/shellcont/shell  tree  2 nodes shown",
  "  [+] Objects  {node 1}",
  "    Program  {node 2}",
  "wnd[0]/mbar  menubar  Order {menu[0]}",
].join("\n");

const LIST = [
  "TRANSACTION ZT05  PROGRAM SAPLSLVC_FULLSCREEN  SCREEN 500  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "List of Synthetic Orders"',
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[0]/btn[71]  button  Find (Ctrl+F)",
  "wnd[0]/tbar[0]/btn[82]  button  Next page (Page Down)",
  "wnd[0]/tbar[1]/btn[2]  button  Details (F2)",
  "wnd[0]/tbar[1]/btn[28]  button  Sort in ascending order (Ctrl+F4)",
  "wnd[0]/tbar[1]/btn[29]  button  Set filter (Ctrl+F5)",
  "wnd[0]/tbar[1]/btn[33]  button  Choose layout... (Ctrl+F9)",
  "wnd[0]/tbar[1]/btn[36]  button  Save layout... (Ctrl+F12)",
  "wnd[0]/tbar[1]/btn[46]  button  Print preview (Ctrl+Shift+F10)",
  "wnd[0]/tbar[1]/btn[9]  button  Mail recipient (F9)",
  "wnd[0]/usr/cntlGRID1/shellcont/shell  grid  2 rows; columns: VBELN=Doc | NETWR=Net value",
  "  row 0: 4711 | 10.00",
  "  row 1: 4712 | 20.00",
  "wnd[0]/usr/cntlGRID1/shellcont/shell/&DETAIL  button  Details",
  "wnd[0]/usr/cntlGRID1/shellcont/shell/&MB_FILTER  button  Set Filter",
  "wnd[0]/usr/cntlGRID1/shellcont/shell/&DELETE_FILTER  button  Delete Filter",
  "wnd[0]/usr/cntlGRID1/shellcont/shell/&SORT_ASC  button  Sort in Ascending Order",
  "wnd[0]/usr/cntlGRID1/shellcont/shell/&FIND  button  Find",
  "wnd[0]/usr/cntlGRID1/shellcont/shell/&PRINT_BACK_PREVIEW  button  Print Preview",
  "wnd[0]/usr/cntlGRID1/shellcont/shell/&LOCAL&DELETE_ROW  button  Delete Row",
  "wnd[0]/usr/cntlGRID1/shellcont/shell/ZPOST  button  Do it",
].join("\n");

const F4 = [
  ...ENTRY.split("\n"),
  'WINDOW wnd[1]  "Delivery Block (1) 3 Entries found"',
  "wnd[1]/usr/lbl[1,1]  label  Type",
  "wnd[1]/usr/lbl[1,3]  label  01",
  "wnd[1]/usr/lbl[5,3]  label  Release pending",
  "wnd[1]/tbar[0]/btn[0]  button  Copy (Enter)",
  "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
].join("\n");

describe("assess: Save", () => {
  test("key 11, Ctrl+S, okcode /11 and SAVE, and the Save button are commits", () => {
    expect(risk({ do: "key", key: 11 })).toBe("commit");
    expect(risk({ do: "key", key: "Control+s" })).toBe("commit");
    expect(risk({ do: "okcode", value: "/11" })).toBe("commit");
    expect(risk({ do: "okcode", value: "SAVE" })).toBe("commit");
    expect(risk({ do: "okcode", value: "=SICH" })).toBe("commit");
    expect(risk({ do: "press", id: "wnd[0]/tbar[0]/btn[11]" })).toBe("commit");
  });
  test("the reason names what was found", () => {
    expect(reason({ do: "press", id: "wnd[0]/tbar[0]/btn[11]" })).toContain('"Save (Ctrl+S)"');
    expect(reason({ do: "okcode", value: "/11" })).toContain("okcode /11");
  });
  test("Save is a commit even on a screen that shows no Save button", () => {
    expect(risk({ do: "key", key: 11 }, "TRANSACTION X  PROGRAM Y  SCREEN 1", [])).toBe("commit");
  });
});

describe("assess: buttons fail closed", () => {
  test("a button whose text or tooltip means save, post, delete, release... is a commit", () => {
    for (const id of ["btnBT_DEL", "btnBT_POST", "btnBT_CANC", "btnBT_STAT", "btnBT_SICH", "wnd[0]/tbar[1]/btn[14]", "wnd[0]/tbar[1]/btn[20]"])
      expect([id, risk({ do: "press", id })]).toEqual([id, "commit"]);
  });
  test('"click" on a button is judged as its press: the reader presses it (SAP_WRITE=off refuses it)', () => {
    for (const id of ["btnBT_DEL", "btnBT_POST", "wnd[0]/tbar[1]/btn[13]", "btnBT_DETAIL"]) expect([id, risk({ do: "click", id })]).toEqual([id, risk({ do: "press", id })]);
    expect(risk({ do: "click", id: "btnBT_DEL" })).toBe("commit");
  });
  test('"click" on a read-only cell of a table control (the reader selects its row) does not write', () => {
    const view = [...EDIT, "wnd[1]/usr/tblZVIEW  table  rows 3 (visible 3)", 'wnd[1]/usr/tblZVIEW/txtZV-TEXT[0,1]  field  View = "Sales"  (read-only)'].join("\n");
    expect(risk({ do: "click", id: "txtZV-TEXT[0,1]" }, view)).toBe(risk({ do: "select", id: "tblZVIEW", row: 1 }, view));
  });
  test("a button that is not known to be safe is a commit, and the reason says so", () => {
    expect(risk({ do: "press", id: "wnd[0]/tbar[1]/btn[8]" })).toBe("navigate"); // Execute (F8): safe by choice, see SAFE_VKEYS
    expect(risk({ do: "press", id: "wnd[0]/tbar[1]/btn[13]" })).toBe("commit");
    expect(reason({ do: "press", id: "wnd[0]/tbar[1]/btn[13]" })).toContain("not known to be safe");
    expect(risk({ do: "press", id: "wnd[0]/tbar[1]/btn[9]" }, LIST)).toBe("commit"); // Mail recipient
    expect(risk({ do: "toolbar", id: "cntlGRID1/shellcont/shell", button: "ZPOST" }, LIST)).toBe("commit");
    expect(risk({ do: "press", id: "html[1]" })).toBe("commit"); // link "Approve request"
  });
  test("a control the view does not show cannot be ruled safe", () => {
    for (const d of ["press", "select", "click", "dblclick"]) expect([d, risk({ do: d, id: "btnNOT_THERE" })]).toEqual([d, "commit"]);
    expect(reason({ do: "press", id: "btnNOT_THERE" })).toContain("not on the screen");
    expect(risk({ do: "toolbar", id: "cntlGRID1/shellcont/shell", button: "ZNOPE" }, LIST)).toBe("commit");
  });
  test("known safe: Back, Exit, Enter, Display, tabs", () => {
    expect(risk({ do: "press", id: "btnBT_DETAIL" })).toBe("navigate"); // "Display item details"
    expect(risk({ do: "press", id: "wnd[0]/tbar[0]/btn[3]" })).toBe("navigate");
    expect(risk({ do: "press", id: "wnd[0]/tbar[0]/btn[15]" })).toBe("navigate");
    expect(risk({ do: "press", id: "wnd[0]/tbar[0]/btn[0]" }, ENTRY)).toBe("navigate");
    expect(risk({ do: "select", id: "tabpT\\02" })).toBe("navigate");
    expect(risk({ do: "press", id: "html[2]" })).toBe("navigate"); // link "Show details"
  });
  test("a display-only list toolbar stays usable", () => {
    for (const n of [3, 71, 82, 2, 28, 29, 46]) expect([n, risk({ do: "press", id: `wnd[0]/tbar[${n === 3 || n === 71 || n === 82 ? 0 : 1}]/btn[${n}]` }, LIST)]).toEqual([n, "navigate"]);
    for (const button of ["&DETAIL", "&MB_FILTER", "&DELETE_FILTER", "&SORT_ASC", "&FIND", "&PRINT_BACK_PREVIEW"])
      expect([button, risk({ do: "toolbar", id: "wnd[0]/usr/cntlGRID1/shellcont/shell", button }, LIST)]).toEqual([button, "navigate"]);
    expect(risk({ do: "press", id: "wnd[0]/usr/cntlGRID1/shellcont/shell/&MB_FILTER" }, LIST)).toBe("navigate");
    // What writes on that toolbar is still a commit.
    expect(risk({ do: "press", id: "wnd[0]/tbar[1]/btn[36]" }, LIST)).toBe("commit"); // Save layout
    expect(risk({ do: "toolbar", id: "wnd[0]/usr/cntlGRID1/shellcont/shell", button: "&LOCAL&DELETE_ROW" }, LIST)).toBe("commit");
    expect(risk({ do: "toolbar", id: "wnd[0]/usr/cntlGRID1/shellcont/shell", button: "&DATA_SAVE" }, LIST)).toBe("commit");
  });
  test("words in a message do not count: only the control acted on does", () => {
    expect(risk({ do: "key", key: 0 })).toBe("navigate"); // the status bar says "saved"
  });
});

// An ALV grid's toolbar as Web GUI names its buttons: "btn" and the function code (field test 2026-12-12, F5).
const ALV = [
  "TRANSACTION ZT06  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Synthetic Certificates"',
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[0]/btn[71]  button  Find (Ctrl+F)",
  "wnd[0]/usr/cntlPK_CTRL/shellcont/shell  grid  2 rows; columns: SUBJECT=Subject",
  "  row 0: CN=A",
  "  row 1: CN=B",
  "wnd[0]/usr/cntlPK_CTRL/shellcont/shell/btn&DETAIL  button  Details",
  "wnd[0]/usr/cntlPK_CTRL/shellcont/shell/btn&SORT_ASC  button  Sort in Ascending Order",
  "wnd[0]/usr/cntlPK_CTRL/shellcont/shell/btn&FIND  button  Find...",
  "wnd[0]/usr/cntlPK_CTRL/shellcont/shell/tbar/dbtn&MB_FILTER  button  Set Filter",
  "wnd[0]/usr/cntlPK_CTRL/shellcont/shell/btn&DELETE_FILTER  button  Delete Filter",
  "wnd[0]/usr/cntlPK_CTRL/shellcont/shell/btn&DATA_SAVE  button  Keep",
  "wnd[0]/usr/cntlPK_CTRL/shellcont/shell/btnZPOST  button  Do it",
  "wnd[0]/usr/cntlPK_CTRL/shellcont/shell/btnZTOGGLE  button  Toggle",
  "wnd[0]/usr/cntlPK_CTRL/shellcont/shell/tbar/dbtn&MB_EXPORT  button  Export",
  "wnd[0]/usr/cntlOTHER/shellcont/shell  grid  1 rows; columns: X=X",
  "  row 0: x",
  "wnd[0]/usr/cntlOTHER/shellcont/shell/btnFIND  button  Search",
  "wnd[0]/usr/cntlOTHER/shellcont/shell/btn&FIND  button  Find",
  // An application's own buttons whose code writes, with the text of a read.
  "wnd[0]/usr/cntlA/shellcont/shell  grid  1 rows; columns: X=X",
  "  row 0: x",
  "wnd[0]/usr/cntlA/shellcont/shell/btnPOST  button  Display",
  "wnd[0]/usr/cntlA/shellcont/shell/btnSAVE  button  Details",
  "wnd[0]/usr/cntlA/shellcont/shell/btnDELETE  button  Show",
  "wnd[0]/usr/cntlA/shellcont/shell/btnRELEASE  button  Refresh",
  "wnd[0]/usr/cntlA/shellcont/shell/btn&DELETE_FILTER  button  Delete Filter",
].join("\n");

describe("assess: a toolbar button by its function code, with or without btn and &, or by its text", () => {
  const GRID = "cntlPK_CTRL/shell";
  const FULL = "wnd[0]/usr/cntlPK_CTRL/shellcont/shell";
  test("DETAIL, SORT_ASC, FIND name the grid's btn&DETAIL...: judged by that code, in any language", () => {
    for (const ctx of [EN, { language: "JA" }])
      for (const button of ["DETAIL", "&DETAIL", "btn&DETAIL", "SORT_ASC", "FIND", "find", "MB_FILTER", "DELETE_FILTER"])
        expect([button, ctx.language, risk({ do: "toolbar", id: GRID, button }, ALV, MENUS, ctx)]).toEqual([button, ctx.language, "navigate"]);
  });
  test("the guard judges the button the reader presses (acted = judged)", () => {
    expect(toolbarButtonIn(ALV, GRID, "DETAIL")).toBe(`${FULL}/btn&DETAIL`);
    expect(toolbarButtonIn(ALV, FULL, "SORT_ASC")).toBe(`${FULL}/btn&SORT_ASC`);
    expect(toolbarButtonIn(ALV, GRID, "MB_FILTER")).toBe(`${FULL}/tbar/dbtn&MB_FILTER`);
    expect(toolbarButtonIn(ALV, GRID, "Details")).toBe(`${FULL}/btn&DETAIL`);
    expect(toolbarButtonIn(ALV, "tbar[0]", "Find")).toBe("wnd[0]/tbar[0]/btn[71]");
    // The full id the reader passes on is judged as the code it carries, not as a code of its own (DELETE in it).
    expect(risk({ do: "toolbar", id: FULL, button: `${FULL}/btn&DELETE_FILTER` }, ALV)).toBe("navigate");
    expect(risk({ do: "toolbar", id: FULL, button: `${FULL}/btn&DATA_SAVE` }, ALV)).toBe("commit");
    expect(risk({ do: "toolbar", id: FULL, button: `${FULL}/btnZTOGGLE` }, ALV, MENUS, { language: "JA" })).toBe("commit");
    // A button by its text is judged as a press of it.
    expect(risk({ do: "toolbar", id: "tbar[0]", button: "Find" }, ALV)).toBe(risk({ do: "press", id: "wnd[0]/tbar[0]/btn[71]" }, ALV));
  });
  test("a press of a standard button under the toolbar's tbar is judged by its code; an application's own by its text", () => {
    const ja = { language: "JA" };
    expect(risk({ do: "press", id: `${FULL}/tbar/dbtn&MB_EXPORT` }, ALV, MENUS, ja)).toBe("navigate"); // opens the export menu
    expect(risk({ do: "press", id: `${FULL}/btn&DATA_SAVE` }, ALV)).toBe("commit");
    expect(risk({ do: "press", id: `${FULL}/btnZTOGGLE` }, ALV)).toBe("commit");
  });
  test("a code that writes, or one not known, stays refused", () => {
    for (const button of ["DATA_SAVE", "btn&DATA_SAVE", "ZPOST", "btnZPOST", "POST", "ZTOGGLE", "Keep", "NOT_THERE"])
      expect([button, risk({ do: "toolbar", id: GRID, button }, ALV, MENUS, { language: "JA" })]).toEqual([button, "commit"]);
    expect(risk({ do: "toolbar", id: GRID, button: "ZPOST" }, ALV)).toBe("commit");
    expect(reason({ do: "toolbar", id: GRID, button: "NOT_THERE" }, ALV)).toContain("which the view does not show");
  });
  test("an application's own button whose code writes stays a commit, whatever its text, by its code or its full id", () => {
    const A = "wnd[0]/usr/cntlA/shellcont/shell";
    for (const code of ["POST", "SAVE", "DELETE", "RELEASE"])
      for (const button of [code, `btn${code}`, `${A}/btn${code}`])
        for (const ctx of [EN, { language: "JA" }])
          expect([button, ctx.language, risk({ do: "toolbar", id: "cntlA/shell", button }, ALV, MENUS, ctx)]).toEqual([button, ctx.language, "commit"]);
    expect(reason({ do: "toolbar", id: "cntlA/shell", button: "POST" }, ALV)).toContain("POST");
    // Its code is no write: a safe one.
    for (const button of ["DELETE_FILTER", "&DELETE_FILTER", `${A}/btn&DELETE_FILTER`])
      expect([button, risk({ do: "toolbar", id: "cntlA/shell", button }, ALV)]).toEqual([button, "navigate"]);
  });
  describe("a button whose function code is a safe one", () => {
    const A = "wnd[0]/usr/cntlA/shellcont/shell";
    const both = (name: string, text: string, ctx: AssessContext = EN) => {
      const view = `${ALV}\n${A}/${name}  button  ${text}`;
      const asked = name.replace(/^d?btn/, "");
      return ([{ do: "toolbar", id: A, button: asked }, { do: "toolbar", id: A, button: `${A}/${name}` }, { do: "press", id: `${A}/${name}` }] as Action[]).map((a) => assessAction(a, view, [], ctx));
    };
    const risks = (name: string, text: string, ctx?: AssessContext) => both(name, text, ctx).map((a) => a.risk);
    test("its words outweigh the code where they write or act, and a plain code says nothing beside other words", () => {
      for (const name of ["btnPICK", "btnE", "btnENTR", "btnBACK", "PICK", "btn&ETA"])
        for (const text of ["Release", "Post Items", "Print  (Print the items (F9))", "Details  (Release the items)"]) expect([name, text, risks(name, text)]).toEqual([name, text, ["commit", "commit", "commit"]]);
      expect(risks("btnPICK", "Settle")).toEqual(["commit", "commit", "commit"]);
    });
    test("with its own words it runs", () => {
      for (const [name, text] of [["btnBACK", "Back"], ["btnPICK", "Details"], ["btn&ETA", "Details  (Details (Ctrl+Shift+F3))"], ["btn&SAL", "Deselect All"], ["btn&PRINT_BACK_PREVIEW", "List Output"], ["btn&ILD", "Delete Filter"]] as const)
        expect([name, text, risks(name, text)]).toEqual([name, text, ["navigate", "navigate", "navigate"]]);
      expect(risks("btn&ETA", "詳細", { language: "JA" })).toEqual(["navigate", "navigate", "navigate"]);
    });
    test("Log Off needs its own switch whatever the code, and is never done together with a save", () => {
      for (const name of ["btnPICK", "btnZOFF", "btn&ETA"]) for (const a of both(name, "Log Off")) expect([name, a]).toEqual([name, expect.objectContaining({ risk: "commit", closes: true })]);
      for (const [name, text] of [["btnZOFF", "Save and Log Off"], ["btnPOST", "Log Off"]] as const) expect(() => both(name, text)).toThrow("and log off at once");
    });
  });
  test("a name that fits two buttons of one toolbar names none, and the refusal says which and what to write", () => {
    expect(toolbarButtonIn(ALV, "cntlOTHER/shell", "FIND")).toBeUndefined();
    expect(risk({ do: "toolbar", id: "cntlOTHER/shell", button: "FIND" }, ALV, MENUS, { language: "JA" })).toBe("commit");
    const why = reason({ do: "toolbar", id: "cntlOTHER/shell", button: "FIND" }, ALV);
    expect(why).toContain("btnFIND, btn&FIND");
    expect(why).toContain("name one by its id");
    expect(why).not.toContain("does not show");
    // Named exactly, each is its own.
    expect(toolbarButtonIn(ALV, "cntlOTHER/shell", "btnFIND")).toBe("wnd[0]/usr/cntlOTHER/shellcont/shell/btnFIND");
  });
});

describe("assess: the flows of the reading probe stay open", () => {
  test("typing, a dropdown, a checkbox", () => {
    expect(risk({ do: "set", id: "ctxtZHDR-TYPE", value: "OR" }, ENTRY)).toBe("navigate");
    expect(risk({ do: "set", id: "ZHDR-TYPE", value: "CD" })).toBe("navigate");
    expect(risk({ do: "combo", id: "cmbZHDR-BLOCK", key: "01" }, ENTRY)).toBe("navigate");
    expect(risk({ do: "check", id: "chkZHDR-DONE", value: true })).toBe("navigate");
    expect(risk({ do: "key", key: 0 }, ENTRY)).toBe("navigate");
  });
  test("tabs", () => {
    expect(risk({ do: "select", id: "tabpT\\02" }, ENTRY)).toBe("navigate");
    expect(risk({ do: "select", id: "wnd[0]/usr/tabsTS/tabpT\\02" }, ENTRY)).toBe("navigate");
  });
  test("tree double-click and expand, ALV double-click", () => {
    expect(risk({ do: "tree", id: "shell", node: "2", how: "double" }, ENTRY)).toBe("navigate");
    expect(risk({ do: "tree", id: "shell", node: "1", how: "expand" }, ENTRY)).toBe("read");
    expect(risk({ do: "dblclick", id: "shell", node: "2" }, ENTRY)).toBe("navigate");
    expect(risk({ do: "grid", id: "shell", row: 0, col: "VBELN", how: "double" }, LIST)).toBe("navigate");
    expect(risk({ do: "dblclick", id: "shell", row: 1, col: "VBELN" }, LIST)).toBe("navigate");
  });
  test("value help: open it, pick an entry, or take it with Enter or Copy", () => {
    expect(risk({ do: "f4", id: "ctxtZHDR-TYPE" }, ENTRY)).toBe("read");
    expect(risk({ do: "key", key: 4 }, ENTRY)).toBe("navigate");
    expect(risk({ do: "dblclick", id: "wnd[1]/usr/lbl[1,3]" }, F4)).toBe("navigate");
    // The list holds the word "Release" and the title "Block": a hit list is not a question.
    expect(risk({ do: "key", key: 0 }, F4)).toBe("navigate");
    expect(risk({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, F4)).toBe("navigate");
    expect(risk({ do: "press", id: "wnd[1]/tbar[0]/btn[12]" }, F4)).toBe("navigate");
    expect(risk({ do: "key", key: 12 }, F4)).toBe("navigate");
  });
  test("starting a transaction", () => {
    for (const value of ["/nVA03", "/nVA05", "/nSE80", "/n"]) expect([value, risk({ do: "okcode", value }, ENTRY)]).toEqual([value, "navigate"]);
  });
  test("the same flows in a language the word table does not cover", () => {
    const ja = { language: "JA" };
    expect(risk({ do: "set", id: "ctxtZHDR-TYPE", value: "OR" }, ENTRY, MENUS, ja)).toBe("navigate");
    expect(risk({ do: "select", id: "tabpT\\02" }, ENTRY, MENUS, ja)).toBe("navigate");
    expect(risk({ do: "tree", id: "shell", node: "2", how: "double" }, ENTRY, MENUS, ja)).toBe("navigate");
    expect(risk({ do: "grid", id: "shell", row: 0, col: "VBELN" }, LIST, MENUS, ja)).toBe("navigate");
    expect(risk({ do: "dblclick", id: "wnd[1]/usr/lbl[1,3]" }, F4, MENUS, ja)).toBe("navigate");
    expect(risk({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, F4, MENUS, ja)).toBe("navigate");
    expect(risk({ do: "combo", id: "cmbZHDR-BLOCK", key: "01" }, ENTRY, MENUS, ja)).toBe("navigate");
    expect(risk({ do: "toolbar", id: "wnd[0]/usr/cntlGRID1/shellcont/shell", button: "&MB_FILTER" }, LIST, MENUS, ja)).toBe("navigate");
  });
});

describe("assess: the logon language", () => {
  test("in a language the table does not cover, a text is never proof: only ids, keys and codes are", () => {
    for (const ctx of [{ language: "JA" }, { language: "PT" }, {}]) {
      expect(risk({ do: "press", id: "btnBT_DETAIL" }, EDIT, MENUS, ctx)).toBe("commit"); // "Display item details": by text only
      expect(risk({ do: "press", id: "html[2]" }, EDIT, MENUS, ctx)).toBe("commit"); // "Show details"
      expect(risk({ do: "select", id: "menu[0]/menu[0]" }, EDIT, MENUS, ctx)).toBe("commit"); // menu entry "Display"
      expect(risk({ do: "press", id: "wnd[0]/tbar[0]/btn[3]" }, EDIT, MENUS, ctx)).toBe("navigate"); // Back, by its id
      expect(risk({ do: "key", key: 3 }, EDIT, MENUS, ctx)).toBe("navigate");
      expect(risk({ do: "press", id: "btnBT_SICH" }, EDIT, MENUS, ctx)).toBe("commit");
    }
  });
});

describe("assess: keys and okcodes", () => {
  test("a function key is what its button does", () => {
    expect(risk({ do: "key", key: 8 })).toBe("navigate"); // Execute (F8): safe by choice, see SAFE_VKEYS
    expect(risk({ do: "key", key: 14 })).toBe("commit"); // Delete (Shift+F2)
    expect(risk({ do: "key", key: 20 })).toBe("commit"); // Release order (Shift+F8)
    expect(risk({ do: "okcode", value: "/14" })).toBe("commit");
    expect(risk({ do: "key", key: 28 }, LIST)).toBe("navigate"); // Sort in ascending order (Ctrl+F4)
    expect(risk({ do: "key", key: 46 }, LIST)).toBe("navigate"); // Print preview
    expect(risk({ do: "key", key: 36 }, LIST)).toBe("commit"); // Save layout
  });
  test("a function key without a button is what its menu entry does", () => {
    expect(risk({ do: "key", key: 33 })).toBe("commit"); // Ctrl+F9: Reverse document
    // Ctrl+F8: Incompletion log, a named display function (SAP-209); an entry not known to be safe is still a write.
    expect(risk({ do: "key", key: 32 })).toBe("navigate");
    expect(risk({ do: "key", key: 34 }, EDIT, [...MENUS, { sid: "wnd[0]/mbar/menu[1]/menu[3]", text: "New Pricing", key: "CTRL_F10" }])).toBe("commit");
    expect(risk({ do: "key", key: 31 }, EDIT, [...MENUS, { sid: "wnd[0]/mbar/menu[1]/menu[2]", text: "Display log", key: "CTRL_F7" }])).toBe("navigate");
  });
  test("standard keys navigate; a key nothing on screen explains cannot be ruled out", () => {
    for (const key of [0, 3, 4, 12, 15, 82, "Tab", "Shift+Tab", "ArrowDown"]) expect([key, risk({ do: "key", key })]).toEqual([key, "navigate"]);
    expect(risk({ do: "key", key: 9 })).toBe("commit");
    expect(reason({ do: "key", key: 9 })).toContain("unknown");
    expect(risk({ do: "key", key: 99 })).toBe("commit");
  });
  test("transactions navigate", () => {
    for (const value of ["/nZT03", "/oZT03", "/n", "/*ZT03"]) expect([value, risk({ do: "okcode", value })]).toEqual([value, "navigate"]);
  });
  test("/nex, /nend and /i close sessions: a commit, with that reason", () => {
    for (const value of ["/nex", "/NEX", "/nend", "/i", "/i2"]) {
      const a = assessAction({ do: "okcode", value }, EDIT, MENUS, EN);
      expect([value, a.risk]).toEqual([value, "commit"]);
      expect(a.reason).toContain("closes SAP sessions; unsaved data is lost");
    }
  });
  test("a function code is a commit unless it is known to be safe", () => {
    for (const value of ["&DATA_SAVE", "ACTI", "YES", "ZZDO", "=ZZDO", "/h", "/$sync", "ZT03"]) expect([value, risk({ do: "okcode", value })]).toEqual([value, "commit"]);
    for (const value of ["BACK", "=BACK", "ENTR", "&ETA"]) expect([value, risk({ do: "okcode", value })]).toEqual([value, "navigate"]);
  });
  test("on SAP Easy Access a plain word is a transaction code", () => {
    const easy = 'TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 101  SYSTEM XYZ (100)\nWINDOW wnd[0]  "SAP Easy Access"';
    expect(risk({ do: "okcode", value: "va03" }, easy, [])).toBe("navigate");
    expect(risk({ do: "okcode", value: "SAVE" }, easy, [])).toBe("commit");
    expect(risk({ do: "okcode", value: "/nex" }, easy, [])).toBe("commit");
  });
  test("on SAP Easy Access, Exit is Log Off: the button and its key are commits", () => {
    const easy = [
      "TRANSACTION SMEN  PROGRAM SAPLSMTR_NAVIGATION  SCREEN 101  SYSTEM XYZ (100)",
      'WINDOW wnd[0]  "SAP Easy Access"',
      "wnd[0]/tbar[0]/btn[15]  button  Log Off (Shift+F3)",
      "wnd[0]/tbar[1]/btn[35]  button  SAP menu (Ctrl+F11)",
      "wnd[0]/tbar[1]/btn[42]  button  Add to favorites (Ctrl+Shift+F6)",
      "wnd[0]/usr/cntlIMAGE_CONTAINER/shellcont/shell/shellcont[0]/shell  tree  2 nodes shown",
    ].join("\n");
    expect(risk({ do: "press", id: "wnd[0]/tbar[0]/btn[15]" }, easy, [])).toBe("commit");
    expect(risk({ do: "key", key: 15 }, easy, [])).toBe("commit");
    expect(risk({ do: "press", id: "wnd[0]/tbar[1]/btn[35]" }, easy, [])).toBe("navigate"); // SAP menu
    expect(risk({ do: "press", id: "wnd[0]/tbar[1]/btn[42]" }, easy, [])).toBe("commit"); // Add to favorites
    expect(risk({ do: "tree", id: "shell", node: "F00002", how: "double" }, easy, [])).toBe("navigate");
    expect(risk({ do: "tree", id: "shell", node: "F00002", how: "expand" }, easy, [])).toBe("read");
  });
  test("an action the surface does not know cannot be ruled safe", () => {
    expect(risk({ do: "drag", id: "ctxtZHDR-TYPE" })).toBe("commit");
  });
});

describe("assess: Enter and Space press the control that has the focus", () => {
  const focus = (sid: string, type = "GuiButton"): AssessContext => ({ language: "EN", focus: { sid, type } });
  test("on a button that writes, both are commits", () => {
    for (const key of [0, "Enter", "Space"]) {
      const a = assessAction({ do: "key", key }, EDIT, MENUS, focus("wnd[0]/usr/btnBT_POST"));
      expect([key, a.risk]).toEqual([key, "commit"]);
      expect(a.reason).toContain('would press the button "Post"');
    }
    expect(risk({ do: "key", key: "Space" }, EDIT, MENUS, focus("wnd[0]/tbar[0]/btn[11]"))).toBe("commit");
    expect(risk({ do: "okcode", value: "/0" }, EDIT, MENUS, focus("wnd[0]/usr/btnBT_DEL"))).toBe("commit");
  });
  test("on a button that is not known to be safe, both are commits", () => {
    expect(risk({ do: "key", key: 0 }, EDIT, MENUS, focus("wnd[0]/tbar[1]/btn[8]"))).toBe("navigate");
    expect(risk({ do: "key", key: 0 }, EDIT, MENUS, focus("wnd[0]/tbar[1]/btn[13]"))).toBe("commit");
    expect(risk({ do: "key", key: "Space" }, EDIT, MENUS, focus("wnd[0]/usr/btnGONE"))).toBe("commit"); // not in the view
  });
  test("on a safe button, a field, a checkbox or a tab they navigate", () => {
    expect(risk({ do: "key", key: 0 }, EDIT, MENUS, focus("wnd[0]/usr/btnBT_DETAIL"))).toBe("navigate");
    expect(risk({ do: "key", key: "Space" }, EDIT, MENUS, focus("wnd[0]/tbar[0]/btn[3]"))).toBe("navigate");
    expect(risk({ do: "key", key: 0 }, EDIT, MENUS, focus("wnd[0]/usr/ctxtZHDR-TYPE", "GuiCTextField"))).toBe("navigate");
    expect(risk({ do: "key", key: "Space" }, EDIT, MENUS, focus("wnd[0]/usr/chkZHDR-DONE", "GuiCheckBox"))).toBe("navigate");
    expect(risk({ do: "key", key: "Space" }, EDIT, MENUS, focus("wnd[0]/usr/radX", "GuiRadioButton"))).toBe("navigate");
  });
  test("on an open menu entry they choose it", () => {
    expect(risk({ do: "key", key: 0 }, EDIT, MENUS, focus("wnd[0]/mbar/menu[0]/menu[2]", "GuiMenu"))).toBe("commit"); // Delete
    expect(risk({ do: "key", key: 0 }, EDIT, MENUS, focus("wnd[0]/mbar/menu[0]/menu[0]", "GuiMenu"))).toBe("navigate"); // Display
    expect(risk({ do: "key", key: "Space" }, EDIT, MENUS, focus("wnd[0]/mbar/menu[9]/menu[9]", "GuiMenu"))).toBe("commit"); // not read
  });
  test("inside an HTML viewer: a button or link follows its text", () => {
    const html = (pressable: boolean, text: string): AssessContext => ({ language: "EN", focus: { sid: "wnd[0]/usr/cntlHTML/shellcont/shell", type: "html", pressable, text } });
    expect(risk({ do: "key", key: 0 }, EDIT, MENUS, html(true, "Approve request"))).toBe("commit");
    expect(risk({ do: "key", key: "Space" }, EDIT, MENUS, html(true, "Do something"))).toBe("commit");
    expect(risk({ do: "key", key: 0 }, EDIT, MENUS, html(true, "Show details"))).toBe("navigate");
  });
  test("inside an HTML viewer: any other key goes to its page, which may act on it: a write", () => {
    const html = (pressable: boolean, text: string): AssessContext => ({ language: "EN", focus: { sid: "wnd[0]/usr/cntlHTML/shellcont/shell", type: "html", pressable, text } });
    // A field outside any form whose keydown handler posts on Enter (addEventListener cannot be seen).
    for (const key of [0, "Enter", "Space", "Tab", 3, "F8", "ArrowDown"]) expect([key, risk({ do: "key", key }, EDIT, MENUS, html(false, ""))]).toEqual([key, "commit"]);
    expect(reason({ do: "key", key: "Enter" }, EDIT, MENUS, html(false, ""))).toContain("its page may act on any key: press the viewer's buttons and links by id, or focus a field of the SAP screen first");
    // Keys other than Enter and Space go to the page from a button or a link too.
    expect(risk({ do: "key", key: "Tab" }, EDIT, MENUS, html(true, "Show details"))).toBe("commit");
    // With the focus on the SAP screen, keys are as before.
    expect(risk({ do: "key", key: 3 }, EDIT, MENUS, { language: "EN", focus: { sid: "wnd[0]/usr/ctxtZHDR-TYPE", type: "GuiCTextField" } })).toBe("navigate");
  });
  test("inside an HTML viewer: Enter in a field of a form is a write, whatever the form's button says", () => {
    // The field's own keydown listener fires before the form is submitted: a "Search" button does not make it safe.
    const field: AssessContext = { language: "EN", focus: { sid: "wnd[0]/usr/cntlHTML/shellcont/shell", type: "html", pressable: false, text: "" } };
    for (const key of [0, "Enter", "Space"]) expect([key, risk({ do: "key", key }, EDIT, MENUS, field)]).toEqual([key, "commit"]);
  });
  test("inside an HTML viewer in a popup: a key the reader sends to the focused element is a write", () => {
    const popup = [EDIT, 'WINDOW wnd[1]  "Notes"', "wnd[1]/usr/cntlHTML/shellcont/shell  html-viewer  Notes", "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)", "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)"].join("\n");
    const html = (pressable: boolean, text: string): AssessContext => ({ language: "EN", focus: { sid: "wnd[1]/usr/cntlHTML/shellcont/shell", type: "html", pressable, text } });
    // Space, Tab, arrows and keys without a button of the popup reach the viewer's element.
    for (const key of ["Space", "Tab", "ArrowDown", "F2", "F4", "F8", 3]) expect([key, risk({ do: "key", key }, popup, MENUS, html(false, ""))]).toEqual([key, "commit"]);
    // Enter and F12 press the popup's own buttons by id: judged as those buttons.
    expect(risk({ do: "key", key: 0 }, popup, MENUS, html(false, ""))).toBe("navigate");
    expect(risk({ do: "key", key: 12 }, popup, MENUS, html(false, ""))).toBe("navigate");
    // Space on a link of the viewer follows its text.
    expect(risk({ do: "key", key: "Space" }, popup, MENUS, html(true, "Show details"))).toBe("navigate");
  });
  test("inside an HTML viewer: the refusal of a function key names the toolbar button for it", () => {
    const html: AssessContext = { language: "EN", focus: { sid: "wnd[0]/usr/cntlHTML/shellcont/shell", type: "html", pressable: false, text: "" } };
    expect(reason({ do: "key", key: 3 }, EDIT, MENUS, html)).toContain('press wnd[0]/tbar[0]/btn[3] "Back (F3)" for it');
  });
  test("Space with the focus unknown cannot be ruled safe; Enter is still Enter", () => {
    expect(risk({ do: "key", key: "Space" })).toBe("commit");
    expect(risk({ do: "key", key: 0 })).toBe("navigate");
  });
  test("typing, ticking and value help aimed at a button are assessed as pressing it", () => {
    expect(risk({ do: "set", id: "btnBT_POST", value: "x" })).toBe("commit");
    expect(risk({ do: "check", id: "btnBT_DEL", value: true })).toBe("commit");
    expect(risk({ do: "combo", id: "wnd[0]/tbar[0]/btn[11]", key: "x" })).toBe("commit");
    expect(risk({ do: "focus", id: "btnBT_POST" })).toBe("read");
    expect(risk({ do: "f4", id: "ctxtZHDR-TYPE" })).toBe("read");
    expect(risk({ do: "focus", id: "ctxtZHDR-TYPE" })).toBe("read");
  });
});

describe("assess: menus", () => {
  test("a menu entry follows its text and shortcut", () => {
    expect(risk({ do: "select", id: "wnd[0]/mbar/menu[0]/menu[1]" })).toBe("commit");
    expect(risk({ do: "select", id: "menu[0]/menu[2]" })).toBe("commit");
    expect(risk({ do: "select", id: "menu[0]/menu[0]" })).toBe("navigate"); // Display
    expect(risk({ do: "select", id: "menu[1]/menu[1]" })).toBe("navigate"); // Incompletion log: a named display function (SAP-209)
  });
  test("an entry with entries below it only opens its submenu", () => {
    const menus: MenuEntry[] = [...MENUS, { sid: "wnd[0]/mbar/menu[0]", text: "Order", key: "" }, { sid: "wnd[0]/mbar/menu[1]", text: "Edit", key: "" }];
    expect(risk({ do: "select", id: "wnd[0]/mbar/menu[0]" }, EDIT, menus)).toBe("navigate");
  });
  test("a menu entry that is not known cannot be ruled out", () => {
    expect(risk({ do: "select", id: "menu[3]/menu[9]" })).toBe("commit");
  });
});

describe("assess: popups", () => {
  test("Yes, and Enter, on a popup that asks whether to save are commits; No and Cancel are not", () => {
    expect(risk({ do: "press", id: "btnSPOP-OPTION1" }, SAVE_POPUP)).toBe("commit");
    expect(risk({ do: "key", key: 0 }, SAVE_POPUP)).toBe("commit");
    expect(risk({ do: "press", id: "btnSPOP-OPTION2" }, SAVE_POPUP)).toBe("navigate");
    expect(risk({ do: "press", id: "btnSPOP-OPTION_CAN" }, SAVE_POPUP)).toBe("navigate");
    expect(risk({ do: "key", key: 12 }, SAVE_POPUP)).toBe("navigate");
    expect(reason({ do: "press", id: "btnSPOP-OPTION1" }, SAVE_POPUP)).toContain("save your data");
  });
  test("in a language that is not covered, every answer of such a popup but its Cancel key is a commit", () => {
    const ja = { language: "JA" };
    expect(risk({ do: "press", id: "btnSPOP-OPTION2" }, SAVE_POPUP, MENUS, ja)).toBe("commit");
    expect(risk({ do: "key", key: 12 }, SAVE_POPUP, MENUS, ja)).toBe("navigate");
  });
  test("an information popup that only reports a save is not a commit", () => {
    expect(risk({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, INFO_POPUP)).toBe("navigate");
    expect(risk({ do: "key", key: 0 }, INFO_POPUP)).toBe("navigate");
  });
  test("while a popup is open, a key means the popup's button, not the main window's", () => {
    expect(risk({ do: "key", key: 14 }, INFO_POPUP)).toBe("commit"); // unknown on the popup: cannot be ruled out
    expect(reason({ do: "key", key: 14 }, INFO_POPUP)).toContain("unknown");
  });

  // M5 check 2026-12-25 (SAP-24): the x of a popup with no button, as the view lists it, was refused for the words of
  // its own line ("close" with another word), while F12 there clicks that same x (actions/commands.ts `key`) and runs.
  const X = "wnd[1]/close  button  Close  (the x in the title of this window: it has no other button)";
  const X_POPUP = [...EDIT.split("\n"), 'WINDOW wnd[1]  "Performance Assistant"', X].join("\n");
  const OFF = policyFromEnv({ SAP_WRITE: "off" });
  const runs = (a: Action, view: string) => decide(OFF, a, assessAction(a, view, MENUS, EN)).run;
  test("the x in the title of the popup in front, listed when it has no button, is judged as F12 there: it runs with writes off", () => {
    expect(runs({ do: "key", key: "F12" }, X_POPUP)).toBe(true);
    expect(runs({ do: "press", id: "wnd[1]/close" }, X_POPUP)).toBe(true);
    expect(runs({ do: "press", id: "close" }, X_POPUP)).toBe(true);
  });
  test("other ways: no other close, and no x the view does not list or that is behind another popup", () => {
    // A popup with a Save question in its body lists no x: its x is not on the screen, so it is not known.
    expect(runs({ do: "press", id: "wnd[1]/close" }, SAVE_POPUP)).toBe(false);
    // A button of the popup whose words say more than close.
    const period = [...EDIT.split("\n"), 'WINDOW wnd[1]  "Periods"', "wnd[1]/usr/btnCLOSE  button  Close  (Period close)"].join("\n");
    expect(runs({ do: "press", id: "wnd[1]/usr/btnCLOSE" }, period)).toBe(false);
    // The x of a popup behind another one: the reader clicks the x of the one in front, so it is judged by its words, as before.
    const behind = [...X_POPUP.split("\n"), 'WINDOW wnd[2]  "Exit Order Processing"', "wnd[2]/usr/btnSPOP-OPTION1  button  Yes", "wnd[2]/usr/btnSPOP-OPTION2  button  No"].join("\n");
    expect(runs({ do: "press", id: "wnd[1]/close" }, behind)).toBe(false);
    // A double-click is F2 to SAP, and a select no click of the x: judged as before.
    expect(runs({ do: "dblclick", id: "wnd[1]/close" }, X_POPUP)).toBe(false);
    expect(runs({ do: "select", id: "wnd[1]/close" }, X_POPUP)).toBe(false);
    // On the main window there is no such x.
    expect(runs({ do: "press", id: "wnd[0]/close" }, EDIT)).toBe(false);
  });
  // After 0.9.1 (SAP-24, M5 D8): a click on the x, which the reader runs as its press as for any button, was still judged
  // by the words of the line the server writes for it ("Close (the x in the title of this window: ...)").
  test("a click on that x is its press: judged as F12 there, it runs with writes off; every other close with more words stays refused", () => {
    for (const id of ["wnd[1]/close", "close"]) expect(runs({ do: "click", id }, X_POPUP)).toBe(true);
    expect(reason({ do: "click", id: "wnd[1]/close" }, X_POPUP)).not.toContain("with another word");
    for (const id of ["wnd[0]/close", "wnd[2]/close"]) expect(runs({ do: "click", id }, X_POPUP)).toBe(false);
    const behind = [...X_POPUP.split("\n"), 'WINDOW wnd[2]  "Exit Order Processing"', "wnd[2]/usr/btnSPOP-OPTION1  button  Yes", "wnd[2]/usr/btnSPOP-OPTION2  button  No"].join("\n");
    expect(runs({ do: "click", id: "wnd[1]/close" }, behind)).toBe(false);
    // The same words on a button of the popup, pressed or clicked: refused as before.
    const own = [...EDIT.split("\n"), 'WINDOW wnd[1]  "Periods"', "wnd[1]/usr/btnCLOSE  button  Close  (the x in the title of this window: it has no other button)"].join("\n");
    for (const verb of ["press", "click"]) expect(runs({ do: verb, id: "wnd[1]/usr/btnCLOSE" }, own)).toBe(false);
    for (const text of ["Close Period", "Close Posting Period"]) {
      const period = [...EDIT.split("\n"), 'WINDOW wnd[1]  "Periods"', `wnd[1]/usr/btnCLOSE  button  ${text}`].join("\n");
      for (const verb of ["press", "click"]) expect(runs({ do: verb, id: "wnd[1]/usr/btnCLOSE" }, period)).toBe(false);
    }
  });
  // PR #358 review: the x of a window that is not in front, or of no window, fits the listed x only by its tail; the
  // reader would close the popup in front and answer with the id written. Not that x: judged as before, refused.
  test("an x written for another window than the popup in front (wnd[0], wnd[2], wnd[3]) is not that popup's x: refused with writes off", () => {
    for (const id of ["wnd[0]/close", "wnd[2]/close", "wnd[3]/close", " wnd[0]/close "]) expect(runs({ do: "press", id }, X_POPUP)).toBe(false);
    // The x itself, as written or by its tail (the reader resolves "Close" to it too), still runs.
    for (const id of [" wnd[1]/close ", "close", "Close"]) expect(runs({ do: "press", id }, X_POPUP)).toBe(true);
  });
});

describe("assess: a key spelled out is its number", () => {
  // Toolbar buttons whose text names no key: only the id binds btn[N] to virtual key N.
  const MAIN = [
    "TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host",
    'WINDOW wnd[0]  "Change Synthetic Order"',
    "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
    "wnd[0]/tbar[1]/btn[8]  button  Post",
    "wnd[0]/tbar[1]/btn[2]  button  Post",
    "wnd[0]/tbar[1]/btn[15]  button  Release",
  ].join("\n");
  const POPUP = [
    ...MAIN.split("\n"),
    'WINDOW wnd[1]  "Items"',
    "wnd[1]/usr/txtX  label  Items to process",
    "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)",
    "wnd[1]/tbar[0]/btn[8]  button  Post",
    "wnd[1]/tbar[0]/btn[12]  button  Cancel document",
  ].join("\n");

  test("on the main window, F8, F2 and Shift+F3 are btn[8], btn[2] and btn[15], as 8, 2 and 15 are", () => {
    for (const key of [8, "F8", 2, "F2", 15, "Shift+F3"]) expect([key, risk({ do: "key", key }, MAIN, [])]).toEqual([key, "commit"]);
    expect(reason({ do: "key", key: "F8" }, MAIN, [])).toContain('"Post"');
  });
  test("on a popup, F8 is its btn[8], and Escape and F12 its btn[12]: the buttons the reader presses for them", () => {
    for (const key of [8, "F8", 12, "Escape", "F12"]) expect([key, risk({ do: "key", key }, POPUP, [])]).toEqual([key, "commit"]);
    expect(popupButton(POPUP, "F8")?.control?.id).toBe("wnd[1]/tbar[0]/btn[8]");
    expect(popupButton(POPUP, "Escape")?.control?.id).toBe("wnd[1]/tbar[0]/btn[12]");
    expect(popupButton(POPUP, "F12")?.control?.id).toBe("wnd[1]/tbar[0]/btn[12]");
    expect(risk({ do: "key", key: "Enter" }, POPUP, [])).toBe("navigate"); // Continue (Enter)
  });
  test("a safe button stays safe by any name of its key", () => {
    for (const key of [12, "Escape", "F12"]) expect([key, risk({ do: "key", key }, F4)]).toEqual([key, "navigate"]); // Cancel (F12)
    for (const key of [3, "F3", "Back"]) expect([key, risk({ do: "key", key })]).toEqual([key, "navigate"]); // Back (F3)
  });
});

describe("assess: a word for a function that acts outweighs a safe word", () => {
  test("a button or a menu entry that also names such a function is a commit", () => {
    for (const text of ["Close Period", "Print Overview", "Copy Details", "Execute Check", "Exec. Check"]) {
      expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text))]).toEqual([text, "commit"]);
      const menus: MenuEntry[] = [...MENUS, { sid: "wnd[0]/mbar/menu[1]/menu[2]", text, key: "" }];
      expect([text, risk({ do: "select", id: "wnd[0]/mbar/menu[1]/menu[2]" }, EDIT, menus)]).toEqual([text, "commit"]);
    }
  });
  test("a preview stays safe: it shows what would be printed or issued, and issues nothing", () => {
    const previews: [string, string][] = [
      ["Print preview", "EN"],
      ["Header output preview", "EN"],
      ["Druckvorschau", "DE"],
      ["Ausgabevorschau", "DE"],
      ["Aperçu avant impression", "FR"],
      ["Vista previa de impresión", "ES"],
    ];
    for (const [text, language] of previews) expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text), MENUS, { language })]).toEqual([text, "navigate"]);
  });
  test("safe words without such a word are as before", () => {
    for (const text of ["Display item details", "Details", "Close", "Overview", "Check"]) expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text))]).toEqual([text, "navigate"]);
  });
  test("a preview excuses only the words that say what it shows: an act beside it is a commit", () => {
    const acts: [string, string][] = [
      ["Preview and Print", "EN"],
      ["Print Preview and Print", "EN"],
      ["Print (with preview)", "EN"],
      ["Print without preview", "EN"],
      ["Copy from preview", "EN"],
      ["Execute after preview", "EN"],
      ["Preview, then start job", "EN"],
      ["Issue output (no preview)", "EN"],
      ["Druckvorschau und Drucken", "DE"],
      ["Drucken ohne Vorschau", "DE"],
      ["Vorschau und Ausgabe", "DE"],
      ["Vista previa e imprimir", "ES"],
    ];
    for (const [text, language] of acts) {
      expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text), MENUS, { language })]).toEqual([text, "commit"]);
      const menus: MenuEntry[] = [...MENUS, { sid: "wnd[0]/mbar/menu[1]/menu[2]", text, key: "" }];
      expect([text, risk({ do: "select", id: "wnd[0]/mbar/menu[1]/menu[2]" }, EDIT, menus, { language })]).toEqual([text, "commit"]);
    }
  });
  test('"Close" alone leaves the screen; with another word it may close a period or an order', () => {
    const closes: [string, string][] = [
      ["Close Posting Period", "EN"],
      ["Close Periods", "EN"],
      ["Period Close", "EN"],
      ["Close Fiscal Year", "EN"],
      ["Close Order", "EN"],
      ["Periode schließen", "DE"],
      ["Buchungsperiode schließen", "DE"],
      ["Cerrar período", "ES"],
      ["Cerrar periodo contable", "ES"],
      ["Fermer la période", "FR"],
    ];
    for (const [text, language] of closes) {
      expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text), MENUS, { language })]).toEqual([text, "commit"]);
      const menus: MenuEntry[] = [...MENUS, { sid: "wnd[0]/mbar/menu[1]/menu[2]", text, key: "" }];
      expect([text, risk({ do: "select", id: "wnd[0]/mbar/menu[1]/menu[2]" }, EDIT, menus, { language })]).toEqual([text, "commit"]);
    }
    expect(reason({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", "Close Posting Period"))).toContain('"close" with another word may close something in SAP');
    const leaves: [string, string][] = [["Close", "EN"], ["Exit", "EN"], ["Close...", "EN"], ["Schließen", "DE"], ["Cerrar", "ES"], ["Fermer", "FR"], ["Close and Display", "EN"]];
    for (const [text, language] of leaves)
      expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text), MENUS, { language })]).toEqual([text, "navigate"]);
  });
  test("the refusal names the word that outweighed the safe one", () => {
    expect(reason({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", "Print details"))).toBe('button "Print details": "print" names a function that acts beyond the screen, so it is treated as a write');
    const menus: MenuEntry[] = [...MENUS, { sid: "wnd[0]/mbar/menu[1]/menu[2]", text: "Print Overview", key: "" }];
    expect(reason({ do: "select", id: "wnd[0]/mbar/menu[1]/menu[2]" }, EDIT, menus)).toBe('menu entry "Print Overview": "print" names a function that acts beyond the screen, so it is treated as a write');
  });
  test("an entry of the Goto menu, or a button that repeats one, is held back when named as a function that acts", () => {
    for (const text of ["Print Overview", "Execute Check", "Close Period", "Close Posting Period", "Print", "Start Workflow", "Copy Details"]) {
      const menus: MenuEntry[] = [{ sid: "wnd[0]/mbar/menu[0]", text: "Order", key: "" }, { sid: "wnd[0]/mbar/menu[1]", text: "Goto", key: "" }, { sid: "wnd[0]/mbar/menu[1]/menu[0]", text, key: "" }];
      const view = `${EDIT}\nwnd[0]/usr/btnBT_X  button  ${text}`;
      expect([text, risk({ do: "select", id: "wnd[0]/mbar/menu[1]/menu[0]" }, view, menus)]).toEqual([text, "commit"]);
      expect([text, risk({ do: "press", id: "btnBT_X" }, view, menus)]).toEqual([text, "commit"]);
    }
    // Other entries of the Goto menu still move between screens.
    const menus: MenuEntry[] = [{ sid: "wnd[0]/mbar/menu[1]", text: "Goto", key: "" }, { sid: "wnd[0]/mbar/menu[1]/menu[0]", text: "Partners", key: "" }];
    expect(risk({ do: "select", id: "wnd[0]/mbar/menu[1]/menu[0]" }, `${EDIT}\nwnd[0]/usr/btnBT_X  button  Partners`, menus)).toBe("navigate");
    expect(risk({ do: "press", id: "btnBT_X" }, `${EDIT}\nwnd[0]/usr/btnBT_X  button  Partners`, menus)).toBe("navigate");
  });
});

describe("assess: a button's words decide before its key, and every word beside Close counts", () => {
  const menuOf = (text: string, key = ""): MenuEntry[] => [...MENUS, { sid: "wnd[0]/mbar/menu[1]/menu[2]", text, key }];
  const pick = { do: "select", id: "wnd[0]/mbar/menu[1]/menu[2]" };
  test("a button bound to a safe key (F8, F12, Shift+F3) whose words name something else is judged by its words", () => {
    for (const text of ["Close Period (F8)", "Execute Check (F8)", "Print Overview (F12)", "Close Order (Shift+F3)"]) {
      expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text))]).toEqual([text, "commit"]);
      expect([text, risk(pick, EDIT, menuOf(text.replace(/ \(.*$/, ""), /\((.*)\)/.exec(text)?.[1] ?? ""))]).toEqual([text, "commit"]);
    }
    for (const [n, text] of [[8, "Close Period"], [8, "Print Overview"], [12, "Close Posting Period"], [15, "Copy Details"], [3, "Start Workflow"]] as const) {
      const view = EDIT.replace(/^wnd\[0\]\/tbar\[1\]\/btn\[8\] .*$/m, `wnd[0]/tbar[1]/btn[${n}]  button  ${text}`);
      expect([n, text, risk({ do: "press", id: `wnd[0]/tbar[1]/btn[${n}]` }, view)]).toEqual([n, text, "commit"]);
    }
    expect(reason({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", "Close Period (F8)"))).toBe('button "Close Period (F8)": "close period" names a function that acts beyond the screen, so it is treated as a write');
  });
  test("the key still decides for a button without words, or with the key's own name", () => {
    for (const text of ["Execute (F8)", "Change (F8)", "Back (F3)", "Cancel (F12)", "Exit (Shift+F3)", "(F3)", "Ausführen (F8)"])
      expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text), MENUS, { language: text.startsWith("Aus") ? "DE" : "EN" })]).toEqual([text, "navigate"]);
    // F8 with no words is Execute only on a selection screen (SAP-10): on this change screen it may be anything.
    expect(risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", "(F8)"))).toBe("commit");
    expect(risk({ do: "press", id: "btnBT_DETAIL" }, `${EDIT.replace("Display item details", "(F8)")}\nwnd[0]/usr/txt%_S_X_%_APP_%-TEXT  label  Order`)).toBe("navigate");
    expect(risk({ do: "press", id: "wnd[0]/tbar[1]/btn[8]" })).toBe("navigate"); // Execute (F8)
    expect(risk(pick, EDIT, menuOf("Execute", "F8"))).toBe("navigate");
    // F8 that names what it runs, a program or a report, in its text or its tooltip.
    for (const text of ["Execute Report (F8)", "Programm ausführen (F8)", "Execute  (Execute report (F8))", "Ausführen  (Programm ausführen (F8))"])
      expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text), MENUS, { language: /ausf/i.test(text) ? "DE" : "EN" })]).toEqual([text, "navigate"]);
    expect(risk(pick, EDIT, menuOf("Programm ausführen", "F8"), { language: "DE" })).toBe("navigate");
    // Anything else beside F8's name is judged by its words.
    for (const text of ["Execute Posting Run (F8)", "Change Report (F8)"]) expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text))]).toEqual([text, "commit"]);
  });
  test("in a language the word tables do not cover, only Back, Exit and Cancel of the system toolbar or a menu go by their key", () => {
    // "Close Period (F8)" in Italian, Portuguese, Japanese: the words cannot be read, so they cannot be ruled safe.
    for (const [text, language] of [["Chiudi periodo (F8)", "IT"], ["Encerrar período (F8)", "PT"], ["実行 (F8)", "JA"], ["Chiudi periodo (F12)", "IT"]] as const) {
      expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text), MENUS, { language })]).toEqual([text, "commit"]);
      expect([text, risk(pick, EDIT, menuOf(text.replace(/ \(.*$/, ""), "F8"), { language })]).toEqual([text, "commit"]);
    }
    const it = EDIT.replace("Back (F3)", "Indietro (F3)").replace("Exit (Shift+F3)", "Termina (Shift+F3)").replace("Execute (F8)", "Chiudi periodo (F8)");
    expect(risk({ do: "press", id: "wnd[0]/tbar[0]/btn[3]" }, it, MENUS, { language: "IT" })).toBe("navigate");
    expect(risk({ do: "press", id: "wnd[0]/tbar[0]/btn[15]" }, it, MENUS, { language: "IT" })).toBe("navigate");
    expect(risk({ do: "press", id: "wnd[0]/tbar[1]/btn[8]" }, it, MENUS, { language: "IT" })).toBe("commit");
    expect(risk(pick, EDIT, menuOf("Indietro", "F3"), { language: "IT" })).toBe("navigate");
  });
  test('every word beside "Close" must name a part of the screen or be safe: one safe word among them is not enough', () => {
    const closes: [string, string][] = [
      ["Close Previous Period", "EN"],
      ["Close Next Period", "EN"],
      ["Close Other Periods", "EN"],
      ["Close Order Display", "EN"],
      ["Close Order Overview", "EN"],
      ["Close Help Desk Ticket", "EN"],
      ["Close All Orders", "EN"],
      ["Vorherige Periode schließen", "DE"],
      ["Cerrar período siguiente", "ES"],
      ["Fermer la période suivante", "FR"],
    ];
    for (const [text, language] of closes) {
      expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text), MENUS, { language })]).toEqual([text, "commit"]);
      expect([text, risk(pick, EDIT, menuOf(text), { language })]).toEqual([text, "commit"]);
    }
    const leaves: [string, string][] = [["Close window", "EN"], ["Close and Display", "EN"], ["Close Details", "EN"], ["Close Tree", "EN"], ["Fenster schließen", "DE"], ["Knoten schließen", "DE"], ["Fermer la fenêtre", "FR"], ["Cerrar ventana", "ES"]];
    for (const [text, language] of leaves) expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text), MENUS, { language })]).toEqual([text, "navigate"]);
  });
  test('beside "Close", a word that may name an object in SAP, or a safe word that may go on with work, is a write', () => {
    // A support message, a QM/PM notification (Meldung), a handling unit's box, a journal, a log, a list, an area.
    const closes: [string, string][] = [
      ["Close Message", "EN"],
      ["Close the Message", "EN"],
      ["Meldung schließen", "DE"],
      ["Cerrar mensaje", "ES"],
      ["Fermer le message", "FR"],
      ["Fermer le journal", "FR"],
      ["Close Box", "EN"],
      ["Fermer la boîte", "FR"],
      ["Close List", "EN"],
      ["Liste schließen", "DE"],
      ["Close Log", "EN"],
      ["Protokoll schließen", "DE"],
      ["Close Area", "EN"],
      ["Fermer la zone", "FR"],
      ["Close This", "EN"],
      ["Close and Next", "EN"],
      ["Close & Next", "EN"],
      ["Check and Close", "EN"],
      ["Close and Continue", "EN"],
    ];
    for (const [text, language] of closes) {
      expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text), MENUS, { language })]).toEqual([text, "commit"]);
      expect([text, risk(pick, EDIT, menuOf(text), { language })]).toEqual([text, "commit"]);
    }
  });
  test("a tooltip's words count: only a shortcut in parentheses is left out", () => {
    // The view writes a button as "Text  (Tooltip)" when the tooltip does not start with the text.
    const texts: [string, string][] = [
      ["Schließen  (Periode schließen)", "DE"],
      ["Close  (Period close)", "EN"],
      ["Close  (Open/close posting periods)", "EN"],
      ["Close  (Posting Period (F8))", "EN"],
    ];
    for (const [text, language] of texts) {
      expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text), MENUS, { language })]).toEqual([text, "commit"]);
    }
    for (const text of ["Close  (Close the window)", "Close (F12)", "Close  ((Ctrl+F2))"]) expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text))]).toEqual([text, "navigate"]);
  });
  test("a preview excuses only the words that say what it shows (print, output)", () => {
    for (const text of ["Execute Print Preview", "Start Job Preview", "Copy Print Preview", "Transfer Preview", "Imprimir vista previa"])
      expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text), MENUS, { language: text.startsWith("Imp") ? "ES" : "EN" })]).toEqual([text, "commit"]);
    for (const text of ["Print Output Preview", "Header output preview", "Print preview"]) expect([text, risk({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", text))]).toEqual([text, "navigate"]);
  });
  test("on a screen that only displays, a function whose safe word was outweighed is held back", () => {
    const DISPLAY = ["TRANSACTION ZT03  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host", 'WINDOW wnd[0]  "Display Synthetic Order: Overview"', "wnd[0]/tbar[0]/okcd  command-field", "wnd[0]/tbar[0]/btn[3]  button  Back (F3)"];
    for (const text of ["Close Posting Period", "Close Order"]) expect([text, risk({ do: "press", id: "btnBT_X" }, [...DISPLAY, `wnd[0]/usr/btnBT_X  button  ${text}`].join("\n"))]).toEqual([text, "commit"]);
    expect(risk({ do: "press", id: "btnBT_X" }, [...DISPLAY, "wnd[0]/usr/btnBT_X  button  Partners"].join("\n"))).toBe("navigate");
    // The cost of failing closed: "Close" beside a word the allow list does not know is held back there too.
    for (const text of ["Close Folder", "Close Item Details", "Anzeige beenden"]) expect([text, risk({ do: "press", id: "btnBT_X" }, [...DISPLAY, `wnd[0]/usr/btnBT_X  button  ${text}`].join("\n"), MENUS, { language: text.startsWith("Anz") ? "DE" : "EN" })]).toEqual([text, "commit"]);
  });
});

describe("assess: an element of an HTML viewer", () => {
  const VIEWER = [
    ...EDIT.split("\n"),
    'wnd[0]/usr/cntlHTML/shellcont/shell/html[3]  dropdown  Decision = "" -  options: :-, A:Approve',
    "wnd[0]/usr/cntlHTML/shellcont/shell/html[4]  checkbox  [ ] Release",
    "wnd[0]/usr/cntlHTML/shellcont/shell/html[5]  radio  [ ] Post now",
    'wnd[0]/usr/cntlHTML/shellcont/shell/html[6]  field  Scan = ""  (edit)',
  ].join("\n");
  test("an action that fires its page's events (change, click) is a write: the page may submit on them", () => {
    const writes: Action[] = [
      { do: "combo", id: "html[3]", key: "A" },
      { do: "set", id: "html[3]", value: "A" },
      { do: "check", id: "html[4]", value: true },
      { do: "press", id: "html[4]" },
      { do: "select", id: "html[5]" },
      { do: "check", id: "html[5]", value: true },
      { do: "press", id: "html[6]" },
      { do: "dblclick", id: "html[6]" },
      { do: "set", id: "html[6]", value: "4711" }, // its change fires when the focus leaves, at the next action
      { do: "check", id: "html[9]", value: true }, // not in the view
      { do: "set", id: "html[9]", value: "x" },
      // Grid, tree and a double-click with a row, and an id in capitals, are aimed at the element all the same.
      { do: "grid", id: "html[3]", row: 0 },
      { do: "tree", id: "html[3]", node: "1" },
      { do: "dblclick", id: "html[4]", row: 0 },
      { do: "combo", id: "HTML[3]", key: "A" },
    ];
    for (const a of writes) expect([a, risk(a, VIEWER)]).toEqual([a, "commit"]);
    expect(reason({ do: "combo", id: "html[3]", key: "A" }, VIEWER)).toContain('dropdown "Decision = \"\" -');
    expect(reason({ do: "check", id: "html[4]", value: true }, VIEWER)).toContain("fires its page's own events");
  });
  test("reading it and pressing a link by its text work as before", () => {
    expect(risk({ do: "combo", id: "html[3]" }, VIEWER)).toBe("read");
    // The focus fires the page's focus listeners: it runs with writing off, but it is not a read.
    expect(risk({ do: "focus", id: "html[6]" }, VIEWER)).toBe("navigate");
    expect(risk({ do: "focus", id: "html[4]" }, VIEWER)).toBe("navigate");
    expect(risk({ do: "press", id: "html[2]" }, VIEWER)).toBe("navigate"); // "Show details"
    expect(risk({ do: "press", id: "html[1]" }, VIEWER)).toBe("commit"); // "Approve request"
  });
});

describe("assess: an HTML viewer itself", () => {
  test("a click on it is a commit: it would land on whatever its page shows in the middle", () => {
    for (const d of ["press", "select", "click", "dblclick"]) {
      const a = assessAction({ do: d, id: "wnd[0]/usr/cntlHTML/shellcont/shell" }, EDIT, MENUS, EN);
      expect([d, a.risk]).toEqual([d, "commit"]);
      expect(a.reason).toContain("press one of its elements by its html[n] id");
    }
    expect(risk({ do: "press", id: "cntlHTML/shell" })).toBe("commit"); // its handle
  });
  test("the focus and value help on it click nothing", () => {
    expect(risk({ do: "focus", id: "wnd[0]/usr/cntlHTML/shellcont/shell" })).toBe("read");
    expect(risk({ do: "f4", id: "wnd[0]/usr/cntlHTML/shellcont/shell" })).toBe("read");
  });
});

describe("assess: reads that change nothing", () => {
  test("scrolling a list, and listing a dropdown's entries, are reads", () => {
    expect(assessAction({ do: "scroll", id: "cntlGRID/shell", to: 40 }, EDIT, MENUS, { language: "EN" }).risk).toBe("read");
    expect(assessAction({ do: "combo", id: "cmbZHDR-BLOCK" }, EDIT, MENUS, { language: "EN" }).risk).toBe("read");
    // Choosing an entry changes unsaved input.
    expect(assessAction({ do: "combo", id: "cmbZHDR-BLOCK", key: "01" }, EDIT, MENUS, { language: "EN" }).risk).toBe("navigate");
  });
  test("a handle of the compact view is judged as the control it names", () => {
    const windows = parseView(EDIT);
    expect(findControl(windows, "cntlGRID/shell")?.id).toBe("wnd[0]/usr/cntlGRID/shellcont/shell");
    expect(findControl(windows, "tbar[0]/btn[11]")?.id).toBe("wnd[0]/tbar[0]/btn[11]");
    expect(assessAction({ do: "press", id: "tbar[0]/btn[11]" }, EDIT, MENUS, { language: "EN" }).risk).toBe("commit");
  });
});

describe("assess: reading the view", () => {
  test("parseView groups control lines by window and skips rows", () => {
    const w = parseView(SAVE_POPUP);
    expect(w.map((x) => [x.number, x.title])).toEqual([
      [0, "Change Synthetic Order: Overview"],
      [1, "Exit Order Processing"],
    ]);
    expect(w[1]?.controls.map((c) => c.kind)).toEqual(["label", "label", "button", "button", "button"]);
    expect(w[0]?.controls.some((c) => c.text.startsWith("row 0"))).toBe(false);
  });
  test("findControl resolves full ids, id tails and SAP names, the topmost window first", () => {
    const w = parseView(SAVE_POPUP);
    expect(findControl(w, "wnd[0]/usr/ctxtZHDR-TYPE")?.kind).toBe("field");
    expect(findControl(w, "ctxtZHDR-TYPE")?.id).toBe("wnd[0]/usr/ctxtZHDR-TYPE");
    expect(findControl(w, "ZHDR-TYPE")?.id).toBe("wnd[0]/usr/ctxtZHDR-TYPE");
    expect(findControl(w, "SPOP-OPTION1")?.window).toBe(1);
    expect(findControl(w, "nothing")).toBeUndefined();
  });
  test("a SAP name that fits several controls of one window names none, and the reader refuses it with their ids", () => {
    // POST: a read-only field in one subscreen, a button in another. The page would press the button.
    const view = [
      ...EDIT.split("\n"),
      'wnd[0]/usr/subA:ZPROG:0300/txtPOST  field  Posted = "X"  (read-only)',
      "wnd[0]/usr/subB:ZPROG:0400/btnPOST  button  Post",
      "wnd[0]/usr/lblZHDR-TYPE  label  Order Type",
    ].join("\n");
    expect(findControl(parseView(view), "POST")).toBeUndefined();
    expect(risk({ do: "press", id: "POST" }, view)).toBe("commit");
    expect(() => resolveIn(view, "POST")).toThrow('"POST" names 2 controls on this screen: wnd[0]/usr/subA:ZPROG:0300/txtPOST, wnd[0]/usr/subB:ZPROG:0400/btnPOST. Use one of these ids.');
    // A field and its label share a name: the field is meant.
    expect(findControl(parseView(view), "ZHDR-TYPE")?.id).toBe("wnd[0]/usr/ctxtZHDR-TYPE");
    expect(resolveIn(view, "ZHDR-TYPE")).toBe("wnd[0]/usr/ctxtZHDR-TYPE");
    // A popup's control wins over the window behind it.
    const popup = `${view}\nWINDOW wnd[1]  "Post"\nwnd[1]/usr/btnPOST  button  Post`;
    expect(findControl(parseView(popup), "POST")?.id).toBe("wnd[1]/usr/btnPOST");
  });
  test("keyName gives one spelling to every way a shortcut is written", () => {
    expect(keyName("Control+s")).toBe("CTRL_S");
    expect(keyName("Ctrl+S")).toBe("CTRL_S");
    expect(keyName("Shift+F3")).toBe("SHIFT_F3");
    expect(keyName("CTRL_SHIFT_F9")).toBe("CTRL_SHIFT_F9");
  });
});

describe("assess: a dialog popup is not a save question", () => {
  // MM03's view selection: a checkbox named "Create views selected", buttons in the toolbar only.
  const VIEWS = [
    "TRANSACTION MM03  PROGRAM SAPLMGMM  SCREEN 60  SYSTEM XYZ (100) host",
    'WINDOW wnd[0]  "Display Material (Initial Screen)"',
    "wnd[0]/tbar[0]/okcd  command-field",
    'WINDOW wnd[1]  "Select View(s)"',
    "wnd[1]/usr/chkMSICHTAUSW-KZSEL  checkbox  [x] Basic Data 1",
    "wnd[1]/usr/chkRMMG1_REF-KZCRE  checkbox  [ ] Create views selected",
    "wnd[1]/usr/lblCREATE  label  Create views selected",
    "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)",
    "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
  ].join("\n");
  const SAVE_Q = [
    "TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host",
    'WINDOW wnd[0]  "Change Synthetic Order"',
    'WINDOW wnd[1]  "Exit Processing"',
    "wnd[1]/usr/txtSPOP-TEXTLINE1  label  Do you want to save the data first?",
    "wnd[1]/usr/btnSPOP-OPTION1  button  Yes",
    "wnd[1]/usr/btnSPOP-OPTION2  button  No",
  ].join("\n");
  test("Continue and Enter on MM03's view selection navigate", () => {
    expect(risk({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, VIEWS)).toBe("navigate");
    expect(risk({ do: "key", key: 0 }, VIEWS)).toBe("navigate");
  });
  test("Yes and Enter on a real save question are still commits", () => {
    expect(risk({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" }, SAVE_Q)).toBe("commit");
    expect(risk({ do: "key", key: 0 }, SAVE_Q)).toBe("commit");
    expect(risk({ do: "press", id: "wnd[1]/usr/btnSPOP-OPTION2" }, SAVE_Q)).toBe("navigate");
  });
});

// ---- a screen that only displays (ECCSES-03) ------------------------------------------

const DISPLAY = [
  "TRANSACTION ZT03  PROGRAM ZPROG  SCREEN 4001  SYSTEM XYZ (100) host",
  'WINDOW wnd[0]  "Display Synthetic Order 1: Overview"',
  "wnd[0]/tbar[0]/okcd  command-field",
  "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
  "wnd[0]/tbar[0]/btn[15]  button  Exit (Shift+F3)",
  "wnd[0]/tbar[1]/btn[37]  button  Header output preview (Ctrl+Shift+F1)",
  "wnd[0]/tbar[1]/btn[7]  button  Orders  (List of synthetic orders (F7))",
  "wnd[0]/tbar[1]/btn[39]  button  Loading Units and Aggregation Categories (Ctrl+Shift+F3)",
  "wnd[0]/tbar[1]/btn[20]  button  Issue output (Shift+F8)",
  'wnd[0]/usr/ctxtZHDR-ID  field  Order = "1"  (read-only)',
  "wnd[0]/usr/btnBT_PKON  button  Item conditions",
  "wnd[0]/usr/btnBT_PEIN  button  Schedule lines for item",
  "wnd[0]/usr/btnBT_POPO  button  Position",
  "wnd[0]/usr/btnBT_POAN  button  Create item",
  "wnd[0]/usr/btnBT_START  button  Start workflow",
  "wnd[0]/usr/cntlGRID/shellcont/shell  grid  1 rows; columns: A=Col A",
  "wnd[0]/usr/cntlGRID/shellcont/shell/ZRECALC  button  Recalculate",
  "wnd[0]/mbar  menubar  Order {menu[0]}, Extras {menu[1]}, System {menu[2]}, Help {menu[3]}",
].join("\n");

const DISPLAY_MENUS: MenuEntry[] = [
  { sid: "wnd[0]/mbar/menu[0]", text: "Order", key: "" },
  { sid: "wnd[0]/mbar/menu[0]/menu[0]", text: "Issue Output To", key: "" },
  { sid: "wnd[0]/mbar/menu[0]/menu[1]", text: "Deliver", key: "" },
  { sid: "wnd[0]/mbar/menu[0]/menu[2]", text: "Flag for deletion", key: "" },
  { sid: "wnd[0]/mbar/menu[0]/menu[2]/menu[0]", text: "Immediately", key: "" },
  { sid: "wnd[0]/mbar/menu[1]", text: "Extras", key: "" },
  { sid: "wnd[0]/mbar/menu[1]/menu[0]", text: "Packing proposal", key: "CTRL_F9" },
  { sid: "wnd[0]/mbar/menu[2]", text: "System", key: "" },
  { sid: "wnd[0]/mbar/menu[2]/menu[0]", text: "Own Spool Requests", key: "" },
  { sid: "wnd[0]/mbar/menu[3]", text: "Help", key: "" },
  { sid: "wnd[0]/mbar/menu[3]/menu[0]", text: "Settings...", key: "" },
];

describe("a screen that only displays: its buttons and menu entries navigate", () => {
  const on = (action: Action, view = DISPLAY, ctx: AssessContext = EN) => assessAction(action, view, DISPLAY_MENUS, ctx);

  test("buttons of the transaction run: item conditions, schedule lines, a list of orders, a preview", () => {
    for (const id of ["btnBT_PKON", "btnBT_PEIN", "btnBT_POPO", "wnd[0]/tbar[1]/btn[7]", "wnd[0]/tbar[1]/btn[39]", "wnd[0]/tbar[1]/btn[37]"]) expect([id, on({ do: "press", id }).risk]).toEqual([id, "navigate"]);
    expect(on({ do: "press", id: "btnBT_PKON" }).reason).toBe('button "Item conditions" on a screen that only displays');
    // The key of a button is the button.
    expect(on({ do: "key", key: 7 }).risk).toBe("navigate");
    expect(on({ do: "okcode", value: "/39" }).risk).toBe("navigate");
  });

  test("menu entries of the transaction's own menus run; System and Help stay as they were", () => {
    expect(on({ do: "select", id: "wnd[0]/mbar/menu[1]/menu[0]" }).risk).toBe("navigate");
    expect(on({ do: "key", key: "Control+F9" }).risk).toBe("navigate");
    expect(on({ do: "select", id: "wnd[0]/mbar/menu[0]/menu[1]" }).risk).toBe("navigate");
    expect(on({ do: "select", id: "wnd[0]/mbar/menu[2]/menu[0]" }).risk).toBe("commit");
    expect(on({ do: "select", id: "wnd[0]/mbar/menu[3]/menu[0]" }).risk).toBe("commit");
  });

  test("what writes or acts stays a commit there", () => {
    // A commit word, on the button or on the menu above the entry.
    expect(on({ do: "press", id: "btnBT_POAN" }).risk).toBe("commit");
    expect(on({ do: "select", id: "wnd[0]/mbar/menu[0]/menu[2]/menu[0]" }).risk).toBe("commit");
    // Functions that act beyond the screen: issue output, start a workflow.
    expect(on({ do: "press", id: "wnd[0]/tbar[1]/btn[20]" }).risk).toBe("commit");
    expect(on({ do: "press", id: "btnBT_START" }).risk).toBe("commit");
    expect(on({ do: "select", id: "wnd[0]/mbar/menu[0]/menu[0]" }).risk).toBe("commit");
    // Save by key, a key nothing carries, an unknown button of a grid's toolbar.
    expect(on({ do: "key", key: 11 }).risk).toBe("commit");
    expect(on({ do: "key", key: 9 }).risk).toBe("commit");
    expect(on({ do: "press", id: "wnd[0]/usr/cntlGRID/shellcont/shell/ZRECALC" }).risk).toBe("commit");
    expect(on({ do: "toolbar", id: "wnd[0]/usr/cntlGRID/shellcont/shell", button: "ZRECALC" }).risk).toBe("commit");
  });

  test("the rule needs the title, a system toolbar without Save, and a language whose words are read", () => {
    const press: Action = { do: "press", id: "btnBT_PKON" };
    // The same screen opened to change: the title says so.
    expect(on(press, DISPLAY.replace("Display Synthetic", "Change Synthetic")).risk).toBe("commit");
    expect(on(press, DISPLAY.replace("Display Synthetic Order 1", "Display/Change Synthetic Order 1")).risk).toBe("commit");
    // "Display" in the title and a Save button: not a display screen.
    expect(on(press, DISPLAY.replace("wnd[0]/tbar[0]/btn[3]  button  Back (F3)", "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)\nwnd[0]/tbar[0]/btn[3]  button  Back (F3)")).risk).toBe("commit");
    // The system toolbar was not read: a missing Save proves nothing.
    expect(
      on(
        press,
        DISPLAY.split("\n")
          .filter((l) => !l.startsWith("wnd[0]/tbar[0]/btn["))
          .join("\n"),
      ).risk,
    ).toBe("commit");
    expect(on(press, DISPLAY, { language: "JA" }).risk).toBe("commit");
    expect(on(press, DISPLAY, {}).risk).toBe("commit");
    // A popup over the screen is judged as before.
    const popup = `${DISPLAY}\nWINDOW wnd[1]  "Position"\nwnd[1]/usr/btnZGO  button  Reorganize`;
    expect(on({ do: "press", id: "btnZGO" }, popup).risk).toBe("commit");
  });

  test("German: the title, and a compound that ends in a noun that only shows", () => {
    const de = DISPLAY.replace("Display Synthetic Order 1: Overview", "Synthetischen Auftrag 1 anzeigen: Übersicht")
      .replace("Item conditions", "Positionskonditionen")
      .replace("Issue output (Shift+F8)", "Nachrichtenausgabe (Umsch+F8)");
    expect(on({ do: "press", id: "btnBT_PKON" }, de, { language: "DE" }).risk).toBe("navigate");
    expect(on({ do: "press", id: "wnd[0]/tbar[1]/btn[20]" }, de, { language: "DE" }).risk).toBe("commit");
    // "Statusübersicht" is "Status overview": safe on any screen, as in English.
    const edit = EDIT.replace("Display item details", "Statusübersicht");
    expect(assessAction({ do: "press", id: "btnBT_DETAIL" }, edit, MENUS, { language: "DE" }).risk).toBe("navigate");
    expect(assessAction({ do: "press", id: "btnBT_DETAIL" }, EDIT.replace("Display item details", "Ausgabevorschau"), MENUS, { language: "DE" }).risk).toBe("navigate");
  });
});

// ---- Execute on a selection screen (ECCSES-09) ----------------------------------------

const selection = (title: string, ...controls: string[]) =>
  [
    "TRANSACTION ZREP  PROGRAM ZREPORT  SCREEN 1000  SYSTEM XYZ (100) host",
    `WINDOW wnd[0]  "${title}"`,
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[1]/btn[8]  button  Execute (F8)",
    "wnd[0]/tbar[1]/btn[9]  button  Execute in Background (F9)",
    'wnd[0]/usr/ctxtS_NAME-LOW  field  Name = ""  (edit)',
    "wnd[0]/usr/btn%_S_NAME_%_APP_%-VALU_PUSH  button  Multiple selection",
    ...controls,
  ].join("\n");

describe("Execute on a selection screen: safe for a list, a commit for a report that updates", () => {
  const execs: Action[] = [
    { do: "key", key: 8 },
    { do: "key", key: "F8" },
    { do: "okcode", value: "/8" },
    { do: "press", id: "wnd[0]/tbar[1]/btn[8]" },
  ];
  const all = (view: string, ctx: AssessContext = EN) => execs.map((a) => assessAction(a, view, [], ctx).risk);

  test("a list report runs", () => {
    expect(all(selection("Synthetic Document List", "wnd[0]/usr/chkDATABASE  checkbox  [x] Database"))).toEqual(["navigate", "navigate", "navigate", "navigate"]);
    expect(all(selection("Stock on Posting Date", "wnd[0]/usr/radLGBST  radio  [x] Storage Loc./Batch Stock"))).toEqual(["navigate", "navigate", "navigate", "navigate"]);
  });

  test("a test run box that is not ticked makes Execute a commit; ticked, it runs", () => {
    const off = selection("Synthetic Clearing", "wnd[0]/usr/chkX_TESTL  checkbox  [ ] Test Run");
    expect(all(off)).toEqual(["commit", "commit", "commit", "commit"]);
    expect(assessAction({ do: "key", key: 8 }, off, [], EN).reason).toBe('key 8 is the button "Execute (F8)": this report can update SAP and "Test Run" is not chosen: choose it to run the report without writing');
    expect(all(selection("Synthetic Clearing", "wnd[0]/usr/chkX_TESTL  checkbox  [x] Test Run"))).toEqual(["navigate", "navigate", "navigate", "navigate"]);
    // Ticking the box is input, as on any screen.
    expect(assessAction({ do: "check", id: "chkX_TESTL", value: true }, off, [], EN).risk).toBe("navigate");
  });

  test("the switch is known by its label in other languages, and by its parameter name in any", () => {
    expect(all(selection("Synthetischer Ausgleich", "wnd[0]/usr/chkZFLAG  checkbox  [ ] Testlauf"), { language: "DE" })[0]).toBe("commit");
    expect(all(selection("Synthetischer Ausgleich", "wnd[0]/usr/chkZFLAG  checkbox  [x] Testlauf"), { language: "DE" })[0]).toBe("navigate");
    expect(all(selection("総合", "wnd[0]/usr/chkP_TEST  checkbox  [ ] テスト"), { language: "JA" })[0]).toBe("commit");
    expect(all(selection("総合", "wnd[0]/usr/chkP_TEST  checkbox  [x] テスト"), { language: "JA" })[0]).toBe("navigate");
    expect(all(selection("総合", "wnd[0]/usr/chkTESTRUN  checkbox  [ ] テスト"), { language: "JA" })[0]).toBe("commit");
    // "LATEST" is not a test switch.
    expect(all(selection("Synthetic Document List", "wnd[0]/usr/chkP_LATEST  checkbox  [ ] Latest only"))[0]).toBe("navigate");
  });

  test("a test run that is negated is an update run: chosen, Execute is a commit; not chosen, the report only tests", () => {
    const box = (label: string, on: boolean, name = "P_FLAG") => selection("Synthetic Clearing", `wnd[0]/usr/chk${name}  checkbox  [${on ? "x" : " "}] ${label}`);
    const labels: [string, string[]][] = [
      ["EN", ["No Test Run", "Without test run", "Deactivate Test Run", "Not in test mode", "Do not simulate", "Test run off", "Test run: off", "No real test run", "Test run inactive", "Test run not active", "Omit test run", "Execute without test run", "Do not run in test mode", "Don't execute in test mode", "Do not run as simulation", "Do not perform test run", "Do not run the report in test mode", "Never simulate", "Test run = off", "Test run not performed"]],
      ["DE", ["Ohne Testlauf", "Kein Testlauf", "Keine Simulation", "Nicht im Testmodus", "Testlauf deaktivieren", "Kein echter Testlauf", "Testlauf abgeschaltet", "Testlauf nicht durchführen", "Testlauf nicht ausführen", "Kein Lauf im Testmodus", "Nie simulieren"]],
      ["FR", ["Sans exécution de test", "Pas de simulation", "Désactiver le mode test", "Ne pas exécuter en mode test", "Ne jamais simuler"]],
      ["ES", ["Sin ejecución de test", "No simular", "Desactivar modo de prueba", "No ejecutar en modo de prueba", "No ejecutar simulación"]],
      ["PT", ["Sem execução de teste"]],
      ["IT", ["Senza esecuzione di test"]],
      ["NL", ["Geen proefrun"]],
    ];
    for (const [language, texts] of labels)
      for (const label of texts) {
        expect([label, all(box(label, true), { language })]).toEqual([label, ["commit", "commit", "commit", "commit"]]);
        expect([label, assessAction({ do: "key", key: 8 }, box(label, true), [], { language }).reason]).toEqual([label, expect.stringContaining(`"${label}" is chosen on this selection screen, so the report updates SAP`)]);
        expect([label, all(box(label, false), { language })[0]]).toEqual([label, "navigate"]);
      }
    expect(all(box("", true, "P_NOTEST"), { language: "JA" })[0]).toBe("commit");
    // The parameter's name does not outweigh its label.
    expect(all(box("No Test Run", true, "P_TEST"))[0]).toBe("commit");
    // A negation of something else leaves the test run one.
    for (const label of ["Test run without posting", "No update, test run only", "Test run (no posting)", "Test run (log off)", "Test run - messages off", "Test run with log off", "Testlauf, Protokoll aus", "Simulation, messages disabled", "No log in test run", "No run log in test mode", "Do not save in test mode", "Execute in test mode", "Testlauf ausführen", "Test run (Y/N)", "Simulation, not posted"]) {
      expect([label, all(box(label, true))[0]]).toEqual([label, "navigate"]);
      expect([label, all(box(label, false))[0]]).toEqual([label, "commit"]);
    }
  });

  test("a label that holds a negated test run and says more shows no run without writing, ticked or not", () => {
    const log = (on: boolean, label: string) => `wnd[0]/usr/chkP_FLAG  checkbox  [${on ? "x" : " "}] ${label}`;
    const test = (on: boolean) => `wnd[0]/usr/chkP_RUN  checkbox  [${on ? "x" : " "}] Test Run`;
    for (const label of ["Send mail (not in test mode)", "No simulation log", "Do not skip simulation", "Messages in test run off", "Test run: no", "No update run", "Test run: N", "Test run not required", "Test run is not selected", "No longer in test mode", "Without prior test run", "Ohne vorherigen Testlauf", "Bypass test run", "Prevent test run", "Update instead of test run", "Statt Testlauf buchen", "Hors mode test", "Test run no longer active", "Cancel test run", "Exit test mode", "Do not run postings in test mode"]) {
      for (const on of [true, false]) {
        expect([label, on, all(selection("Synthetic Clearing", log(on, label)))]).toEqual([label, on, ["commit", "commit", "commit", "commit"]]);
        // A test run beside it decides.
        expect([label, on, all(selection("Synthetic Clearing", test(true), log(on, label)))[0]]).toEqual([label, on, "navigate"]);
        expect([label, on, all(selection("Synthetic Clearing", test(false), log(on, label)))[0]]).toEqual([label, on, "commit"]);
      }
      expect(assessAction({ do: "key", key: 8 }, selection("Synthetic Clearing", log(true, label)), [], EN).reason).toContain(`"${label}" does not say clearly`);
    }
  });

  test("an update run that is chosen is a commit, whatever else is ticked", () => {
    const radios = (test: boolean) => selection("Synthetic Revaluation", `wnd[0]/usr/radP_TEST  radio  [${test ? "x" : " "}] Simulation`, `wnd[0]/usr/radP_ECHT  radio  [${test ? " " : "x"}] Update run`);
    expect(all(radios(false))[0]).toBe("commit");
    expect(all(radios(true))[0]).toBe("navigate");
    expect(assessAction({ do: "key", key: 8 }, radios(false), [], EN).reason).toContain('"Update run" is chosen on this selection screen');
  });

  test("a title that names what the report does, and no list, is a commit", () => {
    for (const title of ["Deletion of Jobs", "Batch Input: Process All Sessions", "Close Period for Synthetic Records", "Selection Program for Issuing Output", "Inbound Processing of IDocs Ready for Passing"])
      expect([title, all(selection(title))[0]]).toEqual([title, "commit"]);
    for (const title of ["Maintain Billing Due List", "Display Release Log", "Synthetic Line Item Display", "Stock Overview: Company Code/Plant"]) expect([title, all(selection(title))[0]]).toEqual([title, "navigate"]);
    // A title in a language whose words are not read says nothing.
    expect(all(selection("Deletion of Jobs"), { language: "JA" })[0]).toBe("navigate");
  });

  test("R3: a report that asks how its list looks, and a screen of a dialog program, run whatever the title says", () => {
    // ME28: the title names an action, the screen asks for the scope of the list.
    const release = "Release (Approve) Synthetic Documents";
    expect(all(selection(release))[0]).toBe("commit");
    expect(all(selection(release, 'wnd[0]/usr/ctxtLISTU  field  Scope of List = "BEST"  (edit)'))).toEqual(["navigate", "navigate", "navigate", "navigate"]);
    expect(all(selection(release, "wnd[0]/usr/chkP_MITPOS  checkbox  [ ] List with Items"))[0]).toBe("navigate");
    expect(all(selection(release, 'wnd[0]/usr/ctxtP_VARI  field  レイアウト = ""  (edit)'), { language: "JA" })[0]).toBe("navigate");
    expect(all(selection("Synthetische Belege freigeben", 'wnd[0]/usr/ctxtZZ1  field  Listumfang = "BEST"  (edit)'), { language: "DE" })[0]).toBe("navigate");
    // A value that holds the word is no label.
    expect(all(selection(release, 'wnd[0]/usr/ctxtZZ1  field  Name = "LIST"  (edit)'))[0]).toBe("commit");
    // A test run that is not ticked still decides.
    expect(all(selection(release, 'wnd[0]/usr/ctxtLISTU  field  Scope of List = "BEST"  (edit)', "wnd[0]/usr/chkTESTRUN  checkbox  [ ] Test Run"))[0]).toBe("commit");
    // SM13: a module pool's screen 1000 with Execute; its title names the object ("Update Requests").
    const sm13 = selection("Update Requests: Initial Screen").replace("PROGRAM ZREPORT", "PROGRAM SAPMZSYN").replace(/\n[^\n]*S_NAME[^\n]*/g, "");
    expect(all(sm13)).toEqual(["navigate", "navigate", "navigate", "navigate"]);
    expect(all(sm13.replace("PROGRAM SAPMZSYN", "PROGRAM ZREPORT"))[0]).toBe("commit");
  });

  test("the menu entry that carries F8 is judged the same; pushbuttons of the selection stay safe", () => {
    const menus: MenuEntry[] = [
      { sid: "wnd[0]/mbar/menu[0]", text: "Program", key: "" },
      { sid: "wnd[0]/mbar/menu[0]/menu[0]", text: "Execute", key: "F8" },
    ];
    const off = selection("Synthetic Clearing", "wnd[0]/usr/chkX_TESTL  checkbox  [ ] Test Run");
    expect(assessAction({ do: "select", id: "wnd[0]/mbar/menu[0]/menu[0]" }, off, menus, EN).risk).toBe("commit");
    expect(assessAction({ do: "press", id: "btn%_S_NAME_%_APP_%-VALU_PUSH" }, off, menus, EN).risk).toBe("navigate");
    expect(assessAction({ do: "press", id: "wnd[0]/tbar[1]/btn[9]" }, off, menus, EN).risk).toBe("commit");
  });

  test("a pushbutton of the selection screen runs, unless its words act, or it executes a report that updates", () => {
    const press = (text: string, ...more: string[]) => assessAction({ do: "press", id: "wnd[0]/usr/btnZPUSH" }, selection("Synthetic Document List", `wnd[0]/usr/btnZPUSH  button  ${text}`, ...more), [], EN);
    for (const text of ["Settings", "Technical name", "Date and Period", "Date and Preview Period", "Reset", "Multiple selection", "Maintain Selections", "Execute", "Run", "Start", "Online", "Execute  (Run the report)", "Output Format", "Print Parameters", "Printer", "Default Printer", "Drucker", "Output Fields", "Output Control", "Start Date", "Ausgabeformat", "Paramètres d'impression", "Execute Search", "Suche starten", "Lancer la recherche", "Run Simulation", "Maintain Selection Criteria", "Selektionskriterien pflegen"]) expect([text, press(text).risk]).toEqual([text, "navigate"]);
    for (const text of ["Settle", "Print List", "Assign Items", "Start Payment Run", "Execute  (Post the items)", "Run in Background", "Purge Data", "Close Period", "Reset Status", "Details and Assign", "Wipe History", "Print", "Output Format and Print", "Start Search and Settle", "Maintain Selection Criteria and Status"]) expect([text, press(text).risk]).toEqual([text, "commit"]);
    const unticked = "wnd[0]/usr/chkX_TESTL  checkbox  [ ] Test Run";
    for (const text of ["Execute", "Run", "Online", "Execute  (Run the report)", "Run Simulation", "Start Search"]) expect([text, press(text, unticked)]).toEqual([text, expect.objectContaining({ risk: "commit", reason: expect.stringContaining('"Test Run" is not chosen') })]);
    expect(press("Execute", unticked.replace("[ ]", "[x]")).risk).toBe("navigate");
    expect(press("Settings", unticked).risk).toBe("navigate");
  });

  test("F8 away from a selection screen is as before", () => {
    expect(risk({ do: "key", key: 8 })).toBe("navigate");
  });
});

describe("transaction codes with a dot", () => {
  test("/nF.13 opens a transaction", () => {
    expect(risk({ do: "okcode", value: "/nF.13" })).toBe("navigate");
    expect(risk({ do: "okcode", value: "/oF.05" })).toBe("navigate");
  });
});

describe("the views' notes leave parseView and the verdicts as they were", () => {
  // The same synthetic screen twice: plain, and with every note the readers add now.
  const lines = (noted: boolean) =>
    [
      "TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "Change Synthetic Order: Overview"',
      "wnd[0]/tbar[0]/okcd  command-field",
      "wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)",
      "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
      `wnd[0]/usr/btnBT_POST  button  Post${noted ? "  (greyed out: SAP does not offer it now)" : ""}`,
      `wnd[0]/usr/btnBT_DETAIL  button  Display item details${noted ? '  (behind ">>")' : ""}`,
      `wnd[0]/usr/ctxtZHDR-KUNNR  field  Sold-to = "2200"  (edit)${noted ? "  required  (cursor here)" : ""}`,
      `wnd[0]/usr/cmbZHDR-TYPE  dropdown  Type = "A" Single  (edit)${noted ? "  required  2 options: A:Single, B:Bulk" : ""}`,
      `wnd[0]/usr/tabsTS/tabpT\\01  tab  Sales${noted ? " (selected)" : ""}`,
      "wnd[0]/usr/tabsTS/tabpT\\02  tab  Shipping",
      `wnd[0]/usr/lblICON_STATUS  label  ${noted ? 'icon "Released"' : "Released"}`,
      `wnd[0]/usr/tblZITEMS  table  rows 3 (visible 3)${noted ? "; columns on screen: 1-2; off screen: columns 3" : ""}; columns: Item | Material | Plant`,
      'wnd[0]/usr/tblZITEMS/ctxtZPOS-MATNR[1,0]  field   = "M-08"  (edit)',
      `wnd[0]/usr/cntlEDIT/shellcont/shell  text-editor  ${noted ? "2 lines" : '"Deliver to gate 1 before noon"'}`,
      ...(noted ? ["  line 1: Deliver to gate 1", "  line 2: before noon"] : []),
      "wnd[0]/sbar  status  S: Document was saved",
      `wnd[0]/mbar  menubar  Order {menu[0]}, Edit {menu[1]}${noted ? '  (its menus and their entries: sap_look with id "mbar"; one menu whole: id "menu[N]")' : ""}`,
      'WINDOW wnd[1]  "Information"',
      `wnd[1]/usr/lblICON  label  ${noted ? 'icon "Information"' : "Information"}`,
      "wnd[1]/usr/txtMESSTXT1  label  The document was saved and posted",
      "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)",
    ].join("\n");
  const plain = lines(false);
  const noted = lines(true);

  test("the same controls, of the same kinds; the editor's lines are no controls", () => {
    const shape = (v: string) => parseView(v).map((w) => [w.number, w.title, w.controls.map((c) => `${c.id} ${c.kind}`)]);
    expect(shape(noted)).toEqual(shape(plain));
  });

  test("each action is judged as on the plain screen", () => {
    const actions: Action[] = [
      { do: "press", id: "btnBT_POST" },
      { do: "press", id: "btnBT_DETAIL" },
      { do: "press", id: "wnd[0]/tbar[0]/btn[11]" },
      { do: "set", id: "ctxtZHDR-KUNNR", value: "2300" },
      { do: "combo", id: "cmbZHDR-TYPE", key: "B" },
      { do: "select", id: "tabpT\\02" },
      { do: "set", id: "ctxtZPOS-MATNR[1,0]", value: "M-09" },
      { do: "set", id: "cntlEDIT/shellcont/shell", value: "x" },
      { do: "press", id: "wnd[1]/tbar[0]/btn[0]" },
      { do: "key", key: "Enter" },
      { do: "key", key: "F3" },
      { do: "f4", id: "ctxtZHDR-KUNNR" },
    ];
    for (const a of actions) {
      const before = assessAction(a, plain, MENUS, EN);
      const after = assessAction(a, noted, MENUS, EN);
      // The reason may quote the button's line with the reader's note ("Post (greyed out: ...)"); the verdict is the same.
      const reason = (r: string | undefined) => r?.replace(/ \(greyed out: SAP does not offer it now\)/, "");
      expect([JSON.stringify(a), after.risk, reason(after.reason)]).toEqual([JSON.stringify(a), before.risk, before.reason]);
    }
  });
});

// Field test 2026-12-12, F9: the Web GUI screens of the refusals, synthetic.
describe("assess: reads refused by their labels in the field test run under writes off (F9)", () => {
  const POPUP = [
    ...EDIT.split("\n"),
    'WINDOW wnd[1]  "Synthetic Selection"',
    'wnd[1]/usr/txtKEY1-LOW  field  Name = ""  (edit)',
    "wnd[1]/tbar[0]/btn[0]  button  Execute (Enter)",
    "wnd[1]/tbar[0]/btn[12]  button  Cancel dialog (Escape)",
  ].join("\n");
  const JOBS = [
    "TRANSACTION ZT37  PROGRAM ZPROG  SCREEN 120  SYSTEM XYZ (100) host",
    'WINDOW wnd[0]  "Synthetic Job Overview"',
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[1]/btn[2]  button  Job details (Job Details (F2))",
    "wnd[0]/tbar[1]/btn[5]  button  Import Overview (F5)",
    "wnd[0]/tbar[1]/btn[6]  button  Extended Job Selection (F6)",
    "wnd[0]/tbar[1]/btn[13]  button  Job Selection (Job Overview: All Jobs (Shift+F1))",
    "wnd[0]/tbar[1]/btn[14]  button  Import (Shift+F2)",
    "wnd[0]/tbar[1]/btn[16]  button  Job Wizard (Shift+F4)",
    "wnd[0]/usr/btnVIM_POSI_PUSH  button  Position...",
    "wnd[0]/usr/btnTXT  button  Text View",
  ].join("\n");
  test("a popup's Cancel naming the dialog leaves it; its Execute (Enter) on a popup selection stays refused", () => {
    expect(risk({ do: "press", id: "wnd[1]/tbar[0]/btn[12]" }, POPUP)).toBe("navigate");
    // What Execute runs after a popup's selection is the program's code, not a report: not known to be safe.
    expect(risk({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, POPUP)).toBe("commit");
  });
  test("job selection and details, Import Overview, Position, a view switch: navigate; Import and a job function stay writes", () => {
    for (const id of ["wnd[0]/tbar[1]/btn[2]", "wnd[0]/tbar[1]/btn[5]", "wnd[0]/tbar[1]/btn[6]", "wnd[0]/tbar[1]/btn[13]", "wnd[0]/usr/btnVIM_POSI_PUSH", "wnd[0]/usr/btnTXT"])
      expect([id, risk({ do: "press", id }, JOBS)]).toEqual([id, "navigate"]);
    for (const id of ["wnd[0]/tbar[1]/btn[14]", "wnd[0]/tbar[1]/btn[16]"]) expect([id, risk({ do: "press", id }, JOBS)]).toEqual([id, "commit"]);
  });
  test("on a screen that only displays, a verb beside a record of jobs stays refused", () => {
    const display = [
      "TRANSACTION ZT37  PROGRAM ZPROG  SCREEN 130  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "Display Job"',
      "wnd[0]/tbar[0]/okcd  command-field",
      "wnd[0]/tbar[1]/btn[7]  button  Stop all jobs",
      "wnd[0]/tbar[1]/btn[8]  button  Stop job details",
      "wnd[0]/tbar[1]/btn[9]  button  Job details",
    ].join("\n");
    for (const id of ["wnd[0]/tbar[1]/btn[7]", "wnd[0]/tbar[1]/btn[8]"]) expect([id, risk({ do: "press", id }, display)]).toEqual([id, "commit"]);
    expect(risk({ do: "press", id: "wnd[0]/tbar[1]/btn[9]" }, display)).toBe("navigate");
  });
});

describe("assess: combined write+logoff controls and updating popup selection screens (SAP-222)", () => {
  test("buttons and menu entries that both save and log off are refused via ActionError", () => {
    const view = [
      "TRANSACTION ZTEST  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "Edit Order"',
      "wnd[0]/tbar[0]/okcd  command-field",
      "wnd[0]/tbar[0]/btn[11]  button  Log Off (Ctrl+S)",
      "wnd[0]/tbar[1]/btn[20]  button  Save and Log Off",
      "wnd[0]/tbar[1]/btn[21]  button  Save and Log Off (Ctrl+S)",
      "wnd[0]/tbar[1]/btn[22]  button  Log Off",
    ].join("\n");
    const menus = [
      { sid: "wnd[0]/mbar/menu[5]", text: "System", key: "" },
      { sid: "wnd[0]/mbar/menu[5]/menu[0]", text: "Save and Log Off", key: "" },
      { sid: "wnd[0]/mbar/menu[5]/menu[1]", text: "Log Off", key: "Ctrl+S" },
      { sid: "wnd[0]/mbar/menu[5]/menu[2]", text: "Log Off", key: "" },
    ];
    for (const id of ["wnd[0]/tbar[0]/btn[11]", "wnd[0]/tbar[1]/btn[20]", "wnd[0]/tbar[1]/btn[21]"]) {
      expect(() => assessAction({ do: "press", id }, view, menus, EN)).toThrow(/separate steps/);
    }
    expect(assessAction({ do: "press", id: "wnd[0]/tbar[1]/btn[22]" }, view, menus, EN)).toMatchObject({ risk: "commit", closes: true });
    expect(() => assessAction({ do: "select", id: "wnd[0]/mbar/menu[5]/menu[0]" }, view, menus, EN)).toThrow(/separate steps/);
    expect(() => assessAction({ do: "select", id: "wnd[0]/mbar/menu[5]/menu[1]" }, view, menus, EN)).toThrow(/separate steps/);
    expect(assessAction({ do: "select", id: "wnd[0]/mbar/menu[5]/menu[2]" }, view, menus, EN)).toMatchObject({ risk: "commit", closes: true });

    const popup = [
      "TRANSACTION ZTEST  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "Edit Order"',
      "wnd[0]/tbar[0]/okcd  command-field",
      'WINDOW wnd[1]  "Confirm"',
      'wnd[1]/usr/txtMSG  label  "Save changes and log off?"',
      "wnd[1]/usr/btnYES  button  Yes",
      "wnd[1]/usr/btnNO  button  Cancel",
    ].join("\n");
    expect(() => assessAction({ do: "press", id: "wnd[1]/usr/btnYES" }, popup, [], EN)).toThrow(/separate steps/);
    expect(() => assessAction({ do: "key", key: "Enter" }, popup, [], EN)).toThrow(/separate steps/);
  });

  test("updating popup selection screen: F8 button/key and Enter button/key are commit", () => {
    const withButtons = [
      "TRANSACTION ZUPD  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "Display Overview"',
      "wnd[0]/tbar[0]/okcd  command-field",
      'WINDOW wnd[1]  "Update Material Prices"',
      'wnd[1]/usr/btn%_P_MAT_%_APP_%-VALU_PUSH  button  Multiple Selection',
      'wnd[1]/usr/ctxtP_MAT-LOW  field  Material = "MAT1"  (edit)',
      'wnd[1]/usr/chkP_TEST  checkbox  [ ] Test run',
      "wnd[1]/tbar[0]/btn[8]  button  Execute (F8)",
      "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)",
      "wnd[1]/tbar[0]/btn[12]  button  Cancel (F12)",
    ].join("\n");
    const noButtons = [
      "TRANSACTION ZUPD  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100) host",
      'WINDOW wnd[0]  "Display Overview"',
      "wnd[0]/tbar[0]/okcd  command-field",
      'WINDOW wnd[1]  "Update Material Prices"',
      'wnd[1]/usr/btn%_P_MAT_%_APP_%-VALU_PUSH  button  Multiple Selection',
      'wnd[1]/usr/ctxtP_MAT-LOW  field  Material = "MAT1"  (edit)',
      'wnd[1]/usr/chkP_TEST  checkbox  [ ] Test run',
    ].join("\n");
    expect(risk({ do: "press", id: "wnd[1]/tbar[0]/btn[8]" }, withButtons)).toBe("commit");
    expect(risk({ do: "key", key: "F8" }, withButtons)).toBe("commit");
    expect(risk({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" }, withButtons)).toBe("commit");
    expect(risk({ do: "key", key: "F8" }, noButtons)).toBe("commit");
    expect(risk({ do: "key", key: "Enter" }, noButtons)).toBe("commit");
    expect(risk({ do: "press", id: "wnd[1]/tbar[0]/btn[12]" }, withButtons)).toBe("navigate");
    // Read-only test run checked on a benign popup selection still runs.
    const testRun = withButtons.replace('WINDOW wnd[1]  "Update Material Prices"', 'WINDOW wnd[1]  "Find Materials"').replace("[ ] Test run", "[x] Test run");
    expect(risk({ do: "press", id: "wnd[1]/tbar[0]/btn[8]" }, testRun)).toBe("navigate");
    expect(risk({ do: "key", key: "F8" }, testRun)).toBe("navigate");
  });
});

// Field test of the 0.9.0 check (SAP-219): SM59 on S/4 Web GUI, a tree's toolbar under a container in a container.
// The compact view names that toolbar by a handle that drops the middle of its id ("cntlZRFC_AREA/shellcont[1]/shell"
// for ".../cntlZRFC_AREA/shellcont/shell/shellcont[1]/shell"); {"do":"toolbar","id":<that handle>,"button":"Display"}
// found no button and was refused as "toolbar button Display, which the view does not show". Synthetic screen.
describe("assess: a toolbar named by the handle the compact view writes for it (SAP-219)", () => {
  const BOX = "wnd[0]/usr/cntlZRFC_AREA/shellcont/shell/shellcont[1]/shell";
  const TREE = [
    "TRANSACTION ZRFC  PROGRAM ZRFCPROG  SCREEN 100  SYSTEM XYZ (100) host",
    'WINDOW wnd[0]  "Synthetic Connections"',
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    "wnd[0]/tbar[0]/okcd  command-field",
    "wnd[0]/tbar[1]/btn[6]  button  Activate All  (Activate all lists (F6))",
    `${BOX}/btnUPDATE  button  Refresh`,
    `${BOX}/btnSEARCH  button  Search`,
    `${BOX}/btnCREATE  button  Create`,
    `${BOX}/btnCHANGE  button  Change`,
    `${BOX}/btnDISPLAY  button  Display`,
    `${BOX}/btnDELETE  button  Delete`,
    "wnd[0]/usr/cntlZRFC_AREA/shellcont/shell/shellcont[1]/shell[1]  tree  2 nodes shown; columns: Connections | Type",
    "  [+] Group A | 3  {node 1}",
    "  [+] Group B | G  {node 2}",
  ].join("\n");
  const HANDLE = "cntlZRFC_AREA/shellcont[1]/shell";
  test("the compact view names the toolbar by that handle", () => {
    expect(compact(TREE)).toContain(`${HANDLE}  toolbar  Refresh {btnUPDATE}, Search {btnSEARCH}, Create {btnCREATE}, Change {btnCHANGE}, Display {btnDISPLAY}, Delete {btnDELETE}`);
  });
  test("Display and Search by their text or their code: judged as that button, which the reader presses; run with writes off", () => {
    for (const button of ["Display", "DISPLAY", "btnDISPLAY", "Search"]) {
      const a = { do: "toolbar", id: HANDLE, button };
      const judged = assessAction(a, TREE, [], EN);
      expect([button, judged.risk, decide(policyFromEnv({ SAP_WRITE: "off" }), a, judged).run]).toEqual([button, "navigate", true]);
    }
    expect(toolbarButtonIn(TREE, HANDLE, "Display")).toBe(`${BOX}/btnDISPLAY`);
    expect(toolbarButtonIn(TREE, HANDLE, "Refresh")).toBe(`${BOX}/btnUPDATE`);
  });
  test("Create, Change and Delete of the same toolbar stay refused, judged as those buttons; the hand-over names the button, not the toolbar", () => {
    // PR #353 review: the 0.9.0 field test's refusal said "ask the user to press cntlSM59CNTL_AREA/shellcont[1]/shell".
    for (const [button, text, code] of [
      ["Create", "Create", "CREATE"],
      ["Change", "Change", "CHANGE"],
      ["Delete", "Delete", "DELETE"],
      ["btnDELETE", "Delete", "DELETE"],
    ] as const) {
      for (const id of [HANDLE, BOX]) {
        const a = { do: "toolbar", id, button };
        const judged = assessAction(a, TREE, [], EN);
        const v = decide(policyFromEnv({ SAP_WRITE: "off" }), a, judged, false, false, "tab");
        expect([button, id, judged.risk, v.run]).toEqual([button, id, "commit", false]);
        expect(judged.reason).not.toContain("which the view does not show");
        expect([button, id, "refused" in v ? v.refused : ""]).toEqual([button, id, expect.stringContaining(`ask the user to press "${text}" (${BOX}/btn${code}) in their SAP tab`)]);
      }
    }
    expect(toolbarButtonIn(TREE, HANDLE, "Delete")).toBe(`${BOX}/btnDELETE`);
  });
  test("the hand-over's id is text only: the call the guard judged keeps the toolbar's id and the button the agent wrote", () => {
    const a = { do: "toolbar", id: HANDLE, button: "Delete" };
    const judged = assessAction(a, TREE, [], EN);
    expect(asJudged(a, judged)).toEqual(a);
    // A read keeps its verdict and its call.
    const d = { do: "toolbar", id: HANDLE, button: "Display" };
    const read = assessAction(d, TREE, [], EN);
    expect([read.risk, asJudged(d, read)]).toEqual(["navigate", d]);
  });
  test("a handle that names two toolbars with that text: none is chosen, refused as before", () => {
    const two = `${TREE}\nwnd[0]/usr/cntlZRFC_AREA/shellcont/shell/shellcont[2]/shellcont[1]/shell/btnDISPLAY  button  Display`;
    const a = { do: "toolbar", id: HANDLE, button: "Display" };
    expect(toolbarButtonIn(two, HANDLE, "Display")).toBeUndefined();
    expect(assessAction(a, two, [], EN).risk).toBe("commit");
  });
});
