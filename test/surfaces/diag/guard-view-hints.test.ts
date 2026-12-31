/**
 * The DIAG view says more than it did (the command field, value help, the window behind a popup, the toolbars,
 * HTML texts and tree states of controls): none of it is a new way to write. The guard judges the screen
 * (assessDiag), not the view text, and what the view now names is either no target at all or rated as before.
 * One verdict is stricter: a toolbar or an HTML control docked beside a main window (ME23N's help pane) is now on
 * that window, so Enter after Tab there is rated a write (the cursor may be in the control). Synthetic screens only.
 */
import { describe, expect, test } from "bun:test";
import { commandFieldRefusal } from "../../../src/guard/guard.js";
import type { DiagControl, DiagScreen, DiagWindow } from "../../../src/surfaces/diag/decoder/index.js";
import { assessDiag, greyedRefusal, noTargetText, resolveTarget } from "../../../src/surfaces/diag/index.js";
import { planToolbar } from "../../../src/surfaces/diag/plan.js";
import { fakeDriver, screen as fakeScreen, win as fakeWin } from "./fake-driver.js";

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

describe("a value help popup over a field: the window behind is only named in the compact view", () => {
  const f = { kind: "field", name: "ZF-TYPE", text: "", row: 1, col: 20, width: 4, input: true, hidden: false, path: [], etype: 0, valueHelp: true };
  const main = win({ elements: [f as never] });
  const help = win({ index: 1, modal: true, title: "Thing Type (2 Entries)", program: "ZHELP", dynpro: "0100", toolbar: [{ vkey: 0, key: "Enter", text: "Continue", tooltip: "", icon: "", enabled: true }], list: { rows: [{ row: 1, cells: [{ col: 1, text: "AA", width: 2 }] }] } as never });
  const s = screen(main, help);
  test("the field behind was never a target while the popup is open: actions go to the popup", () => {
    expect(resolveTarget(s, { do: "set", id: "ZF-TYPE", value: "AA" } as never)).toBeUndefined();
    // Closed, it is the field again.
    expect(resolveTarget(screen(main), { do: "set", id: "ZF-TYPE", value: "AA" } as never)).toMatchObject({ kind: "element" });
  });
  test("the hit list and the popup's keys are rated as before", () => {
    expect(rate(s, { do: "dblclick", id: "@1,1" }).risk).toBe("navigate");
    expect(rate(s, { do: "key", key: 0 }).risk).not.toBe("commit");
    // A save key of the window behind is still a write.
    expect(rate(s, { do: "key", key: 11 }).risk).toBe("commit");
  });
});

