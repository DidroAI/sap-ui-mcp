import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { diagColumns, diffViews } from "../src/core/diff.js";
import { legendsOf, Views } from "../src/core/views.js";

const legend = `columns: ${Array.from({ length: 20 }, (_, i) => `${i} Column ${i}=txtVBAP-F${i}`).join(", ")}`;
const screen = (block: string) =>
  [
    "TRANSACTION VA02  PROGRAM SAPMV45A  SCREEN 4001",
    'WINDOW wnd[0]  "Change Returns 60000226: Overview"',
    ...Array.from({ length: 30 }, (_, i) => `txtF${i}  field  Field ${i} = "${i}"  (read-only)`),
    `cmbVBAK-FAKSK  dropdown  Billing block = "${block}"  (14 options)`,
    "tblSAPMV45ATCTRL_U_ERF_AUFTRAG  table  rows 3 (visible 2)  (cell id: <id>[col,row], e.g. txtVBAP-POSNR[0,0])",
    `  ${legend}`,
    "  row 0: Item=10; Material=M-17",
  ].join("\n");

describe("a table's columns said once do not make the next answer whole (VA02, live 2026-11-25)", () => {
  // Two answers of a live run: after the popup (the table's legend in full), then after the billing block was cleared.
  const before = readFileSync(new URL("./fixtures/views/va02-before.txt", import.meta.url), "utf8");
  const after = readFileSync(new URL("./fixtures/views/va02-after.txt", import.meta.url), "utf8");
  test("live: the diff is the one changed line, not the old legend as removed", () => {
    expect(diffViews(before, after).text.length).toBeGreaterThan(after.length * 0.6);
    const d = diffViews(before, legendsOf(before, after)).text;
    expect(d.split("\n")).toHaveLength(2);
    expect(d).toContain('~ cmbVBAK-FAKSK  dropdown  Billing block = ""');
  });
  test("only the changed dropdown is in the answer, not the old legend as removed", () => {
    const views = new Views("diff");
    const first = views.present("s", screen("08"));
    expect(first).toContain(legend);
    const next = views.present("s", screen(""));
    expect(next).toStartWith("CHANGED");
    expect(next).toContain('~ cmbVBAK-FAKSK  dropdown  Billing block = ""');
    expect(next).not.toContain("Column 7");
    expect(next.length).toBeLessThan(400);
  });
  test("legendsOf puts back the legend and a grid's inline columns of the same control", () => {
    const cols = Array.from({ length: 20 }, (_, i) => `C${i}=Title ${i}`).join(" | ");
    const prev = `grd  grid  3 rows; columns: ${cols}\ntbl  table  rows 1\n  ${legend}`;
    const view = "grd  grid  4 rows; columns: as listed before\ntbl  table  rows 1\n  columns: as listed before";
    expect(legendsOf(prev, view)).toBe(`grd  grid  4 rows; columns: ${cols}\ntbl  table  rows 1\n  ${legend}`);
  });
});

describe("DIAG: a table's or grid's columns, inline in its line, said once per visit to a screen", () => {
  const cols = Array.from({ length: 30 }, (_, i) => `Title ${i} VBAP-F${i}`).join(" | ");
  const head = (rows: number) => `r16  table TCTRL_U_ERF_AUFTRAG "All items"  ${rows} rows (${rows} with data on show), 109 columns: ${cols} | (79 more, empty and read-only in the rows on show)`;
  const grid = `r3  grid CONTAINER (shell 7)  52 rows, 30 columns: ${Array.from({ length: 30 }, (_, i) => `F${i}=Title ${i}`).join(" | ")}`;
  const view = (rows: number, status = "S: Consider the subsequent documents") =>
    [
      "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM XYZ (100)  USER TESTER  MODE 0",
      `sbar  status  ${status}  (V1 081)`,
      'WINDOW 0  "Display Order 4711: Overview"  area 26x185',
      ...Array.from({ length: 12 }, (_, i) => `r${i}  Field ${i}  F-${i}@17="${i}"`),
      head(rows),
      ...Array.from({ length: rows }, (_, i) => `  row ${i} r${18 + i}: Title 0=${10 * (i + 1)}; Title 1=P-${100 + i}`),
      grid,
      "  row 0: a | b",
    ].join("\n");
  test("the first view lists them, a later one on the same screen says they are as listed before", () => {
    const views = new Views("diff");
    expect(views.present("s", view(2), true)).toContain(cols);
    const again = views.present("s", view(2), true);
    expect(again).not.toContain("Title 7");
    expect(again).toContain(", 109 columns: as listed before");
    expect(again).toContain("r3  grid CONTAINER (shell 7)  52 rows, 30 columns: as listed before");
    // The rows are all there.
    expect(again).toContain("  row 1 r19: Title 0=20; Title 1=P-101");
  });
  test("columns that changed, or another screen, list them again", () => {
    const views = new Views("diff");
    views.present("s", view(2), true);
    expect(views.present("s", view(2).replace("Title 7 ", "Title 7b "), true)).toContain("Title 7b");
    views.present("s", view(2).replace("SCREEN 4001", "SCREEN 4002"), true);
    expect(views.present("s", view(2), true)).toContain(cols);
  });
  test("legendsOf puts the columns back to compare, and a diff names them as before", () => {
    const prev = view(2);
    const next = view(3).replace(`${cols} | (79 more, empty and read-only in the rows on show)`, "as listed before");
    expect(legendsOf(prev, next)).toContain(`109 columns: ${cols} | (79 more`);
    const d = diffViews(prev, legendsOf(prev, next)).text;
    expect(d).toStartWith("CHANGED");
    // The table's line changed (3 rows), its columns did not.
    expect(d).toContain('~ r16  table TCTRL_U_ERF_AUFTRAG "All items"  3 rows (3 with data on show), 109 columns as before');
    expect(d).toContain("+   row 2 r20: Title 0=30; Title 1=P-102");
    expect(d).not.toContain("Title 7");
  });
  test("a table given for context (=), its rows changed, names its columns as before", () => {
    const prev = view(2);
    const next = prev.replace("Title 1=P-101", "Title 1=P-999");
    const d = diffViews(prev, next).text;
    expect(d).toContain("= r16  table TCTRL_U_ERF_AUFTRAG \"All items\"  2 rows (2 with data on show), 109 columns as before");
    expect(d).toContain("~   row 1 r19: Title 0=20; Title 1=P-999");
    expect(d).not.toContain("Title 7");
  });
  test("columns that changed in a diff are given whole", () => {
    const prev = view(2);
    const next = prev.replace("Title 7 ", "Title 7b ");
    expect(diffViews(prev, next).text).toContain("~ r16  table TCTRL_U_ERF_AUFTRAG \"All items\"  2 rows (2 with data on show), 109 columns: Title 0");
  });
  test("a field's line that happens to say columns is not a table", () => {
    expect(diagColumns('r4  Number of columns: 3  F-1@17="3"')).toBeUndefined();
    expect(diagColumns(head(2))?.legend).toStartWith("Title 0 VBAP-F0 | ");
    expect(diagColumns(grid)?.head).toBe("r3  grid CONTAINER (shell 7)  52 rows, 30 columns: ");
  });
});
