/**
 * A subscreen that scrolls on its own (XD01's address tab, its sales area data): SAP GUI scrolls it by itself to the
 * field with the cursor after SAP's screen, and the wheel scrolls it unknown to SAP, so the rows SAP laid it out at
 * are not where SAP GUI shows them (MD-01, live 2026-12-05: the view said the tab's first row, SAP GUI showed it two
 * rows down; the language dropdown "did not take" five times, the pricing procedure took no text four times). So a
 * set, combo or click there first turns the wheel up to the subscreen's top, where its rows are SAP's with nothing
 * scrolled, then down by whole notches for an element under its bottom, then clicks at the row that brings: the
 * caret is still checked on that row before anything is typed. The last part of this file: elements scrolled out of
 * view where the subscreen's scroll area is not known, refused or reached with Tab as before the wheel.
 */
import { describe, expect, test } from "bun:test";
import type { Action } from "../../src/core/types.js";
import type { DiagElement, DiagScreen, DiagWindow } from "../../src/diag/index.js";
import { cellMetrics, cellPoint } from "../../src/sapgui-diag/geometry.js";
import { resolveTarget } from "../../src/sapgui-diag/index.js";
import { type Geometry, movedAreaRefusal, planCombo, planPlain, planScreenScroll, scrollerPlace, WHEEL_ROWS } from "../../src/sapgui-diag/plan.js";
import { HostError } from "../../src/sapgui/host.js";
import { fakeDriver, sent } from "./fake-driver.js";

const PATH = ["SUBTAB:SAPLATAB:0100", "TABSTRIP100", "SUBSC", "ADDRESS:SAPLSZA1:0300"];
/** The address tab: rows 4 to 15 on show, 33 rows of content. `by`: SAP's scroll position. */
const area = (by: number) => ({ top: 4, bottom: 16, left: 0, right: 148, by, rows: 33 });
/** An element at row `u` with nothing scrolled, as the view lays it out when SAP says the tab is scrolled by `by`. */
const el = (by: number, e: Partial<DiagElement> & { name: string; u: number; col: number }): DiagElement => {
  const { u, ...rest } = e;
  const row = u - by;
  return { kind: "field", text: "", width: 10, input: true, hidden: false, path: PATH, etype: 130, row, scroll: area(by), ...(row < 4 || row >= 16 ? { scrolledOut: true } : {}), ...rest } as DiagElement;
};
const win = (by: number): DiagWindow =>
  ({
    index: 0,
    modal: false,
    title: "Create Customer: General Data",
    program: "SAPMF02D",
    dynpro: "7000",
    guiStatus: "",
    guiStatusProgram: "",
    size: { rows: 20, cols: 156 },
    scroll: { rows: 17, cols: 148, firstRow: 0, firstCol: 0, visibleRows: 20, visibleCols: 156 },
    menus: [],
    toolbar: [],
    keys: [],
    elements: [
      { kind: "field", name: "RF02D-KUNNR", text: "C1", row: 0, col: 16, width: 10, input: false, hidden: false, path: ["SUBKOPF:SAPMF02D:7001"], etype: 130 },
      el(by, { kind: "dropdown", name: "SZA1_D0100-TITLE_MEDI", key: "", valueList: "T", u: 6, col: 23 }),
      el(by, { name: "ADDR1_DATA-NAME1", u: 7, col: 23 }),
      el(by, { name: "ADDR1_DATA-CITY1", u: 15, col: 34 }),
      el(by, { name: "ADDR1_DATA-COUNTRY", u: 16, col: 23 }),
      el(by, { kind: "button", name: "", text: "More fields", fcode: "$2OC", u: 17, col: 80, width: 4 }),
      el(by, { kind: "dropdown", name: "ADDR1_DATA-LANGU", key: "EN", valueList: "L", u: 25, col: 23 }),
      el(by, { name: "SZA1_D0100-TEL_NUMBER", u: 26, col: 23, width: 30 }),
      el(by, { kind: "checkbox", name: "ADDR1_DATA-FLAG", u: 27, col: 2, width: 1 }),
      el(by, { name: "ADDR1_DATA-EXTENSION2", u: 36, col: 23 }),
      el(by, { kind: "checkbox", name: "ADDR1_DATA-LAST_FLAG", u: 36, col: 50, width: 1 }),
    ],
    tabstrips: [],
    tables: [],
    controls: [],
    containers: [],
  }) as unknown as DiagWindow;
const scr = (by: number) => ({ mode: 0, step: 1, session: { system: "ABA", client: "800", user: "U", language: "E" }, windows: [win(by)] }) as DiagScreen;
const AREA: [number, number, number, number] = [8, 128, 1264, 571];
const CELLS = cellMetrics(AREA, { rows: 20, cols: 156 }, { cw: 8, ch: 27 });
const geo: Geometry = { at: (w, row, col, width = 1) => cellPoint(AREA, w.size, row, col, width, CELLS), cells: CELLS, controls: [] };
const plan = (by: number, a: Action) => planPlain(scr(by), a, resolveTarget(scr(by), a), geo);
const y = (row: number) => cellPoint(AREA, { rows: 20, cols: 156 }, row, 0, 1, CELLS)[1];
const notches = (p: { steps: { do: string }[] }) => p.steps.filter((x) => x.do === "wheel").map((x) => (x as unknown as { notches: number }).notches);

