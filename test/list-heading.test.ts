/**
 * SAP-147: a classic list with a heading line (SE16's output) is written in the heading's columns, an empty
 * cell where a line has no value, on Web GUI and SAP GUI scripting. Field test 2026-12-16: 14 runs read SE16
 * lists cell by cell with offsets ("H {48}" to line up with KKMOD by hand); 7 of 64 answers asked for this.
 * Synthetic lists in the shape of the field test's (T682I, T014, KNB1, VBAK).
 */
import { describe, expect, test } from "bun:test";
import { compact } from "../src/core/compact.js";
import { readRows, type RowSource } from "../src/core/rows.js";
import { searchRows } from "../src/core/rowsearch.js";

const cellsOf = (line: string | undefined) => (line ?? "").replace(/^ {2}(?:row|title) \d+: /, "").split(" | ");

/** An SE16 list: "Table:", "Displayed Fields:" with its input fields, the heading on line 3, values from line 5. */
function se16(table: string, titles: [number, string][], rows: [number, string][][], opts: { webgui?: boolean; header?: string } = {}): string {
  const W = "wnd[0]/usr";
  return [
    "TRANSACTION SE16  PROGRAM SAPMSSY0  SCREEN 120",
    `WINDOW wnd[0]  "Data Browser: Table ${table} Select Entries ${rows.length}"`,
    ...(opts.webgui === false ? [] : [`${W}  list  ${opts.header ?? "all rows shown"}`]),
    `${W}/lbl[0,0]  label  Table:`,
    `${W}/lbl[16,0]  label  ${table}`,
    `${W}/lbl[0,1]  label  Displayed Fields:`,
    `${W}/lbl[19,1]  label  ${titles.length}`,
    `${W}/txt[66,1]  field  = "4"  (edit)`,
    ...titles.map(([c, t]) => `${W}/lbl[${c},3]  label  ${t}`),
    ...rows.flatMap((cells, i) => [`${W}/chk[1,${5 + i}]  checkbox  [ ] `, ...cells.map(([c, t]) => `${W}/lbl[${c},${5 + i}]  label  ${t}`)]),
  ].join("\n");
}

// T682I as the field test read it (Web GUI ECC): KZEXL blank in every line, KKMOD and KKOPF in some.
const T682I: [number, string][] = [[3, "KVEWE"], [9, "KAPPL"], [15, "KOZGF"], [22, "KOLNR"], [28, "KOTABNR"], [36, "KKIDX"], [42, "KZEXL"], [48, "KKMOD"], [54, "KOBED"], [60, "KKOPF"], [66, "GZUGR"]];
const t682iRow = (seq: number, tab: string, mod: string, kopf: string): [number, string][] =>
  [[3, "C"], [9, "V"], [15, "ZF01"], [22, String(seq * 10)], [28, tab], [36, String(seq)], [48, mod], [54, "000"], [60, kopf]].filter(([, t]) => t) as [number, string][];
const T682I_ROWS = [t682iRow(1, "001", "H", ""), t682iRow(2, "002", "H", ""), t682iRow(3, "003", "H", ""), t682iRow(4, "005", "H", "X"), t682iRow(5, "007", "", "X"), t682iRow(6, "001", "", ""), t682iRow(7, "002", "", ""), t682iRow(8, "003", "", "X")];

