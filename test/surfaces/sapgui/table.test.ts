/**
 * Table controls, ALV grid cells and the keys without a virtual key: what the
 * driver sends to the host (the host itself needs SAP GUI and is checked live);
 * a table control with no row selector (its Web GUI line in a browser, with
 * SAP_TEST_CHROME), and a cell id with a row.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { Control, Screen, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import { cellParts, localKey, nextField, tableCell, tableColumn } from "../../../src/surfaces/sapgui/table.js";
import { forAgent, fullView } from "../../../src/surfaces/sapgui/format.js";
import { compact } from "../../../src/view/compact.js";
import { webguiLookInFrame } from "../../../src/surfaces/webgui/index.js";
import { fastWebGuiFrame, openTestPage } from "../../helpers/shared-chrome.js";
import { on, one } from "../../helpers/sapgui-one-screen.js";

const TBL = "wnd[1]/usr/tblSAPLMGMMTC_VIEW";
const GRID = "wnd[0]/usr/subSUB0:SAPLMEGUI:0013/subSUB2:SAPLMEVIEWS:1100/subSUB2:SAPLMEVIEWS:1200/subSUB1:SAPLMEGUI:3212/cntlGRIDCONTROL/shellcont/shell";

/** The MM02 "Select View(s)" popup: a table control with row selectors, 4 of its 6 rows on screen from `first`. */
/** `open`: cells that take input (a table of entry fields), for the tests of "set" into a cell. */
function views(first = 0, focus?: string, open = false): Screen {
  const names = ["Basic Data 1", "Basic Data 2", "Purchasing", "MRP 1", "MRP 2", "Accounting 1"];
  const cells: Control[] = [];
  for (let v = 0; v < 4; v++) cells.push({ id: `${TBL}/txtMSICHTAUSW-DYTXT[0,${v}]`, type: "GuiTextField", name: "MSICHTAUSW-DYTXT", text: names[first + v] ?? "", changeable: open });
  return {
    transaction: "MM02",
    program: "SAPLMGMM",
    screen: "0070",
    language: "EN",
    activeWindow: "wnd[1]",
    ...(focus ? { focus } : {}),
    windows: [
      { id: "wnd[0]", title: "Change Material (Initial Screen)", controls: [{ id: "wnd[0]/usr/ctxtRMMG1-MATNR", type: "GuiCTextField", name: "RMMG1-MATNR", text: "M-01", changeable: true }] },
      {
        id: "wnd[1]",
        title: "Select View(s)",
        controls: [
          { id: TBL, type: "GuiTableControl", name: "SAPLMGMMTC_VIEW", rowCount: 6, visibleRowCount: 4, firstRow: first, columns: ["View"] },
          ...cells,
          { id: "wnd[1]/usr/chkRMMG1_FLAG-DEFAULT", type: "GuiCheckBox", name: "RMMG1_FLAG-DEFAULT", text: "Default", selected: false, changeable: true },
          { id: "wnd[1]/tbar[0]/btn[0]", type: "GuiButton", name: "btn[0]", text: "", tip: "Continue (Enter)", changeable: true },
        ],
      },
    ],
  };
}

/** ME51N's item overview: an ALV grid that takes input. */
const ME51N: Screen = {
  transaction: "ME51N",
  program: "SAPLMEGUI",
  screen: "0014",
  language: "EN",
  activeWindow: "wnd[0]",
  windows: [
    {
      id: "wnd[0]",
      title: "Create Purchase Requisition",
      controls: [
        {
          id: GRID,
          type: "GuiShell",
          name: "shell",
          sub: "GridView",
          grid: { cols: ["BNFPO", "MATNR", "MENGE", "WERKS"], titles: ["Item", "Material", "Quantity", "Plant"], rowCount: 3, rows: [["", "", "", ""]], first: 0 },
        },
      ],
    },
  ],
};

/** A host that shows `screens()` and records what it is asked; a scroll moves the table control to its target row. */
function hostFor(start: Screen, unselectable = false) {
  const asked: { op: string; params: Record<string, unknown> }[] = [];
  let screen = start;
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      asked.push({ op, params });
      if (op === "screen") return screen as T;
      if (op === "describe") return { found: false } as T;
      const a = params.action as Record<string, unknown>;
      if (op === "act" && a.do === "scroll" && a.id === TBL) {
        const from = screen.windows[1]?.controls[0]?.firstRow ?? 0;
        const first = Math.min(Number(a.to), 2);
        screen = views(first, undefined, screen.windows[1]?.controls.some((c) => c.changeable && c.id.includes("DYTXT")));
        return { from, first, visible: 4, total: 6 } as T;
      }
      // A table without row selectors and without a checkbox (the IMG's "Select Activity"): the host says so.
      if (op === "act" && a.do === "selectrow" && unselectable) throw new HostError(`NOT_SELECTABLE: row ${String(a.row)} of ${String(a.id)} has no row selector and no checkbox that takes input`);
      return { done: true } as T;
    },
    close() {},
  };
  const surface = sapguiSurface({}, { platform: "win32", transport: host });
  const acts = () => asked.filter((x) => x.op === "act").map((x) => x.params.action);
  return { asked, acts, open: () => surface.open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" }) };
}

