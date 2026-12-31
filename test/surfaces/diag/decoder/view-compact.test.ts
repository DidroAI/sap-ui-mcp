/**
 * The compact view (sap_look without full, and the answer of sap_act) says less where saying more costs
 * every later step of a run its tokens (live 2026-11-25: a DIAG run read 2.2 times the tokens of a
 * scripting run of the same scenario). What it leaves out is still in the full view, and in a look by id:
 * - a grid names each column by its id and its long title only (any of its titles still names it in an
 *   action), and the columns empty in every row on show by id only;
 * - a table control names, right of what SAP GUI shows, the columns open for input by title only;
 * - the function keys every screen has (Help, Possible Entries, Find, Print, the page keys, New GUI Window),
 *   and on SAP Easy Access every key: the command field is what is used there;
 * - a selection screen's texts (%_SAUART_%_APP_%-TEXT) as plain text: they are labels;
 * - function keys after the first 12, greyed out keys, a window behind a popup, a multiple selection button's
 *   generated function code (the last part of this file);
 * - an icon with a quick info (@5D\QRelease possible@) as its text.
 * A grid's rows read by range say which rows they are, not "49 more rows (22 sent so far)".
 */
import { describe, expect, test } from "bun:test";
import type { DiagControl, DiagElement, DiagKey, DiagScreen, DiagTable, DiagWindow } from "../../../../src/surfaces/diag/decoder/screen.js";
import { diagView } from "../../../../src/surfaces/diag/decoder/view.js";
import { resolveTarget } from "../../../../src/surfaces/diag/index.js";
import { namedControl } from "../../../../src/surfaces/diag/plan.js";

const key = (vkey: number, k: string, text: string, tooltip = ""): DiagKey => ({ vkey, key: k, text, tooltip, icon: "", enabled: true });

function screenOf(over: Partial<DiagWindow>): DiagScreen {
  return {
    mode: 0,
    step: 1,
    session: { system: "ABA", client: "800", user: "U", tcode: "X" },
    windows: [{ index: 0, modal: false, title: "T", program: "ZPROG", dynpro: "0100", guiStatus: "", guiStatusProgram: "", size: { rows: 20, cols: 156 }, menus: [], toolbar: [], keys: [], elements: [], tabstrips: [], tables: [], controls: [], containers: [], ...over }],
  } as unknown as DiagScreen;
}

const GRID: DiagControl = {
  id: 132,
  kind: "grid",
  type: "SAPGUI.GridViewCtrl.1",
  container: "GRIDCONTROL",
  area: { row: 11, col: 0, width: 118, height: 8 },
  grid: {
    columns: [
      { name: "STATUSICON", title: "Status", titles: ["Status"], tooltip: "", width: 4, position: 0 },
      { name: "BNFPO", title: "Item of requisition", titles: ["Item of requisition", "Item", "Requisn. item", "Req. item"], tooltip: "", width: 5, position: 1 },
      { name: "MATNR", title: "Material", titles: ["Material"], tooltip: "", width: 18, position: 2 },
      { name: "ICON", title: "Status", titles: ["Status"], tooltip: "", width: 18, position: 3 },
    ],
    rows: [{ index: 0, cells: ["", "10", "DPC2015", "@5D\\QRelease possible@"] }],
    totalRows: 1,
  },
};

