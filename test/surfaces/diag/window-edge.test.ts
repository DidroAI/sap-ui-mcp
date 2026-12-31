/**
 * SAP GUI opens a session window 17 to 20 rows high, and the DIAG method's clicks under its bottom edge land on
 * the scroll bars (benchmark runs, 2026-11-26: 160 failed calls). Synthetic screens only:
 * - a field under the edge is reached with Tab from the input field on show before it, when only input fields,
 *   labels and read-only fields lie between; a button, a box or a field of another container between is refused;
 * - a table already showing the row first: the remedy scrolls the screen, not the table;
 * - a sideways scroll is a no-op, not an error;
 * - the session window is maximized once, before an okcode that starts a transaction, unless SAP_DIAG_MAXIMIZE=off;
 * - a table control's cells right of what SAP GUI shows, its rows under the window's scroll bars, and a screen taller
 *   than the window (the last part of this file).
 */
import { describe, expect, test } from "bun:test";
import type { Action } from "../../../src/core/types.js";
import type { DiagElement, DiagScreen, DiagTable, DiagWindow } from "../../../src/surfaces/diag/decoder/index.js";
import { cellMetrics, cellPoint } from "../../../src/surfaces/diag/geometry.js";
import { maximizeOff, resolveTarget } from "../../../src/surfaces/diag/index.js";
import { belowReach, type Geometry, lastClickRow, planCombo, planPlain, planScreenScroll, planTabOn, scrolledReach } from "../../../src/surfaces/diag/plan.js";
import { AREA, cell, fakeDriver, screen, sent, win } from "./fake-driver.js";

const el = (e: Partial<DiagElement> & { name: string; row: number; col: number }): DiagElement => ({ kind: "field", text: "", width: 10, input: true, hidden: false, path: [], etype: 130, ...e }) as DiagElement;
const CELLS = cellMetrics(AREA, { rows: 17, cols: 156 }, { cw: 8, ch: 27 });
const geo: Geometry = { at: (w, row, col, width = 1) => cellPoint(AREA, w.size, row, col, width, CELLS), cells: CELLS, controls: [] };

// A 17-row window over a 22-row screen: the scroll bars take row 16, the last row a click reaches is 15.
const FIELDS = [
  el({ kind: "label", name: "", text: "Plant", row: 14, col: 1, width: 12 }),
  el({ name: "S_WERKS-LOW", row: 14, col: 34 }),
  el({ kind: "label", name: "", text: "Storage location", row: 18, col: 1, width: 16 }),
  el({ name: "S_LGORT-LOW", row: 18, col: 34 }),
  el({ name: "T001L-LGOBE", row: 18, col: 50, input: false, text: "Main store" }),
  el({ name: "S_CHARG-LOW", row: 19, col: 34 }),
  el({ kind: "group", name: "", text: "Output", row: 19, col: 60, width: 30 }),
  el({ name: "P_VARI", row: 20, col: 34 }),
];
const tall = (elements: DiagElement[] = FIELDS, over: Partial<DiagWindow> = {}) =>
  win({ title: "Stock Overview: Selection", size: { rows: 17, cols: 156 }, scroll: { rows: 22, cols: 156, firstRow: 0, firstCol: 0, visibleRows: 17, visibleCols: 156 }, elements, ...over } as Partial<DiagWindow>);
const plan = (w: DiagWindow, a: Action) => {
  const s = screen([w]);
  return planPlain(s, a, resolveTarget(s, a), geo);
};
const kinds = (steps: { do: string; vk?: number; count?: number }[]) => steps.map((x) => (x.do === "vk" ? `vk${x.vk}${x.count ? `x${x.count}` : ""}` : x.do));

