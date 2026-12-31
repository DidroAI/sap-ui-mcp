/**
 * The PAGE line's address and an open of it (SAP-256, MD-08 Fiori r2 of the 0.9.0 final check). Haiku, writes on,
 * copied "#Customer-manage&/C_BusinessPartnerCustomer(BusinessPartner='17100013')/" from the PAGE line into open; the
 * address lacks the draft keys the app needs, so the app showed "The requested data was not found."; Haiku read that
 * as "17100013 has no such sales area" and saved payment terms on 17100012. Here:
 * - an address the PAGE line writes reopens that object (an object alone: its draft keys read again from the app's
 *   metadata, as open with "key" does), or it is marked "…" and an open of it is refused;
 * - an open of an object's address that lands on SAP's message page, or on another object, says so as an error (a
 *   batch stops there), with "nothing was changed".
 * Synthetic launchpad, app and pages, modelled on the transcript; no SAP data.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../../src/guard/action.js";
import { policyFromEnv } from "../../../src/guard/guard.js";
import { ActionError, ObjectNotShown } from "../../../src/core/types.js";
import { addressObject, ui5DeepLink, ui5Landed } from "../../../src/surfaces/fiori/deeplink.js";
import { assessAction } from "../../../src/surfaces/fiori/risk.js";
import { openFiori } from "../../contract/methods/fiori.js";
import { ORDER_EN } from "../../contract/scenario.js";
import { FakeControl, installPage, removePage } from "../../helpers/fiori-fixtures.js";
import { ui5Look } from "../../../src/surfaces/fiori/page/look.js";

const ZERO = "00000000-0000-0000-0000-000000000000";
const SET = "C_BusinessPartnerCustomer";
/** The object page's route of a saved customer, as the app writes it. */
const full = (bp: string) => `${SET}(BusinessPartner='${bp}',DraftUUID=guid'${ZERO}',IsActiveEntity=true)`;
/** The same address as the PAGE line wrote it in the transcript (draft keys left out). */
const short = (bp: string) => `#Customer-manage&/${SET}(BusinessPartner='${bp}')/`;
/** The route of the object's draft, as the app writes it. */
const draft = (bp: string) => `${SET}(BusinessPartner='${bp}',DraftUUID=guid'0a1b2c3d-0000-0000-0000-000000000001',IsActiveEntity=false)`;
const NOT_FOUND = "The requested data was not found.";

afterEach(() => removePage());