describe("controls the decoder now reads: a toolbar control's buttons, an HTML page, a tree's open folders", () => {
  const box = { row: 2, col: 1, width: 80, height: 10 };
  const bar = { id: 107, kind: "toolbar", type: "SAP.Toolbar.1", container: "BOX", area: box, buttons: [
    { fcode: "&ZDETAIL", text: "Detailed Display", tooltip: "", icon: "", enabled: true },
    { fcode: "ZDEL", text: "Delete", tooltip: "", icon: "", enabled: true },
  ] };
  const html = { id: 105, kind: "html", type: "SAP.HTMLControl.1", container: "BOX", area: box, text: "Press Save to post" };
  const node = (key: string, parent: string, depth: number, expanded: boolean, text: string) => ({ key, parent, depth, text, items: {}, folder: expanded || depth < 2, expanded, hidden: false, disabled: false });
  const treeOf = (open: boolean) => ({ id: 108, kind: "tree", type: "SAP.TableTreeControl.1", container: "BOX", area: box, tree: { headers: [], nodes: [node("N1", "", 0, open, "All"), node("N2", "N1", 1, false, "Plant 1000")] } });
  const s = (open: boolean, extra: unknown[] = [bar, html]) => screen(win({ title: "Display Stock", toolbar: [], controls: [...extra, treeOf(open)] as never }));
  test("a toolbar button's text is no element: press by it is still a write it cannot see, refused with writes off", () => {
    for (const id of ["Detailed Display", "Delete", "{ZDEL}"]) {
      expect(resolveTarget(s(true), { do: "press", id } as never)).toBeUndefined();
      expect(rate(s(true), { do: "press", id }).risk).toBe("commit");
    }
  });
  test("the toolbar action is rated by the words the agent wrote, the same with or without the decoded buttons", () => {
    for (const button of ["Detailed Display", "Delete", "&ZDETAIL"]) {
      const a = { do: "toolbar", id: "BOX", button };
      expect(rate(s(true), a)).toEqual(rate(s(true, []), a));
    }
    expect(rate(s(true), { do: "toolbar", id: "BOX", button: "Delete" }).risk).toBe("commit");
  });
  test("a toolbar control's buttons are read only: the toolbar action and a press by their text say so", () => {
    const only = (extra: unknown[]) => screen(win({ title: "Display Stock", toolbar: [], controls: extra as never }));
    for (const id of ["BOX", "shell 107", "107"]) expect(() => planToolbar(only([bar]), { do: "toolbar", id, button: "Detailed Display" } as never, {} as never)).toThrow("BOX is a toolbar control: its buttons are read only");
    for (const id of ["Detailed Display", "{ZDEL}"]) expect(noTargetText(only([bar]), id)).toContain("is a button of the toolbar control BOX: its buttons are read only");
    // An id that names nothing is said as before.
    expect(() => planToolbar(only([bar, html]), { do: "toolbar", id: "NOPE", button: "x" } as never, {} as never)).toThrow('No grid "NOPE"');
  });
  test("the driver says it before the guard rates it, and sends nothing", async () => {
    const f = fakeDriver(screen(win({ title: "Display Stock", toolbar: [], controls: [bar] as never })));
    await expect(f.d.assess({ do: "toolbar", id: "BOX", button: "Delete" })).rejects.toThrow("BOX is a toolbar control: its buttons are read only");
    await expect(f.d.assess({ do: "press", id: "Delete" })).rejects.toThrow('"Delete" is a button of the toolbar control BOX');
    expect(f.log.filter((x) => x.op === "act")).toEqual([]);
  });
  test("a docked toolbar or HTML control on the main window: Enter after Tab is a write, without one it navigates", () => {
    const docked = (kind: string) => ({ id: 105, kind, type: kind === "html" ? "SAP.HTMLControl.1" : "SAP.Toolbar.1", buttons: kind === "toolbar" ? [{ fcode: "HIDEHELP", text: "Close", tooltip: "Close", icon: "", enabled: true }] : undefined, text: "Help" });
    const enter = (controls: unknown[]) => assessDiag(screen(win({ controls: controls as never })), { do: "key", key: 0 } as never, undefined, { tabbed: true });
    expect(enter([]).risk).toBe("navigate");
    for (const kind of ["toolbar", "html"]) expect(enter([docked(kind)])).toMatchObject({ risk: "commit", reason: expect.stringContaining(`in the ${kind} control 105`) });
  });
  test("an HTML page's text is no target", () => {
    expect(resolveTarget(s(true), { do: "press", id: "Press Save to post" } as never)).toBeUndefined();
    expect(rate(s(true), { do: "press", id: "Press Save to post" }).risk).toBe("commit");
  });
  test("a node in a folder SAP opened is rated as a node on show always was", () => {
    // Closed: the node is not on show, so its key names nothing (the agent is told to expand first).
    expect(resolveTarget(s(false), { do: "press", id: "{N2}" } as never)).toBeUndefined();
    const open = s(true);
    expect(resolveTarget(open, { do: "press", id: "{N2}" } as never)).toMatchObject({ kind: "node", line: 1 });
    expect(rate(open, { do: "press", id: "{N2}" }).risk).toBe(rate(open, { do: "press", id: "{N1}" }).risk);
    expect(rate(open, { do: "dblclick", id: "{N2}" }).risk).toBe("navigate");
    expect(rate(open, { do: "tree", id: "BOX", node: "N2", how: "double" }).risk).toBe("navigate");
    expect(rate(open, { do: "tree", id: "BOX", node: "N2", how: "expand" }).risk).toBe("read");
  });
});

