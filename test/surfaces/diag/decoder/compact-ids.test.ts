/**
 * The ids of DIAG's compact view (the scripting-style ids of the shared grammar, `ctxtVBAK-VBELN`, `btnBT_HEAD`,
 * `tabpT\01`) name the same control as the ids the view wrote before (`VBAK-VBELN`, `{HEAD}`, `{T\01}`, `@row,col`),
 * which recorded workflows hold: the same target, and the guard rates an action on it the same. Whole screens from
 * the synthetic traffic of scenarios.ts, and screens built here.
 */
import { describe, expect, test } from "bun:test";
import type { Action } from "../../../../src/core/types.js";
import { DiagDecoder } from "../../../../src/surfaces/diag/decoder/decoder.js";
import type { DiagControl, DiagElement, DiagScreen, DiagWindow } from "../../../../src/surfaces/diag/decoder/screen.js";
import { diagView, elementId, tabId } from "../../../../src/surfaces/diag/decoder/view.js";
import { assessDiag, nearId, resolveTarget, type Target, tableCell } from "../../../../src/surfaces/diag/index.js";
import { type Geometry, namedControl, planCombo, readOnlyToolbar, toolbarControl } from "../../../../src/surfaces/diag/plan.js";
import { type Chunk, orderChange, orderItems, orderSearch, purchaseOrder, startMenu, stockSelection, stockTree } from "./scenarios.js";

const NO_G = {} as Geometry;

function replay(chunks: Chunk[]): DiagScreen[] {
  const d = new DiagDecoder();
  const screens: DiagScreen[] = [];
  d.onScreen = (s) => screens.push(structuredClone(s));
  for (const c of chunks) d.push(c.dir, c.bytes);
  return screens;
}

const SCENARIOS: Record<string, () => Chunk[]> = { orderSearch, orderItems, orderChange, purchaseOrder, stockSelection, startMenu, stockTree };

const where = (t: Target | undefined): string => {
  if (!t) return "none";
  switch (t.kind) {
    case "element":
      return `element ${t.element.kind} ${t.element.name} @${t.row},${t.col}`;
    case "key":
      return `key ${t.key.vkey}`;
    case "tab":
      return `tab @${t.row},${t.col}`;
    default:
      return `${t.kind} @${t.row},${t.col}`;
  }
};

/** What an action on `id` reaches and how the guard rates it; a refusal (a name several elements share) as its text. */
function reach(s: DiagScreen, a: Action): string {
  try {
    const action = tableCell(s, a);
    const target = resolveTarget(s, action);
    const r = assessDiag(s, action, target);
    return `${where(target)} | ${r.risk}${r.closes ? " closes" : ""}`;
  } catch (e) {
    return `refused ${(e as Error).message.slice(0, 80)}`;
  }
}

const DOS = ["press", "set", "focus", "check", "f4", "dblclick"] as const;

/** Every element and tab of the active window: its compact id against the ids of before. */
function pairs(s: DiagScreen): { now: string; was: string[] }[] {
  const w = s.windows[s.windows.length - 1] as DiagWindow;
  const out: { now: string; was: string[] }[] = [];
  for (const e of w.elements) {
    if (e.hidden) continue;
    const now = elementId(w, e);
    if (now.startsWith("@")) continue;
    out.push({ now, was: [e.name, ...(e.kind === "button" && e.fcode && !w.elements.some((x) => x !== e && x.fcode === e.fcode) ? [`{${e.fcode}}`] : [])] });
  }
  for (const ts of w.tabstrips) for (const t of ts.tabs) if (t.fcode) out.push({ now: tabId(t), was: [`{${t.fcode}}`] });
  for (const k of [...w.toolbar, ...w.keys]) out.push({ now: `{btn[${k.vkey}]}`, was: [`btn[${k.vkey}]`] });
  return out;
}

