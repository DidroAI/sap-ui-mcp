/**
 * sap_look with "id" and "query" on a control with rows: every row searched, not only those in view (SAP-137). In
 * OBA4 the agent read the 9 rows in view of 260, saw one entry for company code 1000 and answered that it had only
 * that one (bench 2026-12-15); the others were further down. Synthetic tables.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { compact } from "../../src/view/compact.js";
import { searchView } from "../../src/view/query.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { readRows, type RowSource } from "../../src/view/rows.js";
import { VIEW_BUDGET } from "../../src/core/reads.js";
import { hasRows, SHOWN_ROWS, searchRows, termsOf } from "../../src/view/rowsearch.js";
import type { LookOptions } from "../../src/core/types.js";
import { connect } from "../../src/sdk/session.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";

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
  test('no entries ("Entry 0 of 0"): every row is blank, not "rows 0 to -1"', () => {
    const view = [...FRAME, `${T}  table  rows 17 (visible 17); columns: Client | Name`, ...Array.from({ length: 17 }, (_, k) => `${T}/txtT0-MANDT[0,${k}]  field   = ""  (read-only)`), 'wnd[0]/usr/txtVIM_POSITION_INFO  field   = "Entry 0 of 0"  (read-only)'].join("\n");
    const out = compact(view);
    expect(out).not.toContain("-1");
    expect(out).toContain('(SAP counts no entries ("Entry 0 of 0"): all 17 rows are blank)');
  });
  test("SAP's count with separators (\"Eintrag 1 von 13.489\") is a number", () => {
    const view = [...FRAME, `${T}  table  rows 13498 (visible 2); columns: A`, `${T}/txtZ-A[0,0]  field   = "x"  (read-only)`, `${T}/txtZ-A[0,1]  field   = "y"  (read-only)`, 'wnd[0]/usr/txtVIM_POSITION_INFO  field   = "Eintrag 1 von 13.489"  (read-only)'].join("\n");
    expect(compact(view)).toContain('  (rows 0 to 1 of 13489 shown; 2 to 13488 below: sap_look {"id":"tblSAPLZTOLTCTRL_ZTOL","rows":"2-201"} reads them, "query":"<column>=<value>" in place of "rows" searches 1,000 rows a call; SAP counts 13489 entries ("Eintrag 1 von 13.489"), the other 9 rows are blank)');
  });
  test("a maintenance view of 13,498 entries with Position: the batch that goes to a key, and what a query reads a call (M5, 2026-12-22)", () => {
    const V = "wnd[0]/usr/tblSAPL0VTCTCTRL_V_T184";
    const view = [
      "TRANSACTION VOV4  PROGRAM SAPL0VTC  SCREEN 100",
      'WINDOW wnd[0]  "Display View "Assignment of Item Categories": Overview"',
      `${V}  table  rows 13506 (visible 2); columns: SaTy | ItCa`,
      `${V}/ctxtV_T184-AUART[0,0]  field   = "AA"  (read-only)`,
      `${V}/ctxtV_T184-PSTYV[1,0]  field   = "TAN"  (read-only)`,
      `${V}/ctxtV_T184-AUART[0,1]  field   = "AA"  (read-only)`,
      `${V}/ctxtV_T184-PSTYV[1,1]  field   = "TAS"  (read-only)`,
      "wnd[0]/usr/btnVIM_POSI_PUSH  button  Position...",
      'wnd[0]/usr/txtVIM_POSITION_INFO  field   = "Entry 1 of 13,498"  (read-only)',
    ].join("\n");
    const note = compact(view).split("\n").find((l) => l.startsWith("  (rows 0 to 1"));
    expect(note).toBe(
      '  (rows 0 to 1 of 13498 shown; 2 to 13497 below: sap_look {"id":"tblSAPL0VTCTCTRL_V_T184","rows":"2-201"} reads them, "query":"<column>=<value>" in place of "rows" searches 1,000 rows a call; Position goes to a key at once: sap_act {"actions":[{"do":"press","id":"btnVIM_POSI_PUSH"},{"do":"set","id":"ctxtSVALD-VALUE[0,21]","value":"<first key>"},{"do":"key","key":"Enter"}]}; SAP counts 13498 entries ("Entry 1 of 13,498"), the other 8 rows are blank)',
    );
    // No Position button: no Position, and still what a query reads a call.
    const without = compact(view.split("\n").filter((l) => !l.includes("VIM_POSI_PUSH")).join("\n"));
    expect(without).not.toContain("Position");
    expect(without).toContain('"query":"<column>=<value>" in place of "rows" searches 1,000 rows a call');
  });
  test("a table that one search reads whole keeps \"finds rows in all\", Position or not", () => {
    expect(compact(table().screen())).toContain('"query":"<column>=<value>" in place of "rows" finds rows in all');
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
    // Not "10 rows match" alone: the rows not searched yet, and the call that searches on (SAP-145).
    expect(r.text).toContain('10 rows match in rows 0 to 999 of 5000, not all searched: rows 1000 to 4999 are not searched yet, sap_look {"id":"cntlG/shellcont/shell","query":"VKORG=1710","rows":"1000-1999"} searches on. The control is now scrolled there.');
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
    expect(rowsOf(r.text)).toEqual(["  row 3: MANDT | BUKRS | MKOAR", "  row 5: 100 | 7000 | D", "  row 6: 100 | 7100 | D"]);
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
    // The fake reads rows from the synthetic table as SAP GUI's driver does (view/rows.ts readRows): a promise in its place.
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

/** A Web GUI tree of `count` nodes that shows 30: its head says which rows are on screen, of how many. */
function bigTree(count: number): RowSource {
  let first = 0;
  const TR = "wnd[0]/usr/cntlTREE/shellcont/shell";
  return {
    scrollTo: async (row) => {
      first = Math.max(0, Math.min(row, count - 30));
    },
    block: async () => {
      const block = [...FRAME, `${TR}  tree  30 nodes shown of ${count} (rows ${first} to ${first + 29} on screen; scroll for the others; an action on any node scrolls to it)`, ...Array.from({ length: 30 }, (_, i) => `  Node${first + i}  {node K${first + i}}`)].join("\n");
      return { block, screen: block };
    },
  };
}

