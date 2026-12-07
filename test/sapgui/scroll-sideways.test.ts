/**
 * SAP GUI: a table control scrolls sideways (gate 2026-12-07 P2: "right" failed with "SAP GUI refused: Input string
 * was not in a correct format", the host cast the word to a row number; ME21N's off-screen columns could not be
 * reached). A host that plays a table control of 45 columns, 15 on screen; no SAP GUI and no SAP data. The real
 * host (ps/host-lib.ps1, Windows only) is held to the same by its source.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Screen, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";

const TABLE = "wnd[0]/usr/tblZPOTC_ITEMS";
const GRID = "wnd[0]/usr/cntlGRID1/shellcont/shell";
const EDITOR = "wnd[0]/usr/cntlTEXT/shellcont/shell";
const LIST = "wnd[0]/usr";

/** `list`: the screen is a classic list shorter than one page (no `scroll`), wide or not. */
function world(list?: "wide" | "narrow") {
  const state = { col: 0 };
  const sent: unknown[] = [];
  const screen = (): Screen => ({
    transaction: "ZPO1",
    program: "ZPO",
    screen: "100",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [
      {
        id: "wnd[0]",
        title: "Synthetic order",
        controls: list ? [{ id: LIST, type: "GuiUserArea", name: "usr" }, { id: "wnd[0]/usr/lbl[0,1]", type: "GuiLabel", name: "lbl[0,1]", text: "Doc" }] : [
          { id: TABLE, type: "GuiTableControl", name: "ZPOTC_ITEMS", rowCount: 3, visibleRowCount: 3, firstRow: 0, columns: ["Item"] },
          { id: `${TABLE}/txtZPO-ITEM[0,0]`, type: "GuiTextField", name: "ZPO-ITEM", text: "10", changeable: false },
          { id: "wnd[0]/usr/cntlGRID1", type: "GuiCustomControl", name: "GRID1" },
          { id: GRID, type: "GuiShell", name: "shell", sub: "GridView", grid: { cols: ["DOC"], titles: ["Doc"], rowCount: 1, first: 0, rows: [["1"]] } },
          { id: EDITOR, type: "GuiShell", name: "shell", sub: "AbapEditor", text: "" },
        ],
      },
    ],
  });
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "screen") return screen() as T;
      if (op === "describe") return { found: false } as T;
      if (op === "act") {
        const a = params.action as { do: string; id: string; to?: number | string };
        sent.push(a);
        if (a.do === "scroll" && a.id === TABLE && typeof a.to === "string" && /^(right|left|rightmost|leftmost)$/.test(a.to)) {
          const from = state.col;
          const to = a.to === "right" ? from + 15 : a.to === "left" ? from - 15 : a.to === "leftmost" ? 0 : 30;
          state.col = Math.max(0, Math.min(to, 30));
          return { done: true, sideways: true, from, first: state.col, visible: 15, total: 45 } as T;
        }
        if (a.do === "scroll" && a.id === LIST && list === "wide") return { done: true, sideways: true, from: 0, first: 1, visible: 80, total: 200 } as T;
        if (a.do === "scroll" && a.id === LIST) throw new HostError(`NO_SCROLL: ${LIST} does not scroll sideways`);
        throw new HostError("UNEXPECTED: not played");
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const surface = sapguiSurface({}, { platform: "win32", transport: host });
  return { sent, open: () => surface.open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" }) };
}

describe("sapgui: a table control scrolls sideways", () => {
  test("right, rightmost, left, leftmost move its columns; at the edge it says so", async () => {
    const w = world();
    const d = await w.open();
    expect(await d.act({ do: "scroll", id: "tblZPOTC_ITEMS", to: "right" })).toBe(`scrolled ${TABLE} sideways: the view lists the columns on screen now`);
    expect(await d.act({ do: "scroll", id: "tblZPOTC_ITEMS", to: "rightmost" })).toBe(`scrolled ${TABLE} sideways: the view lists the columns on screen now`);
    expect(await d.act({ do: "scroll", id: "tblZPOTC_ITEMS", to: "right" })).toBe(`${TABLE} cannot move further right`);
    expect(await d.act({ do: "scroll", id: "tblZPOTC_ITEMS", to: "leftmost" })).toBe(`scrolled ${TABLE} sideways: the view lists the columns on screen now`);
    expect(await d.act({ do: "scroll", id: "tblZPOTC_ITEMS", to: "left" })).toBe(`${TABLE} cannot move further left`);
    expect(w.sent).toEqual(["right", "rightmost", "right", "leftmost", "left"].map((to) => ({ do: "scroll", id: TABLE, to })));
  });
  test("a sideways scroll is a read for the guard", async () => {
    const d = await world().open();
    expect((await d.assess({ do: "scroll", id: "tblZPOTC_ITEMS", to: "right" })).risk).toBe("read");
  });
  test("a grid is read with every column: nothing is sent; an editor does not scroll sideways", async () => {
    const w = world();
    const d = await w.open();
    expect(await d.act({ do: "scroll", id: "cntlGRID1/shell", to: "right" })).toContain("nothing to scroll sideways: the view reads every column");
    await expect(d.act({ do: "scroll", id: "cntlTEXT/shell", to: "left" })).rejects.toThrow("does not scroll sideways");
    expect(w.sent).toEqual([]);
  });
});

describe("sapgui: a list shorter than one page scrolls sideways (no vertical scrollbar to move)", () => {
  test("a wide list is moved by the host", async () => {
    const w = world("wide");
    const d = await w.open();
    expect(await d.act({ do: "scroll", id: LIST, to: "right" })).toBe(`scrolled ${LIST} sideways: the view lists the columns on screen now`);
    expect(w.sent).toEqual([{ do: "scroll", id: LIST, to: "right" }]);
  });
  test("a narrow one: the host says it does not scroll sideways", async () => {
    const d = await world("narrow").open();
    await expect(d.act({ do: "scroll", id: LIST, to: "right" })).rejects.toThrow("does not scroll sideways");
  });
  test("down still needs a vertical scrollbar", async () => {
    const w = world("wide");
    const d = await w.open();
    await expect(d.act({ do: "scroll", id: LIST, to: "next" })).rejects.toThrow("does not scroll");
    expect(w.sent).toEqual([]);
  });
});

describe("host-lib.ps1: sideways by the horizontal scrollbar, never a word cast to a number", () => {
  const lib = readFileSync(join(import.meta.dir, "../../src/sapgui/ps/host-lib.ps1"), "utf8");
  const scroll = lib.slice(lib.indexOf("elseif ($do -eq 'scroll')"), lib.indexOf("elseif ($do -eq 'grid')"));
  const target = lib.slice(lib.indexOf("function Scroll-Target"), lib.indexOf("function Op-Act"));
  test("Scroll-Target casts only a number: another word is a clear error, not .NET's 'Input string was not in a correct format'", () => {
    expect(target).not.toContain("else { $t = [int]$to }");
    expect(target).toMatch(/elseif \(\$to -match '\^\\s\*-\?\\d\+\\s\*\$'\) \{ \$t = \[int\]\$to \}/);
    expect(target).toContain('throw "BAD_SCROLL:');
  });
  test("right, left, rightmost, leftmost: HorizontalScrollbar, moved as next, prev, last, first", () => {
    expect(scroll).toContain("@{ right = 'next'; left = 'prev'; leftmost = 'first'; rightmost = 'last' }");
    expect(scroll).toContain("$bar = 'HorizontalScrollbar'; $to = $side");
    expect(scroll).toContain("$sb = T $o $bar");
    expect(scroll).toContain("$target = Scroll-Target $to $pos $page $max");
    // A table control's sideways page is its scrolling columns on screen, not the scrollbar's PageSize of 1.
    expect(scroll.indexOf("$page = [Math]::Max($page, (Columns-OnScreen $o))")).toBeLessThan(scroll.indexOf("$target = Scroll-Target $to"));
    const cols = lib.slice(lib.indexOf("function Columns-OnScreen"), lib.indexOf("function Scroll-Target"));
    expect(cols).toContain("if ([bool](T $cols[$c] 'Fixed')) { continue }");
    expect(cols).toContain("[int]$cl -ge [int]$tl -and ([int]$cl + [int]$cw) -le $right");
    // Read back on the same scrollbar after the roundtrip.
    const after = scroll.slice(scroll.indexOf("S $sb 'Position' $target"));
    expect(after.indexOf("$nsb = T $o $bar")).toBeGreaterThan(after.indexOf("$o = G $ses 'FindById' @($id)"));
  });
});
