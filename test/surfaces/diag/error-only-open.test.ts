/**
 * After an error SAP keeps every field closed but the one to correct, and puts the cursor there (XD01's taxes, MD-01,
 * 2026-12-06: "Check tax classification; maintenance is incomplete", only one row's classification open). In a
 * subscreen that scrolls on its own, the set's mouse wheel then scrolled the table the cursor was in, which sent the
 * screen to SAP: the value was lost every time. The only open field is typed into where the cursor is: no click, no
 * wheel. Synthetic screens only.
 */
import { describe, expect, test } from "bun:test";
import type { DiagElement, DiagScreen, DiagTable, DiagWindow } from "../../../src/surfaces/diag/decoder/index.js";
import { AREA, fakeDriver, screen, sent, win } from "./fake-driver.js";

const BILL = ["SUBTAB", "BILLING:ZPROG:7350"];
const sc = { top: 7, bottom: 19, left: 0, right: 148, by: 0, rows: 26 };
const field = (e: Partial<DiagElement> & { name: string; row: number; col: number }): DiagElement => ({ kind: "field", text: "", width: 2, input: false, hidden: false, path: BILL, etype: 130, scroll: sc, ...e }) as DiagElement;
function taxes(open: number[], over: Partial<DiagWindow> = {}): DiagWindow {
  const table = {
    name: "TC_TAX",
    program: "ZPROG",
    title: "",
    row: 20,
    col: 1,
    width: 80,
    height: 8,
    scroll: sc,
    path: BILL,
    columns: [
      { index: 0, position: 0, name: "ZTAX-LAND", title: "Country", width: 3, col: 2, visible: true },
      { index: 1, position: 1, name: "ZTAX-CLASS", title: "Class", width: 1, col: 60, visible: true },
    ],
    rows: ["AA", "BB", "CC"].map((c, i) => ({ index: i, row: 21 + i, empty: false, cells: [{ column: 0, text: c, kind: "field", input: false, hidden: false }, { column: 1, text: "", kind: "field", input: open.includes(i), hidden: false }] })),
    totalRows: 3,
    visibleRows: 3,
  } as unknown as DiagTable;
  return win({ program: "ZPROG", dynpro: "7000", elements: [field({ name: "ZHEAD-GROUP", row: 17, col: 21, text: "01" })], tables: [table], ...over });
}
const withError = (w: DiagWindow, type = "E"): DiagScreen => ({ ...screen([w]), message: { type, text: "Check the classification", id: "ZZ", number: "001" } }) as DiagScreen;

describe("the only field open after an error is typed where the cursor is", () => {
  test("no click and no wheel: the value is typed at the cursor", async () => {
    const f = fakeDriver(withError(taxes([0])));
    const out = await f.d.act({ do: "set", id: "ZTAX-CLASS[0]", value: "1" });
    expect(String(out)).toContain('set ZTAX-CLASS[0] = "1"');
    expect(sent(f)).not.toContain("wheel");
    expect(sent(f)).not.toContain("set");
    expect(sent(f)).not.toContain("click");
    expect(sent(f)).toContain("type");
    // The caret is checked before anything is typed: a text field of the screen area has the focus, not the command field.
    expect(sent(f)[0]).toBe("caret");
    const caret = f.log.find((x) => x.op === "act" && (x.action as { do: string }).do === "caret")?.action as { below?: number };
    expect(caret.below).toBe(AREA[1]);
  });
  for (const [what, s] of [
    ["no error on the status bar", screen([taxes([0])])],
    ["a warning, not an error", withError(taxes([0]), "W")],
    ["another cell of the table open", withError(taxes([0, 1]))],
    ["another field of the window open", withError(taxes([0], { elements: [field({ name: "ZHEAD-GROUP", row: 17, col: 21, input: true })] }))],
  ] as const)
    test(`${what}: clicked as before (the wheel brings it)`, async () => {
      const f = fakeDriver(s);
      await f.d.act({ do: "set", id: "ZTAX-CLASS[0]", value: "1" });
      expect(sent(f)).toContain("wheel");
      expect(sent(f)).toContain("set");
    });
  test("a closed cell is still refused as read-only", async () => {
    const f = fakeDriver(withError(taxes([0])));
    const r = await f.d.act({ do: "set", id: "ZTAX-CLASS[1]", value: "1" }).then(String, (e: Error) => e.message);
    expect(r).toContain("read-only");
    expect(sent(f)).toEqual([]);
  });
  test("after an input in this step the cursor may have moved: not typed at the cursor (and no wheel into the table)", async () => {
    const f = fakeDriver(withError(taxes([0])));
    await f.d.act({ do: "focus", id: "ZTAX-CLASS[0]" });
    const n = sent(f).length;
    const r = await f.d.act({ do: "set", id: "ZTAX-CLASS[0]", value: "1" }).then(String, (e: Error) => e.message);
    expect(r).toContain("The cursor is in table TC_TAX now");
    expect(sent(f).slice(n)).not.toContain("type");
  });
});

