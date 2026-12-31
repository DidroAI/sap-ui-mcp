/**
 * The app an open names, found in the user's launchpad (ui5Apps): by its intent, its title, words of its title or a
 * transaction code; what the driver opens, judges or refuses with it. Synthetic launchpad services; the driver runs in
 * the contract's fake Fiori tab.
 * - Bench 2026-12-07: an app opened by its title, or by an intent the launchpad does not have, gave OPEN_HELP or an
 *   error dialog (O2C-08: 17-33 turns).
 * - Field test 2026-12-13 (F10, F12): "no app #X (not in the user's catalogs)" came with the suggestion to open #X
 *   (its tile passes a parameter the intent alone lacks); {"app":"MMBE"} on a launchpad was told an app opens with an
 *   intent.
 * - Open-ended field test 2026-12-16 (SAP-172, SAP-174): a wrong intent guess named no app
 *   ("#SalesDocument-displayIncompleteDocs", fio-so-incomplete).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction, writtenTransactionOf } from "../../../src/guard/action.js";
import { asJudged, decide, policyFromEnv } from "../../../src/guard/guard.js";
import { AppsListed } from "../../../src/core/types.js";
import { openFiori } from "../../contract/methods/fiori.js";
import { ORDER_EN } from "../../contract/scenario.js";
import { removePage } from "../../helpers/fiori-fixtures.js";
import { appsText } from "../../../src/surfaces/fiori/open.js";
import { ui5Apps } from "../../../src/surfaces/fiori/page/apps.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
afterEach(removePage);

describe("open by an app's title, or an intent the launchpad does not have", () => {
  const apps = [
    { title: "Manage Customer Line Items", targetURL: "#Customer-manageLineItems?sap-ui-app-id-hint=X" },
    { title: "Manage Supplier Line Items", target: { semanticObject: "Supplier", action: "manageLineItems" } },
    { title: "Display Stock", target: { semanticObject: "Material", action: "displayStockOverview" } },
  ];
  const launchpad = (supported: Record<string, boolean>) => {
    const g = globalThis as unknown as { window?: unknown };
    const had = g.window;
    g.window = {
      sap: {
        ushell: {
          Container: {
            getServiceAsync: async (n: string) =>
              n === "Navigation"
                ? { isNavigationSupported: async (t: { target: { shellHash: string } }[]) => t.map((x) => ({ supported: supported[x.target.shellHash] ?? false })) }
                : { getApps: async () => apps },
          },
        },
      },
    };
    return () => {
      g.window = had;
    };
  };
  test("a title: the apps of that title first, with the open that takes them", async () => {
    const back = launchpad({ "#Customer-manageLineItems": true, "#Supplier-manageLineItems": true });
    try {
      const r = await ui5Apps({ title: "manage customer line items" });
      expect(r.apps[0]).toEqual({ title: "Manage Customer Line Items", intent: "#Customer-manageLineItems" });
      expect(appsText(r.apps.slice(0, 1))).toBe('Manage Customer Line Items: {"do":"open","app":"#Customer-manageLineItems"}');
    } finally {
      back();
    }
  });
  test("an intent the launchpad opens: ok, nothing named; one it does not: the apps with its words", async () => {
    const back = launchpad({ "#Customer-manageLineItems": true });
    try {
      expect(await ui5Apps({ hash: "#Customer-manageLineItems" })).toEqual({ ok: true, apps: [], resolved: null });
      const r = await ui5Apps({ hash: "#CustomerLineItem-manage" });
      expect(r.ok).toBe(false);
      expect(r.apps[0]?.intent).toBe("#Customer-manageLineItems");
      expect(r.apps.some((x) => x.intent === "#Material-displayStockOverview")).toBe(false);
    } finally {
      back();
    }
  });
  test("the driver: an intent the launchpad does not have, or a title, is refused and nothing is opened", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const ran: string[] = [];
    const run = o.world.run.bind(o.world);
    o.world.run = (fn: (...a: unknown[]) => unknown, arg: unknown) => {
      ran.push(fn.name);
      if (fn.name === "ui5Apps") return { ok: (arg as { hash?: string }).hash ? false : undefined, apps: [{ title: "Manage Customer Line Items", intent: "#Customer-manageLineItems" }] };
      return run(fn, arg);
    };
    const refused = (app: string) =>
      o.driver.assess(normalizeAction({ do: "open", app })).then(
        () => "",
        (e: Error) => e.message,
      );
    const intent = await refused("#CustomerLineItem-manage");
    expect(intent).toStartWith("This launchpad has no app #CustomerLineItem-manage (not in the user's catalogs); nothing was opened. Apps with those words: ");
    expect(intent).toContain('{"do":"open","app":"#Customer-manageLineItems"}');
    // SAP-142: an intent with parameters (field test 2026-12-15): the app named without them; the key goes in "key".
    const withKey = await refused("#CustomerLineItem-manage?Customer=17100001");
    expect(withKey).toStartWith("This launchpad has no app #CustomerLineItem-manage that takes Customer=17100001 (not in the user's catalogs); nothing was opened. Apps with those words: ");
    expect(withKey).toEndWith(' An object\'s key goes in "key", not in the address: {"do":"open","app":"<intent>","key":"Customer=17100001"}.');
    expect(intent).not.toContain('goes in "key"');
    // A search by words of a title that lists apps is an answer, not a failure (M5 field test: answered as an error).
    const title = await refused("Manage Customer Line Items");
    expect(title).toStartWith('Apps titled "Manage Customer Line Items"; nothing was opened: Manage Customer Line Items: {"do":"open","app":"#Customer-manageLineItems"}');
    expect(await o.driver.assess(normalizeAction({ do: "open", app: "Manage Customer Line Items" })).catch((e: unknown) => e)).toBeInstanceOf(AppsListed);
    expect(await o.driver.assess(normalizeAction({ do: "open", app: "#CustomerLineItem-manage" })).catch((e: unknown) => e)).not.toBeInstanceOf(AppsListed);
    expect(ran).toContain("ui5Apps");
    expect(ran).not.toContain("ui5Open");
  });
  test("no launchpad services (another page): nothing known, nothing refused", async () => {
    const g = globalThis as unknown as { window?: unknown };
    const had = g.window;
    g.window = { sap: { ui: {} } };
    try {
      expect(await ui5Apps({ hash: "#X-y" })).toEqual({ apps: [] });
    } finally {
      g.window = had;
    }
  });
});

describe("SAP-174: a wrong intent guess names the apps closest to its words", () => {
  /** A launchpad whose catalogs hold `apps`, every one of which it can open. */
  function launchpad(apps: { title: string; target: { semanticObject: string; action: string } }[]) {
    const g = globalThis as unknown as { window?: unknown };
    const had = g.window;
    g.window = {
      sap: {
        ushell: {
          Container: {
            getServiceAsync: async (n: string) =>
              n === "Navigation"
                ? { isNavigationSupported: async (t: { target: { shellHash: string } }[]) => t.map((x) => ({ supported: apps.some((a) => `#${a.target.semanticObject}-${a.target.action}` === x.target.shellHash.replace(/\?.*$/, "")) })) }
                : n === "ClientSideTargetResolution"
                  ? { resolveHashFragment: async (h: string) => ({ url: `/sap/bc/ui5_ui5/x${h}` }) }
                  : { getApps: async () => apps },
          },
        },
      },
    };
    return () => {
      g.window = had;
    };
  }

  const app = (title: string, so: string, action: string) => ({ title, target: { semanticObject: so, action } });
  /** Apps of a sales launchpad, as the field test's catalogs had them: many share "Sales", "Document", "Display". */
  const SALES = [
    app("List of Incomplete Documents", "SalesDocument", "listIncompleteDocuments"),
    app("List Incomplete Sales Documents (V.01)", "SalesOrder", "listIncompleteSalesDocuments"),
    app("My Inbox", "SalesDocument", "displayInbox"),
    app("Display Sales Documents", "SalesDocument", "display"),
    app("Display Sales Orders", "SalesOrder", "display"),
    app("Manage Sales Orders", "SalesOrder", "manageV2"),
    app("Sales Document Flow", "SalesDocument", "displayFlow"),
    app("Display Sales Document Changes", "SalesDocument", "displayChanges"),
    app("Track Sales Documents", "SalesDocument", "track"),
    app("Manage Customer Line Items", "Customer", "manageLineItems"),
    app("Display Stock", "Material", "displayStockOverview"),
  ];

  test('"#SalesDocument-displayIncompleteDocs" (no suggestion on 12-16): the incomplete-documents apps come first', async () => {
    const back = launchpad(SALES);
    try {
      const r = await ui5Apps({ hash: "#SalesDocument-displayIncompleteDocs" });
      expect(r.ok).toBe(false);
      expect(r.apps[0]?.intent).toBe("#SalesDocument-listIncompleteDocuments");
      expect(r.apps.map((x) => x.intent)).toContain("#SalesOrder-listIncompleteSalesDocuments");
      expect(r.apps.map((x) => x.intent)).not.toContain("#Material-displayStockOverview");
    } finally {
      back();
    }
  });
  test('"#SalesDocument-displayIncompleteDocuments" (12-16: My Inbox named first): the word few apps have counts most', async () => {
    const back = launchpad(SALES);
    try {
      const r = await ui5Apps({ hash: "#SalesDocument-displayIncompleteDocuments" });
      expect(r.apps[0]?.intent).toBe("#SalesDocument-listIncompleteDocuments");
      expect(r.apps.findIndex((x) => x.title === "My Inbox")).not.toBe(0);
    } finally {
      back();
    }
  });
  test("a search by title words: the apps with those words, also by the start of a word", async () => {
    const back = launchpad(SALES);
    try {
      const words = await ui5Apps({ title: "incomplete sales docs" });
      expect(words.apps.slice(0, 2).map((x) => x.title).sort()).toEqual(["List Incomplete Sales Documents (V.01)", "List of Incomplete Documents"]);
      const one = await ui5Apps({ title: "incomplete" });
      expect(one.apps.map((x) => x.title)).toEqual(["List of Incomplete Documents", "List Incomplete Sales Documents (V.01)"]);
      // Words no app has: none named, and the catalogs were read.
      const none = await ui5Apps({ title: "warehouse putaway" });
      expect([none.apps, none.searched]).toEqual([[], true]);
    } finally {
      back();
    }
  });
  test("a transaction code still opens with Shell-startGUI when no app has every word of it", async () => {
    const back = launchpad([...SALES, app("Shell", "Shell", "startGUI")]);
    try {
      const r = await ui5Apps({ title: "VA05", tcode: "VA05" });
      expect(r.pick).toBe("#Shell-startGUI?sap-ui2-tcode=VA05");
    } finally {
      back();
    }
  });
  test("a code is not the start of a longer code: VL06 still opens with Shell-startGUI beside an app of VL06O", async () => {
    const back = launchpad([...SALES, app("Outbound Delivery Monitor (VL06O)", "OutboundDelivery", "monitor"), app("Shell", "Shell", "startGUI")]);
    try {
      expect((await ui5Apps({ title: "VL06", tcode: "VL06" })).pick).toBe("#Shell-startGUI?sap-ui2-tcode=VL06");
    } finally {
      back();
    }
  });
  test("the driver: words of apps the launchpad cannot start are not said to match nothing", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const run = o.world.run.bind(o.world);
    o.world.run = (fn: (...a: unknown[]) => unknown, arg: unknown) => {
      if (fn.name === "ui5Apps") return { apps: [], unstartable: [{ title: "List of Incomplete Documents", intent: "#SalesDocument-listIncompleteDocuments" }], searched: true };
      return run(fn, arg);
    };
    const said = await o.driver.assess(normalizeAction({ do: "open", app: "incomplete documents" })).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(said).toBe('No app the launchpad can open has most of the words "incomplete documents"; nothing was opened. The catalogs\' apps with those words cannot be started from an address: "List of Incomplete Documents". Ask the user to press their tile, or try other words of the app\'s title.');
  });
  test("the driver: words no app has, and an intent with no app of its words, say how to search by title words", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const run = o.world.run.bind(o.world);
    o.world.run = (fn: (...a: unknown[]) => unknown, arg: unknown) => {
      if (fn.name === "ui5Apps") return { ...((arg as { hash?: string }).hash ? { ok: false } : {}), apps: [], searched: true };
      return run(fn, arg);
    };
    const refused = (a: string) =>
      o.driver.assess(normalizeAction({ do: "open", app: a })).then(
        () => "",
        (e: Error) => e.message,
      );
    const intent = await refused("#Foo-barBaz");
    expect(intent).toStartWith("This launchpad has no app #Foo-barBaz (not in the user's catalogs); nothing was opened. No app has most of its words: search by the words of the app's title");
    expect(intent).toContain('{"do":"open","app":"<words>"}');
    const words = await refused("warehouse putaway");
    expect(words).toStartWith('No app of the user\'s launchpad has most of the words "warehouse putaway"; nothing was opened. Try other words of the app\'s title');
  });

  // 0.9.0 open-ended set (2026-12-23): 15 guessed intents, 13 answered with a list. 9 next calls took an app of the
  // list; 2 guessed another intent and failed again (one run: #SalesPricingConditionRecord-manage, #PriceCondition-manage,
  // #SalesPrice-manage); on M5, 5 of 16. The 4 answers without a list (both sets) named the search by words, and all 4
  // next calls used it: with a list, nothing said what to do when none of it is the app. And 10 of the 19 lists named
  // one app twice, under two titles of its tile ("Manage Free Goods (Sales)", "Manage Free Goods - Sales"): 5 entries
  // were 3 or 4 apps.
  const sub = (title: string, subtitle: string, so: string, action: string) => ({ title, subtitle, target: { semanticObject: so, action } });
  /** A pricing catalog as that run's answers showed it: tiles and their duplicates under a second title. */
  const PRICES = [
    sub("Manage Free Goods", "Sales", "PriceCondition", "manageFreeGoods"),
    app("Manage Free Goods - Sales", "PriceCondition", "manageFreeGoods"),
    sub("Set Tax Rates", "Purchasing", "PriceCondition", "setPurchasingTaxRates"),
    sub("Set Tax Rates", "Sales", "PriceCondition", "setSalesTaxRates"),
    app("Set Tax Rates - Sales", "PriceCondition", "setSalesTaxRates"),
    app("Create Condition", "PriceCondition", "createCondition"),
    app("Change Condition", "PriceCondition", "changeCondition"),
    app("Display Condition", "PriceCondition", "displayCondition"),
    sub("Manage Prices", "Sales", "PricesInSales", "manage"),
    app("Manage Prices – Sales", "PricesInSales", "manage"),
    app("Display Stock", "Material", "displayStockOverview"),
  ];
  test('"#PriceCondition-manage" (a guess of that run): no app twice, so the list names five apps', async () => {
    const back = launchpad(PRICES);
    try {
      const r = await ui5Apps({ hash: "#PriceCondition-manage" });
      expect(r.ok).toBe(false);
      const intents = r.apps.map((x) => x.intent);
      expect(new Set(intents).size).toBe(intents.length);
      expect(intents).toHaveLength(5);
      expect(intents).toContain("#PriceCondition-manageFreeGoods");
      // The title that came first for the app is the one named.
      expect(r.apps.find((x) => x.intent === "#PriceCondition-manageFreeGoods")).toMatchObject({ title: "Manage Free Goods", subtitle: "Sales" });
      // More apps have those words than the answer names.
      expect(r.more).toBeGreaterThan(0);
    } finally {
      back();
    }
  });
  test("tiles of one title that pass other parameters are other addresses: each stays", async () => {
    const tile = (title: string, params?: Record<string, string>) => ({ title, target: { semanticObject: "GLAccount", action: "displayGLLineItemPostingView", ...(params ? { parameters: params } : {}) } });
    const back = launchpad([tile("Display Line Item Entry"), tile("Display Line Item Entry", { "sap-navigation-scope-filter": "F0997" }), app("Manage Customer Line Items", "Customer", "manageLineItems")] as never);
    try {
      const r = await ui5Apps({ hash: "#Customer-displayLineItems" });
      expect(r.apps.filter((x) => x.title === "Display Line Item Entry").map((x) => x.intent)).toEqual(["#GLAccount-displayGLLineItemPostingView", "#GLAccount-displayGLLineItemPostingView?sap-navigation-scope-filter=F0997"]);
      expect(r.more).toBeUndefined();
    } finally {
      back();
    }
  });
  test("a word search that names all its apps says no more; one cut at five says how many there are", async () => {
    const back = launchpad(PRICES);
    try {
      const few = await ui5Apps({ title: "free goods" });
      expect(few.apps.map((x) => x.intent)).toEqual(["#PriceCondition-manageFreeGoods"]);
      expect(few.more).toBeUndefined();
      const many = await ui5Apps({ title: "condition" });
      expect(many.apps).toHaveLength(5);
      expect(many.more).toBe(1);
    } finally {
      back();
    }
  });
  test("the driver: a guessed intent's list ends with the search by title words; a list cut at five says so", async () => {
    const o = await openFiori(ORDER_EN, "display");
    const run = o.world.run.bind(o.world);
    const five = ["manageFreeGoods", "setPurchasingTaxRates", "setSalesTaxRates", "createCondition", "changeCondition"].map((a) => ({ title: a, intent: `#PriceCondition-${a}` }));
    let more: number | undefined;
    o.world.run = (fn: (...a: unknown[]) => unknown, arg: unknown) => {
      if (fn.name === "ui5Apps") return { ...((arg as { hash?: string }).hash ? { ok: false } : {}), apps: five, ...(more ? { more } : {}), searched: true };
      return run(fn, arg);
    };
    const refused = (a: string) =>
      o.driver.assess(normalizeAction({ do: "open", app: a })).then(
        () => "",
        (e: Error) => e.message,
      );
    const guess = await refused("#PriceCondition-manage");
    expect(guess).toStartWith("This launchpad has no app #PriceCondition-manage (not in the user's catalogs); nothing was opened. Apps with those words: ");
    expect(guess).toEndWith('{"do":"open","app":"#PriceCondition-changeCondition"}. If none is the app, search by words of its title ({"do":"open","app":"<words>"}), not by another intent.');
    // With an object's key in the address, the key's sentence stays last.
    expect(await refused("#PriceCondition-manage?ConditionType=PR00")).toEndWith('not by another intent. An object\'s key goes in "key", not in the address: {"do":"open","app":"<intent>","key":"ConditionType=PR00"}.');
    more = 18;
    expect(await refused("#PriceCondition-manage")).toContain("Apps with those words (the 5 closest of 23): ");
    expect(await refused("condition")).toStartWith('Apps with the words "condition" (the 5 closest of 23; more words narrow it); nothing was opened: ');
    more = undefined;
    expect(await refused("condition")).toStartWith('Apps with the words "condition"; nothing was opened: ');
  });
});