describe("SAP-147: an SE16 list is written in its heading's columns", () => {
  for (const webgui of [true, false]) {
    test(`${webgui ? "Web GUI" : "SAP GUI scripting"}: T682I, rows that differ by their blank cells, each value under its title`, () => {
      const out = compact(se16("T682I", T682I, T682I_ROWS, { webgui })).split("\n");
      expect(out.find((l) => l.includes("usr  list"))).toContain("rows without braces have their cells in columns 1,3,9,15,22,28,36,42,48,54,60,66");
      const heading = cellsOf(out.find((l) => l.startsWith("  row 3: ")));
      expect(heading).toEqual(["", ...T682I.map(([, t]) => t)]);
      const under = (r: number, title: string) => cellsOf(out.find((l) => l.startsWith(`  row ${r}: `)))[heading.indexOf(title)];
      // Before: "[ ] {1} | C {3} | ... | 1 {36} | H {48} | 000 {54}": H to line up with KKMOD by its offset.
      expect(out).toContain("  row 5: [ ] | C | V | ZF01 | 10 | 001 | 1 |  | H | 000");
      expect(out).toContain("  row 9: [ ] | C | V | ZF01 | 50 | 007 | 5 |  |  | 000 | X");
      expect(under(9, "KZEXL")).toBe("");
      expect(under(9, "KKMOD")).toBe("");
      expect(under(9, "KOBED")).toBe("000");
      expect(under(9, "KKOPF")).toBe("X");
      expect(under(8, "KKMOD")).toBe("H");
      // No line of the table keeps its offsets; the lines above the heading keep theirs.
      for (let r = 3; r <= 12; r++) if (r !== 4) expect(out.find((l) => l.startsWith(`  row ${r}: `))).not.toContain("{");
      expect(out).toContain("  row 0: Table: {0} | T682I {16}");
    });
  }

  test("one line of values (T014): written in the heading's columns too", () => {
    const titles: [number, string][] = [[3, "MANDT"], [9, "KKBER"], [16, "WAERS"], [24, "STAFO"], [31, "PERIV"], [37, "CTLPC"], [43, "KLIMK"], [64, "SBGRP"], [70, "ALLCC"], [76, "KKBTX"]];
    const out = compact(se16("T014", titles, [[[3, "100"], [9, "1000"], [16, "EUR"], [24, "000012"], [31, "K4"], [43, "25.000,00"], [76, "Credit control area"]]])).split("\n");
    expect(out).toContain("  row 3:  | MANDT | KKBER | WAERS | STAFO | PERIV | CTLPC | KLIMK | SBGRP | ALLCC | KKBTX");
    expect(out).toContain("  row 5: [ ] | 100 | 1000 | EUR | 000012 | K4 |  | 25.000,00 |  |  | Credit control area");
  });

  test("a list that scrolls (KNB1, S/4): the heading's blank columns keep their place, the heading is written in them", () => {
    // Before: the columns were those the lines shared; the heading (19 titles) kept its offsets and 10 values sat
    // under the first 10 titles: ZUAWA's "009" under SPERR.
    const titles: [number, string][] = ["MANDT", "KUNNR", "BUKRS", "PERNR", "KNB1_EEW_CC", "ERDAT", "ERNAM", "SPERR", "LOEVM", "ZUAWA", "BUSAB", "AKONT", "BEGRU", "KNRZE", "KNRZB", "ZAMIM", "ZAMIV", "ZAMIR", "ZAMI"].map((t, i) => [[3, 9, 22, 29, 38, 50, 61, 74, 80, 86, 92, 98, 111, 117, 130, 143, 149, 155, 161][i] ?? 0, t]);
    const row = (n: number, busab: string): [number, string][] =>
      [[3, "100"], [9, `00000${n}`], [22, "1710"], [29, "00000000"], [50, "10/05/2017"], [61, "BPINST"], [86, "009"], [92, busab], [98, "0012120000"]].filter(([, t]) => t) as [number, string][];
    const rows = Array.from({ length: 8 }, (_, i) => row(i, i < 5 ? "01" : ""));
    const out = compact(se16("KNB1", titles, rows, { header: "21 rows (visible 8, below 5 title rows; scroll for the others)" })).split("\n");
    const heading = cellsOf(out.find((l) => l.startsWith("  title 3: ")));
    expect(heading).toEqual(["", ...titles.map(([, t]) => t)]);
    for (const [r, busab] of [[0, "01"], [6, ""]] as const) {
      const cells = cellsOf(out.find((l) => l.startsWith(`  row ${r}: `)));
      expect(cells[heading.indexOf("ERDAT")]).toBe("10/05/2017");
      expect(cells[heading.indexOf("KNB1_EEW_CC")]).toBe("");
      expect(cells[heading.indexOf("SPERR")]).toBe("");
      expect(cells[heading.indexOf("ZUAWA")]).toBe("009");
      expect(cells[heading.indexOf("BUSAB")]).toBe(busab);
      expect(cells[heading.indexOf("AKONT")]).toBe("0012120000");
    }
  });

  test("a line with a value in a column the others leave blank (VBAK's AUGRU) is written without braces too", () => {
    const titles: [number, string][] = [[3, "MANDT"], [9, "VBELN"], [22, "AUART"], [29, "AUGRU"], [36, "NETWR"], [58, "W"]];
    const plain = (n: number): [number, string][] => [[3, "100"], [9, `000000${n}`], [22, "TA"], [36, "10,00"], [58, "U"]];
    const rows = [plain(1), plain(2), plain(3), plain(4), [[3, "100"], [9, "0000015"], [22, "TA"], [29, "470"], [36, "0,00"], [58, "U"]] as [number, string][]];
    const out = compact(se16("VBAK", titles, rows)).split("\n");
    expect(out).toContain("  row 5: [ ] | 100 | 0000001 | TA |  | 10,00 | U");
    expect(out).toContain("  row 9: [ ] | 100 | 0000015 | TA | 470 | 0,00 | U");
  });

  test("a line whose cells are not under the titles keeps its offsets", () => {
    const full = se16("T682I", T682I, T682I_ROWS.slice(0, 3)).concat("\nwnd[0]/usr/lbl[0,9]  label  Entries:\nwnd[0]/usr/lbl[10,9]  label  3");
    const out = compact(full).split("\n");
    expect(out).toContain("  row 9: Entries: {0} | 3 {10}");
    expect(out).toContain("  row 5: [ ] | C | V | ZF01 | 10 | 001 | 1 |  | H | 000");
  });

  test("a list without a heading line keeps the columns its lines share", () => {
    const line = (r: number) => [`wnd[1]/usr/lbl[1,${r}]  label  A${r}`, `wnd[1]/usr/lbl[6,${r}]  label  B${r}`];
    const full = ["TRANSACTION X  PROGRAM Y  SCREEN 1", 'WINDOW wnd[1]  "Pick"', ...line(0), ...line(1), ...line(2)].join("\n");
    const out = compact(full).split("\n");
    expect(out.find((l) => l.startsWith("wnd[1]/usr  list"))).toContain("rows without braces have their cells in columns 1,6");
    expect(out).toContain("  row 1: A1 | B1");
  });
});