describe("with the keyboard focus in a table of a subscreen that scrolls on its own, no wheel there", () => {
  // MD-01, 2026-12-06: a tax row typed, then the next row's set turned the wheel to bring it on show: SAP GUI scrolled
  // the table the focus was in, which sent the screen to SAP; the row "took no text" and SAP answered with the error.
  test("a second cell of the table in the same step is refused before any input; after SAP's screen it goes", async () => {
    const f = fakeDriver(screen([taxes([0, 1, 2])]));
    await f.d.act({ do: "set", id: "ZTAX-CLASS[0]", value: "1" });
    const n = sent(f).length;
    const r = await f.d.act({ do: "set", id: "ZTAX-CLASS[1]", value: "1" }).then(String, (e: Error) => e.message);
    expect(r).toContain("The cursor is in table TC_TAX now");
    expect(r).toContain('Send Enter ({"do":"key","key":0}) first');
    expect(sent(f).length).toBe(n);
  });
  test("a field of the same area after a cell: refused too (the wheel would go to the table)", async () => {
    const w = taxes([0], { elements: [field({ name: "ZHEAD-GROUP", row: 17, col: 21, input: true })] });
    const f = fakeDriver(screen([w]));
    await f.d.act({ do: "set", id: "ZTAX-CLASS[0]", value: "1" });
    const r = await f.d.act({ do: "set", id: "ZHEAD-GROUP", value: "02" }).then(String, (e: Error) => e.message);
    expect(r).toContain("The cursor is in table TC_TAX now");
  });
  test("a field of the area before any cell: the wheel as before", async () => {
    const w = taxes([0], { elements: [field({ name: "ZHEAD-GROUP", row: 17, col: 21, input: true })] });
    const f = fakeDriver(screen([w]));
    await f.d.act({ do: "set", id: "ZHEAD-GROUP", value: "02" });
    await f.d.act({ do: "set", id: "ZTAX-CLASS[0]", value: "1" });
    expect(sent(f).filter((x) => x === "set").length).toBe(2);
  });
});

