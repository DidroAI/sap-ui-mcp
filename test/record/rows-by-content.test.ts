/**
 * Grid rows by content (SAP-47 b): a recorded step on a row of an ALV grid, a table control or a Fiori table keeps
 * the cells that name the row, and a replay acts on the row they name then, after sorting or new rows. None or
 * several rows with those cells: the step fails and nothing is sent. The guard judges the row found, never the
 * recorded number. Synthetic lists only (rows-fakes.ts).
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { compact } from "../../src/core/compact.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action } from "../../src/core/types.js";
import { exportTest } from "../../src/record/export/index.js";
import { capturedKey, parametriseStep, parseTest, type SapTest, serializeTest, type Step } from "../../src/screen/format.js";
import { tidy } from "../../src/record/tidy.js";
import { Recorder } from "../../src/record/recorder.js";
import { replay } from "../../src/record/replay.js";
import { gridIn, HIDDEN_CELL, keyOf, placeRow, rowTarget } from "../../src/record/rows.js";
import { connect } from "../../src/sdk/index.js";
import { GridLocator } from "../../src/sdk/locators.js";
import type { Sap } from "../../src/sdk/session.js";
import { FTABLE, GRID, RowsSap, TBL } from "../helpers/rows-fakes.js";
import { tempDirs } from "../helpers/tmp.js";
import { columnOf, parseGrid, rowsWhere } from "../../src/screen/grid.js";

const tmp = tempDirs();
const on = policyFromEnv({ SAP_WRITE: "on" });
const off = policyFromEnv({ SAP_WRITE: "off" });

/** Records `actions` on `sap` as an agent would (each through the recorder, run on the driver). */
async function record(sap: RowsSap, actions: Action[], name = "rows"): Promise<SapTest> {
  const rec = new Recorder({ dir: await tmp("rows-"), auto: false, by: "test", pollMs: 1 });
  const d = sap.driver();
  await rec.start(d, d.info, name);
  for (const a of actions) {
    const action = normalizeAction(a);
    await rec.act(d, action, sap.rate(action).risk, () => d.act(action));
  }
  await rec.stop();
  return parseTest(serializeTest(await rec.load(name)));
}

const OPEN: Action = { do: "okcode", value: "/nZL05" };

describe("the recorder names a row by its cells", () => {
  test("an ALV grid row: the cells that name it, and more of the row up to three", async () => {
    const t = await record(new RowsSap(), [OPEN, { do: "grid", id: GRID, row: 1, col: "NETWR", how: "double" }]);
    expect(t.steps[1]?.row).toEqual({ table: GRID, key: { VBELN: "0002", KUNNR: "C2", NETWR: "20.00" } });
  });

  test("a table control cell named by its place on the screen: its row in the whole table", async () => {
    const sap = new RowsSap();
    sap.items.unshift({ POSNR: "5", MATNR: "M-00", MENGE: "9" });
    sap.transaction = "ZL05";
    sap.tblFirst = 1;
    const t = await record(sap, [{ do: "set", id: `${TBL}/txtZPOS-MENGE[2,1]`, value: "7" }]);
    // Screen row 1 with the table scrolled to row 1 is row 2: item 20.
    expect(t.steps[0]?.row).toEqual({ table: TBL, key: { "ZPOS-POSNR": "20", "ZPOS-MATNR": "M-02" } });
  });

  test("not every row was read: more cells of the row, never the one the step writes to", () => {
    const g = parseGrid([`${GRID}  grid  90 rows; columns: A=A | B=B | C=C | D=D | E=E`, "  row 0: 1 | p | q | r | s", "  row 1: 2 | p | q | r | s"].join("\n"), GRID);
    expect(keyOf(g, 1)?.key).toEqual({ A: "2", B: "p", C: "q" });
    expect(keyOf(g, 1, { acts: ["B"] })?.key).toEqual({ A: "2", C: "q", D: "r" });
  });

  test("a blank row, or one with checkboxes only, has no cells to name it", () => {
    const g = parseGrid([`${GRID}  grid  2 rows; columns: A=A | B=B`, "  row 0:  | ", "  row 1: false | "].join("\n"), GRID);
    expect(keyOf(g, 0)).toBeUndefined();
    expect(keyOf(g, 1)).toBeUndefined();
  });

  test("columns are added until the cells name the row alone; none that do: all of them, said not to", () => {
    const view = [`${GRID}  grid  3 rows; columns: A=A | B=B | C=C`, "  row 0: x | 1 | p", "  row 1: x | 2 | p", "  row 2: y | 2 | p"].join("\n");
    const g = parseGrid(view, GRID);
    expect(keyOf(g, 0)).toEqual({ key: { A: "x", B: "1", C: "p" }, alone: true });
    expect(keyOf(g, 1)).toEqual({ key: { A: "x", B: "2", C: "p" }, alone: true });
    const same = parseGrid([`${GRID}  grid  2 rows; columns: A=A | B=B`, "  row 0: x | 1", "  row 1: x | 1"].join("\n"), GRID);
    expect(keyOf(same, 1)).toEqual({ key: { A: "x", B: "1" }, alone: false });
    expect(keyOf(g, 7)).toBeUndefined();
  });

  test("a column by the id of its cells, type prefix and all, or by its title", () => {
    const g = parseGrid([`${TBL}  table  rows 1 (visible 1)`, "  columns: 0 Item=txtZPOS-POSNR, 1 Qty=txtZPOS-MENGE", "  row 0: Item=10; Qty=1"].join("\n"), TBL);
    expect([columnOf(g, "txtZPOS-MENGE"), columnOf(g, "zpos-menge"), columnOf(g, "qty"), columnOf(g, "S-MENGE")]).toEqual([1, 1, 1, -1]);
  });

  test("which actions are on a row: a grid, table or list with row, a table control's cell; not a key or a scroll", () => {
    expect(rowTarget({ do: "grid", id: GRID, row: 4 })).toEqual({ table: GRID, row: 4 });
    expect(rowTarget({ do: "select", id: FTABLE, row: 0 })).toEqual({ table: FTABLE, row: 0 });
    expect(rowTarget({ do: "scroll", id: GRID, row: 4 })).toBeUndefined();
    expect(rowTarget({ do: "press", id: "wnd[0]/tbar[0]/btn[3]" })).toBeUndefined();
    expect(gridIn(new RowsSap().view(), GRID)).toBeUndefined();
  });

  test("a Fiori table, whose rows the full view does not show: read around the row before the action", async () => {
    const sap = new RowsSap("fiori");
    const t = await record(sap, [{ do: "select", id: FTABLE, row: 2 }]);
    expect(t.steps[0]?.row).toEqual({ table: FTABLE, key: { Order: "0003", Customer: "LOCKED", "Net value": "30.00" } });
    expect(sap.ranges.length).toBeGreaterThan(0);
  });
});

