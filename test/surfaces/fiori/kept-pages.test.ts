/**
 * SAP-220: a control on a page the app or the launchpad keeps behind the page on show. Before, an id of such a page
 * (taken from an earlier look) was found, the click waited 8 s for it to show, and the answer said "it is hidden or
 * not ready ... act on a control it holds", which named no call that works. Now ids resolve to the page on show, and
 * an action on a kept control answers at once with what to do instead: Back, the page on show's own control, or a
 * look. Also the other "hidden" answers of the transcripts: a filter bar in a collapsed header (the call names the
 * header's expand button), and a smart field that has drawn no input yet.
 * The cases come from the 0.8.3-0.9.0 transcripts (rel084 MD-05, field-test rel083/rel084/090f); controls and ids are
 * synthetic (test/helpers/fiori-fixtures.ts), no SAP data.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { FakeControl, type FakeEl, installPage, marked, removePage } from "../../helpers/fiori-fixtures.js";
import { launchpadWorld as world } from "../../helpers/fiori-tabs.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

afterEach(() => removePage());

const off = policyFromEnv({ SAP_WRITE: "off" });

/** The element of `c` is laid out with no size, as a page the launchpad hides (display: none) draws it. */
function hide(c: FakeControl): FakeControl {
  const el = c.dom as FakeEl;
  el.getBoundingClientRect = () => ({ width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 });
  el.checkVisibility = () => false;
  return c;
}

/** A NavContainer with its pages: `current` is the page on show, `previous` the one it came from. */
function nav(id: string, pageIds: string[], current: number, previous?: number) {
  const pages: FakeControl[] = [];
  const container = new FakeControl({
    type: "sap.m.NavContainer",
    id,
    isA: ["sap.m.NavContainer"],
    methods: { getCurrentPage: () => pages[current], getPreviousPage: () => (previous === undefined ? undefined : pages[previous]), getPages: () => pages },
  });
  for (const p of pageIds) pages.push(new FakeControl({ type: "sap.ui.core.mvc.XMLView", id: p, parent: container, aggregation: "pages" }));
  return { container, pages };
}

const button = (id: string, text: string, parent: FakeControl, o: { tooltip?: string; handlers?: string[] } = {}) =>
  new FakeControl({ type: "sap.m.Button", id, isA: ["sap.m.Button"], parent, props: { text, enabled: true }, handlers: { press: o.handlers ?? ["onPress"] }, ...(o.tooltip ? { tooltip: o.tooltip } : {}) });

// Fiori elements views of two apps (ids of the live ones' shape, 0.9.1 check): the monitor app the launchpad keeps,
// and Manage Product Master Data on show.
const MONITOR = "ui.s2p.mm.poitem.monitors1::sap.suite.ui.generic.template.AnalyticalListPage.view.AnalyticalListPage::C_PurchaseOrderItemMoniResults";
const PRODUCTS = "mdm.cmd.product.maintain::sap.suite.ui.generic.template.ListReport.view.ListReport::C_Product";

/** An app's component: the parent of its root view, no control (not in the registry, nothing drawn). */
const component = (id: string, type: string) => ({ getId: () => id, getParent: () => null, getMetadata: () => ({ getName: () => type }), isA: (t: string) => t === type }) as unknown as FakeControl;

/**
 * The live case of SAP-220 (0.9.1 check, F1): each app's smart filter bar, its filters made by the bar. `owned`: the
 * views have owners (installPage's owners) and no component as their parent; else the components are their parents.
 */
function monitorKept(o: { owned: boolean }) {
  const parentOf = (app: string) => (o.owned ? {} : { parent: component(`application-${app}-component---template::root`, "sap.suite.ui.generic.template.lib.TemplateComponent") });
  const view = hide(new FakeControl({ type: "sap.ui.core.mvc.XMLView", id: MONITOR, ...parentOf("PurchaseOrderItem-monitorPurDocItems") }));
  const bar = hide(new FakeControl({ type: "sap.ui.comp.smartfilterbar.SmartFilterBar", id: `${MONITOR}--template::SmartFilterBar`, isA: ["sap.ui.comp.filterbar.FilterBar"], parent: view }));
  const field = hide(new FakeControl({ type: "sap.ui.comp.smartfilterbar.SFBMultiInput", id: `${MONITOR}--template::SmartFilterBar-filterItemControl_BASIC-Supplier`, isA: ["sap.m.InputBase", "sap.m.MultiInput"], parent: bar, props: { value: "", editable: true } }));
  const ownView = new FakeControl({ type: "sap.ui.core.mvc.XMLView", id: PRODUCTS, ...parentOf("Material-manage") });
  const ownBar = new FakeControl({ type: "sap.ui.comp.smartfilterbar.SmartFilterBar", id: `${PRODUCTS}--listReportFilter`, isA: ["sap.ui.comp.filterbar.FilterBar"], parent: ownView });
  const ownField = new FakeControl({ type: "sap.ui.comp.smartfilterbar.SFBMultiInput", id: `${PRODUCTS}--listReportFilter-filterItemControl_BASIC-ProductForEdit`, isA: ["sap.m.InputBase", "sap.m.MultiInput"], parent: ownBar, props: { value: "", editable: true } });
  return { controls: [view, bar, field, ownView, ownBar, ownField], field, ownField, view, ownView, bar, ownBar };
}

