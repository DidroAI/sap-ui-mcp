/**
 * SAP-143: a classic list has one row numbering in SAP GUI's view and in a read of "rows". Before, the view numbered
 * screen rows (ME2L's first purchase order at row 5) and "rows" numbered lines below the title rows (the same order at
 * row 0). The 0.7.4 and 0.7.5 release checks lost P2P-05 (SAP GUI scripting, S/4): the view ended at row 20, the
 * agent asked for "rows":"20-46" and never saw lines 16 to 19 (PO 4500001184). Now "rows" numbers each row as the
 * screen does with the list at its top, the number "row" in actions and cell ids take too. Synthetic screens laid out
 * as the run's (test/fixtures/lists.ts): no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { compact } from "../../src/core/compact.js";
import { asJudged, decide, policyFromEnv } from "../../src/core/guard.js";
import { scrollAddition } from "../../src/core/reads.js";
import { readRows } from "../../src/core/rows.js";
import { listHint } from "../../src/core/views.js";
import type { Action } from "../../src/core/types.js";
import type { Control, Screen, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";
import { listSource, listView, ME2L } from "../fixtures/lists.js";

const AREA = "wnd[0]/usr";
const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", ...extra });

/** The cells of a fixture line ("a {1} | b {12}") at screen row r. */
const cells = (text: string, r: number): Control[] =>
  text
    ? text.split(" | ").map((cell) => {
        const m = /^(.*) \{(\d+)\}$/.exec(cell);
        return ctl(`${AREA}/lbl[${m?.[2] ?? 1},${r}]`, "GuiLabel", m?.[1] ?? cell);
      })
    : [];

/** ME2L as SAP GUI scripting reads it, scrolled to line `first`; F2 posts (a double-click on a line is F2). */
function me2l(first: number): Screen {
  const controls: Control[] = [
    ctl("wnd[0]", "GuiMainWindow", ME2L.title),
    ctl("wnd[0]/tbar[0]/okcd", "GuiOkCodeField"),
    ctl("wnd[0]/tbar[0]/btn[3]", "GuiButton", "", { tip: "Back   (F3)" }),
    ctl("wnd[0]/tbar[1]/btn[2]", "GuiButton", "Post", { tip: "Post   (F2)" }),
    ctl(AREA, "GuiUserArea", "", { scroll: { position: first, maximum: ME2L.lines.length - ME2L.shown, pageSize: ME2L.shown } }),
  ];
  for (const [r, t] of ME2L.titles(first)) controls.push(...cells(t, r));
  for (let i = 0; i < ME2L.shown; i++) controls.push(...cells(ME2L.lines[first + i] ?? "", ME2L.titleRows + i));
  return { transaction: "ME2L", program: "SAPMSSY0", screen: "0120", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: ME2L.title, controls }] };
}

/** The SAP GUI surface on ME2L: the host scrolls the list, and records what is sent. */
async function surface() {
  let pos = 0;
  const acts: { do: string; id?: string; to?: unknown }[] = [];
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "screen") return me2l(pos) as T;
      if (op === "describe") return { found: false } as T;
      if (op === "act") {
        const a = params.action as { do: string; id?: string; to?: unknown };
        const from = pos;
        if (a.do === "scroll" && typeof a.to === "number") pos = Math.max(0, Math.min(ME2L.lines.length - ME2L.shown, a.to));
        else acts.push(a);
        // As the host answers: SAP's scrollbar, which counts the lines below the title rows.
        return { done: true, from, first: pos, visible: ME2L.shown, total: ME2L.lines.length } as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
  return { d, acts, at: () => pos };
}

const rowOf = (out: string, n: number) => out.split("\n").find((l) => l.startsWith(`  row ${n}: `));
const LAST_SHOWN = "Still to be invoiced {6} | 910 {27} | PC {45} | 2,730.00 {48} | USD {65} | 100.00 {70} | % {78}";

