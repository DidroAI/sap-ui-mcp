import { describe, expect, test } from "bun:test";
import { actionText, normalizeAction, normalizeKey, oneLine, VERBS } from "../../src/guard/action.js";
import { ActionError } from "../../src/core/types.js";

describe("normalizeAction", () => {
  test("a key given as value becomes key: assess and act read the same thing", () => {
    expect(normalizeAction({ do: "key", value: 11 })).toEqual({ do: "key", key: 11 });
    expect(normalizeAction({ do: "key", value: "11" })).toEqual({ do: "key", key: 11 });
    expect(normalizeAction({ do: "key", key: 0, value: 11 })).toEqual({ do: "key", key: 0 });
    expect(normalizeAction({ do: "key", key: " 8 " })).toEqual({ do: "key", key: 8 });
  });
  test("key names come out in one spelling", () => {
    expect(normalizeKey("enter")).toBe("Enter");
    expect(normalizeKey("RETURN")).toBe("Enter");
    // A key copied the way the views print it, the button's text first (round 2: "Next page (Shift+F11)").
    expect(normalizeKey("Next page (Shift+F11)")).toBe("Shift+F11");
    expect(normalizeKey("Next Page (PageDown)")).toBe("PageDown");
    expect(normalizeKey("Display (Ctrl+F2)")).toBe("Control+F2");
    expect(normalizeKey("Weird (thing)")).toBeUndefined();
    expect(normalizeKey("ctrl+S")).toBe("Control+s");
    expect(normalizeKey("shift + tab")).toBe("Shift+Tab");
    expect(normalizeKey("Shift+Control+f1")).toBe("Control+Shift+F1");
    expect(normalizeKey("pagedown")).toBe("PageDown");
    expect(normalizeKey("Back")).toBe("Back");
    expect(normalizeKey("f24")).toBe("F24");
  });
  test("anything else as a key is refused", () => {
    for (const bad of [undefined, null, NaN, 1.5, -1, 100, "100", "", "F25", "s", "Shift+s", "Hyper+Enter", true, "Enter+Enter+"])
      expect(() => normalizeAction({ do: "key", key: bad })).toThrow(ActionError);
    expect(() => normalizeAction({ do: "key", key: { n: 11 } })).toThrow(ActionError);
    expect(() => normalizeAction({ do: "key" })).toThrow(ActionError);
  });
  test("a button's text of two words or more as the key is kept for SAP GUI and Web GUI to press that button (bench M5)", () => {
    expect(normalizeAction({ do: "key", key: " Post  Goods Issue " })).toEqual({ do: "key", key: "Post Goods Issue" });
    expect(normalizeAction({ do: "key", value: "Process Open Items" })).toEqual({ do: "key", key: "Process Open Items" });
    // A key written wrong is still refused: one word, a function key or a modifier in it.
    for (const bad of ["Entr", "Shitf F3", "Ctrl Shift Foo", "F25 now", "Post+Goods"]) expect(() => normalizeAction({ do: "key", key: bad })).toThrow(ActionError);
  });
  test("do is trimmed, lower-cased, and must be known", () => {
    expect(normalizeAction({ do: " Press ", id: "btn[8]" })).toEqual({ do: "press", id: "btn[8]" });
    expect(normalizeAction({ do: "fill", id: "x", value: "1" }).do).toBe("set");
    expect(normalizeAction({ do: "double", id: "x" }).do).toBe("dblclick");
    for (const bad of ["", "save", "press\nokcode", "eval", 3, undefined]) expect(() => normalizeAction({ do: bad, id: "x" })).toThrow(ActionError);
    expect(() => normalizeAction(null)).toThrow(ActionError);
    expect(() => normalizeAction("press")).toThrow(ActionError);
    expect(VERBS).toContain("okcode");
  });
  test("line breaks leave string values and ids", () => {
    // The value of a set keeps its lines (a text editor has lines): one "\n" each, none at either end.
    expect(normalizeAction({ do: "set", id: "ctxtA\r\n", value: "OR\r\n/nSE38\r" })).toEqual({ do: "set", id: "ctxtA", value: "OR\n/nSE38" });
    expect(normalizeAction({ do: "set", id: "ed", value: "\none\r\rtwo\n\n" })).toEqual({ do: "set", id: "ed", value: "one\n\ntwo" });
    // A field that has one line gets a space for each run of line breaks, never Enter.
    expect(oneLine("OR\n/nSE38")).toEqual({ text: "OR /nSE38", had: true });
    expect(oneLine("OR")).toEqual({ text: "OR", had: false });
    expect(normalizeAction({ do: "okcode", value: " /nVA03\n" })).toEqual({ do: "okcode", value: "/nVA03" });
    expect(normalizeAction({ do: "tree", id: "shell", node: "  4\n", how: "double" })).toEqual({ do: "tree", id: "shell", node: "  4", how: "double" });
    expect(normalizeAction({ do: "combo", id: "c", key: "PR\nOG" })).toEqual({ do: "combo", id: "c", key: "PROG" });
  });
  test("values are scalars; ids are strings", () => {
    expect(() => normalizeAction({ do: "set", id: "x", value: ["a\n"] })).toThrow(ActionError);
    expect(() => normalizeAction({ do: "set", id: "x", value: { toString: "x" } })).toThrow(ActionError);
    expect(() => normalizeAction({ do: "press", id: 5 })).toThrow(ActionError);
    expect(() => normalizeAction({ do: "grid", id: "g", row: 1.5, col: "A" })).toThrow(ActionError);
    expect(normalizeAction({ do: "check", id: "x", value: true })).toEqual({ do: "check", id: "x", value: true });
    expect(normalizeAction({ do: "grid", id: "g", row: 0, col: 3 })).toEqual({ do: "grid", id: "g", row: 0, col: "3" });
  });
  test("okcode needs a string", () => {
    for (const bad of [undefined, 11, "", "  ", true]) expect(() => normalizeAction({ do: "okcode", value: bad })).toThrow(ActionError);
  });
  test("habits of agents taken as meant: open's app as id, okcode's command as key or id, select on a dropdown, a tab joined with -", () => {
    expect(normalizeAction({ do: "open", id: "#Supplier-manageLineItems" })).toEqual({ do: "open", app: "#Supplier-manageLineItems" });
    expect(normalizeAction({ do: "okcode", id: "", key: "/nFD10N" })).toEqual({ do: "okcode", id: "", value: "/nFD10N" });
    expect(normalizeAction({ do: "okcode", id: "/nVA03" })).toEqual({ do: "okcode", value: "/nVA03" });
    // Not a command: refused as before (the command field's id is no command).
    for (const bad of [{ id: "okcd" }, { key: "VA03" }, { key: 11 }, { id: "/app/con[0]/ses[0]/wnd[0]/tbar[0]/okcd" }])
      expect(() => normalizeAction({ do: "okcode", ...bad })).toThrow('okcode needs "value"');
    for (const cmd of ["/n", "/i", "/o", "/*VA03", "/n/SCWM/MON", "/n*SE38 RS38M-PROGRAMM=Z"]) expect(normalizeAction({ do: "okcode", key: cmd })).toEqual({ do: "okcode", value: cmd });
    expect(normalizeAction({ do: "select", id: "cmbVBAK-AUGRU", value: "102" })).toEqual({ do: "combo", id: "cmbVBAK-AUGRU", value: "102" });
    expect(normalizeAction({ do: "select", id: "wnd[0]/usr/cmbVBAP-MSR_RET_REASON", value: 3 })).toEqual({ do: "combo", id: "wnd[0]/usr/cmbVBAP-MSR_RET_REASON", value: 3 });
    // A select that is not a choice in a dropdown stays one.
    expect(normalizeAction({ do: "select", id: "tabpT\\01" }).do).toBe("select");
    expect(normalizeAction({ do: "select", id: "cmbX", value: true }).do).toBe("select");
    expect(normalizeAction({ do: "select", id: "tblT", row: 1, value: "x" }).do).toBe("select");
    expect(normalizeAction({ do: "press", id: "tabsTAXI_TABSTRIP_OVERVIEW-tabpT\\01" })).toEqual({ do: "press", id: "tabsTAXI_TABSTRIP_OVERVIEW/tabpT\\01" });
    expect(normalizeAction({ do: "select", id: "wnd[0]/usr/tabsMYTABSTRIP-tabpRFAK" }).id).toBe("wnd[0]/usr/tabsMYTABSTRIP/tabpRFAK");
    expect(normalizeAction({ do: "set", id: "ctxtVBAK-VBELN", value: "1" }).id).toBe("ctxtVBAK-VBELN");
  });
  test("the result cannot be changed afterwards", () => {
    const a = normalizeAction({ do: "key", key: 0 });
    expect(Object.isFrozen(a)).toBe(true);
    expect(() => {
      (a as { key: unknown }).key = 11;
    }).toThrow();
  });
  test("scroll: a row counted from 0, or a direction in one spelling", () => {
    expect(normalizeAction({ do: "scroll", id: "g", to: 120 })).toEqual({ do: "scroll", id: "g", to: 120 });
    expect(normalizeAction({ do: "scroll", id: "g", to: " 120 " })).toEqual({ do: "scroll", id: "g", to: 120 });
    expect(normalizeAction({ do: "scroll", id: "g", to: "Next" })).toEqual({ do: "scroll", id: "g", to: "next" });
    // Fiori's words for the same.
    expect(normalizeAction({ do: "scroll", to: "down" })).toEqual({ do: "scroll", to: "next" });
    expect(normalizeAction({ do: "scroll", to: "bottom" })).toEqual({ do: "scroll", to: "last" });
    expect(normalizeAction({ do: "scroll", how: "down" })).toEqual({ do: "scroll", how: "down" });
    for (const bad of [-1, 1.5, "sideways", true]) expect(() => normalizeAction({ do: "scroll", id: "g", to: bad })).toThrow('scroll "to" is a row number');
  });
  test("actionText does not depend on property order", () => {
    expect(actionText(normalizeAction({ do: "set", value: "1", id: "x" }))).toBe(actionText(normalizeAction({ id: "x", do: "set", value: "1" })));
  });
});