// From the review of 75cc736 (DIAG P2 items). Coverage only: the review's "tree shownNodes ignores local expand state" was stale (DiagDriver.judging already applies it).
describe("a tree node in a folder the keyboard opened", () => {
  // The fake driver's screen and window, as in the driver's other tests.
  const screen = fakeScreen;
  const win = fakeWin;
  const node = (key: string, parent: string, depth: number, folder: boolean) => ({ key, parent, depth, text: key, items: {}, folder, expanded: false, hidden: false, disabled: false });
  const tree: DiagControl = { id: 7, kind: "tree", type: "SAP.TableTreeControl.1", container: "NAV", area: { row: 2, col: 2, width: 40, height: 10 }, tree: { headers: [], nodes: [node("F1", "", 0, true), node("C1", "F1", 1, false)] } };
  test("resolves by its key before SAP sends a new screen", async () => {
    const f = fakeDriver(screen([win({ controls: [tree] })]));
    await expect(f.d.assess({ do: "select", id: "{C1}" })).rejects.toThrow('No control "{C1}" on this screen');
    // What the driver keeps after it expanded F1 with the keyboard (DiagDriver.local).
    (f.d as unknown as { local: Map<number, { count: number; nodes: Map<string, boolean> }> }).local.set(7, { count: 2, nodes: new Map([["F1", true]]) });
    expect((await f.d.assess({ do: "select", id: "{C1}" })).risk).toBe("navigate");
  });
});

describe("compact folds keep every key and button what it was", () => {
  const key = (vkey: number, k: string, text: string, enabled = true) => ({ vkey, key: k, text, tooltip: "", icon: "", enabled });
  const keys = [key(3, "F3", "Back"), ...Array.from({ length: 15 }, (_, i) => key(13 + i, `Shift+F${i + 1}`, `Thing ${i + 1}`)), key(37, "Ctrl+Shift+F1", "Post"), key(11, "Ctrl+S", "Save", false)];
  const b = { kind: "button", name: "%_ZS_%_APP_%-VALU_PUSH", text: "", tooltip: "Multiple selection", row: 1, col: 78, width: 3, input: true, hidden: false, path: [], etype: 0, fcode: "%002" };
  const s = screen(win({ title: "Thing selection", toolbar: [], keys, elements: [b as never] }));
  test("a key past the compact view's first 12 is pressed by text or key, and a write stays a write", () => {
    expect(resolveTarget(s, { do: "press", id: "Post" } as never)).toMatchObject({ kind: "key" });
    expect(rate(s, { do: "press", id: "Post" }).risk).toBe("commit");
    expect(rate(s, { do: "key", key: 37 }).risk).toBe("commit");
  });
  test("a greyed out key the compact view does not list is still found, and rated a write", () => {
    expect(resolveTarget(s, { do: "press", id: "Save" } as never)).toMatchObject({ kind: "key", key: { vkey: 11, enabled: false } });
    expect(rate(s, { do: "press", id: "Save" }).risk).toBe("commit");
    expect(greyedRefusal(s, { do: "press", id: "Save" } as never, resolveTarget(s, { do: "press", id: "Save" } as never))).toBeString();
  });
  test("the multiple selection button by its place is the same button as by its function code", () => {
    const byPlace = resolveTarget(s, { do: "press", id: "@1,78" } as never);
    const byCode = resolveTarget(s, { do: "press", id: "{%002}" } as never);
    expect(byPlace?.kind === "element" && byCode?.kind === "element" && byPlace.element === byCode.element).toBe(true);
    expect(rate(s, { do: "press", id: "@1,78" }).risk).toBe(rate(s, { do: "press", id: "{%002}" }).risk);
  });
});