describe("the PAGE line offers no address that does not reopen its object", () => {
  const pageLine = (hash: string, compact = true) => {
    installPage([new FakeControl({ type: "sap.m.Text", id: "t1", props: { text: "x" } })], { title: "P", hash });
    return /^PAGE .*$/m.exec(ui5Look({ compact }))?.[0];
  };

  test("an object alone keeps its short address (open reads its draft keys again)", () => {
    expect(pageLine(`#Customer-manage&/${full("17100012")}/`)).toBe(`PAGE P (${short("17100012")})`);
  });

  test("an item of an object (two objects in the route): its left-out draft keys are marked, in the full view too", () => {
    const hash = `#X-manage&/A(K='1',DraftUUID=guid'${ZERO}',IsActiveEntity=true)/to_B(K='1',P='2',DraftUUID=guid'${ZERO}',IsActiveEntity=true)`;
    expect(pageLine(hash)).toBe("PAGE P (#X-manage&/A(K='1',…)/to_B(K='1',P='2',…))");
    expect(pageLine(hash, false)).toBe("PAGE P (#X-manage&/A(K='1',…)/to_B(K='1',P='2',…))");
    // A draft's item keeps its keys: nothing is left out but the guid's first groups (compact).
    expect(pageLine(`#X-manage&/A(K='1',IsActiveEntity=false)/to_B(K='1',IsActiveEntity=false)`)).toBe("PAGE P (#X-manage&/A(K='1',IsActiveEntity=false)/to_B(K='1',IsActiveEntity=false))");
  });

  test("an object with more after its route, or a key open cannot give again (a date): marked", () => {
    expect(pageLine(`#X-manage&/A(K='1',IsActiveEntity=true)?tab=2`)).toBe("PAGE P (#X-manage&/A(K='1',…)?tab=2)");
    expect(pageLine(`#X-manage&/A(D=datetime'2019-01-01T00%3A00%3A00',IsActiveEntity=true)`)).toBe("PAGE P (#X-manage&/A(D=datetime'2019-01-01T00%3A00%3A00',…))");
    expect(pageLine(`#X-manage&/A(D=2019-01-01,IsActiveEntity=true)`)).toBe("PAGE P (#X-manage&/A(D=2019-01-01,…))");
    expect(pageLine(`#X-manage&/A(IsActiveEntity=true)`)).toBe("PAGE P (#X-manage&/A(…))");
    // Each key a string with a comma, a number, a guid: open gives it again, nothing marked.
    expect(pageLine(`#X-manage&/A(K='a,b',N=5,G=guid'0a1b2c3d-0000-0000-0000-000000000001',IsActiveEntity=true)`)).toBe("PAGE P (#X-manage&/A(K='a,b',N=5,G=guid'0a1b2c3d-0000-0000-0000-000000000001'))");
    expect(addressObject("#X-manage&/A(K='a,b',N=5,G=guid'0a1b2c3d-0000-0000-0000-000000000001')")).toMatchObject({ alone: true, key: { K: "a,b", N: "5", G: "0a1b2c3d-0000-0000-0000-000000000001" } });
    expect(addressObject("#X-manage&/A(D=2019-01-01)")).toMatchObject({ alone: false });
  });

  test("an address cut at 120 characters ends with …", () => {
    const hash = `#X-manage&/A(K='${"z".repeat(150)}')`;
    const line = pageLine(hash) ?? "";
    const address = /\((#.*)\)$/.exec(line)?.[1] ?? "";
    expect(address).toHaveLength(120);
    expect(address.endsWith("…")).toBe(true);
    expect(pageLine("#X-manage&/A(K='1')")).toBe("PAGE P (#X-manage&/A(K='1'))");
  });

  test("a key's value of 32 hex digits, quoted or not, stays whole (no draft's guid)", () => {
    const hex = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
    expect(pageLine(`#X-manage&/A(K='${hex}')`)).toBe(`PAGE P (#X-manage&/A(K='${hex}'))`);
    expect(pageLine(`#X-manage&/A('${hex}')`)).toBe(`PAGE P (#X-manage&/A('${hex}'))`);
  });

  test("a link's target cut at 80 characters ends with …", () => {
    const href = `#X-manage&/A(K='${"7".repeat(100)}')`;
    installPage([new FakeControl({ type: "sap.m.Link", id: "lnk", isA: ["sap.m.Link"], props: { text: "Go" }, methods: { getHref: () => href } })], { title: "P", hash: "#X-manage" });
    const line = ui5Look({ compact: true }).split("\n").find((l) => l.includes("goes to")) ?? "";
    expect(line).toContain(`(goes to ${href.slice(0, 79)}…)`);
  });
});

describe("open refuses an address with … (part of it was left out)", () => {
  test("the PAGE line's marked or cut address, and a draft's short guid: an error that names the key form", () => {
    for (const app of ["#X-manage&/A(K='1',…)/to_B(K='1',P='2',…)", `#X-manage&/A(K='${"9".repeat(100)}…`, "#Customer-manage&/C_BusinessPartnerCustomer(BusinessPartner='',DraftUUID=guid'…c67bb740e000',IsActiveEntity=false)"]) {
      let e: unknown;
      try {
        normalizeAction({ do: "open", app });
      } catch (x) {
        e = x;
      }
      expect(e).toBeInstanceOf(ActionError);
      expect((e as Error).message).toContain("left part of it out");
      expect((e as Error).message).toContain(`{"do":"open","app":"#${app.slice(1, app.indexOf("&"))}","key":`);
    }
  });

  test("two-way: the marked address sends nothing with writes on or off; the whole address opens with writes off", async () => {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const { createServer } = await import("../../../src/mcp/server.js");
    const { FakeSurface } = await import("../../helpers/fakes.js");
    for (const write of ["off", "on"]) {
      const fiori = new FakeSurface("fiori");
      fiori.add({ id: "chrome:1", system: "XYZ", transaction: "Customer-manage" }, { view: "FIORI  Customer-manage  system XYZ/100\nPAGE List (#Customer-manage&/)" });
      const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: write }), surfaces: [fiori], pollMs: 5 });
      const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      const call = async (args: Record<string, unknown>) => {
        const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
        return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
      };
      const acts = () => fiori.log.filter((l) => l.op === "act").map((l) => l.action?.app);
      const marked = await call({ app: "#X-manage&/A(K='1',…)/to_B(K='1',P='2',…)" });
      expect(marked.error).toBe(true);
      expect(acts()).toEqual([]);
      const whole = `#X-manage&/A(K='1',IsActiveEntity=true)/to_B(K='1',P='2',IsActiveEntity=true)`;
      expect((await call({ app: whole })).error).toBe(false);
      expect(acts()).toEqual([whole]);
    }
  });
});