describe("table control rows", () => {
  test("select with row selects the row by its row selector, not by a Select call on the table", async () => {
    const { acts, open } = hostFor(views());
    const d = await open();
    expect(await d.act({ do: "select", id: TBL, row: 3 })).toBe(`selected row 3 of ${TBL}`);
    expect(acts().at(-1)).toEqual({ do: "selectrow", id: TBL, row: 3, value: true });
    // By its short id, too, and "value":false unselects.
    await d.act({ do: "select", id: "tblSAPLMGMMTC_VIEW", row: 0, value: false });
    expect(acts().at(-1)).toEqual({ do: "selectrow", id: TBL, row: 0, value: false });
  });

  test("grid how:select on a table control is the same row selection", async () => {
    const { acts, open } = hostFor(views());
    const d = await open();
    await d.act({ do: "grid", id: TBL, row: 2, col: "MSICHTAUSW-DYTXT", how: "select" });
    expect(acts().at(-1)).toEqual({ do: "selectrow", id: TBL, row: 2, value: true });
  });

  test("a row the table does not have is refused before SAP GUI is asked", async () => {
    const { acts, open } = hostFor(views());
    const d = await open();
    await expect(d.act({ do: "select", id: TBL, row: 6 })).rejects.toThrow(`row 6: ${TBL} has 6 rows (0 to 5).`);
    await expect(d.act({ do: "select", id: TBL, row: -1 })).rejects.toThrow('"row" is a row number from 0');
    await expect(d.act({ do: "select", id: TBL })).rejects.toThrow('"select" needs "row"');
    expect(acts()).toEqual([]);
  });

  test("SAP-142: a table without row selectors and checkboxes: the answer says to double-click a cell, not to tick a checkbox", async () => {
    const { open } = hostFor(views(), true);
    const d = await open();
    const e = await d.act({ do: "select", id: TBL, row: 3 }).then(
      () => "",
      (x: Error) => x.message,
    );
    expect(e).toStartWith(`row 3 of ${TBL} has no row selector and no checkbox that takes input. To choose a row of such a table, double-click one of its cells ({"do":"dblclick","id":"<cell id of that row>"})`);
    expect(e).not.toContain("Tick the row's checkbox");
  });

  test("assess judges a row selection as navigation, not a write", async () => {
    const { open } = hostFor(views());
    const d = await open();
    expect((await d.assess({ do: "select", id: TBL, row: 3 })).risk).toBe("navigate");
  });
});

