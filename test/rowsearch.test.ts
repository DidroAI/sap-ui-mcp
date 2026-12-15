/**
 * sap_look with "id" and "query" on a control with rows: every row searched, not only those in view (SAP-137). In
 * OBA4 the agent read the 9 rows in view of 260, saw one entry for company code 1000 and answered that it had only
 * that one (bench 2026-12-15); the others were further down. Synthetic tables.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { compact } from "../src/core/compact.js";
import { policyFromEnv } from "../src/core/guard.js";
import { readRows, type RowSource } from "../src/core/rows.js";
import { searchRows, termsOf } from "../src/core/rowsearch.js";
import type { LookOptions } from "../src/core/types.js";
import { createServer } from "../src/server.js";
import { FakeSurface } from "./fakes.js";

const FRAME = ["TRANSACTION ZTOL  PROGRAM SAPLZTOL  SCREEN 100", 'WINDOW wnd[0]  "Display View "Tolerance Groups": Overview"'];
const T = "wnd[0]/usr/tblSAPLZTOLTCTRL_ZTOL";

/** Groups by company code, sorted by group as a maintenance view sorts them: the blank group first. */
const ENTRIES: [string, string][] = [
  ...Array.from({ length: 200 }, (_, i): [string, string] => ["", i === 0 ? "0001" : String(990 + i * 10)]),
  ...Array.from({ length: 30 }, (_, i): [string, string] => ["AB", String(3000 + i)]),
  ["G1", "1000"],
  ...Array.from({ length: 28 }, (_, i): [string, string] => ["G2", String(4000 + i)]),
  ["G9", "1000"],
];
const COUNT = ENTRIES.length; // 260
const ROWS = 268; // with the blank lines a maintenance view adds

/** A table control of ROWS rows, 9 in view, as SAP GUI's reader writes it; it scrolls as asked. */
function table(): RowSource & { scrolls: number[]; screen: () => string } {
  let first = 0;
  const scrolls: number[] = [];
  const screen = () =>
    [
      ...FRAME,
      `${T}  table  rows ${ROWS} (visible 9${first ? `, first ${first}` : ""}); rows can be selected; columns: Group | Company Code`,
      ...Array.from({ length: 9 }, (_, r) => {
        const [g, c] = ENTRIES[first + r] ?? ["", ""];
        return [`${T}/txtZTOL-GROUP[0,${r}]  field   = "${g}"  (read-only)`, `${T}/ctxtZTOL-BUKRS[1,${r}]  field   = "${c}"  (read-only)`];
      }).flat(),
      "wnd[0]/usr/btnVIM_POSI_PUSH  button  Position...",
      `wnd[0]/usr/txtVIM_POSITION_INFO  field   = "Entry ${first + 1} of ${COUNT}"  (read-only)`,
    ].join("\n");
  return {
    scrolls,
    screen,
    scrollTo: async (row) => {
      scrolls.push(row);
      first = Math.max(0, Math.min(row, ROWS - 9));
    },
    block: async () => {
      const s = screen();
      const block = s.split("\n").filter((l) => !l.startsWith("wnd[0]/usr/btn") && !l.startsWith("wnd[0]/usr/txtVIM")).join("\n");
      return { block, screen: s };
    },
  };
}

const reader = (src: RowSource) => (from: number, to: number) => readRows(src, T, from, to, undefined, undefined);
const rowsOf = (text: string) => text.split("\n").filter((l) => /^ {2}row \d+/.test(l));

describe("the view of a table control says which rows it does not show (SAP-137, SAP-141)", () => {
  test("9 rows of 260 in view: the rows below, the call that reads them, and SAP's own count next to the table's", () => {
    const out = compact(table().screen()).split("\n");
    const at = out.findIndex((l) => l.startsWith("  row 8: "));
    expect(out[at + 1]).toBe(
      `  (rows 0 to 8 of 260 shown; 9 to 259 below: sap_look {"id":"tblSAPLZTOLTCTRL_ZTOL","rows":"9-208"} reads them, "query":"<column>=<value>" in place of "rows" finds rows in all; SAP counts 260 entries ("Entry 1 of 260"), the other 8 rows are blank)`,
    );
  });
  test("all entries in view, blank lines below them: SAP's count, and no rows said to be below", () => {
    const view = [...FRAME, `${T}  table  rows 21 (visible 18); columns: Client | Name`, ...["000", "001", "066", "800"].flatMap((c, r) => [`${T}/txtT0-MANDT[0,${r}]  field   = "${c}"  (read-only)`, `${T}/txtT0-NAME[1,${r}]  field   = "N${c}"  (read-only)`]), ...Array.from({ length: 14 }, (_, k) => `${T}/txtT0-MANDT[0,${k + 4}]  field   = ""  (read-only)`), "wnd[0]/usr/txtVIM_POSITION_INFO  label  Entry 1 of 4"].join("\n");
    const out = compact(view).split("\n");
    expect(out).toContain('  (SAP counts 4 entries ("Entry 1 of 4"): rows 0 to 3; the other 17 rows are blank)');
    expect(out.join("\n")).not.toContain("below");
  });
  test("SAP's count with separators (\"Eintrag 1 von 13.489\") is a number", () => {
    const view = [...FRAME, `${T}  table  rows 13498 (visible 2); columns: A`, `${T}/txtZ-A[0,0]  field   = "x"  (read-only)`, `${T}/txtZ-A[0,1]  field   = "y"  (read-only)`, 'wnd[0]/usr/txtVIM_POSITION_INFO  field   = "Eintrag 1 von 13.489"  (read-only)'].join("\n");
    expect(compact(view)).toContain('  (rows 0 to 1 of 13489 shown; 2 to 13488 below: sap_look {"id":"tblSAPLZTOLTCTRL_ZTOL","rows":"2-201"} reads them, "query":"<column>=<value>" in place of "rows" finds rows in all; SAP counts 13489 entries ("Eintrag 1 von 13.489"), the other 9 rows are blank)');
  });
  test("a table whose rows are all in view gets no line", () => {
    const view = [...FRAME, `${T}  table  rows 2 (visible 9); columns: A`, `${T}/txtZ-A[0,0]  field   = "x"  (read-only)`, `${T}/txtZ-A[0,1]  field   = "y"  (read-only)`].join("\n");
    expect(compact(view).split("\n").at(-1)).toBe("  row 1: A=y");
  });
});

