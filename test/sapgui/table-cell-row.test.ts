/**
 * A table control's cell named by its own id with a "row" (#236, third point): in the value list of a
 * characteristic, {"do":"select","id":"radRCTMS-SEL01[0,0]","row":10} selected row 0 and said nothing.
 * A cell id counts rows on the screen, "row" counts them in the whole table: "row" is used (the table is
 * scrolled to it, and the same column's cell of that row is acted on), or the action is refused with what to do.
 * Synthetic screens: no SAP data.
 */
import { describe, expect, test } from "bun:test";
import type { Control, Screen, Transport } from "../../src/sapgui/facts.js";
import { sapguiSurface } from "../../src/sapgui/index.js";

const TBL = "wnd[1]/usr/tblSAPLCEI0VALUE_S";
const ROWS = 178;
const VISIBLE = 10;

/** The value list: a radio button, the value and an info button in each row, rows `first` to `first + 9` on screen. */
function values(first = 0): Screen {
  const cells: Control[] = [];
  for (let v = 0; v < VISIBLE; v++) {
    cells.push({ id: `${TBL}/radRCTMS-SEL01[0,${v}]`, type: "GuiRadioButton", name: "RCTMS-SEL01", text: "", selected: false, changeable: true });
    cells.push({ id: `${TBL}/txtRCTMS-MWERT[1,${v}]`, type: "GuiTextField", name: "RCTMS-MWERT", text: `VALUE_${first + v}`, changeable: false });
    cells.push({ id: `${TBL}/btnRCTMS-INFO[2,${v}]`, type: "GuiButton", name: "RCTMS-INFO", text: "", tip: "Information", changeable: true });
  }
  return {
    transaction: "VA21",
    program: "SAPLCEI0",
    screen: "0500",
    language: "EN",
    activeWindow: "wnd[1]",
    windows: [
      { id: "wnd[0]", title: "Create Quotation: Overview", controls: [] },
      {
        id: "wnd[1]",
        title: "Characteristic values",
        controls: [
          { id: TBL, type: "GuiTableControl", name: "SAPLCEI0VALUE_S", rowCount: ROWS, visibleRowCount: VISIBLE, firstRow: first, columns: ["", "Value", ""] },
          ...cells,
          { id: "wnd[1]/tbar[0]/btn[8]", type: "GuiButton", name: "btn[8]", text: "", tip: "Copy (F8)", changeable: true },
        ],
      },
    ],
  };
}

function hostFor(start: Screen) {
  const asked: { op: string; params: Record<string, unknown> }[] = [];
  let screen = start;
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      asked.push({ op, params });
      if (op === "screen") return screen as T;
      if (op === "describe") return { found: false } as T;
      const a = params.action as Record<string, unknown>;
      if (op === "act" && a.do === "scroll" && a.id === TBL) {
        const from = screen.windows[1]?.controls[0]?.firstRow ?? 0;
        const first = Math.min(Number(a.to), ROWS - VISIBLE);
        screen = values(first);
        return { from, first, visible: VISIBLE, total: ROWS } as T;
      }
      return { done: true } as T;
    },
    close() {},
  };
  const surface = sapguiSurface({}, { platform: "win32", transport: host });
  const acts = () => asked.filter((x) => x.op === "act").map((x) => x.params.action);
  return { acts, open: () => surface.open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" }) };
}

const refusal = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => "",
    (e: unknown) => (e as Error).message,
  );