describe("a field under the window's bottom edge", () => {
  test("is reached with Tab from the input field on show before it: labels, frames and read-only fields are no stops", () => {
    const w = tall();
    expect(lastClickRow(w)).toBe(15);
    for (const [id, tabs] of [["S_LGORT-LOW", 1], ["S_CHARG-LOW", 2], ["P_VARI", 3]] as const) {
      const p = plan(w, { do: "set", id, value: "0001" });
      expect(kinds(p.steps)).toEqual(["click", `vk9x${tabs}`, "caret", "vk36", "vk35", "vk46", "type"]);
      expect(p.note).toContain("reached with Tab from S_WERKS-LOW");
      expect(p.scrolls).toMatchObject({ name: id });
      expect(p.answer).toBe("no");
    }
    // The click goes to the anchor, on show.
    const [x, y] = cellPoint(AREA, { rows: 17, cols: 156 }, 14, 34, 10, CELLS);
    expect(plan(w, { do: "set", id: "P_VARI", value: "/X" }).steps[0]).toMatchObject({ do: "click", x, y });
  });

  test("a button between is never crossed: refused with the screen's scroll", () => {
    const w = tall([...FIELDS, el({ kind: "button", name: "%_S_WERKS_%_APP_%-VALU_PUSH", fcode: "%002", row: 14, col: 70, width: 4 })]);
    expect(belowReach(w, w.elements.find((e) => e.name === "S_CHARG-LOW") as DiagElement)).toBeUndefined();
    expect(() => plan(w, { do: "set", id: "S_CHARG-LOW", value: "B1" })).toThrow(
      'field S_CHARG-LOW is at the bottom edge of SAP GUI\'s window, under its scroll bars, where a click lands elsewhere: nothing was done. Scroll the screen down ({"do":"scroll","id":"screen","to":"next"}), send Enter, then act on it.',
    );
  });

  test("a box, a dropdown or a field of another container between: refused too", () => {
    for (const odd of [el({ kind: "checkbox", name: "P_FLAG", row: 18, col: 70, width: 1 }), el({ kind: "dropdown", name: "P_KIND", row: 18, col: 70 }), el({ name: "SUB-FIELD", row: 18, col: 70, path: ["SUB:SAPLXYZ:0100"] })]) {
      const w = tall([...FIELDS, odd]);
      expect(() => plan(w, { do: "set", id: "S_CHARG-LOW", value: "B1" })).toThrow("under its scroll bars");
    }
  });

  test("a table between, or no input field on show before it: refused", () => {
    const t = { name: "TC", program: "SAPLXYZ", title: "", row: 16, col: 1, width: 60, height: 2, columns: [], rows: [], totalRows: 0, visibleRows: 2, path: [] } as unknown as DiagTable;
    expect(() => plan(tall(FIELDS, { tables: [t] }), { do: "set", id: "S_CHARG-LOW", value: "B1" })).toThrow("under its scroll bars");
    const noAnchor = FIELDS.map((e) => (e.name === "S_WERKS-LOW" ? { ...e, input: false } : e));
    expect(() => plan(tall(noAnchor), { do: "set", id: "S_LGORT-LOW", value: "0001" })).toThrow("under its scroll bars");
  });

  test("only set is reached so; a click there is refused as before", () => {
    expect(() => plan(tall(), { do: "click", id: "S_LGORT-LOW" })).toThrow("under its scroll bars");
    expect(() => plan(tall(), { do: "focus", id: "S_LGORT-LOW" })).toThrow("under its scroll bars");
  });

  test("a popup is sized to its content: nothing is under its edge", () => {
    const popup = { ...tall(), index: 1, modal: true } as DiagWindow;
    expect(belowReach(popup, popup.elements.find((e) => e.name === "P_VARI") as DiagElement)).toBeUndefined();
  });

  test("the driver: the next field goes on with Tab from the one typed, a click is refused until Enter", async () => {
    const f = fakeDriver(screen([tall()]));
    expect(await f.d.act({ do: "set", id: "S_LGORT-LOW", value: "0001" })).toContain('set S_LGORT-LOW = "0001"');
    expect(sent(f)).toEqual(["click", "vk", "caret", "vk", "vk", "vk", "type"]);
    expect(await f.d.act({ do: "set", id: "P_VARI", value: "/X" })).toContain("typed on with Tab");
    const acts = f.log.filter((x) => x.op === "act").map((x) => x.action as { do: string; vk?: number; count?: number });
    // No click: on with two Tabs from S_LGORT-LOW (S_CHARG-LOW, P_VARI).
    expect(kinds(acts.slice(7))).toEqual(["vk9x2", "caret", "vk36", "vk35", "vk46", "type"]);
    // SAP GUI scrolled the screen: a click waits for SAP's next screen.
    expect(f.d.act({ do: "set", id: "S_WERKS-LOW", value: "1000" })).rejects.toThrow("to a field under the window's edge reached with Tab");
  });
});

