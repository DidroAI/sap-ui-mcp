/**
 * Edge cases of the Fiori surface (round 3): a control that throws while it
 * is read, grid tables with a selection plugin, pressing a row that holds
 * links, filter values the page folds away, the draft's exits and the
 * launchpad's own entries in the guard, and opening an app by its intent.
 * Synthetic pages: no SAP data.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { ActionError } from "../../../src/core/types.js";
import { assessAction, assessControl, intentOf } from "../../../src/surfaces/fiori/risk.js";
import { FakeControl, FakeEl, installPage, item, marked, removePage } from "../../helpers/fiori-fixtures.js";
import type { ControlFacts } from "../../../src/surfaces/fiori/page/types.js";
import { ui5Back } from "../../../src/surfaces/fiori/page/shell.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

afterAll(removePage);

const EN = { language: "en-US" };
const button = (text: string, more: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.Button", id: `__button${text.length}`, text, buttonType: "Default", ...more });

/** A table cell: what it matches, and whether it holds a link. */
function cell(cls: string, link: boolean): FakeEl {
  const td = new FakeEl(`td-${cls}-${link}`, "td");
  td.matches = (sel: string) => sel.split(",").some((s) => s.trim() === `.${cls}`);
  td.querySelector = ((sel: string) => (link && sel.includes("a,") ? new FakeEl("a", "a") : sel.includes("-imgNav") && cls === "sapMListTblNavCol" ? new FakeEl("nav") : null)) as never;
  return td;
}

describe("FIORI-01: a grid table with a selection plugin", () => {
  const plugin = { isA: (t: string) => t === "sap.ui.table.plugins.SelectionPlugin", isIndexSelected: (i: number) => i === 1 };
  const refuses = () => {
    throw new Error("Unsupported operation: sap.ui.table.Table#getSelectedIndices must not be called if a selection plugin is applied.");
  };
  const table = new FakeControl({
    type: "sap.ui.table.Table",
    id: "app::List--items",
    isA: ["sap.ui.table.Table"],
    methods: { getDependents: () => [plugin], getSelectionMode: () => "MultiToggle", getSelectedIndices: refuses, isIndexSelected: refuses, getRows: (() => rows) as never, getColumns: () => [] },
  });
  const row = (i: number) =>
    new FakeControl({
      type: "sap.ui.table.Row",
      id: `app::List--items-rows-row${i}`,
      isA: ["sap.ui.table.Row"],
      parent: table,
      methods: { getIndex: () => i, getCells: () => [{ getDomRef: () => Object.assign(new FakeEl(`c${i}`, "input"), { value: `Item ${i}`, type: "text" }) }] },
    });
  const rows = [row(0), row(1)];
  const page = () => installPage([new FakeControl({ type: "sap.m.Title", id: "app::List--title", props: { text: "Items" } }), table, ...rows]);

  test("the view is read, and the plugin says which row is selected", () => {
    page();
    const view = ui5Look({ compact: true });
    expect(view).toContain('Title #title "Items"');
    expect(view).toContain("Row #row0 row: [ ] Item 0");
    expect(view).toContain("Row #row1 row: [x] Item 1");
    expect(view).not.toContain("not read");
  });
  test("check asks the plugin too", () => {
    page();
    expect(ui5Control({ handle: "items-rows-row1", op: "check", value: true })).toMatchObject({ status: "DONE", note: expect.stringContaining("already checked") });
    expect(ui5Control({ handle: "items-rows-row0", op: "check", value: true }).status).toBe("TARGET");
  });
  test("a control that throws while it is read costs its own line, not the view", () => {
    const broken = new FakeControl({ type: "my.app.Odd", id: "app::List--odd", props: { text: "x" } });
    broken.getMetadata = () => ({
      getName: () => "my.app.Odd",
      getAllProperties: () => {
        throw new Error("Unsupported operation: this control cannot be read");
      },
      getAllEvents: () => ({}),
    });
    installPage([new FakeControl({ type: "sap.m.Title", id: "app::List--title", props: { text: "Before" } }), broken, new FakeControl({ type: "sap.m.Title", id: "app::List--after", props: { text: "After" } })]);
    for (const compact of [true, false]) {
      const view = ui5Look({ compact });
      expect(view).toContain("Before");
      expect(view).toContain("After");
    }
    expect(ui5Look({ compact: true })).toContain("Odd #odd [not read: Unsupported operation: this control cannot be read]");
  });
});

describe("FIORI-02: pressing a row presses the row, not a link inside it", () => {
  const list = new FakeControl({ type: "sap.m.Table", id: "app::List--table", isA: ["sap.m.Table", "sap.m.ListBase"], methods: { getMode: () => "None", getColumns: () => [] } });
  const make = (cells: FakeEl[]) => {
    const r = new FakeControl({ type: "sap.m.ColumnListItem", id: "app::List--row1", isA: ["sap.m.ColumnListItem", "sap.m.ListItemBase"], parent: list, methods: { getType: () => "Navigation", getCells: () => [] } });
    (r.dom as FakeEl).querySelectorAll = ((sel: string) => (sel.startsWith("td") ? cells : [])) as never;
    installPage([list, r]);
    return cells;
  };
  test("the navigation arrow's cell, when the row has one", () => {
    const cells = make([cell("status", true), cell("sapMListTblNavCol", false)]);
    expect(ui5Control({ handle: "row1", op: "click" }).status).toBe("TARGET");
    expect(cells[1]?.hasAttribute("data-sap-mcp-target")).toBe(true);
    expect(cells[0]?.hasAttribute("data-sap-mcp-target")).toBe(false);
  });
  test("else a cell without a link, a button or an input", () => {
    const cells = make([cell("sapMListTblSelCol", false), cell("status", true), cell("text", false)]);
    expect(ui5Control({ handle: "row1", op: "click" }).status).toBe("TARGET");
    expect(cells[2]?.hasAttribute("data-sap-mcp-target")).toBe(true);
  });
  test("every cell holds a link: Enter on the row", () => {
    make([cell("status", true), cell("other", true)]);
    expect(ui5Control({ handle: "row1", op: "click" }).status).toBe("FOCUSENTER");
  });
});

