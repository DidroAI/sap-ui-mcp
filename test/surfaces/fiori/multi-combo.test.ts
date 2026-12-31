/**
 * A set on a multi-select dropdown (sap.m.MultiComboBox, a smart filter bar's SFBMultiComboBox): it takes no typed
 * text, so the value typed was dropped on leaving it and the set answered as done (bench 2026-12-09, REP-02: "NB" in
 * Purchasing Doc. Type, the list not filtered). It picks the entries through the control's API, as combo does, or
 * fails with the entries. Its selectionFinish handler, which combo and set fire, is judged as a change handler.
 * Synthetic controls.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { assessAction } from "../../../src/surfaces/fiori/risk.js";
import { FakeControl, installPage, item, removePage } from "../../helpers/fiori-fixtures.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";

let mcb: FakeControl;
let selected: ReturnType<typeof item>[];
let fired: string[];

function multiCombo(handlers: Record<string, string[]> = {}): FakeControl {
  const items = [item("DB", "Dummy Purchase Order (DB)"), item("ENB", "Standard PO DFPS (ENB)"), item("NB", "Standard PO (NB)")];
  selected = [];
  fired = [];
  return new FakeControl({
    type: "sap.ui.comp.smartfilterbar.SFBMultiComboBox",
    id: "app::List--listReportFilter-filterItemControlA_-PurchaseOrderType",
    isA: ["sap.m.MultiComboBox", "sap.m.ComboBoxBase", "sap.m.InputBase"],
    props: { enabled: true, editable: true, value: "" },
    handlers,
    methods: {
      getItems: () => items,
      getSelectedItems: () => [...selected],
      addSelectedItem: ((x: (typeof items)[0]) => {
        if (!selected.includes(x)) selected.push(x);
      }) as never,
      removeSelectedItem: ((x: (typeof items)[0]) => {
        const i = selected.indexOf(x);
        if (i >= 0) selected.splice(i, 1);
      }) as never,
      removeAllSelectedItems: (() => selected.splice(0)) as never,
      fireSelectionChange: ((p: { changedItem: (typeof items)[0]; selected: boolean }) => fired.push(`change:${p.changedItem.getKey()}:${p.selected}`)) as never,
      fireSelectionFinish: (() => fired.push("finish")) as never,
    },
  });
}

beforeEach(() => {
  mcb = multiCombo();
  installPage([mcb]);
});
afterAll(removePage);

describe("set on a multi-select dropdown", () => {
  test("picks the entry by key or text through the API: never typed (typed text is dropped)", () => {
    const r = ui5Control({ handle: "PurchaseOrderType", op: "fill", value: "NB" });
    expect(r).toMatchObject({ status: "DONE", note: expect.stringContaining('chose "Standard PO (NB)"') });
    expect(selected.map((x) => x.getKey())).toEqual(["NB"]);
    expect(fired).toEqual(["change:NB:true", "finish"]);
  });

  test("the field holds exactly what was set: an entry chosen before (a variant's) is removed, and the answer says so", () => {
    selected.push(...(mcb.getItems as () => ReturnType<typeof item>[])().filter((x) => x.getKey() === "DB"));
    const r = ui5Control({ handle: "PurchaseOrderType", op: "fill", value: "NB" });
    expect(r.status).toBe("DONE");
    expect(r.note).toContain('chose "Standard PO (NB)" in');
    expect(r.note).toContain('(removed "Dummy Purchase Order (DB)")');
    expect(selected.map((x) => x.getKey())).toEqual(["NB"]);
    expect(fired).toEqual(["change:DB:false", "change:NB:true", "finish"]);
    fired.splice(0);
    const again = ui5Control({ handle: "PurchaseOrderType", op: "fill", value: "Standard PO DFPS" });
    expect(again.note).toContain('(removed "Standard PO (NB)")');
    expect(selected.map((x) => x.getKey())).toEqual(["ENB"]);
  });

  test("an entry already chosen is not picked again: no selectionChange for it, nothing removed", () => {
    ui5Control({ handle: "PurchaseOrderType", op: "fill", value: "NB" });
    fired.splice(0);
    const r = ui5Control({ handle: "PurchaseOrderType", op: "fill", value: "NB, DB" });
    expect(r.note).not.toContain("removed");
    expect(selected.map((x) => x.getKey())).toEqual(["NB", "DB"]);
    expect(fired).toEqual(["change:DB:true", "finish"]);
  });

  test('"a, b" picks each; an entry it does not have fails with the entries, and nothing is picked', () => {
    expect(ui5Control({ handle: "PurchaseOrderType", op: "fill", value: "NB, DB" }).status).toBe("DONE");
    expect(selected.map((x) => x.getKey())).toEqual(["NB", "DB"]);
    selected.splice(0);
    const r = ui5Control({ handle: "PurchaseOrderType", op: "fill", value: "NB, ZZ" });
    expect(r.status).toBe("NOITEM");
    expect(r.note).toContain('no entry "ZZ"');
    expect(r.note).toContain("NB:Standard PO (NB)");
    expect(selected).toEqual([]);
  });

  test('"" clears what is chosen', () => {
    ui5Control({ handle: "PurchaseOrderType", op: "fill", value: "NB" });
    fired.splice(0);
    expect(ui5Control({ handle: "PurchaseOrderType", op: "fill", value: "" })).toMatchObject({ status: "DONE", note: expect.stringContaining('cleared "Standard PO (NB)"') });
    expect(selected).toEqual([]);
    expect(fired).toEqual(["change:NB:false", "finish"]);
  });
});

describe("the guard: a multi-select dropdown's selectionFinish handler", () => {
  test("is read as a change handler; one named for a write makes set and combo a commit, refused under SAP_WRITE=off", () => {
    installPage([multiCombo({ selectionFinish: ["onPostDocument"] })]);
    const facts = ui5Control({ handle: "PurchaseOrderType", op: "facts" }).facts;
    expect(facts?.changeHandlers).toEqual(["onPostDocument"]);
    const off = policyFromEnv({ SAP_WRITE: "off" });
    for (const action of [
      { do: "set", id: "PurchaseOrderType", value: "NB" },
      { do: "combo", id: "PurchaseOrderType", value: "NB" },
    ]) {
      const a = assessAction(action, facts);
      expect(a.risk).toBe("commit");
      expect(decide(off, action, a, false, "fiori").run).toBe(false);
    }
  });
});

test("set: a start of a text that several entries share picks none, and says the entries", () => {
  const r = ui5Control({ handle: "PurchaseOrderType", op: "fill", value: "Standard PO" });
  expect(r.status).toBe("NOITEM");
  expect(r.note).toContain('"Standard PO" is in more than one entry of');
  expect(selected).toEqual([]);
  expect(ui5Control({ handle: "PurchaseOrderType", op: "fill", value: "Dummy" }).status).toBe("DONE");
  expect(selected.map((x) => x.getKey())).toEqual(["DB"]);
});