describe("a grid in the compact view", () => {
  test("one title per column; the empty ones by id after the others; an icon's quick info as text", () => {
    const lines = diagView(screenOf({ controls: [GRID] }), { compact: true }).split("\n");
    expect(lines).toContain("cntlGRIDCONTROL/shell  grid  1 rows; columns: BNFPO=Item of requisition | MATNR=Material | ICON=Status; empty in these rows: STATUSICON");
    expect(lines).toContain("  row 0: 10 | DPC2015 | Release possible");
  });
  test("the full view keeps every title and every column", () => {
    const lines = diagView(screenOf({ controls: [GRID] })).split("\n");
    expect(lines).toContain("r11  grid GRIDCONTROL (shell 132)  1 rows, 4 columns: STATUSICON=Status | BNFPO=Item of requisition / Item / Requisn. item / Req. item | MATNR=Material | ICON=Status");
    expect(lines).toContain("  row 0:  | 10 | DPC2015 | @5D\\QRelease possible@");
  });
  test("rows read by range say which rows they are", () => {
    const g = { ...GRID, grid: { ...GRID.grid, totalRows: 71, rows: [49, 50, 51].map((i) => ({ index: i, cells: ["", String(i), "M", ""] })) } } as DiagControl;
    const lines = diagView(screenOf({ controls: [g] }), { maxRows: 1000 }).split("\n");
    expect(lines.at(-1)).toBe("  (rows 49 to 51 of 71)");
    // From the first row, the rest is counted as before.
    const first = { ...GRID, grid: { ...GRID.grid, totalRows: 71, rows: [0, 1].map((i) => ({ index: i, cells: ["", String(i), "M", ""] })) } } as DiagControl;
    expect(diagView(screenOf({ controls: [first] })).split("\n").at(-1)).toBe('  ... 69 more rows (2 sent so far): sap_look {"id":"GRIDCONTROL","rows":"2-70"} reads them');
  });  test("the classic views' cap (SAP-58): every row up to 120 sent, the first 50 and the exact call past it", () => {
    const sent = (n: number) => ({ ...GRID, grid: { ...GRID.grid, totalRows: n, rows: Array.from({ length: n }, (_, i) => ({ index: i, cells: ["", String(i), `M-${i}`, ""] })) } }) as DiagControl;
    const all = diagView(screenOf({ controls: [sent(71)] }), { compact: true }).split("\n");
    expect(all.filter((l) => l.startsWith("  row ")).length).toBe(71);
    expect(all.some((l) => l.startsWith("  ..."))).toBe(false);
    const many = diagView(screenOf({ controls: [sent(400)] }), { compact: true }).split("\n");
    expect(many.filter((l) => l.startsWith("  row ")).length).toBe(50);
    expect(many.at(-1)).toBe('  ... 350 more rows: sap_look {"id":"cntlGRIDCONTROL/shell","rows":"50-249"} reads them (200 at a time)');
  });
});

const col = (index: number, name: string, title: string, at: number, visible = true) => ({ index, position: index, name, title, width: 8, col: at, visible });
const cell = (column: number, text: string, input = true) => ({ column, text, kind: "field" as const, input, hidden: false });
const TABLE = {
  name: "TABLE",
  program: "SAPLFSKB",
  title: "0 Items",
  row: 11,
  col: 1,
  width: 30,
  height: 3,
  columns: [col(0, "ACGL_ITEM-HKONT", "G/L acct", 3), col(1, "ACGL_ITEM-WRBTR", "Amount", 12), col(2, "ACGL_ITEM-ZUONR", "Assignment", 21), col(3, "ACGL_ITEM-KOSTL", "Cost center", 30, false), col(4, "ACGL_ITEM-AUFNR", "Order", 39, false), col(5, "ACGL_ITEM-DMBTR", "Loc.curr.amount", 48, false)],
  rows: [0, 1].map((i) => ({ index: i, row: 12 + i, empty: i > 0, cells: [cell(0, i ? "" : "476000"), cell(1, ""), cell(2, ""), cell(3, i ? "" : "1000"), cell(4, ""), cell(5, "", false)] })),
  totalRows: 12,
  visibleRows: 2,
  path: [],
} as unknown as DiagTable;

describe("a wide grid in the compact view", () => {
  test("its first 15 columns, the others by id, as on the other surfaces", () => {
    const columns = Array.from({ length: 20 }, (_, i) => ({ name: `C${i}`, title: `Title ${i}`, titles: [`Title ${i}`], tooltip: "", width: 5, position: i }));
    const wide = { ...GRID, grid: { columns, rows: [{ index: 0, cells: columns.map((_, i) => `v${i}`) }], totalRows: 1 } } as unknown as DiagControl;
    const lines = diagView(screenOf({ controls: [wide] }), { compact: true }).split("\n");
    expect(lines).toContain('cntlGRIDCONTROL/shell  grid  1 rows; columns: C0=Title 0 | C1=Title 1 | C2=Title 2 | C3=Title 3 | C4=Title 4 | C5=Title 5 | C6=Title 6 | C7=Title 7 | C8=Title 8 | C9=Title 9 | C10=Title 10 | C11=Title 11 | C12=Title 12 | C13=Title 13 | C14=Title 14; 5 more columns, read with sap_look id and "cols" (ids or titles): C15, C16, C17, C18, C19');
    expect(lines).toContain("  row 0: v0 | v1 | v2 | v3 | v4 | v5 | v6 | v7 | v8 | v9 | v10 | v11 | v12 | v13 | v14");
    // The full view keeps them all.
    expect(diagView(screenOf({ controls: [wide] }))).toContain("v19");
  });
});