describe("a replay finds the row by its cells", () => {
  test("after sorting: the double-click opens the recorded order, at its new row, and says it moved", async () => {
    const sap = new RowsSap();
    const t = await record(sap, [OPEN, { do: "grid", id: GRID, row: 1, col: "NETWR", how: "double" }]);
    sap.sortBy("NETWR", true);
    sap.acts = [];
    const r = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect(r.passed).toBe(true);
    expect(sap.opened).toBe("0002");
    expect(sap.acts.at(-1)).toMatchObject({ do: "grid", row: 1 });
    sap.orders.unshift({ VBELN: "0000", KUNNR: "C0", NETWR: "1.00" });
    const r2 = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect(r2.passed).toBe(true);
    expect(sap.opened).toBe("0002");
    expect(r2.steps[1]?.warnings.join(" ")).toContain("the row with VBELN=0002, KUNNR=C2, NETWR=20.00 is row 2 now (recorded as row 1)");
  });

  test("a row past the rows on screen is found by reading pages of rows", async () => {
    const sap = new RowsSap();
    const t = await record(sap, [OPEN, { do: "grid", id: GRID, row: 2, col: "VBELN", how: "double" }]);
    for (let i = 10; i < 40; i++) sap.orders.unshift({ VBELN: `9${i}`, KUNNR: "C9", NETWR: "9.00" });
    const r = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect(r.passed).toBe(true);
    expect(sap.opened).toBe("0003");
    expect(sap.ranges.some(([id]) => id === GRID)).toBe(true);
  });

  test("a table control cell: set in the row of the recorded item, wherever it is now", async () => {
    const sap = new RowsSap();
    const t = await record(sap, [OPEN, { do: "set", id: `${TBL}/txtZPOS-MENGE[2,1]`, value: "7" }]);
    sap.items = [sap.items[2], sap.items[1], sap.items[0]].filter((x) => x !== undefined);
    sap.items.forEach((x, i) => (x.MENGE = String(i)));
    const r = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect(r.passed).toBe(true);
    expect(sap.items.find((x) => x.POSNR === "20")?.MENGE).toBe("7");
    expect(sap.items.filter((x) => x.MENGE === "7")).toHaveLength(1);
  });

  test("a table control cell by its short id, with its row number", async () => {
    const sap = new RowsSap();
    const t = await record(sap, [OPEN, { do: "set", id: "tblZITEMS/txtZPOS-MENGE[2,0]", row: 1, value: "7" }]);
    const step = t.steps[1];
    if (!step?.action) throw new Error("no step");
    expect(step.row?.key).toEqual({ "ZPOS-POSNR": "20", "ZPOS-MATNR": "M-02" });
    sap.items.reverse();
    sap.items.unshift({ POSNR: "5", MATNR: "M-00", MENGE: "9" });
    step.action.id = "txtZPOS-MENGE[2,0]";
    expect((await placeRow(async (o) => sap.look(o), step, normalizeAction(step.action as unknown as Action), {})).action.row).toBe(2);
  });

  test("Fiori: the row selected is the recorded order after the list was sorted", async () => {
    const sap = new RowsSap("fiori");
    const t = await record(sap, [{ do: "select", id: FTABLE, row: 0 }]);
    sap.sortBy("VBELN", true);
    const r = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect(r.passed).toBe(true);
    expect(sap.orders[sap.selected ?? -1]?.VBELN).toBe("0001");
  });

  test("no row with the cells: the step fails and nothing is sent", async () => {
    const sap = new RowsSap();
    const t = await record(sap, [OPEN, { do: "grid", id: GRID, row: 1, col: "VBELN", how: "double" }]);
    sap.orders = sap.orders.filter((o) => o.VBELN !== "0002");
    sap.acts = [];
    const r = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect(r.passed).toBe(false);
    expect(r.steps[1]?.failures.join(" ")).toContain("no row of wnd[0]/usr/cntlGRID/shellcont/shell has VBELN=0002, KUNNR=C2, NETWR=20.00: nothing was sent");
    expect(sap.acts.some((a) => a.do === "grid")).toBe(false);
  });

  test("several rows with the cells: refused, never a guess", async () => {
    const sap = new RowsSap();
    const t = await record(sap, [OPEN, { do: "grid", id: GRID, row: 1, col: "VBELN", how: "double" }]);
    sap.orders.push({ VBELN: "0002", KUNNR: "C2", NETWR: "20.00" });
    sap.acts = [];
    const r = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect(r.passed).toBe(false);
    expect(r.steps[1]?.failures.join(" ")).toContain("rows 1, 3 of wnd[0]/usr/cntlGRID/shellcont/shell all have VBELN=0002, KUNNR=C2, NETWR=20.00");
    expect(sap.acts.some((a) => a.do === "grid")).toBe(false);
  });

  test("Fiori gives fewer rows per read than asked: the rows after them are read too, and a second match is refused", async () => {
    const sap = new RowsSap("fiori");
    sap.perRead = 2;
    const t = await record(sap, [{ do: "select", id: FTABLE, row: 0 }]);
    for (let i = 10; i < 17; i++) sap.orders.unshift({ VBELN: `9${i}`, KUNNR: "C9", NETWR: "9.00" });
    expect((await replay(sap.driver(), on, t, { pollMs: 1 })).passed).toBe(true);
    expect(sap.orders[sap.selected ?? -1]?.VBELN).toBe("0001");
    sap.orders.push({ ...(sap.orders[7] as (typeof sap.orders)[number]) });
    sap.acts = [];
    const r = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect(r.passed).toBe(false);
    expect(r.steps[0]?.failures.join(" ")).toContain("rows 7, 10 of items all have");
    expect(sap.acts.some((a) => a.do === "select")).toBe(false);
  });

  test("two rows alike when recorded: a replay refuses until one row has the cells, and stop says so", async () => {
    const sap = new RowsSap();
    sap.orders.push({ VBELN: "0002", KUNNR: "C2", NETWR: "20.00" });
    const rec = new Recorder({ dir: await tmp("rows-"), auto: false, by: "test", pollMs: 1 });
    const d = sap.driver();
    await rec.start(d, d.info, "alike");
    for (const a of [OPEN, { do: "grid", id: GRID, row: 3, col: "VBELN", how: "double" } as Action]) await rec.act(d, normalizeAction(a), "navigate", () => d.act(normalizeAction(a)));
    expect((await rec.stop()).text).toContain("step 2: no cells the recording keeps name the row alone");
    const t = await rec.load("alike");
    expect(t.steps[1]?.row?.key).toEqual({ VBELN: "0002", KUNNR: "C2", NETWR: "20.00" });
    expect((await replay(sap.driver(), on, t, { pollMs: 1 })).passed).toBe(false);
    sap.orders.splice(1, 1);
    expect((await replay(sap.driver(), on, t, { pollMs: 1 })).passed).toBe(true);
  });

  test("a variable in the key is filled in at replay", async () => {
    const sap = new RowsSap();
    const t = await record(sap, [OPEN, { do: "grid", id: GRID, row: 0, col: "VBELN", how: "double" }]);
    const step = t.steps[1];
    if (!step?.row) throw new Error("no row");
    step.row.key = { VBELN: "${order}" };
    t.variables.order = { value: "0001" };
    const r = await replay(sap.driver(), on, parseTest(serializeTest(t)), { pollMs: 1, variables: { order: "0003" } });
    expect(r.passed).toBe(true);
    expect(sap.opened).toBe("0003");
  });
});

