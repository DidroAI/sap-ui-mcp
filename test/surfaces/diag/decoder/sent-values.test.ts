/**
 * The same screen sent again with only what changed (SAP's answer to a warning in FB50, 2026-11-25): the
 * fields come without their text (its length 0), closed for input, and SAP GUI keeps showing what they
 * held, the values the user typed and sent included. The reader showed them as empty read-only fields, and
 * the agent typed the header again into fields SAP had closed. Now a field sent without its text keeps the
 * text it had, and the values SAP GUI sends with a request are what the fields hold. The cells of a table control
 * SAP GUI sends with its request are read too (the last part of this file).
 */
import { describe, expect, spyOn, test } from "bun:test";
import { Budget } from "../../../../src/surfaces/diag/decoder/budget.js";
import { DiagDecoder } from "../../../../src/surfaces/diag/decoder/decoder.js";
import type { DiagScreen } from "../../../../src/surfaces/diag/decoder/screen.js";
import { areaLevel, areaName, elem, elementList, END, idItem, message, RESET, screenHead, sessionInfo, tableControl, tabList, tabstripHeader, windowStart } from "./build.js";

const first = message([
  ...screenHead({ tcode: "FB50", program: "SAPMF05A", dynpro: "1001", title: "Enter G/L Account Document" }),
  RESET,
  areaLevel(3, 1, 0, 80, 8),
  areaLevel(8, 0, 0, 66, 11),
  areaName("TABSTRIP_HEAD", "SAPMF05A", "1001"),
  tabstripHeader("TABSTRIP_HEAD", "TAB1", 2),
  tabList(elem.tab(0, "Basic Data", "TAB1", true), elem.tab(1, "Details", "TAB2")),
  RESET,
  areaLevel(3, 1, 0, 80, 8),
  elementList(elem.label(2, 1, "Document Date"), elem.field(2, 17, "", { width: 10 }), elem.name(2, 17, "ACGL_HEAD-BLDAT"), elem.label(5, 1, "Doc.Header Text"), elem.field(5, 17, "", { width: 25 }), elem.name(5, 17, "ACGL_HEAD-BKTXT"), elem.field(6, 17, "1000", { width: 4, output: true }), elem.name(6, 17, "ACGL_HEAD-BUKRS")),
  END,
]);

/** SAP GUI's request: the values typed, in the same areas. */
const typed = message([RESET, areaLevel(3, 1, 0, 80, 8), elementList(elem.field(2, 17, "25.11.2026", { width: 10 }), elem.field(5, 17, "BTP2SZP1", { width: 25 }))], { info: 0 });

/** The update: fields closed and sent without their text, one field with a new text, and a warning. */
const update = (bukrs?: string) =>
  message([
    windowStart({ rows: 20, cols: 100, update: true }),
    RESET,
    areaLevel(8, 0, 0, 66, 11),
    areaName("TABSTRIP_HEAD", "SAPMF05A", "1001"),
    tabstripHeader("TABSTRIP_HEAD", "TAB1", 2),
    RESET,
    areaLevel(3, 1, 0, 80, 8),
    elementList(elem.unsent(2, 1, 13, { label: true }), elem.unsent(2, 17, 10, { readOnly: true }), elem.name(2, 17, "ACGL_HEAD-BLDAT"), elem.unsent(5, 1, 15, { label: true }), elem.unsent(5, 17, 25, { readOnly: true }), elem.name(5, 17, "ACGL_HEAD-BKTXT"), bukrs === undefined ? elem.unsent(6, 17, 4, { readOnly: true }) : elem.field(6, 17, bukrs, { width: 4, output: true }), elem.name(6, 17, "ACGL_HEAD-BUKRS")),
    sessionInfo(0x0b, "W: G/L account 476000 is relevant to tax; check code"),
    END,
  ]);

function run(frames: [0 | 1, Buffer][]): DiagScreen[] {
  const d = new DiagDecoder();
  const out: DiagScreen[] = [];
  d.onScreen = (s) => out.push(s);
  for (const [dir, f] of frames) d.push(dir, f);
  return out;
}
const field = (s: DiagScreen | undefined, name: string) => s?.windows[0]?.elements.find((e) => e.name === name);