// field-test-rel084 (Sonnet, EX-A-fiori-tech-kpi-reports): after a row's press opened "Group Details", the agent
// clicked the list page's "Reports" tab: "Could not click ... (IconTabFilter #REPORT): it is hidden or not ready ...".
// Its next call, [press backBtn, click #REPORT], worked.
function kpiApp() {
  const { container, pages } = nav("__xmlview0--app", ["__xmlview9", "__xmlview12"], 1, 0);
  const list = pages[0] as FakeControl;
  const detail = pages[1] as FakeControl;
  hide(list);
  const tab = hide(new FakeControl({ type: "sap.m.IconTabFilter", id: "__xmlview9--REPORT", isA: ["sap.m.IconTabFilter"], parent: list, props: { text: "Reports", enabled: true } }));
  const title = new FakeControl({ type: "sap.m.Title", id: "__xmlview12--groupTitle", parent: detail, props: { text: "Group Details" } });
  return { controls: [container, list, detail, tab, title], tab };
}

describe("SAP-220: an action on a control of a page the app keeps behind the one on show", () => {
  test("is not tried: it answers at once that the page is kept, and names Back when Back shows it", () => {
    const { controls } = kpiApp();
    installPage(controls, { hash: "#AnalyticObject-manage&/DisplayGroup/INDICATORS" });
    const r = ui5Control({ handle: "REPORT", op: "click" });
    expect(r.status).toBe("HIDDEN" as never);
    expect(r.note).toBe("IconTabFilter #REPORT");
    expect((r as { why?: string }).why).toContain("on a page the app keeps behind the one on show");
    expect((r as { why?: string }).why).toContain('{"do":"key","key":"Back"}');
    // Nothing is marked for a click.
    expect(marked(controls)).toBeUndefined();
  });

  test("a kept page that is not the one before: no Back, the look", () => {
    const { container, pages } = nav("app", ["listView", "otherView", "detailView"], 2, 1);
    hide(pages[0] as FakeControl);
    const go = hide(button("listView--btnGo", "Go", pages[0] as FakeControl));
    installPage([container, ...pages, go]);
    const r = ui5Control({ handle: "btnGo", op: "click" }) as { status: string; why?: string };
    expect(r.status).toBe("HIDDEN");
    expect(r.why).not.toContain("Back");
    expect(r.why).toContain("sap_look");
  });

  // field-test-090f (Haiku, EX-A-fiori-v2-payment-media): on the medium's page, the list's Settings button by its whole id.
  test("names the control of the page on show that has the same name", () => {
    const P = "application-AutomaticPayment-paymentMedia-component---fullscreen--fin.ap.paymentmedia.manage";
    const { container, pages } = nav(`${P}.app`, [`${P}.list`, `${P}.display`], 1, 0);
    hide(pages[0] as FakeControl);
    const kept = hide(button(`${P}.list.smarttable-btnPersonalisation`, "", pages[0] as FakeControl, { tooltip: "Settings" }));
    const own = button(`${P}.display.smarttable-btnPersonalisation`, "", pages[1] as FakeControl, { tooltip: "Settings" });
    installPage([container, ...pages, kept, own], { hash: "#AutomaticPayment-paymentMedia&/displayMedia/PaymentMediumReference=0000000202" });
    const r = ui5Control({ handle: `${P}.list.smarttable-btnPersonalisation`, op: "click" }) as { status: string; why?: string };
    expect(r.status).toBe("HIDDEN");
    expect(r.why).toContain('{"do":"key","key":"Back"}');
    // Its handle is the short one now: the kept page's button no longer answers to it.
    expect(r.why).toContain('this page has Button #btnPersonalisation: {"do":"press","id":"btnPersonalisation"}');
    expect(ui5Control({ handle: "btnPersonalisation", op: "facts" }).id).toBe(`${P}.display.smarttable-btnPersonalisation`);
  });

  // rel084 live, worker 20 (SAP-220): `open #Material-manage`, then a set on the monitor app's filter field.
  test("a control of another app the launchpad keeps: it says which, and that this tab shows another", () => {
    const APP = "application-PurchaseOrderItem-monitorPurDocItems-component---";
    const view = hide(new FakeControl({ type: "sap.ui.core.mvc.XMLView", id: `${APP}ListReport` }));
    const field = hide(
      new FakeControl({ type: "sap.ui.comp.smartfilterbar.SFBMultiInput", id: `${APP}ListReport--listReportFilter-filterItemControl_BASIC-Supplier`, isA: ["sap.m.InputBase", "sap.m.MultiInput"], parent: view, props: { value: "", editable: true } }),
    );
    const own = new FakeControl({ type: "sap.m.Title", id: "application-Material-manage-component---ListReport--title", props: { text: "Manage Product Master Data" } });
    installPage([view, field, own], { hash: "#Material-manage&/" });
    const r = ui5Control({ handle: "filterItemControl_BASIC-Supplier", op: "fill", value: "17300001" }) as { status: string; why?: string };
    expect(r.status).toBe("HIDDEN");
    expect(r.why).toContain("#PurchaseOrderItem-monitorPurDocItems, an app the launchpad keeps in the background");
    expect(r.why).toContain("this tab shows #Material-manage");
    expect(r.why).toContain("sap_look");
    // The field was not typed into.
    expect(field.props.value).toBe("");
  });

  // The live case itself (PR #352 review): a Fiori elements app's ids do not begin with "application-...-component---";
  // its app is its owner component's owner. The id has the live id's shape (rel084 worker 20, screen 40).
  test("a Fiori elements app the launchpad keeps: its app is found by its owner component", () => {
    const TEMPLATE = "ui.s2p.mm.poitem.monitors1::sap.suite.ui.generic.template.AnalyticalListPage.view.AnalyticalListPage::C_PurchaseOrderItemMoniResults";
    const view = hide(new FakeControl({ type: "sap.ui.core.mvc.XMLView", id: TEMPLATE }));
    const fieldId = `${TEMPLATE}--template::SmartFilterBar-filterItemControl_BASIC-Supplier`;
    const field = hide(new FakeControl({ type: "sap.ui.comp.smartfilterbar.SFBMultiInput", id: fieldId, isA: ["sap.m.InputBase", "sap.m.MultiInput"], parent: view, props: { value: "", editable: true } }));
    const ownView = new FakeControl({ type: "sap.ui.core.mvc.XMLView", id: "mdm.cmd.product.maintain::sap.suite.ui.generic.template.ListReport.view.ListReport::C_Product" });
    const ownField = new FakeControl({ type: "sap.ui.comp.smartfilterbar.SFBMultiInput", id: `${ownView.getId()}--listReportFilter-filterItemControl_BASIC-ProductForEdit`, isA: ["sap.m.InputBase", "sap.m.MultiInput"], parent: ownView, props: { value: "", editable: true } });
    const owners = {
      [fieldId]: TEMPLATE,
      [TEMPLATE]: "application-PurchaseOrderItem-monitorPurDocItems-component",
      [ownField.getId()]: ownView.getId(),
      [ownView.getId()]: "application-Material-manage-component",
    };
    installPage([view, field, ownView, ownField], { hash: "#Material-manage&/", owners });
    const r = ui5Control({ handle: "filterItemControl_BASIC-Supplier", op: "fill", value: "17300001" }) as { status: string; why?: string };
    expect(r.status).toBe("HIDDEN");
    expect(r.why).toContain("it belongs to #PurchaseOrderItem-monitorPurDocItems, an app the launchpad keeps in the background; this tab shows #Material-manage");
    expect(field.props.value).toBe("");
    // Two-way: the app on show's own field, found the same way, is filled as before.
    expect(ui5Control({ handle: "filterItemControl_BASIC-ProductForEdit", op: "fill", value: "RM15" }).status).toBe("TARGET");
    // Not drawn, but of the app on show (a part of it that is closed): not said to belong to another app.
    hide(ownField);
    expect((ui5Control({ handle: "filterItemControl_BASIC-ProductForEdit", op: "fill", value: "RM15" }) as { why?: string }).why ?? "").not.toContain("belongs to");
  });

  // 0.9.1 check, live (F1): the same set waited 10 s and said "hidden or not ready". The smart filter bar makes its
  // filters, and Component.getOwnerIdFor gives nothing for them; their parents reach the app's component.
  test("a kept Fiori elements app's filter that has no owner: its app is found by its parents, at once", () => {
    const { controls, field, ownField } = monitorKept({ owned: false });
    installPage(controls, { hash: "#Material-manage&/", owners: {} });
    const r = ui5Control({ handle: "filterItemControl_BASIC-Supplier", op: "fill", value: "17300001" }) as { status: string; why?: string };
    expect(r.status).toBe("HIDDEN");
    expect(r.why).toContain("it belongs to #PurchaseOrderItem-monitorPurDocItems, an app the launchpad keeps in the background; this tab shows #Material-manage");
    expect(field.props.value).toBe("");
    // Two-way: the app on show's own filter, whose parents reach its own component, is filled as before.
    expect(ui5Control({ handle: "filterItemControl_BASIC-ProductForEdit", op: "fill", value: "RM15" }).status).toBe("TARGET");
    hide(ownField);
    expect((ui5Control({ handle: "filterItemControl_BASIC-ProductForEdit", op: "fill", value: "RM15" }) as { why?: string }).why ?? "").not.toContain("belongs to");
  });

  test("the same when only the filter's view has an owner, and no component is among its parents", () => {
    const { controls } = monitorKept({ owned: true });
    installPage(controls, { hash: "#Material-manage&/", owners: { [MONITOR]: "application-PurchaseOrderItem-monitorPurDocItems-component", [PRODUCTS]: "application-Material-manage-component" } });
    const r = ui5Control({ handle: "filterItemControl_BASIC-Supplier", op: "fill", value: "17300001" }) as { status: string; why?: string };
    expect(r.status).toBe("HIDDEN");
    expect(r.why).toContain("it belongs to #PurchaseOrderItem-monitorPurDocItems");
  });

  test("two-way: a control of the page on show is acted on as before, also beside a kept page", () => {
    const { controls } = kpiApp();
    const detail = controls[2] as FakeControl;
    const tab = new FakeControl({ type: "sap.m.IconTabFilter", id: "__xmlview12--KPI", isA: ["sap.m.IconTabFilter"], parent: detail, props: { text: "KPI", enabled: true } });
    installPage([...controls, tab], { hash: "#AnalyticObject-manage&/DisplayGroup/INDICATORS" });
    expect(ui5Control({ handle: "KPI", op: "click" }).status).toBe("TARGET");
    expect(marked([...controls, tab])).toBe("__xmlview12--KPI");
    // The same app's control on no NavContainer page, drawn: acted on.
    const lone = button("application-AnalyticObject-manage-component---main--btnShare", "Share", detail);
    installPage([...controls, lone], { hash: "#AnalyticObject-manage" });
    expect(ui5Control({ handle: "btnShare", op: "click" }).status).toBe("TARGET");
  });

  test("ids resolve to the page on show: the kept page's twin is no second hit, and the look leaves the kept page out", () => {
    const { container, pages } = nav("app", ["listView", "objectView"], 1, 0);
    const [list, object] = pages as [FakeControl, FakeControl];
    // The kept list page is still laid out beside the page on show (a slide that left it aside): it has a size.
    const keptRow = new FakeControl({ type: "sap.m.ColumnListItem", id: "listView--table-__clone290", isA: ["sap.m.ListItemBase", "sap.m.ColumnListItem"], parent: list, props: { type: "Navigation" } });
    const keptLink = new FakeControl({ type: "sap.m.Link", id: "listView--supplierLink", isA: ["sap.m.Link"], parent: list, props: { text: "Supplier A", enabled: true }, handlers: { press: ["onLink"] } });
    const ownLink = new FakeControl({ type: "sap.m.Link", id: "objectView--supplierLink", isA: ["sap.m.Link"], parent: object, props: { text: "Supplier B", enabled: true }, handlers: { press: ["onLink"] } });
    installPage([container, ...pages, keptRow, keptLink, ownLink]);
    const r = ui5Control({ handle: "supplierLink", op: "facts" });
    expect(r.status).toBe("FACTS");
    expect(r.id).toBe("objectView--supplierLink");
    const view = ui5Look({ compact: true });
    expect(view).toContain("Supplier B");
    expect(view).not.toContain("Supplier A");
    expect(view).not.toContain("__clone290");
  });
});

