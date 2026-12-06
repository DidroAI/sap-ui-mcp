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
      expect(lines[1]).toBe(compact ? 'WINDOW wnd[0]  "T"' : 'WINDOW 0  "T"  area 20x100');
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

describe("value help and the fields line", () => {
  const s = screen(win({ elements: [field({ name: "ZF-A", valueHelp: true }), field({ name: "ZF-B", col: 40, text: "B1", input: false, valueHelp: true }), field({ name: "ZF-C", col: 60, required: true, valueHelp: true }), field({ name: "ZF-D", col: 80 })] }));
  test("a field with a value help is marked (f4), input or read-only; one without is not", () => {
    expect(diagView(s, { compact: true })).toContain(['ctxtZF-A  field   = ""  (edit)  (f4)', 'ctxtZF-B  field   = "B1"  (read-only)  (f4)', 'ctxtZF-C  field   = ""  (edit)  required  (f4)', 'txtZF-D  field   = ""  (edit)'].join("\n"));
    expect(diagView(s)).toContain('r1  ZF-A@20=[] (f4)  ZF-B@40="B1" (f4)  ZF-C@60=[] (f4) (required)  ZF-D@80=[]');
  });
  test("one line under the header says how fields read, and names (f4) only when a field has it", () => {
    expect(diagView(s).split("\n")[1]).toBe('fields  =[v] takes input, ="v" read-only, (f4) value help');
    expect(diagView(screen(win({ elements: [field({})] }))).split("\n")[1]).toBe('fields  =[v] takes input, ="v" read-only');
  });
  test("not in the compact view: its fields read as on the other surfaces", () => {
    expect(diagView(s, { compact: true })).not.toContain("fields  ");
  });
  test("no fields line on a screen without fields, nor without the chrome", () => {
    expect(diagView(screen(win({ elements: [{ ...field({}), kind: "label", name: "", text: "Hello" }] })))).not.toContain("fields  ");
    expect(diagView(s, { chrome: false })).not.toContain("fields  ");
  });
});

describe("a window behind a popup", () => {
  const main = win({ title: "Change Thing", menus: [{ path: [1], text: "Thing", accelerator: "", enabled: true, separator: false, children: [] }], elements: [field({ name: "ZF-A", text: "A1" }), field({ name: "ZF-B", row: 2, text: "B1" })] });
  const help = win({ index: 1, modal: true, title: "Thing Type (2 Entries)", program: "ZHELP", dynpro: "0100", position: { row: 3, col: 20 }, size: { rows: 6, cols: 30 }, list: { rows: [{ row: 1, cells: [{ col: 1, text: "AA", width: 2 }] }, { row: 2, cells: [{ col: 1, text: "AB", width: 2 }] }] } });
  test("compact: as the other surfaces shorten it, its values kept, its menus and keys counted", () => {
    const lines = diagView(screen(main, help), { compact: true }).split("\n");
    expect(lines.slice(1, 6)).toEqual([
      'WINDOW wnd[0]  "Change Thing"',
      'txtZF-A  field   = "A1"  (edit)',
      'txtZF-B  field   = "B1"  (edit)',
      "  (2 more lines behind the popup: buttons, menus, read-only and empty fields, list rows; sap_look full=true shows them)",
      'WINDOW wnd[1]  "Thing Type (2 Entries)"',
    ]);
    expect(lines.join("\n")).not.toContain("mbar");
    expect(lines).toContain("r1  AA@1");
  });
  test("the full view keeps it whole", () => {
    const v = diagView(screen(main, help));
    expect(v).toContain("r1  ZF-A@20=[A1]");
    expect(v).toContain("(behind the popup: its keys and toolbar are left out)");
  });
  test("a window with nothing to fold keeps its lines", () => {
    expect(diagView(screen(win({ title: "Empty" }), help), { compact: true })).not.toContain("blocked");
  });
});

describe("compact folds: keys, greyed out keys, multiple selection buttons", () => {
  const key = (vkey: number, k: string, text: string, enabled = true) => ({ vkey, key: k, text, tooltip: "", icon: "", enabled });
  const many = Array.from({ length: 15 }, (_, i) => key(13 + i, `Shift+F${i + 1}`, `Thing ${i + 1}`));
  const s = screen(win({ keys: [key(3, "F3", "Back"), ...many, key(11, "Ctrl+S", "Save", false)] }));
  test("the first 12 keys (the standard toolbar's counted), then how many more and where they are", () => {
    const lines = diagView(s, { compact: true }).split("\n");
    // Back and Shift+F3 (Exit) are on the standard toolbar, as SAP GUI shows them; the keys without a button on one line.
    expect(lines).toContain("tbar[0]  toolbar  Back {btn[3]} (F3), Thing 3 {btn[15]} (Shift+F3)");
    const keys = lines.find((l) => l.startsWith("keys  keys  ")) ?? "";
    // Twelve keys in all, those of the standard toolbar counted.
    expect(keys.replace(/ {2}\(.*$/, "").split(", ")).toHaveLength(10);
    expect(keys).toStartWith("keys  keys  Thing 1 (Shift+F1), Thing 2 (Shift+F2), Thing 4 (Shift+F4)");
    expect(keys).toEndWith("  (4 more: sap_look full=true lists them)");
  });
  test("the full view lists every key, and what SAP greys out; the compact view leaves greyed out keys to the refusal", () => {
    const full = diagView(s);
    expect(full).toContain("Thing 15 (Shift+F15)");
    expect(full).toContain("greyed out (SAP does not offer it on this screen): Save (Ctrl+S)");
    expect(diagView(s, { compact: true })).not.toContain("greyed out");
  });
  test("a multiple selection button by its place in the compact view, with its function code in the full view", () => {
    const b = { kind: "button", name: "%_ZS_%_APP_%-VALU_PUSH", text: "", tooltip: "Multiple selection", row: 1, col: 78, width: 3, input: true, hidden: false, path: [], etype: 0, fcode: "%00212000001154945" } as DiagElement;
    expect(diagView(screen(win({ elements: [b] })), { compact: true })).toContain("\nbtn%_ZS_%_APP_%-VALU_PUSH  button  Multiple selection");
    expect(diagView(screen(win({ elements: [b] })), { compact: true })).not.toContain("%00212000001154945");
    expect(diagView(screen(win({ elements: [b] })))).toContain("r1  <Multiple selection>{%00212000001154945}@78");
    // Another button goes by its name, its function code left out; one without a name by its place and function code.
    expect(diagView(screen(win({ elements: [{ ...b, name: "ZB", tooltip: "", text: "Go", fcode: "ZGO" }] })), { compact: true })).toEndWith("\nbtnZB  button  Go");
    expect(diagView(screen(win({ elements: [{ ...b, name: "", tooltip: "", text: "Go", fcode: "ZGO" }] })), { compact: true })).toEndWith("\n@1,78  button  Go {ZGO}");
  });
  test("the multiple selection buttons of several fields: one line, their names in braces", () => {
    const b = (n: string, row: number) => ({ kind: "button", name: `%_${n}_%_APP_%-VALU_PUSH`, text: "", tooltip: "Multiple selection", row, col: 78, width: 3, input: true, hidden: false, path: [], etype: 0, fcode: `%00${row}` }) as DiagElement;
    expect(diagView(screen(win({ elements: [b("ZS", 1), b("ZT", 2)] })), { compact: true })).toContain("\nbtn%_Z{S,T}_%_APP_%-VALU_PUSH  button  Multiple selection  (2 buttons: one id per name in braces)");
  });
});
