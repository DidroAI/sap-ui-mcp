/**
 * SAP-248: an ALV grid on SAP GUI says its state, as on Web GUI: on its line the columns selected (by the agent or by
 * a person), sorted, totalled and filtered, and on its rows the ones selected and the total rows.
 *
 * Before, the SAP GUI grid's line named its columns only and a total row read as a plain row: REP-07 (totals of a
 * VA05 list) failed twice on S/4 over the checks since 0.8.0 with its totals added up by hand, and the answer of a
 * column selection was the only place that said which columns were selected (a person's were not said at all). The
 * host asks SAP GUI for each (ps/host-lib.ps1 Grid-State) and gives what it says as it says it; the view words what
 * it knows (sorted ascending or descending, totalled, filtered) and leaves out what it does not. Synthetic screens.
 */
import { describe, expect, test } from "bun:test";
import { compact } from "../../../src/view/compact.js";
import { Masker } from "../../../src/mask/mask.js";
import { rowTitles } from "../../../src/view/row-titles.js";
import { Views } from "../../../src/view/views.js";
import type { Control, Screen } from "../../../src/surfaces/sapgui/facts.js";
import { forAgent, fullView } from "../../../src/surfaces/sapgui/format.js";
import { parseGrid } from "../../../src/view/grid.js";

const GRID = "wnd[0]/usr/cntlGRID1/shellcont/shell";
type Grid = NonNullable<Control["grid"]>;

const COLS = ["AUDAT", "KUNNR", "VBELN", "KWMENG", "VBAP_NETWR"];
const TITLES = ["Doc. Date", "Sold-To Party", "Sales Document", "Order Quantity", "Net Value"];
const ROWS = [
  ["11/06/2018", "C-01", "701", "9", "1,440.00"],
  ["12/06/2018", "C-01", "702", "7", "3,080.00"],
  ["13/06/2018", "C-02", "703", "1", "160.00"],
  ["", "", "", "17", "4,680.00"],
];

const screen = (g: Partial<Grid>): Screen => ({
  transaction: "VA05",
  program: "SAPMV75A",
  screen: "0500",
  language: "EN",
  activeWindow: "wnd[0]",
  windows: [
    {
      id: "wnd[0]",
      title: "List of Sales Orders",
      controls: [
        { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "List of Sales Orders" },
        { id: "wnd[0]/usr", type: "GuiUserArea", name: "usr" },
        { id: GRID, type: "GuiShell", name: "shell", sub: "GridView", grid: { cols: COLS, titles: TITLES, rowCount: ROWS.length, rows: ROWS, ...g } },
      ],
    },
  ],
});

const lineOf = (view: string) => view.split("\n").find((l) => l.startsWith(`${GRID}  grid  `)) ?? "";
const rowOf = (view: string, n: number) => view.split("\n").find((l) => new RegExp(`^ {2}row ${n}[ :]`).test(l)) ?? "";

describe("SAP-248: a SAP GUI grid's line says its state", () => {
  test("the columns selected, sorted, totalled and filtered, in the Web GUI reader's words and the grid's column order", () => {
    const view = fullView(
      screen({
        selCols: ["KWMENG", "VBAP_NETWR"],
        marks: { VBAP_NETWR: { sort: "None", total: "Total" }, AUDAT: { sort: "Ascending", total: "None" }, KUNNR: { filtered: true, sort: "Descending" } },
      }),
    );
    expect(lineOf(view)).toBe(
      `${GRID}  grid  4 rows; selected columns: KWMENG, VBAP_NETWR; AUDAT sorted ascending, KUNNR sorted descending and filtered, VBAP_NETWR totalled; columns: AUDAT=Doc. Date | KUNNR=Sold-To Party | VBELN=Sales Document | KWMENG=Order Quantity | VBAP_NETWR=Net Value`,
    );
  });

  test("what SAP GUI says that the view does not know says nothing (None, a number, an empty answer)", () => {
    const view = fullView(screen({ selCols: [], marks: { AUDAT: { sort: "None", total: "None" }, KUNNR: { sort: "2" }, VBELN: { total: "" } } }));
    expect(lineOf(view)).toBe(`${GRID}  grid  4 rows; columns: AUDAT=Doc. Date | KUNNR=Sold-To Party | VBELN=Sales Document | KWMENG=Order Quantity | VBAP_NETWR=Net Value`);
  });

  test("a subtotal is said as one", () => {
    expect(lineOf(fullView(screen({ marks: { VBAP_NETWR: { total: "Subtotal" } } })))).toContain("; VBAP_NETWR subtotalled; columns: ");
  });
});

