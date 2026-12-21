import { describe, expect, test } from "bun:test";
import { onlyColumns, type Page, pageOf, readRows, type RowSource, titleRowsOf } from "../../src/core/rows.js";
import { ActionError } from "../../src/core/types.js";

const FRAME = ["TRANSACTION ZT05  PROGRAM ZLIST  SCREEN 500", 'WINDOW wnd[0]  "Synthetic list (93 entries)"'];

/** A made-up grid of `total` rows that shows `visible` at a time, as a reader would write it. */
function grid(total: number, visible: number): RowSource & { scrolls: number[] } {
  let first = 0;
  const scrolls: number[] = [];
  return {
    scrolls,
    scrollTo: async (row) => {
      scrolls.push(row);
      first = Math.max(0, Math.min(row, total - visible));
    },
    block: async () => {
      const block = [...FRAME, `wnd[0]/usr/cntlG/shellcont/shell  grid  ${total} rows; columns: A=Doc | B=Type`, ...Array.from({ length: Math.min(visible, total) }, (_, i) => `  row ${first + i}: ${1000 + first + i} | OR`), `  ... ${total - visible} more rows (shown: ${first} to ${first + visible - 1}; scroll for the others)`].join("\n");
      return { block, screen: block };
    },
  };
}

/** An ABAP editor of `total` lines that shows `visible` at a time. Lines are numbered from 1. */
function editor(total: number, visible: number): RowSource & { scrolls: number[] } {
  let first = 1;
  const scrolls: number[] = [];
  return {
    scrolls,
    scrollTo: async (row) => {
      scrolls.push(row);
      const start = row < 1 ? 1 : row;
      first = Math.max(1, Math.min(start, Math.max(1, total - visible + 1)));
    },
    block: async () => {
      const n = Math.min(visible, Math.max(0, total - first + 1));
      const lines = Array.from({ length: n }, (_, i) => `  line ${first + i}: L${first + i}`);
      const head = `wnd[0]/usr/cntlE/shellcont/shell  abap-editor  ${total} lines, cursor 1:1; lines ${first} to ${first + n - 1} of ${total}`;
      const block = [...FRAME, head, ...lines].join("\n");
      return { block, screen: block };
    },
  };
}

describe("pageOf: the rows of a control, numbered in the whole list", () => {
  test("a grid's rows carry their own numbers", () => {
    const p = pageOf([...FRAME, "wnd[0]/usr/cntlG/shellcont/shell  grid  93 rows; columns: A=Doc", "  row 25: 1025", "  row 26: 1026", "  ... 91 more rows (shown: 25 to 26; scroll for the others)"].join("\n"));
    expect(p.kind).toBe("grid");
    expect(p.total).toBe(93);
    expect(p.rows).toEqual([
      { n: 25, text: "  row 25: 1025" },
      { n: 26, text: "  row 26: 1026" },
    ]);
  });
  test("a table control counts rows on the screen: `first` is added", () => {
    const p = pageOf([...FRAME, "wnd[0]/usr/tblT  table  rows 171 (visible 2, first 60); columns: Name", 'wnd[0]/usr/tblT/txtZ-NAME[0,0]  field  Name = "sixty"  (read-only)', 'wnd[0]/usr/tblT/txtZ-NAME[0,1]  field  Name = "sixty-one"  (read-only)'].join("\n"));
    expect(p.kind).toBe("table");
    expect(p.total).toBe(171);
    expect(p.rows).toEqual([
      { n: 60, text: "  row 60: Name=sixty", cell: 0 },
      { n: 61, text: "  row 61: Name=sixty-one", cell: 1 },
    ]);
  });
  test("a list keeps its title rows apart: they do not scroll", () => {
    const p = pageOf([...FRAME, "wnd[0]/usr  list  201 rows (visible 2, first 34, below 1 title rows; scroll for the others)", "wnd[0]/usr/lbl[3,0]  label  Type", "wnd[0]/usr/lbl[3,1]  label  AA", "wnd[0]/usr/lbl[3,2]  label  BB"].join("\n"));
    expect(p.kind).toBe("list");
    expect(p.titles).toEqual(["  title 0: Type {3}"]);
    expect(p.rows).toEqual([
      { n: 34, text: "  row 34: AA {3}", cell: 1 },
      { n: 35, text: "  row 35: BB {3}", cell: 2 },
    ]);
  });
  test("an ABAP editor's lines keep the gutter numbers", () => {
    const p = pageOf([...FRAME, "wnd[0]/usr/cntlE/shellcont/shell  abap-editor  2400 lines, cursor 13:1; lines 120 to 121 of 2400", "  line 120: REPORT z.", "  line 121: WRITE 'hi'."].join("\n"));
    expect(p.kind).toBe("editor");
    expect(p.total).toBe(2400);
    expect(p.rows).toEqual([
      { n: 120, text: "  line 120: REPORT z." },
      { n: 121, text: "  line 121: WRITE 'hi'." },
    ]);
  });
  test("a tree's nodes are counted from the first one shown", () => {
    const p = pageOf([...FRAME, "wnd[0]/usr/cntlT/shellcont/shell  tree  2 nodes shown of 900 (first 300; scroll for the others)", "  A  {node 1}", "  B  {node 2}"].join("\n"));
    expect(p.kind).toBe("tree");
    expect(p.total).toBe(900);
    expect(p.rows.map((r) => r.n)).toEqual([300, 301]);
  });
});

