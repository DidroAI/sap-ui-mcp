/**
 * SAP-203 residue (0.8.3 release check, M2's big-model bar): with writes off, Fiori smart links were refused as
 * controls whose press handler is not known to be safe, and links of their popovers as buttons: UI5's handlers have no
 * name in a production build. Seen live on S/4HANA 2025 (UI5 1.136, 2026-12-20): a smart link's press is
 * SmartLink.prototype._onLinkPressed, which opens its popover of apps; SAP Fiori elements (V2) answers the popover's
 * events with its template handlers (a minified "Q" among them) and a beforeNavigationCallback bound to the template
 * ("bound onBeforeSemanticObjectLinkNavigationCallback", on the smart link and on its controller); a semantic object
 * controller forwards the smart link's events with bound proxies of its own. A press of a smart link is judged by
 * what it runs and where it goes: its popover opens, and a navigation straight to its one app is held by the driver
 * (the popover opens instead). Synthetic controls (test/helpers/fiori-fixtures.ts); no SAP data.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import type { Action, SessionInfo } from "../../../src/core/types.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import { assessAction, QUICK_VIEW_RULE, SMART_LINK_RULE } from "../../../src/surfaces/fiori/risk.js";
import { FakeControl, installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";
import { ui5HoldDirect } from "../../../src/surfaces/fiori/page/draft.js";

afterEach(removePage);
const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });

type Fn = (...a: unknown[]) => unknown;
type Reg = { fFunction: Fn | { name: string }; oListener?: unknown };
const SMART = "sap.ui.comp.navpopover.SmartLink";
/** UI5's SmartLink.prototype: its press handler has no name, as in a production build. */
const onLinkPressed: Fn = Object.defineProperty(function (this: unknown) {}, "name", { value: "" });
const smartProto = Object.create(FakeControl.prototype, { _onLinkPressed: { value: onLinkPressed } });
/** A function with a name, as the page holds it ("" for none). */
const named = (n: string): Fn => Object.defineProperty(() => true, "name", { value: n });
const reg = (c: FakeControl, ev: string, ...hs: Reg[]) => {
  c.mEventRegistry[ev] = [...(c.mEventRegistry[ev] ?? []), ...hs] as never;
};
/** A template controller of SAP Fiori elements (V2), with its map of template handlers. */
const template = (map: Record<string, Fn>) => ({ getMetadata: () => ({ getName: () => "sap.suite.ui.generic.template.ListReport.view.ListReport" }), _templateEventHandlers: map });

interface SmartOpts {
  type?: string;
  /** The smart link's press handlers besides UI5's own. */
  press?: Reg[];
  /** No UI5 press handler: the app's alone. */
  noOwnPress?: boolean;
  /** A SmartLinkFieldInfo (UI5 1.122 and later); false: an older smart link. */
  fieldInfo?: boolean;
  controller?: { beforePopoverOpens?: Reg[]; navigationTargetsObtained?: Reg[]; navigate?: Reg[]; bnc?: Fn; ntoc?: Fn };
  /** The smart link's navigationTargetsObtainedCallback (UI5 1.126 and later). */
  ntoc?: Fn;
  /** The smart link's href. */
  href?: string;
  /** The smart link's own beforePopoverOpens, navigationTargetsObtained, innerNavigate. */
  own?: { beforePopoverOpens?: Reg[]; navigationTargetsObtained?: Reg[]; innerNavigate?: Reg[] };
  /** The smart link's beforeNavigationCallback; "controller": the controller's (UI5 copies it). */
  bnc?: Fn | "controller";
  enabled?: boolean;
  text?: string;
}

/**
 * A smart link in a table cell of a list report, as UI5 builds it: a SmartLinkFieldInfo among its dependents, a
 * semantic object controller of the smart table (forwarding the smart link's events with its bound proxies).
 */