describe("set in a subscreen that scrolls on its own", () => {
  test("a field on show with nothing scrolled: the wheel to the top, then the click at its row", () => {
    const p = plan(0, { do: "set", id: "ADDR1_DATA-CITY1", value: "Heidelberg" });
    expect(p.steps.map((x) => x.do)).toEqual(["wheel", "set"]);
    // Up (positive) far enough for the whole content: 33 - 12 rows, by 3 a notch, and one more.
    expect(notches(p)).toEqual([Math.ceil(21 / WHEEL_ROWS) + 1]);
    expect(p.steps[1]).toMatchObject({ do: "set", y: y(15), value: "Heidelberg" });
  });
  test("SAP said it is scrolled (the view's rows moved up): the click is at the row with nothing scrolled", () => {
    // The view: the city at row 3, out of view; SAP GUI may show anything, the wheel to the top makes it row 15.
    const p = plan(12, { do: "set", id: "ADDR1_DATA-CITY1", value: "X" });
    expect(p.steps.map((x) => x.do)).toEqual(["wheel", "set"]);
    expect(p.steps[1]).toMatchObject({ y: y(15) });
  });
  test("a field under the bottom: down by whole notches, the click at the row they bring it to", () => {
    // The country: row 16 with nothing scrolled; one notch (3 rows) brings it to row 13. No Tab chain, no refusal.
    const p = plan(0, { do: "set", id: "ADDR1_DATA-COUNTRY", value: "DE" });
    expect(p.steps.map((x) => x.do)).toEqual(["wheel", "wheel", "set"]);
    expect(notches(p)).toEqual([8, -1]);
    expect(p.steps[2]).toMatchObject({ y: y(13) });
    // The telephone, row 26: four notches, row 14.
    expect(plan(0, { do: "set", id: "SZA1_D0100-TEL_NUMBER", value: "1" }).steps[2]).toMatchObject({ y: y(14) });
  });
  test("the wheel stops at the content's end: the row is counted from there", () => {
    // Row 36 needs seven notches (21 rows), and the content scrolls 21 rows at most: row 15.
    const p = plan(0, { do: "set", id: "ADDR1_DATA-EXTENSION2", value: "1" });
    expect(notches(p)).toEqual([8, -7]);
    expect(p.steps[2]).toMatchObject({ y: y(15) });
    const w = { ...win(0), elements: win(0).elements.map((e) => (e.scroll ? { ...e, scroll: { ...e.scroll, rows: 30 } } : e)) } as DiagWindow;
    const ext = w.elements.find((e) => e.name === "ADDR1_DATA-EXTENSION2") as DiagElement;
    // 30 rows: 18 at most, so row 36 - 18 = 18 is under the bottom: not brought on show.
    expect(scrollerPlace(w, ext, geo)).toBeUndefined();
  });
  test("the wheel turns over a column of the subscreen where none of its elements is", () => {
    const p = plan(0, { do: "set", id: "ADDR1_DATA-CITY1", value: "X" });
    const wheel = p.steps[0] as { x: number; y: number };
    const col = Math.round((wheel.x - AREA[0] - CELLS.x0) / CELLS.cw);
    for (const e of win(0).elements.filter((o) => o.scroll)) expect(col < e.col - 1 || col > e.col + e.width + 1).toBe(true);
    expect(col).toBeLessThan(148);
    expect(wheel.y).toBe(y(4));
  });
  test("a field outside the subscreen is clicked as before", () => {
    const s = scr(0);
    const kunnr = { ...s, windows: [{ ...win(0), elements: [{ ...(win(0).elements[0] as DiagElement), input: true }] }] } as DiagScreen;
    const a = { do: "set", id: "RF02D-KUNNR", value: "1" };
    expect(planPlain(kunnr, a, resolveTarget(kunnr, a), geo).steps.map((x) => x.do)).toEqual(["set"]);
  });
});

describe("combo and click in such a subscreen", () => {
  test("a dropdown scrolled out of view is chosen after the wheel brings it on show, not refused", () => {
    const p = planCombo(scr(0), { do: "combo", id: "ADDR1_DATA-LANGU", key: "DE" }, geo);
    expect(p.steps.map((x) => x.do)).toEqual(["wheel", "wheel", "combo"]);
    // Row 25: four notches (12 rows) bring it to row 13.
    expect(notches(p)).toEqual([8, -4]);
    expect(p.steps[2]).toMatchObject({ do: "combo", y: y(13) });
  });
  test("a dropdown SAP says is on show is chosen at its row with nothing scrolled", () => {
    const p = planCombo(scr(2), { do: "combo", id: "SZA1_D0100-TITLE_MEDI", key: "Mr." }, geo);
    expect(p.steps.map((x) => x.do)).toEqual(["wheel", "combo"]);
    expect(p.steps[1]).toMatchObject({ y: y(6) });
  });
  test("check and click too", () => {
    const c = plan(0, { do: "check", id: "ADDR1_DATA-FLAG" });
    expect(c.steps.map((x) => x.do)).toEqual(["wheel", "wheel", "click"]);
    expect(c.steps[2]).toMatchObject({ y: y(15) });
  });
});

