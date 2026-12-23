/**
 * Columns shown in one call, and the guard's verdicts on a table's settings, on real SAPUI5 controls: a V2 smart
 * table (on a mock OData service) and a V4 table (sap.ui.mdc.Table on JSON data), each in a component with
 * flexibility on, so that UI5 saves as it does on a system. Every request to the layered repository (/sap/bc/lrep)
 * is kept: a verdict "navigate" must send none, and a table judged to save its settings at once posts them.
 * test/fiori/columns.test.ts holds the same cases on synthetic controls laid out as these.
 *
 * Development only: it loads SAPUI5 from a CDN (sap.ui.comp is not part of OpenUI5), so no CI job runs it. Run it
 * when the settings dialog's reading, the "columns" read or the settings rules change, on each line of SAPUI5:
 *
 *   for v in 1.71.75 1.108.45 1.120.54 1.136.14 1.154.1; do
 *     SAP_TEST_CHROME=/path/to/chrome SAP_TEST_UI5_CDN=https://ui5.sap.com/$v bun test ./scripts/dev/fiori-columns-real-ui5.test.ts
 *   done
 *
 * 2026-12-23: passed on 1.71.71 (smart table only: it has no V4 table), 1.108.43, 1.120.52, 1.136.12 and 1.154.1.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../../src/browser/chrome.js";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { FioriDriver } from "../../src/fiori/driver.js";
import { openTestPage, rejected } from "../../test/helpers/shared-chrome.js";

const CDN = process.env.SAP_TEST_UI5_CDN ?? "";
/** The minor version of the CDN's SAPUI5 ("…/1.120.54" is 120); 0 when the address names none. */
const MINOR = Number(/\/1\.(\d+)\./.exec(`${CDN}/`)?.[1] ?? 0);

const METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:sap="http://www.sap.com/Protocols/SAPData">
<edmx:DataServices m:DataServiceVersion="2.0"><Schema Namespace="ZT" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
<EntityType Name="Item"><Key><PropertyRef Name="Doc"/></Key>
<Property Name="Doc" Type="Edm.String" Nullable="false" sap:label="Journal Entry"/>
<Property Name="Customer" Type="Edm.String" sap:label="Customer"/>
<Property Name="CompanyCode" Type="Edm.String" sap:label="Company Code"/>
<Property Name="Amount" Type="Edm.Decimal" Precision="13" Scale="2" sap:label="Amount"/>
<Property Name="NetDueDate" Type="Edm.String" sap:label="Net Due Date"/>
<Property Name="DaysInArrears" Type="Edm.Int32" sap:label="Days in Arrears"/>
<Property Name="Disc1Arrears" Type="Edm.Int32" sap:label="Disc. 1 Arrears"/>
<Property Name="PaymentBlock" Type="Edm.String" sap:label="Item Payment Block"/>
<Property Name="Assignment" Type="Edm.String" sap:label="Assignment"/>
</EntityType>
<EntityContainer Name="ZT_Entities" m:IsDefaultEntityContainer="true"><EntitySet Name="Items" EntityType="ZT.Item"/></EntityContainer>
</Schema></edmx:DataServices></edmx:Edmx>`;

const head = (libs: string) => `<!doctype html><title>Items (test)</title>
<script id="sap-ui-bootstrap" src="${CDN}/resources/sap-ui-core.js" data-sap-ui-libs="${libs}" data-sap-ui-async="true" data-sap-ui-compatVersion="edge"
 data-sap-ui-flexibilityServices='[{"connector":"LrepConnector","url":"/sap/bc/lrep","layers":["ALL"]}]'></script>
