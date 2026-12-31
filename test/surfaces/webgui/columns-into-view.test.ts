/**
 * Columns of a Web GUI table control out of view sideways, brought into view for a read with "cols" or an action.
 * Synthetic tables: no SAP, no browser.
 */
import { describe, expect, test } from "bun:test";
import { compact } from "../../../src/view/compact.js";
import { type RowSource, readRows } from "../../../src/view/rows.js";
import { columnsIntoView, columnsTowards } from "../../../src/surfaces/webgui/lists.js";
import type { WebGuiSession } from "../../../src/surfaces/webgui/session.js";
import type { Scrolled } from "../../../src/surfaces/webgui/page/grid.js";

const session = undefined as unknown as WebGuiSession;

// Web GUI brings the columns "cols" names into view by scrolling the table sideways a page at a time
// (surfaces/webgui/lists.ts columnsIntoView). MIGO's wide columns made pages jump past the column asked for each way (45-56,
// then 64-76, and back): the scrolls went back and forth 12 times, about 5 s (live 2026-12-15).
describe("columnsIntoView stops when the pages jump past the column each way", () => {
  const SID = "wnd[0]/usr/tblSAPLZZTC";
  const TITLES = Array.from({ length: 77 }, (_, c) => `Col ${c}`);

  /** A table whose pages to the right and left are `pages` in turn (columns on screen after 0 and 1, fixed), from `at`. */
  function table(pages: [number, number][], at: number) {
    let page = at;
    const scrolls: string[] = [];
    const view = () => {
      const [a, b] = pages[page] ?? [2, 12];
      return [`${SID}  table  rows 3 (visible 3); columns on screen: 0-1,${a}-${b}; columns: ${TITLES.join(" | ")}`].join("\n");
    };
    const io = {
      scroll: async (to: "right" | "left"): Promise<Scrolled> => {
        scrolls.push(to);
        const from = page;
        page = Math.max(0, Math.min(pages.length - 1, page + (to === "right" ? 1 : -1)));
        return { sid: SID, from, first: page, visible: 11, total: pages.length, moved: true } as Scrolled;
      },
      look: async () => view(),
    };
    return { io, scrolls, view };
  }

  test("column 60 between the pages 45-56 and 64-76: one scroll right, then no scroll back", async () => {
    const t = table(
      [
        [2, 12],
        [13, 23],
        [24, 34],
        [35, 44],
        [45, 56],
        [64, 76],
      ],
      4,
    );
    const now = await columnsIntoView(session, t.view(), SID, ["60"], t.io);
    expect(t.scrolls).toEqual(["right"]);
    expect(now).toContain("columns on screen: 0-1,64-76");
  });
  test("column 20 to the left of 34-44: scrolled left page by page until it is on screen", async () => {
    const t = table(
      [
        [2, 11],
        [12, 22],
        [23, 33],
        [34, 44],
      ],
      3,
    );
    const now = await columnsIntoView(session, t.view(), SID, ["Col 20"], t.io);
    expect(t.scrolls).toEqual(["left", "left"]);
    expect(now).toContain("columns on screen: 0-1,12-22");
  });
  test("a column already on screen: no scroll", async () => {
    const t = table([[2, 12]], 0);
    expect(await columnsIntoView(session, t.view(), SID, ["5"], t.io)).toBeUndefined();
    expect(t.scrolls).toEqual([]);
  });
});

// A read with "cols" of a table control whose columns asked for lie on both sides of one page sideways (SAP-155,
// field test 2026-12-16): VL03N's item table, scrolled to columns 11 to 23, was read for "Deliv. Qty" (to the left)
// and "Plnt, SLoc" (to the right). The read brought in one side and answered "no column" for the other, while the
// legend listed them. Now the others are read in more passes, the table scrolled sideways toward them one side at a
// time (view/rows.ts readRows, surfaces/webgui/lists.ts columnsTowards); a column it cannot reach is said not read, with the
// way to it.
const SID = "wnd[0]/usr/tblSAPMV50ATC_LIPS_OVER";
const NAMED: Record<number, string> = { 0: "Itm", 1: "Material", 2: "Deliv. Qty", 3: "Un", 4: "Description", 8: "ItCa", 13: "Open Qty", 18: "Picked Qty", 32: "Plnt", 33: "SLoc" };
const TITLES = Array.from({ length: 36 }, (_, c) => NAMED[c] ?? `Field ${c}`);
/** Item 20 of delivery 80006776, by column. */
const ITEM: Record<number, string> = { 0: "20", 1: "TG11", 2: "1", 3: "PC", 4: "Trad.Good 11", 8: "TAN", 13: "1", 18: "0", 32: "1710", 33: "171A" };

interface Fake {
  /** The first column after the two fixed ones (a page sideways is 11 columns). */
  start?: number;
  /** A Web GUI that does not let the server scroll rows. */
  stuck?: boolean;
  /** The furthest a scroll to the right goes (the field: one page and no further). */
  maxStart?: number;
  /** A sideways scroll SAP refuses (no scrollbar object). */
  refused?: boolean;
  titles?: string[];
  rows?: Record<number, string>[];
}

