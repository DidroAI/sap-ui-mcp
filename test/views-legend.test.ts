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

describe("DIAG: a window's menu, keys and toolbar said once while they stay the same on a visit to a screen", () => {
  const keys = "keys: Item (F2) | Back (F3) | Display material (F8) | Select (F9) | Cancel (F12) | Exit (Shift+F3) | Header (Shift+F4)";
  const toolbar = "toolbar: Display document flow (F5) | Status overview (Ctrl+F12) | Display sales summary (Shift+F7) | Display sold-to party (F6)";
  const menu = 'menu: Sales document | Edit | Goto | Extras | Environment | System | Help  (every entry: sap_look id "mbar")';
  const view = (o: { keys?: string; field?: string; screen?: string; popup?: boolean } = {}) =>
    [
      `TRANSACTION VA03  PROGRAM SAPMV45A  SCREEN ${o.screen ?? "4001"}  SYSTEM XYZ (100)  USER TESTER  MODE 0`,
      'WINDOW 0  "Display Order 4711: Overview"  area 26x185',
      menu,
      ...(o.popup ? ["(behind the popup: its keys and toolbar are left out)"] : [o.keys ?? keys, toolbar]),
      `r0  Order  VBAK-VBELN@17="4711"  Net value  VBAK-NETWR@56="${o.field ?? "100"}"`,
      ...Array.from({ length: 10 }, (_, i) => `r${i + 1}  Field ${i}  F-${i}@17="${i}"`),
      ...(o.popup ? ['WINDOW 1 popup  "Information"  SAPLSPO1 0200  at r6 c25  area 6x46', "keys: Continue (Enter) | Cancel (F12) | Help (F1) | Print (Ctrl+P) | Find (Ctrl+F) | Find next (Ctrl+G)", 'r0  SPOP-TEXTLINE1@6="Saved"'] : []),
    ].join("\n");
  test("a second whole view of the screen says they are as listed before; the fields are all there", () => {
    const views = new Views("diff");
    expect(views.present("s", view(), true)).toContain(keys);
    const again = views.present("s", view(), true).split("\n");
    expect(again.slice(2, 5)).toEqual(["menu: as listed before", "keys: as listed before", "toolbar: as listed before"]);
    expect(again).toContain('r0  Order  VBAK-VBELN@17="4711"  Net value  VBAK-NETWR@56="100"');
  });
  test("keys that changed are given whole, and as listed before means the last ones given", () => {
    const views = new Views("diff");
    const other = keys.replace(" | Header (Shift+F4)", " | Save (Ctrl+S)");
    views.present("s", view(), true);
    expect(views.present("s", view({ keys: other }), true)).toContain(other);
    // The first keys again: listed two views ago, not last, so given whole.
    expect(views.present("s", view(), true)).toContain(keys);
  });
  test("another screen in between, and they come whole again", () => {
    const views = new Views("diff");
    views.present("s", view(), true);
    views.present("s", view({ screen: "0102" }), true);
    expect(views.present("s", view(), true)).toContain(keys);
  });
  test("a popup's keys are its own: given whole the first time", () => {
    const views = new Views("diff");
    views.present("s", view(), true);
    const popup = views.present("s", view({ popup: true }), true);
    expect(popup).toContain("menu: as listed before");
    expect(popup).toContain("keys: Continue (Enter) | Cancel (F12)");
  });
  test("a diff compares them as the lines they stand for", () => {
    const views = new Views("diff");
    views.present("s", view(), true);
    const d = views.present("s", view({ field: "250" }));
    expect(d).toStartWith("CHANGED 1 of");
    expect(d).toContain('~ r0  Order  VBAK-VBELN@17="4711"  Net value  VBAK-NETWR@56="250"');
    expect(d).not.toContain("keys");
    expect(legendsOf(view(), view().replace(keys, "keys: as listed before"))).toBe(view());
  });
  test("a diff is weighed against the whole view, not the shorter one with its hints", () => {
    // Most fields change: the diff is under 60% of the view with its keys, over 60% of the view without them.
    const wide = (v: string) =>
      [
        "TRANSACTION FB50  PROGRAM SAPMF05A  SCREEN 1001  SYSTEM XYZ (100)  USER TESTER  MODE 0",
        'WINDOW 0  "Enter G/L Account Document"  area 26x185',
        menu,
        keys,
        toolbar,
        ...Array.from({ length: 5 }, (_, i) => `r${i}  Field ${i}  F-${i}@17="${i < 4 ? v : "same"}"`),
      ].join("\n");
    const views = new Views("diff");
    views.present("s", wide("a"));
    const next = views.present("s", wide("b"));
    // 207 characters of diff: 33% of the whole view, 62% of it with menu, keys and toolbar as listed before.
    expect(next).toStartWith("CHANGED 4 of");
  });
});
