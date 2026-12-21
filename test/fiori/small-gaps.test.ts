/**
 * Small Fiori gaps (bench 2026-12-07): "focus" was unknown on Fiori (4 runs); an app opened by its title, or by an
 * intent the launchpad does not have, gave OPEN_HELP or an error dialog (O2C-08: 17-33 turns); Enter after a set
 * whose Tab landed on the "Scan" button beside the field was refused as a write (INV-01, every run). Synthetic
 * controls and launchpad services.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { normalizeAction } from "../../src/core/action.js";
import { decide, policyFromEnv } from "../../src/core/guard.js";
import { appsText, ui5Apps } from "../../src/fiori/driver.js";
import { assessAction } from "../../src/fiori/risk.js";
import { type ControlFacts, ui5Control } from "../../src/fiori/ui5.js";
import { FakeControl, installPage, marked, removePage } from "../helpers/fiori-fixtures.js";
import { openFiori } from "../contract/methods/fiori.js";
import { ORDER_EN } from "../contract/scenario.js";

const off = policyFromEnv({ SAP_WRITE: "off" });
afterEach(removePage);

describe("the barcode scanner button", () => {
  const scan = (more: Partial<ControlFacts> = {}): ControlFacts => ({ type: "sap.m.Button", id: "app--idScanningButton", text: "Scan", handlers: ["onClickScanningButton"], ...more });
  const judge = (action: Record<string, unknown>, facts: ControlFacts | undefined, ctx = {}) => {
    const a = normalizeAction(action);
    const r = assessAction(a, facts, ctx);
    return [r.risk, decide(off, a, r).run];
  };
  test("pressed, or Enter with the focus on it after a set: it opens the scanner, and runs under SAP_WRITE=off", () => {
    expect(judge({ do: "press", id: "idScanningButton" }, scan())).toEqual(["navigate", true]);
    expect(judge({ do: "key", key: "Enter" }, undefined, { focused: scan() })).toEqual(["navigate", true]);
    expect(judge({ do: "press", id: "idScanningButton" }, scan({ text: "Scan Barcode", handlers: ["onScan"] }))).toEqual(["navigate", true]);
  });
  test("a scan handler that also writes, a handler with no name, another text, or a dialog's Scan: still refused", () => {
    expect(judge({ do: "press", id: "b" }, scan({ handlers: ["onScanAndPost"] }))).toEqual(["commit", false]);
    expect(judge({ do: "press", id: "b" }, scan({ handlers: ["(anonymous)"] }))).toEqual(["commit", false]);
    expect(judge({ do: "press", id: "b" }, scan({ handlers: [] }))).toEqual(["commit", false]);
    expect(judge({ do: "press", id: "b" }, scan({ text: "Scan and Post" }))).toEqual(["commit", false]);
    expect(judge({ do: "key", key: "Enter" }, undefined, { focused: scan({ handlers: ["onScanPostGoodsReceipt"] }) })).toEqual(["commit", false]);
    expect(judge({ do: "press", id: "b" }, scan({ dialog: { type: "sap.m.Dialog", title: "Receive", text: "Scan" } }))).toEqual(["commit", false]);
  });
  test("only the scan rule decides: a scan handler with any word not known to only scan is refused", () => {
    for (const h of ["onScanReceive", "onScanPick", "onScanPutaway", "onScanGR", "onScanPay", "onScanCount", "onScanMove", "onScanAdd", "onScanAndAssign", "onScanConfirm", "onScanGoodsReceipt", "onScanUpdate", "onScanBook"]) {
      expect([h, ...judge({ do: "press", id: "b" }, scan({ handlers: [h] }))]).toEqual([h, "commit", false]);
      expect([h, ...judge({ do: "key", key: "Enter" }, undefined, { focused: scan({ handlers: [h] }) })]).toEqual([h, "commit", false]);
    }
    expect(judge({ do: "press", id: "b" }, scan({ handlers: ["onScanButtonPress", "onBarcodeScan"] }))).toEqual(["navigate", true]);
  });
});

describe("focus", () => {
  test("puts the focus on the control's input: a read, and the driver does it", async () => {
    const input = new FakeControl({ type: "sap.m.Input", id: "app--MaterialInput", isA: ["sap.m.InputBase"], props: { value: "", editable: true } });
    installPage([input]);
    expect(ui5Control({ handle: "MaterialInput", op: "focus" }).status).toBe("TARGET");
    expect(marked([input])).toBe("app--MaterialInput");
    removePage();
    const o = await openFiori(ORDER_EN, "display");
    o.world.controls = [input];
    o.world.draw = () => {};
    const action = normalizeAction({ do: "focus", id: "MaterialInput" });
    expect(decide(off, action, await o.driver.assess(action)).run).toBe(true);
    expect(await o.driver.act(action)).toStartWith("focus Input #MaterialInput");
  });
});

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
    const title = await refused("Manage Customer Line Items");
    expect(title).toStartWith('"Manage Customer Line Items" is no launchpad intent. Apps of that title: Manage Customer Line Items: {"do":"open","app":"#Customer-manageLineItems"}');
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