function smartPage(o: SmartOpts = {}) {
  const soc = new FakeControl({ type: "sap.ui.comp.navpopover.SemanticObjectController", id: "app--soc" });
  const proxyOpens = named("bound ");
  const proxyTargets = named("bound ");
  Object.assign(soc, { _proxyOnBeforePopoverOpens: proxyOpens, _proxyOnTargetsObtained: proxyTargets });
  const socBnc = o.controller?.bnc;
  soc.getBeforeNavigationCallback = () => socBnc;
  soc.getNavigationTargetsObtainedCallback = () => o.controller?.ntoc;
  for (const ev of ["beforePopoverOpens", "navigationTargetsObtained", "navigate"] as const) reg(soc, ev, ...(o.controller?.[ev] ?? []));
  const table = new FakeControl({ type: "sap.ui.comp.smarttable.SmartTable", id: "app--table", methods: { getSemanticObjectController: () => soc } });
  const row = new FakeControl({ type: "sap.m.ColumnListItem", id: "app--row-0", parent: table });
  const info = new FakeControl({ type: "sap.ui.comp.navpopover.SmartLinkFieldInfo", id: "__link0-nsl-__clone1", methods: { getPopover: () => (o as { popover?: unknown }).popover ?? null } });
  const bnc = o.bnc === "controller" ? socBnc : o.bnc;
  const smart = new FakeControl({
    type: o.type ?? SMART,
    id: "__link0-__clone1",
    isA: [SMART, "sap.m.Link"],
    parent: row,
    props: { text: o.text ?? "1000109 (ARP International Ltd)", ...(o.enabled === false ? { enabled: false } : {}), ...(o.href ? { href: o.href } : {}) },
    methods: {
      getSemanticObject: () => "Supplier",
      getNavigationTargetsObtainedCallback: () => o.ntoc,
      getSemanticObjectController: () => soc,
      getBeforeNavigationCallback: () => bnc,
      ...(o.fieldInfo === false ? {} : { getFieldInfo: () => info }),
    },
  });
  Object.setPrototypeOf(smart, smartProto);
  if (!o.noOwnPress) reg(smart, "press", { fFunction: onLinkPressed, oListener: smart });
  reg(smart, "press", ...(o.press ?? []));
  reg(smart, "beforePopoverOpens", { fFunction: proxyOpens }, ...(o.own?.beforePopoverOpens ?? []));
  reg(smart, "navigationTargetsObtained", { fFunction: proxyTargets }, ...(o.own?.navigationTargetsObtained ?? []));
  reg(smart, "innerNavigate", ...(o.own?.innerNavigate ?? []));
  return { controls: [table, row, smart, info, soc], smart, info, soc };
}

/**
 * What SAP Fiori elements (V2) puts on a list report's smart link (live, Manage Payment Blocks 2026-12-20): its
 * template's handlers on the controller's events, one minified, and its callback bound to the template.
 */
function feListReport(o: SmartOpts = {}) {
  const targets = named("Q");
  const opens = named("onBeforeSemanticObjectLinkPopoverOpens");
  const callback = named("onBeforeSemanticObjectLinkNavigationCallback");
  const fe = template({ onSemanticObjectLinkNavigationTargetObtained: targets, onBeforeSemanticObjectLinkPopoverOpens: opens, onBeforeSemanticObjectLinkNavigationCallback: callback });
  return smartPage({
    bnc: "controller",
    ...o,
    controller: {
      beforePopoverOpens: [{ fFunction: opens, oListener: fe }],
      navigationTargetsObtained: [{ fFunction: targets, oListener: fe }],
      bnc: named("bound onBeforeSemanticObjectLinkNavigationCallback"),
      ...o.controller,
    },
  });
}
const FE_NAMES = ["fe:onBeforeSemanticObjectLinkPopoverOpens", "fe:onSemanticObjectLinkNavigationTargetObtained", "fe:onBeforeSemanticObjectLinkNavigationCallback"];

const factsOf = (id: string) => ui5Control({ handle: id, op: "facts" }).facts;
const verdict = (id: string, policy = off, how: "press" | "click" | "dblclick" = "press") => {
  const facts = factsOf(id);
  const action = normalizeAction({ do: how, id });
  const a = assessAction(action, facts, { language: "en-US" });
  return { facts, a, run: decide(policy, action, a).run };
};

