/**
 * Columns shown in one call, and the guard's verdicts on a table's and a smart chart's settings, on real SAPUI5
 * controls: a V2 smart table and a V2 smart chart (on a mock OData service) and a V4 table (sap.ui.mdc.Table on JSON
 * data), each in a component with flexibility on, so that UI5 saves as it does on a system. Every request to the
 * layered repository (/sap/bc/lrep) is kept: a verdict "navigate" must send none, and a table or chart judged to save
 * its settings at once posts them. test/surfaces/fiori/columns.test.ts holds the same cases on synthetic controls laid out as
 * these. The driver waits as the product does by default (surfaces/fiori/index.ts fioriSurface), and the first test prints how
 * long the call took.
 *
 * Development only: it loads SAPUI5 from a CDN (sap.ui.comp is not part of OpenUI5), so no CI job runs it. Run it
 * when the settings dialog's reading, the "columns" read or the settings rules change, on each line of SAPUI5 (each
 * builds the dialog its own way: a P13nDialog on 1.71 and 1.84, a plain dialog on 1.96 and 1.108, a p13n popup
 * from 1.110 on):
 *
 *   for v in 1.71.75 1.84.60 1.96.47 1.108.45 1.120.52 1.136.12 1.154.1; do
 *     SAP_TEST_CHROME=/path/to/chrome SAP_TEST_UI5_CDN=https://ui5.sap.com/$v bun test ./scripts/dev/fiori-columns-real-ui5.test.ts
 *   done
 *
 * 2026-12-23: passed on 1.71.71, 1.84.57 and 1.96.45 (smart table and smart chart: the V4 table as used here needs
 * 1.104), 1.108.43, 1.120.50, 1.136.9 and 1.154.1.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { ChromeTab } from "../../src/surfaces/browser/chrome.js";
import { normalizeAction } from "../../src/guard/action.js";
import { decide, policyFromEnv } from "../../src/guard/guard.js";
import { FioriDriver } from "../../src/surfaces/fiori/driver.js";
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

/** The same entity with `n` more properties ("Extra 01" …): a list of columns longer than its settings dialog shows at once. */
const longMetadata = (n: number) => METADATA.replace("</EntityType>", `${Array.from({ length: n }, (_x, i) => `<Property Name="Extra${String(i + 1).padStart(2, "0")}" Type="Edm.String" sap:label="Extra ${String(i + 1).padStart(2, "0")}"/>`).join("\n")}\n</EntityType>`);

/** An analytical entity for a smart chart: two dimensions more than the chart shows. */
const CHART_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:sap="http://www.sap.com/Protocols/SAPData">
<edmx:DataServices m:DataServiceVersion="2.0"><Schema Namespace="ZT" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">
<EntityType Name="Item" sap:semantics="aggregate"><Key><PropertyRef Name="ID"/></Key>
<Property Name="ID" Type="Edm.String" Nullable="false"/>
<Property Name="Customer" Type="Edm.String" sap:label="Customer" sap:aggregation-role="dimension"/>
<Property Name="CompanyCode" Type="Edm.String" sap:label="Company Code" sap:aggregation-role="dimension"/>
<Property Name="Region" Type="Edm.String" sap:label="Region" sap:aggregation-role="dimension"/>
<Property Name="Amount" Type="Edm.Decimal" Precision="13" Scale="2" sap:label="Amount" sap:aggregation-role="measure"/>
<Property Name="Quantity" Type="Edm.Decimal" Precision="13" Scale="2" sap:label="Quantity" sap:aggregation-role="measure"/>
</EntityType>
<EntityContainer Name="ZT_Entities" m:IsDefaultEntityContainer="true"><EntitySet Name="Items" EntityType="ZT.Item"/></EntityContainer>
<Annotations Target="ZT.Item" xmlns="http://docs.oasis-open.org/odata/ns/edm">
<Annotation Term="com.sap.vocabularies.UI.v1.Chart"><Record>
<PropertyValue Property="ChartType" EnumMember="com.sap.vocabularies.UI.v1.ChartType/Column"/>
<PropertyValue Property="Dimensions"><Collection><PropertyPath>Customer</PropertyPath></Collection></PropertyValue>
<PropertyValue Property="Measures"><Collection><PropertyPath>Amount</PropertyPath></Collection></PropertyValue>
</Record></Annotation></Annotations>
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

