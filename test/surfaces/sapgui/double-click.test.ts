/**
 * A double-click reaches SAP as F2: the host sends SetFocus and F2 (ps/host-lib.ps1), also for a table
 * control's cell. Where F2 is bound to a function that writes ("Post (F2)"), the double-click is that write,
 * as {"do":"key","key":2} is. Found by the G3 trust-boundary audit: a shared recording whose only step was
 * "open the item" posted under SAP_WRITE=off. Synthetic screens: no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { Action, Assessment } from "../../../src/core/types.js";
import { parseTest } from "../../../src/view/format.js";
import { replay } from "../../../src/record/replay.js";
import { assess } from "../../../src/surfaces/sapgui/assess.js";
import type { Control, Screen, SessionFacts, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import { resolve } from "../../../src/surfaces/sapgui/resolve.js";

const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", ...extra });
const TABLE = "wnd[0]/usr/tblZPOST01TC_ITEMS";
const GRID = "wnd[0]/usr/cntlGRID/shellcont/shell";
const TREE = "wnd[0]/usr/cntlTREE/shellcont/shell";

/** A custom report's list of open items: F2 is bound to "Post", its application toolbar button btn[2]. */
function items(f2: Control | undefined): Screen {
  return {
    transaction: "ZPOST01",
    program: "ZPOST01",
    screen: "0120",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [
      {
        id: "wnd[0]",
        title: "Open items",
        controls: [
          ctl("wnd[0]", "GuiMainWindow", "Open items"),
          ctl("wnd[0]/tbar[0]/okcd", "GuiOkCodeField"),
          ctl("wnd[0]/tbar[0]/btn[3]", "GuiButton", "", { tip: "Back   (F3)" }),
          ctl("wnd[0]/tbar[0]/btn[11]", "GuiButton", "", { tip: "Save   (Ctrl+S)", changeable: false }),
          ...(f2 ? [f2] : []),
          ctl("wnd[0]/tbar[1]/btn[5]", "GuiButton", "Display", { tip: "Display   (F5)" }),
          ctl("wnd[0]/usr/txtZITEM-BELNR", "GuiTextField", "4711", { changeable: false }),
          ctl(TABLE, "GuiTableControl", "", { rowCount: 1, visibleRowCount: 1, columns: ["ZITEM-POSNR"] }),
          ctl(`${TABLE}/txtZITEM-POSNR[0,0]`, "GuiTextField", "10", { changeable: false }),
          ctl(GRID, "GuiShell", "", { sub: "GridView", grid: { cols: ["BELNR"], titles: ["Document"], rowCount: 1, rows: [["4711"]] } }),
          ctl(TREE, "GuiShell", "", { sub: "Tree", tree: { shown: 1, headers: [], nodes: [{ key: "1", depth: 0, text: "Item 10", items: null }] } }),
        ],
      },
    ],
  };
}
const POST = items(ctl("wnd[0]/tbar[1]/btn[2]", "GuiButton", "Post", { tip: "Post   (F2)" }));
const CHOOSE = items(ctl("wnd[0]/tbar[1]/btn[2]", "GuiButton", "", { tip: "Choose   (F2)" }));
const NO_F2 = items(undefined);

const rate = (s: Screen, action: Action): Assessment => assess(s, action, action.id ? resolve(s, action.id) : undefined);
const off = policyFromEnv({ SAP_WRITE: "off" });

const SENDS_F2: [string, Action][] = [
  ["a double-click on a read-only field", { do: "dblclick", id: "wnd[0]/usr/txtZITEM-BELNR" }],
  ['a double-click on the "Display" button', { do: "dblclick", id: "wnd[0]/tbar[1]/btn[5]" }],
  ["a double-click on a table control's cell, by its id", { do: "dblclick", id: `${TABLE}/txtZITEM-POSNR[0,0]` }],
  ["a double-click on a table control's cell, by row and column", { do: "dblclick", id: TABLE, row: 0, col: "ZITEM-POSNR" }],
  ['"grid" on a table control\'s cell', { do: "grid", id: TABLE, row: 0, col: "ZITEM-POSNR" }],
  ['"grid" with how "double" on a table control\'s cell', { do: "grid", id: TABLE, row: 0, col: "ZITEM-POSNR", how: "double" }],
];

