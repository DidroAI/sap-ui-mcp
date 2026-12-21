/**
 * sap_look "query" on Fiori reads the whole page, also the part scrolled away (bench 2026-12-08, MD-01: 29 of 167
 * searches missed a field drawn below the viewport; the agent scrolled and searched again). The reader's `page`
 * mode keeps every control drawn, in the viewport or not, and marks those outside it; the plain view stays the
 * viewport's. Synthetic UI5 (fiori-fixtures); no SAP.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { searchView } from "../../src/core/query.js";
import { ui5Look } from "../../src/fiori/ui5.js";
import { FakeControl, installPage, removePage } from "../helpers/fiori-fixtures.js";

afterEach(removePage);

/** A control drawn at `top` px from the top of the viewport (900 px high in the fixture). */
function at(c: FakeControl, top: number): FakeControl {
  if (c.dom) c.dom.getBoundingClientRect = () => ({ width: 100, height: 20, top, left: 10, bottom: top + 20, right: 110 });
  return c;
}

const input = (id: string, label: string, value: string, top: number) =>
  at(
    new FakeControl({
      type: "sap.m.Input",
      id,
      isA: ["sap.m.InputBase"],
      props: { value },
      methods: { getAriaLabelledBy: () => [`${id}-label`] } as never,
    }),
    top,
  );

function page(): FakeControl[] {
  const label = (id: string, text: string) => new FakeControl({ type: "sap.m.Text", id: `${id}-label`, props: { text }, hidden: true });
  return [
    input("app--CustomerGroup::Field-input", "Customer Group", "01", 100),
    label("app--CustomerGroup::Field-input", "Customer Group"),
    input("app--AcctAssgmt::Field-input", "Account Assignment Group", "", 2100),
    label("app--AcctAssgmt::Field-input", "Account Assignment Group"),
    input("app--Above::Field-input", "Order Probability", "", -400),
    label("app--Above::Field-input", "Order Probability"),
  ];
}

describe("a search reads the whole page", () => {
  test("the plain view is the viewport's; the page view also holds what is scrolled away, marked where it is", () => {
    installPage(page());
    const view = ui5Look({ compact: true });
    expect(view).toContain("CustomerGroup::Field-input");
    expect(view).not.toContain("AcctAssgmt");
    expect(view).not.toContain("#Above");
    const whole = ui5Look({ compact: true, page: true });
    const line = (id: string) => whole.split("\n").find((l) => l.includes(id)) ?? "";
    expect(line("CustomerGroup::Field-input")).not.toContain("off screen");
    expect(line("AcctAssgmt::Field-input")).toEndWith(" (off screen: below)");
    expect(line("Above::Field-input")).toEndWith(" (off screen: above)");
    // Searched: found, with the action that brings it into view.
    const hit = searchView(whole, "account assignment");
    expect(hit.found).toBe(1);
    expect(hit.text).toContain('{"do":"scroll","id":"AcctAssgmt::Field-input","how":"to"}');
  });
  test("the full view too", () => {
    installPage(page());
    expect(ui5Look({ compact: false })).not.toContain("AcctAssgmt");
    expect(ui5Look({ compact: false, page: true })).toMatch(/id=app--AcctAssgmt::Field-input .*\(off screen: below\)$/m);
  });
  test("a control read alone by its id is not marked: it is read whole as before", () => {
    installPage(page());
    expect(ui5Look({ compact: true, id: "AcctAssgmt::Field-input", page: true })).not.toContain("off screen");
  });
});
