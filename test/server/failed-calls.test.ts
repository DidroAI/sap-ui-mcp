/**
 * Fewer failed calls (0.8.3 release check: 0.29 failed calls a run, the v1 bar is 0.20). The 177 failed calls of its
 * 616 campaign runs, classified: half are ids the agent wrote for a screen it had not seen (most right after an okcode
 * in the same batch), then call shapes, wrong verbs, rows and columns, popups in the way. The answer to each says what
 * to send instead; a habit whose meaning is clear is taken as meant, and the guard judges what is acted on.
 * Synthetic screens and views, no SAP data.
 */
import { describe, expect, test } from "bun:test";
import { parseBatch } from "../../src/batch.js";
import { normalizeAction } from "../../src/core/action.js";
import { verbFor } from "../../src/webgui/controls.js";
import { closestFioriIds, noControl, popupInTheWay, viewHandles } from "../../src/fiori/risk.js";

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

describe("f4 without an id right after a focus: value help on the field focused", () => {
  test("[focus X, f4] is [focus X, f4 X]", () => {
    const steps = parseBatch([{ do: "focus", id: "ctxtRS38M-PROGRAMM" }, { do: "f4" }, { do: "look" }]);
    expect(steps.map((s) => s.action)).toEqual([{ do: "focus", id: "ctxtRS38M-PROGRAMM" }, { do: "f4", id: "ctxtRS38M-PROGRAMM" }]);
  });
  test("f4 without an id after anything else still says it needs one", () => {
    expect(() => parseBatch([{ do: "key", key: "Back" }, { do: "f4" }])).toThrow('Action 2 of 2: f4 needs "id"');
    expect(() => parseBatch([{ do: "f4" }])).toThrow('f4 needs "id"');
  });
});

describe("Web GUI: the verbs a grid and a field take, in the answer to a click", () => {
  test("a grid: the grid call; a field: focus or set", () => {
    expect(verbFor("GuiGridView", "wnd[0]/usr/cntlGRID1/shellcont/shell")).toBe('{"do":"grid","id":"cntlGRID1/shellcont/shell","how":"cell","row":0,"col":"<column id>"} for a cell ("how":"select" selects the row, "double" opens it)');
    expect(verbFor("GuiCTextField", "wnd[0]/usr/ctxtACGL_ITEM-HKONT[1,0]")).toBe('{"do":"focus","id":"ctxtACGL_ITEM-HKONT[1,0]"} to put the cursor in it, "set" to type into it');
  });
});

describe("Fiori: a popup in the way is named, with its buttons", () => {
  const VIEW = [
    "FIORI  Customer-manageLineItems  system S4H/300  user DIDRO_BENCH",
    "PAGE Manage Customer Line Items (#Customer-manageLineItems&/)",
    "(the page behind the popup: 44 lines, not repeated here; close the popup to work on it)",
    'POPUP ValueHelpDialog #valueHelpDialog "Journal Entry Date": "Journal Entry Date"',
    '  Title #valueHelpDialog-title "Journal Entry Date": "Define Conditions: Journal Entry Date"',
    '  P13nFilterPanel #filterPanel "Filter"',
    '    Button #__button24 "Add Condition"',
    '  Button #removeSelItems tooltip="Remove All"',
    '  AssociativeOverflowToolbar #valueHelpDialog-footer "Journal Entry Date":',
    '    Button #valueHelpDialog-ok "Journal Entry Date": "OK"',
    '    Button #cancel "Journal Entry Date": "Cancel"',
  ].join("\n");
  test("the popup on top, by its kind and title, and its last buttons with text", () => {
    expect(popupInTheWay(VIEW)).toBe('ValueHelpDialog "Journal Entry Date" is open (its buttons: #__button24 "Add Condition", #valueHelpDialog-ok "OK", #cancel "Cancel")');
  });
  test("a label written as an id that is the popup's title too: its buttons, title and toolbar are not taken for that control", () => {
    const close = closestFioriIds(viewHandles(VIEW), "Journal Entry Date");
    expect(close.join(" ")).not.toContain('"Journal Entry Date"');
    expect(noControl("Journal Entry Date", close).message).not.toMatch(/closest: (cancel|valueHelpDialog)/);
  });
  test("one field of that label beside the popup: that field first", () => {
    const close = closestFioriIds(viewHandles(`${VIEW}\n  DatePicker #postingDate "Journal Entry Date": ""`), "Journal Entry Date");
    expect(close[0]).toBe('postingDate (DatePicker "Journal Entry Date")');
  });
  test("two fields of that label: neither is said to be it", () => {
    const close = closestFioriIds(viewHandles(`${VIEW}\n  DatePicker #from "Journal Entry Date": ""\n  DatePicker #to "Journal Entry Date": ""`), "Journal Entry Date");
    expect(close.join(" ")).not.toContain('(DatePicker "Journal Entry Date")');
  });
  test("no popup in the view: nothing to name", () => {
    expect(popupInTheWay("FIORI  X\nPAGE Y\nButton #b \"Go\"")).toBeUndefined();
  });
});
