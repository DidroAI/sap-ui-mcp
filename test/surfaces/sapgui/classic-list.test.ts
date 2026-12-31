/**
 * A classic list (ABAP list) on SAP GUI scripting: its lines by row, one row numbering in the view and in a read of
 * "rows", and a selection screen that is no list.
 *
 * A classic list by its rows (field test 2026-12-12, F4: ME13, ME2N, SE16N, SE38, SE91, SM13, ST22,
 * VA43, MB51, FS10N). "grid usr row 27" and "dblclick usr row 3 col 1" reached SAP GUI as grid calls on the user
 * area (DISP_E_UNKNOWNNAME); "click lbl[1,27]" said to use "select", and "select" was refused too. Now a list's
 * line is named as on Web GUI: the list, "row" as the view shows it, "col" the number in braces. A double-click
 * stays F2 (a commit where F2 writes); a select or click puts the cursor on the line (a read). The guard judges
 * the action on the cell, and that is the action sent. Synthetic screens: no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { compact } from "../../../src/view/compact.js";
import { asJudged, decide, policyFromEnv } from "../../../src/guard/guard.js";
import { scrollAddition } from "../../../src/core/reads.js";
import { readRows } from "../../../src/view/rows.js";
import { type Action, ActionError } from "../../../src/core/types.js";
import { listHint } from "../../../src/view/views.js";
import type { Control, Screen, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { fullView } from "../../../src/surfaces/sapgui/format.js";
import { HostError } from "../../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";
import { listSource, listView, ME2L } from "../../fixtures/lists.js";
import { on, one } from "../../helpers/sapgui-one-screen.js";

const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1), text, tip: "", ...extra });

/** A row of list cells at screen row r: [column, text] pairs. */
const line = (area: string, r: number, cells: [number, string][]): Control[] => cells.map(([c, t]) => ctl(`${area}/lbl[${c},${r}]`, "GuiLabel", t));

/** A value help's hit list in a popup over a display screen: a title row, then lines at screen rows 3 to 6. */
function hitList(): Screen {
  const area = "wnd[1]/usr";
  return {
    transaction: "ZINFO",
    program: "ZINFO01",
    screen: "0100",
    language: "EN",
    activeWindow: "wnd[1]",
    windows: [
      {
        id: "wnd[0]",
        title: "Display Record: Initial Screen",
        controls: [ctl("wnd[0]", "GuiMainWindow", "Display Record: Initial Screen"), ctl("wnd[0]/usr", "GuiUserArea"), ctl("wnd[0]/usr/ctxtZREC-NR", "GuiCTextField", "", { changeable: true })],
      },
      {
        id: "wnd[1]",
        title: "Record (4 Entries)",
        controls: [
          ctl("wnd[1]", "GuiModalWindow", "Record (4 Entries)"),
          ctl("wnd[1]/tbar[0]/btn[0]", "GuiButton", "", { tip: "Copy   (Enter)" }),
          ctl("wnd[1]/tbar[0]/btn[12]", "GuiButton", "", { tip: "Cancel   (F12)" }),
          ctl(area, "GuiUserArea", "", { scroll: { position: 0, maximum: 0, pageSize: 33 } }),
          ...line(area, 1, [[1, "Supplier"], [12, "Material"], [30, "Record"]]),
          ...line(area, 3, [[1, "100"], [12, "M-01"], [30, "9000000001"]]),
          ...line(area, 4, [[1, "100"], [12, "M-02"], [30, "9000000002"]]),
          ...line(area, 5, [[1, "200"], [12, "M-03"], [30, "9000000003"]]),
          ctl(`${area}/chk[0,6]`, "GuiCheckBox", "", { changeable: true }),
          ...line(area, 6, [[1, "300"], [12, "M-04"], [30, "9000000004"]]),
        ],
      },
    ],
  };
}