describe("readRows: a range, read by scrolling", () => {
  test("scrolls page by page and gives exactly the rows asked for", async () => {
    const g = grid(93, 25);
    const out = (await readRows(g, "cntlG/shell", 30, 59)).split("\n");
    expect(g.scrolls).toEqual([30, 55]);
    expect(out.slice(0, 3)).toEqual([...FRAME, "cntlG/shell  grid  93 rows; columns: A=Doc | B=Type"]);
    expect(out[3]).toBe("  row 30: 1030 | OR");
    expect(out[32]).toBe("  row 59: 1059 | OR");
    expect(out[33]).toBe("  (rows 30 to 59 of 93; the control is now scrolled there.)");
    expect(out.length).toBe(34);
  });
  test("a range that runs past the end stops at the last row", async () => {
    const g = grid(93, 25);
    const out = (await readRows(g, "cntlG/shell", 80, 120)).split("\n");
    expect(out.filter((l) => l.startsWith("  row ")).length).toBe(13);
    expect(out.at(-1)).toBe("  (rows 80 to 92 of 93 (the end); the control is now scrolled there.)");
    expect(g.scrolls).toEqual([80]);
  });
  test("a range the list does not have says so", async () => {
    expect((await readRows(grid(93, 25), "cntlG/shell", 200, 220)).split("\n").at(-1)).toBe("  (no rows 200 to 220: the control has rows 0 to 92)");
  });
  test("an editor range reaches the last line", async () => {
    const e = editor(100, 49);
    const out = await readRows(e, "cntlE/shell", 51, 100);
    expect(out).toContain("  line 100: L100");
    expect(out).toContain("(lines 51 to 100 of 100 (the end);");
  });
  test("a control that is gone, or one without rows, is an error for the agent", async () => {
    const gone: RowSource = { scrollTo: async () => {}, block: async () => undefined };
    expect(readRows(gone, "cntlG/shell", 0, 9)).rejects.toThrow(ActionError);
    const one = [...FRAME, 'wnd[0]/usr/ctxtZ  field  Z = "1"  (edit)'].join("\n");
    const field: RowSource = { scrollTo: async () => {}, block: async () => ({ block: one, screen: one }) };
    expect(readRows(field, "ctxtZ", 0, 9)).rejects.toThrow("has no rows to read");
  });
});