describe("select on what cannot be selected", () => {
  test("a button is pressed, a checkbox ticked", async () => {
    const { acts, open } = hostFor(views());
    const d = await open();
    await d.act({ do: "select", id: "wnd[1]/tbar[0]/btn[0]" });
    expect(acts().at(-1)).toEqual({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" });
    await d.act({ do: "select", id: "chkRMMG1_FLAG-DEFAULT" });
    expect(acts().at(-1)).toEqual({ do: "check", id: "wnd[1]/usr/chkRMMG1_FLAG-DEFAULT", value: true });
  });

  test("a field is refused with the actions to use instead", async () => {
    const { acts, open } = hostFor(views());
    const d = await open();
    await expect(d.act({ do: "select", id: "wnd[0]/usr/ctxtRMMG1-MATNR" })).rejects.toThrow('cannot be selected: "select" takes a tab, a radio button, a menu entry, or a table or grid row with "row". Use "set" for a field');
    expect(acts()).toEqual([]);
  });
});

describe("set into a table control's cell", () => {
  test("by row and field name, on screen", async () => {
    const { acts, open } = hostFor(views(0, undefined, true));
    const d = await open();
    // The driver's routing is what is checked: the cell's own id.
    expect(await d.act({ do: "set", id: TBL, row: 1, col: "MSICHTAUSW-DYTXT", value: "x" })).toBe(`set ${TBL}/txtMSICHTAUSW-DYTXT[0,1] = "x"`);
    expect(acts().at(-1)).toEqual({ do: "set", id: `${TBL}/txtMSICHTAUSW-DYTXT[0,1]`, value: "x" });
    // By the column's title, its short field name, or its number.
    await d.act({ do: "set", id: TBL, row: 2, col: "View", value: "y" });
    expect(acts().at(-1)).toMatchObject({ id: `${TBL}/txtMSICHTAUSW-DYTXT[0,2]` });
    await d.act({ do: "set", id: TBL, row: 3, col: "DYTXT", value: "z" });
    expect(acts().at(-1)).toMatchObject({ id: `${TBL}/txtMSICHTAUSW-DYTXT[0,3]` });
    await d.act({ do: "set", id: TBL, row: 0, col: "0", value: "w" });
    expect(acts().at(-1)).toMatchObject({ id: `${TBL}/txtMSICHTAUSW-DYTXT[0,0]` });
    // As the view's column legend writes it, the cell's id without its place (VK12, live 2026-11-25), or a whole cell id.
    await d.act({ do: "set", id: TBL, row: 1, col: "txtMSICHTAUSW-DYTXT", value: "u" });
    expect(acts().at(-1)).toMatchObject({ id: `${TBL}/txtMSICHTAUSW-DYTXT[0,1]` });
    await d.act({ do: "set", id: TBL, row: 2, col: "txtMSICHTAUSW-DYTXT[0,0]", value: "t" });
    expect(acts().at(-1)).toMatchObject({ id: `${TBL}/txtMSICHTAUSW-DYTXT[0,2]` });
  });

  test("a row below the screen is scrolled to first, then set by its row on screen", async () => {
    const { acts, open } = hostFor(views(0, undefined, true));
    const d = await open();
    expect(await d.act({ do: "set", id: TBL, row: 5, col: "View", value: "v" })).toBe(`set ${TBL}/txtMSICHTAUSW-DYTXT[0,3] = "v"`);
    expect(acts()).toEqual([
      { do: "scroll", id: TBL, to: 5 },
      { do: "set", id: `${TBL}/txtMSICHTAUSW-DYTXT[0,3]`, value: "v" },
    ]);
  });

  test("an unknown column or a missing row/col says what to give", async () => {
    const { acts, open } = hostFor(views());
    const d = await open();
    await expect(d.act({ do: "set", id: TBL, row: 0, col: "NOPE", value: "x" })).rejects.toThrow(`${TBL} has no column "NOPE". Give "col" as a field name, a column title or a column number: 0=MSICHTAUSW-DYTXT (View)`);
    await expect(d.act({ do: "set", id: TBL, value: "x" })).rejects.toThrow('is a table: give "row" (from 0) and "col"');
    expect(acts()).toEqual([]);
  });
});

describe("set into an ALV grid's cell", () => {
  test("modifies the cell by row and column id or title", async () => {
    const { acts, open } = hostFor(ME51N);
    const d = await open();
    expect(await d.act({ do: "set", id: GRID, row: 0, col: "MATNR", value: "M-01" })).toBe(`set row 0, column MATNR of ${GRID} = "M-01"`);
    expect(acts().at(-1)).toEqual({ do: "cell", id: GRID, row: 0, col: "MATNR", value: "M-01" });
    await d.act({ do: "set", id: "cntlGRIDCONTROL/shellcont/shell", row: 1, col: "Quantity", value: "5" });
    expect(acts().at(-1)).toEqual({ do: "cell", id: GRID, row: 1, col: "MENGE", value: "5" });
  });

  test("without row and col, or with an unknown column, it says what to give", async () => {
    const { acts, open } = hostFor(ME51N);
    const d = await open();
    await expect(d.act({ do: "set", id: GRID, value: "x" })).rejects.toThrow('is an ALV grid: "set" into one of its cells needs "row"');
    await expect(d.act({ do: "set", id: GRID, row: 0, col: "NOPE", value: "x" })).rejects.toThrow('has no column "NOPE". Give "col" as a column id: BNFPO=Item | MATNR=Material');
    expect(acts()).toEqual([]);
  });

  test("select with row on a grid selects the grid row", async () => {
    const { acts, open } = hostFor(ME51N);
    const d = await open();
    await d.act({ do: "select", id: GRID, row: 2 });
    expect(acts().at(-1)).toEqual({ do: "grid", id: GRID, row: 2, col: "", how: "select" });
  });
});

describe("keys without a virtual key", () => {
  test("Tab and Shift+Tab move the focus to the next or previous field that takes input", async () => {
    const screen: Screen = {
      ...views(0, "wnd[1]/usr/chkRMMG1_FLAG-DEFAULT"),
      activeWindow: "wnd[0]",
      focus: "wnd[0]/usr/ctxtA",
      windows: [
        {
          id: "wnd[0]",
          title: "x",
          controls: [
            { id: "wnd[0]/usr/ctxtA", type: "GuiCTextField", name: "A", text: "", changeable: true },
            { id: "wnd[0]/usr/txtRO", type: "GuiTextField", name: "RO", text: "", changeable: false },
            { id: "wnd[0]/usr/txtB", type: "GuiTextField", name: "B", text: "", changeable: true },
          ],
        },
      ],
    };
    const { acts, open } = hostFor(screen);
    const d = await open();
    expect(await d.act({ do: "key", key: "Tab" })).toBe("key Tab: focus wnd[0]/usr/txtB");
    // The cursor is on B now (the driver knows where it put it): Shift+Tab goes back to A.
    await d.act({ do: "key", key: "Shift+Tab" });
    expect(acts().at(-1)).toEqual({ do: "focus", id: "wnd[0]/usr/ctxtA" });
    expect((await d.assess({ do: "key", key: "Tab" })).risk).toBe("read");
    expect(nextField(screen, false)?.id).toBe("wnd[0]/usr/txtB");
    expect(nextField({ ...screen, focus: "wnd[0]/usr/txtB" }, false)?.id).toBe("wnd[0]/usr/ctxtA");
  });

  test("Space in a table row selects that row; on a checkbox it ticks it", async () => {
    const { acts, open } = hostFor(views(2, `${TBL}/txtMSICHTAUSW-DYTXT[0,1]`));
    const d = await open();
    // Row 1 on screen, the table scrolled to row 2: row 3 of the table.
    expect(await d.act({ do: "key", key: "Shift+Space" })).toBe(`key Shift+Space: selected row 3 of ${TBL}`);
    expect(acts().at(-1)).toEqual({ do: "selectrow", id: TBL, row: 3, value: true });
    expect((await d.assess({ do: "key", key: "Space" })).risk).toBe("navigate");

    const box = hostFor(views(0, "wnd[1]/usr/chkRMMG1_FLAG-DEFAULT"));
    const b = await box.open();
    await b.act({ do: "key", key: "Space" });
    expect(box.acts().at(-1)).toEqual({ do: "check", id: "wnd[1]/usr/chkRMMG1_FLAG-DEFAULT", value: true });
  });

  test("Space elsewhere names the actions to use", async () => {
    const { acts, open } = hostFor(views(0, "wnd[1]/tbar[0]/btn[0]"));
    const d = await open();
    await expect(d.act({ do: "key", key: "Shift+Space" })).rejects.toThrow('Select a table row with {"do":"select","id":"<table>","row":N}');
    expect(acts()).toEqual([]);
  });

  test("localKey names", () => {
    expect(localKey("tab")).toBe("tab");
    expect(localKey("Shift + Tab")).toBe("backtab");
    expect(localKey("Space")).toBe("space");
    expect(localKey("Shift+Space")).toBe("rowselect");
    expect(localKey("Enter")).toBeUndefined();
    expect(localKey(0)).toBeUndefined();
  });
});

describe("cell ids", () => {
  test("parts of a cell id", () => {
    expect(cellParts(`${TBL}/chkMSICHTAUSW-KZSEL[1,7]`)).toEqual({ table: TBL, field: "MSICHTAUSW-KZSEL", col: 1, vrow: 7 });
    expect(cellParts("wnd[0]/usr/txtA")).toBeUndefined();
  });

  test("tableCell asks for a scroll when the row is above or below the screen", () => {
    const s = views(2);
    const t = s.windows[1]?.controls[0] as Control;
    expect(tableCell(s, t, 0, "View")).toEqual({ scroll: true });
    expect(tableCell(s, t, 5, "View")).toMatchObject({ cell: { id: `${TBL}/txtMSICHTAUSW-DYTXT[0,3]` } });
    expect(tableColumn(s, t, "view")).toBe(0);
  });

  test("linear time on adversarial long ids (CodeQL js/polynomial-redos)", () => {
    const n = 100_000;
    const t0 = performance.now();
    expect(cellParts(`/${"a".repeat(n)}`)).toBeUndefined();
    expect(cellParts(`${TBL}/${"a".repeat(n)}[1,2]`)).toEqual({ table: TBL, field: "", col: 1, vrow: 2 });
    // A generous bound, for a loaded machine: linear, both reads take well under a millisecond; a quadratic match
    // on 100,000 characters takes seconds.
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe("a table control's row selector, as Web GUI says it (bench 2026-12-09: MM01 views read again)", () => {
  test("the view says the rows can be selected and which are, numbered from the table's first row", () => {
    const s = views(2);
    const t = s.windows[1]?.controls[0] as Control;
    t.rowSelect = 2;
    t.selectedRows = [2, 4];
    const head = fullView(forAgent(s)).split("\n").find((l) => l.includes("tblSAPLMGMMTC_VIEW  table"));
    expect(head).toContain("rows 6 (visible 4, first 2); rows can be selected; selected rows 2,4; columns: View");
    expect(compact(fullView(forAgent(s)))).toContain("tblSAPLMGMMTC_VIEW  table  rows 6 (visible 4, first 2); rows can be selected; selected rows 2,4");
    t.rowSelect = 1;
    t.selectedRows = [];
    expect(fullView(forAgent(s))).toContain("rows 6 (visible 4, first 2); rows can be selected (one at a time); columns: View");
    // No selector (RowSelectMode 0): said, so select is not tried first (SAP-159); not known: nothing said.
    t.rowSelect = 0;
    expect(fullView(forAgent(s))).toContain("rows 6 (visible 4, first 2); no row selector; columns: View");
    delete t.rowSelect;
    expect(fullView(forAgent(s))).toContain("rows 6 (visible 4, first 2); columns: View");
  });
  test("the host reads the selector and the rows selected (live SAP GUI checks the rest)", async () => {
    const lib = await Bun.file(new URL("../../../src/surfaces/sapgui/ps/host-lib.ps1", import.meta.url)).text();
    expect(lib).toContain("$mode = T $o 'RowSelectMode'");
    expect(lib).toContain("if ([bool](T $row 'Selected')) { [void]$picked.Add($first + $r) }");
  });
});

// SAP-159 (field test 2026-12-16, 3 runs): `select` on a table control with no row selector (the IMG activity popup
// SAPLDSYHTCODES, OBYC's TKEYS) failed with a good hint, but only after the call. The table's line says it up front:
// no row selector, and how a row is chosen. Synthetic screens; the Web GUI part in a browser (SAP_TEST_CHROME).
describe("a table control with no row selector (SAP-159)", () => {
  const TBL = "wnd[1]/usr/tblSAPLDSYHTCODES";
  const HINT = "no row selector: choose a row by double-clicking one of its cells";

  /** The IMG activity popup: a table of activities with a read-only "Performed" flag; `flag` editable or not. */
  function activities(rowSelect: number | undefined, flagEditable = false): Screen {
    const names = ["Set Pricing Procedures", "Set Customer Pricing Procedures", "Set Document Pricing Procedures"];
    const cells: Control[] = [];
    names.forEach((n, r) => {
      cells.push({ id: `${TBL}/chkI_TSTCT-FLAG[0,${r}]`, type: "GuiCheckBox", name: "I_TSTCT-FLAG", text: "", selected: false, changeable: flagEditable });
      cells.push({ id: `${TBL}/txtI_TSTCT-TTEXT[1,${r}]`, type: "GuiTextField", name: "I_TSTCT-TTEXT", text: n, changeable: false });
    });
    return {
      transaction: "SPRO",
      program: "SAPLDSYH",
      screen: "0100",
      language: "EN",
      activeWindow: "wnd[1]",
      windows: [
        { id: "wnd[0]", title: "Display IMG", controls: [] },
        {
          id: "wnd[1]",
          title: "Select Activity:",
          controls: [
            { id: TBL, type: "GuiTableControl", name: "SAPLDSYHTCODES", rowCount: 3, visibleRowCount: 3, columns: ["Performed", "Name of Activity"], ...(rowSelect === undefined ? {} : { rowSelect }) },
            ...cells,
            { id: "wnd[1]/tbar[0]/btn[2]", type: "GuiButton", name: "btn[2]", text: "", tip: "Choose (F2)", changeable: true },
          ],
        },
      ],
    };
  }

  const headOf = (view: string) => view.split("\n").find((l) => l.includes("tblSAPLDSYHTCODES  table")) ?? "";

  describe("SAP GUI: a table control with no row selector says how a row is chosen", () => {
    test("RowSelectMode 0: the line says so, and the compact view says how to choose a row", () => {
      const full = fullView(forAgent(activities(0)));
      expect(headOf(full)).toContain("rows 3 (visible 3); no row selector; columns: Performed | Name of Activity");
      expect(headOf(compact(full))).toBe(`tblSAPLDSYHTCODES  table  rows 3 (visible 3); ${HINT}  (cell id: <id>[col,row], e.g. chkI_TSTCT-FLAG[0,0])`);
    });
    test("a row selector: 'rows can be selected', as before; RowSelectMode not known (old SAP GUI): nothing said", () => {
      expect(headOf(compact(fullView(forAgent(activities(2)))))).toContain("rows 3 (visible 3); rows can be selected  (cell id:");
      const unknown = headOf(compact(fullView(forAgent(activities(undefined)))));
      expect(unknown).not.toContain("row selector");
      expect(unknown).not.toContain("double-click");
    });
    test("a column that takes input (a checkbox select ticks, an entry field where a double-click is F2): the fact only", () => {
      const head = headOf(compact(fullView(forAgent(activities(0, true)))));
      expect(head).toContain("rows 3 (visible 3); no row selector  (cell id:");
      expect(head).not.toContain("double-click");
      const entry = activities(0);
      for (const c of entry.windows[1]?.controls ?? []) if (c.id.includes("TTEXT")) c.changeable = true;
      expect(headOf(compact(fullView(forAgent(entry))))).not.toContain("double-click");
    });
    test("columns off screen, whose cells are not known: the fact only", () => {
      const t = [
        "wnd[0]/usr/tblT  table  rows 3 (visible 3); no row selector; off screen: columns 2; columns: Name | Text | Flag",
        'wnd[0]/usr/tblT/txtZ-NAME[0,0]  field  Name = "A"  (read-only)',
      ].join("\n");
      const head = compact(t, { emptyColumns: true }).split("\n")[0] ?? "";
      expect(head).toContain("no row selector");
      expect(head).not.toContain("double-click");
    });
    test("review of #229: a read of rows (emptyColumns off) with a column off screen: the fact only, whatever its cells", () => {
      const head = (cells: string[]) =>
        compact(["wnd[0]/usr/tblT  table  rows 3 (visible 3); no row selector; off screen: columns 2; columns: Name | Text | Flag", ...cells].join("\n"), { emptyColumns: false }).split("\n")[0] ?? "";
      const ro = ['wnd[0]/usr/tblT/txtZ-NAME[0,0]  field  Name = "A"  (read-only)', 'wnd[0]/usr/tblT/txtZ-TEXT[1,0]  field  Text = "B"  (read-only)'];
      expect(head(ro)).toContain("no row selector; off screen: columns 2");
      expect(head(ro)).not.toContain("double-click");
      expect(head([...ro, 'wnd[0]/usr/tblT/txtZ-FLAG[2,0]  field  Flag = ""  (edit)'])).not.toContain("double-click");
    });
    test("review of #229: a column with no cell in the view (not drawn, or scrolled out to the side): the fact only", () => {
      const line = "wnd[0]/usr/tblT  table  rows 3 (visible 3); no row selector; columns on screen: 0-1; columns: Name | Text | Amount";
      const ro = ['wnd[0]/usr/tblT/txtZ-NAME[0,0]  field  Name = "A"  (read-only)', 'wnd[0]/usr/tblT/txtZ-TEXT[1,0]  field  Text = "B"  (read-only)'];
      for (const emptyColumns of [true, false]) {
        const head = compact([line, ...ro].join("\n"), { emptyColumns }).split("\n")[0] ?? "";
        expect(head).toContain("no row selector");
        expect(head).not.toContain("double-click");
      }
      // Every column on screen and read-only: the hint.
      const all = compact([line.replace("0-1", "0-2"), ...ro, 'wnd[0]/usr/tblT/txtZ-AMT[2,0]  field  Amount = "3"  (read-only)'].join("\n")).split("\n")[0] ?? "";
      expect(all).toContain(HINT);
    });
    test("review of #229: a Web GUI table none of whose cells is in the view (MIGO's item overview): the fact only", () => {
      const t = "wnd[0]/usr/tblSAPLMIGOTV_GOITEM  table  rows ? (visible ?); no row selector; columns on screen: 0-12; columns: Line | Mat. Short Text | OK | Qty in UnE";
      for (const emptyColumns of [true, false]) {
        const head = compact(t, { emptyColumns }).split("\n")[0] ?? "";
        expect(head).toContain("no row selector");
        expect(head).not.toContain("double-click");
      }
    });
    test("the host says RowSelectMode 0 as such (live SAP GUI checks the rest)", async () => {
      const lib = await Bun.file(new URL("../../../src/surfaces/sapgui/ps/host-lib.ps1", import.meta.url)).text();
      expect(lib).toContain("if ($null -ne $mode -and [int]$mode -eq 0) { $n.rowSelect = 0 }");
    });
  });

  describe("the compact view of a reader's line that says no row selector", () => {
    test("TKEYS (OBYC): read-only cells only, the hint is on the table's line", () => {
      const t = [
        "wnd[0]/usr/tblSAPDFKB1CTRL_TKEYS  table  rows 101 (visible 14); no row selector; columns: Description | Transaction | Account Determ.",
        'wnd[0]/usr/tblSAPDFKB1CTRL_TKEYS/txtT030W-LTEXT[0,0]  field  Description = "Inventory posting"  (read-only)',
        'wnd[0]/usr/tblSAPDFKB1CTRL_TKEYS/txtT030A-KTOSL[1,0]  field  Transaction = "BSX"  (read-only)',
        "wnd[0]/usr/tblSAPDFKB1CTRL_TKEYS/chkR030-XKONT[2,0]  checkbox  Account Determ. [x]  (read-only)",
      ].join("\n");
      expect(compact(t).split("\n")[0]).toBe(`tblSAPDFKB1CTRL_TKEYS  table  rows 101 (visible 14); ${HINT}  (cell id: <id>[col,row], e.g. txtT030W-LTEXT[0,0])`);
    });
  });

  const exe = process.env.SAP_TEST_CHROME;
  const ls = (o: unknown) => JSON.stringify(o).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const W = "wnd[0]/usr/tblSAPLDSYHTCODES";
  const td = (r: number, c: number, id: string, text: string) =>
    `<td id="tc[${r},${c}]" subct="STC" lsmatrixrowindex="${r}" lsmatrixcolindex="${c}" lsdata="${ls({ "7": { SID: `${W}/${id}`, Type: "SAPTABLECSCELL" } })}"><span class="lsField lsField--table lsField--readonly"><span role="textbox" tabindex="0" id="d${r}${c}" ct="CBS" style="display:inline-block;min-width:80px;height:20px" aria-readonly="true" readonly lsdata="${ls({ "1": "FREETEXT", "21": { SID: `${W}/${id}`, Type: "GuiTextField", value: text } })}">${text}</span></span></td>`;
  const th = (c: number, name: string, title: string) =>
    `<th id="tc[0,${c}]" subct="HC" lsmatrixrowindex="0" lsmatrixcolindex="${c}" lsdata="${ls({ "7": title, "17": { SID: `${W}/col${name}`, Type: "GuiTableColumn" } })}">${title}</th>`;
  const sc = (r: number) => `<td id="tc[${r},0]#sc" subct="SC" lsmatrixrowindex="${r}" lsmatrixcolindex="0" class="urSTSC"><div class="urSTRowUnSelIcon">&nbsp;</div></td>`;
  const page = (selectors: boolean) => `<!doctype html><html lang="en"><head><title>Synthetic</title></head><body>
<div id="cuaheader" lsdata="${ls({ "1": "Display IMG" })}">Display IMG</div>
<input id="ToolbarOkCode" lsdata="${ls({ "0": "FREETEXT", "20": { SID: "wnd[0]/tbar[0]/okcd", Type: "GuiOKCodeField" } })}">
<table id="tc" ct="STCS" style="width:600px" lsdata="${ls({ "34": { SID: W, Type: "GuiTableControl", ColumnIds: ["I_TSTCT-TTEXT"] } })}">
  <tr>${selectors ? "<th></th>" : ""}${th(1, "I_TSTCT-TTEXT", "Name of Activity")}</tr>
  <tr>${selectors ? sc(1) : ""}${td(1, 1, "txtI_TSTCT-TTEXT[0,0]", "Set Pricing Procedures")}</tr>
  <tr>${selectors ? sc(2) : ""}${td(2, 1, "txtI_TSTCT-TTEXT[0,1]", "Set Customer Pricing Procedures")}</tr>
</table></body></html>`;

  describe.skipIf(!exe)("Web GUI: a table control with no row selector says how a row is chosen", () => {
    let context: BrowserContext;
    let p: Page;
    beforeAll(async () => {
      ({ context, page: p } = await openTestPage({ viewport: { width: 1200, height: 900 } }));
      fastWebGuiFrame(p.mainFrame(), { uiScale: 0.1 });
    });
    afterAll(async () => {
      await context?.close();
    });
    test("no selector column: said on the table's line, with the double-click", async () => {
      await p.setContent(page(false));
      const full = (await webguiLookInFrame(p.mainFrame(), false)) ?? "";
      expect(headOf(full)).toContain("(visible ?); no row selector; columns on screen: 0; columns: Name of Activity");
      expect(headOf((await webguiLookInFrame(p.mainFrame(), true)) ?? "")).toContain(HINT);
    });
    test("a selector column: 'rows can be selected', and no hint", async () => {
      await p.setContent(page(true));
      const view = (await webguiLookInFrame(p.mainFrame(), true)) ?? "";
      expect(headOf(view)).toContain("rows can be selected");
      expect(view).not.toContain("no row selector");
    });
  });
});

// A table control's cell named by its own id with a "row" (#236, third point): in the value list of a
// characteristic, {"do":"select","id":"radRCTMS-SEL01[0,0]","row":10} selected row 0 and said nothing.
// A cell id counts rows on the screen, "row" counts them in the whole table: "row" is used (the table is
// scrolled to it, and the same column's cell of that row is acted on), or the action is refused with what to do.
// Synthetic screens: no SAP data.
describe("a cell id with a row (SAP GUI, #236)", () => {
  const TBL = "wnd[1]/usr/tblSAPLCEI0VALUE_S";
  const ROWS = 178;
  const VISIBLE = 10;

  /** The value list: a radio button, the value and an info button in each row, rows `first` to `first + 9` on screen. */
  function values(first = 0): Screen {
    const cells: Control[] = [];
    for (let v = 0; v < VISIBLE; v++) {
      cells.push({ id: `${TBL}/radRCTMS-SEL01[0,${v}]`, type: "GuiRadioButton", name: "RCTMS-SEL01", text: "", selected: false, changeable: true });
      cells.push({ id: `${TBL}/txtRCTMS-MWERT[1,${v}]`, type: "GuiTextField", name: "RCTMS-MWERT", text: `VALUE_${first + v}`, changeable: false });
      cells.push({ id: `${TBL}/btnRCTMS-INFO[2,${v}]`, type: "GuiButton", name: "RCTMS-INFO", text: "", tip: "Information", changeable: true });
    }
    return {
      transaction: "VA21",
      program: "SAPLCEI0",
      screen: "0500",
      language: "EN",
      activeWindow: "wnd[1]",
      windows: [
        { id: "wnd[0]", title: "Create Quotation: Overview", controls: [] },
        {
          id: "wnd[1]",
          title: "Characteristic values",
          controls: [
            { id: TBL, type: "GuiTableControl", name: "SAPLCEI0VALUE_S", rowCount: ROWS, visibleRowCount: VISIBLE, firstRow: first, columns: ["", "Value", ""] },
            ...cells,
            { id: "wnd[1]/tbar[0]/btn[8]", type: "GuiButton", name: "btn[8]", text: "", tip: "Copy (F8)", changeable: true },
          ],
        },
      ],
    };
  }

  function hostFor(start: Screen) {
    const asked: { op: string; params: Record<string, unknown> }[] = [];
    let screen = start;
    const host: Transport = {
      async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
        asked.push({ op, params });
        if (op === "screen") return screen as T;
        if (op === "describe") return { found: false } as T;
        const a = params.action as Record<string, unknown>;
        if (op === "act" && a.do === "scroll" && a.id === TBL) {
          const from = screen.windows[1]?.controls[0]?.firstRow ?? 0;
          const first = Math.min(Number(a.to), ROWS - VISIBLE);
          screen = values(first);
          return { from, first, visible: VISIBLE, total: ROWS } as T;
        }
        return { done: true } as T;
      },
      close() {},
    };
    const surface = sapguiSurface({}, { platform: "win32", transport: host });
    const acts = () => asked.filter((x) => x.op === "act").map((x) => x.params.action);
    return { acts, open: () => surface.open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" }) };
  }

  const refusal = (p: Promise<unknown>): Promise<string> =>
    p.then(
      () => "",
      (e: unknown) => (e as Error).message,
    );

  test("select on a radio button's cell id with row 10: the table is scrolled to row 10 and that row's radio button is selected", async () => {
    const { acts, open } = hostFor(values());
    const d = await open();
    const out = await d.act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 10 });
    expect(acts()).toEqual([
      { do: "scroll", id: TBL, to: 10 },
      { do: "select", id: `${TBL}/radRCTMS-SEL01[0,0]` },
    ]);
    expect(out).toBe(`select ${TBL}/radRCTMS-SEL01[0,0] (row 10 of ${TBL}, as "row" says: the cell id named row 0) (scrolled to it)`);
  });

  test("a row on the screen is not scrolled to: the cell of that screen row is acted on", async () => {
    const { acts, open } = hostFor(values());
    const d = await open();
    const out = await d.act({ do: "check", id: `${TBL}/radRCTMS-SEL01[0,0]`, row: 4 });
    expect(acts()).toEqual([{ do: "check", id: `${TBL}/radRCTMS-SEL01[0,4]`, value: true }]);
    expect(out).toBe(`checked ${TBL}/radRCTMS-SEL01[0,4] (row 4 of ${TBL}, as "row" says: the cell id named row 0)`);
  });

  test("the cell id's own row, counted in the whole table, acts on the cell as named, with no note", async () => {
    const { acts, open } = hostFor(values(20));
    const d = await open();
    expect(await d.act({ do: "select", id: "radRCTMS-SEL01[0,3]", row: 23 })).toBe(`select ${TBL}/radRCTMS-SEL01[0,3]`);
    // A double-click on a cell with its own row is the double-click on the cell, not a refusal as an ALV grid's.
    expect(await d.act({ do: "dblclick", id: "txtRCTMS-MWERT[1,3]", row: 23 })).toBe(`double-click ${TBL}/txtRCTMS-MWERT[1,3]`);
    expect(acts()).toEqual([
      { do: "select", id: `${TBL}/radRCTMS-SEL01[0,3]` },
      { do: "dblclick", id: `${TBL}/txtRCTMS-MWERT[1,3]` },
    ]);
  });

  test("a button's cell id with another row is refused, with the scroll and the screen row id; nothing is sent", async () => {
    const { acts, open } = hostFor(values());
    const d = await open();
    const e = await refusal(d.act({ do: "press", id: "btnRCTMS-INFO[2,0]", row: 10 }));
    expect(e).toBe(
      `${TBL}/btnRCTMS-INFO[2,0] is in row 0 of ${TBL} (a cell id counts rows on the screen), and "row" 10 names another row. Nothing was done: a button is not acted on in another row by this id, as it may do something else there. Scroll the table ({"do":"scroll","id":"${TBL}","to":10}), then use that row's cell id as the view shows it.`,
    );
    expect(acts()).toEqual([]);
  });

  test("a col that names another column is refused; a row past the table's end too", async () => {
    const { acts, open } = hostFor(values());
    const d = await open();
    expect(await refusal(d.act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 10, col: "Value" }))).toBe(
      `"col" "Value" is column 1, and ${TBL}/radRCTMS-SEL01[0,0] is a cell of column 0. Nothing was done: name the cell meant by its own id, without "col".`,
    );
    expect(await refusal(d.act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 178 }))).toBe(`row 178: ${TBL} has 178 rows (0 to 177).`);
    expect(acts()).toEqual([]);
    // The cell's own column given as "col" is no contradiction.
    await d.act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 2, col: "0" });
    expect(acts()).toEqual([{ do: "select", id: `${TBL}/radRCTMS-SEL01[0,2]` }]);
  });

  test("a key or an okcode with a cell id and a row is sent as it is: no scroll first (the guard judged the screen as it was)", async () => {
    const { acts, open } = hostFor(values());
    const d = await open();
    await d.act({ do: "key", key: "F1", id: "txtRCTMS-MWERT[1,0]", row: 30 } as never);
    // Behind the popup an okcode is refused, as without a row: before the scroll, not after one.
    expect(await refusal(d.act({ do: "okcode", value: "/nVA03", id: "txtRCTMS-MWERT[1,0]", row: 5 } as never))).toContain("The command field is behind a popup");
    expect(acts().some((a) => (a as { do: string }).do === "scroll")).toBe(false);
    // The verbs that act on a cell still go to the row "row" names.
    await d.act({ do: "set", id: "radRCTMS-SEL01[0,0]", row: 12, value: "X" });
    expect(acts().at(-2)).toEqual({ do: "scroll", id: TBL, to: 12 });
  });

  test("a refusal after the scroll says the table was scrolled and which row was meant", async () => {
    const { acts, open } = hostFor(values());
    const d = await open();
    const e = await refusal(d.act({ do: "select", id: "txtRCTMS-MWERT[1,0]", row: 10 }));
    expect(acts()).toEqual([{ do: "scroll", id: TBL, to: 10 }]);
    expect(e).toContain("cannot be selected");
    expect(e).toEndWith(
      `(This was row 10 of ${TBL}, as "row" says: the cell id named row 0.) ${TBL} was scrolled to row 10 first (scrolled to it): the cell ids of the last look now name other rows, so look again before the next action.`,
    );
    // Without a scroll (the row is on the screen), the refusal names the row, and says nothing moved.
    const { open: open2 } = hostFor(values());
    const e2 = await refusal((await open2()).act({ do: "set", id: "txtRCTMS-MWERT[1,0]", row: 3, value: "x" }));
    expect(e2).toEndWith(`(This was row 3 of ${TBL}, as "row" says: the cell id named row 0.)`);
  });

  test("the guard: a radio button or a field with a row is judged as without one (navigate)", async () => {
    const { open } = hostFor(values());
    const d = await open();
    expect((await d.assess({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 10 })).risk).toBe("navigate");
    expect((await d.assess({ do: "select", id: "radRCTMS-SEL01[0,0]" })).risk).toBe("navigate");
    expect((await d.assess({ do: "set", id: "txtRCTMS-MWERT[1,0]", row: 10, value: "x" })).risk).toBe("navigate");
  });
});