describe("a field of a subscreen scrolled out of view", () => {
  test("labels and read-only fields between the anchor and it do not block the Tab reach", () => {
    const P = ["SUB:SAPLSZA1:0300"];
    const w = win({
      elements: [
        el({ name: "ADDR1_DATA-CITY1", row: 15, col: 34, path: P }),
        el({ kind: "label", name: "", text: "Country", row: 16, col: 1, path: P, scrolledOut: true }),
        el({ name: "T005T-LANDX", row: 16, col: 10, input: false, path: P, scrolledOut: true }),
        el({ name: "ADDR1_DATA-COUNTRY", row: 16, col: 23, path: P, scrolledOut: true }),
      ],
    });
    expect(scrolledReach(w, w.elements[3] as DiagElement)).toMatchObject({ anchor: { name: "ADDR1_DATA-CITY1" }, tabs: 1 });
  });
});

describe("a table already showing the row first, under the window's edge", () => {
  // VA01's items: the table's first row (row 0) is on the window's last row, under the scroll bars.
  const t = {
    name: "TCTRL_U_ERF_AUFTRAG",
    program: "SAPMV45A",
    title: "",
    row: 18,
    col: 1,
    width: 100,
    height: 3,
    columns: [{ index: 0, position: 0, name: "RV45A-MABNR", title: "Material", width: 18, col: 3, visible: true }],
    rows: [{ index: 0, row: 19, empty: true, cells: [cell(0, "")] }],
    totalRows: 1,
    visibleRows: 2,
    path: [],
  } as unknown as DiagTable;
  const w = win({ title: "Create Standard Order: Overview", size: { rows: 20, cols: 156 }, scroll: { rows: 21, cols: 156, firstRow: 0, firstCol: 0, visibleRows: 20, visibleCols: 156 }, tables: [t] } as Partial<DiagWindow>);
  test("the remedy scrolls the screen, not the table", () => {
    expect(lastClickRow(w)).toBe(18);
    let said = "";
    try {
      plan(w, { do: "set", id: "RV45A-MABNR[0]", value: "M-01" });
    } catch (e) {
      said = (e as Error).message;
    }
    expect(said).toContain("The table TCTRL_U_ERF_AUFTRAG already shows row 0 first, so scrolling the table does not help: Scroll the screen down");
    expect(said).not.toContain('"id":"TCTRL_U_ERF_AUFTRAG"');
    // And the screen scroll that remedy names is planned when SAP sent no scroll item: a table row under the edge counts.
    expect(planScreenScroll((() => {
      const { scroll: _, ...rest } = w;
      return { ...rest, size: { rows: 19, cols: 156 } } as DiagWindow;
    })(), "next", geo).steps).toMatchObject([{ do: "wheel" }]);
  });
  test("a dropdown in that row says the same", () => {
    const dt = { ...t, columns: [{ ...t.columns[0], name: "VBAP-PSTYV" }], rows: [{ ...t.rows[0], cells: [cell(0, "TAN", "dropdown")] }] } as unknown as DiagTable;
    const s = screen([{ ...w, tables: [dt] } as DiagWindow]);
    expect(() => planCombo(s, { do: "combo", id: "VBAP-PSTYV[0]", key: "TAN" }, geo)).toThrow("already shows row 0 first, so scrolling the table does not help: Scroll the screen down");
  });
});