describe("onlyColumns on a table control (live 2026-11-20, VA03 items)", () => {
  const legend = "  columns: 0 Item=txtVBAP-POSNR (read-only), 1 Material=ctxtRV45A-MABNR (read-only), 2 Order Quantity=txtRV45A-KWMENG (read-only), 4 Description=txtVBAP-ARKTX (read-only), 67 Description=txtTPRIT-BEZEI; 41 more to the right";
  const page = (): Page => ({
    head: "wnd[0]/usr/tblT  table  rows 5 (visible 2, first 0)",
    frame: FRAME,
    kind: "table",
    titles: [legend],
    rows: [{ n: 0, text: "  row 0: Item=10; Material=M-17; Order Quantity=3; Description [col 4]=Jotachi SN4000; Description [col 67]=Bulk" }],
    total: 5,
  });
  test("columns asked for by their cell ids, or by the SAP name in them, are kept (they came back empty)", () => {
    expect(onlyColumns(page(), ["txtVBAP-POSNR", "ctxtRV45A-MABNR", "txtRV45A-KWMENG"]).rows[0]?.text).toBe("  row 0: Item=10; Material=M-17; Order Quantity=3");
    expect(onlyColumns(page(), ["VBAP-POSNR", "RV45A-KWMENG"]).rows[0]?.text).toBe("  row 0: Item=10; Order Quantity=3");
  });
  test("by id, of two columns with one title only that one; by title, both, as before", () => {
    expect(onlyColumns(page(), ["txtVBAP-ARKTX"]).rows[0]?.text).toBe("  row 0: Description [col 4]=Jotachi SN4000");
    expect(onlyColumns(page(), ["Item", "Description"]).rows[0]?.text).toBe("  row 0: Item=10; Description [col 4]=Jotachi SN4000; Description [col 67]=Bulk");
  });
  test("a column asked for with no value in a row is said empty, not left out", () => {
    const p = { ...page(), rows: [{ n: 0, text: "  row 0: Item=10; Material=M-17" }] };
    expect(onlyColumns(p, ["Item", "Order Quantity"]).rows[0]?.text).toBe('  row 0: Item=10; Order Quantity=""');
  });
  test("no column of the table: said, with the columns it has", () => {
    // Every column, and a note with the columns it has (SAP-58: a read never fails on a column name).
    const none = onlyColumns(page(), ["VBELN"]);
    expect(none.said).toStartWith("no column VBELN in this table, so every column is here: its columns are item=txtVBAP-POSNR");
    expect(none.rows).toEqual(page().rows);
  });
});

describe("onlyColumns: a legend with columns that have no cell id (MIRO items, bench 2026-12-09)", () => {
  // Columns with no cell read are named without "=id": they swallowed the title of the column after them.
  const legend =
    '  columns: 7 PO Text=txtDRSEG-TXZ01 (read-only), 8 Outline agreement=ctxtDRSEG-ERP_CONTRACT_ID (read-only), 11 Central Contract Item, 13 Service Selection, 14 Tax Code=cmbDRSEG-MWSKZ; 7 more to the left (scroll "to":"left"): Item, Amount';
  const page = (): Page => ({
    head: "wnd[0]/usr/tblM  table  rows 2 (visible 2)",
    frame: FRAME,
    kind: "table",
    titles: [legend],
    rows: [{ n: 0, text: "  row 0: PO Text=Casings; Tax Code=VA (19% domestic input tax)" }],
    total: 2,
  });
  test("a column after one with no id is found by its title and by its id", () => {
    for (const want of ["Tax Code", "cmbDRSEG-MWSKZ", "DRSEG-MWSKZ"]) {
      const p = onlyColumns(page(), [want]);
      expect(p.said).toBeUndefined();
      expect(p.rows[0]?.text).toBe("  row 0: Tax Code=VA (19% domestic input tax)");
    }
  });
  test("a column with no id is found by its title; a name of no column is still said", () => {
    expect(onlyColumns(page(), ["PO Text", "Service Selection"]).rows[0]?.text).toBe('  row 0: PO Text=Casings; Service Selection=""');
    expect(onlyColumns(page(), ["Vendor"]).said).toStartWith("no column Vendor in this table");
  });
});

/**
 * A classic list as Web GUI shows it on ECC FBL5N (2026-11-22): 3 title rows that stay, 40 rows below them,
 * 22 on screen. Its scrollbar calls 22 rows a page at the top and 21 once the list has moved, while the same
 * 22 are drawn; the reader's head then says "below 4 title rows" instead of 3.
 */