describe("addressObject: the object an address names", () => {
  test("the PAGE line's address of an object alone: its keys, to open as a key is opened", () => {
    expect(addressObject(short("17100013"))).toMatchObject({ intent: "#Customer-manage", set: SET, key: { BusinessPartner: "17100013" }, alone: true });
    expect(addressObject("#SalesOrder-manageV2&/SalesOrderManage('5636')")).toMatchObject({ intent: "#SalesOrder-manageV2", set: "SalesOrderManage", key: "5636", alone: true });
    expect(addressObject("#X-manage&/Obj(ID=3fa85f64-5717-4562-b3fc-2c963f66afa6)")).toMatchObject({ key: { ID: "3fa85f64-5717-4562-b3fc-2c963f66afa6" }, alone: true });
    expect(addressObject("#X-manage?p=1&/A(K='O''B%2F1',N=5)")).toMatchObject({ intent: "#X-manage?p=1", key: { K: "O'B/1", N: "5" }, alone: true });
  });
  test("an address with its draft keys, an item, a query, a value of another type: an object, not rebuilt", () => {
    expect(addressObject(`#Customer-manage&/${full("1")}`)).toMatchObject({ set: SET, alone: false });
    expect(addressObject("#X-manage&/A(K='1')/to_B(K='1',P='2')")).toMatchObject({ set: "to_B", alone: false });
    expect(addressObject("#X-manage&/A(K='1')?tab=2")).toMatchObject({ set: "A", alone: false });
    expect(addressObject("#X-manage&/A(D=datetime'2019-01-01T00%3A00%3A00')")).toMatchObject({ set: "A", alone: false });
  });
  test("a long run of quotes is read at once (no backtracking): an unclosed value names no object", () => {
    const t0 = Date.now();
    expect(addressObject(`#X-manage&/A('${"''".repeat(5000)}`)).toBeUndefined();
    expect(addressObject(`#X-manage&/A('${"''".repeat(5000)}')`)).toMatchObject({ key: "'".repeat(5000), alone: true });
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  test("no object: an app, its list, another route", () => {
    for (const app of ["#Customer-manage", "#Customer-manage&/", "#SupplierInvoice-display?FiscalYear=2019&/display", "#X-y&/create/isSharedDraft=false/abc"]) expect(addressObject(app)).toBeUndefined();
  });
});

/** The Manage Customer Master app as the transcript showed it: Fiori elements V2, one draft-enabled object page. */
function customerApp(rows: string[] = ["17100012", "17100013"], hash = "#Customer-manage&/"): string[] {
  const reads: string[] = [];
  const type = {
    key: { propertyRef: [{ name: "BusinessPartner" }, { name: "DraftUUID" }, { name: "IsActiveEntity" }] },
    property: [
      { name: "BusinessPartner", type: "Edm.String" },
      { name: "DraftUUID", type: "Edm.Guid" },
      { name: "IsActiveEntity", type: "Edm.Boolean" },
      { name: "HasDraftEntity", type: "Edm.Boolean" },
    ],
  };
  const model = {
    getMetaModel: () => ({ loaded: async () => {}, getODataEntitySet: (n: string) => (n === SET ? { entityType: "T" } : undefined), getODataEntityType: () => type }),
    read: (path: string, p: { success: (d: unknown) => void; error: (e: unknown) => void }) => {
      reads.push(path);
      const bp = /BusinessPartner='([^']*)'/.exec(path)?.[1] ?? "";
      return rows.includes(bp) && path.includes("IsActiveEntity=true") ? p.success({ BusinessPartner: bp, HasDraftEntity: false }) : p.error({ statusCode: "404" });
    },
  };
  const comp = {
    getManifest: () => ({ "sap.ui.generic.app": { pages: [{ entitySet: SET, pages: [] }] } }),
    getRouter: () => ({
      _oRoutes: {
        root: { getPattern: () => "" },
        [SET]: { getPattern: () => `${SET}({keys1})` },
        [`${SET}/to_BusinessPartnerSalesArea`]: { getPattern: () => `${SET}({keys1})/to_BusinessPartnerSalesArea({keys2})` },
      },
    }),
    getModel: () => model,
  };
  const g = globalThis as Record<string, unknown>;
  g.window = g;
  g.location = { hash };
  g.sap = { ushell: { Container: { getServiceAsync: async () => ({ getCurrentApplication: () => ({ componentInstance: comp, getIntent: async () => ({ semanticObject: "Customer", action: "manage" }) }) }) } } };
  return reads;
}

describe("ui5DeepLink of an address's object: that route only", () => {
  test("the object page of the set the address names, with its draft keys", async () => {
    customerApp();
    expect(await ui5DeepLink({ intent: "#Customer-manage", key: { BusinessPartner: "17100013" }, set: SET })).toEqual({ route: full("17100013"), set: SET, keys: "BusinessPartner=17100013" });
  });
  test("a set with no object page of its own: no route, and not sure of the object", async () => {
    customerApp();
    const r = await ui5DeepLink({ intent: "#Customer-manage", key: { BusinessPartner: "1" }, set: "C_Other" });
    expect(r).toMatchObject({ why: "the app has no object page of C_Other" });
    expect("sure" in r && r.sure).toBeFalsy();
  });
  test("an object that is not there, or has a draft: sure", async () => {
    customerApp();
    expect(await ui5DeepLink({ intent: "#Customer-manage", key: { BusinessPartner: "17100099" }, set: SET })).toMatchObject({ why: `there is no ${SET} BusinessPartner=17100099`, sure: true });
  });
});

