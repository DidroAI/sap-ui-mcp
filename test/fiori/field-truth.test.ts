/**
 * Fiori answers that told the agent something untrue (field test 2026-12-13): the Go button's short id changed after
 * a value help closed (btnGo -> listReportFilter-btnGo); "no app #X (not in the user's catalogs)" came with the
 * suggestion to open #X (its tile passes a parameter the intent alone lacks); f4 on a field without value help
 * answered "f4 value help of X" and NO CHANGE; {"app":"MMBE"} on a launchpad was told an app opens with an intent;
 * {"app":<a task id>} on Web GUI was told the same. Synthetic controls and launchpad services only.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { normalizeAction, writtenTransactionOf } from "../../src/core/action.js";
import { asJudged, decide, policyFromEnv } from "../../src/core/guard.js";
import type { Action } from "../../src/core/types.js";
import { appsText, ui5Apps } from "../../src/fiori/driver.js";
import { ui5Control, ui5Look } from "../../src/fiori/ui5.js";
import { createServer } from "../../src/server.js";
import { openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";
import { FakeControl, installPage, marked, removePage } from "../helpers/fiori-fixtures.js";
import { FakeSurface } from "../helpers/fakes.js";

afterEach(removePage);
const off = policyFromEnv({ SAP_WRITE: "off" });

const button = (id: string, text: string) => new FakeControl({ type: "sap.m.Button", id, isA: ["sap.m.Button"], props: { text, enabled: true }, handlers: { press: ["onPress"] } });

describe("a short id stays the control's own while a popup's control shares it for a while", () => {
  test("the list report's Go is #btnGo before, and again after, a value help with its own Go", () => {
    const go = button("app--listReportFilter-btnGo", "Go");
    const trigger = button("app--vm-trigger", "Standard");
    const popupGo = button("app--valueHelpDialog-smartFilterBar-btnGo", "Go");
    const popupTrigger = button("app--__select0-trigger", "Search Template");
    const [goDom, triggerDom] = [popupGo.dom, popupTrigger.dom];
    popupGo.dom = null;
    popupTrigger.dom = null;
    installPage([go, trigger, popupGo, popupTrigger], { hash: "#Customer-displayBalances" });
    const before = ui5Look({ compact: true });
    expect(before).toContain('Button #btnGo "Go"');
    expect(before).toContain('Button #trigger "Standard"');
    // The value help is open: "btnGo" names two buttons, so each gets a longer handle meanwhile.
    popupGo.dom = goDom;
    popupTrigger.dom = triggerDom;
    const during = ui5Look({ compact: true });
    expect(during).toContain('Button #listReportFilter-btnGo "Go"');
    expect(during).not.toContain('Button #btnGo "Go"');
    // Closed: the page's Go is #btnGo again, as the agent read it before the popup.
    popupGo.dom = null;
    popupTrigger.dom = null;
    const after = ui5Look({ compact: true });
    expect(after).toContain('Button #btnGo "Go"');
    expect(after).toContain('Button #trigger "Standard"');
    expect(after).not.toContain("listReportFilter-btnGo");
    expect(ui5Control({ handle: "btnGo", op: "facts" }).id).toBe("app--listReportFilter-btnGo");
  });
});

describe("f4 on a field without value help says so and does nothing", () => {
  const input = (id: string, help: boolean, parts: string[] = []) =>
    new FakeControl({ type: "sap.m.Input", id, isA: ["sap.m.InputBase", "sap.m.Input"], props: { value: "", editable: true }, methods: { getShowValueHelp: () => help }, parts });
  test("an input with value help off, a search field: NOTFIT with what to do; nothing marked", () => {
    const plain = input("app--DocumentNumber-input", false);
    const search = new FakeControl({ type: "sap.m.SearchField", id: "app--sTableSearch", props: { value: "" } });
    installPage([plain, search]);
    for (const [id, what] of [
      ["input", "Input #input"],
      ["sTableSearch", "SearchField #sTableSearch"],
    ] as const) {
      const r = ui5Control({ handle: id, op: "f4" });
      expect([id, r.status]).toEqual([id, "NOTFIT"]);
      expect(r.note).toBe(`${what} has no value help (a field that has one shows "(f4)"); nothing was done. Type the value: {"do":"set","id":"${id}","value":"..."}.`);
    }
    expect(marked([plain, search])).toBeUndefined();
  });
  test("a field with a value-help icon, or one that does not say (a date, a dropdown): opened as before", () => {
    const helped = input("app--MaterialInput", true, ["vhi"]);
    const date = new FakeControl({ type: "sap.m.DatePicker", id: "app--PostingDate", isA: ["sap.m.InputBase"], props: { value: "", editable: true } });
    installPage([helped, date]);
    expect(ui5Control({ handle: "MaterialInput", op: "f4" }).status).toBe("TARGET");
    expect(marked([helped])).toBe("app--MaterialInput-vhi");
    expect(ui5Control({ handle: "PostingDate", op: "f4" }).status).toBe("TWOSTEP");
  });
  test("a smart field whose input has no value help: NOTFIT; the driver sends no key", async () => {
    const inner = input("app--houseBankInput-input", false);
    const smart = new FakeControl({ type: "sap.ui.comp.smartfield.SmartField", id: "app--fin.ar.payment.post.houseBankInput", props: { value: "", editable: true }, methods: { getInnerControls: () => [inner] } });
    installPage([smart, inner]);
    expect(ui5Control({ handle: "houseBankInput", op: "f4" }).status).toBe("NOTFIT");
    removePage();
    const o = await openFiori(ORDER_EN, "display");
    o.world.controls = [smart, inner];
    o.world.draw = () => {};
    const action = normalizeAction({ do: "f4", id: "houseBankInput" });
    expect(decide(off, action, await o.driver.assess(action)).run).toBe(true);
    const err = await o.driver.act(action).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(err).toContain("has no value help");
    expect(o.sent()).toEqual([]);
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

describe('sap_act with "app" alone that the surface does not open as written', () => {
  async function setup(surfaceName: "fiori" | "webgui", transaction: string, gui?: string) {
    const surface = new FakeSurface(surfaceName);
    surface.add({ id: "s1", system: "ABA", client: "800", transaction, ...(gui ? { gui } : {}) });
    const { server } = createServer({ policy: off, surfaces: [surface], pollMs: 5 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args: Record<string, unknown>) => {
      const r = (await client.callTool({ name: "sap_act", arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      return { error: r.isError === true, text: r.content.map((c) => c.text ?? "").join("\n") };
    };
    return { surface, call, close: () => client.close() };
  }
  test('a transaction code in a Fiori tab: opened (the launchpad finds what starts it), not "an action needs do"', async () => {
    const { surface, call, close } = await setup("fiori", "Shell-home");
    try {
      const r = await call({ app: "MMBE" });
      expect([r.error, r.text]).toEqual([false, expect.not.stringContaining('An action needs "do"')]);
      expect(surface.acts()).toEqual([{ do: "open", app: "MMBE" }] as Action[]);
    } finally {
      await close();
    }
  });
  test("the transaction the launchpad's Web GUI runs already: not opened again", async () => {
    const { surface, call, close } = await setup("fiori", "Shell-startGUI", "MMBE");
    try {
      await call({ app: "MMBE" });
      expect(surface.acts()).toEqual([]);
    } finally {
      await close();
    }
  });
  test("a transaction code beside actions or a look is an echo: the Web GUI transaction moved on to is not left", async () => {
    const { surface, call, close } = await setup("fiori", "Shell-startGUI", "MB1B");
    try {
      await call({ app: "MMBE", actions: [{ do: "look" }] });
      await call({ app: "MMBE", do: "look" });
      expect(surface.acts().filter((x) => x.do === "open")).toEqual([]);
      await call({ app: "MMBE", do: "open" });
      expect(surface.acts().filter((x) => x.do === "open")).toEqual([{ do: "open", app: "MMBE" }] as Action[]);
    } finally {
      await close();
    }
  });
  test("a title in a Fiori tab, without do: as before (nothing opened by a guess)", async () => {
    const { surface, call, close } = await setup("fiori", "Shell-home");
    try {
      expect((await call({ app: "Stock" })).text).toContain('An action needs "do"');
      expect(surface.acts()).toEqual([]);
    } finally {
      await close();
    }
  });
  test("no transaction code in Web GUI (a task's id): said so, with what opens one; nothing runs", async () => {
    const { surface, call, close } = await setup("webgui", "SMEN");
    try {
      const r = await call({ app: "EX-B-po-1.ecc.webgui" });
      expect(r).toEqual({ error: true, text: '"EX-B-po-1.ecc.webgui" is no transaction code: a transaction opens with {"do":"okcode","value":"/nVA03"}. Nothing ran.' });
      expect(r.text).not.toContain("#SalesOrder-manage");
      expect(surface.acts()).toEqual([]);
    } finally {
      await close();
    }
  });
});