describe("a row is never another one because of a coincidence", () => {
  const QTY: Action[] = [OPEN, { do: "set", id: `${TBL}/txtZPOS-MENGE[2,0]`, value: "10" }];

  test("item 10 with quantity 10: the variable goes to the quantity, not to the row; a replay with 20 changes item 10", async () => {
    const sap = new RowsSap();
    const rec = new Recorder({ dir: await tmp("rows-"), auto: false, by: "test", pollMs: 1 });
    const d = sap.driver();
    await rec.start(d, d.info, "qty");
    for (const a of QTY) await rec.act(d, normalizeAction(a), "navigate", () => d.act(normalizeAction(a)));
    expect(await rec.variable("qty", "10")).toContain('The row of step 2 has a cell "10" and keeps it');
    // A step recorded after the variable, on the same row: the column the recording types into does not name it.
    const again = normalizeAction({ do: "set", id: `${TBL}/txtZPOS-MENGE[2,0]`, value: "10" });
    await rec.act(d, again, "navigate", () => d.act(again));
    await rec.stop();
    const t = await rec.load("qty");
    for (const s of t.steps.slice(1)) {
      expect(s.action?.value).toBe("${qty}");
      expect(s.row?.key).toEqual({ "ZPOS-POSNR": "10", "ZPOS-MATNR": "M-01" });
    }
    const r = await replay(sap.driver(), on, t, { pollMs: 1, variables: { qty: "20" } });
    expect(r.passed).toBe(true);
    expect(sap.items.map((x) => x.MENGE)).toEqual(["20", "2", "3"]);
  });

  test("tidy: the same", async () => {
    const t = tidy(await record(new RowsSap(), QTY)).test;
    expect(t.steps.at(-1)?.action?.value).toStartWith("${");
    expect(t.steps.at(-1)?.row?.key).toEqual({ "ZPOS-POSNR": "10", "ZPOS-MATNR": "M-01" });
  });

  test("a number SAP made and a step captured is the variable in a later row", () => {
    expect(capturedKey({ VBELN: "0000012345", KUNNR: "12345", X: "at 12345" }, "order", "12345")).toEqual({ VBELN: "0000012345", KUNNR: "${order}", X: "at 12345" });
    expect(capturedKey({ POSNR: "10" }, "item", "10")).toEqual({ POSNR: "10" });
    const step = (): Step => ({ action: { do: "grid", id: GRID, row: 0 }, row: { table: GRID, key: { VBELN: "12345" } } });
    const [typed, captured] = [step(), step()];
    parametriseStep(typed, "o", "12345");
    parametriseStep(captured, "o", "12345", { actions: true, captured: true });
    expect([typed.row?.key, captured.row?.key]).toEqual([{ VBELN: "12345" }, { VBELN: "${o}" }]);
  });

  test("rows that differ by a blank cell or a checkbox: the key says so, and the other row is not taken when the recorded one is gone", async () => {
    const sap = new RowsSap();
    sap.orders = [
      { VBELN: "", KUNNR: "C1", NETWR: "10.00" },
      { VBELN: "0009", KUNNR: "C1", NETWR: "10.00" },
    ];
    const t = await record(sap, [OPEN, { do: "grid", id: GRID, row: 0, col: "NETWR", how: "double" }]);
    expect(t.steps[1]?.row?.key).toEqual({ VBELN: "", KUNNR: "C1", NETWR: "10.00" });
    expect((await replay(sap.driver(), on, t, { pollMs: 1 })).passed).toBe(true);
    expect(sap.opened).toBe("");
    sap.orders.shift();
    sap.acts = [];
    const r = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect(r.steps[1]?.failures.join(" ")).toContain('has VBELN="", KUNNR=C1');
    expect(sap.acts.some((a) => a.do === "grid")).toBe(false);
    const box = parseGrid([`${GRID}  grid  2 rows; columns: A=A | B=B`, "  row 0: x | false", "  row 1: x | true"].join("\n"), GRID);
    expect(keyOf(box, 1)).toEqual({ key: { A: "x", B: "true" }, alone: true });
  });

  test("a cell that is alone today does not name the row by itself: another document of that customer is refused", async () => {
    const sap = new RowsSap();
    sap.orders = sap.orders.map((o) => ({ ...o, VBELN: `1${o.VBELN}` }));
    const t = await record(sap, [OPEN, { do: "grid", id: GRID, row: 1, col: "NETWR", how: "double" }]);
    sap.orders[1] = { VBELN: "7777", KUNNR: "C2", NETWR: "999.00" };
    sap.acts = [];
    expect((await replay(sap.driver(), on, t, { pollMs: 1 })).passed).toBe(false);
    expect(sap.acts.some((a) => a.do === "grid")).toBe(false);
    // The column that differs in every row (the document) goes in before the ones from the left.
    const g = parseGrid([`${GRID}  grid  3 rows; columns: S=S | K=K | N=N | T=T | VBELN=Doc`, "  row 0: Open | C1 | A | t | 1", "  row 1: Blocked | C1 | A | t | 2", "  row 2: Open | C3 | B | u | 3"].join("\n"), GRID);
    expect(keyOf(g, 1)?.key).toEqual({ S: "Blocked", K: "C1", VBELN: "2" });
  });

  test("the recorded cell is not drawn now: a drawn cell of its column carries the row's number", async () => {
    const sap = new RowsSap();
    const t = await record(sap, [OPEN, { do: "set", id: `${TBL}/txtZPOS-MENGE[2,2]`, value: "7" }]);
    sap.tblVisible = 2;
    sap.acts = [];
    expect((await replay(sap.driver(), on, t, { pollMs: 1 })).passed).toBe(true);
    expect(sap.acts.find((a) => a.do === "set")).toMatchObject({ id: `${TBL}/txtZPOS-MENGE[2,0]`, row: 2 });
    expect(sap.items.map((x) => x.MENGE)).toEqual(["1", "2", "7"]);
  });
});