/** SAP's message page in place of the object page, as the transcript's view showed it. */
const errorPage = () => [
  new FakeControl({ type: "sap.m.Button", id: "app--backBtn", isA: ["sap.m.Button"], props: { tooltip: "Back", enabled: true } }),
  new FakeControl({ type: "sap.m.IllustratedMessage", id: "app--messagePage", props: { title: NOT_FOUND, description: "When there is, you’ll see it here." } }),
];
/** The object page of a customer; `loaded` false: its object has not come (every field "–"). */
const objectPage = (bp: string, loaded = true, hidden = false, path = `/${full(bp)}`) => {
  const ctx = { getPath: () => path, getObject: () => (loaded ? { BusinessPartner: bp } : undefined) };
  return [
    new FakeControl({ type: "sap.uxap.ObjectPageLayout", id: `app--ObjectPageLayout${hidden ? "-old" : ""}`, hidden, methods: { getBindingContext: (() => ctx) as never } }),
    ...(hidden ? [] : [new FakeControl({ type: "sap.m.Button", id: "app--edit", isA: ["sap.m.Button"], props: { text: "Edit", enabled: true }, handlers: { press: ["onEdit"] } })]),
  ];
};
const listPage = () => [new FakeControl({ type: "sap.m.Title", id: "app--listReport-header", props: { text: "Customers (2)" } })];

describe("ui5Landed: what the page shows after an open of an object's address", () => {
  const on = (controls: FakeControl[]) => {
    installPage(controls, { title: "x", hash: short("17100013") });
    return ui5Landed();
  };
  test("the object page with its object; the object page still loading", () => {
    expect(on(objectPage("17100012"))).toEqual({ path: `/${full("17100012")}` });
    expect(on(objectPage("17100013", false))).toEqual({ loading: true });
  });
  test("SAP's message page in its place: SAP's words, also over an object page kept hidden from before", () => {
    expect(on(errorPage())).toEqual({ message: NOT_FOUND });
    expect(on([...objectPage("17100012", true, true), ...errorPage()])).toEqual({ message: NOT_FOUND });
    expect(on([new FakeControl({ type: "sap.m.MessagePage", id: "mp", props: { title: "Customer", text: NOT_FOUND } })])).toEqual({ message: NOT_FOUND });
  });
  test("an empty table's picture is no message page; a page of another kind says nothing", () => {
    const table = new FakeControl({ type: "sap.m.Table", id: "app--responsiveTable", isA: ["sap.m.ListBase"] });
    expect(on([table, new FakeControl({ type: "sap.m.IllustratedMessage", id: "app--nodata", parent: table, props: { title: "No customers found." } })])).toEqual({});
    expect(on(listPage())).toEqual({});
  });
});