describe("a grid's and a table control's id: the one the compact view writes, SAP GUI scripting's, and DIAG's own", () => {
  const s = screenOf({ controls: [GRID], tables: [TABLE] });
  const ids = diagView(s, { compact: true }).split("\n").filter((l) => /^\S+ {2}(grid|table) {2}/.test(l)).map((l) => l.split("  ")[0]);
  test("the view writes scripting's ids", () => expect(ids).toEqual(["tblSAPLFSKBTABLE", "cntlGRIDCONTROL/shell"]));
  test("each names the control its old id names, for actions and reads", () => {
    for (const id of ["cntlGRIDCONTROL/shell", "wnd[0]/usr/cntlGRIDCONTROL/shell", "cntlGRIDCONTROL/shellcont[1]/shell", "GRIDCONTROL", "shell 132"]) expect(namedControl(s, id)).toMatchObject({ kind: "grid", id: "GRIDCONTROL" });
    for (const id of ["tblSAPLFSKBTABLE", "wnd[0]/usr/tblSAPLFSKBTABLE", "TABLE"]) expect(namedControl(s, id)).toMatchObject({ kind: "table", id: "TABLE" });
    // A row of the grid by either id.
    expect(resolveTarget(s, { do: "press", id: "cntlGRIDCONTROL/shell[0]" })).toEqual(resolveTarget(s, { do: "press", id: "GRIDCONTROL[0]" }) as never);
    expect(resolveTarget(s, { do: "press", id: "cntlGRIDCONTROL/shell[0]" })).toMatchObject({ kind: "gridrow", index: 0 });
  });
});

describe("a table control in the compact view", () => {
  test("right of the edge, the open columns by title only (cells that hold something keep their name)", () => {
    const head = diagView(screenOf({ tables: [TABLE] }), { compact: true }).split("\n").find((l) => l.includes("  table  ")) ?? "";
    expect(head).toBe('tblSAPLFSKBTABLE  table  rows 12 (1 with data on show) "0 Items", 6 columns: G/L acct ACGL_ITEM-HKONT | Amount ACGL_ITEM-WRBTR | Assignment ACGL_ITEM-ZUONR | Cost center ACGL_ITEM-KOSTL | right of the edge, open: Order | (1 more, empty and read-only in the rows on show)');
  });
  test("the full view names them all", () => {
    const head = diagView(screenOf({ tables: [TABLE] })).split("\n").find((l) => l.includes(" table ")) ?? "";
    expect(head).toContain("Cost center ACGL_ITEM-KOSTL | Order ACGL_ITEM-AUFNR | (1 more");
  });
});

describe("keys in the compact view", () => {
  const keys = [key(0, "Enter", "Enter"), key(1, "F1", "Help"), key(3, "F3", "Back"), key(4, "F4", "Possible Entries"), key(11, "F11", "Post"), key(71, "Ctrl+F", "Find"), key(84, "Ctrl+G", "Find Next"), key(86, "Ctrl+P", "Print"), key(74, "Ctrl+N", "New GUI Window"), key(82, "PageDown", "Next Page"), key(30, "Ctrl+F6", "Delete acct assg.template")];
  test("the keys every screen has are left out", () => {
    const lines = diagView(screenOf({ keys }), { compact: true }).split("\n");
    // Save (Post here), Back, Exit and Cancel on the standard toolbar's line, as SAP GUI shows them; the others without
    // Enter, Help, F4, Find, Print, New GUI Window and the page keys.
    expect(lines).toContain("tbar[0]  toolbar  Post {btn[11]} (F11), Back {btn[3]} (F3)");
    expect(lines.find((l) => l.startsWith("keys  "))).toBe("keys  keys  Delete acct assg.template (Ctrl+F6)");
    expect(diagView(screenOf({ keys })).split("\n").find((l) => l.startsWith("keys:"))).toContain("Possible Entries (F4)");
  });
  test("SAP Easy Access: its toolbars as on any screen (SAP menu, Log Off), no keys line", () => {
    const lines = diagView(screenOf({ program: "SAPLSMTR_NAVIGATION", keys, toolbar: [key(35, "Ctrl+F11", "SAP menu")] }), { compact: true }).split("\n");
    expect(lines).toContain("btn[35]  button  SAP menu (Ctrl+F11)");
    expect(lines.some((l) => l.startsWith("keys"))).toBe(false);
  });
});