// field-test-rel083 (EX-A-fiori-fs-reset-cleared-items) and field-test-rel084 (EX-A-fiori-tech-intelligent-scenarios):
// after a scroll the page's header had collapsed; Go and a filter field answered "hidden or not ready ... act on a
// control it holds". Both next calls were [press expandBtn, the same step], and both ran.
function collapsedHeader(expanded: boolean, view = "lr", barName = "listReportFilter") {
  const page = new FakeControl({ type: "sap.f.DynamicPage", id: `${view}--page`, isA: ["sap.f.DynamicPage"], methods: { getHeaderExpanded: () => expanded } });
  const title = new FakeControl({ type: "sap.f.DynamicPageTitle", id: `${view}--page-title`, isA: ["sap.f.DynamicPageTitle"], parent: page });
  const expand = button(`${view}--page-title-expandBtn`, "", title, { tooltip: "Expand Header", handlers: ["_onExpandButtonPress"] });
  const header = new FakeControl({ type: "sap.f.DynamicPageHeader", id: `${view}--page-header`, isA: ["sap.f.DynamicPageHeader"], parent: page });
  const bar = new FakeControl({ type: "sap.ui.comp.smartfilterbar.SmartFilterBar", id: `${view}--${barName}`, isA: ["sap.ui.comp.filterbar.FilterBar"], parent: header });
  const go = button(`${view}--${barName}-btnGo`, "Go", bar, { handlers: ["_onGo"] });
  if (!expanded) {
    hide(header);
    hide(bar);
    hide(go);
  } else hide(expand);
  return { controls: [page, title, expand, header, bar, go], go, bar };
}