describe("SAP's names for its function keys (Astra's review, 2026-11-23)", () => {
  test("Execute, Save, Cancel and Exit are their key numbers; Enter and Back as before", () => {
    expect(normalizeAction({ do: "key", key: "Execute" }).key).toBe(8);
    expect(normalizeAction({ do: "key", key: "save" }).key).toBe(11);
    expect(normalizeAction({ do: "key", key: "Cancel" }).key).toBe(12);
    expect(normalizeAction({ do: "key", key: "Exit" }).key).toBe(15);
    expect(normalizeAction({ do: "key", key: "Enter" }).key).toBe("Enter");
    expect(normalizeAction({ do: "key", key: "Shift+F3" }).key).toBe("Shift+F3");
  });
});

// Fewer failed calls (0.8.3 release check): a habit whose meaning is clear is taken as meant.
describe('"button" for "id" on a press: the id the agent meant', () => {
  test('{"do":"press","button":"btn[19]"} is a press of btn[19]', () => {
    expect(normalizeAction({ do: "press", button: "btn[19]" })).toEqual({ do: "press", id: "btn[19]" });
    expect(normalizeAction({ do: "click", button: "wnd[1]/tbar[0]/btn[0]" })).toEqual({ do: "click", id: "wnd[1]/tbar[0]/btn[0]" });
  });
  test('with an id, "button" keeps its meaning (an entry of a menu button)', () => {
    expect(normalizeAction({ do: "press", id: "shell[0]", button: "Expand subtree" })).toEqual({ do: "press", id: "shell[0]", button: "Expand subtree" });
  });
  test('other verbs still need "id"', () => {
    expect(() => normalizeAction({ do: "set", button: "btn[1]", value: "x" })).toThrow('set needs "id"');
  });
});