describe("a field's label from the field before it", () => {
  const el = (e: Partial<DiagElement>): DiagElement => ({ kind: "field", name: "", text: "", row: 2, col: 2, width: 10, input: false, hidden: false, path: [], etype: 130, ...e }) as DiagElement;
  test("never a dropdown's or an input field's for a read-only field; a field of the same kind and state keeps it", () => {
    // ME23N: the document number after the Order Type dropdown is not "Order Type".
    const elements = [
      el({ kind: "label", name: "", text: "Order Type", col: 1, width: 10 }),
      el({ kind: "dropdown", name: "MEPO_TOPLINE-BSART", key: "NB", text: "NB", input: true, col: 12, width: 20 }),
      el({ name: "MEPO_TOPLINE-EBELN", text: "4500017209", col: 34, width: 10 }),
      el({ kind: "label", name: "", text: "Amount", row: 3, col: 1 }),
      el({ name: "ZAMT", text: "125,40", row: 3, col: 12 }),
      el({ name: "ZCUR", text: "EUR", row: 3, col: 24, width: 5 }),
    ];
    const lines = diagView(screenOf({ elements }), { compact: true }).split("\n");
    expect(lines).toContain('txtMEPO_TOPLINE-EBELN  field   = "4500017209"  (read-only)');
    expect(lines).toContain('txtZCUR  field  Amount = "EUR"  (read-only)');
  });
});

describe("a selection screen's texts", () => {
  const el = (e: Partial<DiagElement>): DiagElement => ({ kind: "field", name: "", text: "", row: 2, col: 2, width: 10, input: false, hidden: false, path: [], etype: 130, ...e }) as DiagElement;
  test("are the labels of the fields after them in the compact view", () => {
    const elements = [el({ name: "%_SAUART_%_APP_%-TEXT", text: "Order Type", col: 2 }), el({ name: "SAUART-LOW", text: "", input: true, col: 34, width: 4 }), el({ name: "%_SAUART_%_APP_%-TO_TEXT", text: "to", col: 53, width: 2 }), el({ name: "SAUART-HIGH", input: true, col: 59, width: 4 })];
    expect(diagView(screenOf({ elements }), { compact: true }).split("\n").slice(-2)).toEqual(['txtSAUART-LOW  field  Order Type = ""  (edit)', 'txtSAUART-HIGH  field  to = ""  (edit)']);
    expect(diagView(screenOf({ elements })).split("\n")).toContain('r2  %_SAUART_%_APP_%-TEXT@2="Order Type"  SAUART-LOW@34=[]  %_SAUART_%_APP_%-TO_TEXT@53="to"  SAUART-HIGH@59=[]');
  });
});

/**
 * What the DIAG view says about how to act, besides the elements themselves: the command field, value help (f4) and
 * the fields line; and what the compact view folds (a window behind a popup, keys after the first 12, greyed out keys,
 * multiple selection buttons). Synthetic screens only (invented names and values).
 */
