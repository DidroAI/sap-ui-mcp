/**
 * SAP-121 (bench 0.7.2, O2C-08 and REP-03): with writes off, the links of a quick view or of a smart link's popover of
 * navigation targets ("Manage Journal Entries", a fact sheet) were refused as buttons not known to be safe. UI5 makes
 * them from the target's address and presses them with its own handler: they are judged by the app they open, as
 * open judges it. Synthetic controls (test/helpers/fiori-fixtures.ts); no SAP data.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import { normalizeAction } from "../../../src/guard/action.js";
import { decide, policyFromEnv } from "../../../src/guard/guard.js";
import type { SessionInfo } from "../../../src/core/types.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { assessAction } from "../../../src/surfaces/fiori/risk.js";
import { FakeControl, installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { ui5Control } from "../../../src/surfaces/fiori/page/control.js";

afterEach(removePage);
const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });

const ANALYZER = "#AccountingDocument-analyzeGLLineItem?AccountingDocument=1400000003";
const CHANGE = "#BillingDocument-changeBillingDocument?BillingDocument=90000001";

/**
 * A smart link in a table cell opened its popover (sap.ui.comp.navpopover.Panel in a Popover of the smart link), as
 * live on S/4HANA 2025 (2026-12-14): its title link to the fact sheet has UI5's handler "press", the links of its
 * targets a bound handler with no name. `listens`: what the page listens to on the smart link when a link of its
 * popover is pressed. `openBy` "dom": the popover was opened by a DOM element with no id, not the smart link.
 * `controller`: the smart table's semantic object controller (four levels above the smart link). `callback`: the
 * smart link's beforeNavigationCallback. `extra`: a link the app put in the panel's extraContent or additionalContent.
 */
function popoverPage(listens: string[] = [], o: { openBy?: "dom"; controller?: FakeControl; callback?: boolean; extra?: { aggregation: string; handler: string } } = {}) {
  const smartTable = new FakeControl({ type: "sap.ui.comp.smarttable.SmartTable", id: "app--table", methods: { getSemanticObjectController: () => o.controller ?? null } });
  const inner = new FakeControl({ type: "sap.m.Table", id: "app--table-inner", parent: smartTable });
  const row = new FakeControl({ type: "sap.m.ColumnListItem", id: "app--row-0", parent: inner });
  const cell = new FakeControl({ type: "sap.m.HBox", id: "app--cell-0", parent: row });
  const smart = new FakeControl({
    type: "sap.ui.comp.navpopover.SmartLink",
    id: "app--LinkAccountingDocument-__clone24",
    isA: ["sap.m.Link"],
    parent: cell,
    props: { text: "9400000001" },
    handlers: { press: ["(anonymous)"], navigate: listens },
    methods: { getBeforeNavigationCallback: () => (o.callback ? () => true : undefined) },
  });
  const info = new FakeControl({ type: "sap.ui.comp.navpopover.SmartLinkFieldInfo", id: "__link4-nsl", parent: smart });
  const responsive = new FakeControl({ type: "sap.m.ResponsivePopover", id: "popover", parent: info });
  const popover = new FakeControl({ type: "sap.m.Popover", id: "popover-popover", isA: ["sap.m.Popover"], parent: responsive, props: { title: "9400000001" } });
  popover._oOpenBy = o.openBy === "dom" ? { tagName: "A" } : smart;
  const panel = new FakeControl({ type: "sap.ui.comp.navpopover.Panel", id: "app--navpopover---AccountingDocument", parent: popover });
  const box = new FakeControl({ type: "sap.m.VBox", id: "__vbox3", parent: panel });
  const link = (id: string, text: string, href: string, handler: string, parent = box, aggregation?: string) =>
    new FakeControl({ type: "sap.m.Link", id, isA: ["sap.m.Link"], parent, ...(aggregation ? { aggregation } : {}), props: { text, href, enabled: true }, handlers: { press: [handler] } });
  const title = link("__link26", "9400000001", "#AccountingDocument-displayFactSheet?AccountingDocument=9400000001", "press");
  const analyzer = link("__link51", "Journal Entry Analyzer", ANALYZER, "(anonymous)");
  const change = link("__link52", "Change Billing Documents", CHANGE, "(anonymous)");
  // A link of the app's own view, outside any quick view, with the same handler.
  const plain = new FakeControl({ type: "sap.m.Link", id: "app--other", isA: ["sap.m.Link"], props: { text: "Journal Entry Analyzer", href: ANALYZER, enabled: true }, handlers: { press: ["(anonymous)"] } });
  const controls = [smartTable, inner, row, cell, smart, info, responsive, popover, panel, box, title, analyzer, change, plain];
  if (o.controller) controls.push(o.controller);
  if (o.extra) {
    // The app's content in the panel: a form with a link of the app's, as navigationTargetsObtained's show(...) puts it.
    const form = new FakeControl({ type: "sap.ui.layout.form.SimpleForm", id: "app--extra", parent: panel, aggregation: o.extra.aggregation });
    controls.push(form, link("app--extraLink", "Journal Entry Analyzer", ANALYZER, o.extra.handler, form));
  }
  return controls;
}

