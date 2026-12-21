/**
 * A `<column>=<value>` term on a classic list whose header lines sit above its heading (SE16's "Table:" and
 * "Displayed Fields:", SM37's selection). Each header cell was taken for a column too: "T024 {16}" cut the column
 * at 15 to one character, its values went to the header's "column", and the term answered "no row matches … (all
 * rows read)" with the value on screen (release check 0.8.0, SAP-198). Every case now matches or says what it could
 * not compare. Synthetic lists in the form the reads write them.
 */
import { describe, expect, test } from "bun:test";
import { onlyColumns, type Page } from "../../src/core/rows.js";
import { answerPage, searchRows } from "../../src/core/rowsearch.js";

const search = (view: string, query: string) => searchRows(async () => view, "usr", query, 0, 199);

/** SE16's data browser on Web GUI: header lines, a blank line, the heading ("[sel]" over the boxes, SAP-204), rows written in the heading's columns. */
const SE16 = [
  "TRANSACTION SE16  PROGRAM SAPMSSY0  SCREEN 120",
  'WINDOW wnd[0]  "Data Browser: Table ZBUY Select Entries        4"',
  "usr  list  5 rows (visible 25, below 5 title rows; scroll for the others)  (cell ids: usr/lbl[col,row], col in braces; a checkbox is chk[col,row])",
  "  title 0: Table: {0} | ZBUY {16}",
  '  title 1: Displayed Fields: {0} | 5 {19} | of {22} | 5 {26} | Fixed Columns: {36} | "2" {66}',
  "  title 3: [sel] | MANDT | GROUP | NAME | PHONE | PRINTER",
  "  row 0: [ ] | 100 | 000 | Baker,A. | 011/4400 | PR01",
  "  row 1: [ ] | 100 | 001 | Clark, B. | 011/4401 | PR01",
  "  row 2: [ ] | 100 | 002 | Doyle,C. | 022/5500 | PR02",
  "  row 3: [ ] | 100 | 003 | Evans, D | 333-0003",
  "  (rows 0 to 3 of 4; the list is scrolled back to line 0, as it was. Rows without braces have their cells in columns 1,3,9,15,34,47.)",
].join("\n");

/** SM37 on SAP GUI: selection lines above the heading, every cell with its column. */
const SM37 = [
  "TRANSACTION SM37  PROGRAM SAPMSSY0  SCREEN 120",
  'WINDOW wnd[0]  "Job Overview"',
  "usr  list  4 lines below 8 title rows: rows 0 to 11 (visible 7)  (cell ids: usr/lbl[col,row], col in braces; a checkbox is chk[col,row])",
  "  title 0: Job overview from: {0} | 01.02.2030 {20}",
  "  title 2: Selected user names: {0} | * {29}",
  "  title 4: [ ]   (read-only) {0} | Scheduled {2} | [x]   (read-only) {52} | Finished {54} | [x]   (read-only) {65} | Canceled {67}",
  "  title 7: JobName {4} | Job CreatedB {51} | Status {64} | Start da {80}",
  "  row 8: ZJOB_A {4} | USER_A {51} | Finished {64} | 01.02.20 {80}",
  "  row 9: ZJOB_B {4} | USER_B {51} | Finished {64} | 02.02.20 {80}",
  "  row 10: ZJOB_C {4} | USER_A {51} | Canceled {64} | 01.02.20 {80}",
  "  (rows 0 to 10 of 12; the list is scrolled back to its top, as it was.)",
].join("\n");

describe("SE16: header lines above the heading take no column", () => {
  test("a value under NAME and PHONE is found (it answered no row matches)", async () => {
    for (const [q, n] of [
      ["NAME=Baker,A.", 1],
      ["NAME=Clark, B.", 1],
      ["PHONE=011/4400", 1],
      ["PHONE=333-0003", 1],
      ["NAME=*,*", 4],
      ["GROUP=002", 1],
      ["PRINTER=PR01", 2],
    ] as const) {
      const r = await search(SE16, q);
      expect(r.found, q).toBe(n);
      expect(r.text).not.toContain("no row matches");
    }
  });

  test("a value no row holds is still no row matches, all rows read", async () => {
    const r = await search(SE16, "NAME=Nobody,Z.");
    expect(r.found).toBe(0);
    expect(r.text).toContain("no row matches among rows 0 to 3 (all rows read)");
    expect(r.text).not.toContain("not compared");
  });

  test("the row's selection box left of the first title is in no column", async () => {
    // "[ ] {1}" overlaps "MANDT {3}": it was MANDT's cell, so "MANDT=" matched every row and "MANDT=900" was a doubt.
    for (const q of ["MANDT=", "MANDT=900", "MANDT=X"]) {
      const r = await search(SE16, q);
      expect(r.found, q).toBe(0);
      expect(r.text, q).toContain("no row matches among rows 0 to 3 (all rows read)");
    }
    expect((await search(SE16, "MANDT=100")).found).toBe(4);
    const selected = SE16.replace("  row 1: [ ] |", "  row 1: [x] |");
    expect((await search(selected, "MANDT=X")).found).toBe(0);
    expect((await search(selected, "MANDT=100")).found).toBe(4);
    expect(onlyColumns(answerPage(SE16) as Page, ["MANDT"]).rows.map((r) => r.text)).toEqual(["  row 0: 100 {3}", "  row 1: 100 {3}", "  row 2: 100 {3}", "  row 3: 100 {3}"]);
  });

  test("a box under the heading's first title is still its cell", async () => {
    // A list whose first column is a box column ("Sel {1}"): its boxes are its cells.
    const view = SE16.replace("  title 3: [sel] | MANDT |", "  title 3: Sel | MANDT |");
    expect((await search(view, "Sel=")).found).toBe(4);
    expect((await search(view.replace("  row 2: [ ] |", "  row 2: [x] |"), "Sel=X")).found).toBe(1);
  });

  test("a read with cols keeps the heading's column, not the header's", () => {
    const page = answerPage(SE16);
    const only = onlyColumns(page as Page, ["NAME"]);
    expect(only.rows.map((r) => r.text)).toEqual(["  row 0: Baker,A. {15}", "  row 1: Clark, B. {15}", "  row 2: Doyle,C. {15}", "  row 3: Evans, D {15}"]);
  });
});