function fbl5nList(total = 40, drawn = 22, titles = 3, blank = 0): RowSource & { scrolls: number[] } {
  let first = 0;
  const scrolls: number[] = [];
  return {
    scrolls,
    scrollTo: async (row) => {
      scrolls.push(row);
      first = Math.max(0, Math.min(row, total - drawn + 1));
    },
    block: async () => {
      const visible = first === 0 ? drawn : drawn - 1;
      const lines = Math.min(drawn, total - first);
      const last = titles + lines - 1;
      const head = `wnd[0]/usr  list  ${total} rows (visible ${visible}${first ? `, first ${first}` : ""}, below ${last + 1 - visible} title rows; scroll for the others)`;
      const block = [
        ...FRAME,
        head,
        ...Array.from({ length: titles }, (_, i) => `wnd[0]/usr/lbl[0,${i}]  label  Title ${i}`),
        // The last `blank` lines of the list hold nothing: no cell.
        ...Array.from({ length: lines }, (_, i) => `wnd[0]/usr/lbl[0,${titles + i}]  label  Item ${first + i}`).filter((_, i) => first + i < total - blank),
      ].join("\n");
      return { block, screen: block };
    },
  };
}

describe("readRows: a classic list whose page shrinks once it moves (live 2026-11-22, ECC FBL5N)", () => {
  // A row on screen when the read ends also says its cell row.
  const items = (out: string) => [...out.matchAll(/^ {2}row (\d+)(?: \(cell row \d+\))?: Item (\d+)/gm)].map((m) => [Number(m[1]), Number(m[2])]);
  test("every row once, under its own number, across the page boundary", async () => {
    const out = await readRows(fbl5nList(), "usr", 0, 100);
    const got = items(out);
    expect(got.length).toBe(40);
    expect(got.every(([n, item]) => n === item)).toBe(true);
    expect(out).toContain("  title 2: Title 2");
  });
  test("a list whose last line is blank: the read says which line is its last, and a read past it says so too", async () => {
    const out = await readRows(fbl5nList(40, 22, 3, 1), "usr", 0, 39);
    expect(items(out).length).toBe(39);
    expect(out).toContain("Row 38 is the list's last line with anything in it (SAP counts 40 lines, blank ones included).");
    const past = await readRows(fbl5nList(40, 22, 3, 1), "usr", 39, 39);
    expect(past).toContain("(no rows 39 to 39: row 38 is the list's last line with anything in it; SAP counts 40 lines, blank ones included)");
  });
  test("a range that starts below the top measures the title rows on a page one line on (core/rows.ts readList)", async () => {
    const src = fbl5nList();
    const got = items(await readRows(src, "usr", 25, 39));
    expect(src.scrolls[0]).toBe(25);
    // 25 is past the last page (19): the probe asks for one line after where the list stopped.
    expect(src.scrolls[1]).toBe(20);
    expect(got.map(([n]) => n)).toEqual(Array.from({ length: 15 }, (_, i) => 25 + i));
    expect(got.every(([n, item]) => n === item)).toBe(true);
  });
  test("the boundary row that was lost: rows 21 to 23 of a list read from the top", async () => {
    const got = items(await readRows(fbl5nList(60), "usr", 0, 59));
    expect(got.map(([n]) => n)).toEqual(Array.from({ length: 60 }, (_, i) => i));
    expect(got.every(([n, item]) => n === item)).toBe(true);
  });
});