const verdict = (id: string, policy = off) => {
  const facts = ui5Control({ handle: id, op: "facts" }).facts;
  const action = normalizeAction({ do: "press", id });
  return { facts, run: decide(policy, action, assessAction(action, facts, { language: "en-US" })).run };
};

describe("the reader: a link of a quick view or a smart link's popover", () => {
  test("names its container and what the page listens to there", () => {
    installPage(popoverPage(["onNavigateTargets"]));
    expect(verdict("__link51").facts?.quickView).toEqual({ type: "sap.ui.comp.navpopover.Panel", handlers: ["onNavigateTargets"] });
    expect(verdict("app--other").facts?.quickView).toBeUndefined();
  });
  test("a link to a display app runs with writes off; one to a change app and the app's own link do not", () => {
    installPage(popoverPage());
    expect(verdict("__link51").run).toBe(true);
    expect(verdict("__link26").run).toBe(true);
    expect(verdict("__link52").run).toBe(false);
    expect(verdict("app--other").run).toBe(false);
    expect(verdict("__link52", on).run).toBe(true);
  });
  test("a page that listens with a handler not known to only move keeps the link refused", () => {
    for (const listens of [["onPostClearing"], ["(anonymous)"], ["onNavigate", "onAssign"]]) {
      installPage(popoverPage(listens));
      expect([listens, verdict("__link51").run]).toEqual([listens, false]);
      removePage();
    }
  });
  test("in a sap.m.QuickView too, built as UI5 builds it: its page in a NavContainer of a popover it does not aggregate", () => {
    const opener = new FakeControl({ type: "sap.m.Link", id: "app--customer", isA: ["sap.m.Link"], props: { text: "Acme Corp" }, handlers: { press: ["onCustomerPress"] } });
    const responsive = new FakeControl({ type: "sap.m.ResponsivePopover", id: "qv-popover", props: {} });
    const popover = new FakeControl({ type: "sap.m.Popover", id: "qv-popover-popover", isA: ["sap.m.Popover"], parent: responsive });
    popover._oOpenBy = opener;
    const nav = new FakeControl({ type: "sap.m.NavContainer", id: "qv-nav", parent: popover });
    const page = new FakeControl({ type: "sap.m.QuickViewPage", id: "qvp", parent: nav });
    const name = new FakeControl({ type: "sap.m.Link", id: "__link9", isA: ["sap.m.Link"], parent: page, props: { text: "Acme Corp", href: "#Customer-displayFactSheet?Customer=1", enabled: true }, handlers: { press: ["(anonymous)"] } });
    installPage([opener, responsive, popover, nav, page, name]);
    expect(verdict("__link9").facts?.quickView).toEqual({ type: "sap.m.QuickViewPage" });
    expect(verdict("__link9").run).toBe(true);
  });
  test("the smart link's listeners are read through the popover's parents when the popover was opened by a DOM element", () => {
    installPage(popoverPage(["(anonymous)"], { openBy: "dom" }));
    expect(verdict("__link51").facts?.quickView?.handlers).toEqual(["(anonymous)"]);
    expect(verdict("__link51").run).toBe(false);
  });
  test("the navigate of a semantic object controller further up (a smart table's) keeps the link refused", () => {
    installPage(popoverPage([], { controller: new FakeControl({ type: "sap.ui.comp.navpopover.SemanticObjectController", id: "app--soc", handlers: { navigate: ["onBeforeNavigation"] } }) }));
    expect(verdict("__link51").facts?.quickView?.handlers).toEqual(["onBeforeNavigation"]);
    expect(verdict("__link51").run).toBe(false);
    removePage();
    installPage(popoverPage([], { controller: new FakeControl({ type: "sap.ui.comp.navpopover.SemanticObjectController", id: "app--soc", handlers: { navigate: ["onNavigateToTarget"] } }) }));
    expect(verdict("__link51").run).toBe(true);
  });
  test("a smart link's beforeNavigationCallback is app code with no name: the link is refused", () => {
    installPage(popoverPage([], { callback: true }));
    expect(verdict("__link51").facts?.quickView?.handlers).toEqual(["(anonymous)"]);
    expect(verdict("__link51").run).toBe(false);
  });
  test("a link the app put in the popover (extraContent, additionalContent) is the app's: judged as any link, refused", () => {
    for (const aggregation of ["extraContent", "additionalContent"])
      for (const handler of ["(anonymous)", "onAssign"]) {
        installPage(popoverPage([], { extra: { aggregation, handler } }));
        expect([aggregation, handler, verdict("app--extraLink").facts?.quickView]).toEqual([aggregation, handler, undefined]);
        expect([aggregation, handler, verdict("app--extraLink").run]).toEqual([aggregation, handler, false]);
        expect(verdict("app--extraLink", on).run).toBe(true);
        removePage();
      }
  });
  test("a link of sap.ui.mdc's panel is not taken as UI5's until it is seen live", () => {
    const panel = new FakeControl({ type: "sap.ui.mdc.link.Panel", id: "mdc-panel" });
    const l = new FakeControl({ type: "sap.m.Link", id: "__link7", isA: ["sap.m.Link"], parent: panel, props: { text: "Journal Entry Analyzer", href: ANALYZER, enabled: true }, handlers: { press: ["(anonymous)"] } });
    installPage([panel, l]);
    expect(verdict("__link7").facts?.quickView).toBeUndefined();
    expect(verdict("__link7").run).toBe(false);
  });
});