describe("SAP-147: a read of rows and a row search write the list in its heading's columns too", () => {
  const view = se16("T682I", T682I, T682I_ROWS);
  const src: RowSource = { scrollTo: async () => {}, block: async () => ({ block: view, screen: view }) };
  test("sap_look with rows: the heading and the rows without braces, the note names the columns", async () => {
    const out = (await readRows(src, "usr", 0, 20)).split("\n");
    expect(out).toContain("  row 3:  | KVEWE | KAPPL | KOZGF | KOLNR | KOTABNR | KKIDX | KZEXL | KKMOD | KOBED | KKOPF | GZUGR");
    expect(out).toContain("  row 9: [ ] | C | V | ZF01 | 50 | 007 | 5 |  |  | 000 | X");
    expect(out.at(-1)).toContain("Rows without braces have their cells in columns 1,3,9,15,22,28,36,42,48,54,60,66.");
  });
  test("a search by a column's title reads the cells by their columns, blank ones too, and shows the rows as the read does", async () => {
    const read = (f: number, t: number) => readRows(src, "usr", f, t);
    const blank = await searchRows(read, "usr", "KKMOD=", 0, Number.MAX_SAFE_INTEGER);
    expect(blank.found).toBe(4);
    expect(blank.text).toContain("  row 9: [ ] | C | V | ZF01 | 50 | 007 | 5 |  |  | 000 | X");
    const h = await searchRows(read, "usr", "KKOPF=X", 0, Number.MAX_SAFE_INTEGER);
    expect(h.found).toBe(3);
    expect(h.text).toContain("  row 3:  | KVEWE | KAPPL");
    expect(h.text).not.toContain("{48}");
  });
  test("a read of some columns keeps each cell's column", async () => {
    const out = await readRows(src, "usr", 0, 20, ["KKMOD"]);
    expect(out).toContain("H {48}");
    expect(out).not.toContain("Rows without braces");
  });
});