describe("a control in a collapsed page header: the call that opens it", () => {
  test("Go in a collapsed header answers at once with the header's expand button", () => {
    const { controls } = collapsedHeader(false);
    installPage(controls);
    const r = ui5Control({ handle: "btnGo", op: "click" }) as { status: string; why?: string };
    expect(r.status).toBe("HIDDEN");
    expect(r.why).toContain('the page\'s header is collapsed: {"do":"press","id":"expandBtn"} opens it');
    expect(marked(controls)).toBeUndefined();
  });
  test("two-way: with the header open, Go is pressed as before", () => {
    const { controls } = collapsedHeader(true);
    installPage(controls);
    expect(ui5Control({ handle: "btnGo", op: "click" }).status).toBe("TARGET");
  });
  test("with writes off, the expand button the answer names runs, and Back runs", async () => {
    const { controls } = collapsedHeader(false);
    const w = world(controls);
    const expand = normalizeAction({ do: "press", id: "expandBtn" });
    expect(decide(off, expand, await w.driver.assess(expand))).toEqual({ run: true });
    const back = normalizeAction({ do: "key", key: "Back" });
    expect(decide(off, back, await w.driver.assess(back))).toEqual({ run: true });
  });
});

// 0.9.1 check, live (F2): with two apps kept, "btnGo" named 3 controls (Manage Customer Line Items' Go, in its collapsed
// header, and the Go of each kept app); the agent pressed a kept app's next, and only its third call worked.
const LINE_ITEMS = "application-Customer-manageLineItems-component---fin.ar.lineitems.display.s1View";
function threeGos() {
  const { controls: kept, bar, ownBar, view, ownView } = monitorKept({ owned: false });
  // Both kept apps are hidden now, the one on show before too.
  hide(ownView);
  hide(ownBar);
  const keptGo = hide(button(`${MONITOR}--template::SmartFilterBar-btnGo`, "Go", bar, { handlers: ["_onGo"] }));
  const productsGo = hide(button(`${PRODUCTS}--listReportFilter-btnGo`, "Go", ownBar, { handlers: ["_onGo"] }));
  const { controls: shown, go, bar: shownBar } = collapsedHeader(false, LINE_ITEMS, "fin.ar.lineitems.display.SmartFilterBar");
  return { controls: [...kept.filter((c) => !c.getId().endsWith("ProductForEdit")), keptGo, productsGo, ...shown], go, keptGo, productsGo, view, shownBar };
}
const LINE_ITEMS_HASH = { hash: "#Customer-manageLineItems&/" };