describe("the compact view's ids name what the ids before them named", () => {
  for (const [name, chunks] of Object.entries(SCENARIOS))
    test(name, () => {
      let checked = 0;
      for (const s of replay(chunks())) {
        const view = diagView(s, { compact: true });
        for (const { now, was } of pairs(s)) {
          // An element the compact view leaves out (a label it attached to a field) is not written: its id need not be.
          if (!now.startsWith("{") && !now.startsWith("tabp") && !view.includes(`\n${now}  `)) continue;
          for (const old of was)
            for (const d of DOS) {
              const a = { do: d, id: old, ...(d === "set" ? { value: "X" } : {}) } as Action;
              const b = { ...a, id: now };
              expect(`${now} ${d}: ${reach(s, b)}`).toBe(`${now} ${d}: ${reach(s, a)}`);
              checked++;
            }
        }
      }
      expect(checked).toBeGreaterThan(0);
    });
});

const win = (over: Partial<DiagWindow>): DiagWindow =>
  ({ index: 0, modal: false, title: "T", program: "ZPROG", dynpro: "0100", guiStatus: "", guiStatusProgram: "", size: { rows: 20, cols: 100 }, menus: [], toolbar: [], keys: [], elements: [], tabstrips: [], tables: [], controls: [], containers: [], ...over }) as DiagWindow;
const screen = (w: DiagWindow): DiagScreen => ({ mode: 0, step: 1, session: { system: "XYZ", client: "100", tcode: "ZT01" }, windows: [w] }) as DiagScreen;
const el = (over: Partial<DiagElement>): DiagElement => ({ kind: "field", name: "", text: "", row: 1, col: 20, width: 10, input: true, hidden: false, path: [], etype: 0, ...over }) as DiagElement;

describe("synthetic screens", () => {
  const s = screen(
    win({
      elements: [
        el({ name: "/ZNS/FIELD", row: 1, col: 20, valueHelp: true }),
        el({ name: "ZDUP-F", row: 2, col: 20 }),
        el({ name: "ZDUP-F", row: 3, col: 20 }),
        el({ kind: "dropdown", name: "ZDD-KEY", row: 4, col: 20, key: "A", text: "A", fcode: "ZDDC" }),
        el({ kind: "dropdown", name: "", row: 5, col: 20, key: "B", text: "B" }),
        el({ kind: "button", name: "ZBT_SAVE", text: "Save", row: 6, col: 20, fcode: "SAVE" }),
        el({ kind: "checkbox", name: "ZCB", text: "Rush", row: 7, col: 20 }),
      ],
    }),
  );
  const w = s.windows[0] as DiagWindow;
  test("a name with slashes: ctxt/ZNS/FIELD is the field", () => {
    expect(elementId(w, w.elements[0] as DiagElement)).toBe("ctxt/ZNS/FIELD");
    expect(reach(s, { do: "set", id: "ctxt/ZNS/FIELD", value: "1" })).toBe(reach(s, { do: "set", id: "/ZNS/FIELD", value: "1" }));
    expect(reach(s, { do: "set", id: "ctxt/ZNS/FIELD", value: "1" })).toStartWith("element field /ZNS/FIELD @1,20");
  });
  test("a name two elements share is written by place, each its own", () => {
    expect(w.elements.slice(1, 3).map((e) => elementId(w, e))).toEqual(["@2,20", "@3,20"]);
    expect(reach(s, { do: "set", id: "@3,20", value: "1" })).toStartWith("element field ZDUP-F @3,20");
    expect(reach(s, { do: "set", id: "ZDUP-F", value: "1" })).toStartWith("refused");
  });
  test("a button by its scripting id is the button with its function code, rated the same", () => {
    expect(reach(s, { do: "press", id: "btnZBT_SAVE" })).toBe(reach(s, { do: "press", id: "{SAVE}" }));
    expect(reach(s, { do: "press", id: "btnZBT_SAVE" })).toBe("element button ZBT_SAVE @6,20 | commit");
  });
  test("a dropdown by cmbNAME and by its place: the dropdown, for combo and set too", () => {
    expect(namedControl(s, "cmbZDD-KEY")).toMatchObject({ kind: "dropdown", element: { name: "ZDD-KEY" } });
    expect(namedControl(s, "@5,20")).toMatchObject({ kind: "dropdown", element: { row: 5 } });
    expect(reach(s, { do: "combo", id: "cmbZDD-KEY", key: "B" })).toBe(reach(s, { do: "combo", id: "ZDD-KEY", key: "B" }));
  });
  test("an id the compact view writes is acted on as written: no 'you wrote' note", () => {
    for (const id of ["btnZBT_SAVE", "chkZCB", "ctxt/ZNS/FIELD", "cmbZDD-KEY"]) {
      const a = { do: "press", id } as Action;
      expect(nearId(s, a, resolveTarget(s, a))).toBeUndefined();
    }
    // An id written nearly right still is: its name is said.
    const near = { do: "press", id: "zbt_save" } as Action;
    expect(nearId(s, near, resolveTarget(s, near))).toBe("ZBT_SAVE");
  });
});

