/**
 * SAP GUI scripting: "grid" with "col" and no "row" selects that column of an ALV grid, as on Web GUI, where it is
 * a click on the column's header (docs/reference/actions.md, grid). The grid's Total, Sort and Filter work on the
 * selected columns: without one, Total answers "Select at least one column".
 *
 * Benchmark, 0.9.0 check: 5 failed calls on the report tasks (REP-01, REP-07 three times, INV-06: `grid` or `click`
 * with "col" alone, answered 'grid needs "row"' or with the call for a cell). REP-07 on S/4 failed twice over the
 * seven checks from 0.8.0 with "I could not select the columns for the Total function", its totals added up by hand
 * and wrong. The screens here are synthetic.
 *
 * SAP GUI's SelectColumn adds the column to those already selected (a header click on Web GUI selects that column
 * alone), and Total, Sort and Filter take all of them: the host reads SelectedColumns back, and the answer lists
 * them once there is more than the column named, with the call that clears the selection.
 */
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { asJudged, decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { Action } from "../../../src/core/types.js";
import type { Control, Screen, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../../src/surfaces/sapgui/host.js";
import { kindRefusal } from "../../../src/surfaces/sapgui/assess.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import { createServer } from "../../../src/mcp/server.js";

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

/**
 * What the made-up SAP GUI keeps between calls: the grid's selected columns. `says: false` is a SAP GUI that does not
 * give them (the host answers no "selected"); `deaf`: one that takes SelectColumn and selects nothing.
 */
interface Sap {
  selected: string[];
  says?: boolean;
  deaf?: boolean;
}

/** The made-up SAP GUI as the server's host: the screen, and each action sent, kept in `acts`. */
function hostOf(sap: Sap, acts: unknown[]): Transport {
  return {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "sessions" || op === "info") {
        const ses = { id: "/app/con[0]/ses[0]", busy: false, system: "XYZ", client: "100", user: "TESTER", transaction: "ZT05", program: "ZLIST", screen: "0500", sessionNumber: 1, language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Synthetic List of Orders" }] };
        return (op === "info" ? ses : { active: ses.id, connections: [{ id: "/app/con[0]", description: "XYZ", disabledByServer: false, sessions: [ses] }] }) as T;
      }
      if (op === "screen") return list() as T;
      if (op === "describe") return { found: false } as T;
      if (op === "act") {
        const a = params.action as { do: string; col?: string; how?: string };
        acts.push(a);
        // As SAP GUI does: SelectColumn adds the column, ClearSelection empties rows and columns.
        if (a.do === "gridcol") {
          if (!sap.deaf && !sap.selected.includes(String(a.col))) sap.selected.push(String(a.col));
          return (sap.says === false ? { done: true } : { done: true, selected: [...sap.selected] }) as T;
        }
        if (a.do === "grid" && a.how === "unselect") sap.selected.length = 0;
        return { done: true } as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
}

/** The server's path: normalise, assess, decide under writes off, act with the action judged. */
async function serve(raw: Record<string, unknown>, sap: Sap = { selected: [] }) {
  const acts: unknown[] = [];
  const d = await sapguiSurface({}, { platform: "win32", transport: hostOf(sap, acts) }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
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
  // 0.9.1 check, F6: {"do":"select","id":<grid>,"col":"KWMENG, NETWR"} answered that "select" needs "row", and named
  // no call that selects a column.
  test('"select" with "col" and no "row": nothing is sent, and the answer gives the grid call, one a column', async () => {
    const one = await serve({ do: "select", id: "cntlGRID1/shell", col: "KWMENG" });
    expect(one.acts).toEqual([]);
    expect(one.error).toBe(`${GRID} is a grid: a column is selected with {"do":"grid","id":"${GRID}","col":"KWMENG","how":"select"} (each call adds one column); "select" takes a row, with "row".`);
    // Two columns in one "col", by id and by title: a call for each, by its id.
    const two = await serve({ do: "select", id: "cntlGRID1/shell", col: "KWMENG; Net Value (Item)" });
    expect(two.acts).toEqual([]);
    expect(two.error).toContain(`{"do":"grid","id":"${GRID}","col":"KWMENG","how":"select"}, {"do":"grid","id":"${GRID}","col":"VBAP_NETWR","how":"select"} (each call adds one column)`);
    // The check's own call (PR #363 review): NETWR is the field of the one column VBAP_NETWR, and each call given runs.
    const check = await serve({ do: "select", id: "cntlGRID1/shell", col: "KWMENG, NETWR" });
    expect(check.error).toBe(`${GRID} is a grid: a column is selected with {"do":"grid","id":"${GRID}","col":"KWMENG","how":"select"}, {"do":"grid","id":"${GRID}","col":"VBAP_NETWR","how":"select"} (each call adds one column); "select" takes a row, with "row".`);
    for (const col of ["KWMENG", "VBAP_NETWR"]) expect((await serve({ do: "grid", id: "cntlGRID1/shell", col, how: "select" })).acts).toEqual([{ do: "gridcol", id: GRID, col }]);
    // A name that is no column: said, with the grid's columns, and no call for it.
    const COLS = "BSTKD=Customer Reference | VBELN=Sales Document | KWMENG=Order Quantity (Item) | VBAP_NETWR=Net Value (Item)";
    const odd = await serve({ do: "select", id: "cntlGRID1/shell", col: "KWMENG, PRICE" });
    expect([odd.error, odd.acts]).toEqual([`${GRID} is a grid: a column is selected with {"do":"grid","id":"${GRID}","col":"KWMENG","how":"select"} (each call adds one column); "select" takes a row, with "row". It has no column "PRICE": ${COLS}.`, []]);
    const nothing = await serve({ do: "select", id: "cntlGRID1/shell", col: "PRICE" });
    expect(nothing.error).toBe(`${GRID} is a grid: a column is selected with {"do":"grid","id":"${GRID}","col":"<column id>","how":"select"} (each call adds one column); "select" takes a row, with "row". It has no column "PRICE": ${COLS}.`);
    // "_NETWR" of two columns: neither is guessed.
    expect(kindRefusal({ do: "select", id: GRID, col: "NETWR" }, { ...list().windows[0]!.controls.find((c) => c.id === GRID)!, grid: { cols: ["VBAK_NETWR", "VBAP_NETWR"], titles: ["Net Value", "Net Value (Item)"], rowCount: 0, rows: [] } })).toBe(
      `${GRID} is a grid: a column is selected with {"do":"grid","id":"${GRID}","col":"<column id>","how":"select"} (each call adds one column); "select" takes a row, with "row". It has no column "NETWR": VBAK_NETWR=Net Value | VBAP_NETWR=Net Value (Item).`,
    );
    // "select" with a row selects that row, as before.
    const row = await serve({ do: "select", id: "cntlGRID1/shell", row: 1 });
    expect([row.error, row.verdict?.run]).toEqual([undefined, true]);
    // No "col" either: the answer stays the one for a row.
    expect((await serve({ do: "select", id: "cntlGRID1/shell" })).error).toBe(`${GRID} is a grid: "select" needs "row", e.g. {"do":"select","id":"${GRID}","row":0}.`);
  });
  test("a column the grid does not have: nothing is sent, and the answer lists its columns", async () => {
    const r = await serve({ do: "grid", id: "cntlGRID1/shell", col: "NETWR", how: "select" });
    expect(r.acts).toEqual([]);
    expect(r.error).toContain('has no column "NETWR"');
    expect(r.error).toContain("VBAP_NETWR=Net Value (Item)");
  });
});

describe("SelectColumn adds to the columns already selected: the answer says which are selected now", () => {
  const CLEAR = `{"do":"select","id":"${GRID}","row":0,"value":false}`;
  test("the one column named: the answer is the short one", async () => {
    const r = await serve({ do: "grid", id: "cntlGRID1/shell", col: "KWMENG", how: "select" }, { selected: [] });
    expect(r.answer).toBe(`selected column KWMENG of ${GRID}`);
  });
  test("a second column, as the benchmark runs chained them for Total: both are listed, with the call that clears the selection", async () => {
    const sap: Sap = { selected: [] };
    await serve({ do: "grid", id: "cntlGRID1/shell", col: "KWMENG", how: "select" }, sap);
    const r = await serve({ do: "grid", id: "cntlGRID1/shell", col: "VBAP_NETWR", how: "select" }, sap);
    expect(r.acts).toEqual([{ do: "gridcol", id: GRID, col: "VBAP_NETWR" }]);
    expect(r.answer).toBe(`selected column VBAP_NETWR of ${GRID} (selected now: KWMENG, VBAP_NETWR; ${CLEAR} clears the selection)`);
  });
  test("a column left selected by an earlier step (or by the person) is said before a Sort takes it too; the column named by its title", async () => {
    const r = await serve({ do: "grid", id: "cntlGRID1/shell", col: "Sales Document", how: "select" }, { selected: ["VBAP_NETWR"] });
    expect(r.answer).toBe(`selected column Sales Document of ${GRID} (selected now: VBAP_NETWR, VBELN; ${CLEAR} clears the selection)`);
  });
  test("the call the answer names runs with writes off, clears the columns too, and says so; the next column is then alone", async () => {
    const sap: Sap = { selected: ["KWMENG", "VBAP_NETWR"] };
    const cleared = await serve(JSON.parse(CLEAR), sap);
    expect(cleared.verdict?.run).toBe(true);
    expect(cleared.acts).toEqual([{ do: "grid", id: GRID, row: 0, col: "", how: "unselect" }]);
    expect(cleared.answer).toBe(`cleared the selection of ${GRID} (all rows and columns)`);
    const r = await serve({ do: "grid", id: "cntlGRID1/shell", col: "VBELN", how: "select" }, sap);
    expect(r.answer).toBe(`selected column VBELN of ${GRID}`);
  });
  test("a SAP GUI that does not give its selected columns: the answer names the column only", async () => {
    const r = await serve({ do: "grid", id: "cntlGRID1/shell", col: "KWMENG", how: "select" }, { selected: ["VBELN"], says: false });
    expect(r.answer).toBe(`selected column KWMENG of ${GRID}`);
  });
  test("SAP GUI took the call and does not list the column as selected: the answer does not say it is", async () => {
    const none = await serve({ do: "grid", id: "cntlGRID1/shell", col: "KWMENG", how: "select" }, { selected: [], deaf: true });
    expect(none.answer).toBe(`column KWMENG of ${GRID} is not selected: SAP GUI took the call, and lists no column as selected`);
    const other = await serve({ do: "grid", id: "cntlGRID1/shell", col: "KWMENG", how: "select" }, { selected: ["VBELN"], deaf: true });
    expect(other.answer).toBe(`column KWMENG of ${GRID} is not selected: SAP GUI took the call, and lists only VBELN as selected`);
  });
});

describe("as the agent reads it, through sap_act with writes off", () => {
  test("two columns and the clearing call in one batch: the lines name the grid by its handle, in the call too", async () => {
    const acts: { do: string }[] = [];
    const sap: Sap = { selected: [] };
    const { server } = createServer({ policy: OFF, surfaces: [sapguiSurface({}, { platform: "win32", transport: hostOf(sap, acts) })], code: false });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => ((await client.callTool({ name: "sap_act", arguments: args })) as { content: { text?: string }[] }).content.map((c) => c.text ?? "").join("\n").split("\n");
    const out = await call({ actions: [{ do: "grid", id: "cntlGRID1/shell", col: "KWMENG", how: "select" }, { do: "grid", id: "cntlGRID1/shell", col: "VBAP_NETWR", how: "select" }] });
    expect(out).toContain("1. selected column KWMENG of cntlGRID1/shell");
    expect(out).toContain('2. selected column VBAP_NETWR of cntlGRID1/shell (selected now: KWMENG, VBAP_NETWR; {"do":"select","id":"cntlGRID1/shell","row":0,"value":false} clears the selection)');
    // The call as the answer wrote it, then a column for a Sort: that column alone.
    const next = await call({ actions: [{ do: "select", id: "cntlGRID1/shell", row: 0, value: false }, { do: "grid", id: "cntlGRID1/shell", col: "VBELN", how: "select" }] });
    expect(next).toContain("1. cleared the selection of cntlGRID1/shell (all rows and columns)");
    expect(next).toContain("2. selected column VBELN of cntlGRID1/shell");
    expect(sap.selected).toEqual(["VBELN"]);
    expect(acts.map((x) => x.do)).toEqual(["gridcol", "gridcol", "grid", "gridcol"]);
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