describe("near the content's end, where the wheel may stop a row early", () => {
  // MIGO, live 2026-12-06: SAP GUI showed part of one more row than SAP's area, and the wheel stopped a row short of
  // the count: the click for "Item OK" landed on the row above, and nothing was ticked.
  test("a box there is not clicked: refused with the scroll, as before", () => {
    expect(() => plan(0, { do: "check", id: "ADDR1_DATA-LAST_FLAG" })).toThrow("scrolled out of view");
  });
  test("a set there still goes: its caret is checked on the row before anything is typed", () => {
    const p = plan(0, { do: "set", id: "ADDR1_DATA-EXTENSION2", value: "1" });
    expect(p.steps.map((x) => x.do)).toEqual(["wheel", "wheel", "set"]);
  });
  test("scroll screen then turns the wheel, as before (the box is reached so)", () => {
    const p = planScreenScroll(win(0), "next", geo);
    expect(p.steps.map((x) => x.do)).toEqual(["wheel"]);
  });
});

describe("scroll screen over such a subscreen", () => {
  const reachable = { ...win(0), elements: win(0).elements.filter((e) => e.name !== "ADDR1_DATA-LAST_FLAG") } as DiagWindow;
  test("turns nothing and says set, combo and click get there by themselves", () => {
    const p = planScreenScroll(reachable, "next", geo);
    expect(p.steps).toEqual([]);
    expect(p.note).toContain("set, combo and click scroll it to their field by themselves");
  });
  test("the driver then acts at once: no Enter is asked for first", async () => {
    const f = fakeDriver({ ...scr(0), windows: [reachable] } as DiagScreen);
    expect(await f.d.act({ do: "scroll", id: "screen", to: "next" })).toContain("nothing scrolled");
    expect(await f.d.act({ do: "set", id: "ADDR1_DATA-COUNTRY", value: "DE" })).toContain('set ADDR1_DATA-COUNTRY = "DE"');
    expect(sent(f)).toEqual(["wheel", "wheel", "set"]);
  });
  test("a set whose caret did not come to the row types nothing (the input host's NOT_INPUT)", async () => {
    const f = fakeDriver(scr(0), [], undefined, {
      act: (a) => {
        if (a.do === "set") throw new HostError("NOT_INPUT: the text cursor did not come to this point: nothing was typed (caret at 10,10)");
      },
    });
    const r = await f.d.act({ do: "set", id: "ADDR1_DATA-COUNTRY", value: "DE" }).then(String, (e: Error) => e.message);
    expect(r).toContain("took no text");
    expect(sent(f)).not.toContain("type");
  });
});

describe("a table control in such a subscreen (XD01's taxes, on its billing tab)", () => {
  // The tab shows rows 7 to 18; the table's lines are rows 21 to 26 with nothing scrolled: under its bottom.
  const sc = { top: 7, bottom: 19, left: 0, right: 148, by: 0, rows: 26 };
  const BILL = ["SUBTAB", "BILLING:SAPMF02D:7350"];
  const table = {
    name: "TCTRL_STEUERN",
    program: "SAPMF02D",
    title: "",
    row: 20,
    col: 1,
    width: 80,
    height: 8,
    scroll: sc,
    columns: [
      { index: 0, position: 0, name: "KNVI-ALAND", title: "Country", width: 3, col: 2, visible: true },
      { index: 1, position: 1, name: "KNVI-TAXKD", title: "Tax classification", width: 1, col: 60, visible: true },
    ],
    rows: ["AR", "CN", "DE", "FR", "GB", "HK"].map((c, i) => ({ index: i, row: 21 + i, empty: false, cells: [{ column: 0, text: c, kind: "field", input: false, hidden: false }, { column: 1, text: "", kind: "field", input: true, hidden: false }] })),
    totalRows: 8,
    visibleRows: 6,
    path: BILL,
  };
  const w = {
    ...win(0),
    elements: [{ kind: "field", name: "KNVV-KTGRD", text: "", row: 17, col: 21, width: 2, input: true, hidden: false, path: BILL, etype: 130, scroll: sc }],
    tables: [table],
  } as unknown as DiagWindow;
  const s = { ...scr(0), windows: [w] } as DiagScreen;
  test("a cell under the subscreen's bottom: the wheel brings its line up, the click at the row that brings", () => {
    const a = { do: "set", id: "KNVI-TAXKD[2]", value: "1" };
    const p = planPlain(s, a, resolveTarget(s, a), geo);
    expect(p.steps.map((x) => x.do)).toEqual(["wheel", "wheel", "set"]);
    // Row 23: two notches (6 rows), row 17.
    expect(notches(p)).toEqual([Math.ceil(14 / WHEEL_ROWS) + 1, -2]);
    expect(p.steps[2]).toMatchObject({ y: y(17) });
    // The wheel turns right of the table, never over it.
    expect((p.steps[0] as { x: number }).x).toBeGreaterThan(cellPoint(AREA, { rows: 20, cols: 156 }, 0, 82, 1, CELLS)[0]);
  });
});

