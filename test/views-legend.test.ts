import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { diagColumns, diffViews } from "../src/core/diff.js";
import { type HintMemory, hintsOnce, legendsOf, Views } from "../src/core/views.js";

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

const memory = (): HintMemory => ({ screen: "", seen: new Set(), chrome: new Map() });
const HEADER = "TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN 4001  SYSTEM XYZ (100)  USER TESTER  MODE 0";
const KEYS = "keys: Item (F2) | Back (F3) | Display material (F8) | Select (F9) | Cancel (F12) | Exit (Shift+F3) | Header (Shift+F4)";
const TOOLBAR = "toolbar: Display document flow (F5) | Status overview (Ctrl+F12) | Display sales summary (Shift+F7) | Display sold-to party (F6)";
const MENU = 'menu: Sales document | Edit | Goto | Extras | Environment | System | Help  (every entry: sap_look id "mbar")';
const cols = (prefix: string, n = 30) => Array.from({ length: n }, (_, i) => `Title ${i} ${prefix}-F${i}`).join(" | ");
const table = (name: string, rows: number, c = cols("VBAP"), at = 16) => `r${at}  table ${name} "All items"  ${rows} rows (${rows} with data on show), 109 columns: ${c} | (79 more, empty and read-only in the rows on show)`;
const grid = (id: string, rows: number, prefix: string) => `r2  grid ${id}  ${rows} rows, 30 columns: ${Array.from({ length: 30 }, (_, i) => `${prefix}${i}=Title ${i}`).join(" | ")}`;
/** A DIAG view: header, window, menu, keys, toolbar, `body`. */
const diagView = (body: string[], o: { keys?: string; screen?: string; popup?: string[] } = {}) =>
  [
    o.screen ? HEADER.replace("SCREEN 4001", `SCREEN ${o.screen}`) : HEADER,
    'WINDOW 0  "Display Order 4711: Overview"  area 26x185',
    MENU,
    ...(o.popup ? ["(behind the popup: its keys and toolbar are left out)"] : [o.keys ?? KEYS, TOOLBAR]),
    ...body,
    ...(o.popup ? ['WINDOW 1 popup  "Partners"  SAPLV09A 0100  at r6 c25  area 12x80', "keys: Continue (Enter) | Cancel (F12) | Help (F1) | Print (Ctrl+P) | Find (Ctrl+F) | Find next (Ctrl+G)", ...o.popup] : []),
  ].join("\n");
const fields = (v: string, n = 12) => Array.from({ length: n }, (_, i) => `r${i}  Field ${i}  F-${i}@17="${v}${i}"`);
const rows = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `  row ${from + i} r${18 + i}: Title 0=${10 * (from + i + 1)}; Title 1=P-${100 + from + i}`);

