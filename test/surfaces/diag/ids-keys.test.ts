/**
 * Ids the other surfaces take and the tool's description gives, which the DIAG method refused (Haiku runs,
 * 2026-11-25, about 20 wasted steps in 6 runs): "btn[N]" is function key N ("press id ... btn[N] is
 * function key N"), also as a scripting path (wnd[0]/tbar[1]/btn[5]); a toolbar button by its text with
 * the key the view prints after it ("Display Document (F2)"); a tab by its text ("Administration").
 */
import { describe, expect, test } from "bun:test";
import type { DiagScreen, DiagTable, DiagWindow } from "../../../src/surfaces/diag/decoder/index.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { asJudged, decide, policyFromEnv } from "../../../src/guard/guard.js";
import { tabKey } from "../../../src/core/sapgui-keys.js";
import { assessDiag, nearId, noTargetText, resolveTarget } from "../../../src/surfaces/diag/index.js";
import { planPlain } from "../../../src/surfaces/diag/plan.js";
import { cell, fakeDriver, screen, sent, win } from "./fake-driver.js";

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
  test("Enter after Tab on a screen with a grid, tree or toolbar control is a write: its buttons are not in the read", () => {
    const enter = { do: "key", key: 0 };
    for (const kind of ["grid", "tree", "toolbar"]) {
      const withControl = { ...s, windows: [{ ...w, controls: [{ id: 7, kind, type: "SAPGUI.GridViewCtrl.1", container: "CC_ITEMS" }] }] } as unknown as DiagScreen;
      // Before any Tab, the cursor is not in the control.
      expect(assessDiag(withControl, enter, undefined).risk).not.toBe("commit");
      const r = assessDiag(withControl, enter, undefined, { tabbed: true });
      expect(r).toMatchObject({ risk: "commit", reason: expect.stringContaining(`after Tab, with the cursor maybe in the ${kind} control CC_ITEMS`) });
      expect(decide(off, enter, r).run).toBe(false);
    }
  });
  test("Tab is never a commit, even on a screen with Save", () => {
    const r = assessDiag(s, { do: "key", key: "Tab" }, undefined, { tabbed: true });
    expect(r.risk).toBe("navigate");
  });
});