describe("the reader: what a press of a smart link runs", () => {
  test("UI5's own press handler is named by what it is; an app's handler with no name is not", () => {
    installPage(feListReport({ press: [{ fFunction: named("") }] }).controls);
    expect(factsOf("__link0-__clone1")?.handlers).toEqual(["ui5:SmartLink._onLinkPressed", "(anonymous)"]);
  });
  test("the same function on an app's own class of smart link is not taken for UI5's", () => {
    installPage(feListReport({ type: "z.app.MySmartLink" }).controls);
    expect(factsOf("__link0-__clone1")?.handlers).toEqual(["(anonymous)"]);
    expect(factsOf("__link0-__clone1")?.smartLink).toBeUndefined();
  });
  test("its semantic object, its popover, and the handlers of the popover's events by their template names", () => {
    installPage(feListReport().controls);
    expect(factsOf("__link0-__clone1")?.smartLink).toEqual({ semanticObject: "Supplier", popover: true, handlers: FE_NAMES });
  });
  test("a callback bound to a function of the app's that has a template handler's name is the template's only with a template there", () => {
    installPage(smartPage({ controller: { bnc: named("bound onBeforeSemanticObjectLinkNavigationCallback") } }).controls);
    expect(factsOf("__link0-__clone1")?.smartLink?.handlers).toEqual(["onBeforeSemanticObjectLinkNavigationCallback"]);
    expect(verdict("__link0-__clone1").run).toBe(false);
  });
  test("a minified handler that is not in the template's map keeps its name; one of an app's controller too", () => {
    const fe = template({});
    installPage(feListReport({ controller: { navigationTargetsObtained: [{ fFunction: named("Q"), oListener: fe }] } }).controls);
    expect(factsOf("__link0-__clone1")?.smartLink?.handlers).toContain("Q");
    removePage();
    const app = { getMetadata: () => ({ getName: () => "z.app.controller.Main" }), _templateEventHandlers: { onShow: named("Q") } };
    const q = app._templateEventHandlers.onShow;
    installPage(feListReport({ controller: { navigationTargetsObtained: [{ fFunction: q, oListener: app }] } }).controls);
    expect(factsOf("__link0-__clone1")?.smartLink?.handlers).toContain("Q");
  });
  test("an older smart link (no SmartLinkFieldInfo) says so", () => {
    installPage(feListReport({ fieldInfo: false }).controls);
    expect(factsOf("__link0-__clone1")?.smartLink?.popover).toBe(false);
  });
});