describe("a cell the recording must not keep", () => {
  const view = [`${GRID}  grid  2 rows; columns: TOKEN=Token | IBAN=Account | KUNNR=Customer`, "  row 0: t0 | DE01 | C1", "  row 1: t1 | DE02 | C1"].join("\n");
  const g = parseGrid(view, GRID);
  test("is never in the key: other cells name the row, or the key says which are hidden", () => {
    const hidden = (col: string) => col === "TOKEN" || col === "IBAN";
    expect(keyOf(g, 1, { hidden: (col) => col === "TOKEN" })).toEqual({ key: { IBAN: "DE02", KUNNR: "C1" }, alone: true });
    expect(keyOf(g, 1, { hidden })).toEqual({ key: { TOKEN: HIDDEN_CELL, IBAN: HIDDEN_CELL, KUNNR: "C1" }, alone: false });
    expect(keyOf(parseGrid(view.replaceAll(/DE0\d/g, "[masked]").replaceAll(/t\d/g, "***"), GRID), 1)?.key).toEqual({ TOKEN: HIDDEN_CELL, IBAN: HIDDEN_CELL, KUNNR: "C1" });
  });

  test("a replay of such a step refuses, says which column, and reads nothing", async () => {
    const reads: unknown[] = [];
    const look = async (o: unknown) => (reads.push(o), view);
    const step = { action: { do: "grid", id: GRID, row: 1 }, row: { table: GRID, key: { IBAN: HIDDEN_CELL, KUNNR: "C1" } } };
    await expect(placeRow(look, step, normalizeAction(step.action as Action), {})).rejects.toThrow("the recording does not keep IBAN (a masked or secret value)");
    expect(reads).toEqual([]);
  });

  test("the recorder leaves out a secret typed in the recording", async () => {
    const sap = new RowsSap();
    const rec = new Recorder({ dir: await tmp("rows-"), auto: false, by: "test", pollMs: 1 });
    const d = sap.driver();
    await d.act(normalizeAction(OPEN));
    await rec.start(d, d.info, "secret");
    // A field whose name looks secret: its value goes to a variable, and to no row key.
    const typed = normalizeAction({ do: "set", id: "wnd[0]/usr/txtZ-TOKEN", value: "0002" });
    await rec.act(d, typed, "navigate", async () => "typed");
    const dbl = normalizeAction({ do: "grid", id: GRID, row: 1, col: "NETWR", how: "double" });
    await rec.act(d, dbl, "navigate", () => d.act(dbl));
    await rec.stop();
    const t = await rec.load("secret");
    expect(t.steps[1]?.row?.key).toEqual({ KUNNR: "C2", NETWR: "20.00" });
    expect(JSON.stringify(t.steps[1]?.row)).not.toContain("0002");
  });
});

