/**
 * "cols":"*" (GitHub #303): every column of a grid, a table control or a list in one read, each row once, and a cap
 * with a note that says where the answer was cut and the call that reads on. Synthetic controls in the readers'
 * formats: a Web GUI table control that draws 10 of its 30 (or 103) columns (two fixed, then a window that scrolls sideways), a
 * SAP GUI table control whose reader gives the cells of the columns off screen too, a grid, a classic list.
 */
import { describe, expect, test } from "bun:test";
import { ALL_COLUMNS, allColumns, capRows, READ_BUDGET, readCols } from "../../src/core/reads.js";
import { onlyColumns, pageOf, readRows, type RowSource, type Sideways } from "../../src/view/rows.js";

const FRAME = ["TRANSACTION ZT05  PROGRAM ZLIST  SCREEN 500", 'WINDOW wnd[0]  "Synthetic items"'];
const rowLines = (text: string) => text.split("\n").filter((l) => /^ {2}row \d+/.test(l));

/**
 * A Web GUI table control of `n` columns: 0 and 1 fixed, then `w` from `start`, as Web GUI draws only the columns in
 * view. `sideways` scrolls a page at a time toward the columns asked for, as surfaces/webgui/lists.ts columnsTowards does.
 */
function webTable(values: string[][], n = 30, w = 8, visible = 3) {
  const T = "wnd[0]/usr/tblZITEMS";
  let start = 2;
  let first = 0;
  let passes = 0;
  const titles = Array.from({ length: n }, (_, c) => `Col ${c}`);
  const drawn = () => [0, 1, ...Array.from({ length: Math.min(w, n - start) }, (_, k) => start + k)];
  const screen = () =>
    [
      ...FRAME,
      `${T}  table  rows ${values.length} (visible ${visible}${first ? `, first ${first}` : ""}); columns on screen: 0-1,${start}-${Math.min(start + w - 1, n - 1)}; columns: ${titles.join(" | ")}`,
      ...Array.from({ length: visible }, (_, r) => r)
        .filter((r) => values[first + r])
        .flatMap((r) => drawn().map((c) => `${T}/txtZ-F${c}[${c},${r}]  field  ${titles[c]} = "${values[first + r]?.[c] ?? ""}"  (read-only)`)),
    ].join("\n");
  const src: RowSource = {
    scrollTo: async (row) => {
      first = Math.max(0, Math.min(row, values.length - visible));
    },
    block: async () => ({ block: screen(), screen: screen() }),
    sideways: async (names): Promise<Sideways> => {
      passes++;
      const want = names.map(Number).filter((c) => Number.isInteger(c) && c >= 0 && c < n);
      const out = () => want.filter((c) => !drawn().includes(c));
      const hi = () => Math.max(...drawn());
      let shifted = false;
      for (const way of ["right", "left"] as const) {
        for (let i = 0; i < 12 && out().some((c) => (way === "right" ? c > hi() : c < hi())); i++) {
          const before = start;
          start = way === "right" ? Math.min(start + w, n - w) : Math.max(2, start - w);
          if (start === before) break;
          shifted = true;
          if (want.some((c) => drawn().includes(c) && c >= start)) return { moved: true, shifted, left: out().filter((c) => c < hi()).map(String), right: out().filter((c) => c > hi()).map(String) };
        }
      }
      return { moved: false, shifted, left: out().filter((c) => c < hi()).map(String), right: out().filter((c) => c > hi()).map(String) };
    },
  };
  return { src, T, screen, passes: () => passes };
}

const values = (rows: number, n = 30) => Array.from({ length: rows }, (_, r) => Array.from({ length: n }, (_, c) => `r${r}c${c}`));

