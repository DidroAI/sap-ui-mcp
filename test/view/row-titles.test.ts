/**
 * A grid's titles under its line, in the rows' shape (core/row-titles.ts).
 *
 * The screens are synthetic, in the shape of the benchmark's VA05 list (REP-01 on S/4): the customer's reference
 * is the first column and holds numbers that look like document numbers; the order is the fourth cell.
 */
import { describe, expect, test } from "bun:test";
import { ROW_TITLES_MIN, rowTitles } from "../../src/core/row-titles.js";

const COLS = "BSTKD=Customer Reference | AUDAT=Doc. Date | AUART=Sales Doc. Type | VBELN=Sales Document | POSNR=SD Item | VBAP_NETWR=Net Value (Item) | WAERK=Currency";
const TITLES = "Customer Reference | Doc. Date | Sales Doc. Type | Sales Document | SD Item | Net Value (Item) | Currency";
const HEAD = `cntlGRID1/shell  grid  3 rows; rows can be selected; columns: ${COLS}`;
const ROWS = ["  row 0: 9900000001 | 11/06/2018 | ZZ | 701 | 10 | 1,440.00 | USD", "  row 1: 9900000002 | 11/06/2018 | ZZ | 702 | 10 | 3,080.00 | USD", "  row 2: 9900000003 | 10/23/2018 | ZZ | 703 | 10 | 2,760.00 | USD"];
const NOTE = `  (each row: ${TITLES})`;
const screen = (...grid: string[]) => ["TRANSACTION ZT05  PROGRAM ZLIST  SCREEN 500  SYSTEM XYZ (100)", 'WINDOW wnd[0]  "Synthetic List (3 Entries)"', "okcd  command-field", ...grid, "mbar  menubar  List {menu[0]}, Edit {menu[1]}"].join("\n");

describe("a grid's titles stand under its line, one per cell of a row", () => {
  test("the line comes between the grid's line and its first row, the titles in the columns' order", () => {
    expect(rowTitles(screen(HEAD, ...ROWS)).split("\n")).toEqual(screen(HEAD, NOTE, ...ROWS).split("\n"));
  });
  test("every other line of the answer is as it was", () => {
    const answer = `Ran 2 actions.\n1. set ctxtZKUNNR-LOW\n2. key F8\n\nThis is the whole screen.\n${screen(HEAD, ...ROWS)}`;
    expect(rowTitles(answer).split("\n").filter((l) => l !== NOTE)).toEqual(answer.split("\n"));
  });
  test("said once: an answer that has the line gets no second one", () => {
    const once = rowTitles(screen(HEAD, ...ROWS));
    expect(rowTitles(once)).toBe(once);
  });
  test("a column with no title is named by its id", () => {
    const out = rowTitles(["g  grid  1 rows; columns: SELTEXT=Column Name | DO_SUM= | A=Alpha | B=Beta", "  row 0: Net Value |  | x | y"].join("\n"));
    expect(out.split("\n")[1]).toBe("  (each row: Column Name | DO_SUM | Alpha | Beta)");
  });
  test("two columns with one title keep their ids, as the grid's line has them: the title alone would not tell them apart", () => {
    // ME2N's list: the order quantity and the quantity in the stock unit are both "Quantity".
    const head = "cntlGRID1/shell  grid  1 rows; columns: EBELP=Item | MENGE=Quantity | MEINS=OUn | LAGMG=Quantity | LMEIN=SKU | NETPR=Net price";
    const out = rowTitles(`${head}\n  row 0: 10 | 100 | BOX | 1.200 | PC | 3,50`);
    expect(out.split("\n")[1]).toBe("  (each row: Item | MENGE=Quantity | OUn | LAGMG=Quantity | SKU | Net price)");
  });
  test("each grid of an answer gets its own line", () => {
    const two = [HEAD, ...ROWS, "cntlG2/shell  grid  1 rows; columns: A=Alpha | B=Beta | C=Gamma | D=Delta", "  row 0: 1 | 2 | 3 | 4"].join("\n");
    const out = rowTitles(two).split("\n");
    expect(out[1]).toBe(NOTE);
    expect(out[6]).toBe("  (each row: Alpha | Beta | Gamma | Delta)");
    expect(out).toHaveLength(8);
  });
});

