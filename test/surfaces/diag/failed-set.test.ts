/**
 * A set whose text cursor never came to the field typed nothing: the answer and the view must say so
 * (benchmark runs, 2026-12-04: 61 failed sets, the view still showed "(typed …)", and 13 of the 19 runs
 * with one failed the task). Synthetic screens and a fake input host:
 * - a value is kept as typed only once every input of its set was sent; NOT_INPUT answers what happened,
 *   that nothing is pending of it, and the next call;
 * - a caret on another row of the same table: one click aimed again by the row difference, then a clean error;
 * - a window SAP GUI draws over the session's is named as the cause;
 * - sap_look with an id while values are typed answers the page on show with them in it;
 * - read-only refusals quote an E/W status and name the input field beside;
 * - a cell far right of its row's first input, in a table whose Tab stops were checked live, is reached with Tab;
 * - the guard: a set refused never reaches the input host, and a Tab chain sends no Enter;
 * - a Tab chain types only where a caret shows (on the cell's row when known), never under a window SAP GUI drew
 *   itself, and the Enter after it is judged as after the agent's own Tab.
 */
import { describe, expect, test } from "bun:test";
import { commandFieldRefusal, decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { Action } from "../../../src/core/types.js";
import type { DiagElement, DiagScreen, DiagTable, DiagWindow } from "../../../src/surfaces/diag/decoder/index.js";
import { HostError } from "../../../src/surfaces/sapgui/host.js";
import { cellMetrics, cellPoint } from "../../../src/surfaces/diag/geometry.js";
import { resolveTarget } from "../../../src/surfaces/diag/index.js";
import { farReach, type Geometry, planPlain } from "../../../src/surfaces/diag/plan.js";
import { AREA, cell, type Fake, fakeDriver, screen, sent, win } from "./fake-driver.js";

const el = (e: Partial<DiagElement> & { name: string; row: number; col: number }): DiagElement => ({ kind: "field", text: "", width: 10, input: true, hidden: false, path: [], etype: 130, ...e }) as DiagElement;
const SIZE = { rows: 20, cols: 156 };
const CELLS = cellMetrics(AREA, SIZE);
const at = (row: number, col: number, width: number) => cellPoint(AREA, SIZE, row, col, width, CELLS);

const table = (program = "SAPLXYZ", over: Partial<DiagTable> = {}): DiagTable =>
  ({
    name: "TC_ITEMS",
    program,
    title: "",
    row: 10,
    col: 1,
    width: 120,
    height: 4,
    columns: [
      { index: 0, position: 0, name: "ZPOS-MATNR", title: "Material", width: 18, col: 2, visible: true },
      { index: 1, position: 1, name: "ZPOS-MENGE", title: "Quantity", width: 13, col: 21, visible: true },
      { index: 2, position: 2, name: "ZPOS-LGORT", title: "SLoc", width: 4, col: 35, visible: true },
      { index: 3, position: 3, name: "ZPOS-LGOBE", title: "SLoc text", width: 16, col: 40, visible: true },
      { index: 4, position: 4, name: "ZPOS-WERKS", title: "Plant", width: 4, col: 57, visible: true },
      { index: 5, position: 5, name: "ZPOS-KOSTL", title: "Cost center", width: 10, col: 62, visible: true },
    ],
    rows: [0, 1, 2].map((i) => ({ index: i, row: 11 + i, empty: false, cells: [cell(0, `M-0${i}`), cell(1, ""), cell(2, "0001", "field", false), cell(3, ""), cell(4, ""), cell(5, "")] })),
    totalRows: 40,
    visibleRows: 3,
    path: [],
    ...over,
  }) as unknown as DiagTable;

const FIELDS = [el({ name: "ZHDR-REF", row: 2, col: 20 }), el({ name: "ZHDR-TEXT", row: 3, col: 20 })];
const main = (over: Partial<DiagWindow> = {}) => win({ title: "Items", elements: FIELDS, tables: [table()], ...over });
const notInput = (why: string) => new HostError(`NOT_INPUT: ${why}`);
const sets = (f: Fake) => f.log.filter((x) => x.op === "act" && (x.action as { do: string }).do === "set").map((x) => x.action as Record<string, number>);

describe("a set whose text cursor never came", () => {
  test("is not kept as typed: the answer says nothing is pending of it, the set before stays pending", async () => {
    const f = fakeDriver(screen([main()]), [], undefined, {
      act: (a) => {
        if (a.do === "set" && a.value === "BAD") throw notInput("no text cursor appeared at this point: it is not a field that takes input");
      },
    });
    expect(await f.d.act({ do: "set", id: "ZHDR-REF", value: "OK-1" })).toContain('set ZHDR-REF = "OK-1" (typed');
    const err = await f.d.act({ do: "set", id: "ZHDR-TEXT", value: "BAD" }).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(err).toStartWith("field ZHDR-TEXT took no text: no text cursor appeared where it was clicked. Nothing was typed, and nothing of this set is pending");
    expect(err).toContain("The 1 value typed before is still pending (ZHDR-REF).");
    expect(err).toContain("Next: sap_screenshot");
    expect(err).not.toContain("(typed");
    // Only the first set is kept, and the view shows only it as typed.
    expect(f.typed.get(0)).toHaveLength(1);
    expect(f.typed.get(0)?.[0]).toMatchObject({ name: "ZHDR-REF", value: "OK-1" });
    const view = await f.d.look({ compact: true });
    expect(view).toContain('txtZHDR-REF  field   = "OK-1"  (edit)  (typed, sent with the next Enter)');
    expect(view).not.toContain("BAD");
  });

  test("a table cell: the next call reads the table", async () => {
    const f = fakeDriver(screen([main()]), [], undefined, {
      act: () => {
        throw notInput("the text cursor did not come to this point: nothing was typed (caret at none)");
      },
    });
    const err = await f.d.act({ do: "set", id: "ZPOS-MENGE[1]", value: "5" }).catch((e: Error) => e.message);
    expect(err).toContain("took no text: the text cursor did not come to it. Nothing was typed, and nothing of this set is pending");
    expect(err).toContain('Next: sap_look {"id":"TC_ITEMS"}');
    // No action types where an agent's Tab left the cursor: the answer never sends the agent there.
    expect(err).not.toContain("reach it with Tab");
    expect(f.typed.get(0) ?? []).toEqual([]);
  });

  test("another window over the session's: named as the cause", async () => {
    const f = fakeDriver(screen([main()]), [], undefined, {
      onTop: ["Information"],
      act: () => {
        throw notInput("no text cursor appeared at this point: it is not a field that takes input");
      },
    });
    const err = await f.d.act({ do: "set", id: "ZHDR-REF", value: "X" }).catch((e: Error) => e.message);
    expect(err).toContain('another window is on top of the SAP GUI window ("Information"), and the click went to it. Nothing was typed');
    expect(f.typed.get(0) ?? []).toEqual([]);
  });
});

// From the review of 75cc736 (DIAG P2 items), on synthetic screens with a fake input host.
describe("a dropdown entry chosen without a function code", () => {
  const dd = { kind: "dropdown", name: "ZHDR-TYPE", text: "", key: "", valueList: "0123456789ABCDEF0123456789ABCDEF", row: 3, col: 20, width: 12, input: true, hidden: false, path: [], etype: 130 } as never;
  test("is kept as typed by its key, also a key with a space", async () => {
    const f = fakeDriver(screen([win({ elements: [dd] })]), [{ key: "A 1", value: "Alpha" }, { key: "B", value: "Beta" }]);
    await f.d.act({ do: "combo", id: "ZHDR-TYPE", key: "A 1" });
    expect((f.typed.get(0) ?? []).map((t) => (t as { value: string }).value)).toEqual(["A 1"]);
  });
});

// From the review of 75cc736 (DIAG P2 items), on synthetic screens with a fake input host.
describe("the input host's POPUP error", () => {
  test("is told as a popup SAP GUI drew itself, by its code", async () => {
    const { HostError } = await import("../../../src/surfaces/sapgui/host.js");
    const f = fakeDriver(screen([win({ elements: [{ kind: "field", name: "ZHDR-NOTE", text: "", row: 1, col: 20, width: 10, input: true, hidden: false, path: [], etype: 130 } as never] })]), [], undefined, {
      act: () => {
        throw new HostError("POPUP: SAP GUI shows another window first");
      },
    });
    await expect(f.d.act({ do: "set", id: "ZHDR-NOTE", value: "x" })).rejects.toThrow("a popup this reader did not get from the traffic");
  });
});

describe("a caret on another row of the same table", () => {
  const [px, py] = at(12, 21, 13);
  const below = (y: number) => `the text cursor did not come to this point: nothing was typed (caret at ${px},${y + CELLS.ch})`;

  test("one click aimed again by the row difference, the caret checked at the cell's own row; then typed", async () => {
    let n = 0;
    const f = fakeDriver(screen([main()]), [], undefined, {
      act: (a) => {
        if (a.do === "set" && n++ === 0) throw notInput(below(a.y as number));
      },
    });
    expect(await f.d.act({ do: "set", id: "ZPOS-MENGE[1]", value: "5" })).toContain("(typed");
    const [first, again] = sets(f);
    expect(first).toMatchObject({ x: px, y: py });
    expect(again).toMatchObject({ x: px, y: py - CELLS.ch, caretY: py });
    expect(sets(f)).toHaveLength(2);
    expect(f.typed.get(0)).toHaveLength(1);
  });

  test("missed again: one error, nothing pending, no third try", async () => {
    const f = fakeDriver(screen([main()]), [], undefined, {
      act: (a) => {
        if (a.do === "set") throw notInput(below(py));
      },
    });
    const err = await f.d.act({ do: "set", id: "ZPOS-MENGE[1]", value: "5" }).catch((e: Error) => e.message);
    expect(sets(f)).toHaveLength(2);
    expect(err).toContain("the text cursor did not come to it (aimed again once, 1 row up, it missed again)");
    expect(err).toContain("nothing of this set is pending");
    expect(f.typed.get(0) ?? []).toEqual([]);
  });

  test("a caret outside the table, or between rows: no second click", async () => {
    for (const caret of [`${px},${at(2, 20, 10)[1]}`, `${px},${py + Math.round(CELLS.ch / 2)}`, "none"]) {
      const f = fakeDriver(screen([main()]), [], undefined, {
        act: () => {
          throw notInput(`the text cursor did not come to this point: nothing was typed (caret at ${caret})`);
        },
      });
      await expect(f.d.act({ do: "set", id: "ZPOS-MENGE[1]", value: "5" })).rejects.toThrow("Nothing was typed");
      expect(sets(f)).toHaveLength(1);
    }
  });
});

describe("sap_look with an id while values are typed", () => {
  test("answers the page on show with the typed values in it; a scroll is still refused", async () => {
    const f = fakeDriver(screen([main()]));
    await f.d.act({ do: "set", id: "ZPOS-MENGE[0]", value: "3" });
    await f.d.act({ do: "set", id: "ZPOS-MENGE[1]", value: "4" });
    const before = f.log.length;
    const page = await f.d.look({ compact: true, id: "TC_ITEMS", rows: { from: 0, to: 30 } });
    expect(page).toContain("the rows on show only: 2 changes typed on this screen have not reached SAP yet, and scrolling would send them");
    expect(page).toContain("Quantity=[3] (typed, sent with the next Enter)");
    expect(page).toContain("Quantity=[4] (typed, sent with the next Enter)");
    // Rows on show, no scroll: nothing was sent.
    expect(f.log.slice(before).filter((x) => x.op === "act")).toEqual([]);
    await expect(f.d.act({ do: "scroll", id: "TC_ITEMS", to: "next" })).rejects.toThrow("not reached SAP yet");
  });
});

describe("read-only refusals", () => {
  const status = { type: "E", text: "Enter a storage location", id: "M7", number: "018" };
  test("a field: the E/W status quoted and the input field beside named; nothing sent", async () => {
    const w = main({ elements: [...FIELDS, el({ name: "GOITEM-LGORT", row: 5, col: 20, width: 4, input: false }), el({ name: "GOITEM-LGOBE", row: 5, col: 25, width: 16 })] });
    const f = fakeDriver({ ...screen([w]), message: status } as DiagScreen);
    const err = await f.d.act({ do: "set", id: "GOITEM-LGORT", value: "0001" }).catch((e: Error) => e.message);
    expect(err).toBe(
      'field GOITEM-LGORT is read-only. The status bar shows E: "Enter a storage location" (M7 018): after an error SAP keeps the other fields closed. Correct the field it names, then Enter; the fields open again, then set this one. The field beside it that takes input is GOITEM-LGOBE (SAP may take the key typed there).',
    );
    expect(sent(f)).toEqual([]);
  });

  test("a table cell on show: refused before any click, with the column of its row that takes input", async () => {
    const f = fakeDriver({ ...screen([main()]), message: { type: "W", text: "Check the quantity" } } as DiagScreen);
    const err = await f.d.act({ do: "set", id: "ZPOS-LGORT[1]", value: "0002" }).catch((e: Error) => e.message);
    expect(err).toContain('is read-only. The status bar shows W: "Check the quantity": after a warning SAP keeps the other fields closed. Enter accepts the warning');
    expect(err).toContain('The column of this row that takes input is ZPOS-LGOBE ("SLoc text")');
    expect(sent(f)).toEqual([]);
  });

  test("with no E/W status: only the input field beside", async () => {
    const f = fakeDriver(screen([main()]));
    const err = await f.d.act({ do: "set", id: "ZPOS-LGORT[1]", value: "0002" }).catch((e: Error) => e.message);
    expect(err).not.toContain("status bar");
    expect(err).toContain("ZPOS-LGOBE");
  });
});

/**
 * MIGO keeps a key in a read-only field and takes it typed into the field beside it, which shows the text
 * (GOITEM-LGORT "0001" read-only, GOITEM-LGOBE open: round 1, P2P-01, 2026-11-26: eight tries on LGORT, and S/4's
 * INV-02 the same with GODYNPRO-MATNR). A set into a read-only field names the open field next to it.
 */
describe("set into a read-only field", () => {
  const el = (e: Partial<DiagElement> & { name: string; row: number; col: number }): DiagElement => ({ kind: "field", text: "", width: 10, input: true, hidden: false, path: ["DETAIL"], etype: 130, ...e }) as DiagElement;
  const w = { index: 0, modal: false, title: "Goods Receipt", program: "SAPLMIGO", dynpro: "0001", size: { rows: 20, cols: 124 }, menus: [], toolbar: [], keys: [], elements: [el({ kind: "label", name: "", text: "Stor. Location", row: 13, col: 2, input: false }), el({ name: "GOITEM-LGOBE", row: 13, col: 16, width: 16 }), el({ name: "GOITEM-LGORT", row: 13, col: 33, width: 4, input: false, text: "" }), el({ name: "GOITEM-WERKS", row: 12, col: 33, width: 4, input: false }), el({ name: "GODYNPRO-MAKTX", row: 15, col: 16, width: 40 }), el({ name: "GODYNPRO-MATNR", row: 16, col: 16, width: 18, input: false })], tabstrips: [], tables: [], controls: [], containers: [] } as unknown as DiagWindow;
  const s = { mode: 0, step: 1, session: {}, windows: [w] } as DiagScreen;
  const AREA: [number, number, number, number] = [8, 128, 1264, 571];
  const CELLS = cellMetrics(AREA, { rows: 20, cols: 124 }, { cw: 8, ch: 27 });
  const geo: Geometry = { at: (win, row, col, width = 1) => cellPoint(AREA, win.size, row, col, width, CELLS), cells: CELLS, controls: [] };

  test("names the field beside it that takes input", () => {
    const a = { do: "set", id: "GOITEM-LGORT", value: "0001" };
    expect(() => planPlain(s, a, resolveTarget(s, a), geo)).toThrow("field GOITEM-LGORT is read-only. The field beside it that takes input is GOITEM-LGOBE (SAP may take the key typed there)");
  });
  test("or the one right above it (S/4's MIGO)", () => {
    const a = { do: "set", id: "GODYNPRO-MATNR", value: "RM20" };
    expect(() => planPlain(s, a, resolveTarget(s, a), geo)).toThrow("The field above it that takes input is GODYNPRO-MAKTX");
  });
  test("or on its row, one of the same structure whose name starts alike (MIGO's detail, laid out apart)", () => {
    const far = { ...s, windows: [{ ...w, elements: [el({ name: "GOITEM-LGOBE", row: 20, col: 26, width: 16 }), el({ name: "GOITEM-LGORT", row: 20, col: 57, width: 4, input: false })] }] } as DiagScreen;
    const a = { do: "set", id: "GOITEM-LGORT", value: "0001" };
    expect(() => planPlain(far, a, resolveTarget(far, a), geo)).toThrow("The field beside it that takes input is GOITEM-LGOBE");
  });
  test("says nothing more when no open field is beside it", () => {
    const a = { do: "set", id: "GOITEM-WERKS", value: "1000" };
    expect(() => planPlain(s, a, resolveTarget(s, a), geo)).toThrow(/^field GOITEM-WERKS is read-only\.$/);
  });
});

describe("a cell far right of its row's first input", () => {
  const geo: Geometry = { at: (w, row, col, width = 1) => cellPoint(AREA, w.size, row, col, width, CELLS), cells: CELLS, controls: [] };
  const plan = (s: DiagScreen, a: Action) => planPlain(s, a, resolveTarget(s, a), geo);
  const kinds = (steps: { do: string; vk?: number; count?: number }[]) => steps.map((x) => (x.do === "vk" ? `vk${x.vk}${x.count ? `x${x.count}` : ""}` : x.do));

  test("in a table whose Tab stops were checked live: a click into the first input, then Tab; no Enter", () => {
    const s = screen([main({ tables: [table("SAPLFSKB")] })]);
    // ZPOS-KOSTL: 5 columns right of the material, 4 Tab stops on the way (SLoc, read-only, is none).
    expect(farReach(table("SAPLFSKB"), 1, 5)).toMatchObject({ tabs: 4, anchor: { name: "ZPOS-MATNR" } });
    const p = plan(s, { do: "set", id: "ZPOS-KOSTL[1]", value: "1000" });
    expect(kinds(p.steps)).toEqual(["click", "vk9x4", "caret", "vk36", "vk35", "vk46", "type"]);
    expect(p.steps[0]).toMatchObject({ field: true, x: at(12, 2, 18)[0], y: at(12, 2, 18)[1] });
    expect(p.tabbed).toBe("TC_ITEMS");
    expect(p.sideways).toBeUndefined();
    // Near the first input: clicked as before.
    expect(kinds(plan(s, { do: "set", id: "ZPOS-MENGE[1]", value: "5" }).steps)).toEqual(["set"]);
  });

  test("any other table: clicked as before", () => {
    const s = screen([main()]);
    expect(kinds(plan(s, { do: "set", id: "ZPOS-KOSTL[1]", value: "1000" }).steps)).toEqual(["set"]);
  });

  test("the next set further right in the row goes on with Tab, with no click", async () => {
    const wide = table("SAPLFSKB", {
      columns: [...table().columns, { index: 6, position: 6, name: "ZPOS-AUFNR", title: "Order", width: 12, col: 75, visible: true }],
      rows: [0, 1, 2].map((i) => ({ index: i, row: 11 + i, empty: false, cells: [cell(0, `M-0${i}`), cell(1, ""), cell(2, "0001", "field", false), cell(3, ""), cell(4, ""), cell(5, ""), cell(6, "")] })),
    } as Partial<DiagTable>);
    const f = fakeDriver(screen([main({ tables: [wide] })]));
    await f.d.act({ do: "set", id: "ZPOS-KOSTL[1]", value: "1000" });
    expect(sent(f)).toEqual(["click", "vk", "caret", "vk", "vk", "vk", "type"]);
    await f.d.act({ do: "set", id: "ZPOS-AUFNR[1]", value: "4711" });
    expect(sent(f).slice(7)).toEqual(["vk", "caret", "vk", "vk", "vk", "type"]);
    expect(f.typed.get(0)).toHaveLength(2);
  });
});

describe("the guard", () => {
  const off = policyFromEnv({ SAP_WRITE: "off" });
  /** As the server runs an action (server.ts): the command field refused first, then judged, and run only when the verdict lets it. */
  const guarded = async (f: Fake, a: Action) => {
    const field = commandFieldRefusal(a);
    if (field) return { run: false, refused: field };
    const verdict = decide(off, a, await f.d.assess(a));
    if (verdict.run) await f.d.act(a);
    return verdict;
  };

  test("a set refused with SAP_WRITE=off never reaches the input host", async () => {
    const f = fakeDriver(screen([main()]));
    const v = await guarded(f, { do: "set", id: "okcd", value: "/nFB01" });
    expect(v.run).toBe(false);
    expect(f.log.filter((x) => x.op === "act")).toEqual([]);
  });

  test("a set reached with Tab is judged as a set: it runs with SAP_WRITE=off and sends no Enter", async () => {
    const f = fakeDriver(screen([main({ tables: [table("SAPLFSKB")] })]));
    expect(await guarded(f, { do: "set", id: "ZPOS-KOSTL[1]", value: "1000" })).toEqual({ run: true });
    const inputs = f.log.filter((x) => x.op === "act").map((x) => x.action as { do: string; vk?: number });
    expect(inputs.some((x) => x.do === "key" || x.do === "okcode" || (x.do === "vk" && x.vk === 0x0d))).toBe(false);
  });

  test("a failed set leaves the cursor SAP set: Enter on Post stays a write", async () => {
    const w = main({ elements: [...FIELDS, el({ kind: "button", name: "BT_POST", text: "Post", fcode: "ZPOST", row: 4, col: 2, width: 8 })], focus: { row: 4, col: 2, name: "BT_POST" } } as Partial<DiagWindow>);
    const f = fakeDriver(screen([w]), [], undefined, {
      act: () => {
        throw notInput("no text cursor appeared at this point: it is not a field that takes input");
      },
    });
    await expect(guarded(f, { do: "set", id: "ZHDR-REF", value: "X" })).rejects.toThrow("Nothing was typed");
    expect((await guarded(f, { do: "key", key: 0 })).run).toBe(false);
  });
});

describe("a Tab chain", () => {
  const off = policyFromEnv({ SAP_WRITE: "off" });
  const POST = el({ kind: "button", name: "BT_POST", text: "Post", fcode: "ZPOST", row: 4, col: 2, width: 8 });
  const posting = () => screen([main({ elements: [...FIELDS, POST], tables: [table("SAPLFSKB", { columns: [...table().columns, { index: 6, position: 6, name: "ZPOS-AUFNR", title: "Order", width: 12, col: 75, visible: true }], rows: [0, 1, 2].map((i) => ({ index: i, row: 11 + i, empty: false, cells: [cell(0, `M-0${i}`), cell(1, ""), cell(2, "0001", "field", false), cell(3, ""), cell(4, ""), cell(5, ""), cell(6, "")] })) } as Partial<DiagTable>)] })]);
  const steps = (f: Fake) => f.log.filter((x) => x.op === "act").map((x) => x.action as Record<string, unknown>);
  const enter = async (f: Fake) => decide(off, { do: "key", key: 0 }, await f.d.assess({ do: "key", key: 0 }));

  test("the caret is checked before typing: on the anchor's row for a far cell, on the cell's row when going on", async () => {
    const f = fakeDriver(posting());
    await f.d.act({ do: "set", id: "ZPOS-KOSTL[1]", value: "1000" });
    await f.d.act({ do: "set", id: "ZPOS-AUFNR[1]", value: "4711" });
    const all = steps(f);
    const y = at(12, 2, 18)[1];
    expect(all[0]).toMatchObject({ do: "click", field: true, y });
    expect(all.filter((x) => x.do === "caret")).toEqual([
      { do: "caret", y, settle: 0 },
      { do: "caret", y: at(12, 75, 12)[1], settle: 0 },
    ]);
    // Every type comes right after a caret check and its three keys.
    all.forEach((x, i) => x.do === "type" && expect(all[i - 4]?.do).toBe("caret"));
  });

  test("no caret after the Tabs (a button or a box has the cursor): nothing typed, NOT_INPUT, and Enter stays a write", async () => {
    const f = fakeDriver(posting(), [], undefined, {
      act: (a) => {
        if (a.do === "caret") throw notInput("after Tab no text cursor is in a field that takes input: nothing was typed");
      },
    });
    expect((await enter(f)).run).toBe(true);
    const err = await f.d.act({ do: "set", id: "ZPOS-KOSTL[1]", value: "1000" }).catch((e: Error) => e.message);
    expect(err).toStartWith("ZPOS-KOSTL in row 1 took no text");
    expect(err).toContain("took no text: the Tab keys did not bring the text cursor to it. Nothing was typed");
    expect(err).toContain("Enter is judged as pressing it");
    expect(steps(f).some((x) => x.do === "type" || x.do === "vk" && x.vk === 0x24)).toBe(false);
    expect(f.typed.get(0) ?? []).toEqual([]);
    const v = await enter(f);
    expect(v.run).toBe(false);
    expect(JSON.stringify(v)).toContain("after Tab");
  });

  test("the anchor click brings no caret on its row: no Tab, nothing typed", async () => {
    const f = fakeDriver(posting(), [], undefined, {
      act: (a) => {
        if (a.do === "click" && a.field) throw notInput("the text cursor did not come to this point: nothing was typed (caret at 10,10)");
      },
    });
    await expect(f.d.act({ do: "set", id: "ZPOS-KOSTL[1]", value: "1000" })).rejects.toThrow("Nothing was typed");
    expect(sent(f)).toEqual(["click"]);
    expect(f.typed.get(0) ?? []).toEqual([]);
    // No Tab went: Enter is judged on the cursor SAP set, as before.
    expect((await enter(f)).run).toBe(true);
  });

  test("after a chain that typed, Enter with a Post button on the screen is judged as after Tab: refused with SAP_WRITE=off", async () => {
    const f = fakeDriver(posting());
    expect(await f.d.act({ do: "set", id: "ZPOS-KOSTL[1]", value: "1000" })).toContain("(typed");
    expect((await enter(f)).run).toBe(false);
    // Going on with Tab keeps it so.
    await f.d.act({ do: "set", id: "ZPOS-AUFNR[1]", value: "4711" });
    expect((await enter(f)).run).toBe(false);
    // A field set by a click puts the cursor in it: Enter is plain Enter again.
    await f.d.act({ do: "set", id: "ZHDR-REF", value: "R" });
    expect((await enter(f)).run).toBe(true);
  });

  test("a dropdown chosen with the arrows is left with Tab: Enter after it is judged as after Tab (refused with SAP_WRITE=off)", async () => {
    // XD01, live 2026-12-06: after the language the Tab went onto "Other communication...", and the Enter pressed it.
    const kind = el({ kind: "dropdown", name: "ZHDR-KIND", key: "A", valueList: "K", row: 5, col: 20, width: 10 });
    const f = fakeDriver(screen([main({ elements: [...FIELDS, POST, kind] })]), [
      { key: "A", value: "Alpha" },
      { key: "B", value: "Beta" },
    ]);
    expect((await enter(f)).run).toBe(true);
    expect(await f.d.act({ do: "combo", id: "ZHDR-KIND", key: "B" })).toContain('chose B "Beta"');
    expect(steps(f).at(-1)).toMatchObject({ do: "combo", how: "arrows" });
    expect((await enter(f)).run).toBe(false);
    // A field set by a click puts the cursor in it: Enter is plain Enter again.
    await f.d.act({ do: "set", id: "ZHDR-REF", value: "R" });
    expect((await enter(f)).run).toBe(true);
  });

  const kindDd = (over: Partial<DiagElement> = {}) => el({ kind: "dropdown", name: "ZHDR-KIND", key: "A", valueList: "K", row: 5, col: 20, width: 10, ...over });
  const AB = [
    { key: "A", value: "Alpha" },
    { key: "B", value: "Beta" },
  ];
  test("the blank entry is left with Tab too: Enter after it is judged as after Tab", async () => {
    const f = fakeDriver(screen([main({ elements: [...FIELDS, POST, kindDd()] })]), AB);
    await f.d.act({ do: "combo", id: "ZHDR-KIND", key: "" });
    expect(steps(f).at(-1)).toMatchObject({ do: "combo", how: "clear" });
    expect((await enter(f)).run).toBe(false);
  });
  test("the host reports that its Tabs ended with a field's caret: Enter after the dropdown is a plain Enter", async () => {
    const f = fakeDriver(screen([main({ elements: [...FIELDS, POST, kindDd()] })]), AB, undefined, { act: (a) => (a.do === "combo" ? { done: true, caret: true } : undefined) });
    await f.d.act({ do: "combo", id: "ZHDR-KIND", key: "B" });
    expect((await enter(f)).run).toBe(true);
    // No caret reported: as before, refused, and the refusal says how to make it a plain Enter.
    const g = fakeDriver(screen([main({ elements: [...FIELDS, POST, kindDd()] })]), AB, undefined, { act: (a) => (a.do === "combo" ? { done: true, caret: false } : undefined) });
    await g.d.act({ do: "combo", id: "ZHDR-KIND", key: "B" });
    const r = await enter(g);
    expect(r.run).toBe(false);
    expect(JSON.stringify(r)).toContain("a set of a field by a click first makes it a plain Enter");
  });
  test("a dropdown with a function code: its Tab is judged on the screen SAP sent for the choice, whatever the host reports", async () => {
    for (const how of ["B", ""]) {
      let f: Fake | undefined;
      f = fakeDriver(screen([main({ elements: [...FIELDS, POST, kindDd({ fcode: "ZKIND" })] })]), AB, undefined, {
        act: (a) => {
          // The choice goes to SAP at once: its next screen comes during the combo step.
          if (a.do === "combo" && f) f.steps.set(0, (f.steps.get(0) ?? 0) + 1);
          return a.do === "combo" ? { done: true, caret: true } : undefined;
        },
      });
      await f.d.act({ do: "combo", id: "ZHDR-KIND", key: how }).catch(() => "");
      expect(steps(f).at(-1)).toMatchObject({ do: "combo", fcode: true });
      expect((await enter(f)).run).toBe(false);
    }
  });

  test("refused while a window SAP GUI drew itself is on top: nothing sent", async () => {
    const f = fakeDriver(posting(), [], undefined, { onTop: ["Information"] });
    const err = await f.d.act({ do: "set", id: "ZPOS-KOSTL[1]", value: "1000" }).catch((e: Error) => e.message);
    expect(err).toContain('Another window is on top of the SAP GUI window ("Information")');
    expect(err).toContain("Nothing was done");
    expect(sent(f)).toEqual([]);
    expect(f.typed.get(0) ?? []).toEqual([]);
  });
});
