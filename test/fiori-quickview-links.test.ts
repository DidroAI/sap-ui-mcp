/**
 * SAP-121 (bench 0.7.2, O2C-08 and REP-03): with writes off, the links of a quick view or of a smart link's popover of
 * navigation targets ("Manage Journal Entries", a fact sheet) were refused as buttons not known to be safe. UI5 makes
 * them from the target's address and presses them with its own handler: they are judged by the app they open, as
 * open judges it. Synthetic controls (test/fiori-fixtures.ts); no SAP data.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { ChromeTab } from "../src/browser/chrome.js";
import { normalizeAction } from "../src/core/action.js";
import { decide, policyFromEnv } from "../src/core/guard.js";
import type { SessionInfo } from "../src/core/types.js";
import { FioriDriver } from "../src/fiori/driver.js";
import { assessAction } from "../src/fiori/risk.js";
import { ui5Control } from "../src/fiori/ui5.js";
import { FakeControl, installPage, removePage } from "./fiori-fixtures.js";

afterEach(removePage);
const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });

const ANALYZER = "#AccountingDocument-analyzeGLLineItem?AccountingDocument=1400000003";
const CHANGE = "#BillingDocument-changeBillingDocument?BillingDocument=90000001";

/**
 * A smart link in a table cell opened its popover (sap.ui.comp.navpopover.Panel in a Popover of the smart link), as
 * live on S/4HANA 2025 (2026-12-14): its title link to the fact sheet has UI5's handler "press", the links of its
 * targets a bound handler with no name. `listens`: what the page listens to on the smart link when a link of its
 * popover is pressed.
 */
function popoverPage(listens: string[] = []) {
  const smart = new FakeControl({ type: "sap.ui.comp.navpopover.SmartLink", id: "app--LinkAccountingDocument-__clone24", isA: ["sap.m.Link"], props: { text: "9400000001" }, handlers: { press: ["(anonymous)"], navigate: listens } });
  const info = new FakeControl({ type: "sap.ui.comp.navpopover.SmartLinkFieldInfo", id: "__link4-nsl", parent: smart });
  const responsive = new FakeControl({ type: "sap.m.ResponsivePopover", id: "popover", parent: info });
  const popover = new FakeControl({ type: "sap.m.Popover", id: "popover-popover", isA: ["sap.m.Popover"], parent: responsive, props: { title: "9400000001" } });
  popover._oOpenBy = smart;
  const panel = new FakeControl({ type: "sap.ui.comp.navpopover.Panel", id: "app--navpopover---AccountingDocument", parent: popover });
  const box = new FakeControl({ type: "sap.m.VBox", id: "__vbox3", parent: panel });
  const link = (id: string, text: string, href: string, handler: string) => new FakeControl({ type: "sap.m.Link", id, isA: ["sap.m.Link"], parent: box, props: { text, href, enabled: true }, handlers: { press: [handler] } });
  const title = link("__link26", "9400000001", "#AccountingDocument-displayFactSheet?AccountingDocument=9400000001", "press");
  const analyzer = link("__link51", "Journal Entry Analyzer", ANALYZER, "(anonymous)");
  const change = link("__link52", "Change Billing Documents", CHANGE, "(anonymous)");
  // A link of the app's own view, outside any quick view, with the same handler.
  const plain = new FakeControl({ type: "sap.m.Link", id: "app--other", isA: ["sap.m.Link"], props: { text: "Journal Entry Analyzer", href: ANALYZER, enabled: true }, handlers: { press: ["(anonymous)"] } });
  return [smart, info, responsive, popover, panel, box, title, analyzer, change, plain];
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
  test("in a sap.m.QuickView too, whose page links have their own anonymous handler", () => {
    const qv = new FakeControl({ type: "sap.m.QuickView", id: "qv", props: {} });
    const page = new FakeControl({ type: "sap.m.QuickViewPage", id: "qvp", parent: qv });
    const name = new FakeControl({ type: "sap.m.Link", id: "__link9", isA: ["sap.m.Link"], parent: page, props: { text: "Acme Corp", href: "#Customer-displayFactSheet?Customer=1", enabled: true }, handlers: { press: ["(anonymous)"] } });
    installPage([qv, page, name]);
    expect(verdict("__link9").facts?.quickView).toEqual({ type: "sap.m.QuickViewPage" });
    expect(verdict("__link9").run).toBe(true);
  });
});

describe("the driver: the address the launchpad resolves the link's intent to", () => {
  const INFO: SessionInfo = { id: "chrome:T1", surface: "fiori", where: "browser tab 1" };
  function driver(resolved: string | null) {
    const controls = popoverPage();
    const frame = {
      isDetached: () => false,
      url: () => "https://fiori.test/sap/bc/ui2/flp?sap-client=100#Customer-manageLineItems",
      evaluate: async (fn: (...a: unknown[]) => unknown, arg?: unknown) => {
        if (fn.name === "ui5Idle") return "idle";
        if (fn.name === "ui5Logon") return false;
        if (fn.name === "ui5Info") return { ui5: true, launchpad: true, title: "Line Items", intent: "Customer-manageLineItems", system: "S4D", client: "100", user: "T", sources: {} };
        if (fn.name === "ui5Apps") return { ok: true, apps: [], resolved };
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
    return new FioriDriver({ id: "T1", title: "Line Items", url: page.url(), page } as unknown as ChromeTab, INFO, 1, { recordReplay: false, idleTimeoutMs: 500 });
  }
  const PRESS = normalizeAction({ do: "press", id: "__link51" });
  test("a Fiori display app: the link runs with writes off", async () => {
    const a = await driver("/sap/bc/ui5_ui5/sap/fin_gl_analyzer/index.html?AccountingDocument=1400000003").assess(PRESS);
    expect([a.risk, decide(off, PRESS, a).run]).toEqual(["navigate", true]);
  });
  test("a target that starts with a function code or in edit mode, or a launchpad that does not say, keeps it refused", async () => {
    for (const resolved of ["/sap/bc/gui/sap/its/webgui?~transaction=*VF03%20DYNP_OKCODE=SICH", "/sap/bc/ui5_ui5/sap/app/index.html?preferredMode=edit", null] as const) {
      const a = await driver(resolved).assess(PRESS);
      expect([resolved, a.risk, decide(off, PRESS, a).run]).toEqual([resolved, "commit", false]);
      expect(a.refusal).toContain("Ask the user to press it");
    }
  });
});