describe("the driver: an open of the PAGE line's address reopens that object (MD-08)", () => {
  /**
   * The Fiori driver on a fake tab with the synthetic customer app: the launchpad's open shows the page its address
   * leads to. The app's object page needs the draft keys: an address without them shows SAP's message page, as in the
   * transcript (first the object page with no data, then the message). `stale`: the page an address of the full
   * route leads to (another object still on screen). `start`: the page the tab is on first (the transcript: the
   * launchpad home). `edit`: an open in edit mode makes a draft and shows it (Fiori elements' preferredMode=edit).
   * `mapping`: the URL the launchpad resolves the intent to (its target mapping).
   */
  const world = async (o: { rows?: string[]; stale?: string; link?: unknown; start?: string; mapping?: string } = {}) => {
    const w = await openFiori(ORDER_EN, "display");
    const opened: string[] = [];
    const deepLinks: string[] = [];
    let loading = 0;
    const edits = (hash: string) => /preferredMode=edit/.test(`${hash} ${o.mapping ?? ""}`);
    const show = (hash: string) => {
      w.world.hash = hash;
      const route = hash.slice(hash.indexOf("&/") + 2).replace(/\/$/, "");
      const bp = hash.includes("&/") ? /BusinessPartner='([^']*)'/.exec(route)?.[1] : undefined;
      const there = !!bp && (o.rows ?? ["17100012", "17100013"]).includes(bp);
      if (!hash.startsWith("#Customer-manage")) {
        w.world.title = "Home";
        w.world.controls = [new FakeControl({ type: "sap.m.Title", id: "home-title", props: { text: "My Home" } })];
      } else if (!bp) {
        w.world.title = "Manage Customer Master";
        w.world.controls = listPage();
      } else if (o.stale && route.includes("IsActiveEntity=true")) {
        w.world.title = `Customer ${o.stale}`;
        w.world.controls = objectPage(o.stale);
      } else if (there && route.includes("IsActiveEntity=true") && edits(hash)) {
        // Edit mode: the edit action makes a draft of the object, and the page shows it (risk.ts EDIT_MODE).
        w.world.hash = hash.replace(route, draft(bp));
        w.world.title = `Domestic Customer Invoice List (${bp}) - Customer (draft)`;
        w.world.controls = objectPage(bp, true, false, `/${draft(bp)}`);
      } else if (there && route.includes("IsActiveEntity=true")) {
        w.world.title = `Domestic Customer Invoice List (${bp}) - Customer`;
        w.world.controls = objectPage(bp);
      } else {
        // The object page comes first with nothing in it, then SAP's message page.
        w.world.title = "Manage Customer Master";
        w.world.controls = objectPage(bp, false);
        loading = 2;
      }
    };
    show(o.start ?? "#Customer-manage&/");
    const run = w.world.run.bind(w.world);
    w.world.run = (fn: (...a: unknown[]) => unknown, arg: unknown) => {
      if (fn.name === "ui5Open") {
        opened.push(String(arg));
        show(String(arg));
        return "OK";
      }
      if (fn.name === "ui5Apps" && o.mapping) return { apps: [], resolved: o.mapping };
      if (fn.name === "ui5DeepLink") {
        deepLinks.push(w.world.hash);
        // The app on screen: the launchpad's hash says which (ui5DeepLink waits while it is another app's).
        customerApp(o.rows, w.world.hash);
        if (o.link && w.world.hash.startsWith("#Customer-manage")) return o.link;
        return ui5DeepLink(arg as Parameters<typeof ui5DeepLink>[0]);
      }
      if (fn.name === "ui5Landed" && loading > 0 && --loading === 0) {
        w.world.title = "Error";
        w.world.controls = errorPage();
      }
      if (fn.name === "ui5FilterList") return { done: `the list is filtered by ${JSON.stringify((arg as { values: unknown }).values)}` };
      return run(fn, arg);
    };
    return { ...w, opened, deepLinks };
  };
  const failure = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return e;
    }
    return undefined;
  };

  test("from the launchpad home: the transcript's address as asked, then its route with the draft keys read from the app", async () => {
    const { driver, opened } = await world({ start: "#Shell-home" });
    const said = await driver.act(normalizeAction({ do: "open", app: short("17100013") }));
    expect(said).toStartWith(`open #Customer-manage, ${SET} BusinessPartner=17100013 (display); `);
    expect(opened).toEqual([short("17100013"), `#Customer-manage&/${full("17100013")}`]);
    expect(await driver.look({ compact: true })).toContain("PAGE Domestic Customer Invoice List (17100013) - Customer");
  });

  test("the app already on screen: its route read first, and only it opened", async () => {
    const { driver, opened } = await world();
    const said = await driver.act(normalizeAction({ do: "open", app: short("17100013") }));
    expect(said).toStartWith(`open #Customer-manage, ${SET} BusinessPartner=17100013 (display); `);
    expect(opened).toEqual([`#Customer-manage&/${full("17100013")}`]);
  });

  test("round trip: the address the PAGE line shows opens the object it was read on", async () => {
    const { driver, opened } = await world();
    await driver.act(normalizeAction({ do: "open", app: "#Customer-manage", key: "17100012" }));
    const address = /^PAGE .*?\((#.*)\)$/m.exec(await driver.look({ compact: true }))?.[1] ?? "";
    expect(address).toBe(`#Customer-manage&/${SET}(BusinessPartner='17100012')`);
    opened.length = 0;
    expect(await driver.act(normalizeAction({ do: "open", app: address }))).toStartWith(`open #Customer-manage, ${SET} BusinessPartner=17100012 (display); `);
    expect(opened.at(-1)).toBe(`#Customer-manage&/${full("17100012")}`);
  });

  test("an object that is not there: SAP's message page, and the service's word that there is none", async () => {
    const { driver, opened } = await world({ start: "#Shell-home" });
    const e = await failure(driver.act(normalizeAction({ do: "open", app: short("17100099") })));
    expect(e).toBeInstanceOf(ObjectNotShown);
    expect((e as Error).message).toBe(`open ${short("17100099")}: SAP shows "${NOT_FOUND}" instead of the object, so it is not open; nothing was changed. There is no ${SET} BusinessPartner=17100099.`);
    expect(opened).toEqual([short("17100099")]);
  });

  test("the app cannot say the object's route: the address once, SAP's message page said, no list offered", async () => {
    const { driver, opened } = await world({ start: "#Shell-home", link: { why: "the app has no router or no OData model to read its object pages from" } });
    const e = await failure(driver.act(normalizeAction({ do: "open", app: short("17100013") })));
    expect(opened).toEqual([short("17100013")]);
    expect(e).toBeInstanceOf(ObjectNotShown);
    expect((e as Error).message).toBe(`open ${short("17100013")}: SAP shows "${NOT_FOUND}" instead of the object, so it is not open; nothing was changed. That does not mean the object is missing.`);
  });

  test("a full address that lands on SAP's message page: said, with the key form (after the empty object page)", async () => {
    const { driver } = await world({ rows: ["17100012"] });
    const e = await failure(driver.act(normalizeAction({ do: "open", app: `#Customer-manage&/${full("17100013")}` })));
    expect(e).toBeInstanceOf(ObjectNotShown);
    expect((e as Error).message).toContain(`SAP shows "${NOT_FOUND}" instead of the object`);
    expect((e as Error).message).toContain('{"do":"open","app":"#Customer-manage","key":{"BusinessPartner":"17100013"}}');
  });

  test("an open that lands on another object: an error naming both, nothing changed", async () => {
    const { driver } = await world({ stale: "17100012" });
    const e = await failure(driver.act(normalizeAction({ do: "open", app: `#Customer-manage&/${full("17100013")}` })));
    expect(e).toBeInstanceOf(ActionError);
    expect(e).not.toBeInstanceOf(ObjectNotShown);
    expect((e as Error).message).toBe(`open #Customer-manage&/${full("17100013")}: the page shows ${SET} BusinessPartner=17100012, not BusinessPartner=17100013, so the object asked for is not open; nothing was changed.`);
  });

  test("an open of an address that lands on its object: no word more", async () => {
    const { driver } = await world();
    expect(await driver.act(normalizeAction({ do: "open", app: `#Customer-manage&/${full("17100012")}` }))).toStartWith(`open #Customer-manage&/${full("17100012")}; `);
  });

  test("two-way: an open judged navigation that lands on the object's draft is another object, nothing changed", async () => {
    const { driver, world: fake } = await world();
    const run = fake.run.bind(fake);
    fake.run = (fn: (...a: unknown[]) => unknown, arg: unknown) => {
      if (fn.name === "ui5Open") {
        fake.hash = `#Customer-manage&/${draft("17100013")}`;
        fake.controls = objectPage("17100013", true, false, `/${draft("17100013")}`);
        return "OK";
      }
      return run(fn, arg);
    };
    const e = await failure(driver.act(normalizeAction({ do: "open", app: `#Customer-manage&/${full("17100013")}` })));
    expect((e as Error).message).toBe(`open #Customer-manage&/${full("17100013")}: the page shows ${SET} BusinessPartner=17100013 (a draft), not BusinessPartner=17100013 (saved), so the object asked for is not open; nothing was changed.`);
  });
});