describe("a set at a row that is not sure: only where a click a row off changes nothing", () => {
  // The host clicks first and checks the caret after; a caret in a field a row off is on the click's row too. So a
  // set near the content's end goes only where nothing a click changes lies within two rows over its columns.
  const withEl = (extra: DiagElement) => ({ ...win(0), elements: [...win(0).elements, extra] }) as DiagWindow;
  const planIn = (w: DiagWindow, a: Action) => {
    const s = { ...scr(0), windows: [w] } as DiagScreen;
    return planPlain(s, a, resolveTarget(s, a), geo);
  };
  const a = { do: "set", id: "ADDR1_DATA-EXTENSION2", value: "1" };
  test("alone in its columns: it goes, and the caret must come between the field's edges (x too, not the row only)", () => {
    const p = plan(0, a);
    const set = p.steps[2] as { left?: number; right?: number; x: number };
    expect(set.left).toBeLessThan(set.x);
    expect(set.right).toBeGreaterThan(set.x);
    // Not wider than the field and a cell and a half each side: another field of the row band is outside.
    expect((set.right as number) - (set.left as number)).toBeLessThan(CELLS.cw * 14);
  });
  test("a set at a sure row asks no x where its row has no dropdown, as before", () => {
    const p = plan(0, { do: "set", id: "ADDR1_DATA-CITY1", value: "X" });
    expect(p.steps[1]).not.toHaveProperty("left");
  });
  for (const [what, extra] of [
    ["a push button a row above", el(0, { kind: "button", name: "", text: "Details", fcode: "DETAIL", u: 35, col: 25, width: 8 })],
    ["an element with a function code a row below", el(0, { kind: "other", name: "", text: "", fcode: "XYZ", u: 37, col: 30, width: 4 })],
    ["a dropdown two rows above", el(0, { kind: "dropdown", name: "X-DD", key: "", u: 34, col: 20, width: 6 })],
    ["a checkbox a row above (a click ticks it)", el(0, { kind: "checkbox", name: "X-CB", u: 35, col: 24, width: 1 })],
    ["another input field a row above (the caret there is on the click's row)", el(0, { name: "X-ABOVE", u: 35, col: 23, width: 10 })],
  ] as const)
    test(`${what}: refused, nothing sent`, () => {
      expect(() => planIn(withEl(extra), a)).toThrow("nothing was done");
    });
  test("a button over other columns, or three rows off, does not stop it", () => {
    expect(planIn(withEl(el(0, { kind: "button", name: "", text: "B", fcode: "B", u: 35, col: 60, width: 4 })), a).steps.map((x) => x.do)).toEqual(["wheel", "wheel", "set"]);
    expect(planIn(withEl(el(0, { kind: "button", name: "", text: "B", fcode: "B", u: 33, col: 23, width: 4 })), a).steps.map((x) => x.do)).toEqual(["wheel", "wheel", "set"]);
  });
  test("a button in another scroll area over its columns does not count", () => {
    const other = { ...el(0, { kind: "button", name: "", text: "B", fcode: "B", u: 35, col: 23, width: 4 }), scroll: { ...area(0), top: 40, bottom: 50 } } as DiagElement;
    expect(planIn(withEl(other), a).steps.map((x) => x.do)).toEqual(["wheel", "wheel", "set"]);
  });
  test("scroll screen does not say the set gets there by itself when a button lies a row off", () => {
    const w = { ...withEl(el(0, { kind: "button", name: "", text: "Details", fcode: "DETAIL", u: 35, col: 25, width: 8 })), elements: [...win(0).elements.filter((e) => e.name !== "ADDR1_DATA-LAST_FLAG"), el(0, { kind: "button", name: "", text: "Details", fcode: "DETAIL", u: 35, col: 25, width: 8 })] } as DiagWindow;
    expect(planScreenScroll(w, "next", geo).steps.map((x) => x.do)).toEqual(["wheel"]);
  });
});

