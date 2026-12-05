/**
 * What the DIAG view says about how to act, besides the elements themselves: the command field.
 * Synthetic screens only (invented names and values).
 */
import { describe, expect, test } from "bun:test";
import type { DiagElement, DiagScreen, DiagWindow } from "../../src/diag/screen.js";
import { diagView } from "../../src/diag/view.js";

const win = (over: Partial<DiagWindow>): DiagWindow =>
  ({ index: 0, modal: false, title: "T", program: "ZPROG", dynpro: "0100", guiStatus: "", guiStatusProgram: "", size: { rows: 20, cols: 100 }, menus: [], toolbar: [], keys: [], elements: [], tabstrips: [], tables: [], controls: [], containers: [], ...over }) as DiagWindow;

const screen = (...windows: DiagWindow[]): DiagScreen => ({ mode: 0, step: 1, session: { system: "XYZ", client: "100", tcode: "ZT01" }, windows }) as DiagScreen;

const field = (over: Partial<DiagElement>): DiagElement => ({ kind: "field", name: "ZF-A", text: "", row: 1, col: 20, width: 10, input: true, hidden: false, path: [], etype: 0, ...over });

const POPUP = win({ index: 1, modal: true, title: "Confirm", program: "ZPOP", dynpro: "0200", position: { row: 5, col: 10 }, size: { rows: 5, cols: 40 } });

describe("the command field", () => {
  test("the main window has an okcd line, in the compact and the full view", () => {
    for (const compact of [true, false]) {
      const lines = diagView(screen(win({})), { compact }).split("\n");
      expect(lines[1]).toBe('WINDOW 0  "T"  area 20x100');
      expect(lines[2]).toBe("okcd  command-field");
    }
  });
  test("SAP Easy Access has it too: the command field is what is used there", () => {
    expect(diagView(screen(win({ program: "SAPLSMTR_NAVIGATION" })), { compact: true })).toContain("\nokcd  command-field");
  });
  test("not while a popup is open (an okcode is refused then), nor without the chrome", () => {
    expect(diagView(screen(win({}), POPUP))).not.toContain("okcd");
    expect(diagView(screen(win({})), { chrome: false })).not.toContain("okcd");
  });
  test("a field is still printed as before", () => {
    expect(diagView(screen(win({ elements: [field({ text: "A1" })] })))).toContain("r1  ZF-A@20=[A1]");
  });
});
