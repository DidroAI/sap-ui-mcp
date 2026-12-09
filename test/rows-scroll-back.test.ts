import { expect, test } from "bun:test";
import { readRows, type RowSource } from "../src/core/rows.js";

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
