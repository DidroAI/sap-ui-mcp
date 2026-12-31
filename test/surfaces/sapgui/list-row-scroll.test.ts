/**
 * SAP-253: on SAP GUI an action on a classic list's row below (or above) the page scrolls to it, as on Web GUI, and
 * a scrolled list keeps one row numbering: the number a row has with the list at its top, in the view, in a read
 * of "rows" and in "row" of an action.
 *
 * Before, "row" counted the rows on the screen: a row from a read of the whole list (or the answer of the F8 that
 * ran the report) that was below the page failed ("row 353 of the list wnd[1]/usr is not on the screen", 0.9.0 field
 * test), and once the list was scrolled the same number was another line. The guard judges the action as the action
 * on a cell of that list (a cursor on it reads, a double-click is F2 on this screen), and judges the cell again once
 * it is on the screen: nothing the first judgement did not allow is sent. The line acted on is always the line the
 * view or the read showed under that number. Synthetic lists (test/fixtures/lists.ts): no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { asJudged, decide, policyFromEnv } from "../../../src/guard/guard.js";
import { scrollAddition } from "../../../src/core/reads.js";
import { FORMAT, type SapTest } from "../../../src/view/format.js";
import { replay } from "../../../src/record/replay.js";
import { type Action, ActionError } from "../../../src/core/types.js";
import { listHint } from "../../../src/view/views.js";
import type { Control, Screen } from "../../../src/surfaces/sapgui/facts.js";
import { FBL5N, type ListFixture, ME2L, stock } from "../../fixtures/lists.js";
import { listSurface } from "../../helpers/sapgui-list.js";

const OFF = policyFromEnv({ SAP_WRITE: "off" });
const ON = policyFromEnv({ SAP_WRITE: "on" });

type Driver = Awaited<ReturnType<typeof listSurface>>["d"];

const rowOf = (out: string, n: number) => out.split("\n").find((l) => l.startsWith(`  row ${n}: `));
const head = (view: string) => view.split("\n").find((l) => l.startsWith("usr  list  ")) ?? "";

/** Judged, decided with `policy`, and sent when the guard lets it run: the answer, or the refusal's text. */
async function run(d: Driver, raw: Record<string, unknown>, policy = OFF): Promise<{ ran: boolean; text: string }> {
  const a = normalizeAction(raw as Action);
  try {
    const judged = await d.assess(a);
    if (!decide(policy, a, judged, false, false, "window").run) return { ran: false, text: "refused by the guard" };
    return { ran: true, text: await d.act(asJudged(a, judged)) };
  } catch (e) {
    if (!(e instanceof ActionError)) throw e;
    return { ran: false, text: e.message };
  }
}

/** ME2L's PO at line `line` (0 is the list's first line below its 5 title rows): "4500001385" for 31. */
const firstCell = (f: ListFixture, line: number) => /^(.*?) \{\d+\}/.exec(f.lines[line] ?? "")?.[1];

