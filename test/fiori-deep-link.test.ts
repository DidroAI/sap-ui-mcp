/**
 * Open an object by its key, and an app by its title or business object (Fiori round 2, "deep-links"):
 * - open's key: one id, "A=1,B=2" or {"A":"1"}; never with an address that has its own route;
 * - the object page's route, keys and types are read from the running app (router, manifest, OData metadata);
 *   the object is read first (exists, has no draft) and opened in display mode; else the list is filtered;
 * - an address that opens edit mode (preferredMode=edit or create, a draft's key) is a write, refused with writes
 *   off, and the act judges the address it built again;
 * - a title or a business object resolves to the one intent the user's launchpad names, and the transaction lists
 *   judge that intent.
 * Synthetic launchpad, apps and services only.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction, openKey } from "../src/core/action.js";
import { asJudged, decide, policyFromEnv } from "../src/core/guard.js";
import { ActionError } from "../src/core/types.js";
import { ui5DeepLink, ui5FilterList, ui5ObjectShown } from "../src/fiori/deeplink.js";
import { ui5Apps } from "../src/fiori/driver.js";
import { callOf } from "../src/sdk/code.js";
import { assessAction, intentOf, opensEditMode } from "../src/fiori/risk.js";
import { openFiori } from "./contract/methods/fiori.js";
import { ORDER_EN } from "./contract/scenario.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
const g = globalThis as Record<string, unknown>;
const KEYS = ["window", "location", "sap"] as const;
let saved: Record<string, unknown> | undefined;
/** Installs a fake page: window, location and sap. */
function page(p: { hash: string; sap: unknown }): void {
  saved ??= Object.fromEntries(KEYS.map((k) => [k, g[k]]));
  g.sap = p.sap;
  g.location = { hash: p.hash };
  g.window = g;
}
afterEach(() => {
  if (!saved) return;
  for (const k of KEYS) {
    if (saved[k] === undefined) delete g[k];
    else g[k] = saved[k];
  }
  saved = undefined;
});

describe("open's key", () => {
  test("one id, Name=value pairs, or an object; values as strings", () => {
    expect(normalizeAction({ do: "open", app: "#Customer-manage", key: "USCU_S04" }).key).toBe("USCU_S04");
    expect(normalizeAction({ do: "open", app: "#PurchaseOrder-manage", key: 4500000001 }).key).toBe("4500000001");
    expect(normalizeAction({ do: "open", app: "#SupplierInvoice-display", key: "SupplierInvoice=5100000383, FiscalYear=2019" }).key).toEqual({ SupplierInvoice: "5100000383", FiscalYear: "2019" });
    expect(normalizeAction({ do: "open", app: "#Customer-manage", key: { Customer: "USCU_S04" } }).key).toEqual({ Customer: "USCU_S04" });
    // An id with "=" that is no list of names stays one id.
    expect(openKey("A=B=C")).toBe("A=B=C");
  });
  test("refused: an address with its own route, bad names, empty or long values, line breaks, arrays", () => {
    const bad = (app: string, key: unknown) => () => normalizeAction({ do: "open", app, key });
    expect(bad("#Customer-manage&/C_Customer('1')", "1")).toThrow('not with an address that has its own "&/" route');
    for (const key of [{ "1x": "a" }, { __proto__: "a" }, { constructor: "a" }, {}, { A: "" }, { A: "x".repeat(121) }, "   ", ["a"], { A: { b: 1 } }, { A: null }])
      expect(bad("#Customer-manage", key)).toThrow(ActionError);
    expect(() => openKey("a\u0007b")).toThrow(ActionError);
  });
  test("the SDK line that repeats it", () => {
    expect(callOf(normalizeAction({ do: "open", app: "#Customer-manage", key: "USCU_S04" }))).toBe('sap.open("#Customer-manage", {"key":"USCU_S04"})');
    expect(callOf(normalizeAction({ do: "open", app: "#X-y", key: "A=1,B=2" }))).toBe('sap.open("#X-y", {"key":{"A":"1","B":"2"}})');
  });
});

