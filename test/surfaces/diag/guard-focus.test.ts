/**
 * Enter presses the push button SAP put the cursor on (a popup's default answer). The DIAG method judges Enter
 * as pressing that button when that writes, as the scripting surface does (surfaces/sapgui/assess.ts assessFocus); the
 * cursor never makes Enter safer than it was. Before, the cursor was ignored: on a popup "Confirmation" / "How
 * do you want to proceed?" with SAP's cursor on "Post", Enter was a navigation and ran with SAP_WRITE=off
 * (review of v0.6.1, S6(b)). Not judged by the cursor: an okcode (typed in the command field, whose Enter presses
 * no button), the cursor after the agent clicked or typed into a field (SAP GUI's focus is there now), and Yes on a
 * popup that only asks whether to drop unsaved input (as on the scripting surface: nothing is written).
 */
import { describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { Action } from "../../../src/core/types.js";
import { DiagDecoder, type DiagElement, type DiagScreen, type DiagWindow } from "../../../src/surfaces/diag/decoder/index.js";
import { assessDiag, DiagDriver, resolveTarget } from "../../../src/surfaces/diag/index.js";
import { Traffic } from "../../../src/surfaces/diag/traffic.js";
import { areaSize, elem, elementList, END, idItem, message, RESET, screenHead, sessionInfo, title, windowStart } from "./decoder/build.js";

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
    const a: Action = { do: "key", key: 0 };
    const r = judge(s, a);
    expect(r.risk).toBe("commit");
    expect(r.reason).toContain('cursor on the button "Post"');
    expect(decide(off, a, r).run).toBe(false);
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
  test("an empty okcode is Enter in the command field: the button under SAP's cursor is not pressed", () => {
    const main = win({ elements: [el({ kind: "button", name: "BT_REPRICE", text: "Update pricing", fcode: "ZPRC", input: true, row: 4, col: 2, width: 14 })], focus: { row: 4, col: 2, name: "BT_REPRICE" } });
    const a: Action = { do: "okcode", value: "" };
    const r = judge(screen(main), a);
    expect(r.risk).toBe("navigate");
    expect(decide(off, a, r)).toEqual({ run: true });
    expect(judge(screen(main), { do: "key", key: 0 }).risk).toBe("commit");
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

/** FB50's "Exit Editing" popup (test/surfaces/diag/flows.ts), SAP's cursor on Yes as POPUP_TO_CONFIRM sets it. */
const EXIT_EDITING = (focus: DiagWindow["focus"] = { row: 5, col: 6, name: "SPOP-OPTION1" }) =>
  win({
    index: 1,
    modal: true,
    title: "Exit Editing",
    program: "SAPLSPO1",
    dynpro: "0200",
    keys: [
      { vkey: 0, key: "Enter", text: "Continue", tooltip: "", icon: "", enabled: true },
      { vkey: 12, key: "F12", text: "Cancel", tooltip: "", icon: "", enabled: true },
    ],
    elements: [
      el({ name: "SPOP-DIAGNOSE", text: "Data will be lost.", row: 0, col: 6, width: 30 }),
      el({ kind: "label", name: "", text: "Caution", row: 2, col: 0, width: 6 }),
      el({ name: "SPOP-TEXTLINE1", text: "Do you want to exit editing?", row: 2, col: 6, width: 30 }),
      el({ kind: "button", name: "SPOP-OPTION1", text: "Yes", fcode: "YES", input: true, row: 5, col: 6, width: 8 }),
      el({ kind: "button", name: "SPOP-OPTION2", text: "No", fcode: "NO", input: true, row: 5, col: 24, width: 8 }),
    ],
    focus,
  });

describe("a popup that only asks to drop unsaved input (review of the S6(b) fix)", () => {
  test("Exit Editing / Data will be lost, the cursor on Yes: Enter and Yes run with SAP_WRITE=off", () => {
    const s = screen(win(), EXIT_EDITING());
    for (const a of [{ do: "key", key: 0 }, { do: "press", id: "{YES}" }, { do: "press", id: "SPOP-OPTION1" }] as Action[]) {
      const r = judge(s, a);
      expect(r.risk).toBe("navigate");
      expect(decide(off, a, r)).toEqual({ run: true });
    }
    expect(judge(s, { do: "press", id: "{YES}" }).reason).toContain("discard unsaved input");
  });
  test("a popup that drops input and also asks to save or to log off is no such popup", () => {
    const save = EXIT_EDITING();
    save.elements = save.elements.map((e) => (e.name === "SPOP-TEXTLINE1" ? { ...e, text: "Save the document first?" } : e));
    expect(judge(screen(win(), save), { do: "key", key: 0 }).risk).toBe("commit");
    expect(judge(screen(win(), save), { do: "press", id: "{YES}" }).risk).toBe("commit");
    const logoff = EXIT_EDITING();
    logoff.title = "Log Off";
    logoff.elements = logoff.elements.map((e) => (e.name === "SPOP-TEXTLINE1" ? { ...e, text: "Do you want to log off?" } : e));
    expect(judge(screen(win(), logoff), { do: "key", key: 0 })).toMatchObject({ risk: "commit", closes: true });
    expect(judge(screen(win(), logoff), { do: "press", id: "{YES}" })).toMatchObject({ risk: "commit", closes: true });
  });
});

describe("the cursor after the agent's own input (review of the S6(b) fix)", () => {
  /** A DiagDriver over a fake connection and input host: the decoder shows `s` at step `steps.get(0)`. */
  function driver(s: DiagScreen) {
    let current = s;
    const steps = new Map<number, number>();
    const conn = { n: 0, target: { host: "h", service: "3200" }, decoder: { screen: () => current, screens: () => new Map([[0, current]]) }, open: true, traffic: new Traffic(), steps, typed: new Map() };
    const log: Record<string, unknown>[] = [];
    const host = {
      async request<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
        log.push({ op, ...params });
        const title = current.windows[0]?.title ?? "";
        if (op === "windows") return { windows: [{ hwnd: 1, kind: "session", title, foreground: true }] } as T;
        if (op === "area") return { windows: [{ hwnd: 1, kind: "session", title, area: [8, 128, 1264, 837], controls: [] }] } as T;
        return {} as T;
      },
      close() {},
    };
    const d = new DiagDriver({ id: "sapgui:diag:0:0", surface: "sapgui" } as never, conn as never, 0, host as never, { bound: new Map(), live: () => true, env: { SAP_DIAG_REQUEST_MS: "50" } });
    /** SAP's next screen. */
    const next = (x: DiagScreen) => {
      current = x;
      steps.set(0, (steps.get(0) ?? 0) + 1);
    };
    return { d, log, next };
  }
  const MAIN = win({
    elements: [el({ name: "VBAK-VBELN", input: true, row: 2, col: 20 }), el({ kind: "button", name: "BT_POST", text: "Post", fcode: "ZPOST", input: true, row: 4, col: 2, width: 8 })],
    focus: { row: 4, col: 2, name: "BT_POST" },
  });
  const enter: Action = { do: "key", key: 0 };

  test("typed into a field, then Enter: judged without SAP's cursor, and it runs with SAP_WRITE=off", async () => {
    const f = driver(screen(MAIN));
    expect(decide(off, enter, await f.d.assess(enter)).run).toBe(false);
    const set: Action = { do: "set", id: "VBAK-VBELN", value: "4711" };
    expect(decide(off, set, await f.d.assess(set))).toEqual({ run: true });
    await f.d.act(set);
    expect(f.log.some((x) => x.op === "act")).toBe(true);
    const r = await f.d.assess(enter);
    expect(r.risk).toBe("navigate");
    expect(decide(off, enter, r)).toEqual({ run: true });
  });
  test("a field of the main window behind a popup: refused at assess, the popup named, before the guard", async () => {
    const popup = win({ index: 1, modal: true, title: "Pop", keys: [{ vkey: 0, key: "Enter", text: "Continue", tooltip: "", icon: "", enabled: true }], elements: [el({ name: "ZP", input: true, row: 1, col: 1 })] });
    const f = driver({ ...screen(MAIN), windows: [MAIN, popup] } as DiagScreen);
    for (const a of [{ do: "set", id: "txtVBAK-VBELN", value: "1" }, { do: "press", id: "btnBT_POST" }] as Action[])
      await expect(f.d.assess(a)).rejects.toThrow(`is in wnd[0] "${MAIN.title}", behind the popup wnd[1] "Pop" (its buttons: btn[0] "Continue")`);
    expect(f.log.some((x) => x.op === "act")).toBe(false);
  });
  test("SAP's next screen puts the cursor on Post again: Enter is a write again", async () => {
    const f = driver(screen(MAIN));
    await f.d.act({ do: "set", id: "VBAK-VBELN", value: "4711" });
    f.next(screen(MAIN));
    expect((await f.d.assess(enter)).risk).toBe("commit");
  });
  test("an input that leaves the keyboard focus where it was (the mouse wheel): Enter is still a write", async () => {
    // A field under the window's bottom edge: the screen scrolls with the wheel (plan.ts planScreenScroll).
    const f = driver(screen({ ...MAIN, elements: [...MAIN.elements, el({ name: "VBAK-VKORG", input: true, row: 40, col: 20 })] }));
    await f.d.act({ do: "scroll", id: "screen", to: "next" });
    expect(f.log.filter((x) => x.op === "act").map((x) => (x.action as { do: string }).do)).toEqual(["wheel"]);
    expect((await f.d.assess(enter)).risk).toBe("commit");
  });
});