/** A report's list in the main window, where F2 is "Post" (or "Choose"): a double-click on a line is that key. */
function report(f2: "Post" | "Choose"): Screen {
  const area = "wnd[0]/usr";
  return {
    transaction: "ZPOSTL",
    program: "ZPOSTL",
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
          ctl("wnd[0]/tbar[1]/btn[2]", "GuiButton", f2 === "Post" ? "Post" : "", { tip: `${f2}   (F2)` }),
          ctl(area, "GuiUserArea"),
          ...line(area, 2, [[1, "4711"], [12, "100,00"]]),
          ...line(area, 3, [[1, "4712"], [12, "200,00"]]),
        ],
      },
    ],
  };
}

/** A selection screen: its user area holds fields, no list. */
function selection(): Screen {
  return {
    transaction: "ZSEL",
    program: "ZSEL",
    screen: "1000",
    language: "EN",
    activeWindow: "wnd[0]",
    windows: [
      {
        id: "wnd[0]",
        title: "Selection",
        controls: [ctl("wnd[0]", "GuiMainWindow", "Selection"), ctl("wnd[0]/usr", "GuiUserArea"), ctl("wnd[0]/usr/lblZTEXT", "GuiLabel", "Company code"), ctl("wnd[0]/usr/ctxtZBUKRS", "GuiCTextField", "", { changeable: true })],
      },
    ],
  };
}

const OFF = policyFromEnv({ SAP_WRITE: "off" });

/** The server's path: normalise, assess, decide under writes off, act with the action judged. */
async function serve(s: Screen, raw: Record<string, unknown>) {
  const { d, acts } = await on(s);
  const a = normalizeAction(raw as Action);
  const assessment = await d.assess(a);
  const verdict = decide(OFF, a, assessment, false, false, "window");
  if (!verdict.run) return { assessment, verdict, acts, answer: undefined };
  const answer = await d.act(asJudged(a, assessment));
  return { assessment, verdict, acts, answer };
}

async function refusal(s: Screen, raw: Record<string, unknown>): Promise<{ text: string; acts: unknown[] }> {
  const { d, acts } = await on(s);
  try {
    const a = normalizeAction(raw as Action);
    await d.assess(a);
    await d.act(a);
  } catch (e) {
    return { text: e instanceof ActionError ? e.message : `not an ActionError: ${String(e)}`, acts };
  }
  return { text: "acted", acts };
}