describe("edit mode is a write", () => {
  test("preferredMode=edit or create, mode=edit, a draft's key: commit, with its own refusal under SAP_WRITE=off", () => {
    for (const app of [
      "#Customer-manage?preferredMode=edit",
      "#Customer-manage?x=1&preferredMode=create",
      "#Customer-manage?preferredMode%3Dedit",
      "#Customer-manage?preferredMode%253Dedit",
      "#Customer-manage?mode=edit",
      "#Customer-manage&/C_BusinessPartnerCustomer(BusinessPartner='1',DraftUUID=guid'00000000-0000-0000-0000-000000000000',IsActiveEntity=false)",
      "#PurchaseOrder-manage&/C_PurchaseOrderTP(PurchaseOrder='',DraftUUID=guid'0a1b2c3d-0000-0000-0000-000000000001',IsActiveEntity=true)",
    ]) {
      const a = normalizeAction({ do: "open", app });
      const r = assessAction(a, undefined);
      expect([app, r.risk]).toEqual([app, "commit"]);
      const v = decide(off, a, r, false, "fiori");
      expect(v.run).toBe(false);
      expect("refused" in v && v.refused).toContain("Open the app in display mode");
      expect(decide(policyFromEnv({ SAP_WRITE: "on" }), a, r, false, "fiori").run).toBe(true);
    }
  });
  test("display mode, a saved object's key, and a key: navigation", () => {
    for (const app of ["#Customer-manage?preferredMode=display", "#Customer-manage&/C_BusinessPartnerCustomer(BusinessPartner='USCU_S04',DraftUUID=guid'00000000-0000-0000-0000-000000000000',IsActiveEntity=true)", "#SalesOrder-manageV2&/SalesOrderManage('5636')"]) {
      expect(intentOf(app)).toBe(app);
      expect(opensEditMode(app)).toBeUndefined();
      expect(assessAction(normalizeAction({ do: "open", app }), undefined).risk).toBe("navigate");
    }
    const keyed = normalizeAction({ do: "open", app: "#Customer-manage", key: "USCU_S04" });
    expect(assessAction(keyed, undefined)).toEqual({ risk: "navigate", reason: "open #Customer-manage with key USCU_S04" });
    expect(decide(off, keyed, assessAction(keyed, undefined), false, "fiori").run).toBe(true);
  });
  test("quotes are allowed in an inner route; URLs and scripts are still no intent", () => {
    for (const bad of ["javascript:alert('1')", "#A-b?x=//evil.example", "#A-b&/C('<x>')", '#A-b&/C("1")']) expect(intentOf(bad)).toBeUndefined();
  });
});