describe("FIORI-04: the guard around a draft", () => {
  const V4 = "my.app::OrderObjectPage--fe::";
  const lost = { dialog: { type: "sap.m.MessageBox", title: "Warning", text: "Warning Your entries will be lost when you leave this page. Leave Page Cancel" } };
  const TABLE: [string, ControlFacts, "read" | "navigate" | "commit", string][] = [
    ["the message button", { type: "sap.fe.macros.messages.MessageButton", id: `${V4}FooterBar::MessageButton`, text: "1", buttonType: "Negative", inFooter: true }, "read", "message list"],
    ["V2 message button", button("2", { id: "my.app::ObjectPage--showMessages", inFooter: true }), "read", "message list"],
    ["an entry of the message list", { type: "sap.m.MessageListItem", id: "__item7", text: "Enter a date", dialog: { type: "sap.m.ResponsivePopover", title: "", text: "" } }, "read", "message list"],
    ["table settings (MDC)", { type: "sap.m.OverflowToolbarButton", id: `${V4}table::Items::LineItem-settings`, text: "Settings", icon: "action-settings" }, "read", "value help, filter or search (id)"],
    ["Discard, by its text", button("Discard", { id: "__button118", dialog: { type: "sap.m.Popover", title: "", text: "Discard all changes? Discard" } }), "navigate", "discards a draft"],
    [
      "the button of the popover the Cancel action opened, in any language",
      button("Rejeter", { id: "__button118", dialog: { type: "sap.m.Popover", title: "", text: "Rejeter toutes les modifications ?", openedBy: `${V4}FooterBar::StandardAction::Cancel` } }),
      "navigate",
      "discards a draft",
    ],
    ["Leave Page", button("Leave Page", { id: "__mbox-btn-0", buttonType: "Emphasized", ...lost }), "navigate", "leaves the page, unsaved input is lost"],
    ["a menu button only opens its menu", { type: "sap.m.MenuButton", id: `${V4}CustomAction::BillingBlock`, text: "Billing Block", menuOnly: true }, "navigate", "button that only opens its menu"],
    // still held
    ["a split menu button runs its action", { type: "sap.m.MenuButton", id: `${V4}CustomAction::BillingBlock`, text: "Billing Block", menuOnly: false }, "commit", "text says it writes"],
    ["footer Save", button("Save", { id: `${V4}FooterBar::StandardAction::Save`, buttonType: "Emphasized", inFooter: true }), "commit", "standard action that writes (id)"],
    ["V2 activate", button("Save", { id: "my.app::ObjectPage--activate", inFooter: true }), "commit", "standard action that writes (id)"],
    ["table Delete", button("Delete", { id: `${V4}table::Items::LineItem::StandardAction::Delete` }), "commit", "standard action that writes (id)"],
    ["Post", button("Post", { buttonType: "Emphasized", inFooter: true }), "commit", "text says it writes"],
    ["Save on a question that says input will be lost", button("Save", lost), "commit", "text says it writes"],
    [
      "OK on a question that offers to save",
      button("OK", { dialog: { type: "sap.m.Dialog", title: "Warning", text: "Your entries will be lost. Save Keep Draft Discard Draft" } }),
      "commit",
      "agrees to a dialog that writes",
    ],
    ["Delete in a dialog, though its text is on the discard list's side", button("Discard and Delete", { dialog: { type: "sap.m.Dialog", title: "", text: "" } }), "commit", "text says it writes"],
    ["Delete in a popover that Cancel did not open", button("Delete", { dialog: { type: "sap.m.Popover", title: "", text: "Delete this item?", openedBy: `${V4}table::Items::LineItem::StandardAction::Delete` } }), "commit", "text says it writes"],
    ["an unknown button in a popover that Delete opened", button("Proceed", { dialog: { type: "sap.m.Popover", title: "", text: "Sure?", openedBy: `${V4}table::Items::LineItem::StandardAction::Delete` } }), "commit", "button of a dialog that is not known to be safe"],
  ];
  for (const [name, facts, risk, rule] of TABLE)
    test(name, () => {
      expect(assessControl(facts, EN)).toMatchObject({ risk, rule });
    });
  test("with writes off: out of the draft and to the errors, not to Save", () => {
    const off = policyFromEnv({ SAP_WRITE: "off" });
    const run = (f: ControlFacts) => decide(off, { do: "press", id: f.id }, assessAction({ do: "press", id: f.id }, f, EN)).run;
    expect(run(TABLE[0]?.[1] as ControlFacts)).toBe(true);
    expect(run(TABLE[4]?.[1] as ControlFacts)).toBe(true);
    expect(run(TABLE[6]?.[1] as ControlFacts)).toBe(true);
    expect(run(TABLE[9]?.[1] as ControlFacts)).toBe(false);
  });
  test("the facts say what opened a popover, and that a menu button only opens", () => {
    const cancel = new FakeControl({ type: "sap.m.Button", id: "app::Obj--fe::FooterBar::StandardAction::Cancel", isA: ["sap.m.Button"], props: { text: "Cancel" } });
    const popover = new FakeControl({ type: "sap.m.Popover", id: "__popover5", isA: ["sap.m.Popover"] });
    popover._oOpenBy = cancel;
    const discard = new FakeControl({ type: "sap.m.Button", id: "__button9", isA: ["sap.m.Button"], props: { text: "Verwerfen" }, parent: popover });
    const menu = new FakeControl({ type: "sap.m.MenuButton", id: "app::Obj--Block", isA: ["sap.m.MenuButton"], props: { text: "Billing Block", buttonMode: "Regular" } });
    const inner = new FakeControl({ type: "sap.m.Button", id: "app::Obj--Block-internalBtn", isA: ["sap.m.Button"], props: { text: "Billing Block" }, parent: menu });
    installPage([cancel, popover, discard, menu, inner]);
    expect(ui5Control({ handle: "__button9", op: "facts" }).facts?.dialog?.openedBy).toBe("app::Obj--fe::FooterBar::StandardAction::Cancel");
    expect(ui5Control({ handle: "Block", op: "facts" }).facts?.menuOnly).toBe(true);
    expect(ui5Control({ handle: "Block-internalBtn", op: "facts" }).facts?.menuOnly).toBe(true);
    // the menu button is one line in the compact view
    expect(ui5Look({ compact: true })).not.toContain("internalBtn");
  });
});

