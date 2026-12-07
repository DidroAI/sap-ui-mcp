/**
 * SAP GUI sends the cells of a table control typed into with its request (item 09/09: per cell its line on
 * show, its column, both 1-based, and its text). In FB50 the D/C cell went out blank right after a
 * choice in it: the choice had not reached the cell. Synthetic requests (./build.ts). The decoder reads these
 * cells: the table holds what SAP GUI sent, and the driver can tell "SAP GUI did not have it" from "SAP
 * did not take it".
 */
import { describe, expect, spyOn, test } from "bun:test";
import { Budget } from "../../src/diag/budget.js";
import { DiagDecoder } from "../../src/diag/decoder.js";
import { areaLevel, areaName, END, idItem, message, RESET, screenHead, tableControl } from "./build.js";

const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff]);
/** SAP GUI's table cells in a request: line and column (1-based), 0x65, the text, NUL. */
const cells = (...c: [number, number, string][]) => idItem(0x09, 0x09, Buffer.concat(c.map(([line, col, text]) => Buffer.concat([u16(line), u16(col), Buffer.from([0x65]), Buffer.from(text, "latin1"), Buffer.from([0])]))));

const screen = () =>
  message([
    ...screenHead({ tcode: "FB50", program: "SAPMF05A", dynpro: "1001" }),
    RESET,
    areaLevel(5, 11, 1, 90, 6),
    areaName("TABLE", "SAPLFSKB", "0100"),
    ...tableControl({ program: "SAPLFSKB", name: "TABLE", title: "", columns: [{ name: "ACGL_ITEM-HKONT", title: "G/L acct", width: 10 }, { name: "ACGL_ITEM-SHKZG", title: "D/C", width: 8 }, { name: "ACGL_ITEM-WRBTR", title: "Amount", width: 16 }], rows: [{ values: ["", "", ""] }, { values: ["", "", ""] }], first: 0 }),
    END,
  ]);

describe("table cells in SAP GUI's request", () => {
  test("are the cells' text, and the decoder keeps the last request's cells", () => {
    const d = new DiagDecoder();
    d.push(1, screen());
    d.push(0, message([RESET, areaLevel(5, 11, 1, 90, 6), cells([1, 1, "476000    "], [1, 2, " "], [2, 1, "113100    "])], { info: 0 }));
    const t = d.screen()?.windows[0]?.tables[0];
    expect(t?.rows[0]?.cells[0]?.text).toBe("476000");
    expect(t?.rows[1]?.cells[0]?.text).toBe("113100");
    expect(d.sentRead(0)).toBe(true);
    expect(d.sentCells(0)).toEqual([
      { table: "TABLE", index: 0, column: 0, text: "476000" },
      { table: "TABLE", index: 0, column: 1, text: "" },
      { table: "TABLE", index: 1, column: 0, text: "113100" },
    ]);
  });
  test("cells of a table not known at the request's place are kept, with no table name", () => {
    const d = new DiagDecoder();
    d.push(1, screen());
    d.push(0, message([RESET, areaLevel(9, 40, 1, 90, 6), cells([1, 2, "1"])], { info: 0 }));
    // One table on the window: it is that one, wherever the request says.
    expect(d.sentCells(0)).toEqual([{ table: "TABLE", index: 0, column: 1, text: "1" }]);
    // Two tables, neither at the request's place: the cells are kept, of no table known.
    const two = new DiagDecoder();
    const cols = [{ name: "X-A", title: "A", width: 4 }];
    two.push(
      1,
      message([
        ...screenHead({ tcode: "ZT", program: "ZPROG", dynpro: "0100" }),
        RESET,
        areaLevel(5, 2, 1, 40, 4),
        areaName("T1", "ZPROG", "0100"),
        ...tableControl({ program: "ZPROG", name: "T1", title: "", columns: cols, rows: [{ values: [""] }], first: 0 }),
        RESET,
        areaLevel(5, 8, 1, 40, 4),
        areaName("T2", "ZPROG", "0100"),
        ...tableControl({ program: "ZPROG", name: "T2", title: "", columns: cols, rows: [{ values: [""] }], first: 0 }),
        END,
      ]),
    );
    expect(two.screen()?.windows[0]?.tables.length).toBe(2);
    two.push(0, message([RESET, areaLevel(5, 15, 1, 90, 6), cells([1, 1, "1"])], { info: 0 }));
    expect(two.sentCells(0)).toEqual([{ table: "", index: 0, column: 0, text: "1" }]);
  });
  test("a request not read whole (the budget spent) is not said read: none of its cells is said missing", () => {
    const d = new DiagDecoder();
    d.push(1, screen());
    const spy = spyOn(Budget.prototype, "take").mockImplementation(function (this: Budget) {
      this.short = true;
      return false;
    });
    try {
      d.push(0, message([RESET, areaLevel(5, 11, 1, 90, 6), cells([1, 1, "476000    "])], { info: 0 }));
    } finally {
      spy.mockRestore();
    }
    expect(d.sentRead(0)).toBe(false);
    d.push(0, message([RESET, areaLevel(5, 11, 1, 90, 6), cells([1, 1, "476000    "])], { info: 0 }));
    expect(d.sentRead(0)).toBe(true);
  });
});