describe("SAP-253: an action on a list row off the screen scrolls to it", () => {
  test("at the top, select on a row from the read below the page puts the cursor on that very line", async () => {
    const { d, h } = await listSurface(ME2L);
    const read = await d.look({ id: "usr", rows: { from: 0, to: 66 }, compact: true });
    // Row 36 of the read: line 31, PO 4500001385, below the page (rows 0 to 20 are on the screen).
    expect(rowOf(read, 36)).toStartWith("  row 36: 4500001385 {1}");
    h.scrolls.length = 0;
    const r = await run(d, { do: "select", id: "usr", row: 36 });
    expect(r.ran).toBe(true);
    // One scroll, to the line: the read measured the title rows already.
    expect(h.scrolls).toEqual([31]);
    expect(h.acts).toEqual([{ do: "focus", id: "wnd[0]/usr/lbl[1,5]" }]);
    expect(r.text).toContain('row 36 of the list: "4500001385"');
    expect(r.text).toContain("scrolled to it");
  });

  test("with no read before it, the title rows are measured first, and the line is the same", async () => {
    const { d, h } = await listSurface(ME2L);
    const r = await run(d, { do: "select", id: "usr", row: 36 });
    expect(r.ran).toBe(true);
    expect(h.scrolls.at(-1)).toBe(31);
    expect(h.acts).toEqual([{ do: "focus", id: "wnd[0]/usr/lbl[1,5]" }]);
    expect(r.text).toContain(`"${firstCell(ME2L, 31)}"`);
  });

  test("the guard both ways: a double-click where F2 posts is refused with writes off and nothing is sent; with writes on it reaches the named line", async () => {
    const { d, h } = await listSurface(ME2L, { f2: "Post" });
    await d.look({ id: "usr", rows: { from: 0, to: 66 }, compact: true });
    h.scrolls.length = 0;
    const off = await run(d, { do: "dblclick", id: "usr", row: 36 }, OFF);
    expect(off.ran).toBe(false);
    // Not even a scroll: the action is judged on the screen as it is, as the action on a line of this list.
    expect(h.scrolls).toEqual([]);
    expect(h.acts).toEqual([]);
    expect(h.pos).toBe(0);
    const on = await run(d, { do: "dblclick", id: "usr", row: 36 }, ON);
    expect(on.ran).toBe(true);
    expect(h.acts).toEqual([{ do: "dblclick", id: "wnd[0]/usr/lbl[1,5]" }]);
    expect(on.text).toContain('row 36 of the list: "4500001385"');
  });

  test("select on a row below the page is a read: it runs with writes off where F2 posts", async () => {
    const { d, h } = await listSurface(ME2L, { f2: "Post" });
    const r = await run(d, { do: "select", id: "usr", row: 40 }, OFF);
    expect(r.ran).toBe(true);
    expect(h.acts.map((a) => a.do)).toEqual(["focus"]);
  });

  test("a row past the list's end is refused with the rows it has, and nothing is acted on", async () => {
    const { d, h } = await listSurface(ME2L, { f2: "Choose" });
    await d.look({ id: "usr", rows: { from: 0, to: 66 }, compact: true });
    h.scrolls.length = 0;
    const r = await run(d, { do: "dblclick", id: "usr", row: 60 });
    expect(r.ran).toBe(false);
    expect(r.text).toContain("row 60 is past the end of the list wnd[0]/usr");
    expect(r.text).toContain("its rows are 0 to 51");
    expect(h.acts).toEqual([]);
    expect(h.scrolls).toEqual([]);
  });

  test("a checkbox on a line below the page: check ticks that line's box", async () => {
    const { d, h } = await listSurface(FBL5N, { f2: "Choose" });
    const read = await d.look({ id: "usr", rows: { from: 0, to: 80 }, compact: true });
    // FBL5N: 17 title rows; row 40 is item 23 (line 23), below the page (lines 0 to 12 are on the screen).
    expect(rowOf(read, 40)).toContain("1000073");
    h.scrolls.length = 0;
    const r = await run(d, { do: "check", id: "usr", row: 40, value: true });
    expect(r.ran).toBe(true);
    expect(h.scrolls).toEqual([23]);
    const sent = h.acts[0];
    expect(sent?.do).toBe("check");
    // The box of the screen row that shows line 23 now: 17 + 23 - 23.
    expect(sent?.id).toBe("wnd[0]/usr/chk[1,17]");
  });
});