describe("the compact view read back as the other surfaces' views are", () => {
  const s = screen(
    win({
      title: "Display Thing",
      elements: [
        el({ kind: "field", name: "ZTXT-NAME", text: "Order", input: false, row: 1, col: 0, width: 10 }),
        el({ name: "ZHDR-VBELN", text: "4711", input: false, row: 1, col: 12, label: "Order" }),
        el({ kind: "label", name: "ZHDR-NETWR", text: "Net value", row: 2, col: 0 }),
        el({ name: "ZHDR-NETWR", text: "1.000,00", input: false, row: 2, col: 12, label: "Net value" }),
      ],
    }),
  );
  const view = diagView({ ...s, message: { type: "S", text: "Done" } } as DiagScreen, { compact: true });
  test("a read-only text right before a field is its label, said once", () => {
    expect(view).toContain('\ntxtZHDR-VBELN  field  Order = "4711"  (read-only)\n');
    expect(view).not.toContain("ZTXT-NAME");
    expect(view).not.toContain("lblZHDR-NETWR");
  });
  test("parseScreen: where it is, the status bar, each control with its id, label and value", async () => {
    const { parseScreen } = await import("../../../../src/view/screen.js");
    const p = parseScreen(view);
    expect(p).toMatchObject({ transaction: "ZT01", program: "ZPROG", screen: "100", title: "Display Thing", status: { type: "S", text: "Done" } });
    expect(p.controls.find((c) => c.id === "txtZHDR-NETWR")).toMatchObject({ type: "field", label: "Net value", value: "1.000,00" });
  });
  test("the activity line's label: by the view's id, and by the SAP name alone", async () => {
    const { labelOn } = await import("../../../../src/mcp/server.js");
    expect(labelOn(view, "txtZHDR-NETWR")).toBe("Net value");
    expect(labelOn(view, "ZHDR-NETWR")).toBe("Net value");
  });
});

describe("chrome lines said once per visit to a screen", () => {
  test("menu bar, standard toolbar and keys: as listed before while the same, whole again when they change", async () => {
    const { hintsOnce } = await import("../../../../src/view/views.js");
    const keys = `keys  keys  ${Array.from({ length: 8 }, (_, i) => `Thing ${i + 1} (Shift+F${i + 1})`).join(", ")}`;
    const tbar = "tbar[0]  toolbar  Save {btn[11]} (F11), Back {btn[3]} (F3), Exit {btn[15]} (Shift+F3), Cancel {btn[12]} (F12)";
    const view = (k: string) => ["TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100", 'WINDOW wnd[0]  "T"', tbar, k, 'txtZ-A  field  A = ""  (edit)'].join("\n");
    const memory = { screen: "", seen: new Set<string>(), chrome: new Map<string, string>() };
    expect(hintsOnce(view(keys), memory)).toBe(view(keys));
    expect(hintsOnce(view(keys), memory).split("\n").slice(2, 4)).toEqual(["tbar[0]  toolbar  as listed before", "keys  keys  as listed before"]);
    const other = keys.replace("Thing 8", "Other");
    expect(hintsOnce(view(other), memory).split("\n")[3]).toBe(other);
  });
});