describe("the wheel's own checks", () => {
  const colOf = (p: { steps: { do: string }[] }) => Math.floor(((p.steps[0] as unknown as { x: number }).x - AREA[0] - CELLS.x0) / CELLS.cw);
  test("its notches carry the rows each must scroll (Windows' setting is checked by the host); a screen scroll's do not", () => {
    const p = plan(0, { do: "set", id: "ADDR1_DATA-COUNTRY", value: "DE" });
    for (const s of p.steps.filter((x) => x.do === "wheel")) expect(s).toMatchObject({ lines: WHEEL_ROWS });
    expect(planScreenScroll(win(0), "next", geo).steps[0]).not.toHaveProperty("lines");
  });
  test("an element of another container in the same scroll area is not wheeled over (a nested subscreen's dropdown)", () => {
    const free = colOf(plan(0, { do: "set", id: "ADDR1_DATA-CITY1", value: "X" }));
    const nested = { ...el(0, { kind: "dropdown", name: "NESTED-DD", key: "", u: 30, col: free - 4, width: 8 }), path: [...PATH, "NESTED:SAPLX:0001"] } as DiagElement;
    const w = { ...win(0), elements: [...win(0).elements, nested] } as DiagWindow;
    const s = { ...scr(0), windows: [w] } as DiagScreen;
    const a = { do: "set", id: "ADDR1_DATA-CITY1", value: "X" };
    const col = colOf(planPlain(s, a, resolveTarget(s, a), geo));
    expect(col < nested.col - 1 || col > nested.col + nested.width + 1).toBe(true);
  });
  test("nor an element drawn in its rows without its scroll area (a sibling subscreen)", () => {
    const free = colOf(plan(0, { do: "set", id: "ADDR1_DATA-CITY1", value: "X" }));
    const sib = { kind: "dropdown", name: "SIB-DD", text: "", key: "", row: 8, col: free - 2, width: 6, input: true, hidden: false, path: ["SIB:SAPLY:0002"], etype: 130 } as DiagElement;
    const w = { ...win(0), elements: [...win(0).elements, sib] } as DiagWindow;
    const s = { ...scr(0), windows: [w] } as DiagScreen;
    const a = { do: "set", id: "ADDR1_DATA-CITY1", value: "X" };
    const col = colOf(planPlain(s, a, resolveTarget(s, a), geo));
    expect(col < sib.col - 1 || col > sib.col + sib.width + 1).toBe(true);
  });
  test("an area whose width is not known: no wheel", () => {
    const w = { ...win(0), elements: win(0).elements.map((e) => (e.scroll ? { ...e, scroll: { ...e.scroll, right: e.scroll.left } } : e)) } as DiagWindow;
    const city = w.elements.find((e) => e.name === "ADDR1_DATA-CITY1") as DiagElement;
    expect(scrollerPlace(w, city, geo)).toBeUndefined();
  });
  test("a combo's step carries the dropdown's edges: the host sends no key unless the caret came there", () => {
    const p = planCombo(scr(0), { do: "combo", id: "ADDR1_DATA-LANGU", key: "DE" }, geo);
    const c = p.steps[2] as { x: number; left: number; right: number };
    expect(c.left).toBeLessThan(c.x);
    expect(c.right).toBeGreaterThan(c.x);
    const blank = planCombo(scr(0), { do: "combo", id: "ADDR1_DATA-LANGU", key: "" }, geo);
    expect(blank.steps.at(-1)).toHaveProperty("left");
  });
});

describe("after the wheel moved a scroll area in this step, a click there goes only after the wheel to its top", () => {
  // The wheel scrolls the subscreen unknown to SAP: until SAP's next screen it shows where the last wheel left it.
  const sc = { top: 7, bottom: 19, left: 0, right: 148, by: 0, rows: 26 };
  const BILL = ["SUBTAB", "BILLING:SAPMF02D:7350"];
  const table = {
    name: "TCTRL_STEUERN",
    program: "SAPMF02D",
    title: "",
    row: 9,
    col: 1,
    width: 80,
    height: 8,
    scroll: sc,
    columns: [
      { index: 0, position: 0, name: "KNVI-ALAND", title: "Country", width: 3, col: 2, visible: true },
      { index: 1, position: 1, name: "KNVI-TAXKD", title: "Tax classification", width: 1, col: 60, visible: true },
      { index: 2, position: 2, name: "KNVI-KIND", title: "Kind", width: 6, col: 70, visible: true },
    ],
    rows: ["AR", "CN"].map((c, i) => ({
      index: i,
      row: 10 + i,
      empty: false,
      cells: [
        { column: 0, text: c, kind: "field", input: false, hidden: false },
        { column: 1, text: "", kind: "field", input: true, hidden: false },
        { column: 2, text: "A", key: "A", valueList: "K", kind: "dropdown", input: true, hidden: false },
      ],
    })),
    totalRows: 2,
    visibleRows: 2,
    path: BILL,
  };
  const w = {
    ...win(0),
    elements: [
      { kind: "field", name: "KNVV-KTGRD", text: "", row: 30, col: 21, width: 2, input: true, hidden: false, path: BILL, etype: 130, scroll: sc, scrolledOut: true },
      { kind: "checkbox", name: "KNVV-FLAG", text: "", row: 8, col: 100, width: 1, input: true, hidden: false, path: BILL, etype: 130, scroll: sc },
    ],
    tables: [table],
  } as unknown as DiagWindow;
  const s = { ...scr(0), windows: [w] } as DiagScreen;
  test("a dropdown cell there (chosen with no wheel) is refused after a set the wheel brought", async () => {
    const f = fakeDriver(s);
    await f.d.act({ do: "set", id: "KNVV-KTGRD", value: "01" });
    expect(sent(f)).toContain("wheel");
    const n = sent(f).length;
    const r = await f.d.act({ do: "combo", id: "KNVI-KIND[1]", key: "B" }).then(String, (e: Error) => e.message);
    expect(r).toContain("the mouse wheel scrolled in this step");
    expect(sent(f).length).toBe(n);
  });
  test("with no wheel before, the same choice goes", async () => {
    const f = fakeDriver(s);
    const r = await f.d.act({ do: "combo", id: "KNVI-KIND[1]", key: "B" }).then(String, (e: Error) => e.message);
    expect(r).not.toContain("the mouse wheel scrolled");
    expect(sent(f)).toContain("combo");
  });
  test("a page key into a table there is refused after a focus the wheel brought: nothing sent", async () => {
    const paged = { ...s, windows: [{ ...w, tables: [{ ...table, totalRows: 10 }] }] } as DiagScreen;
    const f = fakeDriver(paged);
    await f.d.act({ do: "focus", id: "KNVV-KTGRD" });
    expect(sent(f)).toContain("wheel");
    const n = sent(f).length;
    const r = await f.d.act({ do: "scroll", id: "TCTRL_STEUERN", to: "next" }).then(String, (e: Error) => e.message);
    expect(r).toContain("the mouse wheel scrolled in this step");
    expect(sent(f).length).toBe(n);
  });
  test("a box there goes: its click comes after the wheel to the area's top", async () => {
    const f = fakeDriver(s);
    await f.d.act({ do: "set", id: "KNVV-KTGRD", value: "01" });
    await f.d.act({ do: "check", id: "KNVV-FLAG" });
    expect(sent(f).slice(-2)).toEqual(["wheel", "click"]);
  });
  test("a cell click in such a table turns the wheel to the top first", () => {
    const a = { do: "click", id: "KNVI-TAXKD[1]" };
    expect(planPlain(s, a, resolveTarget(s, a), geo).steps.map((x) => x.do)[0]).toBe("wheel");
  });
  test("the rule: a click into a moved area, or inside its rows and columns, without the reset", () => {
    const click = { steps: [{ do: "click" as const, x: 1, y: 1 }], note: "", answer: "no" as const };
    const reset = { steps: [{ do: "wheel" as const, x: 1, y: 1, notches: 9, lines: 3 }, { do: "click" as const, x: 1, y: 1 }], note: "", answer: "no" as const };
    const keys = { steps: [{ do: "vk" as const, vk: 9 }], note: "", answer: "no" as const };
    expect(movedAreaRefusal([sc], { scroll: sc, row: 30, col: 21 }, click, "X")).toContain("nothing was done");
    expect(movedAreaRefusal([sc], { scroll: sc, row: 30, col: 21 }, reset, "X")).toBeUndefined();
    expect(movedAreaRefusal([sc], { scroll: sc, row: 30, col: 21 }, keys, "X")).toBeUndefined();
    // A nested area inside it, or anything drawn in its rows: refused even after its own reset.
    expect(movedAreaRefusal([sc], { scroll: { ...sc, top: 9, left: 5 }, row: 10, col: 30 }, reset, "X")).toContain("nothing was done");
    expect(movedAreaRefusal([sc], { row: 10, col: 30 }, click, "X")).toContain("nothing was done");
    // Outside it: untouched.
    expect(movedAreaRefusal([sc], { row: 2, col: 30 }, click, "X")).toBeUndefined();
    expect(movedAreaRefusal([], { scroll: sc, row: 30, col: 21 }, click, "X")).toBeUndefined();
  });
});