describe("DIAG: columns, menu, keys and toolbar are as listed before when they are the ones given last (hintsOnce)", () => {
  const view = (n = 2, c = cols("VBAP")) => diagView([...fields("a"), table("TCTRL_U_ERF_AUFTRAG", n, c), ...rows(n)]);
  test("the first view lists them; the same again on the visit says they are as listed before, rows and all", () => {
    const m = memory();
    expect(hintsOnce(view(), m)).toBe(view());
    const again = hintsOnce(view(), m).split("\n");
    expect(again.slice(2, 5)).toEqual(["menu: as listed before", "keys: as listed before", "toolbar: as listed before"]);
    expect(again).toContain('r16  table TCTRL_U_ERF_AUFTRAG "All items"  2 rows (2 with data on show), 109 columns: as listed before');
    expect(again).toContain("  row 1 r19: Title 0=20; Title 1=P-101");
  });
  test("the last ones given, not any given before: columns A, then B (a tab, a scroll), then A again comes whole", () => {
    const m = memory();
    const a = cols("VBAP");
    const b = cols("VBAP").replace("Title 5 VBAP-F5 | ", "");
    hintsOnce(view(2, a), m);
    expect(hintsOnce(view(2, b), m)).toContain(b);
    expect(hintsOnce(view(2, a), m)).toContain(a);
    expect(hintsOnce(view(2, a), m)).toContain("109 columns: as listed before");
    // The keys too.
    const other = KEYS.replace(" | Header (Shift+F4)", " | Save (Ctrl+S)");
    hintsOnce(diagView([], { keys: other }), m);
    expect(hintsOnce(diagView([]), m)).toContain(KEYS);
  });
  test("the same table name in two windows: each window's own", () => {
    const m = memory();
    const both = (p: string) => diagView([table("TCTRL", 2, cols("VBAP"), 3)], { popup: [table("TCTRL", 2, cols(p), 3)] });
    hintsOnce(both("KNVP"), m);
    const again = hintsOnce(both("KNVP"), m).split("\n").filter((l) => l.includes("table TCTRL"));
    expect(again.every((l) => l.endsWith("109 columns: as listed before"))).toBe(true);
    const changed = hintsOnce(both("KNVV"), m);
    expect(changed).toContain(cols("KNVV"));
    expect(changed).toContain('r3  table TCTRL "All items"  2 rows (2 with data on show), 109 columns: as listed before');
  });
  test("a control not on a view of the screen (another tab) is forgotten: back, its columns come whole", () => {
    const m = memory();
    const sales = diagView([table("TCTRL_SALES", 2, cols("VBAP-S"))]);
    hintsOnce(sales, m);
    hintsOnce(diagView([table("TCTRL_SHIP", 2, cols("VBAP-T"))]), m);
    expect(hintsOnce(sales, m)).toContain(cols("VBAP-S"));
  });
  test("a whole view asked for gives them whole, and counts them as given", () => {
    const m = memory();
    hintsOnce(view(), m);
    expect(hintsOnce(view(), m, false)).toBe(view());
    expect(hintsOnce(view(), m)).toContain("keys: as listed before");
  });
  test("another screen in between, and they come whole again", () => {
    const m = memory();
    hintsOnce(view(), m);
    hintsOnce(diagView([], { screen: "0102" }), m);
    expect(hintsOnce(view(), m)).toBe(view());
  });
  test("a diff gives another control's line at the row whole, even with the same columns", () => {
    const a = diagView([table("TCTRL_SALES", 2)]);
    const b = diagView([table("TCTRL_SHIP", 3)]);
    expect(diffViews(a, b).text).toContain(table("TCTRL_SHIP", 3));
    expect(diffViews(diagView([table("TCTRL_SALES", 2)]), diagView([table("TCTRL_SALES", 3)])).text).toContain("109 columns as before");
  });
  test("diagColumns: the control by its name, not its row; a field's line that says columns is not a table", () => {
    expect(diagColumns(table("TCTRL_U_ERF_AUFTRAG", 2))).toMatchObject({ control: "table TCTRL_U_ERF_AUFTRAG", head: 'r16  table TCTRL_U_ERF_AUFTRAG "All items"  2 rows (2 with data on show), 109 columns: ' });
    expect(diagColumns(grid("CONTAINER (shell 7)", 52, "F"))).toMatchObject({ control: "grid CONTAINER (shell 7)", head: "r2  grid CONTAINER (shell 7)  52 rows, 30 columns: " });
    expect(diagColumns('r4  Number of columns: 3  F-1@17="3"')).toBeUndefined();
  });
});