describe("SAP-253: a scrolled list keeps the numbers it has at its top", () => {
  test("after a scroll the view numbers its lines as the read does; its title rows keep theirs", async () => {
    const { d, h } = await listSurface(ME2L);
    const read = await d.look({ id: "usr", rows: { from: 0, to: 66 }, compact: true });
    await run(d, { do: "scroll", id: "usr", to: 21 });
    expect(h.pos).toBe(16);
    const view = await d.look({ compact: true });
    expect(rowOf(view, 21)).toStartWith("  row 21: 4500001184");
    expect(rowOf(view, 21)?.replace(/ \{\d+\}/g, "")).toBe(rowOf(read, 21)?.replace(/ \{\d+\}/g, ""));
    // The title rows do not scroll: rows 1 to 3 are the same rows, under the same numbers.
    expect(rowOf(view, 1)).toStartWith("  row 1: PO ");
    // No row is numbered as the screen counts it any more: screen row 5 shows row 21.
    expect(rowOf(view, 5)).toBeUndefined();
    const line = head(view);
    expect(line).toContain("rows numbered as the screen shows them with the list at its top");
    expect(line).toContain("row N is usr/lbl[col,N-16] now");
    expect(line).not.toContain("rows here are screen rows");
    // Said once, then short (view/views.ts).
    expect(listHint(line)?.parts).toEqual(["rows numbered as the screen shows them with the list at its top", "row N is usr/lbl[col,N-16]"]);
  });

  test("an action on a row of the scrolled view reaches the line the view shows under it, with no scroll", async () => {
    const { d, h } = await listSurface(ME2L);
    await d.look({ id: "usr", rows: { from: 0, to: 66 }, compact: true });
    await run(d, { do: "scroll", id: "usr", to: 21 });
    const view = await d.look({ compact: true });
    h.scrolls.length = 0;
    const r = await run(d, { do: "select", id: "usr", row: 21 });
    expect(h.scrolls).toEqual([]);
    expect(h.acts).toEqual([{ do: "focus", id: "wnd[0]/usr/lbl[1,5]" }]);
    expect(rowOf(view, 21)).toContain("4500001184");
    expect(r.text).toContain('row 21 of the list: "4500001184"');
    expect(r.text).not.toContain("scrolled to it");
  });

  test("a row above the page scrolls back up to it; a title row needs no scroll", async () => {
    const { d, h } = await listSurface(ME2L);
    await d.look({ id: "usr", rows: { from: 0, to: 66 }, compact: true });
    await run(d, { do: "scroll", id: "usr", to: 21 });
    h.scrolls.length = 0;
    const up = await run(d, { do: "select", id: "usr", row: 6 });
    expect(up.ran).toBe(true);
    // Row 6 is line 1 (the first PO's item): scrolled to line 1, at screen row 5.
    expect(h.scrolls).toEqual([1]);
    expect(h.acts.at(-1)).toEqual({ do: "focus", id: "wnd[0]/usr/lbl[3,5]" });
    expect(up.text).toContain('row 6 of the list: "00010"');
    h.scrolls.length = 0;
    const title = await run(d, { do: "select", id: "usr", row: 2 });
    expect(title.ran).toBe(true);
    expect(h.scrolls).toEqual([]);
    expect(h.acts.at(-1)).toEqual({ do: "focus", id: "wnd[0]/usr/lbl[1,2]" });
  });

  test("scroll's answer lists the rows that came into view under the view's numbers", async () => {
    const { d } = await listSurface(ME2L);
    const next = normalizeAction({ do: "scroll", id: "usr", to: "next" } as Action);
    const moved = await d.act(asJudged(next, await d.assess(next)));
    expect(moved).toBe("moved wnd[0]/usr to rows 21 to 36 of 52");
    const added = scrollAddition(moved, await d.look({ compact: true }), "");
    expect(added).toStartWith("rows now in view:\n  row 21: 4500001184");
  });
});

/** A stock list of 20 lines and 3 blank ones at its end, 10 on the screen under 3 title rows (a heading at row 1). */
const tail: ListFixture = { ...stock(20), lines: [...stock(20).lines, "", "", ""] };

describe("SAP-253: a list someone else scrolled (the view guesses its title rows)", () => {
  test("where the screen's count holds (ME2L), a row of the view runs once the title rows are measured; the list stands where it was", async () => {
    const { d, h } = await listSurface(ME2L, { pos: 16, f2: "Choose" });
    const view = await d.look({ compact: true });
    expect(rowOf(view, 21)).toStartWith("  row 21: 4500001184");
    const r = await run(d, { do: "select", id: "usr", row: 21 });
    expect(r.ran).toBe(true);
    expect(h.acts.at(-1)).toEqual({ do: "focus", id: "wnd[0]/usr/lbl[1,5]" });
    expect(r.text).toContain('"4500001184"');
    expect(r.text).not.toContain("scrolled to it");
    expect(h.pos).toBe(16);
  });

  test("where it does not, no row of that view is acted on, not even one both counts put on the same line", async () => {
    // At its last page the screen ends on blank lines: rows on the screen past the page size give 0 title rows, not 3.
    const { d, h } = await listSurface(tail, { pos: 13, f2: "Choose" });
    const view = await d.look({ compact: true });
    // Line 15 (M-015) is row 18 whatever the count; the agent holds the view's other numbers too.
    expect(rowOf(view, 18)).toStartWith("  row 18: M-015");
    const r = await run(d, { do: "select", id: "usr", row: 18 });
    expect(r.ran).toBe(false);
    expect(h.acts).toEqual([]);
    expect(h.pos).toBe(13);
  });

  test("a row the guess numbered otherwise than the measure is refused, and the next view numbers it as the measure", async () => {
    const { d, h } = await listSurface(tail, { pos: 13, f2: "Choose" });
    const view = await d.look({ compact: true });
    // The guess takes the heading (screen row 1) for a line: row 14.
    expect(rowOf(view, 14)).toStartWith("  row 14: Material");
    const r = await run(d, { do: "select", id: "usr", row: 14 });
    expect(r.ran).toBe(false);
    expect(r.text).toContain("it has 3 title rows");
    expect(r.text).toContain("Nothing was done");
    expect(h.acts).toEqual([]);
    // Back where the person left it.
    expect(h.pos).toBe(13);
    const again = await d.look({ compact: true });
    expect(rowOf(again, 1)).toStartWith("  row 1: Material");
    expect(rowOf(again, 14)).toBeUndefined();
    // Row 14 is line 11 now, above the page: scrolled to.
    const r2 = await run(d, { do: "select", id: "usr", row: 14 });
    expect(r2.ran).toBe(true);
    expect(h.acts.at(-1)).toEqual({ do: "focus", id: "wnd[0]/usr/lbl[1,3]" });
    expect(r2.text).toContain('"M-011"');
  });
});

