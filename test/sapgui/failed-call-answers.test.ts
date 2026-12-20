/**
 * SAP GUI scripting: the wrong verb on a control (0.8.3 release check). A press on a grid or a tree answered "use
 * select for a tab or a menu entry, set for a field", and the next call guessed again; "check" on a table's text
 * cell (MM02's Select View(s), 7 failed calls) or on the table itself (MIRO's items, 4) said only "not a checkbox".
 * Now the answer gives the call that works, a click on a tree's node selects it, and "check" on a table's text cell
 * selects its row where the table has a row selector. The guard judges what is acted on. Synthetic screens.
 */
import { describe, expect, test } from "bun:test";
import { asJudged, decide, policyFromEnv } from "../../src/core/guard.js";
import { normalizeAction } from "../../src/core/action.js";
import type { Action } from "../../src/core/types.js";
import type { Control, Screen, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";

const ctl = (id: string, type: string, text = "", extra: Partial<Control> = {}): Control => ({ id, type, name: id.slice(id.lastIndexOf("/") + 1).replace(/^[a-z]+/, "").replace(/\[\d+,\d+\]$/, ""), text, tip: "", ...extra });

function screen(controls: Control[], popup: Control[] = []): Screen {
  return {
    transaction: "ZTEST",
    program: "ZTEST",
    screen: "0100",
    language: "EN",
    activeWindow: popup.length ? "wnd[1]" : "wnd[0]",
    windows: [
      { id: "wnd[0]", title: "Test", controls: [ctl("wnd[0]", "GuiMainWindow", "Test"), ctl("wnd[0]/tbar[0]/okcd", "GuiOkCodeField"), ctl("wnd[0]/usr", "GuiUserArea"), ...controls] },
      ...(popup.length ? [{ id: "wnd[1]", title: "Select View(s)", controls: [ctl("wnd[1]", "GuiModalWindow", "Select View(s)"), ...popup] }] : []),
    ],
  };
}

/** MM02's Select View(s): a table of view names with a row selector, scrolled to its first row. */
function views(rowSelect = 2): Screen {
  const t = "wnd[1]/usr/tblSAPLMGMMTC_VIEW";
  const rows = ["Basic Data 1", "Basic Data 2", "Sales: Sales Org. Data 1", "Purchasing"];
  return screen([], [ctl(t, "GuiTableControl", "", { rowCount: 4, visibleRowCount: 4, firstRow: 0, rowSelect, selectedRows: [] }), ...rows.map((r, i) => ctl(`${t}/txtMSICHTAUSW-DYTXT[0,${i}]`, "GuiTextField", r, { changeable: false }))]);
}

/** MIRO's items: a table without a row selector, an amount and a checkbox per row. */
function items(): Screen {
  const t = "wnd[0]/usr/tblSAPLMR1MTC_MR1M";
  return screen([
    ctl(t, "GuiTableControl", "", { rowCount: 2, visibleRowCount: 2, firstRow: 0, columns: ["Amount", "Final Invoice"] }),
    ctl(`${t}/txtDRSEG-WRBTR[0,0]`, "GuiTextField", "100,00", { changeable: true }),
    ctl(`${t}/chkDRSEG-EREKZ[1,0]`, "GuiCheckBox", "", { changeable: true, tip: "Final Invoice" }),
    ctl(`${t}/txtDRSEG-WRBTR[0,1]`, "GuiTextField", "50,00", { changeable: true }),
    ctl(`${t}/chkDRSEG-EREKZ[1,1]`, "GuiCheckBox", "", { changeable: true, tip: "Final Invoice" }),
  ]);
}

function shells(): Screen {
  return screen([
    ctl("wnd[0]/usr/cntlGRID1/shellcont/shell", "GuiShell", "", { sub: "GridView" }),
    ctl("wnd[0]/usr/shell/shellcont[1]/shell[1]", "GuiShell", "", { sub: "Tree" }),
    ctl("wnd[0]/usr/radPVBOFF", "GuiRadioButton", "Open orders", { changeable: true }),
  ]);
}

async function on(s: Screen | (() => Screen), menus: Record<string, string> = {}, onAct?: (a: Record<string, unknown>) => Record<string, unknown> | void) {
  const acts: unknown[] = [];
  const host: Transport = {
    async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
      if (op === "screen") return structuredClone(typeof s === "function" ? s() : s) as T;
      if (op === "describe") {
        const id = String(params.control);
        return (id in menus ? { found: true, control: { id, type: "GuiMenu", name: "", text: menus[id], tip: "" } } : { found: false }) as T;
      }
      if (op === "act") {
        acts.push(params.action);
        return (onAct?.(params.action as Record<string, unknown>) ?? { done: true }) as T;
      }
      throw new HostError(`UNKNOWN_OP: ${op}`);
    },
    close() {},
  };
  const d = await sapguiSurface({}, { platform: "win32", transport: host }).open({ id: "sapgui:/app/con[0]/ses[0]", surface: "sapgui", where: "test" });
  return { d, acts };
}

