/**
 * Web GUI brings the columns "cols" names into view by scrolling the table sideways a page at a time
 * (webgui/lists.ts columnsIntoView). MIGO's wide columns made pages jump past the column asked for each way (45-56,
 * then 64-76, and back): the scrolls went back and forth 12 times, about 5 s (live 2026-12-15). Synthetic table.
 */
import { describe, expect, test } from "bun:test";
import { columnsIntoView } from "../../src/webgui/lists.js";
import type { Scrolled } from "../../src/webgui/page.js";
import type { WebGuiSession } from "../../src/webgui/session.js";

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

const session = undefined as unknown as WebGuiSession;

describe("columnsIntoView stops when the pages jump past the column each way", () => {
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
