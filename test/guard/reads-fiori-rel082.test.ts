/**
 * 0.8.2 field test (2026-12-18), SAP-203's rest on Fiori: six reads refused under SAP_WRITE=off; five run now. The
 * facts are the reader's own, read live on S/4 300 (2026-12-19); what each press runs was read from its handler's source.
 * Each read is tested both ways: it runs, and the write next to it stays refused.
 *
 * - Manage Date Functions: a row press. The table's selectionChange "_toggleEnabledStatusOfEditDeleteButton" only calls
 *   setEnabled on Edit and Delete; the row's press "_handleDateFunctionNavigation" routes to the display page.
 * - Custom Analytical Queries and Services: the links "Manage Queries" (onManageQueriesPress) and "Manage InA Services"
 *   (onManageINAServicePress) only route to the app's lists.
 * - Query Browser: a view's link ("C_AcademicEventBookingQry"). Its press is jQuery.proxy(this._handleViewNavigation),
 *   which routes to the view's details; the reader sees the proxy's minified name, "o".
 * - Transfer Stock - In-Plant: the footer's message button "1" (idMessageIndicator, icon message-information,
 *   onMessagesButtonPress), which toggles the message popover.
 * - Intelligent Scenario Management: "Select" of the filter's "Select Packages" SelectDialog (multi-select). Its confirm,
 *   catalogSelectConfirm, puts the packages into the filter field.
 *
 * Not changed: MDG's change request inbox (POWL, Web Dynpro), Apply of the quick criteria. POWL keeps the criteria in
 * the user's query, a write (#179, test/guard/reads-residue.test.ts): it stays refused and is handed to the user.
 */
import { describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action } from "../../src/core/types.js";
import { assessAction } from "../../src/fiori/risk.js";
import type { ControlFacts } from "../../src/fiori/ui5.js";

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