describe("a title or a business object resolves to the user's launchpad's intent", () => {
  const launchpad = (apps: unknown[]) => page({ hash: "#Shell-home", sap: { ushell: { Container: { getServiceAsync: async () => ({ getApps: async () => apps }) } } } });
  const apps = [
    { title: "Manage Customer Master", target: { semanticObject: "Customer", action: "manage" } },
    { title: "Customer", target: { semanticObject: "Customer", action: "displayFactSheet" } },
    { title: "Manage Customer Line Items", target: { semanticObject: "Customer", action: "manageLineItems" } },
    { title: "Manage Sales Orders", target: { semanticObject: "SalesOrder", action: "manage" } },
    { title: "Manage Sales Orders", target: { semanticObject: "SalesOrder", action: "manageV2" } },
    { title: "Create Sales Orders", target: { semanticObject: "SalesOrder", action: "create" } },
    { title: "Change Material", target: { semanticObject: "Shell", action: "startGUI" }, targetURL: "#Shell-startGUI?sap-ui2-tcode=MM02" },
    { title: "Stock", target: { semanticObject: "Material", action: "displayStock" } },
    { title: "Stock", target: { semanticObject: "Material", action: "displayStockOverview" } },
  ];
  test("a business object: its only app, or its only manage app; a title: its one app", async () => {
    launchpad(apps);
    expect((await ui5Apps({ title: "Customer" })).pick).toBe("#Customer-manage");
    expect((await ui5Apps({ title: "sales order" })).pick).toBe("#SalesOrder-manage");
    expect((await ui5Apps({ title: "Manage Customer Master" })).pick).toBe("#Customer-manage");
    expect((await ui5Apps({ title: "manage customer line items" })).pick).toBe("#Customer-manageLineItems");
  });
  test("two apps of one title, or a Shell tile: nothing picked, the apps named", async () => {
    launchpad(apps);
    const stock = await ui5Apps({ title: "Stock" });
    expect(stock.pick).toBeUndefined();
    expect(stock.apps.map((x) => x.intent)).toContain("#Material-displayStockOverview");
    expect((await ui5Apps({ title: "Change Material" })).pick).toBeUndefined();
    expect((await ui5Apps({ title: "Material" })).pick).toBeUndefined();
  });
  test("the lists judge the intent a title stands for, and the act opens that one", () => {
    const a = normalizeAction({ do: "open", app: "Customer" });
    const judged = { ...assessAction({ ...a, app: "#Customer-manage" }, undefined), app: "#Customer-manage" };
    expect(asJudged(a, judged).app).toBe("#Customer-manage");
    const v = decide(policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "CUSTOMER-MANAGE" }), a, judged, false, "fiori");
    expect(v).toEqual({ run: false, refused: "transaction CUSTOMER-MANAGE is blocked (SAP_BLOCK_TCODES)" });
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_TCODES: "SALESORDER-MANAGE" }), a, judged, false, "fiori").run).toBe(false);
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_TCODES: "CUSTOMER-MANAGE" }), a, judged, false, "fiori").run).toBe(true);
  });
  test("the driver: a business object is assessed as its intent; nothing opens before the guard", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const ran: string[] = [];
    const run = o.world.run.bind(o.world);
    o.world.run = (fn: (...a: unknown[]) => unknown, arg: unknown) => {
      ran.push(fn.name);
      if (fn.name === "ui5Apps") return { apps: [{ title: "Manage Customer Master", intent: "#Customer-manage" }], pick: "#Customer-manage" };
      return run(fn, arg);
    };
    const a = normalizeAction({ do: "open", app: "Customer", key: "USCU_S04" });
    expect(await o.driver.assess(a)).toEqual({ risk: "navigate", reason: "open #Customer-manage with key USCU_S04", app: "#Customer-manage" });
    expect(ran).not.toContain("ui5Open");
  });
});

/** A Fiori elements V2 app, as the launchpad runs it: router, manifest, V2 metadata and reads. */
function v2App(o: { rows?: Record<string, Record<string, unknown>>; reads?: string[]; intent?: string } = {}) {
  const reads = o.reads ?? [];
  const type = {
    key: { propertyRef: [{ name: "BusinessPartner" }, { name: "DraftUUID" }, { name: "IsActiveEntity" }] },
    property: [
      { name: "BusinessPartner", type: "Edm.String" },
      { name: "DraftUUID", type: "Edm.Guid" },
      { name: "IsActiveEntity", type: "Edm.Boolean" },
      { name: "HasDraftEntity", type: "Edm.Boolean" },
      { name: "Customer", type: "Edm.String" },
    ],
  };
  const rows = o.rows ?? { USCU_S04: { BusinessPartner: "USCU_S04", Customer: "C-4", HasDraftEntity: false } };
  const model = {
    getMetaModel: () => ({ loaded: async () => {}, getODataEntitySet: (n: string) => (n === "C_BusinessPartnerCustomer" ? { entityType: "T" } : undefined), getODataEntityType: () => type }),
    read: (path: string, p: { urlParameters: Record<string, string>; success: (d: unknown) => void; error: (e: unknown) => void }) => {
      reads.push(`${path} ${JSON.stringify(p.urlParameters)}`);
      const one = /BusinessPartner='((?:[^']|'')*)'/.exec(path);
      if (one) {
        const r = rows[decodeURIComponent(one[1] ?? "").replace(/''/g, "'")];
        return r ? p.success(r) : p.error({ statusCode: "404" });
      }
      const f = /Customer eq '([^']*)'/.exec(p.urlParameters.$filter ?? "");
      p.success({ results: Object.values(rows).filter((r) => r.Customer === f?.[1]) });
    },
  };
  const comp = {
    getManifest: () => ({ "sap.ui.generic.app": { pages: [{ entitySet: "C_BusinessPartnerCustomer", pages: [] }] } }),
    getRouter: () => ({
      _oRoutes: {
        root: { getPattern: () => "" },
        C_BusinessPartnerCustomer: { getPattern: () => "C_BusinessPartnerCustomer({keys1})" },
        C_BusinessPartnerCustomerquery: { getPattern: () => "C_BusinessPartnerCustomer({keys1}){?query}" },
        "C_BusinessPartnerCustomer/to_Bank": { getPattern: () => "C_BusinessPartnerCustomer({keys1})/to_Bank({keys2})" },
      },
    }),
    getModel: () => model,
  };
  const intent = o.intent ?? "Customer-manage";
  page({
    hash: `#${intent}&/?sap-iapp-state=X`,
    sap: { ushell: { Container: { getServiceAsync: async () => ({ getCurrentApplication: () => ({ componentInstance: comp, getIntent: async () => ({ semanticObject: intent.split("-")[0], action: intent.split("-")[1] }) }) }) } } },
  });
  return reads;
}

