/**
 * SAP GUI scripting: "grid" with "col" and no "row" selects that column of an ALV grid, as on Web GUI, where it is
 * a click on the column's header (docs/reference/actions.md, grid). The grid's Total, Sort and Filter work on the
 * selected columns: without one, Total answers "Select at least one column".
 *
 * Benchmark, 0.9.0 check: 5 failed calls on the report tasks (REP-01, REP-07 three times, INV-06: `grid` or `click`
 * with "col" alone, answered 'grid needs "row"' or with the call for a cell). REP-07 on S/4 failed twice over the
 * seven checks from 0.8.0 with "I could not select the columns for the Total function", its totals added up by hand
 * and wrong. The screens here are synthetic.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { asJudged, decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action } from "../../src/core/types.js";
import type { Control, Screen, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";

const GRID = "wnd[0]/usr/cntlGRID1/shellcont/shell";
const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", ...extra });
const list = (): Screen => ({
  transaction: "ZT05",
  program: "ZLIST",
  screen: "0500",
  language: "EN",
  activeWindow: "wnd[0]",
  windows: [
    {
      id: "wnd[0]",
      title: "Synthetic List of Orders",
      controls: [
        ctl("wnd[0]", "GuiMainWindow", "Synthetic List of Orders"),
        ctl("wnd[0]/tbar[0]/okcd", "GuiOkCodeField"),
        ctl("wnd[0]/tbar[1]/btn[30]", "GuiButton", "Total", { tip: "Total   (Ctrl+F6)" }),
        ctl("wnd[0]/usr", "GuiUserArea"),
        ctl(GRID, "GuiShell", "", {
          sub: "GridView",
          grid: { cols: ["BSTKD", "VBELN", "KWMENG", "VBAP_NETWR"], titles: ["Customer Reference", "Sales Document", "Order Quantity (Item)", "Net Value (Item)"], rowCount: 2, rows: [["9900000001", "701", "9", "1,440.00"], ["9900000002", "702", "7", "3,080.00"]] },
          buttons: [{ id: "ZPOST", text: "Post", tip: "Post" }],
        }),
      ],
    },
  ],
});

const OFF = policyFromEnv({ SAP_WRITE: "off" });

/** The server's path: normalise, assess, decide under writes off, act with the action judged. */
async function serve(raw: Record<string, unknown>) {
  const acts: unknown[] = [];
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "screen") return list() as T;
      if (op === "describe") return { found: false } as T;
      if (op === "act") {
        acts.push(params.action);
        return { done: true } as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
  const a = normalizeAction(raw as Action);
  try {
    const assessment = await d.assess(a);
    const verdict = decide(OFF, a, assessment, false, false, "window");
    if (!verdict.run) return { assessment, verdict, acts, answer: undefined, error: undefined };
    return { assessment, verdict, acts, answer: await d.act(asJudged(a, assessment)), error: undefined };
  } catch (e) {
    return { assessment: undefined, verdict: undefined, acts, answer: undefined, error: (e as Error).message };
  }
}

describe('"col" without "row" selects the column', () => {
  test('grid with "how":"select", as the benchmark runs sent it: the host is asked for that column only', async () => {
    const r = await serve({ do: "grid", id: "cntlGRID1/shell", col: "KWMENG", how: "select" });
    expect(r.error).toBeUndefined();
    expect(r.acts).toEqual([{ do: "gridcol", id: GRID, col: "KWMENG" }]);
    expect(r.answer).toBe(`selected column KWMENG of ${GRID}`);
  });
  test('no "how": there is nothing of a column to double-click, so it is selected too', async () => {
    const r = await serve({ do: "grid", id: "cntlGRID1/shell", col: "VBAP_NETWR" });
    expect(r.acts).toEqual([{ do: "gridcol", id: GRID, col: "VBAP_NETWR" }]);
  });
  test("a column named by its title goes to the host by its id", async () => {
    const r = await serve({ do: "grid", id: "cntlGRID1/shell", col: "Net Value (Item)", how: "select" });
    expect(r.acts).toEqual([{ do: "gridcol", id: GRID, col: "VBAP_NETWR" }]);
    expect(r.answer).toBe(`selected column Net Value (Item) of ${GRID}`);
  });
  for (const verb of ["click", "press"])
    test(`${verb} on the grid with "col" alone stays no action, as on Web GUI: the answer names the grid call that selects the column`, async () => {
      const r = await serve({ do: verb, id: "cntlGRID1/shell", col: "VBAP_NETWR" });
      expect(r.acts).toEqual([]);
      expect(r.error).toContain(`${GRID} is a grid: {"do":"grid","id":"${GRID}","how":"cell","row":0,"col":"<column id>"} puts the cursor on a cell`);
      expect(r.error).toContain('"how":"select" selects the row, or the column with no "row"');
    });
  test("a column the grid does not have: nothing is sent, and the answer lists its columns", async () => {
    const r = await serve({ do: "grid", id: "cntlGRID1/shell", col: "NETWR", how: "select" });
    expect(r.acts).toEqual([]);
    expect(r.error).toContain('has no column "NETWR"');
    expect(r.error).toContain("VBAP_NETWR=Net Value (Item)");
  });
});

describe("the guard, with writes off", () => {
  test("selecting a column is judged as any grid action, a selection, and runs: it changes nothing in SAP", async () => {
    const r = await serve({ do: "grid", id: "cntlGRID1/shell", col: "KWMENG", how: "select" });
    expect(r.assessment?.risk).toBe("navigate");
    expect(r.verdict?.run).toBe(true);
    expect(r.acts).toEqual([{ do: "gridcol", id: GRID, col: "KWMENG" }]);
  });
  test("the other way: a button of the grid's toolbar that may write stays refused, and nothing is sent", async () => {
    const r = await serve({ do: "toolbar", id: "cntlGRID1/shell", button: "ZPOST" });
    expect(r.assessment?.risk).toBe("commit");
    expect(r.verdict?.run).toBe(false);
    expect(r.acts).toEqual([]);
  });
});

describe('what needs a row still says so', () => {
  for (const how of ["double", "cell"])
    test(`"how":"${how}" with "col" alone`, async () => {
      const r = await serve({ do: "grid", id: "cntlGRID1/shell", col: "KWMENG", how });
      expect(r.acts).toEqual([]);
      expect(r.error).toBe('grid needs "row" (a number from 0, from "row N:") and "col" (column id, e.g. "VBELN"); "col" alone with "how":"select" selects the column');
    });
  test('neither "row" nor "col"', async () => {
    const r = await serve({ do: "grid", id: "cntlGRID1/shell", how: "select" });
    expect(r.acts).toEqual([]);
    expect(r.error).toContain('grid needs "row"');
  });
});
