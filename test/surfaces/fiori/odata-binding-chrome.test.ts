/**
 * SAP-245 in Chromium: where a Fiori control's value comes from (FioriDriver.odataBinding, surfaces/fiori/binding.ts), on a
 * synthetic page with a stand-in for UI5's control registry: a V2 SmartField and its inner field, a V4 field whose
 * inner control is bound to its own model, and the bindings that name no object of an OData model. A read only: the
 * page is not changed and nothing is sent. Synthetic service and data.
 *
 *   SAP_TEST_CHROME=/path/to/chrome bun test test/surfaces/fiori/odata-binding-chrome.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../../../src/surfaces/browser/chrome.js";
import { FioriDriver } from "../../../src/surfaces/fiori/driver.js";
import { openTestPage } from "../../helpers/shared-chrome.js";

const PAGE = `<!doctype html><title>Order</title><body>
<div id="app--Note" data-sap-ui="app--Note"><input id="app--Note-input" data-sap-ui="app--Note-input"></div>
<div id="app--Qty" data-sap-ui="app--Qty"><input id="app--Qty-inner" data-sap-ui="app--Qty-inner"></div>
<span id="app--Amount" data-sap-ui="app--Amount">100.00 EUR</span>
<div id="app--Sup" data-sap-ui="app--Sup"><input id="app--Sup-inner" data-sap-ui="app--Sup-inner"></div>
<span id="app--Far" data-sap-ui="app--Far">x</span>
<span id="app--Name" data-sap-ui="app--Name">x</span>
<span id="app--Json" data-sap-ui="app--Json">x</span>
<span id="app--Abs" data-sap-ui="app--Abs">x</span>
<script>
  window.changed = 0;
  const all = {};
  const model = (o) => ({ isA: (t) => (o.classes ?? []).includes(t), ...o });
  const v2 = model({ classes: ["sap.ui.model.odata.v2.ODataModel"], sServiceUrl: "/sap/opu/odata/sap/ZORDERS_SRV" });
  const v4 = model({ classes: ["sap.ui.model.odata.v4.ODataModel"], getServiceUrl: () => "/sap/opu/odata4/sap/zui_order/srvd/sap/zui_order/0001/?sap-client=100" });
  const far = model({ classes: ["sap.ui.model.odata.v2.ODataModel"], sServiceUrl: "https://other.example.com/sap/opu/odata/sap/ZORDERS_SRV" });
  const json = model({ classes: ["sap.ui.model.json.JSONModel"] });
  const ctx = (path, m) => ({ getPath: () => path, getModel: () => m });
  const ctl = (id, o = {}) => (all[id] = {
    getId: () => id,
    getParent: () => (o.parent ? all[o.parent] : null),
    getBindingInfo: (p) => (o.bind ?? {})[p],
    getBindingContext: (name) => (name ? undefined : o.ctx),
    // A read only: nothing on the page changes.
    setValue: () => window.changed++,
  });
  const order = ctx("/Orders('4500001')", v2);
  ctl("app--Note", { bind: { value: { parts: [{ path: "Note" }] } }, ctx: order });
  ctl("app--Note-input", { parent: "app--Note", bind: { value: { parts: [{ path: "Note" }] } }, ctx: order });
  ctl("app--Qty", { bind: { value: { parts: [{ path: "Quantity" }] } }, ctx: ctx("/SalesOrder(SalesOrder='10',IsActiveEntity=true)", v4) });
  ctl("app--Qty-inner", { parent: "app--Qty", bind: { value: { parts: [{ path: "/conditions", model: "$field" }] } }, ctx: ctx("/SalesOrder(SalesOrder='10',IsActiveEntity=true)", v4) });
  ctl("app--Amount", { bind: { text: { parts: [{ path: "Amount" }, { path: "Currency" }] } }, ctx: order });
  ctl("app--Sup", { bind: { value: { parts: [{ path: "/Supplier/value", model: "fi1t3rM0d31" }] } } });
  ctl("app--Sup-inner", { parent: "app--Sup" });
  ctl("app--Far", { bind: { text: { parts: [{ path: "Note" }] } }, ctx: ctx("/Orders('4500001')", far) });
  ctl("app--Name", { bind: { text: { parts: [{ path: "to_Customer/Name" }] } }, ctx: order });
  ctl("app--Json", { bind: { text: { path: "Note" } }, ctx: ctx("/0", json) });
  ctl("app--Abs", { bind: { text: { parts: [{ path: "/Orders('4500001')/Note" }] } }, ctx: order });
  const Element = { registry: { all: () => all }, getElementById: (id) => all[id] };
  window.sap = { ui: { getCore: () => ({ byId: (id) => all[id], getConfiguration: () => ({ getLanguage: () => "en" }) }), require: (n) => (n === "sap/ui/core/Element" ? Element : undefined) } };
</script></body>`;

describe.skipIf(!process.env.SAP_TEST_CHROME)("Fiori: where a control's value comes from, for replay --verify (SAP-245)", () => {
  let context: BrowserContext;
  let page: Page;
  let driver: FioriDriver;
  beforeAll(async () => {
    ({ context, page } = await openTestPage());
    await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: PAGE }));
    await page.goto("https://flp.test/sap/bc/ui2/flp?sap-client=100#Order-manage&/Orders('4500001')");
    driver = new FioriDriver({ id: "T1", title: "Order", url: page.url(), page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 2000 });
  }, 60_000);
  afterAll(async () => {
    await context?.close();
  });

  test("a V2 field and its inner field: the service root, the object's path, the property", async () => {
    const want = { service: "/sap/opu/odata/sap/ZORDERS_SRV", path: "/Orders('4500001')", property: "Note" };
    expect(await driver.odataBinding("app--Note")).toEqual(want);
    expect(await driver.odataBinding("app--Note-input")).toEqual(want);
  });

  test("a V4 field whose inner control is bound to its own model: the field's binding, the service root without its query", async () => {
    expect(await driver.odataBinding("app--Qty-inner")).toEqual({ service: "/sap/opu/odata4/sap/zui_order/srvd/sap/zui_order/0001/", path: "/SalesOrder(SalesOrder='10',IsActiveEntity=true)", property: "Quantity" });
  });

  test("bindings that name no one property of an OData object say why, and change nothing on the page", async () => {
    const why = async (id: string) => ((await driver.odataBinding(id)) as { why?: string }).why;
    expect(await why("app--Amount")).toBe("shown from several properties");
    expect(await why("app--Sup-inner")).toBe("bound to no OData model");
    expect(await why("app--Json")).toBe("bound to no OData model");
    expect(await why("app--Far")).toBe("its OData service is at another origin than the page");
    expect(await why("app--Name")).toBe("bound through a navigation (to_Customer/Name)");
    expect(await why("app--Abs")).toBe("bound to no object");
    expect(await why("app--Gone")).toBe("not on the page");
    expect(await page.evaluate(() => (window as unknown as { changed: number }).changed)).toBe(0);
  });
});