const OFF = policyFromEnv({ SAP_WRITE: "off" });

/** The server's path: normalise, assess, decide under writes off, act with the action judged; a refusal's text. */
async function serve(s: Screen | (() => Screen), raw: Record<string, unknown>, menus: Record<string, string> = {}, onAct?: (a: Record<string, unknown>) => Record<string, unknown> | void) {
  const { d, acts } = await on(s, menus, onAct);
  const a = normalizeAction(raw as Action);
  try {
    const assessment = await d.assess(a);
    const verdict = decide(OFF, a, assessment, false, false, "window");
    if (!verdict.run) return { assessment, verdict, acts, answer: undefined, error: undefined };
    const answer = await d.act(asJudged(a, assessment));
    return { assessment, verdict, acts, answer, error: undefined };
  } catch (e) {
    return { assessment: undefined, verdict: undefined, acts, answer: undefined, error: (e as Error).message };
  }
}

describe("press or click on a grid, a tree, a radio button: the answer gives the call", () => {
  test("a grid: the grid call with row and col, and its toolbar", async () => {
    const r = await serve(shells(), { do: "click", id: "cntlGRID1/shell", col: "VBAP_NETWR" });
    expect(r.error).toBe('wnd[0]/usr/cntlGRID1/shellcont/shell is a grid: {"do":"grid","id":"wnd[0]/usr/cntlGRID1/shellcont/shell","how":"cell","row":0,"col":"<column id>"} puts the cursor on a cell ("how":"select" selects the row, "double" opens it); a button of its toolbar: {"do":"toolbar","id":"wnd[0]/usr/cntlGRID1/shellcont/shell","button":"<button id>"}.');
    expect(r.acts).toEqual([]);
  });
  test("a tree without a node: the tree call", async () => {
    const r = await serve(shells(), { do: "press", id: "shell[1]" });
    expect(r.error).toContain('is a tree: {"do":"tree","id":"wnd[0]/usr/shell/shellcont[1]/shell[1]","how":"select","node":"<key or text>"}');
    expect(r.acts).toEqual([]);
  });
  test("a radio button: select it", async () => {
    const r = await serve(shells(), { do: "press", id: "radPVBOFF" });
    expect(r.error).toBe('wnd[0]/usr/radPVBOFF is a radio button: select it, {"do":"select","id":"radPVBOFF"}.');
    expect(r.acts).toEqual([]);
  });
});

describe("press on a menu entry: the answer gives the select that works, by the entry's whole id", () => {
  const menus = { "wnd[0]/mbar/menu[1]": "Goto", "wnd[0]/mbar/menu[1]/menu[3]": "Overview" };
  test("press says select with the whole id; that select runs with writes off", async () => {
    const r = await serve(shells(), { do: "press", id: "wnd[0]/mbar/menu[1]/menu[3]" }, menus);
    expect(r.error).toBe('wnd[0]/mbar/menu[1]/menu[3] is a menu: select it, {"do":"select","id":"wnd[0]/mbar/menu[1]/menu[3]"}.');
    expect(r.acts).toEqual([]);
    const s = await serve(shells(), { do: "select", id: "wnd[0]/mbar/menu[1]/menu[3]" }, menus);
    expect(s.error).toBeUndefined();
    expect(s.verdict?.run).toBe(true);
    expect(s.acts).toEqual([{ do: "select", id: "wnd[0]/mbar/menu[1]/menu[3]" }]);
  });
});

