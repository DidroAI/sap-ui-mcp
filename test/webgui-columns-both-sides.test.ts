/**
 * A read with "cols" of a Web GUI table control whose columns asked for lie on both sides of one page sideways
 * (SAP-155, field test 2026-12-16): VL03N's item table, scrolled to columns 11 to 23, was read for "Deliv. Qty"
 * (to the left) and "Plnt, SLoc" (to the right). The read brought in one side and answered "no column" for the
 * other, while the legend listed them. Now the others are read in one more pass, the table scrolled sideways to
 * them (core/rows.ts readRows, webgui/lists.ts columnsIntoView). Synthetic table: no SAP, no browser.
 */
import { describe, expect, test } from "bun:test";
import { type RowSource, readRows } from "../src/core/rows.js";
import { compact } from "../src/core/compact.js";
import { columnsIntoView } from "../src/webgui/lists.js";
import type { Scrolled } from "../src/webgui/page.js";
import type { WebGuiSession } from "../src/webgui/session.js";

const SID = "wnd[0]/usr/tblSAPMV50ATC_LIPS_OVER";
const NAMED: Record<number, string> = { 0: "Itm", 1: "Material", 2: "Deliv. Qty", 3: "Un", 4: "Description", 8: "ItCa", 13: "Open Qty", 18: "Picked Qty", 32: "Plnt", 33: "SLoc" };
const TITLES = Array.from({ length: 36 }, (_, c) => NAMED[c] ?? `Field ${c}`);
/** Item 20 of delivery 80006776, by column. */
const ITEM: Record<number, string> = { 0: "20", 1: "TG11", 2: "1", 3: "PC", 4: "Trad.Good 11", 8: "TAN", 13: "1", 18: "0", 32: "1710", 33: "171A" };
const session = undefined as unknown as WebGuiSession;

/**
 * The table: columns 0 and 1 fixed, then 11 from `start` (a page sideways); `scrolls` counts the pages moved.
 * `stuck`: a Web GUI that does not let the server scroll.
 */
function vl03n(start0 = 11, stuck = false) {
  let start = start0;
  const scrolls: string[] = [];
  const drawn = () => [0, 1, ...Array.from({ length: 11 }, (_, k) => start + k).filter((c) => c < TITLES.length)];
  const screen = () =>
    [
      "TRANSACTION VL03N  PROGRAM SAPMV50A  SCREEN 1000  SYSTEM S4H (300)",
      'WINDOW wnd[0]  "Outbound Delivery 80006776 Display: Overview"',
      `${SID}  table  rows 1 (visible 4); columns on screen: 0-1,${start}-${Math.min(start + 10, TITLES.length - 1)}; columns: ${TITLES.join(" | ")}`,
      ...drawn().map((c) => `${SID}/txtLIPS-F${c}[${c},0]  field  ${TITLES[c]} = "${ITEM[c] ?? ""}"  (read-only)`),
    ].join("\n");
  const io = {
    scroll: async (to: "right" | "left"): Promise<Scrolled> => {
      scrolls.push(to);
      const from = start;
      start = to === "right" ? Math.min(start + 11, TITLES.length - 11) : Math.max(2, start - 11);
      return { sid: SID, from, first: start, visible: 11, total: TITLES.length, moved: true, bar: "" };
    },
    look: async () => screen(),
  };
  const src: RowSource = {
    scrollTo: async () => (stuck ? false : undefined),
    block: async () => ({ block: screen(), screen: screen() }),
    ...(stuck ? { stuck: () => true } : {}),
    sideways: async (names) => !!(await columnsIntoView(session, screen(), SID, names, io)),
  };
  /** As webgui/reader.ts reads: the columns asked for brought into view first, then the rows. */
  const read = async (cols: string[]) => {
    const before = { block: screen(), screen: screen() };
    if (!stuck) await columnsIntoView(session, screen(), SID, cols, io);
    return readRows(src, SID, 0, 3, cols, before);
  };
  return { read, scrolls, screen, start: () => start };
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
    const t = vl03n(2);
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
    const t = vl03n(2);
    const out = await t.read(["Itm", "Deliv. Qty", "ItCa"]);
    expect(rowLine(out)).toBe("  row 0: Itm=20; Deliv. Qty=1; ItCa=TAN");
    expect(t.scrolls).toEqual([]);
  });

  test("a Web GUI that does not let the server scroll: only what is on show, said so", async () => {
    const t = vl03n(11, true);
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
