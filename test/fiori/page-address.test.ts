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
import { normalizeAction } from "../../src/core/action.js";
import { policyFromEnv } from "../../src/core/guard.js";
import { ActionError } from "../../src/core/types.js";
import { addressObject, ui5DeepLink, ui5Landed } from "../../src/fiori/deeplink.js";
import { ui5Look } from "../../src/fiori/ui5.js";
import { openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";
import { FakeControl, installPage, removePage } from "../helpers/fiori-fixtures.js";

const ZERO = "00000000-0000-0000-0000-000000000000";
const SET = "C_BusinessPartnerCustomer";
/** The object page's route of a saved customer, as the app writes it. */
const full = (bp: string) => `${SET}(BusinessPartner='${bp}',DraftUUID=guid'${ZERO}',IsActiveEntity=true)`;
/** The same address as the PAGE line wrote it in the transcript (draft keys left out). */
const short = (bp: string) => `#Customer-manage&/${SET}(BusinessPartner='${bp}')/`;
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
    const { createServer } = await import("../../src/server.js");
    const { FakeSurface } = await import("../helpers/fakes.js");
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
function customerApp(rows: string[] = ["17100012", "17100013"]): string[] {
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
  g.location = { hash: "#Customer-manage&/" };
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
const objectPage = (bp: string, loaded = true, hidden = false) => {
  const ctx = { getPath: () => `/${full(bp)}`, getObject: () => (loaded ? { BusinessPartner: bp } : undefined) };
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
   * route leads to (another object still on screen).
   */
  const world = async (o: { rows?: string[]; stale?: string; link?: unknown } = {}) => {
    const w = await openFiori(ORDER_EN, "display");
    const opened: string[] = [];
    let loading = 0;
    const show = (hash: string) => {
      w.world.hash = hash;
      const route = hash.slice(hash.indexOf("&/") + 2).replace(/\/$/, "");
      const bp = /BusinessPartner='([^']*)'/.exec(route)?.[1];
      if (!bp) {
        w.world.title = "Manage Customer Master";
        w.world.controls = listPage();
      } else if (o.stale && route === full(bp)) {
        w.world.title = `Customer ${o.stale}`;
        w.world.controls = objectPage(o.stale);
      } else if (route === full(bp) && (o.rows ?? ["17100012", "17100013"]).includes(bp)) {
        w.world.title = `Domestic Customer Invoice List (${bp}) - Customer`;
        w.world.controls = objectPage(bp);
      } else {
        // The object page comes first with nothing in it, then SAP's message page.
        w.world.title = "Manage Customer Master";
        w.world.controls = objectPage(bp, false);
        loading = 2;
      }
    };
    show("#Customer-manage&/");
    const run = w.world.run.bind(w.world);
    w.world.run = (fn: (...a: unknown[]) => unknown, arg: unknown) => {
      if (fn.name === "ui5Open") {
        opened.push(String(arg));
        show(String(arg));
        return "OK";
      }
      if (fn.name === "ui5DeepLink") {
        if (o.link) return o.link;
        customerApp(o.rows);
        return ui5DeepLink(arg as Parameters<typeof ui5DeepLink>[0]);
      }
      if (fn.name === "ui5Landed" && loading > 0 && --loading === 0) {
        w.world.title = "Error";
        w.world.controls = errorPage();
      }
      if (fn.name === "ui5FilterList") return { done: `the list is filtered by ${JSON.stringify((arg as { values: unknown }).values)}` };
      return run(fn, arg);
    };
    return { ...w, opened };
  };
  const failure = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return e;
    }
    return undefined;
  };

  test("the transcript's address opens 17100013, its draft keys read from the app", async () => {
    const { driver, opened } = await world();
    const said = await driver.act(normalizeAction({ do: "open", app: short("17100013") }));
    expect(said).toStartWith(`open #Customer-manage, ${SET} BusinessPartner=17100013 (display); `);
    expect(opened).toEqual(["#Customer-manage", `#Customer-manage&/${full("17100013")}`]);
    expect(await driver.look({ compact: true })).toContain("PAGE Domestic Customer Invoice List (17100013) - Customer");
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

  test("an object that is not there: said so, the list filtered by its key, no object page opened", async () => {
    const { driver, opened } = await world();
    const said = await driver.act(normalizeAction({ do: "open", app: short("17100099") }));
    expect(said).toContain(`(there is no ${SET} BusinessPartner=17100099)`);
    expect(opened).toEqual(["#Customer-manage"]);
  });

  test("the app cannot say the object's route: the address as asked, and SAP's message page said as an error, nothing changed", async () => {
    const { driver, opened } = await world({ link: { why: "the app has no router or no OData model to read its object pages from" } });
    const e = await failure(driver.act(normalizeAction({ do: "open", app: short("17100013") })));
    expect(opened).toEqual(["#Customer-manage", short("17100013")]);
    expect(e).toBeInstanceOf(ActionError);
    const m = (e as Error).message;
    expect(m).toStartWith(`open ${short("17100013")}: SAP shows "${NOT_FOUND}" instead of the object`);
    expect(m).toContain("nothing was changed");
    expect(m).toContain("does not mean the object is missing");
  });

  test("a full address that lands on SAP's message page: an error, nothing changed (after the empty object page)", async () => {
    const { driver } = await world({ rows: ["17100012"] });
    const e = await failure(driver.act(normalizeAction({ do: "open", app: `#Customer-manage&/${full("17100013")}` })));
    expect(e).toBeInstanceOf(ActionError);
    expect((e as Error).message).toContain(`SAP shows "${NOT_FOUND}" instead of the object`);
    expect((e as Error).message).toContain('{"do":"open","app":"#Customer-manage","key":{"BusinessPartner":"17100013"}}');
  });

  test("an open that lands on another object: an error naming both, nothing changed", async () => {
    const { driver } = await world({ stale: "17100012" });
    const e = await failure(driver.act(normalizeAction({ do: "open", app: `#Customer-manage&/${full("17100013")}` })));
    expect(e).toBeInstanceOf(ActionError);
    expect((e as Error).message).toBe(`open #Customer-manage&/${full("17100013")}: the page shows ${SET} BusinessPartner=17100012, not BusinessPartner=17100013, so the object asked for is not open; nothing was changed.`);
  });

  test("an open of an address that lands on its object: no word more", async () => {
    const { driver } = await world();
    expect(await driver.act(normalizeAction({ do: "open", app: `#Customer-manage&/${full("17100012")}` }))).toStartWith(`open #Customer-manage&/${full("17100012")}; `);
  });
});