describe("a press of a smart link with writes off", () => {
  test("runs: UI5 opens its popover, and every handler of its events only moves (SAP Fiori elements' list report)", () => {
    installPage(feListReport().controls);
    const v = verdict("__link0-__clone1");
    expect([v.a.risk, (v.a as { rule?: string }).rule, v.run]).toEqual(["navigate", SMART_LINK_RULE, true]);
    expect(verdict("__link0-__clone1", off, "click").run).toBe(true);
  });
  test("runs in a freestyle app whose handlers say they only move (Transfer Stock's \"Open In...\")", () => {
    installPage(
      smartPage({
        text: "Open In...",
        own: { beforePopoverOpens: [{ fFunction: named("onSmartLinkNavigation") }], navigationTargetsObtained: [{ fFunction: named("onNavigationTargetsObtainedMainAndAction") }] },
      }).controls,
    );
    expect(verdict("__link0-__clone1").run).toBe(true);
  });
  test("stays refused when the smart link has a press handler of the app's, named for a write or with no name", () => {
    for (const h of ["onPostPayment", "", "onReleaseBlock"]) {
      installPage(feListReport({ press: [{ fFunction: named(h) }] }).controls);
      expect([h, verdict("__link0-__clone1").run]).toEqual([h, false]);
      expect(verdict("__link0-__clone1", on).run).toBe(true);
      removePage();
    }
  });
  test("stays refused without UI5's press handler, or with writes off on an app's class of smart link", () => {
    installPage(feListReport({ noOwnPress: true, press: [{ fFunction: named("onLinkPressed") }] }).controls);
    expect(verdict("__link0-__clone1").run).toBe(false);
    removePage();
    installPage(feListReport({ type: "z.app.MySmartLink" }).controls);
    expect(verdict("__link0-__clone1").run).toBe(false);
  });
  test("an app's press handler named _onLinkPressed, bound or not, or named as the marker, is the app's: refused", () => {
    const cases: SmartOpts[] = [
      { press: [{ fFunction: named("bound _onLinkPressed") }] },
      { press: [{ fFunction: named("_onLinkPressed") }] },
      { noOwnPress: true, press: [{ fFunction: named("_onLinkPressed") }] },
      { noOwnPress: true, press: [{ fFunction: named("bound _onLinkPressed") }] },
      { noOwnPress: true, press: [{ fFunction: named("ui5:SmartLink._onLinkPressed") }] },
    ];
    for (const [i, o] of cases.entries()) {
      installPage(feListReport(o).controls);
      expect(factsOf("__link0-__clone1")?.handlers?.filter((h) => h === "ui5:SmartLink._onLinkPressed").length).toBe(o.noOwnPress ? 0 : 1);
      expect([i, verdict("__link0-__clone1").run]).toEqual([i, false]);
      expect(verdict("__link0-__clone1", on).run).toBe(true);
      removePage();
    }
    // UI5's own handler with its name, as in a debug build: still UI5's, known by what it is.
    const debug = Object.defineProperty(onLinkPressed, "name", { value: "_onLinkPressed" });
    try {
      installPage(feListReport().controls);
      expect(factsOf("__link0-__clone1")?.handlers).toEqual(["ui5:SmartLink._onLinkPressed"]);
      expect(verdict("__link0-__clone1").run).toBe(true);
    } finally {
      Object.defineProperty(debug, "name", { value: "" });
    }
  });
  test("its own address: none or a display app runs; a create or change app, or another page, stays refused", () => {
    for (const [href, run] of [
      ["#Supplier-displayFactSheet?Supplier=1000109", true],
      ["#PurchaseOrder-create", false],
      ["#Supplier-change?Supplier=1000109", false],
      ["https://example.com/post", false],
    ] as const) {
      installPage(feListReport({ href }).controls);
      expect([href, verdict("__link0-__clone1").run]).toEqual([href, run]);
      expect(verdict("__link0-__clone1", on).run).toBe(true);
      removePage();
    }
  });
  test("its navigationTargetsObtainedCallback, on it or its controller: with no name or one that writes refused; named for navigation runs", () => {
    for (const [o, run] of [
      [{ ntoc: named("") }, false],
      [{ ntoc: named("bound onPostTargets") }, false],
      [{ controller: { ntoc: named("") } }, false],
      [{ controller: { ntoc: named("onReleaseAndNavigate") } }, false],
      [{ controller: { ntoc: named("fe:onBeforeSemanticObjectLinkNavigationCallback") } }, false],
      [{ ntoc: named("onNavigationTargetsObtained") }, true],
      [{ controller: { ntoc: named("bound onSemanticObjectLinkNavigationTargetObtained") } }, true],
    ] as [SmartOpts, boolean][]) {
      installPage(feListReport(o).controls);
      expect([o, verdict("__link0-__clone1").run]).toEqual([o, run]);
      removePage();
    }
    // A callback bound to the template, by the template's map.
    const targets = named("onSemanticObjectLinkNavigationTargetObtained");
    const fe = template({ onSemanticObjectLinkNavigationTargetObtained: targets });
    installPage(feListReport({ controller: { beforePopoverOpens: [{ fFunction: named("onSmartLinkPopover"), oListener: fe }], ntoc: named("bound onSemanticObjectLinkNavigationTargetObtained") } }).controls);
    expect(factsOf("__link0-__clone1")?.smartLink?.handlers).toContain("fe:onSemanticObjectLinkNavigationTargetObtained");
    expect(verdict("__link0-__clone1").run).toBe(true);
  });
  test("stays refused when a handler of its popover's events is not known to only move", () => {
    const cases: SmartOpts[] = [
      { controller: { navigationTargetsObtained: [{ fFunction: named("") }] } },
      { controller: { beforePopoverOpens: [{ fFunction: named("onBeforePopoverOpensPostClearing") }] } },
      { controller: { navigate: [{ fFunction: named("onNavigateAndRelease") }] } },
      { own: { innerNavigate: [{ fFunction: named("onAssign") }] } },
      { controller: { bnc: named("") } },
      { bnc: named("bound onBeforeNavigationLock") },
      { own: { navigationTargetsObtained: [{ fFunction: named("t") }] } },
      { own: { beforePopoverOpens: [{ fFunction: named("onBeforeNavigation") }] } },
      // A template handler whose name in the map says it writes.
      (() => {
        const post = named("Q");
        return { controller: { navigate: [{ fFunction: post, oListener: template({ onPostDocument: post }) }] } };
      })(),
    ];
    for (const [i, o] of cases.entries()) {
      installPage(feListReport(o).controls);
      expect([i, verdict("__link0-__clone1").run]).toEqual([i, false]);
      removePage();
    }
  });
  test("stays refused on an older smart link (its direct navigation is not held), when disabled, and by key", () => {
    installPage(feListReport({ fieldInfo: false }).controls);
    expect(verdict("__link0-__clone1").run).toBe(false);
    removePage();
    installPage(feListReport({ enabled: false }).controls);
    expect(verdict("__link0-__clone1").run).toBe(false);
    removePage();
    // Enter on a focused smart link: the driver holds no direct navigation of a key.
    installPage(feListReport().controls);
    const focused = factsOf("__link0-__clone1");
    const enter = normalizeAction({ do: "key", key: "Enter" });
    expect(decide(off, enter, assessAction(enter, undefined, { focused, language: "en-US" })).run).toBe(false);
  });
});

