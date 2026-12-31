/**
 * Fiori: the control with the keyboard focus, by its whole id (ui5Control "facts" without a handle), for
 * `sap-ui-automation pick`. Synthetic controls (test/helpers/fiori-fixtures.ts).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { FakeControl, installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";

afterEach(removePage);

describe("Fiori: the focused control", () => {
  test("its whole id, the one the full view writes", () => {
    const supplier = new FakeControl({ type: "sap.m.Input", id: "app::ObjectPage--fe::Supplier::Field", props: { value: "100001", editable: true } });
    const save = new FakeControl({ type: "sap.m.Button", id: "app::ObjectPage--fe::FooterBar::StandardAction::Save", props: { text: "Save", enabled: true } });
    installPage([supplier, save]);
    (globalThis as { document: { activeElement: unknown } }).document.activeElement = supplier.dom;
    const r = ui5Control({ handle: "", op: "facts" });
    expect(r.status).toBe("FACTS");
    expect(r.id).toBe("app::ObjectPage--fe::Supplier::Field");
  });

  test("no focus: no id", () => {
    installPage([new FakeControl({ type: "sap.m.Button", id: "b1", props: { text: "Go", enabled: true } })]);
    expect(ui5Control({ handle: "", op: "facts" }).id).toBeUndefined();
  });
});