describe("what the grid's line says after its columns is no column", () => {
  const row = "  row 0: 9900000001 | 11/06/2018 | ZZ | 701 | 10 | 1,440.00 | USD";
  for (const [what, tail] of [
    ["columns empty in the rows shown", "; empty in these rows: UMSKZ=SG | AUFNR=Order"],
    ["columns left out of a wide grid", '; 2 more columns, read with sap_look id and "cols" (ids or titles): KTEXT, LAEDA'],
    ["empty columns counted", '; 24 more columns are empty in these rows (sap_look "cols" reads any of them by id or title; full=true names them)'],
    ["empty columns of a wide grid", "; 3 columns empty in these rows: X, Y, Z"],
    ["a read of some columns", "  (7 of 17 columns)"],
  ] as const)
    test(what, () => {
      expect(rowTitles(`${HEAD}${tail}\n${row}`).split("\n")).toEqual([`${HEAD}${tail}`, NOTE, row]);
    });
  test("what stands before the columns (a caption, sort, filter and total marks) changes nothing", () => {
    const head = `cntlGRID1/shell  grid  3 rows "Items"; rows can be selected; VBELN sorted descending, VBAP_NETWR totalled; columns: ${COLS}`;
    expect(rowTitles(`${head}\n${ROWS[0]}`).split("\n")[1]).toBe(NOTE);
  });
  test("a row that says it is selected or a total is a row", () => {
    const total = "  row 0 (total):  |  |  |  |  | 7,280.00 | USD";
    expect(rowTitles(`${HEAD}\n${total}`).split("\n")).toEqual([HEAD, NOTE, total]);
    const selected = "  row 4 (selected): 9900000001 | 11/06/2018 | ZZ | 701 | 10 | 1,440.00 | USD";
    expect(rowTitles(`${HEAD}\n${selected}`).split("\n")[1]).toBe(NOTE);
  });
});

describe("no line where it would say nothing, or could be wrong", () => {
  test(`a grid with fewer than ${ROW_TITLES_MIN} columns`, () => {
    const few = ["g  grid  2 rows; columns: SELTEXT=Column Name | DO_SUM=Aggregation | X=Third", "  row 0: Net Value |  | a", "  row 1: Quantity |  | b"].join("\n");
    expect(ROW_TITLES_MIN).toBe(4);
    expect(rowTitles(few)).toBe(few);
  });
  test("columns said as listed before, or as before in a diff: the agent holds them", () => {
    const listed = `cntlGRID1/shell  grid  3 rows; columns: as listed before\n${ROWS.join("\n")}`;
    expect(rowTitles(listed)).toBe(listed);
    const diff = `= cntlGRID1/shell  grid  3 rows; rows can be selected; columns as before\n~   row 2: 9900000003 | 10/23/2018 | ZZ | 703 | 10 | 2,760.00 | USD`;
    expect(rowTitles(diff)).toBe(diff);
  });
  test("a grid with no row under its line (empty, or its rows read by an earlier step)", () => {
    const empty = screen(`cntlGRID1/shell  grid  0 rows (the list is empty: SAP found no data for it); columns: ${COLS}`);
    expect(rowTitles(empty)).toBe(empty);
    const read = `${HEAD}\n  (rows 0 to 2: unchanged since step 3, which read them above)`;
    expect(rowTitles(read)).toBe(read);
  });
  test('a first row whose cells do not count as the columns do (a cell that holds " | ")', () => {
    const odd = `${HEAD}\n  row 0: 9900000001 | 11/06/2018 | ZZ | 701 | 10 | a | b | 1,440.00 | USD`;
    expect(rowTitles(odd)).toBe(odd);
  });
  test("a table control, a list, a tree and a Fiori table keep their own forms", () => {
    const others = [
      "tblSAPMV45ATCTRL_U_ERF_AUFTRAG  table  rows 3 (visible 3)  (cell id: <id>[col,row], e.g. txtVBAP-POSNR[0,0])",
      "  columns: 0 Item=txtVBAP-POSNR, 1 Material=ctxtRV45A-MABNR, 3 Order Quantity=txtRV45A-KWMENG, 4 Un=ctxtVBAP-VRKME",
      "  row 0: Item=10; Material=ZM-1; Order Quantity=10; Un=PC",
      "usr  list  5 rows",
      "  title 1: Stat | Type | Doc. Date | Amount | DocumentNo",
      "  row 0: [ ] | ZZ | 15.12.1997 | 130,00 | 4711",
      "shell  tree  3 nodes shown; columns: Document | On | Status | Quantity",
      "  {node 1} Order 4711 | 01.01.2024 | Open | 10",
      "Table #innerTable columns: Sales Order | Sold-to Party | Customer Reference | Net Value (3 rows, 3 loaded; rows 0-2 here)",
      "  row 0 #__clone28: 701 | Synthetic Bikes (ZZ01) | 9900000001 | 1,440.00 USD",
    ].join("\n");
    expect(rowTitles(others)).toBe(others);
  });
});

describe("in an answer that gives only what changed", () => {
  test("the line is no change: it carries no mark, and stands as the rows do", () => {
    const changed = ["CHANGED 5 of 31 lines on ZT05 (same screen; every other line is unchanged):", `~ ${HEAD}`, ...ROWS.map((r) => `~ ${r}`)].join("\n");
    expect(rowTitles(changed).split("\n")).toEqual(["CHANGED 5 of 31 lines on ZT05 (same screen; every other line is unchanged):", `~ ${HEAD}`, `  ${NOTE}`, ...ROWS.map((r) => `~ ${r}`)]);
  });
  test("a new grid with rows the diff leaves unmarked", () => {
    const added = [`+ ${HEAD}`, ...ROWS.map((r) => `  ${r}`)].join("\n");
    expect(rowTitles(added).split("\n")[1]).toBe(`  ${NOTE}`);
  });
});