// Field test of the 0.8.4 check (SAP-219): {"do":"dblclick","id":<table>,"row":0,"col":"Journal Entry"} on a cell that
// holds a smart link was refused where a press of the same link is judged by its rule: a double click is no click to the
// rule, and the driver held no navigation for it. A link opens with one press; a second would press it again. Now a
// double click on a link is its press, once: judged, held and clicked as the press.

describe("a double click on a smart link is its press, once (SAP-219)", () => {
  test("judged as its press: runs where the press runs", () => {
    installPage(feListReport().controls);
    const v = verdict("__link0-__clone1", off, "dblclick");
    expect([v.a.risk, (v.a as { rule?: string }).rule, v.run]).toEqual(["navigate", SMART_LINK_RULE, true]);
  });
  test("refused where the press is refused: an app's press handler, a create app, a popover handler not known to only move, an older or disabled smart link", () => {
    const cases: SmartOpts[] = [
      { press: [{ fFunction: named("onPostPayment") }] },
      { press: [{ fFunction: named("") }] },
      { href: "#Supplier-create?Supplier=1000109" },
      { controller: { navigationTargetsObtained: [{ fFunction: named("") }] } },
      { own: { beforePopoverOpens: [{ fFunction: named("onBeforeNavigation") }] } },
      { fieldInfo: false },
      { enabled: false },
    ];
    for (const [i, o] of cases.entries()) {
      installPage(feListReport(o).controls);
      expect([i, verdict("__link0-__clone1", off, "dblclick").run, verdict("__link0-__clone1", off, "press").run]).toEqual([i, false, false]);
      removePage();
    }
  });
  test("the reader clicks a link once for a double click", () => {
    installPage(feListReport().controls);
    const r = ui5Control({ handle: "__link0-__clone1", op: "dblclick" });
    expect([r.status, r.single]).toEqual(["TARGET", true]);
  });
});