describe("review fixes: where the wheel turns, and what a click needs", () => {
  test("a main screen scrolled down past the area's top: the wheel turns on a row SAP GUI's window shows", () => {
    // The window shows 12 rows of 22, from row 6: the area's top (row 4) is above it, where the wheel would hit the toolbar.
    const w = { ...win(0), size: { rows: 12, cols: 156 }, scroll: { rows: 22, cols: 148, firstRow: 6, firstCol: 0, visibleRows: 12, visibleCols: 156 }, elements: [el(0, { name: "ADDR1_DATA-CITY1", u: 14, col: 34 })] } as DiagWindow;
    const scrolled: Geometry = { at: (x, row, col, width = 1) => cellPoint(AREA, x.size, row - 6, col, width, CELLS), cells: CELLS, controls: [] };
    const s = { ...scr(0), windows: [w] } as DiagScreen;
    const a = { do: "set", id: "ADDR1_DATA-CITY1", value: "X" };
    const p = planPlain(s, a, resolveTarget(s, a), scrolled);
    const wheel = p.steps.find((x) => x.do === "wheel") as { y: number } | undefined;
    expect(wheel).toBeDefined();
    expect(wheel?.y).toBeGreaterThanOrEqual(AREA[1]);
    expect(wheel?.y).toBe(cellPoint(AREA, w.size, 0, 0, 1, CELLS)[1]);
    // Scrolled past the area's bottom: no row of it is on show, no wheel there.
    const past = { ...w, scroll: { ...w.scroll, firstRow: 16 } } as DiagWindow;
    expect(scrollerPlace(past, past.elements[0] as DiagElement, scrolled)).toBeUndefined();
  });

  test("a dropdown at a row the wheel brings unsure is not chosen", () => {
    const w = { ...win(0), elements: [...win(0).elements, el(0, { kind: "dropdown", name: "X-END-DD", key: "", valueList: "E", u: 36, col: 70, width: 6 })] } as DiagWindow;
    expect(() => planCombo({ ...scr(0), windows: [w] } as DiagScreen, { do: "combo", id: "X-END-DD", key: "A" }, geo)).toThrow("scrolled out of view");
  });

  test("a set at an unsure row with a table's button cell a row off over its columns: refused", () => {
    const t = {
      name: "TC_END",
      program: "SAPLSZA1",
      title: "",
      row: 34,
      col: 1,
      width: 60,
      height: 2,
      scroll: area(0),
      columns: [{ index: 0, position: 0, name: "X-BTN", title: "", width: 4, col: 24, visible: true }],
      rows: [{ index: 0, row: 35, empty: false, cells: [{ column: 0, text: "B", kind: "button", input: false, hidden: false }] }],
      totalRows: 1,
      visibleRows: 1,
      path: PATH,
    };
    const w = { ...win(0), tables: [t] } as unknown as DiagWindow;
    const s = { ...scr(0), windows: [w] } as DiagScreen;
    const a = { do: "set", id: "ADDR1_DATA-EXTENSION2", value: "1" };
    expect(() => planPlain(s, a, resolveTarget(s, a), geo)).toThrow("nothing was done");
  });

  test("an element that takes no input, scrolled out at an unsure row: scroll screen still turns the wheel (no loop)", () => {
    const more = el(0, { kind: "button", name: "", text: "More", fcode: "MORE", u: 36, col: 70, width: 4, input: false });
    const w = { ...win(0), elements: [...win(0).elements.filter((e) => e.name !== "ADDR1_DATA-LAST_FLAG"), more] } as DiagWindow;
    const s = { ...scr(0), windows: [w] } as DiagScreen;
    const a = { do: "click", id: "More" };
    expect(() => planPlain(s, a, resolveTarget(s, a), geo)).toThrow('"id":"screen"');
    expect(planScreenScroll(w, "next", geo).steps.map((x) => x.do)).toEqual(["wheel"]);
  });

  test("a table cell at a row the wheel brings unsure is not clicked after the wheel", () => {
    const sc = { top: 7, bottom: 19, left: 0, right: 148, by: 0, rows: 26 };
    const t = {
      name: "TC_LOW",
      program: "SAPMF02D",
      title: "",
      row: 30,
      col: 1,
      width: 40,
      height: 3,
      scroll: sc,
      columns: [{ index: 0, position: 0, name: "X-FLAG", title: "Flag", width: 1, col: 10, visible: true }],
      // Row 32 needs five notches (15 rows); the content scrolls 14 at most: within two rows of the end.
      rows: [31, 32].map((r, i) => ({ index: i, row: r, empty: false, cells: [{ column: 0, text: "", kind: "checkbox", input: true, hidden: false }] })),
      totalRows: 2,
      visibleRows: 2,
      path: ["SUBTAB", "X:SAPMF02D:7350"],
    };
    const w = { ...win(0), elements: [], tables: [t] } as unknown as DiagWindow;
    const s = { ...scr(0), windows: [w] } as DiagScreen;
    const a = { do: "click", id: "X-FLAG[1]" };
    let p: { steps: { do: string }[] } | undefined;
    try {
      p = planPlain(s, a, resolveTarget(s, a), geo);
    } catch {
      p = undefined;
    }
    expect(p?.steps.some((x) => x.do === "wheel") && p.steps.some((x) => x.do === "click")).toBeFalsy();
  });
});

