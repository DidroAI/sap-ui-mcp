/**
 * SAP GUI scripting: the wrong verb on a control (0.8.3 release check). A press on a grid or a tree answered "use
 * select for a tab or a menu entry, set for a field", and the next call guessed again; "check" on a table's text
 * cell (MM02's Select View(s), 7 failed calls) or on the table itself (MIRO's items, 4) said only "not a checkbox".
 * Now the answer gives the call that works, a click on a tree's node selects it, and "check" on a table's text cell
 * selects its row where the table has a row selector. The guard judges what is acted on. Synthetic screens.
 */
import { describe, expect, test } from "bun:test";
import { asJudged, decide, policyFromEnv } from "../../../src/guard/guard.js";
import { normalizeAction } from "../../../src/guard/action.js";
import type { Action } from "../../../src/core/types.js";
import type { Control, Screen, Transport } from "../../../src/surfaces/sapgui/facts.js";
import { HostError } from "../../../src/surfaces/sapgui/host.js";
import { sapguiSurface } from "../../../src/surfaces/sapgui/index.js";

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
  test("a grid: the grid call with row and col, the one that selects a column, and its toolbar", async () => {
    const r = await serve(shells(), { do: "click", id: "cntlGRID1/shell", col: "VBAP_NETWR" });
    expect(r.error).toBe('wnd[0]/usr/cntlGRID1/shellcont/shell is a grid: {"do":"grid","id":"wnd[0]/usr/cntlGRID1/shellcont/shell","how":"cell","row":0,"col":"<column id>"} puts the cursor on a cell ("how":"select" selects the row, or the column with no "row"; "double" opens it); a button of its toolbar: {"do":"toolbar","id":"wnd[0]/usr/cntlGRID1/shellcont/shell","button":"<button id>"}.');
    expect(r.acts).toEqual([]);
  });
  test("a tree without a node: the tree call", async () => {
    const r = await serve(shells(), { do: "press", id: "shell[1]" });
    expect(r.error).toContain('is a tree: {"do":"tree","id":"wnd[0]/usr/shell/shellcont[1]/shell[1]","how":"select","node":"<key or text>"}');
    expect(r.acts).toEqual([]);
  });
});

describe("press or click on a radio button, a menu entry or a field: run as what the control takes (select, focus)", () => {
  test("a radio button is selected, judged as that select", async () => {
    for (const verb of ["press", "click"]) {
      const r = await serve(shells(), { do: verb, id: "radPVBOFF" });
      expect(r.assessment?.risk).toBe("navigate");
      expect(r.verdict?.run).toBe(true);
      expect(r.acts).toEqual([{ do: "select", id: "wnd[0]/usr/radPVBOFF" }]);
    }
  });
  test("a field that takes input gets the cursor (focus), judged as that focus", async () => {
    const s = () => screen([ctl("wnd[0]/usr/ctxtRF02D-KUNNR", "GuiCTextField", "", { changeable: true }), ctl("wnd[0]/usr/txtDM07I-MAKTX", "GuiTextField", "", { changeable: true })]);
    for (const [verb, id, full] of [["press", "ctxtRF02D-KUNNR", "wnd[0]/usr/ctxtRF02D-KUNNR"], ["click", "txtDM07I-MAKTX", "wnd[0]/usr/txtDM07I-MAKTX"]] as const) {
      const r = await serve(s, { do: verb, id });
      expect(r.assessment?.risk).toBe("read");
      expect(r.verdict?.run).toBe(true);
      expect(r.acts).toEqual([{ do: "focus", id: full }]);
    }
  });
  test("a label or a read-only text keeps its refusal: a click there fires a hotspot", async () => {
    const s = () => screen([ctl("wnd[0]/usr/txtKNA1-NAME1", "GuiTextField", "Example", { changeable: false }), ctl("wnd[0]/usr/lblKUNNR", "GuiLabel", "Customer")]);
    for (const id of ["txtKNA1-NAME1", "lblKUNNR"]) {
      const r = await serve(s, { do: "click", id });
      expect(r.error).toContain("not a button");
      expect(r.acts).toEqual([]);
    }
  });
});