describe("a click on a tree's node selects it, judged as that select", () => {
  test("runs with writes off as a tree select of the node", async () => {
    const r = await serve(shells(), { do: "click", id: "shell[1]", node: "Journal Entry 9400000018" });
    expect(r.assessment?.risk).toBe("navigate");
    expect(r.verdict?.run).toBe(true);
    expect(r.acts).toEqual([{ do: "tree", id: "wnd[0]/usr/shell/shellcont[1]/shell[1]", node: "Journal Entry 9400000018", how: "select" }]);
  });
  test("a double-click on a node stays a double-click", async () => {
    const r = await serve(shells(), { do: "dblclick", id: "shell[1]", node: "5" });
    expect(r.acts).toEqual([{ do: "tree", id: "wnd[0]/usr/shell/shellcont[1]/shell[1]", node: "5", how: "double" }]);
  });
});

describe('"check" on a table\'s text cell, or on the table', () => {
  test("Select View(s): ticking a view's text selects its row, with writes off, and the answer says so", async () => {
    const r = await serve(views(), { do: "check", id: "tblSAPLMGMMTC_VIEW[0,3]", value: true });
    expect(r.verdict?.run).toBe(true);
    expect(r.acts).toEqual([{ do: "selectrow", id: "wnd[1]/usr/tblSAPLMGMMTC_VIEW", row: 3, value: true }]);
    expect(r.answer).toContain("(the row of txtMSICHTAUSW-DYTXT[0,3], which is no checkbox)");
  });
  test("a table without a row selector: nothing is sent, and the answer names the row's checkbox", async () => {
    const r = await serve(items(), { do: "check", id: "txtDRSEG-WRBTR[0,1]", value: true });
    expect(r.error).toBe('wnd[0]/usr/tblSAPLMR1MTC_MR1M/txtDRSEG-WRBTR[0,1] is a GuiTextField, not a checkbox: {"do":"check","id":"chkDRSEG-EREKZ[1,1]"} (Final Invoice).');
    expect(r.acts).toEqual([]);
  });
  test("the table with row and col: the answer names that cell's own id", async () => {
    const r = await serve(items(), { do: "check", id: "tblSAPLMR1MTC_MR1M", row: 0, col: "1", value: true });
    expect(r.error).toBe('wnd[0]/usr/tblSAPLMR1MTC_MR1M is a GuiTableControl, not a checkbox: tick the cell by its own id, {"do":"check","id":"chkDRSEG-EREKZ[1,0]"}.');
    expect(r.acts).toEqual([]);
  });
  test("a text cell of a table without a row selector or checkbox says so", async () => {
    const r = await serve(views(0), { do: "check", id: "tblSAPLMGMMTC_VIEW[0,1]", value: true });
    expect(r.error).toBe("wnd[1]/usr/tblSAPLMGMMTC_VIEW/txtMSICHTAUSW-DYTXT[0,1] is a GuiTextField, not a checkbox, and its row has no checkbox or row selector.");
    expect(r.acts).toEqual([]);
  });
});