describe("a batch stops at an open that did not open its object", () => {
  test("[open, press Edit]: Edit is not sent", async () => {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const { createServer } = await import("../../src/server.js");
    const { FakeSurface } = await import("../helpers/fakes.js");
    const fiori = new FakeSurface("fiori");
    fiori.add(
      { id: "chrome:1", system: "XYZ", transaction: "Customer-manage" },
      {
        view: "FIORI  Customer-manage  system XYZ/100\nPAGE Customer (#Customer-manage&/)\nButton #edit \"Edit\"",
        assess: (a) => (a.do === "press" ? { risk: "commit", reason: "Edit" } : { risk: "navigate", reason: "open" }),
        onAct: (a) => {
          if (a.do === "open") throw new ActionError(`open ${a.app}: SAP shows "${NOT_FOUND}" instead of the object, so it is not open; nothing was changed.`);
        },
      },
    );
    const { server } = createServer({ policy: policyFromEnv({ SAP_WRITE: "on" }), surfaces: [fiori], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = (await client.callTool({ name: "sap_act", arguments: { actions: [{ do: "open", app: short("17100013") }, { do: "press", id: "edit" }] } })) as { isError?: boolean; content: { text?: string }[] };
    expect(r.isError).toBe(true);
    expect(r.content.map((c) => c.text).join("\n")).toContain("nothing was changed");
    expect(fiori.log.filter((l) => l.op === "act").map((l) => l.action?.do)).toEqual(["open"]);
  });
});

describe("otherObject: the object page shows another object than the address asked for", () => {
  const asked = (app: string) => addressObject(app) as NonNullable<ReturnType<typeof addressObject>>;
  test("the same object, its keys written another way: none", async () => {
    const { otherObject } = await import("../../src/fiori/deeplink.js");
    expect(otherObject(asked(short("17100013")), `/${full("17100013")}`)).toBeUndefined();
    expect(otherObject(asked("#SalesOrder-manageV2&/SalesOrderManage('5636')"), "/SalesOrderManage(SalesOrder='5636',IsActiveEntity=true)")).toBeUndefined();
    expect(otherObject(asked("#X-manage&/A(ID=guid'0A1B2C3D-0000-0000-0000-000000000001')"), "/A(ID=guid'0a1b2c3d-0000-0000-0000-000000000001')")).toBeUndefined();
    expect(otherObject(asked("#X-manage&/A(N=5L)"), "/A(N=5)")).toBeUndefined();
  });
  test("another key, or a draft where the saved object was asked for: both named", async () => {
    const { otherObject } = await import("../../src/fiori/deeplink.js");
    expect(otherObject(asked(short("17100013")), `/${full("17100012")}`)).toEqual({ shown: `${SET} BusinessPartner=17100012`, asked: "BusinessPartner=17100013" });
    expect(otherObject(asked(`#Customer-manage&/${full("1")}`), `/${SET}(BusinessPartner='1',DraftUUID=guid'0a1b2c3d-0000-0000-0000-000000000001',IsActiveEntity=false)`)).toEqual({
      shown: `${SET} BusinessPartner=1 (a draft)`,
      asked: "BusinessPartner=1 (saved)",
    });
  });
  test("an object of another entity set (an item's page): not compared", async () => {
    const { otherObject } = await import("../../src/fiori/deeplink.js");
    expect(otherObject(asked("#X-manage&/A(K='1')/to_B(K='1',P='2')"), "/C_B(K='1',P='3')")).toBeUndefined();
  });
});