describe("a freestyle app that opens no object by such an address (P2P-06, about 9 runs since 0.7.2)", () => {
  const ADDRESS = "#SupplierInvoice-display&/SupplierInvoice(SupplierInvoice='5100000383',FiscalYear='2019')";
  /** The app as the transcripts show it: started alone it raises "Invoice document does not exist"; the address shows its MessagePage. */
  const world = async () => {
    const w = await openFiori(ORDER_EN, "display");
    const opened: string[] = [];
    w.world.hash = "#PurchaseOrder-manage&/";
    w.world.title = "Manage Purchase Orders";
    w.world.controls = listPage();
    const run = w.world.run.bind(w.world);
    w.world.run = (fn: (...a: unknown[]) => unknown, arg: unknown) => {
      if (fn.name === "ui5Open") {
        const hash = String(arg);
        opened.push(hash);
        w.world.hash = hash;
        w.world.title = hash.includes("&/") ? "notFoundTitle" : "Supplier Invoice";
        w.world.controls = hash.includes("&/")
          ? [new FakeControl({ type: "sap.m.MessagePage", id: "page", props: { title: "notFoundTitle", text: "notFoundText" } })]
          : [new FakeControl({ type: "sap.m.Dialog", id: "__dialog1", props: { title: "Error" } })];
        return "OK";
      }
      if (fn.name === "ui5DeepLink") return w.world.hash.startsWith("#SupplierInvoice-display") ? { why: "the app has no object page route" } : { wait: true };
      return run(fn, arg);
    };
    return { ...w, opened };
  };

  test("the address is opened once, as asked: no start of the app alone (its popup), and no list offered", async () => {
    const { driver, opened } = await world();
    let e: unknown;
    try {
      await driver.act(normalizeAction({ do: "open", app: ADDRESS }));
    } catch (x) {
      e = x;
    }
    expect(opened).toEqual([ADDRESS]);
    expect(e).toBeInstanceOf(ObjectNotShown);
    expect((e as Error).message).toBe(`open ${ADDRESS}: SAP shows "notFoundText" instead of the object, so it is not open; nothing was changed. That does not mean the object is missing.`);
  });
});

