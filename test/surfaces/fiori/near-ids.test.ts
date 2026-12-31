/**
 * Fiori ids written nearly right (bench 2026-12-07: "No control" in 23 of 90 runs, 92 times): a tail of the id
 * cut at "-", ":" or "." finds the control when it names one; a tail several controls end with finds none (a row
 * and its cells: the row, "__clone19"), and the refusal names the closest ids. ui5Look, ui5Control and ui5RowOf resolve
 * alike, so the control the guard judges is the one acted on. A refusal names a control as the user sees it (by its
 * label, SAP-201). Synthetic controls (test/helpers/fiori-fixtures.ts).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv, stepOf } from "../../../src/guard/guard.js";
import { assessAction, closestFioriIds, draftChange, noControl, viewHandles } from "../../../src/surfaces/fiori/risk.js";
import { FakeControl, installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { ui5RowOf } from "../../../src/surfaces/fiori/page/rows.js";
import type { ControlFacts } from "../../../src/surfaces/fiori/page/types.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
afterEach(removePage);

const LINE = "com.sap.vocabularies.UI.v1.LineItem";
function page(): FakeControl[] {
  const table = new FakeControl({ type: "sap.m.Table", id: `app::List--fe::table::${LINE}::responsiveTable`, methods: { getItems: () => [row] } });
  const row: FakeControl = new FakeControl({ type: "sap.m.ColumnListItem", id: `app::List--fe::table::${LINE}-__clone904`, isA: ["sap.m.ListItemBase"], parent: table, props: { type: "Navigation" } });
  const cell = new FakeControl({ type: "sap.m.Text", id: "__text3-__clone904", parent: row, props: { text: "4711" } });
  const save = new FakeControl({ type: "sap.m.Button", id: "app::List--fe::FooterBar::StandardAction::Save", props: { text: "Save", enabled: true }, handlers: { press: ["onSave"] } });
  const go = new FakeControl({ type: "sap.m.Button", id: "app::List--fe::FilterBar::List-btnGo", props: { text: "Go", enabled: true } });
  return [table, row, cell, save, go];
}

describe("a tail of a Fiori id", () => {
  test('"LineItem-__clone904", ":LineItem-__clone904" and "#LineItem-__clone904" find the one row', () => {
    const controls = page();
    installPage(controls);
    for (const h of ["LineItem-__clone904", ":LineItem-__clone904", "#LineItem-__clone904"]) {
      const r = ui5Control({ handle: h, op: "facts" });
      expect([h, r.status, r.facts?.id]).toEqual([h, "FACTS", `app::List--fe::table::${LINE}-__clone904`]);
    }
    expect(ui5Look({ compact: true, id: "LineItem-__clone904" })).toBe(ui5Look({ compact: true, id: `app::List--fe::table::${LINE}-__clone904` }));
    expect(ui5Look({ compact: true, id: "LineItem-__clone904" })).not.toBe("");
  });

  test('"__clone904" ends a row and its cell: it names the row; two rows and their cells: none, and the answer names them', () => {
    installPage(page());
    for (const op of ["facts", "click"] as const) {
      const r = ui5Control({ handle: "__clone904", op });
      expect([op, r.status]).toEqual([op, op === "facts" ? "FACTS" : "TARGET"]);
    }
    expect(ui5Control({ handle: "__clone904", op: "facts" }).id).toBe(`app::List--fe::table::${LINE}-__clone904`);
    const other = new FakeControl({ type: "sap.m.ColumnListItem", id: `app::Other--fe::table::${LINE}-__clone904`, isA: ["sap.m.ListItemBase"], props: { type: "Navigation" } });
    installPage([...page(), other]);
    for (const op of ["facts", "click"] as const) {
      const r = ui5Control({ handle: "__clone904", op });
      expect(r.status).toBe("SEVERAL");
      expect(r.several).toEqual([`ColumnListItem #List--fe::table::${LINE}-__clone904`, 'Text #__text3-__clone904 "4711"', `ColumnListItem #Other--fe::table::${LINE}-__clone904`]);
    }
    expect(ui5Look({ compact: true, id: "__clone904" })).toBe("");
  });

  test("a tail too short, or not at a boundary, names nothing", () => {
    installPage(page());
    expect(ui5Control({ handle: "Go", op: "facts" }).status).toBe("NOTFOUND");
    expect(ui5Control({ handle: "lone904", op: "facts" }).status).toBe("NOTFOUND");
  });

  test("ui5RowOf finds the table by a tail as ui5Control does", () => {
    installPage(page());
    expect(ui5RowOf({ handle: `${LINE}::responsiveTable`, row: 0 })).toEqual({ id: `app::List--fe::table::${LINE}-__clone904`, table: `app::List--fe::table::${LINE}::responsiveTable` });
    expect(ui5RowOf({ handle: "v1.LineItem::responsiveTable", row: 0 })).toEqual({ id: `app::List--fe::table::${LINE}-__clone904`, table: `app::List--fe::table::${LINE}::responsiveTable` });
  });

  test("the guard judges the control a tail names: Save by a tail is a write under SAP_WRITE=off", () => {
    installPage(page());
    const action = normalizeAction({ do: "press", id: "StandardAction::Save" });
    const facts = ui5Control({ handle: "StandardAction::Save", op: "facts" }).facts;
    expect(facts?.id).toBe("app::List--fe::FooterBar::StandardAction::Save");
    const a = assessAction(action, facts);
    expect(decide(off, action, a).run).toBe(false);
    // What is acted on is the same control.
    expect(ui5Control({ handle: "StandardAction::Save", op: "click" }).status).toBe("TARGET");
  });
});

describe("the closest ids in a refusal", () => {
  const view = [
    "PAGE Suppliers (#Supplier-manage)",
    "Table #responsiveTable (12 rows)",
    "  ColumnListItem #:ColumnListItem-__clone19: 17300031 | Foreign Supplier",
    "  Button #idSplitCell-__clone19 \"Split\"",
    "  ColumnListItem #com.sap.vocabularies.UI.v1.LineItem-__clone911: 17300032",
    "Button #btnGo \"Go\"",
  ].join("\n");

  test("the handles of a compact view, with their types", () => {
    expect(viewHandles(view)).toEqual([
      { id: "responsiveTable", type: "Table" },
      { id: ":ColumnListItem-__clone19", type: "ColumnListItem" },
      { id: "idSplitCell-__clone19", type: "Button", label: "Split" },
      { id: "com.sap.vocabularies.UI.v1.LineItem-__clone911", type: "ColumnListItem" },
      { id: "btnGo", type: "Button", label: "Go" },
    ]);
  });

  test("an SAP GUI button id on a Fiori page says how Fiori names buttons", () => {
    expect(noControl("btn[3]").message).toBe('No control "btn[3]" on this screen. "btn[3]" is an SAP GUI id: a Fiori page names its buttons by the text after # (Back is #backBtn). Take the id from sap_look (the text after # in the compact view); the screen may have changed.');
  });

  test("a control's label written as its id: that control first, with its label (0.8.3 release check)", () => {
    const v = [view, 'SmartField #PurchaseOrder "Purchasing Document": ""', 'Input #PurchaseOrderType "Purchasing Doc. Type": ""'].join("\n");
    expect(closestFioriIds(viewHandles(v), "Purchasing Document")[0]).toBe('PurchaseOrder (SmartField "Purchasing Document")');
    expect(noControl("Purchasing Document", closestFioriIds(viewHandles(v), "Purchasing Document")).message).toStartWith('No control "Purchasing Document" on this screen (closest: PurchaseOrder (SmartField "Purchasing Document")');
  });

  test('"__clone19" gives the row first; ":ColumnListItem-__clone911" gives the row with that clone; "responsiveTable-0" the table', () => {
    const h = viewHandles(view);
    expect(closestFioriIds(h, "__clone19").slice(0, 2)).toEqual([":ColumnListItem-__clone19 (ColumnListItem)", "idSplitCell-__clone19 (Button)"]);
    expect(closestFioriIds(h, ":ColumnListItem-__clone911")[0]).toBe("com.sap.vocabularies.UI.v1.LineItem-__clone911 (ColumnListItem)");
    expect(closestFioriIds(h, "responsiveTable-0")[0]).toBe("responsiveTable (Table)");
    expect(closestFioriIds(h, "SomethingElseEntirely")).toEqual([]);
  });

  test("the refusal says them", () => {
    expect(noControl("__clone19", [":ColumnListItem-__clone19 (ColumnListItem)"]).message).toBe(
      'No control "__clone19" on this screen (closest: :ColumnListItem-__clone19 (ColumnListItem)). Take the id from sap_look (the text after # in the compact view); the screen may have changed.',
    );
  });
});

describe("the driver's refusal of an id no frame has", () => {
  test("names the closest ids of the screen, for an action and for a look", async () => {
    const { openFiori } = await import("../../contract/methods/fiori.js");
    const { ORDER_EN } = await import("../../contract/scenario.js");
    const o = await openFiori(ORDER_EN, "display");
    try {
      const view = await o.driver.look({ compact: true });
      const row = /ColumnListItem #(\S*row-0)/.exec(view)?.[1];
      expect(row).toBeDefined();
      const wrote = (row as string).replace(/-0$/, "-00");
      const why = (p: Promise<unknown>) =>
        p.then(
          () => "",
          (e: Error) => e.message,
        );
      for (const msg of [await why(o.driver.assess(normalizeAction({ do: "press", id: wrote }))), await why(o.driver.look({ compact: true, id: wrote }))]) {
        expect(msg).toStartWith(`No control "${wrote}" on this screen (closest: `);
        expect(msg).toContain(`${row} (ColumnListItem)`);
      }
    } finally {
      await o.close?.();
      removePage();
    }
  });
});

// ---- SAP-201: a Fiori refusal names the control as the user sees it, not by its id. A field without text by its label
// (a smart field's inner input by the label of its wrapper), an entry of a dialog's list without a title by its first
// line on screen. The verdicts do not change: the name is only said. Synthetic controls (test/helpers/fiori-fixtures.ts).

const V = "app.po::ObjectPage--";
const EN = { language: "en" };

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