describe("guard: a dropdown with a function code is judged on itself, with or without row", () => {
  // A dropdown that sends POST when its value changes: choosing an entry may post. `row` does not make it a table's row:
  // act ignores `row` on a dropdown (combo and set choose its entry), so the guard must not either.
  const s = screen(
    win({
      elements: [
        el({ kind: "dropdown", name: "ZDD-KEY", row: 4, col: 20, key: "A", text: "A", fcode: "POST" }),
        el({ kind: "dropdown", name: "", row: 5, col: 20, key: "B", text: "B", fcode: "POST" }),
      ],
    }),
  );
  for (const id of ["ZDD-KEY", "cmbZDD-KEY", "@4,20", "@5,20"])
    for (const row of [undefined, 0])
      for (const a of [
        { do: "combo", key: "B" },
        { do: "set", value: "B" },
        { do: "press" },
        { do: "select" },
        { do: "click" },
      ] as const)
        test(`${a.do} ${id}${row === undefined ? "" : ` row ${row}`}: commit`, () => {
          const action = { ...a, id, ...(row === undefined ? {} : { row }) } as Action;
          expect(reach(s, action)).toEndWith("| commit");
        });

  // An element in front of the dropdown's place (a scrolled-out field, a plain overlap, a second dropdown): the guard
  // finds it for @row,col; set and combo must not then act on the dropdown judged as that field.
  const dd = el({ kind: "dropdown", name: "", row: 4, col: 20, key: "A", text: "A", fcode: "ZGO" });
  const fronts: [string, DiagElement][] = [
    ["a scrolled-out field", el({ name: "ZFLD", row: 4, col: 15, width: 20, scrolledOut: true })],
    ["a field over it", el({ name: "ZFLD", row: 4, col: 15, width: 20 })],
    ["another dropdown", el({ kind: "dropdown", name: "ZDD2", row: 4, col: 15, width: 20, key: "X", text: "X" })],
  ];
  for (const [what, front] of fronts)
    for (const a of [
      { do: "set", id: "@4,20", value: "B" },
      { do: "combo", id: "@4,20", key: "B" },
    ] as Action[])
      test(`${a.do} @4,20 with ${what} in front: not acted on as that element`, () => {
        const s2 = screen(win({ elements: [front, dd] }));
        // The guard judges the element in front; the act's resolver names no dropdown there, so planCombo refuses.
        expect(resolveTarget(s2, a)).toMatchObject({ kind: "element", element: front });
        expect(namedControl(s2, "@4,20")).toBeUndefined();
        expect(() => planCombo(s2, a, NO_G)).toThrow(/No dropdown "@4,20"/);
      });
  test("set on a field whose place a dropdown also names: judged as the dropdown the act chooses in", () => {
    // assessDiag on its own: a target found in front of the dropdown namedControl gives is judged as that dropdown.
    const s2 = screen(win({ elements: [el({ kind: "dropdown", name: "ZDD", row: 4, col: 20, key: "A", text: "A", fcode: "ZGO" })] }));
    const field = el({ name: "ZFLD", row: 4, col: 15, width: 20 });
    const found: Target = { kind: "element", element: field, window: s2.windows[0] as DiagWindow, row: 4, col: 15, what: "field ZFLD" };
    expect(assessDiag(s2, { do: "set", id: "ZDD", value: "B" }, found).risk).toBe("commit");
    expect(assessDiag(s2, { do: "combo", id: "cmbZDD", key: "B" }, found).risk).toBe("commit");
  });
});