/** A Fiori elements V4 app: routes and targets in the manifest, V4 metadata and bindings. */
function v4App(found: Record<string, unknown> | undefined) {
  const binds: string[] = [];
  const type = { $kind: "EntityType", $Key: ["SalesOrder"], SalesOrder: { $kind: "Property", $Type: "Edm.String" }, PurchaseOrderByCustomer: { $kind: "Property", $Type: "Edm.String" } };
  const model = {
    getMetaModel: () => ({ requestObject: async (p: string) => (p === "/SalesOrderManage/" ? type : undefined) }),
    bindContext: (path: string, _c: unknown, params: unknown) => {
      binds.push(`${path} ${JSON.stringify(params)}`);
      return { requestObject: async () => (found ? found : Promise.reject({ status: 404 })), destroy: () => {} };
    },
    bindList: (path: string, _c: unknown, _s: unknown, _f: unknown, params: unknown) => {
      binds.push(`list ${path} ${JSON.stringify(params)}`);
      return { requestContexts: async () => (found ? [{ getObject: () => found }] : []), destroy: () => {} };
    },
  };
  const comp = {
    getManifest: () => ({
      "sap.ui5": {
        routing: {
          routes: [
            { pattern: ":?query:", name: "SalesOrderManageList", target: "SalesOrderManageList" },
            { pattern: "SalesOrderManage({key}):?query:", name: "SalesOrderManageObjectPage", target: "SalesOrderManageObjectPage" },
            { pattern: "SalesOrderManage({key})/_Item({key2}):?query:", name: "SalesOrderItemObjectPage", target: "SalesOrderItemObjectPage" },
          ],
          targets: {
            SalesOrderManageList: { name: "sap.fe.templates.ListReport", options: { settings: { entitySet: "SalesOrderManage" } } },
            SalesOrderManageObjectPage: { name: "sap.fe.templates.ObjectPage", options: { settings: { contextPath: "/SalesOrderManage" } } },
          },
        },
      },
    }),
    getRouter: () => ({}),
    getModel: () => model,
  };
  page({ hash: "#SalesOrder-manageV2", sap: { ushell: { Container: { getServiceAsync: async () => ({ getCurrentApplication: () => ({ componentInstance: comp }) }) } } } });
  return binds;
}