describe("a refused smart link says what decided (SAP-219: the refusals of the 0.8.4 to 0.9.0 checks did not)", () => {
  test("its popover's handlers not known to only move, its press handlers of the app's, an older smart link, an address", () => {
    for (const [o, said] of [
      [{ own: { beforePopoverOpens: [{ fFunction: named("onBeforePopoverOpens") }], navigationTargetsObtained: [{ fFunction: named("") }] } }, "its popover runs onBeforePopoverOpens, (anonymous)"],
      [{ press: [{ fFunction: named("") }] }, "its press runs (anonymous)"],
      [{ fieldInfo: false }, "an older smart link: its navigation is not held"],
      [{ href: "#Supplier-create?Supplier=1000109" }, "it goes to #Supplier-create"],
    ] as [SmartOpts, string][]) {
      installPage(feListReport(o).controls);
      const v = verdict("__link0-__clone1");
      expect([said, v.run, v.a.reason]).toEqual([said, false, expect.stringContaining(`(${said})`)]);
      removePage();
    }
  });
  test("an action that is no press of its id (a key, select, set, check, combo) is refused, and the reason says a press of its id is held", () => {
    // PR #353 review: select, set, check and combo were told "a key's navigation is not held", where no key was sent.
    installPage(feListReport().controls);
    const focused = factsOf("__link0-__clone1");
    const held = "(its navigation is held only on a press of its id)";
    const enter = normalizeAction({ do: "key", key: "Enter" });
    expect(assessAction(enter, undefined, { focused, language: "en-US" }).reason).toContain(held);
    for (const how of ["select", "set", "check", "combo"]) {
      const a = assessAction(normalizeAction({ do: how, id: "__link0-__clone1", value: "x" } as Action), focused, { language: "en-US" });
      expect([how, a.risk, a.reason]).toEqual([how, "commit", expect.stringContaining(held)]);
      expect(a.reason).not.toContain("key");
    }
    // The press it names runs; a smart link that runs says nothing more.
    expect(verdict("__link0-__clone1").a.reason).toBe(`smartlink "1000109 (ARP International Ltd)": ${SMART_LINK_RULE}`);
    expect(verdict("__link0-__clone1").run).toBe(true);
  });
});

describe("a link of a smart link's popover, with what SAP Fiori elements (V2) and a freestyle app listen with", () => {
  /** The popover of a smart link, its links made by UI5 (as in test/surfaces/fiori/quickview-links.test.ts). */
  function popoverPage(base: ReturnType<typeof smartPage>) {
    const responsive = new FakeControl({ type: "sap.m.ResponsivePopover", id: "popover", parent: base.info });
    const popover = new FakeControl({ type: "sap.m.Popover", id: "popover-popover", isA: ["sap.m.Popover"], parent: responsive, props: { title: "00001" } });
    popover._oOpenBy = base.smart;
    const panel = new FakeControl({ type: "sap.ui.comp.navpopover.Panel", id: "navpopover---PurchaseOrderItem", parent: popover });
    const box = new FakeControl({ type: "sap.m.VBox", id: "__vbox1", parent: panel });
    const link = (id: string, text: string, href: string) => {
      const l = new FakeControl({ type: "sap.m.Link", id, isA: ["sap.m.Link"], parent: box, props: { text, href, enabled: true } });
      reg(l, "press", { fFunction: named("bound ") });
      return l;
    };
    const monitor = link("__link52", "Monitor Purchase Order Items", "#PurchaseOrderItem-monitorPurDocItems?PurchaseOrder=4500000002");
    const change = link("__link53", "Change Purchase Order", "#PurchaseOrder-change?PurchaseOrder=4500000002");
    return [...base.controls, responsive, popover, panel, box, monitor, change];
  }
  test("Monitor Purchase Order Items runs: the template's beforeNavigationCallback is read by its name, once", () => {
    installPage(popoverPage(feListReport()));
    expect(factsOf("__link52")?.quickView).toEqual({ type: "sap.ui.comp.navpopover.Panel", handlers: ["fe:onBeforeSemanticObjectLinkNavigationCallback"] });
    const v = verdict("__link52");
    expect([(v.a as { rule?: string }).rule, v.run]).toEqual([QUICK_VIEW_RULE, true]);
  });
  test("a link to a change app stays refused, and a callback with no name keeps every link refused", () => {
    installPage(popoverPage(feListReport()));
    expect(verdict("__link53").run).toBe(false);
    removePage();
    installPage(popoverPage(feListReport({ controller: { bnc: named("") } })));
    expect(verdict("__link52").run).toBe(false);
  });
  test("a freestyle app's navigate handler named for its smart links runs (Manage Billing Documents, REP-03)", () => {
    installPage(popoverPage(smartPage({ controller: { navigate: [{ fFunction: named("onSmartLinkNavigate") }] } })));
    expect(factsOf("__link52")?.quickView?.handlers).toEqual(["onSmartLinkNavigate"]);
    expect(verdict("__link52").run).toBe(true);
    removePage();
    installPage(popoverPage(smartPage({ controller: { navigate: [{ fFunction: named("onSmartLinkNavigateAndPost") }] } })));
    expect(verdict("__link52").run).toBe(false);
  });
});