describe("a sideways scroll", () => {
  const t = {
    name: "TC_1211",
    program: "SAPLMEGUI",
    title: "",
    row: 5,
    col: 1,
    width: 60,
    height: 4,
    columns: [
      { index: 0, position: 0, name: "MEPO1211-EMATN", title: "Material", width: 18, col: 3, visible: true },
      { index: 1, position: 1, name: "MEPO1211-MENGE", title: "Qty", width: 13, col: 22, visible: true },
    ],
    rows: [{ index: 0, row: 6, empty: false, cells: [cell(0, "M-01"), cell(1, "1")] }],
    totalRows: 1,
    visibleRows: 4,
    path: [],
  } as unknown as DiagTable;
  test("is a no-op with a note: no input, no error", async () => {
    const f = fakeDriver(screen([win({ tables: [t] })]));
    for (const to of ["right", "left", "rightmost", "leftmost"]) expect(await f.d.act({ do: "scroll", id: "TC_1211", to })).toBe("nothing to scroll sideways: the view already shows every column of TC_1211");
    expect(sent(f)).toEqual([]);
  });
  test("a table with columns right of its edge says how a cell there is reached", async () => {
    const wide = { ...t, columns: [...t.columns, { index: 2, position: 2, name: "MEPO1211-BANFN", title: "Req.", width: 10, col: 70, visible: false }] } as unknown as DiagTable;
    const f = fakeDriver(screen([win({ tables: [wide] })]));
    expect(await f.d.act({ do: "scroll", id: "TC_1211", to: "right" })).toContain("those right of its edge included (MEPO1211-BANFN); to type into one, set it by its id");
    expect(sent(f)).toEqual([]);
  });
});

describe("the session window is maximized once", () => {
  const fields = () => screen([win({ elements: [el({ name: "F1", row: 2, col: 10 }), el({ name: "F2", row: 3, col: 10 })] })]);
  const maximizes = (f: ReturnType<typeof fakeDriver>) => f.log.filter((x) => x.op === "maximize").length;
  const withFont = (f: ReturnType<typeof fakeDriver>) => {
    f.traffic.font = { cw: 8, ch: 27 };
    return f;
  };
  test("before an okcode that starts a transaction, then never again", async () => {
    // Not before a set: its click is computed on the window as it is.
    const set = withFont(fakeDriver(fields()));
    await set.d.act({ do: "set", id: "F1", value: "a" });
    expect(maximizes(set)).toBe(0);
    const f = withFont(fakeDriver(fields()));
    await f.d.act({ do: "okcode", value: "/nMB52" });
    expect(maximizes(f)).toBe(1);
    const at = f.log.findIndex((x) => x.op === "maximize");
    // Before the window's area is read for that okcode.
    expect(f.log.findLastIndex((x) => x.op === "area")).toBeGreaterThan(at);
    expect(f.log[at]).toMatchObject({ session: 1 });
    await f.d.act({ do: "okcode", value: "/nMB52" });
    expect(maximizes(f)).toBe(1);
  });
  test("not with input pending, nor with a popup open, nor when the cell size would come from the window's size", async () => {
    const pending = withFont(fakeDriver(fields()));
    await pending.d.act({ do: "set", id: "F1", value: "a" });
    await pending.d.act({ do: "okcode", value: "/nMB52" });
    expect(maximizes(pending)).toBe(0);
    const noFont = fakeDriver(fields());
    await noFont.d.act({ do: "okcode", value: "/nMB52" });
    expect(maximizes(noFont)).toBe(0);
    const popup = withFont(fakeDriver(screen([win(), win({ index: 1, modal: true, elements: [el({ name: "P1", row: 1, col: 1 })] })])));
    await popup.d.act({ do: "okcode", value: "/nMB52" }).catch(() => undefined);
    expect(maximizes(popup)).toBe(0);
  });
  test("SAP_DIAG_MAXIMIZE=off leaves the window as it is", () => {
    for (const v of ["off", "OFF", "0", "false", "no"]) expect(maximizeOff({ SAP_DIAG_MAXIMIZE: v })).toBe(true);
    for (const v of [undefined, "", "on"]) expect(maximizeOff({ SAP_DIAG_MAXIMIZE: v })).toBe(false);
  });
});