/** The table: columns 0 and 1 fixed, then 11 from `start`; `scrolls` lists the sideways scrolls. */
function vl03n(o: Fake = {}) {
  const titles = o.titles ?? TITLES;
  const rows = o.rows ?? [ITEM];
  let start = o.start ?? 11;
  const scrolls: string[] = [];
  const drawn = () => [0, 1, ...Array.from({ length: 11 }, (_, k) => start + k).filter((c) => c < titles.length)];
  const screen = () =>
    [
      "TRANSACTION VL03N  PROGRAM SAPMV50A  SCREEN 1000  SYSTEM S4H (300)",
      'WINDOW wnd[0]  "Outbound Delivery 80006776 Display: Overview"',
      `${SID}  table  rows ${rows.length} (visible 4); columns on screen: 0-1,${start}-${Math.min(start + 10, titles.length - 1)}; columns: ${titles.join(" | ")}`,
      ...rows.flatMap((row, r) => drawn().map((c) => `${SID}/txtLIPS-F${c}[${c},${r}]  field  ${titles[c]} = "${row[c] ?? ""}"  (read-only)`)),
    ].join("\n");
  const io = {
    scroll: async (to: "right" | "left"): Promise<Scrolled | string> => {
      scrolls.push(to);
      if (o.refused) return "cannot scroll";
      const from = start;
      start = to === "right" ? Math.min(start + 11, titles.length - 11, o.maxStart ?? Number.MAX_SAFE_INTEGER) : Math.max(2, start - 11);
      return { sid: SID, from, first: start, visible: 11, total: titles.length, moved: true, bar: "" };
    },
    look: async () => screen(),
  };
  const src: RowSource = {
    scrollTo: async () => (o.stuck ? false : undefined),
    block: async () => ({ block: screen(), screen: screen() }),
    ...(o.stuck ? { stuck: () => true } : {}),
    sideways: async (names) => columnsTowards(session, screen(), SID, names, io),
  };
  /** As surfaces/webgui/reader.ts reads: the columns asked for brought into view first, then the rows. */
  const read = async (cols: string[]) => {
    const before = { block: screen(), screen: screen() };
    if (!o.stuck) await columnsIntoView(session, screen(), SID, cols, io);
    return readRows(src, SID, 0, rows.length - 1, cols, before);
  };
  return { read, scrolls, screen, io, start: () => start };
}

const rowLine = (out: string) => out.split("\n").find((l) => l.startsWith("  row 0"));

describe("cols on both sides of a page sideways: every column asked for is read (SAP-155)", () => {
  test("VL03N scrolled to 11-21: Deliv. Qty and ItCa to the left, Plnt and SLoc to the right, all in the answer", async () => {
    const t = vl03n();
    const out = await t.read(["Itm", "Material", "Deliv. Qty", "ItCa", "Open Qty", "Plnt", "SLoc"]);
    const row = rowLine(out) ?? "";
    expect(row).toBe("  row 0: Itm=20; Material=TG11; Deliv. Qty=1; ItCa=TAN; Open Qty=1; Plnt=1710; SLoc=171A");
    expect(out).not.toContain("no column");
  });

  test("VA03 at its first page: columns to the right on two pages, all read", async () => {
    const t = vl03n({ start: 2 });
    const out = await t.read(["Itm", "Deliv. Qty", "Open Qty", "Plnt"]);
    const row = rowLine(out) ?? "";
    for (const cell of ["Itm=20", "Deliv. Qty=1", "Open Qty=1", "Plnt=1710"]) expect(row).toContain(cell);
    expect(out).not.toContain("no column");
  });

  test("a name that is no column of the table is still said, after the passes", async () => {
    const t = vl03n();
    const out = await t.read(["Deliv. Qty", "Plnt", "Shipping Point"]);
    expect(rowLine(out)).toContain("Deliv. Qty=1");
    expect(rowLine(out)).toContain("Plnt=1710");
    expect(out).toContain("no column shipping point");
  });

  test("columns all on one page: no pass sideways after the read", async () => {
    const t = vl03n({ start: 2 });
    const out = await t.read(["Itm", "Deliv. Qty", "ItCa"]);
    expect(rowLine(out)).toBe("  row 0: Itm=20; Deliv. Qty=1; ItCa=TAN");
    expect(t.scrolls).toEqual([]);
  });

  test("a Web GUI that does not let the server scroll: only what is on show, said so", async () => {
    const t = vl03n({ stuck: true });
    const out = await t.read(["Itm", "Deliv. Qty", "Plnt"]);
    expect(rowLine(out)).toContain("Itm=20");
    expect(t.scrolls).toEqual([]);
    expect(out).toContain("not on show: not read");
  });

  test('the legend says a read with "cols" reaches the columns to the left too', () => {
    const t = vl03n();
    expect(compact(t.screen())).toContain('more to the left (columns 2-10; set and sap_look reach them by "col"/"cols" title; or scroll "to":"left")');
  });
});