describe("the driver's hold on a smart link's navigation straight to its one app", () => {
  type Hold = (info: { href?: string }) => Promise<boolean>;
  test("held while its popover is closed: the callback answers false (UI5 opens the popover instead) and the address is kept", async () => {
    const page = feListReport();
    installPage(page.controls);
    expect(ui5HoldDirect({ id: "__link0-__clone1", on: true })).toEqual({ ok: true });
    const cb = (page.smart.getBeforeNavigationCallback as () => Hold)();
    expect(await cb({ href: "#Supplier-create?Supplier=1000109" })).toBe(false);
    expect(ui5HoldDirect({ id: "__link0-__clone1", on: false })).toEqual({ ok: true, held: ["#Supplier-create?Supplier=1000109"] });
  });
  test("once its popover is open, a link of it goes through the app's own callback, and the reader never sees the hold", () => {
    const page = feListReport();
    let open = false;
    (page as { popover?: unknown }).popover = undefined;
    page.info.getPopover = () => ({ isOpen: () => open });
    installPage(page.controls);
    ui5HoldDirect({ id: "__link0-__clone1", on: true });
    open = true;
    // The smart link's own callback is the controller's (copied by UI5): given back as it is.
    expect((page.smart.getBeforeNavigationCallback as () => Fn)()?.name).toBe("bound onBeforeSemanticObjectLinkNavigationCallback");
    open = false;
    expect(factsOf("__link0-__clone1")?.smartLink?.handlers).toEqual(FE_NAMES);
    expect(verdict("__link0-__clone1").run).toBe(true);
  });
  test("not held on what is not a smart link of UI5's class with a SmartLinkFieldInfo", () => {
    installPage(feListReport({ fieldInfo: false }).controls);
    expect(ui5HoldDirect({ id: "__link0-__clone1", on: true }).ok).toBe(false);
    removePage();
    installPage(feListReport({ type: "z.app.MySmartLink" }).controls);
    expect(ui5HoldDirect({ id: "__link0-__clone1", on: true }).ok).toBe(false);
    expect(ui5HoldDirect({ id: "nothing", on: true }).ok).toBe(false);
  });
});

