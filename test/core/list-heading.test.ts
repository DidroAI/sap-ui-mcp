/**
 * SAP-147: a classic list with a heading line (SE16's output) is written in the heading's columns, an empty
 * cell where a line has no value, on Web GUI and SAP GUI scripting. Field test 2026-12-16: 14 runs read SE16
 * lists cell by cell with offsets ("H {48}" to line up with KKMOD by hand); 7 of 64 answers asked for this.
 * Synthetic lists in the shape of the field test's (T682I, T014, KNB1, VBAK).
 */
import { describe, expect, test } from "bun:test";
import { compact } from "../../src/core/compact.js";
import { onlyColumns, type Page, readRows, type RowSource } from "../../src/core/rows.js";
import { answerPage, searchRows } from "../../src/core/rowsearch.js";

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
      expect(heading).toEqual(["[sel]", ...T682I.map(([, t]) => t)]);
      const under = (r: number, title: string) => cellsOf(out.find((l) => l.startsWith(`  row ${r}: `)))[heading.indexOf(title)];
      // Before: "[ ] {1} | C {3} | ... | 1 {36} | H {48} | 000 {54}": H to line up with KKMOD by its offset. A blank KKOPF
      // is kept: another row has a value there (SAP-204).
      expect(out).toContain("  row 5: [ ] | C | V | ZF01 | 10 | 001 | 1 |  | H | 000 | ");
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
    expect(out).toContain("  row 3: [sel] | MANDT | KKBER | WAERS | STAFO | PERIV | CTLPC | KLIMK | SBGRP | ALLCC | KKBTX");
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
    expect(heading).toEqual(["[sel]", ...titles.map(([, t]) => t)]);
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
    expect(out).toContain("  row 3: [sel] | KVEWE | KAPPL | KOZGF | KOLNR | KOTABNR | KKIDX | KZEXL | KKMOD | KOBED | KKOPF | GZUGR");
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
    expect(h.text).toContain("  row 3: [sel] | KVEWE | KAPPL");
    expect(h.text).not.toContain("{48}");
  });
  test("a read of some columns keeps each cell's column", async () => {
    const out = await readRows(src, "usr", 0, 20, ["KKMOD"]);
    expect(out).toContain("H {48}");
    expect(out).not.toContain("Rows without braces");
  });
});


/** A Web GUI SE16 list of `n` lines that scrolls (TVAKT: 5 fields, fewer cells than "Displayed Fields: 5 of 5 ..."), `rows` screen lines at a time. */
function scrolled(n: number, rows = 23) {
  const W = "wnd[0]/usr";
  const F = 5;
  let first = 0;
  const desc = (i: number) => (i === 20 || i === 250 ? "Inquiry" : `Text ${i}`);
  const block = () =>
    [
      "TRANSACTION SE16  PROGRAM SAPMSSY0  SCREEN 120",
      `WINDOW wnd[0]  "Data Browser: Table TVAKT"`,
      `${W}  list  ${n} rows (visible ${rows + F}${first ? `, first ${first}` : ""}, below ${F} title rows; scroll for the others)`,
      `${W}/lbl[0,0]  label  Table:`,
      `${W}/lbl[16,0]  label  TVAKT`,
      ...[[0, "Displayed Fields:"], [19, "5"], [22, "of"], [26, "5"], [36, "Fixed Columns:"], [74, "List Width"]].map(([c, t]) => `${W}/lbl[${c},1]  label  ${t}`),
      `${W}/txt[66,1]  field  = "3"  (edit)`,
      `${W}/txt[85,1]  field  = "0250"  (edit)`,
      ...[[3, "MANDT"], [9, "SPRAS"], [15, "AUART"], [22, "BEZEI"], [43, "TXT_BUTTON"]].map(([c, t]) => `${W}/lbl[${c},3]  label  ${t}`),
      ...Array.from({ length: Math.min(rows, n - first) }, (_, k) => {
        const i = first + k;
        const r = F + k;
        return [`${W}/chk[1,${r}]  checkbox  [ ] `, `${W}/lbl[3,${r}]  label  800`, ...(i % 3 ? [`${W}/lbl[9,${r}]  label  E`] : []), `${W}/lbl[15,${r}]  label  A${i}`, `${W}/lbl[22,${r}]  label  ${desc(i)}`];
      }).flat(),
    ].join("\n");
  const src: RowSource = {
    scrollTo: async (k: number) => {
      first = Math.max(0, Math.min(k, n - rows));
    },
    block: async () => ({ block: block(), screen: block() }),
  };
  return { src, read: (f: number, t: number, c?: string[]) => readRows(src, "usr", f, t, c) };
}