describe("after an error, a table column closed in every line on show", () => {
  // XD01's taxes after "Check tax classification; maintenance is incomplete" (MD-01, 2026-12-05): SAP keeps open only
  // the line its message is about, a seventh country, not on show; the six on show are closed.
  const t = {
    name: "TCTRL_STEUERN",
    program: "SAPMF02D",
    title: "",
    row: 16,
    col: 1,
    width: 80,
    height: 8,
    columns: [{ index: 0, position: 0, name: "KNVI-ALAND", title: "Country", width: 3, col: 2, visible: true }, { index: 1, position: 1, name: "KNVI-TAXKD", title: "Tax classification", width: 1, col: 40, visible: true }],
    rows: ["AR", "CN", "DE", "FR", "GB", "HK"].map((c, i) => ({ index: i, row: 17 + i, empty: false, cells: [cell(0, c, "field", false), cell(1, "", "field", false)] })),
    totalRows: 8,
    visibleRows: 6,
    path: [],
  } as unknown as DiagTable;
  const w = win({ title: "Create Customer: Sales Area Data", size: { rows: 20, cols: 156 }, tables: [t] } as Partial<DiagWindow>);
  const msg = { type: "E", text: "Check tax classification; maintenance is incomplete", id: "F2", number: "269" };
  test("the refusal says the open line may be one not on show, and how to get there", () => {
    const s = { ...screen([w]), message: msg } as DiagScreen;
    const a = { do: "set", id: "KNVI-TAXKD[2]", value: "1" };
    expect(() => planPlain(s, a, resolveTarget(s, a), geo)).toThrow('No line of TCTRL_STEUERN on show takes input in this column: the line SAP\'s message is about may be one not on show (lines 6 to 7). Scroll the table there ({"do":"scroll","id":"TCTRL_STEUERN","to":6}) and set it.');
  });
  test("not without an error, nor when a line on show is open", () => {
    const a = { do: "set", id: "KNVI-TAXKD[2]", value: "1" };
    const s = screen([w]);
    expect(() => planPlain(s, a, resolveTarget(s, a), geo)).not.toThrow("No line of");
    const open = { ...t, rows: t.rows.map((r) => (r.index === 0 ? { ...r, cells: [r.cells[0], cell(1, "")] } : r)) } as DiagTable;
    const s2 = { ...screen([{ ...w, tables: [open] } as DiagWindow]), message: msg } as DiagScreen;
    expect(() => planPlain(s2, a, resolveTarget(s2, a), geo)).not.toThrow("No line of");
  });
});

describe("a field under the edge of a screen laid out to the window (ME51N)", () => {
  // P2P-01, 2026-12-05: the tracking number at row 24 of a 20-row window; SAP sent no scroll, the wheel and Enter did
  // nothing (three turns); collapsing the header brought it up.
  const keys = [{ vkey: 26, key: "Ctrl+F2", text: "Expand Header", tooltip: "", icon: "", enabled: true }, { vkey: 29, key: "Ctrl+F5", text: "Collapse Header", tooltip: "", icon: "", enabled: true }];
  const w = win({ title: "Create Purchase Requisition", size: { rows: 20, cols: 118 }, keys, elements: [el({ name: "MEREQ3328-AFNAM", row: 24, col: 20 }), el({ name: "MEREQ3328-BEDNR", row: 24, col: 54 })] } as Partial<DiagWindow>);
  test("the refusal says to collapse the header, by its key", () => {
    expect(() => plan(w, { do: "set", id: "MEREQ3328-BEDNR", value: "T1" })).toThrow('Collapse the header ({"do":"key","key":"Ctrl+F5"}): what lies under it moves up; then act on it.');
  });
  test("also where SAP's scroll item says the screen is taller than the window: the wheel did nothing there", () => {
    const scrolls = { ...w, scroll: { rows: 26, cols: 118, firstRow: 0, firstCol: 0, visibleRows: 20, visibleCols: 118 } } as DiagWindow;
    expect(() => plan(scrolls, { do: "set", id: "MEREQ3328-BEDNR", value: "T1" })).toThrow('Collapse the header ({"do":"key","key":"Ctrl+F5"})');
  });
  test("without such a key, the scroll as before", () => {
    expect(() => plan({ ...w, keys: [] } as DiagWindow, { do: "set", id: "MEREQ3328-BEDNR", value: "T1" })).toThrow('Scroll the screen down ({"do":"scroll","id":"screen","to":"next"})');
  });
});