describe("the driver: a press of a smart link with writes off holds its navigation straight to its one app", () => {
  const INFO: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "browser tab 1" };
  /**
   * A tab whose page is the fake page; the click presses the smart link as UI5 would when its popover holds one app:
   * it asks the smart link's beforeNavigationCallback, and navigates on true.
   */
  function driver(page: ReturnType<typeof smartPage>, target = "#Supplier-create?Supplier=1000109") {
    const went: string[] = [];
    const ran: string[] = [];
    const inPage = <T>(fn: () => T): T => {
      installPage(page.controls);
      try {
        return fn();
      } finally {
        removePage();
      }
    };
    const frame = {
      isDetached: () => false,
      url: () => "https://fiori.test/sap/bc/ui2/flp?sap-client=100#Supplier-managePaymentBlocksV2",
      evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
        ran.push(fn.name || "inline");
        if (fn.name === "ui5Idle") return "idle";
        if (fn.name === "ui5Logon") return false;
        if (fn.name === "ui5Info") return { ui5: true, launchpad: true, title: "Manage Payment Blocks", intent: "Supplier-managePaymentBlocksV2", system: "S4D", client: "100", user: "T", sources: {} };
        if (fn.name === "ui5Control" && (arg as { op?: string }).op === "click") return { status: "TARGET", note: "sap.ui.comp.navpopover.SmartLink __link0-__clone1" };
        return inPage(() => fn(arg));
      },
      waitForLoadState: async () => {},
      locator: () => ({
        first: () => ({
          click: async () => {
            const cb = inPage(() => (page.smart.getBeforeNavigationCallback as () => ((i: { href: string }) => Promise<boolean>) | undefined)());
            if (!cb || (await cb({ href: target }))) went.push(target);
          },
          evaluate: async () => false,
        }),
      }),
    };
    const tab = {
      frames: () => [frame],
      mainFrame: () => frame,
      url: () => frame.url(),
      title: async () => "Manage Payment Blocks",
      keyboard: { press: async () => {} },
      waitForTimeout: async () => {},
      waitForLoadState: async () => {},
    };
    const d = new FioriDriver({ id: "T1", title: "Manage Payment Blocks", url: tab.url(), page: tab } as unknown as ChromeTab, INFO, 1, { recordReplay: false, idleTimeoutMs: 500 });
    return { d, went, ran };
  }
  const PRESS = normalizeAction({ do: "press", id: "__link0-__clone1" });
  test("the press runs, the navigation to a create app is held (the popover opens instead), and the answer says so", async () => {
    const { d, went } = driver(feListReport());
    const a = await d.assess(PRESS, { writes: "off" });
    expect([a.risk, decide(off, PRESS, a).run]).toEqual(["navigate", true]);
    const said = await d.act(PRESS);
    expect(went).toEqual([]);
    expect(said).toContain("it would have gone straight to #Supplier-create, its one app: its popover shows it instead");
  });
  test("a double click: judged as the press, the navigation held, the link clicked once (SAP-219)", async () => {
    const DBL = normalizeAction({ do: "dblclick", id: "__link0-__clone1" });
    const { d, went } = driver(feListReport());
    const a = await d.assess(DBL, { writes: "off" });
    expect([a.risk, decide(off, DBL, a).run]).toEqual(["navigate", true]);
    const said = await d.act(DBL);
    expect(went).toEqual([]);
    expect(said).toContain("it would have gone straight to #Supplier-create, its one app: its popover shows it instead");
  });
  test("a double click whose verdict counts on the hold is not clicked when the hold cannot take it", async () => {
    const DBL = normalizeAction({ do: "dblclick", id: "__link0-__clone1" });
    const page = feListReport();
    const { d, went } = driver(page);
    expect((await d.assess(DBL, { writes: "off" })).risk).toBe("navigate");
    page.smart.getFieldInfo = () => null;
    await expect(d.act(DBL)).rejects.toThrow('The smart link "__link0-__clone1" was not pressed');
    expect(went).toEqual([]);
  });
  test("with writes on nothing is held: the user allowed it", async () => {
    const { d, went } = driver(feListReport());
    await d.assess(PRESS, { writes: "on" });
    await d.act(PRESS);
    expect(went).toEqual(["#Supplier-create?Supplier=1000109"]);
  });
  test("a smart link the hold cannot take is not pressed when its verdict counts on the hold", async () => {
    const page = feListReport();
    const { d, went } = driver(page);
    expect((await d.assess(PRESS, { writes: "off" })).risk).toBe("navigate");
    // Between the verdict and the press, the page lost its SmartLinkFieldInfo.
    page.smart.getFieldInfo = () => null;
    await expect(d.act(PRESS)).rejects.toThrow('The smart link "__link0-__clone1" was not pressed');
    expect(went).toEqual([]);
  });
});