describe("FIORI-03: opening an app, and the launchpad's own entries", () => {
  test("an intent, with or without #, with parameters; never a URL", () => {
    expect(intentOf("#SalesOrder-manage")).toBe("#SalesOrder-manage");
    expect(intentOf("SalesOrder-manage")).toBe("#SalesOrder-manage");
    expect(intentOf(" #SalesOrder-display?SalesOrder=4711&/Items/10 ")).toBe("#SalesOrder-display?SalesOrder=4711&/Items/10");
    for (const bad of ["https://evil.example/#SalesOrder-manage", "//evil.example", "javascript:alert(1)", "#", "SalesOrder", "#Sales Order-manage", "#A-b?x=//evil.example", 7, undefined]) expect(intentOf(bad)).toBeUndefined();
  });
  test("opening is navigation; an intent that carries a function code is a write", () => {
    expect(assessAction({ do: "open", app: "#SalesOrder-manage" }, undefined)).toMatchObject({ risk: "navigate", reason: "open #SalesOrder-manage" });
    expect(assessAction({ do: "open", app: "#Shell-startGUI?sap-ui2-tcode=VA02&DYNP_OKCODE=SICH" }, undefined).risk).toBe("commit");
    expect(assessAction({ do: "open", app: "#Shell-startGUI?sap-ui2-tcode=*VA02%20VBAK-VBELN=1" }, undefined).risk).toBe("commit");
  });
  test("the action's shape: open needs app", () => {
    expect(normalizeAction({ do: "open", app: " #SalesOrder-manage " })).toMatchObject({ do: "open", app: "#SalesOrder-manage" });
    expect(() => normalizeAction({ do: "open" })).toThrow(ActionError);
    expect(() => normalizeAction({ do: "open", app: 5 })).toThrow('open needs "app"');
  });
  test("the transaction lists are checked against the intent before it opens", () => {
    const a = { do: "open", app: "#SalesOrder-manage?x=1" };
    const nav = assessAction(a, undefined);
    expect(decide(policyFromEnv({ SAP_WRITE: "off" }), a, nav)).toEqual({ run: true });
    expect(decide(policyFromEnv({ SAP_BLOCK_TCODES: "SalesOrder-manage" }), a, nav)).toMatchObject({ run: false, refused: expect.stringContaining("SALESORDER-MANAGE is blocked") });
    expect(decide(policyFromEnv({ SAP_ALLOW_TCODES: "SalesOrder-display" }), a, nav)).toMatchObject({ run: false });
    expect(decide(policyFromEnv({ SAP_ALLOW_TCODES: "SalesOrder-display,SalesOrder-manage" }), a, nav)).toEqual({ run: true });
  });
  const WC = "sap.ushell.gen.ui5.webcomponents-fiori.dist.UserMenuItem";
  const SHELL: [string, ControlFacts, "navigate" | "commit"][] = [
    ["user menu: App Finder", { type: WC, id: "sapUshellUserActionsMenuPopover-3-openCatalogBtn", text: "App Finder" }, "navigate"],
    ["user menu: Settings", { type: WC, id: "sapUshellUserActionsMenuPopover-0-userSettingsBtn", text: "Settings" }, "navigate"],
    ["user menu: About", { type: WC, id: "sapUshellUserActionsMenuPopover-7-aboutBtn", text: "About" }, "navigate"],
    ["side menu", { type: "sap.ushell.gen.ui5.webcomponents.dist.Button", id: "sideMenuExpandCollapseBtn", text: "Open Menu" }, "navigate"],
    ["shell search", { type: "sap.ushell.ShellBarButton", id: "shellbar:toggle-search", text: "Open Search" }, "navigate"],
    ["notifications", { type: "sap.ushell.ShellBarButton", id: "shellbar:notifications", text: "0 Notifications" }, "navigate"],
    ["App Finder tile", { type: "sap.ushell.ui.appfinder.AppBoxInternal", id: "__internal0-x", text: "Manage Sales Orders", handlers: ["onPress"] }, "navigate"],
    // not known: held
    ["user menu: an entry a plugin added", { type: WC, id: "sapUshellUserActionsMenuPopover-5-homeApp-component-s4MyHomeAdaptUIBtn", text: "Adapt UI" }, "commit"],
    ["a custom shell bar button", { type: "sap.ushell.ShellBarButton", id: "shellbar:co-pilot", text: "Assistant" }, "commit"],
  ];
  for (const [name, facts, risk] of SHELL) test(name, () => expect(assessAction({ do: "press", id: facts.id }, facts, EN).risk).toBe(risk));
  test("Sign Out stays its own refusal, whatever its id", () => {
    const a = assessAction({ do: "press", id: "x" }, { type: WC, id: "sapUshellUserActionsMenuPopover-8-logoutBtn", text: "Sign Out" }, EN);
    expect(a).toMatchObject({ risk: "commit", closes: true });
    // even under an id of the safe list
    expect(assessAction({ do: "press", id: "x" }, { type: WC, id: "sapUshellUserActionsMenuPopover-8-aboutBtn", text: "Sign Out" }, EN)).toMatchObject({ risk: "commit", closes: true });
  });
});