describe("the scroll a refusal asks for", () => {
  test("says the order: the scroll, Enter, then the action, in one call (REP-01 sent Enter first)", () => {
    const w = win({ title: "List of Sales Orders", size: { rows: 20, cols: 156 }, scroll: { rows: 29, cols: 156, firstRow: 0, firstCol: 0, visibleRows: 20, visibleCols: 156 }, elements: [el({ name: "SVKORG-LOW", row: 19, col: 34 })] } as Partial<DiagWindow>);
    expect(() => plan(w, { do: "set", id: "SVKORG-LOW", value: "1000" })).toThrow('send Enter, then act on it. In this order, in one sap_act: the scroll, Enter, then the action again.');
  });
});

/**
 * A table control narrower than its columns shows the left ones; the others are reached with its
 * horizontal scrollbar, which the DIAG method does not move. A click computed for a cell right of the edge
 * lands on another cell: seen live in ME21N (2026-11-25), where "set MEPO1211-BANFN[0]" answered "typed"
 * and the value went into another field. Such cells are refused before any input, for every action that
 * clicks, and dropdowns too.
 */
describe("cells right of a table's edge, rows under the scroll bars, a screen taller than the window", () => {
  const cell = (column: number, text: string, kind: "field" | "dropdown" | "checkbox" = "field") => ({ column, text, kind, input: true, hidden: false, ...(kind === "dropdown" ? { key: "", valueList: "0123456789ABCDEF0123456789ABCDEF" } : {}) });
  const TABLE = {
    name: "TC_1211",
    program: "SAPLFSKB",
    title: "",
    row: 10,
    col: 1,
    width: 60,
    height: 4,
    columns: [
      { index: 0, position: 0, name: "MEPO1211-EMATN", title: "Material", width: 18, col: 3, visible: true },
      { index: 1, position: 1, name: "MEPO1211-MENGE", title: "PO Quantity", width: 13, col: 22, visible: true },
      { index: 2, position: 2, name: "MEPO1211-BANFN", title: "Purch.Req.", width: 10, col: 36, visible: true },
      { index: 3, position: 3, name: "MEPO1211-BNFPO", title: "Item of Requisition", width: 10, col: 64, visible: false },
      { index: 4, position: 4, name: "MEPO1211-KNTTP", title: "A", width: 2, col: 75, visible: false },
      { index: 5, position: 5, name: "MEPO1211-XFLAG", title: "F", width: 1, col: 78, visible: false },
    ],
    rows: [{ index: 0, row: 11, empty: false, cells: [cell(0, "M-01"), cell(1, ""), cell(2, ""), cell(3, ""), cell(4, "", "dropdown"), cell(5, "", "checkbox")] }],
    totalRows: 1,
    visibleRows: 4,
    path: [],
  } as unknown as DiagTable;
  const w = { index: 0, modal: false, title: "Create Purchase Order", program: "SAPLMEGUI", dynpro: "0014", guiStatus: "", guiStatusProgram: "", size: { rows: 20, cols: 156 }, menus: [], toolbar: [], keys: [], elements: [], tabstrips: [], tables: [TABLE], controls: [], containers: [] } as unknown as DiagWindow;
  const s = { mode: 0, step: 1, session: { system: "ABA", client: "800", user: "U", language: "E" }, windows: [w] } as DiagScreen;
  const AREA: [number, number, number, number] = [8, 128, 1264, 571];
  const CELLS = cellMetrics(AREA, { rows: 20, cols: 156 }, { cw: 8, ch: 27 });
  const geo: Geometry = { at: (win, row, col, width = 1) => cellPoint(AREA, win.size, row, col, width, CELLS), cells: CELLS, controls: [] };
  const plan = (a: Action) => planPlain(s, a, resolveTarget(s, a), geo);

  describe("a table cell right of what SAP GUI shows", () => {
    test("set reaches it with Tab from the leftmost cell on show that takes text, one Tab per input cell, 80 ms apart", () => {
      // The leftmost: a click point drifts to the right across a table (ME21N, live 2026-11-26), Tabs do not.
      const p = plan({ do: "set", id: "MEPO1211-XFLAG[0]", value: "X" });
      expect(p.steps.map((x) => (x.do === "vk" ? `vk${x.vk}${x.shift ? "+" : ""}${"count" in x && x.count ? `x${x.count}` : ""}` : x.do))).toEqual(["click", "vk9x5", "caret", "vk36", "vk35+", "vk46", "type"]);
      expect(p.steps[1]).toMatchObject({ gap: 80 });
      expect(p.sideways).toBe("TC_1211");
      expect(p.note).toContain("reached with Tab from MEPO1211-EMATN");
      const [x] = cellPoint(AREA, { rows: 20, cols: 156 }, 11, 3, 18, CELLS);
      expect(p.steps[0]).toMatchObject({ do: "click", x });
    });
    test("set is refused when no cell on show to its left takes text", () => {
      const noAnchor = { ...TABLE, rows: [{ ...TABLE.rows[0], cells: TABLE.rows[0]?.cells.map((c, i) => (i < 3 ? { ...c, input: false } : c)) }] } as DiagTable;
      const s2 = { ...s, windows: [{ ...w, tables: [noAnchor] }] } as DiagScreen;
      const a = { do: "set", id: "MEPO1211-BNFPO[0]", value: "10" };
      expect(() => planPlain(s2, a, resolveTarget(s2, a), geo)).toThrow('the column "Item of Requisition" is right of the part of the table TC_1211 that SAP GUI shows (up to "Purch.Req."), and this method cannot scroll a table sideways: nothing was done');
    });
    test("the other inputs are refused before any input", () => {
      for (const d of ["click", "focus", "f4", "dblclick"]) expect(() => plan({ do: d, id: "MEPO1211-BNFPO[0]" })).toThrow("cannot scroll a table sideways");
      expect(() => plan({ do: "check", id: "MEPO1211-XFLAG[0]" })).toThrow("cannot scroll a table sideways");
      expect(() => planCombo(s, { do: "combo", id: "MEPO1211-KNTTP[0]", key: "K" }, geo)).toThrow("cannot scroll a table sideways");
    });
    test("a cell on show is typed into as before", () => {
      expect(plan({ do: "set", id: "MEPO1211-BANFN[0]", value: "10000001" }).steps.map((x) => x.do)).toEqual(["set"]);
    });
  });

  describe("a row under the scroll bars of SAP GUI's window", () => {
    // VA01's overview: a screen of 21 rows in a window that shows 20; the second item line is row 19.
    const va01 = { ...w, scroll: { rows: 21, cols: 156, firstRow: 0, firstCol: 0, visibleRows: 20, visibleCols: 156 }, tables: [{ ...TABLE, rows: [{ ...TABLE.rows[0], index: 0, row: 18 }, { ...TABLE.rows[0], index: 1, row: 19 }] }] } as unknown as DiagWindow;
    const s3 = { ...s, windows: [va01] } as DiagScreen;
    const p3 = (a: Action) => planPlain(s3, a, resolveTarget(s3, a), geo);
    test("is refused, with the scroll that brings the row up", () => {
      expect(lastClickRow(va01)).toBe(18);
      expect(lastClickRow(w)).toBe(19);
      // A popup's last row holds its answer buttons: on show.
      expect(lastClickRow({ ...va01, index: 1, modal: true } as DiagWindow)).toBe(Number.MAX_SAFE_INTEGER);
      expect(p3({ do: "set", id: "MEPO1211-EMATN[0]", value: "M-12" }).steps.map((x) => x.do)).toEqual(["set"]);
      expect(() => p3({ do: "set", id: "MEPO1211-EMATN[1]", value: "M-13" })).toThrow('under its scroll bars, where a click lands elsewhere: nothing was done. Scroll the table so that the row comes up ({"do":"scroll","id":"TC_1211","to":1})');
      expect(() => p3({ do: "click", id: "MEPO1211-EMATN[1]" })).toThrow("under its scroll bars");
    });
  });

  describe("a screen taller than SAP GUI's window", () => {
    // VA05's selection screen: 29 rows in a window of 20; after a wheel scroll SAP says the first row on show is 1.
    // The Multiple Selection button after SDOC-LOW lies between it and SVKORG-LOW: no Tab reach.
    const sel = (firstRow: number) => ({ ...w, tables: [], elements: [{ kind: "field", name: "SVKORG-LOW", text: "1000", row: 19, col: 34, width: 4, input: true, hidden: false, path: [], etype: 130 }, { kind: "field", name: "SDOC-LOW", text: "", row: 0, col: 34, width: 10, input: true, hidden: false, path: [], etype: 130 }, { kind: "button", name: "%_SDOC_%_APP_%-VALU_PUSH", text: "", fcode: "%001", row: 0, col: 70, width: 4, input: true, hidden: false, path: [], etype: 116 }], scroll: { rows: 29, cols: 118, firstRow, firstCol: 0, visibleRows: 20, visibleCols: 156 } }) as unknown as DiagWindow;
    const p4 = (win: DiagWindow, a: Action) => {
      const sc = { ...s, windows: [win] } as DiagScreen;
      return planPlain(sc, a, resolveTarget(sc, a), geo);
    };
    test("a field below the window is refused with the screen's scroll; scrolled, it is in reach", () => {
      expect(() => p4(sel(0), { do: "set", id: "SVKORG-LOW", value: "" })).toThrow('Scroll the screen down ({"do":"scroll","id":"screen","to":"next"}), send Enter, then act on it.');
      expect(p4(sel(1), { do: "set", id: "SVKORG-LOW", value: "" }).steps.map((x) => x.do)).toEqual(["set"]);
      expect(() => p4(sel(1), { do: "set", id: "SDOC-LOW", value: "1" })).toThrow("above what SAP GUI's window shows");
    });
    test("the screen scrolls with the mouse wheel; a screen that fits does not", () => {
      expect(planScreenScroll(sel(0), "next", geo).steps).toMatchObject([{ do: "wheel", notches: -6 }]);
      expect(planScreenScroll(sel(1), "prev", geo).steps).toMatchObject([{ do: "wheel", notches: 6 }]);
      expect(() => planScreenScroll(w, "next", geo)).toThrow("does not scroll");
      // SAP said nothing of a scroll, but a field lies under the window's edge (VA05, 2026-11-26): the wheel goes.
      const noItem = { ...sel(0), size: { rows: 19, cols: 156 }, scroll: undefined } as unknown as DiagWindow;
      expect(planScreenScroll(noItem, "next", geo).steps).toMatchObject([{ do: "wheel", notches: -6 }]);
    });
  });

  describe("a second cell further right in the row the cursor is in", () => {
    // ME21N: the requisition number, then its item, two columns on (2026-11-25: SAP wants both in one step).
    test("goes on with Tab from the cell typed before, with no click", () => {
      const p = planTabOn(TABLE, 0, 2, 3, "MEPO1211-BNFPO in row 0", "10");
      expect(p?.steps.map((x) => x.do)).toEqual(["vk", "caret", "vk", "vk", "vk", "type"]);
      expect(p?.steps[0]).toMatchObject({ vk: 9, count: 1 });
      expect(planTabOn(TABLE, 0, 2, 5, "x", "X")?.steps[0]).toMatchObject({ count: 3 });
      // Left of the cursor: Shift+Tab (FB50: the text after the cost center, live 2026-11-26).
      expect(planTabOn(TABLE, 0, 3, 2, "x", "1")?.steps[0]).toMatchObject({ vk: 9, shift: true, count: 1 });
      expect(planTabOn(TABLE, 0, 2, 2, "x", "1")).toBeUndefined();
    });
  });

  describe("Tab reach only where it was checked", () => {
    test("ME21N's items (SAPLMEGUI), checked live 2026-11-26: the requisition and its item reached with Tab", () => {
      const me21n = { ...TABLE, program: "SAPLMEGUI" } as DiagTable;
      const s5 = { ...s, windows: [{ ...w, tables: [me21n] }] } as DiagScreen;
      const a = { do: "set", id: "MEPO1211-BNFPO[0]", value: "10" };
      expect(planPlain(s5, a, resolveTarget(s5, a), geo).sideways).toBe("TC_1211");
      expect(planTabOn(me21n, 0, 2, 3, "x", "10")).toBeDefined();
    });
    test("another program's table: a cell right of the edge is refused", () => {
      const other = { ...TABLE, program: "ZPROG" } as DiagTable;
      const s6 = { ...s, windows: [{ ...w, tables: [other] }] } as DiagScreen;
      const a = { do: "set", id: "MEPO1211-BNFPO[0]", value: "10" };
      expect(() => planPlain(s6, a, resolveTarget(s6, a), geo)).toThrow("cannot scroll a table sideways");
    });
  });
});
