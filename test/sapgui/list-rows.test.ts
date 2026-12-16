/**
 * A classic list (ABAP list) by its rows (field test 2026-12-12, F4: ME13, ME2N, SE16N, SE38, SE91, SM13, ST22,
 * VA43, MB51, FS10N). "grid usr row 27" and "dblclick usr row 3 col 1" reached SAP GUI as grid calls on the user
 * area (DISP_E_UNKNOWNNAME); "click lbl[1,27]" said to use "select", and "select" was refused too. Now a list's
 * line is named as on Web GUI: the list, "row" as the view shows it, "col" the number in braces. A double-click
 * stays F2 (a commit where F2 writes); a select or click puts the cursor on the line (a read). The guard judges
 * the action on the cell, and that is the action sent. Synthetic screens: no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { asJudged, decide, policyFromEnv } from "../../src/core/guard.js";
import { normalizeAction } from "../../src/core/action.js";
import { compact } from "../../src/core/compact.js";
import { type Action, ActionError } from "../../src/core/types.js";
import type { Control, Screen, Transport } from "../../src/sapgui/facts.js";
import { fullView } from "../../src/sapgui/format.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";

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

async function on(s: Screen) {
  const acts: unknown[] = [];
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "screen") return structuredClone(s) as T;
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
  return { d, acts };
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

  test("a row not on the screen is refused with the rows that are, and nothing is sent", async () => {
    const { text, acts } = await refusal(hitList(), { do: "dblclick", id: "usr", row: 40 });
    expect(text).toBe(
      'row 40 of the list wnd[1]/usr is not on the screen: "row" is the row the view shows ("row N:", the row of its cell ids lbl[col,row]), rows 1 to 6 now. Scroll the list ({"do":"scroll","id":"wnd[1]/usr","to":"next"}) and use the row the view shows then.',
    );
    expect(acts).toEqual([]);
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

  test('a click on an input field still says "set"; a read-only text gets the label\'s verbs', async () => {
    const s = selection();
    s.windows[0]?.controls.push(ctl("wnd[0]/usr/txtZNAME", "GuiTextField", "", { changeable: true }), ctl("wnd[0]/usr/txtZSHOWN", "GuiTextField", "4711", { changeable: false }));
    for (const raw of [{ do: "click", id: "ctxtZBUKRS" }, { do: "press", id: "txtZNAME" }]) {
      const { text, acts } = await refusal(s, raw);
      expect(text).toContain('"set" for a field');
      expect(text).not.toContain("dblclick");
      expect(acts).toEqual([]);
    }
    expect((await refusal(s, { do: "click", id: "txtZSHOWN" })).text).toBe('wnd[0]/usr/txtZSHOWN is a GuiTextField, not a button: "dblclick" opens what it shows (F2), "focus" puts the cursor on it.');
  });

  test("a scrolled list with title rows: a whole-list number used as \"row\" hits a screen row, and the answer names that cell's text", async () => {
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
    expect(read).toContain('The list is scrolled 20 lines down now: "row" in actions and cell ids count rows on the screen, row 23 is screen row 3 (lbl[col,3])');
    acts.length = 0;
    const a = normalizeAction({ do: "dblclick", id: "usr", row: 5 } as Action);
    const assessment = await d.assess(a);
    const answer = await d.act(asJudged(a, assessment));
    // Screen row 5 is the list's third line on the screen, whatever the read numbered 5: the answer says which.
    expect(acts).toEqual([{ do: "dblclick", id: "wnd[0]/usr/lbl[1,5]" }]);
    expect(answer).toBe(`double-click wnd[0]/usr/lbl[1,5] (row 5 of the list: "DOC${pos + 2}")`);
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
