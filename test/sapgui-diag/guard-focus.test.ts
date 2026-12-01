/**
 * Enter presses the push button SAP put the cursor on (a popup's default answer). The DIAG method judges Enter
 * as pressing that button when that writes, as the scripting surface does (sapgui/assess.ts assessFocus); the
 * cursor never makes Enter safer than it was. Before, the cursor was ignored: on a popup "Confirmation" / "How
 * do you want to proceed?" with SAP's cursor on "Post", Enter was a navigation and ran with SAP_WRITE=off
 * (review of v0.6.1, S6(b)).
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action } from "../../src/core/types.js";
import { DiagDecoder, type DiagElement, type DiagScreen, type DiagWindow } from "../../src/diag/index.js";
import { assessDiag, resolveTarget } from "../../src/sapgui-diag/index.js";
import { areaSize, elem, elementList, END, idItem, message, RESET, screenHead, sessionInfo, title, windowStart } from "../diag/build.js";

const off = policyFromEnv({ SAP_WRITE: "off" });

function el(e: Partial<DiagElement> & { name: string; row: number; col: number }): DiagElement {
  return { kind: "field", text: "", width: 10, input: false, hidden: false, path: [], etype: 130, ...e } as DiagElement;
}

function win(over: Partial<DiagWindow> = {}): DiagWindow {
  return {
    index: 0,
    modal: false,
    title: "Synthetic Order: Change",
    program: "ZPROG",
    dynpro: "0100",
    guiStatus: "",
    guiStatusProgram: "",
    size: { rows: 20, cols: 156 },
    menus: [],
    toolbar: [],
    keys: [{ vkey: 3, key: "F3", text: "Back", tooltip: "", icon: "", enabled: true }],
    elements: [],
    tabstrips: [],
    tables: [],
    controls: [],
    containers: [],
    ...over,
  } as DiagWindow;
}

const PROCEED = [
  el({ name: "TXT", text: "How do you want to proceed?", row: 1, col: 2, width: 40 }),
  el({ kind: "button", name: "BTN1", text: "Post", fcode: "OPT1", input: true, row: 3, col: 2, width: 8 }),
  el({ kind: "button", name: "BTN2", text: "Cancel", fcode: "OPT2", input: true, row: 3, col: 12, width: 8 }),
];
const popup = (focus?: DiagWindow["focus"], elements = PROCEED, title = "Confirmation"): DiagWindow =>
  win({ index: 1, modal: true, title, program: "ZPOP", dynpro: "0100", keys: [], elements, ...(focus ? { focus } : {}) });

const screen = (...windows: DiagWindow[]): DiagScreen => ({ mode: 0, step: 1, session: { system: "XYZ", client: "100", user: "U", language: "E" }, windows }) as DiagScreen;
const judge = (s: DiagScreen, a: Action) => assessDiag(s, a, resolveTarget(s, a));

describe("Enter with SAP's cursor on a push button (S6(b))", () => {
  test("on Post: a write, refused with SAP_WRITE=off, and the reason names the button", () => {
    const s = screen(win(), popup({ row: 3, col: 2, name: "BTN1" }));
    for (const a of [{ do: "key", key: 0 }, { do: "okcode", value: "" }] as Action[]) {
      const r = judge(s, a);
      expect(r.risk).toBe("commit");
      expect(r.reason).toContain('cursor on the button "Post"');
      expect(decide(off, a, r).run).toBe(false);
    }
  });
  test("on Cancel, or with no cursor on a button: as before, a navigation", () => {
    for (const focus of [{ row: 3, col: 12, name: "BTN2" }, undefined, { row: 1, col: 2, name: "TXT" }]) {
      const a: Action = { do: "key", key: 0 };
      const r = judge(screen(win(), popup(focus)), a);
      expect(r.risk).toBe("navigate");
      expect(decide(off, a, r)).toEqual({ run: true });
    }
  });
  test("the cursor never makes Enter safer: on No of a save question, Enter stays a write", () => {
    const save = [
      el({ name: "TXT", text: "Do you want to save the changes?", row: 1, col: 2, width: 40 }),
      el({ kind: "button", name: "SPOP-OPTION1", text: "Yes", fcode: "OPT1", input: true, row: 3, col: 2, width: 8 }),
      el({ kind: "button", name: "SPOP-OPTION2", text: "No", fcode: "OPT2", input: true, row: 3, col: 12, width: 8 }),
    ];
    expect(judge(screen(win(), popup({ row: 3, col: 12, name: "SPOP-OPTION2" }, save, "Save changes")), { do: "key", key: 0 }).risk).toBe("commit");
  });
  test("on the main window too; another key than Enter does not press it", () => {
    const main = win({
      elements: [el({ name: "VBAK-VBELN", input: true, row: 2, col: 20 }), el({ kind: "button", name: "BT_POST", text: "Post", fcode: "ZPOST", input: true, row: 4, col: 2, width: 8 })],
      focus: { row: 4, col: 2, name: "BT_POST" },
    });
    expect(judge(screen(main), { do: "key", key: 0 }).risk).toBe("commit");
    expect(judge(screen(main), { do: "key", key: 3 }).risk).toBe("navigate");
    expect(judge(screen({ ...main, focus: { row: 2, col: 20, name: "VBAK-VBELN" } }), { do: "key", key: 0 }).risk).toBe("navigate");
  });
  test("decoded from SAP's traffic: the cursor item on the popup's Post button", () => {
    const d = new DiagDecoder();
    d.push(
      1,
      message([
        ...screenHead({ title: "Synthetic Order: Change" }),
        RESET,
        elementList(elem.field(2, 20, "4711", { width: 10 }), elem.name(2, 20, "VBAK-VBELN")),
        windowStart({ index: 1, row: 4, col: 20, rows: 8, cols: 50 }),
        areaSize(8, 50),
        sessionInfo(0x0d, "ZPOP".padEnd(40)),
        sessionInfo(0x0e, "0100"),
        title("Confirmation"),
        RESET,
        elementList(elem.field(1, 2, "How do you want to proceed?", { width: 40, output: true }), elem.name(1, 2, "TXT"), elem.button(3, 2, "Post", "OPT1"), elem.button(3, 14, "Cancel", "OPT2")),
        idItem(0x09, 0x0b, [1, 0, 3, 0, 2, 0, 0, 0, 0, 0]),
        END,
      ]),
    );
    const s = d.screen() as DiagScreen;
    expect(s.windows[1]?.focus).toMatchObject({ row: 3, col: 2 });
    const a: Action = { do: "key", key: 0 };
    const r = judge(s, a);
    expect(r.risk).toBe("commit");
    expect(decide(off, a, r).run).toBe(false);
  });
});