describe("SAP GUI: a classic list's line by row", () => {
  test("the field test's calls reach the line's cell: grid select, select, dblclick with col, grid cell", async () => {
    const cases: [Record<string, unknown>, unknown][] = [
      [{ do: "grid", id: "usr", how: "select", row: 4 }, { do: "focus", id: "wnd[1]/usr/lbl[1,4]" }],
      [{ do: "grid", id: "usr", how: "select", row: 4, col: "1" }, { do: "focus", id: "wnd[1]/usr/lbl[1,4]" }],
      [{ do: "select", id: "usr", row: 5 }, { do: "focus", id: "wnd[1]/usr/lbl[1,5]" }],
      [{ do: "dblclick", id: "usr", row: 3, col: "1" }, { do: "dblclick", id: "wnd[1]/usr/lbl[1,3]" }],
      [{ do: "dblclick", id: "wnd[1]/usr", row: 3, col: 30 }, { do: "dblclick", id: "wnd[1]/usr/lbl[30,3]" }],
      [{ do: "grid", id: "usr", how: "cell", row: 4, col: "12" }, { do: "focus", id: "wnd[1]/usr/lbl[12,4]" }],
      [{ do: "grid", id: "usr", row: 5 }, { do: "dblclick", id: "wnd[1]/usr/lbl[1,5]" }],
      // A column inside a cell's text: the cell that covers it.
      [{ do: "dblclick", id: "usr", row: 5, col: 14 }, { do: "dblclick", id: "wnd[1]/usr/lbl[12,5]" }],
      [{ do: "check", id: "usr", row: 6 }, { do: "check", id: "wnd[1]/usr/chk[0,6]", value: true }],
    ];
    for (const [raw, sent] of cases) {
      const r = await serve(hitList(), raw);
      expect(r.verdict.run).toBe(true);
      expect(r.acts).toEqual([sent]);
    }
  });

  test("select or click on a list's cell puts the cursor on it, a read; the answer says what acts on the line", async () => {
    for (const raw of [{ do: "click", id: "usr/lbl[1,4]" }, { do: "select", id: "wnd[1]/usr/lbl[1,4]" }, { do: "press", id: "usr/lbl[1,4]" }, { do: "select", id: "usr/lbl[1,4]", row: 4 }]) {
      const r = await serve(hitList(), raw);
      expect(r.assessment.risk).toBe("read");
      expect(r.acts).toEqual([{ do: "focus", id: "wnd[1]/usr/lbl[1,4]" }]);
      expect(r.answer).toContain("Copy, Choose (F2) and the list's functions act on the line the cursor is on");
    }
  });

  test("a select by row is a read and says how to open the line", async () => {
    const r = await serve(hitList(), { do: "select", id: "usr", row: 3 });
    expect(r.assessment).toEqual({ risk: "read", reason: "focus" });
    expect(r.answer).toBe("focus wnd[1]/usr/lbl[1,3] (row 3 of the list: \"100\"; dblclick opens it; Copy, Choose (F2) and the list's functions act on this line)");
  });

  test("a double-click on a line is F2: where F2 posts it is a commit, refused under writes off, and nothing is sent", async () => {
    for (const raw of [{ do: "dblclick", id: "usr", row: 2 }, { do: "grid", id: "usr", row: 3, col: "12" }, { do: "dblclick", id: "usr/lbl[1,2]" }]) {
      const r = await serve(report("Post"), raw);
      // A list: Save is not on offer, so nothing is open for change (Assessment.editing, text only).
      expect(r.assessment).toEqual({ risk: "commit", reason: 'double-click (F2): button "Post"', editing: false });
      expect(r.verdict).toMatchObject({ run: false, refused: expect.stringContaining("writes are off") });
      expect(r.acts).toEqual([]);
    }
  });

  test("where F2 is Choose, a double-click on a line navigates and is sent to the line's cell", async () => {
    const r = await serve(report("Choose"), { do: "dblclick", id: "usr", row: 3 });
    expect(r.assessment.risk).toBe("navigate");
    expect(r.acts).toEqual([{ do: "dblclick", id: "wnd[0]/usr/lbl[1,3]" }]);
    expect(r.answer).toBe('double-click wnd[0]/usr/lbl[1,3] (row 3 of the list: "4712")');
  });

  test("the cursor on a line sends no key: a read also where F2 posts", async () => {
    const r = await serve(report("Post"), { do: "select", id: "usr", row: 2 });
    expect(r.assessment.risk).toBe("read");
    expect(r.acts).toEqual([{ do: "focus", id: "wnd[0]/usr/lbl[1,2]" }]);
  });

  test("a row a list that does not scroll does not have is refused with the rows it has, and nothing is sent", async () => {
    const { text, acts } = await refusal(hitList(), { do: "dblclick", id: "usr", row: 40 });
    expect(text).toBe("row 40 of the list wnd[1]/usr is not on the screen, and the list does not scroll: its rows are 1 to 6. Nothing was done.");
    expect(acts).toEqual([]);
    // A blank line on the screen is no line to act on.
    expect((await refusal(hitList(), { do: "dblclick", id: "usr", row: 2 })).text).toBe("row 2 of the list wnd[1]/usr has no cell on the screen (a blank line?). Nothing was done; look at the list for the row to act on.");
  });

  test("a column that is not a number, or names no cell, is refused", async () => {
    expect((await refusal(hitList(), { do: "dblclick", id: "usr", row: 3, col: "MATNR" })).text).toContain('"col" of a list is the number in braces');
    expect((await refusal(hitList(), { do: "dblclick", id: "usr", row: 3, col: "50" })).text).toContain("has no cell at column 50");
    expect((await refusal(hitList(), { do: "check", id: "usr", row: 3 })).text).toContain("has no checkbox");
  });

  test('"row" on a user area that is no list is refused, not sent as a grid call', async () => {
    for (const raw of [{ do: "dblclick", id: "usr", row: 2, col: "1" }, { do: "grid", id: "usr", row: 2, col: "1" }, { do: "select", id: "usr", row: 2 }]) {
      const { text, acts } = await refusal(selection(), raw);
      expect(text).toStartWith('wnd[0]/usr is no list on this screen: "row" and "col" take effect only on a list, table or grid.');
      expect(acts).toEqual([]);
    }
  });

  test('"grid" without a row on a list says to name the line; "grid" on a label is refused before COM', async () => {
    expect((await refusal(hitList(), { do: "grid", id: "usr", how: "select" })).text).toContain('is a list, not an ALV grid: name its line by "row"');
    const { text, acts } = await refusal(selection(), { do: "grid", id: "wnd[0]/usr/lblZTEXT", row: 0, col: "1" });
    expect(text).toBe('wnd[0]/usr/lblZTEXT is a GuiLabel, not an ALV grid or a table control: "grid" works only on those. Use "dblclick" to open it, "focus" to put the cursor on it.');
    expect(acts).toEqual([]);
  });

  test("a click on a label that is no list cell is refused with verbs that work on it", async () => {
    const { text } = await refusal(selection(), { do: "click", id: "lblZTEXT" });
    expect(text).toBe('wnd[0]/usr/lblZTEXT is a GuiLabel, not a button: "dblclick" opens what it shows (F2), "focus" puts the cursor on it.');
  });

  test("a click on an input field puts the cursor in it (bench M5); a read-only text gets the label's verbs", async () => {
    const s = selection();
    s.windows[0]?.controls.push(ctl("wnd[0]/usr/txtZNAME", "GuiTextField", "", { changeable: true }), ctl("wnd[0]/usr/txtZSHOWN", "GuiTextField", "4711", { changeable: false }));
    for (const [raw, full] of [[{ do: "click", id: "ctxtZBUKRS" }, "wnd[0]/usr/ctxtZBUKRS"], [{ do: "press", id: "txtZNAME" }, "wnd[0]/usr/txtZNAME"]] as const) {
      const { text, acts } = await refusal(s, raw);
      expect(text).toBe("acted");
      expect(acts).toEqual([{ do: "focus", id: full }]);
    }
    expect((await refusal(s, { do: "click", id: "txtZSHOWN" })).text).toBe('wnd[0]/usr/txtZSHOWN is a GuiTextField, not a button: "dblclick" opens what it shows (F2), "focus" puts the cursor on it.');
  });

  test("a scrolled list with title rows: a whole-list number used as \"row\" reaches that line (SAP-253), and the answer names its text", async () => {
    // 60 lines, 10 on the screen at screen rows 3 to 12 under a title at row 1; scrolled to line 20.
    let pos = 20;
    const area = "wnd[0]/usr";
    const scr = (): Screen => {
      const cs: Control[] = [ctl("wnd[0]", "GuiMainWindow", "Docs"), ctl(area, "GuiUserArea", "", { scroll: { position: pos, maximum: 50, pageSize: 10 } }), ctl(`${area}/lbl[1,1]`, "GuiLabel", "Doc")];
      for (let r = 0; r < 10; r++) cs.push(ctl(`${area}/lbl[1,${r + 3}]`, "GuiLabel", `DOC${pos + r}`));
      return { transaction: "ZDOC", program: "ZDOC", screen: "0100", language: "EN", activeWindow: "wnd[0]", windows: [{ id: "wnd[0]", title: "Docs", controls: cs }] };
    };
    const acts: unknown[] = [];
    const host: Transport = {
      async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
        if (op === "screen") return scr() as T;
        if (op === "describe") return { found: false } as T;
        if (op === "act") {
          const a = params.action as { do: string; to?: unknown };
          acts.push(a);
          if (a.do === "scroll" && typeof a.to === "number") pos = Math.max(0, Math.min(50, a.to));
          return { done: true, first: pos } as T;
        }
        throw new HostError(`UNKNOWN_OP: ${op}`);
      },
      close() {},
    };
    const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
    const read = await d.look({ id: "usr", rows: { from: 0, to: 3 }, compact: true });
    // Scrolled: the read numbers rows as with the list at its top, and says which screen row one is now (SAP-143).
    expect(read).toContain('The list is scrolled 20 lines down now: a cell id counts rows on the screen, row 23 is screen row 3 (lbl[col,3])');
    acts.length = 0;
    const a = normalizeAction({ do: "dblclick", id: "usr", row: 5 } as Action);
    const assessment = await d.assess(a);
    const answer = await d.act(asJudged(a, assessment));
    // Row 5 is line 2 (DOC2), above the page: scrolled to it, at screen row 3, whatever the screen row 5 shows.
    expect(acts.filter((x) => (x as { do: string }).do !== "scroll")).toEqual([{ do: "dblclick", id: "wnd[0]/usr/lbl[1,3]" }]);
    expect(pos).toBe(2);
    expect(answer).toBe('double-click wnd[0]/usr/lbl[1,3] (row 5 of the list: "DOC2", scrolled to it)');
  });

  test("the view tells that \"rows\" and \"row\" in actions take the rows it shows", () => {
    const s = hitList();
    const view = compact(fullView(s), {});
    expect(view).toContain('"rows", "row" in actions and cell ids take these numbers, e.g. {"do":"dblclick","id":"usr","row":N}');
    expect(view).toContain("row 3: 100 | M-01 | 9000000001");
  });

  test("a read of rows numbers them as the view does, the numbers \"row\" in actions takes", async () => {
    const { d } = await on(hitList());
    const out = await d.look({ id: "usr", rows: { from: 0, to: 3 }, compact: true });
    // Written in its heading's columns, as the view writes it (SAP-147).
    expect(out).toContain("  row 3: 100 | M-01 | 9000000001");
    expect(out).toContain("Rows without braces have their cells in columns 1,12,30.");
    expect(out).toContain('Rows are numbered as the screen shows them with the list at its top (it has no title rows): the view, "row" in actions and cell ids (lbl[col,row], col in braces) take these numbers.');
  });
});

