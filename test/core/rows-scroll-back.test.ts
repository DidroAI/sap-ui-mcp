import { expect, test } from "bun:test";
import { readRows, type RowSource } from "../../src/core/rows.js";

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