describe("F2: a short id that controls of apps the launchpad keeps share names the app on show's control", () => {
  test('"btnGo" names the Go of the app on show, whose header is collapsed: the answer is the call that opens it', () => {
    const { controls, go } = threeGos();
    installPage(controls, LINE_ITEMS_HASH);
    const r = ui5Control({ handle: "btnGo", op: "click" }) as { status: string; why?: string; several?: string[] };
    expect(r.several).toBeUndefined();
    expect(r.status).toBe("HIDDEN");
    expect(r.why).toContain('the page\'s header is collapsed: {"do":"press","id":"expandBtn"} opens it');
    expect(ui5Control({ handle: "btnGo", op: "facts" }).id).toBe(go.getId());
    expect(marked(controls)).toBeUndefined();
  });

  test("two of the app on show's own: still several, and only those two are listed", () => {
    const { controls, shownBar } = threeGos();
    const second = hide(button(`${LINE_ITEMS}--other.SmartFilterBar-btnGo`, "Go", shownBar));
    installPage([...controls, second], LINE_ITEMS_HASH);
    const r = ui5Control({ handle: "btnGo", op: "click" }) as { status: string; several?: string[] };
    expect(r.status).toBe("SEVERAL");
    expect(r.several).toHaveLength(2);
    expect(r.several?.join(" ")).not.toContain("SmartFilterBar-btnGo\" ");
    expect(r.several?.join(" ")).toContain("#display.SmartFilterBar-btnGo");
    expect(r.several?.join(" ")).toContain("#other.SmartFilterBar-btnGo");
  });

  // PR #362 review: the list of the kept apps' Gos said "use the id of the one you mean", and each id it gave was
  // refused next as of a kept app. None is the app on show's: the answer says so, gives no id, and names the look.
  test("none of the app on show's: no id to try, the apps kept named, and the look", async () => {
    const { controls } = threeGos();
    const keptOnly = controls.filter((c) => !c.getId().startsWith(LINE_ITEMS));
    installPage(keptOnly, LINE_ITEMS_HASH);
    const r = ui5Control({ handle: "btnGo", op: "click" }) as { status: string; kept?: unknown };
    expect(r.status).toBe("SEVERAL");
    expect(r.kept).toEqual({ showing: "Customer-manageLineItems", apps: ["PurchaseOrderItem-monitorPurDocItems", "Material-manage"] });
    const w = world(keptOnly, { page: LINE_ITEMS_HASH });
    const press = normalizeAction({ do: "press", id: "btnGo" });
    for (const err of [await w.driver.assess(press).then(() => "", (e: Error) => e.message), await w.driver.act(press).catch((e: Error) => e.message)]) {
      expect(err).toBe(
        '"btnGo" names no control of #Customer-manageLineItems, the app this tab shows: only controls of apps the launchpad keeps in the background (#PurchaseOrderItem-monitorPurDocItems, #Material-manage). Nothing was done. The ids of #Customer-manageLineItems are in sap_look.',
      );
    }
    expect(w.clicked).toEqual([]);
  });

  test("a kept app's control and one of a page the app on show keeps: both listed, the kept app's named without a #", () => {
    const { controls, keptGo } = threeGos();
    const { container, pages } = nav(`${LINE_ITEMS}--app`, [`${LINE_ITEMS}--list`, `${LINE_ITEMS}--detail`], 1, 0);
    hide(pages[0] as FakeControl);
    const listGo = hide(button(`${LINE_ITEMS}--list--filterBar-btnGo`, "Go", pages[0] as FakeControl));
    installPage([keptGo, ...controls.filter((c) => c.getId().startsWith(MONITOR)), container, ...pages, listGo], LINE_ITEMS_HASH);
    const r = ui5Control({ handle: "btnGo", op: "click" }) as { status: string; several?: string[]; kept?: unknown };
    expect(r.status).toBe("SEVERAL");
    expect(r.kept).toBeUndefined();
    expect(r.several).toEqual(['Button #SmartFilterBar-btnGo "Go" (of PurchaseOrderItem-monitorPurDocItems, an app kept in the background)', 'Button #filterBar-btnGo "Go"']);
  });

  test("two-way: a kept app's control alone is found as before, and says whose it is", () => {
    const { controls, keptGo } = threeGos();
    installPage([keptGo, ...controls.filter((c) => c.getId().startsWith(MONITOR))], LINE_ITEMS_HASH);
    const r = ui5Control({ handle: "btnGo", op: "click" }) as { status: string; why?: string };
    expect(r.status).toBe("HIDDEN");
    expect(r.why).toContain("it belongs to #PurchaseOrderItem-monitorPurDocItems");
  });

  test("guard two-way, writes off: the Go it names and the expand button run; a Save it names is the app on show's, refused", async () => {
    const { controls, view, shownBar } = threeGos();
    const w = world(controls, { page: LINE_ITEMS_HASH });
    for (const a of [normalizeAction({ do: "press", id: "expandBtn" }), normalizeAction({ do: "press", id: "btnGo" })]) expect(decide(off, a, await w.driver.assess(a))).toEqual({ run: true });
    // Both named "save" after "--" or "::", neither on show.
    const keptSave = hide(button(`${MONITOR}--template::save`, "Save", view, { handlers: ["onSave"] }));
    const ownSave = hide(button(`${LINE_ITEMS}--save`, "Save", shownBar, { handlers: ["onSave"] }));
    const w2 = world([...controls, keptSave, ownSave], { page: LINE_ITEMS_HASH });
    const save = normalizeAction({ do: "press", id: "save" });
    const judged = await w2.driver.assess(save);
    expect(judged.risk).toBe("commit");
    expect(decide(off, save, judged)).toMatchObject({ run: false, refused: expect.stringContaining("writes are off") });
    installPage([...controls, keptSave, ownSave], LINE_ITEMS_HASH);
    expect(ui5Control({ handle: "save", op: "facts" }).id).toBe(ownSave.getId());
  });

  test("guard two-way: a Save that only kept apps have is judged by no one, and pressed by no one, writes off or on", async () => {
    const { controls, view } = threeGos();
    const keptSave = hide(button(`${MONITOR}--template::save`, "Save", view, { handlers: ["onSave"] }));
    const otherSave = hide(button(`${PRODUCTS}--save`, "Save", controls.find((c) => c.getId() === PRODUCTS) as FakeControl, { handlers: ["onSave"] }));
    const w = world([...controls, keptSave, otherSave], { page: LINE_ITEMS_HASH });
    const save = normalizeAction({ do: "press", id: "save" });
    const err = await w.driver.assess(save).then(() => "", (e: Error) => e.message);
    expect(err).toStartWith('"save" names no control of #Customer-manageLineItems, the app this tab shows');
    expect(await w.driver.act(save).catch((e: Error) => e.message)).toBe(err);
    expect(w.clicked).toEqual([]);
    // Two-way: the app on show's own Save, hidden too, is the one named, and writes off refuse it.
    const ownSave = hide(button(`${LINE_ITEMS}--save`, "Save", controls.find((c) => c.getId() === `${LINE_ITEMS}--page`) as FakeControl, { handlers: ["onSave"] }));
    const w2 = world([...controls, keptSave, otherSave, ownSave], { page: LINE_ITEMS_HASH });
    expect(decide(off, save, await w2.driver.assess(save))).toMatchObject({ run: false, refused: expect.stringContaining("writes are off") });
  });
});