describe("fields SAP sends again without their text", () => {
  test("keep what they held, the values SAP GUI sent included, and are closed as SAP says", () => {
    const screens = run([[1, first], [0, typed], [1, update()]]);
    const s = screens[screens.length - 1];
    expect(s?.message?.text).toContain("relevant to tax");
    expect(field(s, "ACGL_HEAD-BLDAT")).toMatchObject({ text: "25.11.2026", input: false });
    expect(field(s, "ACGL_HEAD-BKTXT")).toMatchObject({ text: "BTP2SZP1", input: false });
    expect(field(s, "ACGL_HEAD-BUKRS")).toMatchObject({ text: "1000", input: false });
    expect(s?.windows[0]?.elements.find((e) => e.kind === "label" && e.row === 3)?.text).toBe("Document Date");
  });
  test("a tabstrip sent again without its tabs keeps them", () => {
    const screens = run([[1, first], [0, typed], [1, update()]]);
    const strips = screens[screens.length - 1]?.windows[0]?.tabstrips ?? [];
    expect(strips.map((t) => [t.name, t.tabs.map((x) => `${x.text}${x.active ? "*" : ""}`)])).toEqual([["TABSTRIP_HEAD", ["Basic Data*", "Details"]]]);
  });
  test("a text SAP does send replaces the one held", () => {
    const screens = run([[1, first], [0, typed], [1, update("2000")]]);
    expect(field(screens[screens.length - 1], "ACGL_HEAD-BUKRS")?.text).toBe("2000");
  });
  test("a screen sent whole takes the texts as sent: empty is empty", () => {
    const screens = run([[1, first], [0, typed], [1, first]]);
    expect(field(screens[screens.length - 1], "ACGL_HEAD-BLDAT")).toMatchObject({ text: "", input: true });
  });
});

describe("a popup sent again as an update after SAP GUI's own call", () => {
  // XD01's initial popup (2026-11-25): typing into a field with type-ahead makes SAP GUI call the server, which
  // answers with the main window and the popup as updates that carry nothing: the popup's fields stay.
  const withPopup = message([
    ...screenHead({ tcode: "XD01", program: "SAPMF02D", dynpro: "0100", title: "Customer Create: Initial Screen" }),
    windowStart({ index: 1, row: 1, col: 1, rows: 19, cols: 68 }),
    sessionInfo(0x0d, "SAPMF02D".padEnd(40)),
    sessionInfo(0x0e, "7100"),
    RESET,
    elementList(elem.label(6, 1, "Sales Organization"), elem.field(6, 24, "", { width: 4 }), elem.name(6, 24, "RF02D-VKORG")),
    END,
  ]);
  const bothUpdated = message([windowStart({ rows: 20, cols: 100, update: true }), windowStart({ index: 1, row: 1, col: 1, rows: 19, cols: 68, update: true }), sessionInfo(0x0d, "SAPMF02D".padEnd(40)), sessionInfo(0x0e, "7100"), END]);
  test("keeps its fields", () => {
    const screens = run([[1, withPopup], [1, bothUpdated]]);
    const s = screens[screens.length - 1];
    expect(s?.windows.length).toBe(2);
    expect(s?.windows[1]?.elements.some((e) => e.name === "RF02D-VKORG")).toBe(true);
  });
  test("a popup sent whole replaces what it had", () => {
    const fresh = message([windowStart({ rows: 20, cols: 100, update: true }), windowStart({ index: 1, row: 1, col: 1, rows: 19, cols: 68 }), sessionInfo(0x0d, "SAPMF02D".padEnd(40)), sessionInfo(0x0e, "7100"), END]);
    const screens = run([[1, withPopup], [1, fresh]]);
    expect(screens[screens.length - 1]?.windows[1]?.elements ?? []).toEqual([]);
  });
});

/**
 * SAP GUI sends the cells of a table control typed into with its request (item 09/09: per cell its line on
 * show, its column, both 1-based, and its text). In FB50 the D/C cell went out blank right after a
 * choice in it: the choice had not reached the cell. Synthetic requests (./build.ts). The decoder reads these
 * cells: the table holds what SAP GUI sent, and the driver can tell "SAP GUI did not have it" from "SAP
 * did not take it".
 */
describe("table cells in SAP GUI's request", () => {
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