/** A launchpad with these catalog apps; it opens the addresses `opens` names, and resolves each to a URL. */
function launchpad(apps: unknown[] | null, opens: (hash: string) => boolean) {
  const g = globalThis as unknown as { window?: unknown };
  const had = g.window;
  g.window = {
    sap: {
      ushell: {
        Container: {
          getServiceAsync: async (n: string) =>
            n === "Navigation"
              ? { isNavigationSupported: async (t: { target: { shellHash: string } }[]) => t.map((x) => ({ supported: opens(x.target.shellHash) })) }
              : n === "ClientSideTargetResolution"
                ? {
                    resolveHashFragment: async (h: string) => {
                      if (!opens(h)) throw new Error(`Could not resolve ${h}`);
                      return { url: `/sap/bc/ui5_ui5/x?from=${encodeURIComponent(h)}` };
                    },
                  }
                : {
                    getApps: async () => {
                      if (!apps) throw new Error("catalog service failed");
                      return apps;
                    },
                  },
        },
      },
    },
  };
  return () => {
    g.window = had;
  };
}

const JOBS = "SAP_FIN_AP_RFF110S,SAP_FIN_AP_RSIVPOSTJOB";
const AP = "#FinanceApplicationJob-scheduleAccPayableJobs";
const AP_FULL = `${AP}?JobCatalogEntryName=${encodeURIComponent(JOBS)}`;
const CATALOG = [
  // As the launchpad's SearchableContent gives them: the parameters the tile passes, and hints of where it is from.
  { title: "Schedule Accounts Payable Jobs", target: { semanticObject: "FinanceApplicationJob", action: "scheduleAccPayableJobs", parameters: { JobCatalogEntryName: { value: { value: JOBS, format: "plain" } }, "sap-ui-tech-hint": { value: { value: "UI5", format: "plain" } } } } },
  { title: "Schedule General Ledger Jobs", target: { semanticObject: "FinanceApplicationJob", action: "scheduleGLJobs", parameters: { JobCatalogEntryName: { value: { value: "SAP_FIN_GL_X", format: "plain" } } } } },
  // In the catalogs, yet the launchpad cannot open it from an address.
  { title: "Schedule Tax Jobs", targetURL: "#FinanceApplicationJob-scheduleTaxJobs?sap-ui-app-id-hint=X-SAP-UI2-PAGE" },
  { title: "Stock - Single Material", target: { semanticObject: "Material", action: "displayStockOverview" } },
];
const OPENS = (h: string) => h.startsWith(`${AP}?JobCatalogEntryName=`) || h.startsWith("#FinanceApplicationJob-scheduleGLJobs?") || h === "#Material-displayStockOverview";