describe("rows that could not all be read", () => {
  test("one match among them is not enough: another row may have the same cells", async () => {
    // SAP holds the screen: the read answers the rows on show whatever was asked.
    const look = async () => [`${GRID}  grid  50 rows; columns: A=A`, "  row 0: x", "  row 1: y", "  (Rows 2 to 49 are not on show: not read.)"].join("\n");
    const step = { action: { do: "grid", id: GRID, row: 1 }, row: { table: GRID, key: { A: "y" } } };
    await expect(placeRow(look, step, normalizeAction(step.action as Action), {})).rejects.toThrow("only 2 of its 50 rows could be read and another may have them too");
  });

  test("blank lines on show are not the end of a table control: the rows after them are read, and a second match counts", async () => {
    const asked: unknown[] = [];
    const head = [`${TBL}  table  rows 30 (visible 4)`, "  columns: 0 Item=txtZ-POSNR"];
    const read = (after: string[]) => async (range?: unknown) => (asked.push(range), [...head, ...(range ? after : ["  row 0: Item=10", "  row 1: Item=20", "  rows 2 to 3: (empty)"])].join("\n"));
    const f = await rowsWhere(read(["  row 4: Item=20", "  rows 5 to 29: (empty)"]), TBL, { "Z-POSNR": "20" });
    expect(f).toMatchObject({ rows: [1, 4], total: 30, complete: true });
    expect(asked).toEqual([undefined, { from: 4, to: 203 }]);
    expect(await rowsWhere(read(["  rows 4 to 29: (empty)"]), TBL, { "Z-POSNR": "20" })).toMatchObject({ rows: [1], complete: true });
    // SAP held the screen (a warning): not read, so not known.
    expect(await rowsWhere(read(["  (Rows 4 to 29 are not on show: not read.)"]), TBL, { "Z-POSNR": "20" })).toMatchObject({ rows: [1], complete: false });
  });

  test("with a typed value waiting, the row the action names is taken without a scroll; another row is looked for", async () => {
    const sap = new RowsSap();
    sap.tblVisible = 2;
    const t = await record(sap, [OPEN, { do: "set", id: `${TBL}/txtZPOS-MENGE[2,0]`, value: "7" }, { do: "set", id: `${TBL}/txtZPOS-MENGE[2,1]`, value: "8" }]);
    sap.ranges = [];
    const r = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect(r.passed).toBe(true);
    // Only the first step read the rest of the table: nothing was typed yet.
    expect(sap.ranges).toHaveLength(1);
    expect(sap.items.map((x) => x.MENGE)).toEqual(["7", "8", "3"]);
    sap.items.unshift({ POSNR: "5", MATNR: "M-00", MENGE: "9" });
    const r2 = await replay(sap.driver(), on, t, { pollMs: 1 });
    expect(r2.passed).toBe(true);
    expect(sap.items.map((x) => x.MENGE)).toEqual(["9", "7", "8", "3"]);
    expect(r2.steps[1]?.warnings.join(" ")).toContain("is row 1 now (the recorded cell is on row 0)");
  });

  test("a column left out of the first view is read, not taken for blank; one the control lacks is an error", async () => {
    const read = async (range?: unknown) => (range ? [`${GRID}  grid  2 rows; columns: A=A | B=B`, "  row 0: x | 1", "  row 1: x | 2"] : [`${GRID}  grid  2 rows; columns: A=A`, "  row 0: x", "  row 1: x"]).join("\n");
    expect((await rowsWhere(read, GRID, { B: "2" })).rows).toEqual([1]);
    await expect(rowsWhere(read, GRID, { C: "2" })).rejects.toThrow('has no column "C"');
  });
});