describe("SAP-147 review: lists longer than one read, and reads from past the heading", () => {
  test("a read past line 0 keeps the field heading, not the longer 'Displayed Fields' line: a search by title compares every row", async () => {
    const { read } = scrolled(300);
    const out = (await read(198, 202)).split("\n");
    expect(out).toContain("  title 3: [sel] | MANDT | SPRAS | AUART | BEZEI | TXT_BUTTON");
    expect(out).toContain("  row 198: [ ] | 800 |  | A198 | Text 198");
    expect(out.some((l) => l.includes("Displayed Fields"))).toBe(false);
    // Before: 1 and 67, the rows past the first read not compared.
    expect((await searchRows(read, "usr", "BEZEI=Inquiry", 0, Number.MAX_SAFE_INTEGER)).found).toBe(2);
    expect((await searchRows(read, "usr", "SPRAS=", 0, Number.MAX_SAFE_INTEGER)).found).toBe(100);
    // Before: "No column BEZEI".
    expect((await searchRows(read, "usr", "BEZEI=Inquiry", 2, Number.MAX_SAFE_INTEGER)).found).toBe(2);
  });

  test("a search over several reads writes every row in one form, and its note names the columns", async () => {
    const { read } = scrolled(300);
    const got = await searchRows(read, "usr", "Inquiry", 0, Number.MAX_SAFE_INTEGER);
    const lines = got.text.split("\n");
    expect(lines).toContain("  row 20: [ ] | 800 | E | A20 | Inquiry");
    expect(lines).toContain("  row 250: [ ] | 800 | E | A250 | Inquiry");
    expect(lines).toContain("  title 3: [sel] | MANDT | SPRAS | AUART | BEZEI | TXT_BUTTON");
    expect(lines.at(-1)).toContain("Rows without braces have their cells in columns 1,3,9,15,22,43.");
    expect(lines.at(-1)?.match(/Rows without braces/g)?.length).toBe(1);
  });

  // A list with no title rows (SA38): its heading is one of its lines, at the top.
  const W = "wnd[0]/usr";
  const users = (n: number) =>
    [
      "TRANSACTION SA38  PROGRAM X  SCREEN 120",
      `WINDOW wnd[0]  "Users"`,
      `${W}  list  all rows shown`,
      `${W}/lbl[0,0]  label  User list`,
      ...[[0, "User"], [14, "Name"], [30, "Type"], [40, "Group"], [50, "Valid"]].map(([c, t]) => `${W}/lbl[${c},2]  label  ${t}`),
      ...Array.from({ length: n }, (_, i) => (i === 5 ? [[0, `U${i}`], [14, `Nm${i}`], [30, "Dialog"], [40, "SUPER"], [50, "X"]] : [[0, `U${i}`], [30, "Dialog"], [50, "X"]]).map(([c, t]) => `${W}/lbl[${c},${4 + i}]  label  ${t}`)).flat(),
    ].join("\n");
  const fixed = (view: string): RowSource => ({ scrollTo: async () => {}, block: async () => ({ block: view, screen: view }) });

  test("a read from past the heading of a list with no title rows does not take a line of values for its heading", async () => {
    const src = fixed(users(12));
    const out = await readRows(src, "usr", 7, 30);
    expect(out).toContain("  row 7: U3 {0} | Dialog {30} | X {50}");
    expect(out).not.toContain("Rows without braces");
    // The heading read apart (row 2) and rows of another read: each cell keeps its column, values not under the wrong titles.
    const got = await searchRows((f, t, c) => readRows(src, "usr", f, t, c), "usr", "Name=", 7, Number.MAX_SAFE_INTEGER);
    expect(got.found).toBe(8);
    expect(got.text).toContain("  row 2: User {0} | Name {14} | Type {30} | Group {40} | Valid {50}");
    expect(got.text).toContain("  row 7: U3 {0} | Dialog {30} | X {50}");
    expect(got.text).not.toContain("Rows without braces");
    // From the top, the heading is found and the rows are written in its columns.
    const top = await readRows(src, "usr", 0, 30);
    expect(top).toContain("  row 7: U3 |  | Dialog |  | X");
  });

  test("rows from a read with the heading and from one without: each cell keeps its column, no note for one of them", async () => {
    // A list with no title rows that scrolls: the first read has the heading, the reads past line 200 do not.
    const n = 260;
    const view = users(n - 4);
    let first = 0;
    const rows = 30;
    const lines = view.split("\n");
    const page = () => {
      const body = lines.slice(3).filter((l) => {
        const r = Number(/,(\d+)\]/.exec(l)?.[1]);
        return r >= first && r < first + rows;
      });
      const b = [...lines.slice(0, 2), `${W}  list  ${n} rows (visible ${rows}${first ? `, first ${first}` : ""}, below 0 title rows; scroll for the others)`, ...body.map((l) => l.replace(/,(\d+)\]/, (_, r) => `,${Number(r) - first}]`))].join("\n");
      return { block: b, screen: b };
    };
    const src: RowSource = { scrollTo: async (k) => void (first = Math.max(0, Math.min(k, n - rows))), block: async () => page() };
    const got = await searchRows((f, t, c) => readRows(src, "usr", f, t, c), "usr", "Dialog", 0, Number.MAX_SAFE_INTEGER);
    expect(got.found).toBe(n - 4);
    const out = got.text.split("\n");
    expect(out.filter((l) => /^ {2}row \d+: /.test(l) && !l.includes("{")).length).toBe(0);
    expect(got.text).not.toContain("Rows without braces");
  });
});