describe("FIORI-05: filter values in the view, and keys on them", () => {
  test("a date range shows what its input holds; tokens folded away are named; a stale table says so", () => {
    const range = new FakeControl({ type: "sap.m.DynamicDateRange", id: "app::List--DocDate-inner", isA: ["sap.m.DynamicDateRange"], props: { enabled: true } });
    (range.dom as FakeEl).querySelector = ((sel: string) => (sel === "input" ? Object.assign(new FakeEl("i", "input"), { value: "04/01/2026 - 04/30/2026", type: "text" }) : null)) as never;
    const shown = new FakeControl({ type: "sap.m.Token", id: "app::List--tok0", props: { text: "=6499" } });
    const folded = new FakeControl({ type: "sap.m.Token", id: "app::List--tok1", props: { text: "6490...6495" }, hidden: true });
    const multi = new FakeControl({ type: "sap.ui.mdc.field.FieldMultiInput", id: "app::List--SalesOrder-inner", isA: ["sap.m.MultiInput", "sap.m.InputBase"], props: { editable: true }, methods: { getTokens: () => [shown, folded] } });
    const table = new FakeControl({ type: "sap.m.Table", id: "app::List--table", isA: ["sap.m.Table"], methods: { getShowOverlay: () => true, getColumns: () => [] } });
    installPage([range, multi, shown, folded, table]);
    const view = ui5Look({ compact: true });
    expect(view).toContain('DynamicDateRange #DocDate-inner "04/01/2026 - 04/30/2026"');
    expect(view).toContain('#SalesOrder-inner (and 1 token not shown: "6490...6495")');
    expect(view).toContain('Token #tok0 "=6499"');
    expect(view).toMatch(/Table #table .*\(STALE: the filters changed after these rows were read; press Go to read them again\)/);
  });
  test("Delete and Backspace: in a field or on a token they edit input, elsewhere they may delete", () => {
    const token: ControlFacts = { type: "sap.m.Token", id: "t", text: "=6499" };
    const row: ControlFacts = { type: "sap.m.ColumnListItem", id: "r", text: "" };
    expect(assessAction({ do: "key", key: "Delete" }, undefined, { ...EN, focused: token }).risk).toBe("navigate");
    expect(assessAction({ do: "key", key: "Backspace" }, undefined, { ...EN, focused: { type: "sap.m.Input", id: "i", text: "" } }).risk).toBe("navigate");
    expect(assessAction({ do: "key", key: "Delete" }, undefined, { ...EN, focused: row })).toMatchObject({ risk: "commit", reason: expect.stringContaining("may delete what is selected") });
    expect(assessAction({ do: "key", key: "Delete" }, undefined, EN).risk).toBe("commit");
  });
});

describe("FIORI-08, FIORI-09, FIORI-10", () => {
  test("combo without a key lists the entries and chooses nothing", () => {
    const items = [item("A", "Alpha"), item("B", "Beta")];
    const select = new FakeControl({ type: "sap.m.Select", id: "app::Obj--Status", isA: ["sap.m.Select"], props: { enabled: true, editable: true }, methods: { getItems: () => items, getSelectedItem: () => items[0] } });
    installPage([select]);
    const r = ui5Control({ handle: "Status", op: "combo" });
    expect(r).toMatchObject({ status: "DONE", note: expect.stringContaining("nothing chosen. Entries (key:text): A:Alpha, B:Beta") });
    expect(select.fired).toEqual([]);
  });
  test('SAP-142: combo with key "" chooses the entry whose key is empty; a list not loaded yet is opened', () => {
    // A yes/no filter of a list report (field test 2026-12-15): ":(Not Selected), false:No, true:Yes".
    const items = [item("", "(Not Selected)"), item("false", "No"), item("true", "Yes")];
    let chosen: string | undefined;
    const select = new FakeControl({ type: "sap.m.Select", id: "app::List--IsCompleted", isA: ["sap.m.Select"], props: { enabled: true, editable: true }, methods: { getItems: () => items, setSelectedItem: ((x: (typeof items)[0]) => (chosen = x.getKey())) as never } });
    installPage([select]);
    expect(ui5Control({ handle: "IsCompleted", op: "combo", value: "" })).toMatchObject({ status: "DONE", note: expect.stringContaining('chose "(Not Selected)"') });
    expect(chosen).toBe("");
    // A list the app fills when it opens: opened, as another dropdown (the driver lists its entries or picks one by
    // its text); no empty "Entries" line, nor a NOITEM for a value sent.
    const empty = new FakeControl({ type: "sap.m.MultiComboBox", id: "app::List--IsBlocked", isA: ["sap.m.MultiComboBox"], props: { enabled: true, editable: true }, methods: { getItems: () => [] } });
    installPage([empty]);
    for (const value of [undefined, "Yes", ""]) expect(ui5Control({ handle: "IsBlocked", op: "combo", ...(value !== undefined ? { value } : {}) }).status).toBe("TWOSTEP");
  });
  test("combo: a text two entries share chooses neither and asks for the key; a key chooses its own entry", () => {
    // VF01 on S/4HANA: G2 and JGL are both "Credit Memo".
    const items = [item("F2", "Invoice"), item("G2", "Credit Memo"), item("JGL", "Credit Memo")];
    let chosen = "";
    const select = new FakeControl({ type: "sap.m.Select", id: "app::Obj--BillingType", isA: ["sap.m.Select"], props: { enabled: true, editable: true }, methods: { getItems: () => items, setSelectedItem: ((x: (typeof items)[0]) => (chosen = x.getKey())) as never } });
    installPage([select]);
    const r = ui5Control({ handle: "BillingType", op: "combo", value: "Credit Memo" });
    expect(r.status).toBe("NOITEM");
    expect(r.note).toContain('"Credit Memo" is in more than one entry of');
    expect(r.note).toContain("G2:Credit Memo, JGL:Credit Memo");
    expect(chosen).toBe("");
    expect(ui5Control({ handle: "BillingType", op: "combo", value: "JGL" }).status).toBe("DONE");
    expect(chosen).toBe("JGL");
    expect(ui5Control({ handle: "BillingType", op: "combo", value: "Invoice" }).status).toBe("DONE");
    expect(chosen).toBe("F2");
  });
  test("combo: a part several entries have chooses none and names those; a part one entry has chooses it; a key is never matched in part", () => {
    const items = [item("OLD1", "Standard Order (old)"), item("OR", "Standard Order"), item("RE", "Returns")];
    let chosen = "";
    const select = new FakeControl({ type: "sap.m.ComboBox", id: "app::Obj--OrderType", isA: ["sap.m.ComboBox"], props: { enabled: true, editable: true }, methods: { getItems: () => items, setSelectedItem: ((x: (typeof items)[0]) => (chosen = x.getKey())) as never } });
    installPage([select]);
    const combo = (value: string) => ui5Control({ handle: "OrderType", op: "combo", value });
    const r = combo("Standard");
    expect(r.status).toBe("NOITEM");
    expect(r.note).toContain('"Standard" is in more than one entry of');
    expect(r.note).toEndWith("(key:text): OLD1:Standard Order (old), OR:Standard Order");
    expect(combo("OL")).toMatchObject({ status: "DONE", note: expect.stringContaining("Standard Order (old)") });
    expect(combo("LD1").status).toBe("NOITEM");
    chosen = "";
    expect(combo("standard order").status).toBe("DONE");
    expect(chosen).toBe("OR");
    expect(combo("Ret").status).toBe("DONE");
    expect(chosen).toBe("RE");
  });
  test("ui5Control's source text, as it is sent to the page, holds all it uses", () => {
    const items = [item("A", "Alpha")];
    installPage([new FakeControl({ type: "sap.m.Select", id: "app::Obj--Kind", isA: ["sap.m.Select"], props: { enabled: true, editable: true }, methods: { getItems: () => items, setSelectedItem: (() => {}) as never } })]);
    const sent = new Function(`return (${ui5Control})({ handle: "Kind", op: "combo", value: "alp" })`) as () => unknown;
    expect(sent()).toMatchObject({ status: "DONE", note: expect.stringContaining('chose "Alpha"') });
  });
  test("look with an id reads that control and what is inside it", () => {
    const form = new FakeControl({ type: "sap.m.Panel", id: "app::Obj--form", props: { headerText: "x" } });
    const inside = new FakeControl({ type: "sap.m.Title", id: "app::Obj--inside", props: { text: "Inside" }, parent: form });
    const outside = new FakeControl({ type: "sap.m.Title", id: "app::Obj--outside", props: { text: "Outside" } });
    (form.dom as FakeEl).querySelectorAll = ((sel: string) => (sel === "[data-sap-ui]" ? [inside.dom] : [])) as never;
    installPage([form, inside, outside]);
    const view = ui5Look({ compact: true, id: "#form" });
    expect(view).toContain("Inside");
    expect(view).not.toContain("Outside");
    expect(ui5Look({ compact: true, id: "nope" })).toBe("");
  });
  test("the page line leaves out the launchpad's state keys", () => {
    installPage([], { title: "Orders", hash: "#SalesOrder-manage&/?sap-iapp-state=TAS79M8LHPAH&x=1" });
    expect(ui5Look({ compact: true }).split("\n")[0]).toBe("PAGE Orders (#SalesOrder-manage&/?x=1)");
    installPage([], { title: "Orders", hash: "#SalesOrder-manage&/Order('1')?sap-iapp-state=TAS79M8LHPAH" });
    expect(ui5Look({ compact: true }).split("\n")[0]).toBe("PAGE Orders (#SalesOrder-manage&/Order('1'))");
    // Both keys side by side (seen on Manage Purchase Orders).
    installPage([], { title: "Orders", hash: "#PurchaseOrder-manage&/?sap-iapp-state--history=TASK6R&sap-iapp-state=TASMIK" });
    expect(ui5Look({ compact: true }).split("\n")[0]).toBe("PAGE Orders (#PurchaseOrder-manage&/)");
    installPage([], { title: "Orders", hash: "#PurchaseOrder-manage&/?a=1&sap-iapp-state--history=TASK6R&sap-iapp-state=TASMIK&b=2" });
    expect(ui5Look({ compact: true }).split("\n")[0]).toBe("PAGE Orders (#PurchaseOrder-manage&/?a=1&b=2)");
  });
  test("SAP's help panel, open beside the page, is one line with its topics", () => {
    installPage([], { title: "Orders" });
    const el = (text: string, kids: Record<string, FakeEl | FakeEl[]> = {}) => {
      const e = new FakeEl("h");
      e.innerText = text;
      e.querySelector = ((sel: string) => ([kids[sel]].flat()[0] as FakeEl | undefined) ?? null) as never;
      (e as unknown as { querySelectorAll: (sel: string) => FakeEl[] }).querySelectorAll = (sel: string) => [kids[sel] ?? []].flat();
      return e;
    };
    const tile = (cap: string, desc: string) => el("", { ".help4-caption": el(`\u2060${cap}`), ".help4-desc": el(desc) });
    const panel = el("", { ".help4-head": el("Help Topics"), ".help4-control-tile": [tile("Search", "Search for orders."), tile("Sold-to Party", "Sold-to Party"), tile("Search", "Search for orders.")] });
    const doc = (globalThis as unknown as { document: { querySelectorAll: (sel: string) => unknown[] } }).document;
    const base = doc.querySelectorAll;
    doc.querySelectorAll = (sel: string) => (sel === ".help4-control-carousel" ? [panel] : base(sel));
    expect(ui5Look({ compact: true })).toContain(`PANEL "Help Topics" (SAP's help for this page, open beside it; the shell bar's Help button closes it): Search: Search for orders. | Sold-to Party`);
  });
  test("fields of one object name its context once", () => {
    const ctx = { getPath: () => "/Order('1')" };
    const field = (n: string) => new FakeControl({ type: "sap.m.Input", id: `app::Obj--${n}`, isA: ["sap.m.InputBase"], props: { value: n, editable: true }, methods: { getBindingContext: () => ctx } });
    installPage([field("a"), field("b")]);
    const lines = ui5Look({ compact: true }).split("\n");
    expect(lines).toContain(`Input #a "a" {ctx:/Order('1')}`);
    expect(lines).toContain('Input #b "b"');
  });
  test("compact: a context without the draft id and the active flag every active document has", () => {
    const ctx = { getPath: () => "/C_Order(Order='1',DraftUUID=guid'00000000-0000-0000-0000-000000000000',IsActiveEntity=true)" };
    const draft = { getPath: () => "/C_Order(Order='',DraftUUID=guid'0a1b2c3d-0000-0000-0000-000000000001',IsActiveEntity=false)" };
    const field = (n: string, c: typeof ctx) => new FakeControl({ type: "sap.m.Input", id: `app::Obj--${n}`, isA: ["sap.m.InputBase"], props: { value: n, editable: true }, methods: { getBindingContext: () => c } });
    installPage([field("a", ctx), field("d", draft)]);
    const view = ui5Look({ compact: true });
    expect(view).toContain(`Input #a "a" {ctx:/C_Order(Order='1')}`);
    expect(view).toContain("DraftUUID=guid'0a1b2c3d-0000-0000-0000-000000000001',IsActiveEntity=false");
    expect(ui5Look({ compact: false })).toContain("IsActiveEntity=true");
  });
});

describe("review S1, S9(b), S9(d): what the reader says about buttons, menu buttons and questions", () => {
  test("combo on a button is refused: nothing is marked or clicked, and the answer says to press it", () => {
    const save = new FakeControl({ type: "sap.m.Button", id: "so::Obj--activate", isA: ["sap.m.Button"], props: { text: "Save", enabled: true }, handlers: { press: ["onPress"] } });
    const item7 = new FakeControl({ type: "sap.m.StandardListItem", id: "__item7", isA: ["sap.m.ListItemBase"], props: { title: "Sign Out" } });
    installPage([save, item7]);
    for (const handle of ["activate", "__item7"]) {
      for (const value of [undefined, "x"]) {
        const r = ui5Control({ handle, op: "combo", ...(value ? { value } : {}) });
        expect(r.status).toBe("NOTFIT");
        expect(r.note).toContain("is not a dropdown");
        expect(r.note).toContain(`{"do":"press","id":"${handle}"}`);
        expect(marked([save, item7])).toBeUndefined();
      }
    }
  });
  test("combo on an input with a value list still opens it, to pick the entry", () => {
    const input = new FakeControl({ type: "sap.m.Input", id: "so::Obj--Plant", isA: ["sap.m.InputBase"], props: { value: "", enabled: true } });
    const smart = new FakeControl({ type: "sap.ui.comp.smartfield.SmartField", id: "so::Obj--Type", props: { value: "", enabled: true } });
    installPage([input, smart]);
    expect(ui5Control({ handle: "Plant", op: "combo", value: "1010" }).status).toBe("TWOSTEP");
    expect(ui5Control({ handle: "Type", op: "combo", value: "OR" }).status).toBe("TWOSTEP");
  });
  test("a split menu button: its main part runs the default action, with its handler; its arrow only opens", () => {
    const menu = new FakeControl({ type: "sap.m.MenuButton", id: "app::Obj--Assign", isA: ["sap.m.MenuButton"], props: { text: "Assign", buttonMode: "Split" }, handlers: { defaultAction: ["onAssign"] } });
    const splitBtn = new FakeControl({ type: "sap.m.SplitButton", id: "app::Obj--Assign-internalSplitBtn", isA: ["sap.m.SplitButton"], props: { text: "Assign" }, parent: menu });
    const arrow = new FakeControl({ type: "sap.m.Button", id: "app::Obj--Assign-internalSplitBtn-arrowButton", isA: ["sap.m.Button"], props: { icon: "sap-icon://slim-arrow-down" }, parent: splitBtn });
    const main = new FakeControl({ type: "sap.m.Button", id: "app::Obj--Assign-internalSplitBtn-textButton", isA: ["sap.m.Button"], props: { text: "Assign" }, parent: splitBtn });
    splitBtn._getArrowButton = () => arrow;
    installPage([menu, splitBtn, arrow, main]);
    expect(ui5Control({ handle: "Assign", op: "facts" }).facts).toMatchObject({ menuOnly: false, handlers: ["onAssign"] });
    expect(ui5Control({ handle: "Assign-internalSplitBtn-textButton", op: "facts" }).facts).toMatchObject({ menuOnly: false, handlers: ["onAssign"] });
    expect(ui5Control({ handle: "Assign-internalSplitBtn-arrowButton", op: "facts" }).facts?.menuOnly).toBe(true);
    const facts = ui5Control({ handle: "Assign", op: "facts" }).facts as ControlFacts;
    expect(assessControl(facts, EN)).toMatchObject({ risk: "commit", rule: "button that is not known to be safe" });
  });
  test("a tile's target is read: one that runs a function code is a commit, a plain one opens its app", () => {
    const post = new FakeControl({ type: "sap.m.GenericTile", id: "__tile1", isA: ["sap.m.GenericTile"], props: { header: "Post Goods Receipt", url: "#Shell-startGUI?sap-ui2-tcode=*MIGO%20DYNP_OKCODE=POST" } });
    const viz = new FakeControl({ type: "sap.ushell.ui.launchpad.VizInstanceCdm", id: "__viz2", props: { title: "Stock", targetURL: "#Shell-startGUI?sap-ui2-tcode=*MMBE%20DYNP_OKCODE=ONLI" } });
    const plain = new FakeControl({ type: "sap.m.GenericTile", id: "__tile3", isA: ["sap.m.GenericTile"], props: { header: "Create Sales Orders", url: "#SalesOrder-create" } });
    installPage([post, viz, plain]);
    const facts = (h: string) => ui5Control({ handle: h, op: "facts" }).facts as ControlFacts;
    expect(facts("__tile1").href).toBe("#Shell-startGUI?sap-ui2-tcode=*MIGO%20DYNP_OKCODE=POST");
    expect(assessAction({ do: "press", id: "__tile1" }, facts("__tile1"), EN)).toMatchObject({ risk: "commit", reason: expect.stringContaining("function code") });
    expect(assessAction({ do: "press", id: "__viz2" }, facts("__viz2"), EN).risk).toBe("commit");
    expect(assessAction({ do: "press", id: "__tile3" }, facts("__tile3"), EN)).toMatchObject({ risk: "navigate", reason: expect.stringContaining("row, tile") });
  });
  test("a message box's icon is read: the question icon makes its OK a commit in any language", () => {
    const box = new FakeControl({ type: "sap.m.Dialog", id: "__mbox0", isA: ["sap.m.Dialog"], props: { title: "確認", icon: "sap-icon://sys-help-2" } });
    box.getIcon = () => "sap-icon://sys-help-2";
    const ok = new FakeControl({ type: "sap.m.Button", id: "__mbox-btn-0", isA: ["sap.m.Button"], props: { text: "OK", type: "Emphasized", enabled: true }, parent: box });
    installPage([box, ok]);
    const facts = ui5Control({ handle: "__mbox-btn-0", op: "facts" }).facts as ControlFacts;
    expect(facts.dialog).toMatchObject({ type: "sap.m.Dialog", title: "確認", icon: "sys-help-2" });
    expect(assessControl(facts, { language: "ja" })).toMatchObject({ risk: "commit", rule: "confirms a question" });
  });
});

describe("review round 2: what the reader says about exports, long questions, search fields and object identifiers", () => {
  test("a V4 table's Export is a split menu button: its main part, its arrow and the menu button read (live fixtures 015, 020)", () => {
    const id = "so.manage::SalesOrderList--fe::table::SalesOrderManage::LineItem-export";
    const menu = new FakeControl({ type: "sap.m.OverflowToolbarMenuButton", id, isA: ["sap.m.MenuButton", "sap.m.OverflowToolbarMenuButton"], props: { text: "Export", buttonMode: "Split", icon: "sap-icon://excel-attachment" }, handlers: { defaultAction: ["_onExport"] } });
    const split = new FakeControl({ type: "sap.m.SplitButton", id: `${id}-internalSplitBtn`, isA: ["sap.m.SplitButton"], props: { text: "Export" }, parent: menu });
    const main = new FakeControl({ type: "sap.m.Button", id: `${id}-internalSplitBtn-textButton`, isA: ["sap.m.Button"], props: { icon: "sap-icon://excel-attachment" }, parent: split });
    const arrow = new FakeControl({ type: "sap.m.Button", id: `${id}-internalSplitBtn-arrowButton`, isA: ["sap.m.Button"], props: { icon: "sap-icon://slim-arrow-down" }, parent: split });
    split._getArrowButton = () => arrow;
    installPage([menu, split, main, arrow]);
    const off = policyFromEnv({ SAP_WRITE: "off" });
    for (const handle of ["LineItem-export", "LineItem-export-internalSplitBtn-textButton", "LineItem-export-internalSplitBtn-arrowButton"]) {
      const facts = ui5Control({ handle, op: "facts" }).facts as ControlFacts;
      const a = assessAction({ do: "press", id: handle }, facts, EN);
      expect([handle, a.risk]).toEqual([handle, "read"]);
      expect(decide(off, { do: "press", id: handle }, a).run).toBe(true);
    }
  });
  test("a dialog's long text keeps its end: the question mark before the buttons is read", () => {
    const box = new FakeControl({ type: "sap.m.Dialog", id: "__dialog4", isA: ["sap.m.Dialog"], props: { title: "Assignment" } });
    const items = Array.from({ length: 12 }, (_, i) => `Order 47${10 + i}, item 10, material MAT-000123, quantity 5 PC.`).join(" ");
    (box.dom as FakeEl).innerText = `Assignment ${items} Assign these orders to supplier 100? OK Cancel`;
    const ok = new FakeControl({ type: "sap.m.Button", id: "__button41", isA: ["sap.m.Button"], props: { text: "OK", enabled: true }, parent: box });
    installPage([box, ok]);
    const facts = ui5Control({ handle: "__button41", op: "facts" }).facts as ControlFacts;
    expect(facts.dialog?.text.length).toBeLessThan(420);
    expect(facts.dialog?.text).toEndWith("supplier 100? OK Cancel");
    expect(assessControl(facts, EN)).toMatchObject({ risk: "commit", rule: "confirms a question" });
  });
  test("a search field by another class name is flagged: set ends with Enter there, which may press the dialog's Delete", () => {
    const search = new FakeControl({ type: "z.app.ProductSearch", id: "app--productSearch", isA: ["sap.m.SearchField", "sap.m.InputBase"], props: { value: "", enabled: true } });
    search.dom = new FakeEl("app--productSearch", "input");
    search.dom.setAttribute("data-sap-ui", "app--productSearch");
    installPage([search]);
    const r = ui5Control({ handle: "productSearch", op: "facts" });
    expect(r.facts?.search).toBe(true);
    expect(ui5Control({ handle: "productSearch", op: "fill", value: "x" }).enter).toBe(true);
    const ctx = { ...EN, dialogDefault: button("Delete", { dialog: { type: "sap.m.Dialog", title: "Delete", text: "Delete order 4711?" } }) };
    expect(assessAction(normalizeAction({ do: "set", id: "productSearch", value: "x" }), r.facts, ctx).risk).toBe("commit");
  });
  test("an object identifier's title press handler is read", () => {
    const oi = new FakeControl({ type: "sap.m.ObjectIdentifier", id: "__identifier3", isA: ["sap.m.ObjectIdentifier"], props: { title: "4711" }, handlers: { titlePress: ["onAssign"] } });
    installPage([oi]);
    const facts = ui5Control({ handle: "__identifier3", op: "facts" }).facts as ControlFacts;
    expect(facts.handlers).toEqual(["onAssign"]);
    expect(assessControl(facts, EN).risk).toBe("commit");
  });
});

export { marked };

describe("FIORI-11: Back never leaves the launchpad", () => {
  const ATTR = "data-sap-mcp-target";
  const back = new FakeControl({ type: "sap.ushell.ui.shell.ShellHeadItem", id: "backBtn" });
  const g = globalThis as Record<string, unknown>;
  const BASE = "https://sap.test/sap/bc/ui2/flp";
  const tab = (hash: string, before: string[]) => {
    installPage([back], { hash });
    (g.sap as { ui: { require: (n: string) => unknown } }).ui.require = (n: string) => (n === "sap/ushell/Container" ? {} : undefined);
    Object.assign(g.location as object, { origin: "https://sap.test", pathname: "/sap/bc/ui2/flp" });
    const entries = [...before, `${BASE}${hash}`].map((url) => ({ url }));
    g.navigation = { entries: () => entries, currentEntry: { index: entries.length - 1 } };
  };
  afterAll(() => {
    delete g.navigation;
    removePage();
  });

  test("the app is the first page of the tab: the back button is not pressed, the home page is opened", async () => {
    tab("#SalesOrder-manageV2", []);
    expect(await ui5Back(ATTR)).toBe("HOME");
    expect((g.location as { hash: string }).hash).toBe("#Shell-home");
    expect(back.dom?.hasAttribute(ATTR)).toBe(false);
  });
  test("an earlier launchpad page in the tab: the back button is marked for the click", async () => {
    tab("#SalesOrder-manageV2&/SalesOrder('1')", [`${BASE}#Shell-home`, `${BASE}#SalesOrder-manageV2`]);
    expect(await ui5Back(ATTR)).toBe("BUTTON");
    expect(back.dom?.hasAttribute(ATTR)).toBe(true);
  });
  test("the home page as the first page: nothing to go back to", async () => {
    tab("#Shell-home", []);
    expect(await ui5Back(ATTR)).toBe("ATHOME");
  });
});

describe("a row is judged with its list's or table's handlers", () => {
  const off = policyFromEnv({ SAP_WRITE: "off" });
  /** Whether `do` on the control with this handle runs with writes off, judged with the facts the page gives. */
  const runs = (op: "press" | "select" | "click" | "check", handle: string) => {
    const facts = ui5Control({ handle, op: "facts" }).facts;
    const action = { do: op, id: handle };
    return decide(off, action, assessAction(action, facts, EN)).run;
  };
  /** A sap.m.Table with its item press and selection handlers, and one row. */
  const mList = (handlers: Record<string, string[]>) => {
    const table = new FakeControl({ type: "sap.m.Table", id: "app--items", isA: ["sap.m.ListBase", "sap.m.Table"], handlers });
    const row: FakeControl = new FakeControl({ type: "sap.m.ColumnListItem", id: "app--items-row0", isA: ["sap.m.ListItemBase"], props: { type: "Navigation" }, parent: table, methods: { getModeControl: () => sel } });
    const sel = new FakeControl({ type: "sap.m.CheckBox", id: "app--items-row0-selectMulti", isA: ["sap.m.CheckBox"], parent: row, props: { selected: false }, handlers: { select: [""] } });
    const cell = new FakeControl({ type: "sap.m.Text", id: "app--items-row0-cell0", parent: row, props: { text: "Order 4711" } });
    const status = new FakeControl({ type: "sap.m.ObjectStatus", id: "app--items-row0-cell1", parent: row, props: { text: "Open" }, handlers: { press: ["onShowStatus"] } });
    installPage([table, row, sel, cell, status]);
  };
  /** A sap.ui.table.Table with its handlers, a row action (items of type and press) and one row with one cell. */
  const grid = (handlers: Record<string, string[]>, actionPress: string[] = [], items: [string, string[]][] = [["Navigation", actionPress]]) => {
    const table = new FakeControl({ type: "sap.ui.table.Table", id: "app--grid", isA: ["sap.ui.table.Table"], handlers });
    const its = items.map(([type, press], i) => new FakeControl({ type: "sap.ui.table.RowActionItem", id: `app--grid-act${i}`, handlers: { press }, methods: { getType: () => type } }));
    const rowAction = new FakeControl({ type: "sap.ui.table.RowAction", id: "app--grid-rowAction", methods: { getItems: () => its } });
    table.getRowActionTemplate = () => rowAction;
    const row = new FakeControl({ type: "sap.ui.table.Row", id: "app--grid-rows-row0", isA: ["sap.ui.table.Row"], parent: table, methods: { getRowAction: () => rowAction } });
    const cell = new FakeControl({ type: "sap.m.Text", id: "app--grid-rows-row0-cell0", parent: row, props: { text: "4711" } });
    installPage([table, row, cell, rowAction, ...its]);
  };

  test("a row of a list whose item press writes is refused with writes off, pressed or selected", () => {
    mList({ itemPress: ["onApproveItem"] });
    expect(ui5Control({ handle: "items-row0", op: "facts" }).facts?.handlers).toEqual(["onApproveItem"]);
    expect(runs("press", "items-row0")).toBe(false);
    expect(runs("select", "items-row0")).toBe(false);
    mList({ selectionChange: ["onReleaseSelected"] });
    expect(runs("select", "items-row0")).toBe(false);
    // A commit word HANDLER_COMMIT does not hold, read in the handler's name.
    mList({ itemPress: ["onCancelInvoice"] });
    expect(runs("press", "items-row0")).toBe(false);
  });
  test("a list or table itself is judged with its selection handlers", () => {
    mList({ selectionChange: ["onDeleteSelected"] });
    expect(runs("press", "items")).toBe(false);
    mList({ selectionChange: ["onSelectionChange"] });
    expect(runs("press", "items")).toBe(true);
  });
  test("a plain cell of a row is judged as its row: a click on it presses the row", () => {
    mList({ itemPress: ["onApproveItem"] });
    expect(runs("click", "items-row0-cell0")).toBe(false);
    expect(runs("press", "items-row0-cell0")).toBe(false);
    grid({ cellClick: ["onPostCell"] });
    expect(runs("click", "grid-rows-row0-cell0")).toBe(false);
    mList({ itemPress: ["onNavToDetail"] });
    expect(runs("click", "items-row0-cell0")).toBe(true);
    // A cell with its own press is judged by it.
    mList({ itemPress: ["onApproveItem"] });
    expect(ui5Control({ handle: "items-row0-cell1", op: "facts" }).facts?.handlers).toEqual(["onShowStatus"]);
  });
  test("an item's selection control is judged as its item", () => {
    mList({ selectionChange: ["onApproveSelected"] });
    expect(runs("check", "items-row0-selectMulti")).toBe(false);
    expect(runs("press", "items-row0-selectMulti")).toBe(false);
    mList({ selectionChange: ["onSelectionChange"] });
    expect(runs("check", "items-row0-selectMulti")).toBe(true);
    // In Delete mode the item's delete button runs the list's delete.
    const table = new FakeControl({ type: "sap.m.List", id: "app--items", isA: ["sap.m.ListBase"], handlers: { delete: ["onRemoveItem"] } });
    const row: FakeControl = new FakeControl({ type: "sap.m.StandardListItem", id: "app--items-row0", isA: ["sap.m.ListItemBase"], parent: table, methods: { getModeControl: () => del } });
    const del = new FakeControl({ type: "sap.m.Button", id: "app--items-row0-imgDel", isA: ["sap.m.Button"], parent: row, handlers: { press: [""] } });
    installPage([table, row, del]);
    expect(ui5Control({ handle: "items-row0-imgDel", op: "facts" }).facts?.handlers).toEqual(["onRemoveItem"]);
    expect(runs("press", "items-row0-imgDel")).toBe(false);
  });
  test("a grid row is judged with the row action item its press runs, the Navigation one", () => {
    const items: [string, string[]][] = [
      ["Navigation", ["onNavigate"]],
      ["Delete", ["onDeleteRow"]],
    ];
    grid({}, [], items);
    expect(ui5Control({ handle: "grid-rows-row0", op: "facts" }).facts?.handlers).toEqual(["onNavigate"]);
    expect(runs("click", "grid-rows-row0")).toBe(true);
    expect(runs("select", "grid-rows-row0")).toBe(true);
    // The table itself, focused: Enter does not press its rows' actions.
    const table = ui5Control({ handle: "grid", op: "facts" }).facts;
    expect(table?.handlers).toBeUndefined();
    expect(assessAction({ do: "key", key: "Enter" }, undefined, { ...EN, focused: table }).risk).not.toBe("commit");
  });
  test("a row of a grid table whose selection or row action writes is refused with writes off", () => {
    grid({ rowSelectionChange: ["onApproveSelection"] });
    expect(runs("select", "grid-rows-row0")).toBe(false);
    grid({ cellClick: ["onPostCell"] });
    expect(runs("click", "grid-rows-row0")).toBe(false);
    grid({}, ["onReleaseOrder"]);
    expect(runs("press", "grid-rows-row0")).toBe(false);
  });
  test("a row whose own press handler writes is refused too", () => {
    const row = new FakeControl({ type: "sap.m.ColumnListItem", id: "app--solo-row0", isA: ["sap.m.ListItemBase"], handlers: { press: ["onApproveItem"] } });
    installPage([row]);
    expect(runs("press", "solo-row0")).toBe(false);
  });
  test("a row of a list that only navigates, or listens to nothing, still runs", () => {
    mList({ itemPress: ["onNavToDetail"] });
    expect(runs("press", "items-row0")).toBe(true);
    expect(runs("select", "items-row0")).toBe(true);
    mList({ itemPress: ["onItemPress"] });
    expect(runs("press", "items-row0")).toBe(true);
    mList({});
    expect(runs("press", "items-row0")).toBe(true);
    grid({ rowSelectionChange: ["onSelectionChange"] }, ["onNavigate"]);
    expect(runs("press", "grid-rows-row0")).toBe(true);
    expect(runs("select", "grid-rows-row0")).toBe(true);
    grid({});
    expect(runs("press", "grid-rows-row0")).toBe(true);
  });
});