describe("the guard judges the row found (writes off)", () => {
  test("the row the cells name now is what the guard rates: a row whose action writes is refused, the recorded one runs", async () => {
    const sap = new RowsSap();
    // Recorded on order 0002 at row 1; order 0003 (whose double-click writes) is row 2.
    const t = await record(sap, [OPEN, { do: "grid", id: GRID, row: 1, col: "VBELN", how: "double" }]);
    // Sorted so that row 1 is now 0003: by number, the replay would act on the row that writes.
    sap.orders = [sap.orders[0], sap.orders[2], sap.orders[1]].filter((o) => o !== undefined);
    expect(sap.orders[1]?.KUNNR).toBe("LOCKED");
    const r = await replay(sap.driver(), off, t, { pollMs: 1 });
    expect(r.passed).toBe(true);
    expect(sap.opened).toBe("0002");
    // The verdict on the action as sent is the guard's own on that action and screen.
    const sent = normalizeAction(sap.acts.at(-1) as Action);
    expect(decide(off, sent, sap.rate(sent)).run).toBe(true);
    // A key that names the row that writes: refused with writes off, nothing sent.
    const bad = structuredClone(t);
    if (bad.steps[1]?.row) bad.steps[1].row.key = { VBELN: "0003" };
    await sap.driver().act(normalizeAction(OPEN));
    sap.acts = [];
    const r2 = await replay(sap.driver(), off, bad, { pollMs: 1 });
    expect(r2.passed).toBe(false);
    expect(sap.acts.some((a) => a.do === "grid")).toBe(false);
    expect(r2.steps[1]?.failures.join(" ")).toContain("refused");
  });

  test("finding the row only reads: no action reaches the driver before the guard's verdict", async () => {
    const sap = new RowsSap();
    const t = await record(sap, [OPEN, { do: "grid", id: GRID, row: 1, col: "VBELN", how: "double" }]);
    sap.orders.push({ VBELN: "0002", KUNNR: "C2", NETWR: "20.00" });
    sap.acts = [];
    await replay(sap.driver(), off, t, { pollMs: 1 });
    // The clean start and the /n after the failure: several rows matched, so the double-click was never judged or sent.
    expect(sap.acts.map((a) => a.do)).toEqual(["okcode", "okcode"]);
  });
});