describe("the driver: the address the launchpad resolves the link's intent to", () => {
  const INFO: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "browser tab 1" };
  function driver(resolved: string | null, more: { ok?: boolean; noResolved?: boolean; controls?: FakeControl[] } = {}) {
    const controls = more.controls ?? popoverPage();
    const asked: unknown[] = [];
    const frame = {
      isDetached: () => false,
      url: () => "https://fiori.test/sap/bc/ui2/flp?sap-client=100#Customer-manageLineItems",
      evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
        if (fn.name === "ui5Idle") return "idle";
        if (fn.name === "ui5Logon") return false;
        if (fn.name === "ui5Info") return { ui5: true, launchpad: true, title: "Line Items", intent: "Customer-manageLineItems", system: "S4D", client: "100", user: "T", sources: {} };
        if (fn.name === "ui5Apps") {
          asked.push(arg);
          return { ...(more.ok === undefined ? { ok: true } : { ok: more.ok }), apps: [], ...(more.noResolved ? {} : { resolved }) };
        }
        installPage(controls);
        try {
          return fn(arg);
        } finally {
          removePage();
        }
      },
      waitForLoadState: async () => {},
    };
    const page = {
      frames: () => [frame],
      mainFrame: () => frame,
      url: () => frame.url(),
      title: async () => "Line Items",
      keyboard: { press: async () => {} },
      waitForTimeout: async () => {},
      waitForLoadState: async () => {},
    };
    return Object.assign(new FioriDriver({ id: "T1", title: "Line Items", url: page.url(), page } as unknown as ChromeTab, INFO, 1, { recordReplay: false, idleTimeoutMs: 500 }), { asked });
  }
  const PRESS = normalizeAction({ do: "press", id: "__link51" });
  test("a Fiori display app: the link runs with writes off; the launchpad is asked for the link's own intent", async () => {
    const d = driver("/sap/bc/ui5_ui5/sap/fin_gl_analyzer/index.html?AccountingDocument=1400000003");
    const a = await d.assess(PRESS);
    expect([a.risk, decide(off, PRESS, a).run]).toEqual(["navigate", true]);
    expect(d.asked).toEqual([{ hash: ANALYZER }]);
  });
  test("links not judged by the quick view rule are not looked up: the app's own link, a change app's link", async () => {
    for (const id of ["app--other", "__link52"]) {
      const d = driver(null);
      const a = await d.assess(normalizeAction({ do: "press", id }));
      expect([id, a.risk, d.asked]).toEqual([id, "commit", []]);
    }
  });
  test("a link in a quick view judged by another rule (a handler that only moves) keeps its verdict without a lookup", async () => {
    const controls = popoverPage();
    const box = controls.find((c) => c.getId() === "__vbox3") as FakeControl;
    const nav = new FakeControl({ type: "sap.m.Link", id: "__link60", isA: ["sap.m.Link"], parent: box, props: { text: "4711", href: "#Customer-displayFactSheet?Customer=4711", enabled: true }, handlers: { press: ["onNavToDetail"] } });
    controls.push(nav);
    const d = driver(null, { ok: false, noResolved: true, controls });
    const a = await d.assess(normalizeAction({ do: "press", id: "__link60" }));
    expect(a.risk).toBe("navigate");
    expect(d.asked).toEqual([]);
  });
  test("an intent the launchpad cannot open: refused, and the refusal says so", async () => {
    const a = await driver(null, { ok: false, noResolved: true }).assess(PRESS);
    expect([a.risk, decide(off, PRESS, a).run]).toEqual(["commit", false]);
    expect(a.refusal).toContain("the launchpad cannot open this link");
  });
  test("a target that starts with a function code or in edit mode, or a launchpad that does not say, keeps it refused", async () => {
    for (const resolved of ["/sap/bc/gui/sap/its/webgui?~transaction=*VF03%20DYNP_OKCODE=SICH", "/sap/bc/ui5_ui5/sap/app/index.html?preferredMode=edit", null] as const) {
      const a = await driver(resolved).assess(PRESS);
      expect([resolved, a.risk, decide(off, PRESS, a).run]).toEqual([resolved, "commit", false]);
      expect(a.refusal).toContain("Ask the user to press it");
    }
  });
});
