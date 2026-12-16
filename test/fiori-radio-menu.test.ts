/**
 * Two cells of the coverage matrix (docs/reference/coverage.md) that had no test on Fiori: a radio button and an
 * entry of an open menu. Synthetic controls (test/fiori-fixtures.ts) in the in-page reader, no SAP data.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../src/core/guard.js";
import { assessAction } from "../src/fiori/risk.js";
import { type ControlFacts, ui5Control, ui5Look } from "../src/fiori/ui5.js";
import { FakeControl, installPage, marked, removePage } from "./fiori-fixtures.js";

const V = "app.demo::ObjectPage--";
const EN = { language: "en" };
const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });
let gross: FakeControl;
let net: FakeControl;

beforeEach(() => {
  const group = new FakeControl({ type: "sap.m.RadioButtonGroup", id: `${V}Basis`, props: { enabled: true, editable: true } });
  gross = new FakeControl({ type: "sap.m.RadioButton", id: `${V}Basis-Gross`, props: { text: "Gross", selected: true, enabled: true, editable: true }, parent: group });
  net = new FakeControl({ type: "sap.m.RadioButton", id: `${V}Basis-Net`, props: { text: "Net", selected: false, enabled: true, editable: true }, parent: group });
  const menu = new FakeControl({ type: "sap.ui.unified.Menu", id: "__menu0" });
  const display = new FakeControl({ type: "sap.ui.unified.MenuItem", id: "__item7", props: { text: "Display Changes", enabled: true }, parent: menu });
  const del = new FakeControl({ type: "sap.ui.unified.MenuItem", id: "__item8", props: { text: "Delete", enabled: true }, parent: menu });
  installPage([group, gross, net, menu, display, del], { title: "Demo Object", hash: "#Demo-display" });
});
afterAll(removePage);

describe("Fiori: a radio button", () => {
  test("the view says which radio button is chosen", () => {
    const view = ui5Look({ compact: true });
    expect(view).toContain('RadioButton #Gross "Gross" [x] checked');
    expect(view).toContain('RadioButton #Basis-Net "Net" [ ] unchecked');
  });

  test("select or check on a radio button marks it only when it is not chosen yet", () => {
    expect(ui5Control({ handle: "Basis-Gross", op: "check", value: true })).toMatchObject({ status: "DONE", note: expect.stringContaining("already checked") });
    expect(marked([gross, net])).toBeUndefined();
    expect(ui5Control({ handle: "Basis-Net", op: "check", value: true }).status).toBe("TARGET");
    expect(marked([gross, net])).toBe(net.getId());
    expect(ui5Control({ handle: "Basis-Net", op: "select" }).status).toBe("TARGET");
  });

  // Today a radio button is judged as a button not known to be safe: refused with writes off, run with writes on
  // (fail closed; SAP-193 asks for it to be judged as unsaved input, as a checkbox is).
  test("the guard both ways: choosing a radio button is refused with writes off and runs with writes on", () => {
    const facts = ui5Control({ handle: "Basis-Net", op: "facts" }).facts as ControlFacts;
    for (const action of [
      { do: "select", id: "Basis-Net" },
      { do: "check", id: "Basis-Net", value: true },
    ] as const) {
      const a = assessAction(action, facts, EN);
      expect([action.do, a.risk, decide(off, action, a).run, decide(on, action, a).run]).toEqual([action.do, "commit", false, true]);
    }
  });
});

describe("Fiori: an entry of an open menu", () => {
  test("the view lists the open menu's entries; an entry is found by its id and marked for the click", () => {
    expect(ui5Look({ compact: true })).toContain('MenuItem #__item7 "Display Changes"');
    expect(ui5Control({ handle: "__item7", op: "click" }).status).toBe("TARGET");
  });

  test("the guard both ways: an entry that displays runs with writes off, Delete is refused", () => {
    const judge = (id: string) => {
      const action = { do: "press", id } as const;
      const a = assessAction(action, ui5Control({ handle: id, op: "facts" }).facts as ControlFacts, EN);
      return [a.risk, decide(off, action, a).run];
    };
    expect(judge("__item7")).toEqual(["navigate", true]);
    expect(judge("__item8")).toEqual(["commit", false]);
  });
});