describe("SAP-253: the cell is judged again once it is on the screen", () => {
  test("a line that turns out to hold a button that posts: nothing but the scroll is sent", async () => {
    // Line 31 holds a "Post" button in its first column (no classic list draws one; the check is for any cell).
    const edit = (s: Screen, h: { pos: number }): Screen => {
      const r = 5 + 31 - h.pos;
      if (r < 5 || r > 20) return s;
      const w = s.windows[0];
      if (!w) return s;
      const id = `wnd[0]/usr/lbl[1,${r}]`;
      w.controls = w.controls.map((c): Control => (c.id === id ? { ...c, id: `wnd[0]/usr/btn[1,${r}]`, type: "GuiButton", text: "Post", tip: "Post" } : c));
      return s;
    };
    const { d, h } = await listSurface(ME2L, { f2: "Choose", edit });
    await d.look({ id: "usr", rows: { from: 0, to: 66 }, compact: true });
    h.scrolls.length = 0;
    const r = await run(d, { do: "dblclick", id: "usr", row: 36 }, OFF);
    expect(r.ran).toBe(false);
    expect(r.text).toContain("judged");
    expect(h.acts).toEqual([]);
  });
});

describe("SAP-253: a list that does not scroll", () => {
  test("a row it does not have is refused with the rows it has", async () => {
    const f: ListFixture = { ...stock(4), shown: 10 };
    const { d, h } = await listSurface(f);
    const r = await run(d, { do: "dblclick", id: "usr", row: 40 });
    expect(r.ran).toBe(false);
    expect(r.text).toContain("row 40");
    expect(h.acts).toEqual([]);
  });
});

describe("SAP-253: the screen the server scrolled to keeps the title rows it measured (review of #354)", () => {
  // FBL5N shows a part of the next page's header in its title area near the end, and 12 rows where SAP reports 13:
  // its screen there suggests 18 title rows. The count measured for the list (17) was kept only with the screen before
  // the scroll, so the view of the screen scrolled to numbered with the guess, and the next action on a row was refused.
  test("FBL5N, scrolled to its last page by the server: the view numbers with the count measured, a row of it runs", async () => {
    const { d, h } = await listSurface(FBL5N, { f2: "Choose" });
    await d.look({ id: "usr", rows: { from: 0, to: 80 }, compact: true });
    const moved = await run(d, { do: "scroll", id: "usr", to: "last" });
    expect(moved.text).toContain("rows 60 to 72");
    const view = await d.look({ compact: true });
    expect(rowOf(view, 60)).toStartWith("  row 60: TelephoneNumber");
    expect(rowOf(view, 17)).toBeUndefined();
    expect(head(await d.look({ compact: false }))).not.toContain("title rows ~");
    h.scrolls.length = 0;
    const r = await run(d, { do: "select", id: "usr", row: 62 });
    expect(r.ran).toBe(true);
    expect(h.scrolls).toEqual([]);
    expect(h.acts.at(-1)).toEqual({ do: "focus", id: "wnd[0]/usr/lbl[0,19]" });
    expect(r.text).toContain('row 62 of the list: "Company Code"');
  });

  test("FBL5N, an action that scrolled to a row on the last page: the next action on a row of that page runs", async () => {
    const { d, h } = await listSurface(FBL5N, { f2: "Choose" });
    await d.look({ id: "usr", rows: { from: 0, to: 80 }, compact: true });
    const first = await run(d, { do: "select", id: "usr", row: 72 });
    expect(first.ran).toBe(true);
    expect(first.text).toContain("scrolled to it");
    const view = await d.look({ compact: true });
    expect(rowOf(view, 60)).toStartWith("  row 60: TelephoneNumber");
    const r = await run(d, { do: "select", id: "usr", row: 70 });
    expect(r.ran).toBe(true);
    expect(h.acts.at(-1)).toEqual({ do: "focus", id: "wnd[0]/usr/lbl[6,27]" });
    expect(r.text).toContain('row 70 of the list: "Stat"');
  });

  test("back at the top after the last page: the count measured there holds too", async () => {
    const { d } = await listSurface(FBL5N, { f2: "Choose" });
    await d.look({ id: "usr", rows: { from: 0, to: 80 }, compact: true });
    await run(d, { do: "scroll", id: "usr", to: "last" });
    await d.look({ compact: true });
    await run(d, { do: "scroll", id: "usr", to: 20 });
    const view = await d.look({ compact: true });
    expect(head(await d.look({ compact: false }))).not.toContain("title rows ~");
    expect(rowOf(view, 20)).toBeDefined();
    const r = await run(d, { do: "select", id: "usr", row: 21 });
    expect(r.ran).toBe(true);
  });
});