describe("ids written nearly right (SAP-56)", () => {
  const off = policyFromEnv({ SAP_WRITE: "off" });
  const sel = {
    ...s,
    windows: [
      {
        ...w,
        elements: [
          { kind: "field", name: "MS_MATNR-LOW", text: "", row: 2, col: 30, width: 18, input: true, hidden: false, path: [], etype: 130 },
          { kind: "field", name: "MS_MATNR-HIGH", text: "", row: 2, col: 60, width: 18, input: true, hidden: false, path: [], etype: 130 },
          { kind: "field", name: "ONLY-HIGH", text: "", row: 3, col: 60, width: 18, input: true, hidden: false, path: [], etype: 130 },
          { kind: "button", name: "BT_POST", text: "Post", fcode: "ZPOST", row: 4, col: 2, width: 8, input: true, hidden: false, path: [], etype: 116 },
        ],
      },
    ],
  } as unknown as DiagScreen;
  test("a tab strip by its name with the tab in value: that tab, by its code or its text", () => {
    expect(t("TAXI", "select")).toBeUndefined();
    expect(resolveTarget(s, { do: "select", id: "TAXI", value: "T\\07" })).toMatchObject({ kind: "tab", text: "Administration" });
    expect(resolveTarget(s, { do: "select", id: "tabsTAXI", value: "administration" })).toMatchObject({ kind: "tab", text: "Administration" });
    expect(resolveTarget(s, { do: "press", id: "TAXI", value: "{T\\01}" })).toMatchObject({ kind: "tab", text: "Item Overview" });
    expect(resolveTarget(s, { do: "select", id: "TAXI", value: "Pricing" })).toBeUndefined();
    // Judged as the tab, and acted on with its {FCODE}.
    const a = { do: "select", id: "TAXI", value: "Administration" };
    expect(nearId(s, a, resolveTarget(s, a))).toBe("{T\\07}");
  });
  test("btn[N] with no such key: the refusal lists the keys the screen has", () => {
    const text = noTargetText(s, "btn[40]");
    expect(text).toContain('No key "btn[40]" on this screen');
    expect(text).toContain('btn[2] "Display Document"');
    expect(text).toContain('btn[11] "Save"');
    // A greyed-out key is not offered.
    expect(text).not.toContain("btn[13]");
  });
  test("a criterion's name is its -LOW field, never -HIGH", () => {
    const set = (id: string) => resolveTarget(sel, { do: "set", id, value: "X" });
    expect(set("MS_MATNR")).toMatchObject({ kind: "element", element: { name: "MS_MATNR-LOW" } });
    expect(set("ctxtMS_MATNR")).toMatchObject({ kind: "element", element: { name: "MS_MATNR-LOW" } });
    expect(set("ONLY")).toBeUndefined();
    expect(nearId(sel, { do: "set", id: "MS_MATNR", value: "X" }, set("MS_MATNR"))).toBe("MS_MATNR-LOW");
    // As the view writes it: nothing to say.
    expect(nearId(sel, { do: "set", id: "MS_MATNR-LOW", value: "X" }, set("MS_MATNR-LOW"))).toBeUndefined();
  });
  test("a field's type in front of a button's name never means the button", () => {
    expect(resolveTarget(sel, { do: "press", id: "ctxtBT_POST" })).toBeUndefined();
    expect(resolveTarget(sel, { do: "press", id: "btnBT_POST" })).toMatchObject({ kind: "element", element: { name: "BT_POST" } });
  });
  test("guard: an id written nearly right that means Post is judged as Post, and refused with writes off", () => {
    // A function code without its braces: the button "Post".
    const a = { do: "press", id: "ZPOST" };
    const r = assessDiag(sel, a, resolveTarget(sel, a));
    expect(r.risk).toBe("commit");
    expect(decide(off, a, r).run).toBe(false);
  });
  test("guard: the driver judges the near id's target, acts on the same one, and says what it read", async () => {
    const f = fakeDriver(sel);
    const a = normalizeAction({ do: "set", id: "MS_MATNR", value: "M-01" });
    const r = await f.d.assess(a);
    expect(r).toMatchObject({ risk: "navigate", resolved: "MS_MATNR-LOW" });
    expect(decide(off, a, r)).toEqual({ run: true });
    const note = await f.d.act(asJudged(a, r));
    expect(note).toContain("MS_MATNR-LOW");
    expect(sent(f)).toEqual(["set"]);
    // A press on Post written nearly right: judged as Post and refused under off, nothing sent.
    const post = normalizeAction({ do: "press", id: "ZPOST" });
    expect(decide(off, post, await f.d.assess(post)).run).toBe(false);
    // A field's type before the button's name: no such control, said with the closest ids.
    await expect(f.d.assess(normalizeAction({ do: "press", id: "ctxtBT_POST" }))).rejects.toThrow('No control "ctxtBT_POST" on this screen (closest:');
  });
  test("wnd[0]/usr, usr and wnd[0] scroll the screen", async () => {
    const tall = { ...sel, windows: [{ ...(sel.windows[0] as DiagWindow), elements: [...(sel.windows[0] as DiagWindow).elements, { kind: "field", name: "FAR", text: "", row: 40, col: 20, width: 10, input: true, hidden: false, path: [], etype: 130 }] }] } as unknown as DiagScreen;
    for (const id of ["wnd[0]/usr", "usr", "wnd[0]", "screen"]) {
      const f = fakeDriver(tall);
      await f.d.act({ do: "scroll", id, to: "next" });
      expect(sent(f)).toEqual(["wheel"]);
    }
  });
});

// From the review of 75cc736 (DIAG P2 items), on synthetic screens with a fake input host.
describe("a table cell off the page, named in another case", () => {
  const table: DiagTable = {
    name: "TC_ITEMS",
    program: "ZPROG",
    title: "Items",
    row: 4,
    col: 1,
    width: 80,
    height: 6,
    columns: [{ index: 0, position: 0, name: "ZPOS-MATNR", title: "Material", width: 18, col: 2, visible: true }],
    rows: [10, 11, 12].map((i) => ({ index: i, row: i - 6, empty: false, cells: [cell(0, `M-${i}`)] })),
    totalRows: 30,
    visibleRows: 3,
    path: [],
  } as DiagTable;
  test("is scrolled to, as it is in SAP's case", async () => {
    for (const id of ["ZPOS-MATNR[1]", "zpos-matnr[1]"]) {
      const f = fakeDriver(screen([win({ tables: [table] })]));
      await expect(f.d.act({ do: "set", id, value: "X" })).rejects.toThrow("Row 1 of the table TC_ITEMS is not on show after scrolling");
      expect(sent(f)[0]).toBe("click");
    }
  });
});
