/**
 * An action on a control of the main window while a modal popup is open (field test 2026-12-12, F3: FB50, ME23N,
 * SE09, VA02, WE02). SAP GUI scripting took the call, SAP ignored it, and the answer said "select tabpTAB2" while
 * the popup stayed open: agents believed the tab had changed. Web GUI refuses it ("is behind a popup"); now SAP GUI
 * does too, in the same words, naming the popup and its buttons, and nothing reaches SAP GUI. Synthetic screens.
 */
import { describe, expect, test } from "bun:test";
import { asJudged, decide, policyFromEnv } from "../../src/core/guard.js";
import { normalizeAction } from "../../src/core/action.js";
import { type Action, ActionError } from "../../src/core/types.js";
import type { Screen, Transport } from "../../src/sapgui/facts.js";
import { HostError } from "../../src/sapgui/host.js";
import { sapguiSurface } from "../../src/sapgui/index.js";
import { behindPopup } from "../../src/sapgui/popup.js";

const STRIP = "wnd[0]/usr/tabsTABSTRIP_HEAD";
const TBL = "wnd[0]/usr/tblZITEMS";

function screen(popup: "modal" | "amodal" | "none"): Screen {
  const s: Screen = {
    transaction: "ZT50",
    program: "ZPROG",
    screen: "0100",
    language: "EN",
    activeWindow: popup === "none" ? "wnd[0]" : "wnd[1]",
    windows: [
      {
        id: "wnd[0]",
        title: "Synthetic Entry",
        controls: [
          { id: "wnd[0]", type: "GuiMainWindow", name: "wnd[0]", text: "Synthetic Entry" },
          { id: "wnd[0]/tbar[0]/btn[3]", type: "GuiButton", name: "btn[3]", text: "", tip: "Back   (F3)", changeable: true },
          { id: "wnd[0]/usr", type: "GuiUserArea", name: "usr" },
          { id: "wnd[0]/usr/ctxtZFIELD-WAERS", type: "GuiCTextField", name: "ZFIELD-WAERS", text: "", changeable: true },
          { id: "wnd[0]/usr/btnZDETAIL", type: "GuiButton", name: "ZDETAIL", text: "Details", tip: "", changeable: true },
          { id: STRIP, type: "GuiTabStrip", name: "TABSTRIP_HEAD", selectedTab: `${STRIP}/tabpTAB1` },
          { id: `${STRIP}/tabpTAB1`, type: "GuiTab", name: "TAB1", text: "Basic Data", selected: true },
          { id: `${STRIP}/tabpTAB2`, type: "GuiTab", name: "TAB2", text: "Details" },
          { id: "wnd[0]/usr/cntlTREE/shellcont/shell", type: "GuiShell", sub: "Tree", name: "shell" },
          { id: "wnd[0]/usr/cntlGRID/shellcont/shell", type: "GuiShell", sub: "GridView", name: "shell", grid: { cols: ["ZCOL"], rowCount: 3 } } as never,
          { id: "wnd[0]/usr/cmbZKIND", type: "GuiComboBox", name: "ZKIND", key: "A", entries: [["A", "One"], ["B", "Two"]], changeable: true },
          { id: TBL, type: "GuiTableControl", name: "ZITEMS", rowCount: 40, visibleRowCount: 10, firstRow: 0, columns: ["WRBTR"] },
          ...Array.from({ length: 10 }, (_, r) => ({ id: `${TBL}/txtWRBTR[0,${r}]`, type: "GuiTextField", name: "WRBTR", text: "", changeable: true })),
        ],
      },
    ],
  };
  if (popup !== "none")
    s.windows.push({
      id: "wnd[1]",
      title: "Currency Key",
      controls: [
        { id: "wnd[1]", type: popup === "modal" ? "GuiModalWindow" : "GuiMainWindow", name: "wnd[1]", text: "Currency Key" },
        { id: "wnd[1]/usr/ctxtZPOP-WAERS", type: "GuiCTextField", name: "ZPOP-WAERS", text: "", changeable: true },
        { id: "wnd[1]/tbar[0]/btn[0]", type: "GuiButton", name: "btn[0]", text: "", tip: "Continue   (Enter)", changeable: true },
        { id: "wnd[1]/tbar[0]/btn[12]", type: "GuiButton", name: "btn[12]", text: "", tip: "Cancel   (F12)", changeable: true },
      ],
    });
  return s;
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

async function refusal(d: { act(a: Action): Promise<string> }, a: Action): Promise<string> {
  try {
    await d.act(a);
  } catch (e) {
    return e instanceof ActionError ? e.message : `not an ActionError: ${String(e)}`;
  }
  return "acted";
}

const OFF = policyFromEnv({ SAP_WRITE: "off" });

describe("SAP GUI: a control behind a modal popup", () => {
  test("the field test's case: select a tab of the main window with a popup open is refused, the popup named with its buttons", async () => {
    const { d, acts } = await on(screen("modal"));
    const a = normalizeAction({ do: "select", id: "tabsTABSTRIP_HEAD", value: "tabpTAB2" });
    const assessment = await d.assess(a);
    const verdict = decide(OFF, a, assessment, false, false, "window");
    expect(verdict.run).toBe(true);
    const text = await refusal(d, asJudged(a, assessment));
    expect(text).toBe(
      `${STRIP}/tabpTAB2 is behind a popup, so "select" was not done: wnd[1] "Currency Key" (its buttons: wnd[1]/tbar[0]/btn[0] "Continue (Enter)", wnd[1]/tbar[0]/btn[12] "Cancel (F12)") is open and SAP takes nothing in the window behind it. Answer the popup first.`,
    );
    expect(acts).toEqual([]);
  });

  const behind: [string, Action][] = [
    ["select a tab", { do: "select", id: `${STRIP}/tabpTAB2` }],
    ["press a button", { do: "press", id: "wnd[0]/usr/btnZDETAIL" }],
    ["click a button by its short id", { do: "click", id: "btnZDETAIL" }],
    ["set a field", { do: "set", id: "wnd[0]/usr/ctxtZFIELD-WAERS", value: "EUR" }],
    ["value help", { do: "f4", id: "wnd[0]/usr/ctxtZFIELD-WAERS" }],
    ["a tree node", { do: "tree", id: "wnd[0]/usr/cntlTREE/shellcont/shell", node: "1" }],
    ["a grid cell", { do: "grid", id: "wnd[0]/usr/cntlGRID/shellcont/shell", row: 0, col: "ZCOL" }],
    ["choose a dropdown entry", { do: "combo", id: "wnd[0]/usr/cmbZKIND", key: "B" }],
    ["the main window's toolbar", { do: "press", id: "wnd[0]/tbar[0]/btn[3]" }],
    ["a grid's toolbar button", { do: "toolbar", id: "wnd[0]/usr/cntlGRID/shellcont/shell", button: "&DETAIL" }],
    ["a table cell in view", { do: "set", id: TBL, row: 2, col: "WRBTR", value: "1" }],
    ["a table cell out of view, before it is scrolled to", { do: "set", id: TBL, row: 25, col: "WRBTR", value: "1" }],
    ["a table row", { do: "select", id: TBL, row: 25 }],
  ];
  for (const [name, a] of behind)
    test(`${name} in wnd[0] is refused and not sent`, async () => {
      const { d, acts } = await on(screen("modal"));
      const text = await refusal(d, a);
      expect(text).toContain("is behind a popup");
      expect(text).toContain('wnd[1] "Currency Key"');
      expect(acts).toEqual([]);
    });

  test("okcode with a popup open is refused: the command field of wnd[0] is behind it, and nothing is sent", async () => {
    const { d, acts } = await on(screen("modal"));
    const a = normalizeAction({ do: "okcode", value: "/nVA03" });
    const assessment = await d.assess(a);
    expect(decide(OFF, a, assessment, false, false, "window").run).toBe(true);
    const text = await refusal(d, asJudged(a, assessment));
    expect(text).toStartWith('The command field is behind a popup, so okcode /nVA03 was not run: wnd[1] "Currency Key" (its buttons:');
    expect(text).toContain("Answer or close the popup first");
    expect(acts).toEqual([]);
  });

  test("okcode with no popup, or an amodal window in front, is sent", async () => {
    for (const p of ["none", "amodal"] as const) {
      const { d, acts } = await on(screen(p));
      await d.act({ do: "okcode", value: "/nVA03" });
      expect(acts).toEqual([{ do: "okcode", value: "/nVA03" }]);
    }
  });

  test("the popup's own controls are acted on", async () => {
    const { d, acts } = await on(screen("modal"));
    await d.act({ do: "set", id: "wnd[1]/usr/ctxtZPOP-WAERS", value: "EUR" });
    await d.act({ do: "press", id: "wnd[1]/tbar[0]/btn[0]" });
    expect(acts).toEqual([
      { do: "set", id: "wnd[1]/usr/ctxtZPOP-WAERS", value: "EUR" },
      { do: "press", id: "wnd[1]/tbar[0]/btn[0]" },
    ]);
  });

  test("a dropdown of the main window asked for its entries sends nothing and still answers", async () => {
    const { d, acts } = await on(screen("modal"));
    expect(await d.act({ do: "combo", id: "wnd[0]/usr/cmbZKIND" })).toContain("2 entries");
    expect(acts).toEqual([]);
  });

  test("with no popup open, and with an amodal window in front, the main window is acted on", async () => {
    for (const p of ["none", "amodal"] as const) {
      const { d, acts } = await on(screen(p));
      await d.act({ do: "select", id: `${STRIP}/tabpTAB2` });
      expect(acts).toEqual([{ do: "select", id: `${STRIP}/tabpTAB2` }]);
    }
  });

  test("behindPopup: a full session id, and an id no window lists (a menu entry) by its window", () => {
    const s = screen("modal");
    expect(behindPopup(s, "/app/con[0]/ses[0]/wnd[0]/usr/btnZDETAIL", "press")).toStartWith("wnd[0]/usr/btnZDETAIL is behind a popup");
    expect(behindPopup(s, "wnd[0]/mbar/menu[0]/menu[1]", "select")).toContain("is behind a popup");
    expect(behindPopup(s, "wnd[1]/tbar[0]/btn[0]", "press")).toBeUndefined();
    expect(behindPopup(screen("none"), "wnd[0]/usr/btnZDETAIL", "press")).toBeUndefined();
  });
});