describe('"cols":"*" reads every column', () => {
  test("readCols and allColumns: a lone * asks for every column; * among names does not", () => {
    expect(readCols("*")).toEqual([ALL_COLUMNS]);
    expect(readCols(' "*" ')).toEqual([ALL_COLUMNS]);
    expect(allColumns(["*"])).toBe(true);
    expect(allColumns([" * "])).toBe(true);
    expect(allColumns(["*", "VBELN"])).toBe(false);
    expect(allColumns(undefined)).toBe(false);
    expect(allColumns([])).toBe(false);
  });

  test("a Web GUI table control of 30 columns that draws 10: every column, each row once, from one read", async () => {
    const t = webTable(values(3));
    const before = t.screen();
    const r = await readRows(t.src, t.T, 0, 2, ["*"], { block: before, screen: before });
    const rows = rowLines(r);
    expect(rows.map((l) => /^ {2}row (\d+)/.exec(l)?.[1])).toEqual(["0", "1", "2"]);
    for (const [k, l] of rows.entries()) for (const c of [0, 1, 2, 9, 10, 17, 18, 25, 29]) expect([k, c, l.includes(`Col ${c}=r${k}c${c}`)]).toEqual([k, c, true]);
    // Each column once in a row, in the order of the table.
    expect((rows[0]?.match(/Col \d+=/g) ?? []).length).toBe(30);
    expect(rows[0]?.indexOf("Col 29=")).toBeGreaterThan(rows[0]?.indexOf("Col 2=") ?? Infinity);
    expect(r).not.toContain("not read");
    expect(r).not.toContain("no column");
    expect(t.passes()).toBeGreaterThan(1);
  });

  test("a Web GUI table control of 103 columns, as VA03's items: every column, in 12 passes sideways", async () => {
    const t = webTable(values(2, 103), 103);
    const before = t.screen();
    const r = await readRows(t.src, t.T, 0, 1, ["*"], { block: before, screen: before });
    const rows = rowLines(r);
    expect(rows).toHaveLength(2);
    for (const l of rows) expect((l.match(/Col \d+=/g) ?? []).length).toBe(103);
    expect(rows[1]).toContain("Col 102=r1c102");
    expect(r).not.toContain("not read");
    expect(t.passes()).toBe(12);
  });

  test("a SAP GUI table control gives the cells of the columns off screen: every one of them, no sideways pass", async () => {
    const T = "wnd[0]/usr/tblZITEMS";
    const titles = Array.from({ length: 12 }, (_, c) => `Col ${c}`);
    const block = [
      ...FRAME,
      `${T}  table  rows 2 (visible 2); off screen: columns 6-11; columns: ${titles.join(" | ")}`,
      ...[0, 1].flatMap((r) => titles.map((x, c) => `${T}/txtZ-F${c}[${c},${r}]  field  ${x} = "r${r}c${c}"  (read-only)`)),
    ].join("\n");
    const src: RowSource = { scrollTo: async () => {}, block: async () => ({ block, screen: block }) };
    const r = await readRows(src, T, 0, 1, ["*"], { block, screen: block });
    const rows = rowLines(r);
    expect(rows).toHaveLength(2);
    for (const c of [0, 5, 6, 11]) expect(rows[1]).toContain(`Col ${c}=r1c${c}`);
    expect(r).not.toContain("no column");
  });

  test("a grid: every column, without a word of a column named *", async () => {
    const G = "wnd[0]/usr/cntlG/shellcont/shell";
    const block = [...FRAME, `${G}  grid  2 rows; columns: A=Doc | B=Type | C=Net`, "  row 0: 1000 | OR | 5.00", "  row 1: 1001 | RE | 6.00"].join("\n");
    const src: RowSource = { scrollTo: async () => {}, block: async () => ({ block, screen: block }) };
    const r = await readRows(src, G, 0, 1, ["*"]);
    expect(rowLines(r)).toEqual(["  row 0: 1000 | OR | 5.00", "  row 1: 1001 | RE | 6.00"]);
    expect(r).not.toContain("no column");
    // onlyColumns leaves a page as it is for *.
    const p = pageOf(block);
    expect(onlyColumns(p, ["*"])).toEqual(p);
  });

  test("a classic list: its lines as read, without a word of a column named *", async () => {
    const block = [...FRAME, "wnd[0]/usr  list  2 rows (visible 2, below 1 title rows; scroll for the others)", "wnd[0]/usr/lbl[1,0]  label  Type", "wnd[0]/usr/lbl[1,1]  label  AA", "wnd[0]/usr/lbl[1,2]  label  BB"].join("\n");
    const src: RowSource = { scrollTo: async () => {}, block: async () => ({ block, screen: block }) };
    const r = await readRows(src, "wnd[0]/usr", 0, 1, ["*"]);
    expect(rowLines(r)).toHaveLength(2);
    expect(r).not.toContain("no column");
  });
});

describe("the cap of a read of every column", () => {
  const big = (rows: number, width: number) =>
    ["wnd[0]/usr/cntlG/shell  grid  500 rows; columns: A=Doc | B=Text", ...Array.from({ length: rows }, (_, r) => `  row ${r}: ${String(r).padStart(4, "0")} | ${"x".repeat(width)}`), `  (rows 0 to ${rows - 1} of 500; the control is now scrolled there.)`].join("\n");

  test("an answer within the budget is left as it is", () => {
    const t = big(10, 20);
    expect(capRows(t, "cntlG/shell")).toBe(t);
  });

  test("past the budget: whole rows from the first, then a note with the row it stopped at and the call that reads on", () => {
    const t = big(200, 400);
    const r = capRows(t, "cntlG/shell");
    expect(r.length).toBeLessThanOrEqual(READ_BUDGET);
    const rows = rowLines(r);
    const last = rows.length - 1;
    expect(rows.map((l) => Number(/^ {2}row (\d+)/.exec(l)?.[1]))).toEqual(Array.from({ length: rows.length }, (_, i) => i));
    for (const l of rows) expect(l).toEndWith("x".repeat(400));
    expect(r).toContain(`cut after row ${last}`);
    expect(r).toContain(`sap_look {"id":"cntlG/shell","rows":"${last + 1}-199","cols":"*"}`);
    // The head stays first.
    expect(r.split("\n")[0]).toStartWith("wnd[0]/usr/cntlG/shell  grid");
  });
});