describe("ui5DeepLink reads the route from the running app", () => {
  test("V2: the object page's route, in display mode, after one read of the object's keys", async () => {
    const reads = v2App();
    expect(await ui5DeepLink({ intent: "#Customer-manage", key: "USCU_S04" })).toEqual({
      route: "C_BusinessPartnerCustomer(BusinessPartner='USCU_S04',DraftUUID=guid'00000000-0000-0000-0000-000000000000',IsActiveEntity=true)",
      set: "C_BusinessPartnerCustomer",
      keys: "BusinessPartner=USCU_S04",
    });
    expect(reads).toEqual([`/C_BusinessPartnerCustomer(BusinessPartner='USCU_S04',DraftUUID=guid'00000000-0000-0000-0000-000000000000',IsActiveEntity=true) {"$select":"BusinessPartner,DraftUUID,IsActiveEntity,HasDraftEntity"}`]);
  });
  test("V2: a property that is no key finds the one object that has it", async () => {
    const reads = v2App();
    const r = await ui5DeepLink({ intent: "#Customer-manage", key: { customer: "C-4" } });
    expect(r).toMatchObject({ keys: "BusinessPartner=USCU_S04" });
    expect(reads[0]).toBe(`/C_BusinessPartnerCustomer {"$filter":"Customer eq 'C-4' and IsActiveEntity eq true","$select":"BusinessPartner","$top":"2"}`);
  });
  test("V2: a quote and a slash in a key are escaped, never a route of their own", async () => {
    v2App({ rows: { "O'B/1": { BusinessPartner: "O'B/1", HasDraftEntity: false } } });
    const r = await ui5DeepLink({ intent: "#Customer-manage", key: "O'B/1" });
    expect(r).toMatchObject({ route: "C_BusinessPartnerCustomer(BusinessPartner='O''B%2F1',DraftUUID=guid'00000000-0000-0000-0000-000000000000',IsActiveEntity=true)" });
  });
  test("V2: not found, a draft, an unknown property, a draft key: no route; the values for the list's filter", async () => {
    v2App();
    expect(await ui5DeepLink({ intent: "#Customer-manage", key: "NOPE" })).toEqual({ why: "there is no C_BusinessPartnerCustomer BusinessPartner=NOPE", values: { BusinessPartner: "NOPE" } });
    v2App({ rows: { D1: { BusinessPartner: "D1", HasDraftEntity: true } } });
    expect(await ui5DeepLink({ intent: "#Customer-manage", key: "D1" })).toEqual({ why: "C_BusinessPartnerCustomer BusinessPartner=D1 has a draft: its page would open the draft, in edit mode", values: { BusinessPartner: "D1" } });
    v2App();
    expect(await ui5DeepLink({ intent: "#Customer-manage", key: { Kunde: "1" } })).toMatchObject({ why: "C_BusinessPartnerCustomer has no property Kunde (its keys: BusinessPartner)" });
    expect(await ui5DeepLink({ intent: "#Customer-manage", key: { IsActiveEntity: "false", BusinessPartner: "1" } })).toMatchObject({ why: "IsActiveEntity is not given: the object opens as saved, never as a draft" });
    expect(await ui5DeepLink({ intent: "#Customer-manage", key: { Customer: "none" } })).toEqual({ why: "no C_BusinessPartnerCustomer has Customer=none", values: { Customer: "none" } });
  });
  test("another app still on screen: wait", async () => {
    v2App({ intent: "Supplier-manage" });
    expect(await ui5DeepLink({ intent: "#Customer-manage", key: "1" })).toEqual({ wait: true });
  });
  test("V4: the route of the manifest, its entity set from the target; one key alone", async () => {
    const binds = v4App({ SalesOrder: "5636" });
    expect(await ui5DeepLink({ intent: "#SalesOrder-manageV2", key: "5636" })).toEqual({ route: "SalesOrderManage('5636')", set: "SalesOrderManage", keys: "SalesOrder=5636" });
    expect(binds).toEqual([`/SalesOrderManage('5636') {"$select":"SalesOrder"}`]);
    const more = v4App({ SalesOrder: "5636" });
    expect(await ui5DeepLink({ intent: "#SalesOrder-manageV2", key: { PurchaseOrderByCustomer: "PO-1" } })).toMatchObject({ route: "SalesOrderManage('5636')" });
    expect(more[0]).toBe(`list /SalesOrderManage {"$filter":"PurchaseOrderByCustomer eq 'PO-1'","$select":"SalesOrder"}`);
    v4App(undefined);
    expect(await ui5DeepLink({ intent: "#SalesOrder-manageV2", key: "1" })).toEqual({ why: "there is no SalesOrderManage SalesOrder=1", values: { SalesOrder: "1" } });
  });
});

