/**
 * The DIAG view says more than it did (the command field, value help, the window behind a popup, the toolbars,
 * HTML texts and tree states of controls): none of it is a new way to write. The guard judges the screen
 * (assessDiag), not the view text, and what the view now names is either no target at all or rated as before.
 * Synthetic screens only.
 */
import { describe, expect, test } from "bun:test";
import { commandFieldRefusal } from "../../src/core/guard.js";
import type { DiagScreen, DiagWindow } from "../../src/diag/index.js";
import { assessDiag, resolveTarget } from "../../src/sapgui-diag/index.js";

const win = (over: Partial<DiagWindow>): DiagWindow =>
  ({ index: 0, modal: false, title: "Change Thing", program: "ZPROG", dynpro: "0100", guiStatus: "", guiStatusProgram: "", size: { rows: 20, cols: 100 }, menus: [], toolbar: [{ vkey: 11, key: "Ctrl+S", text: "Save", tooltip: "", icon: "", enabled: true }], keys: [], elements: [], tabstrips: [], tables: [], controls: [], containers: [], ...over }) as DiagWindow;
const screen = (...windows: DiagWindow[]): DiagScreen => ({ mode: 0, step: 1, session: { language: "E", tcode: "ZT01" }, windows }) as DiagScreen;
const rate = (s: DiagScreen, action: Record<string, unknown>) => assessDiag(s, action as never, resolveTarget(s, action as never));

describe("the okcd line", () => {
  const s = screen(win({}));
  test("names no element: an action on it is the command field's, refused unless it is an okcode", () => {
    expect(resolveTarget(s, { do: "press", id: "okcd" } as never)).toBeUndefined();
    expect(commandFieldRefusal({ do: "set", id: "okcd", value: "/nZT02" } as never)).toBeString();
  });
  test("an okcode is rated as before: a save code is a write, a transaction navigates", () => {
    expect(rate(s, { do: "okcode", value: "/11" }).risk).toBe("commit");
    expect(rate(s, { do: "okcode", value: "/nZT02" }).risk).toBe("navigate");
    expect(rate(s, { do: "key", key: 11 }).risk).toBe("commit");
  });
});

describe("value help (f4)", () => {
  const f = { kind: "field", name: "ZF-A", text: "", row: 1, col: 20, width: 10, input: true, hidden: false, path: [], etype: 0 };
  test("a field marked (f4) is rated as one without: f4 reads, set changes input without saving", () => {
    for (const valueHelp of [true, false]) {
      const s = screen(win({ elements: [{ ...f, valueHelp } as never] }));
      expect(rate(s, { do: "f4", id: "ZF-A" }).risk).toBe("read");
      expect(rate(s, { do: "set", id: "ZF-A", value: "X" }).risk).toBe("navigate");
    }
  });
});