/**
 * SAP-204: the 0.8.0 check read heading-column lists right, and models still put a value under the wrong title.
 * - SM37 (Haiku): "title 1:  | JobName | Spool" over "row 0: [ ] | ARFC:..." - the empty first heading cell was
 *   missed, "JobName" read over the checkboxes and "Spool" over the job names.
 * - SE16 V_T683V (Fable): a row ending "ERL |  | X" while two blank columns followed; which one held X was guessed.
 * The checkbox column is named "[sel]" in the heading; a row keeps its trailing blank cells up to the last column
 * any row shown has a value in.
 */
describe("SAP-204: a list in its heading's columns names the checkbox column and keeps trailing blanks", () => {
  /** An SM37 job overview: a title line, the heading on line 1, the jobs from line 3, a checkbox at column 0. */
  function sm37(webgui: boolean, lead: "checkbox" | "label" = "checkbox"): string {
    const W = "wnd[0]/usr";
    const titles: [number, string][] = [[2, "JobName"], [36, "Spool"], [42, "Job doc"], [50, "Job CreatedBy"], [64, "Status"], [74, "Start date"]];
    const jobs: [number, string][][] = [
      [[2, "ARFC:0AA4F1C2"], [50, "DIDRO_BENCH"], [64, "Finished"], [74, "17.12.2026"]],
      [[2, "SAP_REORG_SPOOL"], [36, "X"], [50, "DDIC"], [64, "Finished"], [74, "17.12.2026"]],
      [[2, "DIDRO_TEST"], [50, "DIDRO_BENCH"], [64, "Scheduled"]],
    ];
    return [
      "TRANSACTION SM37  PROGRAM SAPLBTCH  SCREEN 2170",
      'WINDOW wnd[0]  "Job Overview"',
      ...(webgui ? [`${W}  list  all rows shown`] : []),
      `${W}/lbl[0,0]  label  Job Overview from: 17.12.2026`,
      ...titles.map(([c, t]) => `${W}/lbl[${c},1]  label  ${t}`),
      ...jobs.flatMap((cells, i) => [lead === "checkbox" ? `${W}/chk[0,${3 + i}]  checkbox  [ ] ` : `${W}/lbl[0,${3 + i}]  label  ${i + 1}`, ...cells.map(([c, t]) => `${W}/lbl[${c},${3 + i}]  label  ${t}`)]),
    ].join("\n");
  }

  for (const webgui of [true, false]) {
    test(`${webgui ? "Web GUI" : "SAP GUI scripting"} SM37: the heading names the checkbox column, each title stays over its values`, () => {
      const out = compact(sm37(webgui)).split("\n");
      // Before: "  row 1:  | JobName | Spool | Job doc | Job CreatedBy | Status | Start date".
      expect(out).toContain("  row 1: [sel] | JobName | Spool | Job doc | Job CreatedBy | Status | Start date");
      expect(out).toContain("  row 3: [ ] | ARFC:0AA4F1C2 |  |  | DIDRO_BENCH | Finished | 17.12.2026");
      // Before: "  row 5: [ ] | DIDRO_TEST |  |  | DIDRO_BENCH | Scheduled": its blank start date was dropped.
      expect(out).toContain("  row 5: [ ] | DIDRO_TEST |  |  | DIDRO_BENCH | Scheduled | ");
      const heading = cellsOf(out.find((l) => l.startsWith("  row 1: ")));
      for (const r of [3, 4, 5]) expect(cellsOf(out.find((l) => l.startsWith(`  row ${r}: `)))).toHaveLength(heading.length);
    });
  }

  test("a column left of the titles that is not all checkboxes keeps an empty heading cell", () => {
    const out = compact(sm37(true, "label")).split("\n");
    expect(out).toContain("  row 1:  | JobName | Spool | Job doc | Job CreatedBy | Status | Start date");
    expect(out).toContain("  row 3: 1 | ARFC:0AA4F1C2 |  |  | DIDRO_BENCH | Finished | 17.12.2026");
  });

  // V_T683V as Fable read it: KOBLI and DRUKZ blank at the end of most rows; one row with DRUKZ only.
  const T683V: [number, string][] = [[3, "KALSM"], [10, "STUNR"], [16, "KSCHL"], [22, "KOBLI"], [28, "DRUKZ"], [34, "KOFRA"]];
  const T683V_ROWS: [number, string][][] = [
    [[3, "RVAA01"], [10, "100"], [16, "PR00"], [22, "X"]],
    [[3, "RVAA01"], [10, "200"], [16, "K004"]],
    [[3, "RVAA01"], [10, "300"], [16, "ERL"], [28, "X"]],
  ];

  test("SE16 V_T683V: a row's blank cells are kept up to the last column a row shown has a value in", () => {
    const out = compact(se16("V_T683V", T683V, T683V_ROWS)).split("\n");
    expect(out).toContain("  row 3: [sel] | KALSM | STUNR | KSCHL | KOBLI | DRUKZ | KOFRA");
    // Before: "  row 6: [ ] | RVAA01 | 200 | K004" and "  row 5: [ ] | RVAA01 | 100 | PR00 | X".
    expect(out).toContain("  row 5: [ ] | RVAA01 | 100 | PR00 | X | ");
    expect(out).toContain("  row 6: [ ] | RVAA01 | 200 | K004 |  | ");
    expect(out).toContain("  row 7: [ ] | RVAA01 | 300 | ERL |  | X");
    // KOFRA is blank in every row shown: no row is written up to it.
    expect(out.filter((l) => /^ {2}row [567]: /.test(l)).every((l) => cellsOf(l).length === 6)).toBe(true);
  });

  test("a read of rows and a row search write the same lines, and a search by a blank trailing column finds them", async () => {
    const view = se16("V_T683V", T683V, T683V_ROWS);
    const src: RowSource = { scrollTo: async () => {}, block: async () => ({ block: view, screen: view }) };
    const out = (await readRows(src, "usr", 0, 20)).split("\n");
    expect(out).toContain("  row 3: [sel] | KALSM | STUNR | KSCHL | KOBLI | DRUKZ | KOFRA");
    expect(out).toContain("  row 6: [ ] | RVAA01 | 200 | K004 |  | ");
    const read = (f: number, t: number) => readRows(src, "usr", f, t);
    const drukz = await searchRows(read, "usr", "DRUKZ=X", 0, Number.MAX_SAFE_INTEGER);
    expect(drukz.found).toBe(1);
    expect(drukz.text).toContain("  row 7: [ ] | RVAA01 | 300 | ERL |  | X");
    expect(drukz.text).toContain("  row 3: [sel] | KALSM");
    const blank = await searchRows(read, "usr", "KOBLI=", 0, Number.MAX_SAFE_INTEGER);
    expect(blank.found).toBe(2);
    expect(blank.text).toContain("  row 6: [ ] | RVAA01 | 200 | K004 |  | ");
  });

  test("the first column's search still sets the row's selection box apart: [sel] names no column (SAP-198)", async () => {
    // Review of #246: "[sel] {1}" became a title from column 1 to 3, the box at 1 was no longer left of every title,
    // and "MANDT=" answered rows "not compared ... lies across columns MANDT and [sel]" instead of no row matches.
    const ZBUY: [number, string][] = [[3, "MANDT"], [9, "GROUP"], [15, "NAME"]];
    const rows = Array.from({ length: 8 }, (_, i): [number, string][] => [[3, "100"], [9, `00${i}`], [15, `Name ${i}`]]);
    const view = se16("ZBUY", ZBUY, rows);
    expect(compact(view)).toContain("  row 3: [sel] | MANDT | GROUP | NAME");
    const src: RowSource = { scrollTo: async () => {}, block: async () => ({ block: view, screen: view }) };
    const read = (f: number, t: number) => readRows(src, "usr", f, t);
    for (const q of ["MANDT=", "MANDT=900", "MANDT=X"]) {
      const r = await searchRows(read, "usr", q, 0, Number.MAX_SAFE_INTEGER);
      expect(r.found, q).toBe(0);
      expect(r.text, q).toContain("(all rows read)");
      expect(r.text, q).not.toContain("not compared");
      expect(r.text, q).not.toContain("lies across");
    }
    expect((await searchRows(read, "usr", "MANDT=100", 0, Number.MAX_SAFE_INTEGER)).found).toBe(8);
    expect((await searchRows(read, "usr", "GROUP=003", 0, Number.MAX_SAFE_INTEGER)).found).toBe(1);
  });
});

/**
 * A `<column>=<value>` term on a classic list whose header lines sit above its heading (SE16's "Table:" and
 * "Displayed Fields:", SM37's selection). Each header cell was taken for a column too: "T024 {16}" cut the column
 * at 15 to one character, its values went to the header's "column", and the term answered "no row matches … (all
 * rows read)" with the value on screen (release check 0.8.0, SAP-198). Every case now matches or says what it could
 * not compare. Synthetic lists in the form the reads write them.
 */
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