describe("a column that is not there: the error lists the columns close to it (Astra's review, 2026-11-23)", () => {
  const cols = ["MANDT=Client", "LAND1=Country", "LAENG=Length", "LAENG2=Length of postal code", "BREIT=Width", "LNPLZ=Postal code length", "WAERS=Currency"];
  const grid: Page = { head: `cntlG/shell  grid  3 rows; columns: ${cols.join(" | ")}`, frame: [], titles: [], kind: "grid", rows: [], total: 3 };
  test("only the columns whose id or title holds a word of the name", () => {
    expect(onlyColumns(grid, ["length code"]).said).toBe(
      "no column length code in this grid, so every column is here: the columns close to it are LAENG=Length | LAENG2=Length of postal code | LNPLZ=Postal code length (3 of 7)",
    );
  });
  test("one of several names that is not there is said, with the columns close to it (VA05 live: NETWR is VBAP_NETWR)", () => {
    expect(onlyColumns(grid, ["LAND1", "length code"]).head).toBe(
      "cntlG/shell  grid  3 rows; columns: LAND1=Country  (1 of 7 columns; no column length code: the columns close to it are LAENG=Length | LAENG2=Length of postal code | LNPLZ=Postal code length (3 of 7))",
    );
  });
  test("no column close to it: all of them", () => {
    expect(onlyColumns(grid, ["XYZ"]).said).toEndWith(`its columns are ${cols.join(" | ")}`);
  });
  test("linear time on adversarial long headers (CodeQL js/polynomial-redos)", () => {
    const n = 20_000;
    const block = `TRANSACTION X\nWINDOW wnd[0]  "T"\nwnd[0]/usr/cntlG/shell  grid  ${"9".repeat(n)}x; columns: A=One`;
    const t0 = performance.now();
    expect(pageOf(block).total).toBeUndefined();
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

/** A table control of `total` rows, `visible` shown; `held` keeps it where it is, `refuse` does not scroll on purpose. */
function table(total: number, visible: number, opts: { first?: number; held?: boolean; refuse?: boolean } = {}): RowSource {
  let first = opts.first ?? 0;
  return {
    scrollTo: async (row) => {
      if (opts.refuse) return false;
      if (!opts.held) first = Math.max(0, Math.min(row, total - visible));
    },
    block: async () => {
      const cells = Array.from({ length: visible }, (_, i) => `wnd[0]/usr/tblT/txtZ-NAME[0,${i}]  field  Name = "N${first + i}"  (read-only)`);
      const block = [...FRAME, `wnd[0]/usr/tblT  table  rows ${total} (visible ${visible}${first ? `, first ${first}` : ""}); columns: Name`, ...cells].join("\n");
      return { block, screen: block };
    },
  };
}

describe("rows a read did not reach: the cause said is the one that held", () => {
  test("a control with no rows says so, not rows 0 to -1", async () => {
    const empty: RowSource = {
      scrollTo: async () => {},
      block: async () => {
        const block = [...FRAME, "wnd[0]/usr/cntlG/shellcont/shell  grid  0 rows (the list is empty: SAP found no data for it); columns: A=Doc"].join("\n");
        return { block, screen: block };
      },
    };
    const out = await readRows(empty, "cntlG/shell", 0, 10);
    expect(out).toContain("(no rows 0 to 10: the control has no rows)");
    expect(out).not.toContain("-1");
  });

  test("the page limit ends a long read: read from the next row, not SAP did not scroll", async () => {
    const out = await readRows(table(300, 2), "tblT", 0, 199);
    expect(out).toContain("Rows 120 to 199 are not read in one call: read from row 120.");
    expect(out).not.toContain("SAP did not scroll");
  });

  test("a table SAP held: SAP did not scroll the table there", async () => {
    const out = await readRows(table(13, 6, { held: true }), "tblT", 0, 12);
    expect(out).toContain("Rows 6 to 12 are not read: SAP did not scroll the table there.");
  });

  test("a source that did not scroll on purpose: the rows are named, no cause of SAP's", async () => {
    const below = await readRows(table(13, 6, { refuse: true }), "tblT", 0, 12);
    expect(below).toContain("Rows 6 to 12 are not read.");
    expect(below).not.toContain("SAP did not scroll");
    const above = await readRows(table(13, 6, { first: 6, refuse: true }), "tblT", 0, 5);
    expect(above).toContain("Rows 0 to 5 are not read.");
    expect(above).not.toContain("SAP did not scroll");
    expect(above).not.toContain("hold nothing");
  });
});

describe("a read leaves the control where the screen had it, or says where it is now", () => {
  // A table and a tree of their own (not the ones above): a table that SAP stops scrolling, a tree with a head.
  const FRAME = ["TRANSACTION ZT05  PROGRAM ZTAB  SCREEN 100", 'WINDOW wnd[0]  "Synthetic table"'];
  const T = "wnd[0]/usr/tblZTAB";

  /** A table control of 41 rows, 10 shown, at `start`; once `refuse` is set, a scroll does nothing and says so (false). */
  function table(start: number) {
    let first = start;
    let refuse = false;
    const block = () =>
      [...FRAME, `${T}  table  rows 41 (visible 10${first ? `, first ${first}` : ""}); columns: Name`, ...Array.from({ length: 10 }, (_, i) => `${T}/txtZ-NAME[0,${i}]  field  Name = "N${first + i}"  (read-only)`)].join("\n");
    const src: RowSource & { at: () => number; refuse: () => void } = {
      at: () => first,
      refuse: () => void (refuse = true),
      scrollTo: async (row) => {
        if (refuse) return false;
        first = Math.max(0, Math.min(row, 31));
        return true;
      },
      block: async () => ({ block: block(), screen: block() }),
    };
    return src;
  }

  test("a table that does not scroll back after a read: the answer says where it is, not where it was", async () => {
    const src = table(10);
    const before = (await src.block())!.block;
    // The read scrolls to row 0; then SAP refuses to scroll (a warning): the table stays at 0.
    const scrollTo = src.scrollTo.bind(src);
    let calls = 0;
    src.scrollTo = async (row) => {
      const r = await scrollTo(row);
      if (++calls === 1) src.refuse();
      return r;
    };
    const out = await readRows(src, "tblZTAB", 0, 5, undefined, { block: before, screen: before });
    expect(src.at()).toBe(0);
    expect(out).not.toContain("scrolled back to row 10");
    expect(out).not.toContain("is row 10 now");
  });

  /** A Web GUI tree of 30 nodes that shows 5, at `start`: its head says which rows are on screen. */
  function tree(start: number) {
    let first = start;
    const TR = "wnd[0]/usr/cntlTREE/shellcont/shell";
    const block = () =>
      [...FRAME, `${TR}  tree  5 nodes shown of 30 (rows ${first} to ${first + 4} on screen; scroll for the others; an action on any node scrolls to it)`, ...Array.from({ length: 5 }, (_, i) => `  Node ${first + i}  {node K${first + i}}`)].join("\n");
    const src: RowSource & { at: () => number } = {
      at: () => first,
      scrollTo: async (row) => {
        first = Math.max(0, Math.min(row, 25));
        return true;
      },
      block: async () => ({ block: block(), screen: block() }),
    };
    return src;
  }

  test("a read of a whole tree leaves it where the screen had it, and says that actions scroll to a node (SPRO, Codex 2026-12-15)", async () => {
    const src = tree(10);
    const before = (await src.block())!.block;
    const out = await readRows(src, "cntlTREE/shellcont/shell", 0, 29, undefined, { block: before, screen: before });
    expect(out).toContain("  Node 0  {node K0}");
    expect(out).toContain("  Node 29  {node K29}");
    expect(src.at()).toBe(10);
    expect(out).toContain("tree  5 nodes shown of 30 (rows 10 to 14 on screen;");
    expect(out).toContain("the tree is scrolled back to row 10, as it was; an action on any node scrolls to it.");
  });
});

describe("a list whose lines hold input cells (GitHub #138)", () => {
  /** A list of 10 lines below 2 title rows, 4 on screen from `first`, each line with an input cell. */
  const page = (first: number) =>
    pageOf(
      [
        ...FRAME,
        `wnd[0]/usr  list  10 rows (visible 4, first ${first}, below 2 title rows; scroll for the others)`,
        "wnd[0]/usr/lbl[0,0]  label  Title",
        "wnd[0]/usr/lbl[0,1]  label  Key",
        "wnd[0]/usr/lbl[10,1]  label  Text",
        ...Array.from({ length: 4 }, (_, i) => [`wnd[0]/usr/lbl[0,${i + 2}]  label  K${first + i}`, `wnd[0]/usr/txt[10,${i + 2}]  field   = "T${first + i}"  (edit)`]).flat(),
      ].join("\n"),
    );
  test("a read of rows keeps the cell's column, so pages compare and title rows are found", () => {
    const [a, b] = [page(0), page(3)];
    expect([...a.screen.values()].join("\n")).not.toContain("txt[");
    expect(titleRowsOf([a, b], 0)).toBe(2);
  });
  test("cols keeps the input cells' column", () => {
    const rows = onlyColumns(page(0), ["Text"]).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).toContain(String.raw`\"T0\"`);
  });
});