describe("SAP-143: one row numbering for a classic list in SAP GUI's view and in \"rows\"", () => {
  test("P2P-05: the view ends at row 20; a read of 20-46 starts at that same line and has PO 4500001184 after it", async () => {
    const { d } = await surface();
    const view = await d.look({ compact: true });
    expect(rowOf(view, 20)).toContain("2,730.00");
    const read = await d.look({ id: "usr", rows: { from: 20, to: 46 }, compact: true });
    expect(rowOf(read, 20)).toBe(`  row 20: ${LAST_SHOWN}`);
    expect(rowOf(read, 21)).toStartWith("  row 21: 4500001184 {1}");
    // Nothing between the view and the read: no row is skipped.
    expect(read).not.toContain("The screen showed rows up to");
    // The rows past the range are said, with the call that reads them (PO 4500001762 ends at row 50).
    expect(read.split("\n").at(-1)).toEndWith('Rows 47 to 51 are not in this read ("rows":"47-51" reads them).)');
  });

  test("the view gives the call that reads every row, and that read has every PO and the open quantity", async () => {
    const { d, at } = await surface();
    const view = await d.look({ compact: true });
    const head = view.split("\n").find((l) => l.startsWith("usr  list  ")) ?? "";
    // The call reads a page past the guessed end: a blank bottom row cannot make it end short (a read stops at the end).
    expect(head).toStartWith('usr  list  47 lines below its title rows (visible 16; all rows in one read: sap_look {"id":"usr","rows":"0-66"})');
    expect(head).toContain('rows numbered as the screen shows them with the list at its top: "rows", "row" in actions and cell ids take these numbers');
    const read = await d.look({ id: "usr", rows: { from: 0, to: 66 }, compact: true });
    const rows = read.split("\n").filter((l) => l.startsWith("  row "));
    expect(rows.map((l) => /: (45\d{8}) \{1\}/.exec(l)?.[1]).filter(Boolean)).toEqual(["4500000028", "4500000613", "4500000614", "4500001184", "4500001264", "4500001265", "4500001385", "4500001456", "4500001762"]);
    // The rows the view showed keep their numbers in the read.
    const plain = (l: string | undefined) => l?.replace(/ \{\d+\}/g, "");
    for (const n of [5, 11, 16, 20]) expect(plain(rowOf(read, n))).toBe(plain(rowOf(view, n)));
    const open = rows.filter((l) => l.includes("Still to be delivered") && l.includes("PC {45}")).reduce((n, l) => n + Number((/\| ([\d,]+) \{27\}/.exec(l)?.[1] ?? "0").replace(/,/g, "")), 0);
    expect(open).toBe(3090);
    expect(read.split("\n").at(-1)).toStartWith("  (rows 1 to 50 of 52; the list is scrolled back to its top, as it was. Rows are numbered as the screen shows them with the list at its top (rows 0 to 4 are its title rows)");
    expect(read.split("\n").at(-1)).toContain("Row 50 is the list's last line with anything in it (SAP counts 47 lines below its 5 title rows, blank ones included).");
    expect(at()).toBe(0);
  });

  test("a read that ends short of the list says which rows are left and the call that reads them", async () => {
    const out = await readRows(listSource(ME2L), "usr", 0, 30);
    expect(out.split("\n").at(-1)).toEndWith('Rows 31 to 51 are not in this read ("rows":"31-51" reads them).)');
  });

  test("scrolled down, the view says that its rows are screen rows and how \"rows\" numbers them", () => {
    const lines = compact(listView(ME2L, 20)).split("\n");
    const head = lines.find((l) => l.startsWith("usr  list  ")) ?? "";
    expect(head).toContain("47 lines below its title rows (visible 16, first 20;");
    expect(head).toContain('rows here are screen rows, as cell ids count them: usr/lbl[col,row]');
    expect(head).toContain('The list is scrolled 20 lines down: "rows" numbers its rows as with the list at its top, where a row here below the title rows is 20 more');
    // Said once per screen, then short (core/views.ts).
    expect(listHint(head)?.parts[0]).toBe("screen rows");
    expect(listHint(compact(listView(ME2L, 0)).split("\n").find((l) => l.startsWith("usr  list  ")) ?? "")?.parts[0]).toBe("rows numbered as the screen shows them with the list at its top");
  });

  test("the guard both ways on a row number from the read: select puts the cursor on that line; a double-click (F2 Post) is refused with writes off", async () => {
    const off = policyFromEnv({ SAP_WRITE: "off" });
    const { d, acts } = await surface();
    const read = await d.look({ id: "usr", rows: { from: 18, to: 20 }, compact: true });
    expect(rowOf(read, 20)).toBe(`  row 20: ${LAST_SHOWN}`);
    const select = normalizeAction({ do: "select", id: "usr", row: 20 } as Action);
    const judged = await d.assess(select);
    expect(decide(off, select, judged, false, false, "window").run).toBe(true);
    const answer = await d.act(asJudged(select, judged));
    expect(acts).toEqual([{ do: "focus", id: "wnd[0]/usr/lbl[6,20]" }]);
    expect(answer).toContain('row 20 of the list: "Still to be invoiced"');
    acts.length = 0;
    const dbl = normalizeAction({ do: "dblclick", id: "usr", row: 20 } as Action);
    const risky = await d.assess(dbl);
    expect(decide(off, dbl, risky, false, false, "window").run).toBe(false);
    expect(acts).toEqual([]);
  });
  test('scroll "to" takes the numbers "rows" gives: to 21 brings PO 4500001184 (row 21 of the read) to the top of the list', async () => {
    const { d, acts, at } = await surface();
    const read = await d.look({ id: "usr", rows: { from: 0, to: 66 }, compact: true });
    expect(rowOf(read, 21)).toStartWith("  row 21: 4500001184 {1}");
    const to = normalizeAction({ do: "scroll", id: "usr", to: 21 } as Action);
    const judged = await d.assess(to);
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), to, judged, false, false, "window").run).toBe(true);
    const answer = await d.act(asJudged(to, judged));
    expect(answer).toBe("moved wnd[0]/usr to rows 21 to 36 of 52");
    // Line 16 is the first line on the screen: the first row below the title rows is that PO.
    expect(at()).toBe(16);
    expect(rowOf(await d.look({ compact: true }), 5)).toStartWith("  row 5: 4500001184");
    // Only scrolls were sent.
    expect(acts).toEqual([]);
  });

  test("scroll's answer and its read hint name rows as \"rows\" numbers them: at the top, rows 0 to 20 are on the screen", async () => {
    const { d } = await surface();
    const first = await d.act(asJudged(normalizeAction({ do: "scroll", id: "usr", to: "first" } as Action), await d.assess(normalizeAction({ do: "scroll", id: "usr", to: "first" } as Action))));
    expect(first).toBe("wnd[0]/usr is already there: rows 0 to 20 of 52");
    const view = await d.look({ compact: true });
    expect(scrollAddition(first, view, "")).toBe('nothing moved; not on screen: rows 21 to 51 (sap_look {"id":"wnd[0]/usr","rows":"21-51"})');
    const next = normalizeAction({ do: "scroll", id: "usr", to: "next" } as Action);
    const moved = await d.act(asJudged(next, await d.assess(next)));
    expect(moved).toBe("moved wnd[0]/usr to rows 21 to 36 of 52");
    // The view numbers screen rows once scrolled: its rows are not listed under the answer's numbers.
    expect(scrollAddition(moved, await d.look({ compact: true }), "")).toBe("");
    const last = normalizeAction({ do: "scroll", id: "usr", to: "last" } as Action);
    expect(await d.act(asJudged(last, await d.assess(last)))).toBe("moved wnd[0]/usr to rows 36 to 51 of 52 (the end)");
  });

  test("a blank screen row at the bottom: the call the view gives still reads to the list's end in one read", async () => {
    // A blank line placed at screen row 20 with the list at its top: the title rows guessed from the screen are 4, not 5.
    const f = { ...ME2L, lines: [...ME2L.lines.slice(0, 15), "", ...ME2L.lines.slice(15)] };
    const head = compact(listView(f, 0)).split("\n").find((l) => l.startsWith("usr  list  ")) ?? "";
    const range = /"rows":"0-(\d+)"/.exec(head)?.[1];
    expect(range).toBeDefined();
    const out = await readRows(listSource(f), "usr", 0, Number(range));
    expect(out).not.toContain("not in this read");
    expect(out).toContain("4500001762 {1}");
    expect(out.split("\n").at(-1)).toContain("Row 51 is the list's last line with anything in it");
  });

  test("a list that did not move is not said to be scrolled there", async () => {
    const v = listView(ME2L, 0);
    const out = await readRows({ scrollTo: async () => {}, block: async () => ({ block: v, screen: v }) }, "usr", 0, 66);
    expect(out).not.toContain("scrolled there");
    expect(out).not.toContain("scrolled back");
  });
});