// SAP-143: a classic list has one row numbering in SAP GUI's view and in a read of "rows". Before, the view numbered
// screen rows (ME2L's first purchase order at row 5) and "rows" numbered lines below the title rows (the same order at
// row 0). The 0.7.4 and 0.7.5 release checks lost P2P-05 (SAP GUI scripting, S/4): the view ended at row 20, the
// agent asked for "rows":"20-46" and never saw lines 16 to 19 (PO 4500001184). Now "rows" numbers each row as the
// screen does with the list at its top, the number "row" in actions and cell ids take too. Synthetic screens laid out
// as the run's (test/fixtures/lists.ts): no SAP data.
const AREA = "wnd[0]/usr";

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

  test('a read with rows from below the page says that "row" in actions takes them too, and cell ids the rows on the screen', async () => {
    const { d } = await surface();
    const read = await d.look({ id: "usr", rows: { from: 0, to: 66 }, compact: true });
    // Before 0.9.1 "row" in actions took the rows on the screen only, and an action on one below the page failed
    // ("row 353 of the list wnd[1]/usr is not on the screen", field test 0.9.0); the driver scrolls to it now (SAP-253).
    expect(read.split("\n").at(-1)).toContain(
      'Rows are numbered as the screen shows them with the list at its top (rows 0 to 4 are its title rows): the view and "row" in actions take these numbers (an action on a row off the screen scrolls to it); cell ids (lbl[col,row], col in braces) those of the rows on the screen, 0 to 20.',
    );
    // A read of rows that are all on the screen keeps its one sentence.
    const near = await d.look({ id: "usr", rows: { from: 5, to: 12 }, compact: true });
    expect(near.split("\n").at(-1)).toContain('(rows 0 to 4 are its title rows): the view, "row" in actions and cell ids (lbl[col,row], col in braces) take these numbers.');
    expect(near).not.toContain("off the screen");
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
    // Said once per screen, then short (view/views.ts).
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
    // Line 16 is the first line on the screen: the first row below the title rows is that PO, under its number (SAP-253).
    expect(at()).toBe(16);
    expect(rowOf(await d.look({ compact: true }), 21)).toStartWith("  row 21: 4500001184");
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
    // The view numbers its rows as the answer does, also once scrolled (SAP-253): the rows that came into view.
    expect(scrollAddition(moved, await d.look({ compact: true }), "")).toStartWith("rows now in view:\n  row 21: 4500001184 {1}");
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

// The two blocks below: faults first seen on a real SAP GUI (ECC 6.0, SAP GUI 8.00), played with made-up screens
// of the same shape.
describe("sapgui: a selection screen is no list", () => {
  // SAP GUI gives a selection screen's user area a vertical scrollbar (VA05, MMBE, ME23N: maximum 214, page 571).
  const selection = one([
    { id: "wnd[0]/usr", type: "GuiUserArea", name: "usr", scroll: { position: 0, maximum: 214, pageSize: 571 } },
    { id: "wnd[0]/usr/ctxtSKUNNR-LOW", type: "GuiCTextField", name: "SKUNNR-LOW", text: "", label: "Sold-To Party", changeable: true },
    { id: "wnd[0]/usr/radPVBALL", type: "GuiRadioButton", name: "PVBALL", text: "All", selected: true, changeable: true },
  ]);
  test("its user area gives no list line", async () => {
    const { d } = await on(selection);
    for (const compact of [true, false]) {
      const view = await d.look({ compact });
      expect(view).not.toContain("list");
      expect(view).not.toContain("785");
      expect(view).toContain("SKUNNR-LOW");
    }
  });
  test("scroll without an id finds nothing to scroll, and scroll on usr is refused", async () => {
    const { d, acts } = await on(selection);
    expect(d.act({ do: "scroll", to: "next" })).rejects.toThrow("Nothing on this screen scrolls");
    expect(d.act({ do: "scroll", id: "usr", to: "next" })).rejects.toThrow("does not scroll");
    expect(acts).toEqual([]);
  });
  test("a classic list that scrolls keeps its list line", async () => {
    const list = one(
      [
        { id: "wnd[0]/usr", type: "GuiUserArea", name: "usr", scroll: { position: 0, maximum: 167, pageSize: 34 } },
        { id: "wnd[0]/usr/lbl[1,1]", type: "GuiLabel", name: "", text: "Line one" },
        { id: "wnd[0]/usr/lbl[1,2]", type: "GuiLabel", name: "", text: "Line two" },
      ],
      "SAPMSSY0",
      "120",
    );
    const { d } = await on(list);
    expect(await d.look({ compact: false })).toContain("wnd[0]/usr  list  201 rows (visible 34; scroll for the others, or read them in one call: sap_look with this id and \"rows\")");
  });
});

describe("sapgui: rows of a list that has no scrollbar (MI24, live 2026-11-25)", () => {
  const list = one([
    { id: "wnd[0]/usr", type: "GuiUserArea", name: "usr" },
    { id: "wnd[0]/usr/lbl[3,1]", type: "GuiLabel", name: "lbl[3,1]", text: "PhysInvDoc" },
    { id: "wnd[0]/usr/lbl[14,1]", type: "GuiLabel", name: "lbl[14,1]", text: "Item" },
    { id: "wnd[0]/usr/lbl[3,3]", type: "GuiLabel", name: "lbl[3,3]", text: "1000004" },
    { id: "wnd[0]/usr/lbl[14,3]", type: "GuiLabel", name: "lbl[14,3]", text: "1" },
  ]);
  test("are read as they are, not refused as 'does not scroll'", async () => {
    const { d, acts } = await on(list);
    const view = await d.look({ compact: true, id: "wnd[0]/usr", rows: { from: 0, to: 10 } });
    expect(view).toContain("1000004");
    expect(acts).toEqual([]);
  });
});