describe("a name with slashes is that name, never its last part", () => {
  const s = screen(
    win({
      elements: [
        el({ kind: "button", name: "/ZNS/GO", text: "Post", row: 1, col: 20, fcode: "POST" }),
        el({ name: "GO", row: 2, col: 20 }),
        el({ name: "/ZNS/A-B", row: 3, col: 20 }),
        el({ name: "A-B", row: 4, col: 20 }),
        el({ kind: "dropdown", name: "/ZNS/DD", row: 5, col: 20, key: "A", text: "A" }),
        el({ kind: "dropdown", name: "DD", row: 6, col: 20, key: "A", text: "A" }),
      ],
      tabstrips: [{ name: "TS", row: 0, col: 0, tabs: [{ id: "T1", name: "", fcode: "/ZNS/TAB", text: "Slashed", row: 0, col: 1, active: false }, { id: "T2", name: "", fcode: "TAB", text: "Plain", row: 0, col: 20, active: true }] }] as DiagWindow["tabstrips"],
    }),
  );
  const w = s.windows[0] as DiagWindow;
  test("the view writes the scripting ids of both", () => {
    expect(w.elements.map((e) => elementId(w, e))).toEqual(["btn/ZNS/GO", "txtGO", "txt/ZNS/A-B", "txtA-B", "cmb/ZNS/DD", "cmbDD"]);
  });
  test("btn/ZNS/GO is the button, rated as a write; txtGO the field", () => {
    expect(reach(s, { do: "press", id: "btn/ZNS/GO" })).toBe("element button /ZNS/GO @1,20 | commit");
    expect(reach(s, { do: "press", id: "wnd[0]/usr/btn/ZNS/GO" })).toBe("element button /ZNS/GO @1,20 | commit");
    expect(reach(s, { do: "press", id: "txtGO" })).toStartWith("element field GO @2,20");
  });
  test("txt/ZNS/A-B is the field /ZNS/A-B, not A-B", () => {
    expect(reach(s, { do: "set", id: "txt/ZNS/A-B", value: "1" })).toStartWith("element field /ZNS/A-B @3,20");
    expect(reach(s, { do: "set", id: "txtA-B", value: "1" })).toStartWith("element field A-B @4,20");
  });
  test("cmb/ZNS/DD is the dropdown /ZNS/DD for combo", () => {
    expect(namedControl(s, "cmb/ZNS/DD")).toMatchObject({ kind: "dropdown", element: { name: "/ZNS/DD" } });
    expect(namedControl(s, "wnd[0]/usr/cmb/ZNS/DD")).toMatchObject({ kind: "dropdown", element: { name: "/ZNS/DD" } });
    expect(namedControl(s, "cmbDD")).toMatchObject({ kind: "dropdown", element: { name: "DD" } });
  });
  test("tabp/ZNS/TAB is the tab with that function code", () => {
    expect(reach(s, { do: "select", id: "tabp/ZNS/TAB" })).toStartWith("tab @0,1");
    expect(reach(s, { do: "select", id: "tabpTAB" })).toStartWith("tab @0,20");
  });
  test("a slashed name that is not on the screen names nothing, not its last part", () => {
    expect(reach(s, { do: "press", id: "btn/ZOTHER/GO" })).toStartWith("none");
  });
});

describe("a name an element shares with a group or a group with another: by place, as lookup counts them", () => {
  const s = screen(
    win({
      elements: [
        el({ kind: "group", name: "ZF", text: "Frame", row: 1, col: 0, width: 60 }),
        el({ name: "ZF", row: 2, col: 20 }),
        el({ kind: "group", name: "ZBOX", text: "One", row: 4, col: 0, width: 60 }),
        el({ kind: "group", name: "ZBOX", text: "Two", row: 8, col: 0, width: 60 }),
      ],
    }),
  );
  const w = s.windows[0] as DiagWindow;
  test("each by its place, and the field's place is the field", () => {
    expect(w.elements.map((e) => elementId(w, e))).toEqual(["@1,0", "@2,20", "@4,0", "@8,0"]);
    expect(reach(s, { do: "set", id: "@2,20", value: "1" })).toStartWith("element field ZF @2,20");
    // The name alone is refused with the places, as before.
    expect(reach(s, { do: "press", id: "ZF" })).toStartWith("refused");
  });
});