describe("the SDK: sap.grid(id).row({ ... })", () => {
  test("finds the row by its cells, acts on it through the guard, reads its cells", async () => {
    const sap = new RowsSap();
    await sap.driver().act(normalizeAction(OPEN));
    const s = await connect({ surfaces: [sap] });
    try {
      const row = s.grid(GRID).row({ VBELN: "0003" });
      expect(await row.index()).toBe(2);
      expect(await row.cell("Net value")).toBe("30.00");
      sap.sortBy("VBELN", true);
      expect(await row.index()).toBe(0);
      expect(await s.grid(TBL).row({ Material: "M-02" }).cell("ZPOS-MENGE")).toBe("2");
      await s.grid(GRID).row({ KUNNR: "C2" }).double("VBELN");
      expect(sap.opened).toBe("0002");
    } finally {
      await s.close();
    }
  });

  test("several rows or none: an error that says so, and nothing is done", async () => {
    const sap = new RowsSap();
    sap.orders.push({ VBELN: "0002", KUNNR: "C9", NETWR: "1.00" });
    await sap.driver().act(normalizeAction(OPEN));
    const s = await connect({ surfaces: [sap] });
    try {
      sap.acts = [];
      await expect(s.grid(GRID).row({ VBELN: "0002" }).double("VBELN")).rejects.toThrow("rows 1, 3 of grid wnd[0]/usr/cntlGRID/shellcont/shell all have VBELN=0002");
      await expect(s.grid(GRID).row({ VBELN: "4711" }).select()).rejects.toThrow("no row of grid wnd[0]/usr/cntlGRID/shellcont/shell has VBELN=4711. Nothing was done.");
      await expect(s.grid(GRID).row({ NOPE: "1" }).index()).rejects.toThrow('has no column "NOPE"');
      expect(sap.acts).toEqual([]);
      expect(await s.grid(GRID).row({ VBELN: "0002" }).count()).toBe(2);
    } finally {
      await s.close();
    }
  });

  test("a cell of a column the compact view leaves out (past the 15th, blank in the rows shown) is read", async () => {
    const cols = Array.from({ length: 20 }, (_, i) => `C${i}=T${i}`).join(" | ");
    const row = (n: number) => `  row ${n}: ${Array.from({ length: 20 }, (_, i) => (i === 4 ? "" : `v${n}_${i}`)).join(" | ")}`;
    const full = [`${GRID}  grid  3 rows; columns: ${cols}`, row(0), row(1), row(2)].join("\n");
    const asked: unknown[] = [];
    // A read of rows answers every column (core/rows.ts); without, the compact view.
    const sap = { settled: async () => true, look: async (o: { rows?: unknown }) => (asked.push(o.rows), o.rows ? full : compact(full)) } as unknown as Sap;
    const row1 = new GridLocator(sap, GRID).row({ C0: "v1_0" });
    expect(await row1.cell("C18")).toBe("v1_18");
    expect(await row1.cell("C4")).toBe("");
    asked.length = 0;
    expect(await row1.cell("C2")).toBe("v1_2");
    expect(asked).toEqual([undefined, undefined]);
    await expect(row1.cell("NOPE")).rejects.toThrow('has no column "NOPE"');
  });

  test("rowsWhere reads every row once a page says the count, and says when it did not", async () => {
    const pages: string[] = [];
    const head = (n: number) => `${GRID}  grid  ${n} rows; columns: A=A`;
    const read = async (range?: { from: number; to: number }) => {
      pages.push(range ? `${range.from}-${range.to}` : "screen");
      const to = Math.min(range?.to ?? 1, 449);
      return [head(450), ...Array.from({ length: to - (range?.from ?? 0) + 1 }, (_, i) => `  row ${(range?.from ?? 0) + i}: v${(range?.from ?? 0) + i}`)].join("\n");
    };
    const f = await rowsWhere(read, GRID, { A: "v300" });
    expect(f).toEqual({ found: true, rows: [300], read: 450, total: 450, complete: true });
    expect(pages).toEqual(["screen", "2-201", "202-401", "402-601"]);
  });
});