// The three blocks below: faults first seen on a real SAP GUI (ECC 6.0, SAP GUI 8.00), played with made-up screens
// of the same shape.
describe("sapgui: a click on a grid's cell selects its row (FB02, live 2026-11-25)", () => {
  const grid = one([
    {
      id: "wnd[0]/usr/cntlCTRL_CONTAINERBSEG/shellcont/shell",
      type: "GuiShell",
      name: "shell",
      sub: "GridView",
      grid: { cols: ["KTONR", "KOBEZ"], titles: ["Account", "Name"], rowCount: 3, rows: [["1000", "A"], ["1100", "B"], ["1200", "C"]] },
    },
  ]);
  test("click with row and col: the cursor on the cell, the row selected", async () => {
    const { d, acts } = await on(grid);
    expect(await d.act({ do: "click", id: "cntlCTRL_CONTAINERBSEG/shell", row: 1, col: "KTONR" })).toContain("grid select row 1");
    expect(acts).toEqual([{ do: "grid", id: "wnd[0]/usr/cntlCTRL_CONTAINERBSEG/shellcont/shell", row: 1, col: "KTONR", how: "select" }]);
  });
  test("press with row only: the row selected", async () => {
    const { d, acts } = await on(grid);
    await d.act({ do: "press", id: "cntlCTRL_CONTAINERBSEG/shell", row: 2 });
    expect(acts).toEqual([{ do: "grid", id: "wnd[0]/usr/cntlCTRL_CONTAINERBSEG/shellcont/shell", row: 2, col: "", how: "select" }]);
  });
  test("the guard judges it as selecting a row, not as an unknown press", async () => {
    const { d } = await on(grid);
    expect(await d.assess({ do: "click", id: "cntlCTRL_CONTAINERBSEG/shell", row: 1, col: "KTONR" })).toMatchObject({ risk: "navigate" });
    // Without a row a grid is no button: refused before any risk, with what to use instead, and nothing is sent.
    await expect(d.assess({ do: "click", id: "cntlCTRL_CONTAINERBSEG/shell" })).rejects.toThrow('shellcont/shell is a grid: {"do":"grid"');
  });
});

