/**
 * What the Fiori reader shows of controls a screen-fidelity audit found missing
 * or wrong. Synthetic controls (test/fiori-fixtures.ts): no SAP data.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { assessAction } from "../src/fiori/risk.js";
import { ui5Control, ui5Look } from "../src/fiori/ui5.js";
import { FakeControl, installPage, marked, removePage } from "./fiori-fixtures.js";

afterAll(removePage);

describe("value help: a field with a value-help icon says (f4)", () => {
  const page = () => {
    const withHelp = new FakeControl({ type: "sap.m.Input", id: "app--Plant", isA: ["sap.m.InputBase"], props: { value: "1010", editable: true }, parts: ["vhi"] });
    const without = new FakeControl({ type: "sap.m.Input", id: "app--Note", isA: ["sap.m.InputBase"], props: { value: "x", editable: true } });
    installPage([withHelp, without]);
    return [withHelp, without];
  };
  test("the marker is on the field with the icon only, in compact and in full", () => {
    page();
    const lines = ui5Look({ compact: true }).split("\n");
    expect(lines).toContain('Input #Plant "1010" (f4)');
    expect(lines).toContain('Input #Note "x"');
    expect(ui5Look({ compact: false })).toContain('sap.m.Input id=app--Plant value="1010" (f4)');
  });
  test("an icon that is not drawn (a read-only field) gives no marker", () => {
    const [withHelp] = page();
    withHelp!.part.vhi!.getBoundingClientRect = () => ({ width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 });
    expect(ui5Look({ compact: true })).not.toContain("(f4)");
  });
  test("f4 on the handle the view shows marks the icon; f4 is judged a read", () => {
    const controls = page();
    expect(ui5Control({ handle: "Plant", op: "f4" })).toMatchObject({ status: "TARGET", note: "value help of Input #Plant" });
    expect(marked(controls)).toBe("app--Plant-vhi");
    const facts = ui5Control({ handle: "Plant", op: "facts" }).facts;
    expect(assessAction({ do: "f4", id: "Plant" }, facts).risk).toBe("read");
  });
});

describe("a header item whose ariaLabelledBy is a string property", () => {
  test("is read, not printed as a JS error; the number in red says (error)", () => {
    // sap.m.HeaderContainerItemContainer has a string property ariaLabelledBy (often ""), not the association.
    const item = new FakeControl({ type: "sap.m.HeaderContainerItemContainer", id: "__container2", props: { position: 1 }, methods: { getAriaLabelledBy: () => "" } });
    const named = new FakeControl({ type: "sap.m.HeaderContainerItemContainer", id: "__container3", props: { position: 2 }, methods: { getAriaLabelledBy: () => "app--lblA app--lblB" } });
    const lblA = new FakeControl({ type: "sap.m.Text", id: "app--lblA", props: { text: "Open" }, hidden: true });
    const lblB = new FakeControl({ type: "sap.m.Text", id: "app--lblB", props: { text: "Amount" }, hidden: true });
    const num = new FakeControl({ type: "sap.m.ObjectNumber", id: "app--Balance", isA: ["sap.m.ObjectNumber"], parent: item, props: { number: "0.00", unit: "USD", state: "Error" } });
    const amount = new FakeControl({ type: "sap.m.ObjectNumber", id: "app--Open", isA: ["sap.m.ObjectNumber"], parent: named, props: { number: "5.00", state: "None" }, methods: { getAriaLabelledBy: () => ["app--lblA"] } });
    installPage([item, num, named, amount, lblA, lblB]);
    const view = ui5Look({ compact: true });
    expect(view).not.toContain("not read");
    expect(view).toContain('ObjectNumber #Balance number="0.00" unit="USD" (error)');
    expect(view).toContain('ObjectNumber #Open "Open": number="5.00"');
    expect(view).toContain('HeaderContainerItemContainer #__container3 "Open Amount":');
  });
});
