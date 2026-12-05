/**
 * Ids the other surfaces take and the tool's description gives, which the DIAG method refused (Haiku runs,
 * 2026-11-25, about 20 wasted steps in 6 runs): "btn[N]" is function key N ("press id ... btn[N] is
 * function key N"), also as a scripting path (wnd[0]/tbar[1]/btn[5]); a toolbar button by its text with
 * the key the view prints after it ("Display Document (F2)"); a tab by its text ("Administration").
 */
import { describe, expect, test } from "bun:test";
import type { DiagScreen, DiagWindow } from "../../src/diag/index.js";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { tabKey } from "../../src/sapgui/keys.js";
import { assessDiag, resolveTarget } from "../../src/sapgui-diag/index.js";
import { planPlain } from "../../src/sapgui-diag/plan.js";
import { fakeDriver, sent } from "./fake-driver.js";

const w = {
  index: 0,
  modal: false,
  title: "Display Outbound Delivery 80015432: Overview",
  program: "SAPMV50A",
  dynpro: "1000",
  guiStatus: "",
  guiStatusProgram: "",
  size: { rows: 20, cols: 156 },
  menus: [],
  toolbar: [
    { vkey: 2, key: "F2", text: "Display Document", tooltip: "", icon: "", enabled: true },
    { vkey: 5, key: "F5", text: "", tooltip: "Header Details", icon: "", enabled: true },
  ],
  keys: [
    { vkey: 3, key: "F3", text: "Back", tooltip: "", icon: "", enabled: true },
    { vkey: 11, key: "Ctrl+S", text: "Save", tooltip: "", icon: "", enabled: true },
    { vkey: 13, key: "Shift+F1", text: "Other Delivery", tooltip: "", icon: "", enabled: false },
  ],
  elements: [],
  tabstrips: [{ name: "TAXI", row: 5, col: 0, width: 150, height: 10, path: [], tabs: [{ id: "T\\01", name: "T1", text: "Item Overview", fcode: "T\\01", active: true, index: 0, row: 5, col: 1 }, { id: "T\\07", name: "T7", text: "Administration", fcode: "T\\07", active: false, index: 1, row: 5, col: 20 }] }],
  tables: [],
  controls: [],
  containers: [],
} as unknown as DiagWindow;
const s = { mode: 0, step: 1, session: { system: "ABA", client: "800", user: "U", language: "E" }, windows: [w] } as DiagScreen;
const t = (id: string, d = "press") => resolveTarget(s, { do: d, id });

describe("more of the ids the other surfaces take", () => {
  test("btn[N] is function key N, also as a scripting path", () => {
    expect(t("btn[2]")).toMatchObject({ kind: "key", key: { vkey: 2 } });
    expect(t("wnd[0]/tbar[1]/btn[5]")).toMatchObject({ kind: "key", key: { vkey: 5 } });
    expect(t("btn[3]")).toMatchObject({ kind: "key", key: { vkey: 3 } });
    expect(t("btn[40]")).toBeUndefined();
    // Save stays a write, whatever names it.
    expect(assessDiag(s, { do: "press", id: "btn[11]" }, t("btn[11]")).risk).toBe("commit");
  });
  test("a button by its text with the key the view prints after it, or by its tooltip", () => {
    expect(t("Display Document (F2)")).toMatchObject({ kind: "key", key: { vkey: 2 } });
    expect(t("Header Details")).toMatchObject({ kind: "key", key: { vkey: 5 } });
    expect(t("Header Details (F5)")).toMatchObject({ kind: "key", key: { vkey: 5 } });
  });
  test("a tab by its text", () => {
    expect(t("Administration", "select")).toMatchObject({ kind: "tab", text: "Administration" });
    expect(t("administration", "press")).toMatchObject({ kind: "tab" });
  });
});

describe("Tab and Shift+Tab", () => {
  // Agents send them to reach a field (benchmark runs, 2026-11-26): they move SAP GUI's cursor and send nothing to SAP.
  const off = policyFromEnv({ SAP_WRITE: "off" });
  const geo = { at: () => [0, 0] as [number, number], cells: { cw: 8, ch: 27, x0: 3, y0: 30, source: "traffic" as const }, controls: [] };
  test("resolve to the Tab key, rated navigate, and run with writes off", () => {
    expect(tabKey("Tab")).toBe("tab");
    expect(tabKey("shift + tab")).toBe("backtab");
    expect(tabKey("Enter")).toBeUndefined();
    for (const raw of ["Tab", "tab", "Shift+Tab", "shift+TAB"]) {
      const a = normalizeAction({ do: "key", key: raw });
      const r = assessDiag(s, a, resolveTarget(s, a));
      expect(r.risk).toBe("navigate");
      expect(decide(off, a, r)).toEqual({ run: true });
    }
    const tab = planPlain(s, { do: "key", key: "Tab" }, undefined, geo);
    expect(tab.steps).toEqual([{ do: "vk", vk: 9, settle: 150 }]);
    expect(tab.answer).toBe("no");
    expect(planPlain(s, { do: "key", key: "Shift+Tab" }, undefined, geo).steps).toEqual([{ do: "vk", vk: 9, shift: true, settle: 150 }]);
  });
  test("Enter after Tab is judged as pressing any push button the cursor may be on: Save-like ones stay refused", async () => {
    const withButtons = {
      ...s,
      windows: [
        {
          ...w,
          elements: [
            { kind: "field", name: "F1", text: "", row: 2, col: 10, width: 10, input: true, hidden: false, path: [], etype: 130 },
            { kind: "button", name: "BTN_POST", text: "Post", fcode: "POST", row: 4, col: 10, width: 6, input: true, hidden: false, path: [], etype: 116 },
          ],
        },
      ],
    } as unknown as DiagScreen;
    const enter = { do: "key", key: 0 };
    // Before any Tab, SAP's cursor is not on the button: Enter is not a write.
    expect(assessDiag(withButtons, enter, undefined).risk).not.toBe("commit");
    expect(assessDiag(withButtons, enter, undefined, { tabbed: true })).toMatchObject({ risk: "commit", reason: expect.stringContaining('after Tab, with the cursor maybe on the button "Post"') });
    expect(decide(off, enter, assessDiag(withButtons, enter, undefined, { tabbed: true })).run).toBe(false);
    // The driver keeps that until SAP's next screen.
    const f = fakeDriver(withButtons);
    expect((await f.d.assess(enter)).risk).not.toBe("commit");
    expect(await f.d.act(normalizeAction({ do: "key", key: "Tab" }))).toContain("SAP GUI moved the cursor to the next field");
    expect(sent(f)).toEqual(["vk"]);
    expect(await f.d.assess(enter)).toMatchObject({ risk: "commit" });
    // A click into a field puts the cursor there: Enter is judged as before.
    await f.d.act({ do: "set", id: "F1", value: "x" });
    expect((await f.d.assess(enter)).risk).not.toBe("commit");
  });
  test("Tab is never a commit, even on a screen with Save", () => {
    const r = assessDiag(s, { do: "key", key: "Tab" }, undefined, { tabbed: true });
    expect(r.risk).toBe("navigate");
  });
});