describe("the catalog check and the apps an answer names agree (F10)", () => {
  test("an intent whose tile passes a parameter: picked with it; the bare intent is never suggested", async () => {
    const back = launchpad(CATALOG, OPENS);
    try {
      const r = await ui5Apps({ hash: AP });
      expect(r.ok).toBe(false);
      expect(r.pick).toBe(AP_FULL);
      expect(r.resolved).toBe(`/sap/bc/ui5_ui5/x?from=${encodeURIComponent(AP_FULL)}`);
      expect(r.apps.map((x) => x.intent)).not.toContain(AP);
      expect(r.apps[0]?.intent).toBe(AP_FULL);
    } finally {
      back();
    }
  });
  test("by its title: the tile's intent, resolved, so the guard judges where it really starts", async () => {
    const back = launchpad(CATALOG, OPENS);
    try {
      const r = await ui5Apps({ title: "Schedule Accounts Payable Jobs" });
      expect([r.pick, r.resolved]).toEqual([AP_FULL, `/sap/bc/ui5_ui5/x?from=${encodeURIComponent(AP_FULL)}`]);
    } finally {
      back();
    }
  });
  test("an app the launchpad cannot open is never named, picked or offered by words", async () => {
    const back = launchpad(CATALOG, OPENS);
    try {
      const words = await ui5Apps({ title: "schedule jobs" });
      expect(words.apps.map((x) => x.title)).not.toContain("Schedule Tax Jobs");
      expect(words.unstartable?.map((x) => x.title)).toContain("Schedule Tax Jobs");
      const tax = await ui5Apps({ title: "Schedule Tax Jobs" });
      expect(tax.pick).toBeUndefined();
      expect(tax.apps.map((x) => x.title)).not.toContain("Schedule Tax Jobs");
    } finally {
      back();
    }
  });
  test("the pick looks at every app of the object, not only the first ten named", async () => {
    const actions = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "display", "manage"];
    const back = launchpad(
      actions.map((ac) => ({ title: `Customer ${ac}`, target: { semanticObject: "Customer", action: ac } })),
      () => true,
    );
    try {
      const r = await ui5Apps({ title: "Customer" });
      expect(r.pick).toBe("#Customer-manage");
      expect(r.apps.length).toBe(5);
    } finally {
      back();
    }
  });
  test("a long Shell- intent is not named by its title: an open by title never picks it", async () => {
    const wda = { title: "Freight Orders", targetURL: `#Shell-startWDA?sap-ui2-wd-app-id=${"/SCMTMS/FRE_ORDER_LIST".padEnd(60, "X")}&sap-ui2-wd-conf-id=${"C".repeat(40)}&sap-client=100` };
    const back = launchpad([wda], () => true);
    try {
      const r = await ui5Apps({ title: "freight orders list" });
      expect(r.apps.length).toBe(1);
      expect(r.apps[0]?.intent.length).toBeGreaterThan(100);
      expect(r.apps[0]?.open).toBeUndefined();
      expect(appsText(r.apps)).toContain('"app":"#Shell-startWDA?');
    } finally {
      back();
    }
  });
  test("a long intent is named by its title when the title names it alone", () => {
    const long = { title: "Schedule Accounts Payable Jobs", intent: `${AP}?JobCatalogEntryName=${"X".repeat(120)}`, open: "Schedule Accounts Payable Jobs" };
    expect(appsText([long])).toBe('Schedule Accounts Payable Jobs: {"do":"open","app":"Schedule Accounts Payable Jobs"}');
  });

  test("the driver: the bare intent opens as its tile does, judged as that; one the launchpad cannot start says so", async () => {
    const o = await openFiori(ORDER_EN, "display");
    let answer: unknown;
    const run = o.world.run.bind(o.world);
    o.world.run = (fn: (...a: unknown[]) => unknown, arg: unknown) => (fn.name === "ui5Apps" ? answer : run(fn, arg));
    answer = { ok: false, apps: [{ title: "Schedule Accounts Payable Jobs", intent: AP_FULL }], pick: AP_FULL, resolved: "/sap/bc/ui5_ui5/sap/nw_aps_apj/?JobCatalogEntryName=X" };
    const action = normalizeAction({ do: "open", app: AP });
    const a = await o.driver.assess(action);
    expect(a.app).toBe(AP_FULL);
    expect(asJudged(action, a).app).toBe(AP_FULL);
    expect(decide(off, action, a).run).toBe(true);
    // The tile's address starts it in edit mode: refused under SAP_WRITE=off, as the bare intent's would be.
    answer = { ok: false, apps: [], pick: AP_FULL, resolved: "/sap/bc/ui5_ui5/x?preferredMode=create" };
    const draft = await o.driver.assess(action);
    expect([draft.risk, decide(off, action, draft).run]).toEqual(["commit", false]);
    answer = { ok: false, apps: [], unstartable: [{ title: "Schedule Tax Jobs", intent: "#FinanceApplicationJob-scheduleTaxJobs" }] };
    const err = await o.driver.assess(normalizeAction({ do: "open", app: "#FinanceApplicationJob-scheduleTaxJobs" })).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(err).toBe('The user\'s catalogs have #FinanceApplicationJob-scheduleTaxJobs ("Schedule Tax Jobs"), but the launchpad cannot start it from an address; nothing was opened. Press its tile: search the launchpad for "Schedule Tax Jobs".');
    expect(err).not.toContain("not in the user's catalogs");
  });
});