describe("press on a menu entry: run as its select, still judged by the entry (assessMenu)", () => {
  const menus = { "wnd[0]/mbar/menu[1]": "Goto", "wnd[0]/mbar/menu[1]/menu[3]": "Overview", "wnd[0]/mbar/menu[0]": "Document", "wnd[0]/mbar/menu[0]/menu[5]": "Save" };
  test("press and click run as the select of the entry, with writes off", async () => {
    for (const verb of ["press", "click", "select"]) {
      const r = await serve(shells(), { do: verb, id: "wnd[0]/mbar/menu[1]/menu[3]" }, menus);
      expect(r.error).toBeUndefined();
      expect(r.verdict?.run).toBe(true);
      expect(r.acts).toEqual([{ do: "select", id: "wnd[0]/mbar/menu[1]/menu[3]" }]);
    }
  });
  test("an entry that saves stays refused with writes off, pressed or selected: nothing is sent", async () => {
    for (const verb of ["press", "click", "select"]) {
      const r = await serve(shells(), { do: verb, id: "wnd[0]/mbar/menu[0]/menu[5]" }, menus);
      expect(r.assessment?.risk).toBe("commit");
      expect(r.verdict?.run).toBe(false);
      expect(r.acts).toEqual([]);
    }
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
  test("the table with row and col: that cell's checkbox is ticked (P2P-04), judged as the check it is", async () => {
    for (const col of ["1", "DRSEG-EREKZ", "Final Invoice"]) {
      const r = await serve(items(), { do: "check", id: "tblSAPLMR1MTC_MR1M", row: 0, col, value: true });
      expect(r.error).toBeUndefined();
      expect(r.assessment?.risk).toBe("navigate");
      expect(r.verdict?.run).toBe(true);
      expect(r.acts).toEqual([{ do: "check", id: "wnd[0]/usr/tblSAPLMR1MTC_MR1M/chkDRSEG-EREKZ[1,0]", value: true }]);
    }
  });
  test("the checkbox column's id with a row: that row's box is ticked (P2P-04 S/4)", async () => {
    const r = await serve(items(), { do: "check", id: "chkDRSEG-EREKZ", row: 1 });
    expect(r.error).toBeUndefined();
    expect(r.verdict?.run).toBe(true);
    expect(r.acts).toEqual([{ do: "check", id: "wnd[0]/usr/tblSAPLMR1MTC_MR1M/chkDRSEG-EREKZ[1,1]", value: true }]);
  });
  test("the table with row and a text column: the answer still names the row's checkbox, nothing is sent", async () => {
    const r = await serve(items(), { do: "check", id: "tblSAPLMR1MTC_MR1M", row: 0, col: "0", value: true });
    expect(r.error).toBe('wnd[0]/usr/tblSAPLMR1MTC_MR1M/txtDRSEG-WRBTR[0,0] is a GuiTextField, not a checkbox: {"do":"check","id":"chkDRSEG-EREKZ[1,0]"} (Final Invoice).');
    expect(r.acts).toEqual([]);
  });
  test("Select View(s): click, press and select on a view's text select its row, judged as that row select", async () => {
    for (const verb of ["click", "press", "select"]) {
      const r = await serve(views(), { do: verb, id: "tblSAPLMGMMTC_VIEW[0,2]" });
      expect(r.error).toBeUndefined();
      expect(r.assessment?.risk).toBe("navigate");
      expect(r.verdict?.run).toBe(true);
      expect(r.acts).toEqual([{ do: "selectrow", id: "wnd[1]/usr/tblSAPLMGMMTC_VIEW", row: 2, value: true }]);
    }
  });
  test("Select View(s) scrolled down: the row is counted from the table's first row", async () => {
    const s = views();
    const t = s.windows[1]?.controls.find((c) => c.type === "GuiTableControl");
    if (t) Object.assign(t, { firstRow: 4, rowCount: 8 });
    const r = await serve(s, { do: "click", id: "txtMSICHTAUSW-DYTXT[0,1]" });
    expect(r.acts).toEqual([{ do: "selectrow", id: "wnd[1]/usr/tblSAPLMGMMTC_VIEW", row: 5, value: true }]);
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

const ON = policyFromEnv({ SAP_WRITE: "on" });

/** VL02N-like toolbar: Post Goods Issue on Shift+F8 (vkey 20), Display Log on F5. */
function goodsIssue(): Screen {
  return screen([
    ctl("wnd[0]/tbar[1]/btn[20]", "GuiButton", "Post Goods Issue", { tip: "Post Goods Issue   (Shift+F8)" }),
    ctl("wnd[0]/tbar[1]/btn[5]", "GuiButton", "Display Log", { tip: "Display Log   (F5)" }),
    ctl("wnd[0]/tbar[1]/btn[6]", "GuiButton", "Pick Items", { tip: "Pick Items   (F6)" }),
    ctl("wnd[0]/tbar[1]/btn[7]", "GuiButton", "Pick Items", { tip: "Pick Items   (F7)" }),
  ]);
}

describe("keys by the names an agent writes: F13 to F24, and a button's text", () => {
  test("F20 is vkey 20 (Shift+F8), judged as the button on it", async () => {
    const off = await serve(goodsIssue(), { do: "key", key: "F20" });
    expect(off.assessment?.risk).toBe("commit");
    expect(off.acts).toEqual([]);
    const { d, acts } = await on(goodsIssue());
    const a = normalizeAction({ do: "key", key: "F20" });
    const verdict = decide(ON, a, await d.assess(a), false, false, "window");
    expect(verdict.run).toBe(true);
    await d.act(asJudged(a, await d.assess(a)));
    expect(acts).toEqual([{ do: "key", key: 20 }]);
  });
  test("F13 is vkey 13 and F24 vkey 24", async () => {
    const { vkeyNumber } = await import("../../../src/core/sapgui-keys.js");
    expect([vkeyNumber("F13"), vkeyNumber("f24"), vkeyNumber("F25")]).toEqual([13, 24, undefined]);
  });
  test("a key that is a button's text presses that button, judged as that press", async () => {
    const off = await serve(goodsIssue(), { do: "key", key: "Post Goods Issue" });
    expect(off.assessment?.risk).toBe("commit");
    expect(off.assessment?.reason).toContain("Post Goods Issue");
    expect(off.acts).toEqual([]);
    const { d, acts } = await on(goodsIssue());
    const a = normalizeAction({ do: "key", key: "Post Goods Issue" });
    const judged = await d.assess(a);
    expect(decide(ON, a, judged, false, false, "window").run).toBe(true);
    await d.act(asJudged(a, judged));
    expect(acts).toEqual([{ do: "press", id: "wnd[0]/tbar[1]/btn[20]" }]);
    const safe = await serve(goodsIssue(), { do: "key", key: "display log" });
    expect(safe.verdict?.run).toBe(true);
    expect(safe.acts).toEqual([{ do: "press", id: "wnd[0]/tbar[1]/btn[5]" }]);
  });
  test("a text two buttons have, or none, is still no key: nothing is sent", async () => {
    for (const key of ["Pick Items", "Release Order"]) {
      const r = await serve(goodsIssue(), { do: "key", key });
      expect(r.error).toContain("is not a key of SAP GUI");
      expect(r.acts).toEqual([]);
    }
  });
});

// Campaign REP-01 on SAP GUI, in the 0.8.4, M5 and 0.9.0 checks (SAP-219): {"do":"toolbar","id":"cntlGRID1/shell",
// "button":"Total"} on a full-screen list. Its grid has no toolbar: the list's functions are the screen's buttons, and
// "Total" is btn[30]. 0.8.4 and M5 refused it as a write ("not known to be safe"); 0.9.0 answered with the press to send
// (#337), a failed call. Now the call is the press of that screen button when that press is a read or a move: judged as
// that press, and sent as it. A screen button that may write keeps #337's answer with writes off and on: the server does
// not send a write to another control than the one the agent named (PR #353 review).

/** A full-screen list as REP-01's: a grid with no toolbar of its own (or `own`), under the screen's buttons. */
function fullScreenList(own?: Control["buttons"], more: Control[] = []): Screen {
  return screen([
    ctl("wnd[0]/tbar[0]/btn[11]", "GuiButton", "", { tip: "Save   (Ctrl+S)" }),
    ctl("wnd[0]/tbar[1]/btn[28]", "GuiButton", "Sort in Ascending...", { tip: "Sort in Ascending Order   (Ctrl+F4)" }),
    ctl("wnd[0]/tbar[1]/btn[30]", "GuiButton", "Total", { tip: "Total   (Ctrl+F6)" }),
    ctl("wnd[0]/tbar[1]/btn[14]", "GuiButton", "Delete", { tip: "Delete   (Shift+F2)" }),
    ...more,
    ctl("wnd[0]/usr/cntlGRID1/shellcont/shell", "GuiShell", "", { sub: "GridView", ...(own ? { buttons: own } : {}) }),
  ]);
}

describe("a button of the screen named as a button of a grid's toolbar: the press of that button, judged as that press", () => {
  const GRID = "wnd[0]/usr/cntlGRID1/shellcont/shell";
  const TOTAL = "wnd[0]/tbar[1]/btn[30]";

  test('REP-01: "Total" on the grid of a full-screen list is the press of the screen\'s btn[30], and runs with writes off', async () => {
    const r = await serve(fullScreenList(), { do: "toolbar", id: "cntlGRID1/shell", button: "Total" });
    expect(r.error).toBeUndefined();
    expect([r.assessment?.risk, r.verdict?.run]).toEqual(["navigate", true]);
    expect(r.acts).toEqual([{ do: "press", id: TOTAL }]);
    expect(r.answer).toContain(TOTAL);
    expect(r.answer).toContain('the screen\'s button "Total"');
  });

  test("by its text in any case, with its key, by its tooltip without \"...\", or by its id; the grid by its full id", async () => {
    for (const button of ["total", "Total (Ctrl+F6)", "btn[30]", TOTAL]) {
      const r = await serve(fullScreenList(), { do: "toolbar", id: GRID, button });
      expect([button, r.error, r.verdict?.run, r.acts]).toEqual([button, undefined, true, [{ do: "press", id: TOTAL }]]);
    }
    const sort = await serve(fullScreenList(), { do: "toolbar", id: GRID, button: "Sort in Ascending Order" });
    expect([sort.verdict?.run, sort.acts]).toEqual([true, [{ do: "press", id: "wnd[0]/tbar[1]/btn[28]" }]]);
  });

  test("a screen button that writes is never pressed in the grid's place: the answer gives its press, nothing is sent, with writes off and on", async () => {
    // PR #353 review: an editable grid's own row delete is tipped "Delete Row" (&LOCAL&DELETE_ROW); "Delete" on it named
    // the screen's Delete, which may delete the whole document. Only a press judged a read stands in for the call.
    const editable = [{ id: "&LOCAL&DELETE_ROW", text: "", tip: "Delete Row", type: "Button" }];
    for (const [button, id, own] of [
      ["Save", "wnd[0]/tbar[0]/btn[11]", undefined],
      ["Delete", "wnd[0]/tbar[1]/btn[14]", undefined],
      ["Delete", "wnd[0]/tbar[1]/btn[14]", editable],
    ] as const) {
      const answer = `"${button}" is a button of the screen, not of the toolbar of "cntlGRID1/shell". Press it: {"do":"press","id":"${id}"}.`;
      const r = await serve(fullScreenList(own ? [...own] : undefined), { do: "toolbar", id: "cntlGRID1/shell", button });
      expect([button, r.error, r.acts]).toEqual([button, answer, []]);
      // With writes on, the same answer: the server does not pick the write in the agent's place.
      const { d, acts } = await on(fullScreenList(own ? [...own] : undefined));
      const a = normalizeAction({ do: "toolbar", id: "cntlGRID1/shell", button });
      await expect(d.assess(a)).rejects.toThrow(answer);
      expect(acts).toEqual([]);
      // The press the answer gives is judged as a write, and with writes on it is sent as the agent wrote it.
      const press = await serve(fullScreenList(), { do: "press", id });
      expect([press.assessment?.risk, press.verdict?.run, press.acts]).toEqual(["commit", false, []]);
      // The judged form of the call (the button's id, named by itself) is no way around it either.
      const named = normalizeAction({ do: "toolbar", id, button });
      await expect(d.assess(named)).rejects.toThrow(`"${id}" is a button of the screen, not a grid's or a tree's toolbar. Press it: {"do":"press","id":"${id}"}.`);
      expect(acts).toEqual([]);
    }
  });

  test("an entry of a menu (\"value\") on a screen button that has none: the answer gives the press, nothing is sent", async () => {
    const r = await serve(fullScreenList(), { do: "toolbar", id: "cntlGRID1/shell", button: "Total", value: "Subtotals" });
    expect(r.error).toBe('"Total" is a button of the screen, not of the toolbar of "cntlGRID1/shell". Press it: {"do":"press","id":"wnd[0]/tbar[1]/btn[30]"}.');
    expect(r.acts).toEqual([]);
  });

  test("the grid's own toolbar has a button of that text: judged and pressed as the grid's, as before", async () => {
    const own = [{ id: "&MB_SUM", text: "Total", tip: "Total", type: "Button" }, { id: "ZPOST", text: "Post", tip: "Post", type: "Button" }];
    const r = await serve(fullScreenList(own), { do: "toolbar", id: "cntlGRID1/shell", button: "Total" });
    expect(r.error).toBeUndefined();
    expect(r.verdict?.run).toBe(true);
    expect(r.acts).toEqual([{ do: "toolbar", id: GRID, button: "&MB_SUM" }]);
    // Its own button that writes stays a refused write, by its text and by its id.
    for (const button of ["Post", "ZPOST"]) {
      const post = await serve(fullScreenList(own), { do: "toolbar", id: "cntlGRID1/shell", button });
      expect([button, post.assessment?.risk, post.verdict?.run, post.acts]).toEqual([button, "commit", false, []]);
    }
  });

  test("two of the grid's own buttons have the text: not the screen's button, refused as before", async () => {
    const twice = [{ id: "ZSUM1", text: "Total", tip: "", type: "Button" }, { id: "ZSUM2", text: "", tip: "Total", type: "Button" }];
    const r = await serve(fullScreenList(twice), { do: "toolbar", id: "cntlGRID1/shell", button: "Total" });
    expect([r.error, r.assessment?.risk, r.verdict?.run, r.acts]).toEqual([undefined, "commit", false, []]);
  });

  test("a text two buttons of the screen have: refused as before, nothing is sent", async () => {
    const two = fullScreenList(undefined, [ctl("wnd[0]/usr/btnZTOTAL", "GuiButton", "Total")]);
    const r = await serve(two, { do: "toolbar", id: "cntlGRID1/shell", button: "Total" });
    expect([r.error, r.assessment?.risk, r.verdict?.run, r.acts]).toEqual([undefined, "commit", false, []]);
  });

  test("a name written as a function code is a toolbar's own, never a screen button's text: judged as before", async () => {
    const refused = await serve(fullScreenList(), { do: "toolbar", id: "cntlGRID1/shell", button: "TOTAL" });
    expect([refused.error, refused.assessment?.risk, refused.verdict?.run, refused.acts]).toEqual([undefined, "commit", false, []]);
    // A code known to be safe is sent to the grid as it was (a recording's toolbar step names its button by its code).
    const find = fullScreenList(undefined, [ctl("wnd[0]/tbar[1]/btn[71]", "GuiButton", "&FIND")]);
    const r = await serve(find, { do: "toolbar", id: "cntlGRID1/shell", button: "&FIND" });
    expect([r.error, r.verdict?.run, r.acts]).toEqual([undefined, true, [{ do: "toolbar", id: "wnd[0]/usr/cntlGRID1/shellcont/shell", button: "&FIND" }]]);
  });

  test("a button of another window is not named: refused as before", async () => {
    const s = screen([ctl(GRID, "GuiShell", "", { sub: "GridView" })], [ctl("wnd[1]/tbar[0]/btn[30]", "GuiButton", "Total")]);
    s.activeWindow = "wnd[0]";
    const r = await serve(s, { do: "toolbar", id: GRID, button: "Total" });
    expect([r.error, r.assessment?.risk, r.verdict?.run, r.acts]).toEqual([undefined, "commit", false, []]);
  });

  test("the judged call as the server acts on it (the screen button's id with its name) presses that button; another name on it gets the answer", async () => {
    const r = await serve(fullScreenList(), { do: "toolbar", id: TOTAL, button: "Total" });
    expect([r.error, r.verdict?.run, r.acts]).toEqual([undefined, true, [{ do: "press", id: TOTAL }]]);
    const other = await serve(fullScreenList(), { do: "toolbar", id: TOTAL, button: "Save" });
    expect(other.error).toContain("is a button of the screen, not a grid's or a tree's toolbar");
    expect(other.acts).toEqual([]);
  });
});

// 0.9.1 check, F4: with writes on, {"do":"toolbar","id":"cntlGRID1/shell","button":"Delete"} on VA05's list (no button
// "Delete" on its grid, which has no toolbar, nor on the screen) went to SAP GUI, which refused it with no text: the
// answer was "SAP GUI refused: ". With writes off it was refused as a write, and the user was asked to press "Delete".

/** VA05's list as the check saw it: a grid with no toolbar of its own (or `own`), under the screen's buttons. */
function va05(own?: Control["buttons"]): Screen {
  return screen([
    ctl("wnd[0]/tbar[0]/btn[3]", "GuiButton", "", { tip: "Back   (F3)" }),
    ctl("wnd[0]/tbar[0]/btn[11]", "GuiButton", "", { tip: "Save   (Ctrl+S)", changeable: false }),
    ctl("wnd[0]/tbar[0]/btn[86]", "GuiButton", "", { tip: "Print   (Ctrl+P)" }),
    ctl("wnd[0]/tbar[0]/btn[418]", "GuiButton", "", { tip: "Create New Session" }),
    ctl("wnd[0]/tbar[1]/btn[30]", "GuiButton", "Total", { tip: "Total   (Ctrl+F6)" }),
    ctl("wnd[0]/usr/cntlGRID1/shellcont/shell", "GuiShell", "", { sub: "GridView", ...(own ? { buttons: own } : {}) }),
  ]);
}

describe("a toolbar button no button of the grid and none of the screen has: nothing is sent, and the answer names the buttons", () => {
  const GRID = "wnd[0]/usr/cntlGRID1/shellcont/shell";
  const SCREEN = "The screen's: Total {btn[30]}, Back {btn[3]}, Print {btn[86]} ({\"do\":\"press\",\"id\":\"<id>\"}).";

  test("a name written as a text: the same answer with writes off and on, and nothing reaches SAP GUI", async () => {
    const answer = `No button "Delete" on cntlGRID1/shell or on the screen: nothing was sent. Its toolbar: none. ${SCREEN}`;
    const off = await serve(va05(), { do: "toolbar", id: "cntlGRID1/shell", button: "Delete" });
    expect([off.error, off.acts]).toEqual([answer, []]);
    const { d, acts } = await on(va05());
    await expect(d.assess(normalizeAction({ do: "toolbar", id: "cntlGRID1/shell", button: "Delete" }))).rejects.toThrow(answer);
    expect(acts).toEqual([]);
    // With an entry of a menu too, and on a grid whose own toolbar has other buttons: those are named with their call.
    const own = [{ id: "&DETAIL", text: "", tip: "Details", type: "Button" }, { id: "&MB_EXPORT", text: "Export", tip: "Export", type: "Menu" }];
    const r = await serve(va05(own), { do: "toolbar", id: GRID, button: "Delete", value: "Row" });
    expect([r.error, r.acts]).toEqual([`No button "Delete" on ${GRID} or on the screen: nothing was sent. Its toolbar: Details {&DETAIL}, Export {&MB_EXPORT} ({"do":"toolbar","id":"${GRID}","button":"<id>"}). ${SCREEN}`, []]);
    // A long toolbar: the first 20 buttons the transaction offers, and how many more the view shows.
    const many = va05();
    many.windows[0]?.controls.push(...Array.from({ length: 24 }, (_, i) => ctl(`wnd[0]/tbar[1]/btn[${40 + i}]`, "GuiButton", `Function ${i}`)));
    const long = await serve(many, { do: "toolbar", id: "cntlGRID1/shell", button: "Delete" });
    expect(long.error).toContain("Total {btn[30]}, Function 0 {btn[40]}, ");
    expect(long.error).toContain("Function 18 {btn[58]}, and 7 more (sap_look shows them)");
    expect(long.error).not.toContain("Function 19");
  });

  test("other ways, as before: the grid's own button and the screen's button by that name, a code, two buttons with the name", async () => {
    // The grid's own "Delete Row": judged as that button, a write, refused with writes off and sent with writes on.
    const rows = [{ id: "&LOCAL&DELETE_ROW", text: "", tip: "Delete Row", type: "Button" }];
    const own = await serve(va05(rows), { do: "toolbar", id: "cntlGRID1/shell", button: "Delete Row" });
    expect([own.error, own.assessment?.risk, own.verdict?.run, own.acts]).toEqual([undefined, "commit", false, []]);
    const { d, acts } = await on(va05(rows));
    const a = normalizeAction({ do: "toolbar", id: "cntlGRID1/shell", button: "Delete Row" });
    const judged = await d.assess(a);
    expect(decide(ON, a, judged, false, false, "window").run).toBe(true);
    await d.act(asJudged(a, judged));
    expect(acts).toEqual([{ do: "toolbar", id: GRID, button: "&LOCAL&DELETE_ROW" }]);
    // A screen button "Delete": #337's answer with its press (fullScreenList has one).
    expect((await serve(fullScreenList(), { do: "toolbar", id: "cntlGRID1/shell", button: "Delete" })).error).toBe('"Delete" is a button of the screen, not of the toolbar of "cntlGRID1/shell". Press it: {"do":"press","id":"wnd[0]/tbar[1]/btn[14]"}.');
    // A name written as a function code: judged by the code as before (a grid takes a code its toolbar does not list).
    const code = await serve(va05(), { do: "toolbar", id: "cntlGRID1/shell", button: "DELETE" });
    expect([code.error, code.assessment?.risk, code.verdict?.run, code.acts]).toEqual([undefined, "commit", false, []]);
    // A greyed-out screen button still has its name: no answer that it is not there.
    const save = await serve(va05(), { do: "toolbar", id: "cntlGRID1/shell", button: "Save" });
    expect(save.error ?? "").not.toContain("No button");
    expect(save.acts).toEqual([]);
  });

  test("with writes on, a code SAP GUI refuses with no text: the answer says the grid has no such button, and names the buttons", async () => {
    const { d, acts } = await on(va05(), {}, () => {
      throw new HostError("");
    });
    const a = normalizeAction({ do: "toolbar", id: "cntlGRID1/shell", button: "&DELETE" });
    const judged = await d.assess(a);
    expect(decide(ON, a, judged, false, false, "window").run).toBe(true);
    await expect(d.act(asJudged(a, judged))).rejects.toThrow(`No button "&DELETE" on ${GRID}: SAP GUI refused the press, so nothing was pressed. Its toolbar: none. ${SCREEN}`);
    expect(acts).toEqual([{ do: "toolbar", id: GRID, button: "&DELETE" }]);
    // A button the grid has, refused by SAP GUI: SAP GUI's words, as before.
    const has = await on(va05([{ id: "&DELETE", text: "Delete", tip: "", type: "Button" }]), {}, () => {
      throw new HostError("");
    });
    const b = normalizeAction({ do: "toolbar", id: "cntlGRID1/shell", button: "&DELETE" });
    await expect(has.d.act(asJudged(b, await has.d.assess(b)))).rejects.toThrow(/^SAP GUI refused: $/);
  });

  // PR #363 review: a tree named in place of the toolbar control beside it (CJ20N, SE80) was told the button was
  // nowhere on the screen. The other toolbar's call is given; nothing is sent, with writes off and on.
  test("a button of another toolbar control: its call, and nothing is sent; with none, the other toolbars are named", async () => {
    const TOOLBAR = "wnd[0]/usr/cntlTOOLBAR/shellcont/shell";
    const tools = [{ id: "FIND", text: "Find", tip: "Find", type: "Button" }, { id: "EXPAND_ALL", text: "", tip: "Expand All", type: "Button" }];
    const tree = () => screen([ctl("wnd[0]/tbar[0]/btn[3]", "GuiButton", "", { tip: "Back   (F3)" }), ctl(TOOLBAR, "GuiShell", "", { sub: "Toolbar", buttons: tools }), ctl("wnd[0]/usr/cntlTREE/shellcont/shell", "GuiShell", "", { sub: "Tree" })]);
    for (const [button, id] of [["Find", "FIND"], ["Expand All", "EXPAND_ALL"]]) {
      const answer = `No button "${button}" on cntlTREE/shellcont/shell: nothing was sent. Another toolbar has it: {"do":"toolbar","id":"${TOOLBAR}","button":"${id}"}.`;
      const off = await serve(tree(), { do: "toolbar", id: "cntlTREE/shellcont/shell", button });
      expect([off.error, off.acts]).toEqual([answer, []]);
      const { d, acts } = await on(tree());
      await expect(d.assess(normalizeAction({ do: "toolbar", id: "cntlTREE/shellcont/shell", button }))).rejects.toThrow(answer);
      expect(acts).toEqual([]);
      // The call given is judged as that toolbar's button, as before.
      const given = await serve(tree(), { do: "toolbar", id: TOOLBAR, button: id });
      expect([given.error, given.verdict?.run, given.acts]).toEqual([undefined, true, [{ do: "toolbar", id: TOOLBAR, button: id }]]);
    }
    // An entry of a menu goes with the call.
    expect((await serve(tree(), { do: "toolbar", id: "cntlTREE/shellcont/shell", button: "Find", value: "Next" })).error).toContain(`{"do":"toolbar","id":"${TOOLBAR}","button":"FIND","value":"Next"}`);
    // A name no control has: the answer names the other toolbars, whose buttons the view lists.
    const none = await serve(tree(), { do: "toolbar", id: "cntlTREE/shellcont/shell", button: "Delete" });
    expect([none.error, none.acts]).toEqual([`No button "Delete" on cntlTREE/shellcont/shell or on the screen: nothing was sent. Its toolbar: none. The screen's: Back {btn[3]} ({"do":"press","id":"<id>"}). Other toolbars: ${TOOLBAR} (sap_look shows their buttons).`, []]);
    // The toolbar control's own button, named on it: judged and sent as before.
    expect((await serve(tree(), { do: "toolbar", id: TOOLBAR, button: "Find" })).acts).toEqual([{ do: "toolbar", id: TOOLBAR, button: "FIND" }]);
  });
});

describe("a tree's item by \"how\" item, click or cell with \"col\"; a wrong \"how\" gives the call", () => {
  const tree = () => screen([ctl("wnd[0]/usr/cntlTREE_CONTAINER/shellcont/shell", "GuiShell", "", { sub: "Tree" })]);
  test("how item, click or cell with col runs as the item click it is without how", async () => {
    for (const how of ["item", "click", "cell"]) {
      const r = await serve(tree, { do: "tree", id: "cntlTREE_CONTAINER/shellcont/shell", node: "N1", col: "2", how });
      expect(r.error).toBeUndefined();
      expect(r.verdict?.run).toBe(true);
      expect(r.acts).toEqual([{ do: "tree", id: "wnd[0]/usr/cntlTREE_CONTAINER/shellcont/shell", node: "N1", how: "double", col: "2" }]);
      expect(r.answer).toContain("tree item 2 of node N1");
    }
  });
  test("another how: the answer gives the item call, with no how", async () => {
    const r = await serve(tree, { do: "tree", id: "cntlTREE_CONTAINER/shellcont/shell", node: "N1", how: "open" });
    expect(r.error).toContain('{"do":"tree","id":"wnd[0]/usr/cntlTREE_CONTAINER/shellcont/shell","node":"N1","col":"2"}');
    expect(r.acts).toEqual([]);
  });
});

describe("COM's 'disconnected' error: said as what it is, not as a refusal", () => {
  test("the control went away with the screen: the step may have reached SAP, so look before sending it again", async () => {
    const r = await serve(goodsIssue(), { do: "press", id: "btn[5]" }, {}, () => {
      throw new HostError("The object invoked has disconnected from its clients.");
    });
    // The screen may have changed because of this very step (a press that posts): never told to send it again unseen.
    expect(r.error).toBe("SAP GUI lost the control when the screen changed, and the step may have reached SAP: look (sap_look) before you send it again.");
  });
});