describe("the compact view", () => {
  test("a window behind a popup: shortened as on the other surfaces, its command field and toolbar counted", () => {
    const main = win({ elements: [el({ name: "ZF-A", text: "1", row: 1, col: 20 }), el({ name: "ZF-B", row: 2, col: 20 })] });
    const popup = win({ index: 1, modal: true, title: "Pop", elements: [el({ name: "ZP", row: 1, col: 1 })] });
    const v = diagView({ ...screen(main), windows: [main, popup] } as DiagScreen, { compact: true });
    // Its value stays (it says where the popup came from); the empty field and the command field are counted.
    expect(v).toContain('WINDOW wnd[0]  "T"\ntxtZF-A  field   = "1"  (edit)\n  (2 more lines behind the popup: buttons, menus, read-only and empty fields, list rows; sap_look full=true shows them)\nWINDOW wnd[1]  "Pop"');
    expect(v).not.toContain("ZF-B");
    // Its command field alone is a line behind the popup, as on the other surfaces.
    const bare = win({ program: "SAPLSMTR_NAVIGATION", index: 0 });
    const w2 = { ...bare, index: 0 } as DiagWindow;
    expect(diagView({ ...screen(w2), windows: [w2, popup] } as DiagScreen, { compact: true })).toContain('WINDOW wnd[0]  "T"\n  (1 more line behind the popup:');
  });
  test("behind a popup, a tab strip keeps its selected tab only", () => {
    const tab = (fcode: string, text: string, active: boolean, index: number) => ({ id: fcode, name: "", text, fcode, active, index, row: 1, col: index * 10 });
    const strip = { name: "TS", row: 1, col: 0, width: 60, height: 10, tabs: [tab("T\\01", "Sales", true, 0), tab("T\\02", "Items", false, 1)], path: [] };
    const main = win({ tabstrips: [strip] });
    const popup = win({ index: 1, modal: true, title: "Pop" });
    expect(diagView({ ...screen(main), windows: [main, popup] } as DiagScreen, { compact: true })).toContain("tabsTS  tabs  Sales {tabpT\\01} (selected)\n");
    expect(diagView(screen(main), { compact: true })).toContain("tabsTS  tabs  Sales {tabpT\\01} (selected), Items {tabpT\\02}");
  });
  test("a popup behind the popup in front keeps its elements, not its keys", () => {
    const main = win({});
    const keys = [{ vkey: 0, key: "Enter", text: "Continue", tooltip: "", icon: "", enabled: true }];
    const first = win({ index: 1, modal: true, title: "First", keys, elements: [el({ kind: "button", name: "ZFIND", text: "Find", row: 1, col: 1, fcode: "FIND" })] });
    const second = win({ index: 2, modal: true, title: "Second", keys, elements: [el({ name: "ZP", row: 1, col: 1 })] });
    const v = diagView({ ...screen(main), windows: [main, first, second] } as DiagScreen, { compact: true });
    // Its keys counted, as SAP GUI scripting and Web GUI count them (src/view/compact.ts trimBehindPopups).
    expect(v).toContain('WINDOW wnd[1]  "First"\nbtnZFIND  button  Find\n  (1 more line behind the popup: buttons, menus, read-only and empty fields, list rows; sap_look full=true shows them)\nWINDOW wnd[2]  "Second"\nbtn[0]  button  Continue (Enter)');
  });
  test("an id of a window behind a popup is refused with the popup and its buttons, not the popup's closest id", async () => {
    const { noTargetText } = await import("../../../../src/surfaces/diag/index.js");
    const keys = [{ vkey: 0, key: "Enter", text: "Continue", tooltip: "", icon: "", enabled: true }, { vkey: 12, key: "F12", text: "Cancel", tooltip: "", icon: "", enabled: true }];
    const main = win({ elements: [el({ name: "ZF-A", text: "1", row: 1, col: 20 })] });
    const popup = win({ index: 1, modal: true, title: "Pop", keys, elements: [el({ name: "ZP", row: 1, col: 1 }), el({ kind: "button", name: "ZYES", text: "Yes", row: 2, col: 1, fcode: "YES" })] });
    const s = { ...screen(main), windows: [main, popup] } as DiagScreen;
    // The compact view shows the main window's value: an agent may send its id.
    expect(diagView(s, { compact: true })).toContain("txtZF-A  field");
    expect(resolveTarget(s, { do: "set", id: "txtZF-A", value: "2" })).toBeUndefined();
    const text = noTargetText(s, "txtZF-A", "set");
    expect(text).toBe('"txtZF-A" is in wnd[0] "T", behind the popup wnd[1] "Pop" (its buttons: btn[0] "Continue", btn[12] "Cancel", btnZYES "Yes"): actions go to the popup until it closes, so nothing was done. Answer or close the popup first.');
    expect(text).not.toContain("closest");
    // A popup behind another: its id is said with the window it is in.
    const second = win({ index: 2, modal: true, title: "Second", elements: [el({ name: "ZQ", row: 1, col: 1 })] });
    expect(noTargetText({ ...s, windows: [main, popup, second] } as DiagScreen, "txtZP")).toStartWith('"txtZP" is in wnd[1] "Pop", behind the popup wnd[2] "Second"');
    // An id no window has: the closest ids of the popup, as before.
    expect(noTargetText(s, "txtZX")).toStartWith('No control "txtZX" on this screen');
  });
  test("a whole scripting path of a window behind the popup is refused, even when the popup has that name too", async () => {
    const { noTargetText } = await import("../../../../src/surfaces/diag/index.js");
    const main = win({ elements: [el({ name: "VBAK-VBELN", text: "123", row: 1, col: 20 })] });
    const first = win({ index: 1, modal: true, title: "Save changes?", elements: [el({ kind: "button", name: "SPOP-OPTION1", text: "Yes", row: 3, col: 1, fcode: "OPT1" })] });
    const second = win({ index: 2, modal: true, title: "Info", elements: [el({ name: "VBAK-VBELN", row: 1, col: 20 }), el({ kind: "button", name: "SPOP-OPTION1", text: "Yes", row: 3, col: 1, fcode: "OPT1" })] });
    const s = { ...screen(main), windows: [main, first, second] } as DiagScreen;
    expect(resolveTarget(s, { do: "set", id: "wnd[0]/usr/txtVBAK-VBELN", value: "9" })).toBeUndefined();
    expect(resolveTarget(s, { do: "press", id: "wnd[1]/usr/btnSPOP-OPTION1" })).toBeUndefined();
    expect(noTargetText(s, "wnd[0]/usr/txtVBAK-VBELN", "set")).toStartWith('"wnd[0]/usr/txtVBAK-VBELN" is in wnd[0] "T", behind the popup wnd[2] "Info"');
    expect(noTargetText(s, "wnd[1]/usr/btnSPOP-OPTION1")).toStartWith('"wnd[1]/usr/btnSPOP-OPTION1" is in wnd[1] "Save changes?", behind the popup wnd[2] "Info"');
    // The front popup's own path, and the bare id, are its elements.
    expect(reach(s, { do: "set", id: "wnd[2]/usr/txtVBAK-VBELN", value: "9" })).toBe("element field VBAK-VBELN @1,20 | navigate");
    expect(reach(s, { do: "press", id: "btnSPOP-OPTION1" })).toBe("element button SPOP-OPTION1 @3,1 | commit");
    expect(namedControl({ ...s, windows: [main, first, { ...second, elements: [el({ kind: "dropdown", name: "ZDD", row: 1, col: 1 })] }] } as DiagScreen, "wnd[0]/usr/cmbZDD")).toBeUndefined();
  });
  test("a greyed-out button in the other surfaces' words; a popup's keys as btn[N] under its WINDOW line", () => {
    const main = win({});
    const popup = win({ index: 1, modal: true, title: "Pop", keys: [{ vkey: 0, key: "Enter", text: "Continue", tooltip: "", icon: "", enabled: true }], elements: [el({ kind: "button", name: "ZB", text: "Go", row: 1, col: 1, input: false, fcode: "GO" })] });
    const v = diagView({ ...screen(main), windows: [main, popup] } as DiagScreen, { compact: true });
    expect(v).toContain("\nbtnZB  button  Go  (greyed out: SAP does not offer it now)");
    expect(v).toContain('WINDOW wnd[1]  "Pop"\nbtn[0]  button  Continue (Enter)');
  });
  test("an unknown id is answered with the closest ids as the view writes them", async () => {
    const { noTargetText } = await import("../../../../src/surfaces/diag/index.js");
    const s = screen(win({ elements: [el({ name: "VBAK-VBELN", row: 1, col: 20, valueHelp: true })] }));
    expect(noTargetText(s, "ctxtVBAK-VBLN")).toContain("closest: ctxtVBAK-VBELN");
    expect(noTargetText(s, "VBAK-VBLN")).toContain("closest: ctxtVBAK-VBELN");
  });
});