// SAP-183, lab 2026-12-18: the field's stop, reproduced with the 2026-12-16 build on the same delivery. The table scrolled
// right 698 px a page (0, 698, 1396, 2094) as asked: no stale scroll position. One loop for both sides aimed at the
// rightmost column out of view, so on the page with Plnt and SLoc it turned back left for Deliv. Qty, and back right:
// 12 scrolls back and forth in 9 s, and the read showed the page it ended on, without Plnt and SLoc. Since #207 the
// loop stops at the first turn, and since #211 the other side is read in a pass of its own.
describe("SAP-183: a read with cols on both sides never scrolls back and forth", () => {
  const FIELD = ["Itm", "Material", "Deliv. Qty", "Un", "ItCa", "Open Qty", "Picked Qty", "Plnt", "SLoc"];
  for (const start of [2, 13, 24])
    test(`from the page at column ${start}: the scroll before the read goes one way, and the read has every column with few turns`, async () => {
      const before = vl03n({ start });
      await columnsIntoView(session, before.screen(), SID, FIELD, before.io);
      expect(new Set(before.scrolls).size).toBeLessThanOrEqual(1);
      const t = vl03n({ start });
      const out = await t.read(FIELD);
      expect(rowLine(out)).toBe("  row 0: Itm=20; Material=TG11; Deliv. Qty=1; Un=PC; ItCa=TAN; Open Qty=1; Picked Qty=0; Plnt=1710; SLoc=171A");
      // The 2026-12-16 build turned at every page, 12 scrolls (11 turns). Now each side is gone to at most once more:
      // from the last page, the scroll before the read goes left a page, the passes go right, then left (4 scrolls).
      const turns = t.scrolls.filter((x, i) => i > 0 && x !== t.scrolls[i - 1]).length;
      expect(turns, t.scrolls.join(" ")).toBeLessThanOrEqual(2);
      expect(t.scrolls.length).toBeLessThanOrEqual(6);
    });
});

describe("columns the read cannot reach or finds blank (SAP-155 review)", () => {
  const wide = Array.from({ length: 80 }, (_, c) => `C${c}`);
  const item80 = Object.fromEntries(wide.map((_, c) => [c, `v${c}`]));

  test("a right scroll that stops after one page (SAP scrolls no further): the columns to the left are read, those to the right said not read", async () => {
    const t = vl03n({ start: 2, maxStart: 11 });
    const out = await t.read(["Itm", "Material", "Deliv. Qty", "Un", "ItCa", "Open Qty", "Picked Qty", "Plnt", "SLoc"]);
    expect(rowLine(out)).toBe("  row 0: Itm=20; Material=TG11; Deliv. Qty=1; Un=PC; ItCa=TAN; Open Qty=1; Picked Qty=0");
    expect(out).toContain('Columns Plnt, SLoc not read: out of view to the right, and the table did not scroll there; scroll "to":"right" and read again.');
    expect(out).not.toContain("no column");
  });

  test("columns on four pages, the first scroll past some of them: each is read, one page a pass", async () => {
    const t = vl03n({ start: 35, titles: wide, rows: [item80] });
    const out = await t.read(["C3", "C15", "C25", "C50", "C70"]);
    expect(rowLine(out)).toBe("  row 0: C3=v3; C15=v15; C25=v25; C50=v50; C70=v70");
    expect(out).not.toContain("no column");
  });

  test("a sideways scroll SAP refuses: a column out of view is not read, never 'no column'", async () => {
    const t = vl03n({ refused: true, titles: wide, rows: [item80] });
    const out = await t.read(["C3", "C15"]);
    expect(rowLine(out)).toBe("  row 0: C15=v15");
    expect(out).toContain('Column C3 not read: out of view to the left, and the table did not scroll there; scroll "to":"left" and read again.');
    expect(out).not.toContain("no column");
  });

  test('a column read in a pass sideways is said empty (="") in a row with no value there, as on the first page', async () => {
    const t36 = Array.from({ length: 36 }, (_, c) => `C${c}`);
    const t = vl03n({ titles: t36, rows: [{ 0: "10", 3: "a", 15: "x", 33: "z" }, { 0: "20", 15: "y" }, { 0: "30", 3: "c" }, {}] });
    const lines = (await t.read(["C0", "C3", "C15", "C33"])).split("\n").filter((l) => l.startsWith("  row "));
    expect(lines).toEqual(["  row 0: C0=10; C3=a; C15=x; C33=z", '  row 1: C0=20; C3=""; C15=y; C33=""', '  row 2: C0=30; C3=c; C15=""; C33=""', "  row 3: (empty)"]);
  });

  test("cols that match no column (a typo, ids of columns out of view): every column, as before, never rows of '(empty)'", async () => {
    for (const cols of [["Plant"], ["LIPS-F2", "LIPS-F32"]]) {
      const out = await vl03n().read(cols);
      expect(rowLine(out)).toBe("  row 0: Itm=20; Material=TG11; Open Qty=1; Picked Qty=0");
      expect(out).toContain(`no column ${cols.join(", ")} in this table, so every column is here`);
    }
  });
});