<body class="sapUiBody"><div id="content"></div><script>`;
const start = (name: string) => `sap.ui.getCore().attachInit(() => sap.ui.require(["sap/ui/core/Component", "sap/ui/core/ComponentContainer"], (Component, ComponentContainer) => {
  Component.create({ name: "${name}", id: "comp" }).then((c) => { new ComponentContainer({ component: c, height: "100%" }).placeAt("content"); window.ready = true; });
}));
</script></body>`;
const manifest = (id: string, lib: string) => `{ "sap.app": { id: "${id}", type: "application", applicationVersion: { version: "1.0.0" } }, "sap.ui5": { flexEnabled: true, dependencies: { libs: { "sap.m": {}, "${lib}": {}, "sap.ui.fl": {} } } } }`;

/** A V2 smart table: `vm` its variant management (a view the user saves), `key` its persistency key. */
const smartPage = (o: { vm: boolean; key: boolean; type?: string }) => `${head("sap.m,sap.ui.comp,sap.ui.fl")}
sap.ui.define("test/app/Component", ["sap/ui/core/util/MockServer", "sap/ui/core/UIComponent", "sap/ui/model/odata/v2/ODataModel", "sap/ui/comp/smarttable/SmartTable"], (MockServer, UIComponent, ODataModel, SmartTable) => {
  const ms = new MockServer({ rootUri: "/odata/" });
  ms.simulate("/metadata.xml", { bGenerateMissingMockData: true });
  ms.start();
  return UIComponent.extend("test.app.Component", {
    metadata: { manifest: ${manifest("test.app", "sap.ui.comp")} },
    createContent() {
      const st = new SmartTable(this.createId("ST"), { entitySet: "Items", tableType: "${o.type ?? "ResponsiveTable"}", useVariantManagement: ${o.vm}, useTablePersonalisation: true, ${o.key ? 'persistencyKey: "pk1",' : ""} header: "Items", showRowCount: true, enableAutoBinding: true, initiallyVisibleFields: "Doc,Customer,CompanyCode,Amount", requestAtLeastFields: "Doc" });
      st.setModel(new ODataModel("/odata/", { defaultCountMode: "Inline" }));
      return st;
    },
  });
});
${start("test.app")}`;

/** A V4 table: `mode` "vm" (a control variant management), a persistence provider's mode ("Auto", "Global", "Transient") or "none". */
const mdcPage = (o: { mode: string; grid?: boolean }) => `${head("sap.m,sap.ui.mdc,sap.ui.fl")}
const PROPS = [["SalesOrder", "Sales Order"], ["SoldToParty", "Sold-to Party"], ["NetAmount", "Net Value"], ["Status", "Overall Status"], ["PaymentTerms", "Payment Terms"], ["DeliveryBlock", "Delivery Block"], ["BillingBlock", "Billing Block"]];
const MINOR = Number(sap.ui.version.split(".")[1]);
const KEYPROP = MINOR >= 115 ? "propertyKey" : "dataProperty";
sap.ui.define("test/app/JSONTableDelegate", ["sap/ui/mdc/TableDelegate", "sap/ui/mdc/table/Column", "sap/m/Text"], (TableDelegate, Column, Text) => {
  const D = Object.assign({}, TableDelegate);
  D.fetchProperties = () => Promise.resolve(PROPS.map(([k, label]) => ({ ...(MINOR >= 121 ? { key: k } : { name: k }), path: k, label, dataType: "sap.ui.model.type.String", sortable: true, filterable: false, groupable: false })));
  D.updateBindingInfo = function (oTable, oBindingInfo) { TableDelegate.updateBindingInfo.apply(this, arguments); oBindingInfo.path = "/items"; };
  // The table and the property's name came in the other order before SAPUI5 1.11x.
  D.addItem = function (a, b) { const [oTable, name] = typeof a === "string" ? [b, a] : [a, b]; return Promise.resolve(new Column(oTable.getId() + "--col-" + name, { [KEYPROP]: name, header: PROPS.find((x) => x[0] === name)[1], template: new Text({ text: "{" + name + "}" }) })); };
  D.removeItem = function (oTable, oColumn) { oColumn.destroy(); return Promise.resolve(true); };
  return D;
});
sap.ui.define("test/mdc/Component", ["sap/ui/core/UIComponent", "sap/ui/model/json/JSONModel", "sap/ui/mdc/Table", "sap/ui/mdc/table/Column", "sap/ui/mdc/table/ResponsiveTableType", "sap/ui/mdc/table/GridTableType", "sap/m/Text", "sap/m/VBox", "sap/ui/fl/variants/VariantManagement", "sap/m/p13n/PersistenceProvider", "test/app/JSONTableDelegate"], (UIComponent, JSONModel, Table, Column, RType, GType, Text, VBox, VM, PP) => {
  const mode = "${o.mode}";
  return UIComponent.extend("test.mdc.Component", {
    metadata: { manifest: ${manifest("test.mdc", "sap.ui.mdc")} },
    createContent() {
      const id = this.createId("fe::table::SalesOrder::LineItem");
      const col = (k) => new Column(id + "--col-" + k, { [KEYPROP]: k, header: PROPS.find((x) => x[0] === k)[1], template: new Text({ text: "{" + k + "}" }) });
      const t = new Table(id, { header: "Orders", p13nMode: ["Column", "Sort"], delegate: { name: "test/app/JSONTableDelegate", payload: {} }, type: ${o.grid ? "new GType()" : "new RType()"}, columns: ["SalesOrder", "SoldToParty", "NetAmount"].map(col), autoBindOnInit: true });
      const box = new VBox(this.createId("box"), { items: [t] });
      if (mode === "vm") t.setVariant(new VM(this.createId("fe::table::SalesOrder::LineItem::VM"), { for: [id] }));
      else if (mode !== "none") box.addDependent(new PP(this.createId("pp"), { for: [id], mode }));
      const items = []; for (let i = 1; i <= 30; i++) items.push(Object.fromEntries(PROPS.map(([k]) => [k, k + " " + i])));
      box.setModel(new JSONModel({ items }));
      return box;
    },
  });
});
${start("test.mdc")}`;

const off = policyFromEnv({ SAP_WRITE: "off" });
const on = policyFromEnv({ SAP_WRITE: "on" });

describe.skipIf(!process.env.SAP_TEST_CHROME || !CDN)("Fiori: a table's columns and settings on real SAPUI5", () => {
  let context: BrowserContext | undefined;
  afterEach(async () => {
    await context?.close();
    context = undefined;
  });

  /** One page with one table, the real driver on it, and what the page sent to the layered repository. */
  async function open(html: string) {
    let page: Page;
    ({ context, page } = await openTestPage({ viewport: { width: 1400, height: 900 } }));
    const sent: string[] = [];
    await page.route("https://ui5.test/**", (r) => {
      const req = r.request();
      const u = new URL(req.url());
      if (u.pathname === "/metadata.xml") return r.fulfill({ contentType: "application/xml", body: METADATA });
      if (u.pathname.startsWith("/sap/bc/lrep")) {
        if (req.method() === "HEAD") return r.fulfill({ status: 200, headers: { "x-csrf-token": "t" }, body: "" });
        if (req.method() !== "GET") sent.push(`${req.method()} ${u.pathname}`);
        if (/\/flex\/settings/.test(u.pathname)) return r.fulfill({ contentType: "application/json", body: JSON.stringify({ isKeyUser: false, isAtoAvailable: false, isAtoEnabled: false, isProductiveSystem: true, isVariantSharingEnabled: false, isVariantPersonalizationEnabled: true, logonUser: "TESTER" }) });
        if (/\/flex\/data/.test(u.pathname)) return r.fulfill({ contentType: "application/json", body: JSON.stringify({ changes: [], variants: [], variantChanges: [], variantDependentControlChanges: [], variantManagementChanges: [], comp: { variants: [], changes: [], defaultVariants: [], standardVariants: [] }, ui2personalization: {}, cacheKey: "k1" }) });
        return r.fulfill({ contentType: "application/json", body: req.method() === "GET" ? "{}" : (req.postData() ?? "{}") });
      }
      if (u.pathname === "/") return r.fulfill({ contentType: "text/html", body: html });
      return r.fulfill({ status: 404, body: "" });
    });
    await page.goto("https://ui5.test/#Items-manage");
    await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready, undefined, { timeout: 90_000 });
    const driver = new FioriDriver({ id: "T1", title: "App", url: page.url(), page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: false, idleTimeoutMs: 8000 });
    // The table has its rows, and SAPUI5 1.71's own posts at start (its favourites) are over.
    await page.waitForFunction(() => document.querySelectorAll(".sapMListTblRow, .sapUiTableRow").length > 0, undefined, { timeout: 30_000 });
    await page.waitForTimeout(2500);
    sent.length = 0;
    const columns = async (id: string) => /columns: ([^(]*?)(?: \(|$)/.exec((await driver.look({ compact: true })).split("\n").find((l) => l.includes(`#${id} `) && l.includes("columns: ")) ?? "")?.[1]?.trim() ?? "";
    return { page, driver, sent, columns };
  }

  /** The call, judged with writes off as the server judges it; run when the guard lets it, or when `force` says writes on. */
  async function show(w: Awaited<ReturnType<typeof open>>, id: string, col: string, force = false) {
    const action = normalizeAction({ do: "select", id, col });
    const judged = await w.driver.assess(action, { writes: "off" });
    const runs = decide(off, action, judged, false, "fiori", "tab").run;
    const said = runs || (force && decide(on, action, judged).run) ? await w.driver.act({ ...action, id: judged.resolved ?? id }) : "";
    await w.page.waitForTimeout(1500);
    return { judged, runs, said };
  }

  const SMART = "ui5table";
  test("V2 smart table with a view: one call shows the columns, nothing is sent, the view is marked changed", async () => {
    const w = await open(smartPage({ vm: true, key: true }));
    expect(await w.driver.look({ compact: true, id: SMART, cols: ["Journal Entry", "Net Due Date"], rows: { from: 0, to: 1 } })).toContain(`its settings may have them: {"do":"select","id":"${SMART}","col":"Net Due Date"} shows columns by title.`);
    const r = await show(w, SMART, "Net Due Date, days in arrears, Arrears");
    expect([r.judged.risk, r.runs]).toEqual(["navigate", true]);
    expect(r.said).toContain('columns "Net Due Date", "Days in Arrears": shown');
    expect(r.said).toContain('not shown: "Arrears" (its settings have Days in Arrears | Disc. 1 Arrears)');
    expect(await w.columns(SMART)).toBe("Journal Entry | Customer | Company Code | Amount | Net Due Date | Days in Arrears");
    expect(await w.driver.look({ compact: true })).toMatch(/Modified view Standard|#\S*modified "\*"/i);
    expect(w.sent).toEqual([]);
    // No name fits: the settings are closed again, and the error names the close ones.
    expect(await rejected(w.driver.act(normalizeAction({ do: "select", id: SMART, col: "Arrears, Dunning Level" })))).toThrow('No column "Arrears" (its settings have Days in Arrears | Disc. 1 Arrears), "Dunning Level" (its settings have no column of those words)');
    expect(await w.driver.look({ compact: true })).not.toContain("POPUP");
    expect(w.sent).toEqual([]);
  }, 180_000);

  test("V2 smart table, a grid table: the same call", async () => {
    const w = await open(smartPage({ vm: true, key: true, type: "Table" }));
    const r = await show(w, SMART, "Net Due Date");
    expect([r.judged.risk, r.runs]).toEqual(["navigate", true]);
    expect(await w.columns(SMART)).toContain("Net Due Date");
    expect(w.sent).toEqual([]);
  }, 180_000);

  test("V2 smart table with a persistency key and no view: a write, refused with writes off; with writes on it saves at once", async () => {
    const w = await open(smartPage({ vm: false, key: true }));
    expect(await w.driver.look({ compact: true, id: SMART, cols: ["Net Due Date"], rows: { from: 0, to: 1 } })).toContain("(a write: this table saves its settings for the user on the server)");
    const refused = await show(w, SMART, "Net Due Date");
    expect([refused.judged.risk, refused.runs, refused.said]).toEqual(["commit", false, ""]);
    expect(w.sent).toEqual([]);
    // Its OK pressed by hand is the same write; Cancel is not.
    await w.driver.act(normalizeAction({ do: "press", id: "btnPersonalisation" }));
    const dlg = await w.driver.look({ compact: true });
    const ok = /Button #(\S+) "OK"/.exec(dlg)?.[1] ?? "";
    const cancel = /Button #(\S+) "Cancel"/.exec(dlg)?.[1] ?? "";
    const pressOk = normalizeAction({ do: "press", id: ok });
    const judgedOk = await w.driver.assess(pressOk, { writes: "off" });
    expect([judgedOk.risk, judgedOk.reason]).toEqual(["commit", expect.stringContaining("saves the table's settings for the user on the server")]);
    expect(decide(off, pressOk, judgedOk, false, "fiori", "tab").run).toBe(false);
    const pressCancel = normalizeAction({ do: "press", id: cancel });
    expect(decide(off, pressCancel, await w.driver.assess(pressCancel, { writes: "off" })).run).toBe(true);
    await w.driver.act(pressCancel);
    expect(w.sent).toEqual([]);
    const ran = await show(w, SMART, "Net Due Date", true);
    expect(ran.said).toContain("saved for the user on the server");
    expect(w.sent.length).toBeGreaterThan(0);
    expect(w.sent.every((s) => s.startsWith("POST /sap/bc/lrep/"))).toBe(true);
  }, 180_000);

  test("V2 smart table with no key and no view: kept on the page, nothing sent", async () => {
    const w = await open(smartPage({ vm: false, key: false }));
    const r = await show(w, SMART, "Net Due Date");
    expect([r.judged.risk, r.judged.reason]).toEqual(["navigate", expect.stringContaining("kept on the page only")]);
    expect(await w.columns(SMART)).toContain("Net Due Date");
    expect(w.sent).toEqual([]);
  }, 180_000);

  test("the settings opened by hand first: the call goes on in them; their OK alone runs with writes off on a table with a view", async () => {
    const w = await open(smartPage({ vm: true, key: true }));
    await w.driver.act(normalizeAction({ do: "press", id: "btnPersonalisation" }));
    const ok = /Button #(\S+) "OK"/.exec(await w.driver.look({ compact: true }))?.[1] ?? "";
    const pressOk = normalizeAction({ do: "press", id: ok });
    const judgedOk = await w.driver.assess(pressOk, { writes: "off" });
    // SAPUI5 1.108 draws a plain dialog around its p13n container: its OK was refused before 0.9.0.
    expect([judgedOk.risk, judgedOk.reason]).toEqual(["navigate", expect.stringContaining("agrees to a filter, sort or layout dialog")]);
    const r = await show(w, SMART, "Net Due Date");
    expect(r.said).toContain('columns "Net Due Date": shown');
    expect(await w.columns(SMART)).toContain("Net Due Date");
    expect(await w.driver.look({ compact: true })).not.toContain("POPUP");
    expect(w.sent).toEqual([]);
  }, 180_000);

  // sap.ui.mdc and its persistence provider as used here need SAPUI5 1.104 or later.
  const MDC = "innerTable";
  for (const [mode, risk, posts] of [
    ["vm", "navigate", false],
    ["none", "navigate", false],
    ["Transient", "navigate", false],
    ["Auto", "commit", true],
    ["Global", "commit", true],
  ] as const) {
    test.skipIf(MINOR < 104)(`V4 table, ${mode}: judged ${risk}${posts ? ", and it saves at once when run" : ", nothing sent"}`, async () => {
      const w = await open(mdcPage({ mode }));
      const r = await show(w, MDC, "Payment Terms, delivery block", true);
      expect(r.judged.risk).toBe(risk);
      expect(r.runs).toBe(risk === "navigate");
      expect(r.said).toContain('columns "Payment Terms", "Delivery Block": shown');
      expect(await w.columns(MDC)).toContain("Payment Terms");
      // SAPUI5 1.108 does not know sap.m.p13n's provider as 1.120 does: judged a write, and nothing is sent there.
      if (!posts) expect(w.sent).toEqual([]);
      else if (MINOR >= 120) expect(w.sent).toEqual(["POST /sap/bc/lrep/changes/"]);
    }, 180_000);
  }

  test.skipIf(MINOR < 104)("V4 table, a grid table: the same call", async () => {
    const w = await open(mdcPage({ mode: "vm", grid: true }));
    const r = await show(w, MDC, "Payment Terms");
    expect([r.judged.risk, r.runs]).toEqual(["navigate", true]);
    expect(await w.columns(MDC)).toContain("Payment Terms");
    expect(w.sent).toEqual([]);
  }, 180_000);
});