/**
 * A V2 smart chart: `vm` its variant management (a view the user saves), `key` its persistency key. Defined once the
 * core has started: the chart's modules then come from the libraries' bundles (the 1.108 CDN does not serve each alone).
 */
const chartPage = (o: { vm: boolean; key: boolean }) => `${head("sap.m,sap.ui.comp,sap.ui.fl")}
sap.ui.getCore().attachInit(() => sap.ui.define("test/app/Component", ["sap/ui/core/util/MockServer", "sap/ui/core/UIComponent", "sap/ui/model/odata/v2/ODataModel", "sap/ui/comp/smartchart/SmartChart"], (MockServer, UIComponent, ODataModel, SmartChart) => {
  const ms = new MockServer({ rootUri: "/odata/" });
  ms.simulate("/metadata.xml", { bGenerateMissingMockData: true });
  ms.start();
  return UIComponent.extend("test.app.Component", {
    metadata: { manifest: ${manifest("test.app", "sap.ui.comp")} },
    createContent() {
      const sc = new SmartChart(this.createId("SC"), { entitySet: "Items", useVariantManagement: ${o.vm}, useChartPersonalisation: true, ${o.key ? 'persistencyKey: "pkc",' : ""} header: "Items", enableAutoBinding: true, height: "400px" });
      sc.setModel(new ODataModel("/odata/", { defaultCountMode: "Inline" }));
      return sc;
    },
  });
}));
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

  /** One page with one table or chart, the real driver on it, and what the page sent to the layered repository. */
  async function open(html: string, metadata = METADATA) {
    const chart = metadata === CHART_METADATA;
    let page: Page;
    ({ context, page } = await openTestPage({ viewport: { width: 1400, height: 900 } }));
    const sent: string[] = [];
    await page.route("https://ui5.test/**", (r) => {
      const req = r.request();
      const u = new URL(req.url());
      if (u.pathname === "/metadata.xml") return r.fulfill({ contentType: "application/xml", body: metadata });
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
    // The waits the product uses by default (surfaces/fiori/index.ts fioriSurface).
    const driver = new FioriDriver({ id: "T1", title: "App", url: page.url(), page } as unknown as ChromeTab, { id: "chrome:T1", surface: "fiori", where: "browser tab 1", client: "100" }, 1, { recordReplay: true, idleTimeoutMs: 30_000 });
    // The table has its rows (the chart its toolbar), and SAPUI5 1.71's own posts at start (its favourites) are over.
    await page.waitForFunction((sel) => document.querySelectorAll(sel).length > 0, chart ? ".sapUiCompSmartChart .sapMBtn" : ".sapMListTblRow, .sapUiTableRow", { timeout: 30_000 });
    await page.waitForTimeout(chart ? 5000 : 2500);
    sent.length = 0;
    const columns = async (id: string) => /columns: ([^(]*?)(?: \(|$)/.exec((await driver.look({ compact: true })).split("\n").find((l) => l.includes(`#${id} `) && l.includes("columns: ")) ?? "")?.[1]?.trim() ?? "";
    return { page, driver, sent, columns };
  }

  /** The call, judged with writes off as the server judges it; run when the guard lets it, or when `force` says writes on. */
  async function show(w: Awaited<ReturnType<typeof open>>, id: string, col: string, force = false) {
    const action = normalizeAction({ do: "select", id, col });
    const judged = await w.driver.assess(action, { writes: "off" });
    const runs = decide(off, action, judged, false, "fiori", "tab").run;
    const t0 = Date.now();
    const said = runs || (force && decide(on, action, judged).run) ? await w.driver.act({ ...action, id: judged.resolved ?? id }) : "";
    const ms = Date.now() - t0;
    await w.page.waitForTimeout(1500);
    return { judged, runs, said, ms };
  }

  /** One step as the server runs it with writes off: judged, and run when the guard lets it (`force`: as with writes on). */
  async function step(w: Awaited<ReturnType<typeof open>>, raw: Record<string, unknown>, force = false) {
    const action = normalizeAction(raw);
    const judged = await w.driver.assess(action, { writes: "off" });
    const runs = decide(off, action, judged, false, "fiori", "tab").run;
    if (runs || force) await w.driver.act({ ...action, id: judged.resolved ?? String(action.id) });
    return { judged, runs };
  }
  const version = (w: Awaited<ReturnType<typeof open>>) => w.page.evaluate(() => (window as unknown as { sap: { ui: { version: string } } }).sap.ui.version);
  /** The id of the control on the first line of the compact view that `pattern` matches (its first group). */
  const idOf = async (w: Awaited<ReturnType<typeof open>>, pattern: RegExp) => pattern.exec(await w.driver.look({ compact: true }))?.[1] ?? "";

  const SMART = "ui5table";
  test("V2 smart table with a view: one call shows the columns, nothing is sent, the view is marked changed", async () => {
    const w = await open(smartPage({ vm: true, key: true }));
    expect(await w.driver.look({ compact: true, id: SMART, cols: ["Journal Entry", "Net Due Date"], rows: { from: 0, to: 1 } })).toContain(`its settings may have them: {"do":"select","id":"${SMART}","col":"Net Due Date"} shows columns by title.`);
    const r = await show(w, SMART, "Net Due Date, days in arrears, Arrears");
    expect([r.judged.risk, r.runs]).toEqual(["navigate", true]);
    expect(r.said).toContain('columns "Net Due Date", "Days in Arrears": shown');
    console.log(`one call, two columns, SAPUI5 ${await version(w)}, the product's default waits: ${(r.ms / 1000).toFixed(1)} s`);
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
    console.log(`one call, one column, SAPUI5 ${await version(w)}, the product's default waits: ${(r.ms / 1000).toFixed(1)} s`);
    expect([r.judged.risk, r.runs]).toEqual(["navigate", true]);
    expect(await w.columns(SMART)).toContain("Net Due Date");
    expect(w.sent).toEqual([]);
  }, 180_000);

  test("V2 smart table with 69 columns: columns far down its settings are ticked, off screen as they are", async () => {
    const w = await open(smartPage({ vm: true, key: true }), longMetadata(60));
    const r = await show(w, SMART, "Extra 60, Net Due Date, extra 07");
    expect([r.judged.risk, r.runs]).toEqual(["navigate", true]);
    expect(r.said).toContain('columns "Extra 60", "Net Due Date", "Extra 07": shown');
    expect(r.said).not.toContain("not shown");
    expect(await w.driver.look({ compact: true, id: SMART, cols: ["Extra 60", "Net Due Date", "Extra 07"], rows: { from: 0, to: 1 } })).not.toContain("NOTE");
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
    expect([judgedOk.risk, judgedOk.reason]).toEqual(["commit", expect.stringContaining("saves these settings for the user on the server")]);
    expect(decide(off, pressOk, judgedOk, false, "fiori", "tab").run).toBe(false);
    const pressCancel = normalizeAction({ do: "press", id: cancel });
    expect(decide(off, pressCancel, await w.driver.assess(pressCancel, { writes: "off" })).run).toBe(true);
    await w.driver.act(pressCancel);
    expect(w.sent).toEqual([]);
    const ran = await show(w, SMART, "Net Due Date", true);
    expect(ran.said).toContain("saved for the user on the server");
    // SAPUI5 1.84 does not start the hidden variant management on this page ("'initialise' failed: accessing the
    // flexibility functionality", "No reference was provided"), so it saves nothing here: judged a write all the same.
    if (MINOR !== 84) expect(w.sent.length).toBeGreaterThan(0);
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
    // SAPUI5 1.96 and 1.108 draw a plain dialog around a control of a p13n class: its OK was refused before 0.9.0.
    expect([judgedOk.risk, judgedOk.reason]).toEqual(["navigate", expect.stringContaining("agrees to a filter, sort or layout dialog")]);
    const r = await show(w, SMART, "Net Due Date");
    expect(r.said).toContain('columns "Net Due Date": shown');
    expect(await w.columns(SMART)).toContain("Net Due Date");
    expect(await w.driver.look({ compact: true })).not.toContain("POPUP");
    expect(w.sent).toEqual([]);
  }, 180_000);

  test("settings the agent worked in: a row ticked by hand is confirmed with OK, not taken for a column shown", async () => {
    const w = await open(smartPage({ vm: true, key: true }));
    await w.driver.act(normalizeAction({ do: "press", id: "btnPersonalisation" }));
    const row = await idOf(w, /ColumnListItem #(\S+) .*row: \[ \] Net Due Date/);
    expect((await step(w, { do: "check", id: row, value: true })).runs).toBe(true);
    const r = await show(w, SMART, "Net Due Date");
    expect(r.said).toContain('columns "Net Due Date": ticked in its open settings already; OK pressed');
    expect(await w.columns(SMART)).toBe("Journal Entry | Customer | Company Code | Amount | Net Due Date");
    expect(await w.driver.look({ compact: true })).not.toContain("POPUP");
    expect(w.sent).toEqual([]);
  }, 180_000);

  test("settings the agent worked in: a search typed there hides rows, and a column it hides is not said to be missing", async () => {
    const w = await open(smartPage({ vm: true, key: true }));
    await w.driver.act(normalizeAction({ do: "press", id: "btnPersonalisation" }));
    const search = await idOf(w, /SearchField #(\S+)/);
    expect((await step(w, { do: "set", id: search, value: "due" })).runs).toBe(true);
    await w.page.waitForTimeout(1000);
    const r = await show(w, SMART, "Net Due Date, Days in Arrears");
    expect(r.said).toContain('columns "Net Due Date": shown');
    expect(r.said).toMatch(/not shown: "Days in Arrears" \(not among the 1 rows its settings listed: a search or "Show Selected" there hid 8 others; send those again\)/);
    // The settings are closed now: the same name again is found.
    expect((await show(w, SMART, "Days in Arrears")).said).toContain('columns "Days in Arrears": shown');
    expect(await w.columns(SMART)).toBe("Journal Entry | Customer | Company Code | Amount | Net Due Date | Days in Arrears");
    expect(w.sent).toEqual([]);
  }, 180_000);

  // A smart chart keeps its settings as a smart table does. Its Settings button is "btnPersonalisation" up to
  // SAPUI5 1.120 and "chart_settings" later; its dialog lists dimensions and measures (rows to tick up to 1.96, a
  // field to choose from 1.108 on).
  const openChartSettings = async (w: Awaited<ReturnType<typeof open>>) => {
    await w.driver.act(normalizeAction({ do: "press", id: await idOf(w, /#(\S*(?:btnPersonalisation|chart_settings))\s+"Settings"/) }));
    await w.page.waitForTimeout(1500);
    // One more dimension, as a person adds it.
    if (MINOR >= 108) expect((await step(w, { do: "combo", id: "Dimension", key: "Region" })).runs).toBe(true);
    else expect((await step(w, { do: "check", id: await idOf(w, /ColumnListItem #(\S+) .*row: \[ \] Region/), value: true })).runs).toBe(true);
    return idOf(w, /Button #(\S+) "OK"/);
  };

  test("V2 smart chart with a view: its settings' OK runs with writes off, and nothing is sent", async () => {
    const w = await open(chartPage({ vm: true, key: true }), CHART_METADATA);
    const ok = await step(w, { do: "press", id: await openChartSettings(w) });
    expect([ok.judged.risk, ok.judged.reason, ok.runs]).toEqual(["navigate", expect.stringContaining("agrees to a filter, sort or layout dialog"), true]);
    await w.page.waitForTimeout(2500);
    expect(await w.driver.look({ compact: true })).not.toContain("POPUP");
    expect(w.sent).toEqual([]);
  }, 180_000);

  test("V2 smart chart with a persistency key and no view: its settings' OK is a write, refused with writes off; pressed with writes on it saves at once", async () => {
    const w = await open(chartPage({ vm: false, key: true }), CHART_METADATA);
    const okId = await openChartSettings(w);
    const refused = await step(w, { do: "press", id: okId });
    expect([refused.judged.risk, refused.judged.reason, refused.runs]).toEqual(["commit", expect.stringContaining("saves these settings for the user on the server"), false]);
    await w.page.waitForTimeout(1500);
    expect(await w.driver.look({ compact: true })).toContain("POPUP");
    expect(w.sent).toEqual([]);
    await step(w, { do: "press", id: okId }, true);
    await w.page.waitForTimeout(2500);
    // As for the smart table: SAPUI5 1.84 does not start the hidden variant management on this page.
    if (MINOR !== 84) expect(w.sent.length).toBeGreaterThan(0);
    expect(w.sent.every((s) => s.startsWith("POST /sap/bc/lrep/"))).toBe(true);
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