describe("an open the guard judged a write (writes on): no word that nothing changed, and its own draft is where it lands", () => {
  const EDIT = `#Customer-manage?preferredMode=edit&/${full("17100013")}`;
  const failure = async (p: Promise<unknown>) => {
    try {
      await p;
      return undefined;
    } catch (e) {
      return e;
    }
  };
  /** The customer app; an open in edit mode (its address, or the target mapping) shows the object's draft. */
  const world = async (o: { mapping?: string; lands?: "draft" | "error" | "other" } = {}) => {
    const w = await openFiori(ORDER_EN, "display");
    const opened: string[] = [];
    w.world.hash = "#Customer-manage&/";
    w.world.title = "Manage Customer Master";
    w.world.controls = listPage();
    const run = w.world.run.bind(w.world);
    w.world.run = (fn: (...a: unknown[]) => unknown, arg: unknown) => {
      if (fn.name === "ui5Open") {
        const hash = String(arg);
        opened.push(hash);
        if (!hash.includes("&/")) {
          w.world.hash = hash;
          w.world.controls = listPage();
          return "OK";
        }
        const route = hash.slice(hash.indexOf("&/") + 2);
        const bp = /BusinessPartner='([^']*)'/.exec(route)?.[1] ?? "";
        const lands = o.lands ?? "draft";
        w.world.hash = lands === "draft" ? hash.replace(route, draft(bp)) : hash;
        w.world.controls = lands === "draft" ? objectPage(bp, true, false, `/${draft(bp)}`) : lands === "other" ? objectPage("17100012") : errorPage();
        return "OK";
      }
      if (fn.name === "ui5Apps") return { apps: [], resolved: o.mapping ?? "/sap/bc/ui5_ui5/sap/customer/index.html" };
      if (fn.name === "ui5DeepLink") {
        customerApp(undefined, w.world.hash);
        return ui5DeepLink(arg as Parameters<typeof ui5DeepLink>[0]);
      }
      return run(fn, arg);
    };
    return { ...w, opened };
  };

  test("an address in edit mode lands on the draft it made: the open's answer, no error", async () => {
    expect(assessAction({ do: "open", app: EDIT }, undefined).risk).toBe("commit");
    const { driver, opened } = await world();
    const said = await driver.act(normalizeAction({ do: "open", app: EDIT }));
    expect(said).toStartWith(`open ${EDIT}`);
    expect(said).not.toContain("nothing was changed");
    expect(opened).toEqual([EDIT]);
  });

  test("an address in edit mode that lands on SAP's message page or another object: said, never 'nothing was changed'", async () => {
    for (const lands of ["error", "other"] as const) {
      const { driver } = await world({ lands });
      const e = await failure(driver.act(normalizeAction({ do: "open", app: EDIT })));
      expect(e).toBeInstanceOf(ActionError);
      expect((e as Error).message).toContain(lands === "error" ? `SAP shows "${NOT_FOUND}"` : "the page shows");
      expect((e as Error).message).not.toContain("nothing was changed");
    }
  });

  test("a short address in edit mode is not opened again by its route", async () => {
    const app = `#Customer-manage?preferredMode=edit&/${SET}(BusinessPartner='17100013')`;
    const { driver, opened } = await world({ lands: "error" });
    const e = await failure(driver.act(normalizeAction({ do: "open", app })));
    expect(opened).toEqual([app]);
    expect((e as Error).message).not.toContain("nothing was changed");
  });

  test("a target mapping that starts the app in edit mode (judged by the driver): its draft is where it lands", async () => {
    const mapping = "/sap/bc/ui5_ui5/sap/customer/index.html?preferredMode=edit";
    const { driver } = await world({ mapping });
    const app = `#Customer-manage&/${full("17100013")}`;
    const action = normalizeAction({ do: "open", app });
    expect((await driver.assess(action)).risk).toBe("commit");
    const said = await driver.act(action);
    expect(said).toStartWith(`open ${app}`);
    expect(said).not.toContain("nothing was changed");
  });

  test("open with a key, the target mapping in edit mode: the draft is where it lands, and the answer does not say display", async () => {
    const mapping = "/sap/bc/ui5_ui5/sap/customer/index.html?preferredMode=edit";
    const { driver } = await world({ mapping });
    const action = normalizeAction({ do: "open", app: "#Customer-manage", key: "17100013" });
    expect((await driver.assess(action)).risk).toBe("commit");
    const said = await driver.act(action);
    expect(said).toStartWith(`open #Customer-manage, ${SET} BusinessPartner=17100013; `);
    expect(said).not.toContain("(display)");
  });
});