describe("sapgui: a table's dropdown cell and a pressed tab (FB50, MM02, live 2026-11-25)", () => {
  const T = "wnd[0]/usr/tblSAPLFSKBTABLE";
  const screen = one([
    { id: "wnd[0]/usr/tabsTABSPR1/tabpSP12", type: "GuiTab", name: "SP12", text: "MRP 1" },
    { id: T, type: "GuiTableControl", name: "SAPLFSKBTABLE", rowCount: 16, visibleRowCount: 2, firstRow: 0, columns: ["G/L acct", "D/C"] },
    { id: `${T}/ctxtACGL_ITEM-HKONT[1,0]`, type: "GuiCTextField", name: "ACGL_ITEM-HKONT", text: "", changeable: true },
    { id: `${T}/cmbACGL_ITEM-SHKZG[3,0]`, type: "GuiComboBox", name: "ACGL_ITEM-SHKZG", key: "", entries: [["S", "Debit"], ["H", "Credit"]], changeable: true },
  ]);
  test("combo with the table, row and col chooses the cell's entry", async () => {
    const { d, acts } = await on(screen);
    await d.act({ do: "combo", id: "tblSAPLFSKBTABLE", row: 0, col: "cmbACGL_ITEM-SHKZG", key: "S" });
    expect(acts).toEqual([{ do: "combo", id: `${T}/cmbACGL_ITEM-SHKZG[3,0]`, key: "S" }]);
  });
  test("press on a tab selects it", async () => {
    const { d, acts } = await on(screen);
    expect(await d.act({ do: "press", id: "tabpSP12" })).toBe("select wnd[0]/usr/tabsTABSPR1/tabpSP12");
    expect(acts).toEqual([{ do: "select", id: "wnd[0]/usr/tabsTABSPR1/tabpSP12" }]);
    expect((await d.assess({ do: "press", id: "tabpSP12" })).risk).toBe("navigate");
  });
});