/**
 * A subscreen that scrolls on its own (XD01's address tab: the window fits, the tab page does not): the
 * decoder marks what lies outside its area "scrolled out of view". A click computed for such an element
 * lands on what SAP GUI draws there instead (MD-01, live 2026-11-25: the language field "sits under the
 * window edge, and clicks miss"). So:
 * - set, click, check, combo... on an element scrolled out of view are refused before any input, with
 *   the scroll that brings it up;
 * - scroll "screen" turns the mouse wheel over the part of that subscreen on show, and, as for a screen
 *   taller than the window, where its fields are is known again after SAP's next screen.
 */
describe("elements scrolled out of view, their scroll area not known", () => {
  const PATH = ["SUBTAB:SAPLATAB:0100", "TABSTRIP100", "SUBSC", "ADDRESS:SAPLSZA1:0300"];
  const el = (e: Partial<DiagElement> & { name: string; row: number; col: number }): DiagElement => ({ kind: "field", text: "", width: 10, input: true, hidden: false, path: PATH, etype: 130, ...e }) as DiagElement;
  const w = {
    index: 0,
    modal: false,
    title: "Create Customer: General Data",
    program: "SAPMF02D",
    dynpro: "7000",
    guiStatus: "",
    guiStatusProgram: "",
    size: { rows: 20, cols: 156 },
    scroll: { rows: 17, cols: 148, firstRow: 0, firstCol: 0, visibleRows: 20, visibleCols: 156 },
    menus: [],
    toolbar: [],
    keys: [],
    elements: [
      el({ name: "RF02D-KUNNR", row: 0, col: 16, input: false, path: ["SUBKOPF:SAPMF02D:7001"] }),
      el({ name: "ADDR1_DATA-NAME1", row: 7, col: 23 }),
      el({ name: "ADDR1_DATA-CITY1", row: 15, col: 34 }),
      el({ name: "ADDR1_DATA-COUNTRY", row: 16, col: 23, scrolledOut: true }),
      el({ kind: "dropdown", name: "ADDR1_DATA-LANGU", key: "EN", valueList: "L", row: 24, col: 23, scrolledOut: true }),
      el({ kind: "checkbox", name: "ADDR1_DATA-FLAG", row: 25, col: 23, scrolledOut: true }),
    ],
    tabstrips: [],
    tables: [],
    controls: [],
    containers: [],
  } as unknown as DiagWindow;
  const s = { mode: 0, step: 1, session: { system: "ABA", client: "800", user: "U", language: "E" }, windows: [w] } as DiagScreen;
  const AREA: [number, number, number, number] = [8, 128, 1264, 571];
  const CELLS = cellMetrics(AREA, { rows: 20, cols: 156 }, { cw: 8, ch: 27 });
  const geo: Geometry = { at: (win, row, col, width = 1) => cellPoint(AREA, win.size, row, col, width, CELLS), cells: CELLS, controls: [] };
  const plan = (a: Action) => planPlain(s, a, resolveTarget(s, a), geo);

  describe("an element of a subscreen scrolled out of view", () => {
    test("set reaches it with Tab from the field on show before it, when only fields lie between (SAP GUI scrolls to it)", () => {
      // Round 3, MD-01: the country right after the city, which is on show.
      const p = plan({ do: "set", id: "ADDR1_DATA-COUNTRY", value: "DE" });
      expect(p.steps.map((x) => x.do)).toEqual(["click", "vk", "caret", "vk", "vk", "vk", "type"]);
      expect(p.steps[1]).toMatchObject({ vk: 9, count: 1 });
      expect(p.note).toContain("reached with Tab from ADDR1_DATA-CITY1");
      const [x] = cellPoint(AREA, w.size, 15, 34, 10, CELLS);
      expect(p.steps[0]).toMatchObject({ do: "click", x });
    });
    test("with a button between, set is refused with the scroll", () => {
      const withButton = { ...w, elements: [...w.elements.slice(0, 3), el({ kind: "button", name: "", text: "More fields", fcode: "$2OC", row: 15, col: 80, width: 4, scrolledOut: false }), ...w.elements.slice(3)] } as unknown as DiagWindow;
      const s2 = { ...s, windows: [withButton] } as DiagScreen;
      const a = { do: "set", id: "ADDR1_DATA-COUNTRY", value: "DE" };
      expect(() => planPlain(s2, a, resolveTarget(s2, a), geo)).toThrow('ADDR1_DATA-COUNTRY is in a part of the screen that SAP GUI has scrolled out of view, where a click lands elsewhere: nothing was done. Scroll it down ({"do":"scroll","id":"screen","to":"next"}), send Enter, then act on it.');
    });
    test("click and check are refused with the scroll that brings it up", () => {
      expect(() => plan({ do: "click", id: "ADDR1_DATA-COUNTRY" })).toThrow("scrolled out of view");
      expect(() => plan({ do: "check", id: "ADDR1_DATA-FLAG" })).toThrow("scrolled out of view");
    });
    test("a dropdown too", () => {
      expect(() => planCombo(s, { do: "combo", id: "ADDR1_DATA-LANGU", key: "DE" }, geo)).toThrow("scrolled out of view");
    });
    test("an element on show is typed into as before", () => {
      expect(plan({ do: "set", id: "ADDR1_DATA-CITY1", value: "Heidelberg" }).steps.map((x) => x.do)).toEqual(["set"]);
    });
  });

  describe("scroll screen on a window that fits, with a subscreen that scrolls", () => {
    test("the wheel turns over the part of the subscreen on show", () => {
      const p = planScreenScroll(w, "next", geo);
      expect(p.steps).toHaveLength(1);
      const [x, y] = cellPoint(AREA, w.size, 15, 34, 10, CELLS);
      expect(p.steps[0]).toMatchObject({ do: "wheel", x, y });
      expect((p.steps[0] as { notches: number }).notches).toBeLessThan(0);
      expect(p.note).toContain("send Enter");
      expect((planScreenScroll(w, "prev", geo).steps[0] as { notches: number }).notches).toBeGreaterThan(0);
    });
    test("a window with nothing scrolled out still does not scroll", () => {
      const fits = { ...w, elements: w.elements.filter((e) => !e.scrolledOut) } as DiagWindow;
      expect(() => planScreenScroll(fits, "next", geo)).toThrow("does not scroll");
    });
  });

  describe("the field that has the cursor, in a part scrolled out of view", () => {
    // Round 2, MD-01: after "Fill out all required entry fields" SAP puts the cursor on the country and SAP GUI scrolls
    // the address tab to it, while SAP's own scroll position (what the view lays out by) says it is out of view.
    test("is typed into where the cursor is, with no click, when nothing was input since SAP's screen", async () => {
      const { fakeDriver, sent } = await import("./fake-driver.js");
      const withFocus = { ...s, windows: [{ ...w, focus: { row: 16, col: 23, name: "ADDR1_DATA-COUNTRY" } }] } as DiagScreen;
      const f = fakeDriver(withFocus);
      expect(await f.d.act({ do: "set", id: "ADDR1_DATA-COUNTRY", value: "DE" })).toContain('set ADDR1_DATA-COUNTRY = "DE"');
      expect(sent(f)).toEqual(["caret", "vk", "vk", "vk", "type"]);
      // After an input the cursor may have moved: reached with Tab from the city instead.
      expect(await f.d.act({ do: "set", id: "ADDR1_DATA-COUNTRY", value: "DE" })).toContain('set ADDR1_DATA-COUNTRY = "DE"');
      expect(sent(f).slice(5)).toEqual(["click", "vk", "caret", "vk", "vk", "vk", "type"]);
    });
  });
});