describe("ui5FilterList filters the list on screen", () => {
  const el = (w: number) => ({ offsetWidth: w, offsetHeight: w });
  const registry = (all: Record<string, unknown>) => page({ hash: "#X-y", sap: { ui: { require: (n: unknown) => (n === "sap/ui/core/Element" ? { registry: { all: () => all } } : undefined) } } });
  test("V2: the visible SmartFilterBar's filter, then its search; a hidden app's bar is not touched", async () => {
    const did: string[] = [];
    const sfb = (name: string, w: number) => ({
      isA: (t: string) => t === "sap.ui.comp.smartfilterbar.SmartFilterBar",
      getDomRef: () => el(w),
      isInitialised: () => true,
      getAllFilterItems: () => [{ getName: () => "BusinessPartner" }],
      determineControlByName: () => ({ isA: (t: string) => t === "sap.m.MultiInput", setValue: () => {} }),
      setFilterData: (d: unknown) => did.push(`${name} set ${JSON.stringify(d)}`),
      search: () => did.push(`${name} search`),
    });
    registry({ hidden: sfb("hidden", 0), shown: sfb("shown", 800) });
    expect(await ui5FilterList({ values: { BusinessPartner: "NOPE" } })).toEqual({ done: "the list is filtered by BusinessPartner = NOPE" });
    expect(did).toEqual(['shown set {"BusinessPartner":{"items":[],"ranges":[{"exclude":false,"operation":"EQ","value1":"NOPE","value2":null,"keyField":"BusinessPartner"}],"value":null}}', "shown search"]);
  });
  test("no filter bar on screen: wait", async () => {
    registry({});
    expect(await ui5FilterList({ values: { A: "1" } })).toEqual({ wait: true });
  });
  test("the object page has its object once its binding context has data", () => {
    let data: unknown;
    registry({ op: { isA: (t: string) => t === "sap.uxap.ObjectPageLayout", getDomRef: () => el(800), getBindingContext: () => ({ getPath: () => "/SalesOrderManage('5636')", getObject: () => data }) } });
    expect(ui5ObjectShown("SalesOrderManage")).toBe(false);
    data = { SalesOrder: "5636" };
    expect(ui5ObjectShown("SalesOrderManage")).toBe(true);
    expect(ui5ObjectShown("C_Other")).toBe(false);
  });
});

describe("the driver opens the object, and judges the address it built", () => {
  const driver = async (link: unknown) => {
    const o = await openFiori(ORDER_EN, "display");
    const opened: string[] = [];
    const run = o.world.run.bind(o.world);
    o.world.run = (fn: (...a: unknown[]) => unknown, arg: unknown) => {
      if (fn.name === "ui5Open") {
        opened.push(String(arg));
        return "OK";
      }
      if (fn.name === "ui5DeepLink") return link;
      if (fn.name === "ui5ObjectShown") return true;
      if (fn.name === "ui5FilterList") return { done: `the list is filtered by ${JSON.stringify((arg as { values: unknown }).values)}` };
      return run(fn, arg);
    };
    return { o, opened };
  };
  test("a route: the intent, then its object page in display mode", async () => {
    const { o, opened } = await driver({ route: "C_X(Id='1',IsActiveEntity=true)", set: "C_X", keys: "Id=1" });
    const said = await o.driver.act(normalizeAction({ do: "open", app: "#X-manage", key: "1" }));
    expect(said).toStartWith("open #X-manage, C_X Id=1 (display); ");
    expect(opened).toEqual(["#X-manage", "#X-manage&/C_X(Id='1',IsActiveEntity=true)"]);
  });
  test("a route that would open a draft or edit mode is not opened: the list is filtered instead", async () => {
    for (const route of ["C_X(Id='1',IsActiveEntity=false)", "C_X(Id='1')?preferredMode=edit", "C_X(Id='1',DraftUUID=guid'11111111-0000-0000-0000-000000000000')"]) {
      const { o, opened } = await driver({ route, set: "C_X", keys: "Id=1" });
      const said = await o.driver.act(normalizeAction({ do: "open", app: "#X-manage", key: "1" }));
      expect(opened).toEqual(["#X-manage"]);
      expect(said).toContain("no page for key 1 (its address was not opened (open #X-manage&/");
    }
  });
  test("no route: the list, filtered by the key", async () => {
    const { o, opened } = await driver({ why: "there is no C_X Id=2", values: { Id: "2" } });
    expect(await o.driver.act(normalizeAction({ do: "open", app: "#X-manage", key: "2" }))).toStartWith('open #X-manage; no page for key 2 (there is no C_X Id=2): the list is filtered by {"Id":"2"}; ');
    expect(opened).toEqual(["#X-manage"]);
  });
});