describe("searchRows: the rows of a control that match, among all of them", () => {
  test('"<column>=<value>" by field name: every row of company code 1000, far below the rows in view, with their numbers', async () => {
    const src = table();
    const r = await searchRows(reader(src), T, "BUKRS=1000", 0, Number.MAX_SAFE_INTEGER);
    expect(rowsOf(r.text)).toEqual(["  row 1: Company Code=1000", "  row 230: Group=G1; Company Code=1000", "  row 259: Group=G9; Company Code=1000"]);
    expect(r.found).toBe(3);
    expect(r.text).toContain('(QUERY "BUKRS=1000": 3 rows match among rows 0 to 259 (all rows read); the table is now scrolled there. Rows 260 to 267 hold nothing: SAP counts 268 rows in this table, blank lines included.');
  });
  test("by title, any case; a value with * for any text; two terms with |", async () => {
    const byTitle = await searchRows(reader(table()), T, "company code=1000", 0, Number.MAX_SAFE_INTEGER);
    expect(byTitle.found).toBe(3);
    const wild = await searchRows(reader(table()), T, "Group=G*", 0, Number.MAX_SAFE_INTEGER);
    expect(wild.found).toBe(30);
    // A blank cell is the empty value: the blank group's 200 entries.
    expect((await searchRows(reader(table()), T, "Group=", 0, Number.MAX_SAFE_INTEGER)).found).toBe(200);
    const either = await searchRows(reader(table()), T, "Group=G1|Group=G9", 0, Number.MAX_SAFE_INTEGER);
    expect(rowsOf(either.text)).toEqual(["  row 230: Group=G1; Company Code=1000", "  row 259: Group=G9; Company Code=1000"]);
  });
  test("a column value is the whole cell: 1000 is not 10000", async () => {
    const r = await searchRows(reader(table()), T, "BUKRS=100", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(0);
    expect(r.text).toContain('(QUERY "BUKRS=100": no row matches among rows 0 to 259');
  });
  test("a plain text matches the rows that hold it; a column the control does not have is said, and searched as text", async () => {
    const text = await searchRows(reader(table()), T, "G9", 0, Number.MAX_SAFE_INTEGER);
    expect(rowsOf(text.text)).toEqual(["  row 259: Group=G9; Company Code=1000"]);
    const none = await searchRows(reader(table()), T, "Plant=1000", 0, Number.MAX_SAFE_INTEGER);
    expect(none.text).toContain(`No column Plant in ${T}: searched as text in the whole row.`);
  });
  test("a range: only those rows searched", async () => {
    const r = await searchRows(reader(table()), T, "BUKRS=1000", 200, 239);
    expect(rowsOf(r.text)).toEqual(["  row 230: Group=G1; Company Code=1000"]);
    expect(r.text).toContain("(QUERY \"BUKRS=1000\": 1 row matches among rows 200 to 239 of 268;");
    expect(r.text).not.toContain("searches on");
  });
  test("a long control is searched SEARCH_ROWS rows at a time: the answer says where it stopped and how to go on", async () => {
    let first = 0;
    const total = 5000;
    const src: RowSource = {
      scrollTo: async (row) => {
        first = Math.min(row, total - 20);
      },
      block: async () => {
        const block = ["TRANSACTION ZG  PROGRAM ZG  SCREEN 1", 'WINDOW wnd[0]  "G"', `wnd[0]/usr/cntlG/shellcont/shell  grid  ${total} rows; columns: VKORG=Sales Org. | KSCHL=Condition`, ...Array.from({ length: 20 }, (_, i) => `  row ${first + i}: ${(first + i) % 100 === 7 ? "1710" : "1010"} | PR00`)].join("\n");
        return { block, screen: block };
      },
    };
    const r = await searchRows((f, t) => readRows(src, "cntlG/shellcont/shell", f, t), "cntlG/shellcont/shell", "VKORG=1710", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(10);
    expect(rowsOf(r.text)[0]).toBe("  row 7: 1710 | PR00");
    // With "cols", only those columns, and the head says which.
    const some = await searchRows((f, t) => readRows(src, "cntlG/shellcont/shell", f, t), "cntlG/shellcont/shell", "VKORG=1710", 0, 99, ["KSCHL"]);
    expect(rowsOf(some.text)).toEqual(["  row 7: PR00"]);
    expect(some.text).toContain("columns: KSCHL=Condition  (1 of 2 columns)");
    expect(r.text).toContain('among rows 0 to 999 of 5000; the control is now scrolled there. sap_look {"id":"cntlG/shellcont/shell","query":"VKORG=1710","rows":"1000-1999"} searches on.');
  });
  test("a list with its heading among its rows (SE16 on Web GUI, all rows shown): a column named by the heading", async () => {
    const lines = [
      ["MANDT", "BUKRS", "MKOAR"],
      ["100", "7000", "+"],
      ["100", "7000", "D"],
      ["100", "7100", "D"],
    ].flatMap((cells, i) => cells.map((t, k) => `wnd[0]/usr/lbl[${[3, 9, 15][k]},${3 + i}]  label  ${t}`));
    const block = ["TRANSACTION SE16  PROGRAM SAPMSSY0  SCREEN 120", 'WINDOW wnd[0]  "Data Browser"', "wnd[0]/usr  list  all rows shown", ...lines].join("\n");
    const src: RowSource = { scrollTo: async () => {}, block: async () => ({ block, screen: block }) };
    const r = await searchRows((f, t) => readRows(src, "usr", f, t), "usr", "MKOAR=D", 0, Number.MAX_SAFE_INTEGER);
    expect(rowsOf(r.text)).toEqual(["  row 3: MANDT {3} | BUKRS {9} | MKOAR {15}", "  row 5: 100 {3} | 7000 {9} | D {15}", "  row 6: 100 {3} | 7100 {9} | D {15}"]);
    expect(r.found).toBe(2);
    // An empty value: the lines of values with no cell in the column, not the list's header line (live SE16 T001B).
    const header = ["wnd[0]/usr/lbl[0,0]  label  Table:", "wnd[0]/usr/lbl[16,0]  label  T001B"];
    const withHeader = ["TRANSACTION SE16  PROGRAM SAPMSSY0  SCREEN 120", 'WINDOW wnd[0]  "Data Browser"', "wnd[0]/usr  list  all rows shown", ...header, ...lines.filter((l) => !l.includes("label  +"))].join("\n");
    const src2: RowSource = { scrollTo: async () => {}, block: async () => ({ block: withHeader, screen: withHeader }) };
    const blank = await searchRows((f, t) => readRows(src2, "usr", f, t), "usr", "MKOAR=", 0, Number.MAX_SAFE_INTEGER);
    expect(rowsOf(blank.text)).toEqual(["  row 3: MANDT {3} | BUKRS {9} | MKOAR {15}", "  row 4: 100 {3} | 7000 {9}"]);
  });
  test("the terms of a query", () => {
    expect(termsOf('"BUKRS = 1000" | Tol.gr=')).toEqual([
      { col: "BUKRS", value: "1000", text: "BUKRS = 1000" },
      { col: "Tol.gr", value: "", text: "Tol.gr=" },
    ]);
    expect(termsOf("2600")).toEqual([{ text: "2600" }]);
  });
});

describe("sap_look with id and query reads past the rows in view, and acts on nothing", () => {
  test("a table control: the rows that match, among all its rows", async () => {
    const src = table();
    const gui = new FakeSurface("sapgui");
    // The fake reads rows from the synthetic table as SAP GUI's driver does (core/rows.ts readRows): a promise in its place.
    const lookId = (o: LookOptions) => (o.rows ? src.block().then((before) => readRows(src, T, o.rows?.from ?? 0, o.rows?.to ?? 0, undefined, before)) : compact(src.screen()));
    gui.add({ id: "sapgui:/app/con[0]/ses[0]", system: "XYZ", transaction: "ZTOL" }, { view: compact(src.screen()), lookId: lookId as unknown as (o: LookOptions) => string });
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [gui], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = (await client.callTool({ name: "sap_look", arguments: { id: "tblSAPLZTOLTCTRL_ZTOL", query: "BUKRS=1000" } })) as { isError?: boolean; content: { text: string }[] };
    expect(r.isError).toBeFalsy();
    expect(r.content[0]?.text).toContain("  row 259: Group=G9; Company Code=1000");
    expect(r.content[0]?.text).toContain("3 rows match among rows 0 to 259 (all rows read); the table is scrolled back to row 0, as it was.");
    // Not the rows a read of 200 rows on skips past: a search reads them all (live OBA4, 2026-12-15).
    expect(r.content[0]?.text).not.toContain("The screen showed rows up to");
    // Reads of rows, nothing acted.
    expect(gui.log.filter((l) => l.op === "look" && l.options?.rows).length).toBe(2);
    expect(gui.acts()).toEqual([]);
  });
});