describe("SAP-253: a recording made when \"row\" counted the rows on the screen (review of #354)", () => {
  // Up to 0.9.0 "row" on a scrolled list was the row on the screen; a recording keeps the number as it was sent. Replayed
  // as a row of the whole list it reached another line, and with writes on a double-click where F2 posts posted it.
  const recording = (by: string | undefined, steps: Record<string, unknown>[]): SapTest =>
    ({
      format: FORMAT,
      name: "post one PO",
      recorded: { at: "2026-12-20T10:00:00.000Z", surface: "sapgui", ...(by ? { by } : {}), actor: "agent" },
      start: { transaction: "ME2L", program: "SAPMSSY0", screen: "0120" },
      variables: {},
      steps: steps.map((action) => ({ action })),
    }) as SapTest;
  const scrolledThenRow = [{ do: "scroll", id: "wnd[0]/usr", to: 21 }, { do: "dblclick", id: "wnd[0]/usr", row: 5 }];

  test("by 0.9.0, on a scrolled list: the step fails and nothing is sent", async () => {
    const { d, h } = await listSurface(ME2L, { f2: "Post" });
    const r = await replay(d, ON, recording("sap-ui-automation 0.9.0", scrolledThenRow), { pollMs: 5 });
    expect(r.passed).toBe(false);
    expect(h.acts.filter((a) => a.do !== "okcode")).toEqual([]);
    const failed = r.steps.find((s) => s.outcome !== "pass");
    expect(failed?.n).toBe(2);
    expect(failed?.failures.join(" ")).toContain("0.9.0");
    expect(failed?.failures.join(" ")).toContain("Nothing was sent");
  });

  test("by 0.9.0, the list at its top: the numbers are the same, the step runs", async () => {
    const { d, h } = await listSurface(ME2L, { f2: "Choose" });
    const r = await replay(d, ON, recording("sap-ui-automation 0.9.0 (cli)", [{ do: "dblclick", id: "wnd[0]/usr", row: 5 }]), { pollMs: 5 });
    expect(r.passed).toBe(true);
    expect(h.acts.at(-1)).toEqual({ do: "dblclick", id: "wnd[0]/usr/lbl[1,5]" });
  });

  test("by 0.9.1, on a scrolled list: the row of the whole list, as recorded", async () => {
    const { d, h } = await listSurface(ME2L, { f2: "Choose" });
    const r = await replay(d, ON, recording("sap-ui-automation 0.9.1", [{ do: "scroll", id: "wnd[0]/usr", to: 21 }, { do: "dblclick", id: "wnd[0]/usr", row: 21 }]), { pollMs: 5 });
    expect(r.passed).toBe(true);
    expect(h.acts.at(-1)).toEqual({ do: "dblclick", id: "wnd[0]/usr/lbl[1,5]" });
    expect(h.pos).toBe(16);
  });

  test("a cell id of the list, by 0.9.0 on a scrolled list: a screen row then and now, the step runs", async () => {
    const { d, h } = await listSurface(ME2L, { f2: "Choose" });
    const r = await replay(d, ON, recording("sap-ui-automation 0.9.0", [{ do: "scroll", id: "wnd[0]/usr", to: 21 }, { do: "dblclick", id: "wnd[0]/usr/lbl[1,5]" }]), { pollMs: 5 });
    expect(r.passed).toBe(true);
    expect(h.acts.at(-1)).toEqual({ do: "dblclick", id: "wnd[0]/usr/lbl[1,5]" });
  });
});
