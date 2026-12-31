/**
 * The Fiori reader in the page (src/surfaces/fiori/page/look.ts): ui5Look writes the view, ui5Control finds a control, reads its
 * facts for the guard and acts on it (a dropdown entry, a check box, a value help, the focus). Synthetic controls
 * (test/helpers/fiori-fixtures.ts) on a fake page: no SAP data.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { openFiori } from "../../contract/methods/fiori.js";
import { ORDER_EN } from "../../contract/scenario.js";
import { FakeControl, FakeEl, installPage, item, marked, removePage } from "../../helpers/fiori-fixtures.js";
import { texts, withTexts } from "../../helpers/shown-text.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

const off = policyFromEnv({ SAP_WRITE: "off" });

const VIEW = "app.demo::ObjectPage--";
let controls: FakeControl[];
let select: FakeControl;

beforeEach(() => {
  const page = new FakeControl({ type: "sap.m.Page", id: `${VIEW}page` });
  const footer = new FakeControl({ type: "sap.m.OverflowToolbar", id: `${VIEW}fe::FooterBar`, parent: page, aggregation: "footer" });
  const items = [item("A", "Alpha"), item("B", "Beta"), item("C", "Gamma Ray")];
  let selected = items[0];
  select = new FakeControl({
    type: "sap.m.Select",
    id: `${VIEW}fe::Field::Status`,
    props: { enabled: true, editable: true },
    methods: {
      getItems: () => items,
      getSelectedItem: () => selected,
      setSelectedItem: ((it: (typeof items)[0]) => {
        selected = it;
      }) as never,
    },
  });
  controls = [
    page,
    new FakeControl({ type: "sap.m.Title", id: `${VIEW}title`, props: { text: "Demo Object 1" } }),
    new FakeControl({ type: "sap.m.Label", id: `${VIEW}fe::Field::Name-label`, isA: ["sap.m.Label"], props: { text: "Name" }, methods: { getLabelFor: () => `${VIEW}fe::Field::Name` } }),
    new FakeControl({ type: "sap.m.Input", id: `${VIEW}fe::Field::Name`, isA: ["sap.m.InputBase"], props: { value: "Widget", editable: true, required: true } }),
    new FakeControl({ type: "sap.m.Input", id: `${VIEW}fe::Field::Secret`, isA: ["sap.m.InputBase"], props: { value: "hunter2", type: "Password" } }),
    new FakeControl({ type: "sap.m.CheckBox", id: `${VIEW}fe::Field::Approved`, props: { text: "Approved", selected: true, enabled: true } }),
    select,
    new FakeControl({ type: "sap.m.Button", id: `${VIEW}fe::Field::Locked`, isA: ["sap.m.Button"], props: { text: "Unlock", enabled: false } }),
    // Two controls whose last id segment is the same: neither short tail is unique.
    new FakeControl({ type: "sap.m.Button", id: "app.demo::List--table::Add", isA: ["sap.m.Button"], props: { text: "Add" } }),
    new FakeControl({ type: "sap.m.Button", id: "app.demo::Other--table::Add", isA: ["sap.m.Button"], props: { text: "Add" }, hidden: true }),
    footer,
    new FakeControl({
      type: "sap.m.Button",
      id: `${VIEW}fe::FooterBar::StandardAction::Save`,
      isA: ["sap.m.Button"],
      props: { text: "Save", type: "Emphasized" },
      parent: footer,
      handlers: { press: ["bound _saveDocument"] },
    }),
  ];
  installPage(controls, { title: "Demo Object", hash: "#Demo-display" });
});
afterAll(removePage);

describe("ui5Look", () => {
  test("compact: one line per control, shortest unique id tail, label on the field's line", () => {
    const lines = ui5Look({ compact: true }).split("\n");
    expect(lines[0]).toBe("PAGE Demo Object (#Demo-display)");
    expect(lines).toContain('Title #title "Demo Object 1"');
    expect(lines).toContain('Input #Name "Name": "Widget" (required)');
    expect(lines).toContain('CheckBox #Approved "Approved" [x] checked');
    expect(lines).toContain('Select #Status = "Alpha"');
    expect(lines).toContain('DISABLED #Locked "Unlock"');
    expect(lines).toContain('Button #Save "Save"');
    // the label has no line of its own, the layout-only page neither
    expect(lines.some((l) => l.includes("Name-label"))).toBe(false);
    expect(lines.some((l) => l.startsWith("Page "))).toBe(false);
  });
  test("compact: an id tail shared with another control on screen grows until it is unique", () => {
    // The other "table::Add" is not rendered: the short tail names the one on screen (ui5Control finds it first).
    expect(ui5Look({ compact: true })).toContain('Button #Add "Add"');
    const a = new FakeControl({ type: "sap.m.Button", id: "app.demo::List--table::Add", isA: ["sap.m.Button"], props: { text: "Add" } });
    const b = new FakeControl({ type: "sap.m.Button", id: "app.demo::Other--table::Add", isA: ["sap.m.Button"], props: { text: "Add" } });
    installPage([a, b]);
    expect(ui5Look({ compact: true })).toContain('Button #List--table::Add "Add"');
    // "Add" names both: none is guessed, each is named by its handle.
    const r = ui5Control({ handle: "Add", op: "facts" });
    expect([r.status, r.facts, r.several]).toEqual(["SEVERAL", undefined, ['Button #List--table::Add "Add"', 'Button #Other--table::Add "Add"']]);
    expect(ui5Control({ handle: "List--table::Add", op: "facts" }).facts?.id).toBe("app.demo::List--table::Add");
  });
  test("a password is never written out", () => {
    for (const compact of [true, false]) {
      const view = ui5Look({ compact });
      expect(view).not.toContain("hunter2");
      expect(view).toContain("***");
    }
  });
  test("full: every control with its type and full id", () => {
    const view = ui5Look({ compact: false });
    expect(view).toContain(`sap.m.Page id=${VIEW}page`);
    expect(view).toContain(`sap.m.Input id=${VIEW}fe::Field::Name "Name": value="Widget" (required)`);
    expect(view).toContain(`sap.m.Label id=${VIEW}fe::Field::Name-label text="Name"`);
  });
});

describe("ui5Control", () => {
  test("finds a control by its compact tail, with or without #, and by its full id", () => {
    for (const handle of ["#Save", "Save", "StandardAction::Save", `${VIEW}fe::FooterBar::StandardAction::Save`]) {
      const r = ui5Control({ handle, op: "click" });
      expect(r.status).toBe("TARGET");
      expect(marked(controls)).toBe(`${VIEW}fe::FooterBar::StandardAction::Save`);
    }
    expect(ui5Control({ handle: "Nope", op: "click" }).status).toBe("NOTFOUND");
  });
  test("an ambiguous tail goes to the control that is on screen", () => {
    expect(ui5Control({ handle: "Add", op: "click" }).status).toBe("TARGET");
    expect(marked(controls)).toBe("app.demo::List--table::Add");
  });
  test("facts for the risk rule: footer, button type, handler names", () => {
    const f = ui5Control({ handle: "Save", op: "facts" }).facts;
    expect(f).toMatchObject({ type: "sap.m.Button", text: "Save", buttonType: "Emphasized", inFooter: true, handlers: ["_saveDocument"] });
    expect(marked(controls)).toBeUndefined();
  });
  test("a dropdown entry is chosen through the control's API, by key or text", () => {
    expect(ui5Control({ handle: "Status", op: "combo", value: "B" })).toMatchObject({ status: "DONE", note: expect.stringContaining('"Beta"') });
    expect(select.fired).toEqual(["change:Beta"]);
    expect(ui5Control({ handle: "Status", op: "combo", value: "gamma" }).status).toBe("DONE");
    expect(ui5Look({ compact: true })).toContain('Select #Status = "Gamma Ray"');
  });
  test("an unknown dropdown entry answers with the entries", () => {
    const r = ui5Control({ handle: "Status", op: "combo", value: "Zeta" });
    expect(r.status).toBe("NOITEM");
    expect(r.note).toContain("A:Alpha, B:Beta, C:Gamma Ray");
  });
  test("check clicks only when the state has to change", () => {
    expect(ui5Control({ handle: "Approved", op: "check", value: true })).toMatchObject({ status: "DONE", note: expect.stringContaining("already checked") });
    expect(ui5Control({ handle: "Approved", op: "check", value: false }).status).toBe("TARGET");
    // No value ticks, as on every surface (docs/reference/actions.md).
    expect(ui5Control({ handle: "Approved", op: "check" })).toMatchObject({ status: "DONE", note: expect.stringContaining("already checked") });
    expect(ui5Control({ handle: "Name", op: "check" }).status).toBe("NOTFIT");
  });
  test("a password input is never typed into", () => {
    const r = ui5Control({ handle: "Secret", op: "fill", value: "x" });
    expect(r.status).toBe("NOTFIT");
    expect(r.note).toContain("password field: this server never types a password");
    expect(marked(controls)).toBeUndefined();
    expect(ui5Control({ handle: "Secret", op: "facts" }).facts?.password).toBe(true);
    expect(ui5Control({ handle: "Name", op: "facts" }).facts?.password).toBeUndefined();
  });
  test("fill refuses a button: typing does not press it", () => {
    expect(ui5Control({ handle: "Save", op: "fill", value: " " }).status).toBe("NOTFIT");
    expect(marked(controls)).toBeUndefined();
  });
  test("facts come with the page's language", () => {
    const g = globalThis as unknown as { sap: { ui: { getCore: () => Record<string, unknown> } } };
    const core = g.sap.ui.getCore();
    g.sap.ui.getCore = () => ({ ...core, getConfiguration: () => ({ getLanguage: () => "de-DE" }) });
    expect(ui5Control({ handle: "Save", op: "facts" }).language).toBe("de-DE");
    expect(ui5Control({ handle: "", op: "facts" }).language).toBe("de-DE");
    g.sap.ui.getCore = () => core;
    expect(ui5Control({ handle: "Save", op: "facts" }).language).toBeUndefined();
  });
  test("fill with nothing on a field with tokens removes them (a filter's values), and says which", () => {
    let tokens = [new FakeControl({ type: "sap.m.Token", id: "__token2", props: { text: "=24" } })];
    const fired: string[] = [];
    const multi = new FakeControl({
      type: "sap.m.MultiInput",
      id: `${VIEW}fe::Filter::SalesOrder`,
      isA: ["sap.m.InputBase", "sap.m.MultiInput"],
      props: { value: "", editable: true },
      methods: {
        getTokens: () => tokens,
        removeAllTokens: (() => {
          tokens = [];
        }) as never,
        fireTokenUpdate: ((e: { type: string }) => fired.push(`tokenUpdate:${e.type}`)) as never,
        fireChange: (() => fired.push("change")) as never,
      },
    });
    installPage([...controls, multi], { title: "Demo Object", hash: "#Demo-display" });
    expect(ui5Control({ handle: "SalesOrder", op: "fill", value: "" })).toMatchObject({ status: "DONE", note: expect.stringContaining('removed 1 value ("=24")') });
    expect(tokens).toEqual([]);
    expect(fired).toEqual(["tokenUpdate:removed", "change"]);
    // With no tokens left, or with a value to type, it is typed as before.
    expect(ui5Control({ handle: "SalesOrder", op: "fill", value: "" }).status).toBe("TARGET");
    expect(ui5Control({ handle: "SalesOrder", op: "fill", value: "25" }).status).toBe("TARGET");
  });
  test("fill marks the input; a disabled control is refused", () => {
    expect(ui5Control({ handle: "Name", op: "fill", value: "x" }).status).toBe("TARGET");
    expect(marked(controls)).toBe(`${VIEW}fe::Field::Name`);
    expect(ui5Control({ handle: "Locked", op: "click" }).status).toBe("DISABLED");
    expect(ui5Control({ handle: "Approved", op: "fill", value: "x" }).status).toBe("NOTFIT");
  });
});

describe("ui5Look: the page named as shown, tiles without placeholder numbers", () => {
  test("the launchpad home while the address names an app that did not open (expired logon, live 2026-11-23)", () => {
    installPage([new FakeControl({ type: "sap.m.Title", id: "t", props: { text: "To-Dos" } })], { title: "Home", hash: "#PurchaseOrder-manage" });
    const g = globalThis as unknown as { sap: Record<string, unknown> };
    g.sap.ushell = { Container: { getService: () => ({ getCurrentApplication: () => ({ homePage: true }) }) } };
    expect(ui5Look({ compact: true }).split("\n")[0]).toBe("PAGE Home (#Shell-home, the launchpad home: #PurchaseOrder-manage was asked for and has not opened)");
  });
  test("the App Finder, which the shell reports as its home, is named as opened (audit 2026-12-11)", () => {
    installPage([new FakeControl({ type: "sap.m.Page", id: "appFinderPage", props: { title: "App Finder" } })], { title: "App Finder", hash: "#Shell-appfinder" });
    const g = globalThis as unknown as { sap: Record<string, unknown> };
    g.sap.ushell = { Container: { getService: () => ({ getCurrentApplication: () => ({ homePage: true }) }) } };
    expect(ui5Look({ compact: true }).split("\n")[0]).toBe("PAGE App Finder (#Shell-appfinder)");
  });
  test("a spaces page, which the shell reports as its home, is named as opened (release check 2026-12-18)", () => {
    const hash = "#Launchpad-openFLPPage?pageId=SAP_PRC_PG_PO_PROCESSING&spaceId=SAP_PRC_SP_PURCHASING";
    installPage([new FakeControl({ type: "sap.m.Title", id: "t", props: { text: "Purchase Order Processing" } })], { title: "Home", hash });
    const g = globalThis as unknown as { sap: Record<string, unknown> };
    g.sap.ushell = { Container: { getService: () => ({ getCurrentApplication: () => ({ homePage: true }) }) } };
    expect(ui5Look({ compact: true }).split("\n")[0]).toBe(`PAGE Home (${hash})`);
  });
  test('a tile is its own line: no TileContent, no NumericContent "1234"', () => {
    const tile = new FakeControl({ type: "sap.m.GenericTile", id: "__tile72", isA: ["sap.m.GenericTile"], props: { header: "Manage Sales Orders" }, handlers: { press: ["p"] } });
    const tc = new FakeControl({ type: "sap.m.TileContent", id: "__xmlview14--numericTileContent", isA: ["sap.m.TileContent"], parent: tile, tooltip: "1234" });
    const nc = new FakeControl({ type: "sap.m.NumericContent", id: "__content119", isA: ["sap.m.NumericContent"], parent: tc, props: { value: "1234" }, methods: { getValue: () => "1234" } });
    installPage([tile, tc, nc], { title: "Search", hash: "#Action-search" });
    const v = ui5Look({ compact: true });
    expect(v).toContain("GenericTile #__tile72");
    expect(v).not.toContain("1234");
  });
});

describe("ui5Look: FILTERS, the values a list report's filter bar holds", () => {
  test("a token left from before is named at the top (live 2026-11-23 #34: 0 rows for own drafts)", () => {
    const bar = new FakeControl({ type: "sap.ui.comp.smartfilterbar.SmartFilterBar", id: "listReportFilter", isA: ["sap.ui.comp.filterbar.FilterBar"] });
    const token = { getText: () => "=4500000509" };
    const po = new FakeControl({ type: "sap.ui.comp.smartfilterbar.SFBMultiInput", id: "listReportFilter-filterItemControl_BASIC-PurchaseOrder", isA: ["sap.m.MultiInput", "sap.m.InputBase"], parent: bar, props: { value: "", placeholder: "Purchase Order" }, methods: { getTokens: () => [token], getValue: () => "", getPlaceholder: () => "Purchase Order" } });
    const sup = new FakeControl({ type: "sap.ui.comp.smartfilterbar.SFBMultiInput", id: "listReportFilter-filterItemControl_BASIC-Supplier", isA: ["sap.m.MultiInput", "sap.m.InputBase"], parent: bar, props: { value: "" }, methods: { getTokens: () => [], getValue: () => "" } });
    installPage([bar, po, sup], { title: "Manage Purchase Orders", hash: "#PurchaseOrder-manage&/" });
    const lines = ui5Look({ compact: true }).split("\n");
    expect(lines[1]).toBe('FILTERS Purchase Order "=4500000509"  (set in the filter bar, maybe from before: they apply with Go; set "" clears one)');
  });
});

describe("ui5Control facts: what the risk rules fail closed on (review round 3)", () => {
  afterAll(removePage);
  test("FR2: an input's submit handler and a search field's search handler are read", () => {
    const scan = new FakeControl({ type: "sap.m.Input", id: "app--scan", isA: ["sap.m.InputBase", "sap.m.Input"], props: { value: "", editable: true }, handlers: { submit: ["onPostGoodsReceipt"] } });
    const q = new FakeControl({ type: "sap.m.SearchField", id: "app--q", isA: ["sap.m.SearchField", "sap.m.InputBase"], props: { value: "" }, handlers: { search: ["onSearch"] } });
    installPage([scan, q]);
    expect(ui5Control({ handle: "scan", op: "facts" }).facts).toMatchObject({ field: true, enterHandlers: ["onPostGoodsReceipt"] });
    expect(ui5Control({ handle: "scan", op: "facts" }).facts?.handlers).toBeUndefined();
    expect(ui5Control({ handle: "q", op: "facts" }).facts).toMatchObject({ search: true, searchHandlers: ["onSearch"] });
  });
  test("FR8: a field by its inheritance, not by its class name", () => {
    const own = new FakeControl({ type: "z.app.UnitPicker", id: "app--unit", isA: ["sap.m.ComboBoxBase"], props: { value: "" } });
    const fake = new FakeControl({ type: "z.app.ApproveSelect", id: "app--approve", props: { text: "Approve" }, handlers: { press: ["onApprove"] } });
    installPage([own, fake]);
    expect(ui5Control({ handle: "unit", op: "facts" }).facts?.field).toBe(true);
    expect(ui5Control({ handle: "approve", op: "facts" }).facts).toMatchObject({ handlers: ["onApprove"] });
    expect(ui5Control({ handle: "approve", op: "facts" }).facts?.field).toBeUndefined();
  });
  test("FR3: a dialog's buttons, its state as its icon, and a question its cut text leaves out", () => {
    const intro = "The following purchase orders were selected in the worklist and will be handled by the next step of the process. ".repeat(3);
    const list = Array.from({ length: 12 }, (_, i) => `PO 45000${10 + i} Supplier ACME Amount 1.000,00 EUR`).join("\n");
    const ok = new FakeControl({ type: "sap.m.Button", id: "__ok", isA: ["sap.m.Button"], props: { text: "OK", type: "Emphasized", enabled: true } });
    const cancel = new FakeControl({ type: "sap.m.Button", id: "__cancel", isA: ["sap.m.Button"], props: { text: "Cancel", enabled: true } });
    const dlg = new FakeControl({ type: "sap.m.Dialog", id: "__dialog1", isA: ["sap.m.Dialog"], props: { title: "Confirmation", state: "Error" }, methods: { getButtons: () => [ok, cancel] } as never });
    (dlg.dom as { innerText: string }).innerText = `Confirmation\n${intro}Do you want to reassign them to supplier 100?\n${list}\nOK\nCancel`;
    ok.spec.parent = dlg;
    installPage([dlg, ok, cancel]);
    const d = ui5Control({ handle: "__ok", op: "facts" }).facts?.dialog;
    expect(d?.text).not.toContain("?");
    expect(d).toMatchObject({ asks: true, icon: "error", buttons: ["OK", "Cancel"] });
  });
  test("FR1: a frame whose focus is in an iframe has no focused control", () => {
    const shell = new FakeControl({ type: "sap.ushell.ui.launchpad.ApplicationContainer", id: "application-SalesOrder-manage" });
    installPage([shell]);
    const iframe = new FakeEl("app-frame", "iframe");
    iframe.parentElement = shell.dom;
    (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement = iframe;
    expect(ui5Control({ handle: "", op: "facts" }).facts).toBeUndefined();
  });
});

describe("ui5Control facts: review round 3, verifier", () => {
  afterAll(removePage);
  test("a listener with no name is kept as one: a link with it is not a link with no handler", () => {
    const pay = new FakeControl({ type: "sap.m.Link", id: "app--pay", isA: ["sap.m.Link"], props: { text: "Pay Invoice" }, handlers: { press: ["", "anonymous", "bound "] } });
    const scan = new FakeControl({ type: "sap.m.Input", id: "app--scan", isA: ["sap.m.InputBase", "sap.m.Input"], props: { value: "" }, handlers: { submit: [""], change: ["onPostGoodsReceipt"], liveChange: ["onLive"] } });
    const q = new FakeControl({ type: "sap.m.SearchField", id: "app--q", isA: ["sap.m.SearchField", "sap.m.InputBase"], props: { value: "" }, handlers: { search: [""] } });
    const tick = new FakeControl({ type: "sap.m.CheckBox", id: "app--tick", isA: ["sap.m.CheckBox"], props: { text: "Released" }, handlers: { select: ["onRelease"] } });
    installPage([pay, scan, q, tick]);
    expect(ui5Control({ handle: "pay", op: "facts" }).facts?.handlers).toEqual(["(anonymous)", "(anonymous)", "(anonymous)"]);
    expect(ui5Control({ handle: "scan", op: "facts" }).facts).toMatchObject({ enterHandlers: ["(anonymous)"], changeHandlers: ["onPostGoodsReceipt"] });
    expect(ui5Control({ handle: "q", op: "facts" }).facts).toMatchObject({ searchHandlers: ["(anonymous)"] });
    expect(ui5Control({ handle: "tick", op: "facts" }).facts).toMatchObject({ changeHandlers: ["onRelease"] });
  });
  test("a dialog's buttons once each, though getButtons holds its begin button too", () => {
    const ok = new FakeControl({ type: "sap.m.Button", id: "__ok2", isA: ["sap.m.Button"], props: { text: "OK", enabled: true } });
    const dlg = new FakeControl({ type: "sap.m.Dialog", id: "__dialog2", isA: ["sap.m.Dialog"], props: { title: "Success", state: "Success" }, methods: { getBeginButton: () => ok, getButtons: () => [ok] } as never });
    ok.spec.parent = dlg;
    installPage([dlg, ok]);
    expect(ui5Control({ handle: "__ok2", op: "facts" }).facts?.dialog).toMatchObject({ buttons: ["OK"], icon: "sys-enter-2" });
  });
  test("a dialog's buttons the app does not show now, by their place", () => {
    const read = (shown: boolean) => {
      const b = (id: string, text: string, visible: boolean) => new FakeControl({ type: "sap.m.Button", id, isA: ["sap.m.Button"], props: { text, enabled: true, visible } });
      const [save, cancel, close] = [b("__save3", "Save", shown), b("__cancel3", "Cancel", shown), b("__close3", "Close", true)];
      const dlg = new FakeControl({ type: "sap.m.Dialog", id: "__dialog3", isA: ["sap.m.Dialog"], props: { title: "Note" }, methods: { getButtons: () => [save, cancel, close] } as never });
      close.spec.parent = dlg;
      installPage([dlg, save, cancel, close]);
      return ui5Control({ handle: "__close3", op: "facts" }).facts?.dialog;
    };
    expect(read(false)).toMatchObject({ buttons: ["Save", "Cancel", "Close"], hidden: [0, 1] });
    expect(read(true)?.hidden).toBeUndefined();
  });
  test("a popover's or a dialog's buttons in its content, by their labels; none listed where it has buttons of its own", () => {
    for (const type of ["sap.m.Popover", "sap.m.Dialog"]) {
      const b = (id: string, props: Record<string, unknown>, tooltip = "") => new FakeControl({ type: "sap.m.Button", id, isA: ["sap.m.Button"], props, tooltip });
      const [close, cancel, icon] = [b("__close4", { text: "Close" }), b("__cancel4", { text: "Cancel" }), b("__help4", { text: "" }, "Help")];
      const own: FakeControl[] = [];
      const pop = new FakeControl({ type, id: "__popup4", isA: [type], props: { title: "" }, methods: { getButtons: () => own } as never });
      close.spec.parent = pop;
      if (pop.dom) pop.dom.querySelectorAll = ((sel: string) => (sel === ".sapMBtn" ? [close.dom, cancel.dom, icon.dom] : [])) as never;
      installPage([pop, close, cancel, icon]);
      const read = () => ui5Control({ handle: "__close4", op: "facts" }).facts?.dialog;
      expect(read()?.buttons).toBeUndefined();
      expect(read()?.contentButtons).toEqual(["Close", "Cancel", "Help"]);
      own.push(close);
      expect(read()).toMatchObject({ buttons: ["Close"] });
      expect(read()?.contentButtons).toBeUndefined();
    }
  });
  test("the popup around a dialog: a ViewSettingsDialog by its dialog's id, a SelectDialog by its parent", () => {
    const vsd = new FakeControl({ type: "sap.m.ViewSettingsDialog", id: "app--vsd", hidden: true });
    const inner = new FakeControl({ type: "sap.m.Dialog", id: "app--vsd-dialog", isA: ["sap.m.Dialog"], props: { title: "" } });
    const reset = new FakeControl({ type: "sap.m.Button", id: "app--vsd-resetbutton", isA: ["sap.m.Button"], props: { text: "Reset", enabled: true }, parent: inner });
    const sd = new FakeControl({ type: "sap.m.SelectDialog", id: "app--sd", hidden: true });
    const sdInner = new FakeControl({ type: "sap.m.Dialog", id: "app--sd-dialog", isA: ["sap.m.Dialog"], props: { title: "Supplier" }, parent: sd });
    const pick = new FakeControl({ type: "sap.m.StandardListItem", id: "app--sd-item1", props: { title: "ACME" }, parent: sdInner });
    installPage([vsd, inner, reset, sd, sdInner, pick]);
    expect(ui5Control({ handle: "app--vsd-resetbutton", op: "facts" }).facts?.dialog?.kind).toBe("sap.m.ViewSettingsDialog");
    expect(ui5Control({ handle: "app--sd-item1", op: "facts" }).facts?.dialog?.kind).toBe("sap.m.SelectDialog");
  });
  test("a SelectDialog's buttons carry its confirm handlers, an empty list where it has none; a plain dialog's do not", () => {
    const sd = new FakeControl({ type: "sap.m.SelectDialog", id: "app--sd", hidden: true, handlers: { confirm: ["catalogSelectConfirm"] } });
    const sdInner = new FakeControl({ type: "sap.m.Dialog", id: "app--sd-dialog", isA: ["sap.m.Dialog"], props: { title: "Select Packages" }, parent: sd });
    const ok = new FakeControl({ type: "sap.m.Button", id: "app--sd-ok", isA: ["sap.m.Button"], props: { text: "Select", enabled: true }, parent: sdInner, handlers: { press: ["press"] } });
    const bare = new FakeControl({ type: "sap.m.SelectDialog", id: "app--sd2", hidden: true });
    const bareInner = new FakeControl({ type: "sap.m.Dialog", id: "app--sd2-dialog", isA: ["sap.m.Dialog"], props: { title: "Tags" }, parent: bare });
    const ok2 = new FakeControl({ type: "sap.m.Button", id: "app--sd2-ok", isA: ["sap.m.Button"], props: { text: "OK", enabled: true }, parent: bareInner });
    const plain = new FakeControl({ type: "sap.m.Dialog", id: "app--plain", isA: ["sap.m.Dialog"], props: { title: "Plain" } });
    const ok3 = new FakeControl({ type: "sap.m.Button", id: "app--plain-ok", isA: ["sap.m.Button"], props: { text: "OK", enabled: true }, parent: plain });
    installPage([sd, sdInner, ok, bare, bareInner, ok2, plain, ok3]);
    const f = ui5Control({ handle: "app--sd-ok", op: "facts" }).facts;
    expect(f?.dialog?.confirms).toEqual(["catalogSelectConfirm"]);
    expect(f?.handlers).toEqual(["press"]);
    expect(ui5Control({ handle: "app--sd2-ok", op: "facts" }).facts?.dialog?.confirms).toEqual([]);
    expect(ui5Control({ handle: "app--plain-ok", op: "facts" }).facts?.dialog?.confirms).toBeUndefined();
  });
});

describe("ui5Look: a Web Dynpro app in the launchpad is said in one line", () => {
  afterAll(removePage);
  test("the view says the frame is there and is read below (the Web Dynpro reader's WEBDYNPRO FRAME)", () => {
    const box = new FakeControl({
      type: "sap.ushell.appIntegration.IframeApplicationContainer",
      id: "__container1",
      props: { applicationType: "WDA", currentAppUrl: "/sap/bc/webdynpro/sap/Z_WDA_DEMO?sap-client=001" },
    });
    const web = new FakeControl({ type: "sap.ushell.appIntegration.IframeApplicationContainer", id: "__container2", props: { applicationType: "TR", currentAppUrl: "/sap/bc/gui/sap/its/webgui?~transaction=SU3" } });
    installPage([box, web]);
    const lines = ui5Look({ compact: true }).split("\n");
    expect(lines).toContain("FRAME Web Dynpro app Z_WDA_DEMO: see WEBDYNPRO FRAME below");
    expect(lines.filter((l) => l.startsWith("FRAME"))).toHaveLength(1);
    expect(ui5Look({ compact: false })).toContain("FRAME Web Dynpro app Z_WDA_DEMO");
  });
});

describe("ui5Look: the required mark a label carries (audit 2026-12-11)", () => {
  afterAll(removePage);
  const label = (id: string, text: string, required: boolean, labelFor?: string, parent?: FakeControl, aggregation?: string) =>
    new FakeControl({
      type: "sap.m.Label",
      id,
      isA: ["sap.m.Label"],
      props: { text, required },
      ...(parent && aggregation ? { parent, aggregation } : {}),
      methods: { getLabelFor: () => labelFor, getRequired: () => required },
    });
  test("a filled filter whose label is required is marked, though the input itself is not required", () => {
    installPage([
      label("fb-filterItem-CompanyCode-label", "Company Code", true, "fb-filterItemControl-CompanyCode"),
      new FakeControl({ type: "sap.m.Input", id: "fb-filterItemControl-CompanyCode", isA: ["sap.m.InputBase"], props: { value: "1710", required: false, editable: true } }),
      label("fb-filterItem-Ledger-label", "Ledger", false, "fb-filterItemControl-Ledger"),
      new FakeControl({ type: "sap.m.Input", id: "fb-filterItemControl-Ledger", isA: ["sap.m.InputBase"], props: { value: "0L", required: false, editable: true } }),
    ]);
    const lines = ui5Look({ compact: true }).split("\n");
    expect(lines.find((l) => l.includes('"Company Code"'))).toContain("(required)");
    expect(lines.find((l) => l.includes('"Ledger"'))).not.toContain("(required)");
  });
  test("a label placed before its field (no labelFor) gives its mark too; a button is never marked", () => {
    let items: FakeControl[] = [];
    const box = new FakeControl({ type: "sap.m.VBox", id: "box", methods: { getAggregation: () => items } });
    items = [
      label("lbl-Currency", "Display Currency", true, undefined, box, "items"),
      new FakeControl({ type: "sap.m.Input", id: "in-Currency", isA: ["sap.m.InputBase"], props: { value: "USD", required: false, editable: true }, parent: box, aggregation: "items" }),
    ];
    installPage([
      box,
      ...items,
      label("lbl-Go", "Go", true, "btn-Go"),
      new FakeControl({ type: "sap.m.Button", id: "btn-Go", isA: ["sap.m.Button"], props: { text: "Go" } }),
    ]);
    const lines = ui5Look({ compact: true }).split("\n");
    expect(lines.find((l) => l.startsWith("Input #Currency"))).toContain("(required)");
    expect(lines.find((l) => l.includes("#btn-Go"))).not.toContain("(required)");
  });
  test("no mark leaks: a form row with two fields, a field for display, a search field in a required input's dialog", () => {
    const row = new FakeControl({
      type: "sap.ui.layout.form.FormElement",
      id: "row-Street",
      methods: { getLabelControl: () => streetLabel, getFields: () => [street, house] },
    });
    const streetLabel = label("lbl-Street", "Street / House No.", true);
    const street = new FakeControl({ type: "sap.m.Input", id: "in-Street", isA: ["sap.m.InputBase"], props: { value: "Main St", editable: true } });
    const house = new FakeControl({ type: "sap.m.Input", id: "in-House", isA: ["sap.m.InputBase"], props: { value: "1", editable: true } });
    const outer = new FakeControl({ type: "sap.m.Input", id: "in-Plant", isA: ["sap.m.InputBase"], props: { value: "1710", editable: true } });
    const dialog = new FakeControl({ type: "sap.m.Dialog", id: "vhd-Plant", isA: ["sap.m.Dialog"], parent: outer, aggregation: "dependents" });
    const search = new FakeControl({ type: "sap.m.SearchField", id: "vhd-Plant-search", isA: ["sap.m.InputBase"], props: { value: "", editable: true }, parent: dialog, aggregation: "content" });
    installPage([
      row,
      streetLabel,
      street,
      house,
      label("lbl-Shown", "Company Code", true, "in-Shown"),
      new FakeControl({ type: "sap.m.Input", id: "in-Shown", isA: ["sap.m.InputBase"], props: { value: "1710", editable: false } }),
      label("lbl-Plant", "Plant", true, "in-Plant"),
      outer,
      dialog,
      search,
    ]);
    const lines = ui5Look({ compact: true }).split("\n");
    expect(lines).toContain('Input #in-Street "Street / House No.": "Main St"');
    expect(lines).toContain('Input #House "Street / House No.": "1"');
    expect(lines).toContain('Input #Shown "Company Code": "1710" (read-only)');
    expect(lines).toContain('Input #in-Plant "Plant": "1710" (required)');
    expect(lines).toContain('SearchField #search "Plant":');
  });
});

// ---- Findings of the live test of 2026-11-23 (S/4 2025, purchase and sales orders): an error's details, one line per
// smart field. Synthetic pages for the reader.

const inside = (child: FakeControl, parent: FakeControl) => {
  (child.dom as FakeEl).parentElement = parent.dom;
};

describe("F3: an error's View Details", () => {
  test("a formatted text is written as its text without the tags", () => {
    const dialog = new FakeControl({ type: "sap.m.Dialog", id: "__dialog45", props: { title: "Error" } });
    const details = new FakeControl({
      type: "sap.m.FormattedText",
      id: "__text857",
      parent: dialog,
      methods: { getHtmlText: () => "<p>Could not open app &quot;nonexistentApp&quot;.</p><ul><li>Reason: <strong>no target mapping</strong></li></ul>" },
    });
    inside(details, dialog);
    installPage([dialog, details]);
    expect(ui5Look({ compact: true })).toContain('FormattedText #__text857 "Could not open app "nonexistentApp". - Reason: no target mapping"');
  });
});

describe("F6: a smart field in display mode is one line", () => {
  test("its text, key, amount and unit on the field's line; its parts have none", () => {
    const sf = new FakeControl({ type: "sap.ui.comp.smartfield.SmartField", id: "po::Details--Supplier::Field", props: { value: "17300001" } });
    const txt = new FakeControl({ type: "sap.m.Text", id: "po::Details--Supplier::Field-text", props: { text: "Example Supplies Ltd (SUPP-01)" }, parent: sf });
    inside(txt, sf);
    const label = new FakeControl({ type: "sap.m.Label", id: "po::Details--Supplier::Field-label", isA: ["sap.m.Label"], props: { text: "Supplier" }, methods: { getLabelFor: () => "po::Details--Supplier::Field" } });
    const amount = new FakeControl({ type: "sap.ui.comp.smartfield.SmartField", id: "po::Details--NetAmount::Field", props: { value: "420.00" } });
    const unit = new FakeControl({ type: "sap.ui.comp.smartfield.SmartField", id: "po::Details--NetAmount::Field-sfDisp", props: { value: "USD" }, parent: amount });
    inside(unit, amount);
    installPage([label, sf, txt, amount, unit]);
    withTexts();
    texts(sf, "Example Supplies Ltd (SUPP-01)");
    texts(amount, "420.00", "USD");
    const view = ui5Look({ compact: true });
    expect(view).toContain('SmartField #Supplier::Field "Supplier": "Example Supplies Ltd (SUPP-01)"');
    expect(view).toContain('SmartField #NetAmount::Field "420.00 USD"');
    expect(view).not.toContain("Field-text");
    expect(view).not.toContain("sfDisp");
  });
  test("a binding path alone is not written; a row's or field's context is", () => {
    const filter = new FakeControl({
      type: "sap.ui.comp.smartfilterbar.SFBMultiInput",
      id: "lr--listReportFilter-filterItemControl_BASIC-Supplier",
      isA: ["sap.m.InputBase"],
      props: { value: "" },
      methods: { getBindingInfo: ((p: string) => (p === "value" ? { parts: [{ path: "/Supplier/value", model: "fi1t3rM0d31" }] } : undefined)) as never },
    });
    installPage([filter]);
    expect(ui5Look({ compact: true })).not.toContain("fi1t3rM0d31");
    expect(ui5Look({ compact: false })).toContain("fi1t3rM0d31");
  });
});

// ---- f4 on a field without value help answered "f4 value help of X" and NO CHANGE (field test 2026-12-13).

describe("f4 on a field without value help says so and does nothing", () => {
  const input = (id: string, help: boolean, parts: string[] = []) =>
    new FakeControl({ type: "sap.m.Input", id, isA: ["sap.m.InputBase", "sap.m.Input"], props: { value: "", editable: true }, methods: { getShowValueHelp: () => help }, parts });
  test("an input with value help off, a search field: NOTFIT with what to do; nothing marked", () => {
    const plain = input("app--DocumentNumber-input", false);
    const search = new FakeControl({ type: "sap.m.SearchField", id: "app--sTableSearch", props: { value: "" } });
    installPage([plain, search]);
    for (const [id, what] of [
      ["input", "Input #input"],
      ["sTableSearch", "SearchField #sTableSearch"],
    ] as const) {
      const r = ui5Control({ handle: id, op: "f4" });
      expect([id, r.status]).toEqual([id, "NOTFIT"]);
      expect(r.note).toBe(`${what} has no value help (a field that has one shows "(f4)"); nothing was done. Type the value: {"do":"set","id":"${id}","value":"..."}.`);
    }
    expect(marked([plain, search])).toBeUndefined();
  });
  test("a field with a value-help icon, or one that does not say (a date, a dropdown): opened as before", () => {
    const helped = input("app--MaterialInput", true, ["vhi"]);
    const date = new FakeControl({ type: "sap.m.DatePicker", id: "app--PostingDate", isA: ["sap.m.InputBase"], props: { value: "", editable: true } });
    installPage([helped, date]);
    expect(ui5Control({ handle: "MaterialInput", op: "f4" }).status).toBe("TARGET");
    expect(marked([helped])).toBe("app--MaterialInput-vhi");
    expect(ui5Control({ handle: "PostingDate", op: "f4" }).status).toBe("TWOSTEP");
  });
  test("a smart field whose input has no value help: NOTFIT; the driver sends no key", async () => {
    const inner = input("app--houseBankInput-input", false);
    const smart = new FakeControl({ type: "sap.ui.comp.smartfield.SmartField", id: "app--fin.ar.payment.post.houseBankInput", props: { value: "", editable: true }, methods: { getInnerControls: () => [inner] } });
    installPage([smart, inner]);
    expect(ui5Control({ handle: "houseBankInput", op: "f4" }).status).toBe("NOTFIT");
    removePage();
    const o = await openFiori(ORDER_EN, "display");
    o.world.controls = [smart, inner];
    o.world.draw = () => {};
    const action = normalizeAction({ do: "f4", id: "houseBankInput" });
    expect(decide(off, action, await o.driver.assess(action)).run).toBe(true);
    const err = await o.driver.act(action).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(err).toContain("has no value help");
    expect(o.sent()).toEqual([]);
  });
});

// ---- "focus" was unknown on Fiori (bench 2026-12-07, 4 runs).

describe("focus", () => {
  test("puts the focus on the control's input: a read, and the driver does it", async () => {
    const input = new FakeControl({ type: "sap.m.Input", id: "app--MaterialInput", isA: ["sap.m.InputBase"], props: { value: "", editable: true } });
    installPage([input]);
    expect(ui5Control({ handle: "MaterialInput", op: "focus" }).status).toBe("TARGET");
    expect(marked([input])).toBe("app--MaterialInput");
    removePage();
    const o = await openFiori(ORDER_EN, "display");
    o.world.controls = [input];
    o.world.draw = () => {};
    const action = normalizeAction({ do: "focus", id: "MaterialInput" });
    expect(decide(off, action, await o.driver.assess(action)).run).toBe(true);
    expect(await o.driver.act(action)).toStartWith("focus Input #MaterialInput");
  });
});