describe("an id of a table's cell that is not on screen, or of its column: the answer gives a cell on screen with the table's row", () => {
  const T = "wnd[0]/usr/subSUBSCREEN_TC:SAPMV45A:4900/tblSAPMV45ATCTRL_U_ERF_AUFTRAG";
  /** VA01's items: two rows on screen of ten, a material and a checkbox per row; a scroll moves the rows shown. */
  const order = () => {
    let first = 0;
    const now = (): Screen =>
      screen([
        ctl(T, "GuiTableControl", "", { rowCount: 10, visibleRowCount: 2, firstRow: first }),
        ...[0, 1].flatMap((v) => [ctl(`${T}/ctxtRV45A-MABNR[1,${v}]`, "GuiCTextField", `M-${first + v}`, { changeable: true }), ctl(`${T}/chkRV45A-FLAG[2,${v}]`, "GuiCheckBox", "", { changeable: true })]),
      ]);
    const onAct = (a: Record<string, unknown>) => {
      if (a.do === "scroll" && typeof a.to === "number") {
        first = Math.min(a.to, 8);
        return { first, visible: 2, total: 10 };
      }
    };
    return { now, onAct };
  };
  /** The call an answer gives, parsed from its text. */
  const hinted = (error: string | undefined): Record<string, unknown> => JSON.parse(/(\{"do":[^}]*\})/.exec(error ?? "")?.[1] ?? "{}");

  test("a row below the ones shown: a cell of its column on screen and the table's row, nothing typed", async () => {
    const r = await serve(order().now, { do: "set", id: "ctxtRV45A-MABNR[1,2]", value: "M-01" });
    expect(r.error).toContain('No control "ctxtRV45A-MABNR[1,2]" on this screen');
    expect(r.error).toContain(' Row 2 of the table tblSAPMV45ATCTRL_U_ERF_AUFTRAG is not on screen (rows 0 to 1 are): name a cell of its column on screen and the table\'s row, {"do":"set","id":"ctxtRV45A-MABNR[1,0]","row":2,"value":"..."}, which scrolls to it.');
    expect(r.acts).toEqual([]);
  });
  test("the column without its place: a cell of it with the row", async () => {
    const r = await serve(order().now, { do: "set", id: "ctxtRV45A-MABNR", value: "M-01" });
    expect(r.error).toContain(' "ctxtRV45A-MABNR" is a column of the table tblSAPMV45ATCTRL_U_ERF_AUFTRAG: name a cell of it on screen and the table\'s row, {"do":"set","id":"ctxtRV45A-MABNR[1,0]","row":0,"value":"..."}.');
    expect(r.acts).toEqual([]);
  });
  test("a verb that acts on no cell gets no such call", async () => {
    const r = await serve(order().now, { do: "scroll", id: "ctxtRV45A-MABNR[1,2]" });
    expect(r.error ?? "").not.toContain("table's row");
  });
  // Each call the answer gives, sent: judged under writes off, it scrolls row 3 to the top and acts on its cell.
  for (const [verb, id, extra, sent] of [
    ["set", "ctxtRV45A-MABNR[1,3]", { value: "M-01" }, { do: "set", id: `${T}/ctxtRV45A-MABNR[1,0]`, value: "M-01" }],
    ["f4", "ctxtRV45A-MABNR[1,3]", {}, { do: "f4", id: `${T}/ctxtRV45A-MABNR[1,0]` }],
    ["focus", "ctxtRV45A-MABNR[1,3]", {}, { do: "focus", id: `${T}/ctxtRV45A-MABNR[1,0]` }],
    ["check", "chkRV45A-FLAG[2,3]", {}, { do: "check", id: `${T}/chkRV45A-FLAG[2,0]`, value: true }],
  ] as const) {
    test(`${verb}: the call the answer gives runs, on row 3's cell`, async () => {
      const first = await serve(order().now, { do: verb, id, ...extra });
      const call = hinted(first.error);
      expect(call).toMatchObject({ do: verb, row: 3 });
      const o = order();
      const r = await serve(o.now, { ...call, ...extra }, {}, o.onAct);
      expect(r.error).toBeUndefined();
      expect(r.verdict?.run).toBe(true);
      expect(r.acts[0]).toMatchObject({ do: "scroll", id: T });
      expect(r.acts.at(-1)).toEqual(sent);
    });
  }
  test("the column without its place, f4: the call given acts on that row's cell, not on the table", async () => {
    const first = await serve(order().now, { do: "f4", id: "ctxtRV45A-MABNR" });
    const r = await serve(order().now, hinted(first.error));
    expect(r.error).toBeUndefined();
    expect(r.acts).toEqual([{ do: "f4", id: `${T}/ctxtRV45A-MABNR[1,0]` }]);
  });
});

describe('"button" for "id" is judged as the press it is', () => {
  const toolbar = () => screen([ctl("wnd[0]/tbar[0]/btn[11]", "GuiButton", "", { tip: "Save   (Ctrl+S)" }), ctl("wnd[0]/tbar[1]/btn[19]", "GuiButton", "", { tip: "Select Views   (F7)" })]);
  test("Save named in \"button\" is a write: refused with writes off, nothing sent", async () => {
    const r = await serve(toolbar(), { do: "press", button: "btn[11]" });
    expect(r.assessment?.risk).toBe("commit");
    expect(r.verdict?.run).toBe(false);
    expect(r.acts).toEqual([]);
  });
  test("a button that only moves runs", async () => {
    const r = await serve(toolbar(), { do: "press", button: "btn[19]" });
    expect(r.verdict?.run).toBe(true);
    expect(r.acts).toEqual([{ do: "press", id: "wnd[0]/tbar[1]/btn[19]" }]);
  });
});
