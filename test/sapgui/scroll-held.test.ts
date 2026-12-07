/**
 * SAP GUI: a scroll SAP does not make (an error in the status bar holds the
 * screen) is said so, never "already there" (bench MD-01, 2026-12-06: the
 * Web GUI said "already there: rows 6 to 11" for "to 0"). Both surfaces
 * answer with core/reads.ts scrollAnswer. A host that plays a table control
 * of 13 rows, 6 shown, at row 6; no SAP GUI and no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Screen, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";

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

describe("sapgui: a scroll SAP does not make", () => {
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