describe("an open that showed SAP's message page in place of its object: no error when nothing follows it", () => {
  const server = async () => {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const { createServer } = await import("../../../src/mcp/server.js");
    const { FakeSurface } = await import("../../helpers/fakes.js");
    const fiori = new FakeSurface("fiori");
    fiori.add(
      { id: "chrome:1", system: "XYZ", transaction: "Customer-manage" },
      {
        view: "FIORI  Customer-manage  system XYZ/100\nPAGE Customer (#Customer-manage&/)\nButton #edit \"Edit\"",
        assess: (a) => (a.do === "press" ? { risk: "commit", reason: "Edit" } : { risk: "navigate", reason: "open" }),
        onAct: (a) => {
          if (a.do === "open" && String(a.app).includes("17100013")) throw new ObjectNotShown(`open ${a.app}: SAP shows "${NOT_FOUND}" instead of the object, so it is not open; nothing was changed.`);
          if (a.do === "open" && String(a.app).includes("17100012")) throw new ActionError(`open ${a.app}: the page shows ${SET} BusinessPartner=17100011, not BusinessPartner=17100012, so the object asked for is not open; nothing was changed.`);
        },
      },
    );
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "on" }), surfaces: [fiori], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    return { fiori, call, acts: () => fiori.log.filter((l) => l.op === "act").map((l) => l.action?.do) };
  };

  test("alone, or last in a batch: the answer says what the page shows, with no error", async () => {
    const s = await server();
    const one = await s.call({ do: "open", app: short("17100013") });
    expect(one.error).toBe(false);
    expect(one.text).toContain(`SAP shows "${NOT_FOUND}" instead of the object`);
    const last = await s.call({ actions: [{ do: "open", app: "#Customer-manage" }, { do: "open", app: short("17100013") }] });
    expect(last.error).toBe(false);
    expect(last.text).toStartWith("Ran 2 actions.");
    expect(last.text).toContain(`2. open ${short("17100013")}: SAP shows "${NOT_FOUND}" instead of the object`);
  });

  test("[open, press Edit]: Edit is not sent, and the call is an error", async () => {
    const s = await server();
    const r = await s.call({ actions: [{ do: "open", app: short("17100013") }, { do: "press", id: "edit" }] });
    expect(r.error).toBe(true);
    expect(r.text).toContain("nothing was changed");
    expect(s.acts()).toEqual(["open"]);
  });

  test("another object on the page: an error, alone too", async () => {
    const s = await server();
    const r = await s.call({ do: "open", app: short("17100012") });
    expect(r.error).toBe(true);
    expect(r.text).toContain("the page shows");
  });
});

describe("otherObject: the object page shows another object than the address asked for", () => {
  const asked = (app: string) => addressObject(app) as NonNullable<ReturnType<typeof addressObject>>;
  test("the same object, its keys written another way: none", async () => {
    const { otherObject } = await import("../../../src/surfaces/fiori/deeplink.js");
    expect(otherObject(asked(short("17100013")), `/${full("17100013")}`)).toBeUndefined();
    expect(otherObject(asked("#SalesOrder-manageV2&/SalesOrderManage('5636')"), "/SalesOrderManage(SalesOrder='5636',IsActiveEntity=true)")).toBeUndefined();
    expect(otherObject(asked("#X-manage&/A(ID=guid'0A1B2C3D-0000-0000-0000-000000000001')"), "/A(ID=guid'0a1b2c3d-0000-0000-0000-000000000001')")).toBeUndefined();
    expect(otherObject(asked("#X-manage&/A(N=5L)"), "/A(N=5)")).toBeUndefined();
  });
  test("another key, or a draft where the saved object was asked for: both named", async () => {
    const { otherObject } = await import("../../../src/surfaces/fiori/deeplink.js");
    expect(otherObject(asked(short("17100013")), `/${full("17100012")}`)).toEqual({ shown: `${SET} BusinessPartner=17100012`, asked: "BusinessPartner=17100013" });
    expect(otherObject(asked(`#Customer-manage&/${full("1")}`), `/${SET}(BusinessPartner='1',DraftUUID=guid'0a1b2c3d-0000-0000-0000-000000000001',IsActiveEntity=false)`)).toEqual({
      shown: `${SET} BusinessPartner=1 (a draft)`,
      asked: "BusinessPartner=1 (saved)",
    });
  });
  test("an object of another entity set (an item's page): not compared", async () => {
    const { otherObject } = await import("../../../src/surfaces/fiori/deeplink.js");
    expect(otherObject(asked("#X-manage&/A(K='1')/to_B(K='1',P='2')"), "/C_B(K='1',P='3')")).toBeUndefined();
  });
});

describe("the … refusal names only an intent the address has", () => {
  const refusal = (app: string, key?: string) => {
    try {
      normalizeAction({ do: "open", app, ...(key ? { key } : {}) });
    } catch (e) {
      return (e as Error).message;
    }
    return undefined;
  };
  test("an app's title or a name with … is no address: not refused as one, and no app named that it does not name", () => {
    for (const [app, key] of [["Manage Purchase Orders…"], ["Supplier…", "1"], ["/SCMTMS/FRE_ORDER…"]] as [string, string?][]) {
      const m = refusal(app, key);
      expect(m ?? "").not.toContain("Customer-manage");
      expect(m ?? "").not.toContain("left part of it out");
    }
  });
  test("an address with … names its own intent", () => {
    expect(refusal("#PurchaseOrder-manage&/C_PurchaseOrderTP(PurchaseOrder='4500000509',…)")).toContain('{"do":"open","app":"#PurchaseOrder-manage","key":"..."}');
  });
});
