/**
 * SAP-201: a Fiori refusal names the control as the user sees it, not by its id. A field without text by its label
 * (a smart field's inner input by the label of its wrapper), an entry of a dialog's list without a title by its first
 * line on screen. The verdicts do not change: the name is only said. Synthetic controls (test/helpers/fiori-fixtures.ts).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { decide, policyFromEnv, stepOf } from "../../src/core/guard.js";
import { assessAction, draftChange } from "../../src/fiori/risk.js";
import { type ControlFacts, ui5Control } from "../../src/fiori/ui5.js";
import { FakeControl, installPage, removePage } from "../helpers/fiori-fixtures.js";

const V = "app.po::ObjectPage--";
const EN = { language: "en" };
const off = policyFromEnv({ SAP_WRITE: "off" });
afterAll(removePage);

const facts = (handle: string) => ui5Control({ handle, op: "facts" }).facts as ControlFacts;

describe("a field without text is named by its label", () => {
  test("a smart field's inner input, by the label that points at its wrapper", () => {
    const wrapper = new FakeControl({ type: "sap.ui.comp.smartfield.SmartField", id: `${V}CorrespncExternalReference::Field`, isA: ["sap.ui.comp.smartfield.SmartField"], props: { editable: true } });
    const input = new FakeControl({ type: "sap.m.Input", id: `${V}CorrespncExternalReference::Field-input`, isA: ["sap.m.InputBase"], props: { value: "", editable: true, enabled: true }, parent: wrapper });
    const label = new FakeControl({ type: "sap.m.Label", id: `${V}CorrespncExternalReference::Label`, props: { text: "Your Reference" }, methods: { getLabelFor: () => wrapper.getId() } });
    installPage([label, wrapper, input]);
    const f = facts("CorrespncExternalReference::Field-input");
    expect(f.label).toBe("Your Reference");
    // A draft the session did not open: refused, and the hand-over says the label, with the id after it.
    const action = { do: "set", id: "CorrespncExternalReference::Field-input", value: "X1" } as const;
    const why = draftChange(action, f) as string;
    expect(why).toContain('input "Your Reference"');
    const a = { risk: "commit" as const, reason: why, editing: true };
    expect(stepOf(action, a)).toBe('fill in "Your Reference" (CorrespncExternalReference::Field-input) with "X1"');
    const r = decide(off, action, a, false, "fiori", "tab");
    expect(r.run).toBe(false);
    expect(r.run === false && r.refused).not.toContain('"Field-input"');
  });

  test("a field of a form element, by the element's label; a field with a text keeps its text", () => {
    const input = new FakeControl({ type: "sap.m.Input", id: `${V}netPrice`, isA: ["sap.m.InputBase"], props: { value: "", editable: true } });
    const element = new FakeControl({ type: "sap.ui.layout.form.FormElement", id: `${V}fe1`, isA: ["sap.ui.layout.form.FormElement"], methods: { getFields: () => [input], getLabelText: () => "Net Price" } });
    const box = new FakeControl({ type: "sap.m.CheckBox", id: `${V}blocked`, isA: ["sap.m.CheckBox"], props: { text: "Blocked", selected: false, editable: true } });
    installPage([element, input, box]);
    expect(facts("netPrice").label).toBe("Net Price");
    expect(assessAction({ do: "set", id: "netPrice", value: "1" }, facts("netPrice"), EN).reason).toBe('unsaved input in input "Net Price"');
    expect(facts("blocked").label).toBeUndefined();
    expect(assessAction({ do: "check", id: "blocked", value: true }, facts("blocked"), EN).reason).toContain('checkbox "Blocked"');
  });

  test("a field with no label at all is still named by the end of its id", () => {
    installPage([new FakeControl({ type: "sap.m.Input", id: `${V}lonely`, isA: ["sap.m.InputBase"], props: { value: "", editable: true } })]);
    expect(facts("lonely").label).toBeUndefined();
    expect(assessAction({ do: "set", id: "lonely", value: "1" }, facts("lonely"), EN).reason).toBe('unsaved input in input "lonely"');
  });
});

describe("an entry of a dialog's list without a title is named by its first line", () => {
  test('the Back popup\'s "Discard Draft": refused as before, said by its text, not "__item122"', () => {
    const dlg = new FakeControl({ type: "sap.m.Dialog", id: "__dialog3", isA: ["sap.m.Dialog"], props: { title: "You've made changes to this object" } });
    const list = new FakeControl({ type: "sap.m.List", id: "__list2", isA: ["sap.m.ListBase"], parent: dlg });
    const item = new FakeControl({ type: "sap.m.CustomListItem", id: "__item122", isA: ["sap.m.ListItemBase"], parent: list });
    const lab = new FakeControl({ type: "sap.m.Label", id: "__label6", props: { text: "Discard Draft" }, parent: item });
    (item.dom as unknown as { innerText: string }).innerText = "Discard Draft\nYour changes will be lost.";
    installPage([dlg, list, item, lab]);
    const f = facts("__label6");
    expect(f.id).toBe("__item122");
    expect(f.label).toBe("Discard Draft");
    const action = { do: "press", id: "__label6" } as const;
    const a = assessAction(action, f, EN);
    expect(a.risk).toBe("commit");
    expect(a.reason).toContain('customlistitem "Discard Draft"');
    const r = decide(off, action, a, false, "fiori", "tab");
    expect(r.run).toBe(false);
    expect(r.run === false && r.refused).toContain('press "Discard Draft" (__label6)');
    expect(r.run === false && r.refused).not.toContain('"__item122"');
  });
});