describe("the activity line's label after the standard toolbar was said as listed before", () => {
  test("labelOn reads the view as the driver read it", async () => {
    const { Views } = await import("../../../../src/view/views.js");
    const { labelOn } = await import("../../../../src/mcp/server.js");
    const tbar = "tbar[0]  toolbar  Save {btn[11]} (F11), Back {btn[3]} (F3), Exit {btn[15]} (Shift+F3), Cancel {btn[12]} (F12)";
    const view = ["TRANSACTION ZT01  PROGRAM ZPROG  SCREEN 100", 'WINDOW wnd[0]  "T"', tbar, 'txtZ-A  field  A = ""  (edit)'].join("\n");
    const views = new Views();
    views.acted("s", view);
    views.acted("s", view);
    expect(views.last("s")).toContain("tbar[0]  toolbar  as listed before");
    expect(labelOn(views.last("s"), "btn[3]")).toBe("");
    expect(labelOn(views.lastComplete("s"), "btn[3]")).toBe("Back");
  });
});

describe("a toolbar control by the id the compact view writes", () => {
  const button = (text: string, fcode: string) => ({ fcode, text, tooltip: "", icon: "", enabled: true });
  const bar = { id: 7, kind: "toolbar", type: "SAPGUI.ToolbarCtrl.1", container: "GOS", buttons: [button("Attach", "ATTA"), button("Create note", "NOTE")] } as DiagControl;
  const s = screen(win({ controls: [bar] }));
  test("cntlGOS/shell is the toolbar control, its buttons read only: not a grid, not a button rated as a write", () => {
    expect(diagView(s, { compact: true })).toContain("cntlGOS/shell  toolbar  ");
    for (const id of ["cntlGOS/shell", "wnd[0]/usr/cntlGOS/shell", "GOS", "shell 7"]) {
      // As assess does: an id that names no grid or tree but a toolbar control is refused as read only.
      expect(namedControl(s, id)).toBeUndefined();
      expect(toolbarControl(s, id)).toBe(bar);
    }
    expect(readOnlyToolbar(toolbarControl(s, "cntlGOS/shell") as DiagControl)).toContain("its buttons are read only here");
    expect(toolbarControl(s, "wnd[1]/usr/cntlGOS/shell")).toBeUndefined();
  });
});