describe("a transaction code on a launchpad (F12 on Fiori)", () => {
  test("written as SAP writes them; a word in lower case is a title", () => {
    for (const [app, code] of [["MMBE", "MMBE"], ["/nMMBE", "MMBE"], ["F-02", "F-02"], ["/SCWM/MON", "/SCWM/MON"]]) expect([app, writtenTransactionOf(app as string)]).toEqual([app, code]);
    for (const app of ["Stock", "mmbe", "Display Stock", "#Material-display"]) expect([app, writtenTransactionOf(app)]).toEqual([app, undefined]);
  });
  test("ui5Apps: its tile when the catalogs have one; else Shell-startGUI when the launchpad opens that; else nothing", async () => {
    const tile = { title: "Stock Overview", targetURL: "#Shell-startGUI?sap-ui2-tcode=MMBE&sap-system=LOCAL" };
    let back = launchpad([...CATALOG, tile], (h) => OPENS(h) || h.startsWith("#Shell-startGUI?"));
    try {
      expect((await ui5Apps({ title: "MMBE", tcode: "MMBE" })).pick).toBe("#Shell-startGUI?sap-ui2-tcode=MMBE&sap-system=LOCAL");
    } finally {
      back();
    }
    back = launchpad(CATALOG, (h) => OPENS(h) || h === "#Shell-startGUI?sap-ui2-tcode=MMBE");
    try {
      const r = await ui5Apps({ title: "MMBE", tcode: "MMBE" });
      expect([r.pick, r.resolved]).toEqual(["#Shell-startGUI?sap-ui2-tcode=MMBE", `/sap/bc/ui5_ui5/x?from=${encodeURIComponent("#Shell-startGUI?sap-ui2-tcode=MMBE")}`]);
    } finally {
      back();
    }
    back = launchpad(CATALOG, OPENS);
    try {
      const r = await ui5Apps({ title: "MMBE", tcode: "MMBE" });
      expect([r.pick, r.apps]).toEqual([undefined, []]);
    } finally {
      back();
    }
  });

  test("ui5Apps: a Web Dynpro app's code is the tile that starts it by sap-ui2-wd-app-id, as SAP writes the id or as the code", async () => {
    for (const id of ["scmtms/fre_order/", "/SCMTMS/FRE_ORDER"]) {
      const tile = { title: "Freight Orders", targetURL: `#Shell-startWDA?sap-ui2-wd-app-id=${id}` };
      const other = { title: "Freight Units", targetURL: "#Shell-startWDA?sap-ui2-wd-app-id=scmtms/fre_unit/" };
      const back = launchpad([...CATALOG, other, tile], (h) => OPENS(h) || h.startsWith("#Shell-startWDA?"));
      try {
        expect([id, (await ui5Apps({ title: "/SCMTMS/FRE_ORDER", tcode: "/SCMTMS/FRE_ORDER" })).pick]).toEqual([id, `#Shell-startWDA?sap-ui2-wd-app-id=${encodeURIComponent(id)}`]);
      } finally {
        back();
      }
    }
    // A tile of another app is not picked for the code.
    const back = launchpad([...CATALOG, { title: "Freight Units", targetURL: "#Shell-startWDA?sap-ui2-wd-app-id=scmtms/fre_unit/" }], OPENS);
    try {
      expect((await ui5Apps({ title: "/SCMTMS/FRE_ORDER", tcode: "/SCMTMS/FRE_ORDER" })).pick).toBeUndefined();
    } finally {
      back();
    }
  });

  test("the driver: opened as Shell-startGUI and judged so (the transaction lists check MMBE); none: what to do instead", async () => {
    const o = await openFiori(ORDER_EN, "display");
    let answer: unknown;
    const run = o.world.run.bind(o.world);
    o.world.run = (fn: (...a: unknown[]) => unknown, arg: unknown) => (fn.name === "ui5Apps" ? answer : run(fn, arg));
    const gui = "#Shell-startGUI?sap-ui2-tcode=MMBE";
    answer = { apps: [], pick: gui, resolved: "/sap/bc/gui/sap/its/webgui;?%7etransaction=MMBE" };
    const action = normalizeAction({ do: "open", app: "MMBE" });
    const a = await o.driver.assess(action);
    expect([a.app, asJudged(action, a).app, decide(off, action, a).run]).toEqual([gui, gui, true]);
    const blocked = decide(policyFromEnv({ SAP_WRITE: "off", SAP_BLOCK_TCODES: "MMBE" }), action, a);
    expect(blocked).toEqual({ run: false, refused: "transaction MMBE is blocked (SAP_BLOCK_TCODES), and Shell-startGUI would start it" });
    expect(decide(policyFromEnv({ SAP_WRITE: "off", SAP_ALLOW_TCODES: "MMBE" }), action, a).run).toBe(false);
    answer = { apps: [], gui: false };
    const err = () =>
      o.driver.assess(action).then(
        () => "",
        (e: Error) => e.message,
      );
    expect(await err()).toBe(
      'MMBE is a transaction code: this launchpad has no app that starts it (no tile of the user\'s catalogs, and it cannot start it with #Shell-startGUI); nothing was opened. Search the launchpad for the task\'s words ({"do":"open","app":"<words>"} names its apps), or open MMBE in a Web GUI or SAP GUI session.',
    );
    // The catalogs or the launchpad did not answer: nothing was checked, so nothing is said of tiles or Shell-startGUI.
    answer = { apps: [] };
    expect(await err()).not.toContain("is a transaction code");
  });

  test("an acronym in capitals that titles carry (MRP): their apps are listed, with Shell-startGUI as one more; nothing picked", async () => {
    const back = launchpad(
      [
        { title: "Schedule MRP Runs", target: { semanticObject: "MRPRun", action: "schedule" } },
        { title: "MRP Live Monitor", target: { semanticObject: "Material", action: "monitorMRP" } },
      ],
      () => true,
    );
    try {
      const r = await ui5Apps({ title: "MRP", tcode: "MRP" });
      expect(r.pick).toBeUndefined();
      expect(r.apps.map((x) => x.intent)).toEqual(["#Material-monitorMRP", "#MRPRun-schedule", "#Shell-startGUI?sap-ui2-tcode=MRP"]);
      expect(r.gui).toBeUndefined();
    } finally {
      back();
    }
  });
  test("the catalogs do not answer: a transaction code still opens with Shell-startGUI when the launchpad allows it", async () => {
    const back = launchpad(null, (h) => h === "#Shell-startGUI?sap-ui2-tcode=MMBE");
    try {
      const r = await ui5Apps({ title: "MMBE", tcode: "MMBE" });
      expect([r.pick, r.gui]).toEqual(["#Shell-startGUI?sap-ui2-tcode=MMBE", undefined]);
      expect(await ui5Apps({ title: "Stock" })).toEqual({ apps: [] });
    } finally {
      back();
    }
  });
});