describe("DIAG: what the agent is given (Views.present)", () => {
  const view = (v = "a", n = 2) => diagView([...fields(v), table("TCTRL_U_ERF_AUFTRAG", n), ...rows(n)]);
  test("sap_look, full and {\"do\":\"look\"} (whole): the screen whole, every time", () => {
    const views = new Views("diff");
    views.present("s", view(), true);
    expect(views.present("s", view(), true)).toBe(view());
  });
  // An action that opens a popup: another window, so the answer is the whole view.
  const popup = () => diagView([...fields("a"), table("TCTRL_U_ERF_AUFTRAG", 2), ...rows(2)], { popup: ['r0  SPOP-TEXTLINE1@6="Partners"'] });
  test("an action's answer that comes whole (a popup opened) says the screen below's as listed before", () => {
    const views = new Views("diff");
    views.present("s", view(), true);
    const next = views.present("s", popup());
    expect(next).toStartWith(HEADER);
    for (const line of ["menu: as listed before", '109 columns: as listed before', "  row 1 r19: Title 0=20; Title 1=P-101", 'r0  Field 0  F-0@17="a0"', "keys: Continue (Enter) | Cancel (F12) | Help (F1)"]) expect(next).toContain(line);
  });
  test("SAP_VIEW=full, and the CLI's server (hints off): that answer whole too", () => {
    for (const views of [new Views("full"), new Views("diff", false)]) {
      views.present("s", view(), true);
      expect(views.present("s", popup())).toBe(popup());
    }
  });
  test("a diff names the table's columns as before, its own and no other's", () => {
    const views = new Views("diff");
    views.present("s", view(), true);
    const d = views.present("s", view().replace('F-0@17="a0"', 'F-0@17="z"').replace("Title 1=P-101", "Title 1=P-999"));
    expect(d).toStartWith("CHANGED 2 of");
    expect(d).toContain('= r16  table TCTRL_U_ERF_AUFTRAG "All items"  2 rows (2 with data on show), 109 columns as before');
    expect(d).not.toContain("keys");
  });
  test("two grids of one splitter on the same row: the diff names only the one that changed, its own columns as before", () => {
    const views = new Views("diff");
    const two = (right: number) => diagView([...fields("a"), grid("LEFT (shell 7)", 3, "VBELN"), grid("RIGHT (shell 9)", right, "MATNR")]);
    views.present("s", two(2), true);
    expect(views.present("s", two(3)).split("\n").slice(1)).toEqual(["~ r2  grid RIGHT (shell 9)  3 rows, 30 columns as before"]);
  });
  test("a popup's table at the main table's row: the diff names only the popup's", () => {
    const views = new Views("diff");
    const main = [...fields("a"), table("TCTRL_MAIN", 2, cols("VBAP"), 3)];
    views.present("s", diagView(main), true);
    views.present("s", diagView(main, { popup: [table("TCTRL_POP", 2, cols("KNVP"), 3)] }));
    const d = views.present("s", diagView(main, { popup: [table("TCTRL_POP", 3, cols("KNVP"), 3)] }));
    expect(d.split("\n").slice(1)).toEqual(['~ r3  table TCTRL_POP "All items"  3 rows (3 with data on show), 109 columns as before']);
  });
  test("tabs with another table, or another grid, at the same row: back on the first, its columns whole", () => {
    for (const [a, b] of [
      [table("TCTRL_SALES", 2, cols("VBAP-S")), table("TCTRL_SHIP", 2, cols("VBAP-T"))],
      [grid("CONT_A (shell 7)", 3, "LIFNR"), grid("CONT_B (shell 9)", 3, "KUNNR")],
    ]) {
      const views = new Views("diff");
      const tab = (control: string, n: string) => diagView([...fields("a"), `r14  tabs TAXI_TABSTRIP_OVERVIEW: One ${n === "1" ? "(selected) " : ""}{T\\01} | Two ${n === "2" ? "(selected) " : ""}{T\\02}`, control]);
      views.present("s", tab(a as string, "1"), true);
      views.present("s", tab(b as string, "2"));
      const back = views.present("s", tab(a as string, "1"));
      expect(back).toContain(a as string);
      expect(back).not.toContain("as before");
      expect(back).not.toContain("as listed before");
    }
  });
  test("a table that changed behind a popup: after the popup, its columns whole, not as before", () => {
    const views = new Views("diff");
    const c1 = cols("VBAP");
    const c2 = `${c1} | Rejection VBAP-ABGRU`;
    views.present("s", diagView([...fields("a"), table("TCTRL_U_ERF_AUFTRAG", 1, c1, 22)]), true);
    views.present("s", diagView([...fields("a"), table("TCTRL_U_ERF_AUFTRAG", 2, c2, 22)], { popup: ['r0  SPOP-TEXTLINE1@6="Information"'] }));
    const after = views.present("s", diagView([...fields("a"), table("TCTRL_U_ERF_AUFTRAG", 2, c2, 22)]));
    // The popup's answer gave the new columns last: the whole view says so. The diff counted from before the popup
    // has the table's line whole (its columns changed), and is longer than that view.
    expect(after).toStartWith(HEADER);
    expect(after).toContain('r22  table TCTRL_U_ERF_AUFTRAG "All items"  2 rows (2 with data on show), 109 columns: as listed before');
    expect(after).not.toContain("columns as before");
    const d = diffViews(diagView([...fields("a"), table("TCTRL_U_ERF_AUFTRAG", 1, c1, 22)]), diagView([...fields("a"), table("TCTRL_U_ERF_AUFTRAG", 2, c2, 22)])).text;
    expect(d).toContain("| Rejection VBAP-ABGRU | (79 more");
  });
  test("after the full view (sap_look full), the next answer gives the columns whole: the agent holds the full view's", () => {
    const g = (rows: number, v = "x") => diagView([...fields("a"), `${grid("CONTAINER (shell 7)", rows, "F")}`, ...Array.from({ length: rows }, (_, i) => `  row ${i}: ${v}${i} | b${i}`)]);
    for (const next of [g(3, "y"), diagView([...fields("a"), grid("CONTAINER (shell 7)", 3, "F")], { popup: ['r0  SPOP-TEXTLINE1@6="Partners"'] })]) {
      const views = new Views("diff");
      views.present("s", g(3), true);
      views.shownFull("s", g(3));
      const answer = views.present("s", next);
      expect(answer).toContain(grid("CONTAINER (shell 7)", 3, "F"));
      expect(answer).not.toContain("as before");
      expect(answer).not.toContain("as listed before");
    }
  });
  test("after the full view, answers that leave the grid out (a diff, NO CHANGE) do not count its columns as given", () => {
    const g = (rows: string[], status = "S: Ready") => diagView([...fields("a"), grid("CONTAINER (shell 7)", 3, "F"), ...rows, `sbar  status  ${status}`]);
    const rows = (v: string) => [`  row 0: a0 | b0`, `  row 1: ${v} | b1`, `  row 2: a2 | b2`];
    const popup = diagView([...fields("a"), grid("CONTAINER (shell 7)", 3, "F"), ...rows("NEW"), "sbar  status  S: Ready"], { popup: ['r0  SPOP-TEXTLINE1@6="Partners"'] });
    for (const between of [g(rows("a1"), "S: Saved as draft"), g(rows("a1"))]) {
      for (const last of [g(rows("NEW")), popup]) {
        const views = new Views("diff");
        views.present("s", g(rows("a1")), true);
        views.shownFull("s", g(rows("a1")));
        const quiet = views.present("s", between);
        expect(quiet).toMatch(/^(CHANGED|NO CHANGE)/);
        expect(quiet).not.toContain("CONTAINER");
        const answer = views.present("s", last);
        expect(answer).toContain(grid("CONTAINER (shell 7)", 3, "F"));
        expect(answer).not.toContain("as before");
        expect(answer).not.toContain("as listed before");
      }
    }
  });
  test("is the screen as given last: as the driver reads it, before its hints", () => {
    const views = new Views("diff");
    views.present("s", view(), true);
    views.present("s", view("b"));
    expect(views.unchanged("s", view("b"))).toBe(true);
    expect(views.unchanged("s", view())).toBe(false);
  });
  test("a diff is weighed against the whole view, not the shorter one with its hints", () => {
    // Most fields change: the diff is under 60% of the view with its keys, over 60% of the view without them.
    const wide = (v: string) =>
      ["TRANSACTION FB50  PROGRAM SAPMF05A  SCREEN 1001  SYSTEM XYZ (100)  USER TESTER  MODE 0", 'WINDOW 0  "Enter G/L Account Document"  area 26x185', MENU, KEYS, TOOLBAR, ...Array.from({ length: 5 }, (_, i) => `r${i}  Field ${i}  F-${i}@17="${i < 4 ? v : "same"}"`)].join("\n");
    const views = new Views("diff");
    views.present("s", wide("a"));
    // 207 characters of diff: 33% of the whole view, 62% of it with menu, keys and toolbar as listed before.
    expect(views.present("s", wide("b"))).toStartWith("CHANGED 4 of");
  });
  test("and a diff longer than the view with its hints is not taken: the shorter view goes out (Web GUI, ME21N)", () => {
    const legend = `  columns: ${Array.from({ length: 40 }, (_, i) => `${i + 1} Col${i}=ctxtMEPO1211-F${i}`).join(", ")}`;
    const screen = (tab: string) =>
      ["TRANSACTION ME21N  PROGRAM SAPLMEGUI  SCREEN 14", 'WINDOW wnd[0]  "Create Purchase Order"', ...Array.from({ length: 6 }, (_, i) => `ctxt${tab}-F${i}  field  ${tab} field ${i} = "${i}"  (edit)`), "tblSAPLMEGUITC_1211  table  rows 15 (visible 8)", legend, "  row 0: Material=100-100"].join("\n");
    const views = new Views("diff");
    views.present("s", screen("ORG"));
    const next = views.present("s", screen("DLV"));
    expect(next).toStartWith("TRANSACTION ME21N");
    expect(next).toContain("  columns: as listed before");
  });
});
