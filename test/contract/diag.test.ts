/**
 * DIAG: the shared contract, then what only this method has: it types
 * through SAP GUI's window, so where the cursor is and where a field is
 * drawn matter (focus and geometry), and what it typed stays in SAP GUI
 * until a key sends it (pending input).
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { cellMetrics, cellPoint } from "../../src/surfaces/diag/geometry.js";
import { contract } from "./contract.js";
import { AREA, diag, FILTER, openDiag, SIZE } from "./methods/diag.js";
import { ORDER_EN } from "./scenario.js";

contract(diag);

const set = (id: string, value: string) => normalizeAction({ do: "set", id, value });
const ENTER = normalizeAction({ do: "key", key: 0 });

describe("DIAG: focus and geometry", () => {
  test("the view names the field SAP put the cursor in", async () => {
    const o = await openDiag(ORDER_EN, "entry");
    const view = (await o.driver.look({ compact: true })).split("\n");
    expect(view.at(-1)).toBe(`cursor: r2 c20 ${ORDER_EN.entry.field.name}`);
  });

  test("a field is typed into where SAP GUI draws it: its cell in the window's screen area", async () => {
    const o = await openDiag(ORDER_EN, "entry");
    await o.driver.act(set(ORDER_EN.entry.field.name, "4711"));
    const [x, y] = cellPoint(AREA, SIZE, 2, 20, 10);
    expect(o.world.inputs).toEqual([{ do: "set", x, y, value: "4711", settle: 150 }]);
  });

  test("with the font SAP GUI told SAP, the cells are measured by it, not guessed from the area", async () => {
    const o = await openDiag(ORDER_EN, "entry");
    o.world.traffic.font = { cw: 9, ch: 21 };
    await o.driver.act(set(ORDER_EN.entry.field.name, "4711"));
    const [x, y] = cellPoint(AREA, SIZE, 2, 20, 10, cellMetrics(AREA, SIZE, { cw: 9, ch: 21 }));
    expect(o.world.inputs[0]).toMatchObject({ do: "set", x, y });
    expect([x, y]).not.toEqual(cellPoint(AREA, SIZE, 2, 20, 10));
  });

  test("a popup's button is clicked inside the popup, where it lies over the main window", async () => {
    const o = await openDiag(ORDER_EN, "popup");
    await o.driver.act(normalizeAction({ do: "press", id: "{OPT2}" }));
    const click = o.world.inputs[0] as { do: string; x: number };
    const w = o.world.current.windows[0];
    expect(click.do).toBe("click");
    // The popup lies at column 20 of the main window, its No button at its column 14.
    const col = Math.floor((click.x - AREA[0]) / (AREA[2] / SIZE.cols));
    expect(col).toBeGreaterThanOrEqual(20 + 14);
    expect(col).toBeLessThan(20 + 14 + ORDER_EN.popup.no.length + 4);
    expect(w?.title).toBe(ORDER_EN.popup.after);
  });
});

describe("DIAG: pending input", () => {
  test("a typed value is shown as typed and not yet SAP's, look after look, until a key sends it", async () => {
    const o = await openDiag(ORDER_EN, "entry");
    expect(await o.driver.act(set(ORDER_EN.entry.field.name, "4711"))).toBe(`set ${ORDER_EN.entry.field.name} = "4711" (typed, sent with the next Enter)`);
    for (let i = 0; i < 2; i++) expect(await o.driver.look({ compact: true })).toContain(`txt${ORDER_EN.entry.field.name}  field  Order = "4711"  (edit)  (typed, sent with the next Enter)`);
    expect(o.world.place).toBe("entry");
    expect(o.world.inputs.map((x) => x.do)).toEqual(["set"]);
  });

  test("Enter sends it: SAP's next screen comes, and nothing is marked typed any more", async () => {
    const o = await openDiag(ORDER_EN, "entry");
    await o.driver.act(set(ORDER_EN.entry.field.name, "4711"));
    await o.driver.act(ENTER);
    const view = await o.driver.look({ compact: true });
    expect(view).toContain(ORDER_EN.display.title);
    expect(view).not.toContain("typed");
  });

  test("a scroll that would send what was typed is refused, and nothing is scrolled or sent", async () => {
    const o = await openDiag(ORDER_EN, "filtered");
    await o.driver.act(set(FILTER, "M-03"));
    await expect(o.driver.act(normalizeAction({ do: "scroll", id: "TC_FILTERED", to: "next" }))).rejects.toThrow(
      `1 change on this screen (${FILTER} typed) has not reached SAP yet, and scrolling TC_FILTERED would send it: nothing was scrolled. Send it first with Enter`,
    );
    expect(o.world.inputs.map((x) => x.do)).toEqual(["set"]);
  });

  test("after Enter the value is SAP's: shown as the screen has it, without the typed mark", async () => {
    const o = await openDiag(ORDER_EN, "filtered");
    await o.driver.act(set(FILTER, "M-03"));
    await o.driver.act(ENTER);
    expect(await o.driver.look({ compact: true })).toContain(`txt${FILTER}  field  Material = "M-03"  (edit)\n`);
  });
});