describe("what the view says about how to act: the command field, value help, folds", () => {
  const win = (over: Partial<DiagWindow>): DiagWindow =>
    ({ index: 0, modal: false, title: "T", program: "ZPROG", dynpro: "0100", guiStatus: "", guiStatusProgram: "", size: { rows: 20, cols: 100 }, menus: [], toolbar: [], keys: [], elements: [], tabstrips: [], tables: [], controls: [], containers: [], ...over }) as DiagWindow;

  const screen = (...windows: DiagWindow[]): DiagScreen => ({ mode: 0, step: 1, session: { system: "XYZ", client: "100", tcode: "ZT01" }, windows }) as DiagScreen;

  const field = (over: Partial<DiagElement>): DiagElement => ({ kind: "field", name: "ZF-A", text: "", row: 1, col: 20, width: 10, input: true, hidden: false, path: [], etype: 0, ...over });

  const POPUP = win({ index: 1, modal: true, title: "Confirm", program: "ZPOP", dynpro: "0200", position: { row: 5, col: 10 }, size: { rows: 5, cols: 40 } });

  describe("the command field", () => {
    test("the main window has an okcd line, in the compact and the full view", () => {
      for (const compact of [true, false]) {
        const lines = diagView(screen(win({})), { compact }).split("\n");
        expect(lines[1]).toBe(compact ? 'WINDOW wnd[0]  "T"' : 'WINDOW 0  "T"  area 20x100');
        expect(lines[2]).toBe("okcd  command-field");
      }
    });
    test("SAP Easy Access has it too: the command field is what is used there", () => {
      expect(diagView(screen(win({ program: "SAPLSMTR_NAVIGATION" })), { compact: true })).toContain("\nokcd  command-field");
    });
    test("not while a popup is open (an okcode is refused then), nor without the chrome", () => {
      expect(diagView(screen(win({}), POPUP))).not.toContain("okcd");
      expect(diagView(screen(win({})), { chrome: false })).not.toContain("okcd");
    });
    test("a field is still printed as before", () => {
      expect(diagView(screen(win({ elements: [field({ text: "A1" })] })))).toContain("r1  ZF-A@20=[A1]");
    });
  });

  describe("value help and the fields line", () => {
    const s = screen(win({ elements: [field({ name: "ZF-A", valueHelp: true }), field({ name: "ZF-B", col: 40, text: "B1", input: false, valueHelp: true }), field({ name: "ZF-C", col: 60, required: true, valueHelp: true }), field({ name: "ZF-D", col: 80 })] }));
    test("a field with a value help is marked (f4), input or read-only; one without is not", () => {
      expect(diagView(s, { compact: true })).toContain(['ctxtZF-A  field   = ""  (edit)  (f4)', 'ctxtZF-B  field   = "B1"  (read-only)  (f4)', 'ctxtZF-C  field   = ""  (edit)  required  (f4)', 'txtZF-D  field   = ""  (edit)'].join("\n"));
      expect(diagView(s)).toContain('r1  ZF-A@20=[] (f4)  ZF-B@40="B1" (f4)  ZF-C@60=[] (f4) (required)  ZF-D@80=[]');
    });
    test("one line under the header says how fields read, and names (f4) only when a field has it", () => {
      expect(diagView(s).split("\n")[1]).toBe('fields  =[v] takes input, ="v" read-only, (f4) value help');
      expect(diagView(screen(win({ elements: [field({})] }))).split("\n")[1]).toBe('fields  =[v] takes input, ="v" read-only');
    });
    test("not in the compact view: its fields read as on the other surfaces", () => {
      expect(diagView(s, { compact: true })).not.toContain("fields  ");
    });
    test("no fields line on a screen without fields, nor without the chrome", () => {
      expect(diagView(screen(win({ elements: [{ ...field({}), kind: "label", name: "", text: "Hello" }] })))).not.toContain("fields  ");
      expect(diagView(s, { chrome: false })).not.toContain("fields  ");
    });
  });

  describe("a window behind a popup", () => {
    const main = win({ title: "Change Thing", menus: [{ path: [1], text: "Thing", accelerator: "", enabled: true, separator: false, children: [] }], elements: [field({ name: "ZF-A", text: "A1" }), field({ name: "ZF-B", row: 2, text: "B1" })] });
    const help = win({ index: 1, modal: true, title: "Thing Type (2 Entries)", program: "ZHELP", dynpro: "0100", position: { row: 3, col: 20 }, size: { rows: 6, cols: 30 }, list: { rows: [{ row: 1, cells: [{ col: 1, text: "AA", width: 2 }] }, { row: 2, cells: [{ col: 1, text: "AB", width: 2 }] }] } });
    test("compact: as the other surfaces shorten it, its values kept, its menus and keys counted", () => {
      const lines = diagView(screen(main, help), { compact: true }).split("\n");
      expect(lines.slice(1, 6)).toEqual([
        'WINDOW wnd[0]  "Change Thing"',
        'txtZF-A  field   = "A1"  (edit)',
        'txtZF-B  field   = "B1"  (edit)',
        "  (2 more lines behind the popup: buttons, menus, read-only and empty fields, list rows; sap_look full=true shows them)",
        'WINDOW wnd[1]  "Thing Type (2 Entries)"',
      ]);
      expect(lines.join("\n")).not.toContain("mbar");
      expect(lines).toContain("r1  AA@1");
    });
    test("the full view keeps it whole", () => {
      const v = diagView(screen(main, help));
      expect(v).toContain("r1  ZF-A@20=[A1]");
      expect(v).toContain("(behind the popup: its keys and toolbar are left out)");
    });
    test("a window with nothing to fold keeps its lines", () => {
      expect(diagView(screen(win({ title: "Empty" }), help), { compact: true })).not.toContain("blocked");
    });
  });

  describe("compact folds: keys, greyed out keys, multiple selection buttons", () => {
    const key = (vkey: number, k: string, text: string, enabled = true) => ({ vkey, key: k, text, tooltip: "", icon: "", enabled });
    const many = Array.from({ length: 15 }, (_, i) => key(13 + i, `Shift+F${i + 1}`, `Thing ${i + 1}`));
    const s = screen(win({ keys: [key(3, "F3", "Back"), ...many, key(11, "Ctrl+S", "Save", false)] }));
    test("the first 12 keys (the standard toolbar's counted), then how many more and where they are", () => {
      const lines = diagView(s, { compact: true }).split("\n");
      // Back and Shift+F3 (Exit) are on the standard toolbar, as SAP GUI shows them; the keys without a button on one line.
      expect(lines).toContain("tbar[0]  toolbar  Back {btn[3]} (F3), Thing 3 {btn[15]} (Shift+F3)");
      const keys = lines.find((l) => l.startsWith("keys  keys  ")) ?? "";
      // Twelve keys in all, those of the standard toolbar counted.
      expect(keys.replace(/ {2}\(.*$/, "").split(", ")).toHaveLength(10);
      expect(keys).toStartWith("keys  keys  Thing 1 (Shift+F1), Thing 2 (Shift+F2), Thing 4 (Shift+F4)");
      expect(keys).toEndWith("  (4 more: sap_look full=true lists them)");
    });
    test("the full view lists every key, and what SAP greys out; the compact view leaves greyed out keys to the refusal", () => {
      const full = diagView(s);
      expect(full).toContain("Thing 15 (Shift+F15)");
      expect(full).toContain("greyed out (SAP does not offer it on this screen): Save (Ctrl+S)");
      expect(diagView(s, { compact: true })).not.toContain("greyed out");
    });
    test("a multiple selection button by its place in the compact view, with its function code in the full view", () => {
      const b = { kind: "button", name: "%_ZS_%_APP_%-VALU_PUSH", text: "", tooltip: "Multiple selection", row: 1, col: 78, width: 3, input: true, hidden: false, path: [], etype: 0, fcode: "%00212000001154945" } as DiagElement;
      expect(diagView(screen(win({ elements: [b] })), { compact: true })).toContain("\nbtn%_ZS_%_APP_%-VALU_PUSH  button  Multiple selection");
      expect(diagView(screen(win({ elements: [b] })), { compact: true })).not.toContain("%00212000001154945");
      expect(diagView(screen(win({ elements: [b] })))).toContain("r1  <Multiple selection>{%00212000001154945}@78");
      // Another button goes by its name, its function code left out; one without a name by its place and function code.
      expect(diagView(screen(win({ elements: [{ ...b, name: "ZB", tooltip: "", text: "Go", fcode: "ZGO" }] })), { compact: true })).toEndWith("\nbtnZB  button  Go");
      expect(diagView(screen(win({ elements: [{ ...b, name: "", tooltip: "", text: "Go", fcode: "ZGO" }] })), { compact: true })).toEndWith("\n@1,78  button  Go {ZGO}");
    });
    test("the multiple selection buttons of several fields: one line, their names in braces", () => {
      const b = (n: string, row: number) => ({ kind: "button", name: `%_${n}_%_APP_%-VALU_PUSH`, text: "", tooltip: "Multiple selection", row, col: 78, width: 3, input: true, hidden: false, path: [], etype: 0, fcode: `%00${row}` }) as DiagElement;
      expect(diagView(screen(win({ elements: [b("ZS", 1), b("ZT", 2)] })), { compact: true })).toContain("\nbtn%_Z{S,T}_%_APP_%-VALU_PUSH  button  Multiple selection  (2 buttons: one id per name in braces)");
    });
  });
});