describe("through the driver: the answers name the call that works, and nothing is clicked on a kept page", () => {
  test("a press on the kept page's tab: no click, no wait, the page named as kept", async () => {
    const { controls } = kpiApp();
    const w = world(controls, { timeout: true });
    const err = await w.driver.act(normalizeAction({ do: "press", id: "REPORT" })).catch((e: Error) => e.message);
    expect(err).toStartWith('Could not press "REPORT" (IconTabFilter #REPORT): it is on a page the app keeps behind the one on show');
    expect(err).toContain('{"do":"key","key":"Back"}');
    expect(err).not.toContain("act on a control it holds");
    expect(w.clicked).toEqual([]);
  });

  test("guard two-way: a kept page's Save is still refused with writes off, before anything is tried", async () => {
    const { container, pages } = nav("app", ["objectView", "listView"], 1, 0);
    hide(pages[0] as FakeControl);
    const save = hide(button("objectView--save", "Save", pages[0] as FakeControl, { handlers: ["onSave"] }));
    const w = world([container, ...pages, save]);
    const a = normalizeAction({ do: "press", id: "save" });
    expect(decide(off, a, await w.driver.assess(a))).toMatchObject({ run: false, refused: expect.stringContaining("writes are off") });
  });

  // rel084 MD-05 r2 (SAP-220): the smart field of a draft drew no input. set said "is not an input field", the "-input" id
  // had no control, a click waited 8 s and said "act on a control it holds", and seven looks in a row showed no input.
  // r1 of the same task drew the input and set it. Now set and press bring the field into view and give it 3 s to draw
  // its input; when it draws none, the answer says so and names what may load it, not another look.
  function smartField(inner: () => unknown[], o: { context?: boolean } = {}) {
    const sf = new FakeControl({
      type: "sap.ui.comp.smartfield.SmartField",
      id: "op::C_Productplant--to_PlantProcurement::PurchasingGroup::Field",
      isA: ["sap.ui.comp.smartfield.SmartField"],
      props: { editable: true, enabled: true },
      methods: { getInnerControls: inner, getBindingContext: () => (o.context ? { getPath: () => "/C_Productplantprocurment('1')" } : undefined) },
    });
    // Another smart field of the section: the handle is the field's own tail, as the view writes it.
    const other = new FakeControl({ type: "sap.ui.comp.smartfield.SmartField", id: "op::C_Productplant--to_PlantProcurement::IsSourceListRequired::Field", isA: ["sap.ui.comp.smartfield.SmartField"], props: { editable: true, enabled: true }, methods: { getInnerControls: () => [] } });
    return [sf, other];
  }

  test("a smart field that draws no input: set and press say so at once, bring it into view, and name no look", async () => {
    const scrolled: string[] = [];
    const controls = smartField(() => [], {});
    (controls[0]?.dom as FakeEl & { scrollIntoView?: () => void }).scrollIntoView = () => scrolled.push("PurchasingGroup");
    const w = world(controls, { timeout: true });
    for (const a of [
      { do: "set", id: "PurchasingGroup::Field", value: "001" },
      { do: "press", id: "PurchasingGroup::Field" },
    ]) {
      const err = await w.driver.act(normalizeAction(a)).catch((e: Error) => e.message);
      expect(err).toStartWith(`Could not ${a.do} "PurchasingGroup::Field" (SmartField #PurchasingGroup::Field): it has drawn no input (its page has not loaded its data), and a look does not draw it`);
      expect(err).toContain('open the page again ({"do":"key","key":"Back"}, then its row), or ask the user.');
      expect(err).not.toContain("not an input field");
      expect(err).not.toContain('"do":"look"');
    }
    expect(scrolled.length).toBeGreaterThan(0);
    // Nothing was clicked or typed: no 8 s click on a field that has no input.
    expect(w.clicked).toEqual([]);
  });

  test("with its data but no input: the same answer, without the data clause", async () => {
    const w = world(smartField(() => [], { context: true }), { timeout: true });
    const err = await w.driver.act(normalizeAction({ do: "set", id: "PurchasingGroup::Field", value: "001" })).catch((e: Error) => e.message);
    expect(err).toContain("it has drawn no input, and a look does not draw it");
  });

  test("two-way: a smart field that draws its input while it is in view is acted on as before", async () => {
    let asked = 0;
    const input = new FakeControl({ type: "sap.m.Input", id: "op::C_Productplant--to_PlantProcurement::PurchasingGroup::Field-input", isA: ["sap.m.Input", "sap.m.InputBase"], props: { value: "", editable: true, enabled: true } });
    // Its input comes on the third time it is asked: within the 3 s the driver gives it.
    const controls = smartField(() => (++asked > 2 ? [input] : []), { context: true });
    const w = world([...controls, input]);
    const said = await w.driver.act(normalizeAction({ do: "press", id: "PurchasingGroup::Field" })).catch((e: Error) => e.message);
    expect(said).not.toContain("has drawn no input");
    expect(said).toStartWith("press ");
    // The click lands on the input it drew.
    expect(w.clicked).toEqual(["op::C_Productplant--to_PlantProcurement::PurchasingGroup::Field-input"]);
  });

  test("a button that does not show for another reason: a look again, not a control it holds", async () => {
    const b = button("app--__button16", "Show More", new FakeControl({ type: "sap.m.VBox", id: "app--box" }));
    const w = world([b], { timeout: true });
    const err = await w.driver.act(normalizeAction({ do: "press", id: "__button16" })).catch((e: Error) => e.message);
    expect(err).toContain("it is hidden or not ready, and no popup is open");
    expect(err).not.toContain("act on a control it holds");
    expect(err).toContain('sap_look {"id":"__button16"}');
  });

  test("a container that does not show still names a control it holds", async () => {
    const panel = new FakeControl({ type: "sap.m.Panel", id: "app--panel", isA: ["sap.m.Panel"], methods: { getContent: () => [button("app--inner", "Inner", new FakeControl({ type: "sap.m.VBox", id: "app--v" }))] } });
    const w = world([panel], { timeout: true });
    const err = await w.driver.act(normalizeAction({ do: "press", id: "panel" })).catch((e: Error) => e.message);
    expect(err).toContain("act on a control it holds");
  });
});