describe("a cell id with a row (SAP GUI, #236)", () => {
  test("select on a radio button's cell id with row 10: the table is scrolled to row 10 and that row's radio button is selected", async () => {
    const { acts, open } = hostFor(values());
    const d = await open();
    const out = await d.act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 10 });
    expect(acts()).toEqual([
      { do: "scroll", id: TBL, to: 10 },
      { do: "select", id: `${TBL}/radRCTMS-SEL01[0,0]` },
    ]);
    expect(out).toBe(`select ${TBL}/radRCTMS-SEL01[0,0] (row 10 of ${TBL}, as "row" says: the cell id named row 0) (scrolled to it)`);
  });

  test("a row on the screen is not scrolled to: the cell of that screen row is acted on", async () => {
    const { acts, open } = hostFor(values());
    const d = await open();
    const out = await d.act({ do: "check", id: `${TBL}/radRCTMS-SEL01[0,0]`, row: 4 });
    expect(acts()).toEqual([{ do: "check", id: `${TBL}/radRCTMS-SEL01[0,4]`, value: true }]);
    expect(out).toBe(`checked ${TBL}/radRCTMS-SEL01[0,4] (row 4 of ${TBL}, as "row" says: the cell id named row 0)`);
  });

  test("the cell id's own row, counted in the whole table, acts on the cell as named, with no note", async () => {
    const { acts, open } = hostFor(values(20));
    const d = await open();
    expect(await d.act({ do: "select", id: "radRCTMS-SEL01[0,3]", row: 23 })).toBe(`select ${TBL}/radRCTMS-SEL01[0,3]`);
    // A double-click on a cell with its own row is the double-click on the cell, not a refusal as an ALV grid's.
    expect(await d.act({ do: "dblclick", id: "txtRCTMS-MWERT[1,3]", row: 23 })).toBe(`double-click ${TBL}/txtRCTMS-MWERT[1,3]`);
    expect(acts()).toEqual([
      { do: "select", id: `${TBL}/radRCTMS-SEL01[0,3]` },
      { do: "dblclick", id: `${TBL}/txtRCTMS-MWERT[1,3]` },
    ]);
  });

  test("a button's cell id with another row is refused, with the scroll and the screen row id; nothing is sent", async () => {
    const { acts, open } = hostFor(values());
    const d = await open();
    const e = await refusal(d.act({ do: "press", id: "btnRCTMS-INFO[2,0]", row: 10 }));
    expect(e).toBe(
      `${TBL}/btnRCTMS-INFO[2,0] is in row 0 of ${TBL} (a cell id counts rows on the screen), and "row" 10 names another row. Nothing was done: a button is not acted on in another row by this id, as it may do something else there. Scroll the table ({"do":"scroll","id":"${TBL}","to":10}), then use that row's cell id as the view shows it.`,
    );
    expect(acts()).toEqual([]);
  });

  test("a col that names another column is refused; a row past the table's end too", async () => {
    const { acts, open } = hostFor(values());
    const d = await open();
    expect(await refusal(d.act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 10, col: "Value" }))).toBe(
      `"col" "Value" is column 1, and ${TBL}/radRCTMS-SEL01[0,0] is a cell of column 0. Nothing was done: name the cell meant by its own id, without "col".`,
    );
    expect(await refusal(d.act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 178 }))).toBe(`row 178: ${TBL} has 178 rows (0 to 177).`);
    expect(acts()).toEqual([]);
    // The cell's own column given as "col" is no contradiction.
    await d.act({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 2, col: "0" });
    expect(acts()).toEqual([{ do: "select", id: `${TBL}/radRCTMS-SEL01[0,2]` }]);
  });

  test("a key or an okcode with a cell id and a row is sent as it is: no scroll first (the guard judged the screen as it was)", async () => {
    const { acts, open } = hostFor(values());
    const d = await open();
    await d.act({ do: "key", key: "F1", id: "txtRCTMS-MWERT[1,0]", row: 30 } as never);
    // Behind the popup an okcode is refused, as without a row: before the scroll, not after one.
    expect(await refusal(d.act({ do: "okcode", value: "/nVA03", id: "txtRCTMS-MWERT[1,0]", row: 5 } as never))).toContain("The command field is behind a popup");
    expect(acts().some((a) => (a as { do: string }).do === "scroll")).toBe(false);
    // The verbs that act on a cell still go to the row "row" names.
    await d.act({ do: "set", id: "radRCTMS-SEL01[0,0]", row: 12, value: "X" });
    expect(acts().at(-2)).toEqual({ do: "scroll", id: TBL, to: 12 });
  });

  test("a refusal after the scroll says the table was scrolled and which row was meant", async () => {
    const { acts, open } = hostFor(values());
    const d = await open();
    const e = await refusal(d.act({ do: "select", id: "txtRCTMS-MWERT[1,0]", row: 10 }));
    expect(acts()).toEqual([{ do: "scroll", id: TBL, to: 10 }]);
    expect(e).toContain("cannot be selected");
    expect(e).toEndWith(
      `(This was row 10 of ${TBL}, as "row" says: the cell id named row 0.) ${TBL} was scrolled to row 10 first (scrolled to it): the cell ids of the last look now name other rows, so look again before the next action.`,
    );
    // Without a scroll (the row is on the screen), the refusal names the row, and says nothing moved.
    const { open: open2 } = hostFor(values());
    const e2 = await refusal((await open2()).act({ do: "set", id: "txtRCTMS-MWERT[1,0]", row: 3, value: "x" }));
    expect(e2).toEndWith(`(This was row 3 of ${TBL}, as "row" says: the cell id named row 0.)`);
  });

  test("the guard: a radio button or a field with a row is judged as without one (navigate)", async () => {
    const { open } = hostFor(values());
    const d = await open();
    expect((await d.assess({ do: "select", id: "radRCTMS-SEL01[0,0]", row: 10 })).risk).toBe("navigate");
    expect((await d.assess({ do: "select", id: "radRCTMS-SEL01[0,0]" })).risk).toBe("navigate");
    expect((await d.assess({ do: "set", id: "txtRCTMS-MWERT[1,0]", row: 10, value: "x" })).risk).toBe("navigate");
  });
});
