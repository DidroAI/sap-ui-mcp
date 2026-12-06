/**
 * The ids of DIAG's compact view (the scripting-style ids of the shared grammar, `ctxtVBAK-VBELN`, `btnBT_HEAD`,
 * `tabpT\01`) name the same control as the ids the view wrote before (`VBAK-VBELN`, `{HEAD}`, `{T\01}`, `@row,col`),
 * which recorded workflows hold: the same target, and the guard rates an action on it the same. Whole screens from
 * the synthetic traffic of scenarios.ts, and screens built here.
 */
import { describe, expect, test } from "bun:test";
import type { Action } from "../../src/core/types.js";
import { DiagDecoder } from "../../src/diag/decoder.js";
import type { DiagElement, DiagScreen, DiagWindow } from "../../src/diag/screen.js";
import { diagView, elementId, tabId } from "../../src/diag/view.js";
import { assessDiag, nearId, resolveTarget, type Target, tableCell } from "../../src/sapgui-diag/index.js";
import { namedControl } from "../../src/sapgui-diag/plan.js";
import { type Chunk, orderChange, orderItems, orderSearch, purchaseOrder, startMenu, stockSelection, stockTree } from "./scenarios.js";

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
    const { parseScreen } = await import("../../src/record/screen.js");
    const p = parseScreen(view);
    expect(p).toMatchObject({ transaction: "ZT01", program: "ZPROG", screen: "100", title: "Display Thing", status: { type: "S", text: "Done" } });
    expect(p.controls.find((c) => c.id === "txtZHDR-NETWR")).toMatchObject({ type: "field", label: "Net value", value: "1.000,00" });
  });
  test("the activity line's label: by the view's id, and by the SAP name alone", async () => {
    const { labelOn } = await import("../../src/server.js");
    expect(labelOn(view, "txtZHDR-NETWR")).toBe("Net value");
    expect(labelOn(view, "ZHDR-NETWR")).toBe("Net value");
  });
});

describe("chrome lines said once per visit to a screen", () => {
  test("menu bar, standard toolbar and keys: as listed before while the same, whole again when they change", async () => {
    const { hintsOnce } = await import("../../src/core/views.js");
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