describe("exports of a row named by its cells", () => {
  async function rec() {
    const sap = new RowsSap();
    return record(sap, [OPEN, { do: "grid", id: GRID, row: 1, col: "NETWR", how: "double" }, { do: "key", key: 3 }, { do: "set", id: `${TBL}/txtZPOS-MENGE[2,0]`, value: "5" }]);
  }

  test("sap-ts: the action on sap.grid(id).row({...})", async () => {
    const out = exportTest(await rec(), "sap-ts").text;
    expect(out).toContain(`await sap.grid("${GRID}").row({"VBELN":"0002","KUNNR":"C2","NETWR":"20.00"}).double("NETWR");`);
    expect(out).toContain(`await sap.grid("${TBL}").row({"ZPOS-POSNR":"10","ZPOS-MATNR":"M-01"}).act({"do":"set","id":"${TBL}/txtZPOS-MENGE[2,0]","value":"5"});`);
  });

  test("Gherkin and Cloud ALM: the row where its cells are", async () => {
    const t = await rec();
    expect(exportTest(t, "gherkin").text).toContain("When I double-click the row where VBELN is 0002 and KUNNR is C2 and NETWR is 20.00, column NETWR of the list");
    expect(exportTest(t, "calm").text).toContain('Enter \\"5\\" in the field');
    expect(exportTest(t, "calm").text).toContain("in the row where ZPOS-POSNR is 10 and ZPOS-MATNR is M-01");
  });

  test("VBS: an ALV grid row found by RowOf; a table control row acted on where recorded, said in a comment", async () => {
    const out = exportTest(await rec(), "vbs").text;
    expect(out).toContain('session.findById("wnd[0]/usr/cntlGRID/shellcont/shell").setCurrentCell RowOf(2, session.findById("wnd[0]/usr/cntlGRID/shellcont/shell"), Array("VBELN", "KUNNR", "NETWR"), Array("0002", "C2", "20.00")), "NETWR"');
    expect(out).toContain("Function RowOf(n, grid, cols, vals)");
    expect(out).toContain("' The recording names this row by its cells (ZPOS-POSNR=10, ZPOS-MATNR=M-01)");
  });

  test("Playwright: a table control row acted on where recorded, said in a comment", async () => {
    const out = exportTest(await rec(), "playwright").text;
    expect(out).toContain("// The recording names this row by its cells (ZPOS-POSNR=10, ZPOS-MATNR=M-01)");
    expect(out).toContain(`await type(page, sid(page, "${TBL}/txtZPOS-MENGE[2,0]"), "5");`);
  });

  test("a table control step with a row number of the whole table: not exported by its cell id, which is another row's", async () => {
    const sap = new RowsSap();
    const t = await record(sap, [OPEN, { do: "set", id: `${TBL}/txtZPOS-MENGE[2,0]`, row: 2, value: "5" }]);
    const vbs = exportTest(t, "vbs").text;
    expect(vbs).toContain("it is on row 2 of the whole table");
    expect(vbs).not.toContain('MENGE[2,0]").text');
    const pw = exportTest(t, "playwright").text;
    expect(pw).toContain('test.fixme(true, "step not exported: it is on row 2 of the whole table');
    expect(pw).not.toContain("await type(page, sid(");
  });

  test("Playwright: a row of a list is a FIXME, never a click on the list itself", async () => {
    const fiori = exportTest(await record(new RowsSap("fiori"), [{ do: "select", id: FTABLE, row: 1 }]), "playwright").text;
    expect(fiori).toContain("a row of a list has no id of its own in the page");
    expect(fiori).not.toContain(`ui5(page, "${FTABLE}")`);
    const webgui = exportTest(await record(new RowsSap(), [OPEN, { do: "select", id: GRID, row: 1 }]), "playwright").text;
    expect(webgui).toContain("a row of a list has no id of its own in the page");
    expect(webgui).not.toContain(`sid(page, "${GRID}")`);
  });

  test("the file: a row key needs an action and a cell", () => {
    const t: SapTest = { format: "sap-gui-test/1", name: "x", recorded: { at: "2026-12-21T00:00:00Z", surface: "webgui" }, start: {}, variables: {}, steps: [{ row: { table: GRID, key: { A: "1" } } }] };
    expect(() => parseTest(JSON.stringify(t))).toThrow('step 1: "row" names the row an action is on');
    const empty = { ...t, steps: [{ action: { do: "select", id: GRID, row: 0 }, row: { table: GRID, key: {} } }] };
    expect(() => parseTest(JSON.stringify(empty))).toThrow("a row key names at least one cell");
  });
});
