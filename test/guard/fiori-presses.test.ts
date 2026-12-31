/**
 * What a Fiori press runs, with writes off: besides its text, its press handler, its address, the dialog it confirms
 * and the popover it sits in. A row, a link, a tile or a dialog's button whose handler or dialog is named for a write
 * is a write; one that only navigates, shows, picks a value or toggles a popover runs. Synthetic control facts and
 * fake pages; the facts of the field tests are the reader's own.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import type { Action } from "../../src/core/types.js";
import { assessAction, assessAction as fioriAction, assessAction as fioriAssess, assessControl } from "../../src/surfaces/fiori/risk.js";
import { FakeControl, installPage, removePage } from "../helpers/fiori-fixtures.js";
import type { ControlFacts } from "../../src/surfaces/fiori/page/types.js";
import { ui5Control } from "../../src/surfaces/fiori/page/control.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const EN = { language: "en-US" };
type Verdict = [string, boolean];
const RUNS_READ: Verdict = ["read", true];
const RUNS: Verdict = ["navigate", true];
const REFUSED: Verdict = ["commit", false];

function fiori(f: ControlFacts, raw: Action = { do: "press", id: f.id }): Verdict {
  const a = normalizeAction(raw);
  const r = assessAction(a, f, EN);
  return [r.risk, decide(off, a, r).run];
}

const press = (f: ControlFacts, ctx = EN) => {
  const action = normalizeAction({ do: "press", id: f.id });
  const a = assessAction(action, f, ctx);
  return { risk: a.risk, run: decide(off, action, a, false, true).run };
};
const key = (name: string, focused: ControlFacts) => {
  const action = normalizeAction({ do: "key", key: name });
  const a = assessAction(action, undefined, { ...EN, focused });
  return { risk: a.risk, run: decide(off, action, a, false, true).run };
};

// ---- what a press runs besides its text (SAP-10) ---------------------------------------------------------------------

// SAP-10, Fiori: what a press runs besides its text. A "javascript:" address runs its script on the click; a row or a
// tile runs its press handler; choosing an entry of a SelectDialog confirms the dialog. Each ran under SAP_WRITE=off
// as a navigation.

describe("Fiori: a press runs more than its text says", () => {
  const run = (f: ControlFacts) => {
    const action = normalizeAction({ do: "press", id: f.id });
    const a = assessAction(action, f, EN);
    return { risk: a.risk, run: decide(off, action, a, false, true).run };
  };
  const selectDialog = (title: string) => ({ type: "sap.m.Dialog", title, text: "", kind: "sap.m.SelectDialog" });
  test('a "javascript:" address that does something is a write; one that does nothing leaves it to the handlers', () => {
    for (const href of ["javascript:approve(4711)", "JavaScript:document.forms[0].submit()", " java\tscript:post()", "javascript:%61pprove()"])
      expect([href, run({ type: "sap.m.Link", id: "l1", text: "4711", href })]).toEqual([href, { risk: "commit", run: false }]);
    for (const href of ["javascript:void(0)", "javascript:", "javascript:;", "javascript:void 0"])
      expect([href, run({ type: "sap.m.Link", id: "l1", text: "4711", href }).run]).toEqual([href, true]);
  });
  test("a row or a tile whose press handler is named for a write is a write", () => {
    for (const [type, handler] of <[string, string][]>[
      ["sap.m.ColumnListItem", "onApproveItem"],
      ["sap.m.ColumnListItem", "onReleaseOrder"],
      ["sap.m.StandardListItem", "handleCancelInvoice"],
      ["sap.ui.table.Row", "onPostDocument"],
      ["sap.m.GenericTile", "onSubmitAll"],
    ])
      expect([handler, run({ type, id: "r1", text: "4711", handlers: [handler] })]).toEqual([handler, { risk: "commit", run: false }]);
    for (const handler of ["onItemPress", "onNavToDetail", "handleRowSelect"]) expect([handler, run({ type: "sap.m.ColumnListItem", id: "r1", text: "4711", handlers: [handler] }).run]).toEqual([handler, true]);
  });
  test("an entry of a SelectDialog named for a write or an act confirms that write; a value list only picks", () => {
    for (const title of ["Assign Processor", "Release To", "Reject with Reason", "Forward and Assign"])
      expect([title, run({ type: "sap.m.StandardListItem", id: "s1", text: "Smith", dialog: selectDialog(title) })]).toEqual([title, { risk: "commit", run: false }]);
    for (const title of ["Select Currency", "Company Code"]) expect([title, run({ type: "sap.m.StandardListItem", id: "s1", text: "EUR", dialog: selectDialog(title) }).run]).toEqual([title, true]);
  });
});

// ---- the 0.7.0 review ------------------------------------------------------------------------------------------------

// Fiori findings of the 0.7.0 review: a button of the draft's Discard popover that writes, Enter or Space on an entry
// of a SelectDialog, and a long dialog's question the reader's cut left out.

describe("the popover of a draft's Cancel: only its Discard is a navigation", () => {
  const popover = (more: Partial<NonNullable<ControlFacts["dialog"]>> = {}) => ({ type: "sap.m.Popover", title: "", text: "Discard all changes?", openedBy: "app::Obj--fe::FooterBar::StandardAction::Cancel", ...more });
  const button = (text: string, more: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.Button", id: "__button9", text, dialog: popover(), ...more });
  test("a button there whose text or press handler writes is judged as any button", () => {
    expect(press(button("Save Draft", { handlers: ["onSaveDraft"] }))).toEqual({ risk: "commit", run: false });
    expect(press(button("Post"))).toEqual({ risk: "commit", run: false });
    expect(press(button("Discard", { handlers: ["onPostAll"] }))).toEqual({ risk: "commit", run: false });
    expect(press(button("Discard", { dialog: { type: "sap.m.Dialog", title: "", text: "" }, handlers: ["onSubmit"] }))).toEqual({ risk: "commit", run: false });
    // One of several buttons: not the popover that holds Discard alone.
    expect(assessControl(button("Weiter", { dialog: popover({ buttons: ["Weiter", "Abbrechen"] }) }), EN).rule).not.toBe("discards a draft");
  });
  test("its one Discard button stays a navigation, in any language", () => {
    for (const text of ["Discard", "Verwerfen", "Rejeter", "Descartar", "Απόρριψη"]) expect([text, press(button(text, { handlers: ["(anonymous)"] }))]).toEqual([text, { risk: "navigate", run: true }]);
    expect(assessControl(button("Discard", { dialog: { type: "sap.m.Dialog", title: "", text: "" } }), EN).rule).toBe("discards a draft");
  });
  test("a Discard whose handler names its own event still discards", () => {
    for (const h of ["onDiscardConfirm", "onConfirmDiscard", "handleDiscard"]) expect([h, press(button("Discard", { handlers: [h] }))]).toEqual([h, { risk: "navigate", run: true }]);
    // "cancel a document" may be a write: judged as any button.
    expect(press(button("Discard", { handlers: ["cancelDocument"] }))).toEqual({ risk: "commit", run: false });
  });
  test("an app's own Cancel (\"app--cancel\") is no draft's: the Yes of its question writes", () => {
    for (const text of ["Yes", "OK", "Continue", "Weiter"]) {
      const f = button(text, { handlers: ["(anonymous)"], dialog: popover({ openedBy: "app--cancel", text: "Cancel order 4711?", buttons: [text] }) });
      expect([text, assessControl(f, EN).rule === "discards a draft", press(f)]).toEqual([text, false, { risk: "commit", run: false }]);
    }
    // Its "Discard" button is still one.
    expect(press(button("Discard", { dialog: popover({ openedBy: "app--cancel" }) }))).toEqual({ risk: "navigate", run: true });
  });
  test("one of several buttons in the popover's content is not its Discard", () => {
    const pop = new FakeControl({ type: "sap.m.Popover", id: "__popover2", isA: ["sap.m.Popover"], props: { title: "" } });
    const next = new FakeControl({ type: "sap.m.Button", id: "__button7", isA: ["sap.m.Button"], props: { text: "Weiter" }, parent: pop });
    const back = new FakeControl({ type: "sap.m.Button", id: "__button8", isA: ["sap.m.Button"], props: { text: "Abbrechen" }, parent: pop });
    if (pop.dom) {
      pop.dom.innerText = "Änderungen verwerfen? Weiter Abbrechen";
      pop.dom.querySelectorAll = ((sel: string) => (sel === ".sapMPopoverCont .sapMBtn" ? [next.dom, back.dom] : [])) as never;
    }
    pop._oOpenBy = { getId: () => "app::Obj--fe::FooterBar::StandardAction::Cancel" };
    installPage([pop, next, back]);
    const f = ui5Control({ handle: "__button7", op: "facts" }).facts as ControlFacts;
    expect(f.dialog?.buttonCount).toBe(2);
    expect(assessControl(f, EN).rule).not.toBe("discards a draft");
    // The draft's popover with its one Discard in its content.
    if (pop.dom) pop.dom.querySelectorAll = ((sel: string) => (sel === ".sapMPopoverCont .sapMBtn" ? [next.dom] : [])) as never;
    const one = ui5Control({ handle: "__button7", op: "facts" }).facts as ControlFacts;
    expect(one.dialog?.buttonCount).toBe(1);
    expect(assessControl(one, EN).rule).toBe("discards a draft");
    removePage();
  });
});

describe("Enter and Space on an entry of a SelectDialog press it", () => {
  const entry = (title: string, confirms?: string[]): ControlFacts => ({
    type: "sap.m.StandardListItem",
    id: "app--sd-item1",
    text: "Smith",
    handlers: ["(anonymous)"],
    dialog: { type: "sap.m.Dialog", title, text: "", kind: "sap.m.SelectDialog", ...(confirms ? { confirms } : {}) },
  });
  test("in a dialog named for a write, or whose confirm handler writes, they are refused as the press is", () => {
    // "onSaveSelection" writes by its name alone (no act word); "onConfirmRelease" past its event's word.
    for (const f of [entry("Assign Processor"), entry("Select Employee", ["onAssignEmployee"]), entry("Select Employee", ["onSaveSelection"]), entry("Select Currency", ["onConfirmRelease"])]) {
      expect(press(f)).toEqual({ risk: "commit", run: false });
      expect(key("Enter", f)).toEqual({ risk: "commit", run: false });
      expect(key("Space", f)).toEqual({ risk: "commit", run: false });
    }
  });
  test("in a value list they only pick, whatever its confirm handler is called", () => {
    for (const h of ["(anonymous)", "onConfirm", "handleConfirm", "handleValueHelpConfirm", "onCurrencyConfirm", "onSelectDialogConfirm"]) {
      const f = entry("Select Currency", [h]);
      expect([h, press(f), key("Enter", f), key("Space", f)]).toEqual([h, ...Array(3).fill({ risk: "navigate", run: true })]);
    }
  });
  test("the reader gives an entry its SelectDialog's confirm handlers", () => {
    const sd = new FakeControl({ type: "sap.m.SelectDialog", id: "app--sd", hidden: true, handlers: { confirm: ["onAssignEmployee"] } });
    const inner = new FakeControl({ type: "sap.m.Dialog", id: "app--sd-dialog", isA: ["sap.m.Dialog"], props: { title: "Select Employee" }, parent: sd });
    const pick = new FakeControl({ type: "sap.m.StandardListItem", id: "app--sd-item1", isA: ["sap.m.ListItemBase"], props: { title: "Smith" }, parent: inner });
    const ok = new FakeControl({ type: "sap.m.Button", id: "app--sd-ok", isA: ["sap.m.Button"], props: { text: "OK" }, parent: inner });
    installPage([sd, inner, pick, ok]);
    const facts = ui5Control({ handle: "app--sd-item1", op: "facts" }).facts as ControlFacts;
    expect(facts.dialog?.confirms).toEqual(["onAssignEmployee"]);
    expect(key("Enter", facts)).toEqual({ risk: "commit", run: false });
    // Its OK runs the same confirm (0.8.2 field test): it carries the handlers too, and a confirm that writes refuses it.
    const okFacts = ui5Control({ handle: "app--sd-ok", op: "facts" }).facts as ControlFacts;
    expect(okFacts.dialog?.confirms).toEqual(["onAssignEmployee"]);
    expect(press(okFacts)).toEqual({ risk: "commit", run: false });
  });
});

describe("a long dialog's question, cut out of its text by the reader", () => {
  afterAll(removePage);
  const longDialog = (middle: string, title = "", button = "Weiter") => {
    const dlg = new FakeControl({ type: "sap.m.Dialog", id: "__dialog3", isA: ["sap.m.Dialog"], props: { title } });
    if (dlg.dom) dlg.dom.innerText = `${title} ${"Positionen 10 20 30 40 ".repeat(15)}${middle}${" Positionen 50 60 70 80".repeat(15)} ${button}`;
    const next = new FakeControl({ type: "sap.m.Button", id: "__button4", isA: ["sap.m.Button"], props: { text: button, type: "Emphasized" }, parent: dlg });
    installPage([dlg, next]);
    return ui5Control({ handle: "__button4", op: "facts" }).facts as ControlFacts;
  };
  test('a "?" that runs on into Chinese or Japanese text, or "??", still asks', () => {
    for (const q of ["删除订单?订单将被删除", "注文を削除しますか?注文", "Wirklich löschen?? Ja"]) {
      const f = longDialog(q);
      expect([q, f.dialog?.text.includes("?"), f.dialog?.asks]).toEqual([q, false, true]);
    }
    // OK of a dialog titled "Filter" that asks is not the OK of a filter.
    expect(press(longDialog("删除订单?订单", "Filter", "OK"))).toEqual({ risk: "commit", run: false });
  });
  test('a Greek ";" asks in a language the word table does not cover', () => {
    const f = longDialog("Διαγραφή παραγγελίας; Οι θέσεις διαγράφονται.");
    expect(f.dialog?.text.includes(";")).toBe(false);
    expect(assessControl(f, { language: "el" }).risk).toBe("commit");
    expect(assessControl(f, { language: "el" }).rule).toBe("confirms a question");
  });
});

// ---- list rows and links (Haiku pilot) -------------------------------------------------------------------------------

// Over-refusals with SAP_WRITE=off seen in the Haiku pilot of 2026-11-23 (F-L08, P2P-06, REP-05/06): list rows and
// links that open an object page.

describe("Fiori: list rows and links that open an object page", () => {
  const EN = { language: "en-US" };
  const table: ControlFacts = { type: "sap.m.Table", id: "app::C_PurchaseOrderTP--responsiveTable", text: "Purchase Orders (2,726)", handlers: ["_onItemPress"] };
  test("F-L08 / P2P-06: a row of the list report, by the table and a row number", () => {
    expect(fioriAssess({ do: "dblclick", id: "C_PurchaseOrderTP--responsiveTable", row: 0 }, table, EN).risk).toBe("navigate");
    expect(fioriAssess({ do: "select", id: "C_PurchaseOrderTP--responsiveTable", row: 0 }, table, EN).risk).toBe("navigate");
    expect(fioriAssess({ do: "press", id: "x" }, { type: "sap.ui.table.AnalyticalTable", id: "t", text: "Line Items (23)" }, EN).risk).toBe("navigate");
  });
  test("a table whose press handler names a write is still a commit", () => {
    expect(fioriAssess({ do: "press", id: "t" }, { ...table, handlers: ["onDeleteItem"] }, EN).risk).toBe("commit");
  });
  test("F-L08: the PO type link of a row, and a row itself", () => {
    expect(fioriAssess({ do: "press", id: "__link0-__clone1" }, { type: "sap.ui.comp.navpopover.SmartLink", id: "__link0-__clone1", text: "Standard PO" }, EN).risk).toBe("navigate");
    expect(fioriAssess({ do: "press", id: ":ColumnListItem-__clone19" }, { type: "sap.m.ColumnListItem", id: "x:ColumnListItem-__clone19", text: "4500000509" }, EN).risk).toBe("navigate");
  });
  test("REP-05/06: Remove Condition in a value help removes a filter condition; outside one it stays a commit", () => {
    const remove: ControlFacts = { type: "sap.m.Button", id: "__button26", text: "Remove Condition", inValueHelp: true, dialog: { type: "sap.ui.comp.valuehelpdialog.ValueHelpDialog", title: "Journal Entry Date", text: "" } };
    expect(fioriAssess({ do: "press", id: "__button26" }, remove, EN).risk).toBe("read");
    expect(fioriAssess({ do: "press", id: "__button26" }, { type: "sap.m.Button", id: "__button26", text: "Remove Condition" }, EN).risk).toBe("commit");
  });
});

// ---- the App Finder and a select dialog's footer (F9 residue) --------------------------------------------------------

// Field test rerun of 2026-12-13, F9 residue: the App Finder's "Catalog" (its fixed id) switches the App Finder's view;
// an entry of a Fiori select dialog whose only commit word was its footer's "Cancel" ("Select Tag", "Select System").

describe("Fiori: the App Finder's Catalog, and entries of a select dialog with a Cancel in its footer", () => {
  const EN = { language: "EN" };
  const fioriRuns = (f: ControlFacts) => decide(off, normalizeAction({ do: "press", id: f.id } as Action), assessControl(f, EN)).run;
  test("the App Finder's Catalog, User Menu and SAP Menu run with writes off", () => {
    for (const id of ["catalog-button", "userMenu-button", "sapMenu-button"]) {
      const f: ControlFacts = { type: "sap.m.Button", id, text: id === "catalog-button" ? "Catalog" : id === "userMenu-button" ? "User Menu" : "SAP Menu", buttonType: "Default" };
      expect([id, assessControl(f, EN).risk, fioriRuns(f)]).toEqual([id, "navigate", true]);
    }
  });
  test("an app's own button with a like id, or another text on it, is not the App Finder's", () => {
    for (const id of ["application-Z-display-component---main--catalog-button", "my-catalog-button", "catalog-button2"]) {
      const f: ControlFacts = { type: "sap.m.Button", id, text: "Catalog", buttonType: "Default" };
      expect([id, assessControl(f, EN).risk]).toEqual([id, "commit"]);
    }
    for (const id of ["catalog-button", "userMenu-button", "sapMenu-button"])
      for (const text of ["Delete Catalog", "Remove from Catalog", "Save User Menu", "Delete SAP Menu", "Katalog löschen", "Assign", ""]) {
        const f: ControlFacts = { type: "sap.m.Button", id, text, buttonType: "Default" };
        expect([id, text, assessControl(f, EN).risk, fioriRuns(f)]).toEqual([id, text, "commit", false]);
      }
  });
  test("the App Finder's labels in German, French and Spanish run with writes off", () => {
    for (const [id, text] of [["catalog-button", "Katalog"], ["userMenu-button", "Benutzermenü"], ["sapMenu-button", "Menu SAP"], ["catalog-button", "Catálogo"]] as const) {
      const f: ControlFacts = { type: "sap.m.Button", id, text, buttonType: "Default" };
      expect([id, text, assessControl(f, EN).risk, fioriRuns(f)]).toEqual([id, text, "navigate", true]);
    }
  });

  const entry = (title: string, text: string, buttons: string[] | undefined, confirms?: string[]): ControlFacts => ({
    type: "sap.m.StandardListItem",
    id: "__clone54",
    text: "Labor Demand Planning",
    dialog: { type: "sap.m.Dialog", kind: "sap.m.SelectDialog", title, text, ...(buttons ? { buttons } : {}), ...(confirms ? { confirms } : {}) },
  });
  test("an entry of Select Tag or Select System runs: the footer's Cancel cancels no document", () => {
    for (const f of [
      entry("Select Tag", "Select Tag Search AP AVC BUDGET Key Figures Labor Demand Planning Net Working Capital Cancel", ["Cancel"]),
      entry("Select System", "Select System Search S4H LOCAL FIORI_MENU FIORI_MENU Cancel", ["Cancel"], ["systemConfirmHandler"]),
      entry("Werte auswählen", "Werte auswählen Suchen A B Abbrechen", ["Abbrechen"]),
      entry("Select Tag", "Select Tag Search AP … Net Working Capital Close", ["Close"]),
    ])
      expect([f.dialog?.title, assessControl(f, EN).risk, fioriRuns(f)]).toEqual([f.dialog?.title, "navigate", true]);
  });
  test("a select dialog named for a write, a commit word among its entries, a confirm renamed for a write or one not read: still a write", () => {
    for (const f of [
      entry("Assign Processor", "Assign Processor Search A B Cancel", ["Cancel"]),
      entry("Select Document", "Select Document Search Cancel Billing Document 90000001 Cancel", ["Cancel"]),
      entry("Select Tag", "Select Tag Search A B Assign Cancel", ["Assign", "Cancel"]),
      entry("Select Tag", "Select Tag Search A B Cancel", undefined),
      entry("Select Tag", "Select Tag Search A B Cancel", ["Cancel"], ["onReleaseConfirm"]),
    ])
      expect([f.dialog?.title, f.dialog?.text, assessControl(f, EN).risk]).toEqual([f.dialog?.title, f.dialog?.text, "commit"]);
  });
});

// ---- OK of a filter dialog (master-data validation) ------------------------------------------------------------------

// Eval-design's master-data validation (2026-11-22): the OK of Fiori's "Adapt Filters" dialog (Manage Prices - Sales),
// built like the live launchpad, checked live the same day.

describe("Fiori: OK of a filter, sort or layout dialog only agrees to it", () => {
  const APP = "application-PricesInSales-manage-component---worklist--smartFilterBar";
  // The dialog's text is its field list; scrolled, "Release Status" is among the first lines the reader keeps.
  const FIELDS = "Adapt Filters Reset All Show Values Field Active Release Status Condition Type Valid On Previously Approved Condition Record";
  const dlg = (title: string, more: Partial<NonNullable<ControlFacts["dialog"]>> = {}) => ({ type: "sap.m.Dialog", title, text: `${title} ${FIELDS}`, ...more });
  const okOf = (dialog: NonNullable<ControlFacts["dialog"]>, id = `${APP}-adapt-filters-dialog-confirmBtn`): ControlFacts => ({ type: "sap.m.Button", id, text: "OK", buttonType: "Emphasized", dialog });
  test("Adapt Filters: by its opener, or by its title in a covered language", () => {
    expect(assessControl(okOf(dlg("Adapt Filters", { openedBy: `${APP}-btnFilters` })), EN).risk).toBe("navigate");
    expect(assessControl(okOf(dlg("Adapt Filters")), EN).risk).toBe("navigate");
    expect(assessControl(okOf(dlg("Filter anpassen", { openedBy: `${APP}-btnFilters` })), { language: "ja" }).risk).toBe("navigate");
    const action: Action = { do: "press", id: `${APP}-adapt-filters-dialog-confirmBtn` };
    expect(decide(off, normalizeAction(action), fioriAction(action, okOf(dlg("Adapt Filters")), EN)).run).toBe(true);
  });
  test("Enter in the dialog presses that OK: it runs too", () => {
    expect(fioriAction({ do: "key", key: "Enter" }, undefined, { ...EN, dialogDefault: okOf(dlg("Adapt Filters")) }).risk).toBe("navigate");
  });
  test("a dialog that asks to release or delete keeps its OK a write", () => {
    expect(assessControl(okOf({ type: "sap.m.Dialog", title: "Release", text: "Release the condition records?" }, "__button9"), EN).risk).toBe("commit");
    expect(assessControl(okOf({ type: "sap.m.Dialog", title: "Delete Filter Variant", text: "Delete?" }, "__button9"), EN).risk).toBe("commit");
    // A title in an uncovered language proves nothing without an opener that says so.
    expect(assessControl(okOf({ type: "sap.m.Dialog", title: "Adapt Filters", text: FIELDS }, "__button9"), { language: "ja" }).risk).toBe("commit");
  });
});

// ---- field tests of 2026-12-15 and 2026-12-16 ------------------------------------------------------------------------

// Field test of 2026-12-15 (SAP-134): a custom action named for showing by its id and handlers, with a text that shows
// (PO "Status Details"). Still refused: an action with an unnamed or minified handler, and the supplier invoice's
// "Blocked for Payment" link (its handler saves pending changes before it opens the reasons: checked live).

describe("Fiori: Manage Purchase Orders' Status Details opens the status popover", () => {
  const STATUS_ID = "ui.ssuite.s2p.mm.pur.po.manage.st.s1::sap.suite.ui.generic.template.ObjectPage.view.Details::C_PurchaseOrderTP--action::NavToHeaderStatusDetails";
  const action = (o: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.uxap.ObjectPageHeaderActionButton", id: STATUS_ID, text: "Status Details", buttonType: "Ghost", handlers: ["onCustomActionNavToHeaderStatus"], ...o });
  const fiori = (f: ControlFacts, language = "EN"): [string, boolean] => {
    const r = assessControl(f, { language });
    return [r.risk, decide(off, normalizeAction({ do: "press", id: f.id } as Action), r, false, "fiori", "tab").run];
  };
  test("it runs, in every covered language", () => {
    for (const [language, text] of [["EN", "Status Details"], ["DE", "Statusdetails"], ["FR", "Détails du statut"], ["ES", "Detalles de estado"]] as const)
      expect([language, ...fiori(action({ text }), language)]).toEqual([language, ...RUNS]);
  });
  test("still refused: a handler with no name or a minified one, a handler or an action named for a write, another text, an OData action", () => {
    const cases: ControlFacts[] = [
      action({ handlers: ["e"] }),
      action({ handlers: ["(anonymous)"] }),
      action({ handlers: [] }),
      action({ handlers: ["onCustomActionNavToHeaderStatus", "onApprove"] }),
      action({ handlers: ["onShowAndReleaseStatus"] }),
      action({ id: STATUS_ID.replace("NavToHeaderStatusDetails", "ReleaseHeaderStatus") }),
      action({ id: STATUS_ID.replace("NavToHeaderStatusDetails", "HeaderStatusDetails") }),
      action({ text: "Release" }),
      action({ text: "Process Status" }),
      action({ id: STATUS_ID.replace("--action::NavToHeaderStatusDetails", "--action::C_PurchaseOrderTP.C_PurchaseOrderTP_Entities::NavToHeaderStatusDetails") }),
      action({ id: "fe::ObjectPage::DataFieldForAction::C_PurchaseOrderTP.NavToStatus", handlers: ["onCallAction"] }),
    ];
    for (const f of cases) expect([f.id.slice(-50), f.text, f.handlers, ...fiori(f)]).toEqual([f.id.slice(-50), f.text, f.handlers, ...REFUSED]);
  });
  test("the supplier invoice's Blocked for Payment link stays refused: its handler saves pending changes first", () => {
    const f: ControlFacts = { type: "sap.m.Link", id: "application-SupplierInvoice-process-component---MMIV_HEADER_ID_S1--idS2P.MM.MSI.LinkPaymentBlockingReason", text: "Blocked for Payment", href: "", handlers: ["e"] };
    expect(fiori(f)).toEqual(REFUSED);
  });
});

// Field test of 2026-12-16 (SAP-154): Enter in a search field by its type, and the delete icon of a token in a field
// (SAP-78).

describe("Fiori: Enter in a search field searches, by its type", () => {
  const search = (handlers: string[], o: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.SearchField", id: "ItemsFacet::Table::Toolbar::SearchField", text: "", search: true, enterHandlers: handlers, ...o });
  const run = (f: ControlFacts, raw: Action): [string, boolean] => {
    const a = normalizeAction(raw);
    const r = raw.do === "key" ? fioriAssess(a, undefined, { language: "EN", focused: f }) : fioriAssess(a, f, { language: "EN" });
    return [r.risk, decide(off, a, r, false, "fiori", "tab").run];
  };
  test("a minified or unnamed handler searches (Fiori elements' table search)", () => {
    for (const h of ["et", "(anonymous)", "onSubmit"]) {
      expect([h, ...run(search([h]), { do: "set", id: "SearchField", value: "Seat" })]).toEqual([h, ...RUNS]);
      expect([h, ...run(search([h]), { do: "key", key: "Enter" })]).toEqual([h, ...RUNS]);
    }
  });
  test("still refused: a handler named for a write, and an input that is no search field", () => {
    expect(run(search(["onPostItems"]), { do: "key", key: "Enter" })).toEqual(REFUSED);
    expect(run(search(["onSearchAndRelease"]), { do: "set", id: "SearchField", value: "x" })).toEqual(REFUSED);
    expect(run({ type: "sap.m.Input", id: "scan", text: "", field: true, enterHandlers: ["et"] }, { do: "key", key: "Enter" })).toEqual(REFUSED);
  });
});

describe("Fiori: the delete icon of a token in a field (SAP-78)", () => {
  const icon = (o: Partial<ControlFacts> = {}): ControlFacts => ({
    type: "sap.ui.core.Icon",
    id: "app::List--fe::FilterBar::SalesOrderManage::FilterField::OverallDeliveryStatus-inner-token-__clone233-__tokenizer68-0-icon",
    text: "Remove",
    handlers: ["_tokenIconPress"],
    inFilterBar: true,
    tokenOfField: true,
    ...o,
  });
  const fiori = (f: ControlFacts): [string, boolean] => {
    const r = assessControl(f, { language: "EN" });
    return [r.risk, decide(off, normalizeAction({ do: "press", id: f.id } as Action), r, false, "fiori", "tab").run];
  };
  test("it runs, in a filter bar and in a field of a form", () => {
    expect(fiori(icon())).toEqual(RUNS);
    expect(fiori(icon({ inFilterBar: false, handlers: ["(anonymous)"] }))).toEqual(RUNS);
  });
  describe("the reader says which icon is a token's in a field", () => {
    afterEach(removePage);
    const page = (outer: FakeControl | null) => {
      const tokenizer = new FakeControl({ type: "sap.m.Tokenizer", id: "__tokenizer68", isA: ["sap.m.Tokenizer"], ...(outer ? { parent: outer } : {}) });
      const token = new FakeControl({ type: "sap.m.Token", id: "__tokenizer68-0", isA: ["sap.m.Token"], parent: tokenizer, props: { text: "Not Delivered" } });
      const del = new FakeControl({ type: "sap.ui.core.Icon", id: "__tokenizer68-0-icon", isA: ["sap.ui.core.Icon"], parent: token, props: { src: "sap-icon://decline" }, methods: { getTooltip_AsString: () => "Remove" } });
      installPage([...(outer ? [outer] : []), tokenizer, token, del]);
      return ui5Control({ handle: "__tokenizer68-0-icon", op: "facts" }).facts;
    };
    test("in a MultiInput: tokenOfField", () => {
      const input = new FakeControl({ type: "sap.ui.mdc.field.FieldMultiInput", id: "OverallDeliveryStatus-inner", isA: ["sap.m.MultiInput", "sap.m.InputBase"] });
      expect(page(input)?.tokenOfField).toBe(true);
    });
    test("a tokenizer alone, or in a list: not", () => {
      expect(page(null)?.tokenOfField).toBeUndefined();
      expect(page(new FakeControl({ type: "sap.m.CustomListItem", id: "item", isA: ["sap.m.ListItemBase"] }))?.tokenOfField).toBeUndefined();
    });
  });
  test("still refused: Remove anywhere else (a token not in a field, a list item's icon, a button)", () => {
    expect(fiori(icon({ tokenOfField: false }))).toEqual(REFUSED);
    const { tokenOfField: _t, ...noToken } = icon({ inFilterBar: false });
    expect(fiori(noToken)).toEqual(REFUSED);
    expect(fiori({ type: "sap.m.Button", id: "app::Object--items-remove", text: "Remove", buttonType: "Default" })).toEqual(REFUSED);
    expect(fiori({ type: "sap.m.Button", id: "app::Object--tokenRemove", text: "Remove", tokenOfField: true })).toEqual(REFUSED);
  });
});

// ---- the 0.8.2 field test (SAP-203's rest on Fiori) ------------------------------------------------------------------

// 0.8.2 field test (2026-12-18), SAP-203's rest on Fiori: six reads refused under SAP_WRITE=off; five run now. The
// facts are the reader's own, read live on S/4 300 (2026-12-19); what each press runs was read from its handler's
// source. Each read is tested both ways: it runs, and the write next to it stays refused.
// - Manage Date Functions: a row press. The table's selectionChange "_toggleEnabledStatusOfEditDeleteButton" only
//   calls setEnabled on Edit and Delete; the row's press "_handleDateFunctionNavigation" routes to the display page.
// - Custom Analytical Queries and Services: the links "Manage Queries" (onManageQueriesPress) and "Manage InA
//   Services" (onManageINAServicePress) only route to the app's lists.
// - Query Browser: a view's link ("C_AcademicEventBookingQry"). Its press is jQuery.proxy(this._handleViewNavigation),
//   which routes to the view's details; the reader sees the proxy's minified name, "o".
// - Transfer Stock - In-Plant: the footer's message button "1" (idMessageIndicator, icon message-information,
//   onMessagesButtonPress), which toggles the message popover.
// - Intelligent Scenario Management: "Select" of the filter's "Select Packages" SelectDialog (multi-select). Its
//   confirm, catalogSelectConfirm, puts the packages into the filter field.
// Not changed: MDG's change request inbox (POWL, Web Dynpro), Apply of the quick criteria. POWL keeps the criteria in
// the user's query, a write (#179, test/guard/webdynpro-search.test.ts): it stays refused and is handed to the user.

// ---- Manage Date Functions ------------------------------------------------------------------------------------------

const dateRow = (handlers: string[]): ControlFacts => ({ type: "sap.m.ColumnListItem", id: "__item43-__clone26", text: "", label: "NEXT14DAYS", handlers });

describe("Manage Date Functions: a row whose table only enables Edit and Delete on selection", () => {
  test("the row press runs (live facts)", () => {
    expect(fiori(dateRow(["_handleDateFunctionNavigation", "_toggleEnabledStatusOfEditDeleteButton"]))).toEqual(RUNS);
    expect(fiori(dateRow(["_handleDateFunctionNavigation", "_toggleEnabledStatusOfEditDeleteButton"]), { do: "click", id: "__item43-__clone26" })).toEqual(RUNS);
  });
  test("other names of a button-state handler run", () => {
    for (const h of ["setButtonsEnabled", "updateButtonState", "onToggleDeleteButtonVisibility", "setEditDeleteButtonsEnabled"]) expect([h, ...fiori(dateRow(["onNavToDetail", h]))]).toEqual([h, ...RUNS]);
  });
  test("a row whose handler deletes, or does a second thing, stays refused", () => {
    for (const h of ["onDeleteDateFunction", "_toggleEnabledStatusOfEditDeleteButtonAndDelete", "_toggleDeleteButtonThenPost", "deleteSelectedButton", "_toggleEnabledStatusOfEditDelete", "onReleaseOrder", "toggleReleaseStatus"])
      expect([h, ...fiori(dateRow(["_handleDateFunctionNavigation", h]))]).toEqual([h, ...REFUSED]);
  });
  test("its Delete and Create buttons stay refused", () => {
    expect(fiori({ type: "sap.m.Button", id: "__xmlview3--deleteButton", text: "Delete", buttonType: "Transparent", handlers: ["f"] })).toEqual(REFUSED);
    expect(fiori({ type: "sap.m.Button", id: "__xmlview3--addButton", text: "Create", buttonType: "Transparent", handlers: ["f"] })).toEqual(REFUSED);
  });
});

// ---- Custom Analytical Queries and Services -----------------------------------------------------------------------

const link = (text: string, handlers: string[], id = "__link0"): ControlFacts => ({ type: "sap.m.Link", id, text, handlers });

describe("Custom Analytical Queries: a link whose handler is named for its own text, a text that only shows", () => {
  test('"Manage Queries" and "Manage InA Services" run (live facts)', () => {
    expect(fiori(link("Manage Queries", ["onManageQueriesPress"]))).toEqual(RUNS);
    expect(fiori(link("Manage InA Services", ["onManageINAServicePress"], "__link1"))).toEqual(RUNS);
    expect(fiori(link("Display Orders", ["handleDisplayOrdersLinkPressed"]))).toEqual(RUNS);
  });
  test("a handler that adds a word, a text that writes or acts, or a verb that does not only show stays refused", () => {
    expect(fiori(link("Manage Queries", ["onManageQueriesAndPublishPress"]))).toEqual(REFUSED);
    expect(fiori(link("Manage Queries", ["onManageQueryDeletePress"]))).toEqual(REFUSED);
    expect(fiori(link("Manage Queries", ["onPress"]))).toEqual(REFUSED);
    expect(fiori(link("Manage Queries", ["(anonymous)"]))).toEqual(REFUSED);
    expect(fiori(link("Publish Queries", ["onPublishQueriesPress"]))).toEqual(REFUSED);
    expect(fiori(link("Release Orders", ["onReleaseOrdersPress"]))).toEqual(REFUSED);
    expect(fiori(link("Manage and Release", ["onManageAndReleasePress"]))).toEqual(REFUSED);
    expect(fiori(link("Copy Queries", ["onCopyQueriesPress"]))).toEqual(REFUSED);
    expect(fiori(link("Assign Queries", ["onAssignQueriesPress"]))).toEqual(REFUSED);
  });
  test("a button with such a handler is judged as a button", () => {
    expect(fiori({ type: "sap.m.Button", id: "__button1", text: "Manage Queries", handlers: ["onManageQueriesPress"] })).toEqual(REFUSED);
  });
});

// ---- Query Browser ---------------------------------------------------------------------------------------------------

describe("Query Browser: a link that shows a technical name, pressed through a minified handler", () => {
  test("the view links run (live facts)", () => {
    for (const t of ["C_AcademicEventBookingQry", "BW4_PT_CHART_Q1", "C_ACMContrMTMLogEndOfDayQry", "/IWBEP/ADT_ASSIST"]) expect([t, ...fiori(link(t, ["o"], "__link8-__clone48"))]).toEqual([t, ...RUNS]);
    // A value with a minified handler, as with one that has no name.
    expect(fiori(link("4500000061", ["e"]))).toEqual(RUNS);
  });
  test("a name whose parts write or act, a word with no joiner, or a handler that names something stays refused", () => {
    for (const t of ["POST_DOCUMENT", "Release_All", "Z_RELEASEORDERS", "DELETE/ALL", "Copy_Query", "Acme Corp", "Approve", "C_AccrEngnRptgSmlteFutrPostgQ"]) expect([t, ...fiori(link(t, ["o"]))]).toEqual([t, ...REFUSED]);
    expect(fiori(link("C_AcademicEventBookingQry", ["onPublish"]))).toEqual(REFUSED);
    expect(fiori(link("C_AcademicEventBookingQry", ["abc"]))).toEqual(REFUSED);
  });
  test("its footer buttons stay as they were: Manage Tags refused", () => {
    expect(fiori({ type: "sap.m.Button", id: "__button17", text: "Manage Tags", handlers: ["o"] })).toEqual(REFUSED);
  });
});

// ---- Transfer Stock: the message button -----------------------------------------------------------------------------

const msgButton = (more: Partial<ControlFacts> = {}): ControlFacts => ({
  type: "sap.m.Button",
  id: "application-Material-transferStock-component---S1--idMessageIndicator",
  text: "1",
  icon: "message-information",
  buttonType: "Neutral",
  inFooter: true,
  handlers: ["onMessagesButtonPress"],
  ...more,
});

describe("Transfer Stock: the page's own message button", () => {
  test('the button "1" runs (live facts), with any severity icon', () => {
    expect(fiori(msgButton())).toEqual(RUNS_READ);
    for (const icon of ["message-error", "message-warning", "message-success", "message-popup"]) expect([icon, ...fiori(msgButton({ icon, text: "3", buttonType: "Negative" }))]).toEqual([icon, ...RUNS_READ]);
    expect(fiori(msgButton({ handlers: ["handleMessagePopoverPress"] }))).toEqual(RUNS_READ);
  });
  test("a handler named for anything else, a text, another icon, or a dialog's button stays refused", () => {
    for (const h of ["onSendMessage", "onMessagesButtonPressAndPost", "onPress", "(anonymous)", "onPostMessages", "o"]) expect([h, ...fiori(msgButton({ handlers: [h] }))]).toEqual([h, ...REFUSED]);
    expect(fiori(msgButton({ handlers: [] }))).toEqual(REFUSED);
    expect(fiori(msgButton({ text: "Post" }))).toEqual(REFUSED);
    expect(fiori(msgButton({ text: "Send 1" }))).toEqual(REFUSED);
    expect(fiori(msgButton({ icon: "accept" }))).toEqual(REFUSED);
    expect(fiori(msgButton({ dialog: { type: "sap.m.Dialog", title: "Transfer", text: "Transfer 1 PC? OK Cancel", buttons: ["1", "Cancel"] } }))).toEqual(REFUSED);
  });
  test("its Post button stays refused", () => {
    expect(fiori({ type: "sap.m.Button", id: "application-Material-transferStock-component---S1--idPostButton", text: "Post", buttonType: "Emphasized", inFooter: true, handlers: ["onPost"] })).toEqual(REFUSED);
  });
});

// ---- Intelligent Scenario Management: Select of a filter's SelectDialog -----------------------------------------------

const PACKAGES = "Select Packages $TMP Temporary Objects (never transported!) /IWBEP/RT_INDEPENDENT_AI AI integration services APPL_MM_PUR_DLVPRED_ML Supplier Delivery Prediction ML Select Cancel";
const selectOk = (more: Partial<ControlFacts> = {}, dialog: Partial<NonNullable<ControlFacts["dialog"]>> = {}): ControlFacts => ({
  type: "sap.m.Button",
  id: "application-IntelligentScenario-manage-component---Overview--Overview-Page-FilterBar-Catalogs-Select-Dialog-ok",
  text: "Select",
  buttonType: "Emphasized",
  handlers: ["press"],
  ...more,
  dialog: { type: "sap.m.Dialog", title: "", text: PACKAGES, buttons: ["Select", "Cancel"], kind: "sap.m.SelectDialog", confirms: ["catalogSelectConfirm"], ...dialog },
});

describe("Intelligent Scenario Management: the confirm button of a SelectDialog that only picks", () => {
  test('"Select" runs (live facts); OK too', () => {
    expect(fiori(selectOk())).toEqual(RUNS);
    expect(fiori(selectOk({ text: "OK" }, { buttons: ["OK", "Cancel"] }))).toEqual(RUNS);
    expect(fiori(selectOk({}, { kind: "sap.m.TableSelectDialog" }))).toEqual(RUNS);
    // A dialog with no confirm handler: the reader named none.
    expect(fiori(selectOk({}, { confirms: [] }))).toEqual(RUNS);
  });
  test("a dialog or confirm named for a write or an act, a question, a renamed button, or confirms not read stays refused", () => {
    expect(fiori(selectOk({}, { confirms: ["onAssignProcessor"] }))).toEqual(REFUSED);
    expect(fiori(selectOk({}, { confirms: ["onConfirmRelease"] }))).toEqual(REFUSED);
    expect(fiori(selectOk({}, { title: "Release To", text: "Release To 4711 4712 Select Cancel" }))).toEqual(REFUSED);
    expect(fiori(selectOk({}, { title: "Assign Processor", text: "Assign Processor Smith Jones Select Cancel" }))).toEqual(REFUSED);
    expect(fiori(selectOk({ text: "Assign" }, { buttons: ["Assign", "Cancel"] }))).toEqual(REFUSED);
    expect(fiori(selectOk({}, { text: "Delete the selected packages? Select Cancel" }))).toEqual(REFUSED);
    expect(fiori(selectOk({ handlers: ["onPostSelection"] }))).toEqual(REFUSED);
    const { confirms: _, ...unread } = selectOk().dialog as NonNullable<ControlFacts["dialog"]>;
    expect(fiori({ ...selectOk(), dialog: unread })).toEqual(REFUSED);
    // Not a SelectDialog: a plain dialog's Select is not known.
    const { kind: __, ...plain } = selectOk().dialog as NonNullable<ControlFacts["dialog"]>;
    expect(fiori({ ...selectOk(), dialog: plain })).toEqual(REFUSED);
  });
  test("its Cancel still runs", () => {
    expect(fiori(selectOk({ text: "Cancel", buttonType: "Default" }))).toEqual(RUNS);
  });
});

// ---- Review of #261: what the five exemptions must not let run --------------------------------------------------------

describe("review: a button-state handler names only the state and the buttons it sets", () => {
  test("a write word anywhere else keeps the row refused", () => {
    for (const h of [
      "enableDeleteButtonPostItem",
      "updateButtonStatusPostDocument",
      "setButtonStateDeleteRow",
      "refreshButtonVisibilityDeleteSelected",
      "updateStatusButtonsApproveItem",
      "setPostButtonEnabledDeleteOthers",
      "toggleReleaseStatusButton",
      "toggleApproveStatusButton",
      "setStatusApprovedButtons",
      "setStatusReleasedButton",
      "onSetStatusButtonPress",
      "setButtonsEnabledPost",
      "toggleButtonStateSave",
      "updateButtonStatusPost",
      "updateStatusSaveButton",
      "refreshStatusPostingButton",
      "updateButtonStatusAndPost",
      "setButtonsEnabledThenPost",
    ])
      expect([h, ...fiori(dateRow(["onNavToDetail", h]))]).toEqual([h, ...REFUSED]);
  });
  test("a button's name right after the verb or \"of\" still runs", () => {
    for (const h of ["setPostButtonEnabled", "_toggleEnabledStatusOfEditDeleteButton", "setEditDeleteButtonsEnabled", "updateButtonState", "refreshButtonVisibility"])
      expect([h, ...fiori(dateRow(["onNavToDetail", h]))]).toEqual([h, ...RUNS]);
  });
});

describe("review: a technical name has a key's shape, and none of its parts writes or acts", () => {
  test("a customer prefix glued on, words joined by _, a namespace with a verb, or a verb run together stays refused", () => {
    for (const t of [
      "ZBOOK_DOC", "ZRELEASE_ORDERS", "ZAPPROVE_ALL", "ZPAY_VENDORS", "ZDELETE_ALL", "ZACTIVATE_ALL", "ZCLEAR_OPEN_ITEMS", "/SCWM/PRDO_CONF",
      "Reset_Password", "Drop_Table", "Revoke_Role", "Grant_Access", "Purge_Logs", "Open_Period", "Settle_Order", "Bill_Orders", "Pay_Now",
      "Zahlen_Jetzt", "Uebernehmen_Alle", "Lösch_Alle", "Undo_Change", "Discard_Draft", "Edit_Mode", "Change_Order",
      "Z_CANCELORDERS", "Z_REVERSEDOCS", "Z_BLOCKVENDOR", "Z_LOCKUSERS", "Z_UPDATEPRICES", "Z_PAYALL", "Z_CLEARALL", "Z_RESETPWD", "Z_BOOKINVOICE",
      "Pay_Invoice", "Clear_Cache", "Z_RESET_ALL", "Z_CANCEL_ORDERS", "LOCK_USER", "UPDATE_PRICES", "BOOK_INVOICE", "Cancel_Order", "C_PayVendors", "Z_ZPAYALL",
    ]) {
      expect([t, ...fiori(link(t, ["(anonymous)"]))]).toEqual([t, ...REFUSED]);
      expect([t, ...fiori(link(t, ["o"]))]).toEqual([t, ...REFUSED]);
    }
  });
  test("keys that only name a view still run", () => {
    for (const t of ["C_AcademicEventBookingQry", "BW4_PT_CHART_Q1", "C_ACMContrMTMLogEndOfDayQry", "/IWBEP/ADT_ASSIST", "I_SalesOrderItem", "ZC_MATERIAL_STOCK"])
      expect([t, ...fiori(link(t, ["(anonymous)"]))]).toEqual([t, ...RUNS]);
  });
});

describe("review: a link named for its own text runs only for a verb that only shows", () => {
  test("Report…, Track…, List… and Monitor… stay refused", () => {
    for (const t of ["Report as Spam", "Report Spam", "Report Time", "Report Hours", "Report Expense", "Report Absence", "Report Sick", "Report Damage", "Report Incident", "Report Problem", "Report Defect", "Track Time", "Track Object", "List Item", "Monitor Order"]) {
      const h = `on${t.replace(/\s+/g, "")}Press`;
      expect([t, ...fiori(link(t, [h]))]).toEqual([t, ...REFUSED]);
    }
  });
  test("Show…, View…, Browse… still run", () => {
    for (const t of ["Show Details", "View Orders", "Browse Catalog"]) expect([t, ...fiori(link(t, [`on${t.replace(/\s+/g, "")}Press`]))]).toEqual([t, ...RUNS]);
  });
});

describe("review: the confirm of a select dialog runs only when its handlers name picking and its title gives nothing", () => {
  const sel = (title: string, confirms: string[], text = "Select") => selectOk({ text }, { title, text: `${title} A B ${text} Cancel`, buttons: [text, "Cancel"], confirms });
  test("titles that add, forward, delegate, share or name a person stay refused", () => {
    for (const t of ["Add Members", "Forward To", "Delegate To", "Share With", "Add Tags", "Select Approver", "Select Substitute", "Select Recipients"]) {
      expect([t, ...fiori(sel(t, ["onConfirm"]))]).toEqual([t, ...REFUSED]);
      expect([t, ...fiori(sel(t, ["onSelectConfirm"]))]).toEqual([t, ...REFUSED]);
    }
    expect(fiori(sel("", ["onConfirm"]))).toEqual(REFUSED);
    expect(fiori(sel("Weiterleiten an", ["onConfirm"], "OK"))).toEqual(REFUSED);
  });
  test("confirm handlers not named for picking stay refused", () => {
    for (const title of ["Select Users", "Select Items"])
      for (const h of ["onAddRoles", "onInviteUsers", "onNotifyUsers", "onGrantConfirm", "onShareConfirm", "onTransportObjects", "onMoveItems", "onLinkItems", "onAttachItems", "onMergeItems", "onReplaceItems", "onFollow", "addToCart", "(anonymous)", "o"])
        expect([title, h, ...fiori(sel(title, [h]))]).toEqual([title, h, ...REFUSED]);
  });
  test("a value list confirmed by a picking handler still runs", () => {
    expect(fiori(sel("Select Packages", ["catalogSelectConfirm"]))).toEqual(RUNS);
    expect(fiori(sel("Select Currency", ["onValueHelpConfirm"], "OK"))).toEqual(RUNS);
  });
});
