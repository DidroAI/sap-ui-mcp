/**
 * SAP-33 (field test 2026-12-15): what the big models called noise in the views, cut without losing what agents act
 * on. Greyed-out buttons and buttons behind "More" each one line with their ids; more than 12 empty grid columns
 * counted; the screen after a batched look does not print again what the look printed. Synthetic screens only.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { sinceLooks } from "../../src/view/after-look.js";
import { compact, EMPTY_NAMED, GREYED_LINE } from "../../src/view/compact.js";
import { policyFromEnv } from "../../src/guard/guard.js";
import { hintsOnce, type HintMemory, WHOLE_SCREEN } from "../../src/view/views.js";
import { createServer } from "../../src/mcp/server.js";
import { FakeSurface } from "../helpers/fakes.js";

const GREY = "  (greyed out: SAP does not offer it now)";
const head = ["TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100  SYSTEM XYZ (100) host", 'WINDOW wnd[0]  "Synthetic Start"', "wnd[0]/tbar[0]/okcd  command-field"];

describe("greyed-out and hidden buttons", () => {
  const full = [
    ...head,
    "wnd[0]/tbar[0]/btn[3]  button  Back (F3)",
    `wnd[0]/tbar[0]/btn[11]  button  Save (Ctrl+S)${GREY}`,
    "wnd[0]/tbar[1]/btn[35]  button  Main Menu (Ctrl+F11)",
    `wnd[0]/tbar[1]/btn[14]  button  Delete Entry (Shift+F2)${GREY}  (behind "More")`,
    'wnd[0]/tbar[1]/btn[17]  button  Other View  (Show other view (Shift+F5))  (behind "More")',
    `wnd[0]/tbar[1]/btn[34]  button  Move Up (Ctrl+Shift+F1)${GREY}  (behind "More")`,
    'wnd[0]/tbar[1]/btn[36]  button  Inbox (Ctrl+F12)  (behind "More")',
    `wnd[0]/usr/btnSELECT_ALL  button  Select All${GREY}`,
    `wnd[0]/usr/tblZT/btnROW[0,0]  button  Pick${GREY}`,
    "wnd[0]/sbar  status  S: Ready",
  ].join("\n");
  const out = compact(full).split("\n");

  test("a window's greyed-out buttons are one line, each by its name and id, without keys", () => {
    expect(out).toContain(`${GREYED_LINE}Delete Entry {btn[14]}, Move Up {btn[34]}, Select All {btnSELECT_ALL}`);
    expect(out.filter((l) => l.includes("greyed out"))).toHaveLength(1);
  });

  test('buttons behind "More" are one line, with names, ids and keys', () => {
    expect(out).toContain('behind "More": Other View: Show other view {btn[17]} (Shift+F5), Inbox {btn[36]} (Ctrl+F12)');
  });

  test("a button SAP offers on the toolbar keeps its line; the standard toolbar leaves greyed-out ones out; a cell keeps its line", () => {
    expect(out).toContain("btn[35]  button  Main Menu (Ctrl+F11)");
    expect(out).toContain("tbar[0]  toolbar  Back {btn[3]} (F3)");
    expect(out.some((l) => l.includes("Save"))).toBe(false);
    expect(out.some((l) => l.includes("Pick"))).toBe(false);
  });

  test("a popup's greyed-out buttons are a line of its own window", () => {
    const v = compact([...head, 'WINDOW wnd[1]  "Choose"', `wnd[1]/tbar[0]/btn[5]  button  Details (F5)${GREY}`, `wnd[1]/tbar[0]/btn[6]  button  Delete (F6)${GREY}`, "wnd[1]/tbar[0]/btn[0]  button  Continue (Enter)"].join("\n"));
    expect(v).toContain(`WINDOW wnd[1]  "Choose"\n${GREYED_LINE}Details {btn[5]}, Delete {btn[6]}`);
    expect(v).toContain("btn[0]  button  Continue (Enter)");
  });

  test("the full view keeps a line for each button (the guard reads it)", () => {
    // compact() is a function of the full view: nothing here changes what the readers write.
    expect(full).toContain(`wnd[0]/tbar[1]/btn[14]  button  Delete Entry (Shift+F2)${GREY}  (behind "More")`);
  });

  test("the same lines again on the same screen are as listed before", () => {
    const memory: HintMemory = { screen: "", seen: new Set(), chrome: new Map() };
    const view = compact(full);
    hintsOnce(view, memory);
    const again = hintsOnce(view, memory).split("\n");
    expect(again).toContain(`${GREYED_LINE}as listed before`);
    expect(again).toContain('behind "More": as listed before');
  });
});

describe("empty grid columns", () => {
  const grid = (n: number, empty: number) => {
    const cols = Array.from({ length: n }, (_, i) => `C${i}=Title ${i}`);
    const row = (r: number) => `  row ${r}: ${Array.from({ length: n }, (_, i) => (i < n - empty ? `v${r}.${i}` : "")).join(" | ")}`;
    return compact([...head, `wnd[0]/usr/cntlRESULT/shellcont/shell  grid  2 rows; columns: ${cols.join(" | ")}`, row(0), row(1)].join("\n"));
  };

  test(`more than ${EMPTY_NAMED} empty columns are counted, not named, with how to read them`, () => {
    const wide = grid(240, 200);
    expect(wide).toContain('; 200 more columns are empty in these rows (sap_look "cols" reads any of them by id or title; full=true names them)');
    expect(wide).not.toContain("C239");
    // The columns that hold data off view are still named for "cols".
    expect(wide).toContain('25 more columns, read with sap_look id and "cols" (ids or titles): C15, C16,');
    // Fewer columns with data than the view shows: the empty ones counted too.
    const narrow = grid(40, 30);
    expect(narrow).toContain("C9=Title 9; 30 more columns are empty in these rows");
    expect(narrow).not.toContain("Title 39");
  });

  test(`${EMPTY_NAMED} empty columns or fewer are still named`, () => {
    // A one-row grid's empty columns can be the answer (no vendor assigned): a few stay named.
    expect(grid(40, 20)).toContain("; 20 columns empty in these rows: C20, C21,");
    expect(grid(18, 13)).toContain("; empty in these rows: C5=Title 5 | C6=Title 6 |");
    expect(grid(10, 4)).toContain("; empty in these rows: C6=Title 6 | C7=Title 7 | C8=Title 8 | C9=Title 9");
  });
});

test("the DIAG view (on hold) names its empty columns as before", async () => {
  const { foldWideGrids } = await import("../../src/view/compact.js");
  const cols = Array.from({ length: 40 }, (_, i) => `C${i}=T${i}`);
  const empty = Array.from({ length: 25 }, (_, i) => `E${i}=X${i}`);
  const lines = [`shell  grid  1 rows; columns: ${cols.join(" | ")}; empty in these rows: ${empty.join(" | ")}`, `  row 0: ${cols.map((_, i) => `v${i}`).join(" | ")}`];
  expect(foldWideGrids(lines, 15, false)[0]).toContain("; 25 columns empty in these rows: E0, E1,");
  expect(foldWideGrids(lines, 15)[0]).toContain("; 25 more columns are empty in these rows (");
  const narrow = [`shell  grid  1 rows; columns: C0=T0; empty in these rows: ${empty.join(" | ")}`, "  row 0: v0"];
  expect(foldWideGrids(narrow, 15, false)).toEqual(narrow);
});

describe("the screen after a look step", () => {
  const screen = [
    WHOLE_SCREEN,
    "TRANSACTION SE16N  PROGRAM SAPLSE16N  SCREEN 200  SYSTEM XYZ (100)",
    'WINDOW wnd[0]  "ZTAB: Display of Entries Found"',
    'txtGD-NUMBER  field  Number of Hits = "40"  (read-only)',
    "shell  grid  40 rows; columns: A=Doc | B=Date",
    "  row 10: 1 | x",
    "  row 11: 2 | y",
    "  row 12: 3 | z",
    "  ... 37 more rows (shown: 10 to 12): sap_look reads them",
    "shell  toolbar  Details {btn&DETAIL}",
  ].join("\n");

  test("rows a look of the control printed as the view has them are left out, with where they are; its other lines stay", () => {
    const look = "TRANSACTION SE16N  PROGRAM SAPLSE16N  SCREEN 200\nshell  grid  40 rows; columns: A=Doc | B=Date\n  row 0: 0 | w\n  row 10: 1 | x\n  row 11: 2 | y";
    const out = sinceLooks(screen, [{ n: 3, read: { id: "shell", rows: "0-11" }, text: look }]);
    expect(out).toContain("shell  grid  40 rows; columns: A=Doc | B=Date\n  (rows 10 to 11: unchanged since step 3, which read them above)\n  row 12: 3 | z");
    expect(out).not.toContain("row 10: 1 | x");
    expect(out).toContain("  ... 37 more rows");
    expect(out).toContain('txtGD-NUMBER  field  Number of Hits = "40"');
    expect(out).toContain("shell  toolbar  Details");
  });

  test("a look with cols printed some cells only: the screen as it was", () => {
    // Review of SAP-33: column B of rows 10 and 11 was in neither the look nor the screen.
    const look = "shell  grid  40 rows; columns: A=Doc  (1 of 2 columns)\n  row 10: 1\n  row 11: 2";
    expect(sinceLooks(screen, [{ n: 3, read: { id: "shell", rows: "10-11", cols: "A" }, text: look }])).toBe(screen);
  });

  test("a row the look printed otherwise than the view (fewer cells, other content) stays", () => {
    const look = "shell  grid  40 rows; columns: A=Doc | B=Date\n  row 10: 1 | x\n  row 11: 2\n  row 12: 9 | q";
    const out = sinceLooks(screen, [{ n: 3, read: { id: "shell", rows: "10-12" }, text: look }]);
    expect(out).toContain("  (row 10: unchanged since step 3, which read it above)\n  row 11: 2 | y\n  row 12: 3 | z");
  });

  test("a classic list: a look numbers its lines, the view screen rows: the screen as it was", () => {
    const list = [
      WHOLE_SCREEN,
      "TRANSACTION ZR01  PROGRAM ZREP  SCREEN 120",
      "usr  list  first 100, visible 20  (rows here are screen rows, as cell ids count them: usr/lbl[col,row], col in braces)",
      "  row 0: 4711 | 10",
      "  row 1: 4712 | 20",
    ].join("\n");
    // Even with the same text on the same numbers: the numbers do not name the same lines.
    expect(sinceLooks(list, [{ n: 2, read: { id: "usr", rows: "0-1" }, text: "usr  list\n  row 0: 4711 | 10\n  row 1: 4712 | 20" }])).toBe(list);
  });

  test("a look of the screen whole: the answer says it is unchanged since then", () => {
    expect(sinceLooks(screen, [{ n: 2, read: { full: true }, text: "FULL" }])).toBe("The screen is unchanged since step 2, which showed it whole.");
  });

  test("a query, another control, or a diff: the screen as it was", () => {
    const look = "  row 10: 1";
    expect(sinceLooks(screen, [{ n: 2, read: { query: "Doc" }, text: look }])).toBe(screen);
    expect(sinceLooks(screen, [{ n: 2, read: { id: "tblOTHER" }, text: look }])).toBe(screen);
    const diff = screen.replace(`${WHOLE_SCREEN}\n`, "CHANGED 1 of 9 lines\n");
    expect(sinceLooks(diff, [{ n: 2, read: { id: "shell" }, text: look }])).toBe(diff);
  });

  test("Fiori: a table's rows the look printed, by their ids", () => {
    const fiori = [WHOLE_SCREEN, "FIORI  Doc-display  system XYZ/100", "PAGE Documents", '  Table #items "Documents (3)": columns: Doc | Year', "    Button #btnX tooltip=\"Settings\"", "    ColumnListItem #__clone1 row: 1 | 2020", "    ColumnListItem #__clone2 row: 2 | 2021", "    ColumnListItem #__clone3 row: 3 | 2022"].join("\n");
    const out = sinceLooks(fiori, [{ n: 3, read: { id: "#items", rows: "1-2" }, text: "Table #items columns: Doc | Year\n  row 1 #__clone2: 2 | 2021\n  row 2 #__clone3: 3 | 2022" }]);
    expect(out).toContain('    Button #btnX tooltip="Settings"\n    ColumnListItem #__clone1 row: 1 | 2020\n    (2 rows: unchanged since step 3, which read them above)');
    expect(out).not.toContain("__clone3");
    // A row the look printed with other cells stays.
    const other = sinceLooks(fiori, [{ n: 3, read: { id: "#items", rows: "1-2" }, text: "Table #items columns: Doc\n  row 1 #__clone2: 2\n  row 2 #__clone3: 3 | 2022" }]);
    expect(other).toContain("ColumnListItem #__clone2 row: 2 | 2021\n    (1 row: unchanged since step 3, which read it above)");
  });

  const server = async () => {
    const surface = new FakeSurface("webgui");
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "off" }), surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { content: { text?: string }[] };
      return r.content.map((c) => c.text ?? "").join("\n");
    };
    return { surface, call };
  };
  const grid = (to: string) => ["TRANSACTION ZT02  PROGRAM ZPROG  SCREEN 200", 'WINDOW wnd[0]  "Hits"', "shell  grid  40 rows; columns: A=Doc | B=Date", "  row 0: 1 | x", "  row 1: 2 | y", to].join("\n");

  test("in a batch: the rows the last look printed are not in the screen at its end", async () => {
    const { surface, call } = await server();
    const s = surface.add({ id: "chrome:1", system: "XYZ", client: "100", transaction: "ZT01" }, { view: "TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100\nWINDOW wnd[0]  \"Start\"\nctxtA  field  Table = \"\"  (edit)" });
    s.onAct = () => {
      s.view = grid("sbar  status  S: 40 hits");
    };
    s.lookId = () => "shell  grid  40 rows; columns: A=Doc | B=Date\n  row 0: 1 | x\n  row 1: 2 | y";
    const text = await call({ actions: [{ do: "key", key: "F8" }, { do: "look", id: "shell", rows: "0-1" }] });
    expect(text).toContain("--- 2. sap_look");
    expect(text).toContain("  (rows 0 to 1: unchanged since step 2, which read them above)");
    // Once, in the look.
    expect(text.split("row 0: 1 | x")).toHaveLength(2);
    expect(text).toContain("S: 40 hits");
  });

  test("in a batch: a look with cols leaves the screen at the end whole", async () => {
    const { surface, call } = await server();
    const s = surface.add({ id: "chrome:1", system: "XYZ", client: "100", transaction: "ZT01" }, { view: "TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100\nWINDOW wnd[0]  \"Start\"\nctxtA  field  Table = \"\"  (edit)" });
    s.onAct = () => {
      s.view = grid("sbar  status  S: 40 hits");
    };
    s.lookId = () => "shell  grid  40 rows; columns: A=Doc\n  row 0: 1\n  row 1: 2";
    const text = await call({ actions: [{ do: "key", key: "F8" }, { do: "look", id: "shell", rows: "0-1", cols: "A" }] });
    expect(text).not.toContain("unchanged since step");
    expect(text).toContain("row 0: 1 | x");
    expect(text).toContain("row 1: 2 | y");
  });

  test("in a batch: an action after the look that changed the screen gives it whole", async () => {
    const { surface, call } = await server();
    const s = surface.add({ id: "chrome:1", system: "XYZ", client: "100", transaction: "ZT02" }, { view: grid("sbar  status  S: 40 hits") });
    s.onAct = (a) => {
      if (a.do === "press") s.view = grid("sbar  status  S: sorted");
    };
    s.lookId = () => "shell  grid  40 rows; columns: A=Doc\n  row 0: 1\n  row 1: 2";
    const text = await call({ actions: [{ do: "select", id: "shell", row: 0 }, { do: "look", id: "shell", rows: "0-1" }, { do: "press", id: "btnSORT" }] });
    expect(text).toContain("Ran 3 actions");
    expect(text).not.toContain("unchanged since step");
    expect(text).toContain("row 0: 1 | x");
  });
});

test("one row left out is said as one", () => {
  const view = [WHOLE_SCREEN, "TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100", "tblITEMS  table  rows 2 (visible 2)", "  row 0: Item=10", "  row 1: Item=20"].join("\n");
  expect(sinceLooks(view, [{ n: 4, read: { id: "tblITEMS", rows: "0-0" }, text: "  row 0: Item=10" }])).toContain("  (row 0: unchanged since step 4, which read it above)\n  row 1: Item=20");
});

test("the side panel's label of a button on a folded line is its text", async () => {
  const { labelOn } = await import("../../src/mcp/answers.js");
  const view = compact(
    [
      ...head,
      'wnd[0]/tbar[1]/btn[17]  button  Other View  (Show other view (Shift+F5))  (behind "More")',
      'wnd[0]/tbar[1]/btn[36]  button  Inbox (Ctrl+F12)  (behind "More")',
      `wnd[0]/usr/btnDEL  button  Delete${GREY}`,
    ].join("\n"),
  );
  expect(labelOn(view, "btn[36]")).toBe("Inbox");
  expect(labelOn(view, "btnDEL")).toBe("Delete");
});