describe("typed at the cursor only where the cursor is known to be", () => {
  const caretOf = (f: ReturnType<typeof fakeDriver>) => f.log.find((x) => x.op === "act" && (x.action as { do: string }).do === "caret")?.action as { below?: number; y?: number } | undefined;
  test("a main screen SAP GUI scrolled: the caret is checked below the area's top, not rows above it", async () => {
    const one = { kind: "field", text: "", width: 10, input: true, hidden: false, path: [], etype: 130, name: "A-ONE", row: 30, col: 10, scrolledOut: true } as unknown as DiagElement;
    const w = win({ elements: [one], scroll: { rows: 40, cols: 148, firstRow: 8, firstCol: 0, visibleRows: 20, visibleCols: 156 } } as Partial<DiagWindow>);
    const f = fakeDriver(withError(w));
    await f.d.act({ do: "set", id: "A-ONE", value: "1" });
    expect(sent(f)).toContain("type");
    expect(caretOf(f)?.below).toBe(AREA[1]);
  });
  test("SAP's cursor on another element: the only open field is clicked as before, not typed at the cursor", async () => {
    const w = win({ elements: [{ kind: "field", text: "", width: 10, input: true, hidden: false, path: [], etype: 130, name: "A-ONE", row: 3, col: 10 } as DiagElement, { kind: "field", text: "x", width: 10, input: false, hidden: false, path: [], etype: 131, name: "A-TWO", row: 5, col: 10 } as DiagElement], focus: { row: 5, col: 10, name: "A-TWO" } });
    const f = fakeDriver(withError(w));
    await f.d.act({ do: "set", id: "A-ONE", value: "1" });
    expect(sent(f)).toEqual(["set"]);
  });
  test("SAP's cursor on an element, the target a cell: clicked as before", async () => {
    const f = fakeDriver(withError(taxes([0], { focus: { row: 17, col: 21, name: "ZHEAD-GROUP" } })));
    await f.d.act({ do: "set", id: "ZTAX-CLASS[0]", value: "1" });
    expect(sent(f)).toContain("set");
    expect(sent(f)).not.toContain("type");
  });
  test("a grid or a text editor on the window may hold the caret: clicked as before", async () => {
    for (const control of [{ id: 1, kind: "grid", type: "SAPGUI.GridViewCtrl.1" }, { id: 2, kind: "text", type: "SAPGUI.TextEditCtrl.1" }]) {
      const f = fakeDriver(withError(taxes([0], { controls: [control] } as Partial<DiagWindow>)));
      await f.d.act({ do: "set", id: "ZTAX-CLASS[0]", value: "1" });
      expect(sent(f)).not.toContain("type");
    }
  });
  test("a cell of a table on show, not in an area that scrolls: the caret is checked on its row", async () => {
    const plain = () => {
      const w = taxes([0]);
      const { scroll: _, ...t } = w.tables[0] as DiagTable;
      return { ...w, elements: [], tables: [{ ...t, path: [], rows: t.rows.map((r) => ({ ...r, row: r.row - 12 })) }] } as DiagWindow;
    };
    const clicked = fakeDriver(screen([plain()]));
    await clicked.d.act({ do: "set", id: "ZTAX-CLASS[0]", value: "1" });
    const at = clicked.log.find((x) => x.op === "act" && (x.action as { do: string }).do === "set")?.action as { y: number };
    expect(at.y).toBeNumber();
    const f = fakeDriver(withError(plain()));
    await f.d.act({ do: "set", id: "ZTAX-CLASS[0]", value: "1" });
    expect(sent(f)).toContain("type");
    expect(caretOf(f)?.y).toBe(at.y);
  });
  test("in a subscreen that scrolls on its own, where SAP GUI shows the row is not known: no row checked", async () => {
    // The rows on show inside the window (as in the test above), so only the subscreen's own scroll leaves the row unknown.
    const w = taxes([0]);
    const t = w.tables[0] as DiagTable;
    const f = fakeDriver(withError({ ...w, tables: [{ ...t, rows: t.rows.map((r) => ({ ...r, row: r.row - 12 })) }] } as DiagWindow));
    await f.d.act({ do: "set", id: "ZTAX-CLASS[0]", value: "1" });
    expect(caretOf(f)?.y).toBeUndefined();
  });
});

describe("the screen's wheel with the cursor in such a table", () => {
  test("scroll screen after a cell was typed: refused, nothing sent; after SAP's screen it goes", async () => {
    const f = fakeDriver(screen([taxes([0, 1, 2])]));
    await f.d.act({ do: "set", id: "ZTAX-CLASS[0]", value: "1" });
    const n = sent(f).length;
    const r = await f.d.act({ do: "scroll", id: "screen", to: "next" }).then(String, (e: Error) => e.message);
    expect(r).toContain("The cursor is in table TC_TAX now");
    expect(sent(f).length).toBe(n);
    // Before any cell: the wheel as before.
    const g = fakeDriver(screen([taxes([0, 1, 2])]));
    await g.d.act({ do: "scroll", id: "screen", to: "next" });
    expect(sent(g)).toContain("wheel");
  });
});