describe("SAP-248: a SAP GUI grid's rows say which are selected and which are totals", () => {
  test("the row whose total level is not the rows' own is a total row; a selected row is marked", () => {
    const view = fullView(screen({ selRows: "1", marks: { VBAP_NETWR: { total: "Total" } }, levels: [0, 0, 0, 1] }));
    expect(rowOf(view, 3)).toBe("  row 3 (total):  |  |  | 17 | 4,680.00");
    expect(rowOf(view, 1)).toStartWith("  row 1 (selected): 12/06/2018 | C-01");
    expect(rowOf(view, 0)).toStartWith("  row 0: 11/06/2018");
  });

  test("ranges of selected rows, numbered in the whole grid", () => {
    const view = fullView(screen({ selRows: "0,2-3" }));
    expect([0, 1, 2, 3].map((n) => rowOf(view, n).includes("(selected)"))).toEqual([true, false, true, true]);
  });

  test("no total row is marked where no column is totalled, or where no level is the rows' own", () => {
    expect(fullView(screen({ levels: [0, 0, 0, 1] }))).not.toContain("(total)");
    expect(fullView(screen({ marks: { VBAP_NETWR: { total: "Total" } }, levels: [0, 1, 0, 1] }))).not.toContain("(total)");
    // Every row at one level: SAP GUI's levels say nothing here.
    expect(fullView(screen({ marks: { VBAP_NETWR: { total: "Total" } }, levels: [1, 1, 1, 1] }))).not.toContain("(total)");
  });

  test("a grid read from row 40 on numbers its rows, the selected ones and its levels from there", () => {
    const view = fullView(screen({ first: 40, rowCount: 44, selRows: "41", marks: { VBAP_NETWR: { total: "Total" } }, levels: [0, 0, 0, 2] }));
    expect(rowOf(view, 41)).toContain("(selected)");
    expect(rowOf(view, 43)).toStartWith("  row 43 (total): ");
  });
});

describe("SAP-248: what reads a grid's line and rows takes the state", () => {
  test("the compact view keeps the state and the titles line under the grid's line", () => {
    const view = rowTitles(compact(fullView(forAgent(screen({ selCols: ["KWMENG"], marks: { VBAP_NETWR: { total: "Total" } }, levels: [0, 0, 0, 1], selRows: "0" }))), { maxChars: 0 }));
    const lines = view.split("\n");
    const at = lines.findIndex((l) => l.startsWith("cntlGRID1/shell  grid  "));
    expect(lines[at]).toContain("; selected columns: KWMENG; VBAP_NETWR totalled; columns: ");
    expect(lines[at + 1]).toBe("  (each row: Doc. Date | Sold-To Party | Sales Document | Order Quantity | Net Value)");
    expect(lines[at + 2]).toStartWith("  row 0 (selected): ");
    expect(view).toContain("  row 3 (total): ");
  });

  test("a diff of the grid's rows with columns selected: a masked column's changed cells stay masked (review of #354)", () => {
    // The diff keeps the grid's line with "columns as before" in place of its columns, the selection in front: the
    // masker took "selected columns: " for the column list and sent the changed amount unmasked.
    for (const selCols of [[], ["KUNNR"], ["KWMENG", "VBAP_NETWR"]]) {
      const k = new Masker(["vbap_netwr"]);
      const v = new Views();
      const at = (rows: string[][]) => compact(fullView(forAgent(screen({ selCols, rows }))));
      expect(k.text(v.present("s", at(ROWS)))).not.toContain("3,080.00");
      const out = k.text(v.present("s", at(ROWS.map((r, i) => (i === 1 ? [...r.slice(0, 4), "999,999.99"] : r)))));
      expect(out).toContain("columns as before");
      expect(out).toContain("~   row 1: ");
      expect(out).not.toContain("999,999.99");
    }
  });

  test("the SDK's grid reads its columns past the selected ones", () => {
    const text = compact(fullView(screen({ selCols: ["KWMENG", "VBAP_NETWR"] })), { maxChars: 0 });
    const g = parseGrid(text, "cntlGRID1/shell");
    expect(g.found && g.columns).toEqual(COLS);
  });
});
