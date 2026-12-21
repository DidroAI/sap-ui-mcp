/**
 * Long lists, dropdown entries and handles on the SAP GUI surface, against a
 * host that plays a grid, a table control and a long tree; a scroll SAP does
 * not make, a scroll sideways, and how ps/host-lib.ps1 scrolls (held to it by
 * its source). No SAP GUI and no SAP data: the screens are made up.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Control, Screen, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";
import { controlLines } from "../../src/sapgui/format.js";
import { resolveStrict } from "../../src/sapgui/resolve.js";

const GRID = "wnd[0]/usr/cntlGRID1/shellcont/shell";
const TREE = "wnd[0]/usr/cntlSPLIT/shellcont/shell/shellcont[0]/shell";
const EDITOR = "wnd[0]/usr/cntlSPLIT/shellcont/shell/shellcont[1]/shell";
const TABLE = "wnd[0]/usr/tblZPROGTC_ITEMS";
const COMBO = "wnd[0]/usr/cmbZHDR-COUNTRY";

/** A host whose grid has 120 rows and shows 20, and whose tree has 700 nodes and gives 300 at a time, as ps/host-lib.ps1 does. */
function world() {
  const state = { gridFirst: 0, tableFirst: 0 };
  const asked: { op: string; params: Record<string, unknown> }[] = [];
  const countries: [string, string][] = Array.from({ length: 40 }, (_, i) => [`C${i}`, `Country ${i}`]);
  const screen = (treeFrom: Record<string, number> = {}): Screen => {
    const first = Math.max(0, Math.min(state.gridFirst, 120 - 50));
    const from = treeFrom[TREE] ?? 0;
    return {
      transaction: "ZT05",
      program: "ZLIST",
      screen: "500",
      language: "EN",
      activeWindow: "wnd[0]",
      windows: [
        {
          id: "wnd[0]",
          title: "Synthetic list",
          controls: [
            { id: "wnd[0]/usr/cntlGRID1", type: "GuiCustomControl", name: "GRID1" },
            { id: GRID, type: "GuiShell", name: "shell", sub: "GridView", grid: { cols: ["DOC", "TYPE"], titles: ["Doc", "Type"], rowCount: 120, first, rows: Array.from({ length: 50 }, (_, i) => [String(1000 + first + i), "OR"]) } },
            { id: TREE, type: "GuiShell", name: "shell", sub: "Tree", tree: { shown: 700, headers: [], first: from, nodes: Array.from({ length: Math.min(300, 700 - from) }, (_, i) => ({ key: String(from + i), depth: 0, text: `Node ${from + i}`, items: null })) } },
            { id: EDITOR, type: "GuiShell", name: "shell", sub: "TextEdit", text: "note" },
            { id: TABLE, type: "GuiTableControl", name: "ZPROGTC_ITEMS", rowCount: 60, visibleRowCount: 2, firstRow: state.tableFirst, columns: ["Item"] },
            { id: `${TABLE}/txtZITM-POSNR[0,0]`, type: "GuiTextField", name: "ZITM-POSNR", text: String((state.tableFirst + 1) * 10), changeable: false },
            { id: `${TABLE}/txtZITM-POSNR[0,1]`, type: "GuiTextField", name: "ZITM-POSNR", text: String((state.tableFirst + 2) * 10), changeable: false },
            { id: COMBO, type: "GuiComboBox", name: "ZHDR-COUNTRY", label: "Country", key: "C1", text: "Country 1", changeable: true, entries: countries },
            { id: "wnd[0]/tbar[0]/btn[3]", type: "GuiButton", name: "btn[3]", text: "", tip: "Back   (F3)", changeable: true },
          ],
        },
      ],
    };
  };
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      asked.push({ op, params });
      if (op === "screen") return screen((params.treeFrom as Record<string, number> | undefined) ?? {}) as T;
      if (op === "describe") return { found: false } as T;
      if (op === "act") {
        const a = params.action as { do: string; id: string; to?: number | string; row?: number };
        if (a.do === "scroll" && a.id === GRID) {
          const from = state.gridFirst;
          const to = typeof a.to === "number" ? a.to : a.to === "next" ? from + 20 : a.to === "prev" ? from - 20 : a.to === "last" ? 100 : 0;
          state.gridFirst = Math.max(0, Math.min(to, 100));
          return { done: true, from, first: state.gridFirst, visible: 20, total: 120 } as T;
        }
        if (a.do === "scroll" && a.id === TABLE) {
          const from = state.tableFirst;
          state.tableFirst = Math.max(0, Math.min(Number(a.to), 58));
          return { done: true, from, first: state.tableFirst, visible: 2, total: 60 } as T;
        }
        if (a.do === "scroll") throw new HostError(`NO_SCROLL: ${a.id} does not scroll`);
        if (a.do === "grid" && (a.row ?? 0) >= 120) throw new HostError(`NOT_FOUND: row ${a.row}: the grid has 120 rows (0 to 119)`);
        return { done: true } as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const surface = sapguiSurface({}, { platform: "win32", transport: host });
  const open = () => surface.open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
  const acts = () => asked.filter((x) => x.op === "act").map((x) => x.params.action);
  return { asked, acts, open, screen };
}

describe("sapgui: scrolling", () => {
  test("a grid scrolls to a row, and the view then holds the rows from there", async () => {
    const w = world();
    const d = await w.open();
    expect(await d.act({ do: "scroll", id: "cntlGRID1/shell", to: 60 })).toBe(`moved ${GRID} to rows 60 to 79 of 120`);
    expect(w.acts()).toEqual([{ do: "scroll", id: GRID, to: 60 }]);
    const view = await d.look({ compact: true });
    expect(view).toContain("  row 60: 1060 | OR");
    // The rows the reader did not read: the exact calls that read them (SAP-58).
    expect(view).toContain('  ... 70 more rows (shown: 60 to 109): sap_look {"id":"cntlGRID1/shell","rows":"0-59"} or sap_look {"id":"cntlGRID1/shell","rows":"110-119"} reads them');
    expect(await d.act({ do: "scroll", id: "cntlGRID1/shell", to: "last" })).toBe(`moved ${GRID} to rows 100 to 119 of 120 (the end)`);
    expect(await d.act({ do: "scroll", id: "cntlGRID1/shell", to: "last" })).toBe(`${GRID} is already there: rows 100 to 119 of 120 (the end)`);
  });
  test("scrolling is a read for the guard", async () => {
    const d = await world().open();
    expect((await d.assess({ do: "scroll", id: "cntlGRID1/shell", to: "next" })).risk).toBe("read");
  });
  test("a table control scrolls by its scrollbar; the view says which row its row 0 is", async () => {
    const w = world();
    const d = await w.open();
    expect(await d.act({ do: "scroll", id: "tblZPROGTC_ITEMS", to: 30 })).toBe(`moved ${TABLE} to rows 30 to 31 of 60`);
    const view = await d.look({ compact: true });
    expect(view).toContain('tblZPROGTC_ITEMS  table  rows 60 (visible 2, first 30)  (rows numbered in the whole table: "row" in actions takes these numbers; a cell id counts rows on the screen: txtZITM-POSNR[0,0] is row 30)');
    expect(view).toContain("  row 30: Item=310");
    expect(view).toContain("  columns: 0 Item=txtZITM-POSNR (read-only)");
    expect(view).not.toContain("  row 0: Item=310");
  });
  test("a tree longer than one read is paged, until an action moves on", async () => {
    const w = world();
    const d = await w.open();
    expect(await d.look({ compact: true })).toContain("shellcont[0]/shell  tree  700 nodes shown (300 listed, first 0; scroll for the others)");
    expect(await d.act({ do: "scroll", id: "shellcont[0]/shell", to: "next" })).toBe(`scrolled ${TREE}: nodes 300 to 599 of 700`);
    // Paging a tree is the server's own bookkeeping: nothing is sent to SAP GUI but the next read.
    expect(w.acts()).toEqual([]);
    const view = await d.look({ compact: true });
    expect(view).toContain("tree  700 nodes shown (300 listed, first 300; scroll for the others)");
    expect(view).toContain("  Node 300  {node 300}");
    expect(w.asked.at(-1)).toEqual({ op: "screen", params: { session: "/app/con[0]/ses[0]", treeFrom: { [TREE]: 300 } } });
    await d.act({ do: "key", key: 0 });
    expect(await d.look({ compact: true })).toContain("first 0; scroll for the others");
  });
  test("a control that does not scroll says so", async () => {
    const d = await world().open();
    expect(d.act({ do: "scroll", id: "cmbZHDR-COUNTRY", to: "next" })).rejects.toThrow('does not scroll: "scroll" works on a grid, a table control, a tree, a list or an ABAP editor');
    expect(d.act({ do: "scroll", to: "next" })).rejects.toThrow('scroll needs "id": one of');
  });
  test("a grid row the grid does not have is an error with the grid's size", async () => {
    const d = await world().open();
    expect(d.act({ do: "grid", id: "cntlGRID1/shell", row: 500, col: "DOC" })).rejects.toThrow("row 500: the grid has 120 rows (0 to 119)");
  });
});

describe("sapgui: a range of rows", () => {
  test("rows of a grid are read by scrolling, page by page", async () => {
    const w = world();
    const d = await w.open();
    const out = (await d.look({ compact: true, id: "cntlGRID1/shell", rows: { from: 40, to: 99 } })).split("\n");
    expect(out[2]).toBe("cntlGRID1/shell  grid  120 rows; columns: DOC=Doc | TYPE=Type");
    expect(out[3]).toBe("  row 40: 1040 | OR");
    expect(out[62]).toBe("  row 99: 1099 | OR");
    expect(out[63]).toBe("  (rows 40 to 99 of 120; the control is now scrolled there.)");
    expect(w.acts()).toEqual([
      { do: "scroll", id: GRID, to: 40 },
      { do: "scroll", id: GRID, to: 90 },
    ]);
  });
  test("rows of a table control are numbered in the whole table; the table goes back to where it was", async () => {
    const w = world();
    const d = await w.open();
    const out = (await d.look({ compact: true, id: "tblZPROGTC_ITEMS", rows: { from: 10, to: 13 } })).split("\n");
    // One number per row, the one "row" in actions takes.
    expect(out.slice(3, 8)).toEqual(["  columns: 0 Item=txtZITM-POSNR (read-only)", "  row 10: Item=110", "  row 11: Item=120", "  row 12: Item=130", "  row 13: Item=140"]);
    // A read changes nothing on the screen: what "row N" names stays.
    expect(w.acts().at(-1)).toEqual({ do: "scroll", id: TABLE, to: 0 });
    expect(out.at(-1)).toContain("the table is scrolled back to row 0, as it was.");
  });
  test("one control alone: its lines, and nothing else of the screen", async () => {
    const d = await world().open();
    const out = (await d.look({ compact: true, id: "shellcont[1]/shell" })).split("\n");
    // Under the handle the screen's view gives it.
    expect(out).toEqual(["TRANSACTION ZT05  PROGRAM ZLIST  SCREEN 500", 'WINDOW wnd[0]  "Synthetic list"', 'cntlSPLIT/shellcont[1]/shell  text-editor  "note"']);
    expect(d.look({ compact: true, id: "cntlNONE/shell" })).rejects.toThrow('No control "cntlNONE/shell" on this screen');
  });
});

describe("sapgui: dropdown entries on request", () => {
  test("the view gives the current entry and the count", async () => {
    const d = await world().open();
    expect(await d.look({ compact: true })).toContain('cmbZHDR-COUNTRY  dropdown  Country = "C1" Country 1  (edit)  (40 options)');
    // The full view lists the first thirty and says there are more.
    expect((await d.look({ compact: false })).split("\n").find((l) => l.includes("cmbZHDR-COUNTRY"))).toMatch(/ {2}40 options: C0:Country 0, .*C29:Country 29, \.\.\.$/);
  });
  test("combo without a key lists every entry, changes nothing, and is a read", async () => {
    const w = world();
    const d = await w.open();
    expect((await d.assess({ do: "combo", id: "cmbZHDR-COUNTRY" })).risk).toBe("read");
    const note = await d.act({ do: "combo", id: "cmbZHDR-COUNTRY" });
    expect(note).toStartWith(`${COMBO} has 40 entries: C0:Country 0, C1:Country 1, `);
    expect(note).toEndWith("C39:Country 39");
    expect(w.acts()).toEqual([]);
    expect((await d.assess({ do: "combo", id: "cmbZHDR-COUNTRY", key: "C2" })).risk).toBe("navigate");
  });
  test("sap_look with the dropdown's id gives every entry", async () => {
    const d = await world().open();
    const out = await d.look({ compact: true, id: "cmbZHDR-COUNTRY" });
    expect(out.split("\n")[2]).toMatch(/^cmbZHDR-COUNTRY {2}dropdown {2}Country = "C1" Country 1 {2}\(edit\) {2}40 options: C0:Country 0, .*C39:Country 39$/);
  });
});

describe("sapgui: handles", () => {
  test("the compact view names each shell by a short handle, and every action resolves it", async () => {
    const w = world();
    const d = await w.open();
    const view = await d.look({ compact: true });
    expect(view).toContain("cntlGRID1/shell  grid  120 rows");
    expect(view).toContain("cntlSPLIT/shellcont[0]/shell  tree  700 nodes shown");
    expect(view).toContain('cntlSPLIT/shellcont[1]/shell  text-editor  "note"');
    await d.act({ do: "tree", id: "cntlSPLIT/shellcont[0]/shell", node: "7", how: "select" });
    await d.act({ do: "set", id: "cntlSPLIT/shellcont[1]/shell", value: "new" });
    await d.act({ do: "grid", id: "cntlGRID1/shell", row: 3, col: "DOC", how: "select" });
    expect(w.acts()).toEqual([
      { do: "tree", id: TREE, node: "7", how: "select" },
      { do: "set", id: EDITOR, value: "new" },
      { do: "grid", id: GRID, row: 3, col: "DOC", how: "select" },
    ]);
  });
  test('"shell" alone names three controls here: refused with the list, nothing is sent', async () => {
    const w = world();
    const d = await w.open();
    expect(d.act({ do: "tree", id: "shell", node: "7" })).rejects.toThrow('"shell" names 3 controls on this screen: cntlGRID1/shell, cntlSPLIT/shellcont[0]/shell, cntlSPLIT/shellcont[1]/shell. Use one of these ids.');
    expect(d.assess({ do: "tree", id: "shell", node: "7" })).rejects.toThrow("names 3 controls");
    expect(w.acts()).toEqual([]);
  });
  test("a field and its label share a name: the field is meant, as before", () => {
    const controls: Control[] = [
      { id: "wnd[0]/usr/lblZHDR-TYPE", type: "GuiLabel", name: "ZHDR-TYPE", text: "Order Type" },
      { id: "wnd[0]/usr/ctxtZHDR-TYPE", type: "GuiCTextField", name: "ZHDR-TYPE", text: "", changeable: true },
    ];
    const screen: Screen = { transaction: "Z", program: "Z", screen: "1", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Z", controls }] };
    expect(resolveStrict(screen, "ZHDR-TYPE")).toEqual({ control: controls[1] as Control });
    expect(resolveStrict(screen, "ctxtZNONE")).toEqual({ none: true });
  });
});

describe("sapgui full view: what scrolling adds", () => {
  test("a classic list that scrolls gets a line of its own, before its cells", () => {
    expect(controlLines({ id: "wnd[0]/usr", type: "GuiUserArea", name: "usr", scroll: { position: 34, maximum: 167, pageSize: 34 } })).toEqual(["wnd[0]/usr  list  201 rows (visible 34, first 34; scroll for the others, or read them in one call: sap_look with this id and \"rows\")"]);
    expect(controlLines({ id: "wnd[0]/usr", type: "GuiUserArea", name: "usr" })).toEqual([]);
  });
  test("a table control says where it is scrolled to, only when it is", () => {
    const t: Control = { id: "wnd[0]/usr/tblT", type: "GuiTableControl", name: "T", rowCount: 60, visibleRowCount: 13, columns: ["A"] };
    expect(controlLines(t)).toEqual(["wnd[0]/usr/tblT  table  rows 60 (visible 13); columns: A"]);
    expect(controlLines({ ...t, firstRow: 26 })).toEqual(["wnd[0]/usr/tblT  table  rows 60 (visible 13, first 26); columns: A"]);
  });
});

// SAP GUI: a scroll SAP does not make (an error in the status bar holds the
// screen) is said so, never "already there" (bench MD-01, 2026-12-06: the
// Web GUI said "already there: rows 6 to 11" for "to 0"). Both surfaces
// answer with core/reads.ts scrollAnswer. A host that plays a table control
// of 13 rows, 6 shown, at row 6; no SAP GUI and no SAP data.
describe("sapgui: a scroll SAP does not make", () => {
  const TABLE = "wnd[0]/usr/tblZTAXES";

  function world(held: boolean) {
    const state = { first: 6 };
    const screen = (): Screen => ({
      transaction: "XD01",
      program: "SAPMF02D",
      screen: "7000",
      language: "EN",
      activeWindow: "wnd[0]",
      windows: [
        {
          id: "wnd[0]",
          title: "Synthetic customer",
          controls: [
            { id: TABLE, type: "GuiTableControl", name: "ZTAXES", rowCount: 13, visibleRowCount: 6, firstRow: state.first, columns: ["Country"] },
            ...Array.from({ length: 6 }, (_, i) => ({ id: `${TABLE}/ctxtZKNVI-ALAND[0,${i}]`, type: "GuiCTextField", name: "ZKNVI-ALAND", text: `C${state.first + i}`, changeable: false })),
            ...(held ? [{ id: "wnd[0]/sbar", type: "GuiStatusbar", name: "sbar", text: "Check tax classification", messageType: "E" }] : []),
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
          if (a.do === "scroll" && a.id === TABLE) {
            const from = state.first;
            const to = typeof a.to === "number" ? a.to : a.to === "next" ? from + 6 : a.to === "prev" ? from - 6 : a.to === "last" ? 7 : 0;
            if (!held) state.first = Math.max(0, Math.min(to, 7));
            return { done: true, from, first: state.first, visible: 6, total: 13 } as T;
          }
          return { done: true } as T;
        }
        throw new HostError(`UNKNOWN_OP: ${op}`);
      },
      close() {},
    };
    const surface = sapguiSurface({}, { platform: "win32", transport: host });
    return surface.open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
  }

  for (const to of [0, "first", "prev"] as const)
    test(`to ${to} under an error: "did not move", with the error`, async () => {
      const d = await world(true);
      const answer = await d.act({ do: "scroll", id: "tblZTAXES", to });
      expect(answer).not.toContain("already there");
      expect(answer).toBe(`${TABLE} did not move: it still shows rows 6 to 11 of 13, not row 0. SAP holds the screen while the status bar shows the error "Check tax classification": correct the field it is about, then Enter; then scroll`);
    });

  test("a scroll that moves says where to, and the end", async () => {
    const d = await world(false);
    expect(await d.act({ do: "scroll", id: "tblZTAXES", to: "first" })).toBe(`moved ${TABLE} to rows 0 to 5 of 13`);
    expect(await d.act({ do: "scroll", id: "tblZTAXES", to: "last" })).toBe(`moved ${TABLE} to rows 7 to 12 of 13 (the end)`);
    // Past the end is the end, not a refusal.
    expect(await d.act({ do: "scroll", id: "tblZTAXES", to: "next" })).toBe(`${TABLE} is already there: rows 7 to 12 of 13 (the end)`);
    expect(await d.act({ do: "scroll", id: "tblZTAXES", to: 7 })).toBe(`${TABLE} is already there: rows 7 to 12 of 13 (the end)`);
  });
});

/**
 * The fake above returns where the table is after the roundtrip. The real host
 * (ps/host-lib.ps1, Windows only) must do the same: after it sets the position,
 * it waits, finds the control again and reads the position back. A host that
 * answered the row it asked for would say "moved" for a table SAP held.
 */
describe("host-lib.ps1: a scroll reads back where SAP put the control", () => {
  const lib = readFileSync(join(import.meta.dir, "../../src/sapgui/ps/host-lib.ps1"), "utf8");
  const scroll = lib.slice(lib.indexOf("elseif ($do -eq 'scroll')"), lib.indexOf("elseif ($do -eq 'grid')"));
  const grid = scroll.slice(scroll.indexOf("S $o 'FirstVisibleRow' $target"), scroll.indexOf("$res.from", scroll.indexOf("S $o 'FirstVisibleRow' $target")));
  const table = scroll.slice(scroll.indexOf("S $sb 'Position' $target"), scroll.lastIndexOf("$res.from"));

  for (const [name, part, read] of [
    ["a grid", grid, "$nf = T $o 'FirstVisibleRow'"],
    ["a table control", table, "$first = [int](T $nsb 'Position')"],
  ] as const)
    test(`${name}: Wait-Ready, FindById, then the position read again`, () => {
      expect(part.length).toBeGreaterThan(0);
      const wait = part.indexOf("Wait-Ready $ses");
      const find = part.indexOf("$o = G $ses 'FindById' @($id)");
      const again = part.indexOf(read);
      expect(wait).toBeGreaterThan(0);
      expect(find).toBeGreaterThan(wait);
      expect(again).toBeGreaterThan(find);
      expect(scroll).not.toContain("$res.first = $target");
    });
});

// SAP GUI: a table control scrolls sideways (gate 2026-12-07 P2: "right" failed with "SAP GUI refused: Input string
// was not in a correct format", the host cast the word to a row number; ME21N's off-screen columns could not be
// reached). A host that plays a table control of 45 columns, 15 on screen; no SAP GUI and no SAP data. The real
// host (ps/host-lib.ps1, Windows only) is held to the same by its source.
describe("sapgui: scrolling sideways", () => {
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

// SAP GUI fills an ALV grid's rows as they come into view: a row the grid has
// never shown can read as a stand-in, the row's number in every cell from the
// third on (SAP-98: ECC VA05, row 68 of 71 read "0000000069"; WE02 the same).
// The host (ps/host-lib.ps1, Windows only) reads rows out of view by bringing
// them into view a page at a time, then puts the grid back. The fake SAP GUI
// plays such a row (fake-sapgui.wsc, `unshown`), a grid that does not move
// (`held`) and one whose scroll opens a popup (`opens`); e2e.mjs checks the
// reads through the shipped host on Windows. Here the source is held to it.
const lib = readFileSync(join(import.meta.dir, "../../src/sapgui/ps/host-lib.ps1"), "utf8");
const fn = (name: string) => {
  const at = lib.indexOf(`function ${name}(`);
  return at < 0 ? "" : lib.slice(at, lib.indexOf("\nfunction ", at + 1));
};

describe("host-lib.ps1: a grid's rows out of view are read in view", () => {
  const rows = fn("Grid-Rows");
  const shell = fn("Shell-Facts");
  const grid = shell.slice(shell.indexOf("if ($sub -eq 'GridView')"), shell.indexOf("elseif ($sub -eq 'Tree')"));

  test("the grid read goes through Grid-Rows, not cell by cell from the first row shown", () => {
    expect(grid).toContain("Grid-Rows $o $first $end $cols $rows");
    expect(grid).not.toContain("GetCellValue");
  });

  test("a row out of view: FirstVisibleRow, Wait-Ready, FindById, the position read back, then its cells", () => {
    expect(rows.length).toBeGreaterThan(0);
    const set = rows.indexOf("S $o 'FirstVisibleRow' $r");
    const wait = rows.indexOf("Wait-Ready $script:ses", set);
    const find = rows.indexOf("$o = G $script:ses 'FindById' @($id)", wait);
    const back = rows.indexOf("$nf = T $o 'FirstVisibleRow'", find);
    const cell = rows.indexOf("G $o 'GetCellValue' @($r, $c)", back);
    expect([set, wait, find, back, cell].every((i) => i > 0)).toBe(true);
    expect(set < wait && wait < find && find < back && back < cell).toBe(true);
  });

  test("the grid goes back to the row it showed, also when the wait after a scroll fails", () => {
    expect(rows).toContain("S $o 'FirstVisibleRow' $back");
    expect(rows.indexOf("S $o 'FirstVisibleRow' $back")).toBeGreaterThan(rows.indexOf("GetCellValue"));
    // $moved is set as soon as the scroll is sent, before Wait-Ready (BUSY) or FindById can throw.
    const set = rows.indexOf("S $o 'FirstVisibleRow' $r");
    expect(rows.indexOf("$moved = $true", set)).toBeGreaterThan(set);
    expect(rows.indexOf("$moved = $true", set)).toBeLessThan(rows.indexOf("Wait-Ready", set));
  });

  test("a scroll that opens a popup stops the read's scrolls, and the screen read reads the windows again", () => {
    // Only a grid in the active window is scrolled; once another window is active, no more scrolls and no restore.
    expect(rows).toContain("-not $id.StartsWith($aw0 + '/')");
    expect(rows).toContain("if ((Window-Now) -ne $aw0) {");
    expect(rows).toContain("if ($moved -and (Window-Now) -eq $aw0) {");
    const screen = fn("Op-Screen");
    expect(screen).toContain("if ((Window-Now) -ne [string]$res.activeWindow) { Read-Windows $ses $res }");
  });

  test("the fake plays a held grid and a grid whose scroll opens a popup; e2e checks both", () => {
    const fake = readFileSync(join(import.meta.dir, "fake-sapgui.wsc"), "utf8");
    expect(fake).toContain("o.held && o.FirstVisibleRow != 0");
    expect(fake).toContain("o.opens && o.FirstVisibleRow != 0");
    const e2e = readFileSync(join(import.meta.dir, "e2e.mjs"), "utf8");
    expect(e2e).toContain('fake: held 1x:');
    expect(e2e).toContain('sc.activeWindow === "wnd[1]"');
  });

  test("the fake plays the stand-in row, and e2e checks the first read through the shipped host", () => {
    const fake = readFileSync(join(import.meta.dir, "fake-sapgui.wsc"), "utf8");
    expect(fake).toContain("g.unshown");
    const world = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/world.json"), "utf8"));
    expect(JSON.stringify(world)).toContain('"unshown":[48]');
    const e2e = readFileSync(join(import.meta.dir, "e2e.mjs"), "utf8");
    expect(e2e).toContain("row 48: 4748 | 01.02.2005 | 4900.00");
  });
});
