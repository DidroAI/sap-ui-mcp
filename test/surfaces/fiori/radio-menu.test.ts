/**
 * Two cells of the coverage matrix (docs/reference/coverage.md) that had no test on Fiori: a radio button and an
 * entry of an open menu. Synthetic controls (test/helpers/fiori-fixtures.ts) in the in-page reader, no SAP data.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { assessAction, draftChange } from "../../../src/surfaces/fiori/risk.js";
import { FakeControl, installPage, marked, removePage } from "../../helpers/fiori-fixtures.js";
import type { ControlFacts } from "../../../src/surfaces/fiori/page/types.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

const V = "app.demo::ObjectPage--";
const EN = { language: "en" };
const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });
let group: FakeControl;
let gross: FakeControl;
let net: FakeControl;

beforeEach(() => {
  group = new FakeControl({ type: "sap.m.RadioButtonGroup", id: `${V}Basis`, props: { enabled: true, editable: true } });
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

  // SAP-193: choosing a radio button is unsaved input, as ticking a checkbox is: it runs with writes off. A select
  // handler that says it writes, its own or its group's, is refused; so is choosing one in a draft the session did
  // not open (SAP-164: the draft keeps each change on the server).
  test("the guard both ways: choosing a radio button runs with writes off; one whose select handler writes is refused", () => {
    const facts = ui5Control({ handle: "Basis-Net", op: "facts" }).facts as ControlFacts;
    for (const action of [
      { do: "select", id: "Basis-Net" },
      { do: "check", id: "Basis-Net", value: true },
      { do: "press", id: "Basis-Net" },
    ] as const) {
      const a = assessAction(action, facts, EN);
      expect([action.do, a.risk, decide(off, action, a).run, decide(on, action, a).run]).toEqual([action.do, "navigate", true, true]);
      expect(a.reason).toContain('radiobutton "Net"');
    }
    // The group's select handler runs as a button of it is chosen.
    group.mEventRegistry.select = [{ fFunction: { name: "onSaveBasis" } }];
    const writes = ui5Control({ handle: "Basis-Net", op: "facts" }).facts as ControlFacts;
    expect(writes.changeHandlers).toEqual(["onSaveBasis"]);
    // Its own select handler too.
    const own = { ...facts, changeHandlers: ["onPostBasis"] };
    for (const f of [writes, own])
      for (const action of [
        { do: "select", id: "Basis-Net" },
        { do: "check", id: "Basis-Net", value: true },
      ] as const) {
        const a = assessAction(action, f, EN);
        expect([action.do, a.risk, decide(off, action, a).run, decide(on, action, a).run]).toEqual([action.do, "commit", false, true]);
      }
    // Space on it, and an arrow, Home, End, PageUp or PageDown that chooses another button of its group, run that
    // handler too; without one they run.
    for (const key of ["Space", "ArrowDown", "ArrowRight", "Home", "End", "PageUp", "PageDown"]) {
      expect(assessAction({ do: "key", key }, undefined, { ...EN, focused: writes }).risk).toBe("commit");
      expect(assessAction({ do: "key", key }, undefined, { ...EN, focused: facts }).risk).not.toBe("commit");
    }
    // A press on a checkbox whose select handler writes, as check on it already was.
    const box: ControlFacts = { type: "sap.m.CheckBox", id: "app::Obj--blocked", text: "Blocked", field: true, changeHandlers: ["onSaveBlock"] };
    expect(assessAction({ do: "press", id: "blocked" }, box, EN).risk).toBe("commit");
    expect(assessAction({ do: "press", id: "blocked" }, { ...box, changeHandlers: ["onToggleDetails"] }, EN).risk).toBe("navigate");
    // A press handler of its own makes it a control pressed, not known to be safe.
    expect(assessAction({ do: "select", id: "Basis-Net" }, { ...facts, handlers: ["onApprove"] }, EN).risk).toBe("commit");
  });

  // UI5 fires select on every button of the group: the one deselected (_deselectOthersInGroup) and the one an arrow,
  // Home or End chooses next, not only the one chosen or focused.
  test("the guard both ways: a write-named select handler of another button of the group refuses choosing one", () => {
    const action = { do: "select", id: "Basis-Net" } as const;
    const judge = (f: ControlFacts) => {
      const a = assessAction(action, f, EN);
      return [a.risk, decide(off, action, a).run, decide(on, action, a).run];
    };
    expect(judge(ui5Control({ handle: "Basis-Net", op: "facts" }).facts as ControlFacts)).toEqual(["navigate", true, true]);
    // In a RadioButtonGroup: the chosen button's handler deselects Gross, whose select handler posts.
    gross.mEventRegistry.select = [{ fFunction: { name: "onSaveBasis" } }];
    const inGroup = ui5Control({ handle: "Basis-Net", op: "facts" }).facts as ControlFacts;
    expect(inGroup.changeHandlers).toEqual(["onSaveBasis"]);
    expect(judge(inGroup)).toEqual(["commit", false, true]);
    // An arrow, Home or End on Net chooses Gross: its handler runs, not Net's own.
    for (const key of ["ArrowUp", "Home", "End"]) expect(assessAction({ do: "key", key }, undefined, { ...EN, focused: inGroup }).risk).toBe("commit");
    // A handler with no name of writing does not refuse.
    gross.mEventRegistry.select = [{ fFunction: { name: "onBasisToggled" } }];
    expect(judge(ui5Control({ handle: "Basis-Net", op: "facts" }).facts as ControlFacts)).toEqual(["navigate", true, true]);
  });

  test("the guard both ways: radio buttons that share a groupName without a RadioButtonGroup", () => {
    const box = new FakeControl({ type: "sap.m.VBox", id: `${V}Box` });
    const a = new FakeControl({ type: "sap.m.RadioButton", id: `${V}Ship-Air`, props: { text: "Air", selected: true, enabled: true, editable: true, groupName: "ship" }, parent: box });
    const b = new FakeControl({ type: "sap.m.RadioButton", id: `${V}Ship-Sea`, props: { text: "Sea", selected: false, enabled: true, editable: true, groupName: "ship" }, parent: box });
    // Another group on the same page: its handlers are not read.
    const other = new FakeControl({ type: "sap.m.RadioButton", id: `${V}Pay-Card`, props: { text: "Card", selected: true, enabled: true, editable: true, groupName: "pay" }, parent: box });
    other.mEventRegistry.select = [{ fFunction: { name: "onPostPayment" } }];
    installPage([box, a, b, other], { title: "Demo Object", hash: "#Demo-display" });
    const action = { do: "select", id: "Ship-Sea" } as const;
    const judge = () => {
      const f = ui5Control({ handle: "Ship-Sea", op: "facts" }).facts as ControlFacts;
      const r = assessAction(action, f, EN);
      return [r.risk, decide(off, action, r).run, decide(on, action, r).run, assessAction({ do: "key", key: "ArrowUp" }, undefined, { ...EN, focused: f }).risk];
    };
    expect(judge()).toEqual(["navigate", true, true, "read"]);
    a.mEventRegistry.select = [{ fFunction: { name: "onSaveShipping" } }];
    expect(judge()).toEqual(["commit", false, true, "commit"]);
  });

  test("in a draft the session did not open, choosing a radio button changes the draft (SAP-164)", () => {
    const facts = ui5Control({ handle: "Basis-Net", op: "facts" }).facts as ControlFacts;
    for (const action of [
      { do: "select", id: "Basis-Net" },
      { do: "check", id: "Basis-Net", value: true },
      { do: "press", id: "Basis-Net" },
    ] as const)
      expect(draftChange(action, facts)).toContain("a draft this session did not open");
    expect(draftChange({ do: "key", key: "Space" }, undefined, { focused: facts })).toBeDefined();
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