describe("SM37: the selection lines take no column", () => {
  test("Status and Job CreatedB are found", async () => {
    expect((await search(SM37, "Status=Finished")).found).toBe(2);
    expect((await search(SM37, "Job CreatedB=USER_A")).found).toBe(2);
    expect((await search(SM37, "Status=Canceled")).found).toBe(1);
  });

  test("a status no row has: no row matches", async () => {
    const r = await search(SM37, "Status=Released");
    expect(r.found).toBe(0);
    expect(r.text).toContain("no row matches");
  });

  test("a heading cut at the right edge: its cells are said not compared, not no row matches", async () => {
    const r = await search(SM37, "Start date=01.02.2030");
    expect(r.found).toBe(0);
    expect(r.text).not.toContain("no row matches");
    expect(r.text).toContain('rows 8,10 not compared to "Start date=01.02.2030": in column Start date, its heading "Start da" is cut');
  });

  test("a cut cell that cannot start the value is no match", async () => {
    const r = await search(SM37, "Start date=05.05.2031");
    expect(r.found).toBe(0);
    expect(r.text).toContain("no row matches");
  });

  test("a cut cell is a sure match only for a pattern every text it starts matches", async () => {
    // "02.02.20" may be 02.02.2030: "02.02.*" holds for any of them, "02.*" too; "01.*" for none.
    expect((await search(SM37, "Start date=02.02.*")).found).toBe(1);
    const r = await search(SM37, "Start date=0*");
    expect(r.found).toBe(3);
    expect(r.text).toContain("all rows read");
    const none = await search(SM37, "Start date=03.*");
    expect(none.found).toBe(0);
    expect(none.text).toContain("no row matches");
  });

  test("a cut cell equal to the value, or matching a pattern it may not end with, is a doubt, not a match", async () => {
    // The cells show "01.02.20" and "02.02.20"; the dates are 01.02.2030 and 02.02.2030. None ends in "20" nor is "02.02.20".
    for (const [q, rows] of [
      ["Start date=02.02.20", "row 9"],
      ["Start date=*20", "rows 8-10"],
      ["Start date=*.20", "rows 8-10"],
      ["Start date=*2030", "rows 8-10"],
      ["Start date=01.*30", "rows 8,10"],
    ] as const) {
      const r = await search(SM37, q);
      expect(r.found, q).toBe(0);
      expect(r.text, q).not.toContain("all rows read");
      expect(r.text, q).toContain(`${rows} not compared to "${q}": in column Start date, its heading "Start da" is cut`);
    }
  });

  test("a whole title that the column only starts is no such column, as before", async () => {
    // "Status" is the last title, and its cells go further than it: not cut. "Status code" is no column of the list.
    const view = SM37.replace(" | Start da {80}", "").replace(/ \| \d\d\.02\.20 \{80\}/g, "");
    const r = await search(view, "Status code=Finished");
    expect(r.text).toContain("No column Status code in usr: searched as text in the whole row");
    expect(r.text).not.toContain("not compared");
  });

  test("a cell that ends before a cut heading's end is whole: compared as it is", async () => {
    // Row 9's "01.02" ends before the edge: it is whole, and not 01.02.2099. Rows 8 and 10 end at it: maybe cut.
    const view = SM37.replace("02.02.20 {80}", "01.02 {80}");
    const r = await search(view, "Start date=01.02.2099");
    expect(r.found).toBe(0);
    expect(r.text).toContain('rows 8,10 not compared to "Start date=01.02.2099"');
  });
});

describe("a cell across two columns is a doubt, not no match", () => {
  /** A header line right above the heading (no blank line between): it is in the heading's run. */
  const view = [
    "TRANSACTION ZLST  PROGRAM ZLST  SCREEN 120",
    "usr  list  2 rows (visible 25, below 2 title rows)  (cell ids: usr/lbl[col,row], col in braces)",
    "  title 0: Area: {0} | Z1 {12}",
    "  title 1: Code {3} | Name {10} | Phone {30}",
    "  row 0: A1 {3} | Hill,J. {10} | 044/1 {30}",
    "  row 1: A2 {3} | Moore,K. {10} | 044/2 {30}",
    "  (rows 0 to 1 of 2; the list is scrolled back to line 0, as it was.)",
  ].join("\n");

  test("a value whose cell went to the header's column is said not compared", async () => {
    const r = await search(view, "Name=Hill,J.");
    expect(r.found).toBe(0);
    expect(r.text).not.toContain("no row matches");
    expect(r.text).toContain('row 0 not compared to "Name=Hill,J.": in column Name, its cell "Hill,J." {10} lies across columns Name and Z1');
  });

  test("a value in no cell is still no row matches", async () => {
    const r = await search(view, "Name=Nobody");
    expect(r.text).toContain("no row matches");
  });
});