describe("sapgui: a column's id with a row means that table's cell; a grid's cell takes the cursor (VA01, VF01, VA05, live 2026-11-25)", () => {
  const T = "wnd[0]/usr/tblSAPMV45ATCTRL_U_ERF_AUFTRAG";
  const G = "wnd[0]/usr/cntlGRID1/shellcont/shell";
  const screen = one([
    { id: T, type: "GuiTableControl", name: "SAPMV45ATCTRL_U_ERF_AUFTRAG", rowCount: 10, visibleRowCount: 2, firstRow: 0, columns: ["Material", "Order Quantity"] },
    { id: `${T}/ctxtRV45A-MABNR[1,0]`, type: "GuiCTextField", name: "RV45A-MABNR", text: "", changeable: true },
    { id: `${T}/txtRV45A-KWMENG[2,0]`, type: "GuiTextField", name: "RV45A-KWMENG", text: "", changeable: true },
    { id: `${T}/txtRV45A-KWMENG[2,1]`, type: "GuiTextField", name: "RV45A-KWMENG", text: "", changeable: true },
    { id: G, type: "GuiShell", name: "shell", sub: "GridView", grid: { cols: ["VBELN", "NETWR"], titles: ["Doc", "Net"], rowCount: 2, rows: [["1", "2"], ["3", "4"]] } },
  ]);
  test("set with the column's id and a row: that row's cell", async () => {
    const { d, acts } = await on(screen);
    await d.act({ do: "set", id: "txtRV45A-KWMENG", row: 1, col: "2", value: "5" });
    expect(acts).toEqual([{ do: "set", id: `${T}/txtRV45A-KWMENG[2,1]`, value: "5" }]);
  });
  test("without a row it is still no control", async () => {
    const { d } = await on(screen);
    await expect(d.act({ do: "set", id: "txtRV45A-KWMENG", value: "5" })).rejects.toThrow('No control "txtRV45A-KWMENG"');
  });
  test('grid how "cell" puts the cursor on the cell only', async () => {
    const { d, acts } = await on(screen);
    await d.act({ do: "grid", id: "cntlGRID1/shell", row: 0, col: "NETWR", how: "cell" });
    expect(acts).toEqual([{ do: "grid", id: G, row: 0, col: "NETWR", how: "cell" }]);
  });
});