describe("searchRows reads a control to its end, not to a short part (review of SAP-137)", () => {
  const TR = "cntlTREE/shellcont/shell";
  test("a tree of 900 nodes: a node past the first 200 is found, from 0 and in a range from 200", async () => {
    const src = bigTree(900);
    const read = (f: number, t: number) => readRows(src, TR, f, t);
    const far = await searchRows(read, TR, "Node850", 0, Number.MAX_SAFE_INTEGER);
    expect(far.found).toBe(1);
    expect(far.text).toContain("  Node850  {node K850}");
    expect(far.text).toContain('(QUERY "Node850": 1 row matches among rows 0 to 899 (all rows read);');
    const range = await searchRows(read, TR, "Node250", 200, 400);
    expect(range.found).toBe(1);
    expect(range.text).toContain("  Node250  {node K250}");
    expect(range.text).toContain("1 row matches among rows 200 to 400 of 900");
  });
  test("a table control with blank rows where a part ends (198-199): the rows after them are searched", async () => {
    let first = 0;
    const cell = (n: number) => (n === 198 || n === 199 ? "" : n === 250 ? "HIT" : `V${n}`);
    const src: RowSource = {
      scrollTo: async (row) => {
        first = Math.max(0, Math.min(row, 300 - 9));
      },
      block: async () => {
        const block = [...FRAME, `${T}  table  rows 300 (visible 9${first ? `, first ${first}` : ""}); columns: A`, ...Array.from({ length: 9 }, (_, r) => `${T}/txtZ-A[0,${r}]  field   = "${cell(first + r)}"  (read-only)`)].join("\n");
        return { block, screen: block };
      },
    };
    const r = await searchRows(reader(src), T, "A=HIT", 0, Number.MAX_SAFE_INTEGER);
    expect(rowsOf(r.text)).toEqual(["  row 250: A=HIT"]);
    expect(r.text).toContain("1 row matches among rows 0 to 299 (all rows read)");
  });
  test("a list of 450 lines with a blank line 199: the lines after it are searched", async () => {
    const lines = Array.from({ length: 450 }, (_, i) => (i === 199 ? [] : [`wnd[0]/usr/lbl[3,${i}]  label  ${i === 300 ? "HIT" : `L${i}`}`])).flat();
    const block = ["TRANSACTION ZL  PROGRAM ZL  SCREEN 120", 'WINDOW wnd[0]  "List"', "wnd[0]/usr  list  all rows shown", ...lines].join("\n");
    const src: RowSource = { scrollTo: async () => {}, block: async () => ({ block, screen: block }) };
    const r = await searchRows((f, t) => readRows(src, "usr", f, t), "usr", "HIT", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(1);
    expect(rowsOf(r.text)).toEqual(["  row 300: HIT {3}"]);
    expect(r.text).toContain("(all rows read)");
  });
  test("a Web Dynpro table: a column named in its head (\"Company Code=1000\")", async () => {
    const WD = "tbl_cc";
    const row = (i: number) => `  row ${i}: ${i === 30 || i === 41 ? "1000" : String(2000 + i)} | Name ${i}${i === 41 ? "  (selected)" : ""}`;
    const read = async (f: number, t: number) => [`WEBDYNPRO /ZT/APP  SYSTEM XYZ`, 'WINDOW main  "Company Codes"', `${WD}  table  "Codes"  rows 50 (visible 10); columns: Company Code | Name`, ...Array.from({ length: 50 }, (_, i) => i).filter((i) => i >= f && i <= t).map(row), `  (rows ${f} to ${Math.min(t, 49)} of 50)`].join("\n");
    const r = await searchRows(read, WD, "Company Code=1000", 0, Number.MAX_SAFE_INTEGER);
    expect(rowsOf(r.text)).toEqual(["  row 30: 1000 | Name 30", "  row 41: 1000 | Name 41  (selected)"]);
    expect(r.text).toContain("2 rows match among rows 0 to 49 (all rows read)");
    // A column it does not have: said, and searched as text.
    expect((await searchRows(read, WD, "Plant=1000", 0, Number.MAX_SAFE_INTEGER)).text).toContain(`No column Plant in ${WD}`);
  });
  test("a list whose heading is a line of it, searched from past the heading: the heading is read apart", async () => {
    const data = Array.from({ length: 400 }, (_, i) => [`wnd[0]/usr/lbl[3,${i + 1}]  label  100`, `wnd[0]/usr/lbl[9,${i + 1}]  label  ${i % 50 === 0 ? "1000" : "2000"}`]).flat();
    const block = ["TRANSACTION SE16  PROGRAM SAPMSSY0  SCREEN 120", 'WINDOW wnd[0]  "Data Browser"', "wnd[0]/usr  list  all rows shown", "wnd[0]/usr/lbl[3,0]  label  MANDT", "wnd[0]/usr/lbl[9,0]  label  BUKRS", ...data].join("\n");
    const src: RowSource = { scrollTo: async () => {}, block: async () => ({ block, screen: block }) };
    const r = await searchRows((f, t) => readRows(src, "usr", f, t), "usr", "BUKRS=1000", 300, 400);
    expect(r.text).not.toContain("No column");
    expect(rowsOf(r.text)).toContain("  row 0: MANDT {3} | BUKRS {9}");
    expect(rowsOf(r.text).filter((l) => !l.includes("MANDT"))).toEqual(["  row 301: 100 {3} | 1000 {9}", "  row 351: 100 {3} | 1000 {9}"]);
  });
});

describe("a broad match stays in the budget of a view (review of SAP-137)", () => {
  /** A grid of 5,000 rows with 16 columns, all with "PR00". */
  function wide(): RowSource {
    let first = 0;
    const cols = Array.from({ length: 16 }, (_, k) => `C${k}=Column ${k}`).join(" | ");
    return {
      scrollTo: async (row) => {
        first = Math.min(row, 5000 - 20);
      },
      block: async () => {
        const block = ["TRANSACTION ZG  PROGRAM ZG  SCREEN 1", 'WINDOW wnd[0]  "G"', `wnd[0]/usr/cntlG/shellcont/shell  grid  5000 rows; columns: ${cols}`, ...Array.from({ length: 20 }, (_, i) => `  row ${first + i}: PR00 | ${Array.from({ length: 15 }, (_, k) => `value ${k} of row ${first + i}`).join(" | ")}`)].join("\n");
        return { block, screen: block };
      },
    };
  }
  test("1,000 rows that match: the count, the first ones shown, the call that shows the others", async () => {
    const src = wide();
    const G = "cntlG/shellcont/shell";
    const r = await searchRows((f, t) => readRows(src, G, f, t), G, "PR00", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(1000);
    expect(r.text.length).toBeLessThanOrEqual(VIEW_BUDGET);
    const shown = rowsOf(r.text);
    expect(shown.length).toBeLessThanOrEqual(SHOWN_ROWS);
    const lastShown = Number(/row (\d+)/.exec(shown.at(-1) ?? "")?.[1]);
    expect(r.text).toContain(`1000 rows match (the first ${shown.length} shown, to row ${lastShown}) in rows 0 to 999 of 5000, not all searched: rows 1000 to 4999`);
    expect(r.text).toContain(`sap_look {"id":"${G}","query":"PR00","rows":"${lastShown + 1}-${lastShown + 1000}"} shows the others; "cols" keeps fewer columns.`);
  });
  test("the call that searches on keeps cols and the end asked for", async () => {
    const src = wide();
    const G = "cntlG/shellcont/shell";
    const r = await searchRows((f, t) => readRows(src, G, f, t), G, "C0=nothing", 0, 1499, ["C1"]);
    expect(r.text).toContain(`sap_look {"id":"${G}","query":"C0=nothing","cols":"C1","rows":"1000-1499"} searches on.`);
  });
});

describe("query with an id of a control without rows: its view searched, as before", () => {
  test("the menu bar and a dropdown: the lines that hold the text, and no read of rows", async () => {
    const gui = new FakeSurface("webgui");
    const lookId = (o: LookOptions) =>
      o.id === "mbar"
        ? ["mbar  menubar", "  Edit  {menu[1]}", "    Select All  {menu[1]/menu[0]}", "    Find  {menu[1]/menu[4]}", "  Goto  {menu[2]}", "    Back  {menu[2]/menu[0]}"].join("\n")
        : ['wnd[0]/usr/cmbVKORG  dropdown  Sales Org. = "1010"  4 options: 1010 Germany, 1710 USA, 2910 India, 3010 Canada'].join("\n");
    gui.add({ id: "chrome:1", system: "XYZ", transaction: "VA01" }, { view: "TRANSACTION VA01\nwnd[0]/usr/cmbVKORG  dropdown  Sales Org. = \"1010\"", lookId });
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [gui], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => ((await client.callTool({ name: "sap_look", arguments: args })) as { content: { text: string }[] }).content[0]?.text ?? "";
    const menu = await call({ id: "mbar", query: "Find" });
    expect(menu).toContain("Find  {menu[1]/menu[4]}");
    expect(menu).not.toContain("Back");
    expect(menu).not.toContain("among rows");
    const combo = await call({ id: "cmbVKORG", query: "1710" });
    expect(combo).toContain("1710 USA");
    expect(combo).not.toContain("among rows");
    expect(gui.log.some((l) => l.op === "look" && l.options?.rows)).toBe(false);
    expect(gui.acts()).toEqual([]);
  });
});

describe("the SDK's look with id, query and rows searches those rows, as sap_look does", () => {
  test("rows 200 to 239: the match there, with its number", async () => {
    const src = table();
    const gui = new FakeSurface("sapgui");
    const lookId = (o: LookOptions) => (o.rows ? src.block().then((before) => readRows(src, T, o.rows?.from ?? 0, o.rows?.to ?? 0, undefined, before)) : compact(src.screen()));
    gui.add({ id: "sapgui:/app/con[0]/ses[0]", system: "XYZ", transaction: "ZTOL" }, { view: compact(src.screen()), lookId: lookId as unknown as (o: LookOptions) => string });
    const sap = await connect({ surfaces: [gui], env: { SAP_WRITE: "off" } });
    const out = await sap.look({ id: "tblSAPLZTOLTCTRL_ZTOL", query: "BUKRS=1000", rows: { from: 200, to: 239 } });
    expect(rowsOf(out)).toEqual(["  row 230: Group=G1; Company Code=1000"]);
    expect(out).toContain('(QUERY "BUKRS=1000": 1 row matches among rows 200 to 239');
    expect(gui.acts()).toEqual([]);
    await sap.close();
  });
});

/**
 * A Web GUI table control of 75 columns that draws 13 at a time (0 and 1 fixed, then 11 from `start`), as MIGO's
 * item table does: Web GUI draws only the columns in view, and no cell in a blank line. `items` are the rows that hold
 * something; the others are blank. A read with "cols" scrolls sideways to them first (surfaces/webgui/lists.ts columnsIntoView),
 * unless `fixed` (a Web GUI that does not let the server scroll).
 */
const MIGO = "wnd[0]/usr/subITEMS/tblSAPLMIGOTV_GOITEM";
const MIGO_TITLES = Array.from({ length: 75 }, (_, c) => (c === 0 ? "Line" : c === 1 ? "Mat. Short Text" : c === 3 ? "Qty in UnE" : c === 47 ? "Material" : c === 50 ? "Plant" : c === 70 ? "Vendor" : `Field ${c}`));
/** `still`: the table does not move down when scrolled (an error holds the screen), and sideways it does. */
function migo(items: Record<number, string>[], rows: number, visible: number, fixed = false, reach = 74, still = false) {
  let start = 2;
  let first = 0;
  const drawn = () => [0, 1, ...Array.from({ length: 11 }, (_, k) => start + k)];
  const screen = () =>
    [
      "TRANSACTION MIGO  PROGRAM SAPLMIGO  SCREEN 1  SYSTEM XYZ (800)",
      'WINDOW wnd[0]  "Goods Receipt Purchase Order 4500000001"',
      `${MIGO}  table  rows ${rows} (visible ${visible}${first ? `, first ${first}` : ""}); columns on screen: 0-1,${start}-${start + 10}; columns: ${MIGO_TITLES.join(" | ")}`,
      ...Array.from({ length: visible }, (_, r) => r)
        .filter((r) => items[first + r])
        .flatMap((r) => drawn().map((c) => `${MIGO}/txtGOITEM-F${c}[${c},${r}]  field  ${MIGO_TITLES[c]} = "${items[first + r]?.[c] ?? ""}"  (read-only)`)),
    ].join("\n");
  const src: RowSource = {
    scrollTo: async (row) => {
      if (fixed) return false;
      if (still) return;
      first = Math.max(0, Math.min(row, rows - visible));
    },
    block: async () => ({ block: screen(), screen: screen() }),
  };
  /** The columns `cols` names brought into view: the rightmost one out of view is the last drawn, or the first when to the left. */
  const sideways = (cols: string[]) => {
    if (fixed) return;
    const want = cols.map((c) => (/^\d+$/.test(c) ? Number(c) : MIGO_TITLES.findIndex((t) => t.toLowerCase() === c.toLowerCase()))).filter((c) => c >= 0);
    const out = want.filter((c) => !drawn().includes(c));
    if (!out.length) return;
    // A page sideways at a time, as Web GUI scrolls, until the rightmost one asked for is drawn.
    const target = Math.max(...out);
    for (let i = 0; i < 12 && !drawn().includes(target); i++) start = target > start + 10 ? Math.min(start + 11, reach - 10) : Math.max(2, start - 11);
  };
  const reads: (string[] | undefined)[] = [];
  const read = async (from: number, to: number, cols?: string[]) => {
    reads.push(cols);
    const before = { block: screen(), screen: screen() };
    if (cols?.length) sideways(cols);
    return readRows(fixed ? { ...src, stuck: () => true } : src, MIGO, from, to, cols, before);
  };
  return { read, reads, screen, start: () => start };
}
const ITEM: Record<number, string> = { 0: "1", 1: "Casings", 3: "20", 47: "100-100", 50: "1000" };

describe("a search reads the columns out of view too (SAP-150)", () => {
  test('MIGO, Material 100-100 in column 47 out of view: "100-100", "Material=100-100" and "Casings" each find item 1', async () => {
    for (const query of ["100-100", "Material=100-100", "material = 100-100", "Casings"]) {
      const t = migo([ITEM], 3, 3);
      const r = await searchRows(t.read, MIGO, query, 0, Number.MAX_SAFE_INTEGER);
      expect(r.found).toBe(1);
      expect(rowsOf(r.text)[0]).toStartWith("  row 0: Line=1; Mat. Short Text=Casings");
      expect(r.text).not.toContain("no row matches");
      expect(r.text).not.toContain("not all searched");
      if (query !== "Casings") expect(rowsOf(r.text)[0]).toContain("Material=100-100");
    }
  });
  test("a reader that cannot reach the columns out of view: not all searched, not \"(all rows read)\"", async () => {
    // The read without the columns out of view (as before): item 1 was not found, and the answer said all was read.
    const t = migo([ITEM], 3, 3);
    const inView = (f: number, to: number) => t.read(f, to);
    const r = await searchRows(inView, MIGO, "100-100", 0, Number.MAX_SAFE_INTEGER);
    // The reader that cannot reach columns: the answer is no longer "no row matches … (all rows read)".
    expect(r.text).not.toContain("(all rows read)");
    expect(r.text).toContain("no match in rows 0 to 0 of 3, not all searched: columns 13-74 are out of view and not searched");
  });
  test("a value in no column: no row matches, every column read, and the table scrolled back to the columns it showed", async () => {
    const t = migo([ITEM, { ...ITEM, 0: "2", 47: "200-200" }], 3, 3);
    const r = await searchRows(t.read, MIGO, "999-999", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(0);
    expect(r.text).toContain('(QUERY "999-999": no row matches among rows 0 to 1 (all rows read)');
    expect(r.text).not.toContain("not all searched");
    expect(r.text).not.toContain("sideways");
    expect(t.start()).toBe(2);
    // Reads of columns by number, all of those out of view, until none is left.
    expect(t.reads.filter((c) => c?.length).length).toBeGreaterThan(1);
    expect(t.reads.filter((c) => c?.length).length).toBeLessThanOrEqual(12);
  });
  test("two items, the second matches in column 50 only: that one, and no other", async () => {
    const t = migo([ITEM, { ...ITEM, 0: "2", 1: "Bolts", 47: "200-200", 50: "1710" }], 3, 3);
    const r = await searchRows(t.read, MIGO, "Plant=1710", 0, Number.MAX_SAFE_INTEGER);
    expect(rowsOf(r.text)).toEqual(["  row 1: Line=2; Mat. Short Text=Bolts; Qty in UnE=20; Plant=1710"]);
    const text = await searchRows(migo([ITEM, { ...ITEM, 0: "2", 1: "Bolts", 47: "200-200", 50: "1710" }], 3, 3).read, MIGO, "1710", 0, Number.MAX_SAFE_INTEGER);
    expect(text.found).toBe(1);
    expect(rowsOf(text.text)[0]).toContain("Plant=1710");
  });
  test("a Web GUI that does not let the server scroll: the columns out of view are said not searched, not called empty", async () => {
    const t = migo([ITEM], 3, 3, true);
    const r = await searchRows(t.read, MIGO, "100-100", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(0);
    expect(r.text).not.toContain("no row matches");
    expect(r.text).not.toContain("(all rows read)");
    expect(r.text).toContain("not all searched");
  });
  test("a long table: the columns out of view are read as far as a budget allows, the others said not searched", async () => {
    const items = Array.from({ length: 300 }, (_, i) => ({ ...ITEM, 0: String(i + 1) }));
    const t = migo(items, 300, 10);
    const r = await searchRows(t.read, MIGO, "999-999", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(0);
    expect(r.text).not.toContain("no row matches");
    expect(r.text).toMatch(/no match in rows 0 to 299 of 300, not all searched: columns 13-[\d,-]+ are out of view and not searched, "<column>=<value>" searches one by its title\./);
    // A column named by title is read whatever the budget: the match is found.
    const named = await searchRows(migo(items.map((x, i) => (i === 250 ? { ...x, 47: "999-999" } : x)), 300, 10).read, MIGO, "Material=999-999", 0, Number.MAX_SAFE_INTEGER);
    expect(named.found).toBe(1);
    expect(rowsOf(named.text)[0]).toStartWith("  row 250: Line=251;");
    expect(named.text).not.toContain("not all searched");
  });
  test("columns the table does not scroll to (MIGO past column 63): said not searched; the others searched", async () => {
    const r = await searchRows(migo([ITEM], 3, 3, false, 63).read, MIGO, "999-999", 0, Number.MAX_SAFE_INTEGER);
    expect(r.text).toContain('no match in rows 0 to 0 of 3, not all searched: columns 64-74 are out of view and not searched (the table did not scroll to all of them), "<column>=<value>" searches one by its title.');
    const found = await searchRows(migo([ITEM], 3, 3, false, 63).read, MIGO, "100-100", 0, Number.MAX_SAFE_INTEGER);
    expect(found.found).toBe(1);
    expect(found.text).toContain("1 row matches in rows 0 to 0 of 3, not all searched: columns 64-74");
  });
  test("a table scrolled sideways before the search: the columns to its left are searched too", async () => {
    const t = migo([ITEM], 3, 3);
    await t.read(0, 2, ["60"]);
    expect(t.start()).toBeGreaterThan(2);
    const r = await searchRows(t.read, MIGO, "Casings", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(1);
    expect(rowsOf(r.text)[0]).toContain("Mat. Short Text=Casings");
  });
  test("a row blank in the columns in view, with the value in a column out of view: found, with that cell", async () => {
    const t = migo([ITEM, { 50: "1710" }], 3, 3);
    const r = await searchRows(t.read, MIGO, "1710", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(1);
    expect(rowsOf(r.text)).toEqual(["  row 1: Plant=1710"]);
    const named = await searchRows(migo([ITEM, { 50: "1710" }], 3, 3).read, MIGO, "Plant=1710", 0, Number.MAX_SAFE_INTEGER);
    expect(rowsOf(named.text)).toEqual(["  row 1: Plant=1710"]);
  });
  test("the release check's repro: a read that gives only the columns in view, its legend without their numbers", async () => {
    // As 0.7.5's check wrote it (bench 2026-12-16): before, "no row matches … (all rows read)" for all three.
    const TBL = "tblSAPLMIGOTV_GOITEM";
    const read = async (from: number) =>
      [
        "TRANSACTION MIGO  PROGRAM SAPLMIGO  SCREEN 1  SYSTEM ABA (800)",
        'WINDOW wnd[0]  "Goods Receipt Purchase Order 4500019903"',
        `${TBL}  table  rows 3 (visible 3)  (cell id: <id>[col,row], e.g. btnGOITEM-ZEILE[0,0])`,
        '  columns: 0 Line=btnGOITEM-ZEILE (read-only), 1 Mat. Short Text=ctxtGOITEM-MAKTX (read-only), 4 Qty in UnE=txtGOITEM-ERFMG (read-only); 63 more to the right (set and sap_look reach them by "col"/"cols" title; or scroll "to":"right"): Material, Plant, ...',
        "  row 0: Line=1; Mat. Short Text=Casings; Qty in UnE=20",
        `  (rows ${from} to 0 of 3; the table is now scrolled there. Rows 1 to 2 hold nothing: SAP counts 3 rows in this table, blank lines included.)`,
      ].join("\n");
    for (const q of ["100-100", "Material=100-100"]) {
      const r = await searchRows(read, TBL, q, 0, 2);
      expect(r.text).not.toContain("no row matches");
      expect(r.text).not.toContain("(all rows read)");
    }
    // A text: the columns out of view not searched, and a read that reaches one without their numbers.
    const text = await searchRows(read, TBL, "100-100", 0, 2);
    expect(text.text).toContain(`not all searched: 63 columns are out of view and not searched, sap_look {"id":"${TBL}","cols":"<title>"} reads one by its title.`);
    // A column the legend names out of view: not read, said so; not "No column", nor the hint to do what was just done.
    const named = await searchRows(read, TBL, "Material=100-100", 0, 2);
    expect(named.text).toContain("not all searched: column Material is out of view and could not be read: not searched.");
    expect(named.text).not.toContain("No column");
    expect(named.text).not.toContain("searches one by its title");
    const casings = await searchRows(read, TBL, "Casings", 0, 2);
    expect(casings.found).toBe(1);
    // A column in view answers the term whole: nothing out of view to say.
    const line = await searchRows(read, TBL, "Line=1", 0, 2);
    expect(line.found).toBe(1);
    expect(line.text).not.toContain("out of view");
    expect(line.text).not.toContain("not all searched");
  });
  test('a column the table does not have ("Vendor X=1"): said, searched as text in every column', async () => {
    const t = migo([ITEM], 3, 3);
    const r = await searchRows(t.read, MIGO, "Nonsense=1", 0, Number.MAX_SAFE_INTEGER);
    expect(r.text).toContain(`No column Nonsense in ${MIGO}: searched as text in the whole row.`);
    expect(r.text).toContain("no row matches among rows 0 to 0 (all rows read)");
  });
  test("sap_look with id and query on Web GUI: the reads ask for the columns out of view, nothing is acted", async () => {
    const t = migo([ITEM], 3, 3);
    const gui = new FakeSurface("webgui");
    const lookId = (o: LookOptions) => (o.rows ? t.read(o.rows.from, o.rows.to, o.cols) : compact(t.screen()));
    gui.add({ id: "chrome:1", system: "XYZ", transaction: "MIGO" }, { view: compact(t.screen()), lookId: lookId as unknown as (o: LookOptions) => string });
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [gui], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = (await client.callTool({ name: "sap_look", arguments: { id: "tblSAPLMIGOTV_GOITEM", query: "100-100" } })) as { content: { text: string }[] };
    expect(r.content[0]?.text).toContain("Material=100-100");
    expect(r.content[0]?.text).toContain('(QUERY "100-100": 1 row matches among rows 0 to 0 (all rows read)');
    expect(gui.log.some((l) => l.op === "look" && (l.options?.cols?.length ?? 0) > 0)).toBe(true);
    expect(gui.acts()).toEqual([]);
  });
});

describe("a search that stops short still says, and searches, the columns out of view (review of SAP-150)", () => {
  const five = [ITEM, ITEM, ITEM, ITEM, ITEM];
  test("a table that scrolls neither way, 10 rows, 3 on show: the columns out of view said not searched, the rows not on show once", async () => {
    const r = await searchRows(migo(five, 10, 3, true).read, MIGO, "100-100", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(0);
    expect(r.text).toContain("no match in rows 0 to 2 of 10, not all searched: columns 13-74 are out of view and not searched");
    expect(r.text.split("Rows 3 to 9 are not on show").length).toBe(2);
    expect(r.text.split("Rows are numbered in the whole table").length).toBe(2);
    expect(r.text).not.toContain("rows 0 to 2 of 10;");
  });
  test("rows that do not scroll down, columns that scroll sideways: the rows on show searched in every column", async () => {
    // Before: "no match in rows 0 to 2 of 10 ... Rows 3 to 9 are not on show", and row 1 held the value in column 47.
    const items = five.map((x, i) => ({ ...x, 0: String(i + 1), 47: i === 1 ? "777" : "100-100" }));
    const t = migo(items, 10, 3, false, 74, true);
    const r = await searchRows(t.read, MIGO, "777", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(1);
    expect(rowsOf(r.text)[0]).toStartWith("  row 1: Line=2;");
    expect(rowsOf(r.text)[0]).toContain("Material=777");
    expect(r.text).toContain("1 row matches in rows 0 to 2 of 10, not all searched: Rows 3 to 9 are not read: SAP did not scroll the table there.");
    expect(r.text).not.toContain("out of view and not searched");
  });
  test("a table that scrolls neither way, a column named by title: not \"No column\", said not searched", async () => {
    const r = await searchRows(migo([ITEM], 3, 3, true).read, MIGO, "Material=100-100", 0, Number.MAX_SAFE_INTEGER);
    expect(r.text).not.toContain("No column");
    expect(r.text).toContain("no column Material among the columns read: not searched");
    expect(r.text).not.toContain("Column Material is not on show");
  });
  test("a column past where the table scrolls (Vendor, column 70; it stops at 63): out of view, not \"No column\"", async () => {
    const r = await searchRows(migo([ITEM], 3, 3, false, 63).read, MIGO, "Vendor=foo", 0, Number.MAX_SAFE_INTEGER);
    expect(r.text).toContain("column Vendor is out of view and could not be read: not searched");
    expect(r.text).not.toContain("No column");
    expect(r.text).not.toContain("searches one by its title");
  });
  test('"cols" with a column out of view that matched: that cell shown, and no word of a column missing', async () => {
    const both = await searchRows(migo([ITEM], 3, 3).read, MIGO, "100-100", 0, Number.MAX_SAFE_INTEGER, ["Line", "Material"]);
    expect(rowsOf(both.text)).toEqual(["  row 0: Line=1; Material=100-100"]);
    expect(both.text.toLowerCase()).not.toContain("no column");
    const one = await searchRows(migo([ITEM], 3, 3).read, MIGO, "Material=100-100", 0, Number.MAX_SAFE_INTEGER, ["Material"]);
    expect(rowsOf(one.text)).toEqual(["  row 0: Material=100-100"]);
    expect(one.text.toLowerCase()).not.toContain("no column");
  });
  test("the table not scrolled back: said, with the scroll that brings its first columns back", async () => {
    const t = migo([ITEM], 3, 3);
    // The read that scrolls back (by the first column it showed) leaves the table where it is.
    const read = (f: number, to: number, cols?: string[]) => (cols?.length === 1 && cols[0] === "2" ? t.read(f, to) : t.read(f, to, cols));
    const r = await searchRows(read, MIGO, "999-999", 0, Number.MAX_SAFE_INTEGER);
    expect(t.start()).toBeGreaterThan(2);
    expect(r.text).toContain(`The table is left scrolled sideways: sap_act {"do":"scroll","id":"${MIGO}","to":"leftmost"} brings its first columns back.`);
  });
});

describe("the view of MIGO's item table: blank lines on the screen are not rows below (SAP-150)", () => {
  test("3 rows, 3 in view, 1 item: no rows said to be below", () => {
    const out = compact(migo([ITEM], 3, 3).screen());
    expect(out).toContain("  row 0: Line=1; Mat. Short Text=Casings");
    expect(out).not.toContain("below");
    // The columns out of view, by number: "cols" and a search reach them.
    expect(out).toContain("62 more to the right (columns 13-74; ");
  });
  test("10 rows, 3 in view, 3 items: the rows below are still said", () => {
    const out = compact(migo([ITEM, ITEM, ITEM], 10, 3).screen());
    expect(out).toContain("3 to 9 below");
  });
});

describe("a search that could not read everything says what it did not, never \"no row matches\" alone (SAP-145)", () => {
  /** VOV4: 13,498 rows; the rows with "C" from row 4046. */
  function vov4(): RowSource {
    let first = 0;
    const total = 13498;
    return {
      scrollTo: async (row) => {
        first = Math.min(row, total - 20);
      },
      block: async () => {
        const block = ["TRANSACTION VOV4  PROGRAM SAPL0VTC  SCREEN 1", 'WINDOW wnd[0]  "Item Category Determination"', `wnd[0]/usr/cntlG/shellcont/shell  grid  ${total} rows; columns: AUART=SaTy | PSTYV=ItCa`, ...Array.from({ length: 20 }, (_, i) => `  row ${first + i}: ${first + i >= 4046 ? "OR" : "AA"} | TAN`)].join("\n");
        return { block, screen: block };
      },
    };
  }
  const G = "cntlG/shellcont/shell";
  test("no match in the first 1,000 of 13,498 rows: the rows not searched, and the call that searches on", async () => {
    const src = vov4();
    const r = await searchRows((f, t) => readRows(src, G, f, t), G, "AUART=OR", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(0);
    expect(r.text).not.toContain("no row matches");
    expect(r.text).toContain(`(QUERY "AUART=OR": no match in rows 0 to 999 of 13498, not all searched: rows 1000 to 13497 are not searched yet, sap_look {"id":"${G}","query":"AUART=OR","rows":"1000-1999"} searches on.`);
  });
  test("searched on from the call it names, to the part with the rows: they are found", async () => {
    const src = vov4();
    const r = await searchRows((f, t) => readRows(src, G, f, t), G, "AUART=OR", 4000, 4999);
    expect(r.found).toBe(954);
    expect(r.text).toContain("954 rows match");
  });
  test("a range asked for and searched whole: no word of rows not searched", async () => {
    const src = vov4();
    const r = await searchRows((f, t) => readRows(src, G, f, t), G, "AUART=OR", 0, 499);
    expect(r.text).toContain("no row matches among rows 0 to 499 of 13498");
    expect(r.text).not.toContain("not all searched");
  });
  test("rows SAP did not scroll to: not read, said, and no \"no row matches\"", async () => {
    let first = 0;
    const src: RowSource = {
      scrollTo: async () => false,
      stuck: () => true,
      block: async () => {
        const block = [...FRAME, `${T}  table  rows 300 (visible 9${first ? `, first ${first}` : ""}); columns: A`, ...Array.from({ length: 9 }, (_, r) => `${T}/txtZ-A[0,${r}]  field   = "V${first + r}"  (read-only)`)].join("\n");
        return { block, screen: block };
      },
    };
    first = 0;
    const r = await searchRows((f, t) => readRows(src, T, f, t), T, "A=HIT", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(0);
    expect(r.text).not.toContain("no row matches");
    expect(r.text).toContain("not all searched");
    expect(r.text).toContain("not on show: not read");
  });
});

describe("a grid whose view says the user's notation (NUMBERS line) is searched by its rows (SAP-146)", () => {
  /** SE16N on SAP GUI with a decimal comma: 499 rows, 25 in view; OBJEK S1SH in row 300. */
  function se16n(): RowSource & { screen: () => string } {
    let first = 0;
    const screen = () =>
      [
        "TRANSACTION SE16N  PROGRAM SAPLSE16N  SCREEN 200",
        'WINDOW wnd[0]  "AUSP: Display of Entries Found"',
        "wnd[0]/usr/cntlRESULT_LIST/shellcont/shell  grid  499 rows; columns: OBJEK=Object | ATWRT=Value | ATFLV=Value from",
        ...Array.from({ length: 25 }, (_, i) => `  row ${first + i}: ${first + i === 300 ? "S1SH" : `OBJ${first + i}`} | X | 1.250,50`),
      ].join("\n");
    return {
      screen,
      scrollTo: async (row) => {
        first = Math.min(row, 499 - 25);
      },
      block: async () => ({ block: screen(), screen: screen() }),
    };
  }
  test("the view of the grid alone has the NUMBERS line, and is a view with rows", () => {
    const v = compact(se16n().screen(), { dropdowns: false, maxChars: 0, screen: se16n().screen() });
    expect(v.split("\n")[1]).toStartWith("NUMBERS ");
    expect(hasRows(v)).toBe(true);
  });
  test('sap_look {"id":"shell","query":"OBJEK=S1SH"}: row 300 found, not "no line of 124 matches"', async () => {
    const src = se16n();
    const G = "wnd[0]/usr/cntlRESULT_LIST/shellcont/shell";
    const gui = new FakeSurface("sapgui");
    const lookId = (o: LookOptions) => (o.rows ? readRows(src, G, o.rows.from, o.rows.to, o.cols).then((t) => compact(t, { dropdowns: false, maxChars: 0 })) : compact(src.screen(), { dropdowns: false, maxChars: 0, screen: src.screen() }));
    gui.add({ id: "sapgui:/app/con[0]/ses[0]", system: "XYZ", transaction: "SE16N" }, { view: compact(src.screen()), lookId: lookId as unknown as (o: LookOptions) => string });
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [gui], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = (await client.callTool({ name: "sap_look", arguments: { id: "shell", query: "OBJEK=S1SH" } })) as { content: { text: string }[] };
    const text = r.content[0]?.text ?? "";
    expect(text).toContain("  row 300: S1SH | X | 1.250,50");
    expect(text).toContain('(QUERY "OBJEK=S1SH": 1 row matches among rows 0 to 498 (all rows read)');
    expect(text).not.toContain("no line of");
    expect(gui.acts()).toEqual([]);
  });
});

describe("a ticked checkbox is found, and a cell the search cannot read is never a \"no match\" (SAP-151)", () => {
  /** The release check's repro (V/08, procedure ZRVAGM): the read as Web GUI's view writes it. */
  const V08 = "tblSAPL080MTCTRL_V_T683S";
  const v08 = async (from: number) =>
    [
      "TRANSACTION V/08  PROGRAM SAPL080M  SCREEN 60  SYSTEM ABA (800)",
      'WINDOW wnd[0]  "Change View "Control": Overview"',
      `${V08}  table  rows 3 (visible 3) "Reference Step Overview"; rows can be selected  (cell id: <id>[col,row], e.g. txtV_T683S-STUNR[0,0])`,
      "  columns: 0 Step=txtV_T683S-STUNR (read-only), 1 Counter=txtV_T683S-ZAEHK (read-only), 2 CTyp=ctxtV_T683S-KSCHL, 6 Manual=chkV_T683S-KAUTO, 7 Required=chkV_T683S-KOBLI, 8 Statistics=chkV_T683S-KSTAT",
      "  row 0: Step=11; Counter=0; CTyp=PR00; Manual [ ]; Required [ ]; Statistics [ ]",
      "  row 1: Step=909; Counter=0; CTyp=PI02; Manual [ ]; Required [x]; Statistics [x]",
      "  row 2: Step=919; Counter=0; CTyp=DIFF; Manual [ ]; Required [x]; Statistics [ ]",
      `  (rows ${from} to 2 of 3)`,
    ].join("\n");
  const steps = (text: string) => rowsOf(text).map((l) => /Step=(\d+)/.exec(l)?.[1]);

  test('the repro: "Required=X", "x", "yes", "KOBLI=X" find the ticked rows; "Statistics=X" its one', async () => {
    for (const q of ["Required=X", "Required=x", "required = yes", "KOBLI=X", "chkV_T683S-KOBLI=ticked", "Required=[x]"]) {
      const r = await searchRows(v08, V08, q, 0, 2);
      expect(steps(r.text)).toEqual(["909", "919"]);
      expect(r.text).toContain("2 rows match among rows 0 to 2 (all rows read)");
    }
    expect(steps((await searchRows(v08, V08, "Statistics=X", 0, 2)).text)).toEqual(["909"]);
  });
  test('"Required=" and "Required=no" find the boxes not ticked; "Manual=X" none, all rows read', async () => {
    for (const q of ["Required=", "Required=no", "Required=unticked"]) expect(steps((await searchRows(v08, V08, q, 0, 2)).text)).toEqual(["11"]);
    expect((await searchRows(v08, V08, "Manual=X", 0, 2)).text).toContain("no row matches among rows 0 to 2 (all rows read)");
    expect(steps((await searchRows(v08, V08, "Manual=*", 0, 2)).text)).toEqual(["11", "909", "919"]);
  });
  test('a word a checkbox cannot hold ("Required=Y"): the rows said not compared, not "no row matches"', async () => {
    const r = await searchRows(v08, V08, "Required=Y", 0, 2);
    expect(r.found).toBe(0);
    expect(r.text).not.toContain("no row matches");
    expect(r.text).not.toContain("(all rows read)");
    expect(r.text).toContain('rows 0-2 not compared to "Required=Y": in column Required, it is a checkbox, and "Y" is neither ticked ("X", "yes") nor not ticked ("", "no")');
  });

  /** A SAP GUI table control read by the server, its cells in every form the view writes: field, dropdown, icon, checkbox. */
  const T = "wnd[0]/usr/tblSAPLZCTRL_TC";
  const ROWS = [
    { step: "11", ctyp: "PR00", key: "A", text: "Alpha", icon: "Released", req: false, twin: false },
    { step: "909", ctyp: "PI02", key: "B", text: "Beta", icon: "Locked", req: true, twin: false },
    { step: "919", ctyp: "DIFF; net", key: "A", text: "Alpha", icon: "", req: true, twin: false },
  ];
  const screen = (rows = ROWS, options = "2 options: A:Alpha, B:Beta") =>
    [
      "TRANSACTION ZTC  PROGRAM SAPLZCTRL  SCREEN 100",
      'WINDOW wnd[0]  "Control"',
      `${T}  table  rows ${rows.length} (visible ${rows.length}); columns: Step | CTyp | Type | Status | Required | Required`,
      ...rows.flatMap((x, r) => [
        `${T}/txtZTC-STUNR[0,${r}]  field  Step = "${x.step}"  (read-only)`,
        `${T}/ctxtZTC-KSCHL[1,${r}]  field  CTyp = "${x.ctyp}"  (edit)`,
        `${T}/cmbZTC-KTYP[2,${r}]  dropdown  Type = "${x.key}" ${x.text}  (edit)  ${options}`,
        ...(x.icon ? [`${T}/lblZTC-ICON[3,${r}]  label  icon "${x.icon}"`] : []),
        `${T}/chkZTC-KOBLI[4,${r}]  checkbox  [${x.req ? "x" : " "}] Required`,
        `${T}/chkZTC-KOBL2[5,${r}]  checkbox  [${x.req ? " " : "x"}] Required  (read-only)`,
      ]),
    ].join("\n");
  const control = (rows = ROWS, options?: string) => {
    const src: RowSource = { scrollTo: async () => {}, block: async () => ({ block: screen(rows, options), screen: screen(rows, options) }) };
    return (f: number, t: number, c?: string[]) => readRows(src, T, f, t, c, undefined);
  };
  const search = (q: string, rows = ROWS, options?: string) => searchRows(control(rows, options), T, q, 0, Number.MAX_SAFE_INTEGER);

  test("the view writes a checkbox \"Title [x]\", a dropdown its text, an icon its tooltip, two columns of one title by number", async () => {
    const r = await control()(0, 2);
    expect(rowsOf(r)[0]).toBe('  row 0: Step=11; CTyp=PR00; Type=Alpha; Status=icon "Released"; Required [col 4] [ ]; Required [col 5] [x]');
  });
  test("a checkbox read by the server: ticked by X, unticked by an empty value; two boxes of one title, each by its field", async () => {
    expect(steps((await search("KOBLI=X")).text)).toEqual(["909", "919"]);
    expect(steps((await search("KOBL2=X")).text)).toEqual(["11"]);
    expect(steps((await search("KOBLI=")).text)).toEqual(["11"]);
    // By the title both share: a row whose either box is ticked.
    expect(steps((await search("Required=X")).text)).toEqual(["11", "909", "919"]);
  });
  test("a value that holds \"; \" is one cell", async () => {
    expect(steps((await search("CTyp=DIFF; net")).text)).toEqual(["919"]);
    expect((await search("CTyp=DIFF")).text).toContain("no row matches");
  });
  test("an icon by its tooltip; a blank icon cell by an empty value", async () => {
    expect(steps((await search("Status=Released")).text)).toEqual(["11"]);
    expect(steps((await search("Status=")).text)).toEqual(["919"]);
  });
  test("a dropdown by the text it shows; a value that is no text (maybe a key) is said not compared", async () => {
    const alpha = await search("Type=Alpha");
    expect(steps(alpha.text)).toEqual(["11", "919"]);
    expect(alpha.text).toContain("2 rows match among rows 0 to 2 (all rows read)");
    // "Beta" is a text of a row: the rows with another text hold another entry, no doubt about them.
    expect((await search("Type=Beta")).text).not.toContain("not compared");
    const key = await search("Type=A");
    expect(key.found).toBe(0);
    expect(key.text).not.toContain("no row matches");
    expect(key.text).toContain("rows 0-2 not compared to \"Type=A\": in column Type, it is a dropdown, which shows its entries' texts and not their keys: search by the text shown");
  });
  test("a dropdown whose entries share a text shows the key with it: found whole, a part of it said not compared", async () => {
    const twins = ROWS.map((x) => ({ ...x, text: "Same" }));
    const options = "2 options: A:Same, B:Same";
    expect(rowsOf((await control(twins, options)(0, 2)))[0]).toContain("Type=A Same");
    expect(steps((await search("Type=B Same", twins, options)).text)).toEqual(["909"]);
    const key = await search("Type=B", twins, options);
    expect(key.found).toBe(0);
    expect(key.text).not.toContain("no row matches");
    expect(key.text).toContain('row 1 not compared to "Type=B": in column Type, the value is a part of its cell, which may be a key and its text ("A Same")');
  });
  test("a dropdown's text of several words is not found by one of them; a blank dropdown or a blank row is no doubt", async () => {
    const rows = [
      { ...ROWS[0]!, text: "Standard Order" },
      { ...ROWS[1]!, text: "Rush Order" },
    ];
    const options = "2 options: A:Standard Order, B:Rush Order";
    expect(steps((await search("Type=Standard Order", rows, options)).text)).toEqual(["11"]);
    for (const q of ["Type=Standard", "Type=Order"]) {
      const r = await search(q, rows, options);
      expect(r.found).toBe(0);
      expect(r.text).toContain("it is a dropdown, which shows its entries' texts and not their keys");
    }
    // A blank dropdown holds no entry: "Type=Beta" found, the blank one no doubt.
    const blank = [ROWS[1]!, { ...ROWS[0]!, text: "" }];
    const r = await search("Type=Beta", blank, options);
    expect(steps(r.text)).toEqual(["909"]);
    expect(r.text).toContain("(all rows read)");
  });
  test("two terms on one dropdown column: the one that matched no text is still said not compared", async () => {
    const r = await search("Type=Beta|Type=K");
    expect(steps(r.text)).toEqual(["909"]);
    expect(r.text).toContain('not compared to "Type=K"');
    expect(r.text).not.toContain("(all rows read)");
  });
  test("a term that names a column the control lacks is still searched as text and said so", async () => {
    expect((await search("Plant=X")).text).toContain(`No column Plant in ${T}`);
  });

  /** A grid as SAP GUI reads it: an ALV checkbox is "X" or blank; an icon its code, with its quick info or without. */
  const G = "wnd[0]/usr/cntlGRID/shellcont/shell";
  const grid = (cells: string[][]) => async (f: number) =>
    [
      "TRANSACTION ZG  PROGRAM SAPLZG  SCREEN 100",
      `${G}  grid  ${cells.length} rows; columns: VBELN=Order | FLAG=Blocked | ICON=Status`,
      ...cells.map((c, i) => `  row ${i}: ${c.join(" | ")}`),
      `  (rows ${f} to ${cells.length - 1} of ${cells.length})`,
    ].join("\n");
  test("a grid's flag: X by yes or ticked; a blank one by \"no\" is said not compared (a blank text says nothing)", async () => {
    const read = grid([["1", "X", "@08@"], ["2", "", "@0A@"]]);
    expect(rowsOf((await searchRows(read, G, "Blocked=yes", 0, 1)).text)).toEqual(["  row 0: 1 | X | @08@"]);
    expect(rowsOf((await searchRows(read, G, "FLAG=X", 0, 1)).text)).toEqual(["  row 0: 1 | X | @08@"]);
    expect(rowsOf((await searchRows(read, G, "Blocked=", 0, 1)).text)).toEqual(["  row 1: 2 |  | @0A@"]);
    const no = await searchRows(read, G, "Blocked=no", 0, 1);
    expect(no.text).not.toContain("no row matches");
    expect(no.text).toContain('row 1 not compared to "Blocked=no"');
  });
  test("a grid's icon: by its code; by its quick info; a text against a code without one is said not compared", async () => {
    const read = grid([["1", "", "@08\\QReleased@"], ["2", "", "@0A@"]]);
    const code = await searchRows(read, G, "Status=@0A@", 0, 1);
    // Blocked is empty in every row found: named in the head, not repeated (SAP-161).
    expect(rowsOf(code.text)).toEqual(["  row 1: 2 | @0A@"]);
    expect(code.text).toContain("columns: VBELN=Order | ICON=Status; empty in these rows: FLAG=Blocked");
    expect(code.text).toContain("1 row matches among rows 0 to 1 (all rows read)");
    expect(rowsOf((await searchRows(read, G, "Status=@08@", 0, 1)).text)).toEqual(["  row 0: 1 | @08\\QReleased@"]);
    expect((await searchRows(read, G, "Status=@0B@", 0, 1)).text).toContain("no row matches among rows 0 to 1 (all rows read)");
    expect(rowsOf((await searchRows(read, G, "Status=Released", 0, 1)).text)).toEqual(["  row 0: 1 | @08\\QReleased@"]);
    const r = await searchRows(read, G, "Status=Locked", 0, 1);
    expect(r.found).toBe(0);
    expect(r.text).not.toContain("no row matches");
    expect(r.text).toContain('row 1 not compared to "Status=Locked": in column Status, it shows an icon by its code, not by its text');
  });
  test("a Web Dynpro table's checkbox (\"[x]\") and a list's: found by X and by an empty value", async () => {
    const WD = "tbl_flags";
    const wd = async (f: number) => [`WEBDYNPRO /ZT/APP  SYSTEM XYZ`, 'WINDOW main  "Flags"', `${WD}  table  "Flags"  rows 2 (visible 2); columns: Code | Active`, "  row 0: A | [x]", "  row 1: B | [ ]", `  (rows ${f} to 1 of 2)`].join("\n");
    expect(rowsOf((await searchRows(wd, WD, "Active=X", 0, 1)).text)).toEqual(["  row 0: A | [x]"]);
    expect(rowsOf((await searchRows(wd, WD, "Active=", 0, 1)).text)).toEqual(["  row 1: B | [ ]"]);
    const L = "wnd[0]/usr";
    const list = async (f: number) => ["TRANSACTION ZL  PROGRAM ZL  SCREEN 120", `${L}  list  all rows shown`, "  title 0: Code {1} | Sel {5}", "  row 0: A {1} | [x] {5}", "  row 1: B {1} | [ ] {5}", `  (rows ${f} to 1 of 2)`].join("\n");
    expect(rowsOf((await searchRows(list, L, "Sel=yes", 0, 1)).text)).toEqual(["  row 0: A {1} | [x] {5}"]);
  });
  test("a checkbox column out of view (Web GUI): read by its title, its ticked rows found", async () => {
    const W = "tblSAPLZWTC";
    const read = async (f: number, _t: number, cols?: string[]) => {
      const wanted = cols?.some((c) => /required/i.test(c));
      return [
        "TRANSACTION ZW  PROGRAM SAPLZW  SCREEN 100",
        `${W}  table  rows 2 (visible 2)  (cell id: <id>[col,row])`,
        wanted ? "  columns: 0 Step=txtZW-STUNR (read-only), 9 Required=chkZW-KOBLI" : "  columns: 0 Step=txtZW-STUNR (read-only); 1 more to the right (columns 9; scroll \"to\":\"right\"): Required",
        `  row 0: Step=11${wanted ? "; Required [ ]" : ""}`,
        `  row 1: Step=909${wanted ? "; Required [x]" : ""}`,
        `  (rows ${f} to 1 of 2)`,
      ].join("\n");
    };
    const r = await searchRows(read, W, "Required=X", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(1);
    expect(rowsOf(r.text)[0]).toStartWith("  row 1: Step=909");
  });
  test("a checkbox with its label (a classic list's, a Web Dynpro cell's): ticked or not, and by its label", async () => {
    const L = "wnd[0]/usr";
    const list = async (f: number) => ["TRANSACTION ZL  PROGRAM ZL  SCREEN 120", `${L}  list  all rows shown`, "  title 0: Code {1} | Sel {5}", "  row 0: A {1} | [x] Select line {5}", "  row 1: B {1} | [ ] Select line {5}", `  (rows ${f} to 1 of 2)`].join("\n");
    expect(rowsOf((await searchRows(list, L, "Sel=X", 0, 1)).text)).toEqual(["  row 0: A {1} | [x] Select line {5}"]);
    expect(rowsOf((await searchRows(list, L, "Sel=", 0, 1)).text)).toEqual(["  row 1: B {1} | [ ] Select line {5}"]);
    expect((await searchRows(list, L, "Sel=Select line", 0, 1)).found).toBe(2);
  });
  test("a column the view names without showing its cells (no cell id, or buttons that all say the same): not compared", async () => {
    const W = "tblSAPLZWTC";
    const read = async (f: number) =>
      [
        "TRANSACTION ZW  PROGRAM SAPLZW  SCREEN 100",
        `${W}  table  rows 2 (visible 2)  (cell id: <id>[col,row])`,
        "  columns: 0 Step=txtZW-STUNR (read-only), 1 Status, 2 Action=btnZW-DET",
        "  row 0: Step=11",
        "  row 1: Step=909",
        `  (rows ${f} to 1 of 2)`,
      ].join("\n");
    for (const q of ["Status=Released", "Status=", "Action=Details", "Action="]) {
      const r = await searchRows(read, W, q, 0, 1);
      expect(r.found).toBe(0);
      expect(r.text).not.toContain("no row matches");
      expect(r.text).toContain("the view does not show what its cells hold");
    }
    expect(steps((await searchRows(read, W, "Step=909", 0, 1)).text)).toEqual(["909"]);
  });
  test('a value that holds "; " and a "=" or a box, not after a title of the table, stays one cell', async () => {
    const rows = [{ ...ROWS[0]!, ctyp: "net; tax=7" }, { ...ROWS[1]!, ctyp: "a; Flag [x]" }];
    expect(steps((await search("CTyp=net; tax=7", rows)).text)).toEqual(["11"]);
    expect(steps((await search("CTyp=a; Flag [x]", rows)).text)).toEqual(["909"]);
  });
  test("an icon shown by its tooltip, searched by a code: not compared", async () => {
    const r = await search("Status=@08@");
    expect(r.found).toBe(0);
    expect(r.text).toContain("it shows an icon by its tooltip, not by its code");
  });
  test('a "<column>=<value>" query on a view without rows (a Fiori table): said to be searched as text', () => {
    const view = ["PAGE Manage Items", "Table #items columns: Item | Blocked", "  row 0 #r0: 10 | [x]"].join("\n");
    const r = searchView(view, "Blocked=X");
    expect(r.found).toBe(0);
    expect(r.text).toContain('A "<column>=<value>" term is searched as text here: it is a row filter only with the id of a grid, table control, tree or list.');
    expect(searchView(view, "Blocked").text).not.toContain("row filter");
  });
});

describe("no cell equals the value: the cells that hold it are named, with the term that finds them (SAP-152)", () => {
  /** MM03's view selection as the view writes it: one column, View; "Accounting 1" and "Accounting 2" in rows 20 and 21. */
  const V = "tblSAPLMGMMTC_VIEW";
  const NAMES = [
    ...Array.from({ length: 20 }, (_, i) => `Data ${i + 1}`),
    "Accounting 1",
    "Accounting 2",
    "Costing 1",
    "Costing 2",
    "Plant Stock",
    "Storage Location Stock",
    "Plant Data / Storage 1",
  ];
  const views = async (f: number, t: number) =>
    [
      "TRANSACTION MM03  PROGRAM SAPLMGMM  SCREEN 70",
      'WINDOW wnd[1]  "Select View(s)"',
      `${V}  table  rows ${NAMES.length} (visible ${NAMES.length}); rows can be selected  (cell id: <id>[col,row], e.g. txtMSICHTAUSW-DYTXT[0,0])`,
      "  columns: 0 View=txtMSICHTAUSW-DYTXT (read-only)",
      ...NAMES.map((n, i) => ({ n, i })).filter(({ i }) => i >= f && i <= t).map(({ n, i }) => `  row ${i}: View=${n}`),
      `  (rows ${f} to ${Math.min(t, NAMES.length - 1)} of ${NAMES.length})`,
    ].join("\n");

  test('the field test: "View=Accounting" names rows 20 and 21, and "View=Accounting*" finds them', async () => {
    const r = await searchRows(views, V, "View=Accounting", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(0);
    expect(r.text).toContain("no row matches among rows 0 to 26 (all rows read)");
    expect(r.text).toContain('rows 20-21 hold "Accounting" in column View, not as the whole cell ("Accounting 1", "Accounting 2"): "View=Accounting*" finds them');
    const both = await searchRows(views, V, "View=Accounting*", 0, Number.MAX_SAFE_INTEGER);
    expect(rowsOf(both.text)).toEqual(["  row 20: View=Accounting 1", "  row 21: View=Accounting 2"]);
  });
  test('"View=Storage": in the middle of a cell, "*Storage*"; any case', async () => {
    const r = await searchRows(views, V, "view=storage", 0, Number.MAX_SAFE_INTEGER);
    expect(r.text).toContain('rows 25-26 hold "storage" in column view, not as the whole cell ("Storage Location Stock", "Plant Data / Storage 1"): "view=*storage*" finds them');
    expect((await searchRows(views, V, "view=*storage*", 0, Number.MAX_SAFE_INTEGER)).found).toBe(2);
  });
  test("a whole-cell match, a value no cell holds, a wildcard, an empty value: no such line", async () => {
    for (const q of ["View=Accounting 1", "View=Sales", "View=Acc*x", "View=", "Accounting"]) expect((await searchRows(views, V, q, 0, Number.MAX_SAFE_INTEGER)).text).not.toContain("not as the whole cell");
  });
  test("many cells hold it: the first few named, and how many in all", async () => {
    const r = await searchRows(views, V, "View=Data", 0, Number.MAX_SAFE_INTEGER);
    expect(r.text).toContain('rows 0-19,26 hold "Data" in column View, not as the whole cell ("Data 1", "Data 2", "Data 3", ...): "View=*Data*" finds them');
  });
  test("two terms, one matched: the other's near miss still named", async () => {
    const r = await searchRows(views, V, "View=Costing 1|View=Accounting", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(1);
    expect(r.text).toContain('rows 20-21 hold "Accounting" in column View');
  });
  test('a part of a word is no near miss: "View=Count" (in "Accounting") and "View=Stor" say only "no row matches"', async () => {
    for (const q of ["View=Count", "View=Stor", "View=ata"]) {
      const r = await searchRows(views, V, q, 0, Number.MAX_SAFE_INTEGER);
      expect(r.text).toContain("no row matches among rows 0 to 26 (all rows read).");
      expect(r.text).not.toContain("not as the whole cell");
    }
    const r = await searchRows(views, V, "View=Stock", 0, Number.MAX_SAFE_INTEGER);
    expect(r.text).toContain('rows 24-25 hold "Stock" in column View, not as the whole cell ("Plant Stock", "Storage Location Stock"): "View=*Stock" finds them');
  });
  test("a number inside a number is another key: BUKRS=100 against 1000, 1100, 2100 says only \"no row matches\"", async () => {
    for (const q of ["BUKRS=100", "BUKRS=00", "BUKRS=10"]) {
      const r = await searchRows(reader(table()), T, q, 0, Number.MAX_SAFE_INTEGER);
      expect(r.found).toBe(0);
      expect(r.text).toContain(`(QUERY "${q}": no row matches among rows 0 to 259`);
      expect(r.text).not.toContain("not as the whole cell");
    }
  });
  test("a Web GUI column out of view, read by title: Plant=10 against 1710 and 1000, no near miss", async () => {
    const r = await searchRows(migo([ITEM, { ...ITEM, 0: "2", 50: "1000" }], 3, 3).read, MIGO, "Plant=10", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(0);
    expect(r.text).not.toContain("not as the whole cell");
  });
  test('the same number with leading zeros: "KUNNR=100" names 0000000100, and that cell is the term, not "*100"', async () => {
    const K = "tblSAPLZKUNTC";
    const KUNNR = ["0000000100", "0000001100", "0000100000", "0000000200"];
    const kun = async (f: number, t: number) =>
      [
        "TRANSACTION ZKUN  PROGRAM SAPLZKUN  SCREEN 100",
        'WINDOW wnd[0]  "Customers"',
        `${K}  table  rows ${KUNNR.length} (visible ${KUNNR.length})  (cell id: <id>[col,row], e.g. txtKNA1-KUNNR[0,0])`,
        "  columns: 0 Customer=txtKNA1-KUNNR (read-only)",
        ...KUNNR.map((n, i) => ({ n, i })).filter(({ i }) => i >= f && i <= t).map(({ n, i }) => `  row ${i}: Customer=${n}`),
        `  (rows ${f} to ${Math.min(t, KUNNR.length - 1)} of ${KUNNR.length})`,
      ].join("\n");
    const r = await searchRows(kun, K, "KUNNR=100", 0, Number.MAX_SAFE_INTEGER);
    expect(r.found).toBe(0);
    expect(r.text).toContain('row 0 holds "100" in column KUNNR, not as the whole cell ("0000000100"): "KUNNR=0000000100" finds it');
    const exact = await searchRows(kun, K, "KUNNR=0000000100", 0, Number.MAX_SAFE_INTEGER);
    expect(rowsOf(exact.text)).toEqual(["  row 0: Customer=0000000100"]);
  });
});