describe("sapgui: a double-click is F2", () => {
  for (const [what, action] of SENDS_F2)
    test(`${what}, where F2 posts, is a commit that writes off refuses`, () => {
      const a = rate(POST, action);
      expect(a).toEqual({ risk: "commit", reason: 'double-click (F2): button "Post"', editing: false });
      expect(decide(off, action, a)).toMatchObject({ run: false, refused: expect.stringContaining("writes are off") });
    });

  test("F2 itself is the same commit", () => {
    expect(rate(POST, { do: "key", key: 2 }).risk).toBe("commit");
  });

  test('where F2 is "Choose", or no button has it, every double-click navigates', () => {
    for (const s of [CHOOSE, NO_F2])
      for (const [what, action] of SENDS_F2) {
        expect([what, rate(s, action).risk]).toEqual([what, "navigate"]);
        expect(decide(off, action, rate(s, action))).toEqual({ run: true });
      }
  });

  test("an ALV grid's cell and a tree's node have their own double-click: F2 is not asked", () => {
    expect(rate(POST, { do: "dblclick", id: GRID, row: 0, col: "BELNR" }).risk).toBe("navigate");
    expect(rate(POST, { do: "grid", id: GRID, row: 0, col: "BELNR" }).risk).toBe("navigate");
    expect(rate(POST, { do: "dblclick", id: TREE, node: "1" }).risk).toBe("navigate");
    expect(rate(POST, { do: "tree", id: TREE, node: "1", how: "double" }).risk).toBe("navigate");
  });

  test("a table control's row selected or its cell given the cursor sends no F2", () => {
    expect(rate(POST, { do: "grid", id: TABLE, row: 0, col: "ZITEM-POSNR", how: "cell" }).risk).toBe("navigate");
    expect(rate(POST, { do: "grid", id: TABLE, row: 0, how: "select" }).risk).toBe("navigate");
    expect(rate(POST, { do: "select", id: TABLE, row: 0 }).risk).toBe("navigate");
    expect(rate(POST, { do: "focus", id: "wnd[0]/usr/txtZITEM-BELNR" }).risk).toBe("read");
  });

  test("F2 goes to the active window: a popup without F2 over the screen navigates", () => {
    const popup: Screen = {
      ...POST,
      activeWindow: "wnd[1]",
      windows: [...POST.windows, { id: "wnd[1]", title: "Choose an item", controls: [ctl("wnd[1]", "GuiModalWindow", "Choose an item"), ctl("wnd[1]/usr/lbl[1,3]", "GuiLabel", "10"), ctl("wnd[1]/tbar[0]/btn[12]", "GuiButton", "", { tip: "Cancel   (F12)" })] }],
    };
    expect(rate(popup, { do: "dblclick", id: "wnd[1]/usr/lbl[1,3]" }).risk).toBe("navigate");
  });

  test("a control that is not there is still said as missing", () => {
    expect(() => rate(POST, { do: "dblclick", id: "wnd[0]/usr/txtNOPE" })).toThrow('No control "wnd[0]/usr/txtNOPE"');
  });
});

/** A host with one session on `screen`; it records every action it is sent. */
function host(screen: Screen) {
  const acts: Record<string, unknown>[] = [];
  const info: SessionFacts = { id: "/app/con[0]/ses[0]", busy: false, system: "XYZ", client: "100", transaction: "ZPOST01", program: "ZPOST01", screen: "0120", windows: [{ id: "wnd[0]", title: "Open items" }] };
  const transport: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "screen") return screen as T;
      if (op === "info") return info as T;
      if (op === "describe") return { found: false } as T;
      if (op === "act") acts.push(params.action as Record<string, unknown>);
      return { done: true } as T;
    },
    close() {},
  };
  const surface = sapguiSurface({}, { platform: "win32", transport });
  return { acts, open: () => surface.open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" }) };
}

/** A shared recording whose only step is "open the item". */
const OPEN_ITEM = parseTest(
  JSON.stringify({
    format: "sap-gui-test/1",
    name: "look at item",
    recorded: { at: "2026-11-29T00:00:00Z", surface: "sapgui" },
    start: { transaction: "ZPOST01" },
    variables: {},
    steps: [{ action: { do: "dblclick", id: "wnd[0]/usr/txtZITEM-BELNR" }, risk: "navigate", note: "open the item" }],
  }),
);

describe("sapgui: a replayed double-click where F2 posts", () => {
  test("is refused with writes off, and the host is sent no double-click", async () => {
    const h = host(POST);
    const r = await replay(await h.open(), off, OPEN_ITEM);
    expect(r.passed).toBe(false);
    expect(r.steps[0]).toMatchObject({ outcome: "fail", phase: "refused" });
    expect(r.steps[0]?.failures[0]).toContain('double-click (F2): button "Post"');
    expect(h.acts.map((a) => a.do)).not.toContain("dblclick");
  });
  test("runs with writes on (the host gets it)", async () => {
    const h = host(POST);
    const r = await replay(await h.open(), policyFromEnv({ SAP_WRITE: "on" }), OPEN_ITEM);
    expect(r.steps[0]?.phase).toBeUndefined();
    expect(h.acts).toContainEqual({ do: "dblclick", id: "wnd[0]/usr/txtZITEM-BELNR" });
  });
  test('runs with writes off where F2 is "Choose"', async () => {
    const h = host(CHOOSE);
    const r = await replay(await h.open(), off, OPEN_ITEM);
    expect(r.steps[0]?.phase).toBeUndefined();
    expect(h.acts).toContainEqual({ do: "dblclick", id: "wnd[0]/usr/txtZITEM-BELNR" });
  });
});

describe("sapgui: a grid row with no column (bench 2026-12-09)", () => {
  test("is double-clicked or selected on its first column, not refused; the guard judges it as a row opened", async () => {
    for (const how of [undefined, "double", "select"] as const) {
      const h = host(CHOOSE);
      const s = await h.open();
      const a: Action = { do: "grid", id: GRID, row: 0, ...(how ? { how } : {}) };
      expect(decide(off, a, rate(CHOOSE, a)).run).toBe(true);
      await s.act(a);
      expect(h.acts.at(-1)).toMatchObject({ do: "grid", id: GRID, row: 0, col: "BELNR", how: how ?? "double" });
    }
    // dblclick with a row is a grid double-click (where F2 would post too: the cell has its own double-click).
    const h = host(POST);
    const s = await h.open();
    await s.act({ do: "dblclick", id: GRID, row: 0 });
    expect(h.acts.at(-1)).toMatchObject({ do: "grid", id: GRID, row: 0, col: "BELNR", how: "double" });
  });
});
